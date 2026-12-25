use lights::driver::*;
use lights::drivers::lg_monitor::LgMonitor;
use lights::sim::*;

/// A monitor that crashes on a colour byte of 0, and shows a red of its own when no picture has come
/// for a second.
struct Monitor {
    on: bool,
    mode: u8,
    picture: Vec<[u8; 3]>,
    pictured: Duration,
    now: Duration,
    /// A message whose later reports are still to come.
    held: Vec<u8>,
    messages: Vec<Vec<u8>>,
}

const RED: [u8; 3] = [200, 0, 0];

impl Monitor {
    fn new() -> Self {
        Self {
            on: false,
            mode: 5,
            picture: vec![],
            pictured: ms(0),
            now: ms(0),
            held: vec![],
            messages: vec![],
        }
    }
}

impl Fake for Monitor {
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        assert_eq!((bytes.len(), bytes[0]), (65, 0), "64 bytes behind a zero");
        self.now = now;
        if self.held.is_empty() {
            assert_eq!(bytes[1..3], *b"SC");
        }
        self.held.extend(&bytes[1..]);
        let whole = match self.held[2] {
            0xC1 => 153,
            _ => 10,
        };
        if self.held.len() < whole {
            return vec![];
        }
        let held = std::mem::take(&mut self.held);
        let (message, rest) = held.split_at(whole);
        assert!(rest.iter().all(|byte| *byte == 0));
        let (body, end) = message.split_at(whole - 3);
        let check = body.iter().fold(0, |check, byte| check ^ byte);
        assert_eq!(end, [check, 0x45, 0x44]);
        self.messages.push(message.to_vec());
        match (body[2], &body[3..]) {
            (0xCF, [2, 2, 1, 0]) => self.on = true,
            (0xCF, [2, 2, 2, 0]) => self.on = false,
            (0xCA, [2, 2, 3, mode @ (1..=6 | 8)]) => self.mode = *mode,
            (0xC1, [2, 0x91, 0, colours @ ..]) => {
                assert!(!colours.contains(&0), "the monitor has crashed");
                self.picture = colours.chunks(3).map(|c| [c[0], c[1], c[2]]).collect();
                self.pictured = now;
            }
            other => panic!("{other:x?} is not known to be safe"),
        }
        vec![]
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        if !self.on {
            return vec![[0; 3]; 48];
        }
        if self.mode != 8 || self.picture.is_empty() || self.now > self.pictured + secs(1) {
            return vec![RED; 48];
        }
        let seen = |rgb: &[u8; 3]| rgb.map(|v| if v == 1 { 0 } else { v });
        self.picture.iter().map(seen).collect()
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

#[test]
fn it_conforms() {
    conform::<LgMonitor, _>(Monitor::new, &Setup::default());
}

/// Every byte exclusive-ored by hand: 53 43 c1 02 91 00 give 42, and 48 times ff 01 01 change nothing.
#[test]
fn a_red_frame_is_the_known_one() {
    let red = [[255, 0, 0]; 48];
    let sent = first_frame::<LgMonitor, _>(Monitor::new(), &Setup::default(), &red, 1.0);
    let mut expected = vec![0x53, 0x43, 0xC1, 2, 0x91, 0];
    expected.extend([0xFF, 1, 1].repeat(48));
    expected.extend([0x42, 0x45, 0x44]);
    assert_eq!(expected.len(), 153);
    expected.resize(192, 0);
    let reports: Vec<Vec<u8>> = expected
        .chunks(64)
        .map(|part| [&[0], part].concat())
        .collect();
    assert_eq!(sent, reports);
}

/// As the first program to drive these monitors has them.
#[test]
fn the_orders_are_the_published_ones() {
    let mut world = World::new(Monitor::new());
    open::<LgMonitor, _>(&mut world, &Setup::default()).unwrap();
    for end in [End::PutBack, End::Dark] {
        LgMonitor::leave(&mut world, None, None, end).unwrap();
    }
    let published = [
        [0xCF, 2, 2, 1, 0, 0xDE],
        [0xCA, 2, 2, 3, 8, 0xD1],
        [0xCA, 2, 2, 3, 1, 0xD8],
        [0xCF, 2, 2, 2, 0, 0xDD],
    ];
    let published = published.map(|order| [b"SC", &order[..], b"ED"].concat());
    assert_eq!(world.fake.messages, published);
}

/// The black picture is the last one, and the monitor would show its own colour a second later.
#[test]
fn an_off_stays_dark() {
    let mut world = World::new(Monitor::new());
    let mut light = open::<LgMonitor, _>(&mut world, &Setup::default()).unwrap();
    world.stream(&mut light.lane, ms(200), |_| Some(vec![[1.0; 3]; 48]));
    close(&mut world, light, End::Dark).unwrap();
    world.fake.now += secs(60);
    assert_eq!(world.fake.shows(), [[0; 3]; 48]);
}

#[test]
fn a_still_picture_does_not_fall_back() {
    let mut world = World::new(Monitor::new());
    let mut light = open::<LgMonitor, _>(&mut world, &Setup::default()).unwrap();
    world.stream(&mut light.lane, ms(100), |_| {
        Some(vec![[0.0, 0.0, 1.0]; 48])
    });
    for _ in 0..40 {
        world.stream(&mut light.lane, ms(100), |_| None);
        world.fake.now = world.now;
        assert_eq!(world.fake.shows(), [[0, 0, 255]; 48]);
    }
}

#[test]
fn a_layout_of_another_length_is_cut_or_filled() {
    for zones in [20, 60] {
        let setup = Setup {
            zones: Some(zones),
            ..Setup::default()
        };
        let mut world = World::new(Monitor::new());
        let mut light = open::<LgMonitor, _>(&mut world, &setup).unwrap();
        let (picture, mut bytes) = picture(usize::from(zones), 0);
        world.stream(&mut light.lane, ms(100), |_| Some(picture.clone()));
        bytes.resize(48, [0; 3]);
        assert_eq!(world.fake.shows(), bytes);
    }
}
