//! Calibration overlay + Hue channel write-back over IPC.
//!
//! `read_displays` reaches `MockRuntime::available_monitors`, which is
//! `unimplemented!()`, so `open_display_overlay` runs here on `TestDisplays`.
//! Otherwise what is reachable is every path that answers before a monitor is
//! needed — the no-overlay-open arms, and the two input guards on the Hue
//! write-back, which return before the request is built.
//!
//! There is no "a valid input gets through" counterpart: past those guards the
//! command builds a real blocking HTTP request and falls back to the OS keychain
//! for the app key, so the result would depend on the developer's machine and
//! could reach the network. The accepted path is covered below the guards, in
//! `save_load`'s own tests, against a local stand-in for the bridge.

use serde_json::json;
use tauri::test::MockRuntime;
use tauri::App;

use super::{invoke, main_webview, mock_app};
use crate::commands::displays::{DisplayInfoPayload, TestDisplays};
use crate::commands::overlay_window::OverlayState;

fn app() -> App<MockRuntime> {
    mock_app(tauri::generate_handler![
        crate::commands::overlay_window::close_display_overlay,
        crate::commands::overlay_window::update_display_overlay_preview,
        crate::commands::room_map::save_load::update_hue_channel_positions
    ])
}

/// The open runs on the main thread behind the async command; its own answer
/// has to come back through that hand-off, not the wrapper's failure.
#[test]
fn an_overlay_opens_through_the_main_thread_hand_off() {
    use tauri::Manager;

    let app = mock_app(tauri::generate_handler![
        crate::commands::overlay_window::open_display_overlay
    ]);
    app.manage(TestDisplays::new(vec![DisplayInfoPayload {
        id: "display-1".into(),
        label: "Display 1".into(),
        built_in: false,
        width: 1920,
        height: 1080,
        x: 0,
        y: 0,
        scale_factor: 1.0,
        is_primary: true,
    }]));
    let webview = main_webview(&app);

    let response = invoke(
        &webview,
        "open_display_overlay",
        json!({ "displayId": "display-1" }),
    )
    .expect("open_display_overlay must resolve, never reject");

    assert_eq!(response["code"], json!("OVERLAY_OPENED"));
}

/// An open for a display that is gone lands on another one, while the page
/// still holds the id it asked for: that id has to close the overlay.
#[test]
fn an_overlay_that_fell_back_to_another_display_closes_by_the_id_asked_for() {
    use tauri::Manager;

    let app = mock_app(tauri::generate_handler![
        crate::commands::overlay_window::open_display_overlay,
        crate::commands::overlay_window::close_display_overlay
    ]);
    app.manage(TestDisplays::new(vec![DisplayInfoPayload {
        id: "display-1".into(),
        label: "Display 1".into(),
        built_in: false,
        width: 1920,
        height: 1080,
        x: 0,
        y: 0,
        scale_factor: 1.0,
        is_primary: true,
    }]));
    let webview = main_webview(&app);
    let gone = json!({ "displayId": "display-gone" });

    let opened = invoke(&webview, "open_display_overlay", gone.clone()).expect("open resolves");
    assert_eq!(opened["code"], json!("OVERLAY_OPENED"));
    let label = app
        .state::<OverlayState>()
        .runtime
        .lock()
        .expect("overlay state")
        .active_overlay_label
        .clone();
    assert!(label.is_some(), "the overlay is recorded");

    let closed = invoke(&webview, "close_display_overlay", gone).expect("close resolves");

    assert_eq!(closed["code"], json!("OVERLAY_CLOSED"));
    let state = app.state::<OverlayState>();
    let runtime = state.runtime.lock().expect("overlay state");
    assert_eq!(runtime.active_overlay_label, None);
    assert_eq!(runtime.active_display_id, None);
}

/// Close is reached from unmount and from a display switch, neither of which
/// knows whether an overlay is up. Rejecting here would surface as a thrown
/// exception in a cleanup path with nothing to catch it.
#[test]
fn closing_an_overlay_that_is_not_open_still_resolves() {
    let app = app();
    let webview = main_webview(&app);

    let response = invoke(
        &webview,
        "close_display_overlay",
        json!({ "displayId": "display-1" }),
    )
    .expect("close_display_overlay must resolve, never reject");

    assert_eq!(response["code"], json!("OVERLAY_CLOSED"));
}

/// The preview push runs on every editor keystroke. With no overlay open it has
/// to be a cheap no-op with its own code, not an error the UI would surface.
#[test]
fn a_preview_push_with_no_overlay_open_is_skipped_not_failed() {
    let app = app();
    let webview = main_webview(&app);

    let response = invoke(
        &webview,
        "update_display_overlay_preview",
        json!({ "preview": {
            "counts": { "top": 4, "right": 3, "bottom": 4, "left": 3 },
            "bottomMissing": 0,
            "cornerOwnership": "horizontal",
            "visualPreset": "vivid",
            "sequence": [],
        } }),
    )
    .expect("update_display_overlay_preview must resolve, never reject");

    assert_eq!(response["code"], json!("OVERLAY_PREVIEW_SKIPPED"));
}

/// SSRF guard. The bridge IP arrives from persisted state the user can hand-edit,
/// and the command builds an HTTP request from it with certificate validation
/// deliberately switched off — so loopback and the wildcard address must be
/// refused before the client is ever constructed.
#[test]
fn the_hue_write_back_refuses_an_ip_that_would_point_at_ourselves() {
    let app = app();
    let webview = main_webview(&app);

    for ip in [
        "127.0.0.1",
        "0.0.0.0",
        "255.255.255.255",
        "224.0.0.1",
        "not-an-ip",
    ] {
        let response = invoke(
            &webview,
            "update_hue_channel_positions",
            json!({
                "channels": [],
                "bridgeIp": ip,
                "username": "app-key",
                "areaId": "area-1",
            }),
        )
        .expect("update_hue_channel_positions must resolve, never reject");

        assert_eq!(
            response["code"],
            json!("HUE_IP_INVALID"),
            "{ip} must be refused before any request is built"
        );
    }
}

/// Path-traversal guard: the area id is interpolated straight into the CLIP v2
/// endpoint path.
#[test]
fn the_hue_write_back_refuses_an_area_id_that_could_escape_the_endpoint() {
    let app = app();
    let webview = main_webview(&app);

    for area in ["../config", "area/1", "area 1", "area?x=1"] {
        let response = invoke(
            &webview,
            "update_hue_channel_positions",
            json!({
                "channels": [],
                "bridgeIp": "192.168.1.10",
                "username": "app-key",
                "areaId": area,
            }),
        )
        .expect("update_hue_channel_positions must resolve, never reject");

        assert_eq!(
            response["code"],
            json!("HUE_AREA_INVALID"),
            "`{area}` must be refused before the endpoint is built"
        );
    }
}
