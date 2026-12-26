//! When each output is served, by the rules alone.

use std::time::{Duration, Instant};

use super::pacing::StripPace;
use super::schedule::{OutputSchedule, Turn};
use super::usb_output::UsbOutputPlan;
use crate::commands::led_output::StripWire;
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};

const fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}

fn wled(leds: u16) -> StripPace {
    let plan = UsbOutputPlan::Wled(WledSinkConfig {
        ip: std::net::Ipv4Addr::LOCALHOST,
        port: 4048,
        led_count: leds,
        protocol: WledProtocol::Ddp,
    });
    StripPace::of(&plan, leds, StripWire::default())
}

fn usb(leds: u16) -> StripPace {
    let plan = UsbOutputPlan::Serial("COM1".into());
    StripPace::of(&plan, leds, StripWire::default())
}

/// A strip of 300 needs 9 ms to show a frame. One of 600 needs longer than its beat, which a
/// controller that drives it over several outputs keeps, so nothing goes ahead of that.
#[test]
fn a_new_picture_goes_ahead_of_the_beat_once_the_last_one_can_be_shown() {
    let start = Instant::now();
    for (leds, next) in [(100, 8), (300, 9), (600, 16)] {
        let mut strip = wled(leds);
        assert!(strip.take_turn(start));
        assert_eq!(strip.due(start), start + ms(16));
        strip.note_new_picture();
        let due = start + ms(next);
        assert_eq!(strip.due(start), due, "{leds} LEDs");
        assert!(!strip.take_turn(due - ms(1)));
        assert!(strip.take_turn(due));
        assert_eq!(strip.due(due), due + ms(16), "the beat goes on from there");
    }
}

/// The wire is still busy with the packet before, so one sent ahead would only wait in its slot.
#[test]
fn a_new_picture_does_not_go_ahead_on_a_serial_strip() {
    let start = Instant::now();
    let mut strip = usb(164);
    assert!(strip.take_turn(start));
    strip.note_new_picture();
    assert_eq!(strip.due(start), start + ms(45));
}

/// Runs the schedule as the loop does, each step where it asks for one, and says which strips went.
fn steps(
    schedule: &mut OutputSchedule,
    strips: &mut [StripPace],
    from: Instant,
    count: usize,
) -> Vec<(Duration, Vec<usize>)> {
    let mut now = from;
    (0..count)
        .map(|_| {
            now = now.max(schedule.next(strips.iter(), true, true, now));
            let turn = schedule.begin(now, true);
            schedule.take_hue_turn(now, turn, false);
            schedule.take_twin_turn(now, turn);
            let served = strips.iter_mut().enumerate();
            let served = served.filter_map(|(at, strip)| strip.serve(now, turn).then_some(at));
            (now - from, served.collect())
        })
        .collect()
}

/// Outputs of any beat are refreshed together, so that more of them wake nobody more often.
#[test]
fn outputs_at_rest_are_refreshed_in_one_step() {
    let start = Instant::now();
    let mut schedule = OutputSchedule::new(true);
    let mut strips = [wled(100), usb(164), usb(300)];
    let run = steps(&mut schedule, &mut strips, start, 40);

    // The strip of 300 has its last colours after two beats of 81 ms.
    let quiet = run.iter().position(|(at, _)| *at > ms(200)).unwrap();
    assert_eq!(run[quiet - 1].0, ms(162));
    for (n, (at, served)) in run[quiet..].iter().enumerate() {
        assert_eq!(*at, ms(162 + 500 * (n as u64 + 1)));
        assert_eq!(*served, [0, 1, 2]);
    }
    for strip in 0..3 {
        let finals = run[..quiet].iter().filter(|(_, on)| on.contains(&strip));
        assert_eq!(finals.count(), 3, "strip {strip}");
    }
}

/// The lights stop between two of the room's turns: the step that found them at rest was too early for
/// it, and the outputs have none for half a second.
#[test]
fn the_room_is_told_once_where_the_lights_came_to_rest() {
    let every = ms(66);
    let start = Instant::now();
    let mut schedule = OutputSchedule::new(true);
    let moving = schedule.begin(start, false);
    assert!(schedule.take_room_turn(start, moving, every));
    assert_eq!(schedule.room_due(|| start), None, "the next step serves it");

    let rests = schedule.begin(start + ms(45), true);
    assert!(!schedule.take_room_turn(start + ms(45), rests, every));
    let due = schedule
        .room_due(|| start + ms(45))
        .expect("it is owed one");
    assert_eq!(due, start + every);

    assert!(schedule.take_room_turn(due, Turn::AT_REST, every));
    assert_eq!(schedule.room_due(|| due), None);
    assert!(!schedule.take_room_turn(due + every, Turn::AT_REST, every));
}

#[test]
fn a_change_at_rest_puts_every_output_back_on_its_beat() {
    let start = Instant::now();
    let mut schedule = OutputSchedule::new(true);
    let mut strips = [wled(100), usb(164)];
    let rested = steps(&mut schedule, &mut strips, start, 20)
        .pop()
        .unwrap()
        .0;

    let changed = start + rested + ms(100);
    schedule.stir(strips.iter_mut());

    let next = steps(&mut schedule, &mut strips, changed, 1);
    assert_eq!(next, [(ms(0), vec![0, 1])]);
}
