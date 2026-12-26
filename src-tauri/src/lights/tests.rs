//! The list from what is saved and what is known, case by case from the shared fixture, and over the
//! real transaction for what a run leaves behind.

use std::collections::BTreeSet;
use std::sync::Arc;

use ::lights::driver::{Met, Pace, Trouble, UserStep};
use ::lights::life::State;
use ::lights::shape::{CountFrom, Shape};
use serde_json::{json, Map, Value};

use super::host::{Facts, Report, KEYS_LOCKED, NO_PERMISSION, TAKEN};
use super::list::{rows_of, BrandReports};
use super::roster::Said;
use super::saved::{self, Saved};
use super::standing::{left_out_of_a_run, port_trouble, Answered, HueFacts};
use super::wire::{LightBrand, LightReason, LightRow, LightState};
use crate::commands::device_connection::{
    command_status, SerialConnectionStatus, SerialFirmwareInfo, SerialPortDescriptor,
    UsbPortMetadata,
};
use crate::commands::hue::health::HueBridgeVerdict;
use crate::commands::hue::state_store::HueRuntimeState;
use crate::commands::led_output::{FirmwareProfile, WirePixelLayout};
use crate::commands::lighting_mode::snapshot::{BootHueRetryState, HueLeftOutReason};
use crate::commands::local_outputs::{LocalFacts, LocalOutputRegistry, NotStarted, UsbOutputPlan};
use crate::commands::runtime_telemetry::{FailingOutput, SendTrouble};
use crate::commands::status::CommandStatus;
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};
use crate::models::led_strips::{primary_strip, strips_chosen};

const FIXTURE: &str = include_str!("../../../src/shared/contracts/__tests__/fixtures/lights.json");

/// The fixture with the layouts put where they are named.
fn fixture() -> Value {
    fn place(value: &mut Value, layouts: &Value) {
        match value {
            Value::Object(fields) => {
                for (key, value) in fields {
                    match value.as_str() {
                        Some(name) if key == "layout" || key == "ledCalibration" => {
                            *value = layouts[name].clone();
                        }
                        _ => place(value, layouts),
                    }
                }
            }
            Value::Array(items) => items.iter_mut().for_each(|item| place(item, layouts)),
            _ => {}
        }
    }
    let mut fixture: Value = serde_json::from_str(FIXTURE).expect("the fixture parses");
    let layouts = fixture["layouts"].clone();
    place(&mut fixture["wire"], &layouts);
    fixture
}

pub(super) fn listed(name: &str, supported: bool, product: Option<&str>) -> SerialPortDescriptor {
    SerialPortDescriptor {
        name: name.to_string(),
        kind: "usb".to_string(),
        is_supported: supported,
        support_reason: String::new(),
        usb: Some(UsbPortMetadata {
            vid: 0x1A86,
            pid: 0x7523,
            manufacturer: None,
            product: product.map(str::to_string),
            serial_number: None,
            location: None,
        }),
    }
}

pub(super) fn answer(port: &str, connected: bool, code: &str) -> SerialConnectionStatus {
    SerialConnectionStatus {
        port_name: connected.then(|| port.to_string()),
        connected,
        status: command_status(code, "test", None),
        updated_at_unix_ms: 1,
        firmware: None,
    }
}

pub(super) fn wled_at(ip: &str, led_count: u16) -> WledSinkConfig {
    WledSinkConfig {
        ip: ip.parse().unwrap(),
        port: 4048,
        led_count,
        protocol: WledProtocol::Ddp,
    }
}

fn output(name: &str) -> UsbOutputPlan {
    match name.parse() {
        Ok(ip) => UsbOutputPlan::Wled(WledSinkConfig {
            ip,
            ..wled_at("192.0.2.1", 1)
        }),
        Err(_) => UsbOutputPlan::Serial(name.to_string()),
    }
}

