//! The serial send budget and the adaptive send gate, away from any worker.

use std::time::{Duration, Instant};

use lights::driver::{Driver, Link, Outcome, Request, Setup, Trouble};
use lights::drivers::wled::Wled;
use lights::lane::{Lane, Picture};
use serde_json::{json, Value};

use super::pacing::{
    capture_interval_for, AmbilightWorkerQualityState, SerialSendBudget, StripPace, StripRate,
};
use super::test_support::side_by_side;
use super::usb_output::UsbOutputPlan;
use crate::commands::ambilight_capture::DEFAULT_CAPTURE_INTERVAL;
use crate::commands::led_output::{
    link_pacing, FirmwareProfile, LedChipType, LedWhiteTone, StripWire, SERIAL_BAUD_RATES,
};
use crate::commands::runtime_quality::RuntimeQualityConfig;
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};
use crate::models::strip_tape::StripTape;

// -----------------------------------------------------------------------
// SerialSendBudget — the clamp to the link
// -----------------------------------------------------------------------

/// The worker's interval and the writer's wait are one number: a hair faster than
/// the writer, and every packet waits longer for it than the last.
#[test]
fn send_budget_never_sends_faster_than_the_writer_writes() {
    let v1 = [LedChipType::Ws2812bGrb, LedChipType::Sk6812Rgbw]
        .map(|chip| StripWire::of(FirmwareProfile::LumaSyncV1, chip));
    let adalight = SERIAL_BAUD_RATES.map(|baud| {
        StripWire::of(FirmwareProfile::Adalight, LedChipType::Ws2812bGrb)
            .with_saved(Some(baud), LedWhiteTone::default())
    });
    for leds in [1u16, 30, 60, 100, 200, 320, 1000, 4000] {
        for wire in v1.into_iter().chain(adalight) {
            let budget = SerialSendBudget::for_strip(leds, wire);
            let config = budget.into_quality_config();
            let controller = AmbilightWorkerQualityState::new(config.clone());
            let interval = controller.current_send_interval();
            let pace = link_pacing(budget.bytes_per_frame, wire.baud);
            assert!(
                interval >= pace,
                "leds={leds} {wire:?}: {interval:?} is below the writer's {pace:?}",
            );
            assert!(
                config.max_interval_ms >= config.min_interval_ms,
                "leds={leds} {wire:?}: max cap must never sit below the wire floor",
            );
        }
    }
}

/// The strip that ran at 22 frames a second is served at 60, and captured for at 30, and what the
/// telemetry says is said of the speed it runs at.
#[test]
fn a_saved_speed_reaches_the_beat_the_capture_and_the_telemetry() {
    let at = |baud| {
        let wire = StripWire::of(FirmwareProfile::Adalight, LedChipType::Ws2812bGrb)
            .with_saved(Some(baud), LedWhiteTone::default());
        let budget = SerialSendBudget::for_strip(164, wire);
        let interval =
            AmbilightWorkerQualityState::new(budget.into_quality_config()).current_send_interval();
        let capture = capture_interval_for(&[StripRate::Wire {
            wire_ms: budget.wire_ms,
        }]);
        let link = budget.link();
        assert_eq!(link.baud, baud);
        (
            interval.as_millis(),
            capture.as_millis(),
            link.max_fps.round(),
            link.constrained,
        )
    };
    assert_eq!(at(115_200), (45, 44, 23.0, true));
    assert_eq!(at(230_400), (28, 33, 37.0, false));
    assert_eq!(at(500_000), (16, 33, 66.0, false));
}

#[test]
fn send_budget_flags_every_overrun_however_small() {
    // 60 GRB LEDs: 186 B/frame, 16 ms requested vs 17 ms wire — the 16 ms
    // hard floor in the derive helper already overruns here.
    assert!(SerialSendBudget::for_strip(
        60,
        StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb)
    )
    .exceeds_link_budget());
    // 100 GRB LEDs: 27 ms requested vs 27 ms wire — exactly at budget.
    assert!(!SerialSendBudget::for_strip(
        100,
        StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb)
    )
    .exceeds_link_budget());
    let rgbw = SerialSendBudget::for_strip(
        100,
        StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Sk6812Rgbw),
    );
    assert_eq!(rgbw.bytes_per_frame, 406);
    assert_eq!(rgbw.wire_ms, 36);
    // 4000 LEDs: the 10 fps floor asks for 100 ms, the wire needs ~1.04 s.
    let long = SerialSendBudget::for_strip(
        4000,
        StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
    );
    assert!(long.exceeds_link_budget());
    assert_eq!(long.requested_ms, 100);
    assert_eq!(long.wire_ms, 1043);
}

