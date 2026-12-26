use lights::driver::*;
use lights::drivers::wiz::Wiz;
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
