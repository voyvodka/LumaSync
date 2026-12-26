//! A run driving every strip of its set: what each strip is sent, which ports the run
//! holds, what an Off or a Solid blanks, and when a retune keeps the run.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::json;

use super::config::SavedHardware;
use super::runtime::LightingRuntimeOwner;
use super::strip_records::{StripRecords, StripState};
use super::strip_set::{resolve_strips, StripSet};
use super::test_support::{let_the_worker_run, worker_test_guard, StillFrame};
use super::transition::{apply_mode_change, stop_previous, ApplyRequest};
use super::usb_output::{ActiveStrip, SolidUsbOutput, UsbOutputPlan};
use super::{AmbilightPayload, LightingModeConfig, LightingModeKind, SolidColorPayload};
use crate::commands::ambilight_capture::CapturedFrame;
use crate::commands::led_calibration::{LedCalibrationConfig, LedSegmentCounts};
use crate::commands::led_output::{
    FirmwareProfile, LedColorOrder, LedOutputBridge, LedOutputError, LedPacketSender,
};
use crate::commands::runtime_telemetry::read_runtime_telemetry;
use crate::models::led_strips::{LedStrip, StripHardware, StripTransport};
use crate::models::strip_tape::StripTape;
use crate::test_wait::wait_until;

#[derive(Default)]
struct Recorder {
    writes: Mutex<Vec<(String, Vec<u8>)>>,
    disconnected: Mutex<Vec<String>>,
    /// A port whose every write fails.
    failing: Mutex<Option<String>>,
    /// Each speed a port was told, and how many frames it had been sent by then.
    speeds: Mutex<Vec<(String, u32, usize)>>,
}

impl Recorder {
    fn to(&self, port: &str) -> Vec<Vec<u8>> {
        let writes = self.writes.lock().unwrap();
        writes
            .iter()
            .filter(|(p, _)| p == port)
            .map(|(_, packet)| packet.clone())
            .collect()
    }
    fn clear(&self) {
        self.writes.lock().unwrap().clear();
    }
}

impl LedPacketSender for Recorder {
    fn set_speed(&self, port_name: &str, baud: u32) {
        let sent = self.to(port_name).len();
        let mut speeds = self.speeds.lock().unwrap();
        speeds.push((port_name.to_string(), baud, sent));
    }
    fn send(&self, port_name: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        if self.failing.lock().unwrap().as_deref() == Some(port_name) {
            return Err(LedOutputError {
                code: "LED_OUTPUT_WRITE_FAILED",
                details: None,
            });
        }
        self.writes
            .lock()
            .unwrap()
            .push((port_name.to_string(), packet.to_vec()));
        Ok(())
    }
    fn disconnect_session(&self, port_name: &str) {
        self.disconnected
            .lock()
            .unwrap()
            .push(port_name.to_string());
    }
}

fn gradient_frame() -> CapturedFrame {
    CapturedFrame::new(
        4,
        4,
        (0..16)
            .map(|i| [(i * 16) as u8, ((i * 7) % 256) as u8, 200])
            .collect(),
    )
}

fn calibration(total: u16) -> LedCalibrationConfig {
    let top = total / 2;
    let right = (total - top) / 2;
    let bottom = (total - top - right) / 2;
    LedCalibrationConfig {
        template_id: None,
        counts: LedSegmentCounts {
            top,
            right,
            bottom,
            left: total - top - right - bottom,
        },
        bottom_missing: 0,
        corner_ownership: "horizontal".to_string(),
        visual_preset: "subtle".to_string(),
        start_anchor: "top-start".to_string(),
        start_local_index: None,
        direction: "cw".to_string(),
        total_leds: total,
    }
}

fn ambilight(total: u16) -> LightingModeConfig {
    LightingModeConfig {
        effect: None,
        kind: LightingModeKind::Ambilight,
        solid: None,
        ambilight: Some(AmbilightPayload {
            brightness: 1.0,
            ..Default::default()
        }),
        targets: Some(vec!["usb".to_string()]),
        display_id: None,
        led_calibration: Some(calibration(total)),
        color_correction: None,
        firmware_profile: None,
        chip_type: None,
        color_order: None,
        room_geometry: None,
        ..LightingModeConfig::default()
    }
}

