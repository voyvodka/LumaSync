//! The preview session: the switch "Show on screen". Opening it brings the bar
//! and the twin and changes no light; the main window stays as it is. Every way
//! out — `close_preview`, the bar or twin going away, the tray — runs
//! `end_session`, which takes every preview window off the screen.
//!
//! The lock is never held across a window call: a destroy can deliver the
//! window's `Destroyed` event before it returns, and that event runs
//! `end_session` again. On Windows a window build pumps messages, so a second
//! `open_preview` can arrive mid-build; the `opening` flag turns it away. An
//! `end_session` arriving then is left to the open, which ends once it lands.

use std::sync::{Arc, Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, State};

use super::bar::{self, Bar, BarSettings, PreviewBar};
use super::exclusion;
use super::feed::TwinFeed;
use super::lights::PreviewLights;
use super::scene::SceneKind;
use super::windows::{
    app_in_front, build_popup, build_twin, float_over_full_screen, is_preview_window,
    next_popup_label, next_twin_label, reuse_on_display, reuse_popup,
};
use crate::app_light::{hold_while, rule::Hold};
use crate::commands::displays::{light_display_off_main, DisplayInfoPayload, DisplaySnapshot};
use crate::commands::lighting_mode::preview::TwinGate;
use crate::commands::main_thread::on_main;
use crate::commands::overlay_window::place_on_display;
use crate::commands::shell_state;
use crate::commands::status::CommandStatus;
use crate::commands::window_visibility::hide_page_over_others;
use crate::events::{PREVIEW_OPEN_FAILED_EVENT, PREVIEW_SESSION_EVENT};
use crate::tray::{Picture, TrayPreview};

const PREVIEW_OPENED: &str = "PREVIEW_OPENED";
const PREVIEW_ALREADY_OPEN: &str = "PREVIEW_ALREADY_OPEN";
const PREVIEW_CLOSED: &str = "PREVIEW_CLOSED";
pub(super) const PREVIEW_NOT_OPEN: &str = "PREVIEW_NOT_OPEN";
const PREVIEW_HOLD_UPDATED: &str = "PREVIEW_HOLD_UPDATED";
const PREVIEW_OPEN_FAILED: &str = "PREVIEW_OPEN_FAILED";
const PREVIEW_CLOSE_FAILED: &str = "PREVIEW_CLOSE_FAILED";
pub(super) const PREVIEW_DISPLAY_NOT_FOUND: &str = "PREVIEW_DISPLAY_NOT_FOUND";

/// `PreviewSession` in `src/shared/contracts/preview.ts`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum PreviewSession {
    Closed,
    #[serde(rename_all = "camelCase")]
    Live {
        display_id: String,
        bar: PreviewBar,
        /// The twin is off screen while Ambilight captures, where nothing can
        /// keep it out of the capture.
        leds_held_for_capture: bool,
        lights: PreviewLights,
        /// A scene was pressed and its lights are still on their way.
        scene_starting: bool,
    },
    /// Live, with a scene playing and Ambilight running for it.
    #[serde(rename_all = "camelCase")]
    Scene {
        display_id: String,
        bar: PreviewBar,
        leds_held_for_capture: bool,
        lights: PreviewLights,
        scene: SceneKind,
        /// The scene's own brightness, never saved.
        scene_brightness: f32,
        /// Whether the scene crops black bars: the Ambilight setting at its
        /// start, then the bar's switch; never saved.
        scene_black_borders: bool,
    },
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewSessionResult {
    pub session: PreviewSession,
    pub status: CommandStatus,
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenPreviewPayload {
    /// The switch was pressed from the keyboard, so the bar takes the focus.
    pub focus_bar: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HoldPreviewPayload {
    pub held: bool,
}

struct OpenSession {
    /// The lit screen, as it was last seen.
    display: DisplayInfoPayload,
    bar: Bar,
    /// That display is not connected just now, so the twin is off the screen.
    display_gone: bool,
    twin_label: String,
    popup_label: String,
    /// The app the user was last in: the one in front when the session opened
    /// — a full-screen film, say — or one they went to since, on this Space or
    /// another. It gets focus back on close, unless the main window has it.
    return_to: Option<i32>,
    /// Whether the app runs as an accessory yet (`float_over_full_screen`).
    /// Opened from inside the app it stays a Dock app until the user goes to
    /// another one: the switch deactivates an active app, and macOS hands focus
    /// to the next app in line, which pulls the user to that app's Space when
    /// it is full screen.
    #[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
    floating: bool,
    /// The scene window, from its build until it is destroyed.
    scene_label: Option<String>,
    /// What plays once Ambilight runs for it.
    scene: Option<PlayingScene>,
    /// One was pressed and does not play yet.
    scene_starting: bool,
    lights: PreviewLights,
}

#[derive(Clone, Copy)]
struct PlayingScene {
    kind: SceneKind,
    brightness: f32,
    black_borders: bool,
}

/// What `start_preview_scene` needs from the open session.
pub(super) struct SceneTarget {
    pub display_id: String,
    pub scene_label: Option<String>,
    /// The windows the scene must stay under.
    pub over_scene: Vec<String>,
    pub session: PreviewSession,
}

impl OpenSession {
    fn wire(&self) -> PreviewSession {
        let display_id = self.display.id.clone();
        let bar = self.bar.wire();
        let leds_held_for_capture = exclusion::twin_held_for_capture();
        let lights = self.lights;
        match self.scene {
            Some(scene) => PreviewSession::Scene {
                display_id,
                bar,
                leds_held_for_capture,
                lights,
                scene: scene.kind,
                scene_brightness: scene.brightness,
                scene_black_borders: scene.black_borders,
            },
            None => PreviewSession::Live {
                display_id,
                bar,
                leds_held_for_capture,
                lights,
                scene_starting: self.scene_starting,
            },
        }
    }
}

#[derive(Default)]
struct Inner {
    open: Option<OpenSession>,
    opening: bool,
    /// The twin of the open in flight. Its page can ask for its frames while the bar is still being
    /// built, and asks only once.
    opening_twin: Option<OpeningTwin>,
    close_requested: bool,
    /// LED Setup is open and draws LEDs of its own: the session's windows are off
    /// the screen until it closes. Told by the main window, session or not.
    held: bool,
    /// The last session's twin and bar, hidden for the next one to reuse.
    idle: Option<IdleWindows>,
    /// The last scene's window, hidden for the next scene to reuse.
    idle_scene: Option<String>,
    /// Counts the presses that start or end a scene: the last one wins, also over a
    /// start that is still waiting for its lights.
    scene_presses: u64,
    /// The last of them that started one, and the last that ended one.
    scene_start: u64,
    scene_end: u64,
    /// As last read, for the next session to open with.
    lights: PreviewLights,
    /// How many scenes have the Hue stream being opened for them.
    hue_openings: u32,
}

impl Inner {
    /// What of the open session is on the screen.
    fn shown_labels(&self) -> Vec<String> {
        match self.open.as_ref().filter(|_| !self.held) {
            Some(open) => vec![open.twin_label.clone(), open.popup_label.clone()],
            None => Vec::new(),
        }
    }

    /// A press that ends every scene before it. One on its way hears of it at its next step; the
    /// window goes with the press, or the next scene would find it here and play in it.
    fn end_scene(&mut self) -> EndedScene {
        self.scene_presses += 1;
        self.scene_end = self.scene_presses;
        EndedScene {
            press: self.scene_presses,
            window: self.let_scene_go(),
        }
    }

    fn has_scene(&self) -> bool {
        self.open
            .as_ref()
            .is_some_and(|open| open.scene_starting || open.scene_label.is_some())
    }

    fn let_scene_go(&mut self) -> Option<String> {
        let open = self.open.as_mut()?;
        open.scene = None;
        open.scene_starting = false;
        open.scene_label.take()
    }
}

/// What a press that ended a scene leaves to do, away from the lock.
pub(super) struct EndedScene {
    pub press: u64,
    /// The scene's window, to be taken off the screen.
    pub window: Option<String>,
}

struct OpeningTwin {
    label: String,
    display_id: String,
}

#[derive(Clone)]
struct IdleWindows {
    twin_label: String,
    popup_label: String,
}

impl IdleWindows {
    fn holds(&self, label: &str) -> bool {
        label == self.twin_label || label == self.popup_label
    }
}

pub(crate) struct WindowsOffScreen {
    pub twin_label: String,
    pub popup_label: String,
    pub off: bool,
}

/// What an open session does about a change of the displays.
struct Followed {
    twin_label: String,
    /// `None` hides the twin: the display it was on is gone and no other gives the light.
    display: Option<DisplayInfoPayload>,
    scene: Option<SceneFollows>,
}

enum SceneFollows {
    /// The same display, maybe of another shape.
    Stays(String),
    /// It was drawn for the display the light no longer comes from.
    Ends(EndedScene),
}

/// What `set_scene` found.
pub(super) enum SceneSet {
    Playing(PreviewSession),
    /// A mode change took the lights and the window before the scene was
    /// recorded; the lights are the user's.
    Superseded(PreviewSession),
    Closed,
}

/// Tauri-managed session state. `twin_open` lives outside the mutex so the
/// worker's per-frame gate reads it without the lock; it means a twin has
/// subscribed to its frames, not merely that its window exists.
pub struct PreviewSessionState {
    inner: Mutex<Inner>,
    twin_open: Arc<TwinGate>,
    pub(super) feed: TwinFeed,
    /// Held while a scene's window is built.
    pub(super) scene_build: tokio::sync::Mutex<()>,
}

impl Default for PreviewSessionState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(Inner::default()),
            twin_open: Arc::default(),
            feed: TwinFeed::default(),
            scene_build: tokio::sync::Mutex::default(),
        }
    }
}

