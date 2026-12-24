//! The serial send budget and the adaptive send gate, away from any worker.

use std::time::{Duration, Instant};

use super::pacing::{
    capture_interval_for, repeat_at, AmbilightWorkerQualityState, FrameRhythm, SerialSendBudget,
    StripRate,
};
use crate::commands::ambilight_capture::DEFAULT_CAPTURE_INTERVAL;
use crate::commands::led_output::{link_pacing, FirmwareProfile, LedChipType};
use crate::commands::runtime_quality::RuntimeQualityConfig;

// -----------------------------------------------------------------------
// SerialSendBudget — the 115 200-baud clamp
// -----------------------------------------------------------------------

/// The worker's interval and the writer's wait are one number: a hair faster than
/// the writer, and every packet waits longer for it than the last.
#[test]
fn send_budget_never_sends_faster_than_the_writer_writes() {
    for leds in [1u16, 30, 60, 100, 200, 320, 1000, 4000] {
        for chip in [LedChipType::Ws2812bGrb, LedChipType::Sk6812Rgbw] {
            let config = SerialSendBudget::for_strip(leds, FirmwareProfile::LumaSyncV1, chip)
                .into_quality_config();
            let bytes = SerialSendBudget::for_strip(leds, FirmwareProfile::LumaSyncV1, chip)
                .bytes_per_frame;
            let controller = AmbilightWorkerQualityState::new(config.clone());
            let interval = controller.current_send_interval();
            let pace = link_pacing(bytes);
            assert!(
                interval >= pace,
                "leds={leds} chip={chip:?}: {interval:?} is below the writer's {pace:?}",
            );
            assert!(
                config.max_interval_ms >= config.min_interval_ms,
                "leds={leds} chip={chip:?}: max cap must never sit below the wire floor",
            );
        }
    }
}

#[test]
fn send_budget_flags_every_overrun_however_small() {
    // 60 GRB LEDs: 186 B/frame, 16 ms requested vs 17 ms wire — the 16 ms
    // hard floor in the derive helper already overruns here.
    assert!(
        SerialSendBudget::for_strip(60, FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb)
            .exceeds_link_budget()
    );
    // 100 GRB LEDs: 27 ms requested vs 27 ms wire — exactly at budget.
    assert!(!SerialSendBudget::for_strip(
        100,
        FirmwareProfile::LumaSyncV1,
        LedChipType::Ws2812bGrb
    )
    .exceeds_link_budget());
    let rgbw =
        SerialSendBudget::for_strip(100, FirmwareProfile::LumaSyncV1, LedChipType::Sk6812Rgbw);
    assert_eq!(rgbw.bytes_per_frame, 406);
    assert_eq!(rgbw.wire_ms, 36);
    // 4000 LEDs: the 10 fps floor asks for 100 ms, the wire needs ~1.04 s.
    let long =
        SerialSendBudget::for_strip(4000, FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb);
    assert!(long.exceeds_link_budget());
    assert_eq!(long.requested_ms, 100);
    assert_eq!(long.wire_ms, 1043);
}

#[test]
fn link_constrained_reports_degradation_not_rounding() {
    // A 60-LED strip is clamped by 1 ms (16 → 17) but still runs ~59 fps —
    // reporting that as a problem would cry wolf on the commonest setup.
    let common =
        SerialSendBudget::for_strip(60, FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb);
    assert!(common.exceeds_link_budget());
    assert!(!common.is_link_constrained());

    // 200 LEDs runs at ~19 fps — genuinely degraded, worth telling the user.
    assert!(
        SerialSendBudget::for_strip(200, FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb)
            .is_link_constrained()
    );
    // Same LED count, opposite verdict: RGBW's extra byte per pixel drops
    // 100 LEDs from ~37.6 fps to ~28.4 fps.
    assert!(!SerialSendBudget::for_strip(
        100,
        FirmwareProfile::LumaSyncV1,
        LedChipType::Ws2812bGrb
    )
    .is_link_constrained());
    assert!(
        SerialSendBudget::for_strip(100, FirmwareProfile::LumaSyncV1, LedChipType::Sk6812Rgbw)
            .is_link_constrained()
    );
}

#[test]
fn send_budget_lifts_the_default_cap_above_the_wire_floor() {
    // The 80 ms default `max_interval_ms` would otherwise clamp a long
    // strip's interval BELOW its physical floor — permanent backpressure
    // against the 500 ms serial write timeout.
    let default_cap = RuntimeQualityConfig::default().max_interval_ms;
    assert_eq!(default_cap, 80);

    let long =
        SerialSendBudget::for_strip(4000, FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb);
    let config = long.into_quality_config();
    assert_eq!(config.min_interval_ms, 1064);
    assert_eq!(config.max_interval_ms, 1064);

    let short =
        SerialSendBudget::for_strip(60, FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb);
    assert_eq!(short.into_quality_config().max_interval_ms, default_cap);
}

#[test]
fn send_budget_widens_for_rgbw_at_the_same_led_count() {
    let grb =
        SerialSendBudget::for_strip(150, FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb);
    let rgbw =
        SerialSendBudget::for_strip(150, FirmwareProfile::LumaSyncV1, LedChipType::Sk6812Rgbw);
    assert!(rgbw.wire_ms > grb.wire_ms);
    assert!(rgbw.link_max_fps < grb.link_max_fps);
    assert!(rgbw.into_quality_config().min_interval_ms > grb.into_quality_config().min_interval_ms);
}

