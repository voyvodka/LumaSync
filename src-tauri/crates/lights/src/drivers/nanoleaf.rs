use serde_json::{json, Value};

use crate::driver::{
    ms, secs, txt, Before, Card, Driver, End, Frame, Heard, Link, Look, Met, Method, News, Out,
    Outcome, Pace, Request, Seek, Setup, Trouble, UserStep, Wire,
};
use crate::light::Rgb8;
use crate::shape::{CountFrom, Shape, MOST_ZONES};

mod layout;

/// Panels, the 4D strip and Essentials over Wi-Fi, stream version 2.
/// docs/architecture/light-brands/nanoleaf.md.
pub struct Nanoleaf;

pub struct Session {
    /// In the order of the zones.
    ids: Vec<u16>,
    /// What it showed before us: a power cut brings it back.
    before: Value,
    /// The first panels.
    first: bool,
    /// The first answer holds the state and the scene. Else they are two questions.
    whole: bool,
    /// The first of those two answers, while the second is out.
    state: Option<Value>,
}

const API: u16 = 16021;
const NEW: &str = "/api/v1/new";
const ALL: &str = "/api/v1/{token}/";
const STATE: &str = "/api/v1/{token}/state";
const EFFECTS: &str = "/api/v1/{token}/effects";
const SCENE: &str = "/api/v1/{token}/effects/select";
const LENGTH: &str = "/api/v1/{token}/length";
/// What fits one unfragmented datagram. A frame may name any subset of the lights.
const PER_DATAGRAM: usize = 183;
/// The 4D strip's own mode, in which its camera leads.
const MIRROR: &str = "*Emersion*";

fn call(link: &mut dyn Link, request: Request) -> Outcome<Value> {
    match link.request(request)? {
        (200..=299, answer) => Ok(answer),
        (401 | 403, _) => Err(Trouble::NeedsPairing),
        (code, _) => Err(Trouble::Refused(i64::from(code))),
    }
}

fn put(link: &mut dyn Link, path: &'static str, body: Value) -> Outcome<Value> {
    call(link, Request::send(Method::Put, API, path, body))
}

/// What it shows, as [`Driver::leave`] puts it back. The scene is a bare name or an object, by firmware.
/// `None`: this is no state.
fn shown(state: &Value, scene: &Value) -> Option<Value> {
    let state = state.get("state").unwrap_or(state);
    let value = |key: &str| &state[key]["value"];
    let scene = scene.get("select").unwrap_or(scene);
    Some(json!({
        "on": value("on").as_bool()?, "brightness": value("brightness").as_u64()?,
        "mode": state["colorMode"].as_str()?, "scene": scene.as_str().unwrap_or(""),
        "hue": value("hue"), "sat": value("sat"), "ct": value("ct"),
    }))
}

/// Everything it says about itself, and what it shows. Essentials leave the scene out of the first
/// answer, and some firmware the state.
fn read(link: &mut dyn Link) -> Outcome<(Value, Value)> {
    let all = call(link, Request::get(API, ALL))?;
    let mut ask_if_missing = |found: &Value, path| match found {
        Value::Null => call(link, Request::get(API, path)),
        found => Ok(found.clone()),
    };
    let state = ask_if_missing(&all["state"], STATE)?;
    let scene = ask_if_missing(&all["effects"]["select"], SCENE)?;
    let now = shown(&state, &scene).ok_or(Trouble::Garbled("state"))?;
    Ok((all, now))
}

fn is_first(all: &Value) -> bool {
    all["model"] == "NL22"
}

/// `None`: it cannot be told. The first panels give our stream and an effect that was never saved one
/// name, and newer firmware gives the stream none.
fn is_streaming(now: &Value, first: bool) -> Option<bool> {
    match now["scene"].as_str() {
        Some(name) if name.starts_with("*ExtControl") => Some(true),
        Some("*Dynamic*") if first => None,
        Some("") | None if now["mode"] == "effect" => None,
        _ => Some(false),
    }
}

/// The same scene or colour, whatever its brightness.
fn is_same(now: &Value, before: &Value) -> bool {
    let colour: &[&str] = match now["mode"].as_str() {
        Some("hs") => &["mode", "hue", "sat"],
        Some("ct") => &["mode", "ct"],
        _ => &["mode", "scene"],
    };
    colour.iter().all(|key| now[key] == before[key])
}

/// Somebody has chosen a scene of their own. The full brightness is ours unless they have changed that too.
/// One that is off keeps it: every order about its state switches it on.
fn give_brightness_back(link: &mut dyn Link, before: &Value, now: &Value) -> Outcome<()> {
    let own = &before["brightness"];
    if own.is_u64() && now["on"] == true && now["brightness"] == 100 {
        put(link, STATE, json!({ "brightness": { "value": own } }))?;
    }
    Ok(())
}