fn saved_strip(id: &str, port: &str, total: u16, order: Option<&str>) -> LedStrip {
    LedStrip {
        id: id.to_string(),
        name: None,
        enabled: true,
        transport: Some(StripTransport::Serial {
            port_name: port.to_string(),
        }),
        hardware: StripHardware {
            firmware_profile: None,
            chip_type: None,
            color_order: order.map(|o| json!(o)),
            ..StripHardware::default()
        },
        layout: Some(serde_json::to_value(calibration(total)).unwrap()),
        tape: None,
        color_correction: None,
    }
}

/// Two saved strips connected: A on COM-A (30 LEDs, the saved primary) and B on COM-B.
fn a_and_b(b_leds: u16) -> StripSet {
    resolve_strips(
        &[
            saved_strip("a", "COM-A", 30, None),
            saved_strip("b", "COM-B", b_leds, Some("rgb")),
        ],
        vec![
            UsbOutputPlan::Serial("COM-A".into()),
            UsbOutputPlan::Serial("COM-B".into()),
        ],
    )
}

/// An owner recording what each port is sent, and a counter of the capture sources it opened.
/// `apply` runs it on A and a 20-LED B.
fn two_strips() -> (LightingRuntimeOwner, Arc<Recorder>, Arc<AtomicUsize>) {
    let recorder = Arc::new(Recorder::default());
    let captures = Arc::new(AtomicUsize::new(0));
    let opened = Arc::clone(&captures);
    let owner = LightingRuntimeOwner {
        output_bridge: LedOutputBridge::from_sender(recorder.clone()),
        frame_source_factory: Arc::new(move |_req| {
            opened.fetch_add(1, Ordering::SeqCst);
            Ok(Box::new(StillFrame::new(gradient_frame())))
        }),
        ..Default::default()
    };
    (owner, recorder, captures)
}

fn on_two_strips(mode: LightingModeConfig) -> ApplyRequest {
    ApplyRequest {
        strips: a_and_b(20),
        ..ApplyRequest::unconnected(mode)
    }
}

fn apply(owner: &mut LightingRuntimeOwner, mode: LightingModeConfig) -> String {
    apply_mode_change(owner, on_two_strips(mode)).status.code
}

fn stop(owner: &mut LightingRuntimeOwner) {
    let mut trace = None;
    stop_previous(owner, &mut trace);
}

/// The v1 frame for `leds` pixels: a 5-byte header, 3 bytes a pixel and the XOR byte.
const fn frame_len(leds: usize) -> usize {
    5 + 3 * leds + 1
}

#[test]
fn one_capture_feeds_both_strips_each_at_its_own_length() {
    let _guard = worker_test_guard();
    let (mut owner, recorder, captures) = two_strips();
    assert_eq!(apply(&mut owner, ambilight(30)), "AMBILIGHT_MODE_STARTED");
    let_the_worker_run(5);
    assert_eq!(captures.load(Ordering::SeqCst), 1);
    assert!(
        recorder
            .to("COM-A")
            .iter()
            .all(|p| p.len() == frame_len(30))
            && !recorder.to("COM-A").is_empty()
    );
    assert!(
        recorder
            .to("COM-B")
            .iter()
            .all(|p| p.len() == frame_len(20))
            && !recorder.to("COM-B").is_empty()
    );
    assert_eq!(
        owner.strips.held_ports(),
        vec!["COM-A".to_string(), "COM-B".to_string()]
    );
    assert_eq!(owner.strips.running().count(), 2);
    assert_eq!(
        owner.strips.running().nth(1).unwrap().color_order,
        LedColorOrder::Rgb
    );
    stop(&mut owner);
}

