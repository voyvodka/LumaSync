mod reports;

use crate::driver::{
    ms, secs, Before, Card, Driver, Duration, End, Frame, Hid, Link, Look, Out, Outcome, Pace,
    PartKind, Seek, Setup, Trouble, UserStep, Wire,
};
use crate::light::Rgb8;
use crate::shape::{Cell, CountFrom, Shape, MOST_ZONES};
use reports::Reports;

/// Any HID LampArray: what Windows calls Dynamic Lighting.
/// docs/architecture/light-brands/lamp_array.md.
pub struct LampArray;

pub struct Session {
    array: Array,
    lamps: Vec<Lamp>,
    /// What each lamp gets in the frame that is being packed.
    values: Vec<[u8; 4]>,
}

/// The shortest interval taken at its word, what a device that names none gets, and the longest.
const FASTEST: Duration = ms(16);
const USUAL: Duration = ms(33);
const SLOWEST: Duration = secs(1);
/// What the system needs for a report.
const PER_REPORT: Duration = ms(2);
/// The last lamp a range may end at. Microsoft's sample firmware counts lamps in one byte there and
/// never comes back from 255.
const FARTHEST_RANGE: usize = 254;
const NARROWEST: f32 = 0.005;

/// `LampArrayKind` of the HID usage tables, and the three that Windows has beyond them. A peripheral can be a mouse pad as
/// well as a webcam, a wearable a watch and furniture a desk: those say too little.
fn kind(number: u32) -> Option<PartKind> {
    match number {
        1 => Some(PartKind::Keyboard),
        2 => Some(PartKind::Mouse),
        3 => Some(PartKind::Gamepad),
        7 => Some(PartKind::Case),
        11 => Some(PartKind::Headset),
        12 => Some(PartKind::Microphone),
        13 => Some(PartKind::Speakers),
        _ => None,
    }
}

struct Array {
    reports: Reports,
    kind: Option<PartKind>,
    count: usize,
    /// Between two frames, and between taking the lamps and the first one.
    interval: Duration,
}

impl Array {
    fn read(link: &mut dyn Link) -> Outcome<Self> {
        // Whoever had the lamps last may have written a moment ago, and some devices do not answer then.
        link.pause(USUAL)?;
        let descriptor = link.descriptor()?;
        let reports = Reports::read(&descriptor).ok_or(Trouble::Unsupported)?;
        let array = &reports.array;
        let bytes = link.feature(array.id, array.len)?;
        let count = array.get(&bytes, reports::LAMP_COUNT);
        let count = count.ok_or(Trouble::Garbled("array"))? as usize;
        if !(1..=MOST_ZONES).contains(&count) {
            return Err(Trouble::Garbled("lamps"));
        }
        let interval = match array.get(&bytes, reports::MIN_INTERVAL) {
            None | Some(0) => USUAL,
            Some(micros) => Duration::from_micros(micros.into()).clamp(FASTEST, SLOWEST),
        };
        let kind = array.get(&bytes, reports::KIND).and_then(kind);
        Ok(Self {
            reports,
            kind,
            count,
            interval,
        })
    }

    /// The device goes on to the next lamp after each answer. Windows asks over the same counter, so an
    /// answer has to name its lamp.
    fn lamp(&self, link: &mut dyn Link, lamp: usize) -> Outcome<(Lamp, [f32; 2])> {
        let (request, response) = (&self.reports.request, &self.reports.response);
        for ask in [lamp == 0, true] {
            if ask {
                link.send(&request.with(reports::LAMP_ID, lamp as u32))?;
            }
            let bytes = link.feature(response.id, response.len)?;
            let read = |usage| response.get(&bytes, usage).unwrap_or(0);
            if response.get(&bytes, reports::LAMP_ID) == Some(lamp as u32) {
                let levels = reports::LEVELS.map(|usage| read(usage).min(255) as u8);
                let has_colours = read(reports::HAS_COLOURS) > 0;
                let place = [reports::X, reports::Y].map(|usage| read(usage) as f32 / 1e6);
                let lamp = Lamp {
                    levels,
                    has_colours,
                };
                return Ok((lamp, place));
            }
        }
        Err(Trouble::Garbled("lamp"))
    }

    /// From the device's own effect to what it is sent.
    fn claim(&self, link: &mut dyn Link) -> Outcome<()> {
        if let Some(control) = &self.reports.control {
            link.send(&control.with(reports::AUTONOMOUS, 0))?;
            link.pause(self.interval)?;
        }
        Ok(())
    }

    fn pack(&self, values: &[[u8; 4]], out: &mut Out) {
        let Reports {
            multi,
            slots,
            range,
            ..
        } = &self.reports;
        let last = values.len().saturating_sub(1);
        let is_one_colour = values.iter().all(|value| *value == values[0]);
        if let Some(range) = range.as_ref().filter(|_| last <= FARTHEST_RANGE) {
            if is_one_colour && last > 0 {
                let packet = out.packet();
                range.begin(packet);
                range.put(packet, reports::FLAGS, 1);
                range.put(packet, reports::LAST, last as u32);
                for (usage, value) in reports::CHANNELS.into_iter().zip(values[0]) {
                    range.put(packet, usage, value.into());
                }
                return;
            }
        }
        for first in (0..values.len()).step_by(slots.len()) {
            let is_last = first + slots.len() >= values.len();
            // The last report is filled up with lamps that already are in the one before: some devices
            // read a slot that is not used as lamp 0.
            let first = first.min(values.len().saturating_sub(slots.len()));
            let packet = out.packet();
            multi.begin(packet);
            let part = &values[first..values.len().min(first + slots.len())];
            multi.put(packet, reports::LAMP_COUNT, part.len() as u32);
            multi.put(packet, reports::FLAGS, is_last.into());
            for ((slot, value), lamp) in slots.iter().zip(part).zip(first..) {
                slot.lamp.put(packet, lamp as u32);
                for (channel, value) in slot.channels.iter().zip(value) {
                    channel.put(packet, (*value).into());
                }
            }
        }
    }
}