#[test]
fn link_constrained_reports_degradation_not_rounding() {
    // A 60-LED strip is clamped by 1 ms (16 → 17) but still runs ~59 fps —
    // reporting that as a problem would cry wolf on the commonest setup.
    let common = SerialSendBudget::for_strip(
        60,
        StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
    );
    assert!(common.exceeds_link_budget());
    assert!(!common.is_link_constrained());

    // 200 LEDs runs at ~19 fps — genuinely degraded, worth telling the user.
    assert!(SerialSendBudget::for_strip(
        200,
        StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb)
    )
    .is_link_constrained());
    // Same LED count, opposite verdict: RGBW's extra byte per pixel drops
    // 100 LEDs from ~37.6 fps to ~28.4 fps.
    assert!(!SerialSendBudget::for_strip(
        100,
        StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb)
    )
    .is_link_constrained());
    assert!(SerialSendBudget::for_strip(
        100,
        StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Sk6812Rgbw)
    )
    .is_link_constrained());
}

#[test]
fn send_budget_lifts_the_default_cap_above_the_wire_floor() {
    // The 80 ms default `max_interval_ms` would otherwise clamp a long
    // strip's interval BELOW its physical floor — permanent backpressure
    // against the 500 ms serial write timeout.
    let default_cap = RuntimeQualityConfig::default().max_interval_ms;
    assert_eq!(default_cap, 80);

    let long = SerialSendBudget::for_strip(
        4000,
        StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
    );
    let config = long.into_quality_config();
    assert_eq!(config.min_interval_ms, 1064);
    assert_eq!(config.max_interval_ms, 1064);

    let short = SerialSendBudget::for_strip(
        60,
        StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
    );
    assert_eq!(short.into_quality_config().max_interval_ms, default_cap);
}

#[test]
fn send_budget_widens_for_rgbw_at_the_same_led_count() {
    let grb = SerialSendBudget::for_strip(
        150,
        StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
    );
    let rgbw = SerialSendBudget::for_strip(
        150,
        StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Sk6812Rgbw),
    );
    assert!(rgbw.wire_ms > grb.wire_ms);
    assert!(rgbw.link_max_fps < grb.link_max_fps);
    assert!(rgbw.into_quality_config().min_interval_ms > grb.into_quality_config().min_interval_ms);
}

/// Adalight has no RGBW frame, so an SK6812 strip under it ships three
/// bytes a pixel; budgeting four capped it a quarter below the link.
#[test]
fn send_budget_sizes_adalight_sk6812_by_the_three_byte_frame_it_sends() {
    let ada_rgbw = SerialSendBudget::for_strip(
        164,
        StripWire::of(FirmwareProfile::Adalight, LedChipType::Sk6812Rgbw),
    );
    let grb = SerialSendBudget::for_strip(
        164,
        StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
    );
    assert_eq!(ada_rgbw, grb);
    assert_eq!(ada_rgbw.bytes_per_frame, 164 * 3 + 6);
    assert!(ada_rgbw.link_max_fps > 23.0);
}

#[test]
fn send_budget_floor_holds_when_observed_cost_is_negligible() {
    // Pressure adaptation only ever widens the interval; the floor is what
    // stops a cheap capture from driving the link past its budget.
    let mut controller = AmbilightWorkerQualityState::new(
        SerialSendBudget::for_strip(
            200,
            StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
        )
        .into_quality_config(),
    );
    controller.observe_capture_and_send_cost(0.1, 0.1);
    assert_eq!(controller.current_send_interval().as_millis() as u64, 54);
}

/// The strip's send gate, now that smoothing is out of it: open on the
/// first call, shut until the interval has passed, then open again.
#[test]
fn quality_runtime_gate_opens_once_per_interval() {
    let mut quality = AmbilightWorkerQualityState::new(RuntimeQualityConfig {
        base_interval_ms: 60,
        min_interval_ms: 8,
        max_interval_ms: 120,
        closest_ms: 8,
        pressure_ewma_alpha: 1.0,
    });
    let base = Instant::now();
    assert!(quality.should_send_now(base));
    assert!(!quality.should_send_now(base + Duration::from_millis(59)));
    assert!(quality.should_send_now(base + Duration::from_millis(60)));
}

#[test]
fn quality_runtime_adapts_send_interval_under_high_cost() {
    let mut quality = AmbilightWorkerQualityState::new(RuntimeQualityConfig {
        base_interval_ms: 16,
        min_interval_ms: 8,
        max_interval_ms: 80,
        closest_ms: 8,
        pressure_ewma_alpha: 1.0,
    });

    let baseline = quality.current_send_interval();
    quality.observe_capture_and_send_cost(28.0, 24.0);
    let adapted = quality.current_send_interval();

    assert!(adapted > baseline);
}

