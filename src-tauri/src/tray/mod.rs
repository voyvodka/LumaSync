//! The tray: its icon and its menu. Rust owns both, so the menu is right with the window hidden, before
//! the page has loaded and after it reloads. The page hands over its words, its names for the lights and
//! which of its mode buttons are disabled; everything else is read here. A press runs the lighting transaction
//! from Rust. docs/architecture/ui-and-shell.md, "The tray menu is Rust's".

mod bar;
pub(crate) mod beside;
mod colour_name;
pub(crate) mod host;
mod items;
mod menu;
mod open;
mod sign;
mod texts;
mod trouble;

use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard};
use std::time::Instant;

use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime};

use self::items::{with_sign, NativeItems};
use self::menu::{changes, Change, MenuView, Power, Slot, TrayFacts, BRIGHTNESS_STEPS, LIT_MODES};
pub(crate) use self::menu::{Picture, TrayPlace, TrayPreview, TrayScene};
use self::open::Heard;
pub(crate) use self::texts::TrayTexts;
use self::trouble::{Answer, Around, Run, Screen, Watch};
use crate::commands::displays::{self, CaptureDisplayState, DisplaySnapshot};
use crate::commands::lighting_mode::outputs::{
    has_a_strip, hue_is_paired, play_scene_from_tray, rerun_tray_lighting, run_tray_lighting,
    set_tray_brightness, tray_looks, LightingOrigin, LightingOutcome, TrayPlay,
};
use crate::commands::lighting_mode::snapshot::{
    BootHueRetryState, LightingPhase, LightingRuntimeSnapshot, UsbHeldOutReason,
};
use crate::commands::lighting_mode::{
    LightingModeConfig, LightingModeKind, LightingRuntimeState, DEFAULT_EFFECT, DEFAULT_SOLID,
};
use crate::commands::notifications::{self, NotificationKind, NotificationPayload};
use crate::commands::preview::show_from_tray;
use crate::commands::runtime_telemetry::{CaptureRecovery, RuntimeHealth};
use crate::commands::shell_state::{
    self, lit_mode_kind, smoothing_preset, PersistedShellState, ShellStateChanged,
    LAST_LIT_KIND_KEY, SMOOTHING_KEY,
};
use crate::commands::window_visibility::main_window_is_on_screen;
use crate::events::SHELL_GO_TO_EVENT;
use crate::lights::wire::LightsSnapshot;
use crate::{close_all_overlays, show_and_focus_settings, shutdown, MAIN_WINDOW_LABEL};

const TRAY_ICON_ID: &str = "main-tray";

/// `TrayLabels` in `src/shared/contracts/shell.ts`.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayLabels {
    pub(crate) texts: TrayTexts,
    pub(crate) locked_modes: Vec<LightingModeKind>,
    pub(crate) preview_available: bool,
    pub(crate) light_names: BTreeMap<String, String>,
    pub(crate) open_light: Option<String>,
}

/// `KeptTrayMenu` in `src/shared/contracts/shell.ts`.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeptTrayMenu {
    texts: TrayTexts,
    scenes: Vec<TrayScene>,
}

struct Tray<R: Runtime> {
    items: NativeItems<R>,
    desk: Mutex<Desk>,
    /// Held while the menu is written to the settings file, so the newest one is written last.
    keeping: Mutex<()>,
}

struct Desk {
    facts: TrayFacts,
    /// The snapshot `facts` follow; publishers can deliver an older one last.
    revision: u64,
    /// Of the list of lights, in the same way.
    lights_revision: Option<u64>,
    trouble: Watch,
    /// The display Ambilight follows is not there.
    screen_awaited: bool,
    /// What the health says of its picture.
    capture: Screen,
    /// When the desk looks again because of the time alone.
    looks_at: Option<Instant>,
    /// A message to the user: its title and its body.
    news: Option<(String, String)>,
    /// What the native menu says.
    drawn: MenuView,
    /// A press has ticked a line natively.
    ticks_moved: bool,
    /// The bar may not show what the icon and its tooltip last said.
    bar_changed: bool,
    open: bool,
    /// The menu as it read when it last opened: a press does what stood there. `None` where the
    /// system does not say that it opens.
    read: Option<MenuView>,
}

impl<R: Runtime> Tray<R> {
    /// The menu as an earlier run left it, with the lights off.
    fn build(app: &AppHandle<R>) -> tauri::Result<Self> {
        let desk = Desk::new(first_facts(shell_state::persisted(app).as_ref()));
        Ok(Self {
            items: NativeItems::build(app, &desk.drawn)?,
            desk: Mutex::new(desk),
            keeping: Mutex::new(()),
        })
    }

