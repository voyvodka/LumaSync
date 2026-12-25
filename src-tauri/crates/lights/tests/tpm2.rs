use lights::driver::*;
use lights::drivers::tpm2::Tpm2;
use lights::kit::Serial;
use lights::sim::*;

/// Reads the frame as the protocol says, or as WLED does. Both have as many LEDs as they have.
struct Strip {
    shown: Vec<[u8; 3]>,
    wled: bool,
}

impl Strip {
    fn new(count: usize, wled: bool) -> Self {
        Self {
            shown: vec![[9; 3]; count],
            wled,
        }
    }
}

/// How many LEDs WLED reads: each length byte divided by itself.
fn wled_count(high: u8, low: u8) -> usize {
    usize::from(high) * 256 / 3 + usize::from(low) / 3
}

impl Fake for Strip {
    fn hear(&mut self, _: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        let [0xC9, 0xDA, high, low, rest @ ..] = bytes else {
            panic!("no TPM2 frame");
        };
        let (end, data) = rest.split_last().unwrap();
        assert_eq!(*end, 0x36);
        assert_eq!(data.len(), usize::from(u16::from_be_bytes([*high, *low])));
        let read = if self.wled {
            let count = wled_count(*high, *low);
            // The rest is read as commands: 0xB0 to 0xB7 change its speed.
            assert!(data[3 * count..].iter().all(|byte| *byte == 0));
            &data[..3 * count]
        } else {
            data
        };
        for (shown, rgb) in self.shown.iter_mut().zip(read.chunks(3)) {
            *shown = [rgb[0], rgb[1], rgb[2]];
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

fn setup(count: usize) -> Setup {
    Setup {
        zones: Some(count as u16),
        ..Setup::default()
    }
}

fn first(count: usize, colours: &[[u8; 3]]) -> Vec<u8> {
    first_frame::<Serial<Tpm2>, _>(Strip::new(0, false), &setup(count), colours, 1.0).remove(0)
}

#[test]
fn it_conforms() {
    conform::<Serial<Tpm2>, _>(|| Strip::new(5, false), &setup(5));
    conform::<Serial<Tpm2>, _>(|| Strip::new(100, true), &setup(100));
}

/// Red, blue; and 290 LEDs in green, red, blue, whose 870 bytes need the length's high byte.
#[test]
fn frames_are_laid_out_as_the_protocol_says() {
    let two = first(2, &[[255, 0, 0], [0, 0, 255]]);
    assert_eq!(two, [0xC9, 0xDA, 0, 6, 255, 0, 0, 0, 0, 255, 0x36]);

    let mut colours = [[0; 3]; 290];
    (colours[0], colours[289]) = ([10, 20, 30], [40, 50, 60]);
    let grb = Setup {
        order: Some([1, 0, 2]),
        ..setup(290)
    };
    let strip = Strip::new(0, false);
    let sent = first_frame::<Serial<Tpm2>, _>(strip, &grb, &colours, 1.0).remove(0);
    let mut expected = vec![0xC9, 0xDA, 0x03, 0x66, 20, 10, 30];
    expected.resize(4 + 867, 0);
    expected.extend([50, 40, 60, 0x36]);
    assert_eq!(sent, expected);
}

/// 100 LEDs are 300 bytes: 85 and 14 in WLED, and the last LED's colours were commands. `B6`, a blue of
/// 182, would have set it to a million baud.
#[test]
fn no_colour_is_read_as_a_command() {
    assert_eq!(wled_count(1, 44), 99);
    for count in 1..=1000 {
        let sent = first(count, &vec![[0, 0, 0xB6]; count]);
        let mut strip = Strip::new(count, true);
        strip.hear(secs(1), &sent);
        assert_eq!(strip.shown, vec![[0, 0, 0xB6]; count], "{count} LEDs");
        assert!(sent.len() <= 5 + 3 * (count + 1));
    }
}