/// `given` as the registry's own methods leave it.
fn local_facts(given: &Value) -> LocalFacts {
    let registry = LocalOutputRegistry::default();
    if let Some(ports) = given["ports"].as_object() {
        let ports: Vec<_> = ports
            .iter()
            .map(|(name, port)| {
                let supported = port["supported"].as_bool().unwrap();
                listed(name, supported, port["product"].as_str())
            })
            .collect();
        registry.ports_listed(&ports);
    }
    for entry in given["serial"].as_array().into_iter().flatten() {
        let port = entry["port"].as_str().unwrap();
        match entry["code"].as_str() {
            Some("DISCONNECTED") => registry.set_serial_for_tests(port, false, 0),
            Some(code) => {
                registry.serial_failed(Some(port), answer(port, false, code));
            }
            None => {
                let firmware = (!entry["firmware"].is_null()).then(|| SerialFirmwareInfo {
                    version: entry["firmware"]["version"].as_str().unwrap().to_string(),
                    version_raw: entry["firmware"]["versionRaw"].as_u64().unwrap() as u16,
                    profile: FirmwareProfile::LumaSyncV1,
                    pixel_layout: WirePixelLayout::Rgb,
                });
                registry.serial_connected(SerialConnectionStatus {
                    firmware,
                    ..answer(port, true, "CONNECT_OK")
                });
            }
        }
    }
    for (port, code) in given["unopened"].as_object().into_iter().flatten() {
        registry.connect_refused(port, code.as_str().unwrap());
    }
    if let Some(restore) = given["wledRestore"].as_object() {
        let ip = restore["ip"].as_str().unwrap();
        registry.wled_restore_started(ip);
        if let Some(code) = restore["code"].as_str() {
            registry.wled_restore_failed(ip, CommandStatus::new(code, "test", None));
        }
    }
    if let Some(ip) = given["wledForgotten"].as_str() {
        registry.wled_restore_started(ip);
        registry.wled_restore_dropped(ip);
    }
    if let Some(wled) = given["wled"].as_object() {
        let count = wled["ledCount"].as_u64().unwrap() as u16;
        registry.wled_bound(wled_at(wled["ip"].as_str().unwrap(), count));
        if wled.get("reachable") == Some(&json!(false)) {
            let (ip, generation) = registry.wled_probe_target().unwrap();
            registry.wled_reachability(ip, generation, false);
        }
    }
    let names = |key: &str| -> Vec<&str> {
        let names = given[key].as_array().into_iter().flatten();
        names.filter_map(Value::as_str).collect()
    };
    let failed = given["failed"].as_object().into_iter().flatten();
    registry.run_applied(
        names("writes").into_iter().map(output).collect(),
        false,
        failed
            .map(|(name, code)| NotStarted {
                output: output(name),
                code: code.as_str().unwrap().to_string(),
            })
            .collect(),
    );
    let _connecting: Vec<_> = names("connecting")
        .into_iter()
        .map(|port| registry.connect_started(port))
        .collect();
    registry.facts()
}

fn sends(given: &Value) -> SendTrouble {
    let failing = given["failing"].as_object().into_iter().flatten();
    SendTrouble {
        failing: failing
            .map(|(name, code)| FailingOutput {
                output: output(name),
                code: code.as_str().unwrap().to_string(),
            })
            .collect(),
        worker_stopped: given["workerStopped"] == json!(true),
    }
}

fn hue_facts(given: &Value) -> HueFacts {
    let says = |key: &str| given[key].as_str();
    HueFacts {
        streaming: given["streaming"] == json!(true),
        driven: given["driven"] == json!(true),
        starting: given["starting"] == json!(true),
        runtime: says("runtime").map_or(HueRuntimeState::Idle, |name| {
            serde_json::from_value(json!(name)).unwrap()
        }),
        code: says("code").unwrap_or("HUE_STREAM_IDLE").to_string(),
        verdict: says("verdict").map(|name| match name {
            "reachable" => HueBridgeVerdict::Reachable,
            "unreachable" => HueBridgeVerdict::Unreachable,
            _ => HueBridgeVerdict::CredentialRejected,
        }),
        left_out: says("leftOut").map(|name| {
            LEFT_OUT
                .into_iter()
                .find(|reason| json!(reason) == json!(name))
                .unwrap_or_else(|| panic!("no such reason: {name}"))
        }),
        waiting: says("waiting").map(|name| match name {
            "waiting" => BootHueRetryState::Waiting,
            _ => BootHueRetryState::GaveUp,
        }),
        answered: match given["answered"] == json!(true) {
            true => Answered::ALL,
            false => Answered::default(),
        },
        worker_stopped: false,
    }
}

const LEFT_OUT: [HueLeftOutReason; 7] = [
    HueLeftOutReason::Unreachable,
    HueLeftOutReason::Auth,
    HueLeftOutReason::Config,
    HueLeftOutReason::Busy,
    HueLeftOutReason::BusyGaveUp,
    HueLeftOutReason::InUse,
    HueLeftOutReason::NoLights,
];

