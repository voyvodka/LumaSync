//! Shell-state commands through the real invoke pipeline and the real
//! capability files. The store here is in memory; the disk half is covered by
//! `commands::shell_state`'s unit tests.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tauri::test::MockRuntime;
use tauri::{App, Listener, WebviewWindow, WebviewWindowBuilder};

use super::{assert_camel_case_keys, invoke, main_webview, mock_app};
use crate::commands::shell_state::SHELL_STATE_CHANGED_EVENT;

fn app() -> App<MockRuntime> {
    mock_app(tauri::generate_handler![
        crate::commands::shell_state::get_shell_state,
        crate::commands::shell_state::patch_shell_state,
        crate::commands::shell_state::replace_shell_state,
    ])
}

fn window(app: &App<MockRuntime>, label: &str) -> WebviewWindow<MockRuntime> {
    WebviewWindowBuilder::new(app, label, Default::default())
        .build()
        .expect("mock webview should build")
}

fn record_changes(app: &App<MockRuntime>) -> Arc<Mutex<Vec<Value>>> {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&seen);
    app.listen(SHELL_STATE_CHANGED_EVENT, move |event| {
        let payload = serde_json::from_str(event.payload()).expect("event payload is JSON");
        sink.lock().unwrap().push(payload);
    });
    seen
}

#[test]
fn nothing_stored_reads_as_null_at_revision_zero() {
    let app = app();
    let main = main_webview(&app);

    let snapshot = invoke(&main, "get_shell_state", json!({})).expect("read resolves");
    assert_camel_case_keys(&snapshot);
    assert_eq!(snapshot, json!({ "state": null, "revision": 0 }));
}

#[test]
fn a_patch_merges_removes_and_announces_itself() {
    let app = app();
    let main = main_webview(&app);
    let changes = record_changes(&app);

    invoke(
        &main,
        "patch_shell_state",
        json!({ "patch": { "set": { "hueAppKey": "plain", "language": "en" }, "remove": [] } }),
    )
    .expect("first patch resolves");
    let written = invoke(
        &main,
        "patch_shell_state",
        json!({ "patch": {
            "set": { "credentialStorageBackend": "keychain" },
            "remove": ["hueAppKey"],
            "writerId": "main-1"
        } }),
    )
    .expect("second patch resolves");
    assert_eq!(written, json!({ "applied": true, "revision": 2 }));

    let snapshot = invoke(&main, "get_shell_state", json!({})).unwrap();
    assert_eq!(
        snapshot["state"],
        json!({ "language": "en", "credentialStorageBackend": "keychain" })
    );

    let changes = changes.lock().unwrap();
    assert_eq!(changes.len(), 2);
    assert_eq!(
        changes[1],
        json!({
            "set": { "credentialStorageBackend": "keychain" },
            "remove": ["hueAppKey"],
            "revision": 2,
            "writerId": "main-1"
        })
    );
}

#[test]
fn a_stale_replace_is_refused_and_writes_nothing() {
    let app = app();
    let main = main_webview(&app);

    invoke(
        &main,
        "patch_shell_state",
        json!({ "patch": { "set": { "schemaVersion": 5 } } }),
    )
    .unwrap();
    invoke(
        &main,
        "patch_shell_state",
        json!({ "patch": { "set": { "trayHintShown": true } } }),
    )
    .unwrap();

    let refused = invoke(
        &main,
        "replace_shell_state",
        json!({ "request": { "state": { "schemaVersion": 6 }, "expectedRevision": 1 } }),
    )
    .expect("a conflict is an answer, not a rejection");
    assert_eq!(refused, json!({ "applied": false, "revision": 2 }));

    let applied = invoke(
        &main,
        "replace_shell_state",
        json!({ "request": { "state": { "schemaVersion": 6 }, "expectedRevision": 2 } }),
    )
    .unwrap();
    assert_eq!(applied, json!({ "applied": true, "revision": 3 }));
    assert_eq!(
        invoke(&main, "get_shell_state", json!({})).unwrap()["state"],
        json!({ "schemaVersion": 6 })
    );
}

