use std::cell::Cell;
use std::collections::{HashSet, VecDeque};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

use crate::driver::{
    ask, ms, secs, Before, Card, Driver, Duration, End, Frame, Framing, Heard, Link, Look, Met,
    News, Out, Outcome, Pace, Part, PartKind, Seek, Setup, Trouble, Wire,
};
use crate::light::{Profile, Rgb8};
use crate::shape::{self, CountFrom, Shape};

/// OpenRGB's SDK server: one connection, one light per controller.
/// docs/architecture/light-brands/openrgb.md.
pub struct OpenRgb;

pub struct Session {
    /// Where the controller stands in the server's list now.
    index: u32,
    described: String,
    count: usize,
    /// Which LED each zone is.
    leds: Vec<usize>,
    /// The mode it had before us.
    before: u32,
    /// The list has changed and the place has not been confirmed: a frame could light another device.
    moved: bool,
    /// What the questions that are open were asked behind: a frame, or nothing.
    asked: VecDeque<Option<u8>>,
}

const HEAD: usize = 16;
/// The oldest version with everything needed here; the later ones only add fields to skip.
const VERSION: u32 = 3;

const COUNT: u32 = 0;
const DATA: u32 = 1;
const PROTOCOL: u32 = 40;
const CLIENT_NAME: u32 = 50;
const LIST_UPDATED: u32 = 100;
const UPDATE_LEDS: u32 = 1050;
const UPDATE_MODE: u32 = 1101;

const COLOURS_PER_LED: u32 = 1;
/// A flag of a mode: the device writes each change to its flash.
const SAVES_BY_ITSELF: u32 = 1 << 9;
/// The names the server itself looks for when it is asked for a mode to paint in, the best first.
const TO_PAINT_IN: [&str; 3] = ["Direct", "Custom", "Static"];

/// How many frames may wait for the server, and when one stops counting.
const IN_FLIGHT: (u8, Duration) = (2, secs(1));

/// No LED stands at this place of a matrix.
const NOTHING: u32 = u32::MAX;
/// From one key to the next, in metres.
const KEY: f32 = 0.019;

fn put(out: &mut Vec<u8>, value: usize) {
    out.extend((value as u32).to_le_bytes());
}

fn head(out: &mut Vec<u8>, device: u32, id: u32, size: usize) {
    out.extend(b"ORGB");
    out.extend(device.to_le_bytes());
    out.extend(id.to_le_bytes());
    put(out, size);
}

fn message(device: u32, id: u32, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(HEAD + payload.len());
    head(&mut out, device, id, payload.len());
    out.extend_from_slice(payload);
    out
}

/// A block that begins with its own length.
fn sized(device: u32, id: u32, block: &[&[u8]]) -> Vec<u8> {
    let size = 4 + block.iter().map(|part| part.len()).sum::<usize>();
    let mut payload = Vec::with_capacity(size);
    put(&mut payload, size);
    payload.extend(block.concat());
    message(device, id, &payload)
}

/// Reads low byte first, and never past the end.
struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, len: usize) -> Option<&'a [u8]> {
        let (taken, rest) = self.0.split_at_checked(len)?;
        self.0 = rest;
        Some(taken)
    }

    fn short(&mut self) -> Option<usize> {
        let bytes = self.take(2)?;
        Some(usize::from(u16::from_le_bytes(bytes.try_into().ok()?)))
    }

    fn long(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }

    fn text(&mut self) -> Option<String> {
        let len = self.short()?;
        let bytes = self.take(len)?;
        let text = String::from_utf8_lossy(bytes);
        Some(text.trim_end_matches('\0').trim().to_owned())
    }
}

/// Device, packet id and payload.
fn read(bytes: &[u8]) -> Option<(u32, u32, &[u8])> {
    let mut reader = Reader(bytes.strip_prefix(b"ORGB")?);
    let (device, id, _) = (reader.long()?, reader.long()?, reader.long()?);
    Some((device, id, reader.0))
}

/// A mode, as the server wrote it, which is how it wants it back.
struct Mode {
    index: u32,
    data: Vec<u8>,
}

