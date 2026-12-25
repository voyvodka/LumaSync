use lights::driver::*;
use lights::drivers::beelight::Beelight;
use lights::life::Want;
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

fn opened(strip: Strip) -> (World<Strip>, Opened<Beelight>) {
    let mut world = World::new(strip);
    let opened = open(&mut world, &Setup::default()).unwrap();
    (world, opened)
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

/// BuzzLight sends a beat every 150 ms.
#[test]
fn a_still_picture_keeps_its_beat() {
    let (mut world, mut opened) = opened(Strip::new(75));
    world.fake.beat = secs(0);
    let (light, bytes) = picture(75, 0);
    world.stream(&mut opened.lane, secs(20), |_| Some(light.clone()));
    assert!(world.fake.longest_rest <= ms(200));
    assert_eq!(world.fake.shows(), bytes);
}

/// It never shows the picture of last time on the way in.
#[test]
fn it_stays_dark_until_the_first_picture() {
    struct Watched(Strip, bool);
    impl Fake for Watched {
        fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
            let answer = self.0.hear(now, bytes);
            let shows = self.0.shows();
            self.1 |= self.0.computer && shows.iter().any(|rgb| *rgb != [0; 3]);
            answer
        }
        fn shows(&self) -> Vec<[u8; 3]> {
            self.0.shows()
        }
        fn tells_a_person(&self, _: u8) -> bool {
            false
        }
    }
    let mut world = World::new(Watched(Strip::new(6), false));
    open::<Beelight, _>(&mut world, &Setup::default()).unwrap();
    assert!(world.fake.0.computer && world.fake.0.dimmed == 1000);
    assert!(!world.fake.1, "an old picture flashed");
}

#[test]
fn a_brightness_it_lost_comes_back() {
    let (mut world, mut opened) = opened(Strip::new(6));
    let (light, bytes) = picture(6, 0);
    world.stream(&mut opened.lane, secs(1), |_| Some(light.clone()));
    world.fake.dimmed = 100;
    world.stream(&mut opened.lane, secs(1), |_| Some(light.clone()));
    assert_eq!(world.fake.shows(), bytes);
}

/// Without that it would play its own effects as soon as the beat stops.
#[test]
fn off_switches_it_off_and_a_put_back_does_not() {
    for (end, on) in [(End::Dark, false), (End::PutBack, true)] {
        let mut host = Host::<Beelight, _>::new(Strip::new(6), &Setup::default());
        host.wants(Want::Lit);
        host.run(secs(3), Some(&[[1.0; 3]; 6]));
        host.wants(Want::Left(end));
        host.run(secs(3), None);
        assert_eq!(host.world.fake.on, on, "{end:?}");
        assert!(!host.life.owes());
    }
}

/// Its answers say "control" and not which: the answer to the stream's last order is not taken for one
/// to the Off, which it did not hear.
#[test]
fn an_off_that_got_lost_is_said_again() {
    let (mut world, mut opened) = opened(Strip::new(6));
    world.delay = ms(30);
    let light = picture(6, 0).0;
    // Until an order has just gone out.
    let orders = |world: &World<Strip>| {
        let is_order = |plain: &&Vec<u8>| plain.starts_with(&[0, 5, 2]);
        world.fake.heard.iter().filter(is_order).count()
    };
    let before = orders(&world);
    let has_gone_out = (0..2000).any(|_| {
        world.stream(&mut opened.lane, ms(1), |_| Some(light.clone()));
        orders(&world) > before
    });
    assert!(has_gone_out);
    world.fake.deaf = 1;
    let left = world.script(|link| Beelight::leave(link, None, None, End::Dark));
    assert_eq!(left, Ok(()));
    assert!(!world.fake.on);
}

/// Between the order that dims it to nothing and the one that lights it again. It is not wanted when it is
/// plugged in again, and cannot say what was done to it.
#[test]
fn a_cable_pulled_on_the_way_in_leaves_no_strip_dimmed() {
    let mut dimmed = 0;
    for calls in 0.. {
        let mut host = Host::<Beelight, _>::new(Strip::new(8), &Setup::default());
        host.wants(Want::Lit);
        host.world.pull_after = Some(calls);
        host.run(secs(5), Some(&[[1.0; 3]; 8]));
        if !host.world.unplugged {
            break;
        }
        dimmed += u32::from(host.world.fake.dimmed == 0);
        host.wants(Want::Left(End::PutBack));
        (host.world.pull_after, host.world.unplugged) = (None, false);
        host.life.found(host.world.now);
        host.run(secs(5), None);
        assert_eq!(host.world.fake.dimmed, 1000, "after {calls} calls");
    }
    assert!(dimmed > 3, "{dimmed}");
}

