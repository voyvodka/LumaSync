use lights::driver::*;
use lights::drivers::nanoleaf::Nanoleaf;
use lights::sim::*;
use serde_json::{json, Value};

/// Shapes: a controller, which has an id and no light, and three panels. Or the strip behind a TV.
/// Frames count only after the mode command, and one unknown id drops the whole frame.
struct Wall {
    model: &'static str,
    layout: Value,
    ids: Vec<u16>,
    mirror: i64,
    /// Its first answer lacks the state, as on some firmware.
    stateless: bool,
    on: bool,
    mode: &'static str,
    kept: &'static str,
    scene: String,
    /// What it comes back with from a power cut, if that is not what it showed before the stream.
    wakes_with: Option<&'static str>,
    hue: i64,
    ct: i64,
    level: i64,
    live: bool,
    lit: Vec<[u8; 3]>,
    revoked: bool,
}

/// Two more choices of the user's, beside the three of [`conform`].
const WHITE: u8 = 3;
const COLDER: u8 = 4;

const IDS: [u16; 3] = [17522, 22926, 58908];

fn place(id: u16, x: i64, y: i64, kind: i64) -> Value {
    json!({ "panelId": id, "x": x, "y": y, "o": 0, "shapeType": kind })
}

impl Wall {
    fn new() -> Self {
        let places = [
            place(0, 0, 0, 12),
            place(IDS[0], 301, 89, 7),
            place(IDS[1], 34, 205, 7),
            place(IDS[2], 234, 127, 7),
        ];
        Self::with("NL42", 302, &places, &IDS)
    }

    fn with(model: &'static str, turned: i64, places: &[Value], ids: &[u16]) -> Self {
        Self {
            model,
            layout: json!({
                "globalOrientation": { "value": turned },
                "layout": { "positionData": places },
            }),
            ids: ids.to_vec(),
            mirror: 0,
            stateless: false,
            on: true,
            mode: "hs",
            kept: "hs",
            scene: "*Solid*".into(),
            wakes_with: None,
            hue: 120,
            ct: 4000,
            level: 55,
            live: false,
            lit: vec![[0; 3]; ids.len()],
            revoked: false,
        }
    }

    fn about(&self) -> Value {
        let scene = if self.live {
            "*ExtControl*"
        } else {
            &self.scene
        };
        json!({
            "model": self.model, "name": "Shapes 1A2B", "serialNo": "S1",
            "state": {
                "on": { "value": self.on },
                "brightness": { "value": self.level },
                "hue": { "value": self.hue },
                "sat": { "value": 100 },
                "ct": { "value": self.ct },
                "colorMode": self.mode,
            },
            "effects": { "select": scene },
            "panelLayout": self.layout,
        })
    }
}

/// `None`: it names a light that is not there, and none of it counts.
fn records(bytes: &[u8], place: impl Fn(u16) -> Option<usize>) -> Option<Vec<(usize, [u8; 3])>> {
    let count = usize::from(u16::from_be_bytes([bytes[0], bytes[1]]));
    assert_eq!(bytes.len(), 2 + 8 * count);
    let fades: Vec<&[u8]> = bytes[2..].chunks(8).map(|record| &record[6..]).collect();
    assert!(fades.windows(2).all(|pair| pair[0] == pair[1]));
    let record = |r: &[u8]| Some((place(u16::from_be_bytes([r[0], r[1]]))?, [r[2], r[3], r[4]]));
    bytes[2..].chunks(8).map(record).collect()
}

