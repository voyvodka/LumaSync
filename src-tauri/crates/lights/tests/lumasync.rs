mod today;

use lights::driver::*;
use lights::drivers::lumasync::LumaSync;
use lights::kit::Serial;
use lights::sim::*;

/// Shows whole frames and drops everything else.
struct Strip(Vec<[u8; 3]>);

impl Strip {
    fn new(count: usize) -> Self {
        Self(vec![[0; 3]; count])
    }
}

impl Fake for Strip {
    fn hear(&mut self, _: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        assert_eq!(bytes.iter().fold(0, |sum, byte| sum ^ byte), 0);
        self.0 = bytes[5..bytes.len() - 1]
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
        ..Setup::default()
    }
}

#[test]
fn it_conforms() {
    conform::<Serial<LumaSync>, _>(|| Strip::new(5), &setup(5));
}

const TODAY: &str = include_str!("today/lumasync.txt");

#[test]
fn its_bytes_are_the_ones_of_today() {
    today::is_what_the_app_sends::<Serial<LumaSync>, _>(TODAY, || Strip::new(1));
}
