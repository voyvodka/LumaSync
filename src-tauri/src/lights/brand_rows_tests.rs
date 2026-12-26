//! Lights a later build saved: what this one lists of them, and what is left of the file when one is renamed
//! or forgotten.

use serde_json::{json, Map, Value};
use tauri::async_runtime::block_on;
use tauri::Listener;

use super::adding::{add_light, replace_light};
use super::brand_rows;
use super::change::{update_in, Refusal};
use super::commands::{blink_light, forget_light, retry_light, update_light};
use super::list::{count_lights, note_saved, rows_of, snapshot, LightCounts};
use super::run_tests::{choose, rig_with, strip, two_strips};
use super::saved;
use crate::commands::lighting_mode::outputs::{
    apply_outputs_with, ApplyOutputsRequest, LightingOrigin,
};
use crate::commands::lighting_mode::snapshot::LightingRuntimeSnapshot;
use crate::commands::lighting_mode::{LightingModeKind, Rig, TEST_PORT};
use crate::commands::local_outputs::LocalFacts;
use crate::commands::runtime_telemetry::SendTrouble;
use crate::events::LIGHTS_CHANGED_EVENT;
use crate::test_wait::wait_until;

fn cases() -> Vec<Value> {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../src/shared/contracts/__tests__/fixtures/lights.json"
    ))
    .unwrap();
    fixture["brandRows"].as_array().unwrap().clone()
}

fn object(value: &Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap()
}

/// `id: brand reason` of each row.
fn listed(state: &Map<String, Value>) -> Vec<String> {
    let rows = rows_of(
        &saved::read(state),
        &LocalFacts::default(),
        &SendTrouble::default(),
        None,
        &Default::default(),
    );
    let text = |value: Value| value.as_str().unwrap_or("null").to_string();
    rows.iter()
        .map(|row| {
            assert!(!row.on && row.state == super::wire::LightState::Blocked);
            let (brand, reason) = (text(json!(row.brand)), text(json!(row.reason)));
            format!("{}: {brand} {reason}", row.id)
        })
        .collect()
}

/// The dev mock reads the same cases (`mock/__tests__/brandRows.test.ts`).
#[test]
fn a_list_of_a_later_build_is_read_and_written_as_the_fixture_says() {
    for case in cases() {
        let name = &case["name"];
        let mut state = object(&case["saved"]);
        assert_eq!(json!(listed(&state)), case["listed"], "{name}");
        let Some(id) = case["change"]["id"].as_str() else {
            continue;
        };
        if case["change"]["forget"] == true {
            assert!(brand_rows::forget(&mut state, id), "{name}");
        } else {
            let change = json!({ "name": case["change"]["name"] });
            assert_eq!(update_in(&mut state, id, &change, &[]), Ok(()), "{name}");
        }
        let mut expected = object(&case["saved"]);
        expected.insert("lights".into(), case["after"].clone());
        assert_eq!(Value::Object(state), Value::Object(expected), "{name}");
    }
}

#[test]
fn a_name_is_all_that_can_be_set_on_one_and_nothing_else_is_written() {
    let state = object(&json!({ "lights": { "rows": [{ "id": "bars", "brand": "govee" }] } }));
    for (change, field) in [
        (json!({ "layout": null }), "layout"),
        (json!({ "name": "Bars", "brand": "lumasync" }), "brand"),
        (json!({ "hardware": {} }), "hardware"),
        (json!({ "afterOff": "restore" }), "afterOff"),
        (json!({ "sides": [] }), "sides"),
        (json!({ "name": 3 }), "name"),
    ] {
        let mut after = state.clone();
        let refused = update_in(&mut after, "bars", &change, &[]);
        assert_eq!(refused, Err(Refusal::Invalid(field.into())), "{change}");
        assert_eq!(after, state, "{change}");
    }
    let mut after = state.clone();
    assert_eq!(update_in(&mut after, "bars", &json!({}), &[]), Ok(()));
    assert_eq!(after, state);
}

/// No row of such a list is shown, so no window gets here: the first light that is added will.
#[test]
fn a_list_that_cannot_be_read_is_set_aside_by_the_first_write() {
    let rows_of = |state: &Map<String, Value>| state["lights"].clone();
    let empty = json!({ "took": [], "rows": [] });
    for unread in [json!("x"), json!([1]), json!({ "me": "00", "rows": {} })] {
        let mut state = object(&json!({ "lights": unread, "language": "tr" }));
        assert!(!brand_rows::forget(&mut state, "bars"));
        assert_eq!(rows_of(&state), empty);
        assert_eq!(state["lightsUnread"], json!([unread]));
        assert_eq!(state["language"], "tr");
    }
    // An earlier one is not lost to it, whoever put it there.
    for (earlier, kept) in [
        (json!([1]), json!([1, "x"])),
        (json!({ "a": 1 }), json!([{ "a": 1 }, "x"])),
    ] {
        let mut state = object(&json!({ "lights": "x", "lightsUnread": earlier }));
        brand_rows::forget(&mut state, "bars");
        assert_eq!(state["lightsUnread"], kept);
    }
    for nothing in [json!({}), json!({ "lights": null })] {
        let mut state = object(&nothing);
        brand_rows::forget(&mut state, "bars");
        assert_eq!(rows_of(&state), empty);
        assert!(!state.contains_key("lightsUnread"));
    }
    let mut readable = object(&json!({ "lights": { "me": "00" }, "lightsUnread": 1 }));
    brand_rows::forget(&mut readable, "bars");
    assert_eq!(
        readable["lights"],
        json!({ "me": "00", "took": [], "rows": [] })
    );
    assert_eq!(readable["lightsUnread"], 1);
}

