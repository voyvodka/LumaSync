#[path = "lamp_array/microsoft.rs"]
mod microsoft;

use lights::driver::*;
use lights::drivers::lamp_array::LampArray;
use lights::life::{State, Want};
use lights::shape::{CountFrom, Shape};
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

/// Ten lamps are two reports of eight, so that no slot is empty.
#[test]
fn the_last_report_is_filled_with_lamps_of_the_one_before() {
    let (light, bytes) = picture(10, 0);
    let mut world = World::new(row(10, [255; 4]));
    let mut opened = open::<LampArray, _>(&mut world, &Setup::default()).unwrap();
    world.stream(&mut opened.lane, ms(100), |_| Some(light.clone()));
    assert_eq!((world.fake.shows(), world.fake.strange), (bytes.clone(), 0));
    let sent = first_frame::<LampArray, _>(row(10, [255; 4]), &Setup::default(), &bytes, 1.0);
    let heads: Vec<_> = sent.iter().map(|report| &report[1..5]).collect();
    assert_eq!(heads, [[8, 0, 0, 0], [8, 1, 2, 0]]);
}

#[test]
fn one_colour_is_one_report() {
    let red = vec![[255, 0, 0]; 100];
    let sent = first_frame::<LampArray, _>(row(100, [255; 4]), &Setup::default(), &red, 1.0);
    assert_eq!(sent, [[5, 1, 0, 0, 99, 0, 255, 0, 0, 255]]);
}

#[test]
fn no_range_ends_where_the_sample_firmware_hangs() {
    for lamps in [255, 256, 300] {
        let mut world = World::new(row(lamps, [255; 4]));
        let mut opened = open::<LampArray, _>(&mut world, &Setup::default()).unwrap();
        let white = vec![[1.0; 3]; lamps as usize];
        world.stream(&mut opened.lane, ms(200), |_| Some(white.clone()));
        close(&mut world, opened, End::Dark).unwrap();
        assert!(!world.fake.hung, "{lamps} lamps");
        assert_eq!(world.fake.shows(), vec![[0; 3]; lamps as usize]);
    }
}

/// The first lamp is the upper left one; the device counts down and right.
#[test]
fn lamps_are_where_the_device_says() {
    let look = LampArray::look(&mut World::new(shield()), &Setup::default()).unwrap();
    assert_eq!(look.count_from, CountFrom::Device);
    let Shape::Surface { cells } = look.shape else {
        panic!("{:?}", look.shape);
    };
    let near = |place: f32, expected: f32| (place - expected).abs() < 1e-5;
    assert!(near(cells[0].x, -0.0315) && near(cells[0].y, 0.018));
    assert!(near(cells[39].x, 0.0315) && near(cells[39].y, -0.018));
    assert!(near(cells[1].x - cells[0].x, 0.009), "to the right");
    assert!((0.007..0.010).contains(&cells[0].size), "{}", cells[0].size);
}

/// One with four levels a channel, one that is only ever white, and one that is on or off.
#[test]
fn a_lamp_gets_no_more_than_it_has() {
    let mut device = row(3, [255; 4]);
    device.lamps[0].1 = [4, 4, 4, 1];
    (device.lamps[1].1, device.lamps[1].2) = ([0, 0, 0, 100], false);
    device.lamps[2].1 = [255, 255, 255, 1];
    let mut world = World::new(device);
    let mut opened = open::<LampArray, _>(&mut world, &Setup::default()).unwrap();
    world.stream(&mut opened.lane, ms(100), |_| {
        Some(vec![[1.0, 0.0, 0.0]; 3])
    });
    let expected = [[4, 0, 0, 1], [0, 0, 0, 100], [255, 0, 0, 1]];
    assert_eq!(world.fake.shown, expected);
}

#[test]
fn a_device_that_windows_lights_is_left_to_it() {
    let setup = Setup {
        system_lights_it: true,
        ..Setup::default()
    };
    let mut host = Host::<LampArray, _>::new(shield(), &setup);
    host.wants(Want::Lit);
    host.run(secs(5), Some(&[[1.0; 3]; 40]));
    let step = Trouble::NeedsUser(UserStep::SwitchOffDynamicLighting);
    assert_eq!(host.life.state(), State::Blocked(step));
    assert!(host.world.sent.is_empty());
}

