use lights::driver::*;
use lights::drivers::robobloq::Robobloq;
use lights::lane::Picture;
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
