use base64::{engine::general_purpose::STANDARD, Engine};
use lights::driver::*;
use lights::drivers::twinkly::Twinkly;
use lights::life::{State, Want};
use lights::light::{Profile, Rgbx8, Row};
use lights::rounding::{Rounding, NEUTRAL};
use lights::shape::{CountFrom, Shape};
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
    fn with_white(count: usize) -> Self {
        Self {
            white: true,
            ..Self::of("2.8.18", Some("G"), count)
        }
    }
    fn mapped() -> Self {
        let place = |x: f64, y: f64| json!({ "x": x, "y": y, "z": 0.1 });
        let places = [
            place(-1.0, 0.0),
            place(1.0, 0.0),
            place(1.0, 1.0),
            place(-1.0, 1.0),
        ];
        Self {
            map: Some(json!({ "source": "3d", "coordinates": places, "code": 1000 })),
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

const FOUR: [[f32; 3]; 4] = [[1.0; 3]; 4];

#[test]
fn it_conforms() {
    conform::<Twinkly, _>(Lights::new, &Setup::default());
}

#[test]
fn each_generation_conforms() {
    conform::<Twinkly, _>(|| Lights::of("1.99.24", None, 12), &Setup::default());
    conform::<Twinkly, _>(|| Lights::of("2.4.6", Some("F"), 40), &Setup::default());
    conform::<Twinkly, _>(|| Lights::with_white(230), &Setup::default());
}

#[test]
fn a_mapped_light_conforms() {
    conform::<Twinkly, _>(Lights::mapped, &Setup::default());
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

/// The three parts of 750 lights stand so in the community's description.
#[test]
fn a_long_string_is_cut_at_900_bytes() {
    let sent = packets(Lights::of("2.7.1", Some("F"), 750), &[[1, 2, 3]; 750]);
    let parts: Vec<_> = sent
        .iter()
        .map(|part| (part[11], part.len() - 12))
        .collect();
    assert_eq!(parts, [(0, 900), (1, 900), (2, 450)]);
}

#[test]
fn white_goes_first() {
    let sent = packets(Lights::with_white(2), &[[10, 30, 20], [0, 0, 255]]);
    assert_eq!(sent[0][12..], [10, 0, 20, 10, 0, 0, 0, 255]);
}

/// The first eight places of a recorded map.
#[test]
fn a_map_becomes_places() {
    let recorded = r#"{"source":"3d","synthesized":false,"coordinates":[
        {"x":-0.536011,"y":0.565002,"z":-0.510254},{"x":-0.416138,"y":0.590271,"z":-0.086304},
        {"x":-0.372314,"y":0.704041,"z":-0.485962},{"x":-0.252930,"y":0.695496,"z":-0.072632},
        {"x":0.052979,"y":0.736755,"z":-0.346680},{"x":0.038086,"y":0.960022,"z":-0.043457},
        {"x":0.152954,"y":0.916748,"z":-0.189697},{"x":0.267822,"y":0.873474,"z":-0.336060}],"code":1000}"#;
    let mapped = || {
        let mut lights = Lights::of("2.7.1", Some("F"), 8);
        lights.map = Some(serde_json::from_str(recorded).unwrap());
        lights
    };
    let found = look(mapped(), &Setup::default()).unwrap();
    assert!(!found.to_scale, "the user has to stretch it");
    let Shape::Surface { cells } = found.shape else {
        panic!("no places");
    };
    for (at, x, y) in [(0, -1.0, -0.5), (5, 0.428_398, 0.5), (7, 1.0, 0.280_902)] {
        let cell = cells[at];
        assert!(
            (cell.x - x).abs() < 1e-4 && (cell.y - y).abs() < 1e-4,
            "{cell:?}"
        );
    }

    // Hung round a screen it is a chain, whatever the map says.
    let by_hand = Setup {
        zones: Some(8),
        ..Setup::default()
    };
    let look = look(mapped(), &by_hand).unwrap();
    assert_eq!(
        (look.shape, look.count_from),
        (Shape::Chain { zones: 8 }, CountFrom::User)
    );
}

#[test]
fn a_map_that_cannot_be_right_is_a_chain() {
    let place = json!({ "x": 0.5, "y": 0.5 });
    for (source, places) in [
        (
            "linear",
            json!([{ "x": 0, "y": 0 }, { "x": 1, "y": 0 }, { "x": 2, "y": 0 }, { "x": 3, "y": 0 }]),
        ),
        ("3d", json!([place, { "x": 0, "y": 0 }])),
        ("3d", json!([place, place, place, place])),
        ("3d", json!([place, place, place, { "x": 0.1 }])),
        (
            "3d",
            json!([place, place, place, { "x": 1e308, "y": -1e308 }, { "x": -1e308, "y": 0 }]),
        ),
        ("3d", json!("?")),
    ] {
        let mut lights = Lights::new();
        lights.map = Some(json!({ "source": source, "coordinates": places, "code": 1000 }));
        let shape = look(lights, &Setup::default()).unwrap().shape;
        assert_eq!(shape, Shape::Chain { zones: 4 }, "{places}");
    }
}

/// The app reads no answer of more than 64 kB, and the lights are lit all the same.
#[test]
fn a_map_that_is_too_long_is_a_chain() {
    let shape = |count: usize| {
        let place = |at: usize| json!({ "x": at as f64 / 7.0, "y": 0.123_456_789, "z": 0.1 });
        let places: Vec<Value> = (0..count).map(place).collect();
        let mut lights = Lights::of("2.7.1", Some("F"), count);
        lights.map = Some(json!({ "source": "3d", "coordinates": places, "code": 1000 }));
        look(lights, &Setup::default()).unwrap().shape
    };
    assert!(matches!(shape(600), Shape::Surface { .. }));
    assert_eq!(shape(1500), Shape::Chain { zones: 1500 });
}

/// Without a login: it would throw the vendor's app out for nothing.
#[test]
fn what_cannot_be_lit_one_by_one_is_refused_before_the_login() {
    for (key, value) in [
        ("product_code", "TWPROCTRL"),
        ("product_code", "TMD01USB"),
        ("product_code", "TW105GEUP06"),
        ("led_profile", "AWW"),
        ("led_profile", "RBW"),
    ] {
        let mut world = World::new(Lights::new());
        world.fake.more[key] = json!(value);
        let look = Twinkly::look(&mut world, &Setup::default());
        assert_eq!(look.err(), Some(Trouble::Unsupported), "{value}");
        assert_eq!(world.fake.logins, 0);
    }
}

/// The first generation counts its lights in one byte, and the second cuts no frame before 2.4.14. The
/// app that updates the lights stays signed in, where they tell their firmware without a login.
#[test]
fn a_frame_that_would_not_fit_is_refused() {
    let shows = |lights: Lights| {
        let refusal = |told: bool| {
            let mut world = World::new(Lights {
                firmware_is_told: told,
                ..lights.clone()
            });
            let refusal = Twinkly::look(&mut world, &Setup::default()).err();
            assert!(refusal.is_none() || world.fake.logins == u8::from(!told));
            refusal
        };
        assert_eq!(refusal(true), refusal(false));
        refusal(true)
    };
    assert_eq!(shows(Lights::of("2.3.8", None, 255)), None);
    let refused = Some(Trouble::Unsupported);
    assert_eq!(shows(Lights::of("2.3.8", None, 256)), refused);
    assert_eq!(shows(Lights::of("2.4.6", Some("F"), 487)), None);
    let update = Some(Trouble::NeedsUser(UserStep::UpdateFirmware));
    assert_eq!(shows(Lights::of("2.4.6", Some("F"), 488)), update);
    assert_eq!(shows(Lights::of("2.4.14", Some("F"), 600)), None);
    assert_eq!(shows(Lights::of("2.10.0", Some("F"), 600)), None);
}

/// A family of two letters takes version 3, and is none of the first generation's.
#[test]
fn a_family_is_its_whole_name() {
    for (family, head) in [
        (Some("AB"), 3),
        (Some("F"), 3),
        (Some("D"), 1),
        (Some(""), 1),
        (None, 1),
    ] {
        let sent = packets(Lights::of("?", family, 4), &[[1, 2, 3]; 4]);
        assert_eq!(sent[0][0], head, "{family:?}");
    }
}

#[test]
fn a_frame_rate_of_one_is_not_believed() {
    for (said, gap) in [
        (json!(1), 50),
        (json!(null), 50),
        (json!(25), 40),
        (json!(9), 111),
    ] {
        let mut lights = Lights::new();
        lights.more["frame_rate"] = said;
        let pace = look(lights, &Setup::default()).unwrap().pace;
        assert_eq!(pace.gap.as_millis(), gap);
    }
}

#[test]
fn another_apps_login_is_a_person() {
    let mut host = Host::<Twinkly, _>::new(Lights::new(), &Setup::default());
    host.wants(Want::Lit);
    host.run(secs(3), Some(&FOUR));
    host.world.fake.logins += 1;
    host.run(secs(8), Some(&FOUR));
    assert_eq!(host.life.state(), State::Taken);
}

/// The button needs no login: ours still counts, and only we know that full brightness is not theirs.
/// Also after the lights had to be opened again, when what they say of themselves is ours already.
#[test]
fn a_press_on_the_button_gets_the_users_brightness_back() {
    for (mode, again) in [("effect", false), ("off", false), ("effect", true)] {
        let mut host = Host::<Twinkly, _>::new(Lights::new(), &Setup::default());
        host.wants(Want::Lit);
        host.run(secs(8), Some(&FOUR));
        if again {
            host.world.fake.mode = "movie".into();
            host.run(secs(20), Some(&FOUR));
        }
        let entered = 1 + u32::from(again);
        assert_eq!((host.world.fake.brightness, host.entered), (100, entered));
        host.world.fake.mode = mode.into();
        host.run(secs(25), Some(&FOUR));
        assert_eq!(host.life.state(), State::Taken, "{mode}, again: {again}");
        assert_eq!(host.world.fake.mode, mode);
        assert_eq!(host.world.fake.brightness, 60, "{mode}, again: {again}");
        assert_eq!(host.entered, entered);
    }
}

/// It signed in a moment ago, and we have not asked since. A put-back would sign it out again; an Off
/// is the user's own wish. Lights that do not tell their uptime count as taken here too.
#[test]
fn another_app_is_left_alone_at_the_end_too() {
    for (end, logins, mode, told) in [
        (End::PutBack, 2, "effect", true),
        (End::PutBack, 2, "effect", false),
        (End::Dark, 3, "off", true),
        (End::Dark, 3, "off", false),
    ] {
        let mut world = World::new(Lights::new());
        if !told {
            world.fake.more["uptime"] = Value::Null;
        }
        let mut opened = open::<Twinkly, _>(&mut world, &Setup::default()).unwrap();
        world.stream(&mut opened.lane, secs(2), |_| Some(FOUR.to_vec()));
        world.fake.logins += 1;
        world.fake.mode = "effect".into();
        close(&mut world, opened, end).unwrap();
        assert_eq!(
            (world.fake.logins, world.fake.mode.as_str()),
            (logins, mode)
        );
    }
}

/// Each time they are on for a little longer before they are asked, so that their uptime never looks
/// shorter than the last time.
#[test]
fn two_power_cuts_in_a_row_are_no_person() {
    let mut host = Host::<Twinkly, _>::new(Lights::new(), &Setup::default());
    host.wants(Want::Lit);
    host.run(secs(5), Some(&FOUR));
    for up in [0, 8, 16] {
        host.world.dead = true;
        host.run(secs(6), Some(&FOUR));
        host.world.dead = false;
        host.world.fake.restart();
        host.world.fake.ran = secs(up);
        host.run(secs(40), Some(&FOUR));
        assert_eq!(host.life.state(), State::Lit);
        assert_eq!(host.world.fake.shows(), [[255; 3]; 4]);
    }
}

/// Two minutes a login: the lights are signed in to again and again, and nobody took them.
#[test]
fn a_login_that_runs_out_is_renewed_in_time() {
    let mut lights = Lights::new();
    lights.login = 120;
    let mut host = Host::<Twinkly, _>::new(lights, &Setup::default());
    host.wants(Want::Lit);
    let mut dark = 0;
    for _ in 0..600 {
        host.run(secs(1), Some(&FOUR));
        dark += u32::from(!host.world.fake.is_signed_in(host.world.now));
        assert_ne!(host.life.state(), State::Taken);
    }
    assert_eq!(host.life.state(), State::Lit);
    assert_eq!((dark, host.entered), (0, 6));
}

/// Signed in to long before the first picture, so the login ends before its questions are counted.
#[test]
fn a_login_that_ran_out_is_no_person() {
    let mut lights = Lights::new();
    lights.login = 600;
    let mut host = Host::<Twinkly, _>::new(lights, &Setup::default());
    host.wants(Want::Lit);
    host.run(secs(100), None);
    for _ in 0..600 {
        host.run(secs(1), Some(&FOUR));
        assert_ne!(host.life.state(), State::Taken, "{:?}", host.world.now);
    }
    assert_eq!((host.life.state(), host.entered), (State::Lit, 2));
    assert_eq!(host.world.fake.shows(), [[255; 3]; 4]);
}

#[test]
fn an_off_signs_in_again_when_the_login_has_run_out() {
    for end in [End::Dark, End::PutBack] {
        let mut world = World::new(Lights::new());
        world.fake.user_sets(1);
        let opened = open::<Twinkly, _>(&mut world, &Setup::default()).unwrap();
        world.now += secs(14_401);
        close(&mut world, opened, end).unwrap();
        let expected = if end == End::Dark { "off" } else { "effect" };
        assert_eq!(world.fake.mode, expected);
    }
}

/// An app that ended without a word left its stream behind, and no movie was ever loaded.
#[test]
fn a_stream_found_there_ends_in_what_they_can_play() {
    for (has_movie, expected) in [(true, "movie"), (false, "effect")] {
        let mut world = World::new(Lights::new());
        world.fake.has_movie = has_movie;
        (world.fake.mode, world.fake.last_frame) = ("rt".into(), secs(1));
        let opened = open::<Twinkly, _>(&mut world, &Setup::default()).unwrap();
        close(&mut world, opened, End::PutBack).unwrap();
        assert_eq!(world.fake.mode, expected);
    }
}

#[test]
fn a_stranger_on_its_address_does_no_harm() {
    for (key, value) in [
        ("number_of_led", json!(0)),
        ("number_of_led", json!(70_000)),
        ("number_of_led", json!(-4)),
        ("number_of_led", json!(5000)),
        ("number_of_led", json!(65_535)),
        ("led_profile", json!("WWW")),
    ] {
        // A layout set by hand has its own length, and every frame still has theirs.
        for zones in [None, Some(100)] {
            let setup = Setup {
                zones,
                ..Setup::default()
            };
            let mut world = World::new(Lights::new());
            world.fake.more[key] = value.clone();
            let look = world.script(|link| Twinkly::look(link, &setup)?.checked());
            assert!(look.is_err(), "{key} {value}, {zones:?}");
        }
    }
    // Neither a login that has run out at once nor one without an end upsets the count.
    let mut lights = Lights::new();
    lights.login = 0;
    let mut session = look(lights, &Setup::default());
    assert_eq!(session.as_ref().err(), Some(&Trouble::Refused(401)));
    let mut lights = Lights::new();
    lights.login = u64::MAX / 2;
    session = look(lights, &Setup::default());
    let mut session = session.unwrap().session;
    let mode = json!({ "mode": "rt" });
    let news = Twinkly::heard(&mut session, &Heard::Reply(200, &mode));
    assert_eq!(news, News::Alive);
}
