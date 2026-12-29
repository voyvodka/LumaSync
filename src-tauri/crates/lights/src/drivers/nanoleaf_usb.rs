use serde_json::json;

use crate::bytes::{report, REPORT};
use crate::driver::{
    ask, ms, secs, Before, Card, Driver, Duration, End, Frame, Heard, Hid, Link, Look, Met, News,
    Out, Outcome, Pace, Seek, Setup, Trouble, Wire,
};
use crate::light::{Profile, Rgb8};
use crate::shape::Shape;

/// The PC Screen Mirror strip and the Pegboard Desk Dock.
/// docs/architecture/light-brands/nanoleaf_usb.md.
pub struct NanoleafUsb;

pub struct Session {
    /// How many zones the device has.
    count: usize,
    /// The frame that waits for its answer. An answer carries no number.
    seq: u8,
    /// How many frames in a row it did not take.
    refused: u8,
    message: Vec<u8>,
}

/// The only ones ever sent. Some of the others are said to erase the device.
const COLOURS: u8 = 0x02;
const LENGTH: u8 = 0x03;
const IS_ON: u8 = 0x06;
const SET_ON: u8 = 0x07;
const LEVEL: u8 = 0x08;
const SET_LEVEL: u8 = 0x09;
const MODEL: u8 = 0x0C;
/// An answer is its question with this bit.
const ANSWER: u8 = 0x80;

const DOCK: &str = "NL82K1";
/// The dock resets when its zones are near white. A mean of 110 of 255 is known to be safe, and this is
/// that as light: with the curve in between no picture has a higher mean. It holds for the whole dock.
const DOCK_SUPPLY: f32 = 0.154;
/// One lost answer must not stop the picture.
const ANSWER_LOST: Duration = ms(250);

/// The messages of one report: a button's notice may come with an answer.
fn messages(mut report: &[u8]) -> impl Iterator<Item = (u8, &[u8])> {
    std::iter::from_fn(move || {
        let (head, rest) = report.split_at_checked(3)?;
        let (value, rest) =
            rest.split_at_checked(usize::from(u16::from_be_bytes([head[1], head[2]])))?;
        report = rest;
        (head[0] != 0).then_some((head[0], value))
    })
}

/// Type, length with its high byte first, value; a long one goes on in the next reports. `len`: of the
/// answer, without the error code in front.
fn order(link: &mut dyn Link, kind: u8, value: &[u8], len: usize) -> Outcome<Vec<u8>> {
    let mut question = Vec::new();
    let head = [kind, 0, value.len() as u8];
    report(&[&head, value].concat(), &mut question);
    let (error, answer) = ask(link, &question, |heard| {
        messages(heard).find_map(|(told, value)| {
            let (error, answer) = value.split_first()?;
            let ours = told == ANSWER | kind && (*error != 0 || answer.len() == len);
            ours.then(|| (*error, answer.to_vec()))
        })
    })?;
    match error {
        0 => Ok(answer),
        code => Err(Trouble::Refused(i64::from(code))),
    }
}

