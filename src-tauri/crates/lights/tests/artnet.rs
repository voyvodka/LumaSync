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

#[test]
fn a_pixel_is_never_split() {
    let lengths = |node, setup: &Setup| -> Vec<usize> {
        let sent = first_frame::<ArtNet, _>(node, setup, &[[9; 3]; 200], 1.0);
        sent.iter().map(|packet| packet.len() - 18).collect()
    };
    assert_eq!(lengths(Node::new(), &setup(200)), [170 * 3, 30 * 3]);
    assert_eq!(lengths(four_channels(), &with_white()), [128 * 4, 72 * 4]);
}

/// The node itself refuses 0; here the count goes round.
#[test]
fn the_count_goes_from_255_to_1() {
    let mut world = World::new(Node::new());
    let mut opened = open::<ArtNet, _>(&mut world, &setup(200)).unwrap();
    let mut numbers = vec![];
    for shift in 0..300 {
        let light = picture(200, shift).0;
        world.stream(&mut opened.lane, ms(23), |_| Some(light.clone()));
        numbers.push(world.fake.numbers[0].1);
    }
    let after_255 = numbers.iter().position(|number| *number == 255).unwrap() + 1;
    assert_eq!(numbers[after_255], 1);
}

/// Off and on again, or a new start of the app, while the node still knows the last count. It drops
/// what seems late: the standard gives no rule, so once as sACN says it and once half the circle.
#[test]
fn a_node_that_remembers_the_last_count_shows_the_first_picture() {
    let light = picture(200, 0);
    for late in [-19, i8::MIN] {
        for last in 1..=255 {
            let mut world = World::new(Node {
                late,
                numbers: vec![(FIRST, last), (FIRST + 1, last)],
                ..Node::new()
            });
            let mut opened = open::<ArtNet, _>(&mut world, &setup(200)).unwrap();
            world.stream(&mut opened.lane, ms(60), |_| Some(light.0.clone()));
            assert!(
                world.fake.shows() == light.1,
                "after {last}, late to {late}"
            );
        }
    }
}

/// 44 a second is the rate of a gateway to DMX, and what 0 to 44 mean.
#[test]
fn a_node_that_takes_more_gets_more() {
    let gap = |rate| {
        let node = Node {
            rate,
            ..Node::new()
        };
        let look = ArtNet::look(&mut World::new(node), &setup(1)).unwrap();
        look.pace.gap
    };
    assert_eq!([gap(0), gap(1), gap(44)], [ms(23); 3]);
    assert_eq!([gap(60), gap(65_535)], [ms(17); 2]);
}

#[test]
fn a_node_that_answers_is_known_and_one_that_does_not_gets_its_light() {
    let mut world = World::new(Node::new());
    let look = ArtNet::look(&mut world, &setup(1)).unwrap();
    let met = look.met.unwrap();
    assert_eq!(met.identity.as_deref(), Some("a0b1c2d3e4f5"));
    assert_eq!(met.name.as_deref(), Some("Desk"));

    let light = picture(200, 0);
    for (node, confirmed) in [(Node::new(), true), (Node::mute(), false)] {
        let mut world = World::new(node);
        let mut opened = open::<ArtNet, _>(&mut world, &setup(200)).unwrap();
        world.stream(&mut opened.lane, secs(30), |_| Some(light.0.clone()));
        assert_eq!(world.fake.shows(), light.1);
        assert_eq!(opened.lane.is_confirmed(), confirmed);
        assert!(!opened.lane.is_silent());
    }
}

/// It was off when it was opened, and is confirmed as soon as it is there.
#[test]
fn a_node_that_comes_later_is_noticed() {
    let mut world = World::new(Node::new());
    world.dead = true;
    let mut opened = open::<ArtNet, _>(&mut world, &setup(200)).unwrap();
    let light = picture(200, 0);
    world.stream(&mut opened.lane, secs(5), |_| Some(light.0.clone()));
    assert!(!opened.lane.is_confirmed());
    world.dead = false;
    world.stream(&mut opened.lane, secs(5), |_| Some(light.0.clone()));
    assert!(opened.lane.is_confirmed());
    assert_eq!(world.fake.shows(), light.1);
}

