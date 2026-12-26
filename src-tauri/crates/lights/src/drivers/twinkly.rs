use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

use crate::driver::{
    ms, secs, Before, Card, Driver, Duration, End, Frame, Heard, Link, Look, Met, Method, News,
    Out, Outcome, Pace, Request, Seek, Setup, To, Trouble, Wire,
};
use crate::light::{Profile, Rgbx8};
use crate::rounding::NEUTRAL;
use crate::shape::{CountFrom, Shape};

mod about;

use about::{cells, uptime, Kind, Version};

/// docs/architecture/light-brands/twinkly.md.
pub struct Twinkly;

/// A login dies with its session; it is not the user's secret.
pub struct Session {
    token: String,
    raw: [u8; 8],
    version: Version,
    count: usize,
    white: bool,
    /// Seconds the login counts, and how often may be asked before it runs out.
    life: u64,
    left: u64,
    /// How long the lights had been running at the login. `None`: they do not say.
    signed_in: Option<u64>,
    /// A new login was begun, and whether this one still counts is not known.
    renewing: bool,
    /// The same as last read, and the questions since.
    uptime: Option<u64>,
    asked: u64,
    /// What they count in a second.
    ticks: u64,
    /// They no longer take our login, and the next question is why.
    refused: bool,
}

const API: u16 = 80;
const AUTH: &str = "X-Auth-Token";
const ABOUT: &str = "/xled/v1/gestalt";
const FIRMWARE: &str = "/xled/v1/fw/version";
const MODE: &str = "/xled/v1/led/mode";
const EFFECT: &str = "/xled/v1/led/effects/current";
const BRIGHTNESS: &str = "/xled/v1/led/out/brightness";
const LAYOUT: &str = "/xled/v1/led/layout/full";
const FRAGMENT: usize = 900;
/// Seconds between two questions, and how long a login counts that does not say so.
const EVERY: u64 = 5;
const LOGIN: u64 = 14_400;
/// No light says so little, and one that did would be signed in to all the time.
const SHORTEST_LOGIN: u64 = 60;
/// Questions between two looks at the uptime.
const UPTIME_EVERY: u64 = 12;
/// Seconds: a slow answer, and questions asked early to check an answer.
const SLACK: u64 = 25;
/// The answer to "movie" when none was ever loaded.
const NO_MOVIE: i64 = 1104;

/// An answer has a code of its own beside the one of HTTP.
fn call(link: &mut dyn Link, request: Request) -> Outcome<Value> {
    match link.request(request)? {
        (200, answer) => match answer["code"].as_i64() {
            None | Some(1000) => Ok(answer),
            Some(code) => Err(Trouble::Refused(code)),
        },
        (status, _) => Err(Trouble::Refused(i64::from(status))),
    }
}

/// `None`: this firmware does not know the question, or the answer cannot be used.
fn if_known(answer: Outcome<Value>) -> Outcome<Option<Value>> {
    match answer {
        Ok(answer) => Ok(Some(answer)),
        Err(Trouble::Refused(_) | Trouble::Garbled(_)) => Ok(None),
        Err(other) => Err(other),
    }
}

/// The token, its bytes, and how many seconds it counts.
fn login(link: &mut dyn Link) -> Outcome<(String, [u8; 8], u64)> {
    let challenge = STANDARD.encode([link.fresh(); 32]);
    let ask = json!({ "challenge": challenge });
    let answer = call(
        link,
        Request::send(Method::Post, API, "/xled/v1/login", ask),
    )?;
    let token = answer["authentication_token"]
        .as_str()
        .ok_or(Trouble::Garbled("login"))?
        .to_owned();
    let raw = STANDARD
        .decode(&token)
        .ok()
        .and_then(|raw| raw.try_into().ok())
        .ok_or(Trouble::Garbled("token"))?;
    let life = answer["authentication_token_expires_in"]
        .as_u64()
        .unwrap_or(LOGIN)
        .max(SHORTEST_LOGIN);
    let proof = json!({ "challenge-response": answer["challenge-response"] });
    let verify = Request::send(Method::Post, API, "/xled/v1/verify", proof);
    call(link, verify.with(AUTH, &token))?;
    Ok((token, raw, life))
}

