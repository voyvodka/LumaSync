//! Hue runtime commands over IPC.
//!
//! The invariant these guard: Hue commands never reject. The frontend
//! discriminates on `status.code` and has no catch around the call, so a
//! `Result::Err` surfaces as an unhandled rejection rather than a user-visible
//! notice. Assertions therefore pin the *code set*, not one particular code —
//! which code wins for a given state is the state machine's business.

use serde_json::json;
use tauri::test::MockRuntime;
use tauri::App;

use super::{grant_main_for_tests, invoke, main_webview, mock_app};

fn app() -> App<MockRuntime> {
    let app = mock_app(tauri::generate_handler![
        crate::commands::hue::commands::get_hue_stream_status
    ]);
    // No window reads the stream status since the health monitor.
    grant_main_for_tests(&app, &["allow-get-hue-stream-status"]);
    app
}

#[test]
fn stream_status_is_idle_before_any_start() {
    let app = app();
    let webview = main_webview(&app);

    let response =
        invoke(&webview, "get_hue_stream_status", json!({})).expect("status must resolve");

    assert_eq!(response["active"], json!(false));
    assert!(
        response["status"]["state"].is_string(),
        "status carries a state discriminator: {response}"
    );
}

fn health_app() -> App<MockRuntime> {
    let app = mock_app(tauri::generate_handler![
        crate::commands::hue::health::get_hue_health,
        crate::commands::hue::health::watch_hue_health,
        crate::commands::hue::health::retry_hue_health
    ]);
    crate::commands::hue::health::install(app.handle());
    app
}

/// The health commands answer with the snapshot on every path; with nothing
/// paired it says so and the runtime reads idle, without a bridge in sight.
#[test]
fn the_health_commands_answer_with_a_snapshot_and_never_reject() {
    let app = health_app();
    let webview = main_webview(&app);

    let read = invoke(&webview, "get_hue_health", json!({})).expect("get_hue_health resolves");
    assert_eq!(read["configured"], json!(false));
    assert_eq!(read["stream"]["status"]["state"], json!("Idle"));
    assert!(read["revision"].is_u64(), "{read}");
    assert_eq!(read["bridge"]["verdict"], json!(null));
    assert_eq!(read["area"], json!(null));

    let watched = invoke(
        &webview,
        "watch_hue_health",
        json!({ "watch": { "visible": true, "areaReadiness": true } }),
    )
    .expect("watch_hue_health resolves");
    assert_eq!(watched["configured"], json!(false));

    invoke(&webview, "retry_hue_health", json!({})).expect("retry_hue_health resolves");
}

/// A blink while Hue streams is answered by the stream, over the real command:
/// OK for a light it carries, the coded refusal for one it does not.
#[test]
fn identify_answers_from_a_running_stream() {
    use tauri::Manager;

    use crate::commands::hue::state_store::test_helpers::{live_stream_context, PacketLog};
    use crate::commands::hue::state_store::{HueRuntimeState, HueRuntimeStateStore};

    let app = mock_app(tauri::generate_handler![
        crate::commands::hue::lights::identify_hue_lights
    ]);
    let webview = main_webview(&app);
    let runtime = app.state::<HueRuntimeStateStore>().runtime_arc();
    {
        let mut owner = runtime.lock().expect("runtime");
        owner.state = HueRuntimeState::Running;
        owner.set_active_stream(Some(live_stream_context(
            "192.168.1.2",
            &[&["light-1"]],
            PacketLog::default(),
        )));
    }
    let blink = |light: &str| {
        invoke(
            &webview,
            "identify_hue_lights",
            json!({ "bridgeIp": "192.168.1.2", "username": "", "lightIds": [light] }),
        )
        .expect("identify resolves")
    };

    assert_eq!(blink("light-1")["code"], json!("HUE_IDENTIFY_OK"));
    let refused = blink("light-9");
    assert_eq!(refused["code"], json!("HUE_IDENTIFY_BLOCKED_STREAMING"));
    assert_eq!(refused["details"], json!(null));
}