fn later_build() -> Value {
    json!({
        "took": [],
        "rows": [
            { "id": "bars", "brand": "govee", "address": "192.168.1.60", "on": true },
            { "id": "wall", "brand": "hologram", "on": true, "keyRef": "k1" },
        ],
    })
}

/// Two strips that can be lit, and two lights of a later build.
fn rig() -> Rig {
    let (rig, _ports) = two_strips();
    rig.seed(json!({ "lights": later_build() }));
    rig
}

fn counted(rig: &Rig) -> (u32, u32) {
    let mut shown = LightingRuntimeSnapshot::default();
    count_lights(&rig.handle(), |counts: LightCounts| {
        counts.show_in(&mut shown)
    });
    (shown.lights_on, shown.lights_lit)
}

#[test]
fn it_counts_among_no_lights_that_are_on_and_the_others_run_as_before() {
    let rig = rig();
    assert_eq!(counted(&rig), (2, 0));
    choose(&rig, LightingModeKind::Solid);
    assert_eq!(counted(&rig), (2, 2));
    let list = snapshot(&rig.handle());
    let ids: Vec<&str> = list.lights.iter().map(|row| row.id.as_str()).collect();
    assert_eq!(ids[..4], ["desk", "shelf", "bars", "wall"]);
    assert_eq!(rig.saved("lights"), Some(later_build()));
}

#[test]
fn it_has_no_switch_and_a_press_on_one_changes_nothing() {
    let rig = rig();
    let press = ApplyOutputsRequest {
        mode: None,
        targets: None,
        lights: Some([("bars".to_string(), true), ("shelf".to_string(), false)].into()),
        origin: LightingOrigin::User,
        scene: None,
    };
    let answer = block_on(apply_outputs_with(&rig.handle(), press)).unwrap();
    assert_eq!(answer.status.code, "OUTPUTS_INVALID_REQUEST");
    assert_eq!(counted(&rig), (2, 0));
    assert_eq!(rig.saved("lights"), Some(later_build()));
}

#[test]
fn every_command_on_one_says_what_it_comes_to() {
    let rig = rig();
    let id = || "bars".to_string();
    let app = || rig.handle();
    let blinked = block_on(blink_light(app(), id()));
    assert_eq!(blinked.status.code, "LIGHT_NOT_REACHED");
    let tried = block_on(retry_light(app(), id()));
    assert_eq!(tried.status.code, "LIGHT_SWITCHED_OFF");
    let found = format!("usb:{TEST_PORT}");
    let moved = block_on(replace_light(app(), id(), found, None, None));
    assert_eq!(moved.status.code, "LIGHT_UNSUPPORTED");
    assert_eq!(rig.saved("lights"), Some(later_build()));

    let named = block_on(update_light(app(), id(), json!({ "name": "Bars" })));
    assert_eq!(named.status.code, "LIGHT_UPDATED");
    assert_eq!(named.snapshot.lights[2].name.as_deref(), Some("Bars"));
    let forgotten = block_on(forget_light(app(), "wall".to_string()));
    assert_eq!(forgotten.status.code, "LIGHT_FORGOTTEN");
    let mut left = later_build();
    left["rows"][0]["name"] = json!("Bars");
    left["rows"].as_array_mut().unwrap().pop();
    left["oldKeys"] = json!(["k1"]);
    assert_eq!(rig.saved("lights"), Some(left));
    let again = block_on(forget_light(app(), "wall".to_string()));
    assert_eq!(again.status.code, "LIGHT_NOT_FOUND");
}

#[test]
fn a_name_and_a_forget_ask_nothing_of_the_running_mode() {
    let rig = rig();
    choose(&rig, LightingModeKind::Solid);
    let asked = || rig.state().outputs.refreshes_asked_for();
    let before = asked();
    let change = |id: &str, change: Value| {
        block_on(update_light(rig.handle(), id.to_string(), change));
    };
    change("bars", json!({ "name": "Bars" }));
    block_on(forget_light(rig.handle(), "bars".to_string()));
    assert_eq!(asked(), before);
    // As a change does that the mode reads.
    change("desk", json!({ "hardware": { "colorOrder": "bgr" } }));
    assert_eq!(asked(), before + 1);
}

#[test]
fn a_write_of_the_list_is_announced() {
    let rig = rig();
    let window = tauri::WebviewWindowBuilder::new(&rig.app, "main", Default::default())
        .build()
        .unwrap();
    let (told, heard) = std::sync::mpsc::channel();
    window.listen(LIGHTS_CHANGED_EVENT, move |_| {
        let _ = told.send(());
    });
    note_saved(&rig.handle(), ["language"].into_iter());
    note_saved(&rig.handle(), ["lights"].into_iter());
    wait_until("nobody was told", || heard.try_recv().is_ok());
}

#[test]
fn a_list_full_of_them_takes_no_other() {
    let (rig, _ports) = rig_with(json!([strip("desk", TEST_PORT)]));
    let rows: Vec<Value> = (0..31)
        .map(|n| json!({ "id": format!("b{n}"), "brand": "govee" }))
        .collect();
    rig.seed(json!({ "lights": { "took": [], "rows": rows } }));
    let found = format!("usb:{}", super::run_tests::SECOND);
    let answer = block_on(add_light(rig.handle(), found, None, None, None));
    assert_eq!(answer.status.code, "LIGHT_LIMIT_REACHED");
}
