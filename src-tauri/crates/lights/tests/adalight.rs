mod today;

use lights::driver::*;
use lights::drivers::adalight::Adalight;
use lights::kit::Serial;
use lights::rounding::NEUTRAL;
use lights::sim::*;

struct Strip(Vec<[u8; 3]>);

impl Fake for Strip {
    fn hear(&mut self, _: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        assert_eq!(bytes[5], bytes[3] ^ bytes[4] ^ 0x55);
        let count = usize::from(u16::from_be_bytes([bytes[3], bytes[4]])) + 1;
        assert_eq!(bytes.len(), 6 + 3 * count);
        self.0 = bytes[6..]
            .chunks(3)
            .map(|rgb| [rgb[0], rgb[1], rgb[2]])
            .collect();
        vec![]
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        self.0.clone()
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

fn setup(count: usize) -> Setup {
    Setup {
        zones: Some(count as u16),
        // Its frame has no fourth byte: a strip with a white LED gets three all the same.
        white: Some(NEUTRAL),
        ..Setup::default()
    }
}

#[test]
fn it_conforms() {
    conform::<Serial<Adalight>, _>(|| Strip(vec![[0; 3]; 5]), &setup(5));
}

#[test]
fn its_bytes_are_the_ones_of_today() {
    for count in [1, 60, 164, 256, 257, 300] {
        for order in [[0, 1, 2], [1, 0, 2], [2, 0, 1]] {
            let colours: Vec<[u8; 3]> = (0..count)
                .map(|led| [led, led * 3, led * 7].map(|v| (v % 256) as u8))
                .collect();
            let setup = Setup {
                order: Some(order),
                ..setup(count)
            };
            let sent = |level| {
                first_frame::<Serial<Adalight>, _>(Strip(vec![]), &setup, &colours, level).remove(0)
            };
            let plan = today::EncoderPlan { order };
            for level in [0.0, 1.0] {
                let expected = today::encode_adalight_packet(level, &colours, &plan);
                assert_eq!(sent(level), expected);
            }
            // The brightness is in the light before it is rounded, so a half may fall the other way.
            let half = today::encode_adalight_packet(0.5, &colours, &plan);
            let apart = sent(0.5).iter().zip(half).map(|(a, b)| a.abs_diff(b)).max();
            assert!(apart <= Some(1), "{apart:?}");
        }
    }
}
