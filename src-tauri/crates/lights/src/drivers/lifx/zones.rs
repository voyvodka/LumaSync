//! A strip: 82 zones a message, and all of them shown with the last one.
use std::cell::RefCell;

use super::{colours, word, Colour, Frames, Talk, BLACK};
use crate::driver::Outcome;
use crate::shape::MOST_ZONES;

const SET_ZONES: u16 = 510;
const GET_ZONES: u16 = 511;
const STATE_ZONES: u16 = 512;

pub const PER_MESSAGE: usize = 82;

/// The colour of every zone. A long strip answers one question with several messages.
pub fn read(talk: &mut Talk) -> Outcome<Vec<Colour>> {
    let zones = RefCell::new(vec![]);
    talk.ask((GET_ZONES, STATE_ZONES), &[], |payload| {
        let count = usize::from(word(payload, 0)?);
        let from = usize::from(word(payload, 2)?);
        let part = payload.get(5..)?.get(..usize::from(payload[4]) * 8)?;
        (1..=MOST_ZONES).contains(&count).then_some(())?;
        let mut zones = zones.borrow_mut();
        zones.resize(count, None);
        for (zone, colour) in zones.iter_mut().skip(from).zip(colours(part)) {
            *zone = Some(*colour);
        }
        zones.iter().copied().collect()
    })
}

/// One message of several: where it begins, whether it is the last, which shows what the others
/// stored, and its zones.
type Part<'a> = (usize, bool, &'a [Colour]);

fn parts(zones: &[Colour]) -> impl Iterator<Item = Part<'_>> {
    let parts = zones.chunks(PER_MESSAGE).enumerate();
    parts.map(|(part, some)| {
        let from = part * PER_MESSAGE;
        (from, from + some.len() == zones.len(), some)
    })
}

fn payload(out: &mut Vec<u8>, (from, last, zones): Part, fade: u32) {
    out.extend(fade.to_le_bytes());
    out.push(u8::from(last));
    out.extend((from as u16).to_le_bytes());
    out.push(zones.len() as u8);
    out.extend(zones.as_flattened());
    out.resize(out.len() + (PER_MESSAGE - zones.len()) * 8, 0);
}

/// `zones` are those the strip has. What the picture does not reach goes dark.
pub fn frame(
    frames: &mut Frames,
    zones: &mut [Colour],
    picture: impl Iterator<Item = Colour>,
    fade: u32,
) {
    let picture = picture.chain(std::iter::repeat(BLACK));
    for (zone, colour) in zones.iter_mut().zip(picture) {
        *zone = colour;
    }
    for part in parts(zones) {
        frames.send(SET_ZONES, part.1, |out| payload(out, part, fade));
    }
}

pub fn put_back(talk: &mut Talk, zones: &[Colour]) -> Outcome<()> {
    parts(zones).try_for_each(|part| talk.order(SET_ZONES, |out| payload(out, part, 0)))
}
