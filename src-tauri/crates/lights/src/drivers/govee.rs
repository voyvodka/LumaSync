use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{from_slice, from_str, json, Value};

use crate::driver::{
    ask, ms, secs, Before, Card, Driver, End, Frame, Heard, Link, Look, Met, News, Out, Outcome,
    Pace, Seek, Setup, To, Trouble, UserStep, Wire,
};
use crate::light::{Profile, Rgb8};
use crate::shape::{CountFrom, Shape};

/// The "LAN Control" API and its colour stream. docs/architecture/light-brands/govee.md.
pub struct Govee;

pub struct Session {
    blend: bool,
    /// As many colours as the lamp takes. Many go dark over one more.
    most: usize,
    /// Its `status` says whether it is in the stream.
    tells: bool,
    /// It says nothing at all while it is in the stream.
    mute: bool,
    /// It was in no white when the stream began, so one it is in now is somebody's.
    coloured: bool,
    /// What it has said since it was last asked: it is in the stream, and in a white.
    armed: bool,
    white: bool,
}

/// What others have proven per model: `leds` it takes at most, 0 for one that shows no stream, and
/// `leds_blended` where blending changes that; `zones` where fewer are the better start; `blend`;
/// `curve`; `pace` as [colours up to, gap in ms]; `mute` where nothing is answered during a stream;
/// `keeps_picture` where the last one stays up after it. A model that is not in it, or has no `leds`,
/// asks the user.
const MODELS: &str = include_str!("govee/models.json");

/// The count is one byte.
const MOST: u64 = 255;
const GAP: u64 = 33;

/// The `status` payload of firmware that shows no stream: its two length bytes are swapped.
const NO_STREAM: &str = "uwEAsgAI";

/// `BB`, length high, length low, opcode, data, XOR of all before. The length has to be the data's
/// own: firmware drops, cuts or ignores a wrong one.
fn stream(op: u8, data: &[u8]) -> Vec<u8> {
    let [high, low] = (data.len() as u16).to_be_bytes();
    let mut raw = vec![0xBB, high, low, op];
    raw.extend_from_slice(data);
    raw.push(raw.iter().fold(0, |sum, byte| sum ^ byte));
    command("razer", json!({ "pt": STANDARD.encode(raw) }))
}

fn command(cmd: &str, data: Value) -> Vec<u8> {
    json!({ "msg": { "cmd": cmd, "data": data } })
        .to_string()
        .into_bytes()
}

fn question(cmd: &str) -> Vec<u8> {
    command(cmd, json!({}))
}

fn reply(bytes: &[u8], cmd: &str) -> Option<Value> {
    let mut answer: Value = from_slice(bytes).ok()?;
    let message = answer.get_mut("msg")?;
    (message["cmd"] == cmd).then(|| message["data"].take())
}

/// Whether the lamp takes a stream now, from its `status` reply.
fn armed(status: &Value) -> Option<bool> {
    match STANDARD.decode(status["pt"].as_str()?).ok()?[..] {
        [0xBB, 0, 1, 0xB2, armed, sum] if sum == armed ^ 0x08 => Some(armed > 0),
        _ => None,
    }
}

/// An answer that does not say whether the lamp is on is none.
fn state(link: &mut dyn Link) -> Outcome<Value> {
    ask(link, &question("devStatus"), |bytes| {
        reply(bytes, "devStatus").filter(|now| now["onOff"].is_u64())
    })
}

fn status(link: &mut dyn Link) -> Outcome<Value> {
    ask(link, &question("status"), |bytes| reply(bytes, "status"))
}

fn is_off(state: &Value) -> bool {
    state["onOff"] == 0
}

fn kelvin(state: &Value) -> u64 {
    state["colorTemInKelvin"].as_u64().unwrap_or(0)
}

/// The colour or white the lamp has stored, as an order. `None`: it did not say it.
fn own_colour(state: &Value) -> Option<Value> {
    let [r, g, b] = ["r", "g", "b"].map(|channel| {
        let value = state["color"][channel].as_u64()?;
        u8::try_from(value).ok()
    });
    match (r, g, b, kelvin(state)) {
        (Some(r), Some(g), Some(b), white) => {
            Some(json!({ "color": { "r": r, "g": g, "b": b }, "colorTemInKelvin": white }))
        }
        (_, _, _, 0) => None,
        (_, _, _, white) => {
            Some(json!({ "color": { "r": 0, "g": 0, "b": 0 }, "colorTemInKelvin": white }))
        }
    }
}

fn black() -> Value {
    json!({ "color": { "r": 0, "g": 0, "b": 0 }, "colorTemInKelvin": 0 })
}

