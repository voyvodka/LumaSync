use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

use crate::bytes::hex;
use crate::driver::{
    ask_numbered, ms, secs, Before, Card, Driver, End, Frame, Heard, Link, Look, Met, News, Out,
    Outcome, Pace, Seek, Setup, To, Trouble, UserStep, Wire,
};
use crate::light::Hsbk;
use crate::shape::{CountFrom, Shape};

mod matrix;
mod products;
mod zones;

use matrix::Tile;
use products::{Face, Kind};

/// The LAN protocol. docs/architecture/light-brands/lifx.md.
pub struct Lifx;

const STATE_SERVICE: u16 = 3;
const GET_FIRMWARE: u16 = 14;
const STATE_FIRMWARE: u16 = 15;
const GET_VERSION: u16 = 32;
const STATE_VERSION: u16 = 33;
const ACK: u16 = 45;
const GET_COLOR: u16 = 101;
const SET_COLOR: u16 = 102;
const STATE: u16 = 107;
const SET_POWER: u16 = 117;
/// It does not know the message this one names. A wall switch says it to all about light; much firmware
/// says nothing instead.
const UNHANDLED: u16 = 223;

const WANTS_STATE: u8 = 1;
const WANTS_ACK: u8 = 2;
/// Set by a light that is on Thread, in the byte of the two above.
const ON_THREAD: u8 = 8;

/// Who asks: a frame's answer and a script's never settle each other.
const FRAMES: u32 = 2;
const SCRIPTS: u32 = 3;

type Serial = [u8; 6];
const ANYBODY: Serial = [0; 6];

/// Hue, saturation, brightness, kelvin.
type Colour = [u8; 8];
const BLACK: Colour = [0, 0, 0, 0, 0, 0, 0x64, 0x19];
/// For a light that does not say how bright it was.
const HALF: u16 = 0x8000;

pub struct Session {
    to: Serial,
    body: Body,
    /// The hue and saturation each zone was last sent.
    held: Vec<[u16; 2]>,
    /// Milliseconds: one gap.
    fade: u32,
    /// What it last said: it is off, an effect of its own runs.
    off: bool,
    moves: bool,
    /// It has said in this session that no effect runs. Until then one it names is the old one.
    still: bool,
}

enum Body {
    Bulb,
    White {
        kelvin: u16,
    },
    Strip {
        /// As last sent.
        zones: Vec<Colour>,
    },
    Matrix {
        tiles: Vec<Tile>,
    },
}

/// The messages about effects a light runs by itself, for a strip and for a matrix. They cover every
/// colour it is sent, until they are stopped. The settings are kept as they came.
struct Effects {
    get: u16,
    set: u16,
    state: u16,
    /// What stands before the settings in each of the three.
    before: [usize; 3],
    settings: usize,
}

const STRIP: Effects = Effects {
    get: 507,
    set: 508,
    state: 509,
    before: [0; 3],
    settings: 59,
};

const MATRIX: Effects = Effects {
    get: 718,
    set: 719,
    state: 720,
    before: [2, 2, 1],
    settings: 186,
};

impl Body {
    fn effects(&self) -> Option<&'static Effects> {
        match self {
            Self::Bulb | Self::White { .. } => None,
            Self::Strip { .. } => Some(&STRIP),
            Self::Matrix { .. } => Some(&MATRIX),
        }
    }
}

impl Effects {
    /// Of an answer: the settings, and whether anything runs.
    fn read<'a>(&self, payload: &'a [u8]) -> Option<(&'a [u8], bool)> {
        let settings = payload.get(self.before[2]..)?.get(..self.settings)?;
        Some((settings, settings[4] > 0))
    }

    fn running(&self, talk: &mut Talk) -> Outcome<Option<String>> {
        let question = [0; 2];
        let running = talk.ask(
            (self.get, self.state),
            &question[..self.before[0]],
            |payload| {
                let (settings, runs) = self.read(payload)?;
                Some(runs.then(|| STANDARD.encode(settings)))
            },
        );
        match running {
            // It knows no effects, so none runs.
            Err(Trouble::Unsupported) => Ok(None),
            answered => answered,
        }
    }

    fn start(&self, talk: &mut Talk, settings: &[u8]) -> Outcome<()> {
        talk.order(self.set, |out| {
            out.resize(out.len() + self.before[1], 0);
            out.extend(settings);
        })
    }

    fn stop(&self, talk: &mut Talk) -> Outcome<()> {
        self.start(talk, &vec![0; self.settings])
    }

    /// With a number of its own, or the light could take it for the one it has ended.
    fn start_again(&self, talk: &mut Talk, saved: &Value) -> Outcome<()> {
        match unpack(saved).filter(|settings| settings.len() == self.settings) {
            Some(mut settings) => {
                settings[0] = settings[0].wrapping_add(1);
                self.start(talk, &settings)
            }
            None => Ok(()),
        }
    }
}

