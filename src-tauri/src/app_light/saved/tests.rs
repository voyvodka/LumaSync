//! The rules and the list of open apps, from the fixture `appLight.test.ts` reads as well.

use serde_json::{json, Value};

use crate::app_light::desktop::{OpenApp, OpenAppList};
use crate::app_light::key::AppKey;
use crate::app_light::saved::{AppLight, AppRules};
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
