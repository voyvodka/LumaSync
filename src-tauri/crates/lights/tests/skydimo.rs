use lights::driver::*;
use lights::drivers::skydimo::Skydimo;
use lights::kit::Serial;
use lights::shape::CountFrom;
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
fn a_still_picture_never_goes_dark() {
    let mut world = World::new(Kit::new(3));
    let mut opened = open::<Serial<Skydimo>, _>(&mut world, &setup(3)).unwrap();
    world.stream(&mut opened.lane, secs(20), |_| Some(vec![[1.0; 3]; 3]));
    assert!(world.fake.longest < secs(1), "{:?}", world.fake.longest);
}

#[test]
fn a_frame_is_the_captured_one() {
    let colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];
    let sent = first_frame::<Serial<Skydimo>, _>(Kit::new(3), &setup(3), &colours, 1.0);
    let expected = [0x41, 0x64, 0x61, 0, 0, 3, 255, 0, 0, 0, 255, 0, 0, 0, 255];
    assert_eq!(sent, [expected]);
}

#[test]
fn a_long_strip_fills_both_count_bytes() {
    let sent = first_frame::<Serial<Skydimo>, _>(Kit::new(256), &setup(256), &[[0; 3]; 256], 1.0);
    assert_eq!(sent[0][4..6], [1, 0]);
}

#[test]
fn only_a_kit_that_says_so_is_opened() {
    struct Printer;
    impl Fake for Printer {
        fn hear(&mut self, _: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
            assert_eq!(bytes, b"Moni-A", "a frame was sent to a printer");
            vec![b"echo:Unknown command: \"Moni-A\"\nok\n".to_vec()]
        }
        fn shows(&self) -> Vec<[u8; 3]> {
            vec![]
        }
        fn tells_a_person(&self, _: u8) -> bool {
            false
        }
    }
    let opened = open::<Serial<Skydimo>, _>(&mut World::new(Printer), &setup(3));
    assert_eq!(opened.err(), Some(Trouble::Silent));
}

/// The maker's program counts the LEDs of each model. A strip that was cut, or a model that is newer than
/// the table, is counted by hand.
#[test]
fn its_model_brings_its_count() {
    struct Says(&'static [u8]);
    impl Fake for Says {
        fn hear(&mut self, _: Duration, _: &[u8]) -> Vec<Vec<u8>> {
            vec![self.0.to_vec()]
        }
        fn shows(&self) -> Vec<[u8; 3]> {
            vec![]
        }
        fn tells_a_person(&self, _: u8) -> bool {
            false
        }
    }
    let read = |says: &'static [u8], zones| {
        let setup = Setup {
            zones,
            ..Setup::default()
        };
        let look = Serial::<Skydimo>::look(&mut World::new(Says(says)), &setup)?;
        let model = look.met.and_then(|met| met.model);
        Ok((model.unwrap(), look.shape.zones(), look.count_from))
    };
    let sk0124 = b"SK0124,\x01\x02\x0d\x0a\xFF\x06\x07\r\n";
    let named = || "SK0124".to_owned();
    assert_eq!(read(sk0124, None), Ok((named(), 54, CountFrom::Table)));
    assert_eq!(read(sk0124, Some(40)), Ok((named(), 40, CountFrom::User)));
    let by_hand = Err(Trouble::NeedsUser(UserStep::SetZoneCount));
    assert_eq!(read(b"SK0410,1234567\r\n", None), by_hand);
    assert_eq!(read(b"SK\xFF\xFF,", None), Err(Trouble::Silent));
}

/// A high DTR would reset an Arduino behind the same chip.
#[test]
fn its_port_opens_with_dtr_low() {
    let Seek::Serial([only]) = <Serial<Skydimo> as Driver>::CARD.seek else {
        panic!("one id");
    };
    assert!(!only.dtr);
}