/// Adalight has no RGBW frame, so an SK6812 strip under it ships three
/// bytes a pixel; budgeting four capped it a quarter below the link.
#[test]
fn send_budget_sizes_adalight_sk6812_by_the_three_byte_frame_it_sends() {
    let ada_rgbw =
        SerialSendBudget::for_strip(164, FirmwareProfile::Adalight, LedChipType::Sk6812Rgbw);
    let grb =
        SerialSendBudget::for_strip(164, FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb);
    assert_eq!(ada_rgbw, grb);
    assert_eq!(ada_rgbw.bytes_per_frame, 164 * 3 + 6);
    assert!(ada_rgbw.link_max_fps > 23.0);
}

#[test]
fn send_budget_floor_holds_when_observed_cost_is_negligible() {
    // Pressure adaptation only ever widens the interval; the floor is what
    // stops a cheap capture from driving the link past its budget.
    let mut controller = AmbilightWorkerQualityState::new(
        SerialSendBudget::for_strip(200, FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb)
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
// A repeat and the next frame
// -----------------------------------------------------------------------

#[test]
fn the_next_frame_is_expected_after_the_shorter_of_the_last_two_gaps() {
    let start = Instant::now();
    let at = |ms| start + Duration::from_millis(ms);
    let mut rhythm = FrameRhythm::default();
    assert_eq!(rhythm.next(), None);
    rhythm.observe(at(0));
    assert_eq!(rhythm.next(), None, "one frame has no rhythm");
    for (frame, next) in [(50, 100), (150, 200), (200, 250), (300, 350), (400, 500)] {
        rhythm.observe(at(frame));
        assert_eq!(
            rhythm.next(),
            Some(at(next)),
            "after the frame at {frame} ms"
        );
    }
}

#[test]
fn a_repeat_waits_only_for_a_frame_whose_wire_it_would_take() {
    let start = Instant::now();
    let at = |ms| start + Duration::from_millis(ms);
    let wire = Duration::from_millis(45);
    // (when the repeat is due, when the next frame is expected, when the repeat goes)
    for (due, next, goes) in [
        (45, None, 45),
        // Off the wire at 90, no later than 5 ms after the frame.
        (45, Some(85), 45),
        (45, Some(84), 91),
        (45, Some(48), 55),
        (45, Some(39), 46),
        // The frame is overdue: the picture has stopped.
        (45, Some(38), 45),
        (90, Some(48), 90),
    ] {
        assert_eq!(
            repeat_at(at(due), wire, next.map(at)),
            at(goes),
            "due at {due}, next frame at {next:?}"
        );
    }
}

// -----------------------------------------------------------------------
// capture_interval_for — one capture for every strip
// -----------------------------------------------------------------------

/// The single-strip rule as it stood before strips fanned out, kept as the oracle: it was fed the
/// wire's own time, and now gets the writer's pace and a millisecond.
fn one_strip_interval(serial_ms: Option<Option<u64>>) -> Duration {
    const STRIP: Duration = Duration::from_millis(33);
    match serial_ms {
        None => DEFAULT_CAPTURE_INTERVAL,
        Some(budget) => budget
            .map(Duration::from_millis)
            .map_or(STRIP, |serial| serial.max(STRIP))
            .min(DEFAULT_CAPTURE_INTERVAL),
    }
}

#[test]
fn one_strip_captures_a_little_slower_than_its_writer_writes() {
    assert_eq!(capture_interval_for(&[]), one_strip_interval(None));
    assert_eq!(
        capture_interval_for(&[StripRate::Unpaced]),
        one_strip_interval(Some(None))
    );
    for pace_ms in 0..=200 {
        assert_eq!(
            capture_interval_for(&[StripRate::Wire { pace_ms }]),
            one_strip_interval(Some(Some(pace_ms + 1))),
            "pace {pace_ms} ms"
        );
    }
}

#[test]
fn the_fastest_strip_sets_the_pace_and_a_slow_one_does_not_hold_it_back() {
    // A: 54 GRB LEDs on a v1 link, 15 ms on the wire. B: 227 GRB LEDs, about 60 ms.
    let a = StripRate::Wire {
        pace_ms: SerialSendBudget::for_strip(
            54,
            FirmwareProfile::LumaSyncV1,
            LedChipType::Ws2812bGrb,
        )
        .pace_ms,
    };
    let b = StripRate::Wire {
        pace_ms: SerialSendBudget::for_strip(
            227,
            FirmwareProfile::LumaSyncV1,
            LedChipType::Ws2812bGrb,
        )
        .pace_ms,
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
    let a_budget =
        SerialSendBudget::for_strip(54, FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb);
    let b_budget =
        SerialSendBudget::for_strip(227, FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb);
    let interval = capture_interval_for(&[
        StripRate::Wire {
            pace_ms: a_budget.pace_ms,
        },
        StripRate::Wire {
            pace_ms: b_budget.pace_ms,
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