struct Controller {
    name: String,
    kind: Option<PartKind>,
    /// The serial number, or where it is plugged in, behind the name: the list has no better one.
    described: String,
    /// The same, and which of them where the list has several.
    identity: String,
    mode: u32,
    /// The running mode as the server wrote it, which is how it wants it back.
    mode_data: Vec<u8>,
    per_led: bool,
    /// The mode that takes a colour per LED.
    paint: Option<Mode>,
    /// Its LEDs and where they are, for one that is a single matrix.
    keys: Vec<(usize, shape::Cell)>,
    colours: Vec<u8>,
}

/// Row by row from the upper left.
fn keys(matrix: &[u8]) -> Option<Vec<(usize, shape::Cell)>> {
    let mut reader = Reader(matrix);
    let (rows, columns) = (reader.long()?, reader.long()?);
    let mut keys: Vec<(usize, shape::Cell)> = Vec::new();
    for at in 0..rows.checked_mul(columns)? {
        let led = reader.long()?;
        let middle = |count: u32| (count - 1) as f32 / 2.0;
        let cell = shape::Cell {
            x: ((at % columns) as f32 - middle(columns)) * KEY,
            y: (middle(rows) - (at / columns) as f32) * KEY,
            size: KEY,
        };
        if led != NOTHING {
            keys.push((led as usize, cell));
        }
    }
    // A long key stands at several places, and is one light.
    let mut seen = HashSet::new();
    keys.retain(|(led, _)| seen.insert(*led));
    Some(keys)
}

/// By the numbers of the server's own list of device types.
fn kind(number: u32) -> Option<PartKind> {
    match number {
        0 => Some(PartKind::Motherboard),
        1 => Some(PartKind::Memory),
        2 => Some(PartKind::GraphicsCard),
        5 => Some(PartKind::Keyboard),
        6 => Some(PartKind::Mouse),
        7 => Some(PartKind::MousePad),
        8 => Some(PartKind::Headset),
        9 => Some(PartKind::HeadsetStand),
        10 => Some(PartKind::Gamepad),
        12 => Some(PartKind::Speakers),
        _ => None,
    }
}

impl Controller {
    fn read(payload: &[u8]) -> Option<Self> {
        let mut reader = Reader(payload);
        let _size = reader.long()?;
        let kind = kind(reader.long()?);
        let name = reader.text()?;
        let [_vendor, _about, _version] = [reader.text()?, reader.text()?, reader.text()?];
        let (serial, location) = (reader.text()?, reader.text()?);
        let modes = reader.short()?;
        let mode = reader.long()?;
        let mut running = None;
        let mut paint: Option<(usize, Mode)> = None;
        for index in 0..modes as u32 {
            let from = reader.0;
            let title = reader.text()?;
            let fields = reader.take(48)?;
            let colours = reader.short()?;
            reader.take(4 * colours)?;
            let data = &from[..from.len() - reader.0.len()];
            let field = |at: usize| Reader(&fields[at..]).long();
            let per_led = field(44)? == COLOURS_PER_LED;
            if index == mode {
                running = Some((data.to_vec(), per_led));
            }
            let rank = TO_PAINT_IN.iter().position(|name| *name == title);
            let rank = rank.unwrap_or(TO_PAINT_IN.len());
            let best = paint.as_ref().is_none_or(|(before, _)| rank < *before);
            if per_led && best && field(4)? & SAVES_BY_ITSELF == 0 {
                let data = data.to_vec();
                paint = Some((rank, Mode { index, data }));
            }
        }
        let zones = reader.short()?;
        let mut places = Vec::new();
        for _zone in 0..zones {
            reader.text()?;
            reader.take(16)?;
            let matrix = reader.short()?;
            let matrix = reader.take(matrix)?;
            if zones == 1 {
                places = keys(matrix).unwrap_or_default();
            }
        }
        for _led in 0..reader.short()? {
            let name = reader.short()?;
            reader.take(name + 4)?;
        }
        let colours = reader.short()?;
        let colours = reader.take(4 * colours)?.to_vec();
        let (mode_data, per_led) = running?;
        let place = if serial.is_empty() { location } else { serial };
        let described = short(format!("{name}|{place}").to_lowercase());
        places.retain(|(led, _)| *led < colours.len() / 4);
        Some(Self {
            identity: described.clone(),
            described,
            name,
            kind,
            mode,
            mode_data,
            per_led,
            paint: paint.map(|(_, mode)| mode),
            keys: places,
            colours,
        })
    }