fn get(link: &mut dyn Link, token: &str, path: &'static str) -> Outcome<Value> {
    call(link, Request::get(API, path).with(AUTH, token))
}

fn set(link: &mut dyn Link, token: &str, path: &'static str, body: Value) -> Outcome<()> {
    let request = Request::send(Method::Post, API, path, body);
    call(link, request.with(AUTH, token)).map(drop)
}

fn set_mode(link: &mut dyn Link, token: &str, mode: &str) -> Outcome<()> {
    set(link, token, MODE, json!({ "mode": mode }))
}

fn set_brightness(link: &mut dyn Link, token: &str, percent: u64) -> Outcome<()> {
    let light = json!({ "mode": "enabled", "type": "A", "value": percent });
    set(link, token, BRIGHTNESS, light)
}

/// What they do by themselves, as [`Driver::leave`] puts it back. `dimmed`: below full brightness.
fn read(link: &mut dyn Link, token: &str) -> Outcome<Value> {
    let mode = get(link, token, MODE)?["mode"].clone();
    if !mode.is_string() {
        return Err(Trouble::Garbled("mode"));
    }
    let mut effect = Value::Null;
    if mode == "effect" {
        let current = if_known(get(link, token, EFFECT))?.unwrap_or_default();
        let id = |name: &str| current[name].as_u64();
        effect = json!(id("preset_id").or(id("effect_id")));
    }
    let light = if_known(get(link, token, BRIGHTNESS))?.unwrap_or_default();
    let percent = light["value"].as_u64().filter(|percent| *percent < 100);
    let dimmed = percent.filter(|_| light["mode"] == "enabled");
    Ok(json!({ "mode": mode, "effect": effect, "dimmed": dimmed }))
}

fn put_back(link: &mut dyn Link, token: &str, before: &Value, end: End) -> Outcome<()> {
    let bright = match before["dimmed"].as_u64() {
        Some(percent @ ..=100) => set_brightness(link, token, percent),
        _ => Ok(()),
    };
    if bright == Err(Trouble::Refused(401)) {
        return bright;
    }
    match (end, before["mode"].as_str()) {
        (End::Dark, _) => set_mode(link, token, "off")?,
        // A stream found there was somebody else's, and our login has ended it.
        (End::PutBack, Some("rt" | "movie") | None) => match set_mode(link, token, "movie") {
            Err(Trouble::Refused(NO_MOVIE)) => set_mode(link, token, "effect")?,
            done => done?,
        },
        (End::PutBack, Some(mode)) => {
            set_mode(link, token, mode)?;
            if mode == "effect" && before["effect"].is_u64() {
                let current = json!({ "effect_id": before["effect"] });
                set(link, token, EFFECT, current)?;
            }
        }
    }
    bright
}

impl Session {
    /// They have started again since they were last asked. Counted from there, a second power cut
    /// shortly after the first is seen as well.
    fn restarted(&self, now: u64) -> bool {
        let sure = (self.asked * EVERY).saturating_sub(SLACK) * self.ticks;
        self.uptime
            .is_some_and(|last| now < last.saturating_add(if self.refused { sure } else { 0 }))
    }

    fn has_run_out(&self, now: u64) -> bool {
        self.signed_in
            .is_some_and(|since| now.saturating_sub(since) >= self.life.saturating_mul(self.ticks))
    }

    /// Our login does not count. Another app has signed in, unless they say that they have started
    /// again or that it has run out.
    fn is_taken(&self, now: Option<u64>) -> bool {
        !self.renewing && !now.is_some_and(|now| self.restarted(now) || self.has_run_out(now))
    }
}

impl Driver for Twinkly {
    const CARD: Card = Card {
        brand: "twinkly",
        seek: Seek::Ask {
            to: &[To::Broadcast],
            port: 5555,
            bytes: b"\x01discover",
        },
        wire: Wire::udp(7777),
        answers: true,
        apart: ms(0),
    };
    const SIGNS_IN: bool = true;
    type Light = Rgbx8;
    type Session = Session;

