use crate::bytes::{hex, report, sum, REPORT};
use crate::driver::{
    ask_numbered, ms, secs, Before, Card, Driver, Frame, Hid, Link, Look, Met, Out, Outcome, Pace,
    Seek, Setup, Trouble, Wire,
};
use crate::light::{Profile, Rgb8};
use crate::shape::Shape;

/// The monitor strips sold as Robobloq, SyncLight, DX-Light and Quiklight.
/// docs/architecture/light-brands/robobloq.md.
pub struct Robobloq;

/// What its info answer says, on both ways in.
pub(super) struct Info {
    /// How many LEDs the strip has. Naming one more can hang it until it is replugged.
    pub count: u8,
    /// The USB serial number is the same on every unit, or missing.
    pub identity: String,
    /// It knows no `SC` frame.
    old: bool,
}

impl Info {
    /// `answer` begins with its `RB` and has at least 24 bytes.
    pub fn read(answer: &[u8]) -> Outcome<Self> {
        let count = u16::from_be_bytes([answer[10], answer[11]]).min(MOST) as u8;
        if count == 0 {
            return Err(Trouble::Garbled("count"));
        }
        Ok(Self {
            count,
            identity: hex(&answer[12..20]),
            old: answer[21..24] <= LAST_OLD[..],
        })
    }
}

pub struct Session {
    count: u8,
    old: bool,
    number: u8,
    runs: Vec<Run>,
    message: Vec<u8>,
}

/// LEDs are numbered from 1 in one byte, and 255 is not used.
const MOST: u16 = 254;
/// What fits two reports. Longer frames have hung controllers.
const RUNS: usize = 24;
/// The last firmware without `SC` frames, and what one of its messages holds.
const LAST_OLD: [u8; 3] = [1, 0, 2];
const OLD_RUNS: usize = 11;

/// The longest frame.
pub(super) const LONGEST: usize = 7 + 5 * RUNS;

const FRAME: u8 = 0x80;
pub(super) const INFO: u8 = 0x82;
const RANGES: u8 = 0x86;
const OPEN_URL: u8 = 0x93;

/// Neighbours in one colour.
#[derive(Clone, Copy)]
struct Run {
    first: u8,
    last: u8,
    rgb: [f32; 3],
}

impl Run {
    fn len(&self) -> f32 {
        f32::from(self.last - self.first) + 1.0
    }

    /// The error of showing both in their mean colour, over all their LEDs.
    fn cost(&self, next: &Self) -> f32 {
        let apart = self.rgb.iter().zip(next.rgb).map(|(a, b)| (a - b).powi(2));
        apart.sum::<f32>() * self.len() * next.len() / (self.len() + next.len())
    }

    fn join(&mut self, next: &Self) {
        let (here, there) = (self.len(), next.len());
        for (mine, other) in self.rgb.iter_mut().zip(next.rgb) {
            *mine = (*mine * here + other * there) / (here + there);
        }
        self.last = next.last;
    }
}

/// Joins the two neighbours that differ least until there are few enough.
fn thin(runs: &mut Vec<Run>, most: usize) {
    runs.dedup_by(|next, run| {
        let same = run.rgb == next.rgb;
        if same {
            run.last = next.last;
        }
        same
    });
    while runs.len() > most {
        let costs = runs.windows(2).map(|pair| pair[0].cost(&pair[1]));
        let Some((at, _)) = costs.enumerate().min_by(|(_, a), (_, b)| a.total_cmp(b)) else {
            return;
        };
        let next = runs.remove(at + 1);
        runs[at].join(&next);
    }
}

/// Numbers run from 1 to 254.
pub(super) fn numbered(any: u8) -> u8 {
    any % 254 + 1
}

/// `52 42`, whole length, number, action, payload, sum.
pub(super) fn short(number: u8, action: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = vec![b'R', b'B', 6 + payload.len() as u8, number, action];
    out.extend_from_slice(payload);
    out.push(sum(&out));
    out
}

