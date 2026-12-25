use lights::driver::*;
use lights::drivers::ddp::Ddp;
use lights::light::Curve;
use lights::rounding::NEUTRAL;
use lights::sim::*;

/// A controller as the protocol describes it: it fills its buffer and shows it at the push flag. It
/// holds the last picture for good, as Tasmota does.
struct Controller {
    channels: usize,
    buffer: Vec<[u8; 3]>,
    shown: Vec<[u8; 3]>,
}

impl Controller {
    fn new(channels: usize, leds: usize) -> Self {
        Self {
            channels,
            buffer: vec![[0; 3]; leds],
            shown: vec![[0; 3]; leds],
        }
    }
}

/// `curve` is what the light does with each channel, white too, before they add up.
fn write(leds: &mut [[u8; 3]], first: usize, colours: &[u8], channels: usize, curve: fn(u8) -> u8) {
    assert!(colours.len().is_multiple_of(channels), "a pixel is split");
    for (at, pixel) in colours.chunks_exact(channels).enumerate() {
        let white = pixel.get(3).copied().map_or(0, curve);
        if let Some(led) = leds.get_mut(first + at) {
            *led = [pixel[0], pixel[1], pixel[2]].map(|v| curve(v).saturating_add(white));
        }
    }
}

fn as_it_is(value: u8) -> u8 {
    value
}

/// ESPHome's `gamma_correct` as it is unless the user sets it.
fn gamma(value: u8) -> u8 {
    ((f32::from(value) / 255.0).powf(2.8) * 255.0).round() as u8
}