/// A lamp that is off would come on in its own colour, and one in white shows no stream or shows it
/// through its white LEDs: both are painted black first and get their colour back at the end. Any other
/// is not: a colour ends a scene that the lamp may otherwise go back to.
fn hides_a_stream(state: &Value) -> bool {
    is_off(state) || kelvin(state) > 0
}

/// It is in our black, and was not before us. A lamp can come to that whatever `Before` says: it is
/// painted for what it shows each time it is opened.
fn is_left_black(now: &Value, before: &Value) -> bool {
    let own = own_colour(before);
    own.is_some() && own != Some(black()) && own_colour(now) == Some(black())
}

/// A lamp comes on in the last colour it was given, also after an off.
fn give_colour_back(link: &mut dyn Link, of: &Value) -> Outcome<()> {
    if let Some(colour) = own_colour(of) {
        if !paint(link, &colour)? {
            return Err(Trouble::Refused(0));
        }
        link.pause(ms(150))?;
    }
    Ok(())
}

/// Commands back to back are lost, so each has its gap and is read back and sent again. `false`: it
/// answered each time, and does not do it. Some lamps report the old state for 0.4 s.
fn order(
    link: &mut dyn Link,
    cmd: &str,
    data: &Value,
    holds: impl Fn(&Value) -> bool,
) -> Outcome<bool> {
    for _ in 0..3 {
        link.send(&command(cmd, data.clone()))?;
        link.pause(ms(250))?;
        if holds(&state(link)?) {
            return Ok(true);
        }
        link.pause(ms(150))?;
    }
    Ok(false)
}

fn turn(link: &mut dyn Link, on: bool) -> Outcome<()> {
    let on = u8::from(on);
    if order(link, "turn", &json!({ "value": on }), |now| {
        now["onOff"] == on
    })? {
        Ok(())
    } else {
        Err(Trouble::Refused(0))
    }
}

/// A lamp may keep another white than the one it is given, so one that is in some white will do.
/// `false`: it answers, and has another colour.
fn paint(link: &mut dyn Link, colour: &Value) -> Outcome<bool> {
    let holds = |now: &Value| own_colour(now).as_ref() == Some(colour);
    let white = kelvin(colour);
    let took = order(link, "colorwc", colour, |now| {
        holds(now) || white > 0 && kelvin(now) == white
    })?;
    Ok(took || white > 0 && kelvin(&state(link)?) > 0)
}

/// Starts the stream, before any picture: a second start can be seen as a blink. It is sent again to a
/// lamp that says it did not take the first, and blindly to one that never says so: that one would keep
/// its own colour, and nobody would know. One that says nothing is not waited for: some are mute from
/// here on.
fn start_stream(link: &mut dyn Link, tells: bool) -> Outcome<()> {
    let start = stream(0xB1, &[1]);
    if !tells {
        link.send(&start)?;
        link.pause(ms(300))?;
    }
    for _ in 0..3 {
        link.send(&start)?;
        // A frame right behind it is lost.
        link.pause(ms(100))?;
        if !tells {
            return Ok(());
        }
        // The first answers may be to older questions.
        for _ in 0..4 {
            if says_armed(link)? != Some(false) {
                return Ok(());
            }
            link.pause(ms(200))?;
        }
    }
    Err(Trouble::Refused(0))
}

/// Asked once. `None`: no answer.
fn once(link: &mut dyn Link, cmd: &str) -> Outcome<Option<Value>> {
    link.send(&question(cmd))?;
    loop {
        match link.hear(ms(400)) {
            Ok(bytes) => {
                if let Some(answer) = reply(&bytes, cmd) {
                    return Ok(Some(answer));
                }
            }
            Err(Trouble::Silent) => return Ok(None),
            Err(other) => return Err(other),
        }
    }
}

/// `None`: no answer, or one that does not say it.
fn says_armed(link: &mut dyn Link) -> Outcome<Option<bool>> {
    Ok(once(link, "status")?.as_ref().and_then(armed))
}

/// Ends the stream and reads that back. Silence may be a mute lamp that did not get the order, so it is
/// told again. One that answers and never says its mode is told twice, or three times when it should
/// say it.
fn end_stream(link: &mut dyn Link, tells: bool) -> Outcome<()> {
    let mut trouble = Trouble::Silent;
    for told in 1..=3 {
        link.send(&stream(0xB1, &[0]))?;
        link.pause(ms(400))?;
        let says = if tells { says_armed(link)? } else { None };
        match says {
            Some(false) => return Ok(()),
            Some(true) => trouble = Trouble::Refused(0),
            None if told < 2 + u8::from(tells) => {}
            None => {
                if once(link, "devStatus")?.is_some_and(|now| now["onOff"].is_u64()) {
                    return Ok(());
                }
            }
        }
        link.pause(ms(150))?;
    }
    Err(trouble)
}

