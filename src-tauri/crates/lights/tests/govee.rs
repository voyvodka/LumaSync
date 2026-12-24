use base64::{engine::general_purpose::STANDARD, Engine};
use lights::driver::*;
use lights::drivers::govee::Govee;
use lights::life::{State, Want};
use lights::light::Profile;
use lights::shape::CountFrom;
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
    /// The whole frame is dropped.
    Kept,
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
const H61A0: Model = Model {
    sku: "H61A0",
    leds: 42,
    ..H619A
};
const H6076: Model = Model {
    sku: "H6076",
    leds: 14,
    tells: false,
    ..H619A
};
const H6022: Model = Model {
    sku: "H6022",
    leds: 132,
    fewer: Fewer::FirstLonger,
    too_many: TooMany::Kept,
    order_ends: false,
    mute: true,
    settles: ms(350),
    ..H619A
};
/// The same, should it not know `status` either: nobody has said.
const H6022_WITHOUT_STATUS: Model = Model {
    tells: false,
    ..H6022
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
                TooMany::Kept => return None,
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

fn host(lamp: Lamp, setup: &Setup) -> Host<Govee, Lamp> {
    let mut host = Host::new(lamp, setup);
    host.wants(Want::Lit);
    host
}

fn look(lamp: Lamp, setup: &Setup) -> Outcome<Look<<Govee as Driver>::Session>> {
    World::new(lamp).script(|link| Govee::look(link, setup))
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

/// One frame of the vendor's own program to an H619A, from a capture in
/// hendriksen-mark/diyhue_test_files.
#[test]
fn a_frame_is_what_the_vendors_program_sent() {
    let colours = [
        [0x04, 0x08, 0x0e],
        [0x01, 0x06, 0x0f],
        [0x01, 0x04, 0x0f],
        [0x04, 0x06, 0x0c],
        [0x05, 0x08, 0x0c],
        [0x05, 0x08, 0x0c],
        [0x05, 0x08, 0x0c],
        [0x05, 0x08, 0x0c],
        [0x04, 0x07, 0x0b],
        [0x05, 0x08, 0x0b],
    ];
    assert_eq!(
        frame(&colours, true).0,
        "uwAgsAEKBAgOAQYPAQQPBAYMBQgMBQgMBQgMBQgMBAcLBQgLIA=="
    );
}

#[test]
fn a_longer_layout_still_fits_the_count_byte_and_a_datagram() {
    let (pt, len) = frame(&[[1, 2, 3]; 300], false);
    let raw = STANDARD.decode(pt).unwrap();
    assert_eq!((raw[5], raw.len()), (255, 7 + 3 * 255));
    assert!(len <= 1472);
}

/// One colour more than an H61F2 or an H70C5 takes, and it is dark.
#[test]
fn a_known_model_never_gets_more_colours_than_it_takes() {
    for model in [H61A0, H612D, H6056] {
        let (light, bytes) = picture(model.leds + 9, 0);
        let mut host = host(Lamp::new(model), &by_hand(light.len() as u16));
        host.run(secs(3), Some(&light));
        assert_eq!(host.world.fake.shows(), bytes[..model.leds]);
    }
}

/// The two ways of laying fewer colours out agree on divisors, and only there.
#[test]
fn a_divisor_of_the_count_looks_the_same_on_all_firmware() {
    let shown = |model: Model, zones: usize| {
        let light = picture(zones, 0).0;
        let mut host = host(Lamp::new(model), &by_hand(zones as u16));
        host.run(secs(3), Some(&light));
        host.world.fake.shows()
    };
    let other = Model {
        fewer: Fewer::FirstLonger,
        ..H61A0
    };
    for zones in [6, 7, 14, 21] {
        let bytes = picture(zones, 0).1;
        let whole: Vec<_> = (0..42).map(|led| bytes[led * zones / 42]).collect();
        assert_eq!(shown(H61A0, zones), whole);
        assert_eq!(shown(other, zones), whole);
    }
    assert_ne!(shown(H61A0, 10), shown(other, 10));
}

#[test]
fn every_row_of_the_table_is_sound() {
    let table = include_str!("../src/drivers/govee/models.json");
    let table: Value = serde_json::from_str(table).unwrap();
    for (sku, row) in table.as_object().unwrap() {
        let keys = [
            "leds",
            "leds_blended",
            "zones",
            "blend",
            "curve",
            "pace",
            "mute",
            "keeps_picture",
            "from",
        ];
        for key in row.as_object().unwrap().keys() {
            assert!(keys.contains(&key.as_str()), "{sku}: {key}");
        }
        assert!(row["from"].is_string(), "{sku}: who says so?");
        for flag in ["blend", "mute", "keeps_picture"] {
            assert!(row[flag].is_null() || row[flag] == true, "{sku}: {flag}");
        }
        assert!(row["curve"].is_null() || row["curve"] == "srgb" || row["curve"] == "linear");
        let leds = row["leds"].as_u64();
        let most = leds.max(row["leds_blended"].as_u64()).unwrap_or(0);
        assert!(most <= 255, "{sku}");
        if let Some(zones) = row["zones"].as_u64() {
            assert_eq!(leds.unwrap() % zones, 0, "{sku}: only a divisor is even");
        }
        if let Some(steps) = row["pace"].as_array() {
            let step = |at: usize| steps.iter().map(move |step| step[at].as_u64().unwrap());
            assert!(step(0).is_sorted() && step(1).is_sorted(), "{sku}");
            assert!(step(0).max() >= Some(most), "{sku}: a pace for each count");
            assert!(step(1).all(|gap| (33..500).contains(&gap)), "{sku}");
        }
    }
}

/// Another count is spread in one of two ways, by firmware.
#[test]
fn a_model_offers_the_counts_that_divide_its_own() {
    let counts = |model: Model, setup: Setup| look(Lamp::new(model), &setup).ok().unwrap().counts;
    assert_eq!(counts(H619A, Setup::default()), [1, 2, 4, 5, 10, 20]);
    let by_hand = counts(H6022, by_hand(12));
    assert_eq!(by_hand[by_hand.len() - 3..], [44, 66, 132]);
    assert!(counts(
        UNKNOWN,
        Setup {
            zones: Some(9),
            ..Setup::default()
        }
    )
    .is_empty());
}

#[test]
fn a_model_brings_its_count_and_its_pace() {
    let read = |model: Model, setup: Setup| {
        let look = look(Lamp::new(model), &setup).ok().unwrap();
        (look.shape.zones(), look.count_from, look.pace.gap)
    };
    let table = CountFrom::Table;
    assert_eq!(read(H619A, Setup::default()), (20, table, ms(33)));
    assert_eq!(read(H61A0, Setup::default()), (42, table, ms(40)));
    // 132 colours would show three pictures a second.
    assert_eq!(read(H6022, Setup::default()), (33, table, ms(50)));
    let user = CountFrom::User;
    assert_eq!(read(H6022, by_hand(132)), (132, user, ms(333)));
    assert_eq!(read(H6022, by_hand(200)), (200, user, ms(333)));

    let panels = Model {
        sku: "H606A",
        ..H61A0
    };
    assert_eq!(read(panels, Setup::default()).0, 10);
    let blended = Setup {
        blend: Some(true),
        ..Setup::default()
    };
    assert_eq!(read(panels, blended).0, 90);
}

#[test]
fn an_unknown_model_asks_for_its_count() {
    let trouble = look(Lamp::new(UNKNOWN), &Setup::default()).err();
    assert_eq!(trouble, Some(Trouble::NeedsUser(UserStep::SetZoneCount)));
    let curve_only = Model {
        sku: "H16C0",
        ..UNKNOWN
    };
    let trouble = look(Lamp::new(curve_only), &Setup::default()).err();
    assert_eq!(trouble, Some(Trouble::NeedsUser(UserStep::SetZoneCount)));
    let look = look(Lamp::new(curve_only), &by_hand(7)).ok().unwrap();
    assert_eq!(look.profile, Profile::SRGB);
}

#[test]
fn a_model_without_a_stream_says_so() {
    let bulbs = Model {
        sku: "H705C",
        ..UNKNOWN
    };
    let trouble = look(Lamp::new(bulbs), &by_hand(1)).err();
    assert_eq!(trouble, Some(Trouble::Unsupported));

    // `bb 01 00 b2 00 08`: an H6008 swaps the length's bytes and shows no stream.
    let mut swapped = Lamp::new(UNKNOWN);
    swapped.says = Some("uwEAsgAI");
    let trouble = look(swapped, &by_hand(1)).err();
    assert_eq!(trouble, Some(Trouble::Unsupported));
}

#[test]
fn the_stream_is_never_started_again_while_frames_flow() {
    for model in [H619A, H6076, H6022] {
        let mut host = host(Lamp::new(model), &by_hand(2));
        host.run(secs(60), Some(&[[0.5; 3]; 2]));
        // Firmware that cannot say whether it took the start gets two, before the first frame.
        let starts = if model.tells { 1 } else { 2 };
        assert_eq!(host.world.fake.starts, starts, "{}", model.sku);
        assert!(!host.world.fake.blinked, "{}", model.sku);
        assert_eq!(host.world.fake.early, 0, "{}", model.sku);
    }
}

#[test]
fn a_start_that_got_lost_is_sent_again() {
    let (light, bytes) = picture(20, 0);
    let mut lamp = Lamp::new(H619A);
    lamp.deaf = 1;
    let mut host = host(lamp, &Setup::default());
    host.run(secs(3), Some(&light));
    assert_eq!(host.world.fake.shows(), bytes);
    assert_eq!((host.entered, host.world.fake.starts), (1, 1));

    // This one could never say so, and would keep its own colour while we call it lit.
    let (light, bytes) = picture(14, 0);
    let mut lamp = Lamp::new(H6076);
    lamp.deaf = 1;
    let mut host = self::host(lamp, &Setup::default());
    host.run(secs(3), Some(&light));
    assert_eq!(host.world.fake.shows(), bytes);
    assert_eq!((host.entered, host.world.fake.starts), (1, 1));
}

#[test]
fn a_lamp_that_does_not_take_the_stream_is_not_called_lit() {
    let mut lamp = Lamp::new(H619A);
    lamp.deaf = u32::MAX;
    let mut host = host(lamp, &Setup::default());
    for _ in 0..20 {
        host.run(secs(1), Some(&picture(20, 0).0));
        assert_ne!(host.life.state(), State::Lit);
    }
    assert_eq!(host.life.trouble(), Some(Trouble::Refused(0)));
}

#[test]
fn a_lost_stream_is_entered_again_and_a_person_is_left_alone() {
    let (light, bytes) = picture(20, 0);
    let mut host = host(Lamp::new(H619A), &Setup::default());
    host.run(secs(5), Some(&light));
    host.world.fake.armed = false;
    host.run(secs(10), Some(&light));
    assert_eq!(host.world.fake.shows(), bytes);
    assert_eq!(host.entered, 2);

    host.world.fake.now.on = false;
    host.run(secs(10), Some(&light));
    assert_eq!(host.life.state(), State::Taken);
    host.wants(Want::Left(End::Dark));
    host.run(secs(5), None);
    assert!(!host.world.fake.now.on);
}

#[test]
fn a_lamp_that_was_off_does_not_flash_in_its_own_colour() {
    for model in [H619A, H612D, H6022] {
        let mut lamp = Lamp::new(model);
        lamp.user_sets(2);
        let memory = lamp.memory();
        let mut host = host(lamp, &by_hand(2));
        host.run(secs(4), Some(&[[1.0; 3]; 2]));
        assert!(host.world.fake.now.on && !host.world.fake.flashed);
        host.wants(Want::Left(End::PutBack));
        host.run(secs(6), None);
        assert_eq!(host.world.fake.memory(), memory, "{}", model.sku);
        assert_eq!(host.world.fake.lost, 0, "{}", model.sku);
    }
}

/// Firmware without `status`: only that the lamp was away can be seen.
#[test]
fn a_lamp_that_never_says_its_mode_comes_back_after_a_power_cut() {
    let (light, bytes) = picture(14, 0);
    let mut host = host(Lamp::new(H6076), &Setup::default());
    let memory = host.world.fake.memory();
    host.run(secs(10), Some(&light));
    assert_eq!(host.world.fake.shows(), bytes);
    host.world.dead = true;
    host.run(secs(30), Some(&light));
    host.world.dead = false;
    host.world.fake.restart();
    host.run(secs(20), Some(&light));
    assert_eq!(host.world.fake.shows(), bytes);
    assert_eq!(host.entered, 2);

    // The order to end the stream is lost once, and nothing would say so.
    host.world.fake.last_command = host.world.now;
    host.wants(Want::Left(End::PutBack));
    host.run(secs(5), None);
    assert_eq!(host.world.fake.memory(), memory);
}

/// An H6022 answers nothing while it is in the stream.
#[test]
fn a_mute_lamp_is_lit_put_back_and_found_again_after_a_crash() {
    let light = picture(33, 0).0;
    let whole: Vec<_> = (0..132).map(|led| picture(33, 0).1[led / 4]).collect();
    for (model, again) in [
        (H6022, false),
        (H6022, true),
        (H6022_WITHOUT_STATUS, false),
        (H6022_WITHOUT_STATUS, true),
    ] {
        let mut lamp = Lamp::new(model);
        lamp.scene = true;
        let memory = lamp.memory();
        let mut host = host(lamp, &Setup::default());
        host.run(secs(40), Some(&light));
        assert_eq!(host.life.state(), State::Lit, "mute is not silent");
        assert_eq!(host.world.fake.shows(), whole);

        host.world.fake.restart();
        host.run(secs(20), Some(&light));
        assert_eq!(host.world.fake.shows(), whole, "after a power cut");

        host.crash(secs(7200));
        if again {
            host.wants(Want::Lit);
            host.run(secs(10), Some(&light));
            assert_eq!(host.world.fake.shows(), whole);
            host.wants(Want::Left(End::PutBack));
        }
        host.run(secs(15), None);
        assert!(!host.life.owes());
        assert_eq!(host.world.fake.memory(), memory, "lit again: {again}");
    }
}

/// Whether the stream outlived the app or not, and whether a power cut ended it: painted black for us,
/// a lamp would stay so.
#[test]
fn no_crash_leaves_a_lamp_in_our_black() {
    let leaves_by_itself = Model {
        idle: Some(secs(60)),
        ..H619A
    };
    let without_status = Model {
        idle: Some(secs(60)),
        ..H6076
    };
    let models = [H619A, leaves_by_itself, H6056, H612D, without_status, H6022];
    for model in models {
        let light = picture(host_zones(model), 0).0;
        for (user, away, cut, again) in (0..24).map(|n| {
            let away = secs([61, 7200][n / 12]);
            ((n % 3) as u8, away, n / 3 % 2 > 0, n / 6 % 2 > 0)
        }) {
            let mut lamp = Lamp::new(model);
            lamp.user_sets(user);
            let memory = lamp.memory();
            let mut host = host(lamp, &Setup::default());
            host.run(secs(5), Some(&light));
            if cut {
                host.world.fake.restart();
            }
            host.crash(away);
            if again {
                host.wants(Want::Lit);
                host.run(secs(8), Some(&light));
                assert!(host.world.fake.armed);
                host.wants(Want::Left(End::PutBack));
            }
            host.run(secs(15), None);
            assert!(!host.life.owes());
            let case = format!("{}, {user}, {away:?}, {cut}, {again}", model.sku);
            assert_eq!(host.world.fake.memory(), memory, "{case}");
        }
    }
}

fn host_zones(model: Model) -> usize {
    let look = look(Lamp::new(model), &Setup::default());
    look.ok().unwrap().shape.zones()
}

/// The lamp is painted for what it shows when it is opened again, and that is not what it was at first.
#[test]
fn a_lamp_painted_later_gets_its_first_colour_back() {
    let light = picture(20, 0).0;
    for end in [End::PutBack, End::Dark] {
        for goes_off in [false, true] {
            let mut host = host(Lamp::new(H619A), &Setup::default());
            let own = host.world.fake.now;
            host.run(secs(10), Some(&light));
            if goes_off {
                host.world.dead = true;
                host.run(secs(30), Some(&light));
                host.world.dead = false;
                host.world.fake.restart();
                host.world.fake.now.on = false;
            } else {
                host.world.fake.user_sets(0);
            }
            host.run(secs(20), Some(&light));
            assert_eq!(host.world.fake.now.colour, [0; 3], "it was painted");
            assert!(host.world.fake.armed && host.world.fake.now.kelvin == 0);
            host.wants(Want::Left(end));
            host.run(secs(6), None);
            assert!(!host.life.owes());
            let on = end == End::PutBack;
            assert!(host.world.fake.now == Stored { on, ..own }, "{goes_off}");
        }
    }
}

/// An H618A keeps the last picture when its stream ends.
#[test]
fn a_picture_that_stays_is_painted_over() {
    let light = picture(15, 0).0;
    let forgets = Model {
        idle: Some(secs(60)),
        ..H618A
    };
    let without_status = Model {
        tells: false,
        ..forgets
    };
    for model in [H618A, forgets, without_status] {
        for crash in [false, true] {
            let mut host = host(Lamp::new(model), &Setup::default());
            let memory = host.world.fake.memory();
            host.run(secs(5), Some(&light));
            if crash {
                host.crash(secs(600));
            } else {
                host.wants(Want::Left(End::PutBack));
            }
            host.run(secs(10), None);
            assert_eq!(host.world.fake.memory(), memory, "{} {crash}", model.tells);
        }
    }

    // Set by a person since, it is not ours any more.
    let mut host = host(Lamp::new(forgets), &Setup::default());
    host.run(secs(5), Some(&light));
    host.crash(secs(600));
    host.world.fake.restart();
    host.world.fake.now.colour = [1, 2, 3];
    host.run(secs(10), None);
    assert_eq!(host.world.fake.now.colour, [1, 2, 3]);
}

/// At its end the stream gives way to the lamp's own colour, and that is not what an Off looks like.
#[test]
fn off_does_not_show_the_lamps_own_colour_first() {
    for model in [H619A, H612D, H61A0, H6076, H6022, H6022_WITHOUT_STATUS] {
        let light = picture(host_zones(model), 0).0;
        let mut host = host(Lamp::new(model), &Setup::default());
        let own = host.world.fake.now;
        host.run(secs(5), Some(&light));
        host.wants(Want::Left(End::Dark));
        host.run(secs(6), None);
        assert!(
            !host.life.owes() && !host.world.fake.flashed,
            "{}",
            model.sku
        );
        assert!(!host.world.fake.armed, "{}", model.sku);
        assert!(host.world.fake.now == Stored { on: false, ..own });
    }
}

/// The app may have time for one `leave` alone when it quits.
#[test]
fn a_lost_end_is_sent_again_by_the_same_script() {
    for model in [H619A, H6076, H6022, H6022_WITHOUT_STATUS] {
        for lost in 0..3 {
            let mut world = World::new(Lamp::new(model));
            let mut opened = open::<Govee, _>(&mut world, &Setup::default()).unwrap();
            world.fake.deaf_to_end = lost;
            // Firmware that never says its mode is told twice, and no more can be known.
            if !model.tells && !model.mute && lost > 1 {
                continue;
            }
            let light = picture(opened.shape.zones(), 0).0;
            world.stream(&mut opened.lane, secs(1), |_| Some(light.clone()));
            let mut session = opened.lane.end().0;
            let before = opened.before.as_ref();
            let left =
                world.script(|link| Govee::leave(link, before, Some(&mut session), End::PutBack));
            assert_eq!(left, Ok(()), "{}, {lost}", model.sku);
            assert!(!world.fake.armed, "{}, {lost}", model.sku);
        }
    }
}

/// The answers arrive and the orders do not: still black, the lamp is owed its colour.
#[test]
fn a_colour_that_got_lost_is_still_owed() {
    let mut lamp = Lamp::new(H619A);
    lamp.user_sets(0);
    let memory = lamp.memory();
    let mut host = host(lamp, &Setup::default());
    host.run(secs(3), Some(&picture(20, 0).0));
    host.world.fake.deaf_to_colour = 4;
    host.wants(Want::Left(End::PutBack));
    host.run(secs(15), None);
    assert!(!host.life.owes());
    assert_eq!(host.world.fake.memory(), memory);
}

/// A lamp keeps its colour in white only as near as it can.
#[test]
fn another_white_than_the_one_asked_for_will_do() {
    let mut world = World::new(Lamp::new(H619A));
    let opened = open::<Govee, _>(&mut world, &Setup::default()).unwrap();
    (world.fake.whitest, world.fake.now.colour) = (6500, [0; 3]);
    let mut session = opened.lane.end().0;
    let before = Before(json!({
        "onOff": 1, "color": { "r": 0, "g": 0, "b": 0 }, "colorTemInKelvin": 9000,
    }));
    let left =
        world.script(|link| Govee::leave(link, Some(&before), Some(&mut session), End::PutBack));
    assert_eq!((left, world.fake.now.kelvin), (Ok(()), 6500));
}

/// The lamp is painted black while it streams. A person who switches it off, and later on again, finds
/// it black.
#[test]
fn a_lamp_that_a_person_switched_off_keeps_its_colour() {
    let mut lamp = Lamp::new(H619A);
    lamp.user_sets(0);
    let own = lamp.now;
    let mut host = host(lamp, &Setup::default());
    host.run(secs(5), Some(&picture(20, 0).0));
    host.world.fake.user_sets(2);
    host.run(secs(15), Some(&picture(20, 0).0));
    assert_eq!(host.life.state(), State::Taken);
    assert!(host.world.fake.now == Stored { on: false, ..own });
}

/// A lamp that is not ours, or not there, is not told anything by `look`.
#[test]
fn a_stream_is_ended_by_look_only_where_we_owe_the_lamp_its_end() {
    let mut lamp = Lamp::new(H6022);
    lamp.armed = true;
    let mut world = World::new(lamp);
    let read = world.script(|link| Govee::look(link, &Setup::default()));
    assert_eq!(read.err(), Some(Trouble::Unheard));
    assert!(world.fake.armed);

    let owed = Setup {
        before: Some(Before(json!({ "onOff": 1 }))),
        ..Setup::default()
    };
    world.dead = true;
    let read = world.script(|link| Govee::look(link, &owed));
    assert_eq!(read.err(), Some(Trouble::Silent));
}

/// What a firewall without a rule for port 4002 looks like: the search is answered and nothing else.
#[test]
fn a_lamp_behind_a_firewall_is_found_and_not_heard() {
    let mut lamp = Lamp::new(H619A);
    lamp.blocked = true;
    let mut world = World::new(lamp);
    assert!(Govee::met(&world.seek().unwrap()).is_some());
    let read = world.script(|link| Govee::look(link, &Setup::default()));
    assert_eq!(read.err(), Some(Trouble::Unheard));
}

#[test]
fn a_search_reply_is_believed_only_in_what_it_can_say() {
    let met = |data: Value| {
        Govee::met(
            json!({ "msg": { "cmd": "scan", "data": data } })
                .to_string()
                .as_bytes(),
        )
    };
    let told = met(json!({ "device": "AA:BB", "sku": "H6056" })).unwrap();
    assert_eq!(told.identity.as_deref(), Some("aa:bb"));
    assert_eq!(told.model.as_deref(), Some("H6056"));
    assert_eq!(met(json!({ "sku": "H6056", "ip": "10.0.0.1" })), None);
    assert_eq!(met(json!({ "device": "" })), None);
    assert_eq!(met(json!({ "device": "A".repeat(60_000) })), None);
    assert_eq!(met(json!({ "device": 7 })), None);
    let odd = met(json!({ "device": "AA:BB", "sku": "x".repeat(60_000) })).unwrap();
    assert_eq!(odd.model, None);
    let deep = format!(r#"{{"msg":{}"#, "[".repeat(60_000));
    assert_eq!(Govee::met(deep.as_bytes()), None);
}

/// `Before` goes to disk, and holds nothing of an answer that was not understood.
#[test]
fn a_strange_state_is_not_kept() {
    struct Odd(Value);
    impl Fake for Odd {
        fn hear(&mut self, _: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
            let message: Value = serde_json::from_slice(bytes).unwrap();
            let answer = json!({ "msg": { "cmd": message["msg"]["cmd"], "data": self.0 } });
            vec![answer.to_string().into()]
        }
        fn shows(&self) -> Vec<[u8; 3]> {
            vec![]
        }
        fn tells_a_person(&self, _: u8) -> bool {
            false
        }
    }
    let read = |data: Value| World::new(Odd(data)).script(|link| Govee::look(link, &by_hand(5)));
    let long = json!({ "onOff": 1, "color": { "r": "x".repeat(50_000) }, "more": [1, 2] });
    let look = read(long).ok().unwrap();
    assert_eq!(look.before, Some(Before(json!({ "onOff": 1 }))));
    assert_eq!(look.streaming, None);
    for data in [
        json!({}),
        json!({ "onOff": "1" }),
        json!({ "onOff": -1 }),
        Value::Null,
    ] {
        assert_eq!(read(data).err(), Some(Trouble::Silent));
    }
}

/// None of these says that the lamp is no longer ours.
#[test]
fn a_damaged_mode_is_no_news() {
    let mut session = look(Lamp::new(H619A), &Setup::default())
        .ok()
        .unwrap()
        .session;
    let mut news = |data: Value| {
        let bytes = json!({ "msg": { "cmd": "status", "data": data } }).to_string();
        Govee::heard(&mut session, &Heard::Message(bytes.as_bytes()))
    };
    // A wrong sum, no base64, too short, too long, another opcode, none at all.
    for pt in ["uwABsgAJ", "?", "uwAB", "uwABsgAIAAA=", "uwABsQAI", ""] {
        assert_eq!(news(json!({ "onOff": 1, "pt": pt })), News::Alive, "{pt}");
    }
    for data in [Value::Null, json!([]), json!({ "onOff": "0" })] {
        assert_eq!(news(data), News::Alive);
    }
    assert_eq!(news(json!({ "pt": "uwABsgAI" })), News::SessionLost);
}

/// A lamp that is off and does not say its colour comes on in it: painted black, it would stay so.
#[test]
fn a_colour_that_cannot_be_read_is_not_painted_over() {
    let lamp = || {
        let mut lamp = Lamp::new(H619A);
        lamp.user_sets(2);
        lamp
    };
    for colour in [
        Value::Null,
        json!({ "r": 1, "g": 2 }),
        json!({ "r": 1, "g": 2, "b": 256 }),
    ] {
        let before = Before(json!({ "onOff": 0, "color": colour, "colorTemInKelvin": 0 }));
        let mut world = World::new(lamp());
        let (own, light) = (world.fake.now.colour, picture(20, 0).0);
        let look = world.script(|link| Govee::look(link, &Setup::default()));
        let mut session = look.ok().unwrap().session;
        world
            .script(|link| Govee::enter(link, Some(&before), &mut session))
            .unwrap();
        assert!(world.fake.armed && light.len() == world.fake.zones.len());
        world
            .script(|link| Govee::leave(link, Some(&before), Some(&mut session), End::PutBack))
            .unwrap();
        assert_eq!((world.fake.now.on, world.fake.now.colour), (false, own));
    }
}
