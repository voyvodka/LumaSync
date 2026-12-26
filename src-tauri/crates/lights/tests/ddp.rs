use lights::driver::*;
use lights::drivers::ddp::Ddp;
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

fn setup(zones: u16) -> Setup {
    Setup {
        zones: Some(zones),
        ..Setup::default()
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
