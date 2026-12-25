use lights::driver::*;
use lights::drivers::yeelight::Yeelight;
use lights::lane::Picture;
use lights::life::{State, Want};
use lights::sim::*;
use serde_json::{json, Value};

const FRONT: &str = "get_prop set_power set_rgb set_scene udp_sess_new udp_sess_keep_alive";
/// No recorded lamp lists the session and a colour at the back without a scene for it.
const REAR_WITHOUT_SCENE: &str = "get_prop set_scene bg_set_rgb bg_set_ct_abx bg_set_bright bg_set_power udp_sess_new udp_sess_keep_alive";
const REAR_SCENE: &str =
    "get_prop set_scene bg_set_rgb bg_set_scene bg_set_power set_segment_rgb udp_sess_new";
const OLD: &str = "get_prop set_power set_rgb set_scene set_music";

/// A lamp as its maker's documents describe it: it takes colours over UDP from up to four sessions and
/// answers only the session's own messages there. Over TCP it answers everything, and for a second
/// after a frame it does not do what it says yes to. Over 30 datagrams in a second it loses half.
struct Lamp {
    support: &'static str,
    on: bool,
    mode: u8,
    rgb: u32,
    ct: u32,
    bright: u32,
    flow: String,
    /// A scene switches it on.
    relights: bool,
    /// Orders and questions over TCP.
    lines: u32,
    /// It takes back the flow it reports. Nobody has seen that on a real one.
    takes_flows: bool,
    model: &'static str,
    recent: Vec<Duration>,
    sessions: Vec<String>,
    opened: u32,
    last_frame: Duration,
}

impl Lamp {
    fn new(support: &'static str) -> Self {
        Self {
            support,
            on: true,
            mode: 1,
            rgb: 0x102030,
            ct: 4000,
            bright: 60,
            flow: String::new(),
            relights: true,
            lines: 0,
            takes_flows: true,
            model: "color4",
            recent: vec![],
            sessions: vec![],
            opened: 0,
            last_frame: secs(0),
        }
    }

    fn prefix(&self) -> &'static str {
        if self.support.contains("bg_set_rgb") {
            "bg_"
        } else {
            ""
        }
    }

    /// `None`: it does not know the order, or a value is none it takes.
    fn obey(&mut self, method: &str, params: &Value) -> Option<()> {
        self.support.split(' ').find(|known| *known == method)?;
        let number = |at: usize, most: u32| {
            let value = u32::try_from(params[at].as_u64()?).ok()?;
            (value <= most).then_some(value)
        };
        match (method.strip_prefix(self.prefix())?, params[0].as_str()) {
            ("set_scene", Some("cf")) => {
                self.takes_flows.then_some(())?;
                let steps = params[3].as_str()?.split(',').count();
                (steps >= 4 && steps % 4 == 0).then_some(())?;
                let start = format!("{},{}", params[1].as_u64()?, params[2].as_u64()?);
                self.flow = format!("{start},{}", params[3].as_str()?);
                self.on = true;
                return Some(());
            }
            ("set_scene", Some("color")) => {
                (self.rgb, self.bright) =
                    (number(1, 0xFF_FFFF)?, number(2, 100).filter(|v| *v > 0)?);
                (self.on, self.mode) = (true, 1);
            }
            ("set_scene", Some("ct")) => {
                (self.ct, self.bright) = (number(1, 6500)?, number(2, 100)?);
                (self.on, self.mode) = (true, 2);
            }
            ("set_power", Some(power)) => self.on = power == "on",
            _ => return None,
        }
        self.flow.clear();
        Some(())
    }
}