    fn desk(&self) -> MutexGuard<'_, Desk> {
        self.desk
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// What a press on a line comes to.
#[derive(Debug, PartialEq)]
enum Action {
    Open,
    GoTo(TrayPlace),
    Run(LightingModeKind),
    /// It runs already, or a picture interrupted it.
    Rerun(LightingModeKind),
    Play(Box<TrayPlay>),
    Dim(f32),
    ShowPreview(bool),
    CloseOverlays,
    Quit,
}

impl Desk {
    fn new(facts: TrayFacts) -> Self {
        Self {
            revision: 0,
            lights_revision: None,
            trouble: Watch::default(),
            screen_awaited: false,
            capture: Screen::There,
            looks_at: None,
            news: None,
            drawn: facts.view(),
            facts,
            ticks_moved: false,
            bar_changed: false,
            open: false,
            read: None,
        }
    }

    /// Whether the menu has to be drawn once `change` is made.
    fn change(&mut self, now: Instant, change: impl FnOnce(&mut Self)) -> bool {
        change(self);
        self.judge(now);
        self.ticks_moved || self.bar_changed || self.facts.view() != self.drawn
    }

    fn judge(&mut self, now: Instant) {
        let screen = if self.screen_awaited {
            Screen::Awaited
        } else {
            self.capture
        };
        self.trouble.screen_is(now, screen);
        let around = around(&self.facts, screen);
        let lit = self.trouble.is_lit(now, &around);
        let said = self.trouble.says(now, &around);
        let dark = self.trouble.went_dark(now, &around);
        self.facts.lit = lit;
        self.facts.trouble = said;
        if dark {
            self.news = self.facts.went_dark();
        }
    }

    /// When to look again, where nobody waits for that yet.
    fn next_look(&mut self, now: Instant) -> Option<Instant> {
        let at = self.trouble.looks_again_at(now)?;
        if self.looks_at.is_some_and(|due| due > now && due <= at) {
            return None;
        }
        self.looks_at = Some(at);
        Some(at)
    }

    /// What to change natively now. Nothing while the menu is open: a line that turned into its
    /// opposite under the pointer would be pressed for what it said before.
    fn take_changes(&mut self) -> Vec<Change> {
        if self.open {
            return Vec::new();
        }
        let after = self.facts.view();
        let before = std::mem::replace(&mut self.drawn, after);
        let mut changes = changes(&before, &self.drawn, std::mem::take(&mut self.ticks_moved));
        if std::mem::take(&mut self.bar_changed) {
            changes.retain(|change| !matches!(change, Change::Tooltip(_) | Change::Sign(..)));
            changes.push(Change::Tooltip(self.drawn.tooltip.clone()));
            changes.push(Change::Sign(self.drawn.sign, self.drawn.bar));
        }
        changes
    }

    fn opened(&mut self) {
        self.open = true;
        self.read = Some(self.drawn.clone());
    }

    /// The menu a press was made on.
    fn pressed(&self) -> &MenuView {
        self.read.as_ref().unwrap_or(&self.drawn)
    }

    /// What `slot` does when it is pressed now. `None` for a line that does nothing, and for a scene
    /// that has gone since the menu opened.
    fn action(&self, slot: Slot) -> Option<Action> {
        let running = self.facts.running.kind;
        Some(match slot {
            Slot::Open => Action::Open,
            Slot::Trouble => Action::GoTo(self.pressed().place.clone()?),
            Slot::Power => Action::Run(match self.pressed().power {
                Power::Off => LightingModeKind::Off,
                Power::On => self.facts.last_lit,
            }),
            Slot::Mode(at) if LIT_MODES[at] == running => Action::Rerun(running),
            Slot::Mode(at) => Action::Run(LIT_MODES[at]),
            Slot::Scene(at) => return self.scene(at),
            Slot::Step(at) => Action::Dim(f32::from(BRIGHTNESS_STEPS[at]) / 100.0),
            Slot::ShowPreview => Action::ShowPreview(!self.pressed().preview),
            Slot::CloseOverlays => Action::CloseOverlays,
            Slot::Quit => Action::Quit,
            Slot::Scenes | Slot::Brightness => return None,
        })
    }

