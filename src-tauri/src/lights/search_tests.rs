//! What is found and which light each of it is, and how a search begins, goes on and ends.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::async_runtime::block_on;
use tauri::test::mock_app;
use tauri::Manager;

use super::super::adding::{find_light_at, start_light_search, stop_light_search};
use super::super::list::{snapshot, LightsState};
use super::super::run_tests::wait_until;
use super::super::saved;
use super::super::tests::{listed, wled_at};
use super::super::wire::{LightSearchState, NetworkLightBrand};
use super::{Search, WledBrowseHandle, LASTS};
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::local_reconnect::WledAskHandle;
use crate::commands::status::CommandStatus;
use crate::commands::wled_discovery::{WledDeviceInfo, WledDiscoveryResponse};

const SHELF: &str = "192.168.1.60";
const PANEL: &str = "192.168.1.61";

fn device(ip: &str) -> WledDeviceInfo {
    WledDeviceInfo {
        ip: ip.to_string(),
        mac: None,
        led_count: 94,
        name: Some("Shelf".to_string()),
        version: None,
    }
}

fn round(code: &str, devices: &[&str]) -> WledDiscoveryResponse {
    WledDiscoveryResponse {
        status: CommandStatus::new(code, "test", None),
        devices: devices.iter().map(|ip| device(ip)).collect(),
    }
}

fn on_cable(id: &str, port: &str) -> Value {
    json!({ "id": id, "transport": { "kind": "serial", "portName": port } })
}

fn on_wled(id: &str, ip: &str) -> Value {
    json!({ "id": id, "transport": { "kind": "wled", "sink": { "ip": ip, "ledCount": 94 } } })
}

fn bare(id: &str) -> Value {
    json!({ "id": id, "transport": null })
}

/// `address light maybe` of everything found, with a dash for nobody.
fn found(strips: Value, ports: &[(&str, bool)], search: &Search, bound: bool) -> Vec<String> {
    let state = json!({ "ledStrips": strips });
    let registry = LocalOutputRegistry::default();
    let ports: Vec<_> = ports
        .iter()
        .map(|(port, supported)| listed(port, *supported, None))
        .collect();
    registry.ports_listed(&ports);
    if bound {
        registry.wled_bound(wled_at(SHELF, 94));
        let (ip, turn) = registry.wled_probe_target().unwrap();
        registry.wled_reachability(ip, turn, false);
    }
    let saved = saved::read(state.as_object().unwrap());
    let found = search.found(&saved, &registry.facts()).into_iter();
    let who = |id: Option<String>| id.unwrap_or_else(|| "-".to_string());
    found
        .map(|one| {
            let (is, may_be) = (who(one.light_id), who(one.maybe_light_id));
            format!("{} {is} {may_be}", one.address)
        })
        .collect()
}

fn heard(ips: &[&str]) -> Search {
    let mut search = Search::default();
    let turn = search.begin(Instant::now()).unwrap();
    assert!(search.heard(turn, round("WLED_BROWSE_OK", ips)));
    search
}

#[test]
fn a_port_is_the_light_on_it_or_perhaps_the_one_that_is_missing() {
    let quiet = Search::default();
    let two = [("COM3", true), ("COM7", true), ("COM9", false)];
    for (strips, says) in [
        (json!([]), ["COM3 - -", "COM7 - -"]),
        (json!([on_cable("a", "COM3")]), ["COM3 a -", "COM7 - -"]),
        // Its cable is out, whether it is switched on or not.
        (
            json!([on_cable("a", "COM3"), on_cable("b", "COM5")]),
            ["COM3 a -", "COM7 - b"],
        ),
        (
            json!([on_cable("a", "COM3"), bare("b")]),
            ["COM3 a -", "COM7 - b"],
        ),
        // Of two it would be a guess.
        (
            json!([on_cable("a", "COM5"), bare("b")]),
            ["COM3 - -", "COM7 - -"],
        ),
        // A device on the network is no cable, and one that LumaSync does not open is there.
        (
            json!([on_wled("a", SHELF), on_cable("b", "COM9")]),
            ["COM3 - -", "COM7 - -"],
        ),
    ] {
        assert_eq!(found(strips.clone(), &two, &quiet, false), says, "{strips}");
    }
}

#[test]
fn a_device_on_the_network_is_perhaps_the_one_that_does_not_answer() {
    let search = heard(&[PANEL]);
    let says = |strips: Value| found(strips, &[], &search, false);
    assert_eq!(says(json!([on_wled("a", PANEL)])), ["192.168.1.61 a -"]);
    // Everybody was asked, and it said nothing.
    assert_eq!(says(json!([on_wled("a", SHELF)])), ["192.168.1.61 - a"]);
    assert_eq!(says(json!([bare("a")])), ["192.168.1.61 - a"]);
    assert_eq!(says(json!([on_cable("a", "COM3")])), ["192.168.1.61 - -"]);

    // One typed address is no search: a light that is off was asked by nobody.
    let mut typed = Search::default();
    typed.answered(device(PANEL));
    let strips = || json!([on_wled("a", SHELF)]);
    assert_eq!(found(strips(), &[], &typed, false), ["192.168.1.61 - -"]);
    assert_eq!(found(strips(), &[], &typed, true), ["192.168.1.61 - a"]);
}