/// Its brightness dims its own effects too, and cannot be read: a strip left at nothing looks broken.
#[test]
fn it_is_never_left_dimmed() {
    for end in [End::PutBack, End::Dark] {
        for calls in 0.. {
            let mut host = Host::<Beelight, _>::new(Strip::new(6), &Setup::default());
            host.interrupt = Some((calls, Want::Left(end)));
            host.wants(Want::Lit);
            host.run(secs(5), Some(&[[1.0; 3]; 6]));
            assert!(!host.life.owes());
            let strip = &host.world.fake;
            let left = (strip.dimmed, strip.on);
            assert_eq!(left, (1000, end == End::PutBack), "after {calls} calls");
            if !host.interrupted {
                break;
            }
        }
    }
}

/// It asks for a beat whether or not somebody is waiting for an answer.
struct Talking<'a> {
    world: &'a mut World<Strip>,
    next: Duration,
}

impl Link for Talking<'_> {
    fn send(&mut self, bytes: &[u8]) -> Outcome<()> {
        self.world.send(bytes)
    }
    fn hear(&mut self, within: Duration) -> Outcome<Vec<u8>> {
        let quiet = self.next.saturating_sub(self.world.now);
        if within < quiet {
            return self.world.hear(within);
        }
        match self.world.hear(quiet) {
            Err(Trouble::Silent) => {
                self.next = self.world.now + ms(200);
                Ok(wrap(&[0, 0]))
            }
            other => other,
        }
    }
    fn request(&mut self, request: Request) -> Outcome<(u16, serde_json::Value)> {
        self.world.request(request)
    }
    fn pause(&mut self, time: Duration) -> Outcome<()> {
        self.world.pause(time)
    }
    fn fresh(&mut self) -> u8 {
        self.world.fresh()
    }
}

#[test]
fn a_lost_order_is_said_again_to_a_strip_that_talks() {
    let mut world = World::new(Strip::new(6));
    let look = world.script(|link| Beelight::look(link, &Setup::default()));
    let mut session = look.unwrap().session;
    world.fake.deaf = 1;
    let next = world.now;
    let entered = world.script(|world| {
        let mut link = Talking { world, next };
        Beelight::enter(&mut link, None, &mut session)
    });
    assert_eq!(entered, Ok(()));
    assert!(world.fake.on && world.fake.computer && world.fake.dimmed == 1000);
}

#[test]
fn a_count_it_cannot_have_is_refused() {
    for config in [&[0, 0, 1][..], &[255, 255, 1], &[1, 16, 1], &[75, 0], &[]] {
        let mut strip = Strip::new(75);
        strip.config = config.to_vec();
        let setup = Setup {
            zones: Some(10),
            ..Setup::default()
        };
        let look = Beelight::look(&mut World::new(strip), &setup);
        assert_eq!(look.err(), Some(Trouble::Garbled("count")), "{config:?}");
    }
}

#[test]
fn a_message_that_lies_about_its_length_is_noise() {
    let (_, mut opened) = opened(Strip::new(6));
    let mut heard = |bytes: &[u8]| opened.lane.heard(&Heard::Message(bytes), secs(9));
    let good = wrap(&[0, 0]);
    assert_eq!(heard(&good), News::Alive);
    // Cut off by the end of the last message, and followed by half of the next.
    assert_eq!(
        heard(&[&good[4..], &good, &good[..6]].concat()),
        News::Alive
    );
    for (at, byte) in [(3, 0xFF), (3, 0), (4, 0xFF), (5, 0), (6, 0x31), (6, 0xFF)] {
        let mut bad = good.clone();
        bad[at] = byte;
        assert_eq!(heard(&bad), News::Noise, "byte {at}");
    }
    assert_eq!(heard(&[0x55, 0xAA, 0x5A, 1, 0, 0]), News::Noise);
}
