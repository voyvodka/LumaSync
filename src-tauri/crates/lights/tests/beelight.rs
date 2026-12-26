use lights::driver::*;
use lights::drivers::beelight::Beelight;
use lights::sim::*;

/// A strip that shows its own effects unless the computer has it, and takes it back when no beat has
/// come for a second.
struct Strip {
    /// From the cable to the far end.
    leds: Vec<[u8; 3]>,
    on: bool,
    dimmed: u16,
    computer: bool,
    beat: Duration,
    longest_rest: Duration,
    /// Every message, plain.
    heard: Vec<Vec<u8>>,
    /// What it says to a question for its count.
    config: Vec<u8>,
    /// Orders it does not hear.
    deaf: u8,
}

impl Strip {
    fn new(count: usize) -> Self {
        Self {
            leds: vec![[9; 3]; count],
            on: true,
            dimmed: 1000,
            computer: false,
            beat: secs(0),
            longest_rest: secs(0),
            heard: vec![],
            config: [&(count as u16).to_le_bytes()[..], &[1]].concat(),
            deaf: 0,
        }
    }

    fn order(&mut self, order: u8, data: &[u8]) {
        match (order, data) {
            (1, [on]) => self.on = *on == 1,
            (2, [low, high]) => self.dimmed = u16::from_le_bytes([*low, *high]),
            (5, [low, high, colours @ ..]) => {
                let count = usize::from(u16::from_le_bytes([*low, *high]));
                assert_eq!((count, colours.len()), (self.leds.len(), 3 * count));
                if self.computer {
                    let leds = colours.chunks(3).map(|rgb| [rgb[0], rgb[1], rgb[2]]);
                    self.leds = leds.rev().collect();
                }
            }
            (6, [0, 0, 0]) => self.computer = true,
            other => panic!("{other:x?}"),
        }
        assert!(self.dimmed <= 1000);
    }
}

/// Written from the description, with a key of another length than the driver's.
fn wrap(plain: &[u8]) -> Vec<u8> {
    let key = [7, 0x55, 0xAA, 0x5A, 200];
    let mut body = vec![key.len() as u8 ^ 0x31];
    body.extend(key);
    body.extend(
        plain
            .iter()
            .enumerate()
            .map(|(at, byte)| byte ^ key[at % 5]),
    );
    let sum = body.iter().fold(0u8, |sum, byte| sum.wrapping_add(*byte));
    let len = (body.len() as u16 + 1).to_le_bytes();
    [&[0x55, 0xAA, 0x5A, len[0], len[1], sum][..], &body].concat()
}

fn unwrap(bytes: &[u8]) -> Vec<u8> {
    assert_eq!(bytes[..3], [0x55, 0xAA, 0x5A]);
    let len = usize::from(u16::from_le_bytes([bytes[3], bytes[4]]));
    let body = &bytes[5..];
    assert_eq!(body.len(), len);
    let sum = body[1..].iter().fold(0u8, |sum, b| sum.wrapping_add(*b));
    assert_eq!(body[0], sum);
    let keys = usize::from(body[1] ^ 0x31);
    assert!((3..=10).contains(&keys));
    let (key, hidden) = body[2..].split_at(keys);
    let plain = hidden.iter().enumerate().map(|(at, b)| b ^ key[at % keys]);
    plain.collect()
}

impl Fake for Strip {
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        let plain = unwrap(bytes);
        self.heard.push(plain.clone());
        if now > self.beat + secs(1) {
            self.computer = false;
        }
        let answer = match plain[..] {
            [1, 0] => {
                if self.beat > secs(0) {
                    self.longest_rest = self.longest_rest.max(now - self.beat);
                }
                self.beat = now;
                return vec![];
            }
            [0, 1] => vec![1, 1, b'V', b'3'],
            [0, 3] => [&[1, 3][..], &self.config].concat(),
            [0, 5, order, 0xFF, low, high, ref data @ ..] => {
                assert_eq!(data.len(), usize::from(u16::from_le_bytes([low, high])));
                if self.deaf > 0 && order != 5 {
                    self.deaf -= 1;
                    return vec![];
                }
                self.order(order, data);
                if order == 5 {
                    return vec![];
                }
                vec![1, 5]
            }
            ref other => panic!("{other:x?}"),
        };
        // Its own question about a beat comes in between.
        vec![[wrap(&[0, 0]), wrap(&answer)].concat()]
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        let own = vec![[9; 3]; self.leds.len()];
        let shown = if self.computer { &self.leds } else { &own };
        let level = if self.on { u32::from(self.dimmed) } else { 0 };
        let dim = |rgb: &[u8; 3]| rgb.map(|v| (u32::from(v) * level / 1000) as u8);
        shown.iter().map(dim).collect()
    }
    fn restart(&mut self) {
        *self = Self::new(self.leds.len());
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

#[test]
fn it_conforms() {
    conform::<Beelight, _>(|| Strip::new(6), &Setup::default());
}

/// Both from the tests of BuzzLight: a beat with the key AA BB CC, and the head of a frame for 75 LEDs
/// whose first colour is that of the far end.
#[test]
fn messages_are_the_published_ones() {
    struct Raw(Strip, Vec<Vec<u8>>);
    impl Fake for Raw {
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
    let mut world = World::new(Raw(Strip::new(75), vec![]));
    let mut opened = open::<Beelight, _>(&mut world, &Setup::default()).unwrap();
    let beat = [
        0x55, 0xAA, 0x5A, 7, 0, 0xC9, 0x32, 0xAA, 0xBB, 0xCC, 0xAB, 0xBB,
    ];
    assert!(world.fake.1.contains(&beat.to_vec()));

    let light: Vec<[f32; 3]> = (0..75u8)
        .map(|led| [led, 2 * led, 3 * led].map(|v| f32::from(v) / 255.0))
        .collect();
    world.stream(&mut opened.lane, ms(100), |_| Some(light.clone()));
    let heard = &world.fake.0.heard;
    let frame = heard
        .iter()
        .rfind(|plain| plain.starts_with(&[0, 5, 5]))
        .unwrap();
    assert_eq!(frame.len(), 8 + 225);
    assert_eq!(frame[..8], [0, 5, 5, 0xFF, 0xE3, 0, 0x4B, 0]);
    assert_eq!(frame[8..11], [74, 148, 222]);
    assert_eq!(frame[230..], [0, 0, 0]);
}