impl Driver for NanoleafUsb {
    const CARD: Card = Card {
        brand: "nanoleaf_usb",
        seek: Seek::Hid(&[Hid::id(0x37FA, 0x8201), Hid::id(0x37FA, 0x8202)]),
        wire: Wire::Hid { feature: false },
        answers: true,
        apart: ms(0),
    };
    /// Nobody knows for sure: two owners saw its scene come back, the vendor and another the last picture.
    const HOLDS: bool = true;
    type Light = Rgb8;
    type Session = Session;

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        let model = String::from_utf8(order(link, MODEL, &[], 6)?)
            .ok()
            .filter(|model| model.starts_with("NL"))
            .ok_or(Trouble::Garbled("model"))?;
        let count = order(link, LENGTH, &[], 1)?[0];
        if count == 0 {
            return Err(Trouble::Garbled("length"));
        }
        let on = order(link, IS_ON, &[], 1)?[0] != 0;
        let level = order(link, LEVEL, &[], 1)?[0];
        let (gap, supply) = if model == DOCK {
            // It answers before it draws, and flashes at 45 frames a second.
            (ms(25), Some(DOCK_SUPPLY))
        } else {
            // It draws first: 21 ms with 48 zones, 31 with 75.
            let draws = ms(3) + Duration::from_micros(375) * u32::from(count);
            (draws.max(ms(31)), None)
        };
        let (zones, count_from) = setup.zones_or(u16::from(count));
        // The core takes the mean of the layout, and the dock draws only its own part of that.
        let supply = supply.map(|most| most * f32::from(count) / f32::from(zones));
        let session = Session {
            count: usize::from(count),
            seq: 0,
            refused: 0,
            message: Vec::new(),
        };
        Ok(Look {
            met: Some(Met {
                model: Some(model),
                ..Met::default()
            }),
            profile: Profile {
                // Green first, whatever the vendor's page says.
                order: setup.order.unwrap_or([1, 0, 2]),
                supply,
                ..Profile::SRGB
            },
            pace: Pace {
                gap,
                hard: true,
                closest: None,
                refresh: secs(1),
                check: Some(secs(3)),
                // Two messages under way at once have cost answers.
                in_flight: Some((1, ANSWER_LOST)),
            },
            before: Some(Before(json!({ "on": on, "brightness": level }))),
            dark: Some(!on),
            ..Look::new(Shape::Chain { zones }, count_from, session)
        })
    }

    /// It takes colours only while it is on and its brightness is not zero.
    fn enter(link: &mut dyn Link, _: Option<&Before>, _: &mut Session) -> Outcome<()> {
        order(link, SET_LEVEL, &[255], 0)?;
        order(link, SET_ON, &[1], 0).map(drop)
    }

    fn frame(session: &mut Session, frame: &Frame<Rgb8>, out: &mut Out) {
        let Session {
            count,
            seq,
            message,
            ..
        } = session;
        *seq = frame.seq;
        message.clear();
        message.push(COLOURS);
        message.extend((3 * *count as u16).to_be_bytes());
        let light = frame.light.iter().take(*count);
        message.extend(light.flat_map(|light| light.bytes()));
        // A layout shorter than the strip: the rest must not keep an old colour.
        message.resize(3 + 3 * *count, 0);
        for part in message.chunks(REPORT) {
            report(part, out.packet());
        }
    }

    fn check(_: &mut Session, out: &mut Out) {
        report(&[IS_ON, 0, 0], out.packet());
    }

    fn heard(session: &mut Session, heard: &Heard) -> News {
        let Heard::Message(bytes) = heard else {
            return News::Noise;
        };
        let mut news = News::Noise;
        for message in messages(bytes) {
            news = match message {
                (0x82, [0]) => {
                    session.refused = 0;
                    News::Acked(session.seq)
                }
                (0x82, [_]) => {
                    session.refused = session.refused.saturating_add(1);
                    News::TakenOver
                }
                // One frame refused may be a slip. Two in a row, and that it is on is no comfort.
                (0x86, [0, 1]) if session.refused < 2 => News::Alive,
                (0x86, [0, 0 | 1]) => News::TakenOver,
                // Its buttons too: while a computer talks to it they do nothing but say so, and that
                // is no word on whose it is.
                _ => news,
            };
        }
        news
    }

    fn leave(
        link: &mut dyn Link,
        before: Option<&Before>,
        _: Option<&mut Session>,
        end: End,
    ) -> Outcome<()> {
        // Never on: `enter` has done that, and whoever switched it off since meant it. After a crash its
        // power button works again.
        let mut off = end == End::Dark;
        if let Some(Before(before)) = before {
            if let Some(level) = before["brightness"].as_u64() {
                order(link, SET_LEVEL, &[level.min(255) as u8], 0)?;
            }
            off |= before["on"] == false;
        }
        if off {
            order(link, SET_ON, &[0], 0)?;
        }
        Ok(())
    }
}
