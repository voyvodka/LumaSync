//! Display enumeration: the ids, geometry and scale the display picker shows
//! and the overlay windows are placed by, and the display the lights follow.

use std::sync::{Mutex, MutexGuard};

use log::{info, warn};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::lighting_mode::outputs::note_settings_saved;
use super::shell_state;
use super::status::CommandStatus;
use crate::events::DISPLAYS_CHANGED_EVENT;

pub(crate) mod identity;
#[cfg(target_os = "linux")]
mod list_linux;
#[cfg(target_os = "macos")]
mod list_macos;
#[cfg(target_os = "windows")]
mod list_windows;
mod moved_id;
pub(crate) mod watch;

/// What `read_displays` answers in a test: `MockRuntime` panics on the monitor list.
#[cfg(test)]
pub(crate) struct TestDisplays(Mutex<Vec<DisplayInfoPayload>>);

#[cfg(test)]
impl TestDisplays {
    pub(crate) fn new(displays: Vec<DisplayInfoPayload>) -> Self {
        Self(Mutex::new(displays))
    }

    /// The user plugs or unplugs one; nothing is told of it.
    pub(crate) fn set(&self, displays: Vec<DisplayInfoPayload>) {
        *self.0.lock().unwrap() = displays;
    }
}

/// Metadata for one enumerated display, used to size and position the
/// calibration and LED-twin overlay windows.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfoPayload {
    pub id: String,
    pub label: String,
    /// A laptop's own panel. Always `false` for now: the listing cannot tell.
    pub built_in: bool,
    pub width: u32,
    pub height: u32,
    pub x: i32,
    pub y: i32,
    pub scale_factor: f64,
    pub is_primary: bool,
}

/// `CAPTURE_DISPLAY_STATE` in `src/shared/contracts/display.ts`: which display was matched to the
/// choice, never whether its capture opened. A listing without identities cannot tell `Missing` or
/// `Unsure`; the frontend handles them already.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
pub enum CaptureDisplayState {
    Main,
    Chosen,
    Waiting,
    Missing,
    Unsure,
    EarlierMissing,
}

/// Where the light comes from, and why.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureDisplayStatus {
    pub state: CaptureDisplayState,
    pub display_id: Option<String>,
    /// The chosen display as last seen; `None` when nothing is chosen or it was never seen.
    pub name: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

/// `get_displays`' answer, and the payload of `DISPLAYS_CHANGED_EVENT`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplaySnapshot {
    pub revision: u64,
    pub displays: Vec<DisplayInfoPayload>,
    pub capture: CaptureDisplayStatus,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChooseCaptureDisplayResult {
    pub status: CommandStatus,
    pub snapshot: DisplaySnapshot,
}

/// `ShellState.captureDisplay`: a display the user chose, as last seen. A field of the wrong type
/// fails the whole record, which then reads as absent: the old key is always beside it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SavedDisplay {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub twin: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub legacy_id: Option<String>,
}

/// The last snapshot a window was given. Its revision grows only when the answer differs.
#[derive(Default)]
pub struct DisplayState(Mutex<Option<DisplaySnapshot>>);

impl DisplayState {
    fn lock(&self) -> MutexGuard<'_, Option<DisplaySnapshot>> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// `true` when the answer differs from the last one. `saved` is asked under the lock, so an
    /// answer made from an older choice never gets a newer revision; `displays` is read before it,
    /// as listing the monitors can wait for the main thread, which may wait for this lock.
    fn note(
        &self,
        displays: Vec<DisplayInfoPayload>,
        saved: impl FnOnce() -> Option<String>,
    ) -> (DisplaySnapshot, bool) {
        let mut last = self.lock();
        let capture = capture_status(&displays, saved().as_deref());
        if let Some(same) = last
            .as_ref()
            .filter(|last| last.displays == displays && last.capture == capture)
        {
            return (same.clone(), false);
        }
        let next = DisplaySnapshot {
            revision: last.as_ref().map_or(0, |last| last.revision) + 1,
            displays,
            capture,
        };
        *last = Some(next.clone());
        (next, true)
    }
}

/// Where Ambilight captures: the saved display, else the primary, else the
/// first — the order the capture itself falls back in.
pub(crate) fn resolve_display(
    displays: &[DisplayInfoPayload],
    saved: Option<&str>,
) -> Option<DisplayInfoPayload> {
    saved
        .and_then(|id| displays.iter().find(|d| d.id == id))
        .or_else(|| displays.iter().find(|d| d.is_primary))
        .or_else(|| displays.first())
        .cloned()
}