/// Held while the Hue stream is opened for a scene, so the bar does not call Hue left out.
pub(super) struct HueOpening<'a>(&'a PreviewSessionState);

impl Drop for HueOpening<'_> {
    fn drop(&mut self) {
        self.0.count_hue_openings(-1);
    }
}

impl PreviewSessionState {
    fn lock(&self) -> Result<MutexGuard<'_, Inner>, String> {
        self.inner
            .lock()
            .map_err(|error| format!("PREVIEW_SESSION_LOCK_FAILED: {error}"))
    }

    /// The gate each worker reads per frame: with it off the worker builds no
    /// twin frame at all.
    pub fn twin_open(&self) -> Arc<TwinGate> {
        Arc::clone(&self.twin_open)
    }

    /// The display of the session, or of the one being opened.
    pub(super) fn display_id(&self) -> Option<String> {
        let inner = self.inner.lock().ok()?;
        let open = inner.open.as_ref().map(|open| &open.display.id);
        open.or(inner.opening_twin.as_ref().map(|twin| &twin.display_id))
            .cloned()
    }

    fn expect_twin(&self, label: &str, display_id: &str) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.opening_twin = Some(OpeningTwin {
                label: label.into(),
                display_id: display_id.into(),
            });
        }
    }

    /// The twin and the bar, each with whether it is off the screen: LED Setup is
    /// open, or the display it is on is gone.
    /// Best-effort: a poisoned lock answers `None` rather than wedging a caller.
    pub(crate) fn windows_off_screen(&self) -> Option<WindowsOffScreen> {
        let inner = self.inner.lock().ok()?;
        let open = inner.open.as_ref()?;
        Some(WindowsOffScreen {
            twin_label: open.twin_label.clone(),
            popup_label: open.popup_label.clone(),
            off: inner.held || open.display_gone,
        })
    }

    /// The preview windows that hear `preview://session` — the bar, and the scene
    /// window, which draws the scene the session names — and the session.
    pub(super) fn listeners_and_session(&self) -> (Vec<String>, PreviewSession) {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        match inner.open.as_ref() {
            Some(open) => {
                let mut labels = vec![open.popup_label.clone()];
                labels.extend(open.scene_label.clone());
                (labels, open.wire())
            }
            None => (Vec::new(), PreviewSession::Closed),
        }
    }

    /// The bar's window, what is known of it and the screen it is on.
    pub(super) fn bar_and_display(&self) -> Option<(String, Bar, DisplayInfoPayload)> {
        let inner = self.inner.lock().ok()?;
        let open = inner.open.as_ref()?;
        Some((open.popup_label.clone(), open.bar, open.display.clone()))
    }

    pub(super) fn with_bar<T>(&self, change: impl FnOnce(&mut Bar) -> T) -> Option<T> {
        let mut inner = self.inner.lock().ok()?;
        inner.open.as_mut().map(|open| change(&mut open.bar))
    }

    /// Whether the bar changed. It never shrinks while a scene plays.
    pub(super) fn set_bar_open(&self, wanted: bool) -> bool {
        self.inner.lock().is_ok_and(|mut inner| {
            inner.open.as_mut().is_some_and(|session| {
                let plays = session.scene_label.is_some();
                session.bar.set_open(wanted || plays)
            })
        })
    }

    /// The user's move of the bar in window `label`, counted; `None` for one of ours.
    pub(super) fn note_bar_moved(&self, label: &str, at: (i32, i32)) -> Option<u64> {
        let mut inner = self.inner.lock().ok()?;
        let open = inner.open.as_mut()?;
        (open.popup_label == label)
            .then(|| open.bar.moved_to(at))
            .flatten()
    }

    /// Whether one changed for the open session.
    pub(super) fn set_lights(&self, lights: PreviewLights) -> bool {
        self.inner.lock().is_ok_and(|mut inner| {
            inner.lights = lights;
            inner
                .open
                .as_mut()
                .is_some_and(|open| std::mem::replace(&mut open.lights, lights) != lights)
        })
    }

    pub(super) fn hue_opening(&self) -> bool {
        self.inner.lock().is_ok_and(|inner| inner.hue_openings > 0)
    }

    /// Hue is on its way until the answer is dropped.
    pub(super) fn open_hue(&self) -> HueOpening<'_> {
        self.count_hue_openings(1);
        HueOpening(self)
    }

    fn count_hue_openings(&self, by: i32) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.hue_openings = inner.hue_openings.saturating_add_signed(by);
    }

    /// Open, or on its way.
    pub(crate) fn is_on(&self) -> bool {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.open.is_some() || inner.opening
    }

    pub(crate) fn for_tray(&self) -> TrayPreview {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let picture = match inner.open.as_ref() {
            Some(open) if open.scene.is_some() => Picture::Plays,
            Some(_) if inner.has_scene() => Picture::Coming,
            _ => Picture::None,
        };
        TrayPreview {
            on: inner.open.is_some() || inner.opening,
            picture,
        }
    }

    /// Answers the session after it, and the scene that ends with it.
    fn hold(&self, held: bool) -> Result<(PreviewSession, Option<EndedScene>), String> {
        let mut inner = self.lock()?;
        inner.held = held;
        // A scene on its way is not to come up over LED Setup either.
        let ended = held
            .then(|| inner.end_scene())
            .filter(|ended| ended.window.is_some());
        let session = inner
            .open
            .as_ref()
            .map_or(PreviewSession::Closed, OpenSession::wire);
        Ok((session, ended))
    }

    pub(super) fn popup_label(&self) -> Option<String> {
        self.inner
            .lock()
            .ok()
            .and_then(|inner| inner.open.as_ref().map(|open| open.popup_label.clone()))
    }

    /// The displays changed: where the open session's twin goes, and what becomes of its scene.
    /// `None` with no session open.
    fn follow(
        &self,
        seen: &DisplaySnapshot,
        follow_bar: impl FnOnce(&mut Bar, &DisplayInfoPayload, bool),
    ) -> Option<Followed> {
        let mut inner = self.inner.lock().ok()?;
        let open = inner.open.as_mut()?;
        let connected = |id: &str| seen.displays.iter().find(|display| display.id == id);
        // Where the light comes from now; while it waits, the display the twin is on.
        let display = seen
            .capture
            .display_id
            .as_deref()
            .and_then(connected)
            .or_else(|| connected(&open.display.id))
            .cloned();
        let moved = display
            .as_ref()
            .is_none_or(|display| display.id != open.display.id);
        open.display_gone = display.is_none();
        if let Some(display) = &display {
            open.display.clone_from(display);
            follow_bar(&mut open.bar, display, moved);
        }
        let twin_label = open.twin_label.clone();
        let scene = open.scene_label.clone().map(|label| {
            if moved {
                SceneFollows::Ends(inner.end_scene())
            } else {
                SceneFollows::Stays(label)
            }
        });
        Some(Followed {
            twin_label,
            scene,
            display,
        })
    }

    pub(super) fn scene_target(&self) -> Result<Option<SceneTarget>, String> {
        let inner = self.lock()?;
        Ok(inner.open.as_ref().map(|open| SceneTarget {
            display_id: open.display.id.clone(),
            scene_label: open.scene_label.clone(),
            over_scene: inner.shown_labels(),
            session: open.wire(),
        }))
    }

    /// A press that starts a scene, by its number. `None` with no session open.
    pub(super) fn press_start(&self) -> Result<Option<u64>, String> {
        let mut inner = self.lock()?;
        let Some(open) = inner.open.as_mut() else {
            return Ok(None);
        };
        open.scene_starting = open.scene.is_none();
        inner.scene_presses += 1;
        inner.scene_start = inner.scene_presses;
        Ok(Some(inner.scene_presses))
    }

    pub(super) fn end_scene(&self) -> Result<EndedScene, String> {
        Ok(self.lock()?.end_scene())
    }

    /// The lights were chosen: whatever plays, or is on its way, is over. `None` with neither.
    pub(super) fn end_scene_for_choice(&self) -> Option<EndedScene> {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.has_scene().then(|| inner.end_scene())
    }

    /// A scene plays or is on its way.
    pub(crate) fn has_scene(&self) -> bool {
        self.inner.lock().is_ok_and(|inner| inner.has_scene())
    }

    /// A light test was asked for: a scene on its way is over. One that plays ends once the test is
    /// known to start (`supersede_scene`), and a refused one leaves it alone.
    pub(super) fn press_test(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.scene_presses += 1;
            inner.scene_end = inner.scene_presses;
        }
    }

    /// The lights of the scene of press `lit` went to something else, in that one's turn. `None` for
    /// a scene pressed since: it has the window by now, and asks for itself whether it is still to
    /// play.
    pub(super) fn supersede_scene(&self, lit: u64) -> Option<EndedScene> {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if inner.scene_start <= lit {
            return Some(inner.end_scene());
        }
        if let Some(open) = inner.open.as_mut() {
            open.scene = None;
            open.scene_starting = true;
        }
        None
    }

    /// The scene of press `press` does not play after all. `None` when another was pressed since,
    /// which has the window, the lights and Hue to see to.
    pub(super) fn abandon_scene(&self, press: u64) -> Option<EndedScene> {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        (inner.scene_start <= press).then(|| EndedScene {
            press,
            window: inner.let_scene_go(),
        })
    }

    pub(crate) fn is_last_press(&self, press: u64) -> bool {
        self.inner
            .lock()
            .is_ok_and(|inner| inner.scene_presses == press)
    }

    /// Something ended the scene of press `press`; another scene pressed since is no end.
    pub(super) fn scene_ended_since(&self, press: u64) -> bool {
        self.inner.lock().is_ok_and(|inner| inner.scene_end > press)
    }

    /// A scene is on the screen, its lights up or still on their way.
    pub(super) fn has_scene_window(&self) -> bool {
        self.inner.lock().is_ok_and(|inner| {
            inner
                .open
                .as_ref()
                .is_some_and(|open| open.scene_label.is_some())
        })
    }

    /// Records the scene window just built. `false` when the session ended
    /// during the build: the window is the caller's to destroy.
    pub(super) fn adopt_scene_window(&self, label: &str) -> Result<bool, String> {
        let mut inner = self.lock()?;
        let Some(open) = inner.open.as_mut() else {
            return Ok(false);
        };
        open.scene_label = Some(label.to_string());
        open.bar.set_open(true);
        Ok(true)
    }

    /// The next scene in the window of the one that plays, ahead of its own turn at the lights: they
    /// follow the screen already.
    pub(super) fn show_next_scene(&self, kind: SceneKind) -> bool {
        self.inner.lock().is_ok_and(|mut inner| {
            let playing = inner.open.as_mut().and_then(|open| open.scene.as_mut());
            playing.map(|scene| scene.kind = kind).is_some()
        })
    }

    /// `set_scene` for a start by press `press`: a scene pressed since shows already, and stays.
    pub(super) fn set_scene_of(
        &self,
        press: u64,
        kind: SceneKind,
        brightness: f32,
        black_borders: bool,
    ) -> Result<SceneSet, String> {
        let shown = {
            let inner = self.lock()?;
            let playing = inner.open.as_ref().and_then(|open| open.scene);
            playing.filter(|_| inner.scene_start > press)
        };
        let kind = shown.map_or(kind, |scene| scene.kind);
        self.set_scene(kind, brightness, black_borders)
    }

    /// The scene's lights are up; record it as playing — unless its window is
    /// gone, because the session ended or a mode change took the lights in
    /// between.
    pub(super) fn set_scene(
        &self,
        kind: SceneKind,
        brightness: f32,
        black_borders: bool,
    ) -> Result<SceneSet, String> {
        let mut inner = self.lock()?;
        let Some(open) = inner.open.as_mut() else {
            return Ok(SceneSet::Closed);
        };
        if open.scene_label.is_none() {
            return Ok(SceneSet::Superseded(open.wire()));
        }
        open.scene_starting = false;
        open.scene = Some(PlayingScene {
            kind,
            brightness,
            black_borders,
        });
        Ok(SceneSet::Playing(open.wire()))
    }

    pub(super) fn set_scene_brightness(
        &self,
        brightness: f32,
    ) -> Result<Option<PreviewSession>, String> {
        let mut inner = self.lock()?;
        let Some(scene) = inner.open.as_mut().and_then(|open| open.scene.as_mut()) else {
            return Ok(None);
        };
        scene.brightness = brightness;
        Ok(inner.open.as_ref().map(OpenSession::wire))
    }

    pub(super) fn set_scene_black_borders(
        &self,
        black_borders: bool,
    ) -> Result<Option<PreviewSession>, String> {
        let mut inner = self.lock()?;
        let Some(scene) = inner.open.as_mut().and_then(|open| open.scene.as_mut()) else {
            return Ok(None);
        };
        // A latency start that landed between the apply and this write runs uncropped.
        scene.black_borders = black_borders && scene.kind != SceneKind::Latency;
        Ok(inner.open.as_ref().map(OpenSession::wire))
    }

    /// The scene's window went away by itself. `None` for any other window.
    fn end_scene_in(&self, label: &str) -> Option<EndedScene> {
        let mut inner = self.inner.lock().ok()?;
        let open = inner.open.as_ref()?;
        (open.scene_label.as_deref() == Some(label)).then(|| inner.end_scene())
    }

    // Every write of the gate happens under the session lock, so a show, a
    // subscribe and a drop cannot interleave into a gate open with no channel
    // or shut with one.

    /// Registers the twin's channel and opens the feed gate, in the same
    /// critical section that checks the caller is the twin of the session, open
    /// or being opened: an ending session cannot slip between the check and the
    /// gate.
    pub(super) fn subscribe_twin(
        &self,
        label: &str,
        channel: tauri::ipc::Channel,
    ) -> Result<bool, String> {
        let inner = self.lock()?;
        let open = inner.open.as_ref().filter(|open| open.twin_label == label);
        let opening = inner.opening_twin.as_ref();
        if open.is_none() && opening.is_none_or(|twin| twin.label != label) {
            return Ok(false);
        }
        self.feed.subscribe(label.to_string(), channel);
        self.twin_open.set(true);
        Ok(true)
    }

    pub(super) fn drop_twin_subscriber(&self) {
        let _inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        self.twin_open.set(false);
        self.feed.clear();
    }

    /// Also answers whether an end arrived while it opened.
    fn commit(&self, open: OpenSession) -> Result<(PreviewSession, bool), String> {
        let wire = open.wire();
        let mut inner = self.lock()?;
        inner.open = Some(open);
        inner.opening = false;
        inner.opening_twin = None;
        Ok((wire, std::mem::take(&mut inner.close_requested)))
    }

    /// `true` when an open is in flight: the end is left to it.
    fn defer_end_to_open(&self) -> Result<bool, String> {
        let mut inner = self.lock()?;
        if inner.opening {
            inner.close_requested = true;
        }
        Ok(inner.opening)
    }

    /// Another app came to the front while the session is open. Answers the
    /// windows to bring over to its Space when this is what turns the app into
    /// an accessory.
    #[cfg(any(target_os = "macos", test))]
    fn note_front_app(&self, pid: i32) -> Option<Vec<String>> {
        let mut inner = self.inner.lock().ok()?;
        let open = inner.open.as_mut()?;
        open.return_to = Some(pid);
        if open.floating {
            return None;
        }
        open.floating = true;
        Some(inner.shown_labels())
    }

    fn take_idle(&self) -> Option<IdleWindows> {
        self.inner.lock().ok()?.idle.take()
    }

    pub(super) fn take_idle_scene(&self) -> Option<String> {
        self.inner.lock().ok()?.idle_scene.take()
    }

    pub(super) fn set_idle_scene(&self, label: String) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.idle_scene = Some(label);
        }
    }

    fn set_idle(&self, idle: IdleWindows) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.idle = Some(idle);
        }
    }

    fn take(&self) -> Result<Option<OpenSession>, String> {
        let mut inner = self.lock()?;
        let taken = inner.open.take();
        self.twin_open.set(false);
        self.feed.clear();
        Ok(taken)
    }

    /// `open_preview` needs real monitors, which `MockRuntime` does not have;
    /// this records a session the way it does.
    #[cfg(test)]
    pub(crate) fn open_for_test(&self, display_id: &str, twin_label: &str, popup_label: &str) {
        let _ = self.commit(OpenSession {
            display: test_display(display_id),
            bar: Bar::for_test(),
            display_gone: false,
            twin_label: twin_label.into(),
            popup_label: popup_label.into(),
            return_to: None,
            floating: false,
            scene_label: None,
            scene: None,
            scene_starting: false,
            lights: PreviewLights::default(),
        });
    }

    /// A scene as `start_preview_scene` records it, without its window and lights.
    #[cfg(test)]
    pub(crate) fn play_scene_for_test(
        &self,
        kind: SceneKind,
        brightness: f32,
        black_borders: bool,
    ) {
        if let Ok(mut inner) = self.lock() {
            if let Some(open) = inner.open.as_mut() {
                open.scene_label.get_or_insert_with(|| {
                    format!("{}test", super::windows::LED_PREVIEW_SCENE_LABEL_PREFIX)
                });
            }
        }
        let _ = self.set_scene(kind, brightness, black_borders);
    }

    #[cfg(test)]
    pub(crate) fn scene_window_for_test(&self) -> Option<String> {
        let inner = self.lock().ok()?;
        inner.open.as_ref()?.scene_label.clone()
    }

    /// The next scene's window is not built until this is let go.
    #[cfg(test)]
    pub(crate) async fn hold_scene_build_for_test(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.scene_build.lock().await
    }

    /// What `subscribe_twin_frames` does, without the window it needs.
    #[cfg(test)]
    pub(crate) fn subscribe_for_test(&self, label: &str, channel: tauri::ipc::Channel) {
        self.feed.subscribe(label.into(), channel);
        self.twin_open.set(true);
    }

    #[cfg(test)]
    pub(crate) fn twin_layout_for_test(&self) -> Option<super::feed::TwinLayout> {
        self.feed.current_layout()
    }

    #[cfg(test)]
    pub(crate) fn close_for_test(&self) {
        let _ = self.take();
    }
}