    /// The scene that stood at `at` when the menu was pressed, as it is now.
    fn scene(&self, at: usize) -> Option<Action> {
        let id = self.pressed().scenes.get(at)?;
        let now = self.facts.scenes.iter().position(|scene| scene.id == *id)?;
        // One an app plays is picked, as its chip in the window is: it stays once the app has closed.
        if self.facts.active_scene() == Some(now) && !self.facts.for_app {
            return Some(Action::Rerun(self.facts.running.kind));
        }
        let scene = &self.facts.scenes[now];
        Some(Action::Play(Box::new(TrayPlay {
            mode: scene.mode.clone()?,
            level: scene.level,
            smoothing: scene.smoothing,
        })))
    }

    /// `away`: the user is. `held_for_an_app`: an app's light is, on or not.
    fn follow(
        &mut self,
        now: Instant,
        snapshot: &LightingRuntimeSnapshot,
        away: bool,
        held_for_an_app: bool,
    ) {
        if snapshot.revision < self.revision {
            return;
        }
        self.revision = snapshot.revision;
        let run = run_of(snapshot, away, held_for_an_app);
        self.trouble.heard(now, &run);
        let mode = &snapshot.mode;
        self.facts.running = LightingModeConfig {
            kind: mode.kind,
            solid: mode.solid.clone(),
            ambilight: mode.ambilight.clone(),
            effect: mode.effect.clone(),
            level: mode.level,
            ..LightingModeConfig::default()
        };
        self.facts.phase = snapshot.phase;
        self.facts.for_app = snapshot.for_app;
        let response = mode.ambilight.as_ref();
        self.facts.app_smoothing = response
            .filter(|_| snapshot.for_app)
            .and_then(|ambilight| ambilight.lighting_smoothing_preset);
    }

    fn follow_lights(&mut self, now: Instant, snapshot: &LightsSnapshot) {
        if self.lights_revision > Some(snapshot.revision) {
            return;
        }
        self.lights_revision = Some(snapshot.revision);
        self.trouble.listed(now, &snapshot.lights);
        self.facts.lights = Some(snapshot.lights.clone());
    }

    fn page_opened(&mut self, place: &TrayPlace) {
        match place {
            TrayPlace::Light { id } => self.trouble.page_opened(id),
            TrayPlace::Lights => self.trouble.lights_opened(),
            TrayPlace::LedSetup | TrayPlace::AddLight => {}
        }
    }
}

fn around(facts: &TrayFacts, screen: Screen) -> Around<'_> {
    Around {
        lights: facts.lights.as_deref(),
        from_screen: facts.running.kind == LightingModeKind::Ambilight
            && facts.preview.picture != Picture::Plays,
        screen,
        has_a_light: facts.preview_available,
        idle: facts.phase == LightingPhase::Idle,
    }
}

const DISPLAY_GONE: &str = "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND";

/// What a reason a capture did not start or stopped for makes of the screen.
fn screen_after(reason: &str, given_up: bool) -> Screen {
    if reason.starts_with(DISPLAY_GONE) {
        Screen::Awaited
    } else if reason.starts_with("AMBILIGHT_CAPTURE_") {
        Screen::Stopped { given_up }
    } else {
        Screen::There
    }
}

fn answer_of(last: &LightingOutcome) -> Answer {
    // A light that was switched on in the last one's place and is not there leaves nothing to run on.
    let whole = last.status.code == "OUTPUTS_APPLIED" && !last.outcome.mode_ended;
    let details = last.outcome.apply_status.as_ref();
    let reason = details.and_then(|status| status.details.as_deref());
    Answer {
        id: last.request_id,
        chosen: matches!(
            last.origin,
            LightingOrigin::User | LightingOrigin::Tray | LightingOrigin::Popup
        ),
        off: last.kind == LightingModeKind::Off,
        whole,
        screen: match reason {
            Some(reason) if !whole => screen_after(reason, true),
            _ => Screen::There,
        },
    }
}

fn run_of(snapshot: &LightingRuntimeSnapshot, away: bool, held_for_an_app: bool) -> Run {
    Run {
        runs: snapshot.mode.kind != LightingModeKind::Off,
        idle: snapshot.phase == LightingPhase::Idle,
        answer: snapshot.last_outcome.as_ref().map(answer_of),
        unplugged: snapshot.usb_held_out_reason == Some(UsbHeldOutReason::UnpluggedLightsOff),
        launch_gave_up: snapshot.boot_hue_retry == Some(BootHueRetryState::GaveUp),
        away,
        for_an_app: snapshot.for_app,
        held_for_an_app,
    }
}

