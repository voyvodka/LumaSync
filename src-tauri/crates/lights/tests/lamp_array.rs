#[path = "lamp_array/microsoft.rs"]
mod microsoft;

use lights::driver::*;
use lights::drivers::lamp_array::LampArray;
use lights::sim::*;

/// Its own light when nobody is in control.
const EFFECT: [u8; 3] = [0, 0, 9];

/// A report the device does not have.
const NONE: u8 = 0;

/// What a device tells of a lamp: where it is in micrometres, its levels, whether it has colours.
type Lamp = ([u32; 2], [u8; 4], bool);

/// The firmware of Microsoft's sample, with the numbers and the slots of each device, and with the
/// rules of the usage tables that the sample leaves to its user.
struct Firmware {
    descriptor: Vec<u8>,
    /// Array, request, response, several lamps, range, control; the last two can be [`NONE`].
    ids: [u8; 6],
    slots: usize,
    lamps: Vec<Lamp>,
    interval: Duration,
    /// The lamp the next answer is about.
    cursor: usize,
    autonomous: bool,
    /// When it was taken, or shown the last whole picture.
    since: Duration,
    written: Vec<[u8; 4]>,
    shown: Vec<[u8; 4]>,
    /// A range that ends at 255 or later is an endless loop.
    hung: bool,
    /// Reports it does not have, which have no effect.
    strange: usize,
}

/// Forty lamps in five rows of eight, 9 mm apart. Its intensity is on or off.
fn shield() -> Firmware {
    let place = |lamp: u32| [3000 + 9000 * (lamp % 8), 8000 + 9000 * (lamp / 8)];
    let lamps = (0..40).map(|lamp| (place(lamp), [255, 255, 255, 1], true));
    Firmware::new(lamps.collect())
}

/// Lamps in one row, a centimetre apart.
fn row(count: u32, levels: [u8; 4]) -> Firmware {
    let lamps = (0..count).map(|lamp| ([10_000 * lamp, 0], levels, true));
    Firmware::new(lamps.collect())
}

impl Firmware {
    fn new(lamps: Vec<Lamp>) -> Self {
        let dark = vec![[0; 4]; lamps.len()];
        Self {
            descriptor: microsoft::DESCRIPTOR.to_vec(),
            ids: [1, 2, 3, 4, 5, 6],
            slots: 8,
            lamps,
            interval: ms(33),
            cursor: 0,
            autonomous: true,
            since: ms(0),
            written: dark.clone(),
            shown: dark,
            hung: false,
            strange: 0,
        }
    }

    /// The same device with other report numbers.
    fn numbered(mut self, ids: [u8; 6]) -> Self {
        let mut at = 0;
        while let Some(prefix) = self.descriptor.get(at) {
            let size = [0, 1, 2, 4][usize::from(prefix & 3)];
            if prefix & 0xFC == 0x84 {
                let old = usize::from(self.descriptor[at + 1]);
                self.descriptor[at + 1] = ids[old - 1];
            }
            at += 1 + size;
        }
        self.ids = ids;
        self
    }

    /// Four lamps a report, no ranges and no light of its own, behind a mouse that has a feature report
    /// of its own.
    fn bare(mut self) -> Self {
        let mouse = [
            0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x85, 9, 0x05, 0x01, 0x09, 0x30, 0x75, 8, 0x95, 3,
            0x81, 2, 0x09, 0x48, 0x95, 1, 0xB1, 2, 0xC0,
        ];
        let field = |usages: &[u8], bits: u8, count: u8| {
            let usages = usages.iter().flat_map(|usage| [0x09, *usage]);
            let shape = [0x75, bits, 0x95, count, 0xB1, 2];
            usages.chain(shape).collect::<Vec<u8>>()
        };
        let report = |id: u8, usage: u8, fields: &[Vec<u8>]| {
            [
                &[0x85, id, 0x09, usage, 0xA1, 2],
                &fields.concat()[..],
                &[0xC0],
            ]
            .concat()
        };
        self.descriptor = [
            &mouse[..],
            // The page and the usage in one item, as some systems write it.
            &[0x0B, 1, 0, 0x59, 0, 0xA1, 1, 0x05, 0x59],
            &report(
                1,
                0x02,
                &[field(&[3], 16, 1), field(&[4, 5, 6, 7, 8], 32, 5)],
            ),
            &report(2, 0x20, &[field(&[0x21], 16, 1)]),
            &report(
                3,
                0x22,
                &[
                    field(&[0x21], 16, 1),
                    field(&[0x23, 0x24, 0x25, 0x27, 0x26], 32, 5),
                    field(&[0x28, 0x29, 0x2A, 0x2B, 0x2C, 0x2D], 8, 6),
                ],
            ),
            &report(
                4,
                0x50,
                &[
                    field(&[3], 8, 1),
                    field(&[0x55], 8, 1),
                    field(&[0x21], 16, 4),
                    field(&[0x51, 0x52, 0x53, 0x54].repeat(4), 8, 16),
                ],
            ),
            &[0xC0],
        ]
        .concat();
        (self.ids, self.slots, self.autonomous) = ([1, 2, 3, 4, NONE, NONE], 4, false);
        self
    }