#[cfg(test)]
fn test_display(id: &str) -> DisplayInfoPayload {
    DisplayInfoPayload {
        id: id.into(),
        label: String::new(),
        built_in: false,
        width: 1920,
        height: 1080,
        x: 0,
        y: 0,
        scale_factor: 1.0,
        is_primary: true,
    }
}

/// Clears `opening` on every way out of `open_preview`, early returns included.
struct OpeningGuard<'a>(&'a PreviewSessionState);

impl Drop for OpeningGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut inner) = self.0.inner.lock() {
            inner.opening = false;
            inner.close_requested = false;
            // Still there, the open failed.
            if inner.opening_twin.take().is_some() {
                self.0.twin_open.set(false);
                self.0.feed.clear();
            }
        }
    }
}

pub(super) fn answer(session: PreviewSession, code: &str, message: &str) -> PreviewSessionResult {
    PreviewSessionResult {
        session,
        status: CommandStatus::ok(code, message),
    }
}

pub(super) fn refusal(
    session: PreviewSession,
    code: &str,
    message: &str,
    details: Option<String>,
) -> PreviewSessionResult {
    PreviewSessionResult {
        session,
        status: CommandStatus::new(code, message, details),
    }
}

pub(super) fn not_open() -> PreviewSessionResult {
    answer(
        PreviewSession::Closed,
        PREVIEW_NOT_OPEN,
        "No preview is open.",
    )
}

