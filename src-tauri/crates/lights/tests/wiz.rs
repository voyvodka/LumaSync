use lights::driver::*;
use lights::drivers::wiz::Wiz;
use lights::life::{State, Want};
use lights::light::{Profile, Rgb8, Row};
use lights::rounding::Rounding;
use lights::sim::*;
use serde_json::{json, Value};

/// It answers as the bulbs recorded for pywizlight (MIT) do. It refuses what makes no
/// sense for a light, and all orders once it is locked; on the firmware that hangs, it is gone after an
/// off.
struct Bulb {
    pilot: Value,
    module: Value,
    model: Option<Value>,
    lowest: u64,
    /// A colour alone switches it on.
    relights: bool,
    /// A scene it can report and does not take.
    refuses: Option<u64>,
    locked: bool,
    firmware: &'static str,
    hung: bool,
    orders: u32,
}

impl Bulb {
    fn new() -> Self {
        Self {
            pilot: json!({
                "mac": "A8BB50AABBCC", "rssi": -62, "src": "udp", "state": true, "sceneId": 0,
                "r": 10, "g": 20, "b": 30, "c": 0, "w": 0, "temp": 0, "dimming": 40,
            }),
            module: json!("ESP01_SHRGB_03"),
            model: None,
            lowest: 10,
            relights: true,
            refuses: None,
            locked: false,
            firmware: "1.35.0",
            hung: false,
            orders: 0,
        }
    }

    /// As pywizlight's README has a bulb that follows the day's schedule in the vendor's app.
    fn on_a_schedule() -> Self {
        let recorded = r#"{"mac":"A8BB50AABBCC","rssi":-63,"src":"","state":true,"sceneId":14,
            "speed":100,"dimming":100,"schdPsetId":9}"#;
        Self {
            pilot: serde_json::from_str(recorded).unwrap(),
            ..Self::new()
        }
    }

    fn named(module: Value) -> Self {
        Self {
            module,
            ..Self::new()
        }
    }

    /// `None`: it does not take that.
    fn obey(&mut self, params: &Value) -> Option<()> {
        let params = params.as_object()?;
        let within = |key: &str, low: u64, high: u64| {
            let value = params.get(key).map(|value| value.as_u64());
            value.is_none_or(|value| value.is_some_and(|value| (low..=high).contains(&value)))
        };
        let sound = ["r", "g", "b", "c", "w"]
            .iter()
            .all(|key| within(key, 0, 255))
            && within("dimming", self.lowest, 100)
            && within("temp", 1000, 10_000)
            && within("sceneId", 1, 1000)
            && params.get("state").is_none_or(Value::is_boolean);
        sound.then_some(())?;
        let scene = params.get("sceneId").and_then(Value::as_u64);
        if scene.is_some() && scene == self.refuses {
            return None;
        }
        let kinds = [
            ("r", "sceneId temp"),
            ("temp", "sceneId r g b"),
            ("sceneId", "temp r g b"),
        ];
        if let Some((_, gone)) = kinds.iter().find(|(kind, _)| params.contains_key(*kind)) {
            for key in gone.split(' ') {
                self.pilot[key] = json!(0);
            }
        }
        for (key, value) in params {
            self.pilot[key] = value.clone();
        }
        // The number pywizlight has for the schedule: which light that is now is the bulb's to say.
        if scene == Some(1000) {
            for (key, value) in [
                ("sceneId", 14),
                ("speed", 100),
                ("dimming", 100),
                ("schdPsetId", 9),
            ] {
                self.pilot[key] = json!(value);
            }
        } else if kinds.iter().any(|(kind, _)| params.contains_key(*kind)) {
            self.pilot.as_object_mut()?.remove("schdPsetId");
        }
        if !params.contains_key("state") && self.relights {
            self.pilot["state"] = json!(true);
        }
        self.hung = self.firmware == "1.39.1" && self.pilot["state"] == false;
        Some(())
    }
}

