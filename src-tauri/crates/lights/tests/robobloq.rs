use lights::driver::*;
use lights::drivers::robobloq::Robobloq;
use lights::lane::Picture;
use lights::life::{State, Want};
use lights::sim::*;

/// A strip that hangs above 180 reports a second, or when a frame names an LED it does not have.
struct Strip {
    shown: Vec<[u8; 3]>,
    reports: Vec<Duration>,
    /// A frame whose later reports are still to come.
    held: Vec<u8>,
    types_address: bool,
    firmware: [u8; 3],
    hung: bool,
}

impl Strip {
    fn new(count: usize) -> Self {
        Self {
            shown: vec![[9; 3]; count],
            reports: vec![],
            held: vec![],
            types_address: true,
            firmware: [1, 8, 2],
            hung: false,
        }
    }

    fn short(&mut self, message: &[u8]) -> Vec<Vec<u8>> {
        let message = &message[..usize::from(message[2])];
        is_summed(message);
        match message[4] {
            0x82 => {
                // The published reply, with this strip's count.
                let mut reply = vec![
                    0x52, 0x42, 0x19, message[3], 0x82, 0, 5, 1, 0x22, 1, 0, 0, 0xCD, 0xAB, 0xC5,
                    0x74, 0x25, 0xBC, 0xB7, 0xDC, 0xE5, 0, 0, 0,
                ];
                reply[11] = self.shown.len() as u8;
                reply[21..].copy_from_slice(&self.firmware);
                reply.push(sum(&reply));
                reply.resize(64, 0);
                return vec![reply];
            }
            0x86 => self.runs(&message[5..message.len() - 1]),
            0x93 => self.types_address = message[5] != 0,
            other => panic!("{other:#x} is not known to be safe"),
        }
        vec![]
    }

    fn frame(&mut self) {
        let whole = usize::from(u16::from_be_bytes([self.held[2], self.held[3]]));
        if self.held.len() < whole {
            return;
        }
        let message = &self.held[..whole];
        is_summed(message);
        assert!((1..=254).contains(&message[4]));
        assert_eq!(message[5], 0x80);
        assert!(self.firmware > [1, 0, 2], "it knows no such frame");
        let runs = message[6..whole - 1].to_vec();
        self.runs(&runs);
        self.held.clear();
    }

    fn runs(&mut self, runs: &[u8]) {
        let mut next = 1;
        for run in runs.chunks(5) {
            let (first, last) = (usize::from(run[0]), usize::from(run[4]));
            assert!(first == next && last >= first, "a gap or an overlap");
            next = last + 1;
            match self.shown.get_mut(first - 1..last) {
                Some(leds) => leds.fill([run[1], run[2], run[3]]),
                None => self.hung = true,
            }
        }
        assert_eq!(next, self.shown.len() + 1, "every LED is named");
    }
}

fn sum(bytes: &[u8]) -> u8 {
    bytes.iter().fold(0, |sum, byte| sum.wrapping_add(*byte))
}

fn is_summed(message: &[u8]) {
    let (last, rest) = message.split_last().unwrap();
    assert_eq!(*last, sum(rest));
}

