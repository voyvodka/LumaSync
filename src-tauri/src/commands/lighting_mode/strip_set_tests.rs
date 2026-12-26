use std::net::Ipv4Addr;

use serde_json::json;

use super::config::SavedHardware;
use super::hydrate::{hydrate_mode_payload, stamp_stand_in};
use super::strip_set::{
    resolve_strips, strips_among, strips_from, DrivenStrip, LeftOutReason, LeftOutStrip, StripSet,
};
use super::usb_output::UsbOutputPlan;
use super::{LightingModeConfig, LightingModeKind};
use crate::commands::device_connection::{command_status, SerialConnectionStatus};
use crate::commands::led_output::{FirmwareProfile, LedChipType, LedColorOrder, LedWhiteTone};
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::shell_state::PersistedShellState;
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
fn a_connected_port_no_saved_strip_names_is_driven_all_the_same() {
    let set = resolve_strips(&[], vec![serial("COM3")]);
    assert_eq!(ids(&set.driven), vec![driven(serial("COM3"), None)]);
    assert!(set.left_out.is_empty());
    assert_eq!(set.primary(), Some(&serial("COM3")));
}

#[test]
fn a_connected_port_is_matched_to_its_saved_strip() {
    let set = resolve_strips(&[on_port("strip-1", "COM3")], vec![serial("COM3")]);
    assert_eq!(
        ids(&set.driven),
        vec![driven(serial("COM3"), Some("strip-1"))]
    );
    assert!(set.left_out.is_empty());
}

#[test]
fn a_saved_strip_whose_port_is_not_connected_is_left_out() {
    let set = resolve_strips(
        &[on_port("strip-1", "COM3"), on_port("strip-2", "COM4")],
        vec![serial("COM4")],
    );
    assert_eq!(
        ids(&set.driven),
        vec![driven(serial("COM4"), Some("strip-2"))]
    );
    assert_eq!(
        set.left_out,
        vec![left_out("strip-1", LeftOutReason::NotConnected)]
    );
}