/// Runs `change` and, where it changed a line, draws the menu. Posted rather than waited on: a quit can
/// hold the main thread while a transaction still publishes. Each draw takes the newest state, so the
/// order they run in does not matter.
fn update<R: Runtime>(app: &AppHandle<R>, change: impl FnOnce(&mut Desk)) {
    let Some(tray) = app.try_state::<Tray<R>>() else {
        return;
    };
    let now = Instant::now();
    let (moved, looks_at, news) = {
        let mut desk = tray.desk();
        let moved = desk.change(now, change);
        (moved, desk.next_look(now), desk.news.take())
    };
    if let Some((title, body)) = news {
        tell(app, title, body);
    }
    if let Some(at) = looks_at {
        look_again(app, at);
    }
    if !moved {
        return;
    }
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || draw(&handle)) {
        log::warn!("[tray] the menu was not redrawn: {error}");
    }
}

/// By the system, to a user who has no window of ours to read it in. Off this thread: asking the window
/// waits for the main thread, and the settings are read for the switch that silences it.
fn tell<R: Runtime>(app: &AppHandle<R>, title: String, body: String) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if main_window_is_on_screen(&app) {
            return;
        }
        let payload = NotificationPayload {
            title,
            body,
            kind: NotificationKind::Warn,
        };
        let _ = notifications::show(&app, payload);
    });
}

/// A line that comes or goes with the time alone.
fn look_again<R: Runtime>(app: &AppHandle<R>, at: Instant) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep_until(at.into()).await;
        update(&app, |_| {});
    });
}

/// On the main thread.
fn draw<R: Runtime>(app: &AppHandle<R>) {
    let Some(tray) = app.try_state::<Tray<R>>() else {
        return;
    };
    let changes = {
        let mut desk = tray.desk();
        desk.facts.bar = bar::shade();
        desk.take_changes()
    };
    for change in changes {
        if let Err(error) = tray.items.make(app, &change) {
            log::warn!("[tray] {change:?} was not drawn: {error}");
        }
    }
}

/// Every snapshot publish lands here, on whatever thread it was made. A test app has no tray.
pub(crate) fn follow<R: Runtime>(app: &AppHandle<R>, snapshot: &LightingRuntimeSnapshot) {
    update(app, |desk| {
        let away = crate::away::is_away(app);
        let state = app.try_state::<LightingRuntimeState>();
        let held = state.is_some_and(|state| state.outputs.holds_app_light());
        desk.follow(Instant::now(), snapshot, away, held);
        // Read in here: of two publishers, the one that read first must not write last.
        let looks = tray_looks(app);
        if let Some(brightness) = looks.brightness {
            desk.facts.brightness = brightness;
        }
        if let Some(solid) = looks.solid {
            desk.facts.solid = solid;
        }
        if let Some(effect) = looks.effect {
            desk.facts.effect = effect;
        }
    });
}

/// The user went away or came back. Where the lights stay on for that, nothing else says so.
pub(crate) fn follow_away<R: Runtime>(app: &AppHandle<R>) {
    update(app, |desk| {
        let away = crate::away::is_away(app);
        desk.trouble.away_is(Instant::now(), away);
    });
}

/// Every announced change of the list of lights lands here.
pub(crate) fn follow_lights<R: Runtime>(app: &AppHandle<R>, snapshot: &LightsSnapshot) {
    update(app, |desk| desk.follow_lights(Instant::now(), snapshot));
}

/// Every announced change of the displays lands here.
pub(crate) fn follow_displays<R: Runtime>(app: &AppHandle<R>, snapshot: &DisplaySnapshot) {
    let gone =
        snapshot.displays.is_empty() || snapshot.capture.state == CaptureDisplayState::Missing;
    update(app, |desk| desk.screen_awaited = gone);
}

/// Every change of the running worker's health lands here.
pub(crate) fn follow_health<R: Runtime>(app: &AppHandle<R>, health: &RuntimeHealth) {
    let given_up = health.capture_recovery == Some(CaptureRecovery::NeedsUser);
    let reason = health.capture_failure_code.as_deref();
    let capture = reason.map_or(Screen::There, |reason| screen_after(reason, given_up));
    update(app, |desk| desk.capture = capture);
}

/// What the last check for an update came to.
pub(crate) fn follow_update<R: Runtime>(app: &AppHandle<R>, available: bool) {
    update(app, |desk| desk.facts.update = available);
}