/// One message. A light it is not addressed to ignores it, so a frame does not paint a light that has
/// got this one's address since.
fn message(
    out: &mut Vec<u8>,
    to: Serial,
    source: u32,
    kind: u16,
    flags: u8,
    seq: u8,
    payload: impl FnOnce(&mut Vec<u8>),
) {
    let tagged = if to == ANYBODY { 0x2000 } else { 0 };
    out.extend([0; 2]);
    out.extend((0x1400_u16 | tagged).to_le_bytes());
    out.extend(source.to_le_bytes());
    out.extend(to);
    out.extend([0; 8]);
    out.extend([flags, seq]);
    out.extend([0; 8]);
    out.extend(kind.to_le_bytes());
    out.extend([0; 2]);
    payload(out);
    let size = (out.len() as u16).to_le_bytes();
    out[..2].copy_from_slice(&size);
}

struct Answer<'a> {
    kind: u16,
    seq: u8,
    payload: &'a [u8],
}

/// An answer to `source`. Reserved bytes are not zero in real replies, and the first bulbs set the
/// origin bits: neither is compared.
fn read(bytes: &[u8], source: u32, from: Serial) -> Option<Answer<'_>> {
    let known = from == ANYBODY || bytes.get(8..14)? == from;
    let ours = word(bytes, 2)? & 0x0FFF == 0x400 && long(bytes, 4)? == source;
    (known && ours).then_some(())?;
    Some(Answer {
        kind: word(bytes, 32)?,
        seq: bytes[23],
        payload: bytes.get(36..)?,
    })
}

fn word(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?))
}

fn long(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

fn serial(bytes: &[u8]) -> Option<Serial> {
    bytes.get(8..14)?.try_into().ok()
}

fn serial_of(before: &Value) -> Option<Serial> {
    let name = before["serial"].as_str()?;
    let mut serial = ANYBODY;
    for (at, byte) in serial.iter_mut().enumerate() {
        *byte = u8::from_str_radix(name.get(at * 2..at * 2 + 2)?, 16).ok()?;
    }
    Some(serial)
}

fn colours(bytes: &[u8]) -> &[Colour] {
    bytes.as_chunks().0
}

fn pack(colours: &[Colour]) -> Value {
    json!(STANDARD.encode(colours.as_flattened()))
}

fn unpack(saved: &Value) -> Option<Vec<u8>> {
    STANDARD.decode(saved.as_str()?).ok()
}

/// The one colour all of them have.
fn plain(colours: &[Colour]) -> Option<Colour> {
    let first = colours.first()?;
    colours
        .iter()
        .all(|colour| colour == first)
        .then_some(*first)
}

/// The messages of one picture. The last one asks for a yes: it is the one that shows it.
struct Frames<'a> {
    out: &'a mut Out,
    to: Serial,
    seq: u8,
}

impl Frames<'_> {
    fn send(&mut self, kind: u16, last: bool, payload: impl FnOnce(&mut Vec<u8>)) {
        let flags = if last { WANTS_ACK } else { 0 };
        let packet = self.out.packet();
        message(packet, self.to, FRAMES, kind, flags, self.seq, payload);
    }
}

/// What a script says to one light.
struct Talk<'a> {
    link: &'a mut dyn Link,
    to: Serial,
}

