use serde_json::json;

use crate::driver::{
    ms, secs, Before, Card, Driver, Duration, End, Frame, Held, Hid, Link, Look, Out, Outcome,
    Pace, Part, Seek, Setup, Trouble, UsbDevice, UserStep, Wire,
};
use crate::light::{Profile, Rgbx8};
use crate::shape::{CountFrom, Shape};

/// The addressable headers of a Gigabyte board with RGB Fusion 2: one light per header.
/// docs/architecture/light-brands/gigabyte.md.
pub struct Gigabyte;

pub struct Session {
    header: usize,
    /// The headers the app holds, as the effect switch counts them.
    held: u8,
    /// Another header that is lit repeats the switch for all of them.
    is_spoken_for: bool,
    /// How far the header has been told to feed.
    length: u8,
    has_lamp_array: bool,
    /// The colours as they go down the wire, kept between frames.
    bytes: Vec<u8>,
}

struct Header {
    name: &'static str,
    /// The second byte of its colour reports.
    colours: u8,
    /// Its bit in the switch for the effects the chip runs by itself.
    effect: u8,
}

const HEADERS: [Header; 4] = [
    Header {
        name: "D_LED1",
        colours: 0x58,
        effect: 0x01,
    },
    Header {
        name: "D_LED2",
        colours: 0x59,
        effect: 0x02,
    },
    Header {
        name: "D_LED3",
        colours: 0x62,
        effect: 0x08,
    },
    Header {
        name: "D_LED4",
        colours: 0x63,
        effect: 0x10,
    },
];

const REPORT: usize = 64;
const ID: u8 = 0xCC;
/// 19 LEDs of three bytes.
const PER_REPORT: usize = 57;

const APPLY: u8 = 0x28;
const EFFECTS_OFF: u8 = 0x32;
const COUNTS: u8 = 0x34;
const LAMP_ARRAY: u8 = 0x48;
const INFO: u8 = 0x60;
const CALIBRATION: u8 = 0x61;

/// The chip can also be a HID LampArray, which Windows then lights.
const HAS_LAMP_ARRAY: u8 = 0x02;
/// Switching the effects takes the chip this long.
const SWITCHES: Duration = ms(50);
/// What a header can be told to feed.
const LENGTHS: [usize; 5] = [32, 64, 256, 512, 1024];

fn report(bytes: &[u8], out: &mut Vec<u8>) {
    out.push(ID);
    out.extend_from_slice(bytes);
    out.resize(REPORT, 0);
}

fn send(link: &mut dyn Link, bytes: &[u8]) -> Outcome<()> {
    let mut packet = Vec::new();
    report(bytes, &mut packet);
    link.send(&packet)
}

fn read(link: &mut dyn Link, question: u8) -> Outcome<Vec<u8>> {
    send(link, &[question])?;
    let answer = link.feature(ID, REPORT)?;
    if answer.len() < REPORT || answer[0] != ID {
        return Err(Trouble::Garbled("report"));
    }
    Ok(answer)
}

struct Chip {
    /// LED counts as [`LENGTHS`] numbers them, two headers a byte.
    counts: [u8; 3],
    has_lamp_array: bool,
    /// Which channel each header's strip wants first.
    orders: Vec<[usize; 3]>,
}

/// The IT5711 has four headers, the others two.
const WITH_FOUR: u16 = 0x5711;

impl Chip {
    fn of(link: &mut dyn Link, usb: Option<&UsbDevice>) -> Outcome<Self> {
        Self::read(link, usb.is_some_and(|usb| usb.pid == WITH_FOUR))
    }

    fn read(link: &mut dyn Link, has_four: bool) -> Outcome<Self> {
        let info = read(link, INFO)?;
        let mut orders = vec![order(&info[44..48]), order(&info[48..52])];
        if has_four {
            let more = read(link, CALIBRATION)?;
            orders.extend([order(&more[4..8]), order(&more[8..12])]);
        }
        Ok(Self {
            counts: [info[8], info[9], info[10]],
            has_lamp_array: info[11] & HAS_LAMP_ARRAY > 0,
            orders,
        })
    }

    fn length(&self, header: usize) -> u8 {
        self.counts[header / 2] >> (4 * (header % 2)) & 0x0F
    }