impl Fake for Lamp {
    fn sight(&self) -> Vec<u8> {
        format!(
            "HTTP/1.1 200 OK\r\nCache-Control: max-age=3600\r\nExt:\r\n\
             Location: yeelight://192.168.1.239:55443\r\nServer: POSIX UPnP/1.0 YGLC/1\r\n\
             id: 0x000000000015243F\r\nmodel: {}\r\nfw_ver: 37\r\nsupport: {}\r\npower: on\r\n\
             bright: 60\r\ncolor_mode: 1\r\nct: 4000\r\nrgb: 1056816\r\nhue: 210\r\nsat: 67\r\nname: \r\n",
            self.model, self.support
        )
        .into()
    }
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        assert!(bytes.ends_with(b"\r\n"));
        self.recent.retain(|at| now < *at + secs(1));
        self.recent.push(now);
        if self.recent.len() > 30 && !self.recent.len().is_multiple_of(2) {
            return vec![];
        }
        let ask: Value = serde_json::from_slice(bytes).unwrap();
        let method = ask["method"].as_str().unwrap();
        if method == "udp_sess_new" {
            self.opened += 1;
            self.sessions.push(format!("token{}", self.opened));
            if self.sessions.len() > 4 {
                self.sessions.remove(0);
            }
            let params = json!({ "token": self.sessions.last() });
            let answer = json!({ "id": 1, "method": "udp_sess_token", "params": params });
            return vec![answer.to_string().into()];
        }
        let token = &ask["token"];
        if !self.sessions.iter().any(|known| token == known) {
            return vec![];
        }
        if method == "udp_sess_keep_alive" {
            let answer = json!({ "id": ask["id"], "result": ["ok"], "token": token });
            return vec![answer.to_string().into()];
        }
        let was_on = self.on;
        self.obey(method, &ask["params"]);
        self.on = self.on && (was_on || self.relights);
        self.last_frame = now;
        vec![]
    }
    fn request(&mut self, now: Duration, request: &Request) -> (u16, Value) {
        assert_eq!((request.method, request.port), (Method::Line, 55443));
        self.lines += 1;
        let ask = request.body.as_ref().unwrap();
        let method = ask["method"].as_str().unwrap();
        let result = if method == "get_prop" {
            let names = ask["params"].as_array().unwrap().iter();
            let value = |name: &Value| {
                let name = name.as_str().unwrap();
                match name.strip_prefix(self.prefix()) {
                    Some("power") => (if self.on { "on" } else { "off" }).to_owned(),
                    Some("color_mode" | "lmode") => self.mode.to_string(),
                    Some("rgb") => self.rgb.to_string(),
                    Some("ct") => self.ct.to_string(),
                    Some("bright") => self.bright.to_string(),
                    Some("flowing") => u8::from(!self.flow.is_empty()).to_string(),
                    Some("flow_params") => self.flow.clone(),
                    _ => String::new(),
                }
            };
            json!(names.map(value).collect::<Vec<_>>())
        } else {
            let deaf = now < self.last_frame + secs(1);
            if !deaf && self.obey(method, &ask["params"]).is_none() {
                let error = json!({ "code": -5001, "message": "invalid params" });
                return (200, json!({ "id": ask["id"], "error": error }));
            }
            json!(["ok"])
        };
        (200, json!({ "id": ask["id"], "result": result }))
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        if !self.on {
            return vec![[0; 3]];
        }
        let [_, rgb @ ..] = self.rgb.to_be_bytes();
        vec![rgb.map(|v| (u32::from(v) * self.bright / 100) as u8)]
    }
    fn memory(&self) -> String {
        let colour = if self.mode == 1 { self.rgb } else { self.ct };
        if self.on && !self.flow.is_empty() {
            return self.flow.clone();
        }
        format!("{} {} {colour} {}", self.on, self.mode, self.bright)
    }
    fn user_sets(&mut self, which: u8) {
        self.flow.clear();
        match which {
            0 => (self.on, self.mode, self.rgb) = (true, 1, 0x00FF00),
            1 => (self.on, self.mode, self.ct) = (true, 2, 2700),
            _ => self.on = false,
        }
    }
    /// The next frame lights it again, whatever was chosen in its app.
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
    fn restart(&mut self) {
        self.sessions.clear();
    }
}

#[test]
fn it_conforms() {
    for support in [FRONT, REAR_SCENE] {
        conform::<Yeelight, _>(|| Lamp::new(support), &Setup::default());
    }
}

