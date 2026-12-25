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
    fn counted(&self, universe: u16) -> Vec<u8> {
        let numbers = self.numbers.iter().filter(|(of, _)| *of == universe);
        numbers.map(|(_, number)| *number).collect()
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

#[test]
fn the_end_goes_on_counting() {
    let mut world = World::new(Node::new());
    let mut opened = open::<Sacn, _>(&mut world, &setup(200, Some(FIRST))).unwrap();
    world.stream(&mut opened.lane, ms(500), |_| Some(vec![[1.0; 3]; 200]));
    close(&mut world, opened, End::Dark).unwrap();
    assert_eq!(world.fake.ended, 6, "three for each universe");
    for universe in [FIRST, FIRST + 1] {
        let numbers = world.fake.counted(universe);
        assert_eq!(numbers[..3], [1, 86, 171], "a session begins with jumps");
        assert!(numbers[2..]
            .windows(2)
            .all(|pair| pair[1] == pair[0].wrapping_add(1)));
        assert!(numbers.len() > 6);
    }
}

/// Off and on again, or a new start of the app, while a receiver that does not know the end still has
/// the last count. The standard's rule, and a stricter one: half the circle is late.
#[test]
fn a_receiver_that_remembers_the_last_count_shows_the_first_picture() {
    let light = picture(200, 0);
    for late in [-19, i8::MIN] {
        for last in 0..=255 {
            let mut world = World::new(Node {
                deaf_to_the_end: true,
                late,
                last: vec![(FIRST, last, secs(1)), (FIRST + 1, last, secs(1))],
                ..Node::new()
            });
            let setup = setup(200, Some(FIRST));
            let mut opened = open::<Sacn, _>(&mut world, &setup).unwrap();
            world.stream(&mut opened.lane, ms(60), |_| Some(light.0.clone()));
            assert!(
                world.fake.shows() == light.1,
                "after {last}, late to {late}"
            );
        }
    }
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

/// The example packet in the tests of the `sacn` crate (MIT or Apache-2.0, 049139a), a full universe,
/// which names appendix B of the 2018 edition as its source. Ours differs in the three fields set here.
/// The 2016 edition prints the lengths 727D, 7257 and 720D there, which do not fit a packet of 638 bytes.
#[test]
fn a_full_universe_is_the_packet_of_another_project() {
    let mut example = vec![0x00, 0x10, 0x00, 0x00];
    example.extend(b"ASC-E1.17\0\0\0");
    example.extend([0x72, 0x6E, 0x00, 0x00, 0x00, 0x04]);
    let sender = [
        0xEF, 0x07, 0xC8, 0xDD, 0x00, 0x64, 0x44, 0x01, 0xA3, 0xA2, 0x45, 0x9E, 0xF8, 0xE6, 0x14,
        0x3E,
    ];
    example.extend(sender);
    example.extend([0x72, 0x58, 0x00, 0x00, 0x00, 0x02]);
    example.extend(b"Source_A");
    example.resize(108, 0);
    example.extend([100, 0x1F, 0x1A, 154, 0, 0, 1]);
    example.extend([0x72, 0x0B, 0x02, 0xA1, 0, 0, 0, 1, 0x02, 0x01]);
    example.resize(638, 0);

    example[44..52].copy_from_slice(b"LumaSync");
    example[109..111].copy_from_slice(&[0, 0]); // no synchronisation
    example[111] = 1; // the first packet

    let setup = Setup {
        white: Some(NEUTRAL),
        me: sender,
        ..setup(128, None)
    };
    let sent = first_frame::<Sacn, _>(four_channels(), &setup, &[[0; 3]; 128], 1.0);
    assert_eq!(sent, [example]);
}

#[test]
fn a_white_pixel_is_never_split() {
    let sent = first_frame::<Sacn, _>(four_channels(), &with_white(), &[[9; 3]; 200], 1.0);
    let lengths: Vec<usize> = sent.iter().map(|packet| packet.len() - 126).collect();
    assert_eq!(lengths, [128 * 4, 72 * 4]);
    assert_eq!(sent[0][126..130], [0, 0, 0, 9]);
}

/// ESPHome holds the last picture for good, and WLED for some seconds.
#[test]
fn a_receiver_that_does_not_know_the_end_is_left_dark() {
    for end in [End::Dark, End::PutBack] {
        let deaf = Node {
            deaf_to_the_end: true,
            ..Node::new()
        };
        let mut world = World::new(deaf);
        let mut opened = open::<Sacn, _>(&mut world, &setup(180, Some(FIRST))).unwrap();
        // The rest of the universe may be somebody else's.
        world.fake.shown[180] = [7; 3];
        world.stream(&mut opened.lane, ms(500), |_| Some(vec![[1.0; 3]; 180]));
        close(&mut world, opened, end).unwrap();
        assert_eq!(world.fake.shown[..180], [[0; 3]; 180], "{end:?}");
        assert_eq!(world.fake.shown[180], [7; 3], "{end:?}");
    }
}

/// The word that it has ended has no colours, and does not blink the first pixel of a universe.
#[test]
fn the_end_is_no_picture() {
    let mut world = World::new(Node {
        deaf_to_the_end: true,
        ..Node::new()
    });
    let mut look = Sacn::look(&mut world, &setup(200, Some(FIRST))).unwrap();
    world.fake.shown = vec![[7; 3]; 200];
    Sacn::leave(&mut world, None, Some(&mut look.session), End::Dark).unwrap();
    assert_eq!(world.fake.ended, 6);
    assert_eq!(world.fake.shown, vec![[7; 3]; 200]);
}

#[test]
fn only_universes_of_the_standard_are_sent_to() {
    let look = |zones, first| {
        let look = Sacn::look(&mut World::new(Node::new()), &setup(zones, Some(first)));
        look.map(|look| look.shape.zones())
    };
    let universe = Trouble::NeedsUser(UserStep::SetUniverse);
    assert_eq!(look(170, 63_999), Ok(170));
    assert_eq!(look(171, 63_999), Err(universe));
    assert_eq!(look(171, 65_535), Err(universe));
    assert_eq!(look(1, 0), Err(universe));
    assert_eq!(look(0, 1), Err(Trouble::NeedsUser(UserStep::SetZoneCount)));
}