/// The port has to know before the first frame opens it.
#[test]
fn each_port_is_told_its_own_strips_speed_before_its_first_frame() {
    let _guard = worker_test_guard();
    let (mut owner, recorder, _) = two_strips();
    let adalight = |id: &str, port: &str, leds, baud: u32| {
        let mut strip = saved_strip(id, port, leds, None);
        strip.hardware.firmware_profile = Some(json!("adalight"));
        strip.hardware.serial_baud = Some(json!(baud));
        strip
    };
    let mode = LightingModeConfig {
        firmware_profile: Some(FirmwareProfile::Adalight),
        saved_hardware: SavedHardware {
            serial_baud: Some(500_000),
            ..SavedHardware::default()
        },
        ..ambilight(30)
    };
    let strips = || {
        resolve_strips(
            &[
                adalight("a", "COM-A", 30, 500_000),
                adalight("b", "COM-B", 20, 1_000_000),
            ],
            ["COM-A", "COM-B"]
                .map(|port| UsbOutputPlan::Serial(port.into()))
                .into(),
        )
    };
    let on_both = |mode| ApplyRequest {
        strips: strips(),
        ..ApplyRequest::unconnected(mode)
    };
    let told = |recorder: &Recorder| std::mem::take(&mut *recorder.speeds.lock().unwrap());

    let started = apply_mode_change(&mut owner, on_both(mode.clone()));
    assert_eq!(started.status.code, "AMBILIGHT_MODE_STARTED");
    assert_eq!(
        told(&recorder),
        [
            ("COM-A".to_string(), 500_000, 0),
            ("COM-B".to_string(), 1_000_000, 0)
        ]
    );

    // A Solid says each strip its own as well.
    recorder.clear();
    let solid = LightingModeConfig {
        kind: LightingModeKind::Solid,
        solid: Some(super::config::DEFAULT_SOLID),
        ..mode
    };
    let applied = apply_mode_change(&mut owner, on_both(solid));
    assert_eq!(applied.status.code, "SOLID_MODE_APPLIED");
    let told: Vec<(String, u32)> = told(&recorder)
        .into_iter()
        .map(|(port, baud, _)| (port, baud))
        .collect();
    assert_eq!(
        told,
        [
            ("COM-A".to_string(), 500_000),
            ("COM-B".to_string(), 1_000_000)
        ]
    );
}

fn shows(packet: &[u8]) -> &[u8] {
    &packet[5..packet.len() - 1]
}

fn is_lit(recorder: &Recorder, port: &str) -> bool {
    let last = recorder.to(port).pop();
    last.is_some_and(|packet| shows(&packet).iter().any(|byte| *byte != 0))
}

fn red(total: u16) -> LightingModeConfig {
    LightingModeConfig {
        kind: LightingModeKind::Solid,
        solid: Some(SolidColorPayload {
            r: 255,
            g: 0,
            b: 0,
            brightness: 1.0,
            kelvin: None,
        }),
        ..ambilight(total)
    }
}

/// A strip that one of the runs below has and the next one has not.
fn a_alone(mode: LightingModeConfig) -> ApplyRequest {
    let mut b = saved_strip("b", "COM-B", 20, Some("rgb"));
    b.enabled = false;
    ApplyRequest {
        strips: resolve_strips(
            &[saved_strip("a", "COM-A", 30, None), b],
            ["COM-A", "COM-B"]
                .map(|port| UsbOutputPlan::Serial(port.into()))
                .into(),
        ),
        ..ApplyRequest::unconnected(mode)
    }
}

#[test]
fn an_effect_lights_every_strip_each_at_its_own_length() {
    let _guard = worker_test_guard();
    let (mut owner, recorder, _) = two_strips();
    let effect = LightingModeConfig {
        kind: LightingModeKind::Effect,
        effect: Some(super::config::DEFAULT_EFFECT.clone()),
        ..ambilight(30)
    };
    let code = apply(&mut owner, effect);
    assert_eq!(code, "EFFECT_MODE_STARTED");
    // The worker sends each its first frame before it starts.
    for (port, leds) in [("COM-A", 30), ("COM-B", 20)] {
        let sent = recorder.to(port);
        assert!(!sent.is_empty(), "{port}");
        assert!(sent.iter().all(|p| p.len() == frame_len(leds)), "{port}");
    }
    assert_eq!(owner.strips.held_ports(), ["COM-A", "COM-B"]);
    stop(&mut owner);
}