    fn zones(&self) -> u16 {
        u16::try_from(self.colours.len() / 4).unwrap_or(u16::MAX)
    }
}

fn answer<T>(
    link: &mut dyn Link,
    device: u32,
    id: u32,
    payload: &[u8],
    read_payload: impl Fn(&[u8]) -> Option<T>,
) -> Outcome<T> {
    ask(link, &message(device, id, payload), |bytes| {
        let (about, kind, payload) = read(bytes)?;
        (about == device && kind == id).then(|| read_payload(payload))?
    })
}

/// The controller that stands at this number now.
fn controller(link: &mut dyn Link, index: u32) -> Outcome<Controller> {
    answer(link, index, DATA, &VERSION.to_le_bytes(), |payload| {
        Some(Controller::read(payload))
    })?
    .ok_or(Trouble::Garbled("controller"))
}

fn long(payload: &[u8]) -> Option<u32> {
    Reader(payload).long()
}

/// Orders are not answered. The server keeps a queue for each controller, and a question about the
/// controller is answered from it, once the orders before it are done. The number of controllers is not.
///
/// An answer that says otherwise may be a late one, to a question before the order.
fn runs(link: &mut dyn Link, index: u32, mode: u32) -> Outcome<()> {
    let question = message(index, DATA, &VERSION.to_le_bytes());
    let now = Cell::new(None);
    let done = ask(link, &question, |bytes| {
        let (about, kind, payload) = read(bytes)?;
        let there = (about == index && kind == DATA).then(|| Controller::read(payload))??;
        now.set(Some(there.mode));
        (there.mode == mode).then_some(())
    });
    match (done, now.get()) {
        (Err(Trouble::Silent), Some(other)) => Err(Trouble::Refused(other.into())),
        (done, _) => done,
    }
}

/// The server has an order of its own for this. It goes past the queue, and takes a mode with one colour
/// for the whole device when there is no better one.
fn set(link: &mut dyn Link, controller: u32, mode: &Mode) -> Outcome<()> {
    let index = mode.index.to_le_bytes();
    link.send(&sized(controller, UPDATE_MODE, &[&index, &mode.data]))
}

/// The longest `described`: an identity has 64 characters at most, and which of several it is comes behind it.
const DESCRIBED: usize = 56;