fn failure(code: &str, message: &str, details: String) -> PreviewSessionResult {
    refusal(PreviewSession::Closed, code, message, Some(details))
}

/// Before the app turns back into a Dock app: as the active app, that turn
/// would pull the user to the main window's Space. A user in the main window is
/// there already, and stays.
fn hand_back<R: Runtime>(app: &AppHandle<R>, return_to: Option<i32>) {
    #[cfg(target_os = "macos")]
    {
        let in_main = app
            .get_webview_window(crate::MAIN_WINDOW_LABEL)
            .is_some_and(|main| main.is_focused().unwrap_or(false));
        if let Some(pid) = return_to.filter(|_| !in_main) {
            crate::macos_window::activate_app(pid);
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, return_to);
}

/// To the bar, the scene window and the main window, whose switch and card say
/// what is on; the tray follows. The twin learns its layout on its own
/// event. Sent from the main thread with the session as it is then, not as the caller saw it: two
/// changes on two threads can ask in either order, and the last event a window
/// gets must be the current state.
pub(super) fn emit_session<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    let posted = app.run_on_main_thread(move || {
        let Some(state) = handle.try_state::<PreviewSessionState>() else {
            return;
        };
        let (mut labels, session) = state.listeners_and_session();
        labels.push(crate::MAIN_WINDOW_LABEL.to_string());
        crate::tray::follow_preview(&handle, state.for_tray());
        for label in labels {
            if let Err(error) = handle.emit_to(
                EventTarget::webview_window(label.as_str()),
                PREVIEW_SESSION_EVENT,
                &session,
            ) {
                log::warn!("[preview] session not sent to {label}: {error}");
            }
        }
    });
    if let Err(error) = posted {
        log::warn!("[preview] session event not posted: {error}");
    }
}

/// Only for a switch pressed from the keyboard: the bar takes no focus by itself.
fn focus_popup<R: Runtime>(app: &AppHandle<R>, label: &str) {
    if let Some(popup) = app.get_webview_window(label) {
        if let Err(error) = popup.set_focus() {
            log::warn!("[preview] the popup did not take the focus: {error}");
        }
    }
}

/// The kept pair back for this session, on `display`. Either one gone or
/// failing to come back, both are destroyed and a new pair is built.
fn reuse_idle<R: Runtime>(
    app: &AppHandle<R>,
    idle: &IdleWindows,
    display: &DisplayInfoPayload,
    bar: &Bar,
) -> bool {
    let twin = app.get_webview_window(&idle.twin_label);
    let popup = app.get_webview_window(&idle.popup_label);
    let reused = match (&twin, &popup) {
        (Some(twin), Some(popup)) => reuse_on_display(twin, display)
            .and_then(|()| reuse_popup(popup, display, bar))
            .map_err(|reason| log::warn!("[preview] kept windows not reused: {reason}"))
            .is_ok(),
        _ => false,
    };
    if !reused {
        let mut failures = Vec::new();
        destroy(app, &idle.twin_label, &mut failures);
        destroy(app, &idle.popup_label, &mut failures);
    }
    reused
}

/// `true` once the window is off screen.
fn hide<R: Runtime>(app: &AppHandle<R>, label: &str) -> bool {
    app.get_webview_window(label)
        .is_some_and(|window| hide_page_over_others(&window).is_ok())
}

fn destroy<R: Runtime>(app: &AppHandle<R>, label: &str, failures: &mut Vec<String>) {
    if let Some(window) = app.get_webview_window(label) {
        if let Err(error) = window.destroy() {
            failures.push(format!("{label}: {error}"));
        }
    }
}