impl Fake for Strip {
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        assert_eq!((bytes.len(), bytes[0]), (65, 0), "64 bytes behind a zero");
        self.reports.retain(|at| now < *at + secs(1));
        self.reports.push(now);
        self.hung |= self.reports.len() > 180;
        if self.hung {
            return vec![];
        }
        let report = &bytes[1..];
        if self.held.is_empty() && report.starts_with(b"RB") {
            return self.short(report);
        }
        assert!(!self.held.is_empty() || report.starts_with(b"SC"));
        self.held.extend(report);
        self.frame();
        vec![]
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        self.shown.clone()
    }
    fn fault(&self) -> Option<Trouble> {
        self.hung.then_some(Trouble::NeedsUser(UserStep::Replug))
    }
    fn restart(&mut self) {
        self.shown.fill([9; 3]);
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

#[test]
fn it_conforms() {
    conform::<Robobloq, _>(|| Strip::new(20), &Setup::default());
}

#[test]
fn a_frame_is_the_published_one() {
    let colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
    let look = Robobloq::look(&mut World::new(Strip::new(3)), &Setup::default()).unwrap();
    let mut lane = lights::lane::Lane::<Robobloq>::new(look, 0, ms(0));
    let light = colours.map(|rgb: [u8; 3]| rgb.map(|v| f32::from(v) / 255.0));
    lane.post(&Picture::drawn(&light), ms(0));
    // The example is message 6.
    let sixth = (0..6)
        .map(|frame| lane.step(secs(frame)).0.packets().to_vec())
        .last();
    let mut expected = vec![
        0, 0x53, 0x43, 0, 0x16, 6, 0x80, 1, 255, 0, 0, 1, 2, 0, 255, 0, 2, 3, 0, 0, 255, 3, 0x3B,
    ];
    expected.resize(65, 0);
    assert_eq!(sixth, Some(vec![expected]));
}

#[test]
fn it_no_longer_types_its_makers_address() {
    let mut world = World::new(Strip::new(20));
    open::<Robobloq, _>(&mut world, &Setup::default()).unwrap();
    assert!(!world.fake.types_address);
}

fn shown(count: usize, setup: &Setup, colours: &[[u8; 3]]) -> Strip {
    let mut world = World::new(Strip::new(count));
    let mut opened = open::<Robobloq, _>(&mut world, setup).unwrap();
    let light: Vec<[f32; 3]> = colours
        .iter()
        .map(|rgb| rgb.map(|v| f32::from(v) / 255.0))
        .collect();
    world.stream(&mut opened.lane, secs(2), |_| Some(light.clone()));
    assert!(!world.fake.hung);
    world.fake
}

/// 71 LEDs in slowly changing blue with two hard edges: the edges stay where they are.
#[test]
fn many_colours_become_24_and_edges_survive() {
    let colours: Vec<[u8; 3]> = (0..71)
        .map(|led| match led {
            10..40 => [255, 200, (led % 5) as u8],
            _ => [0, 0, 100 + led as u8 / 2],
        })
        .collect();
    let strip = shown(71, &Setup::default(), &colours);
    let mut runs = strip.shown.clone();
    runs.dedup();
    assert!(runs.len() <= 24, "{}", runs.len());
    for (led, (seen, sent)) in strip.shown.iter().zip(&colours).enumerate() {
        let apart = seen.iter().zip(sent).map(|(a, b)| a.abs_diff(*b)).max();
        assert!(apart <= Some(4), "LED {led}: {seen:?} for {sent:?}");
    }
}

#[test]
fn a_shorter_layout_leaves_the_rest_dark() {
    let setup = Setup {
        zones: Some(12),
        ..Setup::default()
    };
    let strip = shown(20, &setup, &[[255; 3]; 12]);
    assert_eq!(strip.shown[..12], [[255; 3]; 12]);
    assert_eq!(strip.shown[12..], [[0; 3]; 8]);
}

#[test]
fn a_moving_picture_stays_far_below_what_hangs_it() {
    let mut world = World::new(Strip::new(71));
    let mut opened = open::<Robobloq, _>(&mut world, &Setup::default()).unwrap();
    let from = world.now;
    world.sent.clear();
    world.stream(&mut opened.lane, secs(10), |now| {
        Some(picture(71, now.as_millis() as usize / 8).0)
    });
    let reports = world.sent.len() as f64 / (world.now - from).as_secs_f64();
    assert!((50.0..=61.0).contains(&reports), "{reports} a second");
}

#[test]
fn one_that_hangs_waits_for_its_plug() {
    let picture = [[1.0; 3]; 20];
    let mut host = Host::<Robobloq, _>::new(Strip::new(20), &Setup::default());
    host.wants(Want::Lit);
    host.run(secs(2), Some(&picture));
    host.world.fake.hung = true;
    host.run(secs(2), Some(&picture));
    let replug = Trouble::NeedsUser(UserStep::Replug);
    assert_eq!(host.life.state(), State::Blocked(replug));

    let now = host.world.now;
    host.world.fake = Strip::new(20);
    host.life.found(now);
    host.run(secs(2), Some(&picture));
    assert_eq!(host.life.state(), State::Lit);
}

/// Up to 1.0.2 it knows no `SC` frame, and one of its messages holds 11 runs.
#[test]
fn an_old_firmware_gets_messages_it_knows() {
    let old = |count| Strip {
        firmware: [1, 0, 2],
        ..Strip::new(count)
    };
    conform::<Robobloq, _>(|| old(10), &Setup::default());

    let mut world = World::new(old(71));
    let mut opened = open::<Robobloq, _>(&mut world, &Setup::default()).unwrap();
    world.stream(&mut opened.lane, secs(1), |_| Some(picture(71, 0).0));
    let mut runs = world.fake.shown.clone();
    runs.dedup();
    assert!((2..=11).contains(&runs.len()), "{}", runs.len());
}
