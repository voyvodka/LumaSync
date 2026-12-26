//! The brands on USB under the host, each over a device that is made up. What they say and mean is
//! checked in the crate; here it is that they get there.

use std::sync::{Arc, Mutex};

use lights::driver::{End, Setup};
use lights::life::{State, Want};

use super::super::hid::Listed;
use super::super::{Key, LightSpec, Place, Plug};
use super::fakes::picture;
use super::plugged::{host, wish, System};
use crate::test_wait::{wait_until, FAR_OFF};

type Shared<T> = Arc<Mutex<T>>;

fn plugs(
    system: &System,
    (vid, pid): (u16, u16),
    usage: (u16, u16),
) -> Arc<super::plugged::Device> {
    system.plugs(Listed {
        path: "usb".to_string(),
        plug: Plug {
            vid,
            pid,
            serial: None,
            location: Some("1".to_string()),
        },
        usage,
        name: None,
    })
}

fn spec(brand: &str, part: u16, zones: Option<u16>) -> LightSpec {
    LightSpec {
        id: format!("{brand} {part}"),
        brand: brand.to_string(),
        place: Place::Hid("usb".to_string()),
        identity: None,
        plug: None,
        key: Key::none(),
        setup: Setup {
            part,
            zones,
            ..Setup::default()
        },
    }
}

/// The strip of 48 zones, on and at brightness 80.
#[derive(Default)]
struct Strip {
    /// The message that is coming, in reports of 64 bytes.
    coming: Vec<u8>,
    level: u8,
    zones: Vec<u8>,
}

impl Strip {
    fn hears(&mut self, report: &[u8]) -> Option<Vec<u8>> {
        assert_eq!((report.len(), report[0]), (65, 0), "64 bytes behind a zero");
        self.coming.extend(&report[1..]);
        let length = 3 + usize::from(u16::from_be_bytes([self.coming[1], self.coming[2]]));
        if self.coming.len() < length {
            return None;
        }
        let message = std::mem::take(&mut self.coming);
        let value = &message[3..length];
        let told = match message[0] {
            0x02 => {
                self.zones = value.to_vec();
                vec![]
            }
            0x03 => vec![48],
            0x06 => vec![1],
            0x08 => vec![self.level],
            0x09 => {
                self.level = value[0];
                vec![]
            }
            0x0C => b"NL82K2".to_vec(),
            _ => vec![],
        };
        let mut answer = vec![0x80 | message[0], 0, told.len() as u8 + 1, 0];
        answer.extend(told);
        answer.resize(64, 0);
        Some(answer)
    }
}

#[test]
fn a_nanoleaf_strip_says_what_it_is_is_lit_and_gets_its_brightness_back() {
    let system = Arc::<System>::default();
    let device = plugs(&system, (0x37FA, 0x8202), (0xFF00, 1));
    let strip = Shared::<Strip>::default();
    strip.lock().unwrap().level = 80;
    let hears = Arc::clone(&strip);
    *device.answers.lock().unwrap() =
        Some(Box::new(move |report| hears.lock().unwrap().hears(report)));
    let (host, _) = host(&system, FAR_OFF);

    let looked = host.probe(spec("nanoleaf_usb", 0, None)).waits().unwrap();
    let model = looked.met.and_then(|met| met.model);
    assert_eq!(model.as_deref(), Some("NL82K2"));
    assert_eq!(looked.facts.unwrap().shape.zones(), 48);
    let asks = |report: &Vec<u8>| [0x03, 0x06, 0x08, 0x0C].contains(&report[1]);
    assert!(device.did().iter().all(asks), "a probe changes nothing");

    let light = host.add(spec("nanoleaf_usb", 0, None)).expect("a thread");
    light.slot.wish(wish(Want::Lit, 1));
    light.slot.put(1, &mut picture(255, 48));
    wait_until("it is lit", || light.report().state == State::Lit);
    wait_until("all of it shines", || {
        let strip = strip.lock().unwrap();
        strip.zones.len() == 3 * 48 && strip.zones.iter().all(|byte| *byte > 100)
    });
    assert_eq!(strip.lock().unwrap().level, 255);
    host.quit(FAR_OFF);
    assert_eq!(strip.lock().unwrap().level, 80);
}