/// Every preview window there is but the pair kept for the next session: one
/// stranded by an earlier failed destroy or open goes too. A surviving twin is
/// click-through and undecorated, so nothing on screen could dismiss it.
fn destroy_preview_windows<R: Runtime>(
    app: &AppHandle<R>,
    kept: Option<&IdleWindows>,
    idle_scene: Option<&String>,
) -> (usize, Vec<String>) {
    let labels: Vec<String> = app
        .webview_windows()
        .into_keys()
        .filter(|label| is_preview_window(label) && !kept.is_some_and(|kept| kept.holds(label)))
        .filter(|label| !idle_scene.is_some_and(|scene| scene == label))
        .collect();
    let mut failures = Vec::new();
    for label in &labels {
        destroy(app, label, &mut failures);
    }
    (labels.len(), failures)
}

/// For an open that failed after `session_opening`: the capture and the
/// activation policy go back to how the open found them.
fn undo_open<R: Runtime>(app: &AppHandle<R>, return_to: Option<i32>) {
    exclusion::session_ended(app);
    hand_back(app, return_to);
    float_over_full_screen(app, false);
}

/// Open the session: the twin and the bar over the captured display. The
/// program in front keeps the focus.
///
/// Async only to hand the open to the main thread as one step (`main_thread`):
/// a twin built from a sync command never finishes on Windows.
#[tauri::command]
pub async fn open_preview<R: Runtime>(
    app: AppHandle<R>,
    payload: Option<OpenPreviewPayload>,
) -> Result<PreviewSessionResult, String> {
    let focus = payload.unwrap_or_default().focus_bar;
    let display = light_display_off_main(&app).await;
    let lights = super::lights::read_awaited(&app).await;
    let shown_on = display.as_ref().ok().and_then(Option::as_ref);
    let settings = BarSettings::read_awaited(&app, shown_on).await;
    match on_main(&app, move |app| {
        open_preview_now(
            app.clone(),
            app.state::<PreviewSessionState>(),
            display,
            settings,
            lights,
            focus,
        )
    })
    .await
    {
        Ok(opened) => {
            emit_session(&app);
            let handle = app.clone();
            tauri::async_runtime::spawn_blocking(move || bar::catch_up_with_zoom(&handle));
            opened
        }
        Err(reason) => Ok(failure(
            PREVIEW_OPEN_FAILED,
            "The main thread did not run the open.",
            reason,
        )),
    }
}

/// `display` and `settings` are read before: the one can write the settings, the other waits for a
/// write, and the main thread must do neither.
fn open_preview_now<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PreviewSessionState>,
    display: Result<Option<DisplayInfoPayload>, String>,
    settings: BarSettings,
    lights: PreviewLights,
    focus: bool,
) -> Result<PreviewSessionResult, String> {
    {
        let mut inner = state.lock()?;
        if let Some(open) = inner.open.as_ref() {
            let (label, session) = (open.popup_label.clone(), open.wire());
            drop(inner);
            if focus {
                focus_popup(&app, &label);
            }
            return Ok(answer(
                session,
                PREVIEW_ALREADY_OPEN,
                "The preview is already open.",
            ));
        }
        if inner.opening {
            return Ok(answer(
                PreviewSession::Closed,
                PREVIEW_ALREADY_OPEN,
                "The preview is opening.",
            ));
        }
        inner.opening = true;
    }
    let _opening = OpeningGuard(state.inner());

    let display = match display {
        Ok(display) => display,
        Err(reason) => {
            return Ok(failure(
                PREVIEW_OPEN_FAILED,
                "Could not read the displays.",
                reason,
            ))
        }
    };
    let Some(display) = display else {
        return Ok(failure(
            PREVIEW_DISPLAY_NOT_FOUND,
            "No display to show the preview on.",
            "no display was enumerated".to_string(),
        ));
    };

    // Before any preview window exists, so none is ever in a frame.
    exclusion::session_opening(&app);
    let return_to = app_in_front();
    // Opened over another program, the bar comes small.
    let bar = Bar::on(settings, &display, bar::main_in_front(&app));
    // Opened over another app the app is not active, so the switch moves no
    // one; opened from inside, it waits for `on_other_app_activated`.
    let floating = return_to.is_some();
    if floating {
        float_over_full_screen(&app, true);
    }
    let reused = state
        .take_idle()
        .inspect(|idle| state.expect_twin(&idle.twin_label, &display.id))
        .filter(|idle| reuse_idle(&app, idle, &display, &bar));
    let (twin_label, popup_label) = match reused {
        Some(idle) => (idle.twin_label, idle.popup_label),
        None => {
            let twin_label = next_twin_label();
            state.expect_twin(&twin_label, &display.id);
            if let Err(reason) = build_twin(&app, &twin_label, &display) {
                undo_open(&app, return_to);
                return Ok(failure(
                    PREVIEW_OPEN_FAILED,
                    "Could not open the LED twin.",
                    reason,
                ));
            }
            let popup_label = next_popup_label();
            if let Err(reason) = build_popup(&app, &popup_label, &display, &bar) {
                let mut failures = Vec::new();
                destroy(&app, &twin_label, &mut failures);
                undo_open(&app, return_to);
                failures.insert(0, reason);
                return Ok(failure(
                    PREVIEW_OPEN_FAILED,
                    "Could not open the preview controls.",
                    failures.join("; "),
                ));
            }
            (twin_label, popup_label)
        }
    };

    land_open(
        &app,
        &state,
        OpenSession {
            display,
            bar,
            display_gone: false,
            twin_label,
            popup_label,
            return_to,
            floating,
            scene_label: None,
            scene: None,
            scene_starting: false,
            lights,
        },
        focus,
    )
}

fn land_open<R: Runtime>(
    app: &AppHandle<R>,
    state: &PreviewSessionState,
    open: OpenSession,
    focus: bool,
) -> Result<PreviewSessionResult, String> {
    let (twin_label, popup_label) = (open.twin_label.clone(), open.popup_label.clone());
    let return_to = open.return_to;
    match state.commit(open) {
        Ok((_, true)) => end_session(app),
        Ok((session, false)) => {
            exclusion::session_opened(app);
            bar::put_in_place(app);
            if focus {
                focus_popup(app, &popup_label);
            }
            Ok(answer(session, PREVIEW_OPENED, "Preview opened."))
        }
        Err(error) => {
            let mut failures = Vec::new();
            destroy(app, &twin_label, &mut failures);
            destroy(app, &popup_label, &mut failures);
            undo_open(app, return_to);
            Err(error)
        }
    }
}

/// The displays changed: the twin goes to the one the light comes from, or off the screen where there
/// is none, and a scene ends with its display.
pub(crate) fn follow_displays<R: Runtime>(app: &AppHandle<R>, seen: &DisplaySnapshot) {
    // Ahead of the session's lock, which the main thread takes to tell the session.
    let saved = shell_state::persisted(app);
    let Some(followed) = app.try_state::<PreviewSessionState>().and_then(|state| {
        state.follow(seen, |bar, display, moved| {
            bar.follow(saved.as_ref(), display, moved);
        })
    }) else {
        return;
    };
    let mut placed = vec![followed.twin_label];
    match followed.scene {
        Some(SceneFollows::Stays(label)) => placed.push(label),
        Some(SceneFollows::Ends(ended)) => super::scene::scene_ended(app, ended),
        None => {}
    }
    if let Some(display) = followed.display {
        let handle = app.clone();
        let posted = app.run_on_main_thread(move || {
            for label in placed {
                let Some(window) = handle.get_webview_window(&label) else {
                    continue;
                };
                if let Err(error) = place_on_display(&window, &display) {
                    log::warn!("[preview] {label} did not follow its display: {error}");
                }
            }
            bar::put_in_place(&handle);
        });
        if let Err(error) = posted {
            log::warn!("[preview] the twin cannot follow its display: {error}");
        }
    }
    exclusion::sync_visibility(app);
    emit_session(app);
}