/// A node repeats its last picture for good, so the end is black, and no further than the layout: the
/// rest of the universe may be somebody else's.
#[test]
fn the_end_is_dark_and_asked_for() {
    for end in [End::Dark, End::PutBack] {
        let mut world = World::new(Node::new());
        let mut opened = open::<ArtNet, _>(&mut world, &setup(180)).unwrap();
        world.fake.shown[180] = [7; 3];
        world.stream(&mut opened.lane, ms(500), |_| Some(vec![[1.0; 3]; 180]));
        close(&mut world, opened, end).unwrap();
        assert_eq!(world.fake.shown[..180], [[0; 3]; 180], "{end:?}");
        assert_eq!(world.fake.shown[180], [7; 3], "{end:?}");
    }

    let end = |node, dead| {
        let mut world = World::new(node);
        let mut look = ArtNet::look(&mut world, &setup(200)).unwrap();
        world.dead = dead;
        world.script(|link| ArtNet::leave(link, None, Some(&mut look.session), End::Dark))
    };
    assert_eq!(end(Node::new(), false), Ok(()));
    assert_eq!(end(Node::new(), true), Err(Trouble::Silent));
    assert_eq!(end(Node::mute(), true), Ok(()), "it never could say");
}

#[test]
fn only_universes_of_the_standard_are_sent_to() {
    let look = |zones, first| {
        let setup = Setup {
            universe: Some(first),
            ..setup(zones)
        };
        let look = ArtNet::look(&mut World::new(Node::new()), &setup);
        look.map(|look| look.shape.zones())
    };
    let universe = Trouble::NeedsUser(UserStep::SetUniverse);
    assert_eq!(look(1, 0), Ok(1));
    assert_eq!(look(170, 0x7FFF), Ok(170));
    assert_eq!(look(171, 0x7FFF), Err(universe));
    assert_eq!(look(171, 0xFFFF), Err(universe));
}

/// Desk listens to 0x123 alone. Some answers list less than the node takes, so it is a hint and no error.
#[test]
fn a_universe_that_no_answer_lists_is_pointed_out() {
    let hint = |node, first| {
        let setup = Setup {
            universe: Some(first),
            ..setup(10)
        };
        ArtNet::look(&mut World::new(node), &setup).unwrap().hint
    };
    assert_eq!(hint(Node::new(), FIRST), None);
    for other in [0x120, 0x113, 0x023, 1] {
        assert_eq!(hint(Node::new(), other), Some(UserStep::SetUniverse));
    }
    assert_eq!(hint(Node::mute(), 1), None, "it says nothing");

    let mut world = World::new(Node::new());
    let mut second = reply(0);
    second[190] = 7;
    world.fake.also = vec![second];
    let setup = Setup {
        universe: Some(0x127),
        ..setup(10)
    };
    let look = world.script(|link| ArtNet::look(link, &setup));
    assert_eq!(look.unwrap().hint, None, "in its second answer");
}

/// Everybody on the network may send to this port, and all of it lands here.
#[test]
fn only_a_node_with_an_output_is_a_light() {
    let changed = |at: usize, bytes: &[u8]| {
        let mut reply = reply(0);
        reply[at..at + bytes.len()].copy_from_slice(bytes);
        ArtNet::met(&reply)
    };
    let name = |met: Option<Met>| met.unwrap().name;
    assert!(changed(0, b"A").is_some());
    assert_eq!(changed(0, b"X"), None);
    assert_eq!(changed(174, &[0x40]), None, "a console");
    assert_eq!(changed(108, b"#0001 [0000] OK - WLED v16.0.0"), None);
    assert_eq!(changed(201, &[0; 6]).unwrap().identity, None);
    // Names are anybody's text: without an end, not UTF-8, or made to spoil a log.
    assert_eq!(name(changed(26, &[b'x'; 18])), Some("x".repeat(18)));
    assert_eq!(
        name(changed(26, b"\x1B[2J\n\xFF\0")),
        Some("[2J\u{FFFD}".into())
    );
    assert_eq!(
        name(changed(26, &[0; 18])).as_deref(),
        Some("Pixel controller, desk")
    );
    // As an old node sends it, and cut.
    assert!(ArtNet::met(&reply(0)[..207]).is_some());
    assert_eq!(ArtNet::met(&reply(0)[..206]), None);

    let mut look = ArtNet::look(&mut World::new(Node::new()), &setup(1)).unwrap();
    let poll = b"Art-Net\0\x00\x20\x00\x0E\x00\x00".to_vec();
    let colours = first_frame::<ArtNet, _>(Node::new(), &setup(200), &[[9; 3]; 200], 1.0);
    for heard in [&poll, &colours[0]] {
        let news = ArtNet::heard(&mut look.session, &Heard::Message(heard));
        assert_eq!(news, News::Noise, "a question or colours are no answer");
    }
}