/// Every change of the preview session lands here, on the main thread and with none of its locks held.
pub(crate) fn follow_preview<R: Runtime>(app: &AppHandle<R>, preview: TrayPreview) {
    let on = preview.on;
    update(app, |desk| desk.facts.preview = preview);
    if !on {
        // Compact beside the icon stayed open without the focus while they were on, and it is not lost twice.
        beside::lost_focus(app);
    }
}

/// Every write to the settings file lands here, under its lock: nothing below may read the file.
pub(crate) fn note_saved<R: Runtime>(app: &AppHandle<R>, changed: &ShellStateChanged) {
    // A key that was removed is back to its default.
    let named = |key: &str| {
        changed.set.contains_key(key) || changed.remove.iter().any(|removed| removed == key)
    };
    if named(LAST_LIT_KIND_KEY) {
        let kind = lit_mode_kind(changed.set.get(LAST_LIT_KIND_KEY));
        update(app, |desk| desk.facts.last_lit = kind);
    }
    if named(SMOOTHING_KEY) {
        let smoothing = smoothing_preset(changed.set.get(SMOOTHING_KEY)).unwrap_or_default();
        update(app, |desk| desk.facts.smoothing = smoothing);
    }
}

/// The main window's page is going, and what it had disabled goes with it: until the next one speaks,
/// the transaction's own gates answer.
pub(crate) fn page_leaves<R: Runtime>(app: &AppHandle<R>) {
    beside::page_leaves(app);
    update(app, |desk| desk.facts.locked.clear());
}

/// Sync, so one push is never overtaken by the one before it.
#[tauri::command]
pub fn update_tray_labels<R: Runtime>(app: AppHandle<R>, labels: TrayLabels) {
    let TrayLabels {
        texts,
        locked_modes,
        preview_available,
        light_names,
        open_light,
    } = labels;
    let mut new_words = false;
    update(&app, |desk| {
        new_words = desk.facts.texts != texts;
        desk.facts.texts = texts;
        desk.facts.locked = locked_modes;
        desk.facts.preview_available = preview_available;
        desk.facts.names = light_names;
        if let Some(id) = &open_light {
            desk.trouble.page_opened(id);
        }
    });
    if new_words {
        keep(&app);
    }
}

/// Sync, as `update_tray_labels` is.
#[tauri::command]
pub fn update_tray_scenes<R: Runtime>(app: AppHandle<R>, scenes: Vec<TrayScene>) {
    let mut new_list = false;
    update(&app, |desk| {
        new_list = desk.facts.scenes != scenes;
        desk.facts.scenes = scenes;
    });
    if new_list {
        keep(&app);
    }
}

/// Keeps the menu for the next start, off this thread: the write waits for the disk.
fn keep<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(tray) = app.try_state::<Tray<R>>() else {
            return;
        };
        let _turn = tray
            .keeping
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let kept = {
            let desk = tray.desk();
            KeptTrayMenu {
                texts: desk.facts.texts.clone(),
                scenes: desk.facts.scenes.clone(),
            }
        };
        let written = match serde_json::to_value(kept) {
            Ok(serde_json::Value::Object(menu)) => shell_state::keep_tray_menu(&app, menu),
            Ok(_) => return,
            Err(error) => Err(error.to_string()),
        };
        if let Err(error) = written {
            log::warn!("[tray] the menu was not kept for the next start: {error}");
        }
    });
}

/// What the menu says before anything has run and before any page has spoken.
fn first_facts(saved: Option<&PersistedShellState>) -> TrayFacts {
    let mode = saved.and_then(PersistedShellState::lighting_mode);
    let kept = saved.and_then(PersistedShellState::tray_menu);
    let (solid, effect) = mode
        .map(|mode| (mode.solid, mode.effect))
        .unwrap_or_default();
    TrayFacts {
        texts: kept
            .and_then(|kept| TrayTexts::from_kept(kept.get("texts")?.as_object()?))
            .unwrap_or_default(),
        locked: Vec::new(),
        scenes: kept
            .and_then(|kept| serde_json::from_value(kept.get("scenes")?.clone()).ok())
            .unwrap_or_default(),
        running: LightingModeConfig::default(),
        phase: LightingPhase::Idle,
        lights: None,
        names: BTreeMap::new(),
        lit: false,
        trouble: None,
        update: false,
        brightness: saved.map_or(1.0, PersistedShellState::lighting_brightness),
        smoothing: saved
            .and_then(PersistedShellState::lighting_intensity_preset)
            .unwrap_or_default(),
        app_smoothing: None,
        for_app: false,
        solid: solid.unwrap_or(DEFAULT_SOLID),
        effect: effect.unwrap_or(DEFAULT_EFFECT),
        last_lit: saved.map_or(
            LightingModeKind::Ambilight,
            PersistedShellState::last_lit_kind,
        ),
        preview: TrayPreview::default(),
        preview_available: saved.is_some_and(|saved| has_a_strip(saved) || hue_is_paired(saved)),
        bar: bar::shade(),
    }
}

