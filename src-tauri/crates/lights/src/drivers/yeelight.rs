use serde_json::{from_slice, json, Value};

use crate::driver::{
    ask, ms, secs, Before, Card, Driver, Duration, End, Frame, Heard, Link, Look, Met, News, Out,
    Outcome, Pace, Request, Seek, Setup, To, Trouble, Wire,
};
use crate::light::Rgb8;
use crate::shape::{CountFrom, Shape};

/// Lamps with a UDP session. docs/architecture/light-brands/yeelight.md.
pub struct Yeelight;

pub struct Session {
    token: String,
    order: Order,
    number: u32,
    /// "Still here?" sent and not answered. Without power the lamp forgets the session, and drops what
    /// carries its token without a word.
    open: u8,
}

/// How this lamp takes a colour: its search reply lists what it can.
#[derive(Clone, Copy, PartialEq)]
enum Order {
    Scene,
    /// The light at the back of a lamp that has one.
    RearScene,
}

/// JSON lines over TCP: every order is answered here, and only here can the lamp be read.
const LINE: u16 = 55443;
const MOST_OPEN: u8 = 2;
/// A lamp that has just had a frame says yes to an order and ignores it.
const AFTER_FRAMES: Duration = ms(1200);

impl Order {
    /// `None`: a lamp in white only, one without the session, one that takes pictures, or one with a
    /// colour at its back that carries no brightness.
    fn of(can: &str) -> Option<Self> {
        let can = |method: &str| can.split_whitespace().any(|known| known == method);
        if !can("udp_sess_new") || can("update_leds") {
            return None;
        }
        if can("bg_set_rgb") {
            can("bg_set_scene").then_some(Self::RearScene)
        } else {
            can("set_rgb").then_some(Self::Scene)
        }
    }

    fn method(self, front: &str) -> String {
        match self {
            Self::Scene => front.to_owned(),
            Self::RearScene => format!("bg_{front}"),
        }
    }
}

fn field<'a>(answer: &'a str, name: &str) -> Option<&'a str> {
    let value = |line: &'a str| line.strip_prefix(name)?.strip_prefix(':').map(str::trim);
    answer
        .lines()
        .find_map(value)
        .filter(|text| !text.is_empty())
}

fn datagram(mut message: Value, token: Option<&str>) -> Vec<u8> {
    if let Some(token) = token {
        message["token"] = json!(token);
    }
    format!("{message}\r\n").into_bytes()
}

fn line(link: &mut dyn Link, method: &str, params: Value) -> Outcome<Value> {
    let order = json!({ "id": link.fresh(), "method": method, "params": params });
    let (_, mut answer) = link.request(Request::line(LINE, order))?;
    match answer["error"]["code"].as_i64() {
        Some(code) => Err(Trouble::Refused(code)),
        None => Ok(answer
            .get_mut("result")
            .map(Value::take)
            .unwrap_or_default()),
    }
}

/// What it shows, as `leave` puts it back.
fn read(link: &mut dyn Link, order: Order) -> Outcome<Value> {
    let mode = if order == Order::Scene {
        "color_mode"
    } else {
        "lmode"
    };
    let names = [
        "power", mode, "rgb", "ct", "hue", "sat", "bright", "flowing",
    ];
    let asked = names.map(|name| order.method(name));
    let told = line(link, "get_prop", json!(asked))?;
    let on = told[0].as_str().ok_or(Trouble::Garbled("get_prop"))? == "on";
    let number = |at: usize| told[at].as_str().and_then(|text| text.parse::<u32>().ok());
    // Asked alone and only while one runs: older lamps have trouble with the question.
    let mut flow = Value::Null;
    if on && number(7) == Some(1) {
        let running = json!([order.method("flow_params")]);
        flow = match line(link, "get_prop", running) {
            Ok(told) => told[0].as_str().and_then(running_flow).unwrap_or_default(),
            Err(Trouble::Refused(_)) => Value::Null,
            Err(other) => return Err(other),
        };
    }
    Ok(json!({
        "on": on, "rear": order != Order::Scene,
        "mode": number(1), "rgb": number(2), "ct": number(3), "hue": number(4), "sat": number(5),
        "bright": number(6), "flow": flow,
    }))
}

/// How often, what then, and the steps of four numbers each: as a scene takes them.
fn running_flow(told: &str) -> Option<Value> {
    let numbers: Option<Vec<i64>> = told
        .split(',')
        .map(|text| text.trim().parse().ok())
        .collect();
    let numbers = numbers.filter(|numbers| numbers.len() >= 6 && numbers.len() % 4 == 2)?;
    let steps: Vec<String> = numbers[2..].iter().map(i64::to_string).collect();
    Some(json!([numbers[0], numbers[1], steps.join(",")]))
}

/// The scene that starts the flow [`read`] read again.
fn flow(was: &Value) -> Option<Value> {
    let mut scene = vec![json!("cf")];
    scene.extend(was["flow"].as_array()?.iter().cloned());
    Some(json!(scene))
}

/// The scene of the plain colour it had.
fn colour(was: &Value) -> Option<Value> {
    let (class, names): (_, &[&str]) = match was["mode"].as_u64()? {
        1 => ("color", &["rgb"]),
        2 => ("ct", &["ct"]),
        3 => ("hsv", &["hue", "sat"]),
        _ => return None,
    };
    let mut scene = vec![json!(class)];
    for name in names {
        scene.push(json!(was[*name].as_u64()?));
    }
    scene.push(json!(was["bright"].as_u64().filter(|bright| *bright > 0)?));
    Some(json!(scene))
}

