use base64::{engine::general_purpose::STANDARD, Engine};
use lights::driver::*;
use lights::drivers::govee::Govee;
use lights::sim::*;
use serde_json::{json, Value};

/// What firmware does with a length that is not the data's own.
#[derive(Clone, Copy)]
enum WrongLength {
    Dropped,
    /// It reads as many colours as the length covers.
    Cut,
    Ignored,
}

/// How fewer colours than LEDs are laid along the lamp.
#[derive(Clone, Copy)]
enum Fewer {
    /// Each covers as many LEDs, rounded up: the last ones may never be seen.
    RoundedUp,
    /// The first ones cover one LED more.
    FirstLonger,
}

#[derive(Clone, Copy)]
enum TooMany {
    Dark,
    Ignored,
}

/// A model as published tests and one capture describe it.
#[derive(Clone, Copy)]
struct Model {
    sku: &'static str,
    leds: usize,
    length: WrongLength,
    fewer: Fewer,
    too_many: TooMany,
    /// An order to switch or to take a colour ends the stream. Else it is stored without a sign.
    order_ends: bool,
    /// It answers `status`.
    tells: bool,
    /// It answers nothing from the start of the stream to its end.
    mute: bool,
    /// How long it reports the old state after an order.
    settles: Duration,
    /// It leaves the stream after so long without a frame.
    idle: Option<Duration>,
    /// The last picture stays up when the stream ends, until a colour is set.
    keeps_picture: bool,
}

const H619A: Model = Model {
    sku: "H619A",
    leds: 20,
    length: WrongLength::Dropped,
    fewer: Fewer::RoundedUp,
    too_many: TooMany::Dark,
    order_ends: true,
    tells: true,
    mute: false,
    settles: ms(0),
    idle: None,
    keeps_picture: false,
};
const H6056: Model = Model {
    sku: "H6056",
    leds: 12,
    length: WrongLength::Ignored,
    too_many: TooMany::Ignored,
    settles: ms(61),
    ..H619A
};
const H612D: Model = Model {
    sku: "H612D",
    leds: 60,
    length: WrongLength::Cut,
    fewer: Fewer::FirstLonger,
    order_ends: false,
    ..H619A
};
const H618A: Model = Model {
    sku: "H618A",
    leds: 15,
    order_ends: false,
    keeps_picture: true,
    ..H619A
};
const UNKNOWN: Model = Model {
    sku: "H9999",
    leds: 300,
    ..H619A
};

const WHITE: [u8; 3] = [250, 240, 230];

#[derive(Clone, Copy, PartialEq)]
struct Stored {
    on: bool,
    colour: [u8; 3],
    kelvin: u64,
}

/// A command closer than 250 ms to the last is lost, and so is a frame within 50 ms of the start.
struct Lamp {
    model: Model,
    now: Stored,
    /// What it reports until `settled`.
    old: Stored,
    settled: Duration,
    scene: bool,
    armed: bool,
    zones: Vec<[u8; 3]>,
    last_command: Duration,
    lost: u32,
    /// Frames that came right behind the start.
    early: u32,
    armed_at: Duration,
    starts: u32,
    /// It was started again under a picture.
    blinked: bool,
    last_frame: Duration,
    /// See [`Model::keeps_picture`].
    kept: bool,
    /// So many starts, ends and colours get lost.
    deaf: u32,
    deaf_to_end: u32,
    deaf_to_colour: u32,
    /// The highest white it takes, in kelvin.
    whitest: u64,
    /// An order lit it while it was dark.
    flashed: bool,
    /// A firewall lets nothing through but the answer to a search.
    blocked: bool,
    /// Its `status` payload, whatever the truth is.
    says: Option<&'static str>,
}

impl Lamp {
    fn new(model: Model) -> Self {
        let now = Stored {
            on: true,
            colour: [9, 8, 7],
            kelvin: 0,
        };
        Self {
            model,
            now,
            old: now,
            settled: secs(0),
            scene: false,
            armed: false,
            zones: vec![[0; 3]; model.leds],
            last_command: secs(0),
            lost: 0,
            early: 0,
            armed_at: secs(0),
            starts: 0,
            blinked: false,
            last_frame: secs(0),
            kept: false,
            deaf: 0,
            deaf_to_end: 0,
            deaf_to_colour: 0,
            whitest: 9000,
            flashed: false,
            blocked: false,
            says: None,
        }
    }

