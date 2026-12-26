use base64::{engine::general_purpose::STANDARD, Engine};
use lights::driver::*;
use lights::drivers::twinkly::Twinkly;
use lights::light::{Profile, Rgbx8, Row};
use lights::rounding::{Rounding, NEUTRAL};
use lights::sim::*;
use serde_json::{json, Value};

/// A string as the community's description and recordings of a real one show it. A login ends the one
/// before it, runs out, and is forgotten without power. Without frames it goes back to its movie. A
/// frame of another version or length is not shown.
#[derive(Clone)]
struct Lights {
    count: usize,
    firmware: &'static str,
    /// The description says its firmware is told without a login, and not every program agrees.
    firmware_is_told: bool,
    /// `None`: the first generation, which counts its uptime in seconds.
    family: Option<&'static str>,
    white: bool,
    more: Value,
    map: Option<Value>,
    /// The token of its first login. The last byte goes up with each.
    first_token: [u8; 8],
    logins: u8,
    signed_in: Option<Duration>,
    verified: bool,
    /// Seconds a login counts.
    login: u64,
    /// Without a value they start with the next question.
    started: Option<Duration>,
    ran: Duration,
    mode: String,
    has_movie: bool,
    effect: u64,
    brightness: u64,
    last_frame: Duration,
    shown: Vec<[u8; 3]>,
    asked: Vec<&'static str>,
}

impl Lights {
    fn new() -> Self {
        Self {
            count: 4,
            firmware: "2.7.1",
            firmware_is_told: true,
            family: Some("F"),
            white: false,
            more: json!({}),
            map: None,
            first_token: [1; 8],
            logins: 0,
            signed_in: None,
            verified: false,
            login: 14_400,
            started: Some(secs(0)),
            ran: secs(3600),
            mode: "movie".into(),
            has_movie: true,
            effect: 2,
            brightness: 60,
            last_frame: secs(0),
            shown: vec![[9; 3]; 4],
            asked: vec![],
        }
    }
    fn of(firmware: &'static str, family: Option<&'static str>, count: usize) -> Self {
        Self {
            firmware,
            family,
            count,
            shown: vec![[9; 3]; count],
            ..Self::new()
        }
    }
    fn token(&self) -> [u8; 8] {
        let mut token = self.first_token;
        token[7] = token[7].wrapping_add(self.logins.wrapping_sub(1));
        token
    }
    fn is_signed_in(&self, now: Duration) -> bool {
        self.verified && self.signed_in.is_some_and(|at| now < at + secs(self.login))
    }
    /// Where the lights of this datagram begin, how many bytes each has, and the bytes.
    fn read<'a>(&self, frame: &'a [u8]) -> Option<(usize, usize, &'a [u8])> {
        let each = if self.white { 4 } else { 3 };
        let whole = self.count * each;
        let (first, head, length) = match (self.family, self.firmware) {
            (None, _) => (
                (frame[0] == 1 && usize::from(frame[9]) == self.count),
                10,
                whole,
            ),
            (_, "2.4.6") => (frame[0] == 2 && frame[9] == 0, 10, whole),
            _ => {
                let begin = usize::from(*frame.get(11)?) * 900;
                let right = frame[0] == 3 && frame[9..11] == [0, 0] && begin < whole;
                right.then_some(())?;
                let light = &frame[12..];
                let right = light.len() == (whole - begin).min(900);
                return right.then_some((begin / each, each, light));
            }
        };
        (first && frame.len() == head + length).then(|| (0, each, &frame[head..]))
    }
}