impl Talk<'_> {
    /// `Unsupported`: it says that it does not know the question.
    fn ask<T>(
        &mut self,
        (question, answer): (u16, u16),
        payload: &[u8],
        read_payload: impl Fn(&[u8]) -> Option<T>,
    ) -> Outcome<T> {
        let to = self.to;
        let answered = ask_numbered(
            self.link,
            |number| {
                let mut out = vec![];
                message(
                    &mut out,
                    to,
                    SCRIPTS,
                    question,
                    WANTS_STATE,
                    number,
                    |out| out.extend(payload),
                );
                out
            },
            |bytes, number| {
                let heard = read(bytes, SCRIPTS, to).filter(|heard| heard.seq == number)?;
                match heard.kind {
                    UNHANDLED if word(heard.payload, 0)? == question => Some(None),
                    kind if kind == answer => read_payload(heard.payload).map(Some),
                    _ => None,
                }
            },
        )?;
        answered.ok_or(Trouble::Unsupported)
    }

    /// Sends an order until the light has said yes to it.
    fn order(&mut self, kind: u16, payload: impl FnOnce(&mut Vec<u8>)) -> Outcome<()> {
        let to = self.to;
        ask_numbered(
            self.link,
            |number| {
                let mut out = vec![];
                message(&mut out, to, SCRIPTS, kind, WANTS_ACK, number, payload);
                out
            },
            |bytes, number| {
                read(bytes, SCRIPTS, to)
                    .filter(|heard| heard.kind == ACK && heard.seq == number)
                    .map(drop)
            },
        )
    }

    fn state(&mut self) -> Outcome<State> {
        self.ask((GET_COLOR, STATE), &[], State::read)
    }

    fn colour(&mut self, hsbk: Colour) -> Outcome<()> {
        self.order(SET_COLOR, |out| colour(out, hsbk, 0))
    }

    fn power(&mut self, on: bool) -> Outcome<()> {
        let level = if on { [0xFF; 2] } else { [0; 2] };
        self.order(SET_POWER, |out| {
            out.extend(level);
            out.extend([0; 4]);
        })
    }

    /// It says yes before it does it, and goes on calling itself lit for a moment. A colour it is given
    /// in that moment would flash.
    fn off(&mut self) -> Outcome<()> {
        self.power(false)?;
        for _ in 0..10 {
            if !self.state()?.on {
                return Ok(());
            }
            self.link.pause(ms(50))?;
        }
        Err(Trouble::Refused(1))
    }
}

struct State {
    hsbk: [u16; 4],
    on: bool,
    label: Option<String>,
}

impl State {
    fn read(payload: &[u8]) -> Option<Self> {
        let label = payload.get(12..44)?;
        let label = label.split(|byte| *byte == 0).next()?;
        let label = std::str::from_utf8(label).ok();
        Some(Self {
            hsbk: [
                word(payload, 0)?,
                word(payload, 2)?,
                word(payload, 4)?,
                word(payload, 6)?,
            ],
            on: word(payload, 10)? > 0,
            label: label
                .filter(|label| !label.is_empty() && !label.contains(char::is_control))
                .map(str::to_owned),
        })
    }
}

/// Strips were seen to report no brightness for any zone while they are off. Put back like that, the
/// light would come on black.
fn uncover<'a>(state: &State, cells: impl Iterator<Item = &'a mut Colour>) {
    let mut cells: Vec<&mut Colour> = cells.collect();
    if state.on || cells.iter().any(|cell| cell[4..6] != [0; 2]) {
        return;
    }
    let [_, _, brightness, _] = state.hsbk;
    let brightness = if brightness > 0 { brightness } else { HALF };
    for cell in &mut cells {
        cell[4..6].copy_from_slice(&brightness.to_le_bytes());
    }
}

fn wire(hsbk: [u16; 4]) -> Colour {
    let [h, s, b, k] = hsbk.map(u16::to_le_bytes);
    [h[0], h[1], s[0], s[1], b[0], b[1], k[0], k[1]]
}

fn colour(out: &mut Vec<u8>, hsbk: Colour, fade: u32) {
    out.push(0);
    out.extend(hsbk);
    out.extend(fade.to_le_bytes());
}

