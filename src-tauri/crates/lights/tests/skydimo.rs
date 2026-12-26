use lights::driver::*;
use lights::drivers::skydimo::Skydimo;
use lights::kit::Serial;
use lights::sim::*;

/// A kit that answers its hello and takes only whole frames. It goes dark after four seconds without
/// one.
struct Kit {
    shown: Vec<[u8; 3]>,
    last: Duration,
    longest: Duration,
}

impl Kit {
    fn new(count: usize) -> Self {
        Self {
            shown: vec![[0; 3]; count],
            last: secs(0),
            longest: secs(0),
        }
    }
}

impl Fake for Kit {
    /// The seven bytes behind the comma are raw and may hold a line end.
    fn sight(&self) -> Vec<u8> {
        b"SK0127,\x01\x02\x0d\x0a\x05\x06\x07\r\n".to_vec()
    }
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        if bytes == b"Moni-A" {
            return vec![self.sight()];
        }
        if self.last > secs(0) {
            self.longest = self.longest.max(now - self.last);
        }
        self.last = now;
        let count = usize::from(u16::from_be_bytes([bytes[4], bytes[5]]));
        assert_eq!((&bytes[..4], bytes.len()), (&b"Ada\0"[..], 6 + 3 * count));
        self.shown = bytes[6..]
            .chunks(3)
            .map(|rgb| [rgb[0], rgb[1], rgb[2]])
            .collect();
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

#[test]
fn it_conforms() {
    conform::<Serial<Skydimo>, _>(|| Kit::new(3), &setup(3));
}

#[test]
fn a_frame_is_the_captured_one() {
    let colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
    let sent = first_frame::<Serial<Skydimo>, _>(Kit::new(3), &setup(3), &colours, 1.0);
    let expected = [0x41, 0x64, 0x61, 0, 0, 3, 255, 0, 0, 0, 255, 0, 0, 0, 255];
    assert_eq!(sent, [expected]);
}