// -----------------------------------------------------------------------
// capture_interval_for — one capture for every strip
// -----------------------------------------------------------------------

/// The single-strip rule as it stood before strips fanned out, kept as the oracle.
fn one_strip_interval(serial_wire_ms: Option<Option<u64>>) -> Duration {
    const STRIP: Duration = Duration::from_millis(33);
    match serial_wire_ms {
        None => DEFAULT_CAPTURE_INTERVAL,
        Some(budget) => budget
            .map(Duration::from_millis)
            .map_or(STRIP, |wire| wire.max(STRIP))
            .min(DEFAULT_CAPTURE_INTERVAL),
    }
}

#[test]
fn one_strip_captures_exactly_as_before() {
    assert_eq!(capture_interval_for(&[]), one_strip_interval(None));
    assert_eq!(
        capture_interval_for(&[StripRate::Unpaced]),
        one_strip_interval(Some(None))
    );
    for wire_ms in 0..=200 {
        assert_eq!(
            capture_interval_for(&[StripRate::Wire { wire_ms }]),
            one_strip_interval(Some(Some(wire_ms))),
            "wire {wire_ms} ms"
        );
    }
}

#[test]
fn the_fastest_strip_sets_the_pace_and_a_slow_one_does_not_hold_it_back() {
    // A: 54 GRB LEDs on a v1 link, 15 ms on the wire. B: 227 GRB LEDs, about 60 ms.
    let a = StripRate::Wire {
        wire_ms: SerialSendBudget::for_strip(
            54,
            StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
        )
        .wire_ms,
    };
    let b = StripRate::Wire {
        wire_ms: SerialSendBudget::for_strip(
            227,
            StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
        )
        .wire_ms,
    };
    assert_eq!(capture_interval_for(&[a]), Duration::from_millis(33));
    assert_eq!(capture_interval_for(&[b]), Duration::from_millis(50));
    assert_eq!(capture_interval_for(&[a, b]), Duration::from_millis(33));
    assert_eq!(capture_interval_for(&[b, a]), Duration::from_millis(33));
    assert_eq!(
        capture_interval_for(&[b, StripRate::Unpaced]),
        Duration::from_millis(33)
    );
}

/// Ten minutes of one capture feeding two strips, each through its own send gate: the long strip
/// never sends faster than its wire, the short one is not held to the long one's pace.
#[test]
fn two_strips_keep_their_own_send_gates_for_ten_minutes() {
    let a_budget = SerialSendBudget::for_strip(
        54,
        StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
    );
    let b_budget = SerialSendBudget::for_strip(
        227,
        StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
    );
    let interval = capture_interval_for(&[
        StripRate::Wire {
            wire_ms: a_budget.wire_ms,
        },
        StripRate::Wire {
            wire_ms: b_budget.wire_ms,
        },
    ]);
    let mut gates = [
        AmbilightWorkerQualityState::new(a_budget.into_quality_config()),
        AmbilightWorkerQualityState::new(b_budget.into_quality_config()),
    ];
    let wires = [a_budget.wire_ms as f32, b_budget.wire_ms as f32];
    let mut sends: [Vec<Instant>; 2] = [Vec::new(), Vec::new()];
    let start = Instant::now();
    let mut now = start;
    while now - start < Duration::from_secs(600) {
        for (i, gate) in gates.iter_mut().enumerate() {
            if gate.should_send_now(now) {
                sends[i].push(now);
                gate.observe_capture_and_send_cost(4.0, wires[i]);
            }
        }
        now += interval;
    }
    let gaps = |times: &[Instant]| -> Vec<u128> {
        times
            .windows(2)
            .map(|w| (w[1] - w[0]).as_millis())
            .collect()
    };
    let (a_gaps, b_gaps) = (gaps(&sends[0]), gaps(&sends[1]));
    assert!(
        b_gaps.iter().all(|&g| g >= u128::from(b_budget.wire_ms)),
        "B sent faster than its wire"
    );
    let a_mean = a_gaps.iter().sum::<u128>() as f64 / a_gaps.len() as f64;
    let b_mean = b_gaps.iter().sum::<u128>() as f64 / b_gaps.len() as f64;
    assert!(
        a_mean < b_mean * 0.75,
        "A was held to B's pace: A {a_mean:.1} ms, B {b_mean:.1} ms"
    );
    assert!(
        sends[0].len() > sends[1].len() * 3 / 2,
        "A {} sends, B {}",
        sends[0].len(),
        sends[1].len()
    );
}

// -----------------------------------------------------------------------
// The driver crate's lane behind this beat
// -----------------------------------------------------------------------

/// A WLED device that says how many LEDs it has.
struct Panel(u16);

