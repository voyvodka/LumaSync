//! The display list and the choice of the one the lights follow, through the real invoke pipeline.
//! What a choice does to a running mode is in `lighting_mode/callers_tests.rs`.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::test::MockRuntime;
use tauri::{App, Listener, Manager, WebviewWindow, WebviewWindowBuilder};

use super::{assert_camel_case_keys, invoke, main_webview, mock_app};
use crate::commands::displays::{DisplayInfoPayload, DisplayState, TestDisplays};
use crate::commands::shell_state::{persisted, PersistedShellState, ShellStateStore};
use crate::events::DISPLAYS_CHANGED_EVENT;

fn display(id: &str, is_primary: bool) -> DisplayInfoPayload {
    DisplayInfoPayload {
        id: id.into(),
        label: format!("Monitor {id}"),
        built_in: false,
        width: 1920,
        height: 1080,
        x: 0,
        y: 0,
        scale_factor: 1.0,
        is_primary,
    }
}

fn app() -> App<MockRuntime> {
    let app = mock_app(tauri::generate_handler![
        crate::commands::displays::get_displays,
        crate::commands::displays::choose_capture_display,
    ]);
    app.manage(TestDisplays::new(vec![
        display("a", true),
        display("b", false),
    ]));
    app
}

fn choose(main: &WebviewWindow<MockRuntime>, id: Option<&str>) -> Value {
    invoke(main, "choose_capture_display", json!({ "displayId": id })).expect("the choice resolves")
}

fn seed(app: &App<MockRuntime>, state: Value) {
    app.state::<ShellStateStore>()
        .patch(
            state.as_object().unwrap().clone(),
            Vec::new(),
            None,
            |_, _| {},
        )
        .expect("the seed is stored");
}

fn saved(app: &App<MockRuntime>) -> PersistedShellState {
    persisted(app.handle()).expect("something is stored")
}

fn heard(window: &WebviewWindow<MockRuntime>) -> Arc<Mutex<Vec<Value>>> {
    let seen: Arc<Mutex<Vec<Value>>> = Arc::default();
    let sink = Arc::clone(&seen);
    window.listen(DISPLAYS_CHANGED_EVENT, move |event| {
        sink.lock()
            .unwrap()
            .push(serde_json::from_str(event.payload()).expect("payload is JSON"));
    });
    seen
}

#[test]
fn the_list_comes_with_the_display_the_light_comes_from() {
    let app = app();
    let main = main_webview(&app);

    let first = invoke(&main, "get_displays", json!({})).expect("the list resolves");
    assert_camel_case_keys(&first);
    assert_eq!(first["displays"].as_array().unwrap().len(), 2);
    assert_eq!(first["displays"][0]["builtIn"], json!(false));
    assert_eq!(
        first["capture"],
        json!({ "state": "main", "displayId": "a", "name": null, "width": null, "height": null })
    );
    let again = invoke(&main, "get_displays", json!({})).expect("the list resolves");
    assert_eq!(again, first, "the same answer keeps its revision");

    seed(&app, json!({ "selectedDisplayId": "gone" }));
    let gone = invoke(&main, "get_displays", json!({})).expect("the list resolves");
    assert_eq!(gone["capture"]["state"], json!("waiting"));
    assert_eq!(gone["capture"]["displayId"], json!(null));
    app.state::<DisplayState>().wait_for_missing(Duration::ZERO);
    let gone = invoke(&main, "get_displays", json!({})).expect("the list resolves");
    assert_eq!(gone["capture"]["state"], json!("earlierMissing"));
    assert_eq!(gone["capture"]["displayId"], json!("a"));
}

