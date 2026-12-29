//! Lights a later build saved: what this one lists of them, and what is left of the file when one is renamed
//! or forgotten.

use super::brand_rows;
use super::change::update_in;
use super::list::rows_of;
use super::saved;
use super::wire::LightBrand;
use crate::commands::local_outputs::LocalFacts;
use crate::commands::runtime_telemetry::SendTrouble;
use crate::models::room_map::HueFixture;
use serde_json::{json, Map, Value};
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

/// The dev mock reads the same cases.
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

/// Settings: what the user says a light is outlives what the light says of itself, and a word of a later build is kept.
#[test]
fn what_the_user_says_a_light_is_is_never_written_over() {
    let offered = [LightBrand::named("lamp_array").unwrap()];
    let row = json!({ "id": "a", "brand": "lamp_array", "on": true, "look": "hologram", "known": { "partKind": "mouse" } });
    let mut state = object(&json!({ "lights": { "rows": [row] } }));
    let look = |state: &Map<String, Value>| saved::read(state).brands[0].look;
    assert_eq!(look(&state), None);
    assert_eq!(state["lights"]["rows"][0]["look"], "hologram");
    let wrong = update_in(&mut state, "a", &json!({ "look": "hologram" }), &offered);
    assert!(wrong.is_err());
    let change = json!({ "look": "mousePad" });
    assert_eq!(update_in(&mut state, "a", &change, &offered), Ok(()));
    brand_rows::edit(&mut state, "a", |row| {
        row.insert("known".into(), json!({ "partKind": "keyboard" }));
    });
    assert_eq!(look(&state), Some(HueFixture::MousePad));
}
