//! The light of an app: a listed game or player starts its light once it is in front, and the light
//! ends when the app closes. docs/architecture/app-light.md
//!
//! `rule` decides, `watch` runs it, and the one of `windows`, `macos` and `x11` that fits tells what is
//! on the desktop. What is done to the lights is behind `watch::Lights`.

pub mod desktop;
pub mod key;
pub mod rule;
pub mod saved;
pub mod watch;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "linux")]
mod x11;

use std::sync::Arc;

use serde_json::{Map, Value};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use self::desktop::OpenAppList;
use self::rule::Hold;
use self::saved::AppRules;
use self::watch::{AppLights, AppLightsSnapshot};
use crate::commands::lighting_mode::outputs::{follow_app_scene, wake_app_light, AppLighting};
use crate::commands::shell_state::{self, ShellStateChanged};

#[cfg(target_os = "macos")]
use self::macos as system;
#[cfg(target_os = "windows")]
use self::windows as system;
#[cfg(target_os = "linux")]
use self::x11 as system;

/// Over this system's desktop, with nothing listed yet. Early, since a page that is quick with its launch
/// restore must not go unheard.
pub fn install<R: Runtime>(app: &AppHandle<R>) {
    let to_the_list = app.clone();
    app.manage(over_this_desktop(
        Arc::new(AppLighting(app.clone())),
        move |shown| {
            let said = to_the_list.emit_to(
                crate::MAIN_WINDOW_LABEL,
                crate::events::APP_LIGHTS_CHANGED_EVENT,
                shown,
            );
            if let Err(error) = said {
                log::warn!("[app-light] could not tell the list of a light: {error}");
            }
        },
    ));
}

/// Runs the saved rules, once everything the lighting reads is managed. No light starts before `ready`.
pub fn begin<R: Runtime>(app: &AppHandle<R>) {
    let rules = shell_state::persisted(app).map(|saved| saved.app_rules());
    told(app, |apps| apps.set_rules(rules.unwrap_or_default()));
}

fn over_this_desktop(
    lights: Arc<dyn watch::Lights>,
    announce: impl Fn(AppLightsSnapshot) + Send + Sync + 'static,
) -> AppLights {
    AppLights::new(
        lights,
        Box::new(|| Box::new(system::SystemDesktop::new())),
        Box::new(announce),
    )
}

// Each of these returns at once, whatever locks its caller holds, and does nothing in an app without the
// rule, as most tests have.

fn told<R: Runtime>(app: &AppHandle<R>, tell: impl FnOnce(&AppLights)) {
    if let Some(apps) = app.try_state::<AppLights>() {
        tell(&apps);
    }
}

/// The launch is through with its own light.
pub fn ready<R: Runtime>(app: &AppHandle<R>) {
    told(app, AppLights::ready);
    crate::schedule::ready(app);
}

/// The user chose a light, before that choice takes its ticket.
pub fn hand_choice<R: Runtime>(app: &AppHandle<R>) {
    told(app, AppLights::hand_choice);
    crate::schedule::hand_choice(app);
    wake_app_light(app);
}

pub fn away<R: Runtime>(app: &AppHandle<R>) {
    told(app, AppLights::away);
}

pub fn back<R: Runtime>(app: &AppHandle<R>) {
    told(app, AppLights::back);
}

/// `goes_on` says whether what `hold` stands for has the lights now.
pub fn hold_while<R: Runtime>(app: &AppHandle<R>, hold: Hold, goes_on: bool) {
    told(app, |apps| {
        if goes_on {
            apps.hold(hold);
        } else {
            apps.go_on(hold);
        }
    });
    if !goes_on {
        crate::schedule::try_again(app);
    }
}

/// A test, a picture, LED Setup or an edit of a scene has the lights.
pub fn is_held<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<AppLights>()
        .is_some_and(|apps| apps.is_held())
}

/// `APP_LIGHT_HOLD` in `src/shared/contracts/appLight.ts`.
#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HoldReason {
    /// A scene is edited with the lights following it.
    SceneEdit,
    /// LED Setup is open and has its own say over the lights and the screen.
    LedSetup,
}

#[tauri::command]
pub fn hold_app_lights<R: Runtime>(app: AppHandle<R>, held: bool, reason: HoldReason) {
    let hold = match reason {
        HoldReason::SceneEdit => Hold::SceneEdit,
        HoldReason::LedSetup => Hold::LedSetup,
    };
    hold_while(&app, hold, held);
    if held && hold == Hold::LedSetup {
        crate::commands::on_screen::end_if_on(&app, crate::commands::on_screen::EndedBy::LedSetup);
    }
}

/// The page of the main window went, or cannot be seen: whatever it held the rules for is over.
pub fn page_leaves<R: Runtime>(app: &AppHandle<R>) {
    hold_while(app, Hold::LedSetup, false);
    hold_while(app, Hold::SceneEdit, false);
}

pub fn light_ended<R: Runtime>(app: &AppHandle<R>) {
    told(app, AppLights::light_ended);
}

/// Before the quit puts the lights out.
pub fn quit<R: Runtime>(app: &AppHandle<R>) {
    told(app, AppLights::quit);
    crate::schedule::quit(app);
    wake_app_light(app);
}

/// Every write to the settings file lands here, under its lock, so nothing below may read the file.
/// `state` is what it holds now.
pub fn note_saved<R: Runtime>(
    app: &AppHandle<R>,
    changed: &ShellStateChanged,
    state: &Map<String, Value>,
) {
    let named = |key: &str| {
        changed.set.contains_key(key) || changed.remove.iter().any(|removed| removed == key)
    };
    let new_list = ["appRules", "fullScreenRule", "scenes"]
        .into_iter()
        .any(named);
    told(app, |apps| {
        if new_list {
            apps.set_rules(AppRules::read(state));
        } else {
            apps.set_same_rules();
        }
    });
    // The scenes are read from the tray's copy, which follows every edit of the list.
    if changed.set.contains_key("trayMenu") {
        follow_app_scene(app);
    }
}

/// The apps with a window open now, for the list a new entry is picked from. Nothing of it is kept.
#[tauri::command]
pub async fn list_open_apps() -> Result<OpenAppList, String> {
    // Tens of milliseconds, nearly all of it for the names.
    tauri::async_runtime::spawn_blocking(system::open_apps)
        .await
        .map_err(|error| format!("the open apps could not be listed: {error}"))
}

/// What the list says beside its rows.
#[tauri::command]
pub fn get_app_lights<R: Runtime>(app: AppHandle<R>) -> AppLightsSnapshot {
    app.try_state::<AppLights>()
        .map(|apps| apps.shown())
        .unwrap_or_default()
}