/// The switch cannot be seen on the device. The app watches it and says so: two writers would fight, and a
/// user who has followed the advice waits for the light.
#[test]
fn the_switch_of_windows_ends_the_light_and_brings_it_back() {
    let mut host = Host::<LampArray, _>::new(shield(), &Setup::default());
    let white = [[1.0; 3]; 40];
    host.wants(Want::Lit);
    host.run(secs(3), Some(&white));
    assert_eq!(host.life.state(), State::Lit);

    let step = Trouble::NeedsUser(UserStep::SwitchOffDynamicLighting);
    host.life.failed(step, host.world.now);
    host.world.sent.clear();
    host.run(secs(60), Some(&white));
    assert_eq!(host.life.state(), State::Blocked(step));
    assert!(host.world.sent.is_empty(), "Windows has it now");

    host.life.found(host.world.now);
    host.run(secs(3), Some(&white));
    assert_eq!(host.life.state(), State::Lit);
}

/// Windows lets go of a device by giving it back to itself.
#[test]
fn it_is_taken_again_when_it_is_given_back_to_itself() {
    let mut world = World::new(shield());
    let mut opened = open::<LampArray, _>(&mut world, &Setup::default()).unwrap();
    let red = |_| Some(vec![[1.0, 0.0, 0.0]; 40]);
    world.stream(&mut opened.lane, secs(5), red);
    world.fake.autonomous = true;
    world.stream(&mut opened.lane, secs(4), red);
    assert_eq!(world.fake.shows(), [[255, 0, 0]; 40]);
}

/// It does not answer right after it was sent a picture or told who is in control. A question it has to
/// answer: it was asked for.
struct Shy {
    device: Firmware,
    told: Option<Duration>,
    reads: usize,
}

impl Shy {
    fn new() -> Self {
        Self {
            device: shield(),
            told: None,
            reads: 0,
        }
    }
}