/// The light fades hue, saturation and brightness each by itself. Black and grey have no hue of their
/// own, and with zero in its place red would go dark through white, and come back through other hues.
fn held(last: &mut [u16; 2], light: Hsbk) -> Colour {
    let [hue, saturation, brightness, kelvin] = light.values();
    if brightness > 0 {
        if saturation > 0 {
            last[0] = hue;
        }
        last[1] = saturation;
    }
    wire([last[0], last[1], brightness, kelvin])
}

/// How bright a colour is, for a lamp that has no colours: blue is not white.
fn grey(light: Hsbk) -> u16 {
    let [hue, saturation, brightness, _] = light.values().map(f32::from);
    let channel = |from: f32| {
        let at = (from + hue / 65_536.0 * 6.0) % 6.0;
        1.0 - saturation / 65_535.0 * at.min(4.0 - at).clamp(0.0, 1.0)
    };
    let luma = 0.2126 * channel(5.0) + 0.7152 * channel(3.0) + 0.0722 * channel(1.0);
    (luma * brightness).round() as u16
}

/// Who is there and what firmware it runs. The very first question, and alone: firmware 1 restarts
/// when a second one arrives beside it.
fn first(link: &mut dyn Link) -> Outcome<(Serial, (u16, u16))> {
    let (serial, version, flags) = ask_numbered(
        link,
        |number| {
            let mut out = vec![];
            message(
                &mut out,
                ANYBODY,
                SCRIPTS,
                GET_FIRMWARE,
                WANTS_STATE,
                number,
                |_| (),
            );
            out
        },
        |bytes, number| {
            let heard = read(bytes, SCRIPTS, ANYBODY)
                .filter(|heard| heard.kind == STATE_FIRMWARE && heard.seq == number)?;
            let version = (word(heard.payload, 18)?, word(heard.payload, 16)?);
            Some((serial(bytes)?, version, bytes[22]))
        },
    )?;
    if version.0 < 2 {
        return Err(Trouble::Unsupported);
    }
    if flags & ON_THREAD > 0 {
        return Err(Trouble::NeedsUser(UserStep::MoveToWifi));
    }
    Ok((serial, version))
}

/// A light newer than the table: what it can do shows in what it answers.
fn probe(talk: &mut Talk) -> Outcome<Kind> {
    let grid = match matrix::read(talk, Face::PLAIN) {
        Ok(_) => return Ok(Kind::Matrix(Face::PLAIN)),
        Err(no @ (Trouble::Silent | Trouble::Unsupported)) => no,
        Err(other) => return Err(other),
    };
    match zones::read(talk) {
        Ok(_) => Ok(Kind::Strip { slow: false }),
        // One that says no to one question would have said it to the other: that answer got lost.
        Err(no @ (Trouble::Silent | Trouble::Unsupported)) if no != grid => Err(Trouble::Silent),
        Err(Trouble::Silent | Trouble::Unsupported) => Ok(Kind::Bulb),
        Err(other) => Err(other),
    }
}

fn put_colours_back(talk: &mut Talk, before: &Value) -> Outcome<()> {
    let saved = |value: &Value| colours(&unpack(value).unwrap_or_default()).to_vec();
    let zones = saved(&before["zones"]);
    let tiles = before["tiles"].as_array().map(Vec::as_slice);
    let tiles: Vec<Vec<Colour>> = tiles.unwrap_or_default().iter().map(saved).collect();
    let all = [zones.concat(), tiles.concat().concat()].concat();
    if let Some(hsbk) = hsbk(&before["hsbk"]).or(plain(colours(&all))) {
        // Also for zones that all have one colour: only this message lights the white LEDs of a strip.
        talk.colour(hsbk)?;
    } else {
        let width = before["width"].as_u64().unwrap_or_default() as usize;
        zones::put_back(talk, &zones)?;
        matrix::put_back(talk, width, &tiles)?;
    }
    Ok(())
}

