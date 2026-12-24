use std::collections::VecDeque;

use lights::driver::*;
use lights::drivers::robobloq_serial::RobobloqSerial;
use lights::sim::*;

/// What one with 63 LEDs answered to question 2.
const SEEN: [u8; 25] = [
    0x52, 0x42, 0x0D, 0x02, 0x82, 0, 6, 3, 0x1B, 1, 0, 0x3F, 0xCD, 0xAB, 0xD5, 0x0A, 0x65, 0xBC, 7,
    0x73, 0xF5, 1, 1, 2, 0,
];

/// A strip that hangs when a frame names an LED it does not have.
struct Strip {
    shown: Vec<[u8; 3]>,
    /// Added to the count of each further answer.
    drifts: u8,
    asked: u8,
    firmware: [u8; 3],
    longest: usize,
    hung: bool,
}

impl Strip {
    fn new(count: usize) -> Self {
        Self {
            shown: vec![[9; 3]; count],
            drifts: 0,
            asked: 0,
            firmware: [1, 1, 2],
            longest: 0,
            hung: false,
        }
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

impl Fake for Strip {
    fn hear(&mut self, _: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        let (sum, rest) = bytes.split_last().unwrap();
        assert_eq!(*sum, rest.iter().fold(0, |sum: u8, b| sum.wrapping_add(*b)));
        if self.hung {
            return vec![];
        }
        match rest {
            [0x52, 0x42, 6, number, 0x82] => {
                let mut answer = SEEN.to_vec();
                answer[3] = *number;
                answer[11] = self.shown.len() as u8 + self.asked * self.drifts;
                answer[21..24].copy_from_slice(&self.firmware);
                self.asked += 1;
                // Something it said before is still on the cable.
                return vec![[&[0x52, 0x42, 7, 1, 0x85, 1, 0][..], &answer].concat()];
            }
            [0x53, 0x43, high, low, number, 0x80, runs @ ..] => {
                let whole = usize::from(u16::from_be_bytes([*high, *low]));
                assert_eq!(whole, bytes.len());
                assert!((1..=254).contains(number) && self.firmware > [1, 0, 2]);
                self.runs(runs);
            }
            [0x52, 0x42, whole, _, 0x86, runs @ ..] => {
                assert_eq!(usize::from(*whole), bytes.len());
                self.runs(runs);
            }
            other => panic!("{other:x?} is not known to be safe"),
        }
        self.longest = self.longest.max(bytes.len());
        vec![]
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        self.shown.clone()
    }
    fn restart(&mut self) {
        self.shown.fill([9; 3]);
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

fn look(strip: Strip) -> Outcome<Look<<RobobloqSerial as Driver>::Session>> {
    let mut world = World::new(strip);
    world.script(|link| RobobloqSerial::look(link, &Setup::default()))
}

#[test]
fn it_conforms() {
    conform::<RobobloqSerial, _>(|| Strip::new(20), &Setup::default());
    let old = || Strip {
        firmware: [1, 0, 2],
        ..Strip::new(10)
    };
    conform::<RobobloqSerial, _>(old, &Setup::default());
}

/// The answer that was seen: its length byte is wrong and its last byte is no sum.
#[test]
fn the_seen_answer_is_read() {
    let look = look(Strip::new(63)).unwrap();
    assert_eq!(look.shape.zones(), 63);
    let met = look.met.unwrap();
    assert_eq!(met.identity.as_deref(), Some("cdabd50a65bc0773"));
}

#[test]
fn the_question_and_a_frame_are_the_published_ones() {
    struct Heard(Strip, Vec<Vec<u8>>);
    impl Fake for Heard {
        fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
            self.1.push(bytes.to_vec());
            self.0.hear(now, bytes)
        }
        fn shows(&self) -> Vec<[u8; 3]> {
            self.0.shows()
        }
        fn tells_a_person(&self, _: u8) -> bool {
            false
        }
    }
    let mut world = World::new(Heard(Strip::new(3), vec![]));
    let mut opened = open::<RobobloqSerial, _>(&mut world, &Setup::default()).unwrap();
    // The simulator's first number is 1, and the published question has 2.
    assert_eq!(world.fake.1[0], [0x52, 0x42, 6, 2, 0x82, 0x1E]);
    world.fake.1.clear();
    let light = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    world.stream(&mut opened.lane, secs(5), |_| Some(light.to_vec()));
    // The published frame is message 6.
    let sixth = [
        0x53, 0x43, 0, 0x16, 6, 0x80, 1, 255, 0, 0, 1, 2, 0, 255, 0, 2, 3, 0, 0, 255, 3, 0x3B,
    ];
    assert!(world.fake.1.contains(&sixth.to_vec()));
}

/// Naming an LED too many can hang it, and nothing in an answer shows that it was damaged.
#[test]
fn a_count_that_is_said_once_is_not_believed() {
    let drifting = Strip {
        drifts: 1,
        ..Strip::new(63)
    };
    assert_eq!(look(drifting).err(), Some(Trouble::Garbled("info")));
    assert_eq!(look(Strip::new(0)).err(), Some(Trouble::Garbled("count")));
}

#[test]
fn a_layout_longer_than_the_strip_does_not_hang_it() {
    let setup = Setup {
        zones: Some(150),
        ..Setup::default()
    };
    let mut world = World::new(Strip::new(71));
    let mut opened = open::<RobobloqSerial, _>(&mut world, &setup).unwrap();
    world.stream(&mut opened.lane, secs(2), |now| {
        Some(picture(150, now.as_millis() as usize / 8).0)
    });
    assert!(!world.fake.hung);
    assert_eq!(world.fake.longest, 127, "two reports of the other model");
}

/// Closing the port drops what it has not read yet, a last black picture too.
#[test]
fn an_off_waits_until_the_black_picture_is_read() {
    struct Behind {
        strip: Strip,
        /// What it needs for one message.
        takes: Duration,
        queue: VecDeque<(Duration, Vec<u8>)>,
    }
    impl Behind {
        fn read(&mut self, now: Duration) -> Vec<Vec<u8>> {
            let mut answers = vec![];
            while self.queue.front().is_some_and(|(at, _)| *at <= now) {
                let (at, bytes) = self.queue.pop_front().unwrap();
                answers.extend(self.strip.hear(at, &bytes));
            }
            answers
        }
    }
    impl Fake for Behind {
        fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
            let free_at = self.queue.back().map_or(now, |(at, _)| *at);
            let read_at = free_at + self.takes;
            self.queue.push_back((read_at, bytes.to_vec()));
            self.read(now)
        }
        fn shows(&self) -> Vec<[u8; 3]> {
            self.strip.shows()
        }
        fn tells_a_person(&self, _: u8) -> bool {
            false
        }
    }
    let mut world = World::new(Behind {
        strip: Strip::new(20),
        takes: ms(0),
        queue: VecDeque::new(),
    });
    let mut opened = open::<RobobloqSerial, _>(&mut world, &Setup::default()).unwrap();
    world.fake.takes = ms(64);
    world.stream(&mut opened.lane, secs(1), |now| {
        Some(picture(20, now.as_millis() as usize / 33).0)
    });
    assert_eq!(close(&mut world, opened, End::Dark), Ok(()));
    let now = world.now;
    world.fake.read(now);
    assert_eq!(world.fake.shows(), vec![[0; 3]; 20]);
}

/// The KVM adapter with the same id would type what it is sent.
#[test]
fn a_port_is_asked_for_its_name() {
    let Seek::Serial([only]) = RobobloqSerial::CARD.seek else {
        panic!("one id");
    };
    assert_eq!(only.product, Some("WSB Serial"));
    assert!(only.dtr);
}