    /// Four bytes of address, `OK`, the name, zero.
    fn met(answer: &[u8]) -> Option<Met> {
        let name = answer.get(4..)?.strip_prefix(b"OK")?.strip_suffix(&[0])?;
        let name = std::str::from_utf8(name)
            .ok()
            .filter(|name| !name.is_empty())?;
        Some(Met {
            identity: Some(name.to_lowercase()),
            model: None,
            name: Some(name.to_owned()),
        })
    }

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        // The name they are found by stands in no answer of the API.
        let identity = match link.seek() {
            Ok(answer) => Self::met(&answer).and_then(|met| met.identity),
            Err(Trouble::Silent | Trouble::Unsupported) => None,
            Err(other) => return Err(other),
        };
        let about = match call(link, Request::get(API, ABOUT)) {
            // The controllers with an API of their own.
            Err(Trouble::Refused(404)) => return Err(Trouble::Unsupported),
            about => about?,
        };
        let kind = Kind::read(&about)?;
        // Before the login where they tell it: the vendor's app is what updates them.
        let version = match call(link, Request::get(API, FIRMWARE)) {
            Err(Trouble::Refused(401)) => None,
            firmware => Some(kind.version(firmware?["version"].as_str())?),
        };
        let (token, raw, life) = login(link)?;
        let version = match version {
            Some(version) => version,
            None => kind.version(get(link, &token, FIRMWARE)?["version"].as_str())?,
        };
        let before = read(link, &token)?;
        let count = usize::from(kind.count);
        let map = match setup.zones {
            None => if_known(get(link, &token, LAYOUT))?.and_then(|map| cells(&map, count)),
            Some(_) => None,
        };
        let (zones, count_from) = setup.zones_or(kind.count);
        let (shape, count_from) = match map {
            Some(cells) => (Shape::Surface { cells }, CountFrom::Device),
            None => (Shape::Chain { zones }, count_from),
        };
        // Some firmware says 1, and shows more.
        let rate = about["frame_rate"].as_f64().filter(|rate| *rate > 1.0);
        let streaming = match before["mode"].as_str() {
            Some("rt") => Some(true),
            // Where our own stream ends too, when nobody has put them back.
            Some("movie") => None,
            _ => Some(false),
        };
        let session = Session {
            token,
            raw,
            version,
            count,
            white: kind.white,
            life,
            left: life / 20 * 19 / EVERY,
            signed_in: uptime(&about),
            renewing: false,
            uptime: uptime(&about),
            asked: 0,
            ticks: if version == Version::One { 1 } else { 1000 },
            refused: false,
        };
        Ok(Look {
            met: Some(Met {
                identity,
                model: about["product_code"].as_str().map(str::to_owned),
                name: about["device_name"].as_str().map(str::to_owned),
            }),
            profile: Profile {
                white_led: kind.white.then_some(NEUTRAL),
                ..Profile::SRGB
            },
            pace: Pace {
                gap: Duration::from_secs_f64(1.0 / rate.unwrap_or(20.0).clamp(5.0, 60.0)),
                hard: false,
                closest: None,
                refresh: secs(1),
                check: Some(secs(EVERY)),
                in_flight: None,
            },
            // A map has no size.
            to_scale: false,
            dark: Some(before["mode"] == "off"),
            before: Some(Before(before)),
            streaming,
            ..Look::new(shape, count_from, session)
        })
    }

    /// The mode first: their own picture does not flash at full brightness.
    fn enter(link: &mut dyn Link, now: Option<&Before>, session: &mut Session) -> Outcome<()> {
        set_mode(link, &session.token, "rt")?;
        if now.is_some_and(|now| now.0["dimmed"].is_u64()) {
            if_known(set_brightness(link, &session.token, 100).map(|()| Value::Null))?;
        }
        Ok(())
    }

    /// A frame is whole or it is not shown: past the layout's end it is black.
    fn frame(session: &mut Session, frame: &Frame<Rgbx8>, out: &mut Out) {
        let each = if session.white { 4 } else { 3 };
        let per_datagram = match session.version {
            Version::Three => FRAGMENT / each,
            _ => session.count,
        };
        for (index, first) in (0..session.count).step_by(per_datagram.max(1)).enumerate() {
            let count = (session.count - first).min(per_datagram);
            let packet = out.packet();
            packet.push(match session.version {
                Version::One => 1,
                Version::Two => 2,
                Version::Three => 3,
            });
            packet.extend(session.raw);
            match session.version {
                Version::One => packet.push(session.count as u8),
                Version::Two => packet.push(0),
                Version::Three => packet.extend([0, 0, index as u8]),
            }
            let head = packet.len();
            for light in frame.light.iter().skip(first).take(count) {
                match light.bytes() {
                    [colour @ .., white] if session.white => {
                        packet.push(*white);
                        packet.extend(colour);
                    }
                    colour => packet.extend(colour),
                }
            }
            packet.resize(head + each * count, 0);
        }
    }

    fn check(session: &mut Session, out: &mut Out) {
        session.left = session.left.saturating_sub(1);
        session.asked += 1;
        let about = session.refused || session.asked >= UPTIME_EVERY;
        let question = Request::get(API, if about { ABOUT } else { MODE });
        out.ask(question.with(AUTH, &session.token));
    }

    fn heard(session: &mut Session, heard: &Heard) -> News {
        let news = match heard {
            // Our login no longer counts, and the uptime says why.
            Heard::Reply(401, _) => {
                session.refused = true;
                News::TakenOver
            }
            Heard::Reply(200, about) if about["mode"].is_null() => {
                let now = uptime(about);
                if session.refused && session.is_taken(now) {
                    return News::TakenOver;
                }
                // They had no power and forgot the login, or it has run out.
                if session.refused || now.is_some_and(|now| session.restarted(now)) {
                    return News::SessionLost;
                }
                session.uptime = now.or(session.uptime);
                session.asked = 0;
                News::Alive
            }
            Heard::Reply(200, answer) => match answer["mode"].as_str() {
                Some("rt") => News::Alive,
                // What it falls back to by itself.
                Some("movie") => News::SessionLost,
                _ => News::TakenOver,
            },
            _ => News::Noise,
        };
        // Signing in again is a new session, and better now than when they stop taking frames.
        if news == News::Alive && session.left == 0 {
            return News::SessionLost;
        }
        news
    }

    /// Somebody has chosen another mode while our login still counts, at the button for instance. Only we
    /// know that full brightness is not theirs. Another app that has signed in would lose its login.
    fn last_word(
        link: &mut dyn Link,
        before: Option<&Before>,
        session: &mut Session,
    ) -> Outcome<()> {
        let own = before.and_then(|before| before.0["dimmed"].as_u64());
        let Some(percent) = own.filter(|_| !session.refused) else {
            return Ok(());
        };
        let now = if_known(get(link, &session.token, BRIGHTNESS))?.unwrap_or_default();
        if now["mode"] == "enabled" && now["value"] == 100 {
            set_brightness(link, &session.token, percent.min(100))?;
        }
        Ok(())
    }

    fn leave(
        link: &mut dyn Link,
        before: Option<&Before>,
        session: Option<&mut Session>,
        end: End,
    ) -> Outcome<()> {
        let was = before.map_or(&Value::Null, |before| &before.0);
        let Some(session) = session else {
            let (token, ..) = login(link)?;
            return put_back(link, &token, was, end);
        };
        match put_back(link, &session.token, was, end) {
            Err(Trouble::Refused(401)) => {}
            done => return done,
        }
        // Run out, forgotten with a restart, or another app's by now. That one is left alone, unless
        // the user has just switched the lights off here.
        session.refused = true;
        let about = call(link, Request::get(API, ABOUT))?;
        if end == End::PutBack && session.is_taken(uptime(&about)) {
            return Ok(());
        }
        session.renewing = true;
        let (token, raw, _) = login(link)?;
        (session.token, session.raw) = (token, raw);
        put_back(link, &session.token, was, end)
    }
}
