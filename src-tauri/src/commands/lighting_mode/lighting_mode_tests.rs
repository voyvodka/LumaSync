//! The mode state machine end to end: the target gates, Hue sampling and its
//! live stream, room geometry, the ambilight fast path, Solid's full-strip
//! frame, output-stamp hydration and the overlay's feed.

use super::runtime::LightingRuntimeOwner;
use super::test_support::StillFrame;
use super::transition::{apply_mode_change, ApplyRequest};
use super::{LightingModeConfig, LightingModeKind, SolidColorPayload};
use crate::commands::ambilight_capture::CapturedFrame;
use crate::commands::hue::frame::{HueAreaChannel, HueScreenRegion};
use crate::commands::led_output::{
    ColorCorrectionConfig, LedChipType, LedOutputBridge, LedOutputError, LedPacketSender,
};
use crate::models::room_map::{RoomDimensions, RoomGeometry, RoomSampling, TvAnchorPlacement};
use std::sync::{Arc, Mutex};
#[derive(Default)]
struct FakeLedSender {
    writes: Mutex<Vec<(String, Vec<u8>)>>,
}

impl LedPacketSender for FakeLedSender {
    fn send(&self, port_name: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        self.writes
            .lock()
            .expect("writes lock poisoned")
            .push((port_name.to_string(), packet.to_vec()));
        Ok(())
    }

    fn disconnect_session(&self, _port_name: &str) {}
}

/// 4 × 5 × 2.5 m room, 1.2 m TV centred on the TV wall, default mount (1.0 m).
fn room_geometry(
    placements: Vec<crate::commands::hue::state_store::HueChannelPlacementOverride>,
) -> RoomSampling {
    RoomSampling::WithScreen(RoomGeometry {
        dimensions: RoomDimensions {
            width_meters: 4.0,
            depth_meters: 5.0,
            height_meters: 2.5,
        },
        tv: TvAnchorPlacement {
            x: 1.4,
            y: 0.0,
            width: 1.2,
            height: 0.1,
            rotation: None,
            locked: None,
            mount_height_meters: None,
        },
        hue_placements: placements,
        light_places: Vec::new(),
        runs: Vec::new(),
    })
}

fn placement(
    channel_id: u8,
    x: f32,
    y: f32,
    z: Option<f32>,
) -> crate::commands::hue::state_store::HueChannelPlacementOverride {
    crate::commands::hue::state_store::HueChannelPlacementOverride {
        channel_id,
        light_key: None,
        fixture: None,
        look_at: None,
        standing: Default::default(),
        position_x: x,
        position_y: y,
        position_z: z,
    }
}

fn channel(channel_id: u8, x: f32, y: f32, z: Option<f32>) -> HueAreaChannel {
    HueAreaChannel {
        channel_id,
        light_key: None,
        bridge_position: None,
        light_ids: vec![format!("light-{channel_id}")],
        screen_region: HueScreenRegion::Center,
        position_x: x,
        position_y: y,
        position_z: z,
        fixture: None,
    }
}

#[test]
fn room_geometry_placements_overlay_the_stream_channels_by_channel_id() {
    // Ordinal 1 is channel 3: matching by position in the list would move
    // the wrong light.
    let channels = [channel(0, -0.5, 1.0, None), channel(3, 0.0, 1.0, None)];
    let unmoved = super::sampling::hue_sample_table(&channels, Some(&room_geometry(Vec::new())));
    let moved = super::sampling::hue_sample_table(
        &channels,
        Some(&room_geometry(vec![
            placement(3, 0.3, 1.0, Some(1.0)),
            placement(9, 0.9, 0.0, None),
        ])),
    );
    assert_eq!(moved.sample_points[0], unmoved.sample_points[0]);
    assert!((moved.sample_points[1].0 - 1.0).abs() < 1e-5);
    assert!((moved.sample_points[1].1 - 1.0).abs() < 1e-5);
    assert_eq!(
        moved.sample_points.len(),
        2,
        "an unknown channel_id is skipped"
    );
}

// -----------------------------------------------------------------------
// Solid mode — full-strip USB encoding (v1.5 hardware repro)
//
// Latent bug (HEAD): the Solid arm encoded `&[[r, g, b]]` (a 1-element
// slice), so the firmware received a 9-byte frame with count=1 and only
// LED #0 was painted. These tests exercise the full-strip path against
// an in-memory `FakeLedSender` that records every packet it receives.
// -----------------------------------------------------------------------

