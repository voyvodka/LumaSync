//! The frames the app's own strips are sent, from the files beside this one, which the app writes and is
//! held to itself (`led_output/driver_frames_tests.rs`). `HEAD` there says what a line means.
#![allow(dead_code)]
use lights::driver::*;
use lights::lane::{Lane, Picture};
use lights::rounding::Rounding;
use lights::sim::{Fake, World};

struct Shown {
    light: Vec<[f32; 3]>,
    packets: Vec<Vec<u8>>,
}

/// One strip and what it was sent, picture after picture.
struct Strip {
    says: String,
    setup: Setup,
    level: f32,
    rounding: Rounding,
    shown: Vec<Shown>,
}

impl Strip {
    fn of(says: &str) -> Self {
        let mut strip = Self {
            says: says.to_owned(),
            setup: Setup::default(),
            level: 1.0,
            rounding: Rounding::Drawn,
            shown: vec![],
        };
        for (name, value) in says.split(' ').filter_map(|word| word.split_once('=')) {
            match (name, value) {
                ("rounding", "shared") => strip.rounding = Rounding::Shared,
                ("rounding", "alone") => strip.rounding = Rounding::Alone,
                ("rounding", "drawn") | ("white", "") | ("format", "ddp") => {}
                ("format", "drgb") => strip.setup.variant = Some(Variant::Drgb),
                ("level", level) => strip.level = level.parse().unwrap(),
                ("white", tone) => {
                    let tone: Vec<f32> = tone.split(',').map(|v| v.parse().unwrap()).collect();
                    strip.setup.white = Some(tone.try_into().unwrap());
                }
                ("order", order) => {
                    let order: Vec<usize> = order.bytes().map(|b| usize::from(b - b'0')).collect();
                    strip.setup.order = Some(order.try_into().unwrap());
                }
                other => panic!("{other:?}"),
            }
        }
        strip
    }
}

fn hex(text: &str) -> Vec<u8> {
    let digits = text.as_bytes().chunks(2);
    digits
        .map(|two| u8::from_str_radix(std::str::from_utf8(two).unwrap(), 16).unwrap())
        .collect()
}

fn strips(file: &str) -> Vec<Strip> {
    let mut strips: Vec<Strip> = vec![];
    for line in file.lines() {
        let (word, text) = line.split_once(' ').unwrap();
        let light = match word {
            "strip" => {
                strips.push(Strip::of(text));
                continue;
            }
            "sent" => {
                let shown = &mut strips.last_mut().unwrap().shown;
                shown.last_mut().unwrap().packets.push(hex(text));
                continue;
            }
            "light" => hex(text)
                .chunks(12)
                .map(|led| {
                    let float = |at: usize| f32::from_be_bytes(led[at..at + 4].try_into().unwrap());
                    [float(0), float(4), float(8)]
                })
                .collect(),
            "on" => text
                .bytes()
                .map(|lit| [1, 2, 4].map(|channel| f32::from(u8::from((lit - b'0') & channel > 0))))
                .collect(),
            "#" | "pace" => continue,
            other => panic!("{other}"),
        };
        let packets = vec![];
        strips
            .last_mut()
            .unwrap()
            .shown
            .push(Shown { light, packets });
    }
    strips
}

/// The driver sends every strip of `file` what the app sends it, bit for bit.
pub fn is_what_the_app_sends<D: Driver, F: Fake>(file: &str, fake: impl Fn() -> F) {
    let strips = strips(file);
    assert!(strips.len() > 5);
    for strip in strips {
        let setup = Setup {
            zones: Some(strip.shown[0].light.len() as u16),
            ..strip.setup
        };
        let look = D::look(&mut World::new(fake()), &setup).unwrap();
        let mut lane = Lane::<D>::new(look, 0, ms(0));
        for (at, shown) in strip.shown.iter().enumerate() {
            let now = secs(at as u64);
            let picture = Picture {
                level: strip.level,
                rounding: strip.rounding,
                ..Picture::drawn(&shown.light)
            };
            lane.post(&picture, now);
            let sent = lane.step(now).0.packets();
            assert_eq!(sent, shown.packets, "{}, picture {at}", strip.says);
        }
    }
}

/// What the app keeps between two frames, and how long after one its board is deaf.
pub fn is_the_apps_pace<D: Driver, F: Fake>(file: &str, fake: impl Fn() -> F) {
    let paces = file.lines().filter_map(|line| line.strip_prefix("pace "));
    let mut count = 0;
    for pace in paces {
        let numbers: Vec<u64> = pace.split(' ').map(|n| n.parse().unwrap()).collect();
        let [baud, leds, bytes, gap, shows] = numbers[..] else {
            panic!("{pace}");
        };
        let setup = Setup {
            zones: Some(leds as u16),
            baud: Some(baud as u32),
            ..Setup::default()
        };
        let look = D::look(&mut World::new(fake()), &setup).unwrap();
        assert_eq!(look.pace.gap, Duration::from_nanos(gap), "{pace}");
        let mut lane = Lane::<D>::new(look, 0, ms(0));
        lane.post(&Picture::drawn(&vec![[1.0; 3]; leds as usize]), ms(0));
        let out = lane.step(ms(0)).0;
        assert_eq!(out.packets()[0].len() as u64, bytes);
        assert_eq!(out.rests(), Duration::from_nanos(shows), "{pace}");
        count += 1;
    }
    assert!(count >= 4);
}