#[test]
fn a_strip_beside_the_mode_s_that_cannot_take_a_frame_is_left_out_and_the_run_goes_on() {
    let _guard = worker_test_guard();
    let (mut owner, recorder, _) = two_strips();
    *recorder.failing.lock().unwrap() = Some("COM-B".into());
    assert_eq!(apply(&mut owner, ambilight(30)), "AMBILIGHT_MODE_STARTED");
    assert_eq!(owner.strips.held_ports(), vec!["COM-A".to_string()]);
    assert_eq!(owner.strips.running().count(), 1);
    // Asked for, though it did not start: a retune with the same set keeps this run.
    assert_eq!(owner.strips.asked_beside().count(), 1);
    stop(&mut owner);

    // The mode's own strip failing still fails the run, as it always has.
    let (mut owner, recorder, _) = two_strips();
    *recorder.failing.lock().unwrap() = Some("COM-A".into());
    assert_eq!(
        apply(&mut owner, ambilight(30)),
        "AMBILIGHT_MODE_START_FAILED"
    );
}

#[test]
fn a_retune_keeps_the_run_and_a_changed_strip_beside_it_restarts_it() {
    let _guard = worker_test_guard();
    let (mut owner, _recorder, captures) = two_strips();
    assert_eq!(apply(&mut owner, ambilight(30)), "AMBILIGHT_MODE_STARTED");
    let mut brighter = ambilight(30);
    brighter.ambilight = Some(AmbilightPayload {
        brightness: 0.5,
        ..Default::default()
    });
    assert_eq!(
        apply(&mut owner, brighter.clone()),
        "AMBILIGHT_MODE_UPDATED"
    );
    assert_eq!(captures.load(Ordering::SeqCst), 1);

    let longer_b = ApplyRequest {
        strips: a_and_b(24),
        ..ApplyRequest::unconnected(brighter)
    };
    assert_eq!(
        apply_mode_change(&mut owner, longer_b).status.code,
        "AMBILIGHT_MODE_STARTED"
    );
    assert_eq!(captures.load(Ordering::SeqCst), 2);
    stop(&mut owner);
}

#[test]
fn a_solid_colour_goes_to_every_strip_in_its_own_order_and_length() {
    let (mut owner, recorder, _) = two_strips();
    let strips = [
        saved_strip("a", "COM-A", 30, None),
        saved_strip("b", "COM-B", 20, Some("grb")),
    ];
    let outputs = ["COM-A", "COM-B"].map(|port| UsbOutputPlan::Serial(port.into()));
    let request = ApplyRequest {
        strips: resolve_strips(&strips, outputs.into()),
        ..ApplyRequest::unconnected(red(30))
    };
    let code = apply_mode_change(&mut owner, request).status.code;
    assert_eq!(code, "SOLID_MODE_APPLIED");
    for (port, leds, pixel) in [("COM-A", 30, [255, 0, 0]), ("COM-B", 20, [0, 255, 0])] {
        let sent = recorder.to(port);
        assert_eq!(sent.len(), 1, "{port}");
        assert_eq!(shows(&sent[0]), pixel.repeat(leds), "{port}");
    }
    assert_eq!(owner.strips.running().count(), 2);
    assert_eq!(owner.strips.held_ports(), ["COM-A", "COM-B"]);
    assert_eq!(owner.solid_holds.len(), 2);
    stop(&mut owner);
}

/// A strip that is laid out is sent the same bytes whatever is beside it, and a test has nothing for the other.
#[test]
fn a_strip_without_a_layout_beside_one_with_takes_one_colour_and_changes_nothing_for_it() {
    let _guard = worker_test_guard();
    let beside = |mode: LightingModeConfig| {
        let mut bare = saved_strip("b", "COM-B", 20, None);
        bare.layout = None;
        ApplyRequest {
            strips: resolve_strips(
                &[saved_strip("a", "COM-A", 30, None), bare],
                ["COM-A", "COM-B"]
                    .map(|port| UsbOutputPlan::Serial(port.into()))
                    .into(),
            ),
            ..ApplyRequest::unconnected(mode)
        }
    };
    let first_on = |request: ApplyRequest| {
        let (mut owner, recorder, _) = two_strips();
        apply_mode_change(&mut owner, request);
        let first = |port| recorder.to(port).into_iter().next();
        let first = [first("COM-A"), first("COM-B")];
        stop(&mut owner);
        first
    };
    for mode in [red(30), ambilight(30)] {
        let [alone, _] = first_on(a_alone(mode.clone()));
        let [a, b] = first_on(beside(mode));
        assert_eq!(a, alone);
        let b = b.expect("it is lit");
        assert_eq!(b.len(), frame_len(300));
        let steps: u32 = shows(&b).iter().map(|byte| u32::from(*byte)).sum();
        assert!((1..=5100).contains(&steps), "{steps}");
    }
    // Saved first, it is the one the mode is for, and the mode has no layout.
    for mode in [red(30), ambilight(30)] {
        let [alone, _] = first_on(a_alone(mode.clone()));
        let mut bare = saved_strip("b", "COM-B", 20, None);
        bare.layout = None;
        let strips = resolve_strips(
            &[bare, saved_strip("a", "COM-A", 30, None)],
            ["COM-A", "COM-B"]
                .map(|port| UsbOutputPlan::Serial(port.into()))
                .into(),
        );
        assert_eq!(
            strips.primary(),
            Some(&UsbOutputPlan::Serial("COM-B".into()))
        );
        let [a, b] = first_on(ApplyRequest {
            strips,
            ..ApplyRequest::unconnected(LightingModeConfig {
                led_calibration: None,
                ..mode
            })
        });
        assert_eq!(a, alone, "it shows the picture");
        assert_eq!(b.expect("it is lit").len(), frame_len(300));
    }
    let test = ApplyRequest {
        test_pattern: Some(red_test_pattern()),
        strips: beside(ambilight(30)).strips.only(&["a".into(), "b".into()]),
        ..ApplyRequest::unconnected(ambilight(30))
    };
    let [a, b] = first_on(test);
    assert!(a.is_some() && b.is_none());
}