const STATES: [LightState; 8] = [
    LightState::Off,
    LightState::Ready,
    LightState::Opening,
    LightState::Lit,
    LightState::Silent,
    LightState::Unplugged,
    LightState::Taken,
    LightState::Blocked,
];

const REASONS: [LightReason; 25] = [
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
];

const STEPS: [UserStep; 10] = [
    UserStep::PressButton,
    UserStep::AllowLocalControl,
    UserStep::UpdateFirmware,
    UserStep::PowerCycle,
    UserStep::Replug,
    UserStep::SetZoneCount,
    UserStep::SetUniverse,
    UserStep::MoveToWifi,
    UserStep::SwitchOffDynamicLighting,
    UserStep::AllowInFirewall,
];

/// By the names the fixture has them.
fn troubles() -> Vec<(String, Trouble)> {
    let plain = [
        Trouble::Silent,
        Trouble::Unheard,
        Trouble::Refused(401),
        Trouble::NeedsPairing,
        Trouble::Unsupported,
        Trouble::Garbled("count"),
        Trouble::Gone,
        Trouble::TimedOut,
        Trouble::Cancelled,
    ];
    let steps = STEPS.map(Trouble::NeedsUser);
    let named = plain.into_iter().chain(steps);
    let named = named.map(|trouble| (format!("{trouble:?}"), trouble));
    let ours = [
        ("Refused(KEYS_LOCKED)", Trouble::Refused(KEYS_LOCKED)),
        ("Refused(TAKEN)", Trouble::Refused(TAKEN)),
        ("Refused(NO_PERMISSION)", Trouble::Refused(NO_PERMISSION)),
    ];
    let ours = ours.map(|(name, trouble)| (name.to_string(), trouble));
    named.chain(ours).collect()
}

const PLAIN_STATES: [State; 6] = [
    State::Off,
    State::Opening,
    State::Lit,
    State::Silent,
    State::Taken,
    State::Unplugged,
];

fn trouble_of(name: &str) -> Trouble {
    let mut known = troubles().into_iter();
    known.find(|(known, _)| known == name).expect(name).1
}

fn state_of_a_light(name: &str) -> State {
    let blocked = name.strip_prefix("Blocked(");
    if let Some(trouble) = blocked.and_then(|rest| rest.strip_suffix(')')) {
        return State::Blocked(trouble_of(trouble));
    }
    let mut plain = PLAIN_STATES.into_iter();
    plain
        .find(|state| format!("{state:?}") == name)
        .expect(name)
}

/// What the threads of the brand lights say.
fn brand_reports(given: &Value, saved: &Saved) -> BrandReports {
    let offered = given["offered"].as_array().into_iter().flatten();
    let offered: Vec<LightBrand> = offered
        .map(|name| LightBrand::named(name.as_str().unwrap()).unwrap())
        .collect();
    let report = |id: &str| {
        let said = given["brands"].get(id)?;
        let zones = said["zones"].as_u64().map(|zones| Facts {
            shape: Shape::Chain {
                zones: zones as u16,
            },
            to_scale: false,
            pace: Pace::CAREFUL,
            order: [0, 1, 2],
        });
        let report = Report {
            state: state_of_a_light(said["state"].as_str().unwrap()),
            trouble: said["trouble"].as_str().map(trouble_of),
            stranger: said["stranger"] == true,
            crashed: said["crashed"] == true,
            has_state: said["hasState"].as_bool(),
            facts: zones.map(Arc::new),
            met: said["name"].as_str().map(|name| Met {
                name: Some(name.to_string()),
                model: said["model"].as_str().map(str::to_string),
                ..Met::default()
            }),
            counts: said["counts"].as_array().map_or(Vec::new(), |counts| {
                counts
                    .iter()
                    .map(|count| count.as_u64().unwrap() as u16)
                    .collect()
            }),
            count_from: (said["countFrom"] == "table").then_some(CountFrom::Table),
            hint: (said["hint"] == "SetZoneCount").then_some(UserStep::SetZoneCount),
            ..Report::default()
        };
        let is_out = said["isOut"] == true;
        Some(Said { report, is_out })
    };
    let rows = saved.driven_rows(&offered);
    rows.map(|row| (row.id.clone(), report(&row.id))).collect()
}

