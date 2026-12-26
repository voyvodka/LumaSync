use lights::driver::*;
use lights::drivers::artnet::ArtNet;
use lights::rounding::NEUTRAL;
use lights::sim::*;

/// 0x123: net 1, sub-net 2, universe 3.
const FIRST: u16 = 0x123;

/// Keeps 200 pixels by universe and repeats them for good. A packet that comes out of order is dropped.
struct Node {
    /// Bytes of a pixel. The fourth is a white LED, which adds to the three.
    channels: usize,
    /// It answers no poll, as many a controller.
    mute: bool,
    /// What it says it can take.
    rate: u16,
    polls: usize,
    /// More answers to a poll: for each four outputs there is one.
    also: Vec<Vec<u8>>,
    /// How far behind the newest a packet is dropped.
    late: i8,
    numbers: Vec<(u16, u8)>,
    shown: Vec<[u8; 3]>,
}

impl Node {
    fn new() -> Self {
        Self {
            channels: 3,
            mute: false,
            rate: 0,
            polls: 0,
            also: vec![],
            late: -19,
            numbers: vec![],
            shown: vec![[0; 3]; 200],
        }
    }
    fn mute() -> Self {
        Self {
            mute: true,
            ..Self::new()
        }
    }
}

/// ArtPollReply, field by field from the table of the standard.
fn reply(rate: u16) -> Vec<u8> {
    let mut reply = vec![0; 239];
    let mut put = |at: usize, bytes: &[u8]| reply[at..at + bytes.len()].copy_from_slice(bytes);
    put(0, b"Art-Net\0\x00\x21");
    put(10, &[10, 0, 0, 7, 0x36, 0x19]);
    put(18, &[1, 2]);
    put(26, b"Desk");
    put(44, b"Pixel controller, desk");
    put(108, b"#0001 [0001] OK");
    put(172, &[0, 1, 0x80]);
    put(182, &[0x80]);
    put(190, &[3]);
    put(201, &[0xA0, 0xB1, 0xC2, 0xD3, 0xE4, 0xF5]);
    put(211, &[1]);
    put(226, &rate.to_be_bytes());
    reply
}

impl Fake for Node {
    fn sight(&self) -> Vec<u8> {
        if self.mute {
            vec![]
        } else {
            reply(self.rate)
        }
    }
    fn hear(&mut self, _: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        assert_eq!(bytes[..8], *b"Art-Net\0");
        assert_eq!(bytes[10..12], [0, 14]);
        if bytes[8..10] == [0, 0x20] {
            assert_eq!(bytes.len(), 22);
            self.polls += 1;
            return if self.mute {
                vec![]
            } else {
                [vec![reply(self.rate)], self.also.clone()].concat()
            };
        }
        assert_eq!(bytes[8..10], [0, 0x50]);
        let length = usize::from(u16::from_be_bytes([bytes[16], bytes[17]]));
        assert!(length.is_multiple_of(2) && (2..=512).contains(&length));
        assert_eq!(bytes.len(), 18 + length);
        let (number, universe) = (bytes[12], u16::from_le_bytes([bytes[14], bytes[15]]));
        assert!(number > 0, "0 switches the count off");
        let last = self.numbers.iter().find(|(of, _)| *of == universe);
        if last
            .is_some_and(|(_, last)| (self.late..=0).contains(&(number.wrapping_sub(*last) as i8)))
        {
            return vec![];
        }
        self.numbers.retain(|(of, _)| *of != universe);
        self.numbers.push((universe, number));
        let first = usize::from(universe - FIRST) * (512 / self.channels);
        for (at, pixel) in bytes[18..].chunks_exact(self.channels).enumerate() {
            let white = pixel.get(3).copied().unwrap_or(0);
            if let Some(led) = self.shown.get_mut(first + at) {
                *led = [pixel[0], pixel[1], pixel[2]].map(|v| v + white);
            }
        }
        vec![]
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        self.shown.clone()
    }
    fn restart(&mut self) {
        self.numbers.clear();
        self.shown.fill([0; 3]);
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

fn setup(zones: u16) -> Setup {
    Setup {
        zones: Some(zones),
        universe: Some(FIRST),
        ..Setup::default()
    }
}

fn with_white() -> Setup {
    Setup {
        white: Some(NEUTRAL),
        ..setup(200)
    }
}

fn four_channels() -> Node {
    Node {
        channels: 4,
        ..Node::new()
    }
}

#[test]
fn it_conforms() {
    conform::<ArtNet, _>(Node::new, &setup(200));
    conform::<ArtNet, _>(Node::mute, &setup(200));
    conform::<ArtNet, _>(four_channels, &with_white());
}

/// The header with net 1, sub-net 2 and universe 3, and the three odd bytes made four, are examples in
/// the tests of hypercolor's `hypercolor-pixel-protocols` (Apache-2.0, f0989eb). Both follow from the
/// standard's table: the opcode and the universe low byte first, version and length high byte first.
#[test]
fn a_universe_is_the_packet_of_the_standard() {
    let sent = first_frame::<ArtNet, _>(Node::new(), &setup(1), &[[0xAA, 0xBB, 0xCC]], 1.0);
    let header = [
        b'A', b'r', b't', b'-', b'N', b'e', b't', 0, 0x00, 0x50, 0, 14, 1, 0, 0x23, 0x01, 0, 4,
    ];
    assert_eq!(sent, [[&header[..], &[0xAA, 0xBB, 0xCC, 0]].concat()]);
}