/// "Shorten the strip" was said of 300 LEDs nobody has: the length of such a strip is only assumed.
#[test]
fn the_link_is_told_of_strips_that_were_counted_alone() {
    let _guard = worker_test_guard();
    let link = |layouts: [Option<u16>; 2]| {
        let (mut owner, _, _) = two_strips();
        let strips = [("a", "COM-A"), ("b", "COM-B")]
            .into_iter()
            .zip(layouts)
            .map(|((id, port), leds)| {
                let mut strip = saved_strip(id, port, leds.unwrap_or(20), None);
                strip.layout = strip.layout.filter(|_| leds.is_some());
                strip
            })
            .collect::<Vec<_>>();
        let ports = ["COM-A", "COM-B"].map(|port| UsbOutputPlan::Serial(port.into()));
        let mode = LightingModeConfig {
            led_calibration: layouts[0].map(calibration),
            ..ambilight(30)
        };
        let request = ApplyRequest {
            strips: resolve_strips(&strips, ports.into()),
            ..ApplyRequest::unconnected(mode)
        };
        let telemetry = request.telemetry.clone();
        assert_eq!(
            apply_mode_change(&mut owner, request).status.code,
            "AMBILIGHT_MODE_STARTED"
        );
        let told = || read_runtime_telemetry(&telemetry).unwrap();
        wait_until("the run told of itself", || told().capture_target_fps > 0.0);
        stop(&mut owner);
        told().link_max_fps
    };
    let counted = link([Some(30), Some(30)]);
    assert!(counted > 0.0);
    assert_eq!(link([Some(30), None]), counted, "beside one that was");
    assert_eq!(link([None, None]), 0.0, "none at all");
}

/// Every kind, after a run on both: the strip that is switched off by then is painted black by its own
/// length and its port is free.
#[test]
fn a_run_that_has_a_strip_no_more_blanks_it_and_lets_it_go() {
    let _guard = worker_test_guard();
    let effect = LightingModeConfig {
        kind: LightingModeKind::Effect,
        effect: Some(super::config::DEFAULT_EFFECT.clone()),
        ..ambilight(30)
    };
    for mode in [red(30), ambilight(30), effect] {
        let kind = mode.kind;
        let (mut owner, recorder, _) = two_strips();
        apply(&mut owner, mode.clone());
        assert!(!recorder.to("COM-B").is_empty(), "{kind:?}");
        apply_mode_change(&mut owner, a_alone(mode));
        let last_b = recorder.to("COM-B").pop().expect("B written");
        assert_eq!(last_b.len(), frame_len(20), "{kind:?}");
        assert!(!is_lit(&recorder, "COM-B"), "{kind:?}");
        assert_eq!(*recorder.disconnected.lock().unwrap(), ["COM-B"]);
        assert_eq!(owner.strips.held_ports(), ["COM-A"], "{kind:?}");

        // An Off after it remembers the one strip, not the two before.
        assert_eq!(
            apply(&mut owner, LightingModeConfig::default()),
            "LIGHTING_MODE_STOPPED"
        );
        let ended = owner.strips.in_state(StripState::Ended);
        let ended: Vec<UsbOutputPlan> = ended.map(|strip| strip.plan.clone()).collect();
        assert_eq!(ended, [UsbOutputPlan::Serial("COM-A".into())]);
    }
}