impl Fake for Wall {
    fn sight(&self) -> Vec<u8> {
        b"name=Shapes 1A2B\nmd=NL42\nid=AA:BB:CC:DD:EE:FF\nsrcvers=9.2.0".to_vec()
    }
    fn hear(&mut self, _: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        let place = |id: u16| self.ids.iter().position(|known| *known == id);
        if let (true, true, Some(records)) = (self.live, self.on, records(bytes, place)) {
            for (at, rgb) in records {
                self.lit[at] = rgb;
            }
        }
        vec![]
    }
    fn request(&mut self, _: Duration, request: &Request) -> (u16, Value) {
        if request.path == "/api/v1/new" {
            return (200, json!({ "auth_token": "T" }));
        }
        assert!(
            request.path.starts_with("/api/v1/{token}/"),
            "the token is the app's to fill in"
        );
        if self.revoked {
            return (401, Value::Null);
        }
        let Some(body) = &request.body else {
            let mut all = self.about();
            let state = all["state"].clone();
            return match request.path.strip_prefix("/api/v1/{token}/") {
                Some("state") => (200, state),
                Some("effects/select") => (200, all["effects"]["select"].clone()),
                _ => {
                    if self.stateless {
                        all.as_object_mut().unwrap().remove("state");
                    }
                    (200, all)
                }
            };
        };
        if let Some(scene) = body["select"].as_str() {
            if scene.starts_with('*') {
                return (404, Value::Null);
            }
            (self.scene, self.live, self.mode) = (scene.into(), false, "effect");
            self.on = true;
        }
        if body["write"]["command"] == "getScreenMirrorMode" {
            return (200, json!({ "screenMirrorMode": self.mirror }));
        }
        if body["write"]["command"] == "activateScreenMirror" {
            self.mirror = body["write"]["screenMirrorMode"].as_i64().unwrap();
            (self.scene, self.live, self.mode) = ("*Emersion*".into(), false, "effect");
            self.on = true;
        }
        if body["write"]["animType"] == "extControl" {
            if !self.live {
                self.kept = self.mode;
            }
            (self.live, self.on, self.mode) = (true, true, "effect");
        }
        if let Some(on) = body["on"]["value"].as_bool() {
            self.on = on;
        }
        if let Some(level) = body["brightness"]["value"].as_i64() {
            self.level = level;
        }
        if let Some(hue) = body["hue"]["value"].as_i64() {
            (self.hue, self.live, self.mode) = (hue, false, "hs");
        }
        if let Some(ct) = body["ct"]["value"].as_i64() {
            (self.ct, self.live, self.mode) = (ct, false, "ct");
        }
        (204, Value::Null)
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        if self.on && self.live {
            self.lit.clone()
        } else {
            vec![if self.on { [9; 3] } else { [0; 3] }; self.lit.len()]
        }
    }
    fn memory(&self) -> String {
        let scene = if self.mode == "effect" {
            &self.scene
        } else {
            ""
        };
        format!(
            "{} {} {scene} {} {} {} {}",
            self.on, self.mode, self.hue, self.ct, self.level, self.mirror
        )
    }
    /// Every order about its light switches it on.
    fn user_sets(&mut self, which: u8) {
        self.on = true;
        match which {
            1 => {
                let own = self.mirror > 0;
                self.mode = "effect";
                self.scene = if own { "*Emersion*" } else { "Northern Lights" }.into();
                self.live = false;
            }
            2 => self.on = false,
            WHITE | COLDER => {
                let white = if which == WHITE { 2700 } else { 6000 };
                (self.mode, self.scene, self.ct) = ("ct", "*Solid*".into(), white);
                self.live = false;
            }
            _ => {
                (self.mode, self.scene, self.hue) = ("hs", "*Solid*".into(), 240);
                self.live = false;
            }
        }
    }
    fn refuse(&mut self) -> bool {
        self.revoked = true;
        true
    }
    /// It comes back as it was before the stream. That was seen for a scene only.
    fn restart(&mut self) {
        if self.live {
            (self.live, self.mode) = (false, self.kept);
            if let Some(scene) = self.wakes_with {
                (self.mode, self.scene) = ("effect", scene.into());
            }
        }
    }
    fn tells_a_person(&self, _: u8) -> bool {
        true
    }
    /// Its brightness stays at 100: an order about it would switch it on.
    fn keeps_ours(&self, _: u8, which: u8) -> bool {
        which == 2
    }
}

#[test]
fn panels_conform() {
    conform::<Nanoleaf, _>(Wall::new, &Setup::default());
}

#[test]
fn a_frame_is_id_colour_zero_and_time() {
    let colours = [[255, 0, 0], [255, 0, 255], [0, 0, 255]];
    let sent = first_frame::<Nanoleaf, _>(Wall::new(), &Setup::default(), &colours, 1.0);
    let expected = [
        0, 3, 0x44, 0x72, 255, 0, 0, 0, 0, 0, 0x59, 0x8E, 255, 0, 255, 0, 0, 0, 0xE6, 0x1C, 0, 0,
        255, 0, 0, 0,
    ];
    assert_eq!(sent, [expected]);
}

#[test]
fn a_token_that_would_change_the_path_is_refused() {
    struct Sly(&'static str);
    impl Fake for Sly {
        fn hear(&mut self, _: Duration, _: &[u8]) -> Vec<Vec<u8>> {
            vec![]
        }
        fn request(&mut self, _: Duration, _: &Request) -> (u16, Value) {
            (200, json!({ "auth_token": self.0 }))
        }
        fn shows(&self) -> Vec<[u8; 3]> {
            vec![]
        }
        fn tells_a_person(&self, _: u8) -> bool {
            true
        }
    }
    let pair = |token| Nanoleaf::pair(&mut World::new(Sly(token)));
    let good = "0123456789abcdefghijABCDEFGHIJ01";
    assert_eq!(pair(good), Ok(good.to_owned()));
    for token in ["", "a/b", "../x", "a\r\nHost: b", "a?b", "\u{e9}"] {
        assert_eq!(
            pair(token),
            Err(Trouble::Garbled("auth_token")),
            "{token:?}"
        );
    }
}