impl Link for Panel {
    fn send(&mut self, _: &[u8]) -> Outcome<()> {
        Ok(())
    }
    fn hear(&mut self, _: Duration) -> Outcome<Vec<u8>> {
        Err(Trouble::Silent)
    }
    fn request(&mut self, _: Request) -> Outcome<(u16, Value)> {
        Ok((200, json!({ "leds": { "count": self.0 } })))
    }
    fn pause(&mut self, _: Duration) -> Outcome<()> {
        Ok(())
    }
    fn fresh(&mut self) -> u8 {
        0
    }
}

/// The driver crate has a beat of its own. Behind this one it must hold nothing back: what a strip's turn
/// brings leaves then and there, ahead of the beat or on it, however late the wakes are: 17 ms is what a full
/// processor does to a thread that is not raised (`output-timing.md`).
#[test]
fn a_wled_driver_sends_with_every_turn_of_its_strip() {
    let ms = Duration::from_millis;
    // How late each wake is: the latest, and whether it is the only one.
    let lateness = [(3, false), (8, false), (17, false), (6, true), (10, true)];
    side_by_side(&lateness, |&(latest, alone)| {
        // An effect never brings a new picture ahead of its turn: 0.
        for (leds, every) in [60u16, 300, 500, 600]
            .into_iter()
            .flat_map(|leds| [0u64, 33, 17, 10].map(|every| (leds, every)))
        {
            let look = Wled::look(&mut Panel(leds), &Setup::default()).expect("it answers");
            let mut lane = Lane::<Wled>::new(look, 0, Duration::ZERO);
            let device = WledSinkConfig {
                ip: std::net::Ipv4Addr::LOCALHOST,
                port: 4048,
                led_count: leds,
                protocol: WledProtocol::Ddp,
            };
            let mut pace = StripPace::of(&UsbOutputPlan::Wled(device), leds, StripWire::default());
            let started = Instant::now();
            let mut seed = 7_u32;
            let mut wakes = 0;
            let mut late = || {
                wakes += 1;
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                match alone {
                    true if wakes == 30 => latest,
                    true => 0,
                    false => u64::from(seed >> 16) % (latest + 1),
                }
            };
            let (mut wake, mut beat, mut turns) = (ms(0), started, 0u32);
            for at in (0..20_000).map(ms) {
                let now = started + at;
                if every > 0 && (at.as_millis() as u64).is_multiple_of(every) {
                    pace.note_new_picture();
                    wake = wake.min(at);
                }
                if at < wake {
                    // The lane's own wake, for a repeat: none may leave while the strip is served.
                    assert!(lane.step(at).0.packets().is_empty(), "{at:?}");
                    continue;
                }
                if pace.take_turn(now) {
                    let ahead = now < beat;
                    beat = pace.due(now);
                    turns += 1;
                    let light = vec![[(turns % 250) as f32 / 255.0; 3]; usize::from(leds)];
                    let picture = Picture {
                        ahead,
                        ..Picture::drawn(&light)
                    };
                    lane.post(&picture, at);
                    let sent = !lane.step(at).0.packets().is_empty();
                    assert!(
                        sent,
                        "{leds} LEDs, every {every} ms, {latest} late: held back at {at:?}"
                    );
                }
                wake = pace.due(now) - started + ms(late());
            }
            // Late by a whole beat it misses turns.
            let least = if latest > 8 && !alone { 800 } else { 1200 };
            assert!(turns > least, "{turns} in 20 s, {latest} late");
        }
    });
}

/// What goes over the wire is the whole strip, so that is what the beat, the capture and the telemetry go by.
#[test]
fn a_strip_is_paced_by_its_length_and_not_by_its_layout() {
    let wire = StripWire::of(FirmwareProfile::Adalight, LedChipType::Ws2812bGrb);
    let long = wire.on_tape(StripTape {
        leds: Some(180),
        ..StripTape::default()
    });
    let port = UsbOutputPlan::Serial("COM1".into());
    let paced = |lit, wire| {
        let pace = StripPace::of(&port, lit, wire);
        (pace.limits(), pace.link(), StripRate::of(&port, lit, wire))
    };
    assert_eq!(paced(104, long), paced(180, wire));
    assert_ne!(paced(104, long), paced(104, wire));

    let device = |leds| {
        UsbOutputPlan::Wled(WledSinkConfig {
            ip: std::net::Ipv4Addr::LOCALHOST,
            port: 4048,
            led_count: leds,
            protocol: WledProtocol::Ddp,
        })
    };
    let gap = |leds, lit, wire| StripPace::of(&device(leds), lit, wire).limits().min_gap;
    assert_eq!(gap(600, 104, wire), gap(600, 600, wire));
    assert!(gap(600, 104, wire) > gap(104, 104, wire));
}