    /// Only this header's half byte: another light may have the other one.
    fn set_length(&mut self, link: &mut dyn Link, header: usize, code: u8) -> Outcome<()> {
        let shift = 4 * (header % 2);
        let byte = &mut self.counts[header / 2];
        *byte = *byte & !(0x0F << shift) | (code & 0x0F) << shift;
        let [a, b, c] = self.counts;
        send(link, &[COUNTS, a, b, c])
    }
}

/// Where the strip wants blue, green and red, low byte first. Most want green first.
fn order(calibration: &[u8]) -> [usize; 3] {
    let mut order = [usize::MAX; 3];
    for (channel, place) in [2, 1, 0].into_iter().zip(calibration) {
        if let Some(slot) = order.get_mut(usize::from(*place)) {
            *slot = channel;
        }
    }
    if order.contains(&usize::MAX) || calibration.get(3) != Some(&0) {
        return [1, 0, 2];
    }
    order
}

/// The shortest length that takes this many bytes.
fn length_for(bytes: usize) -> u8 {
    LENGTHS.iter().take_while(|leds| *leds * 3 < bytes).count() as u8
}

fn reach(length: u8) -> usize {
    3 * LENGTHS[usize::from(length).min(LENGTHS.len() - 1)]
}

fn colours(header: usize, first: usize, part: &[u8], out: &mut Vec<u8>) {
    let [low, high] = (first as u16).to_le_bytes();
    out.extend([ID, HEADERS[header].colours, low, high, part.len() as u8]);
    out.extend_from_slice(part);
    out.resize(REPORT, 0);
}

/// Black as far as the header feeds: LEDs behind the layout would keep what an effect left there.
fn blacken(link: &mut dyn Link, header: usize, length: u8) -> Outcome<()> {
    for first in (0..reach(length)).step_by(PER_REPORT) {
        let mut packet = Vec::new();
        let len = PER_REPORT.min(reach(length) - first);
        colours(header, first, &[0; PER_REPORT][..len], &mut packet);
        link.send(&packet)?;
    }
    Ok(())
}

/// Their bits in the switch.
fn effects(held: &[Held]) -> u8 {
    let headers = held
        .iter()
        .filter_map(|held| HEADERS.get(usize::from(held.part)));
    headers.fold(0, |all, header| all | header.effect)
}

fn switch_effects(link: &mut dyn Link, off: u8) -> Outcome<()> {
    send(link, &[EFFECTS_OFF, off])?;
    link.pause(SWITCHES)
}

impl Driver for Gigabyte {
    const CARD: Card = Card {
        brand: "gigabyte",
        seek: Seek::Hid(&[
            Hid::id(0x048D, 0x8297).usage(0xFF89, 0x00CC),
            Hid::id(0x048D, 0x5702).usage(0xFF89, 0x00CC),
            Hid::id(0x048D, 0x8950).usage(0xFF89, 0x00CC),
            Hid::id(0x048D, 0x5711).usage(0xFF89, 0x00CC),
        ]),
        wire: Wire::Hid { feature: true },
        answers: true,
        apart: ms(0),
    };
    type Light = Rgbx8;
    type Session = Session;

