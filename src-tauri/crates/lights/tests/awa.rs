use lights::driver::*;
use lights::drivers::awa::Awa;
use lights::kit::Serial;
use lights::sim::*;

const HELLO: [u8; 14] = [
    0x41, 0x77, 0x41, 0x2A, 0xA2, 0x15, 0x68, 0x79, 0x70, 0x65, 0x72, 0x68, 0x64, 0x72,
];

/// A board with the firmware: it looks for a head, reads as many colours as that says, and shows them
/// only when all three sums are right. It keeps the last picture for ever.
struct Board {
    shown: Vec<[u8; 3]>,
    /// Every how many frames the cable bends a byte, and how many frames have come.
    bends: Option<usize>,
    frames: usize,
    refused: usize,
    mute: bool,
}

impl Board {
    fn new(count: usize) -> Self {
        Self {
            shown: vec![[9; 3]; count],
            bends: None,
            frames: 0,
            refused: 0,
            mute: false,
        }
    }

    fn frame(&mut self, bytes: &[u8]) -> Option<Vec<[u8; 3]>> {
        let (head, rest) = bytes.split_at_checked(6)?;
        let count = usize::from(u16::from_be_bytes([head[3], head[4]])) + 1;
        if &head[..3] != b"Awa" || head[5] != head[3] ^ head[4] ^ 0x55 || count > 4096 {
            return None;
        }
        let (colours, sums) = rest.split_at_checked(3 * count)?;
        let mut expected = [0u16; 3];
        for (place, byte) in colours.iter().enumerate() {
            expected[0] = (expected[0] + u16::from(*byte)) % 255;
            expected[1] = (expected[1] + expected[0]) % 255;
            expected[2] = (expected[2] + u16::from(*byte ^ (place % 256) as u8)) % 255;
        }
        if expected[2] == 0x41 {
            expected[2] = 0xAA;
        }
        let right = sums.iter().map(|sum| u16::from(*sum)).eq(expected);
        right.then(|| colours.chunks(3).map(|c| [c[0], c[1], c[2]]).collect())
    }
}

impl Fake for Board {
    fn sight(&self) -> Vec<u8> {
        b"RGBW => Gain: 255/255\r\n\r\nWelcome!\r\nAwa driver 11.\r\n".to_vec()
    }
    fn hear(&mut self, _: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        if bytes == HELLO {
            return if self.mute {
                vec![]
            } else {
                vec![self.sight()]
            };
        }
        let mut bytes = bytes.to_vec();
        self.frames += 1;
        if self
            .bends
            .is_some_and(|every| self.frames.is_multiple_of(every))
        {
            let at = self.frames * 7 % bytes.len();
            bytes[at] ^= 0x10;
        }
        match self.frame(&bytes) {
            Some(shown) => self.shown = shown,
            None => self.refused += 1,
        }
        vec![]
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        self.shown.clone()
    }
    fn restart(&mut self) {
        *self = Self::new(self.shown.len());
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

fn setup(count: u16) -> Setup {
    Setup {
        zones: Some(count),
        ..Setup::default()
    }
}

fn first(count: u16, setup: &Setup, colours: &[[u8; 3]]) -> Vec<u8> {
    first_frame::<Serial<Awa>, _>(Board::new(count.into()), setup, colours, 1.0).remove(0)
}

#[test]
fn it_conforms() {
    conform::<Serial<Awa>, _>(|| Board::new(5), &setup(5));
}

/// From the tests of Backbloom and Hypercolor.
#[test]
fn frames_are_the_published_ones() {
    let two = first(2, &setup(2), &[[1, 2, 3], [4, 5, 6]]);
    let head = [0x41, 0x77, 0x61, 0, 1, 0x54];
    assert_eq!(two[..6], head);
    assert_eq!(two[6..], [1, 2, 3, 4, 5, 6, 21, 56, 16]);

    let one = first(1, &setup(1), &[[0x10, 0x20, 0x30]]);
    assert_eq!(one[..6], [0x41, 0x77, 0x61, 0, 0, 0x55]);
    assert_eq!(one[6..], [0x10, 0x20, 0x30, 0x60, 0xA0, 0x63]);

    let grb = Setup {
        order: Some([1, 0, 2]),
        ..setup(2)
    };
    let two = first(2, &grb, &[[0x0A, 0x0D, 0x11], [0x13, 0x41, 0xFF]]);
    let expected = [0x0D, 0x0A, 0x11, 0x41, 0x13, 0xFF, 0x7C, 0xAE, 0x7F];
    assert_eq!(two[6..], expected);
}
