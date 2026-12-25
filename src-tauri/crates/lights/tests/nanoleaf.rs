use lights::driver::*;
use lights::drivers::nanoleaf::Nanoleaf;
use lights::lane::Picture;
use lights::life::{State, Want};
use lights::shape::{CountFrom, Shape};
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

    /// Ten segments from the bottom centre round the TV, listed out of order and two of them in one
    /// corner. The first has the id 0.
    fn tv() -> Self {
        let segment = |id: i64| place(id as u16, 50 * (id % 7), 50 * (id / 7), 29);
        let places: Vec<Value> = [3, 0, 7, 1, 2, 9, 4, 5, 6, 8].map(segment).into();
        let mut tv = Self::with("NL69", 0, &places, &[0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
        tv.mirror = 5;
        tv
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

/// How a string says who has it.
#[derive(Clone, Copy, PartialEq)]
enum Says {
    /// Firmware 4: a bare name, and one for our stream.
    Name,
    /// Firmware 5.2: an object, and no name for our stream; the first answer has no state.
    Nothing,
}

/// Essentials: lights by their number, no layout, no effects in the first answer.
struct Strand {
    says: Says,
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
    /// How many it believes to have. A frame that names one more counts for nothing.
    told: usize,
    revoked: bool,
}

impl Strand {
    fn new(says: Says, count: usize) -> Self {
        Self {
            says,
            on: true,
            mode: "hs",
            kept: "hs",
            scene: String::new(),
            wakes_with: None,
            hue: 120,
            ct: 4700,
            level: 55,
            live: false,
            lit: vec![[0; 3]; count],
            told: count,
            revoked: false,
        }
    }

    fn state(&self) -> Value {
        json!({
            "on": { "value": self.on },
            "brightness": { "value": self.level, "max": 100, "min": 1 },
            "hue": { "value": self.hue, "max": 360, "min": 0 },
            "sat": { "value": 100, "max": 100, "min": 0 },
            "ct": { "value": self.ct, "max": 6500, "min": 2200 },
            "colorMode": self.mode,
        })
    }

    fn select(&self) -> Value {
        let colour = self.mode != "effect";
        match (self.says, self.live) {
            (Says::Name, true) => json!("*ExtControl*"),
            (Says::Name, _) if colour => json!("*Solid*"),
            (Says::Name, _) => json!(self.scene),
            (Says::Nothing, live) if live || colour => json!({ "select": "" }),
            (Says::Nothing, _) => json!({ "select": self.scene }),
        }
    }
}

impl Fake for Strand {
    fn sight(&self) -> Vec<u8> {
        b"name=020000000001\nid=0001\neui64=0000020000000001\nmd=NL72K4\nsrcvers=4.0.11".to_vec()
    }
    fn hear(&mut self, _: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        let told = self.told;
        let place = |id: u16| Some(usize::from(id)).filter(|id| *id < told);
        if let (true, true, Some(records)) = (self.live, self.on, records(bytes, place)) {
            for (at, rgb) in records {
                if let Some(lit) = self.lit.get_mut(at) {
                    *lit = rgb;
                }
            }
        }
        vec![]
    }
    fn request(&mut self, _: Duration, request: &Request) -> (u16, Value) {
        if request.path == "/api/v1/new" {
            return (403, Value::Null);
        }
        let path = request.path.strip_prefix("/api/v1/{token}/").unwrap();
        if self.revoked {
            return (401, Value::Null);
        }
        let Some(body) = &request.body else {
            let mut all = json!({ "model": "NL72K4", "name": "Lamp", "serialNo": "S0" });
            return match path {
                "" => {
                    if self.says == Says::Name {
                        all["state"] = self.state();
                    }
                    (200, all)
                }
                "state" => (200, self.state()),
                "effects/select" => (200, self.select()),
                "length" => (200, json!({ "numLEDs": self.told })),
                _ => (500, Value::Null),
            };
        };
        if body["brightness"]["value"] == 0 {
            return (400, Value::Null);
        }
        if let Some(scene) = body["select"].as_str() {
            if scene.is_empty() || scene.starts_with('*') {
                return (404, Value::Null);
            }
            (self.scene, self.live, self.mode, self.on) = (scene.into(), false, "effect", true);
        }
        if body["write"]["animType"] == "extControl" {
            assert_eq!(body["write"]["extControlVersion"], "v2");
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
            "{} {} {scene} {} {} {}",
            self.on, self.mode, self.hue, self.ct, self.level
        )
    }
    /// Every order about its light switches it on.
    fn user_sets(&mut self, which: u8) {
        self.on = true;
        match which {
            1 => {
                (self.mode, self.scene) = ("effect", "Jolly Holiday".into());
                self.live = false;
            }
            2 => self.on = false,
            WHITE => (self.mode, self.ct, self.live) = ("ct", 2700, false),
            COLDER => (self.mode, self.ct, self.live) = ("ct", 6000, false),
            _ => (self.mode, self.hue, self.live) = ("hs", 240, false),
        }
    }
    fn refuse(&mut self) -> bool {
        self.revoked = true;
        true
    }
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

/// Its first answer has the layout and the scene, and not whether it is on.
#[test]
fn panels_that_leave_the_state_out_conform() {
    let fresh = || Wall {
        stateless: true,
        ..Wall::new()
    };
    conform::<Nanoleaf, _>(fresh, &Setup::default());
}

#[test]
fn a_strip_behind_a_tv_conforms() {
    conform::<Nanoleaf, _>(Wall::tv, &Setup::default());
}

#[test]
fn a_string_conforms_on_both_firmwares() {
    for says in [Says::Name, Says::Nothing] {
        conform::<Nanoleaf, _>(|| Strand::new(says, 24), &Setup::default());
    }
    conform::<Nanoleaf, _>(|| Strand::new(Says::Name, 1), &Setup::default());
}

/// Where our stream has no name of its own, an effect that was never saved looks the same. An Off that is
/// still owed must not take that for ours.
#[test]
fn a_stream_without_a_name_is_not_certain() {
    let streaming = |look: Outcome<Look<_>>| look.unwrap().streaming;
    let mut string = Strand::new(Says::Nothing, 3);
    string.mode = "effect";
    let look = Nanoleaf::look(&mut World::new(string), &Setup::default());
    assert_eq!(streaming(look), None);

    for (model, expected) in [("NL22", None), ("NL42", Some(false))] {
        let mut wall = Wall::with(model, 0, &[place(5, 0, 0, 0)], &[5]);
        (wall.mode, wall.scene) = ("effect", "*Dynamic*".into());
        let look = Nanoleaf::look(&mut World::new(wall), &Setup::default());
        assert_eq!(streaming(look), expected, "{model}");
    }
}

/// Its places are a drawing on a grid, so they are taken as an order and not as a shape.
#[test]
fn a_strip_behind_a_tv_is_a_chain_from_its_first_id() {
    let look = Nanoleaf::look(&mut World::new(Wall::tv()), &Setup::default()).unwrap();
    assert_eq!(look.shape, Shape::Chain { zones: 10 });
    let colours = [[255, 0, 0]; 10];
    let sent = first_frame::<Nanoleaf, _>(Wall::tv(), &Setup::default(), &colours, 1.0);
    let ids: Vec<u8> = sent[0][2..].chunks(8).map(|record| record[1]).collect();
    assert_eq!(ids, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
}

#[test]
fn a_strip_behind_a_tv_goes_back_to_its_camera() {
    let mut tv = Wall::tv();
    tv.user_sets(1);
    let memory = tv.memory();
    let mut host = Host::<Nanoleaf, _>::new(tv, &Setup::default());
    host.wants(Want::Lit);
    host.run(secs(3), Some(&[[1.0; 3]; 10]));
    host.world.fake.mirror = 2;
    host.wants(Want::Left(End::PutBack));
    host.run(secs(3), None);
    assert_eq!(host.world.fake.memory(), memory);
}

/// What a bulb of the family is: one light.
#[test]
fn a_string_of_one_is_a_point() {
    let one = Strand::new(Says::Name, 1);
    let look = Nanoleaf::look(&mut World::new(one), &Setup::default()).unwrap();
    assert_eq!(look.shape, Shape::Point);
}

/// The vendor's example for a string: light 128 red, 23 magenta, 282 lime. Its page prints the first of
/// them wrong, so that one is worked out from the page's own table.
#[test]
fn a_string_is_named_by_number_from_zero() {
    let look = Nanoleaf::look(
        &mut World::new(Strand::new(Says::Name, 283)),
        &Setup::default(),
    );
    let mut light = vec![[0.0; 3]; 283];
    (light[128], light[23]) = ([1.0, 0.0, 0.0], [1.0, 0.0, 1.0]);
    // 0x80 as light.
    light[282] = [0.215_861, 1.0, 0.0];
    let mut lane = lights::lane::Lane::<Nanoleaf>::new(look.unwrap(), 0, ms(0));
    lane.post(&Picture::drawn(&light), ms(0));
    let sent = lane.step(ms(0)).0.packets().to_vec();
    let lit: Vec<&[u8]> = sent
        .iter()
        .flat_map(|packet| packet[2..].chunks(8))
        .filter(|record| record[2..] != [0; 6])
        .collect();
    let expected = [
        [0x00, 0x17, 0xFF, 0x00, 0xFF, 0x00, 0, 0],
        [0x00, 0x80, 0xFF, 0x00, 0x00, 0x00, 0, 0],
        [0x01, 0x1A, 0x80, 0xFF, 0x00, 0x00, 0, 0],
    ];
    assert_eq!(lit, expected);
}

#[test]
fn a_long_string_takes_two_datagrams_that_each_stand_alone() {
    let string = || Strand::new(Says::Nothing, 250);
    let (light, bytes) = picture(250, 0);
    let sent = first_frame::<Nanoleaf, _>(string(), &Setup::default(), &bytes, 1.0);
    let heads: Vec<(usize, [u8; 4])> = sent
        .iter()
        .map(|packet| (packet.len(), packet[..4].try_into().unwrap()))
        .collect();
    assert_eq!(heads, [(1466, [0, 183, 0, 0]), (538, [0, 67, 0, 183])]);
    let mut world = World::new(string());
    let mut opened = open::<Nanoleaf, _>(&mut world, &Setup::default()).unwrap();
    world.stream(&mut opened.lane, secs(1), |_| Some(light.clone()));
    assert_eq!(world.fake.shows(), bytes);
}

/// Ten lights that say ninety, as one string did until it lost power.
#[test]
fn a_count_that_grew_by_itself_is_not_believed() {
    let mut string = Strand::new(Says::Nothing, 10);
    string.told = 90;
    let known = Setup {
        known_zones: Some(10),
        ..Setup::default()
    };
    let look = Nanoleaf::look(&mut World::new(string), &known).unwrap();
    assert_eq!(look.shape, Shape::Chain { zones: 10 });
    assert_eq!(look.count_from, CountFrom::Device);

    // The other way round too: a light too many, and nothing of the frame counts.
    let mut world = World::new(Strand::new(Says::Nothing, 10));
    let known = Setup {
        known_zones: Some(90),
        ..Setup::default()
    };
    let mut opened = open::<Nanoleaf, _>(&mut world, &known).unwrap();
    world.stream(&mut opened.lane, secs(1), |_| Some(vec![[1.0; 3]; 10]));
    assert_eq!(world.fake.shows(), [[255; 3]; 10]);

    // A string that really is longer now, and the user says so.
    let by_hand = Setup {
        zones: Some(20),
        known_zones: Some(10),
        ..Setup::default()
    };
    let mut world = World::new(Strand::new(Says::Nothing, 20));
    let mut opened = open::<Nanoleaf, _>(&mut world, &by_hand).unwrap();
    world.stream(&mut opened.lane, secs(1), |_| Some(vec![[1.0; 3]; 20]));
    assert_eq!(world.fake.shows(), [[255; 3]; 20]);
}

#[test]
fn a_count_nobody_can_have_is_refused() {
    for told in [0, 4097, 65_535, 70_000] {
        let mut string = Strand::new(Says::Name, 10);
        string.told = told;
        let by_hand = Setup {
            zones: Some(10),
            ..Setup::default()
        };
        let look = Nanoleaf::look(&mut World::new(string), &by_hand);
        assert_eq!(look.err(), Some(Trouble::Garbled("numLEDs")), "{told}");
    }
}

/// Shapes and lights of kinds this build has never heard of.
#[test]
fn an_unknown_kind_is_lit_and_a_connector_is_not() {
    let kinds = [12, 1, 16, 19, 20, 7, 77, 18];
    let places: Vec<Value> = (1..)
        .zip(kinds)
        .map(|(id, kind)| place(id, 100 * i64::from(id), 0, kind))
        .collect();
    let wall = Wall::with("NL81", 0, &places, &[6, 7, 8]);
    let look = Nanoleaf::look(&mut World::new(wall), &Setup::default()).unwrap();
    assert_eq!(look.shape.zones(), 3);
}

#[test]
fn a_hostile_layout_is_no_shape() {
    let far = json!({ "panelId": 1, "x": 1e300, "y": 0, "shapeType": 7 });
    let places = [
        far,
        json!({ "panelId": 70_000, "x": 0, "y": 0, "shapeType": 7 }),
        json!({ "panelId": -1, "x": 0, "y": 0, "shapeType": 7 }),
        place(1, 0, 0, 12),
    ];
    for place in places {
        let wall = Wall::with("NL42", 0, &[place], &[1]);
        let look = Nanoleaf::look(&mut World::new(wall), &Setup::default());
        assert!(look.and_then(|look| look.checked()).is_err());
    }
}

/// Answers nobody can read, again and again, are no reason to give a light up.
#[test]
fn an_unreadable_answer_is_not_a_person() {
    let look = Nanoleaf::look(&mut World::new(Wall::new()), &Setup::default()).unwrap();
    let mut session = look.session;
    let state = |on: Value| json!({ "state": { "on": { "value": on }, "colorMode": "hs" } });
    for body in [
        json!(null),
        json!({}),
        json!([]),
        state(json!("?")),
        state(json!(null)),
    ] {
        let news = Nanoleaf::heard(&mut session, &Heard::Reply(200, &body));
        assert_eq!(news, News::Alive, "{body}");
    }
}

#[test]
fn panels_hang_where_the_photographed_wall_has_them() {
    let look = Nanoleaf::look(&mut World::new(Wall::new()), &Setup::default()).unwrap();
    let Shape::Surface { cells } = &look.shape else {
        panic!("{:?}", look.shape);
    };
    assert_eq!(cells.len(), 3, "the controller has no light");
    assert!((cells[0].x - 0.144).abs() < 0.001 && (cells[0].y - 0.519).abs() < 0.001);
    assert!(cells[0].y > cells[1].y && cells[2].y > cells[1].y);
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

/// The vendor's example for panels, with the fades the driver sends instead of 12, 128 and 451.
#[test]
fn a_frame_is_the_vendors_example() {
    let places = [
        place(374, 0, 0, 7),
        place(651, 100, 0, 7),
        place(235, 200, 0, 7),
    ];
    let mut expected = [
        0, 3, 1, 0x76, 0xFF, 0, 0xFF, 0, 0, 0x0C, 2, 0x8B, 0xFF, 0xFF, 0, 0, 0, 0x80, 0, 0xEB, 0,
        0xFF, 0xFF, 0, 1, 0xC3,
    ];
    let colours = [[255, 0, 255], [255, 255, 0], [0, 255, 255]];
    for (model, fade) in [("NL42", 0), ("NL22", 1)] {
        for record in expected[2..].chunks_mut(8) {
            record[6..].copy_from_slice(&[0, fade]);
        }
        let wall = Wall::with(model, 0, &places, &[374, 651, 235]);
        let sent = first_frame::<Nanoleaf, _>(wall, &Setup::default(), &colours, 1.0);
        assert_eq!(sent, [expected], "{model}");
    }
}

#[test]
fn the_first_panels_fade_except_over_a_cut() {
    let wall = Wall::with("NL22", 0, &[place(5, 0, 0, 0)], &[5]);
    let look = Nanoleaf::look(&mut World::new(wall), &Setup::default()).unwrap();
    assert_eq!(look.pace.gap, ms(100));
    let mut lane = lights::lane::Lane::<Nanoleaf>::new(look, 0, ms(0));
    let mut fade = |light: f32, cut: bool, at: Duration| {
        lane.post(
            &Picture {
                cut,
                ..Picture::drawn(&[[light; 3]])
            },
            at,
        );
        lane.step(at).0.packets()[0][9]
    };
    assert_eq!(fade(1.0, false, secs(1)), 1);
    assert_eq!(fade(0.0, true, secs(2)), 0);
}

/// Essentials and the Skylight have no button to hold: only the vendor's app opens them.
#[test]
fn a_closed_door_says_who_can_open_it() {
    let string = Strand::new(Says::Name, 3);
    let app = Trouble::NeedsUser(UserStep::AllowLocalControl);
    assert_eq!(Nanoleaf::pair(&mut World::new(string)), Err(app));

    struct Shut(Wall);
    impl Fake for Shut {
        fn sight(&self) -> Vec<u8> {
            self.0.sight()
        }
        fn hear(&mut self, _: Duration, _: &[u8]) -> Vec<Vec<u8>> {
            vec![]
        }
        fn request(&mut self, _: Duration, _: &Request) -> (u16, Value) {
            (403, Value::Null)
        }
        fn shows(&self) -> Vec<[u8; 3]> {
            vec![]
        }
        fn tells_a_person(&self, _: u8) -> bool {
            true
        }
    }
    let button = Trouble::NeedsUser(UserStep::PressButton);
    let shut = Shut(Wall::new());
    assert_eq!(Nanoleaf::pair(&mut World::new(shut)), Err(button));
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

fn streaming() -> Host<Nanoleaf, Wall> {
    let mut wall = Wall::new();
    wall.user_sets(1);
    let mut host = Host::new(wall, &Setup::default());
    host.wants(Want::Lit);
    host.run(secs(10), Some(&[[1.0; 3]; 3]));
    assert_eq!(host.life.state(), State::Lit);
    host
}

#[test]
fn a_scene_chosen_in_the_app_is_a_person() {
    let mut host = streaming();
    (host.world.fake.live, host.world.fake.scene) = (false, "Sunset".into());
    host.run(secs(8), Some(&[[1.0; 3]; 3]));
    assert_eq!(host.life.state(), State::Taken);
    host.wants(Want::Left(End::PutBack));
    host.run(secs(3), None);
    assert_eq!(host.world.fake.scene, "Sunset", "nothing is put back on it");
}

#[test]
fn the_scene_from_before_is_a_power_cut() {
    let mut host = streaming();
    host.world.fake.live = false;
    host.run(secs(8), Some(&[[1.0; 3]; 3]));
    assert_eq!(host.world.fake.shows(), [[255; 3]; 3]);
    assert_eq!(host.entered, 2);
}

/// They keep the colour and get their own brightness back.
///
/// The panels then say `*Solid*`, the name they also have for the colour from before.
#[test]
fn a_colour_chosen_in_the_app_is_a_person() {
    let wall = Wall::new();
    let mut host = Host::<Nanoleaf, _>::new(wall, &Setup::default());
    host.wants(Want::Lit);
    host.run(secs(10), Some(&[[1.0; 3]; 3]));
    host.world.fake.user_sets(0);
    let mut never_ours = Wall::new();
    never_ours.user_sets(0);
    let chosen = never_ours.memory();
    host.run(secs(12), Some(&[[1.0; 3]; 3]));
    assert_eq!(host.life.state(), State::Taken);
    host.wants(Want::Left(End::PutBack));
    host.run(secs(3), None);
    assert_eq!(host.world.fake.memory(), chosen);
}

#[test]
fn the_colour_from_before_is_a_power_cut() {
    let mut host = Host::<Nanoleaf, _>::new(Wall::new(), &Setup::default());
    host.wants(Want::Lit);
    host.run(secs(10), Some(&[[1.0; 3]; 3]));
    host.world.fake.restart();
    host.run(secs(8), Some(&[[1.0; 3]; 3]));
    assert_eq!(host.world.fake.shows(), [[255; 3]; 3]);
}

/// White is read, put back, and told from a white somebody chose since, like any colour.
fn white_is_a_colour<F: Fake>(fresh: impl Fn() -> F, zones: usize) {
    let light = vec![[1.0; 3]; zones];
    let white = || {
        let mut fake = fresh();
        fake.user_sets(WHITE);
        let memory = fake.memory();
        let mut host = Host::<Nanoleaf, _>::new(fake, &Setup::default());
        host.wants(Want::Lit);
        host.run(secs(10), Some(&light));
        assert_eq!(host.world.fake.shows(), vec![[255; 3]; zones]);
        (host, memory)
    };
    let (mut host, memory) = white();
    host.world.fake.restart();
    host.run(secs(12), Some(&light));
    assert_eq!((host.life.state(), host.entered), (State::Lit, 2));
    host.wants(Want::Left(End::PutBack));
    host.run(secs(5), None);
    assert!(!host.life.owes());
    assert_eq!(host.world.fake.memory(), memory);

    let (mut host, _) = white();
    host.world.fake.user_sets(COLDER);
    let mut never_ours = fresh();
    never_ours.user_sets(COLDER);
    let chosen = never_ours.memory();
    host.run(secs(12), Some(&light));
    assert_eq!(host.life.state(), State::Taken);
    host.wants(Want::Left(End::PutBack));
    host.run(secs(5), None);
    assert_eq!(host.world.fake.memory(), chosen);
}

#[test]
fn white_comes_back_and_white_chosen_in_the_app_is_a_person() {
    white_is_a_colour(Wall::new, 3);
    white_is_a_colour(|| Strand::new(Says::Name, 24), 24);
    white_is_a_colour(|| Strand::new(Says::Nothing, 24), 24);
}

/// Nobody has cut the power of a light that showed a plain colour before the stream. Should it wake with
/// a scene saved long ago, a short cut reads like a person's choice: it is left alone until a press. One
/// long enough for the light to count as silent opens it again.
#[test]
fn a_light_that_wakes_with_an_old_scene_waits_for_a_press_after_a_short_cut() {
    for (away, state) in [(5, State::Taken), (30, State::Lit)] {
        let mut string = Strand::new(Says::Nothing, 24);
        string.wakes_with = Some("Jolly Holiday");
        let light = [[1.0; 3]; 24];
        let mut host = Host::<Nanoleaf, _>::new(string, &Setup::default());
        host.wants(Want::Lit);
        host.run(secs(10), Some(&light));
        host.world.dead = true;
        host.run(secs(away), Some(&light));
        host.world.dead = false;
        host.world.fake.restart();
        host.run(secs(30), Some(&light));
        assert_eq!(host.life.state(), state, "after {away} s");
        host.wants(Want::Lit);
        host.run(secs(3), Some(&light));
        assert_eq!(host.world.fake.shows(), [[255; 3]; 24]);
    }
}

#[test]
fn a_revoked_token_asks_to_pair_again() {
    let mut host = streaming();
    host.world.fake.revoked = true;
    host.run(secs(8), Some(&[[1.0; 3]; 3]));
    assert_eq!(host.life.state(), State::Blocked(Trouble::NeedsPairing));
}

/// The network was away and the panels were not: they still stream when they are read again. The scene
/// from before is then known only from the disk.
#[test]
fn a_power_cut_after_a_lost_network_is_still_one() {
    let mut host = streaming();
    host.world.dead = true;
    host.run(secs(40), Some(&[[1.0; 3]; 3]));
    host.world.dead = false;
    host.run(secs(40), Some(&[[1.0; 3]; 3]));
    assert_eq!(host.life.state(), State::Lit);
    host.world.fake.live = false;
    host.run(secs(8), Some(&[[1.0; 3]; 3]));
    assert_eq!(host.life.state(), State::Lit);
    assert_eq!(host.world.fake.shows(), [[255; 3]; 3]);
}

/// Chosen in the seconds since the last question, so nobody has noticed yet.
#[test]
fn the_end_does_not_undo_a_choice_nobody_noticed() {
    for end in [End::PutBack, End::Dark] {
        let mut host = streaming();
        (host.world.fake.live, host.world.fake.scene) = (false, "Sunset".into());
        host.wants(Want::Left(end));
        host.run(secs(3), None);
        assert_eq!(host.world.fake.scene, "Sunset");
        assert_eq!(host.world.fake.on, end == End::PutBack);
        assert_eq!(host.world.fake.level, 55, "the full brightness was ours");
    }
    let mut host = streaming();
    let wall = &mut host.world.fake;
    (wall.live, wall.scene, wall.level) = (false, "Sunset".into(), 80);
    host.wants(Want::Left(End::PutBack));
    host.run(secs(3), None);
    assert_eq!(host.world.fake.level, 80, "chosen with the scene");
    let mut host = streaming();
    host.world.fake.on = false;
    host.wants(Want::Left(End::PutBack));
    host.run(secs(3), None);
    let wall = &host.world.fake;
    assert_eq!(
        (wall.on, wall.live),
        (false, false),
        "off, and not in our stream"
    );
    assert_eq!((wall.scene.as_str(), wall.level), ("Northern Lights", 55));
}

/// An effect that was never saved is gone; the panels go to the colour they last had, and stay off if
/// they were off.
#[test]
fn an_unsaved_effect_ends_as_a_colour() {
    for on in [true, false] {
        let mut wall = Wall::new();
        (wall.mode, wall.scene, wall.on) = ("effect", "*Static*".into(), on);
        let mut host = Host::<Nanoleaf, _>::new(wall, &Setup::default());
        host.wants(Want::Lit);
        host.run(secs(3), Some(&[[1.0; 3]; 3]));
        host.wants(Want::Left(End::PutBack));
        host.run(secs(3), None);
        let wall = &host.world.fake;
        assert_eq!((wall.on, wall.live, wall.mode), (on, false, "hs"));
        assert_eq!((wall.hue, wall.level), (120, 55));
    }
}