/// A new one in the driver crate gets a line in the table first.
#[test]
fn the_fixture_holds_whatever_a_thread_can_say() {
    let fixture = fixture();
    let cases = fixture["wire"].as_array().unwrap().iter();
    let said: Vec<&Value> = cases
        .filter_map(|case| case["given"]["brands"].as_object())
        .flat_map(|brands| brands.values())
        .collect();
    let named = |key: &str| -> BTreeSet<&str> {
        said.iter()
            .filter_map(|report| report[key].as_str())
            .collect()
    };
    let (states, tried) = (named("state"), named("trouble"));
    for state in PLAIN_STATES {
        assert!(states.contains(&*format!("{state:?}")), "{state:?}");
        match state {
            State::Off | State::Opening | State::Lit => {}
            State::Silent | State::Taken | State::Unplugged | State::Blocked(_) => {}
        }
    }
    for (name, trouble) in troubles() {
        let blocked = format!("Blocked({name})");
        // What only the user can put right ends the tries, and the rest does not.
        let is_there = match trouble {
            Trouble::NeedsPairing | Trouble::NeedsUser(_) | Trouble::Unsupported => {
                states.contains(&*blocked)
            }
            Trouble::Silent | Trouble::Unheard | Trouble::Gone | Trouble::TimedOut => {
                tried.contains(&*name)
            }
            Trouble::Refused(_) | Trouble::Garbled(_) | Trouble::Cancelled => {
                tried.contains(&*name)
            }
        };
        assert!(is_there, "{name}");
    }
    for step in STEPS {
        match step {
            UserStep::PressButton | UserStep::AllowLocalControl | UserStep::UpdateFirmware => {}
            UserStep::PowerCycle | UserStep::Replug | UserStep::SetZoneCount => {}
            UserStep::SetUniverse | UserStep::MoveToWifi | UserStep::SwitchOffDynamicLighting => {}
            UserStep::AllowInFirewall => {}
        }
    }
}

#[test]
fn every_case_of_the_fixture_gives_exactly_its_rows() {
    let fixture = fixture();
    let cases = fixture["wire"].as_array().unwrap();
    assert!(!cases.is_empty());
    for case in cases {
        let given = &case["given"];
        let saved = saved::read(given["saved"].as_object().unwrap());
        let sends = sends(given);
        let hue = HueFacts {
            worker_stopped: sends.worker_stopped,
            ..hue_facts(&given["hue"])
        };
        let brands = brand_reports(given, &saved);
        let rows = rows_of(&saved, &local_facts(given), &sends, Some(&hue), &brands);
        assert_eq!(json!(rows), case["snapshot"]["lights"], "{}", case["name"]);
    }
}

/// The window picks it from the rows (`primaryStripRow`).
#[test]
fn the_strip_a_setting_without_a_name_applies_to_is_as_in_the_fixture() {
    for case in fixture()["primary"].as_array().unwrap() {
        let state = case["saved"].as_object().unwrap();
        let sends = SendTrouble::default();
        let rows = rows_of(
            &saved::read(state),
            &LocalFacts::default(),
            &sends,
            None,
            &Default::default(),
        );
        let row = |row: &LightRow| {
            let reason = row.reason.filter(|_| row.state == LightState::Blocked);
            json!({ "id": row.id, "brand": row.brand, "reason": reason, "enabled": row.enabled })
        };
        let rows: Vec<Value> = rows.iter().map(row).collect();
        assert_eq!(json!(rows), case["rows"], "{}", case["name"]);
        let primary = primary_strip(state).map(|strip| strip.id);
        assert_eq!(json!(primary), case["primary"], "{}", case["name"]);
    }
}

#[test]
fn the_fixture_holds_every_state_and_every_reason() {
    let fixture = fixture();
    let rows: Vec<&Value> = fixture["wire"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|case| case["snapshot"]["lights"].as_array().unwrap())
        .collect();
    let held = |key: &str| -> BTreeSet<String> {
        let values = rows.iter().filter_map(|row| row[key].as_str());
        values.map(str::to_string).collect()
    };
    let wire = |value: Value| value.as_str().unwrap().to_string();
    assert_eq!(held("state"), STATES.map(|state| wire(json!(state))).into());
    let reasons = REASONS.map(|reason| wire(json!(reason)));
    assert_eq!(held("reason"), reasons.into());
}