/// End the session from wherever it is. Safe to call again: a second call
/// finds nothing open, and still clears any preview window left behind.
pub fn end_session<R: Runtime>(app: &AppHandle<R>) -> Result<PreviewSessionResult, String> {
    if let Some(state) = app.try_state::<PreviewSessionState>() {
        if state.defer_end_to_open()? {
            return Ok(answer(
                PreviewSession::Closed,
                PREVIEW_CLOSED,
                "The preview closes as its open finishes.",
            ));
        }
    }
    let open = match app.try_state::<PreviewSessionState>() {
        Some(state) => state.take()?,
        None => None,
    };
    // Queued behind any mode change in flight, never restored inline: a
    // transition from here would block the thread a window close runs on.
    if open
        .as_ref()
        .is_some_and(|open| open.scene.is_some() || open.scene_label.is_some())
    {
        super::scene::stop_scene_lights_later(app);
    }
    // The session's twin and bar are hidden for the next one; a pair that
    // cannot be hidden whole is destroyed with the strays.
    let state = app.try_state::<PreviewSessionState>();
    let previously_idle = state.as_ref().and_then(|state| state.take_idle());
    let kept = open
        .as_ref()
        .map(|open| IdleWindows {
            twin_label: open.twin_label.clone(),
            popup_label: open.popup_label.clone(),
        })
        .or(previously_idle)
        .filter(|kept| hide(app, &kept.twin_label) && hide(app, &kept.popup_label));
    let idle_scene = state.as_ref().and_then(|state| {
        let label = open
            .as_ref()
            .and_then(|open| open.scene_label.clone())
            .or_else(|| state.take_idle_scene())?;
        hide(app, &label).then_some(label)
    });
    let (swept, failures) = destroy_preview_windows(app, kept.as_ref(), idle_scene.as_ref());
    if let (Some(state), Some(label)) = (state.as_ref(), idle_scene) {
        state.set_idle_scene(label);
    }
    if let (Some(state), Some(kept)) = (state.as_ref(), kept) {
        state.set_idle(kept);
    }
    let return_to = open.as_ref().and_then(|open| open.return_to);
    hand_back(app, return_to);
    if open.is_some() || swept > 0 {
        float_over_full_screen(app, false);
    }
    // A window that outlived its destroy stays out of the capture.
    if failures.is_empty() {
        exclusion::session_ended(app);
    }
    emit_session(app);

    if !failures.is_empty() {
        let details = failures.join("; ");
        log::error!("[preview] a window outlived the session: {details}");
        return Ok(failure(
            PREVIEW_CLOSE_FAILED,
            "A preview window could not be closed.",
            details,
        ));
    }
    if open.is_none() && swept == 0 {
        return Ok(not_open());
    }
    Ok(answer(
        PreviewSession::Closed,
        PREVIEW_CLOSED,
        "Preview closed.",
    ))
}

#[tauri::command]
pub fn close_preview<R: Runtime>(app: AppHandle<R>) -> Result<PreviewSessionResult, String> {
    end_session(&app)
}

/// What the bar reads on mount; `preview://session` brings it each change after.
#[tauri::command]
pub fn get_preview_session(
    state: State<'_, PreviewSessionState>,
) -> Result<PreviewSession, String> {
    Ok(state
        .lock()?
        .open
        .as_ref()
        .map_or(PreviewSession::Closed, OpenSession::wire))
}

/// LED Setup draws LEDs of its own, so while it is open the session's windows are
/// off the screen, and a scene ends. The session stays on: they come back with it.
#[tauri::command]
pub fn hold_preview<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PreviewSessionState>,
    payload: HoldPreviewPayload,
) -> Result<PreviewSessionResult, String> {
    let (session, ended) = state.hold(payload.held)?;
    hold_while(&app, Hold::LedSetup, payload.held);
    if let Some(ended) = ended {
        super::scene::scene_ended(&app, ended);
    }
    exclusion::sync_visibility(&app);
    if matches!(session, PreviewSession::Closed) {
        return Ok(not_open());
    }
    Ok(answer(
        session,
        PREVIEW_HOLD_UPDATED,
        "The preview steps aside for LED Setup, or is back.",
    ))
}

/// The tray's item, in Rust from end to end: it has to work with no page to answer.
/// Off ends a playing scene with the session.
pub(crate) fn show_from_tray<R: Runtime>(app: &AppHandle<R>, on: bool) {
    let is_on = app
        .try_state::<PreviewSessionState>()
        .is_some_and(|state| state.is_on());
    if is_on == on {
        return;
    }
    if !on {
        if let Err(error) = end_session(app) {
            log::warn!("[tray] turning the preview off failed: {error}");
        }
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let refused = match open_preview(app.clone(), None).await {
            Ok(result) if result.status.details.is_none() => return,
            Ok(result) => result,
            Err(reason) => failure(PREVIEW_OPEN_FAILED, "The preview could not open.", reason),
        };
        log::warn!(
            "[tray] the preview did not open: {} {:?}",
            refused.status.code,
            refused.status.details
        );
        let told = app.emit_to(
            EventTarget::webview_window(crate::MAIN_WINDOW_LABEL),
            PREVIEW_OPEN_FAILED_EVENT,
            &refused,
        );
        if let Err(error) = told {
            log::warn!("[tray] the window was not told: {error}");
        }
    });
}

/// The user went to another app during the session — clicked it, or moved to
/// its Space. It becomes the app that gets focus back on close, and a session
/// opened from inside the app turns into an accessory now, while it is not
/// active, so its windows can follow onto a full-screen Space.
#[cfg(target_os = "macos")]
pub(super) fn on_other_app_activated<R: Runtime>(app: &AppHandle<R>, pid: i32) {
    let Some(raise) = app
        .try_state::<PreviewSessionState>()
        .and_then(|state| state.note_front_app(pid))
    else {
        return;
    };
    float_over_full_screen(app, true);
    // Queued behind the policy change, which the event loop applies in order;
    // windows already up are not moved onto a full-screen Space by it alone.
    let handle = app.clone();
    let posted = app.run_on_main_thread(move || {
        for label in raise {
            if let Some(window) = handle.get_webview_window(&label) {
                crate::macos_window::order_front_regardless(&window);
            }
        }
    });
    if let Err(error) = posted {
        log::warn!("[preview] preview windows not raised after the app went accessory: {error}");
    }
}

