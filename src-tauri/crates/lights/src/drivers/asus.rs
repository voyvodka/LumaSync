use crate::driver::{
    ask, ms, secs, Before, Card, Driver, Frame, Hid, Link, Look, Out, Outcome, Pace, Part, Seek,
    Setup, Trouble, UserStep, Wire,
};
use crate::light::{Profile, Rgb8};
use crate::shape::{CountFrom, Shape};

/// The addressable headers of an ASUS board: one device, one light per header.
/// docs/architecture/light-brands/asus.md.
pub struct Asus;

pub struct Session {
    header: u8,
    /// The effect channel that feeds it.
    channel: u8,
}

const REPORT: usize = 65;
const PER_REPORT: usize = 20;
const MOST: u16 = 500;
fn report(bytes: &[u8]) -> Vec<u8> {
    let mut out = bytes.to_vec();
    out.resize(REPORT, 0);
    out
}

/// `about`: what byte 2 has to repeat. On Windows every program that has the board open hears the
/// answers to all of them.
fn reply(link: &mut dyn Link, question: u8, code: u8, about: Option<u8>) -> Outcome<Vec<u8>> {
    ask(link, &report(&[0xEC, question]), |bytes| {
        let ours = bytes.len() >= 32
            && bytes[..2] == [0xEC, code]
            && about.is_none_or(|about| bytes[2] == about);
        ours.then(|| bytes.to_vec())
    })
}

/// What a channel feeds. 0 behind the last one, and in the answer some boards also give to the choice
/// before the question.
fn kind(link: &mut dyn Link, channel: u8) -> Outcome<u8> {
    link.send(&report(&[0xEC, 0x31, channel]))?;
    let mut told = reply(link, 0xB1, 0x31, Some(channel))?;
    while told[..3] != [0xEC, 0x31, channel] || told[3] == 0 {
        told = match link.hear(ms(50)) {
            Err(Trouble::Silent) => return Ok(0),
            more => more?,
        };
        told.resize(REPORT, 0);
    }
    Ok(told[3])
}

/// The effect channel of each header. It is asked: a guess left a header dark.
fn channels(link: &mut dyn Link) -> Outcome<Vec<u8>> {
    let table = reply(link, 0xB0, 0x30, None)?;
    // A report names its header in four bits.
    let headers = table[6].min(16);
    let mut found = vec![None; usize::from(headers)];
    for channel in 0..16 {
        let kind = match kind(link, channel) {
            Ok(0) | Err(Trouble::Silent) => break,
            kind => kind?,
        };
        if let (0x20, Some(place)) = (kind & 0xF0, found.get_mut(usize::from(kind & 0x0F))) {
            *place = Some(channel);
        }
    }
    if let Some(told) = found.into_iter().collect() {
        return Ok(told);
    }
    // Older boards do not say. The lights on the board come first there, where it has any, except on one
    // family.
    let firmware = reply(link, 0x82, 0x02, None)?;
    let first = table[31] > 0 && !firmware[2..].starts_with(b"AULA3-AR32");
    Ok((0..headers)
        .map(|header| header + u8::from(first))
        .collect())
}

impl Driver for Asus {
    const CARD: Card = Card {
        brand: "asus",
        seek: Seek::Hid(&[
            Hid::id(0x0B05, 0x18F3),
            Hid::id(0x0B05, 0x1939),
            Hid::id(0x0B05, 0x19AF).usage(0xFF72, 0x00A1),
            Hid::id(0x0B05, 0x1AA6),
            Hid::id(0x0B05, 0x1BED),
        ]),
        wire: Wire::Hid { feature: false },
        answers: true,
        apart: ms(0),
    };
    const HOLDS: bool = true;
    type Light = Rgb8;
    type Session = Session;

    fn parts(link: &mut dyn Link, _: &Setup) -> Outcome<Vec<Part>> {
        let headers = channels(link)?.len() as u16;
        Ok((0..headers)
            .map(|part| Part {
                part,
                ..Part::default()
            })
            .collect())
    }

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        let zones = setup.zones_by_hand()?;
        if zones > MOST {
            return Err(Trouble::NeedsUser(UserStep::SetZoneCount));
        }
        let channel = *channels(link)?
            .get(usize::from(setup.part))
            .ok_or(Trouble::Unsupported)?;
        let session = Session {
            header: setup.part as u8,
            channel,
        };
        Ok(Look {
            profile: Profile {
                supply: Profile::header_supply(zones),
                order: setup.order.unwrap_or(Profile::LINEAR.order),
                ..Profile::LINEAR
            },
            pace: Pace {
                gap: ms(33),
                hard: true,
                closest: None,
                refresh: secs(1),
                check: None,
                in_flight: None,
            },
            ..Look::new(Shape::Chain { zones }, CountFrom::User, session)
        })
    }

    fn enter(link: &mut dyn Link, _: Option<&Before>, session: &mut Session) -> Outcome<()> {
        // The vendor's own "Off" lies below every effect; this lifts it.
        for _ in 0..5 {
            link.send(&report(&[0xEC, 0x38, 1, 1]))?;
            link.send(&report(&[0xEC, 0x38, 0, 1]))?;
        }
        link.send(&report(&[0xEC, 0x52, 0x53, 0, 1]))?;
        link.send(&report(&[0xEC, 0x35, session.channel, 0, 0, 0xFF]))
    }

    fn frame(session: &mut Session, frame: &Frame<Rgb8>, out: &mut Out) {
        let last = frame.light.len().div_ceil(PER_REPORT) - 1;
        for (index, part) in frame.light.chunks(PER_REPORT).enumerate() {
            let first = index * PER_REPORT;
            let show = if index == last { 0x80 } else { 0 };
            let far = if first > 255 { 0x10 } else { 0 };
            let packet = out.packet();
            packet.extend([0xEC, 0x40, session.header | show | far]);
            packet.extend([(first % 256) as u8, part.len() as u8]);
            packet.extend(part.iter().flat_map(|light| light.bytes()));
            packet.resize(REPORT, 0);
        }
    }
}