fn in_report(message: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    report(message, &mut out);
    out
}

impl Session {
    pub(super) fn new(info: &Info) -> Self {
        Self {
            count: info.count,
            old: info.old,
            number: 0,
            runs: Vec::new(),
            message: Vec::new(),
        }
    }

    /// `53 43`, whole length, number, `80`, runs of first, red, green, blue, last, and the sum. An old
    /// firmware gets the same runs in a short message.
    pub(super) fn message(&mut self, light: &[Rgb8]) -> &[u8] {
        let Self {
            count,
            old,
            number,
            runs,
            message,
        } = self;
        let lit = (1..=*count).zip(light);
        runs.clear();
        runs.extend(lit.map(|(led, light)| Run {
            first: led,
            last: led,
            rgb: light.bytes().map(f32::from),
        }));
        // A layout shorter than the strip: the rest must not keep an old colour.
        let dark_from = runs.len() as u8 + 1;
        let rest = usize::from(dark_from <= *count);
        let most = if *old { OLD_RUNS } else { RUNS };
        thin(runs, most - rest);
        if rest > 0 {
            runs.push(Run {
                first: dark_from,
                last: *count,
                rgb: [0.0; 3],
            });
        }
        *number = numbered(*number);
        message.clear();
        if *old {
            message.extend(b"RB");
            message.extend([6 + 5 * runs.len() as u8, *number, RANGES]);
        } else {
            message.extend(b"SC");
            message.extend((7 + 5 * runs.len() as u16).to_be_bytes());
            message.extend([*number, FRAME]);
        }
        for run in runs.iter() {
            let [r, g, b] = run.rgb.map(|value| value.round() as u8);
            message.extend([run.first, r, g, b, run.last]);
        }
        message.push(sum(message));
        message
    }
}

impl Driver for Robobloq {
    const CARD: Card = Card {
        brand: "robobloq",
        seek: Seek::Hid(&[Hid::id(0x1A86, 0xFE07).usage(0xFF00, 1)]),
        wire: Wire::Hid { feature: false },
        answers: true,
        apart: ms(0),
    };
    type Light = Rgb8;
    type Session = Session;

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        let info = ask_numbered(
            link,
            |number| in_report(&short(numbered(number), INFO, &[])),
            |bytes, number| {
                // The count comes from here, and a wrong one can hang it.
                let (last, info) = bytes.get(..usize::from(*bytes.get(2)?))?.split_last()?;
                let ours = info.len() >= 24
                    && info[..2] == *b"RB"
                    && info[3..5] == [numbered(number), INFO]
                    && sum(info) == *last;
                ours.then(|| info.to_vec())
            },
        )?;
        let info = Info::read(&info)?;
        let (zones, count_from) = setup.zones_or(info.count.into());
        Ok(Look {
            met: Some(Met {
                identity: Some(info.identity.clone()),
                ..Met::default()
            }),
            profile: Profile::LINEAR,
            // Load is what hangs it: two reports thirty times a second is known to be safe. It is not
            // asked anything while it streams.
            pace: Pace {
                gap: ms(33),
                hard: true,
                closest: None,
                refresh: secs(1),
                check: None,
                in_flight: None,
            },
            ..Look::new(Shape::Chain { zones }, count_from, Session::new(&info))
        })
    }

    /// Else it types its maker's address into the computer like a keyboard.
    fn enter(link: &mut dyn Link, _: Option<&Before>, _: &mut Session) -> Outcome<()> {
        let number = numbered(link.fresh());
        link.send(&in_report(&short(number, OPEN_URL, &[0])))
    }

    /// Cut into reports without a head of their own.
    fn frame(session: &mut Session, frame: &Frame<Rgb8>, out: &mut Out) {
        for part in session.message(frame.light).chunks(REPORT) {
            report(part, out.packet());
        }
    }
}