fn capture_status(displays: &[DisplayInfoPayload], saved: Option<&str>) -> CaptureDisplayStatus {
    let saved = saved.filter(|id| !id.trim().is_empty());
    let moved = saved.and_then(|id| moved_id::current(id, displays));
    let saved = moved.as_deref().or(saved);
    let resolved = resolve_display(displays, saved);
    let chosen = resolved
        .as_ref()
        .filter(|display| saved == Some(display.id.as_str()));
    CaptureDisplayStatus {
        state: match (&resolved, saved) {
            (None, _) => CaptureDisplayState::Waiting,
            (Some(_), None) => CaptureDisplayState::Main,
            (Some(_), Some(_)) if chosen.is_some() => CaptureDisplayState::Chosen,
            _ => CaptureDisplayState::EarlierMissing,
        },
        name: chosen.map(|display| display.label.clone()),
        width: chosen.map(|display| display.width),
        height: chosen.map(|display| display.height),
        display_id: resolved.map(|display| display.id),
    }
}

/// The display origin in LOGICAL units, which is what the id is keyed on.
///
/// This is load-bearing on macOS. `tao` builds `Monitor::position()` by
/// multiplying `CGDisplayBounds`' origin — which CoreGraphics reports in
/// points — by that display's own backing scale factor. The macOS capture path
/// matches the id against `SCDisplay::frame().origin()`, still in points. Key
/// the id on the physical value and the two agree only when the scale factor
/// is 1.0 or the origin is (0, 0), so a HiDPI panel anywhere but the top-left
/// never matches its own candidate and `select_display_index` falls through to
/// the primary: the picker looks correct and the wrong screen is captured,
/// with no coded reason to go on.
///
/// Windows and Linux key on the device-name prefix and discard the coordinates
/// entirely, so this only puts the macOS comparison back on one unit.
fn logical_origin(x: i32, y: i32, scale_factor: f64) -> (i32, i32) {
    // A zero or negative factor would be nonsense from the platform; treat it
    // as 1.0 rather than dividing by it.
    let factor = if scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    (
        (f64::from(x) / factor).round() as i32,
        (f64::from(y) / factor).round() as i32,
    )
}

/// Every enumerated display. Falls back to a single placeholder entry when the
/// OS reports no monitors.
pub(crate) fn read_displays<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<Vec<DisplayInfoPayload>, String> {
    #[cfg(test)]
    if let Some(displays) = app.try_state::<TestDisplays>() {
        return Ok(displays.0.lock().unwrap().clone());
    }
    let monitors = app
        .available_monitors()
        .map_err(|error| format!("DISPLAY_LIST_FAILED: {error}"))?;

    if monitors.is_empty() {
        return Ok(vec![DisplayInfoPayload {
            id: "primary".to_string(),
            label: "Primary Display".to_string(),
            built_in: false,
            width: 0,
            height: 0,
            x: 0,
            y: 0,
            scale_factor: 1.0,
            is_primary: true,
        }]);
    }

    let primary_name = app
        .primary_monitor()
        .ok()
        .flatten()
        .and_then(|monitor| monitor.name().cloned());

    let displays = monitors
        .into_iter()
        .enumerate()
        .map(|(index, monitor)| {
            let name = monitor
                .name()
                .cloned()
                .unwrap_or_else(|| format!("Display {}", index + 1));
            let position = monitor.position();
            let size = monitor.size();
            let scale_factor = monitor.scale_factor();

            let (logical_x, logical_y) = logical_origin(position.x, position.y, scale_factor);
            let is_primary = primary_name
                .as_ref()
                .is_some_and(|primary| primary == &name);

            DisplayInfoPayload {
                id: format!("{}:{}:{}", name, logical_x, logical_y),
                label: name,
                built_in: false,
                width: size.width,
                height: size.height,
                x: position.x,
                y: position.y,
                scale_factor,
                is_primary,
            }
        })
        .collect();

    Ok(displays)
}

/// Saves the id the chosen display has now, so that the capture and every later look find it by that.
fn keep_moved_choice<R: Runtime>(app: &AppHandle<R>, displays: &[DisplayInfoPayload]) {
    let Some(before) = shell_state::persisted(app).and_then(|state| state.selected_display_id())
    else {
        return;
    };
    let Some(now) = moved_id::current(&before, displays) else {
        return;
    };
    info!("[displays] the saved display has a new id; keeping it chosen");
    let written = shell_state::update_from_rust(app, |state| {
        // Unless another one was chosen since it was read.
        let same = state.get("selectedDisplayId").and_then(Value::as_str) == Some(before.as_str());
        if same {
            state.insert("selectedDisplayId".into(), Value::from(now));
        }
        same
    });
    match written {
        Ok(Some(_)) => note_settings_saved(app, ["selectedDisplayId"]),
        Ok(None) => {}
        Err(error) => warn!("[displays] could not save the display's new id: {error}"),
    }
}

