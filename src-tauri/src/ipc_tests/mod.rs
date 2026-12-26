//! IPC integration tests over Tauri's `MockRuntime`.
//!
//! These drive real `#[tauri::command]` handlers through the real invoke
//! pipeline against a real `AppHandle` and real managed state. That is the gap
//! `bun run verify:shell-contracts` cannot close: it proves names and shapes agree,
//! not that a given input yields the documented `status.code`.

mod capability_policy;
mod command_status_wire;
mod device_commands;
mod display_commands;
mod hue_area_commands;
mod hue_commands;
mod launch_commands;
mod light_commands;
mod lighting_commands;
mod lighting_outputs_commands;
mod notification_commands;
mod overlay_commands;
mod preview_commands;
mod room_lights_commands;
mod serial_admission;
mod serial_firmware;
mod shell_state_commands;
mod telemetry_commands;
mod window_drag_commands;
mod window_visibility_commands;

use serde_json::{json, Value};
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{get_ipc_response, mock_builder, MockRuntime};
use tauri::webview::InvokeRequest;
use tauri::{App, AppHandle, Manager, WebviewWindow, WebviewWindowBuilder};

use crate::commands::device_connection::{open_for_a_new_light, SerialPortAccess};
use crate::commands::displays::DisplayState;
use crate::commands::hue::state_store::HueRuntimeStateStore;
use crate::commands::lighting_mode::LightingRuntimeState;
use crate::commands::overlay_window::OverlayState;
use crate::commands::preview::PreviewSessionState;
use crate::commands::runtime_telemetry::RuntimeTelemetryState;
use crate::commands::shell_state::ShellStateStore;
use crate::commands::window_visibility::MainWindowVisibilityState;

/// Builds a mock app carrying the same managed state `lib.rs` registers, with
/// `handler` supplying the command subset under test.
///
/// Callers pass `tauri::generate_handler![..]` rather than the production list:
/// `generate_handler!` is a macro over literal paths, so it cannot be shared,
/// and a narrow list keeps a failure attributable to one command.
pub fn mock_app<F>(handler: F) -> App<MockRuntime>
where
    F: Fn(tauri::ipc::Invoke<MockRuntime>) -> bool + Send + Sync + 'static,
{
    mock_app_with_serial_ports(handler, SerialPortAccess::default())
}

/// `mock_app` over a synthetic serial port inventory, so the connect gate can
/// be driven with ports no runner has and an attempted `open()` observed.
pub fn mock_app_with_serial_ports<F>(handler: F, serial_ports: SerialPortAccess) -> App<MockRuntime>
where
    F: Fn(tauri::ipc::Invoke<MockRuntime>) -> bool + Send + Sync + 'static,
{
    let app = mock_builder()
        .invoke_handler(handler)
        // Not `mock_context`: its ACL authority is empty, so every invoke comes
        // back "not allowed. Plugin not found". This runs the real capabilities.
        .build(crate::app_context())
        .expect("mock app should build");

    app.manage(crate::commands::local_outputs::LocalOutputRegistry::default());
    app.manage(serial_ports);
    app.manage(LightingRuntimeState::default());
    app.manage(PreviewSessionState::default());
    app.manage(OverlayState::default());
    app.manage(DisplayState::default());
    app.manage(HueRuntimeStateStore::default());
    app.manage(RuntimeTelemetryState::default());
    app.manage(ShellStateStore::in_memory());
    app.manage(MainWindowVisibilityState::default());
    app
}

/// Grants the main window commands that are registered but that no window's
/// capability grants, so their own tests can still reach them over IPC.
pub fn grant_main_for_tests(app: &App<MockRuntime>, permissions: &[&str]) {
    let mut capability =
        tauri::ipc::CapabilityBuilder::new("ungranted-under-test").window(crate::MAIN_WINDOW_LABEL);
    for permission in permissions {
        capability = capability.permission(*permission);
    }
    app.add_capability(capability)
        .expect("the test capability resolves");
}

