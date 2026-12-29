//! `normalize_mode_config` and the request's wire shape.

use super::config::normalize_mode_config;
use super::{AmbilightPayload, LightingModeConfig, LightingModeKind};
use crate::commands::led_output::{ColorCorrectionConfig, FirmwareProfile, LedColorOrder};

// ---------------------------------------------------------------------------
// normalize_mode_config — color_correction and firmware_profile passthrough
// ---------------------------------------------------------------------------

#[test]
fn normalize_mode_config_passthrough_color_correction_and_firmware_profile() {
    let corrections = ColorCorrectionConfig {
        gamma_r: 1.8,
        gamma_g: 2.0,
        gamma_b: 2.2,
        kelvin: 4000,
        saturation: 0.8,
        ..ColorCorrectionConfig::default()
    };
    let profile = FirmwareProfile::Adalight;

    let input = LightingModeConfig {
        effect: None,
        kind: LightingModeKind::Ambilight,
        solid: None,
        ambilight: Some(AmbilightPayload {
            brightness: 0.75,
            ..Default::default()
        }),
        targets: None,
        display_id: None,
        led_calibration: None,
        color_correction: Some(corrections.clone()),
        firmware_profile: Some(profile),
        chip_type: None,
        color_order: None,
        room_geometry: None,
        ..LightingModeConfig::default()
    };

    let normalized = normalize_mode_config(input);

    assert_eq!(
        normalized.color_correction,
        Some(corrections),
        "color_correction must be preserved through normalization"
    );
    assert_eq!(
        normalized.firmware_profile,
        Some(FirmwareProfile::Adalight),
        "firmware_profile must be preserved through normalization"
    );
}

#[test]
fn color_order_round_trips_as_color_order_and_is_omitted_when_absent() {
    let parsed: LightingModeConfig =
        serde_json::from_str(r#"{"kind":"ambilight","colorOrder":"grb"}"#).expect("parse");
    assert_eq!(parsed.color_order, Some(LedColorOrder::Grb));
    let echoed = serde_json::to_value(&parsed).expect("serialize");
    assert_eq!(echoed["colorOrder"], serde_json::json!("grb"));

    let plain = serde_json::to_value(LightingModeConfig::default()).expect("serialize");
    assert!(
        plain.get("colorOrder").is_none(),
        "an unset order keeps the echoed mode byte-identical"
    );
}

#[test]
fn an_output_delay_reads_as_the_frontend_reads_it() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../src/shared/contracts/__tests__/fixtures/outputDelay.parity.json"
    ))
    .expect("fixture parses");
    for case in fixture["cases"].as_array().expect("cases") {
        let payload: AmbilightPayload =
            serde_json::from_value(case["ambilight"].clone()).expect("the payload still reads");
        assert_eq!(payload.brightness, 0.5, "case: {}", case["name"]);
        assert_eq!(
            payload.output_delay_ms.map(u64::from),
            case["outputDelayMs"].as_u64(),
            "case: {}",
            case["name"]
        );
        // One that names none is saved without the key, not as a 0 or a null.
        let saved = serde_json::to_value(&payload).unwrap();
        assert_eq!(
            saved.get("outputDelayMs").is_some(),
            payload.output_delay_ms.is_some()
        );
    }
}

/// A file edited by hand, or written by another build: the mode and everything else in it still count.
#[test]
fn one_bad_number_costs_that_number_and_not_the_saved_mode() {
    let saved = serde_json::json!({
        "kind": "solid",
        "solid": { "r": 300, "g": 12.0, "b": "blue", "brightness": null, "kelvin": 4000 },
        "ambilight": { "brightness": "full", "saturation": 1.5, "lightingSmoothingPreset": "wild" },
        "effect": 7
    });
    let mode: LightingModeConfig = serde_json::from_value(saved).expect("the mode still reads");
    assert_eq!(mode.kind, LightingModeKind::Solid);
    let solid = mode.solid.expect("its own payload");
    assert_eq!((solid.r, solid.g, solid.b), (255, 12, 255));
    assert_eq!((solid.brightness, solid.kelvin), (1.0, Some(4000)));
    let ambilight = mode.ambilight.expect("the other one");
    assert_eq!(
        (ambilight.brightness, ambilight.saturation),
        (1.0, Some(1.5))
    );
    assert_eq!(ambilight.lighting_smoothing_preset, None);
    assert!(mode.effect.is_none());
}