/// An effect that was never saved cannot be asked for; the last colour can.
fn within_reach(before: &Value) -> Value {
    let mut goal = before.clone();
    let scene = before["scene"].as_str().unwrap_or("");
    let lost = scene.is_empty() || (scene.starts_with('*') && before["mirror"].is_null());
    if before["mode"] == "effect" && lost {
        goal["mode"] = "hs".into();
    }
    goal
}

/// The colour comes last: it ends the stream, so once it is there the rest has been put back too.
fn put_back(link: &mut dyn Link, goal: &Value) -> Outcome<()> {
    let value = |key: &str| json!({ "value": goal[key] });
    put(link, STATE, json!({ "brightness": value("brightness") }))?;
    let (path, body) = match goal["mode"].as_str() {
        Some("effect") if !goal["mirror"].is_null() => {
            let mirror = json!({
                "command": "activateScreenMirror", "screenMirrorMode": goal["mirror"],
            });
            (EFFECTS, json!({ "write": mirror }))
        }
        Some("effect") => (EFFECTS, json!({ "select": goal["scene"] })),
        Some("ct") => (STATE, json!({ "ct": value("ct") })),
        _ => (STATE, json!({ "hue": value("hue"), "sat": value("sat") })),
    };
    put(link, path, body).map(drop)
}

/// How many lights are on the string. It is counted once, when the light gets power, and has been wrong
/// until the next time. Of two counts the smaller one is safe: one light too many and the whole frame is
/// dropped. A count set by hand may be newer than the one that worked.
fn length(link: &mut dyn Link, setup: &Setup) -> Outcome<u16> {
    let told = call(link, Request::get(API, LENGTH))?["numLEDs"].as_u64();
    let told = told
        .and_then(|told| u16::try_from(told).ok())
        .filter(|told| (1..=MOST_ZONES).contains(&usize::from(*told)))
        .ok_or(Trouble::Garbled("numLEDs"))?;
    let known = setup.known_zones.filter(|_| setup.zones.is_none());
    Ok(known
        .filter(|known| *known > 0)
        .map_or(told, |known| known.min(told)))
}

/// Only the vendor's app opens these for a new token.
fn has_no_button(link: &mut dyn Link) -> bool {
    let sight = link.seek().unwrap_or_default();
    txt(&sight, "md").is_some_and(|model| model.starts_with("NL7") || model.starts_with("NL64"))
}

impl Driver for Nanoleaf {
    const CARD: Card = Card {
        brand: "nanoleaf",
        seek: Seek::Mdns("_nanoleafapi._tcp.local."),
        wire: Wire::udp(60222),
        answers: true,
        apart: ms(0),
    };
    type Light = Rgb8;
    type Session = Session;

    fn met(answer: &[u8]) -> Option<Met> {
        let id = txt(answer, "id").filter(|id| !id.is_empty())?;
        Some(Met {
            identity: Some(id.to_lowercase()),
            model: txt(answer, "md").map(str::to_owned),
            name: txt(answer, "name").map(str::to_owned),
        })
    }

