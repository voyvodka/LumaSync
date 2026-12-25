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

const TODAY: &str = include_str!("today/adalight.txt");

#[test]
fn its_bytes_are_the_ones_of_today() {
    today::is_what_the_app_sends::<Serial<Adalight>, _>(TODAY, || Strip(vec![]));
}

#[test]
fn its_pace_is_the_one_of_today_at_every_speed() {
    today::is_the_apps_pace::<Serial<Adalight>, _>(TODAY, || Strip(vec![]));
}

/// The system takes a frame only when the wire has, and later than the speed says. A board above the
/// default speed is deaf until it has shown it, counted from there.
#[test]
fn a_board_is_not_spoken_to_while_it_shows_a_frame() {
    for (baud, shows) in [(500_000, Duration::from_micros(5220)), (115_200, ms(0))] {
        let setup = Setup {
            baud: Some(baud),
            ..setup(164)
        };
        let mut world = World::new(Strip(vec![[0; 3]; 164]));
        let mut opened = open::<Serial<Adalight>, _>(&mut world, &setup).unwrap();
        world.write_time = opened.pace.gap + ms(1);
        let written = world.write_time;
        world.stream(&mut opened.lane, secs(5), |now| {
            Some(picture(164, now.as_millis() as usize / 8).0)
        });
        let sent = &world.sent;
        assert!(sent.len() > 90, "{} in 5 s", sent.len());
        for pair in sent.windows(2) {
            assert!(pair[1].0 >= pair[0].0 + written + shows, "{baud}: {pair:?}");
        }
    }
}