/// The lamp says "still here" before it says "off", and it says both every time it is asked.
#[test]
fn a_lamp_that_stays_off_is_left_alone() {
    for film in [false, true] {
        let mut host = Host::<Yeelight, _>::new(Lamp::new(FRONT), &Setup::default());
        host.film = film;
        host.wants(Want::Lit);
        host.run(secs(8), Some(&[[1.0; 3]]));
        assert_eq!(host.life.state(), State::Lit);
        host.world.fake.user_sets(2);
        (host.world.fake.relights, host.world.fake.lines) = (false, 0);
        host.run(secs(8), Some(&[[1.0; 3]]));
        assert_eq!(host.life.state(), State::Taken, "film: {film}");
        assert!(
            host.world.fake.lines <= 3,
            "{} lines",
            host.world.fake.lines
        );
        assert!(!host.world.fake.on);
    }
}

#[test]
fn a_lamp_without_the_session_is_refused() {
    assert_eq!(refusal(Lamp::new(OLD)), Some(Trouble::Unsupported));
}

fn refusal(lamp: Lamp) -> Option<Trouble> {
    Yeelight::look(&mut World::new(lamp), &Setup::default()).err()
}

/// In white only, a colour that nobody can dim beside it, and the two Cubes, which hang on frames: one
/// lists what it can, the other nothing.
#[test]
fn a_lamp_that_cannot_take_one_colour_after_another_is_refused() {
    let white = "get_prop set_power set_scene set_ct_abx udp_sess_new udp_sess_keep_alive";
    let pictures = "get_prop set_rgb set_scene udp_sess_new activate_fx_mode update_leds";
    for (model, support) in [
        ("ceilc", white),
        ("ceila", REAR_WITHOUT_SCENE),
        ("CubeMatrix", pictures),
        ("CubeLite", ""),
        ("strip8", pictures),
    ] {
        let mut lamp = Lamp::new(support);
        lamp.model = model;
        assert_eq!(refusal(lamp), Some(Trouble::Unsupported), "{model}");
    }
    assert_eq!(refusal(Lamp::new("")), Some(Trouble::Garbled("support")));
}

/// The fields and the list of a bulb's search reply in the tests of yeelight-control (MIT), with an
/// address and an id that are nobody's.
#[test]
fn a_recorded_reply_is_read() {
    let reply = "HTTP/1.1 200 OK\r\nCache-Control: max-age=3600\r\nDate:\r\nExt:\r\n\
        Location: yeelight://192.0.2.22:55443\r\nServer: POSIX UPnP/1.0 YGLC/1\r\n\
        id: 0x0000000000abcdef\r\nmodel: colora\r\nfw_ver: 9\r\nsupport: get_prop set_default \
        set_power toggle set_bright set_scene cron_add cron_get cron_del start_cf stop_cf \
        set_ct_abx adjust_ct set_name set_adjust adjust_bright adjust_color set_rgb set_hsv \
        set_music udp_sess_new udp_sess_keep_alive udp_chroma_sess_new\r\npower: off\r\n\
        bright: 100\r\ncolor_mode: 1\r\nct: 5725\r\nrgb: 16714471\r\nhue: 306\r\nsat: 96\r\nname:";
    let met = Yeelight::met(reply.as_bytes()).unwrap();
    assert_eq!(met.identity.as_deref(), Some("0x0000000000abcdef"));
    assert_eq!(met.model.as_deref(), Some("colora"));

    // Its advertisement has the same fields and names it as well; a question does not.
    let notify = reply.replacen("HTTP/1.1 200 OK", "NOTIFY * HTTP/1.1", 1);
    assert_eq!(Yeelight::met(notify.as_bytes()), Some(met));
    let question = "M-SEARCH * HTTP/1.1\r\nMAN: \"ssdp:discover\"\r\nST: wifi_bulb\r\n";
    assert_eq!(Yeelight::met(question.as_bytes()), None);
}