/// The answer for `displays`, told to the main window when it is another one than the last, whoever
/// found that out: a change kept to the window that asked would never be told, as the next look
/// finds nothing new.
fn refresh<R: Runtime>(app: &AppHandle<R>, displays: Vec<DisplayInfoPayload>) -> DisplaySnapshot {
    keep_moved_choice(app, &displays);
    let (snapshot, changed) = app.state::<DisplayState>().note(displays, || {
        shell_state::persisted(app).and_then(|state| state.selected_display_id())
    });
    if changed {
        if let Err(error) = app.emit_to(crate::MAIN_WINDOW_LABEL, DISPLAYS_CHANGED_EVENT, &snapshot)
        {
            warn!("[displays] could not announce the change: {error}");
        }
    }
    snapshot
}

/// The connected displays and where the light comes from.
#[tauri::command]
pub async fn get_displays<R: Runtime>(app: AppHandle<R>) -> Result<DisplaySnapshot, String> {
    // It may save the choice under its new id.
    tauri::async_runtime::spawn_blocking(move || {
        let displays = read_displays(&app)?;
        Ok(refresh(&app, displays))
    })
    .await
    .unwrap_or_else(|error| Err(format!("DISPLAY_LIST_FAILED: the look died: {error}")))
}

/// Sole constructor for the choice's status, so the contract verifier can harvest its codes from
/// one call shape.
fn choose_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

/// Save which display the lights follow; `None` follows the main one.
#[tauri::command]
pub async fn choose_capture_display<R: Runtime>(
    app: AppHandle<R>,
    display_id: Option<String>,
) -> Result<ChooseCaptureDisplayResult, String> {
    // It syncs up to two files.
    tauri::async_runtime::spawn_blocking(move || choose_now(&app, display_id))
        .await
        .unwrap_or_else(|error| {
            Err(format!(
                "SHELL_STATE_WRITE_FAILED: the choice died: {error}"
            ))
        })
}

fn choose_now<R: Runtime>(
    app: &AppHandle<R>,
    display_id: Option<String>,
) -> Result<ChooseCaptureDisplayResult, String> {
    let displays = read_displays(app)?;
    let unknown = display_id
        .as_ref()
        .is_some_and(|id| !displays.iter().any(|display| &display.id == id));
    let status = if unknown {
        choose_status(
            "CAPTURE_DISPLAY_NOT_FOUND",
            "The display is not connected; nothing was saved.",
            display_id,
        )
    } else {
        shell_state::update_from_rust(app, |state| {
            match &display_id {
                Some(id) => {
                    state.insert("selectedDisplayId".into(), Value::from(id.clone()));
                }
                None => {
                    state.remove("selectedDisplayId");
                    state.remove("captureDisplay");
                }
            }
            true
        })?;
        // A write from Rust re-applies nothing by itself. Said also when the value is the one that
        // was there: choosing the captured display again is how a capture that died starts over.
        note_settings_saved(app, ["selectedDisplayId"]);
        choose_status(
            "CAPTURE_DISPLAY_SAVED",
            "The lights follow the chosen display.",
            display_id,
        )
    };
    let snapshot = refresh(app, displays);
    Ok(ChooseCaptureDisplayResult { status, snapshot })
}

#[cfg(test)]
mod tests {
    use super::{
        capture_status, choose_now, logical_origin, resolve_display, CaptureDisplayState,
        DisplayInfoPayload, DisplayState, TestDisplays,
    };
    use crate::commands::shell_state::ShellStateStore;
    use tauri::async_runtime::block_on;
    use tauri::Manager;

    fn display(id: &str, is_primary: bool) -> DisplayInfoPayload {
        DisplayInfoPayload {
            id: id.to_string(),
            label: format!("Monitor {id}"),
            built_in: false,
            width: 2560,
            height: 1440,
            x: 0,
            y: 0,
            scale_factor: 1.0,
            is_primary,
        }
    }

    #[test]
    fn the_twin_goes_where_the_capture_falls_back_to() {
        let displays = [display("a", false), display("b", true)];
        assert_eq!(resolve_display(&displays, Some("a")).unwrap().id, "a");
        assert_eq!(resolve_display(&displays, Some("gone")).unwrap().id, "b");
        assert_eq!(resolve_display(&displays, None).unwrap().id, "b");
        assert_eq!(
            resolve_display(&[display("a", false)], None).unwrap().id,
            "a"
        );
        assert!(resolve_display(&[], None).is_none());
    }