#[test]
fn a_search_goes_on_while_it_is_asked_for_and_ends_with_what_it_found() {
    let now = Instant::now();
    let mut search = Search::default();
    let turn = search.begin(now).unwrap();
    assert_eq!(search.state(), LightSearchState::Searching);
    assert!(search.heard(turn, round("WLED_BROWSE_OK", &[SHELF])));
    // Asked again, it goes on as it is.
    assert_eq!(search.begin(now + Duration::from_secs(20)), None);
    assert_eq!(search.state(), LightSearchState::Listening);
    assert!(!search.is_over(now + LASTS));
    assert!(search.is_over(now + Duration::from_secs(20) + LASTS));
    // One that is not heard this time stays, another joins.
    assert!(search.heard(turn, round("WLED_BROWSE_OK", &[PANEL])));
    assert_eq!(search.devices.len(), 2);

    search.end();
    assert_eq!(search.state(), LightSearchState::Idle);
    assert!(search.devices.is_empty());
    assert!(!search.heard(turn, round("WLED_BROWSE_OK", &[SHELF])));
    assert!(
        search.devices.is_empty(),
        "a round of a search that is over"
    );
}

#[test]
fn a_computer_without_a_search_is_not_asked_again_and_a_failed_one_is() {
    let now = Instant::now();
    let mut search = Search::default();
    let turn = search.begin(now).unwrap();
    assert!(!search.heard(turn, round("WLED_BROWSE_UNSUPPORTED", &[])));
    assert_eq!(search.state(), LightSearchState::Unsupported);
    assert_eq!(search.begin(now), None);

    search.end();
    let turn = search.begin(now).unwrap();
    assert!(!search.heard(turn, round("WLED_BROWSE_FAILED", &[])));
    assert_eq!(search.state(), LightSearchState::Failed);
    assert!(search.begin(now).is_some());
    assert_eq!(search.state(), LightSearchState::Searching);
}

#[test]
fn the_search_runs_behind_its_command_and_ends_when_the_page_is_left() {
    let app = mock_app();
    app.manage(LightsState::default());
    // Held until the test has seen that the command does not wait for the round.
    let gate = Arc::new(Mutex::new(()));
    let shut = gate.lock().unwrap();
    let passes = Arc::clone(&gate);
    app.manage(WledBrowseHandle(Arc::new(move || {
        drop(passes.lock());
        round("WLED_BROWSE_OK", &[SHELF])
    })));
    let handle = app.handle().clone();
    let begun = block_on(start_light_search(handle.clone()));
    assert_eq!(begun.search, LightSearchState::Searching);
    drop(shut);
    wait_until("nothing was found", || {
        let now = snapshot(&handle);
        now.search == LightSearchState::Listening && now.found.len() == 1
    });

    let left = block_on(stop_light_search(handle.clone()));
    assert_eq!(left.search, LightSearchState::Idle);
    assert!(left.found.is_empty());
}

#[test]
fn a_typed_address_is_asked_and_only_in_the_local_network() {
    let app = mock_app();
    app.manage(LightsState::default());
    let asked = Arc::<Mutex<Vec<String>>>::default();
    let of = Arc::clone(&asked);
    let answers = BTreeMap::from([
        (PANEL, "WLED_DISCOVERY_TIMEOUT"),
        ("192.168.1.2", "WLED_PROTOCOL_MISMATCH"),
    ]);
    app.manage(WledAskHandle(Arc::new(move |ip| {
        of.lock().unwrap().push(ip.to_string());
        match answers.get(ip) {
            Some(code) => Err(CommandStatus::new(code, "test", None)),
            None => Ok(device(ip)),
        }
    })));
    let ask = |address: &str| {
        let brand = NetworkLightBrand::Wled;
        block_on(find_light_at(
            app.handle().clone(),
            brand,
            address.to_string(),
        ))
    };
    for refused in ["", "shelf.local", "8.8.8.8", "127.0.0.1", "192.168.1"] {
        assert_eq!(
            ask(refused).status.code,
            "LIGHT_ADDRESS_INVALID",
            "{refused}"
        );
    }
    assert!(asked.lock().unwrap().is_empty());

    assert_eq!(ask(PANEL).status.code, "LIGHT_NO_ANSWER");
    assert_eq!(ask("192.168.1.2").status.code, "LIGHT_OTHER_DEVICE");
    let found = ask(" 192.168.1.60 ");
    assert_eq!(found.status.code, "LIGHT_FOUND");
    assert_eq!(found.found_id.as_deref(), Some("wled:192.168.1.60"));
    assert_eq!(found.snapshot.found.len(), 1);
    assert_eq!(found.snapshot.found[0].device_zones, Some(94));
    assert_eq!(found.snapshot.search, LightSearchState::Idle);
}
