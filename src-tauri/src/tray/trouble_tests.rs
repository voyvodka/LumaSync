use serde_json::Value;

use super::*;
use crate::lights::wire::LightHardware;

pub(in crate::tray) fn light(id: &str, brand: LightBrand, state: LightState) -> LightRow {
    LightRow {
        id: id.into(),
        brand: Some(brand),
        name: None,
        device_name: None,
        address: Some("COM7".into()),
        on: true,
        enabled: true,
        state,
        reason: None,
        detail: None,
        layout: None,
        tape: None,
        hardware: LightHardware::default(),
        device_zones: None,
        after_off: None,
        firmware: None,
        device: None,
    }
}

/// `trayWords.parity.json` holds it to `lightViewOf`, which every window goes by.
#[test]
fn a_light_has_the_word_the_windows_give_it_but_for_one_that_is_not_reached() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../src/features/tray/__tests__/fixtures/trayWords.parity.json"
    ))
    .unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let brand = LightBrand::named(case["brand"].as_str().unwrap()).unwrap();
        let mut states = [
            LightState::Off,
            LightState::Ready,
            LightState::Opening,
            LightState::Lit,
            LightState::Silent,
            LightState::Unplugged,
            LightState::Taken,
            LightState::Blocked,
        ]
        .into_iter();
        let named = |state: &LightState| serde_json::to_value(state).unwrap() == case["state"];
        let mut row = light("a", brand, states.find(named).expect("a state of the wire"));
        row.on = case["on"].as_bool().unwrap();
        row.reason = [
            LightReason::NoAnswer,
            LightReason::PortInUse,
            LightReason::PortRefused,
            LightReason::PermissionDenied,
            LightReason::Replug,
            LightReason::NoDevice,
            LightReason::SetZoneCount,
            LightReason::NeedsPairing,
            LightReason::NoLights,
            LightReason::Held,
            LightReason::OtherApp,
            LightReason::NewerVersion,
            LightReason::NotOffered,
            LightReason::Unheard,
            LightReason::PressButton,
            LightReason::AllowLocalControl,
            LightReason::UpdateFirmware,
            LightReason::PowerCycle,
            LightReason::SetUniverse,
            LightReason::SwitchOffDynamicLighting,
            LightReason::AllowInFirewall,
            LightReason::OtherDevice,
            LightReason::Unsupported,
            LightReason::KeychainLocked,
            LightReason::Fault,
        ]
        .into_iter()
        .find(|reason| serde_json::to_value(reason).unwrap() == case["reason"]);
        let word = match wrong_with(&row) {
            None => Value::Null,
            Some(Wrong::Leds) => "leds".into(),
            Some(Wrong::Says(word)) => word.key().into(),
        };
        assert_eq!(word, case["word"], "{case}");
    }
}