    #[test]
    fn the_capture_state_says_which_display_was_matched() {
        let displays = [display("a", false), display("b", true)];

        for unchosen in [None, Some(""), Some("  ")] {
            let main = capture_status(&displays, unchosen);
            assert_eq!(main.state, CaptureDisplayState::Main);
            assert_eq!(main.display_id.as_deref(), Some("b"));
            assert_eq!((main.name, main.width, main.height), (None, None, None));
        }

        let chosen = capture_status(&displays, Some("a"));
        assert_eq!(chosen.state, CaptureDisplayState::Chosen);
        assert_eq!(chosen.display_id.as_deref(), Some("a"));
        assert_eq!(chosen.name.as_deref(), Some("Monitor a"));
        assert_eq!((chosen.width, chosen.height), (Some(2560), Some(1440)));

        let gone = capture_status(&displays, Some("gone"));
        assert_eq!(gone.state, CaptureDisplayState::EarlierMissing);
        assert_eq!(gone.display_id.as_deref(), Some("b"));
        assert_eq!((gone.name, gone.width, gone.height), (None, None, None));

        let none = capture_status(&[], Some("a"));
        assert_eq!(none.state, CaptureDisplayState::Waiting);
        assert_eq!(none.display_id, None);
    }

    #[test]
    fn a_choice_that_cannot_be_written_is_refused_and_changes_nothing() {
        let app = tauri::test::mock_app();
        app.manage(TestDisplays::new(vec![
            display("a", true),
            display("b", false),
        ]));
        app.manage(DisplayState::default());
        // A file stands where the settings folder would have to be.
        let blocked = std::env::temp_dir().join(format!("lumasync-{}", uuid::Uuid::new_v4()));
        std::fs::write(&blocked, "").unwrap();
        app.manage(ShellStateStore::new(blocked.join("shell-state.json")));

        let refused = choose_now(app.handle(), Some("b".into())).unwrap_err();

        std::fs::remove_file(&blocked).unwrap();
        assert!(
            refused.starts_with("SHELL_STATE_WRITE_FAILED: "),
            "{refused}"
        );
        let shown = block_on(super::get_displays(app.handle().clone())).unwrap();
        assert_eq!(shown.capture.state, CaptureDisplayState::Main);
    }

    #[test]
    fn the_revision_grows_only_when_the_answer_differs() {
        let state = DisplayState::default();
        let list = || vec![display("a", false), display("b", true)];

        let (first, changed) = state.note(list(), || None);
        assert!(changed);
        assert_eq!(state.note(list(), || None), (first.clone(), false));

        let (chosen, changed) = state.note(list(), || Some("a".into()));
        assert!(changed);
        assert!(chosen.revision > first.revision);

        let (unplugged, changed) = state.note(vec![display("b", true)], || Some("a".into()));
        assert!(changed);
        assert!(unplugged.revision > chosen.revision);
    }

    /// The case that shipped broken: a Retina panel anywhere but the top-left.
    ///
    /// `tao` reports (-3024, 0) for a scale-2.0 display whose CoreGraphics
    /// origin is (-1512, 0). ScreenCaptureKit reports the origin. Keying the
    /// id on the former never matched, and the capture silently fell back to
    /// the primary display.
    #[test]
    fn logical_origin_recovers_the_points_value_a_hidpi_display_reports() {
        assert_eq!(logical_origin(-3024, 0, 2.0), (-1512, 0));
        assert_eq!(logical_origin(3840, 1080, 2.0), (1920, 540));
    }

    /// The two arrangements that happened to work, and must keep working:
    /// a 1x display anywhere, and any display at the origin.
    #[test]
    fn logical_origin_is_identity_for_the_arrangements_that_already_matched() {
        assert_eq!(logical_origin(1920, 0, 1.0), (1920, 0));
        assert_eq!(logical_origin(0, 0, 2.0), (0, 0));
        assert_eq!(logical_origin(0, 0, 1.0), (0, 0));
    }

    /// A platform reporting a nonsense factor must not produce a divide-by-zero
    /// coordinate; falling back to 1.0 keeps the id stable instead.
    #[test]
    fn logical_origin_treats_a_nonsense_scale_factor_as_one() {
        assert_eq!(logical_origin(1512, 0, 0.0), (1512, 0));
        assert_eq!(logical_origin(1512, 0, -2.0), (1512, 0));
    }
}