    fn parts(link: &mut dyn Link, setup: &Setup) -> Outcome<Vec<Part>> {
        let chip = Chip::of(link, setup.usb.as_ref())?;
        let headers = (0..).zip(&HEADERS).take(chip.orders.len());
        Ok(headers
            .map(|(part, header)| Part {
                part,
                kind: None,
                identity: None,
                name: Some(header.name.to_owned()),
            })
            .collect())
    }

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        let zones = setup.zones_by_hand()?;
        let bytes = usize::from(zones) * if setup.white.is_some() { 4 } else { 3 };
        let length = length_for(bytes);
        if usize::from(length) == LENGTHS.len() {
            return Err(Trouble::NeedsUser(UserStep::SetZoneCount));
        }
        let chip = Chip::of(link, setup.usb.as_ref())?;
        let header = usize::from(setup.part);
        let order = *chip.orders.get(header).ok_or(Trouble::Unsupported)?;
        // The chip says what we have set, for a header that is dark since an Off and for the switch that
        // another header has thrown. What was before us is with those.
        let held = link.held();
        let own = held.iter().find(|held| held.part == setup.part);
        let was_long = own.and_then(|held| held.saved("length").as_u64());
        let windows = held.iter().find_map(|held| held.saved("windows").as_bool());
        let before = json!({
            "header": header,
            "four": chip.orders.len() > 2,
            "length": was_long.unwrap_or(chip.length(header).into()),
            "windows": windows.unwrap_or(chip.has_lamp_array && setup.system_lights_it),
        });
        let session = Session {
            header,
            held: 0,
            is_spoken_for: false,
            length,
            has_lamp_array: chip.has_lamp_array,
            bytes: Vec::new(),
        };
        Ok(Look {
            profile: Profile {
                white_led: setup.white,
                supply: Profile::header_supply(zones),
                order: setup.order.unwrap_or(order),
                ..Profile::LINEAR
            },
            pace: Pace {
                // A report takes about a millisecond, and a long strip has 54.
                gap: ms((bytes.div_ceil(PER_REPORT) as u64).max(33)),
                hard: true,
                closest: None,
                // An effect that ran for a moment has painted over the picture.
                refresh: ms(500),
                check: Some(secs(2)),
                in_flight: None,
            },
            before: Some(Before(before)),
            ..Look::new(Shape::Chain { zones }, CountFrom::User, session)
        })
    }

    fn enter(link: &mut dyn Link, now: Option<&Before>, session: &mut Session) -> Outcome<()> {
        let mut chip = Chip::read(link, now.is_some_and(|now| now.0["four"] == true))?;
        if chip.has_lamp_array {
            send(link, &[LAMP_ARRAY, 0])?;
        }
        chip.set_length(link, session.header, session.length)?;
        Self::held(session, &link.held());
        switch_effects(link, session.held)?;
        blacken(link, session.header, session.length)
    }

    fn frame(session: &mut Session, frame: &Frame<Rgbx8>, out: &mut Out) {
        let bytes = &mut session.bytes;
        bytes.clear();
        for light in frame.light {
            bytes.extend_from_slice(light.bytes());
        }
        // The chip counts LEDs of three bytes, also when the strip takes four.
        bytes.resize(bytes.len().next_multiple_of(3), 0);
        for (index, part) in bytes.chunks(PER_REPORT).enumerate() {
            colours(session.header, index * PER_REPORT, part, out.packet());
        }
    }

    fn held(session: &mut Session, held: &[Held]) {
        session.held = effects(held) | HEADERS[session.header].effect;
        let comes_first = |held: &Held| held.lit && usize::from(held.part) < session.header;
        session.is_spoken_for = held.iter().any(comes_first);
    }

    /// The vendor's program may have switched the effects on again, or given the board to Windows. That
    /// cannot be read, so it is said again: once for the board, because it stops the whole cable.
    fn check(session: &mut Session, out: &mut Out) {
        if session.is_spoken_for {
            return;
        }
        if session.has_lamp_array {
            report(&[LAMP_ARRAY, 0], out.packet());
        }
        report(&[EFFECTS_OFF, session.held], out.packet());
        out.rest(SWITCHES);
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
        let number = |field: &str| before[field].as_u64().and_then(|v| u8::try_from(v).ok());
        let (Some(header), Some(length)) = (number("header"), number("length")) else {
            return Err(Trouble::Garbled("before"));
        };
        let mut chip = Chip::read(link, before["four"] == true)?;
        let header = usize::from(header);
        let mut others = link.held();
        others.retain(|held| usize::from(held.part) != header);
        if header >= chip.orders.len() {
            return Err(Trouble::Garbled("before"));
        }
        if end == End::Dark {
            if chip.has_lamp_array {
                send(link, &[LAMP_ARRAY, 0])?;
            }
            // With its own bit alone, a header that is off already would light up with its effect.
            switch_effects(link, effects(&others) | HEADERS[header].effect)?;
            return blacken(link, header, chip.length(header));
        }
        switch_effects(link, effects(&others))?;
        chip.set_length(link, header, length)?;
        let more = if chip.orders.len() > 2 { 0x07 } else { 0 };
        send(link, &[APPLY, 0xFF, more])?;
        if before["windows"] == true && others.is_empty() {
            send(link, &[LAMP_ARRAY, 1])?;
        }
        if Chip::read(link, more > 0)?.length(header) == length & 0x0F {
            Ok(())
        } else {
            Err(Trouble::Refused(length.into()))
        }
    }
}
