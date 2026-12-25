mod today;

use lights::driver::*;
use lights::drivers::lumasync::LumaSync;
use lights::kit::{wire_time, Serial};
use lights::lane::Picture;
use lights::rounding::NEUTRAL;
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

fn colours(count: usize) -> Vec<[u8; 3]> {
    (0..count)
        .map(|led| [led, led * 3, led * 7].map(|v| (v % 256) as u8))
        .collect()
}

#[test]
fn its_bytes_are_the_ones_of_today() {
    for count in [1, 2, 60, 164, 300] {
        for order in [[0, 1, 2], [1, 0, 2], [2, 1, 0], [1, 2, 0]] {
            for level in [0.0, 0.1, 0.5, 1.0] {
                let sent = |white: bool| {
                    let setup = Setup {
                        white: white.then_some(NEUTRAL),
                        order: Some(order),
                        ..setup(count)
                    };
                    let colours = colours(count);
                    first_frame::<Serial<LumaSync>, _>(Strip::new(1), &setup, &colours, level)
                };
                let swap = |rgb: [u8; 3]| order.map(|channel| rgb[channel]);
                let three = today::lumasync_v1_frame(level, &colours(count), swap);
                assert_eq!(sent(false), [three]);
                let four = today::lumasync_v1_frame(level, &colours(count), |rgb| {
                    today::extract_rgbw(swap(rgb))
                });
                assert_eq!(sent(true), [four]);
            }
        }
    }
}

#[test]
fn a_cable_is_as_slow_as_it_is_today() {
    for count in [1, 60, 164, 1000] {
        let look = Serial::<LumaSync>::look(&mut World::new(Strip::new(1)), &setup(count)).unwrap();
        assert_eq!(look.pace.gap, today::link_pacing(6 + 3 * count));
    }
    assert!(wire_time(498, 1_000_000) < ms(6));
}

/// Black is as long as the last picture was: a layout that grew while the strip was lit does not
/// leave its end alight, and one that shrank neither.
#[test]
fn an_off_is_as_long_as_the_last_picture() {
    let mut world = World::new(Strip::new(60));
    let mut opened = open::<Serial<LumaSync>, _>(&mut world, &setup(60)).unwrap();
    world.stream(&mut opened.lane, ms(200), |_| Some(vec![[1.0; 3]; 60]));
    close(&mut world, opened, End::Dark).unwrap();
    assert_eq!(world.fake.0, vec![[0; 3]; 60]);
}

#[test]
fn a_quit_sends_nothing() {
    let mut world = World::new(Strip::new(5));
    let opened = open::<Serial<LumaSync>, _>(&mut world, &setup(5)).unwrap();
    close(&mut world, opened, End::PutBack).unwrap();
    assert!(world.sent.is_empty());
}

/// The system takes a frame only when the wire has, and a little later: the pace stays the cable's.
#[test]
fn a_write_as_long_as_the_wire_does_not_halve_the_pace() {
    let mut world = World::new(Strip::new(164));
    let mut opened = open::<Serial<LumaSync>, _>(&mut world, &setup(164)).unwrap();
    world.write_time = opened.pace.gap + ms(1);
    world.stream(&mut opened.lane, secs(10), |now| {
        Some(picture(164, now.as_millis() as usize / 8).0)
    });
    assert!(world.sent.len() > 200, "{} in 10 s", world.sent.len());
}

/// 164 LEDs on a cable that is really busy, a picture every 50 ms.
#[test]
fn a_moving_picture_on_a_cable_is_not_late() {
    let mut world = World::new(Strip::new(164));
    let mut opened = open::<Serial<LumaSync>, _>(&mut world, &setup(164)).unwrap();
    let lane = &mut opened.lane;
    let (mut waits, mut posted, mut frame, mut next, mut free) = (vec![], None, 0, 0, ms(0));
    for now in 0..30_000 {
        if now == next {
            frame += 1;
            next = frame * 50 + frame * 7 % 5;
            posted = Some(now);
            lane.post(
                &Picture::drawn(&[[(frame % 200) as f32 / 255.0; 3]; 164]),
                ms(now),
            );
        }
        if let Some(packet) = lane.step(ms(now)).0.packets().first() {
            assert!(ms(now) >= free, "sent into a busy cable");
            free = ms(now) + today::link_pacing(packet.len()) * 100 / 102;
            waits.extend(posted.take().map(|posted| now - posted));
        }
    }
    waits.sort();
    let (middle, high) = (waits[waits.len() / 2], waits[waits.len() * 95 / 100]);
    assert!(middle <= 3 && high <= 10, "middle {middle} ms, 95th {high}");
}