/// The highest value each channel of a lamp takes: red, green, blue, intensity. A device may ignore a
/// whole report for one that is higher.
#[derive(Clone, Copy)]
struct Lamp {
    levels: [u8; 4],
    /// Else it has one colour, and only its intensity can be set.
    has_colours: bool,
}

impl Lamp {
    fn values(&self, rgb: [u8; 3]) -> [u8; 4] {
        let step = |value: u8, most: u8| {
            let step = (u16::from(value) * u16::from(most) + 127) / 255;
            step as u8
        };
        let [r, g, b, intensity] = self.levels;
        let brightest = rgb.into_iter().fold(0, u8::max);
        if self.has_colours {
            let intensity = if brightest > 0 { intensity } else { 0 };
            [step(rgb[0], r), step(rgb[1], g), step(rgb[2], b), intensity]
        } else {
            [0, 0, 0, step(brightest, intensity)]
        }
    }
}

/// The device counts from its upper left corner, a cell from the middle and up. `None` when all lamps
/// are said to be in one place.
fn shape(places: &[[f32; 2]]) -> Option<Shape> {
    let ends = |axis: usize| {
        let along = places.iter().map(|place| place[axis]);
        let first = (f32::MAX, f32::MIN);
        along.fold(first, |(low, high), at| (low.min(at), high.max(at)))
    };
    let [(left, right), (top, bottom)] = [ends(0), ends(1)];
    let (width, height) = (right - left, bottom - top);
    if width <= 0.0 && height <= 0.0 {
        return None;
    }
    let count = places.len() as f32;
    let size = (width * height / count).sqrt();
    let size = size.max(width.max(height) / count).max(NARROWEST);
    let cells = places.iter().map(|[x, y]| Cell {
        x: x - (left + right) / 2.0,
        y: (top + bottom) / 2.0 - y,
        size,
    });
    Some(Shape::Surface {
        cells: cells.collect(),
    })
}

impl Driver for LampArray {
    const CARD: Card = Card {
        brand: "lamp_array",
        seek: Seek::Hid(&[Hid {
            vid: None,
            pid: None,
            usage: Some((0x59, 1)),
        }]),
        wire: Wire::Hid { feature: true },
        answers: true,
        apart: ms(0),
    };
    type Light = Rgb8;
    type Session = Session;

    /// All of it before the first write: some devices do not answer right after one.
    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<Session>> {
        if setup.system_lights_it {
            return Err(Trouble::NeedsUser(UserStep::SwitchOffDynamicLighting));
        }
        let array = Array::read(link)?;
        let lamps: Outcome<Vec<_>> = (0..array.count).map(|at| array.lamp(link, at)).collect();
        let (lamps, places): (Vec<_>, Vec<_>) = lamps?.into_iter().unzip();
        let (shape, count_from) = match shape(&places) {
            Some(surface) => (surface, CountFrom::Device),
            None => {
                let (zones, count_from) = setup.zones_or(array.count as u16);
                (Shape::Chain { zones }, count_from)
            }
        };
        let reports = array.count.div_ceil(array.reports.slots.len()) as u32;
        let gap = array.interval.max(reports * PER_REPORT);
        let kind = array.kind;
        let session = Session {
            array,
            lamps,
            values: Vec::new(),
        };
        Ok(Look {
            pace: Pace {
                gap,
                hard: true,
                closest: None,
                refresh: secs(1),
                check: Some(secs(2)),
                in_flight: None,
            },
            kind,
            ..Look::new(shape, count_from, session)
        })
    }

    fn enter(link: &mut dyn Link, _: Option<&Before>, session: &mut Session) -> Outcome<()> {
        session.array.claim(link)
    }

    fn frame(session: &mut Session, frame: &Frame<Rgb8>, out: &mut Out) {
        let Session {
            array,
            lamps,
            values,
        } = session;
        let light = frame.light.iter().map(|light| light.bytes());
        let light = light.chain(std::iter::repeat([0; 3]));
        values.clear();
        values.extend(lamps.iter().zip(light).map(|(lamp, rgb)| lamp.values(rgb)));
        array.pack(values, out);
    }

    /// Windows gives the lamps back to the device's own effect when it lets go of them. That is not told.
    fn check(session: &mut Session, out: &mut Out) {
        if let Some(control) = &session.array.reports.control {
            out.push(control.with(reports::AUTONOMOUS, 0));
        }
    }

    /// The device is asked only after a crash: a picture has just gone out, and quitting leaves little
    /// time.
    fn leave(
        link: &mut dyn Link,
        _: Option<&Before>,
        session: Option<&mut Session>,
        end: End,
    ) -> Outcome<()> {
        let asked;
        let array = match session {
            Some(session) => &session.array,
            None => {
                asked = Array::read(link)?;
                &asked
            }
        };
        if let (End::PutBack, Some(control)) = (end, &array.reports.control) {
            return link.send(&control.with(reports::AUTONOMOUS, 1));
        }
        array.claim(link)?;
        let mut black = Out::default();
        array.pack(&vec![[0; 4]; array.count], &mut black);
        black
            .packets()
            .iter()
            .try_for_each(|packet| link.send(packet))
    }
}