/// Opens `port` as adding a light does, answered as JSON.
pub fn open_port(app: &App<MockRuntime>, port: &str) -> Value {
    let answer = tauri::async_runtime::block_on(open_for_a_new_light(app.handle(), port, None));
    json!({
        "portName": answer.port_name,
        "connected": answer.connected,
        "status": answer.status,
        "updatedAtUnixMs": answer.updated_at_unix_ms,
        "firmware": answer.firmware,
    })
}

/// A bare mode apply through the transition queue, answered as the JSON the
/// old `set_lighting_mode` command sent. That command is no longer registered
/// — every window goes through the lighting transaction — so the tests of the
/// state machine under it call it directly.
pub fn apply_mode(app: &AppHandle<MockRuntime>, payload: Value) -> Value {
    let payload = serde_json::from_value(payload).expect("a valid mode payload");
    let result = tauri::async_runtime::block_on(crate::commands::lighting_mode::set_lighting_mode(
        app.clone(),
        payload,
    ))
    .expect("a mode apply must resolve, never reject");
    serde_json::to_value(result).expect("the result serialises")
}

/// `apply_mode` for Off.
pub fn stop_mode(app: &AppHandle<MockRuntime>) -> Value {
    let result =
        tauri::async_runtime::block_on(crate::commands::lighting_mode::stop_lighting(app.clone()))
            .expect("a stop must resolve, never reject");
    serde_json::to_value(result).expect("the result serialises")
}

/// The mode the published snapshot says runs.
pub fn running_mode(app: &AppHandle<MockRuntime>) -> Value {
    let mode = app.state::<LightingRuntimeState>().snapshot.read().mode;
    serde_json::to_value(mode).expect("the mode serialises")
}

/// The webview every invoke is routed through. Labelled `main` to match
/// `MAIN_WINDOW_LABEL`, since commands that call `emit_to` target it by name.
pub fn main_webview(app: &App<MockRuntime>) -> WebviewWindow<MockRuntime> {
    WebviewWindowBuilder::new(app, crate::MAIN_WINDOW_LABEL, Default::default())
        .build()
        .expect("mock webview should build")
}

/// The custom-protocol origin Tauri treats as local. A request from anywhere
/// else is a remote origin and gets ACL-rejected before it reaches the handler.
fn local_origin() -> tauri::Url {
    if cfg!(windows) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    }
    .parse()
    .expect("local origin is a valid URL")
}

/// Invokes `cmd` and returns the resolved payload, or the rejection value.
///
/// The `Err` arm is what the frontend would see as a thrown exception. Several
/// LumaSync contracts (Hue especially) require that arm to stay unreachable.
pub fn invoke(
    webview: &WebviewWindow<MockRuntime>,
    cmd: &str,
    args: Value,
) -> Result<Value, Value> {
    get_ipc_response(
        webview,
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: local_origin(),
            body: InvokeBody::Json(args),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.to_string(),
        },
    )
    .map(|body| body.deserialize::<Value>().expect("response is JSON"))
}

/// Reads `status.code` off a command result, failing loudly on the shapes that
/// would otherwise surface as a confusing `None`.
pub fn status_code(value: &Value) -> &str {
    value
        .get("status")
        .unwrap_or_else(|| panic!("response has no `status` object: {value}"))
        .get("code")
        .and_then(Value::as_str)
        .unwrap_or_else(|| panic!("`status.code` missing or not a string: {value}"))
}

/// Asserts a value is a JSON object whose keys are all camelCase.
///
/// Guards the `#[serde(rename_all = "camelCase")]` attribute on payload structs:
/// dropping it still compiles and still round-trips in Rust, but silently breaks
/// every frontend field read.
pub fn assert_camel_case_keys(value: &Value) {
    let object = value
        .as_object()
        .unwrap_or_else(|| panic!("expected a JSON object, got: {value}"));
    for key in object.keys() {
        assert!(
            !key.contains('_'),
            "key `{key}` is snake_case — the camelCase serde rename is missing"
        );
    }
}
