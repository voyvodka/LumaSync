use serde_json::{from_slice, json, Value};

use crate::driver::{
    ask, ms, quiet, secs, Before, Card, Driver, End, Frame, Heard, Link, Look, Met, News, Out,
    Outcome, Pace, Seek, Setup, To, Trouble, UserStep, Wire,
};
use crate::light::Rgb8;
use crate::shape::{CountFrom, Shape};

/// docs/architecture/light-brands/wiz.md.
pub struct Wiz;

pub struct Session {
    /// The lowest brightness this bulb takes, in percent.
    lowest: u32,
    /// Asked for since it last said anything.
    waiting: u8,
}

const PILOT: &[u8] = br#"{"method":"getPilot","params":{}}"#;
const SYSTEM: &[u8] = br#"{"method":"getSystemConfig","params":{}}"#;
const MODEL: &[u8] = br#"{"method":"getModelConfig","params":{}}"#;
/// Twelve of twelve bulbs on this firmware stopped answering after an off.
const HANGS_AFTER_OFF: &str = "1.39.1";
/// For a bulb that does not say it.
const LOWEST: u32 = 10;
/// This many orders without an answer, and it may have had no power: what it shows then is no choice
/// of a person.
const AWAY: u8 = 3;
/// The day's schedule of the vendor's app, "Rhythm", as pywizlight numbers it.
const SCHEDULE: u32 = 1000;

/// The answer to `method`: what it says, or why it does not.
fn answer(bytes: &[u8], method: &str) -> Option<Outcome<Value>> {
    let mut reply: Value = from_slice(bytes).ok()?;
    if reply["method"] != method {
        return None;
    }
    if let Some(trouble) = refusal(&reply) {
        return Some(Err(trouble));
    }
    let result = reply.get_mut("result")?.take();
    result.is_object().then_some(Ok(result))
}

fn refusal(reply: &Value) -> Option<Trouble> {
    Some(match reply["error"]["code"].as_i64()? {
        // The bulb wants signed orders, or it does not take this one: see [`show`].
        -32602 | -32605 => Trouble::NeedsUser(UserStep::AllowLocalControl),
        code => Trouble::Refused(code),
    })
}

fn set(link: &mut dyn Link, params: Value) -> Outcome<()> {
    let order = json!({ "method": "setPilot", "params": params }).to_string();
    ask(link, order.as_bytes(), |bytes| answer(bytes, "setPilot"))?.map(drop)
}

/// Whether it has red, green and blue. The same search finds sockets, fans and white bulbs, and an
/// order for a colour could switch those on.
fn has_colour(system: &Value, pilot: &Value) -> bool {
    match system["moduleName"].as_str() {
        Some(name) => name
            .split('_')
            .nth(1)
            .is_some_and(|kind| kind.contains("RGB")),
        // The oldest firmware does not say what it is.
        None => pilot["r"].is_u64(),
    }
}

fn black(lowest: u32) -> Value {
    json!({ "r": 0, "g": 0, "b": 0, "dimming": lowest })
}

fn is_black(shown: &Value) -> bool {
    let is_zero = |key: &str| shown[key].as_u64().unwrap_or(0) == 0;
    shown["r"].is_u64() && ["r", "g", "b", "c", "w"].into_iter().all(is_zero)
}

/// What the bulb showed, as it takes it back: a scene, a white or a colour. It reports the other two
/// as zeros and refuses them.
fn picture(was: &Value) -> Value {
    let above_zero = |key: &str| was[key].as_u64().is_some_and(|value| value > 0);
    let kind: &[&str] = if above_zero("sceneId") {
        &["sceneId", "speed"]
    } else if above_zero("temp") {
        &["temp"]
    } else {
        &["r", "g", "b", "c", "w"]
    };
    let mut params = json!({});
    for key in kind.iter().chain(&["dimming"]) {
        if was[*key].is_u64() {
            params[*key] = was[*key].clone();
        }
    }
    params
}

/// Tells it what it showed before. On the schedule it reports the scene of the hour, and that scene by
/// itself would end the schedule. `on`: switches it on too.
fn show(link: &mut dyn Link, was: &Value, on: bool) -> Outcome<()> {
    let with_state = |mut params: Value| {
        if on {
            params["state"] = json!(true);
        }
        params
    };
    if was["schedule"] == true {
        match set(link, with_state(json!({ "sceneId": SCHEDULE }))) {
            Err(Trouble::NeedsUser(_)) => quiet(link, ms(400))?,
            done => return done,
        }
    }
    let shown = with_state(picture(was));
    if shown == json!({}) {
        return Ok(());
    }
    set(link, shown)
}

impl Driver for Wiz {
    const CARD: Card = Card {
        brand: "wiz",
        seek: Seek::Ask {
            to: &[To::Broadcast],
            port: 38899,
            bytes: PILOT,
        },
        wire: Wire::udp(38899),
        answers: true,
        apart: ms(0),
    };
    type Light = Rgb8;
    type Session = Session;

    fn met(bytes: &[u8]) -> Option<Met> {
        let pilot = answer(bytes, "getPilot")?.ok()?;
        let mac = pilot["mac"].as_str().filter(|mac| !mac.is_empty())?;
        Some(Met {
            identity: Some(mac.to_lowercase()),
            ..Met::default()
        })
    }