impl Fake for Bulb {
    fn sight(&self) -> Vec<u8> {
        json!({ "method": "getPilot", "env": "pro", "result": self.pilot })
            .to_string()
            .into()
    }
    fn hear(&mut self, _: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        let ask: Value = serde_json::from_slice(bytes).unwrap();
        if self.hung {
            return vec![];
        }
        let method = ask["method"].as_str().unwrap();
        let refuses = |code: i64| json!({ "code": code, "message": "" });
        let (key, said) = match method {
            "getPilot" => return vec![self.sight()],
            "getSystemConfig" => {
                let mut system = json!({ "mac": "a8bb50aabbcc", "fwVersion": self.firmware });
                if !self.module.is_null() {
                    system["moduleName"] = self.module.clone();
                }
                ("result", system)
            }
            "getModelConfig" => match &self.model {
                Some(model) => ("result", model.clone()),
                None => ("error", refuses(-32601)),
            },
            "setPilot" => {
                self.orders += 1;
                if self.locked || self.obey(&ask["params"]).is_none() {
                    ("error", refuses(-32602))
                } else {
                    ("result", json!({ "success": true }))
                }
            }
            other => panic!("{other}"),
        };
        vec![json!({ "method": method, "env": "pro", key: said })
            .to_string()
            .into()]
    }
    /// The lowest level with colour 0 is taken for dark.
    fn shows(&self) -> Vec<[u8; 3]> {
        if self.pilot["state"] == false {
            return vec![[0; 3]];
        }
        if self.pilot["sceneId"] != 0 || self.pilot["temp"] != 0 {
            return vec![[200; 3]];
        }
        let dimming = self.pilot["dimming"].as_f64().unwrap_or(100.0) / 100.0;
        let channel = |key: &str| self.pilot[key].as_f64().unwrap_or(0.0) * dimming;
        vec![["r", "g", "b"].map(|key| channel(key).round() as u8)]
    }
    fn memory(&self) -> String {
        // What it does not report is what it is not in.
        [
            "state",
            "sceneId",
            "r",
            "g",
            "b",
            "temp",
            "dimming",
            "schdPsetId",
        ]
        .map(|key| match &self.pilot[key] {
            Value::Null => "0".to_owned(),
            value => value.to_string(),
        })
        .join(",")
    }
    fn refuse(&mut self) -> bool {
        self.locked = true;
        true
    }
    fn user_sets(&mut self, which: u8) {
        let set = match which {
            0 => json!({ "state": true, "r": 200, "g": 0, "b": 100, "dimming": 55 }),
            1 => json!({ "state": true, "sceneId": 5, "dimming": 70 }),
            _ => json!({ "state": false }),
        };
        self.obey(&set).unwrap();
    }
    fn tells_a_person(&self, which: u8) -> bool {
        which == 2 && !self.relights
    }
    /// Our last colour: whether a colour alone switches a bulb on is not known, so it gets none.
    fn keeps_ours(&self, _: u8, which: u8) -> bool {
        which == 2
    }
    /// It wakes in a light of its own.
    fn restart(&mut self) {
        let set = json!({ "state": true, "sceneId": 11, "dimming": 100 });
        self.obey(&set).unwrap();
    }
}

#[test]
fn it_conforms() {
    conform::<Wiz, _>(Bulb::new, &Setup::default());
}

/// Whether a colour alone switches a bulb on is not known, so both have to work.
#[test]
fn a_bulb_that_stays_off_conforms() {
    let bulb = || Bulb {
        relights: false,
        ..Bulb::new()
    };
    conform::<Wiz, _>(bulb, &Setup::default());
}

#[test]
fn a_bulb_in_white_conforms() {
    let bulb = || {
        let mut bulb = Bulb::new();
        bulb.obey(&json!({ "temp": 2700, "dimming": 80 })).unwrap();
        bulb
    };
    conform::<Wiz, _>(bulb, &Setup::default());
}

#[test]
fn a_bulb_on_a_schedule_conforms() {
    conform::<Wiz, _>(Bulb::on_a_schedule, &Setup::default());
}