impl Fake for Controller {
    fn hear(&mut self, _: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        assert!([0x40, 0x41].contains(&bytes[0]));
        assert!((1..=15).contains(&bytes[1]));
        assert_eq!(bytes[2], if self.channels == 4 { 0x1B } else { 0x0B });
        assert_eq!(bytes[3], 1, "the default output");
        let offset = u32::from_be_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize;
        let length = usize::from(u16::from_be_bytes([bytes[8], bytes[9]]));
        assert_eq!(bytes.len(), 10 + length);
        assert!(offset.is_multiple_of(self.channels));
        let first = offset / self.channels;
        write(
            &mut self.buffer,
            first,
            &bytes[10..],
            self.channels,
            as_it_is,
        );
        if bytes[0] == 0x41 {
            self.shown.clone_from(&self.buffer);
        }
        vec![]
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        self.shown.clone()
    }
    fn restart(&mut self) {
        *self = Self::new(self.channels, self.shown.len());
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

/// A strip whose `wled` effect is on, by what ESPHome's source does with a packet: the first byte is
/// the format, the second the seconds until it goes dark, 0 for one second and 255 for never.
struct EspHome {
    shown: Vec<[u8; 3]>,
    dark_at: Option<Duration>,
    /// How often it went dark by itself.
    went_dark: u32,
}

impl EspHome {
    fn new(leds: usize) -> Self {
        Self {
            shown: vec![[0; 3]; leds],
            dark_at: None,
            went_dark: 0,
        }
    }
    fn at(&mut self, now: Duration) {
        if self.dark_at.is_some_and(|at| now >= at) {
            self.shown.fill([0; 3]);
            self.dark_at = None;
            self.went_dark += 1;
        }
    }
}

impl Fake for EspHome {
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        self.at(now);
        assert!(bytes.len() <= 1472, "it reads no more");
        match bytes[0] {
            2 => write(&mut self.shown, 0, &bytes[2..], 3, gamma),
            3 => write(&mut self.shown, 0, &bytes[2..], 4, gamma),
            4 => {
                let first = usize::from(u16::from_be_bytes([bytes[2], bytes[3]]));
                write(&mut self.shown, first, &bytes[4..], 3, gamma);
            }
            other => panic!("format {other}"),
        }
        self.dark_at = match bytes[1] {
            255 => None,
            seconds => Some(now + secs(u64::from(seconds.max(1)))),
        };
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

fn setup(zones: u16) -> Setup {
    Setup {
        zones: Some(zones),
        ..Setup::default()
    }
}

fn esphome(zones: u16) -> Setup {
    Setup {
        variant: Some(Variant::Drgb),
        ..setup(zones)
    }
}

fn with_white(setup: Setup) -> Setup {
    Setup {
        white: Some(NEUTRAL),
        ..setup
    }
}

/// Each picture is two datagrams.
#[test]
fn it_conforms() {
    conform::<Ddp, _>(|| Controller::new(3, 500), &setup(500));
    conform::<Ddp, _>(|| Controller::new(4, 370), &with_white(setup(370)));
}

#[test]
fn it_conforms_on_esphome() {
    conform::<Ddp, _>(|| EspHome::new(500), &esphome(500));
    conform::<Ddp, _>(|| EspHome::new(60), &with_white(esphome(60)));
}

/// The example for the reader of `ddp-rs` (MIT, c914cb9), two pixels, red and green. There the type is
/// `0D`, 24 bits to a channel; eight bits, which is what follows, are `0B` in the protocol's table:
/// `001` for red, green and blue, then `011`.
#[test]
fn a_picture_is_the_packet_of_the_protocol() {
    let colours = [[255, 0, 0], [0, 255, 0]];
    let sent = first_frame::<Ddp, _>(Controller::new(3, 1000), &setup(2), &colours, 1.0);
    let packet = [
        0x41,
        0x01,
        0b00_001_011,
        0x01,
        0,
        0,
        0,
        0,
        0,
        6,
        0xFF,
        0,
        0,
        0,
        0xFF,
        0,
    ];
    assert_eq!(sent, [packet]);
}

#[test]
fn a_long_strip_is_shown_at_once() {
    let heads = |channels, setup: &Setup| -> Vec<Vec<u8>> {
        let light = vec![[9; 3]; 1000];
        let sent = first_frame::<Ddp, _>(Controller::new(channels, 1000), setup, &light, 1.0);
        sent.iter().map(|packet| packet[..10].to_vec()).collect()
    };
    // 480 pixels are 1440 bytes: 05A0, then twice that, and 40 pixels at the end.
    assert_eq!(
        heads(3, &setup(1000)),
        [
            [0x40, 1, 0x0B, 1, 0, 0, 0, 0, 0x05, 0xA0],
            [0x40, 2, 0x0B, 1, 0, 0, 0x05, 0xA0, 0x05, 0xA0],
            [0x41, 3, 0x0B, 1, 0, 0, 0x0B, 0x40, 0, 120],
        ]
    );
    let white = heads(4, &with_white(setup(1000)));
    assert_eq!(white[2], [0x41, 3, 0x1B, 1, 0, 0, 0x0B, 0x40, 0x04, 0x60]);
}

#[test]
fn esphome_gets_one_datagram_while_it_can() {
    let heads = |setup: &Setup, count: usize| -> Vec<(Vec<u8>, usize)> {
        let sent = first_frame::<Ddp, _>(EspHome::new(count), setup, &vec![[255; 3]; count], 1.0);
        let head = |packet: &Vec<u8>| (packet[..4].to_vec(), packet.len());
        sent.iter().map(head).collect()
    };
    assert_eq!(heads(&esphome(490), 490), [(vec![2, 5, 255, 255], 1472)]);
    assert_eq!(
        heads(&esphome(491), 491),
        [
            (vec![4, 5, 0, 0], 4 + 489 * 3),
            (vec![4, 5, 1, 0xE9], 4 + 6)
        ]
    );
    let white = with_white(esphome(367));
    assert_eq!(heads(&white, 367), [(vec![3, 5, 0, 0], 1470)]);
    // Beyond it has no format for white: grey goes as three colours.
    let long = with_white(esphome(368));
    assert_eq!(heads(&long, 368), [(vec![2, 5, 255, 255], 2 + 368 * 3)]);
}

/// It corrects each of the four channels by itself, so what red and white give together is not what
/// their values add up to. A white LED must not change the colour.
#[test]
fn esphome_shows_the_colour_with_and_without_a_white_led() {
    let warm = [255, 153, 77];
    for setup in [esphome(1), with_white(esphome(1))] {
        let mut fake = EspHome::new(1);
        for packet in first_frame::<Ddp, _>(EspHome::new(1), &setup, &[warm], 1.0) {
            fake.hear(ms(0), &packet);
        }
        let off = std::array::from_fn::<u8, 3, _>(|at| fake.shown[0][at].abs_diff(warm[at]));
        assert!(off.iter().all(|by| *by <= 2), "{:?}", fake.shown[0]);
    }
}

#[test]
fn each_format_has_its_port_and_its_curve() {
    let look = |setup| {
        let look = Ddp::look(&mut World::new(Controller::new(3, 1000)), &setup).unwrap();
        (look.port, look.profile.curve)
    };
    assert_eq!(look(setup(1)), (None, Curve::Linear));
    assert_eq!(look(esphome(1)), (Some(21324), Curve::Gamma28));
}

/// Three seconds without a packet, as ESPHome's own test bench has seen them, and the still picture
/// does not blink.
#[test]
fn esphome_does_not_blink_when_its_wifi_stalls() {
    let mut world = World::new(EspHome::new(60));
    let mut opened = open::<Ddp, _>(&mut world, &esphome(60)).unwrap();
    let light = picture(60, 0).0;
    world.stream(&mut opened.lane, ms(5900), |_| Some(light.clone()));
    world.dead = true;
    world.stream(&mut opened.lane, secs(3), |_| Some(light.clone()));
    world.dead = false;
    world.stream(&mut opened.lane, secs(5), |_| Some(light.clone()));
    assert_eq!(world.fake.went_dark, 0);
}

/// Neither can say what it showed before. One holds the last picture for good, the other for as long as
/// the last packet said.
#[test]
fn the_end_is_dark_and_soon() {
    for end in [End::Dark, End::PutBack] {
        let mut world = World::new(Controller::new(3, 1000));
        let mut opened = open::<Ddp, _>(&mut world, &setup(900)).unwrap();
        world.stream(&mut opened.lane, ms(500), |_| Some(vec![[1.0; 3]; 900]));
        close(&mut world, opened, end).unwrap();
        assert_eq!(world.fake.shown[..900], [[0; 3]; 900], "{end:?}");

        let mut world = World::new(EspHome::new(60));
        let mut opened = open::<Ddp, _>(&mut world, &esphome(60)).unwrap();
        world.stream(&mut opened.lane, ms(500), |_| Some(vec![[1.0; 3]; 60]));
        close(&mut world, opened, end).unwrap();
        world.fake.at(world.now + secs(1));
        assert_eq!(world.fake.shown, [[0; 3]; 60], "{end:?}");
        assert_eq!(world.fake.went_dark, 1);
    }
}

/// A strip without a count has nothing to send to, and what comes to its port is nothing.
#[test]
fn it_says_nothing_and_is_not_believed() {
    let look = Ddp::look(&mut World::new(Controller::new(3, 1000)), &setup(0));
    let missing = Trouble::NeedsUser(UserStep::SetZoneCount);
    assert_eq!(look.map(|look| look.shape.zones()), Err(missing));

    let mut look = Ddp::look(&mut World::new(Controller::new(3, 1000)), &setup(2)).unwrap();
    let status = b"\x45\x01\x00\xFB\0\0\0\0\0\x0D{\"status\":{}}";
    for heard in [&b""[..], &[0x41], status] {
        let news = Ddp::heard(&mut look.session, &Heard::Message(heard));
        assert_eq!(news, News::Noise);
    }
}
