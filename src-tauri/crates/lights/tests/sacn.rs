use lights::driver::*;
use lights::drivers::sacn::Sacn;
use lights::rounding::NEUTRAL;
use lights::sim::*;

const FIRST: u16 = 7;

/// Keeps 200 pixels by universe, their counts, and whether the source has said goodbye. A packet up to
/// 19 behind the newest is dropped, as the standard says, until the source has ended or been away for
/// 2.5 s.
struct Node {
    /// Bytes of a pixel. The fourth is a white LED, which adds to the three.
    channels: usize,
    /// It does not know the bit that ends a stream, as ESPHome unless told to and WLED.
    deaf_to_the_end: bool,
    /// How far behind the newest a packet is dropped.
    late: i8,
    ended: u8,
    numbers: Vec<(u16, u8)>,
    last: Vec<(u16, u8, Duration)>,
    shown: Vec<[u8; 3]>,
}

impl Node {
    fn new() -> Self {
        Self {
            channels: 3,
            deaf_to_the_end: false,
            late: -19,
            ended: 0,
            numbers: vec![],
            last: vec![],
            shown: vec![[0; 3]; 200],
        }
    }
}

impl Fake for Node {
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        let (universe, number) = (u16::from_be_bytes([bytes[113], bytes[114]]), bytes[111]);
        self.last.retain(|(_, _, at)| now < *at + ms(2500));
        let mut last = self.last.iter().filter(|(of, ..)| *of == universe);
        if last.any(|(_, last, _)| (self.late..=0).contains(&(number.wrapping_sub(*last) as i8))) {
            return vec![];
        }
        self.last.retain(|(of, ..)| *of != universe);
        self.numbers.push((universe, number));
        if bytes[112] & 0x40 > 0 {
            self.ended = self.ended.wrapping_add(1);
            if !self.deaf_to_the_end {
                return vec![];
            }
        }
        self.last.push((universe, number, now));
        assert!(bytes.len() <= 126 + 512);
        let first = usize::from(universe - FIRST) * (512 / self.channels);
        for (at, pixel) in bytes[126..].chunks_exact(self.channels).enumerate() {
            let white = pixel.get(3).copied().unwrap_or(0);
            self.shown[first + at] = [pixel[0], pixel[1], pixel[2]].map(|v| v + white);
        }
        vec![]
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        self.shown.clone()
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

fn setup(zones: u16, universe: Option<u16>) -> Setup {
    Setup {
        zones: Some(zones),
        universe,
        me: std::array::from_fn(|at| at as u8),
        ..Setup::default()
    }
}

fn with_white() -> Setup {
    Setup {
        white: Some(NEUTRAL),
        ..setup(200, Some(FIRST))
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
    conform::<Sacn, _>(Node::new, &setup(200, Some(FIRST)));
    conform::<Sacn, _>(four_channels, &with_white());
    // It does not know the bit that ends a stream, and remembers the last session's count.
    let deaf = || Node {
        deaf_to_the_end: true,
        ..Node::new()
    };
    conform::<Sacn, _>(deaf, &setup(200, Some(FIRST)));
}

/// Worked out by hand from the standard's table.
#[test]
fn a_universe_is_the_packet_of_the_standard() {
    let colours = [[255, 0, 0], [0, 255, 0]];
    let sent = first_frame::<Sacn, _>(Node::new(), &setup(2, None), &colours, 1.0);
    let packet = &sent[0];
    assert_eq!(packet.len(), 132);
    assert_eq!(packet[..16], *b"\x00\x10\x00\x00ASC-E1.17\0\0\0");
    assert_eq!(packet[16..22], [0x70, 0x74, 0, 0, 0, 4]);
    assert_eq!(
        packet[22..38],
        std::array::from_fn::<u8, 16, _>(|at| at as u8)
    );
    assert_eq!(packet[38..44], [0x70, 0x5E, 0, 0, 0, 2]);
    let data = [
        0x64, 0, 0, 1, 0, 0, 1, 0x70, 0x11, 2, 0xA1, 0, 0, 0, 1, 0, 7, 0, 255, 0, 0, 0, 255, 0,
    ];
    assert_eq!(packet[108..], data);
}