impl Fake for Lights {
    fn sight(&self) -> Vec<u8> {
        b"\x17\x01\xa8\xc0OKTwinkly_33AAFF\0".to_vec()
    }
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        self.rest(now);
        if bytes[1..9] != self.token() || !self.is_signed_in(now) || self.mode != "rt" {
            return vec![];
        }
        if let Some((first, each, light)) = self.read(bytes) {
            self.last_frame = now;
            for (shown, light) in self.shown[first..].iter_mut().zip(light.chunks(each)) {
                let (white, colour) = if each == 4 {
                    (light[0], &light[1..])
                } else {
                    (0, light)
                };
                *shown = [0, 1, 2].map(|channel: usize| colour[channel].saturating_add(white));
            }
        }
        vec![]
    }
    fn request(&mut self, now: Duration, request: &Request) -> (u16, Value) {
        self.rest(now);
        self.asked.push(request.path);
        let fine = json!({ "code": 1000 });
        if request.path == "/xled/v1/login" {
            self.logins = self.logins.wrapping_add(1);
            (self.signed_in, self.verified) = (Some(now), false);
            return (
                200,
                json!({
                    "authentication_token": STANDARD.encode(self.token()),
                    "authentication_token_expires_in": self.login,
                    "challenge-response": "4c9873e7297758e935ff5be0783b67608567cb22", "code": 1000,
                }),
            );
        }
        if request.path == "/xled/v1/gestalt" {
            let up = self.ran + now - *self.started.get_or_insert(now);
            let up = if self.family.is_none() {
                u128::from(up.as_secs())
            } else {
                up.as_millis()
            };
            let mut about = json!({
                "product_name": "Twinkly", "product_code": "TWS250STP-B",
                "device_name": "Twinkly_ABCDEF", "uptime": up.to_string(),
                "number_of_led": self.count, "frame_rate": 20, "code": 1000,
                "led_profile": if self.white { "RGBW" } else { "RGB" },
            });
            if let Some(family) = self.family {
                about["fw_family"] = json!(family);
            }
            for (key, value) in self.more.as_object().unwrap() {
                about[key] = value.clone();
            }
            return (200, about);
        }
        let ours = Some(("X-Auth-Token", STANDARD.encode(self.token())));
        if request.path == "/xled/v1/verify" && request.header == ours {
            self.verified = true;
            return (200, fine);
        }
        if request.path == "/xled/v1/fw/version" && self.firmware_is_told {
            return (200, json!({ "version": self.firmware, "code": 1000 }));
        }
        if request.header != ours || !self.is_signed_in(now) {
            return (401, Value::Null);
        }
        let done = match (request.path, &request.body) {
            ("/xled/v1/fw/version", None) => json!({ "version": self.firmware, "code": 1000 }),
            ("/xled/v1/led/mode", None) => {
                json!({ "mode": self.mode, "shop_mode": 0, "code": 1000 })
            }
            ("/xled/v1/led/mode", Some(body)) => {
                let mode = body["mode"].as_str().unwrap();
                if mode == "movie" && !self.has_movie {
                    return (200, json!({ "code": 1104 }));
                }
                (self.mode, self.last_frame) = (mode.into(), now);
                fine
            }
            // As recorded: asked for an effect_id, it answers with a preset_id.
            ("/xled/v1/led/effects/current", None) => {
                json!({ "preset_id": self.effect, "code": 1000 })
            }
            ("/xled/v1/led/effects/current", Some(body)) => {
                self.effect = body["effect_id"].as_u64().unwrap();
                fine
            }
            ("/xled/v1/led/out/brightness", None) => {
                json!({ "value": self.brightness, "mode": "enabled", "code": 1000 })
            }
            ("/xled/v1/led/out/brightness", Some(body)) => {
                assert_eq!(
                    (&body["type"], &body["mode"]),
                    (&json!("A"), &json!("enabled"))
                );
                self.brightness = body["value"].as_u64().unwrap();
                fine
            }
            ("/xled/v1/led/layout/full", None) => match &self.map {
                Some(map) => map.clone(),
                None => return (404, Value::Null),
            },
            other => panic!("{other:?}"),
        };
        (200, done)
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        let shown = match self.mode.as_str() {
            "off" => vec![[0; 3]; self.count],
            "rt" => self.shown.clone(),
            _ => vec![[90; 3]; self.count],
        };
        let dim = |v: u8| (u64::from(v) * self.brightness / 100) as u8;
        shown.into_iter().map(|rgb| rgb.map(dim)).collect()
    }
    fn memory(&self) -> String {
        format!("{} {} {}", self.mode, self.effect, self.brightness)
    }
    /// By voice, which needs no login here, and with a brightness of its own. The button leaves the
    /// brightness as it is: that has a test below.
    fn user_sets(&mut self, which: u8) {
        self.mode = ["movie", "effect", "off"][usize::from(which)].into();
        (self.effect, self.brightness) = (7, 40 + u64::from(which));
    }
    fn restart(&mut self) {
        self.mode = "movie".into();
        (self.signed_in, self.started, self.ran) = (None, None, secs(0));
    }
    fn tells_a_person(&self, which: u8) -> bool {
        which > 0
    }
    fn logins(&self) -> u32 {
        self.logins.into()
    }
}

impl Lights {
    /// Nobody has said how long they wait for a frame.
    fn rest(&mut self, now: Duration) {
        if self.mode == "rt" && now > self.last_frame + secs(45) {
            self.mode = "movie".into();
        }
    }
}

#[test]
fn it_conforms() {
    conform::<Twinkly, _>(Lights::new, &Setup::default());
}

fn look(lights: Lights, setup: &Setup) -> Outcome<Look<<Twinkly as Driver>::Session>> {
    Twinkly::look(&mut World::new(lights), setup)
}

/// The first frame, in bytes as they are given: nothing here is corrected.
fn packets(lights: Lights, colours: &[[u8; 3]]) -> Vec<Vec<u8>> {
    let profile = Profile {
        white_led: lights.white.then_some(NEUTRAL),
        ..Profile::LINEAR
    };
    let mut session = look(lights, &Setup::default()).unwrap().session;
    let light: Vec<[f32; 3]> = colours
        .iter()
        .map(|rgb| rgb.map(|v| f32::from(v) / 255.0))
        .collect();
    let mut row: Row<Rgbx8> = Row::new(light.len(), &profile);
    row.settle(&light, 1.0, &profile, Rounding::Drawn);
    let frame = Frame {
        light: row.values(),
        level: 1.0,
        seq: 0,
        cut: false,
    };
    let mut out = Out::default();
    Twinkly::frame(&mut session, &frame, &mut out);
    out.packets().to_vec()
}

/// The token of a recorded login, "MCIGBF1qJlg=", and the frames its project (xled, MIT) expects for
/// it in each version: 250 lights of one colour.
#[test]
fn the_frames_of_another_project_come_out_the_same() {
    let token = [0x30, 0x22, 0x06, 0x04, 0x5d, 0x6a, 0x26, 0x58];
    for (firmware, family, colour, head) in [
        ("1.99.24", None, [230, 170, 0], &[1][..]),
        ("2.4.6", Some("F"), [100, 255, 0], &[2]),
        ("2.7.1", Some("F"), [230, 85, 0], &[3]),
    ] {
        let mut lights = Lights::of(firmware, family, 250);
        lights.first_token = token;
        let sent = packets(lights, &[colour; 250]);
        let mut expected = head.to_vec();
        expected.extend(token);
        expected.extend(match head[0] {
            1 => &[0xfa][..],
            2 => &[0],
            _ => &[0, 0, 0],
        });
        expected.extend([colour; 250].concat());
        assert_eq!(sent, [expected]);
    }
}