/// Reads the lamp, and whether it was in our stream and mute because of it: some models answer nothing
/// from the start of a stream to its end, also after the app that started it has crashed. Only for a
/// lamp we still owe its end is the stream ended to find out.
fn state_or_mute(link: &mut dyn Link, ours: bool) -> Outcome<(Value, bool)> {
    match state(link) {
        Err(Trouble::Silent) if ours => {
            link.send(&stream(0xB1, &[0]))?;
            link.pause(ms(400))?;
            Ok((state(link)?, true))
        }
        now => Ok((now?, false)),
    }
}

impl Driver for Govee {
    const CARD: Card = Card {
        brand: "govee",
        seek: Seek::Ask {
            // Some newer models do not hear the multicast.
            to: &[To::Multicast([239, 255, 255, 250]), To::Broadcast],
            port: 4001,
            bytes: br#"{"msg":{"cmd":"scan","data":{"account_topic":"reserve"}}}"#,
        },
        wire: Wire::Udp {
            port: 4003,
            answers_on: Some(4002),
        },
        answers: true,
        apart: ms(0),
    };
    type Light = Rgb8;
    type Session = Session;

    /// The address in the answer is not read: some models leave it out, and the sender's is the true one.
    fn met(answer: &[u8]) -> Option<Met> {
        let about = reply(answer, "scan")?;
        let short = |field: &str| {
            let text = about[field].as_str()?;
            (1..=64).contains(&text.len()).then_some(text)
        };
        Some(Met {
            identity: Some(short("device")?.to_lowercase()),
            model: short("sku").map(str::to_owned),
            name: None,
        })
    }

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        let (now, was_mute) = match state_or_mute(link, setup.before.is_some()) {
            // The answer to a search comes to another port than the others.
            Err(Trouble::Silent) if link.seek().is_ok() => return Err(Trouble::Unheard),
            read => read?,
        };
        // Who it is stands in the search reply alone, and not every lamp answers that every time.
        let met = match link.seek() {
            Ok(answer) => Self::met(&answer),
            Err(stop @ (Trouble::Cancelled | Trouble::TimedOut)) => return Err(stop),
            Err(_) => None,
        };
        let status = match status(link) {
            Ok(status) => status,
            Err(Trouble::Silent) => Value::Null,
            Err(other) => return Err(other),
        };
        if status["pt"] == NO_STREAM {
            return Err(Trouble::Unsupported);
        }
        let armed = armed(&status);
        // Only what was understood: it goes to disk, and an answer can hold anything.
        let mut before = own_colour(&now).unwrap_or_default();
        before["onOff"] = now["onOff"].clone();