/// Itself, or its FNV-1a sum where it is longer: Windows' path of a HID device is. Cut short it could be another's.
fn short(described: String) -> String {
    if described.chars().count() <= DESCRIBED {
        return described;
    }
    let sum = described.bytes().fold(0xcbf2_9ce4_8422_2325, |sum, byte| {
        (sum ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    });
    format!("long|{sum:016x}")
}

/// The controllers with their places in the server's list. One that makes no sense is left out and does
/// not take the others with it.
fn controllers(link: &mut dyn Link) -> Outcome<Vec<(u32, Controller)>> {
    let speaks = answer(link, 0, PROTOCOL, &VERSION.to_le_bytes(), long)?;
    if speaks < VERSION {
        return Err(Trouble::Unsupported);
    }
    link.send(&message(0, CLIENT_NAME, b"LumaSync\0"))?;
    let count = answer(link, 0, COUNT, &[], long)?;
    let mut all: Vec<(u32, Controller)> = Vec::new();
    for index in 0..count {
        let mut next = match controller(link, index) {
            Err(Trouble::Garbled(_)) => continue,
            next => next?,
        };
        let same = |(_, other): &&(u32, Controller)| other.described == next.described;
        let before = all.iter().filter(same).count();
        if before > 0 {
            next.identity = format!("{}#{}", next.described, before + 1);
        }
        all.push((index, next));
    }
    Ok(all)
}

/// By its name in the list; by its place only when it has never been named.
fn find(link: &mut dyn Link, identity: Option<&str>, part: u16) -> Outcome<(u32, Controller)> {
    let mut all = controllers(link)?.into_iter();
    let found = all.find(|(place, controller)| match identity {
        Some(identity) => controller.identity == identity,
        None => *place == u32::from(part),
    });
    found.ok_or(Trouble::Silent)
}

impl Session {
    /// Who stands at our number, in which mode, and that all before it is done.
    fn ask(&mut self, behind: Option<u8>, out: &mut Out) {
        // An answer that never came must not leave the count behind for good.
        let room = usize::from(IN_FLIGHT.0 + u8::from(behind.is_none()));
        while self.asked.len() >= room {
            self.asked.pop_front();
        }
        self.asked.push_back(behind);
        let packet = out.packet();
        head(packet, self.index, DATA, 4);
        put(packet, VERSION as usize);
    }
}

impl Driver for OpenRgb {
    const CARD: Card = Card {
        brand: "openrgb",
        seek: Seek::Here,
        wire: Wire::Tcp {
            port: 6742,
            framing: Framing {
                head: HEAD,
                body: |head| {
                    let mut reader = Reader(head.strip_prefix(b"ORGB")?);
                    reader.take(8)?;
                    usize::try_from(reader.long()?).ok()
                },
            },
        },
        answers: true,
        apart: ms(0),
    };
    type Light = Rgb8;
    type Session = Session;

    fn parts(link: &mut dyn Link, _: &Setup) -> Outcome<Vec<Part>> {
        Ok(controllers(link)?
            .into_iter()
            .filter(|(_, controller)| controller.zones() > 0 && controller.paint.is_some())
            .map(|(place, controller)| Part {
                part: place as u16,
                identity: Some(controller.identity),
                name: Some(controller.name),
                kind: controller.kind,
            })
            .collect())
    }

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        let (index, controller) = find(link, setup.identity.as_deref(), setup.part)?;
        let count = controller.zones();
        if count == 0 || controller.paint.is_none() {
            return Err(Trouble::Unsupported);
        }
        let (leds, shape, count_from) = if setup.zones.is_none() && controller.keys.len() > 1 {
            let (leds, cells) = controller.keys.iter().copied().unzip();
            (leds, Shape::Surface { cells }, CountFrom::Device)
        } else {
            let (zones, count_from) = setup.zones_or(count);
            let leds = (0..usize::from(count)).collect();
            (leds, Shape::Chain { zones }, count_from)
        };
        let colours = controller
            .per_led
            .then(|| STANDARD.encode(&controller.colours));
        let mut shown = controller.colours.chunks(4);
        let dark = controller.per_led && shown.all(|led| led.starts_with(&[0; 3]));
        // An effect runs on it: not ours. A mode with a colour per LED may be, and is when an effect ran
        // before us.
        let streaming = match (&setup.before, controller.per_led) {
            (_, false) => Some(false),
            (Some(before), true) if before.0["colours"].is_null() => Some(true),
            _ => None,
        };
        Ok(Look {
            met: Some(Met {
                identity: Some(controller.identity.clone()),
                model: None,
                name: Some(controller.name.clone()),
            }),
            profile: Profile::LINEAR,
            pace: Pace {
                gap: ms(33),
                hard: false,
                closest: None,
                refresh: secs(1),
                check: Some(secs(5)),
                in_flight: Some(IN_FLIGHT),
            },
            before: Some(Before(json!({
                "identity": controller.identity,
                "mode": controller.mode,
                "data": STANDARD.encode(&controller.mode_data),
                "colours": colours,
            }))),
            streaming,
            dark: Some(dark),
            ..Look::new(
                shape,
                count_from,
                Session {
                    index,
                    described: controller.described,
                    count: usize::from(count),
                    leds,
                    before: controller.mode,
                    moved: false,
                    asked: VecDeque::new(),
                },
            )
        })
    }

    fn enter(link: &mut dyn Link, _: Option<&Before>, session: &mut Session) -> Outcome<()> {
        let now = controller(link, session.index)?;
        if now.described != session.described {
            // The list has changed since: look again.
            return Err(Trouble::Silent);
        }
        let paint = now.paint.ok_or(Trouble::Unsupported)?;
        set(link, session.index, &paint)?;
        runs(link, session.index, paint.index)
    }

    fn frame(session: &mut Session, frame: &Frame<Rgb8>, out: &mut Out) {
        if session.moved {
            return;
        }
        // Every LED is named: past the layout's end they would keep an old colour.
        let size = 6 + 4 * session.count;
        let packet = out.packet();
        head(packet, session.index, UPDATE_LEDS, size);
        put(packet, size);
        packet.extend((session.count as u16).to_le_bytes());
        packet.resize(HEAD + size, 0);
        for (led, light) in session.leds.iter().zip(frame.light) {
            let at = HEAD + 6 + 4 * led;
            packet[at..at + 3].copy_from_slice(&light.bytes());
        }
        // The server takes the next frame of a slow controller only when the last one is written, and
        // keeps all that come before. Memory modules need a tenth of a second.
        session.ask(Some(frame.seq), out);
    }

    /// "List changed" may have come while a script ran and be lost, so who stands at our number is asked
    /// each time. Past the list's end that question stays without an answer, hence the count.
    fn check(session: &mut Session, out: &mut Out) {
        out.push(message(0, COUNT, &[]));
        session.ask(None, out);
    }

    fn heard(session: &mut Session, heard: &Heard) -> News {
        let Heard::Message(bytes) = heard else {
            return News::Noise;
        };
        match read(bytes) {
            Some((_, LIST_UPDATED, _)) => {
                session.moved = true;
                News::SessionLost
            }
            Some((_, COUNT, payload)) => match long(payload) {
                Some(count) if session.index >= count => News::SessionLost,
                _ => News::Noise,
            },
            Some((device, DATA, payload)) if device == session.index => {
                let behind = session.asked.pop_front().flatten();
                let there = Controller::read(payload)
                    .filter(|controller| controller.described == session.described);
                session.moved = there.is_none();
                match there {
                    None => News::SessionLost,
                    Some(controller) if controller.per_led => {
                        behind.map_or(News::Alive, News::Acked)
                    }
                    Some(controller) if controller.mode == session.before => News::SessionLost,
                    // An effect chosen in OpenRGB.
                    Some(_) => News::TakenOver,
                }
            }
            _ => News::Noise,
        }
    }

    fn leave(
        link: &mut dyn Link,
        before: Option<&Before>,
        _: Option<&mut Session>,
        end: End,
    ) -> Outcome<()> {
        let Some(Before(before)) = before else {
            return Ok(());
        };
        let Some(identity) = before["identity"].as_str() else {
            return Err(Trouble::Garbled("before"));
        };
        // Looked for again: the list may have changed since the last frame. For the same reason the
        // black picture may not have reached it.
        let (index, controller) = find(link, Some(identity), 0)?;
        if end == End::Dark {
            let paint = controller.paint.as_ref().ok_or(Trouble::Unsupported)?;
            let black = vec![0; controller.colours.len()];
            set(link, index, paint)?;
            link.send(&sized(
                index,
                UPDATE_LEDS,
                &[&controller.zones().to_le_bytes(), &black],
            ))?;
            return runs(link, index, paint.index);
        }
        let bytes = |value: &Value| STANDARD.decode(value.as_str()?).ok();
        let mode = before["mode"]
            .as_u64()
            .and_then(|mode| u32::try_from(mode).ok());
        let (Some(mode), Some(data)) = (mode, bytes(&before["data"])) else {
            return Err(Trouble::Garbled("before"));
        };
        let mode = Mode { index: mode, data };
        set(link, index, &mode)?;
        if let Some(colours) = bytes(&before["colours"]) {
            let count = ((colours.len() / 4) as u16).to_le_bytes();
            link.send(&sized(index, UPDATE_LEDS, &[&count, &colours]))?;
        }
        runs(link, index, mode.index)
    }
}