    fn look(link: &mut dyn Link, _: &Setup) -> Outcome<Look<Session>> {
        let pilot = ask(link, PILOT, |bytes| {
            answer(bytes, "getPilot")
                .filter(|pilot| !matches!(pilot, Ok(pilot) if !pilot["state"].is_boolean()))
        })??;
        let system = ask(link, SYSTEM, |bytes| answer(bytes, "getSystemConfig"))??;
        if !has_colour(&system, &pilot) {
            return Err(Trouble::Unsupported);
        }
        // Older firmware does not know the question.
        let model = match ask(link, MODEL, |bytes| answer(bytes, "getModelConfig")) {
            Ok(Ok(model)) => model,
            Ok(Err(_)) | Err(Trouble::Silent) => Value::Null,
            Err(other) => return Err(other),
        };
        let lowest = model["minDimLevel"]
            .as_u64()
            .and_then(|percent| u32::try_from(percent).ok())
            .filter(|percent| (1..=100).contains(percent))
            .unwrap_or(LOWEST);
        let met = Met {
            identity: pilot["mac"].as_str().map(str::to_lowercase),
            model: system["moduleName"].as_str().map(str::to_owned),
            name: None,
        };
        let mut before = picture(&pilot);
        before["state"] = pilot["state"].clone();
        before["schedule"] = json!(pilot["schdPsetId"].as_u64().is_some_and(|id| id > 0));
        before["hangs"] = json!(system["fwVersion"] == HANGS_AFTER_OFF);
        Ok(Look {
            met: Some(met),
            pace: Pace {
                check: Some(secs(5)),
                ..Pace::CAREFUL
            },
            // The firmware that hangs is left on, in black.
            dark: Some(pilot["state"] == false || is_black(&before)),
            before: Some(Before(before)),
            ..Look::new(
                Shape::Point,
                CountFrom::Device,
                Session { lowest, waiting: 0 },
            )
        })
    }

    /// It is told what it shows already: nobody sees that, and a bulb that takes no orders says so
    /// before it counts as lit. A lamp with a gradient may refuse just that, so black decides. One that is
    /// off comes on black, by name, since nobody has shown that a colour alone switches every bulb on.
    fn enter(link: &mut dyn Link, now: Option<&Before>, session: &mut Session) -> Outcome<()> {
        let lit = now.map(|now| &now.0).filter(|now| now["state"] == true);
        if let Some(now) = lit.filter(|now| picture(now) != json!({})) {
            match show(link, now, true) {
                Err(Trouble::NeedsUser(_)) => quiet(link, ms(400))?,
                done => return done,
            }
        }
        let mut dark = black(session.lowest);
        dark["state"] = json!(true);
        set(link, dark)
    }

    /// The colour at full strength and the brightness beside it, so a dark tone keeps its hue. Under
    /// the lowest brightness the colour gets darker instead. Black is not an off: an off the bulb
    /// reports is then always a person's.
    fn frame(session: &mut Session, frame: &Frame<Rgb8>, out: &mut Out) {
        let rgb = frame.light[0].bytes().map(u32::from);
        let top = rgb.iter().copied().max().unwrap_or(0);
        let dimming = ((top * 100 + 127) / 255).max(session.lowest);
        let [r, g, b] = rgb.map(|v| ((v * 100 + dimming / 2) / dimming).min(255));
        let params = json!({ "r": r, "g": g, "b": b, "dimming": dimming });
        out.push(json!({ "method": "setPilot", "params": params }).to_string());
        session.waiting = session.waiting.saturating_add(1);
    }

    fn check(session: &mut Session, out: &mut Out) {
        out.push(PILOT);
        session.waiting = session.waiting.saturating_add(1);
    }

    fn heard(session: &mut Session, heard: &Heard) -> News {
        let Heard::Message(bytes) = heard else {
            return News::Noise;
        };
        let yes = answer(bytes, "setPilot");
        let is_yes = yes.is_some();
        let pilot = match yes.or_else(|| answer(bytes, "getPilot")) {
            Some(Ok(pilot)) => pilot,
            Some(Err(trouble)) => return News::Trouble(trouble),
            None => return News::Noise,
        };
        let away = std::mem::take(&mut session.waiting) > AWAY;
        if is_yes {
            return News::Present;
        }
        let scene = pilot["sceneId"].as_u64().is_some_and(|id| id > 0);
        if (pilot["state"] == false || scene) && !away {
            News::TakenOver
        } else {
            News::Alive
        }
    }

    fn leave(
        link: &mut dyn Link,
        before: Option<&Before>,
        session: Option<&mut Session>,
        end: End,
    ) -> Outcome<()> {
        let was = before.map_or(&Value::Null, |before| &before.0);
        // The yes to the last frame is still on its way, and would stand for an order that got lost.
        quiet(link, ms(400))?;
        if end == End::PutBack && was["state"] != false {
            return show(link, was, true);
        }
        if was["hangs"] == true {
            return set(
                link,
                black(session.map_or(LOWEST, |session| session.lowest)),
            );
        }
        // It comes back in the last colour it was given, so that has to be the user's.
        match show(link, was, false) {
            Err(Trouble::NeedsUser(_)) => quiet(link, ms(400))?,
            done => done?,
        }
        set(link, json!({ "state": false }))?;
        // A yes has no number, so that could have been a late one to the order before.
        ask(link, PILOT, |bytes| {
            let pilot = answer(bytes, "getPilot")?.ok()?;
            (pilot["state"] == false).then_some(())
        })
    }
}