/// `lights` is Rust's alone: a window that saved what it had read would undo what a light said since.
#[test]
fn a_window_cannot_write_the_brand_lights() {
    let app = app();
    let main = main_webview(&app);
    let changes = record_changes(&app);
    for patch in [
        json!({ "set": { "language": "en", "lights": { "rows": [] } } }),
        json!({ "set": { "language": "en", "lightsUnread": 1 } }),
        json!({ "remove": ["lights"] }),
        json!({ "remove": ["language", "lightsUnread"] }),
    ] {
        let refused = invoke(&main, "patch_shell_state", json!({ "patch": patch }));
        let why = refused.expect_err("such a patch is refused");
        let why = why.as_str().unwrap();
        assert!(why.starts_with("SHELL_STATE_KEY_REFUSED: "), "{why}");
    }
    let nothing = invoke(&main, "get_shell_state", json!({})).unwrap();
    assert_eq!(nothing, json!({ "state": null, "revision": 0 }));
    assert!(changes.lock().unwrap().is_empty());
}

/// The write waits for the store's lock and then for the disk. On an async
/// worker either wait stalls every other command on that worker, so while a
/// write is stuck the task that sent it must still be able to run others.
#[test]
fn a_stuck_write_does_not_hold_its_async_worker() {
    use std::sync::mpsc;
    use tauri::Manager;

    let app = app();
    let (locked, is_locked) = mpsc::channel();
    let (release, released) = mpsc::channel::<()>();
    let holder = app.handle().clone();
    let holding = std::thread::spawn(move || {
        let mut released_in_time = false;
        holder
            .state::<crate::commands::shell_state::ShellStateStore>()
            .update(
                None,
                |_| {
                    locked.send(()).expect("the test waits for the lock");
                    released_in_time = released.recv_timeout(crate::test_wait::FAR_OFF / 2).is_ok();
                    false
                },
                |_, _| {},
            )
            .expect("nothing is written");
        released_in_time
    });
    is_locked.recv().expect("the lock is held");

    let patch = serde_json::from_value(json!({ "set": { "language": "tr" } })).expect("a patch");
    let (written, ()) = tauri::async_runtime::block_on(async {
        tokio::join!(
            crate::commands::shell_state::patch_shell_state(app.handle().clone(), patch),
            async { release.send(()).unwrap_or_default() }
        )
    });

    assert!(
        holding.join().expect("the holder ends"),
        "the patch blocked the worker the release had to run on"
    );
    assert_eq!(written.expect("the patch lands").revision, 1);
}

/// The ACL, not the handler, is what stops these: the twin reads settings and
/// never writes them, the bar's place is Rust's to save, and only the main window
/// writes or runs the migration write-back.
#[test]
fn no_preview_window_writes_the_settings() {
    let app = app();
    let twin = window(&app, "led-twin-overlay-0");
    let calibration = window(&app, "calibration-overlay-00000000000000ff-0");
    let popup = window(
        &app,
        &format!(
            "{}0",
            crate::commands::preview::LED_CONTROL_POPUP_LABEL_PREFIX
        ),
    );

    invoke(&twin, "get_shell_state", json!({})).expect("the twin reads its layout");
    invoke(&popup, "get_shell_state", json!({})).expect("the bar reads its language");
    for webview in [&twin, &calibration, &popup] {
        assert!(invoke(
            webview,
            "patch_shell_state",
            json!({ "patch": { "set": { "language": "tr" } } }),
        )
        .is_err());
    }
    assert!(invoke(&calibration, "get_shell_state", json!({})).is_err());
    assert!(invoke(
        &popup,
        "replace_shell_state",
        json!({ "request": { "state": {}, "expectedRevision": 0 } }),
    )
    .is_err());

    let main = main_webview(&app);
    assert_eq!(
        invoke(&main, "get_shell_state", json!({})).unwrap(),
        json!({ "state": null, "revision": 0 }),
        "a refused write must not have landed"
    );
}