/// It reports a scene that it does not take: a gradient lamp its segments, or a bulb the schedule. That
/// is no locked bulb, however late its answers are, and an Off still ends dark.
#[test]
fn a_scene_it_does_not_take_back_does_not_lock_it() {
    let gradient = || {
        let mut bulb = Bulb::new();
        bulb.obey(&json!({ "sceneId": 258, "dimming": 100 }))
            .unwrap();
        bulb.refuses = Some(258);
        bulb
    };
    let schedule = || Bulb {
        refuses: Some(1000),
        ..Bulb::on_a_schedule()
    };
    for bulb in [gradient, schedule] {
        for (delay, double) in [(12, false), (700, true)] {
            let mut host = Host::<Wiz, _>::new(bulb(), &Setup::default());
            (host.world.delay, host.world.double) = (ms(delay), double);
            host.wants(Want::Lit);
            // The answers to the first questions are over when the picture comes.
            host.run(secs(5), None);
            host.run(secs(8), Some(&[[1.0; 3]]));
            assert_eq!(host.life.state(), State::Lit, "{delay}");
            assert_eq!(host.world.fake.shows(), [[255; 3]]);
            host.wants(Want::Left(End::Dark));
            host.run(secs(12), None);
            assert_eq!(host.world.fake.pilot["state"], false, "{delay}");
            assert!(!host.life.owes());
        }
        let mut host = Host::<Wiz, _>::new(bulb(), &Setup::default());
        host.world.fake.locked = true;
        host.wants(Want::Lit);
        host.run(secs(5), Some(&[[1.0; 3]]));
        let locked = Trouble::NeedsUser(UserStep::AllowLocalControl);
        assert_eq!(host.life.state(), State::Blocked(locked));
    }

    // Without the schedule, at least what it was showing.
    let mut world = World::new(schedule());
    let mut opened = open::<Wiz, _>(&mut world, &Setup::default()).unwrap();
    world.stream(&mut opened.lane, secs(1), |_| Some(vec![[1.0; 3]]));
    close(&mut world, opened, End::PutBack).unwrap();
    assert_eq!(world.fake.pilot["sceneId"], 14);
}

fn sent(bulb: Bulb, rgb: [u8; 3]) -> Value {
    let mut row: Row<Rgb8> = Row::new(1, &Profile::LINEAR);
    let light = [rgb.map(|v| f32::from(v) / 255.0)];
    row.settle(&light, 1.0, &Profile::LINEAR, Rounding::Drawn);
    let frame = Frame {
        light: row.values(),
        level: 1.0,
        seq: 0,
        cut: false,
    };
    let mut session = Wiz::look(&mut World::new(bulb), &Setup::default())
        .unwrap()
        .session;
    let mut out = Out::default();
    Wiz::frame(&mut session, &frame, &mut out);
    serde_json::from_slice(&out.packets()[0]).unwrap()
}

/// The order as pywizlight's README (MIT) has it: `{"method":"setPilot","params":{"r":255,"g":255,
/// "b":255,"dimming":50}}`. Half of 255 is 127.5, and 128 of 255 are 50 percent.
#[test]
fn a_frame_is_the_known_order() {
    let known = r#"{"method":"setPilot","params":{"r":255,"g":255,"b":255,"dimming":50}}"#;
    let known: Value = serde_json::from_str(known).unwrap();
    assert_eq!(sent(Bulb::new(), [128, 128, 128]), known);
}

#[test]
fn half_an_orange_is_a_full_orange_dimmed() {
    let params = json!({ "r": 255, "g": 128, "b": 0, "dimming": 50 });
    assert_eq!(
        sent(Bulb::new(), [128, 64, 0]),
        json!({ "method": "setPilot", "params": params })
    );
}

/// Five percent of red. One bulb goes down to 1 percent and says so, the other stops at 10: there the
/// colour is half as strong.
#[test]
fn a_tone_under_the_lowest_brightness_gets_darker_all_the_same() {
    let deep = |lowest: u64| Bulb {
        model: Some(json!({ "minDimLevel": lowest })),
        lowest,
        ..Bulb::new()
    };
    let params = |bulb: Bulb| sent(bulb, [13, 0, 0])["params"].clone();
    assert_eq!(
        params(deep(1)),
        json!({ "r": 255, "g": 0, "b": 0, "dimming": 5 })
    );
    let expected = json!({ "r": 130, "g": 0, "b": 0, "dimming": 10 });
    assert_eq!(params(deep(10)), expected);
    assert_eq!(params(Bulb::new()), expected);
    for nonsense in [json!(0), json!(101), json!(-1), json!("1")] {
        let bulb = Bulb {
            model: Some(json!({ "minDimLevel": nonsense })),
            ..Bulb::new()
        };
        assert_eq!(params(bulb), expected);
    }
}