#[test]
fn a_solid_goes_on_without_a_strip_beside_the_mode_s_that_fails_and_ends_with_its_own() {
    let (mut owner, recorder, _) = two_strips();
    *recorder.failing.lock().unwrap() = Some("COM-B".into());
    assert_eq!(apply(&mut owner, red(30)), "SOLID_MODE_APPLIED");
    assert!(is_lit(&recorder, "COM-A"));
    assert_eq!(owner.strips.held_ports(), ["COM-A"]);
    let refused: Vec<_> = owner.strips.refused().collect();
    let b = UsbOutputPlan::Serial("COM-B".into());
    assert_eq!(refused, [(&b, "LED_OUTPUT_WRITE_FAILED")]);
    assert_eq!(owner.solid_holds.len(), 1);
    stop(&mut owner);

    let (mut owner, recorder, _) = two_strips();
    *recorder.failing.lock().unwrap() = Some("COM-A".into());
    assert_eq!(apply(&mut owner, red(30)), "SOLID_MODE_APPLY_FAILED");
    assert_eq!(recorder.to("COM-B").len(), 2, "its colour, and then black");
    assert!(!is_lit(&recorder, "COM-B"));
    assert_eq!(owner.strips.running().count(), 0);
    assert!(owner.solid_holds.is_empty());
    // Its session is known, so whoever lets go of the rest closes it.
    assert_eq!(owner.strips.held_ports(), ["COM-B"]);
}

#[test]
fn an_off_after_two_strips_remembers_each_with_its_own_length() {
    let _guard = worker_test_guard();
    let (mut owner, _recorder, _) = two_strips();
    assert_eq!(apply(&mut owner, ambilight(30)), "AMBILIGHT_MODE_STARTED");
    assert_eq!(
        apply(&mut owner, LightingModeConfig::default()),
        "LIGHTING_MODE_STOPPED"
    );
    let lengths: Vec<(UsbOutputPlan, usize)> = owner
        .strips
        .in_state(StripState::Ended)
        .map(|s| (s.plan.clone(), s.led_count))
        .collect();
    assert_eq!(
        lengths,
        vec![
            (UsbOutputPlan::Serial("COM-A".into()), 30),
            (UsbOutputPlan::Serial("COM-B".into()), 20)
        ]
    );
    // An Off after the Off keeps the record of the run that drove something.
    assert_eq!(
        apply(&mut owner, LightingModeConfig::default()),
        "LIGHTING_MODE_STOPPED"
    );
    assert_eq!(owner.strips.in_state(StripState::Ended).count(), 2);
}

#[test]
fn a_strip_blanked_from_its_record_is_painted_as_the_mode_would_paint_it() {
    let recorder = Arc::new(Recorder::default());
    let bridge = LedOutputBridge::from_sender(recorder.clone());
    let mode = ambilight(30);
    let plan = UsbOutputPlan::Serial("COM-A".into());
    SolidUsbOutput::for_strip(&bridge, &ActiveStrip::of_mode(plan.clone(), &mode))
        .blank()
        .unwrap();
    SolidUsbOutput::for_strip(&bridge, &ActiveStrip::of_mode(plan, &mode))
        .blank()
        .unwrap();
    let frames = recorder.to("COM-A");
    assert_eq!(frames.len(), 2);
    assert_eq!(frames[0], frames[1]);
}

#[test]
fn the_runtime_drives_and_holds_the_strip_beside_the_mode_s() {
    let _guard = worker_test_guard();
    let (mut owner, _recorder, _) = two_strips();
    assert_eq!(apply(&mut owner, ambilight(30)), "AMBILIGHT_MODE_STARTED");
    let drives = |port: &str| {
        owner
            .strips
            .running()
            .any(|s| s.plan == UsbOutputPlan::Serial(port.into()))
    };
    assert!(drives("COM-B") && drives("COM-A") && !drives("COM-C"));
    assert!(owner.strips.held_ports().contains(&"COM-B"));
    stop(&mut owner);
}