/// A lamp that changes its colours by itself goes on with that, and an Off leaves it off.
#[test]
fn a_running_flow_is_started_again() {
    let flow = "0,1,500,1,255,100,1000,1,16776960,70";
    for (support, end) in [
        (FRONT, End::PutBack),
        (REAR_SCENE, End::PutBack),
        (FRONT, End::Dark),
    ] {
        let mut lamp = Lamp::new(support);
        lamp.flow = flow.into();
        let mut world = World::new(lamp);
        let mut opened = open::<Yeelight, _>(&mut world, &Setup::default()).unwrap();
        world.stream(&mut opened.lane, secs(1), |_| Some(vec![[1.0; 3]]));
        assert_eq!(world.fake.flow, "");
        close(&mut world, opened, end).unwrap();
        let on = end == End::PutBack;
        assert_eq!(
            (world.fake.on, world.fake.flow.as_str()),
            (on, if on { flow } else { "" })
        );
    }
}

/// It says no to its own flow, and shows the plain colour it had instead of the film's last one.
#[test]
fn a_flow_it_does_not_take_back_leaves_its_plain_colour() {
    for support in [FRONT, REAR_SCENE] {
        let mut lamp = Lamp::new(support);
        lamp.flow = "0,1,500,1,255,100".into();
        lamp.takes_flows = false;
        let mut host = Host::<Yeelight, _>::new(lamp, &Setup::default());
        host.wants(Want::Lit);
        host.run(secs(3), Some(&[[1.0; 3]]));
        assert_eq!(host.world.fake.shows(), [[255; 3]]);
        host.wants(Want::Left(End::PutBack));
        host.run(secs(5), None);
        let lamp = &host.world.fake;
        assert_eq!((lamp.on, lamp.rgb, lamp.bright), (true, 0x102030, 60));
        assert!(!host.life.owes());
    }
}

#[test]
fn it_is_known_by_its_id() {
    let met = Yeelight::met(&Lamp::new(FRONT).sight()).unwrap();
    assert_eq!(met.identity.as_deref(), Some("0x000000000015243f"));
    assert_eq!((met.model.as_deref(), met.name), (Some("color4"), None));
}

/// The maker's own example, with a token of our lamp.
#[test]
fn a_frame_is_the_documented_message() {
    let mut world = World::new(Lamp::new(FRONT));
    let mut opened = open::<Yeelight, _>(&mut world, &Setup::default()).unwrap();
    opened
        .lane
        .post(&Picture::drawn(&[[1.0, 0.0, 0.0]]), world.now);
    let packet = opened.lane.step(world.now).0.packets()[0].clone();
    assert!(packet.ends_with(b"\r\n"));
    let sent: Value = serde_json::from_slice(&packet).unwrap();
    let params = json!(["color", 16_711_680, 100, 0, "sudden"]);
    let expected = json!({ "id": 1, "method": "set_scene", "params": params, "token": "token1" });
    assert_eq!(sent, expected);
}

#[test]
fn each_lamp_gets_the_order_it_lists() {
    for (support, expected) in [(FRONT, "set_scene"), (REAR_SCENE, "bg_set_scene")] {
        let sent =
            first_frame::<Yeelight, _>(Lamp::new(support), &Setup::default(), &[[0, 255, 0]], 1.0);
        let sent: Value = serde_json::from_slice(&sent[0]).unwrap();
        assert_eq!(sent["method"], expected);
    }
}

/// Four sessions at most: a fifth, of another program, ends ours.
#[test]
fn a_session_pushed_out_by_others_is_opened_again() {
    let mut host = Host::<Yeelight, _>::new(Lamp::new(FRONT), &Setup::default());
    host.wants(Want::Lit);
    host.run(secs(3), Some(&[[1.0; 3]]));
    host.world.fake.sessions = vec!["a".into(), "b".into(), "c".into(), "d".into()];
    host.run(secs(25), Some(&[[0.0, 1.0, 0.0]]));
    assert_eq!(host.world.fake.shows(), [[0, 255, 0]]);
    assert_eq!((host.entered, host.life.state()), (2, State::Lit));
}