    /// Nothing is taken above what a lamp has.
    fn set(&mut self, now: Duration, set: &[(usize, [u8; 4])], complete: bool) {
        let fits = set.iter().all(|(lamp, value)| {
            let levels = self.lamps.get(*lamp).map(|lamp| lamp.1);
            levels.is_some_and(|levels| value.iter().zip(levels).all(|(v, most)| *v <= most))
        });
        if !fits || self.autonomous {
            return;
        }
        for (lamp, value) in set {
            self.written[*lamp] = *value;
        }
        if complete && now >= self.since + self.interval {
            self.since = now;
            self.shown.clone_from(&self.written);
        }
    }
}

impl Fake for Firmware {
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        if self.hung {
            return vec![];
        }
        let word = |at: usize| usize::from(u16::from_le_bytes([bytes[at], bytes[at + 1]]));
        let colour = |at: usize| [bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]];
        let [_, request, _, multi, range, control] = self.ids;
        match (bytes[0], bytes.len()) {
            (id, 3) if id == request => {
                let lamp = word(1);
                self.cursor = if lamp < self.lamps.len() { lamp } else { 0 };
            }
            (id, len) if id == multi && len == 3 + 6 * self.slots => {
                let set: Vec<_> = (0..self.slots.min(bytes[1].into()))
                    .map(|n| (word(3 + 2 * n), colour(3 + 2 * self.slots + 4 * n)))
                    .collect();
                self.set(now, &set, bytes[2] == 1);
            }
            (id, 10) if id == range => {
                let (first, last) = (word(2), word(4));
                self.hung = last > 254;
                let set: Vec<_> = (first..=last).map(|lamp| (lamp, colour(6))).collect();
                self.set(now, &set, bytes[1] == 1);
            }
            (id, 2) if id == control => {
                if self.autonomous && bytes[1] == 0 {
                    self.since = now;
                }
                self.autonomous = bytes[1] > 0;
            }
            _ => self.strange += 1,
        }
        vec![]
    }
    fn feature(&mut self, _: Duration, id: u8, _: usize) -> Option<Vec<u8>> {
        let mut answer = vec![id];
        if id == self.ids[0] {
            answer.extend((self.lamps.len() as u16).to_le_bytes());
            let micros = self.interval.as_micros() as u32;
            for value in [70_000, 55_000, 1000, 4, micros] {
                answer.extend(value.to_le_bytes());
            }
        } else if id == self.ids[2] {
            let ([x, y], levels, has_colours) = self.lamps[self.cursor];
            answer.extend((self.cursor as u16).to_le_bytes());
            for value in [x, y, 0, 4000, 2] {
                answer.extend(value.to_le_bytes());
            }
            answer.extend(levels);
            answer.extend([has_colours.into(), 0]);
            self.cursor = (self.cursor + 1) % self.lamps.len();
        } else {
            return None;
        }
        Some(answer)
    }
    fn descriptor(&self) -> Vec<u8> {
        self.descriptor.clone()
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        if self.autonomous {
            return vec![EFFECT; self.lamps.len()];
        }
        let lit = |[r, g, b, i]: &[u8; 4]| if *i > 0 { [*r, *g, *b] } else { [0; 3] };
        self.shown.iter().map(lit).collect()
    }
    fn restart(&mut self) {
        self.autonomous = self.ids[5] != NONE;
        self.shown.fill([0; 4]);
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

#[test]
fn it_conforms() {
    let setup = Setup::default();
    conform::<LampArray, _>(shield, &setup);
    // An ASUS laptop counts from here.
    let laptop = || row(100, [255; 4]).numbered([0x41, 0x42, 0x43, 0x44, 0x45, 0x46]);
    conform::<LampArray, _>(laptop, &setup);
    // A strip that does not say where its lamps are.
    let nowhere = || {
        let mut strip = row(10, [255; 4]).bare();
        strip.lamps.iter_mut().for_each(|lamp| lamp.0 = [0; 2]);
        strip
    };
    conform::<LampArray, _>(nowhere, &setup);
}

/// Computed from the layout of the usage tables for two lamps, eight slots and report 4.
#[test]
fn a_frame_is_the_documented_layout() {
    let colours = [[255, 0, 0], [0, 0, 255]];
    let sent = first_frame::<LampArray, _>(row(2, [255; 4]), &Setup::default(), &colours, 1.0);
    let mut expected = vec![4, 2, 1, 0, 0, 1, 0];
    expected.resize(19, 0);
    expected.extend([255, 0, 0, 255, 0, 0, 255, 255]);
    expected.resize(51, 0);
    assert_eq!(sent, [expected]);
}