/// Returns a clone of the fake sender so the test can read the recorded writes back. Returning the
/// `Arc<FakeLedSender>` is sufficient because the sender is always wrapped
/// in `Arc<dyn LedPacketSender>` inside the bridge.
fn owner_with_recording_sender() -> (LightingRuntimeOwner, Arc<FakeLedSender>) {
    let recorder: Arc<FakeLedSender> = Arc::new(FakeLedSender::default());
    let owner = LightingRuntimeOwner {
        output_bridge: LedOutputBridge::from_sender(recorder.clone()),
        frame_source_factory: Arc::new(|_req: super::runtime::AmbilightCaptureRequest| {
            Ok(Box::new(StillFrame::new(CapturedFrame::new(
                2,
                2,
                vec![[10, 20, 30], [40, 50, 60], [70, 80, 90], [100, 110, 120]],
            ))))
        }),
        ..Default::default()
    };
    (owner, recorder)
}

fn calibration_with_total_leds(
    total: u16,
) -> crate::commands::led_calibration::LedCalibrationConfig {
    use crate::commands::led_calibration::LedSegmentCounts;
    // Distribute the requested total across the four edges so
    // `build_led_sequence` produces a non-degenerate sequence. The exact
    // distribution does not matter for the byte-count assertions below;
    // what matters is that `total_leds` matches the segment sum.
    let top = total / 2;
    let right = (total - top) / 2;
    let bottom = (total - top - right) / 2;
    let left = total - top - right - bottom;
    crate::commands::led_calibration::LedCalibrationConfig {
        template_id: None,
        counts: LedSegmentCounts {
            top,
            right,
            bottom,
            left,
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

fn solid_with_calibration(total_leds: u16) -> LightingModeConfig {
    LightingModeConfig {
        effect: None,
        kind: LightingModeKind::Solid,
        solid: Some(SolidColorPayload {
            r: 255,
            g: 0,
            b: 0,
            brightness: 1.0,
            kelvin: None,
            painted: None,
        }),
        ambilight: None,
        targets: Some(vec!["usb".to_string()]),
        display_id: None,
        led_calibration: Some(calibration_with_total_leds(total_leds)),
        color_correction: None,
        firmware_profile: None,
        chip_type: None,
        color_order: None,
        room_geometry: None,
        ..LightingModeConfig::default()
    }
}

// -----------------------------------------------------------------------
// LED tests — output-stamp hydration + enrichment gating
// -----------------------------------------------------------------------

const SK6812_SHELL_STATE: &str = r#"{"shell-state":{"selectedChipType":"sk6812-rgbw"}}"#;

/// A shell-state file body as the store would load it.
fn persisted(raw: &str) -> Option<crate::commands::shell_state::PersistedShellState> {
    crate::commands::shell_state::PersistedShellState::from_file_json(raw)
}

/// A payload as the LED control popup sends it — kind + settings, no
/// output stamps — run through the same hydration chain `set_lighting_mode`
/// uses, with the persisted shell state injected in place of the store.
fn hydrated_like_set_lighting_mode(
    mut payload: LightingModeConfig,
    shell_state: &'static str,
) -> LightingModeConfig {
    super::hydrate::hydrate_mode_payload(&mut payload, &|| persisted(shell_state));
    payload
}

/// Solid built its packet from the firmware profile alone, so an SK6812
/// strip got three-byte pixels from every window, stamped or not.
#[test]
fn solid_on_sk6812_writes_four_byte_rgbw_pixels() {
    let (mut owner, recorder) = owner_with_recording_sender();
    let mut solid = solid_with_calibration(10);
    solid.solid = Some(SolidColorPayload {
        r: 255,
        g: 255,
        b: 255,
        brightness: 1.0,
        kelvin: None,
        painted: None,
    });
    let hydrated = hydrated_like_set_lighting_mode(solid, SK6812_SHELL_STATE);

    let result = apply_mode_change(&mut owner, ApplyRequest::on_port(hydrated, "COM-RGBW"));
    assert_eq!(result.status.code, "SOLID_MODE_APPLIED");

    let writes = recorder.writes.lock().expect("writes lock poisoned");
    let (_, packet) = &writes[0];
    assert_eq!(packet.len(), 5 + 4 * 10 + 1, "SK6812 Solid frame is RGBW");
    assert_eq!(u16::from_le_bytes([packet[3], packet[4]]), 10);
    // White drives the dedicated W emitter, not the three colour dies.
    assert_eq!(&packet[5..9], &[0, 0, 0, 255]);
    let checksum = packet[..packet.len() - 1]
        .iter()
        .fold(0_u8, |acc, byte| acc ^ byte);
    assert_eq!(packet[packet.len() - 1], checksum);
}

/// The default setup (LumaSync v1 + WS2812B) used to ignore the gamma
/// sliders on Solid too, because it shared the hardcoded-2.2 encoder.
#[test]
fn solid_on_the_default_setup_applies_the_user_gamma() {
    let solid_grey = |gamma: f32| {
        let (mut owner, recorder) = owner_with_recording_sender();
        let mut solid = solid_with_calibration(3);
        solid.solid = Some(SolidColorPayload {
            r: 128,
            g: 128,
            b: 128,
            brightness: 1.0,
            kelvin: None,
            painted: None,
        });
        solid.color_correction = Some(ColorCorrectionConfig {
            gamma_r: gamma,
            gamma_g: gamma,
            gamma_b: gamma,
            ..ColorCorrectionConfig::default()
        });
        let result = apply_mode_change(&mut owner, ApplyRequest::on_port(solid, "COM-GAMMA"));
        assert_eq!(result.status.code, "SOLID_MODE_APPLIED");
        let writes = recorder.writes.lock().expect("writes lock poisoned");
        writes[0].1.clone()
    };

    let linear = solid_grey(1.0);
    let default = solid_grey(2.2);
    assert_eq!(&linear[0..2], &[0xAA, 0x55], "still the LumaSync v1 frame");
    assert_eq!(&linear[5..14], &[128; 9], "gamma 1.0 leaves mid-grey alone");
    assert_eq!(&default[5..14], &[56; 9], "gamma 2.2 maps 128 to 56");
}

/// Caller-wins: a stamp the payload already carries is never replaced.
#[test]
fn hydration_never_overrides_a_stamped_chip_type() {
    let mut stamped = solid_with_calibration(10);
    stamped.chip_type = Some(LedChipType::Ws2812bGrb);
    let hydrated = hydrated_like_set_lighting_mode(stamped, SK6812_SHELL_STATE);
    assert_eq!(hydrated.chip_type, Some(LedChipType::Ws2812bGrb));
}

/// `stop_led_test_pattern`'s restore, run through the real chain: the
/// snapshot helper, the hydration `apply_and_broadcast` performs, then
/// `apply_mode_change`, with the persisted shell state injected.
fn restored_after_test(prior: LightingModeConfig, shell_state: String) -> LightingModeConfig {
    let load = || persisted(&shell_state);
    let mut restore = super::led_test_pattern::restore_mode_after_test(
        Some(prior),
        &super::tuning::StoredTuning::default(),
        &super::strip_set::StripSet::default(),
        &load,
        None,
    );
    super::hydrate::hydrate_mode_payload(&mut restore, &load);
    restore
}

/// The calibration editor saves, then stops its test. The stale layout on
/// the snapshot has more than one LED, so caller-wins hydration would keep
/// it over the layout just written to disk.
#[test]
fn stopping_a_test_restores_the_calibration_saved_during_it() {
    let (mut owner, recorder) = owner_with_recording_sender();
    let prior = solid_with_calibration(10);
    let shell_state = serde_json::json!({
        "shell-state": { "ledCalibration": calibration_with_total_leds(20) }
    })
    .to_string();

    let restored = restored_after_test(prior, shell_state);
    let result = apply_mode_change(&mut owner, ApplyRequest::on_port(restored, "COM-CAL"));
    assert_eq!(result.status.code, "SOLID_MODE_APPLIED");
    let writes = recorder.writes.lock().expect("writes lock poisoned");
    let (_, packet) = &writes[0];
    assert_eq!(u16::from_le_bytes([packet[3], packet[4]]), 20);
}