/// The same search finds them, and an order could switch the socket on.
#[test]
fn what_has_no_colour_gets_no_order() {
    let kinds = [
        ("ESP10_SOCKET_06", false),
        ("ESP05_SHDW_21", false),
        ("ESP21_SHTW_01", false),
        ("ESP03_FANDIMS_31", false),
        ("INVALID", false),
        ("ESP20_DHRGB_01", true),
        ("ESP25_MHORGB_01", true),
        ("ESP03_SHRGB3_01ABI", true),
    ];
    for (module, colour) in kinds {
        let mut host = Host::<Wiz, _>::new(Bulb::named(json!(module)), &Setup::default());
        host.wants(Want::Lit);
        host.run(secs(3), Some(&[[0.5; 3]]));
        if colour {
            assert_eq!(host.life.state(), State::Lit, "{module}");
        } else {
            let refused = State::Blocked(Trouble::Unsupported);
            assert_eq!(host.life.state(), refused, "{module}");
            assert_eq!(host.world.fake.orders, 0, "{module}");
        }
    }

    let nameless = |r: Value| {
        let mut bulb = Bulb::named(Value::Null);
        bulb.pilot["r"] = r;
        Wiz::look(&mut World::new(bulb), &Setup::default()).err()
    };
    assert_eq!(nameless(json!(3)), None);
    assert_eq!(nameless(Value::Null), Some(Trouble::Unsupported));
}

/// The state in pywizlight's tests: off, and every kind of light it is not in reported as zero.
#[test]
fn a_recorded_bulb_is_opened_and_put_back() {
    let recorded = r#"{"mac":"ABCABCABCABC","rssi":-62,"src":"udp","state":false,"sceneId":0,
        "r":255,"g":127,"b":0,"c":0,"w":0,"temp":0,"dimming":13}"#;
    let mut bulb = Bulb::new();
    bulb.pilot = serde_json::from_str(recorded).unwrap();
    let memory = bulb.memory();
    let mut host = Host::<Wiz, _>::new(bulb, &Setup::default());
    host.wants(Want::Lit);
    host.run(secs(3), Some(&[[0.0, 1.0, 0.0]]));
    assert_eq!(host.life.state(), State::Lit);
    host.wants(Want::Left(End::PutBack));
    host.run(secs(3), None);
    assert!(!host.life.owes());
    assert_eq!(host.world.fake.memory(), memory);
}

#[test]
fn a_locked_bulb_never_counts_as_lit() {
    let locked = State::Blocked(Trouble::NeedsUser(UserStep::AllowLocalControl));
    let mut host = Host::<Wiz, _>::new(Bulb::new(), &Setup::default());
    host.world.fake.locked = true;
    host.wants(Want::Lit);
    host.run(secs(3), Some(&[[0.5; 3]]));
    assert_eq!(host.life.state(), locked);

    let mut host = Host::<Wiz, _>::new(Bulb::new(), &Setup::default());
    host.wants(Want::Lit);
    host.run(secs(3), Some(&[[0.5; 3]]));
    assert_eq!(host.life.state(), State::Lit);
    host.world.fake.locked = true;
    host.run(secs(3), Some(&[[0.7; 3]]));
    assert_eq!(host.life.state(), locked);
}

/// Back from a short power cut it is asked before the next frame has arrived, and says it plays a
/// scene. Nobody chose that.
#[test]
fn the_light_after_a_power_cut_is_no_person() {
    for after in 0..100 {
        let mut host = Host::<Wiz, _>::new(Bulb::new(), &Setup::default());
        host.wants(Want::Lit);
        host.run(secs(3) + ms(50 * after), Some(&[[1.0; 3]]));
        host.world.dead = true;
        host.run(secs(6), Some(&[[1.0; 3]]));
        host.world.dead = false;
        host.world.fake.restart();
        host.run(secs(7), Some(&[[1.0; 3]]));
        assert_eq!(host.life.state(), State::Lit, "{after}");
        assert_eq!(host.world.fake.shows(), [[255; 3]], "{after}");
    }
}