#[test]
fn the_two_headers_of_an_asus_board_are_found_and_lit_beside_each_other() {
    let system = Arc::<System>::default();
    let device = plugs(&system, (0x0B05, 0x19AF), (0xFF72, 0x00A1));
    let shows = Shared::<[u8; 2]>::default();
    let (lit, mut asked) = (Arc::clone(&shows), 0);
    *device.answers.lock().unwrap() = Some(Box::new(move |report| {
        assert_eq!((report.len(), report[0]), (65, 0xEC));
        let mut answer = vec![0; 65];
        answer[0] = 0xEC;
        match report[1] {
            0xB0 => (answer[1], answer[6]) = (0x30, 2),
            0x31 => {
                asked = report[2];
                return None;
            }
            0xB1 => {
                (answer[1], answer[2]) = (0x31, asked);
                answer[3] = [0x20, 0x21, 0][usize::from(asked.min(2))];
            }
            0x40 => {
                lit.lock().unwrap()[usize::from(report[2] & 0x0F)] = report[5];
                return None;
            }
            _ => return None,
        }
        Some(answer)
    }));
    let (host, _) = host(&system, FAR_OFF);
    let parts = host.parts(spec("asus", 0, None)).waits().unwrap();
    assert_eq!(parts.len(), 2);

    let lights = [0, 1].map(|part| {
        let light = host.add(spec("asus", part, Some(1))).expect("a thread");
        light.slot.wish(wish(Want::Lit, 1));
        light
            .slot
            .put(1, &mut picture([255, 128][usize::from(part)], 1));
        light
    });
    wait_until("each shows its own", || {
        *shows.lock().unwrap() == [255, 128]
    });
    let state = lights.each_ref().map(|light| light.report().state);
    assert_eq!(state, [State::Lit; 2]);
    host.quit(FAR_OFF);
}

/// What an IT5711 board was told, by the first byte behind the report's id.
#[derive(Default)]
struct Fusion {
    asked: u8,
    counts: [u8; 3],
    effects_off: u8,
    is_a_lamp_array: bool,
    /// The first byte of each header's strip.
    shows: [u8; 4],
}

impl Fusion {
    fn hears(&mut self, report: &[u8]) {
        assert_eq!((report.len(), report[0]), (64, 0xCC));
        match report[1] {
            0x34 => self.counts = [report[2], report[3], report[4]],
            0x32 => self.effects_off = report[2],
            0x48 => self.is_a_lamp_array = report[2] > 0,
            asked @ (0x60 | 0x61) => self.asked = asked,
            other => {
                let header = [0x58, 0x59, 0x62, 0x63].iter().position(|of| *of == other);
                if let (Some(header), [0, 0]) = (header, &report[2..4]) {
                    self.shows[header] = report[5];
                }
            }
        }
    }

    fn says(&self) -> Vec<u8> {
        let mut answer = vec![0; 64];
        answer[0] = 0xCC;
        if self.asked == 0x60 {
            answer[8..11].copy_from_slice(&self.counts);
            answer[11] = 0x02;
        }
        answer
    }
}

#[test]
fn the_last_of_four_gigabyte_headers_is_lit_and_the_board_given_back() {
    let system = Arc::<System>::default();
    let device = plugs(&system, (0x048D, 0x5711), (0xFF89, 0x00CC));
    let board = Shared::<Fusion>::default();
    board.lock().unwrap().counts = [0x44; 3];
    let (hears, says) = (Arc::clone(&board), Arc::clone(&board));
    *device.answers.lock().unwrap() = Some(Box::new(move |report| {
        hears.lock().unwrap().hears(report);
        None
    }));
    *device.features.lock().unwrap() = Some(Box::new(move |_| says.lock().unwrap().says()));
    let (host, _) = host(&system, FAR_OFF);
    let parts = host.parts(spec("gigabyte", 0, None)).waits().unwrap();
    let names: Vec<_> = parts.into_iter().filter_map(|part| part.name).collect();
    assert_eq!(names, ["D_LED1", "D_LED2", "D_LED3", "D_LED4"]);

    let light = host.add(spec("gigabyte", 3, Some(20))).expect("a thread");
    light.slot.wish(wish(Want::Lit, 1));
    light.slot.put(1, &mut picture(255, 20));
    wait_until("it shines", || board.lock().unwrap().shows[3] == 255);
    let (counts, off) = {
        let board = board.lock().unwrap();
        (board.counts, board.effects_off)
    };
    assert_eq!(
        (counts, off),
        ([0x44, 0x04, 0x44], 0x10),
        "its own half alone"
    );
    assert!(device.did().iter().all(|did| did.starts_with(b"feature ")));

    light.slot.wish(wish(Want::Left(End::PutBack), 2));
    wait_until("it is as it was", || light.report().at_rest);
    let board = board.lock().unwrap();
    assert_eq!((board.counts, board.effects_off), ([0x44; 3], 0));
}
