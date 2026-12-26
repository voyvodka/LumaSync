mod today;

use lights::driver::*;
use lights::drivers::wled::Wled;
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
fn its_bytes_are_the_ones_of_today() {
    today::is_what_the_app_sends::<Wled, _>(include_str!("today/wled.txt"), Panel::new);
}