    fn pair(link: &mut dyn Link) -> Outcome<String> {
        let request = Request {
            method: Method::Post,
            ..Request::get(API, NEW)
        };
        match link.request(request)? {
            // It becomes part of a path.
            (200..=299, answer) => answer["auth_token"]
                .as_str()
                .filter(|token| !token.is_empty())
                .filter(|token| token.bytes().all(|byte| byte.is_ascii_alphanumeric()))
                .map(str::to_owned)
                .ok_or(Trouble::Garbled("auth_token")),
            (401 | 403, _) if has_no_button(link) => {
                Err(Trouble::NeedsUser(UserStep::AllowLocalControl))
            }
            (401 | 403, _) => Err(Trouble::NeedsUser(UserStep::PressButton)),
            (code, _) => Err(Trouble::Refused(i64::from(code))),
        }
    }

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        let (all, mut now) = read(link)?;
        if now["scene"] == MIRROR {
            let ask = json!({ "write": { "command": "getScreenMirrorMode" } });
            now["mirror"] = match put(link, EFFECTS, ask) {
                Ok(answer) => answer["screenMirrorMode"].clone(),
                Err(Trouble::Refused(_)) => Value::Null,
                Err(other) => return Err(other),
            };
        }
        let whole = !all["state"].is_null() && !all["effects"]["select"].is_null();
        let (ids, cells) = match &all["panelLayout"] {
            Value::Null => ((0..length(link, setup)?).collect(), None),
            layout => layout::read(layout).ok_or(Trouble::Garbled("panelLayout"))?,
        };
        let (shape, count_from) = match cells {
            Some(cells) => (Shape::Surface { cells }, CountFrom::Device),
            None if ids.len() == 1 => (Shape::Point, CountFrom::Device),
            None => {
                let (zones, count_from) = setup.zones_or(ids.len() as u16);
                (Shape::Chain { zones }, count_from)
            }
        };
        let first = is_first(&all);
        let gap = match shape {
            // They lock up for seconds above 20 frames a second.
            _ if first => 100,
            Shape::Surface { .. } => 50,
            _ => 33,
        };
        let streaming = is_streaming(&now, first);
        // While it streams it no longer says what it showed before.
        let known = setup
            .before
            .as_ref()
            .filter(|_| streaming != Some(false))
            .map_or(&now, |Before(before)| before);
        let session = Session {
            ids,
            before: known.clone(),
            first,
            whole,
            state: None,
        };
        Ok(Look {
            // Its serial number here is another one than the id it is found by.
            met: Some(Met {
                identity: None,
                model: all["model"].as_str().map(str::to_owned),
                name: all["name"].as_str().map(str::to_owned),
            }),
            pace: Pace {
                gap: ms(gap),
                hard: false,
                closest: None,
                refresh: secs(1),
                check: Some(if whole { secs(5) } else { ms(2500) }),
                in_flight: None,
            },
            dark: Some(now["on"] == false),
            before: Some(Before(now)),
            streaming,
            ..Look::new(shape, count_from, session)
        })
    }

    fn enter(link: &mut dyn Link, _: Option<&Before>, _: &mut Session) -> Outcome<()> {
        let stream = json!({
            "command": "display", "animType": "extControl", "extControlVersion": "v2",
        });
        put(link, EFFECTS, json!({ "write": stream }))?;
        let full = json!({ "on": { "value": true }, "brightness": { "value": 100 } });
        put(link, STATE, full).map(drop)
    }

    fn frame(session: &mut Session, frame: &Frame<Rgb8>, out: &mut Out) {
        // At ten frames a second the first panels need their own fade. One value for the whole datagram:
        // two of them in one have frozen a strip.
        let fade = u16::from(session.first && !frame.cut).to_be_bytes();
        let mut light = frame.light.iter();
        for ids in session.ids.chunks(PER_DATAGRAM) {
            let packet = out.packet();
            packet.extend((ids.len() as u16).to_be_bytes());
            for id in ids {
                packet.extend(id.to_be_bytes());
                packet.extend(light.next().map_or([0; 3], |light| light.bytes()));
                packet.push(0);
                packet.extend(fade);
            }
        }
    }

    fn check(session: &mut Session, out: &mut Out) {
        let path = match session.state {
            _ if session.whole => ALL,
            None => STATE,
            Some(_) => SCENE,
        };
        out.ask(Request::get(API, path));
    }

    fn heard(session: &mut Session, heard: &Heard) -> News {
        let answer = match heard {
            Heard::Reply(200, answer) => *answer,
            Heard::Reply(401 | 403, _) => return News::Trouble(Trouble::NeedsPairing),
            _ => return News::Noise,
        };
        let now = if session.whole {
            shown(answer, &answer["effects"]["select"])
        } else if let Some(now) = shown(answer, &Value::Null) {
            if now["on"] == true {
                session.state = Some((*answer).clone());
                // Half an answer neither confirms a doubt nor ends it.
                return News::Present;
            }
            Some(now)
        } else {
            let state = session.state.take();
            state.and_then(|state| shown(&state, answer))
        };
        match now {
            None => News::Alive,
            Some(now) if now["on"] == false => News::TakenOver,
            Some(now) if is_streaming(&now, session.first) != Some(false) => News::Alive,
            Some(now) if is_same(&now, &session.before) => News::SessionLost,
            Some(_) => News::TakenOver,
        }
    }

    fn last_word(
        link: &mut dyn Link,
        before: Option<&Before>,
        session: &mut Session,
    ) -> Outcome<()> {
        let Some(Before(before)) = before else {
            return Ok(());
        };
        let (_, now) = read(link)?;
        if is_streaming(&now, session.first) == Some(false) {
            give_brightness_back(link, before, &now)?;
        }
        Ok(())
    }

    fn leave(
        link: &mut dyn Link,
        before: Option<&Before>,
        _: Option<&mut Session>,
        end: End,
    ) -> Outcome<()> {
        let mut off = end == End::Dark;
        if let Some(Before(before)) = before {
            let (all, now) = read(link)?;
            let goal = within_reach(before);
            let same = is_same(&now, &goal);
            // Somebody has chosen something since the last question.
            let chosen = is_streaming(&now, is_first(&all)) == Some(false) && !same;
            let done = same && ["on", "brightness"].iter().all(|key| now[key] == goal[key]);
            if chosen {
                give_brightness_back(link, before, &now)?;
            } else if !done {
                put_back(link, &goal)?;
                off |= goal["on"] == false || now["on"] == false;
            }
        }
        // Last: each of the others switches it on.
        if off || before.is_none() {
            put(link, STATE, json!({ "on": { "value": false } }))?;
        }
        Ok(())
    }
}
