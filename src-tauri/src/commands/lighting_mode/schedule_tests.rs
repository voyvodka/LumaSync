//! When each output is served, by the rules alone.

use std::time::{Duration, Instant};

use super::pacing::StripPace;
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