/// A bar or twin that goes away on its own — the bar's close, a display
/// unplugged under the twin — ends the session it belonged to, so the other
/// window is not stranded. Matched by label, which no second window gets, so a
/// destroyed window from an earlier session dying late cannot end the current
/// one. Skipped while quitting.
pub fn on_session_window_destroyed<R: Runtime>(app: &AppHandle<R>, label: &str) {
    if crate::shutdown::in_progress() {
        return;
    }
    let Some(state) = app.try_state::<PreviewSessionState>() else {
        return;
    };
    // The scene going away alone — its display unplugged — ends the scene, not
    // the session.
    if let Some(ended) = state.end_scene_in(label) {
        super::scene::scene_ended(app, ended);
        return;
    }
    let belongs = state
        .inner
        .lock()
        .ok()
        .and_then(|inner| {
            inner
                .open
                .as_ref()
                .map(|open| label == open.popup_label || label == open.twin_label)
        })
        .unwrap_or(false);
    if belongs {
        if let Err(error) = end_session(app) {
            log::warn!("[preview] ending the session after {label} closed failed: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::displays::{CaptureDisplayState, CaptureDisplayStatus};

    /// The worker builds twin frames only while a twin has subscribed, and an
    /// ending session takes the subscription with it.
    #[test]
    fn the_gate_opens_on_subscribe_and_closes_with_the_session() {
        let state = PreviewSessionState::default();
        let gate = state.twin_open();
        state.open_for_test("a", "led-twin-overlay-7", "led-control-popup-7");
        assert!(!gate.is_open(), "a window alone feeds nothing");
        state.feed.subscribe(
            "led-twin-overlay-7".into(),
            tauri::ipc::Channel::new(|_| Ok(())),
        );
        gate.set(true);
        state.close_for_test();
        assert!(!gate.is_open());
        assert!(state.windows_off_screen().is_none());
    }

    /// A page that loads fast asks while the bar is still being built, and never again.
    #[test]
    fn a_twin_that_asks_before_the_open_is_done_is_fed() {
        let state = PreviewSessionState::default();
        let ask = |label| state.subscribe_twin(label, tauri::ipc::Channel::new(|_| Ok(())));
        state.expect_twin("led-twin-overlay-1", "a");
        assert!(!ask("led-twin-overlay-9").unwrap(), "a stranger");
        assert!(ask("led-twin-overlay-1").unwrap());
        assert_eq!(
            state.display_id().as_deref(),
            Some("a"),
            "its layout needs one"
        );

        state.open_for_test("a", "led-twin-overlay-1", "led-control-popup-1");
        drop(OpeningGuard(&state));
        assert!(state.twin_open().is_open());
        assert!(state.feed.has_subscriber());
    }

    #[test]
    fn a_failed_open_feeds_nobody() {
        let state = PreviewSessionState::default();
        state.expect_twin("led-twin-overlay-1", "a");
        let channel = tauri::ipc::Channel::new(|_| Ok(()));
        assert!(state.subscribe_twin("led-twin-overlay-1", channel).unwrap());
        drop(OpeningGuard(&state));
        assert!(!state.twin_open().is_open());
        assert!(!state.feed.has_subscriber());
        assert_eq!(state.display_id(), None);
    }

    #[test]
    fn a_second_end_finds_nothing_open() {
        let app = tauri::test::mock_app();
        app.manage(PreviewSessionState::default());
        app.state::<PreviewSessionState>().open_for_test(
            "a",
            "led-twin-overlay-1",
            "led-control-popup-1",
        );
        let first = end_session(app.handle()).unwrap();
        assert_eq!(first.status.code, PREVIEW_CLOSED);
        let second = end_session(app.handle()).unwrap();
        assert_eq!(second.status.code, PREVIEW_NOT_OPEN);
    }

    /// A twin left by an earlier failure is not the session's, and nothing on
    /// screen can dismiss it; the next ending clears it all the same.
    #[test]
    fn ending_clears_a_preview_window_no_session_owns() {
        let app = tauri::test::mock_app();
        app.manage(PreviewSessionState::default());
        tauri::WebviewWindowBuilder::new(&app, "led-twin-overlay-99", Default::default())
            .build()
            .expect("stray twin");
        tauri::WebviewWindowBuilder::new(&app, crate::MAIN_WINDOW_LABEL, Default::default())
            .build()
            .expect("main");

        let ended = end_session(app.handle()).unwrap();

        // CLOSED, not NOT_OPEN: with no session the sweep is what found it.
        // MockRuntime defers the registry removal, so the window is not
        // looked up afterwards.
        assert_eq!(ended.status.code, PREVIEW_CLOSED);
        assert!(app.get_webview_window(crate::MAIN_WINDOW_LABEL).is_some());
    }

    /// Closing keeps the session's twin and bar for the next one instead of
    /// destroying them — a destroyed webview window is never freed — while a
    /// stray from an earlier failure still goes.
    #[test]
    fn ending_keeps_the_sessions_pair_for_the_next_one() {
        let app = tauri::test::mock_app();
        app.manage(PreviewSessionState::default());
        for label in ["led-twin-overlay-4", "led-control-popup-4"] {
            tauri::WebviewWindowBuilder::new(&app, label, Default::default())
                .build()
                .expect("a session window");
        }
        let state = app.state::<PreviewSessionState>();
        state.open_for_test("a", "led-twin-overlay-4", "led-control-popup-4");

        let ended = end_session(app.handle()).unwrap();

        assert_eq!(ended.status.code, PREVIEW_CLOSED);
        assert!(app.get_webview_window("led-twin-overlay-4").is_some());
        assert!(app.get_webview_window("led-control-popup-4").is_some());
        let idle = state.take_idle().expect("the pair is kept");
        assert_eq!(
            (idle.twin_label.as_str(), idle.popup_label.as_str()),
            ("led-twin-overlay-4", "led-control-popup-4")
        );
    }

    /// A mode change that takes the lights mid-start takes the scene's window
    /// too; the start that then records the scene must not claim it plays.
    #[test]
    fn a_scene_whose_window_went_is_not_recorded_as_playing() {
        let state = PreviewSessionState::default();
        assert!(matches!(
            state.set_scene(SceneKind::Spiral, 1.0, false),
            Ok(SceneSet::Closed)
        ));
        state.open_for_test("a", "led-twin-overlay-5", "led-control-popup-5");
        assert!(state.adopt_scene_window("led-preview-scene-5").unwrap());
        assert!(matches!(
            state.set_scene(SceneKind::Spiral, 1.0, false),
            Ok(SceneSet::Playing(PreviewSession::Scene { .. }))
        ));

        state.end_scene().unwrap();
        let superseded = state.set_scene(SceneKind::Sunset, 1.0, false);

        assert!(matches!(
            superseded,
            Ok(SceneSet::Superseded(PreviewSession::Live { .. }))
        ));
    }

    /// The Windows build pump can deliver a second open mid-build; it must not
    /// build a second twin that the first open's commit would orphan.
    #[test]
    fn an_open_arriving_mid_open_builds_nothing() {
        let app = tauri::test::mock_app();
        app.manage(PreviewSessionState::default());
        let state = app.state::<PreviewSessionState>();
        state.lock().unwrap().opening = true;

        let second = open_preview_now(
            app.handle().clone(),
            state,
            Ok(None),
            BarSettings::default(),
            PreviewLights::default(),
            false,
        )
        .unwrap();

        assert_eq!(second.status.code, PREVIEW_ALREADY_OPEN);
        assert!(app
            .webview_windows()
            .keys()
            .all(|label| !is_preview_window(label)));
    }

    /// No display list and no settings are there to ask: the step on the main thread needs neither.
    #[test]
    fn an_open_goes_by_the_display_it_is_handed() {
        let app = tauri::test::mock_app();
        app.manage(PreviewSessionState::default());
        let open = |display| {
            let state = app.state::<PreviewSessionState>();
            let opened = open_preview_now(
                app.handle().clone(),
                state,
                display,
                BarSettings::default(),
                PreviewLights::default(),
                false,
            )
            .unwrap();
            opened.status.code
        };
        assert_eq!(open(Ok(None)), PREVIEW_DISPLAY_NOT_FOUND);
        assert_eq!(open(Err("busy".into())), PREVIEW_OPEN_FAILED);
    }

    /// The Windows build pump can run the tray's Close LEDs on Screen mid-build; a
    /// sweep there would destroy the twin the open is about to record.
    #[test]
    fn an_end_arriving_mid_open_is_left_to_the_open() {
        let app = tauri::test::mock_app();
        app.manage(PreviewSessionState::default());
        for label in ["led-twin-overlay-8", "led-control-popup-8"] {
            tauri::WebviewWindowBuilder::new(&app, label, Default::default())
                .build()
                .expect("the open's window");
        }
        let state = app.state::<PreviewSessionState>();
        state.lock().unwrap().opening = true;

        let ended = end_session(app.handle()).unwrap();

        assert_eq!(ended.status.code, PREVIEW_CLOSED);
        assert!(state.lock().unwrap().close_requested, "nothing swept yet");

        let landed = land_open(
            app.handle(),
            &state,
            OpenSession {
                display: test_display("a"),
                bar: Bar::for_test(),
                display_gone: false,
                twin_label: "led-twin-overlay-8".into(),
                popup_label: "led-control-popup-8".into(),
                return_to: None,
                floating: false,
                scene_label: None,
                scene: None,
                scene_starting: false,
                lights: PreviewLights::default(),
            },
            false,
        )
        .unwrap();

        assert_eq!(landed.status.code, PREVIEW_CLOSED);
        assert!(state.lock().unwrap().open.is_none());
        assert!(!state.lock().unwrap().close_requested);
        let idle = state.take_idle().expect("the landed pair is kept");
        assert_eq!(idle.twin_label, "led-twin-overlay-8");
    }

    /// The displays named, with the light coming from `light`.
    fn seen(displays: &[(&str, u32)], light: Option<&str>) -> DisplaySnapshot {
        DisplaySnapshot {
            revision: 1,
            displays: displays
                .iter()
                .map(|&(id, width)| DisplayInfoPayload {
                    id: id.into(),
                    label: String::new(),
                    built_in: false,
                    width,
                    height: 1080,
                    x: 0,
                    y: 0,
                    scale_factor: 1.0,
                    is_primary: false,
                })
                .collect(),
            capture: CaptureDisplayStatus {
                state: CaptureDisplayState::Chosen,
                display_id: light.map(str::to_string),
                name: None,
                width: None,
                height: None,
            },
            save_failed: false,
        }
    }

    #[test]
    fn the_twin_follows_the_light_and_leaves_with_its_display() {
        let state = PreviewSessionState::default();
        let both = [("tv", 3840), ("desk", 1920)];
        assert!(
            state
                .follow(&seen(&both, Some("tv")), |_, _, _| {})
                .is_none(),
            "closed"
        );
        state.open_for_test("tv", "led-twin-overlay-3", "led-control-popup-3");
        let hidden = || state.windows_off_screen().expect("open").off;
        let goes_to = |seen: DisplaySnapshot| {
            let followed = state
                .follow(&seen, |_, _, _| {})
                .expect("a session is open");
            followed.display.map(|display| (display.id, display.width))
        };

        // Another resolution.
        let smaller = seen(&[("tv", 1280), ("desk", 1920)], Some("tv"));
        assert_eq!(goes_to(smaller), Some(("tv".into(), 1280)));
        // Gone, and waited for: over no other screen meanwhile.
        assert_eq!(goes_to(seen(&[("desk", 1920)], None)), None);
        assert!(hidden());
        // Back.
        assert_eq!(goes_to(seen(&both, Some("tv"))), Some(("tv".into(), 3840)));
        assert!(!hidden());
        // The main display stands in for it.
        let stands_in = seen(&[("desk", 1920)], Some("desk"));
        assert_eq!(goes_to(stands_in), Some(("desk".into(), 1920)));
        assert_eq!(state.display_id().as_deref(), Some("desk"));
        assert!(!hidden());
    }

    #[test]
    fn a_scene_ends_when_the_light_leaves_its_display() {
        let state = PreviewSessionState::default();
        state.open_for_test("tv", "led-twin-overlay-3", "led-control-popup-3");
        state.play_scene_for_test(SceneKind::Spiral, 1.0, false);
        let scene = |light| {
            let displays = [("tv", 3840), ("desk", 1920)];
            state
                .follow(&seen(&displays, light), |_, _, _| {})
                .and_then(|f| f.scene)
        };
        assert!(matches!(scene(Some("tv")), Some(SceneFollows::Stays(_))));
        assert!(matches!(scene(None), Some(SceneFollows::Stays(_))));
        assert!(matches!(scene(Some("desk")), Some(SceneFollows::Ends(_))));
    }

    /// Never while a scene plays: its way out would shrink with it.
    #[test]
    fn the_bar_shrinks_only_with_no_scene_playing() {
        let state = PreviewSessionState::default();
        assert!(!state.set_bar_open(false), "closed");
        state.open_for_test("a", "led-twin-overlay-3", "led-control-popup-3");
        assert!(state.set_bar_open(false));
        assert!(!state.set_bar_open(false), "small already");
        assert!(state.adopt_scene_window("led-preview-scene-3").unwrap());
        assert_eq!(state.with_bar(|bar| bar.open), Some(true));
        assert!(!state.set_bar_open(false));
        state.end_scene().unwrap();
        assert!(state.set_bar_open(false));
    }

    #[test]
    fn only_the_sessions_own_bar_is_dragged() {
        let state = PreviewSessionState::default();
        state.open_for_test("a", "led-twin-overlay-3", "led-control-popup-3");
        assert_eq!(state.note_bar_moved("led-control-popup-2", (5, 5)), None);
        assert_eq!(state.note_bar_moved("led-twin-overlay-3", (5, 5)), None);
        assert_eq!(state.note_bar_moved("led-control-popup-3", (5, 5)), Some(1));
    }

    /// Two presses in a row: the first one's end does not say so for the second.
    #[test]
    fn hue_is_on_its_way_until_the_last_scene_that_asked_is_answered() {
        let state = PreviewSessionState::default();
        let first = state.open_hue();
        let second = state.open_hue();
        drop(first);
        assert!(state.hue_opening());
        drop(second);
        assert!(!state.hue_opening());
    }

    /// A stop, another scene or LED Setup while a scene is still on its way.
    #[test]
    fn the_last_press_wins_over_a_start_on_its_way() {
        let state = PreviewSessionState::default();
        assert_eq!(state.press_start(), Ok(None), "closed");
        state.open_for_test("a", "led-twin-overlay-3", "led-control-popup-3");
        let press = || state.press_start().unwrap().expect("open");
        let first = press();
        assert!(state.is_last_press(first));
        let second = press();
        assert!(!state.is_last_press(first));
        assert!(!state.scene_ended_since(first), "another scene is no end");
        state.hold(false).unwrap();
        assert!(state.is_last_press(second));
        state.hold(true).unwrap();
        assert!(!state.is_last_press(second));
        assert!(state.scene_ended_since(second));
    }

    /// Every one of these comes late, with the next scene in the window already.
    #[test]
    fn what_ends_late_leaves_the_scene_pressed_since() {
        let state = PreviewSessionState::default();
        state.open_for_test("a", "led-twin-overlay-3", "led-control-popup-3");
        let press = || state.press_start().unwrap().expect("open");
        let first = press();
        assert!(state.adopt_scene_window("led-preview-scene-3").unwrap());
        state.set_scene(SceneKind::Spiral, 1.0, false).unwrap();
        let second = press();
        assert!(state.show_next_scene(SceneKind::Sunset));
        let late = state.set_scene_of(first, SceneKind::Spiral, 0.5, false);
        assert!(matches!(
            late,
            Ok(SceneSet::Playing(PreviewSession::Scene {
                scene: SceneKind::Sunset,
                ..
            }))
        ));
        assert!(state.abandon_scene(first).is_none());
        assert!(state.supersede_scene(first).is_none());
        assert!(state.has_scene_window() && state.is_last_press(second));

        let ended = state.supersede_scene(second).expect("nothing came after");
        assert_eq!(ended.window.as_deref(), Some("led-preview-scene-3"));
        assert!(state.scene_ended_since(second) && !state.has_scene_window());
    }

    /// Closing hands focus to the app the user went to last, and only the
    /// first move away turns an in-app session into an accessory.
    #[test]
    fn the_last_app_the_user_went_to_is_the_one_focus_returns_to() {
        let state = PreviewSessionState::default();
        assert_eq!(state.note_front_app(41), None, "no session, nothing noted");

        state.open_for_test("a", "led-twin-overlay-3", "led-control-popup-3");
        assert_eq!(
            state.note_front_app(41),
            Some(vec![
                "led-twin-overlay-3".to_string(),
                "led-control-popup-3".to_string()
            ])
        );
        assert_eq!(state.note_front_app(42), None, "already an accessory");
        let open = state.lock().unwrap();
        assert_eq!(open.open.as_ref().and_then(|open| open.return_to), Some(42));
    }

    /// Ordering a window front on macOS shows it, so nothing off the screen is raised.
    #[test]
    fn what_led_setup_took_off_the_screen_is_not_raised() {
        let state = PreviewSessionState::default();
        state.open_for_test("a", "led-twin-overlay-6", "led-control-popup-6");
        let over_scene = || state.scene_target().unwrap().unwrap().over_scene;
        assert_eq!(
            over_scene(),
            vec![
                "led-twin-overlay-6".to_string(),
                "led-control-popup-6".to_string()
            ]
        );
        state.hold(true).unwrap();
        assert!(over_scene().is_empty());
        assert_eq!(state.note_front_app(7), Some(Vec::new()));
    }

    /// The preview's LEDs and LED Setup's own would lie on top of each other, and a
    /// picture would cover it.
    #[test]
    fn led_setup_takes_a_playing_scene_with_it() {
        let state = PreviewSessionState::default();
        state.open_for_test("a", "led-twin-overlay-6", "led-control-popup-6");
        assert!(state.hold(true).unwrap().1.is_none(), "nothing plays");
        state.hold(false).unwrap();
        state.play_scene_for_test(SceneKind::Spiral, 1.0, false);
        assert!(state.hold(false).unwrap().1.is_none());
        assert!(state.hold(true).unwrap().1.is_some());
    }

    #[test]
    fn the_session_wire_shape_is_tagged_by_state() {
        assert_eq!(
            serde_json::to_value(PreviewSession::Closed).unwrap(),
            serde_json::json!({ "state": "closed" })
        );
        assert_eq!(
            serde_json::to_value(PreviewSession::Live {
                display_id: "a".into(),
                bar: Bar::for_test().wire(),
                leds_held_for_capture: false,
                lights: PreviewLights::default(),
                scene_starting: true,
            })
            .unwrap(),
            serde_json::json!({
                "state": "live",
                "displayId": "a",
                "bar": { "open": true, "opensUp": false, "side": "center", "narrow": false },
                "ledsHeldForCapture": false,
                "lights": { "strip": "notSetUp", "hue": "notSetUp" },
                "sceneStarting": true
            })
        );
    }
}
