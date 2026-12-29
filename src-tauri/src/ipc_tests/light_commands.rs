//! The commands of one light as a window calls them. What each does is in `lights/command_tests.rs`.

use serde_json::{json, Value};
use tauri::Manager;

use super::{invoke, main_webview, mock_app, status_code};
use crate::commands::shell_state::ShellStateStore;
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
    // Where the system has no way to a brand it is not offered.
    let left_out: &[&str] = match std::env::consts::OS {
        "linux" => &["lamp_array"],
        "macos" => &["asus", "gigabyte", "msi"],
        _ => &[],
    };
    let of_the_crate =
        brands.filter(|brand| brand.enabled && !left_out.contains(&brand.card.brand));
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