/// `displays/moved_id.rs` holds the cases. This one is found on every system: the name is the same,
/// and 1.5.4 saved the physical position where the id now has the logical one.
#[test]
fn a_saved_display_with_a_new_id_stays_the_chosen_one_and_is_saved_under_it() {
    let app = app();
    let main = main_webview(&app);
    let moved = DisplayInfoPayload {
        label: "Monitor c".into(),
        x: 3024,
        width: 3840,
        height: 2160,
        scale_factor: 2.0,
        ..display("Monitor c:1512:0", false)
    };
    app.state::<TestDisplays>()
        .set(vec![display("a", true), moved]);
    seed(&app, json!({ "selectedDisplayId": "Monitor c:3024:0" }));
    let told = heard(&main);

    let shown = invoke(&main, "get_displays", json!({})).expect("the list resolves");

    assert_eq!(shown["capture"]["state"], json!("chosen"));
    assert_eq!(shown["capture"]["displayId"], json!("Monitor c:1512:0"));
    assert_eq!(
        saved(&app).selected_display_id().as_deref(),
        Some("Monitor c:1512:0")
    );
    let again = invoke(&main, "get_displays", json!({})).expect("the list resolves");
    assert_eq!(again, shown);
    assert_eq!(*told.lock().unwrap(), vec![shown]);
}

/// The page that asked has its answer; another one that shows the display hears of it only this way.
#[test]
fn a_change_found_while_a_window_asks_is_told_too() {
    let app = app();
    let main = main_webview(&app);
    invoke(&main, "get_displays", json!({})).expect("the list resolves");
    let told = heard(&main);

    app.state::<TestDisplays>().set(vec![display("a", true)]);
    let unplugged = invoke(&main, "get_displays", json!({})).expect("the list resolves");
    assert_eq!(unplugged["displays"].as_array().unwrap().len(), 1);
    assert_eq!(*told.lock().unwrap(), vec![unplugged.clone()]);

    let again = invoke(&main, "get_displays", json!({})).expect("the list resolves");
    assert_eq!(again, unplugged);
    assert_eq!(told.lock().unwrap().len(), 1, "nothing changed");
}

#[test]
fn a_choice_is_saved_and_told_to_the_main_window_alone() {
    let app = app();
    let main = main_webview(&app);
    let popup = WebviewWindowBuilder::new(&app, "led-preview-popup", Default::default())
        .build()
        .expect("mock webview should build");
    let (in_main, in_popup) = (heard(&main), heard(&popup));

    let chosen = choose(&main, Some("b"));

    assert_eq!(chosen["status"]["code"], json!("CAPTURE_DISPLAY_SAVED"));
    assert_eq!(
        chosen["snapshot"]["capture"],
        json!({ "state": "chosen", "displayId": "b", "name": "Monitor b", "width": 1920, "height": 1080 })
    );
    assert_eq!(saved(&app).selected_display_id().as_deref(), Some("b"));
    let record = saved(&app).capture_display().expect("the record of it");
    assert_eq!(record.key.as_deref(), Some("b"));
    assert_eq!(record.name.as_deref(), Some("Monitor b"));
    assert_eq!(*in_main.lock().unwrap(), vec![chosen["snapshot"].clone()]);
    assert!(in_popup.lock().unwrap().is_empty());

    let again = choose(&main, Some("b"));
    assert_eq!(again["status"]["code"], json!("CAPTURE_DISPLAY_SAVED"));
    assert_eq!(in_main.lock().unwrap().len(), 1, "nothing changed");
}

#[test]
fn a_display_that_is_not_connected_saves_nothing() {
    let app = app();
    let main = main_webview(&app);
    choose(&main, Some("b"));

    let refused = choose(&main, Some("gone"));

    assert_eq!(
        refused["status"]["code"],
        json!("CAPTURE_DISPLAY_NOT_FOUND")
    );
    assert_eq!(refused["snapshot"]["displays"].as_array().unwrap().len(), 2);
    assert_eq!(refused["snapshot"]["capture"]["displayId"], json!("b"));
    assert_eq!(saved(&app).selected_display_id().as_deref(), Some("b"));
}

#[test]
fn following_the_main_display_drops_both_keys_of_a_choice() {
    let app = app();
    let main = main_webview(&app);
    seed(
        &app,
        json!({
            "selectedDisplayId": "b",
            "captureDisplay": { "key": "k", "legacyId": "b" }
        }),
    );
    assert!(saved(&app).capture_display().is_some());

    let followed = choose(&main, None);

    assert_eq!(followed["snapshot"]["capture"]["state"], json!("main"));
    let state = app.state::<ShellStateStore>().snapshot().state.unwrap();
    assert!(!state.contains_key("selectedDisplayId"));
    assert!(!state.contains_key("captureDisplay"));
}
