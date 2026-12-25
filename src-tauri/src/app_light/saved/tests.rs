//! The rules and the list of open apps, from the fixture `appLight.test.ts` reads as well.

use serde_json::{json, Map, Value};

use crate::app_light::desktop::{OpenApp, OpenAppList};
use crate::app_light::key::AppKey;
use crate::app_light::saved::{AppLight, AppRules};
use crate::commands::lighting_mode::LightingModeKind;
use crate::commands::shell_state::PersistedShellState;

const FIXTURE: &str =
    include_str!("../../../../src/shared/contracts/__tests__/fixtures/appRules.json");

fn fixture() -> Value {
    serde_json::from_str(FIXTURE).expect("the fixture parses")
}

fn read(state: &Value) -> AppRules {
    AppRules::read(state.as_object().expect("a state"))
}

/// As the fixture writes it.
fn told(rules: &AppRules) -> Value {
    fn light(light: &Option<AppLight>) -> Value {
        match light {
            None => Value::Null,
            Some(AppLight::Scene(id)) => json!({ "sceneId": id }),
            Some(AppLight::Kind(kind)) => json!({ "kind": kind }),
        }
    }
    let listed: Vec<Value> = rules
        .listed
        .iter()
        .map(|rule| json!({ "id": rule.id, "match": rule.key, "light": light(&rule.light) }))
        .collect();
    json!({ "listed": listed, "fullScreen": light(&rules.full_screen) })
}

#[test]
fn the_saved_rules_read_as_the_contract_says() {
    let fixture = fixture();
    for group in ["saved", "savedByOthers"] {
        for case in fixture[group].as_array().unwrap() {
            assert_eq!(
                told(&read(&case["state"])),
                case["reads"],
                "{}",
                case["name"]
            );
        }
    }
}

/// The store reads them under the same keys.
#[test]
fn the_store_hands_the_rules_out() {
    let state = &fixture()["saved"][0]["state"];
    let file = json!({ "shell-state": state }).to_string();
    let stored = PersistedShellState::from_file_json(&file).unwrap();
    assert_eq!(stored.app_rules(), read(state));
    assert_eq!(stored.app_rules().listed.len(), 3);
}

#[test]
fn a_list_with_nothing_in_it_is_empty_and_the_full_screen_row_alone_is_not() {
    assert!(AppRules::read(&Map::new()).is_empty());
    assert!(!read(&json!({ "fullScreenRule": { "kind": "off" } })).is_empty());
}

/// `LightingModeKind` alone reads what it does not know as Off.
#[test]
fn a_kind_of_a_newer_build_does_not_put_the_lights_out() {
    let rules = read(&json!({ "fullScreenRule": { "kind": "karaoke" } }));
    assert_ne!(
        rules.full_screen,
        Some(AppLight::Kind(LightingModeKind::Off))
    );
    assert!(rules.is_empty());
}

#[test]
fn the_list_of_open_apps_is_sent_as_the_contract_says() {
    let list = OpenAppList {
        supported: true,
        apps: vec![
            OpenApp::new(AppKey::file(r"D:\Some Game\game.exe").unwrap(), "Some Game"),
            OpenApp::new(AppKey::app_id("Vendor.Player"), "Player"),
            OpenApp::new(AppKey::package("Vendor.Game_1a2b3c"), "Game"),
        ],
    };
    assert_eq!(serde_json::to_value(&list).unwrap(), fixture()["openApps"]);
}