impl Driver for Yeelight {
    const CARD: Card = Card {
        brand: "yeelight",
        seek: Seek::Ask {
            to: &[To::Multicast([239, 255, 255, 250])],
            port: 1982,
            bytes: b"M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1982\r\n\
                     MAN: \"ssdp:discover\"\r\nST: wifi_bulb\r\n",
        },
        wire: Wire::udp(55444),
        answers: true,
        apart: ms(0),
    };
    type Light = Rgb8;
    type Session = Session;

    fn met(answer: &[u8]) -> Option<Met> {
        let answer = std::str::from_utf8(answer).ok()?;
        field(answer, "Location")?.strip_prefix("yeelight://")?;
        Some(Met {
            identity: Some(field(answer, "id")?.to_lowercase()),
            model: field(answer, "model").map(str::to_owned),
            name: field(answer, "name").map(str::to_owned),
        })
    }

    fn look(link: &mut dyn Link, _: &Setup) -> Outcome<Look<Session>> {
        let answer = link.seek()?;
        let met = Self::met(&answer).ok_or(Trouble::Garbled("search"))?;
        // A Cube that got its frames too fast has to be unplugged, and one kind lists nothing.
        let model = met.model.as_deref().unwrap_or("").to_lowercase();
        if model.contains("cube") {
            return Err(Trouble::Unsupported);
        }
        let answer = std::str::from_utf8(&answer).unwrap_or("");
        let can = field(answer, "support").ok_or(Trouble::Garbled("support"))?;
        let order = Order::of(can).ok_or(Trouble::Unsupported)?;
        let before = read(link, order)?;
        Ok(Look {
            met: Some(met),
            pace: Pace {
                gap: ms(50),
                hard: false,
                closest: None,
                refresh: secs(1),
                check: Some(secs(5)),
                in_flight: None,
            },
            dark: Some(before["on"] == false),
            before: Some(Before(before)),
            ..Look::new(
                Shape::Point,
                CountFrom::Device,
                Session {
                    token: String::new(),
                    order,
                    number: 0,
                    open: 0,
                },
            )
        })
    }

    /// A lamp that is off comes on with the first scene.
    fn enter(link: &mut dyn Link, _: Option<&Before>, session: &mut Session) -> Outcome<()> {
        let question = json!({ "id": link.fresh(), "method": "udp_sess_new", "params": [] });
        session.token = ask(link, &datagram(question, None), |bytes| {
            let answer: Value = from_slice(bytes).ok()?;
            (answer["method"] == "udp_sess_token").then_some(())?;
            answer["params"]["token"].as_str().map(str::to_owned)
        })?;
        Ok(())
    }

    /// The colour at full strength and the brightness beside it: the lamp takes no brightness from a
    /// colour.
    fn frame(session: &mut Session, frame: &Frame<Rgb8>, out: &mut Out) {
        let rgb = frame.light[0].bytes();
        let top = rgb.iter().copied().max().unwrap_or(0);
        let full = rgb.map(|v| (f32::from(v) * 255.0 / f32::from(top.max(1))).round() as u8);
        let whole = full.iter().fold(0, |sum, v| sum << 8 | u32::from(*v));
        let bright = ((u32::from(top) * 100 + 127) / 255).max(1);
        session.number = session.number.wrapping_add(1);
        let order = json!({
            "id": session.number, "method": session.order.method("set_scene"),
            "params": ["color", whole, bright, 0, "sudden"],
        });
        out.push(datagram(order, Some(&session.token)));
    }

    fn check(session: &mut Session, out: &mut Out) {
        session.open = session.open.saturating_add(1);
        // Spelt as the lamp wants it.
        let alive = json!({
            "id": 0, "method": "udp_sess_keep_alive", "params": ["keeplive_interval", "10"],
        });
        out.push(datagram(alive, Some(&session.token)));
        let power = session.order.method("power");
        let question = json!({ "id": 1, "method": "get_prop", "params": [power] });
        out.ask(Request::line(LINE, question));
    }

    fn heard(session: &mut Session, heard: &Heard) -> News {
        match heard {
            Heard::Message(bytes) => match from_slice::<Value>(bytes) {
                Ok(answer) if answer["result"][0] == "ok" => {
                    session.open = 0;
                    News::Present
                }
                _ => News::Noise,
            },
            Heard::Reply(_, answer) if answer["result"][0] == "off" => News::TakenOver,
            Heard::Reply(_, answer) if answer["result"][0] == "on" => {
                if session.open > MOST_OPEN {
                    News::SessionLost
                } else {
                    News::Alive
                }
            }
            Heard::Reply(..) => News::Noise,
        }
    }

    fn leave(
        link: &mut dyn Link,
        before: Option<&Before>,
        _: Option<&mut Session>,
        end: End,
    ) -> Outcome<()> {
        let was = before.map_or(&Value::Null, |before| &before.0);
        let order = if was["rear"] == true {
            Order::RearScene
        } else {
            Order::Scene
        };
        let on = end == End::PutBack && was["on"] == true;
        link.pause(AFTER_FRAMES)?;
        for _ in 0..2 {
            // Only where the lamp stays on: an off ends a flow anyway.
            let flows = match flow(was).filter(|_| on) {
                Some(flow) => match line(link, &order.method("set_scene"), flow) {
                    // Whether a lamp takes the flow back as it reports it is not known.
                    Err(Trouble::Refused(_)) => false,
                    started => started.map(|_| true)?,
                },
                None => false,
            };
            // Before an off too: it comes on again in the last colour it was given.
            if let Some(colour) = colour(was).filter(|_| !flows) {
                line(link, &order.method("set_scene"), colour)?;
            }
            if !on {
                let off = json!(["off", "sudden", 0]);
                line(link, &order.method("set_power"), off)?;
            }
            if read(link, order)?["on"] == on {
                return Ok(());
            }
            link.pause(AFTER_FRAMES)?;
        }
        Err(Trouble::Silent)
    }
}
