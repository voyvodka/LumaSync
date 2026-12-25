use crate::bytes::sum;
use crate::driver::{
    ms, quiet, Before, Card, Driver, End, Frame, Heard, Link, Look, News, Out, Outcome, Pace, Seek,
    Setup, Trouble, Usb, Wire,
};
use crate::kit::wire_time;
use crate::light::{Profile, Rgb8};
use crate::shape::{Shape, MOST_ZONES};

/// The kits sold as Beelight and Lytmi. docs/architecture/light-brands/beelight.md.
pub struct Beelight;

pub struct Session {
    /// How many LEDs the strip has: a frame names all of them.
    count: usize,
    /// How often [`Driver::check`] was called.
    beats: u32,
    plain: Vec<u8>,
}

const BAUD: u32 = 500_000;
const HEAD: [u8; 3] = [0x55, 0xAA, 0x5A];
/// Sent in the clear in front of the bytes it hides, so any will do.
const KEY: [u8; 3] = [0xAA, 0xBB, 0xCC];
/// Hides the key's length.
const KEY_MARK: u8 = 0x31;
/// Around the plain bytes: the head, the length, the sum, the key's length and the key.
const AROUND: usize = 10;

/// First byte of a message.
const ANSWER: u8 = 1;
/// Second byte.
const FIRMWARE: u8 = 1;
const CONFIG: u8 = 3;
const CONTROL: u8 = 5;

const PICTURE: u8 = 5;
/// An answer to a question it did not ask: it stays with the computer as long as this comes.
const BEAT: [u8; 2] = [ANSWER, 0];
const BEAT_EVERY: u64 = 150;
/// In beats.
const FULL_EVERY: u32 = 4;
const COMPUTER_EVERY: u32 = 34;

const ON: [u8; 7] = [0, CONTROL, 1, 0xFF, 1, 0, 1];
const OFF: [u8; 7] = [0, CONTROL, 1, 0xFF, 1, 0, 0];
/// Its own brightness, up to 1000.
const DIMMED: [u8; 8] = [0, CONTROL, 2, 0xFF, 2, 0, 0, 0];
const FULL: [u8; 8] = [0, CONTROL, 2, 0xFF, 2, 0, 0xE8, 0x03];
/// The computer has it, not its own effects.
const COMPUTER: [u8; 9] = [0, CONTROL, 6, 0xFF, 3, 0, 0, 0, 0];

fn xor<'a>(bytes: &'a [u8], key: &'a [u8]) -> impl Iterator<Item = u8> + 'a {
    bytes.iter().zip(key.iter().cycle()).map(|(a, b)| a ^ b)
}

/// The head, the length of the rest low byte first, its sum, the key's length, the key, the message.
fn wrap(plain: &[u8], out: &mut Vec<u8>) {
    let start = out.len();
    out.extend(HEAD);
    out.extend(((AROUND - 5 + plain.len()) as u16).to_le_bytes());
    out.extend([0, KEY.len() as u8 ^ KEY_MARK]);
    out.extend(KEY);
    out.extend(xor(plain, &KEY));
    out[start + 5] = sum(&out[start + 6..]);
}

fn wrapped(plain: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    wrap(plain, &mut out);
    out
}

/// The message at the start of `bytes`.
fn unwrap(bytes: &[u8]) -> Option<Vec<u8>> {
    let len = usize::from(u16::from_le_bytes([*bytes.get(3)?, *bytes.get(4)?]));
    let body = bytes.get(5..5 + len)?;
    let (check, rest) = body.split_first()?;
    let (key_len, rest) = rest.split_first()?;
    let key_len = usize::from(key_len ^ KEY_MARK);
    if !(3..=10).contains(&key_len) || sum(&body[1..]) != *check || rest.len() < key_len + 2 {
        return None;
    }
    let (key, hidden) = rest.split_at(key_len);
    Some(xor(hidden, key).collect())
}

/// Every whole message in what the cable delivered.
fn messages(bytes: &[u8]) -> impl Iterator<Item = Vec<u8>> + '_ {
    (0..bytes.len())
        .filter(|at| bytes[*at..].starts_with(&HEAD))
        .filter_map(|at| unwrap(&bytes[at..]))
}

