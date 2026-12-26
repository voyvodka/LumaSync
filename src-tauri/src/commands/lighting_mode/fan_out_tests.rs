//! A run driving every strip of its set: what each strip is sent, which ports the run
//! holds, what an Off or a Solid blanks, and when a retune keeps the run.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::json;

use super::runtime::LightingRuntimeOwner;
use super::strip_set::{resolve_strips, StripSet};
use super::test_support::{let_the_worker_run, worker_test_guard, StillFrame};
use super::transition::{apply_mode_change, stop_previous, ApplyRequest};
use super::usb_output::UsbOutputPlan;
use super::{AmbilightPayload, LightingModeConfig, LightingModeKind, SolidColorPayload};
use crate::commands::ambilight_capture::CapturedFrame;
use crate::commands::led_calibration::{LedCalibrationConfig, LedSegmentCounts};
use crate::commands::led_output::{
    LedColorOrder, LedOutputBridge, LedOutputError, LedPacketSender,
};
use crate::models::led_strips::{LedStrip, StripHardware, StripTransport};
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

fn shows(packet: &[u8]) -> &[u8] {
    &packet[5..packet.len() - 1]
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
            painted: None,
        }),
        ..ambilight(total)
    }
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