impl Driver for Lifx {
    const CARD: Card = Card {
        brand: "lifx",
        // GetService.
        seek: Seek::Ask {
            to: &[To::Broadcast],
            port: 56700,
            bytes: &[
                36, 0, 0, 0x34, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                0, 0, 0, 0, 0, 0, 2, 0, 0, 0,
            ],
        },
        wire: Wire::udp(56700),
        answers: true,
        // 250 messages a second, all lights together: at 300 an access point has given up, and so have
        // bulbs.
        apart: ms(4),
    };
    type Light = Hsbk;
    type Session = Session;

    fn met(answer: &[u8]) -> Option<Met> {
        read(answer, FRAMES, ANYBODY).filter(|heard| {
            heard.kind == STATE_SERVICE && heard.payload.len() == 5 && heard.payload[0] == 1
        })?;
        Some(Met {
            identity: Some(hex(&serial(answer)?)),
            ..Met::default()
        })
    }

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        let (to, version) = first(link)?;
        let mut talk = Talk { link, to };
        let product = talk.ask((GET_VERSION, STATE_VERSION), &[], |payload| {
            long(payload, 4)
        })?;
        let known = products::kind(product)?;
        let state = talk.state()?;
        let mut before = json!({ "serial": hex(&to), "on": state.on });
        let mut count_from = CountFrom::Device;
        let kind = match known {
            Some(kind) => kind,
            None => probe(&mut talk)?,
        };
        let (body, shape, gap) = match kind {
            Kind::Bulb => (Body::Bulb, Shape::Point, 33),
            Kind::White => {
                // Its own white: the one it surely has.
                let [_, _, _, kelvin] = state.hsbk;
                (Body::White { kelvin }, Shape::Point, 33)
            }
            Kind::OldStrip if version < (2, 77) => {
                return Err(Trouble::NeedsUser(UserStep::UpdateFirmware))
            }
            Kind::Strip { .. } | Kind::OldStrip => {
                let mut zones = zones::read(&mut talk)?;
                uncover(&state, zones.iter_mut());
                before["zones"] = pack(&zones);
                let count = zones.len();
                let slow = kind == Kind::Strip { slow: true } || count > zones::PER_MESSAGE;
                let wanted;
                (wanted, count_from) = setup.zones_or(count as u16);
                let shape = Shape::Chain { zones: wanted };
                (Body::Strip { zones }, shape, if slow { 83 } else { 50 })
            }
            Kind::Matrix(face) => {
                let (tiles, cells) = matrix::read(&mut talk, face)?;
                let mut shown = matrix::shown(&mut talk, &tiles)?;
                uncover(&state, shown.iter_mut().flatten());
                before["width"] = json!(matrix::width(&tiles));
                before["tiles"] = shown.iter().map(|cells| pack(cells)).collect();
                let gap = matrix::gap(&tiles);
                (Body::Matrix { tiles }, Shape::Surface { cells }, gap)
            }
        };
        match body.effects() {
            Some(effects) => before["effect"] = json!(effects.running(&mut talk)?),
            None => before["hsbk"] = json!(state.hsbk),
        }
        let session = Session {
            to,
            body,
            held: vec![[0; 2]; shape.zones()],
            fade: gap as u32,
            off: false,
            moves: false,
            still: before["effect"].is_null(),
        };
        Ok(Look {
            met: Some(Met {
                identity: Some(hex(&to)),
                model: Some(product.to_string()),
                name: state.label,
            }),
            pace: Pace {
                gap: ms(gap),
                hard: false,
                closest: None,
                refresh: secs(1),
                check: Some(secs(5)),
                in_flight: Some((2, ms(250))),
            },
            before: Some(Before(before)),
            dark: Some(!state.on),
            ..Look::new(shape, count_from, session)
        })
    }

    fn enter(link: &mut dyn Link, now: Option<&Before>, session: &mut Session) -> Outcome<()> {
        let mut talk = Talk {
            link,
            to: session.to,
        };
        if now.is_some_and(|now| now.0["on"] == false) {
            talk.colour(BLACK)?;
            talk.power(true)?;
        }
        // Only one that runs, and never on a light that is off: some flash at it.
        match session.body.effects() {
            Some(effects) if now.is_some_and(|now| now.0["effect"].is_string()) => {
                effects.stop(&mut talk)
            }
            _ => Ok(()),
        }
    }

    fn frame(session: &mut Session, frame: &Frame<Hsbk>, out: &mut Out) {
        let fade = if frame.cut { 0 } else { session.fade };
        let mut frames = Frames {
            out,
            to: session.to,
            seq: frame.seq,
        };
        let lights = frame.light.iter().zip(&mut session.held);
        let mut picture = lights.map(|(light, last)| held(last, *light));
        match &mut session.body {
            Body::Bulb => {
                let hsbk = picture.next().unwrap_or(BLACK);
                frames.send(SET_COLOR, true, |out| colour(out, hsbk, fade));
            }
            Body::White { kelvin } => {
                let hsbk = wire([0, 0, grey(frame.light[0]), *kelvin]);
                frames.send(SET_COLOR, true, |out| colour(out, hsbk, fade));
            }
            Body::Strip { zones } => zones::frame(&mut frames, zones, picture, fade),
            Body::Matrix { tiles } => matrix::frame(&mut frames, tiles, picture, fade),
        }
    }

    /// It says yes to a colour, and stays dark after an off and goes on with an effect. Questions often fail while frames come, so
    /// no answer means nothing here: the yes to a frame is the sign of life.
    fn check(session: &mut Session, out: &mut Out) {
        let to = session.to;
        message(out.packet(), to, FRAMES, GET_COLOR, WANTS_STATE, 0, |_| ());
        if let Some(Effects { get, before, .. }) = session.body.effects() {
            message(out.packet(), to, FRAMES, *get, WANTS_STATE, 0, |out| {
                out.resize(out.len() + before[0], 0)
            });
        }
    }

    fn heard(session: &mut Session, heard: &Heard) -> News {
        let Heard::Message(bytes) = heard else {
            return News::Noise;
        };
        let Some(answer) = read(bytes, FRAMES, session.to) else {
            return News::Noise;
        };
        let effects = session.body.effects();
        let theirs = match answer.kind {
            ACK => return News::Acked(answer.seq),
            STATE => word(answer.payload, 10).map(|power| {
                session.off = power == 0;
                session.off
            }),
            kind => effects
                .filter(|effects| effects.state == kind)
                .and_then(|effects| {
                    let (_, runs) = effects.read(answer.payload)?;
                    session.still |= !runs;
                    session.moves = runs && session.still;
                    Some(session.moves)
                }),
        };
        match theirs {
            Some(true) => News::TakenOver,
            Some(false) if !session.off && !session.moves => News::Alive,
            // The other of the two answers says that somebody has it, and this one does not deny it.
            _ => News::Noise,
        }
    }

    /// Somebody has switched it off, and it would come on in our last picture. Under an effect that somebody
    /// has started the colours may be part of it, and stay.
    fn last_word(
        link: &mut dyn Link,
        before: Option<&Before>,
        session: &mut Session,
    ) -> Outcome<()> {
        let to = session.to;
        let mut talk = Talk { link, to };
        match before {
            Some(Before(before)) if !talk.state()?.on => put_colours_back(&mut talk, before),
            _ => Ok(()),
        }
    }

    fn leave(
        link: &mut dyn Link,
        before: Option<&Before>,
        session: Option<&mut Session>,
        end: End,
    ) -> Outcome<()> {
        let saved = before.and_then(|before| serial_of(&before.0));
        let to = saved.or(session.map(|session| session.to));
        let mut talk = Talk {
            link,
            to: to.unwrap_or(ANYBODY),
        };
        let Some(Before(before)) = before else {
            return talk.off();
        };
        let ends_dark = end == End::Dark || before["on"] == false;
        if ends_dark {
            talk.off()?;
        }
        // After an off too: a light takes colours while it is off, and comes on in the user's own.
        put_colours_back(&mut talk, before)?;
        if ends_dark {
            return Ok(());
        }
        // The settings of the two differ in length.
        STRIP.start_again(&mut talk, &before["effect"])?;
        MATRIX.start_again(&mut talk, &before["effect"])
    }
}

fn hsbk(saved: &Value) -> Option<Colour> {
    let value = |at: usize| u16::try_from(saved[at].as_u64()?).ok();
    Some(wire([value(0)?, value(1)?, value(2)?, value(3)?]))
}