/// The codes a connect can end with, read out of the source: a new one that nobody placed here fails.
#[test]
fn every_code_a_connect_can_answer_has_a_place() {
    // A checkout on Windows can have the other line ends.
    let source = include_str!("../commands/device_connection.rs").replace("\r\n", "\n");
    let body = |from: &str| {
        let start = source.find(from).expect("the function is there");
        let end = source[start..].find("\n}\n").expect("it ends");
        &source[start..start + end]
    };
    let mut codes = BTreeSet::new();
    for part in [
        body("fn connect_port_blocking("),
        body("fn connect_error_code("),
        body("impl PortRefusal {"),
        body("async fn attempt_connect"),
        body("fn no_longer_saved("),
    ] {
        for text in part.split('"').skip(1).step_by(2) {
            let is_code =
                text.contains('_') && !text.contains(|c: char| !c.is_ascii_uppercase() && c != '_');
            if is_code || text == "DISCONNECTED" {
                codes.insert(text);
            }
        }
    }
    assert!(codes.remove("CONNECT_OK"));
    let faults: Vec<&str> = codes
        .iter()
        .copied()
        .filter(|code| port_trouble(code).reason == Some(LightReason::Fault))
        .collect();
    assert_eq!(
        faults,
        [
            "CONNECT_FAILED",
            "CONNECT_INVALID_INPUT",
            "CONNECT_TIMEOUT",
            "LIST_PORTS_FAILED"
        ]
    );
    let placed: Vec<&str> = codes
        .iter()
        .copied()
        .filter(|code| !faults.contains(code))
        .collect();
    assert_eq!(
        placed,
        [
            "CONNECT_IO_ERROR",
            "CONNECT_PERMISSION_DENIED",
            "CONNECT_REPLUG_REQUIRED",
            "DISCONNECTED",
            "PORT_NOT_FOUND",
            "PORT_UNSUPPORTED"
        ]
    );
    for code in codes {
        assert_eq!(port_trouble(code).detail.as_deref(), Some(code));
    }
}

fn state_of(value: Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap()
}

#[test]
fn a_hue_left_out_for_its_settings_says_which_one_is_missing() {
    let bridge = json!({ "ip": "192.168.1.40" });
    let hue = |state: Value| saved::read(&state_of(state)).hue.unwrap();
    let no_key = hue(json!({ "lastHueBridge": bridge, "lastHueAreaId": "a" }));
    let no_area = hue(json!({ "lastHueBridge": bridge, "hueAppKey": "k" }));
    let both = hue(json!({ "lastHueBridge": bridge, "lastHueAreaId": "a", "hueAppKey": "k" }));
    let reason = |hue: &saved::Hue| left_out_of_a_run(HueLeftOutReason::Config, hue).reason;
    assert_eq!(reason(&no_key), Some(LightReason::NeedsPairing));
    assert_eq!(reason(&no_area), Some(LightReason::NoLights));
    assert_eq!(reason(&both), Some(LightReason::Fault));
}

#[test]
fn whether_the_strips_are_chosen_depends_on_what_the_file_could_light() {
    let hue = json!({ "ip": "192.168.1.40" });
    for (state, chosen) in [
        (json!({}), true),
        (json!({ "lastOutputTargets": null }), true),
        (json!({ "lastOutputTargets": ["usb"] }), true),
        (
            json!({ "lastOutputTargets": ["hue", "usb"], "ledStrips": [] }),
            true,
        ),
        // From `ledStrips` on the list is the user's word, the empty one too.
        (json!({ "lastOutputTargets": [], "ledStrips": [] }), false),
        (
            json!({ "lastOutputTargets": ["hue"], "ledStrips": [] }),
            false,
        ),
        // Before it, only one that names a Hue that could run.
        (json!({ "lastOutputTargets": [] }), true),
        // A brand light beside it does not make it the user's word: the strip is on in the file it came from.
        (
            json!({ "lastOutputTargets": [], "lastSuccessfulPort": "COM3", "lights": { "rows": [{ "id": "bars", "brand": "govee" }] } }),
            true,
        ),
        (json!({ "lastOutputTargets": [], "ledStrips": null }), true),
        (json!({ "lastOutputTargets": ["hue"] }), true),
        (
            json!({ "lastOutputTargets": ["hue"], "lastHueBridge": hue }),
            true,
        ),
        (
            json!({ "lastOutputTargets": ["hue"], "lastHueBridge": hue, "lastHueAreaId": "a" }),
            false,
        ),
    ] {
        assert_eq!(strips_chosen(&state_of(state.clone())), chosen, "{state}");
    }
}