    fn change(&mut self, now: Duration, next: Stored) {
        if next != self.now {
            self.old = self.now;
            self.settled = now + self.model.settles;
            self.now = next;
        }
        self.armed &= !self.model.order_ends;
    }

    fn end(&mut self) {
        self.kept |= self.armed && self.model.keeps_picture;
        self.armed = false;
    }

    fn is_dark(&self) -> bool {
        self.shows().iter().all(|rgb| *rgb == [0; 3])
    }

    /// `None`: this firmware does nothing with the frame.
    fn read(&self, raw: &[u8]) -> Option<Vec<[u8; 3]>> {
        let length = usize::from(u16::from_be_bytes([raw[1], raw[2]]));
        let mut data = &raw[4..raw.len() - 1];
        match self.model.length {
            WrongLength::Dropped if length != data.len() => return None,
            WrongLength::Cut => data = &data[..length.min(data.len())],
            _ => {}
        }
        let leds = self.model.leds;
        let mut count = usize::from(data[1]);
        let mut colours: Vec<[u8; 3]> = data[2..].as_chunks().0.to_vec();
        assert!(count > 0);
        if count > leds {
            match self.model.too_many {
                TooMany::Dark => return Some(vec![[0; 3]; leds]),
                TooMany::Ignored => count = leds,
            }
        }
        colours.resize(count, [0; 3]);
        let place = |led: usize| match self.model.fewer {
            Fewer::RoundedUp => led / leds.div_ceil(count),
            Fewer::FirstLonger => {
                let (short, longer) = (leds / count, leds % count);
                let far = led.checked_sub(longer * (short + 1));
                far.map_or(led / (short + 1), |far| longer + far / short)
            }
        };
        Some((0..leds).map(|led| colours[place(led)]).collect())
    }

    fn obey(&mut self, now: Duration, cmd: &str, data: &Value, raw: Option<Vec<u8>>) {
        if now < self.last_command + ms(250) {
            self.lost += 1;
            return;
        }
        self.last_command = now;
        match (cmd, raw) {
            ("turn", _) => {
                let on = data["value"] == 1;
                self.change(now, Stored { on, ..self.now });
            }
            ("colorwc", _) if self.deaf_to_colour > 0 => self.deaf_to_colour -= 1,
            ("colorwc", _) => {
                let channel = |key: &str| data["color"][key].as_u64().unwrap() as u8;
                let next = Stored {
                    on: self.now.on,
                    colour: ["r", "g", "b"].map(channel),
                    kelvin: data["colorTemInKelvin"].as_u64().unwrap().min(self.whitest),
                };
                (self.scene, self.kept) = (false, false);
                self.change(now, next);
            }
            ("razer", Some(raw)) => {
                let start = raw[4] == 1;
                let deaf = if start {
                    &mut self.deaf
                } else {
                    &mut self.deaf_to_end
                };
                if *deaf > 0 {
                    *deaf -= 1;
                    return;
                }
                if !start {
                    return self.end();
                }
                self.blinked |= self.armed && self.last_frame > self.armed_at;
                (self.armed, self.kept) = (true, false);
                self.starts += 1;
                (self.armed_at, self.last_frame) = (now, now);
                self.zones = vec![[0; 3]; self.model.leds];
            }
            other => panic!("{other:?}"),
        }
    }
}