/// Builds the icon and its menu. After the settings and the lighting runtime are managed.
pub(crate) fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let tray = Tray::build(app)?;
    let MenuView {
        tooltip, sign, bar, ..
    } = tray.desk().drawn.clone();
    let icon = with_sign(TrayIconBuilder::with_id(TRAY_ICON_ID), app, sign, bar)
        .menu(&tray.items.menu)
        .tooltip(tooltip)
        // On Windows a left click opens the window beside the icon, and the menu belongs to the right one.
        .show_menu_on_left_click(!cfg!(target_os = "windows"))
        .on_tray_icon_event(|tray, event| {
            if cfg!(target_os = "windows") {
                beside::hear(tray.app_handle(), &event);
            } else if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_and_focus_settings(tray.app_handle());
            }
        })
        .on_menu_event(|app, event| {
            if let Some(slot) = Slot::from_id(event.id.as_ref()) {
                press(app, slot);
            }
        })
        .build(app)?;
    let app_heard = app.clone();
    open::watch(&icon, move |what| hear(&app_heard, what));
    app.manage(tray);
    // What was published while there was no tray to hear it.
    if let Some(state) = app.try_state::<LightingRuntimeState>() {
        follow(app, &state.snapshot.read());
    }
    follow_lights(app, &crate::lights::list::snapshot(app));
    if let Some(displays) = displays::last_told(app) {
        follow_displays(app, &displays);
    }
    Ok(())
}

fn hear<R: Runtime>(app: &AppHandle<R>, what: Heard) {
    let Some(tray) = app.try_state::<Tray<R>>() else {
        return;
    };
    match what {
        Heard::Opens => tray.desk().opened(),
        Heard::Closes => {
            tray.desk().open = false;
            draw(app);
        }
        Heard::BarChanged => update(app, |desk| desk.bar_changed = true),
        Heard::BarColoured => draw(app),
    }
}

/// A press on a line, on the main thread.
fn press<R: Runtime>(app: &AppHandle<R>, slot: Slot) {
    let Some(tray) = app.try_state::<Tray<R>>() else {
        return;
    };
    // Let go of the desk first: what a line does comes back to it.
    let action = tray.desk().action(slot);
    if matches!(
        slot,
        Slot::Mode(_) | Slot::Scene(_) | Slot::Step(_) | Slot::ShowPreview
    ) {
        untick(app);
    }
    let Some(action) = action else {
        log::info!("[tray] nothing to do for {slot:?}");
        return;
    };
    perform(app, action);
}

fn perform<R: Runtime>(app: &AppHandle<R>, action: Action) {
    match action {
        Action::Open => show_and_focus_settings(app),
        Action::GoTo(place) => go_to(app, place),
        Action::Run(kind) => run_tray_lighting(app, kind),
        Action::Rerun(kind) => rerun_tray_lighting(app, kind),
        Action::Play(scene) => play_scene_from_tray(app, *scene),
        Action::Dim(brightness) => set_tray_brightness(app, brightness),
        Action::ShowPreview(on) => show_from_tray(app, on),
        Action::CloseOverlays => close_all_overlays(app),
        Action::Quit => shutdown::begin(app, shutdown::ShutdownTrigger::TrayQuit, false),
    }
}

/// The window comes first: it goes there by itself, as from a link in it, and a page that is dead leaves a
/// window all the same.
fn go_to<R: Runtime>(app: &AppHandle<R>, place: TrayPlace) {
    show_and_focus_settings(app);
    update(app, |desk| desk.page_opened(&place));
    let main = EventTarget::webview_window(MAIN_WINDOW_LABEL);
    if let Err(error) = app.emit_to(main, SHELL_GO_TO_EVENT, place) {
        log::warn!("[tray] the window was not sent to what is wrong: {error}");
    }
}

/// A press ticks its line natively before the choice has run; what runs says which one is.
fn untick<R: Runtime>(app: &AppHandle<R>) {
    update(app, |desk| desk.ticks_moved = true);
}

#[cfg(test)]
mod picture_tests;
#[cfg(test)]
mod tests;
