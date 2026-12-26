use std::net::Ipv4Addr;

use serde_json::json;

use super::config::SavedHardware;
use super::strip_set::{resolve_strips, DrivenStrip, LeftOutReason, LeftOutStrip};
use super::usb_output::UsbOutputPlan;
use crate::commands::led_output::{FirmwareProfile, LedChipType, LedColorOrder, LedWhiteTone};
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};
use crate::models::led_strips::{LedStrip, StripHardware, StripTransport};

fn serial(port: &str) -> UsbOutputPlan {
    UsbOutputPlan::Serial(port.to_string())
}

fn wled_config(last_octet: u8, port: u16, led_count: u16) -> WledSinkConfig {
    WledSinkConfig {
        ip: Ipv4Addr::new(192, 168, 1, last_octet),
        port,
        led_count,
        protocol: WledProtocol::Ddp,
    }
}

fn saved(id: &str, transport: Option<StripTransport>, enabled: bool) -> LedStrip {
    LedStrip {
        id: id.to_string(),
        name: None,
        enabled,
        transport,
        hardware: StripHardware::default(),
        layout: None,
        tape: None,
        color_correction: None,
    }
}

fn on_port(id: &str, port: &str) -> LedStrip {
    saved(
        id,
        Some(StripTransport::Serial {
            port_name: port.to_string(),
        }),
        true,
    )
}

/// A driven strip by what identifies it: the output and the saved strip it is.
fn driven(output: UsbOutputPlan, strip_id: Option<&str>) -> (UsbOutputPlan, Option<String>) {
    (output, strip_id.map(str::to_string))
}

fn ids(strips: &[DrivenStrip]) -> Vec<(UsbOutputPlan, Option<String>)> {
    strips
        .iter()
        .map(|strip| (strip.output.clone(), strip.strip_id.clone()))
        .collect()
}

fn left_out(strip_id: &str, reason: LeftOutReason) -> LeftOutStrip {
    LeftOutStrip {
        strip_id: strip_id.to_string(),
        reason,
    }
}

#[test]
fn a_wled_device_is_matched_by_its_address_whatever_its_saved_port_or_led_count() {
    let wled = saved(
        "strip-2",
        Some(StripTransport::Wled {
            sink: json!({ "ip": "192.168.1.42", "port": 21324, "ledCount": 60, "protocol": "drgb" }),
        }),
        true,
    );
    let live = UsbOutputPlan::Wled(wled_config(42, 4048, 120));
    let set = resolve_strips(std::slice::from_ref(&wled), vec![live.clone()]);
    assert_eq!(ids(&set.driven), vec![driven(live, Some("strip-2"))]);

    let other = resolve_strips(
        &[wled],
        vec![UsbOutputPlan::Wled(wled_config(43, 21324, 60))],
    );
    assert_eq!(other.driven[0].strip_id, None);
    assert_eq!(
        other.left_out,
        vec![left_out("strip-2", LeftOutReason::NotConnected)]
    );
}

#[test]
fn a_strip_that_is_off_is_not_driven_even_when_it_is_the_only_one() {
    let set = resolve_strips(
        &[saved(
            "strip-1",
            Some(StripTransport::Serial {
                port_name: "COM3".into(),
            }),
            false,
        )],
        vec![serial("COM3")],
    );
    assert!(set.driven.is_empty());
    assert_eq!(
        set.left_out,
        vec![left_out("strip-1", LeftOutReason::Disabled)]
    );
}

// -----------------------------------------------------------------------
// The rules the fan-out drives by
// -----------------------------------------------------------------------

fn layout(total: u16) -> serde_json::Value {
    json!({
        "counts": { "top": total, "right": 0, "bottom": 0, "left": 0 },
        "bottomMissing": 0,
        "cornerOwnership": "horizontal",
        "visualPreset": "vivid",
        "startAnchor": "left-end",
        "direction": "cw",
        "totalLeds": total
    })
}

#[test]
fn a_saved_strip_carries_its_own_decoded_setup() {
    let strip = LedStrip {
        layout: Some(layout(60)),
        hardware: StripHardware {
            firmware_profile: Some(json!("adalight")),
            chip_type: Some(json!("sk6812-rgbw")),
            color_order: Some(json!("RGB")),
            serial_baud: Some(json!(500_000)),
            white_tone: Some(json!("warm")),
        },
        ..on_port("strip-1", "COM3")
    };
    let set = resolve_strips(&[strip], vec![serial("COM3")]);
    let setup = set.driven[0].saved.as_ref().expect("saved setup");
    assert_eq!(setup.layout.as_ref().map(|l| l.total_leds), Some(60));
    assert_eq!(setup.profile, FirmwareProfile::Adalight);
    assert_eq!(setup.chip, LedChipType::Sk6812Rgbw);
    assert_eq!(setup.color_order, LedColorOrder::Rgb);
    let hardware = SavedHardware {
        serial_baud: Some(500_000),
        white_tone: LedWhiteTone::Warm,
        ..SavedHardware::default()
    };
    assert_eq!(setup.hardware, hardware);
    assert_eq!(set.payload_hardware(), hardware);
    assert!(resolve_strips(&[], vec![serial("COM3")]).driven[0]
        .saved
        .is_none());
}