impl Fake for Lamp {
    fn sight(&self) -> Vec<u8> {
        // An H6056 leaves its address out.
        let mut about = json!({ "device": "1F:80:C5:32:32:36:72:4E", "sku": self.model.sku });
        if self.model.sku != "H6056" {
            about["ip"] = "192.168.1.23".into();
        }
        json!({ "msg": { "cmd": "scan", "data": about } })
            .to_string()
            .into()
    }
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        if self
            .model
            .idle
            .is_some_and(|idle| now > self.last_frame + idle)
        {
            self.end();
        }
        let message: Value = serde_json::from_slice(bytes).unwrap();
        let (cmd, data) = (
            message["msg"]["cmd"].as_str().unwrap(),
            &message["msg"]["data"],
        );
        let raw = data["pt"].as_str().map(|pt| STANDARD.decode(pt).unwrap());
        if let Some(raw) = &raw {
            assert_eq!(raw.iter().fold(0, |sum, byte| sum ^ byte), 0);
            if raw[3] == 0xB0 {
                self.early += u32::from(self.armed && now < self.armed_at + ms(50));
                let shown = self
                    .read(raw)
                    .filter(|_| self.armed && self.now.on && now >= self.armed_at + ms(50));
                self.zones = shown.unwrap_or_else(|| self.zones.clone());
                self.last_frame = now;
                return vec![];
            }
        }
        let known = if now < self.settled {
            self.old
        } else {
            self.now
        };
        let on = u8::from(known.on);
        let [r, g, b] = known.colour;
        let data = match cmd {
            "devStatus" => json!({
                "onOff": on, "brightness": 100,
                "color": { "r": r, "g": g, "b": b }, "colorTemInKelvin": known.kelvin,
            }),
            "status" => {
                let pt = if self.armed { "uwABsgEJ" } else { "uwABsgAI" };
                json!({ "onOff": on, "brightness": 100, "pt": self.says.unwrap_or(pt) })
            }
            _ => {
                let dark = self.is_dark();
                self.obey(now, cmd, data, raw);
                self.flashed |= dark && !self.is_dark();
                return vec![];
            }
        };
        let mute = self.blocked || self.model.mute && self.armed;
        if mute || cmd == "status" && !self.model.tells {
            return vec![];
        }
        vec![json!({ "msg": { "cmd": cmd, "data": data } })
            .to_string()
            .into()]
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        let leds = self.model.leds;
        match self.now {
            Stored { on: false, .. } => vec![[0; 3]; leds],
            // White LEDs stay lit under the stream.
            Stored { kelvin: 1.., .. } => vec![WHITE; leds],
            _ if self.armed || self.kept => self.zones.clone(),
            Stored { colour, .. } => vec![colour; leds],
        }
    }
    fn memory(&self) -> String {
        let Stored { on, colour, kelvin } = self.now;
        let (stream, scene) = (self.armed || self.kept, self.scene);
        format!("{on} {stream} {colour:?} {kelvin} {scene}")
    }
    fn user_sets(&mut self, which: u8) {
        // One that keeps the picture has to be painted, and that ends a scene: no driver can give it back.
        self.scene = which == 1 && !self.model.keeps_picture;
        self.now.on = which != 2;
        if which == 0 {
            // As a lamp in white reports itself.
            (self.now.colour, self.now.kelvin) = ([0; 3], 4000);
        }
        self.old = self.now;
        self.armed &= !self.model.order_ends;
        self.kept = false;
    }
    fn restart(&mut self) {
        (self.armed, self.kept) = (false, false);
    }
    fn tells_a_person(&self, which: u8) -> bool {
        // White that does not end the stream.
        which == 2 || which == 0 && !self.model.order_ends && self.model.tells
    }
    /// A lamp that is off is painted black before it is lit, and that ends its scene.
    fn loses_in_a_pause(&self, was: u8) -> bool {
        was == 1
    }
}

fn by_hand(zones: u16) -> Setup {
    Setup {
        zones: Some(zones),
        ..Setup::default()
    }
}

#[test]
fn it_conforms() {
    for model in [H619A, H6056, H612D, H618A] {
        conform::<Govee, _>(|| Lamp::new(model), &Setup::default());
    }
}

fn frame(colours: &[[u8; 3]], blend: bool) -> (String, usize) {
    let setup = Setup {
        blend: Some(blend),
        ..by_hand(colours.len() as u16)
    };
    let sent = first_frame::<Govee, _>(Lamp::new(UNKNOWN), &setup, colours, 1.0);
    let message: Value = serde_json::from_slice(&sent[0]).unwrap();
    let pt = message["msg"]["data"]["pt"].as_str().unwrap();
    (pt.to_owned(), sent[0].len())
}

#[test]
fn frames_are_the_published_bytes() {
    let (r, g, b, w) = ([255, 0, 0], [0, 255, 0], [0, 0, 255], [255; 3]);
    assert_eq!(frame(&[r], false).0, "uwAFsAAB/wAA8A==");
    assert_eq!(frame(&[r, b], false).0, "uwAIsAAC/wAAAAD/AQ==");
    assert_eq!(frame(&[r, b], true).0, "uwAIsAEC/wAAAAD/AA==");
    let four = frame(&[r, g, b, w], false).0;
    assert_eq!(four, "uwAOsAAE/wAAAP8AAAD/////AQ==");
    let (long, _) = frame(&[r; 85], false);
    assert!(long.starts_with("uwEBsABV/wAA"), "the length's high byte");
}
