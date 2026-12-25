//! The 3D room asks for the lights' colours and lets go of them, over IPC. `MockRuntime` reports every
//! window as shown, so the answer for a hidden one is not reachable here.

use serde_json::json;
use tauri::Manager;

use super::{assert_camel_case_keys, invoke, main_webview, mock_app, status_code};
use crate::commands::lighting_mode::LightingRuntimeState;

#[test]
fn the_room_asks_and_lets_go() {
    let app = mock_app(tauri::generate_handler![
        crate::commands::room_feed::subscribe_room_lights,
        crate::commands::room_feed::unsubscribe_room_lights
    ]);
    let main = main_webview(&app);

    let asked = invoke(
        &main,
        "subscribe_room_lights",
        json!({ "onFrame": "__CHANNEL__:7", "slow": true }),
    )
    .expect("subscribe must resolve");

    assert_camel_case_keys(&asked);
    assert_eq!(status_code(&asked), "ROOM_LIGHTS_SUBSCRIBED");
    // Nothing runs, so nothing is lit.
    assert_eq!(asked["layout"]["strips"], json!([]));
    assert_eq!(asked["layout"]["lamps"], json!([]));
    assert!(asked["layout"]["layoutRevision"].as_u64().unwrap() > 0);

    let runtime = app.state::<LightingRuntimeState>();
    assert!(runtime.room.is_watched());
    let let_go = invoke(
        &main,
        "unsubscribe_room_lights",
        json!({ "subscription": asked["subscription"] }),
    )
    .expect("unsubscribe must resolve");
    assert_eq!(status_code(&let_go), "ROOM_LIGHTS_UNSUBSCRIBED");
    assert!(!runtime.room.is_watched());
}