#[test]
fn the_connect_order_decides_what_comes_first_not_the_saved_order() {
    let set = resolve_strips(
        &[on_port("strip-1", "COM3"), on_port("strip-2", "COM4")],
        vec![serial("COM4"), serial("COM3")],
    );
    assert_eq!(
        ids(&set.driven),
        vec![
            driven(serial("COM4"), Some("strip-2")),
            driven(serial("COM3"), Some("strip-1")),
        ]
    );
    // The mode is still for the saved primary, wherever it came in the connect order.
    assert_eq!(set.primary(), Some(&serial("COM3")));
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
fn a_second_saved_strip_on_a_taken_port_is_left_out_as_a_duplicate() {
    let set = resolve_strips(
        &[on_port("first", "COM3"), on_port("second", "COM3")],
        vec![serial("COM3")],
    );
    assert_eq!(
        ids(&set.driven),
        vec![driven(serial("COM3"), Some("first"))]
    );
    assert_eq!(
        set.left_out,
        vec![left_out("second", LeftOutReason::DuplicateTransport)]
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

/// Two rows of a file edited by hand: the one that is on has the port, wherever the other stands.
#[test]
fn a_strip_that_is_off_takes_no_port_from_one_that_is_on() {
    for (first, second) in [(false, true), (true, false)] {
        let set = resolve_strips(
            &[
                laid_out("a", "COM3", first, Some(60)),
                laid_out("b", "COM3", second, Some(60)),
            ],
            vec![serial("COM3")],
        );
        let (on, off) = if first { ("a", "b") } else { ("b", "a") };
        assert_eq!(ids(&set.driven), vec![driven(serial("COM3"), Some(on))]);
        assert_eq!(set.left_out, vec![left_out(off, LeftOutReason::Disabled)]);
    }
}

/// `usb` is not among the saved outputs: every saved strip is off, and a port nobody saved is no strip.
#[test]
fn strips_that_are_not_chosen_are_off_whatever_their_own_switch_says() {
    let registry = LocalOutputRegistry::default();
    connect(&registry, "COM3");
    connect(&registry, "COM9");
    let saved = |targets: serde_json::Value| {
        let state = json!({ "shell-state": {
            "ledStrips": [{ "id": "desk", "enabled": true, "transport": { "kind": "serial", "portName": "COM3" } }],
            "lastOutputTargets": targets,
        } });
        PersistedShellState::from_file_json(&state.to_string()).unwrap()
    };
    let chosen = strips_from(&registry, Some(&saved(json!(["usb"])))).unwrap();
    assert_eq!(chosen.primary(), Some(&serial("COM3")));
    for targets in [json!(["hue"]), json!([])] {
        let set = strips_from(&registry, Some(&saved(targets))).unwrap();
        assert_eq!(ids(&set.driven), vec![driven(serial("COM9"), None)]);
        assert_eq!(
            set.left_out,
            vec![left_out("desk", LeftOutReason::Disabled)]
        );
    }
}

/// As `primary_strip` has it: a mode is laid out for a strip this build can light.
#[test]
fn a_strip_of_a_later_build_is_never_what_the_mode_is_for() {
    let registry = LocalOutputRegistry::default();
    connect(&registry, "COM3");
    let state = json!({ "shell-state": { "ledStrips": [
        { "id": "later", "transport": { "kind": "matter", "node": 7 }, "layout": layout(30) },
        { "id": "desk", "transport": { "kind": "serial", "portName": "COM3" }, "layout": layout(60) },
    ] } });
    let saved = PersistedShellState::from_file_json(&state.to_string()).unwrap();
    let set = strips_from(&registry, Some(&saved)).unwrap();
    assert_eq!(set.primary_saved, saved.primary_strip().map(|one| one.id));
    assert_eq!(set.primary_saved.as_deref(), Some("desk"));
    assert_eq!(
        set.left_out,
        vec![left_out("later", LeftOutReason::NotConnected)]
    );
}

#[test]
fn a_saved_strip_that_names_no_port_or_device_is_left_out() {
    let set = resolve_strips(&[saved("strip-1", None, true)], vec![]);
    assert!(set.driven.is_empty());
    assert_eq!(
        set.left_out,
        vec![left_out("strip-1", LeftOutReason::NotConnected)]
    );
}

#[test]
fn the_primary_is_the_one_output_the_mode_is_for() {
    assert_eq!(StripSet::default().primary(), None);
    assert_eq!(
        resolve_strips(&[], vec![serial("COM3")]).primary(),
        Some(&serial("COM3"))
    );
    let wled = UsbOutputPlan::Wled(wled_config(42, 4048, 120));
    assert_eq!(
        resolve_strips(&[], vec![wled.clone(), serial("COM3")]).primary(),
        Some(&wled)
    );
}

fn connect(registry: &LocalOutputRegistry, port: &str) {
    registry.serial_connected(SerialConnectionStatus {
        port_name: Some(port.to_string()),
        connected: true,
        status: command_status("CONNECT_OK", "ok", None),
        updated_at_unix_ms: 5,
        firmware: None,
    });
}

#[test]
fn the_registry_lists_every_connected_output_earliest_first_and_drives_the_first() {
    let registry = LocalOutputRegistry::default();
    connect(&registry, "COM4");
    registry.wled_bound(wled_config(42, 4048, 120));
    connect(&registry, "COM3");
    // Connected again, a port keeps its place.
    connect(&registry, "COM4");

    assert_eq!(
        registry.connected_outputs(),
        vec![
            serial("COM4"),
            UsbOutputPlan::Wled(wled_config(42, 4048, 120)),
            serial("COM3")
        ]
    );
    assert_eq!(registry.driven(), Some(serial("COM4")));
}

// The guard for 3b-1: only a connected output is driven. A port that failed to connect, or was
// unplugged, keeps its entry for the Devices page but must not be planned for.
#[test]
fn a_port_that_is_not_connected_is_not_driven_and_its_strip_is_left_out() {
    let registry = LocalOutputRegistry::default();
    connect(&registry, "COM3");
    registry.serial_failed(
        Some("COM5"),
        SerialConnectionStatus {
            port_name: Some("COM5".to_string()),
            connected: false,
            status: command_status("PORT_BUSY", "busy", None),
            updated_at_unix_ms: 6,
            firmware: None,
        },
    );
    registry
        .serial_lost("COM3", u128::MAX)
        .expect("the connected port goes away");

    assert!(registry.connected_outputs().is_empty());
    let set = resolve_strips(
        &[on_port("strip-1", "COM3"), on_port("strip-5", "COM5")],
        registry.connected_outputs(),
    );
    assert!(set.driven.is_empty());
    assert_eq!(
        set.left_out,
        vec![
            left_out("strip-1", LeftOutReason::NotConnected),
            left_out("strip-5", LeftOutReason::NotConnected),
        ]
    );
}

#[test]
fn the_strips_an_apply_plans_with_read_the_saved_file_and_refuse_a_poisoned_registry() {
    let registry = LocalOutputRegistry::default();
    connect(&registry, "COM3");
    let persisted = PersistedShellState::from_file_json(
        &json!({ "shell-state": { "ledStrips": [{ "id": "desk", "enabled": true, "transport": { "kind": "serial", "portName": "COM3" } }] } })
            .to_string(),
    );
    let set = strips_from(&registry, persisted.as_ref()).expect("plans");
    assert_eq!(ids(&set.driven), vec![driven(serial("COM3"), Some("desk"))]);
    assert!(set.summary().contains("serial:COM3->desk"));

    assert_eq!(
        ids(&strips_from(&registry, None).expect("plans").driven),
        vec![driven(serial("COM3"), None)]
    );

    registry.poison_for_tests();
    let refused = strips_from(&registry, None).expect_err("a poisoned registry refuses");
    assert!(refused.starts_with("LIGHTING_CONNECTION_STATE_LOCK_FAILED"));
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

fn laid_out(id: &str, port: &str, enabled: bool, total: Option<u16>) -> LedStrip {
    LedStrip {
        layout: total.map(layout),
        ..saved(
            id,
            Some(StripTransport::Serial {
                port_name: port.to_string(),
            }),
            enabled,
        )
    }
}

#[test]
fn the_mode_is_for_the_saved_primary_when_it_is_connected() {
    // strip-1 is the saved primary but connected second.
    let set = resolve_strips(
        &[
            laid_out("strip-1", "COM3", true, Some(60)),
            laid_out("strip-2", "COM4", true, Some(60)),
        ],
        vec![serial("COM4"), serial("COM3")],
    );
    assert_eq!(set.primary_saved.as_deref(), Some("strip-1"));
    assert_eq!(set.payload_index(), Some(1));
    assert_eq!(set.primary(), Some(&serial("COM3")));
}

#[test]
fn the_mode_falls_back_to_the_earliest_connected_rather_than_to_nothing() {
    let unplugged_primary = resolve_strips(
        &[
            laid_out("strip-1", "COM3", true, Some(60)),
            laid_out("strip-2", "COM4", true, Some(60)),
        ],
        vec![serial("COM4")],
    );
    assert_eq!(unplugged_primary.payload_index(), Some(0));

    // Not to one that is off.
    let all_disabled = resolve_strips(
        &[laid_out("strip-1", "COM3", false, Some(60))],
        vec![serial("COM3")],
    );
    assert_eq!(all_disabled.primary_saved, None);
    assert_eq!(all_disabled.payload_index(), None);

    let unsaved = resolve_strips(&[], vec![serial("COM3"), serial("COM4")]);
    assert_eq!(unsaved.payload_index(), Some(0));
    assert_eq!(resolve_strips(&[], vec![]).payload_index(), None);
}

#[test]
fn a_strip_without_a_layout_stands_in_behind_one_that_is_laid_out() {
    let away = |first: Option<u16>, second: Option<u16>, third: Option<u16>, ports: &[&str]| {
        let saved = [
            laid_out("strip-1", "COM3", true, first),
            laid_out("strip-2", "COM4", true, second),
            laid_out("strip-3", "COM5", true, third),
        ];
        let set = resolve_strips(&saved, ports.iter().map(|port| serial(port)).collect());
        set.primary().cloned()
    };
    let both = ["COM4", "COM5"];
    assert_eq!(away(Some(60), None, None, &["COM4"]), Some(serial("COM4")));
    assert_eq!(away(Some(60), Some(1), None, &both), Some(serial("COM4")));
    assert_eq!(away(Some(60), None, Some(30), &both), Some(serial("COM5")));
    assert_eq!(away(None, None, Some(30), &both), Some(serial("COM5")));
    assert_eq!(away(None, None, None, &both), Some(serial("COM4")));
    // Nor is the primary itself taken before one that is, or after one that is not.
    let all = ["COM4", "COM5", "COM3"];
    assert_eq!(away(None, None, Some(30), &all), Some(serial("COM5")));
    assert_eq!(away(None, None, None, &all), Some(serial("COM3")));
    assert_eq!(away(Some(60), Some(30), None, &all), Some(serial("COM3")));
    // A port no strip is saved for has nothing to be set up.
    let unsaved = ["COM4", "COM9"];
    assert_eq!(away(Some(60), None, None, &unsaved), Some(serial("COM9")));
}

#[test]
fn a_stand_in_without_a_layout_is_still_written_in_its_own_format() {
    let board = |id: &str, port: &str, profile: &str| LedStrip {
        hardware: StripHardware {
            firmware_profile: Some(json!(profile)),
            ..StripHardware::default()
        },
        ..on_port(id, port)
    };
    let saved = [
        board("a", "COM3", "lumasync-v1"),
        board("b", "COM4", "adalight"),
    ];
    let mut mode = LightingModeConfig::default();
    stamp_stand_in(&mut mode, &resolve_strips(&saved, vec![serial("COM4")]));
    assert_eq!(mode.firmware_profile, Some(FirmwareProfile::Adalight));
}

/// The saved layout is the first strip's, and a run in one colour would be cut to that length.
#[test]
fn no_layout_is_read_for_a_stand_in_that_has_none() {
    let saved = || {
        let state = json!({ "shell-state": { "ledStrips": [
            { "id": "a", "enabled": true, "hardware": {}, "layout": layout(60),
              "transport": { "kind": "serial", "portName": "COM3" } },
            { "id": "b", "enabled": true, "hardware": {},
              "transport": { "kind": "serial", "portName": "COM4" } },
        ] } });
        PersistedShellState::from_file_json(&state.to_string())
    };
    for (port, leds) in [("COM4", None), ("COM3", Some(60))] {
        let mut mode = LightingModeConfig {
            kind: LightingModeKind::Solid,
            ..LightingModeConfig::default()
        };
        let strips = strips_among(vec![serial(port)], saved().as_ref());
        stamp_stand_in(&mut mode, &strips);
        hydrate_mode_payload(&mut mode, &saved);
        assert_eq!(mode.led_calibration.map(|layout| layout.total_leds), leds);
    }
}

#[test]
fn beside_the_mode_s_strip_every_saved_enabled_strip_is_driven_of_either_kind() {
    let wled = WledSinkConfig {
        ip: Ipv4Addr::new(192, 168, 1, 9),
        port: 21324,
        led_count: 60,
        protocol: WledProtocol::Ddp,
    };
    let strips = [
        laid_out("primary", "COM1", true, Some(60)),
        laid_out("good", "COM2", true, Some(90)),
        laid_out("off", "COM3", false, Some(60)),
        laid_out("bare", "COM4", true, None),
        laid_out("one", "COM5", true, Some(1)),
        LedStrip {
            layout: Some(
                json!({ "totalLeds": 60, "counts": { "top": 10, "right": 0, "bottom": 0, "left": 0 },
                "bottomMissing": 0, "cornerOwnership": "horizontal", "visualPreset": "vivid",
                "startAnchor": "left-end", "direction": "cw" }),
            ),
            ..laid_out("broken", "COM6", true, None)
        },
        LedStrip {
            layout: Some(layout(60)),
            ..saved(
                "panel",
                Some(StripTransport::Wled {
                    sink: json!({ "ip": "192.168.1.9" }),
                }),
                true,
            )
        },
    ];
    let set = resolve_strips(
        &strips,
        vec![
            serial("COM1"),
            serial("COM2"),
            serial("COM3"),
            serial("COM4"),
            serial("COM5"),
            serial("COM6"),
            UsbOutputPlan::Wled(wled),
            serial("COM7"),
        ],
    );
    let fan = set.fan_out();
    assert_eq!(fan.payload, Some(0));
    // Laid out or not, the device beside a cable too.
    assert_eq!(fan.others, vec![1, 2, 3, 4, 5]);
    assert_eq!(set.left_out, vec![left_out("off", LeftOutReason::Disabled)]);
    // The place among those driven.
    assert_eq!(fan.unsaved, vec![6]);
    assert!(set.summary().contains("others:[1, 2, 3, 4, 5]"));
}

#[test]
fn a_disabled_strip_is_left_out_before_its_layout_is_looked_at() {
    let set = resolve_strips(
        &[
            laid_out("primary", "COM1", true, Some(60)),
            laid_out("off", "COM2", false, None),
        ],
        vec![serial("COM1"), serial("COM2")],
    );
    assert_eq!(set.left_out, vec![left_out("off", LeftOutReason::Disabled)]);
    assert!(set.fan_out().others.is_empty());
}

#[test]
fn the_mode_s_strip_keeps_today_s_rules_whatever_its_own_setup() {
    // The payload has no layout; it is driven all the same, the others judged.
    let set = resolve_strips(
        &[laid_out("only", "COM1", true, None)],
        vec![serial("COM1")],
    );
    let fan = set.fan_out();
    assert_eq!(fan.payload, Some(0));
    assert!(fan.others.is_empty());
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

/// Whichever strip takes the mode brings its own speed: the saved primary's says nothing about
/// another controller, and a port no strip names has none.
#[test]
fn the_mode_carries_the_hardware_of_the_strip_it_is_for() {
    let at = |id: &str, port: &str, baud: u32| LedStrip {
        layout: Some(layout(60)),
        hardware: StripHardware {
            firmware_profile: Some(json!("adalight")),
            serial_baud: Some(json!(baud)),
            ..StripHardware::default()
        },
        ..on_port(id, port)
    };
    let saved = [at("a", "COM3", 500_000), at("b", "COM4", 1_000_000)];
    let stamped = |connected: &[&str]| {
        let set = resolve_strips(&saved, connected.iter().map(|port| serial(port)).collect());
        let mut mode = LightingModeConfig {
            firmware_profile: Some(FirmwareProfile::Adalight),
            ..LightingModeConfig::default()
        };
        stamp_stand_in(&mut mode, &set);
        mode
    };

    assert_eq!(stamped(&["COM4", "COM3"]).serial_baud(), 500_000);
    assert_eq!(stamped(&["COM4"]).serial_baud(), 1_000_000);
    assert_eq!(stamped(&["COM9"]).serial_baud(), 115_200);
    assert_eq!(stamped(&[]).serial_baud(), 115_200);

    // Kept under LumaSync v1, and not used there. No request or window ever sees it.
    let mut native = stamped(&["COM3"]);
    native.firmware_profile = Some(FirmwareProfile::LumaSyncV1);
    assert_eq!(native.serial_baud(), 115_200);
    native.firmware_profile = None;
    assert_eq!(native.serial_baud(), 115_200);
    let wire = serde_json::to_string(&native).unwrap();
    assert!(
        !wire.contains("saved") && !wire.contains("500000"),
        "{wire}"
    );
}