/// The rest of its answer to `question`. It carries no number, and says "control" for every order. The
/// strip also talks unasked, so a try ends by the time and not when nothing more comes.
fn asked(link: &mut dyn Link, question: &[u8]) -> Outcome<Vec<u8>> {
    let packet = wrapped(question);
    for _ in 0..3 {
        link.send(&packet)?;
        for _ in 0..8 {
            match link.hear(ms(50)) {
                Ok(heard) => {
                    let ours = |answer: &Vec<u8>| answer[..2] == [ANSWER, question[1]];
                    if let Some(answer) = messages(&heard).find(ours) {
                        return Ok(answer[2..].to_vec());
                    }
                    link.pause(ms(50))?;
                }
                Err(Trouble::Silent) => {}
                Err(other) => return Err(other),
            }
        }
    }
    Err(Trouble::Silent)
}

/// The first colour on the wire is the LED at the far end.
fn picture(count: usize, light: &[Rgb8], plain: &mut Vec<u8>) {
    plain.clear();
    plain.extend([0, CONTROL, PICTURE, 0xFF]);
    plain.extend((2 + 3 * count as u16).to_le_bytes());
    plain.extend((count as u16).to_le_bytes());
    for led in (0..count).rev() {
        plain.extend(light.get(led).map_or([0; 3], |light| light.bytes()));
    }
}

impl Driver for Beelight {
    const CARD: Card = Card {
        brand: "beelight",
        // The chip maker's own id, which an oscilloscope, a radio and flight controllers carry too.
        seek: Seek::Serial(&[Usb {
            dtr: true,
            ..Usb::id(0x2E3C, 0x5740)
        }]),
        wire: Wire::Serial { baud: BAUD },
        answers: true,
        apart: ms(5),
    };
    /// Its brightness, which `enter` takes to nothing for a moment.
    const KEEPS_OURS: bool = true;
    type Light = Rgb8;
    type Session = Session;

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        asked(link, &[0, FIRMWARE])?;
        let config = asked(link, &[0, CONFIG])?;
        let count = match config[..] {
            [low, high, _, ..] => usize::from(u16::from_le_bytes([low, high])),
            _ => 0,
        };
        if !(1..=MOST_ZONES).contains(&count) {
            return Err(Trouble::Garbled("count"));
        }
        let (zones, count_from) = setup.zones_or(count as u16);
        let session = Session {
            count,
            beats: 0,
            plain: Vec::new(),
        };
        let longest = AROUND + 8 + 3 * count;
        Ok(Look {
            profile: Profile::LINEAR,
            pace: Pace {
                gap: wire_time(longest, setup.baud.unwrap_or(BAUD)).max(ms(33)),
                hard: true,
                closest: None,
                refresh: ms(500),
                check: Some(ms(BEAT_EVERY)),
                in_flight: None,
            },
            ..Look::new(Shape::Chain { zones }, count_from, session)
        })
    }

    /// Dimmed to nothing until the last picture it remembers has been replaced.
    fn enter(link: &mut dyn Link, _: Option<&Before>, session: &mut Session) -> Outcome<()> {
        link.send(&wrapped(&BEAT))?;
        for order in [&DIMMED[..], &ON, &DIMMED, &COMPUTER] {
            asked(link, order)?;
        }
        picture(session.count, &[], &mut session.plain);
        link.send(&wrapped(&session.plain))?;
        asked(link, &FULL)?;
        Ok(())
    }

    fn frame(session: &mut Session, frame: &Frame<Rgb8>, out: &mut Out) {
        picture(session.count, frame.light, &mut session.plain);
        wrap(&session.plain, out.packet());
    }

    /// Without the beat it goes back to its own effects, and it has been seen to lose its brightness.
    fn check(session: &mut Session, out: &mut Out) {
        wrap(&BEAT, out.packet());
        session.beats = session.beats.wrapping_add(1);
        if session.beats.is_multiple_of(FULL_EVERY) {
            wrap(&FULL, out.packet());
        }
        if session.beats.is_multiple_of(COMPUTER_EVERY) {
            wrap(&COMPUTER, out.packet());
        }
    }

    fn heard(_: &mut Session, heard: &Heard) -> News {
        match heard {
            Heard::Message(bytes) if messages(bytes).next().is_some() => News::Alive,
            _ => News::Noise,
        }
    }

    /// When the beat stops it shows its own effects again. After an Off it would do so too, so it is
    /// switched off. Its brightness dims those effects and it remembers it, and an `enter` that was cut
    /// short has left it at nothing.
    fn leave(
        link: &mut dyn Link,
        _: Option<&Before>,
        _: Option<&mut Session>,
        end: End,
    ) -> Outcome<()> {
        let orders: &[&[u8]] = match end {
            End::PutBack => &[&FULL],
            End::Dark => &[&OFF, &FULL],
        };
        for order in orders {
            quiet(link, ms(50))?;
            asked(link, order)?;
        }
        Ok(())
    }
}