fn red_test_pattern() -> crate::commands::test_pattern::TestPatternConfig {
    crate::commands::test_pattern::TestPatternConfig {
        kind: crate::commands::test_pattern::TestPatternKind::Solid { r: 255, g: 0, b: 0 },
        brightness: 1.0,
        speed: Default::default(),
        display_aspect: 1.78,
    }
}

#[test]
fn an_off_after_a_run_that_drove_nothing_blanks_no_earlier_strip() {
    let _guard = worker_test_guard();
    let (mut owner, _recorder, _) = two_strips();
    assert_eq!(apply(&mut owner, ambilight(30)), "AMBILIGHT_MODE_STARTED");
    // A preview-only test with no device drives no strip.
    let mut preview_only = ambilight(30);
    preview_only.targets = Some(Vec::new());
    let code = apply_mode_change(
        &mut owner,
        ApplyRequest {
            test_pattern: Some(red_test_pattern()),
            ..ApplyRequest::unconnected(preview_only)
        },
    )
    .status
    .code;
    assert_eq!(code, "AMBILIGHT_MODE_STARTED");
    assert_eq!(
        apply(&mut owner, LightingModeConfig::default()),
        "LIGHTING_MODE_STOPPED"
    );
    assert!(
        owner.strips.in_state(StripState::Ended).count() == 0,
        "the Off must not paint the ports the run before held"
    );
}

#[test]
fn a_test_pattern_on_the_mode_s_strip_keeps_the_strip_beside_it_warm() {
    let _guard = worker_test_guard();
    let (mut owner, recorder, _) = two_strips();
    assert_eq!(apply(&mut owner, ambilight(30)), "AMBILIGHT_MODE_STARTED");
    let_the_worker_run(2);
    let test = ApplyRequest {
        test_pattern: Some(red_test_pattern()),
        ..on_two_strips(ambilight(30))
    };
    assert_eq!(
        apply_mode_change(&mut owner, test).status.code,
        "AMBILIGHT_MODE_STARTED"
    );
    // B was painted black and its session kept, so the Ambilight after finds it without a reopen.
    let last_b = recorder.to("COM-B").pop().expect("B written");
    assert!(last_b[5..last_b.len() - 1].iter().all(|&byte| byte == 0));
    assert!(recorder.disconnected.lock().unwrap().is_empty());
    assert_eq!(
        owner.strips.held_ports(),
        vec!["COM-A".to_string(), "COM-B".to_string()]
    );
    stop(&mut owner);
}

/// The draft moves while its test runs: the worker stays for a new colour, and is built anew for another tape.
#[test]
fn a_running_test_keeps_its_worker_only_on_the_same_tape() {
    let _guard = worker_test_guard();
    let (mut owner, recorder, _) = two_strips();
    let mut test = |leds| {
        let test = ApplyRequest {
            test_pattern: Some(red_test_pattern()),
            test_tape: Some(StripTape {
                leds: Some(leds),
                ..StripTape::default()
            }),
            ..on_two_strips(ambilight(30))
        };
        apply_mode_change(&mut owner, test).status.code
    };
    assert_eq!(test(80), "AMBILIGHT_MODE_STARTED");
    assert_eq!(test(80), "AMBILIGHT_MODE_UPDATED");
    recorder.clear();
    assert_eq!(test(70), "AMBILIGHT_MODE_STARTED");
    let last = recorder.to("COM-A").pop().expect("A written");
    assert_eq!(last.len(), frame_len(70));
    // The mode after it has the saved tape again, which is none.
    assert_eq!(apply(&mut owner, ambilight(30)), "AMBILIGHT_MODE_STARTED");
    let last = recorder.to("COM-A").pop().expect("A written");
    assert_eq!(last.len(), frame_len(30));
    stop(&mut owner);
}

#[test]
fn a_preview_scene_drives_the_mode_s_strip_alone() {
    let _guard = worker_test_guard();
    let (mut owner, _recorder, _) = two_strips();
    let scene = ApplyRequest {
        preview_scene: true,
        ..on_two_strips(ambilight(30))
    };
    assert_eq!(
        apply_mode_change(&mut owner, scene).status.code,
        "AMBILIGHT_MODE_STARTED"
    );
    assert_eq!(owner.strips.held_ports(), vec!["COM-A".to_string()]);
    stop(&mut owner);
}