/// A bulb that is off says yes to every frame of the film, and a yes comes in between two answers that say
/// that it is off.
#[test]
fn a_bulb_switched_off_in_the_middle_of_a_film_is_noticed() {
    for after in 0..100 {
        let bulb = Bulb {
            relights: false,
            ..Bulb::new()
        };
        let mut host = Host::<Wiz, _>::new(bulb, &Setup::default());
        (host.film, host.world.delay) = (true, ms(150));
        host.wants(Want::Lit);
        host.run(secs(8) + ms(50 * after), Some(&[[1.0; 3]]));
        assert_eq!(host.life.state(), State::Lit);
        host.world.fake.user_sets(2);
        host.world.sent.clear();
        host.run(secs(6), Some(&[[1.0; 3]]));
        assert_eq!(host.life.state(), State::Taken, "{after}");
        let questions = host.world.sent.iter().filter(|(_, len)| *len == 33);
        assert!(questions.count() <= 2, "{after}");
        host.wants(Want::Left(End::PutBack));
        host.run(secs(5), None);
        assert_eq!(host.world.fake.pilot["state"], false, "{after}");
    }
}

/// A late yes to the order before must not end an Off that got lost.
#[test]
fn an_off_is_read_back() {
    for luck in 0..60 {
        let mut world = World::new(Bulb::new());
        let mut opened = open::<Wiz, _>(&mut world, &Setup::default()).unwrap();
        world.stream(&mut opened.lane, secs(1), |_| Some(vec![[1.0; 3]]));
        for _ in 0..luck {
            world.luck(2);
        }
        (world.loss, world.double) = (30, true);
        if close(&mut world, opened, End::Dark).is_ok() {
            assert_eq!(world.fake.pilot["state"], false, "{luck}");
        }
    }
}

/// The bulb says yes to the last frames while it is told what it showed before us. If that order is lost,
/// their yes must not stand for it: it would keep the film's last colour, and nobody would know.
#[test]
fn a_late_yes_to_the_film_puts_nothing_back() {
    for (luck, end) in (0..60_u64).flat_map(|luck| [(luck, End::PutBack), (luck, End::Dark)]) {
        let mut world = World::new(Bulb::new());
        world.fake.user_sets(0);
        let mut opened = open::<Wiz, _>(&mut world, &Setup::default()).unwrap();
        for _ in 0..luck {
            world.luck(2);
        }
        (world.loss, world.delay) = (30, ms(150 + 4 * luck));
        let film = |now| Some(film(1, now));
        world.stream(&mut opened.lane, ms(1000 + 7 * luck), film);
        if close(&mut world, opened, end).is_ok() {
            let pilot = ["r", "g", "b", "dimming"].map(|key| world.fake.pilot[key].clone());
            assert_eq!(
                pilot,
                [200, 0, 100, 55].map(|v| json!(v)),
                "{luck}, {end:?}"
            );
            assert_eq!(world.fake.pilot["state"], end == End::PutBack);
        }
    }
}

#[test]
fn the_firmware_that_hangs_never_gets_an_off() {
    for which in 0..3 {
        for end in [End::Dark, End::PutBack] {
            let mut bulb = Bulb::new();
            bulb.user_sets(which);
            bulb.firmware = "1.39.1";
            let mut world = World::new(bulb);
            let mut opened = open::<Wiz, _>(&mut world, &Setup::default()).unwrap();
            world.stream(&mut opened.lane, secs(1), |_| Some(vec![[1.0; 3]]));
            close(&mut world, opened, end).unwrap();
            assert!(!world.fake.hung, "user state {which}, {end:?}");
        }
    }
}

/// What bulbs tell the vendor's app unasked, and answers to questions that were not ours.
#[test]
fn what_was_not_asked_changes_nothing() {
    let mut session = Wiz::look(&mut World::new(Bulb::new()), &Setup::default())
        .unwrap()
        .session;
    for noise in [
        r#"{"method":"syncPilot","env":"pro","params":{"mac":"a8bb50aabbcc","state":false,"sceneId":4}}"#,
        r#"{"method":"registration","env":"pro","result":{"mac":"a8bb50aabbcc","success":true}}"#,
        r#"{"env":"pro","error":{"code":-32700,"message":"Parse error"}}"#,
        r#"{"method":"getPilot","result":[]}"#,
        r#"{"method":"getPilot"}"#,
        r#"[{"method":"setPilot","error":{"code":-32602}}]"#,
        "null",
    ] {
        assert_eq!(Wiz::met(noise.as_bytes()), None, "{noise}");
        let news = Wiz::heard(&mut session, &Heard::Message(noise.as_bytes()));
        assert_eq!(news, News::Noise, "{noise}");
    }
}