        let models: Value = from_str(MODELS).unwrap_or_default();
        let name = met.as_ref().and_then(|met| met.model.as_ref());
        let model = &models[name.or(setup.model.as_ref()).map_or("", String::as_str)];
        let blend = setup.blend.or(model["blend"].as_bool()).unwrap_or(false);
        let leds = model["leds_blended"].as_u64().filter(|_| blend);
        let leds = leds.or(model["leds"].as_u64());
        if leds == Some(0) {
            return Err(Trouble::Unsupported);
        }
        let known = model["zones"].as_u64().or(leds);
        let (zones, count_from) = match (setup.zones_by_hand(), known) {
            (Ok(zones), _) => (zones, CountFrom::User),
            (_, Some(zones)) => (zones as u16, CountFrom::Table),
            _ => return Err(Trouble::NeedsUser(UserStep::SetZoneCount)),
        };
        let keeps_picture = model["keeps_picture"] == true;
        if keeps_picture {
            // `leave` has to know it, and after a crash has nothing else to know it from.
            before["keepsPicture"] = true.into();
        }
        let streaming = match (&setup.before, armed) {
            _ if was_mute => Some(true),
            (Some(Before(before)), _) if is_left_black(&now, before) => Some(true),
            // Out of the stream it may still show our last picture.
            (Some(Before(before)), Some(false))
                if keeps_picture && own_colour(&now) == own_colour(before) =>
            {
                None
            }
            _ => armed,
        };
        let most = leds.unwrap_or(MOST).min(MOST);
        let sent = most.min(zones.into());
        let gap = model["pace"].as_array().and_then(|steps| {
            let step = steps.iter().find(|step| step[0].as_u64() >= Some(sent))?;
            step[1].as_u64()
        });
        // Only these are laid along the lamp in the same way by all firmware.
        let whole = leds.and_then(|leds| u16::try_from(leds).ok()).unwrap_or(0);
        let counts = (1..=whole).filter(|zones| whole.is_multiple_of(*zones));
        Ok(Look {
            met,
            counts: counts.collect(),
            profile: if model["curve"] == "srgb" {
                Profile::SRGB
            } else {
                Profile::LINEAR
            },
            pace: Pace {
                gap: ms(gap.unwrap_or(GAP)),
                hard: false,
                closest: None,
                refresh: ms(500),
                check: Some(secs(5)),
                in_flight: None,
            },
            before: Some(Before(before)),
            streaming,
            dark: Some(is_off(&now)),
            ..Look::new(
                Shape::Chain { zones },
                count_from,
                Session {
                    blend,
                    most: most as usize,
                    tells: armed.is_some(),
                    mute: model["mute"] == true,
                    coloured: kelvin(&now) == 0,
                    armed: false,
                    white: false,
                },
            )
        })
    }

    fn enter(link: &mut dyn Link, now: Option<&Before>, session: &mut Session) -> Outcome<()> {
        if let Some(Before(now)) = now {
            // Without a colour to give back later it is left as it is.
            if hides_a_stream(now) && own_colour(now).is_some() {
                session.coloured = paint(link, &black())?;
                link.pause(ms(150))?;
            }
            // Before the stream: on some models it ends one.
            if is_off(now) {
                turn(link, true)?;
            }
        }
        link.pause(ms(150))?;
        start_stream(link, session.tells)
    }

    fn frame(session: &mut Session, frame: &Frame<Rgb8>, out: &mut Out) {
        let light = &frame.light[..frame.light.len().min(session.most)];
        let mut data = vec![u8::from(session.blend), light.len() as u8];
        data.extend(light.iter().flat_map(|light| light.bytes()));
        out.push(stream(0xB0, &data));
    }

    /// The stream's state, and the lamp's: that tells a white somebody has chosen, and is all that firmware
    /// without the first one says.
    fn check(session: &mut Session, out: &mut Out) {
        session.armed = false;
        if session.tells {
            out.push(question("status"));
        }
        out.push(question("devStatus"));
    }

    fn heard(session: &mut Session, heard: &Heard) -> News {
        let Heard::Message(bytes) = heard else {
            return News::Noise;
        };
        if let Some(now) = reply(bytes, "status") {
            session.armed = armed(&now) == Some(true);
            return match armed(&now) {
                _ if is_off(&now) => News::TakenOver,
                Some(false) => News::SessionLost,
                None if session.mute => News::SessionLost,
                // The other answer said it, and this one does not deny it.
                _ if session.white => News::Noise,
                _ => News::Alive,
            };
        }
        let Some(now) = reply(bytes, "devStatus") else {
            return News::Noise;
        };
        // Its white LEDs outshine the stream. Out of the stream it may be the white from before.
        session.white = session.coloured && session.armed && kelvin(&now) > 0;
        if is_off(&now) || session.white {
            News::TakenOver
        } else if session.mute {
            News::SessionLost
        } else if session.tells && !session.armed {
            News::Noise
        } else {
            News::Alive
        }
    }

    /// Somebody has switched it off, or chosen a white. It may be in our black, and firmware that such an
    /// order leaves in the stream would show the last picture again. One that keeps the picture is painted
    /// in the colour it has.
    fn last_word(
        link: &mut dyn Link,
        before: Option<&Before>,
        session: &mut Session,
    ) -> Outcome<()> {
        let Some(Before(before)) = before else {
            return Ok(());
        };
        link.pause(ms(150))?;
        end_stream(link, session.tells)?;
        let now = state(link)?;
        if is_left_black(&now, before) {
            give_colour_back(link, before)
        } else if before["keepsPicture"] == true {
            give_colour_back(link, &now)
        } else {
            Ok(())
        }
    }

    fn leave(
        link: &mut dyn Link,
        before: Option<&Before>,
        session: Option<&mut Session>,
        end: End,
    ) -> Outcome<()> {
        link.pause(ms(150))?;
        let before = before.map(|Before(before)| before);
        let off = end == End::Dark || before.is_some_and(is_off);
        let keeps_picture = before.is_some_and(|before| before["keepsPicture"] == true);
        if off && !keeps_picture && !before.is_some_and(hides_a_stream) {
            // Out of the stream it would show its own colour before the Off. Read back below.
            link.send(&command("turn", json!({ "value": 0 })))?;
            link.pause(ms(250))?;
        }
        end_stream(link, session.is_none_or(|session| session.tells))?;
        if let Some(before) = before {
            if keeps_picture || is_left_black(&state(link)?, before) {
                give_colour_back(link, before)?;
            }
        }
        if off {
            turn(link, false)?;
        }
        Ok(())
    }
}