// -----------------------------------------------------------------------
// Blanking from the records, through the app
// -----------------------------------------------------------------------

fn record(port: &str, leds: usize) -> ActiveStrip {
    ActiveStrip {
        plan: UsbOutputPlan::Serial(port.to_string()),
        layout: Some(calibration(leds as u16)),
        led_count: leds,
        wire: Default::default(),
        color_order: LedColorOrder::default(),
    }
}

#[test]
fn an_off_with_no_record_paints_nothing_even_with_a_strip_connected() {
    use super::test_support::{Rig, RigSetup};
    let rig = Rig::new(RigSetup {
        serial_connected: true,
        calibrated: true,
        ..RigSetup::default()
    });
    let ended = ambilight(30);
    assert!(super::transition::blank_usb_after_off(&rig.handle(), &ended).is_none());
    assert!(
        rig.log.packets().is_empty(),
        "no port no run holds is reopened"
    );
}

#[test]
fn a_released_strip_is_blanked_at_its_own_length_while_running_and_after() {
    use super::test_support::{Rig, RigSetup};
    let rig = Rig::new(RigSetup::default());
    let ended = ambilight(30);
    {
        let state = rig.state();
        state.lock_owner_recovered().strips = StripRecords::of(vec![
            (record("COM-A", 30), StripState::Running),
            (record("COM-B", 24), StripState::Running),
        ]);
    }
    super::transition::blank_serial_port(&rig.handle(), "COM-B", &ended).unwrap();
    {
        let state = rig.state();
        state.lock_owner_recovered().strips = StripRecords::of(vec![
            (record("COM-A", 30), StripState::Ended),
            (record("COM-B", 24), StripState::Ended),
        ]);
    }
    super::transition::blank_serial_port(&rig.handle(), "COM-B", &ended).unwrap();
    // Not in any record: the mode's own length, as before.
    super::transition::blank_serial_port(&rig.handle(), "COM-C", &ended).unwrap();
    let lengths: Vec<usize> = rig
        .log
        .packets()
        .into_iter()
        .map(|(_, packet)| packet.len())
        .collect();
    assert_eq!(lengths, vec![frame_len(24), frame_len(24), frame_len(30)]);
}

#[test]
fn a_port_kept_warm_keeps_its_record_through_hand_overs() {
    let _guard = worker_test_guard();
    let (mut owner, _recorder, _) = two_strips();
    assert_eq!(apply(&mut owner, ambilight(30)), "AMBILIGHT_MODE_STARTED");
    // Two scenes in a row, each on the mode's strip alone.
    for total in [30, 31] {
        let scene = ApplyRequest {
            preview_scene: true,
            ..on_two_strips(ambilight(total))
        };
        let code = apply_mode_change(&mut owner, scene).status.code;
        assert_eq!(code, "AMBILIGHT_MODE_STARTED");
    }
    assert_eq!(
        owner.strips.held_ports(),
        vec!["COM-A".to_string(), "COM-B".to_string()]
    );
    let held: Vec<(UsbOutputPlan, usize)> = owner
        .strips
        .in_state(StripState::Held)
        .map(|s| (s.plan.clone(), s.led_count))
        .collect();
    assert_eq!(held, vec![(UsbOutputPlan::Serial("COM-B".into()), 20)]);
    stop(&mut owner);
}

#[test]
fn a_retune_keeps_a_run_whose_strip_beside_it_did_not_start() {
    let _guard = worker_test_guard();
    let (mut owner, recorder, captures) = two_strips();
    *recorder.failing.lock().unwrap() = Some("COM-B".into());
    assert_eq!(apply(&mut owner, ambilight(30)), "AMBILIGHT_MODE_STARTED");
    *recorder.failing.lock().unwrap() = None;
    let mut dimmer = ambilight(30);
    dimmer.ambilight = Some(AmbilightPayload {
        brightness: 0.4,
        ..Default::default()
    });
    assert_eq!(apply(&mut owner, dimmer), "AMBILIGHT_MODE_UPDATED");
    assert_eq!(captures.load(Ordering::SeqCst), 1);
    stop(&mut owner);
}
