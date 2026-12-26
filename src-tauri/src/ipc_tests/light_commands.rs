//! The commands of one light as a window calls them. What each does is in `lights/command_tests.rs`.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tauri::Manager;

use super::{grant_main_for_tests, invoke, main_webview, mock_app, status_code};
use crate::commands::shell_state::ShellStateStore;
use crate::lights::search::WledBrowseHandle;
use crate::lights::LightsState;

#[test]
fn a_change_tells_an_absent_field_from_a_cleared_one_and_every_answer_brings_the_list() {
    let app = mock_app(tauri::generate_handler![
        crate::lights::list::get_lights,
        crate::lights::commands::update_light,
        crate::lights::commands::blink_light,
        crate::lights::commands::retry_light,
        crate::lights::commands::forget_light
    ]);
    app.manage(LightsState::default());
    let strip = json!({
        "id": "desk",
        "enabled": true,
        "transport": { "kind": "serial", "portName": "COM3" },
        "hardware": { "colorOrder": "bgr" },
    });
    app.state::<ShellStateStore>()
        .patch(
            json!({ "ledStrips": [strip] })
                .as_object()
                .cloned()
                .unwrap(),
            Vec::new(),
            None,
            |_, _| {},
        )
        .unwrap();
    let webview = main_webview(&app);
    let call = |command: &str, args: Value| {
        invoke(&webview, command, args).expect("the commands of a light never reject")
    };
    let changed = |change: Value| {
        let answer = call("update_light", json!({ "id": "desk", "change": change }));
        assert_eq!(status_code(&answer), "LIGHT_UPDATED");
        let row = answer["snapshot"]["lights"][0].clone();
        (row["name"].clone(), row["hardware"].clone())
    };

    let before = call("get_lights", json!({}));
    assert_eq!(before["lights"][0]["state"], "opening");
    let brands = ::lights::drivers::BRANDS.iter();
    let of_the_crate = brands.filter(|brand| brand.enabled);
    let mut offered: Vec<&str> = of_the_crate.map(|brand| brand.card.brand).collect();
    offered.push("hue");
    assert_eq!(before["offered"], json!(offered));

    let order = json!({ "colorOrder": "bgr" });
    assert_eq!(
        changed(json!({ "name": "Desk" })),
        (json!("Desk"), order.clone())
    );
    assert_eq!(changed(json!({})), (json!("Desk"), order));
    let cleared = json!({ "name": null, "hardware": { "colorOrder": null } });
    assert_eq!(changed(cleared), (Value::Null, json!({})));

    let id = json!({ "id": "desk" });
    // Not connected, so neither starts anything.
    assert_eq!(
        status_code(&call("blink_light", id.clone())),
        "LIGHT_NOT_REACHED"
    );
    assert_eq!(
        status_code(&call("retry_light", json!({ "id": "?" }))),
        "LIGHT_NOT_FOUND"
    );
    let forgotten = call("forget_light", id);
    assert_eq!(status_code(&forgotten), "LIGHT_FORGOTTEN");
    assert_eq!(forgotten["snapshot"]["lights"], json!([]));
    let refused = call("update_light", json!({ "id": "desk", "change": 3 }));
    assert_eq!(status_code(&refused), "LIGHT_INVALID");
}

#[test]
fn the_commands_that_add_a_light_answer_with_a_code_and_the_list() {
    let app = mock_app(tauri::generate_handler![
        crate::lights::adding::start_light_search,
        crate::lights::adding::stop_light_search,
        crate::lights::adding::find_light_at,
        crate::lights::adding::add_light,
        crate::lights::adding::replace_light,
        crate::lights::pairing::pair_light,
        crate::lights::pairing::stop_pairing,
        crate::lights::reporting::report_light,
        crate::lights::commands::get_light_brands
    ]);
    // No window has a screen for these yet.
    let ungranted = [
        "allow-pair-light",
        "allow-stop-pairing",
        "allow-report-light",
        "allow-get-light-brands",
    ];
    grant_main_for_tests(&app, &ungranted);
    app.manage(LightsState::default());
    let webview = main_webview(&app);
    let call = |command: &str, args: Value| {
        invoke(&webview, command, args).expect("the commands of a light never reject")
    };

    let found = json!({ "foundId": "usb:COM11" });
    let named = json!({ "foundId": "usb:COM11", "brand": "adalight" });
    let replaced = json!({ "id": "desk", "foundId": "usb:COM11" });
    let address = json!({ "brand": "wled", "address": "shelf" });
    for (command, args, wanted) in [
        ("add_light", found, "LIGHT_GONE"),
        ("add_light", named, "LIGHT_GONE"),
        ("replace_light", replaced, "LIGHT_NOT_FOUND"),
        ("find_light_at", address, "LIGHT_ADDRESS_INVALID"),
        ("pair_light", json!({ "foundId": "x" }), "LIGHT_GONE"),
        ("pair_light", json!({ "id": "desk" }), "LIGHT_NOT_FOUND"),
        (
            "report_light",
            json!({ "id": "desk", "seen": "dark" }),
            "LIGHT_NOT_FOUND",
        ),
    ] {
        let answer = call(command, args);
        assert_eq!(answer["snapshot"]["found"], json!([]), "{command}");
        assert_eq!(status_code(&answer), wanted, "{command}");
    }

    assert_eq!(call("stop_pairing", json!({}))["lights"], json!([]));
    let brands = call("get_light_brands", json!({}));
    let nanoleaf =
        json!({ "brand": "nanoleaf", "offered": false, "reachable": true, "way": "button" });
    assert!(brands.as_array().unwrap().contains(&nanoleaf));

    // Shut until the answer is in.
    let gate = Arc::new(Mutex::new(()));
    let shut = gate.lock().unwrap();
    let passes = Arc::clone(&gate);
    app.manage(WledBrowseHandle(Arc::new(move || {
        drop(passes.lock());
        Ok(Vec::new())
    })));
    let begun = call("start_light_search", json!({}));
    assert_eq!(begun["search"], "searching");
    let stopped = call("stop_light_search", json!({}));
    drop(shut);
    assert_eq!(stopped["search"], "idle");
    assert!(stopped["revision"].as_u64() > begun["revision"].as_u64());
}