impl Fake for Shy {
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        if bytes[0] != self.device.ids[1] {
            self.told = Some(now);
        }
        self.device.hear(now, bytes)
    }
    fn feature(&mut self, now: Duration, id: u8, len: usize) -> Option<Vec<u8>> {
        self.reads += 1;
        if self.told.is_some_and(|told| now < told + ms(20)) {
            return None;
        }
        self.device.feature(now, id, len)
    }
    fn descriptor(&self) -> Vec<u8> {
        self.device.descriptor()
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        self.device.shows()
    }
    fn restart(&mut self) {
        self.device.restart();
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

#[test]
fn a_device_that_does_not_answer_after_a_picture_conforms() {
    conform::<LampArray, _>(Shy::new, &Setup::default());
}

/// At the end there is little time, and the session knows the device already. After a crash it is asked,
/// once it answers.
#[test]
fn a_device_that_is_lit_is_not_asked_again_at_the_end() {
    for (end, crashed) in [
        (End::PutBack, false),
        (End::Dark, false),
        (End::PutBack, true),
        (End::Dark, true),
    ] {
        let mut world = World::new(Shy::new());
        let setup = Setup::default();
        let mut look = LampArray::look(&mut world, &setup).unwrap();
        LampArray::enter(&mut world, None, &mut look.session).unwrap();
        let reads = world.fake.reads;
        let white = [[255; 3]; 40];
        for report in first_frame::<LampArray, _>(shield(), &setup, &white, 1.0) {
            world.send(&report).unwrap();
        }
        assert_eq!(world.fake.shows(), white);
        let session = (!crashed).then_some(&mut look.session);
        LampArray::leave(&mut world, None, session, end).unwrap();
        assert_eq!(world.fake.reads > reads, crashed);
        let expected = if end == End::Dark { [0; 3] } else { EFFECT };
        assert_eq!(world.fake.shows(), [expected; 40]);
    }
}

/// The device may ignore what comes sooner, and then shows nothing until the next frame.
#[test]
fn the_first_frame_is_not_too_early() {
    let mut world = World::new(shield());
    let mut opened = open::<LampArray, _>(&mut world, &Setup::default()).unwrap();
    let (light, bytes) = picture(40, 0);
    world.stream(&mut opened.lane, ms(1), |_| Some(light.clone()));
    assert_eq!(world.fake.shows(), bytes);
}

#[test]
fn it_gets_its_own_light_back() {
    let mut world = World::new(shield());
    let mut opened = open::<LampArray, _>(&mut world, &Setup::default()).unwrap();
    world.stream(&mut opened.lane, ms(100), |_| Some(vec![[1.0; 3]; 40]));
    close(&mut world, opened, End::PutBack).unwrap();
    assert_eq!(world.fake.shows(), [EFFECT; 40]);
}

/// Somebody else asks for lamps in between, over the counter all share.
struct Shared {
    device: Firmware,
    answers: usize,
}

impl Fake for Shared {
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        self.device.hear(now, bytes)
    }
    fn feature(&mut self, now: Duration, id: u8, len: usize) -> Option<Vec<u8>> {
        self.answers += 1;
        if self.answers.is_multiple_of(7) {
            self.device.cursor = 3;
        }
        self.device.feature(now, id, len)
    }
    fn descriptor(&self) -> Vec<u8> {
        self.device.descriptor()
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        self.device.shows()
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

#[test]
fn an_answer_about_another_lamp_is_asked_again() {
    let alone = LampArray::look(&mut World::new(shield()), &Setup::default()).unwrap();
    let shared = Shared {
        device: shield(),
        answers: 0,
    };
    let look = LampArray::look(&mut World::new(shared), &Setup::default()).unwrap();
    assert_eq!(look.shape, alone.shape);
}

#[test]
fn what_a_device_says_of_itself_is_kept_in_bounds() {
    let look = |device: Firmware| LampArray::look(&mut World::new(device), &Setup::default());
    let mut slow = shield();
    slow.interval = Duration::from_micros(u32::MAX.into());
    assert_eq!(look(slow).unwrap().pace.gap, secs(1));
    let mut silent = shield();
    silent.interval = ms(0);
    assert_eq!(look(silent).unwrap().pace.gap, ms(33));
    let mut empty = shield();
    empty.lamps.clear();
    assert_eq!(look(empty).err(), Some(Trouble::Garbled("lamps")));
}

/// A descriptor is the device's word: it may be cut, name fields without end, or nest without end.
#[test]
fn a_descriptor_that_makes_no_sense_is_refused() {
    let whole = microsoft::DESCRIPTOR;
    let endless = [
        &[0x05, 0x59, 0x09, 2, 0x77, 0xFF, 0xFF, 0xFF, 0xFF][..],
        &[0x97, 0xFF, 0xFF, 0xFF, 0xFF, 0xB1, 2],
    ]
    .concat();
    let long_item = vec![0xFE, 0xFF];
    // All that is needed, and then 65535 bytes more in the first report.
    let huge = [
        &whole[..],
        &[0x85, 1, 0x09, 8, 0x75, 8, 0x96, 0xFF, 0xFF, 0xB1, 3],
    ]
    .concat();
    let cases = [
        vec![],
        huge,
        whole[..200].to_vec(),
        endless,
        [0x09, 1, 0xA1, 1].repeat(4000),
        vec![0xA4; 9000],
        vec![0xB4],
        vec![0xC0],
        long_item,
    ];
    for (case, descriptor) in cases.into_iter().enumerate() {
        let mut device = shield();
        device.descriptor = descriptor;
        let mut world = World::new(device);
        let look = LampArray::look(&mut world, &Setup::default());
        assert_eq!(look.err(), Some(Trouble::Unsupported), "case {case}");
        assert!(world.sent.is_empty(), "nothing was sent");
    }
}

/// Some systems show all of a keyboard behind one door, its second array too.
#[test]
fn of_two_arrays_behind_one_door_the_first_is_driven() {
    let mut keyboard = shield();
    let second = shield().numbered([11, 12, 13, 14, 15, 16]).descriptor;
    keyboard.descriptor.extend(second);
    let mut world = World::new(keyboard);
    let mut opened = open::<LampArray, _>(&mut world, &Setup::default()).unwrap();
    let (light, bytes) = picture(40, 0);
    world.stream(&mut opened.lane, ms(100), |_| Some(light.clone()));
    assert_eq!((world.fake.shows(), world.fake.strange), (bytes, 0));
}
