//! Hue's areas as a window asks for them. What each command does is in
//! `commands/hue/areas/tests.rs`; here no bridge is reached.

use serde_json::{json, Value};
use tauri::Manager;

use super::{grant_main_for_tests, invoke, main_webview, mock_app, status_code};
use crate::commands::hue::areas::HueAreaChanges;
use crate::commands::shell_state::ShellStateStore;

#[test]
fn every_command_takes_what_the_contract_sends_and_answers_in_codes() {
    let app = mock_app(tauri::generate_handler![
        crate::commands::hue::areas::commands::read_hue_area,
        crate::commands::hue::areas::commands::create_hue_area,
        crate::commands::hue::areas::commands::save_hue_area,
        crate::commands::hue::areas::commands::delete_hue_area,
        crate::commands::hue::areas::commands::undo_hue_area_change,
        crate::commands::hue::areas::commands::allow_hue_area_change
    ]);
    let commands = [
        "allow-read-hue-area",
        "allow-create-hue-area",
        "allow-save-hue-area",
        "allow-delete-hue-area",
        "allow-undo-hue-area-change",
        "allow-allow-hue-area-change",
    ];
    grant_main_for_tests(&app, &commands);
    app.manage(HueAreaChanges::default());
    let webview = main_webview(&app);
    let call = |command: &str, more: Value| {
        // Not an address of the local network, so nothing is sent.
        let mut args = json!({ "bridgeIp": "203.0.113.7", "username": "key" });
        for (name, value) in more.as_object().unwrap() {
            args[name] = value.clone();
        }
        let answer = invoke(&webview, command, args).expect("none of them rejects");
        assert_eq!(status_code(&answer), "HUE_IP_INVALID", "{command}");
        answer
    };

    let read = call("read_hue_area", json!({ "areaId": null }));
    assert_eq!(read["lights"], json!([]));
    assert_eq!(read["areaIds"], json!([]));
    let light =
        json!({ "serviceId": "e", "points": [{ "x": 0, "y": 0, "z": 0 }], "spot": "backLeft" });
    let draft = json!({ "name": "TV", "lights": [light] });
    let made = call(
        "create_hue_area",
        json!({ "draft": draft, "seenAreaIds": [] }),
    );
    for field in ["area", "areas", "undo", "replacedAreaId"] {
        assert_eq!(made.get(field), Some(&Value::Null), "{field}");
    }
    assert_eq!(made["notSaved"], json!([]));
    let of_area = json!({ "areaId": "a", "revision": "r" });
    call("delete_hue_area", of_area.clone());
    let mut change = of_area;
    change["change"] = json!({
        "name": "TV",
        "moved": [{ "serviceId": "e", "spot": "middle" }],
        "added": [light],
        "removed": ["f"],
    });
    call("save_hue_area", change.clone());
    change["change"] = json!({});
    call("save_hue_area", change);
    call("undo_hue_area_change", json!({ "undoId": 1 }));

    let allowed = invoke(
        &webview,
        "allow_hue_area_change",
        json!({ "areaId": "area-1" }),
    );
    assert_eq!(allowed.unwrap()["code"], "HUE_AREA_ALLOWED");
    let saved = app.state::<ShellStateStore>().persisted().unwrap();
    assert_eq!(saved.hue_changeable_areas(), ["area-1"]);
}
