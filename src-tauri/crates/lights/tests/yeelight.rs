use lights::driver::*;
use lights::drivers::yeelight::Yeelight;
use lights::lane::Picture;
use lights::sim::*;
use serde_json::{json, Value};

const FRONT: &str = "get_prop set_power set_rgb set_scene udp_sess_new udp_sess_keep_alive";
const REAR_SCENE: &str =
    "get_prop set_scene bg_set_rgb bg_set_scene bg_set_power set_segment_rgb udp_sess_new";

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
