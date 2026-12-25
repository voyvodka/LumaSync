mod today;

use std::sync::atomic::AtomicU8;

use lights::driver::*;
use lights::drivers::wled::Wled;
use lights::lane::{Lane, Picture};
use lights::shape::CountFrom;
use lights::sim::*;
use serde_json::{json, Value};

/// A panel of 30 LEDs that keeps what it has and drops what lies past its end.
struct Panel {
    on: bool,
    shown: Vec<[u8; 3]>,
    /// The last frame: it leaves the stream two seconds after it.
    last: Option<Duration>,
    busy: bool,
}

impl Panel {
    fn new() -> Self {
        Self {
            on: true,
            shown: vec![[0; 3]; 30],
            last: None,
            busy: false,
        }
    }
}

impl Fake for Panel {
    fn sight(&self) -> Vec<u8> {
        b"name=Desk\nmac=A0B1C2D3E4F5".to_vec()
    }
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>> {
        self.last = Some(now);
        let word = |at: usize| usize::from(u16::from_be_bytes([bytes[at], bytes[at + 1]]));
        let (first, data) = match bytes[0] {
            2 => (0, &bytes[2..]),
            4 => (word(2), &bytes[4..]),
            _ => {
                assert!((1..=15).contains(&bytes[1]), "WLED reads four bits");
                assert_eq!(word(8), bytes.len() - 10);
                ((word(4) << 16 | word(6)) / 3, &bytes[10..])
            }
        };
        for (at, rgb) in data.chunks(3).enumerate() {
            if let Some(led) = self.shown.get_mut(first + at) {
                *led = [rgb[0], rgb[1], rgb[2]];
            }
        }
        vec![]
    }
    fn request(&mut self, now: Duration, request: &Request) -> (u16, Value) {
        if self.busy {
            return (503, Value::Null);
        }
        match (request.path, &request.body) {
            ("/json/state", Some(body)) => {
                assert_eq!(body, &json!({ "on": false }));
                self.on = false;
                (200, json!({ "success": true }))
            }
            ("/json/info", None) => (
                200,
                json!({
                    "leds": { "count": self.shown.len() },
                    "mac": "a0b1c2d3e4f5", "name": "Desk", "live": self.last.is_some_and(|last| now < last + secs(2)),
                }),
            ),
            other => panic!("{other:?}"),
        }
    }
    fn shows(&self) -> Vec<[u8; 3]> {
        self.shown.clone()
    }
    fn restart(&mut self) {
        self.last = None;
    }
    fn tells_a_person(&self, _: u8) -> bool {
        false
    }
}

fn drgb() -> Setup {
    Setup {
        variant: Some(Variant::Drgb),
        ..Setup::default()
    }
}

#[test]
fn it_conforms() {
    conform::<Wled, _>(Panel::new, &Setup::default());
    conform::<Wled, _>(Panel::new, &drgb());
}

#[test]
fn the_reference_is_what_the_app_sends() {
    today::is_what_the_app_sends();
}

fn colours(count: usize, frame: usize) -> Vec<[u8; 3]> {
    (0..count)
        .map(|led| [led + frame, led * 3 + frame, led * 7].map(|v| (v % 256) as u8))
        .collect()
}

#[test]
fn its_bytes_are_the_ones_of_today() {
    for realtime in [false, true] {
        for count in [1, 3, 164, 480, 481, 489, 490, 491, 1000, 1500] {
            let setup = Setup {
                zones: Some(count as u16),
                variant: realtime.then_some(Variant::Drgb),
                ..Setup::default()
            };
            let look = Wled::look(&mut World::new(Panel::new()), &setup).unwrap();
            let mut lane = Lane::<Wled>::new(look, 0, ms(0));
            let (sequence, mut buffer) = (AtomicU8::new(1), vec![]);
            // Enough for the number to go round more than once.
            for frame in 0..40 {
                let colours = colours(count, frame);
                let mut expected: Vec<Vec<u8>> = vec![];
                let keep = |_: usize, _: usize, bytes: &[u8]| {
                    expected.push(bytes.to_vec());
                    Ok::<(), String>(())
                };
                if realtime {
                    today::for_each_realtime_packet(&colours, &mut buffer, keep).unwrap();
                } else {
                    today::for_each_ddp_packet(&colours, &sequence, &mut buffer, keep).unwrap();
                }
                let light: Vec<[f32; 3]> = colours
                    .iter()
                    .map(|rgb| rgb.map(|v| f32::from(v) / 255.0))
                    .collect();
                let now = secs(frame as u64);
                lane.post(&Picture::drawn(&light), now);
                let sent = lane.step(now).0.packets();
                assert_eq!(sent, expected, "{count} LEDs, realtime {realtime}");
            }
        }
    }
}

/// As soon as the strip has shown the last frame, but never faster than WLED takes them, and never
/// later than any other frame.
#[test]
fn a_new_picture_may_come_as_soon_as_the_strip_has_shown_the_last() {
    for (leds, closest) in [(60, 8), (300, 9), (500, 15), (1000, 16)] {
        let setup = Setup {
            zones: Some(leds),
            ..Setup::default()
        };
        let look = Wled::look(&mut World::new(Panel::new()), &setup).unwrap();
        assert_eq!(look.pace.closest, Some(ms(closest)), "{leds} LEDs");
    }
}

#[test]
fn each_format_goes_to_its_own_port() {
    let port = |setup| {
        let look = Wled::look(&mut World::new(Panel::new()), &setup).unwrap();
        look.port
    };
    assert_eq!(port(Setup::default()), None);
    assert_eq!(port(drgb()), Some(21324));
}

/// A controller that streams a long strip can be too busy to say more than that.
#[test]
fn a_busy_controller_is_there() {
    let count = |setup: &Setup| {
        let mut world = World::new(Panel::new());
        world.fake.busy = true;
        let look = Wled::look(&mut world, setup);
        look.map(|look| (look.shape.zones(), look.count_from))
    };
    let by_hand = Setup {
        zones: Some(12),
        ..Setup::default()
    };
    let known = Setup {
        known_zones: Some(30),
        ..Setup::default()
    };
    assert_eq!(count(&by_hand), Ok((12, CountFrom::User)));
    assert_eq!(count(&known), Ok((30, CountFrom::Device)));
    assert_eq!(count(&Setup::default()), Err(Trouble::Refused(503)));
}

#[test]
fn an_off_switches_it_off_and_a_quit_does_not() {
    for (end, on) in [(End::Dark, false), (End::PutBack, true)] {
        let mut world = World::new(Panel::new());
        let opened = open::<Wled, _>(&mut world, &Setup::default()).unwrap();
        close(&mut world, opened, end).unwrap();
        assert_eq!(world.fake.on, on);
    }
}
