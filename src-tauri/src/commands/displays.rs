//! Display enumeration: the ids, geometry and scale the display picker shows
//! and the overlay windows are placed by, and the display the lights follow.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use log::{info, warn};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tokio::sync::mpsc::UnboundedSender;

use super::ambilight_capture::CaptureTarget;
use super::lighting_mode::outputs::note_settings_saved;
use super::lighting_mode::LightingRuntimeState;
use super::shell_state;
use super::status::CommandStatus;
use crate::events::DISPLAYS_CHANGED_EVENT;

mod choice;
mod identity;
#[cfg(target_os = "linux")]
mod list_linux;
#[cfg(target_os = "macos")]
mod list_macos;
#[cfg(target_os = "windows")]
pub(crate) mod list_windows;
mod listing;
mod moved_id;
pub(crate) mod watch;

use choice::{is_blind, record_of, resolve, Found, Match, SavedChoice};
#[cfg(test)]
pub(crate) use identity::DisplayIdentity;
pub(crate) use listing::ConnectedDisplay;
#[cfg(test)]
pub(crate) use listing::TestDisplays;
use watch::{Look, Seen};

/// Metadata for one enumerated display, used to size and position the
/// overlay windows.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfoPayload {
    pub id: String,
    /// The monitor's own name; empty when it has none.
    pub label: String,
    /// A laptop's own panel.
    pub built_in: bool,
    pub width: u32,
    pub height: u32,
    pub x: i32,
    pub y: i32,
    pub scale_factor: f64,
    pub is_primary: bool,
}

/// `CAPTURE_DISPLAY_STATE` in `src/shared/contracts/display.ts`: which display was matched to the
/// choice, never whether its capture opened.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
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
    /// The chosen display is not saved as it was seen now. The next look tries again.
    pub save_failed: bool,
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
    /// Where the ones that cannot be told from it stood when they were last seen beside it, sorted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub twin_keys: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub legacy_id: Option<String>,
}

/// How long a chosen display is waited for before it reads as missing. A monitor that slept joins the
/// desktop seconds after its user is back, and one whose cable dropped out for a moment returns too.
const MISSING_AFTER: Duration = Duration::from_secs(10);

/// The last look at the displays and what was made of it.
#[derive(Default)]
pub struct DisplayState {
    /// Numbers the looks as they begin, so one that took longer cannot undo a newer one.
    looks: AtomicU64,
    /// A change was heard of that no look has begun after.
    changed: AtomicBool,
    /// Where `watch` hears of a change.
    changes: OnceLock<UnboundedSender<watch::Heard>>,
    /// The last look could not read them. Said once, not at every look.
    unreadable: AtomicBool,
    /// `settle_after` is on its way.
    timed: AtomicBool,
    known: Mutex<Known>,
}

#[derive(Default)]
struct Known {
    look: u64,
    /// `None` until the displays could be listed once.
    displays: Option<Vec<ConnectedDisplay>>,
    /// What the windows were told. Its revision grows only when the answer differs.
    told: Option<DisplaySnapshot>,
    /// Since the chosen display is not among them.
    missing: Option<Missing>,
    /// `None` is `MISSING_AFTER`; a test sets its own.
    missing_after: Option<Duration>,
    /// How an old id is matched. `None` is `moved_id::BY_NAME`; a test sets its own, so that what macOS
    /// does is run everywhere.
    by_name: Option<bool>,
    /// What the last look said of the chosen display.
    answer: Answer,
    /// The last list named no monitor and was not taken over. Said once, not at every look.
    named_nothing: bool,
    /// No look has named a monitor, and waiting for one is over.
    names_given_up: bool,
    /// The last `heal` could not write.
    save_failed: bool,
}

/// What a list says of the display the lights should follow.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Answer {
    There,
    /// It is not there, or cannot be told from another.
    Lacking,
    /// Nothing: the list could not be read, or names no monitor.
    #[default]
    Nameless,
}

#[derive(Clone, Copy, Debug)]
struct Missing {
    since: Instant,
    /// The wait for it is over.
    given_up: bool,
}

/// One look at the displays, and its number.
type Listed = (u64, Vec<ConnectedDisplay>);

impl DisplayState {
    /// Holds nothing while it looks: that can wait for the main thread, which may wait for `known`.
    fn look<R: Runtime>(&self, app: &AppHandle<R>) -> Result<Listed, String> {
        self.changed.store(false, Ordering::SeqCst);
        let look = self.looks.fetch_add(1, Ordering::SeqCst) + 1;
        match listing::look(app) {
            Ok(displays) => {
                self.unreadable.store(false, Ordering::SeqCst);
                Ok((look, displays))
            }
            Err(error) => {
                if !self.unreadable.swap(true, Ordering::SeqCst) {
                    warn!("[displays] {error}");
                }
                Err(error)
            }
        }
    }

    fn outdated(&self) {
        self.changed.store(true, Ordering::SeqCst);
    }

    /// How long a chosen display that is not there is waited for, in place of `MISSING_AFTER`.
    #[cfg(test)]
    pub(crate) fn wait_for_missing(&self, wait: Duration) {
        self.known().missing_after = Some(wait);
    }

    #[cfg(test)]
    fn match_old_ids(&self, by_name: bool) {
        self.known().by_name = Some(by_name);
    }

    fn known(&self) -> MutexGuard<'_, Known> {
        self.known
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl Known {
    fn by_name(&self) -> bool {
        self.by_name.unwrap_or(moved_id::BY_NAME)
    }

    /// Takes over a look, unless a newer one was, or this one cannot tell where the chosen display is
    /// and an earlier one could: then everything stays as it was.
    fn take(&mut self, (look, displays): Listed, saved: Option<&SavedChoice>) {
        if look < self.look {
            return;
        }
        let cannot_tell =
            saved.is_some_and(|saved| resolve(saved, &displays, self.by_name()) == Match::Unknown);
        let could_tell = self
            .displays
            .as_ref()
            .is_some_and(|before| !before.is_empty() && !is_blind(before));
        let named_nothing = cannot_tell && could_tell;
        if named_nothing && !self.named_nothing {
            info!("[displays] the system names no monitor just now; keeping the last list");
        }
        self.named_nothing = named_nothing;
        if named_nothing {
            return;
        }
        self.look = look;
        self.names_given_up &= is_blind(&displays);
        self.displays = Some(displays);
    }

    /// How much longer a display that is not there is waited for; `None` once it is given up. While the
    /// user is away the wait does not end: what they read first must not be about a monitor that is
    /// still waking.
    fn waits_for(&mut self, missing: bool, away: bool) -> Option<Duration> {
        if !missing {
            self.missing = None;
            return None;
        }
        let now = Instant::now();
        let after = self.missing_after.unwrap_or(MISSING_AFTER);
        let state = self.missing.get_or_insert(Missing {
            since: now,
            given_up: false,
        });
        let left = after.saturating_sub(now.saturating_duration_since(state.since));
        state.given_up |= !away && left.is_zero();
        (!state.given_up).then_some(left)
    }

    /// The answer for the windows, and whether it is another one than the last.
    fn tell(
        &mut self,
        displays: Vec<DisplayInfoPayload>,
        capture: CaptureDisplayStatus,
    ) -> (DisplaySnapshot, bool) {
        if let Some(same) = self.told.as_ref().filter(|told| {
            told.displays == displays
                && told.capture == capture
                && told.save_failed == self.save_failed
        }) {
            return (same.clone(), false);
        }
        let next = DisplaySnapshot {
            revision: self.told.as_ref().map_or(0, |told| told.revision) + 1,
            displays,
            capture,
            save_failed: self.save_failed,
        };
        self.told = Some(next.clone());
        (next, true)
    }
}

fn main_of(displays: &[ConnectedDisplay]) -> Option<&ConnectedDisplay> {
    displays
        .iter()
        .find(|display| display.info.is_primary)
        .or_else(|| displays.first())
}

/// Where the light comes from and what the capture is told to open, for one list and one choice.
struct Verdict {
    answer: Answer,
    capture: CaptureDisplayStatus,
    target: CaptureTarget,
    /// The record as it should be saved, where it is another one than was.
    healed: Option<SavedDisplay>,
}

/// What a capture is told where the displays say nothing. Only a choice that no list has named yet, or
/// one that waited long enough, goes by its old name: the platform takes the main display where nothing
/// has that.
fn by_old_name(saved: Option<&SavedChoice>, names_given_up: bool) -> CaptureTarget {
    match saved {
        Some(saved) if saved.key().is_some() && !names_given_up => CaptureTarget::Waiting,
        saved => CaptureTarget::Saved(saved.map(|saved| saved.old_id.clone())),
    }
}

fn judge(
    displays: &[ConnectedDisplay],
    saved: Option<&SavedChoice>,
    by_name: bool,
    names_given_up: bool,
) -> Verdict {
    let record = saved.and_then(|saved| saved.record.as_ref());
    let last_seen = |state, display: Option<&ConnectedDisplay>| CaptureDisplayStatus {
        state,
        display_id: display.map(|display| display.info.id.clone()),
        name: record.and_then(|record| record.name.clone()),
        width: record.and_then(|record| record.width),
        height: record.and_then(|record| record.height),
    };
    let Some(main) = main_of(displays) else {
        return Verdict {
            answer: Answer::Lacking,
            capture: last_seen(CaptureDisplayState::Waiting, None),
            target: CaptureTarget::Waiting,
            healed: None,
        };
    };
    let Some(saved) = saved else {
        return Verdict {
            answer: Answer::There,
            capture: last_seen(CaptureDisplayState::Main, Some(main)),
            target: match &main.native {
                Some(native) => CaptureTarget::FollowMain(native.clone()),
                None => CaptureTarget::Saved(None),
            },
            healed: None,
        };
    };
    let state = match resolve(saved, displays, by_name) {
        Match::Found(found) => {
            let display = &displays[found.display];
            let seen = record_of(found, displays, record);
            return Verdict {
                answer: Answer::There,
                capture: CaptureDisplayStatus {
                    state: CaptureDisplayState::Chosen,
                    display_id: Some(display.info.id.clone()),
                    name: seen.name.clone(),
                    width: seen.width,
                    height: seen.height,
                },
                target: match &display.native {
                    Some(native) => CaptureTarget::Chosen {
                        key: display.info.id.clone(),
                        native: native.clone(),
                    },
                    None => CaptureTarget::Saved(Some(display.old_id.clone())),
                },
                healed: (found.identity.is_some() && record != Some(&seen)).then_some(seen),
            };
        }
        Match::Unknown => {
            return Verdict {
                answer: Answer::Nameless,
                capture: last_seen(CaptureDisplayState::Waiting, None),
                target: by_old_name(Some(saved), names_given_up),
                healed: None,
            }
        }
        // Told apart once, and known to be gone: another screen's light is not what was asked for.
        Match::Missing if saved.key().is_some() => {
            return Verdict {
                answer: Answer::Lacking,
                capture: last_seen(CaptureDisplayState::Missing, None),
                target: CaptureTarget::Waiting,
                healed: None,
            }
        }
        // It may be there, unrecognised: dark for want of telling would look broken, so the main one
        // stands in and a window asks.
        Match::Unsure => CaptureDisplayState::Unsure,
        Match::Missing => CaptureDisplayState::EarlierMissing,
    };
    Verdict {
        answer: Answer::Lacking,
        capture: last_seen(state, Some(main)),
        target: match &main.native {
            Some(native) => CaptureTarget::StandIn {
                missing: saved.key().unwrap_or(&saved.old_id).to_string(),
                native: native.clone(),
            },
            None => CaptureTarget::Saved(None),
        },
        healed: None,
    }
}

impl Verdict {
    /// The chosen display is not there, or cannot be told from another.
    fn is_without_the_chosen(&self) -> bool {
        matches!(
            self.capture.state,
            CaptureDisplayState::Missing
                | CaptureDisplayState::Unsure
                | CaptureDisplayState::EarlierMissing
        )
    }

    /// The same, before the wait for it is over.
    fn still_waiting(mut self) -> Self {
        self.capture.state = CaptureDisplayState::Waiting;
        self.capture.display_id = None;
        self.target = CaptureTarget::Waiting;
        self
    }
}

/// Every connected display.
pub(crate) fn read_displays<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<Vec<DisplayInfoPayload>, String> {
    Ok(listing::look(app)?
        .into_iter()
        .map(|display| display.info)
        .collect())
}

/// The answer for `look`, or for the last one with none: told to the main window when it is another
/// one than the last, whoever found that out, as the next look finds nothing new. The capture's
/// target and the saved record follow it.
///
/// The choice is read under the lock, so an answer made from an older one never gets a newer
/// revision. Writes the settings, so never on the main thread.
fn settle<R: Runtime>(app: &AppHandle<R>, look: Option<Listed>) -> Option<DisplaySnapshot> {
    let state = app.state::<DisplayState>();
    let was_there = state.known().answer == Answer::There;
    let snapshot = settle_heard(app, look, false);
    if was_there && state.known().answer == Answer::Lacking {
        // Nothing was reported, so the listener does not know that there is something to look for.
        watch::look(app);
    }
    snapshot
}

/// `settle`, after the system `reported` a change or not. One that ends in the list from before, as
/// when the only monitor comes back or a driver was installed, is still worth another try to a
/// capture that failed.
fn settle_heard<R: Runtime>(
    app: &AppHandle<R>,
    look: Option<Listed>,
    reported: bool,
) -> Option<DisplaySnapshot> {
    let state = app.state::<DisplayState>();
    let away = crate::away::is_away(app);
    let (snapshot, changed, moved, wait, verdict, saved) = {
        let mut known = state.known();
        let saved = shell_state::persisted(app).and_then(|state| SavedChoice::read(&state));
        if let Some(look) = look {
            known.take(look, saved.as_ref());
        }
        let Some(displays) = known.displays.as_deref() else {
            let moved = aim(app, by_old_name(saved.as_ref(), known.names_given_up));
            if moved || reported {
                wake_capture(app);
            }
            return None;
        };
        let mut verdict = judge(
            displays,
            saved.as_ref(),
            known.by_name(),
            known.names_given_up,
        );
        let shown = displays
            .iter()
            .map(|display| display.info.clone())
            .collect();
        known.answer = verdict.answer;
        let wait = known.waits_for(verdict.is_without_the_chosen(), away);
        if wait.is_some() {
            verdict = verdict.still_waiting();
        }
        if verdict.healed.is_none() {
            known.save_failed = false;
        }
        let moved = aim(app, verdict.target.clone());
        let (snapshot, changed) = known.tell(shown, verdict.capture.clone());
        (snapshot, changed, moved, wait, verdict, saved)
    };
    if moved || changed || reported {
        wake_capture(app);
    }
    if let Some(wait) = wait.filter(|_| !away) {
        settle_after(app, wait);
    }
    if changed {
        report(&verdict, saved.as_ref());
        announce(app, &snapshot);
        super::overlay_window::follow_displays(app, &snapshot.displays);
        super::on_screen::follow_displays(app, &snapshot);
    }
    let (Some(record), Some(saved)) = (verdict.healed, saved) else {
        return Some(snapshot);
    };
    let failed = !heal(app, &saved, record);
    Some(tell_save(app, failed).unwrap_or(snapshot))
}

/// What failed before may work now. A capture that runs is left alone.
fn wake_capture<R: Runtime>(app: &AppHandle<R>) {
    if let Some(lighting) = app.try_state::<LightingRuntimeState>() {
        lighting.capture_watch.changed();
    }
}

/// What the main window was told last; `None` until the displays could be listed.
pub(crate) fn last_told<R: Runtime>(app: &AppHandle<R>) -> Option<DisplaySnapshot> {
    app.try_state::<DisplayState>()?.known().told.clone()
}

fn announce<R: Runtime>(app: &AppHandle<R>, snapshot: &DisplaySnapshot) {
    crate::tray::follow_displays(app, snapshot);
    if let Err(error) = app.emit_to(crate::MAIN_WINDOW_LABEL, DISPLAYS_CHANGED_EVENT, snapshot) {
        warn!("[displays] could not announce the change: {error}");
    }
}

/// Whether the record could be written, told with the newest answer where that is news. The write
/// itself holds no lock: it syncs files, and the main thread may wait for `known`.
fn tell_save<R: Runtime>(app: &AppHandle<R>, failed: bool) -> Option<DisplaySnapshot> {
    let state = app.state::<DisplayState>();
    let (snapshot, changed) = {
        let mut known = state.known();
        known.save_failed = failed;
        let told = known.told.clone()?;
        known.tell(told.displays, told.capture)
    };
    changed.then(|| {
        announce(app, &snapshot);
        snapshot
    })
}

/// The answer once more when the wait for the chosen display is over. Where that ended earlier, or
/// began anew, it finds nothing to do.
fn settle_after<R: Runtime>(app: &AppHandle<R>, wait: Duration) {
    let state = app.state::<DisplayState>();
    if state.timed.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(wait).await;
        app.state::<DisplayState>()
            .timed
            .store(false, Ordering::SeqCst);
        let _ = tauri::async_runtime::spawn_blocking(move || settle(&app, None)).await;
    });
}

/// The user is back from a lock, a sleep or a dark display. A display that slept too may be listed
/// anew, or not yet: one that is still waited for gets its whole time from now on. The capture hears of
/// the return by itself.
pub(crate) fn user_is_back<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<DisplayState>() else {
        return;
    };
    if let Some(missing) = state.known().missing.as_mut() {
        missing.since = Instant::now();
    }
    watch::look(app);
}

/// `true` when that is another one than before.
fn aim<R: Runtime>(app: &AppHandle<R>, target: CaptureTarget) -> bool {
    app.try_state::<LightingRuntimeState>()
        .is_some_and(|lighting| lighting.capture_target.set(target))
}

/// Never a monitor's unit, which is made of its serial number.
fn report(verdict: &Verdict, saved: Option<&SavedChoice>) {
    let wanted = saved.map_or("the main display", |saved| {
        saved.key().unwrap_or(&saved.old_id)
    });
    let from = verdict.capture.display_id.as_deref().unwrap_or("nowhere");
    match verdict.capture.state {
        CaptureDisplayState::Main | CaptureDisplayState::Chosen => {
            info!("[displays] the lights follow {from}");
        }
        state => warn!("[displays] {wanted} reads as {state:?}; the lights follow {from}"),
    }
}

/// Saves the chosen display as it was just seen, unless another one was chosen meanwhile. Windows
/// numbers the displays anew and a monitor moves to another port; the old id is kept fresh too, for
/// a version that reads nothing else. `false` when it could not be written.
fn heal<R: Runtime>(app: &AppHandle<R>, saved: &SavedChoice, record: SavedDisplay) -> bool {
    info!("[displays] the chosen display is saved as {:?}", record.key);
    let written = shell_state::update_from_rust(app, |state| {
        let old_id = state.get("selectedDisplayId").and_then(Value::as_str);
        let there = state
            .get("captureDisplay")
            .and_then(|value| SavedDisplay::deserialize(value).ok())
            .filter(|there| there.legacy_id.as_deref() == old_id);
        old_id == Some(saved.old_id.as_str()) && there == saved.record && put(state, record)
    });
    if let Err(error) = written {
        warn!("[displays] the chosen display could not be saved as it is now: {error}");
        return false;
    }
    true
}

/// Both keys of a choice, always together.
fn put(state: &mut Map<String, Value>, record: SavedDisplay) -> bool {
    let old_id = record.legacy_id.clone();
    let Ok(record) = serde_json::to_value(record) else {
        return false;
    };
    state.insert("selectedDisplayId".into(), Value::from(old_id));
    state.insert("captureDisplay".into(), record);
    true
}

/// A fresh look and its answer. The last one stands where the system cannot be asked.
fn refresh<R: Runtime>(app: &AppHandle<R>) -> Result<DisplaySnapshot, String> {
    let look = app.state::<DisplayState>().look(app);
    let failed = look.as_ref().err().cloned();
    settle(app, look.ok())
        .ok_or_else(|| failed.unwrap_or_else(|| "DISPLAY_LIST_FAILED: no list".to_string()))
}

/// `refresh` for the watch: whether another look is worth it with nothing heard of.
fn look_again<R: Runtime>(app: &AppHandle<R>, Look { reported, last }: Look) -> Seen {
    let state = app.state::<DisplayState>();
    let look = state.look(app);
    let whole = look.as_ref().is_ok_and(|(_, displays)| !is_blind(displays));
    settle_heard(app, look.ok(), reported);
    let answer = state.known().answer;
    match answer {
        Answer::There if whole => Seen::Whole,
        Answer::There => Seen::Partly,
        Answer::Nameless => {
            // A remote session may never name one, and it is no reason to stay dark for good.
            let over = last && !std::mem::replace(&mut state.known().names_given_up, true);
            if over {
                settle(app, None);
            }
            Seen::Partly
        }
        // Given up for now or not, whole list or not, it can still join without a word.
        Answer::Lacking if is_dark_for_it(app) => Seen::Awaited,
        Answer::Lacking => Seen::WithoutTheChosen,
    }
}

/// A mode runs and shows nothing for want of the display, and somebody is there to see it.
fn is_dark_for_it<R: Runtime>(app: &AppHandle<R>) -> bool {
    !crate::away::is_away(app)
        && app
            .try_state::<LightingRuntimeState>()
            .is_some_and(|lighting| lighting.capture_watch.waits_for_display())
}

/// Before a capture starts: what it is told to open follows the choice as saved now, on a list no
/// older than the last change heard of. One that lacks the chosen display is no answer to a start: its
/// return may have gone unreported.
pub(crate) fn aim_capture<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<DisplayState>() else {
        return;
    };
    let there = || state.known().answer == Answer::There;
    if there() && !state.changed.load(Ordering::SeqCst) {
        settle(app, None);
    } else {
        // An error is logged, and the capture is told what is known without a list.
        let _ = refresh(app);
        if !there() {
            // For the mode that starts now.
            watch::look(app);
        }
    }
}

/// Whether the capture opens nothing for want of the chosen display alone: others are connected.
pub(crate) fn waits_for_the_chosen<R: Runtime>(app: &AppHandle<R>) -> bool {
    let connected = app.try_state::<DisplayState>().is_some_and(|state| {
        state
            .known()
            .displays
            .as_ref()
            .is_some_and(|all| !all.is_empty())
    });
    connected
        && app
            .try_state::<LightingRuntimeState>()
            .is_some_and(|lighting| lighting.capture_target.read().1 == CaptureTarget::Waiting)
}

/// The display the light comes from, and while it comes from none the main one, for what needs a
/// screen to be shown on: `None` with no display connected. Never on the main thread, as `settle`.
pub(crate) fn light_display<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<Option<DisplayInfoPayload>, String> {
    let DisplaySnapshot {
        displays, capture, ..
    } = refresh(app)?;
    let shown = capture
        .display_id
        .and_then(|id| displays.iter().find(|display| display.id == id))
        .or_else(|| displays.iter().find(|display| display.is_primary))
        .or_else(|| displays.first());
    Ok(shown.cloned())
}

pub(crate) async fn light_display_off_main<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<Option<DisplayInfoPayload>, String> {
    let app = app.clone();
    off_main("DISPLAY_LIST_FAILED", move || light_display(&app)).await
}

/// `work` off the main thread: it can wait for that one, and writes files.
async fn off_main<T: Send + 'static>(
    failure: &'static str,
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .unwrap_or_else(|error| Err(format!("{failure}: {error}")))
}

/// The connected displays and where the light comes from.
#[tauri::command]
pub async fn get_displays<R: Runtime>(app: AppHandle<R>) -> Result<DisplaySnapshot, String> {
    off_main("DISPLAY_LIST_FAILED", move || refresh(&app)).await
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
    off_main("SHELL_STATE_WRITE_FAILED", move || {
        choose_now(&app, display_id)
    })
    .await
}

/// The record of a pick. A list that names no monitor just now does not make the one the page shows
/// unknown: the pick is still of a display in the last list.
fn picked(
    id: &str,
    now: &[ConnectedDisplay],
    before: &Known,
    record: Option<&SavedDisplay>,
) -> Option<SavedDisplay> {
    let lists = [
        Some(now),
        before.displays.as_deref().filter(|_| is_blind(now)),
    ];
    lists.into_iter().flatten().find_map(|displays| {
        let display = displays.iter().position(|display| display.info.id == id)?;
        let identity = (!displays[display].identities.is_empty()).then_some(0);
        Some(record_of(Found { display, identity }, displays, record))
    })
}

fn choose_now<R: Runtime>(
    app: &AppHandle<R>,
    display_id: Option<String>,
) -> Result<ChooseCaptureDisplayResult, String> {
    let state = app.state::<DisplayState>();
    let look = state.look(app)?;
    let record = match &display_id {
        Some(id) => {
            let saved = shell_state::persisted(app).and_then(|state| SavedChoice::read(&state));
            let before = saved.and_then(|saved| saved.record);
            // Bound first: a match would hold the lock into its arms, and `settle` takes it.
            let picked = picked(id, &look.1, &state.known(), before.as_ref());
            match picked {
                Some(record) => Some(record),
                None => {
                    return Ok(ChooseCaptureDisplayResult {
                        status: choose_status(
                            "CAPTURE_DISPLAY_NOT_FOUND",
                            "The display is not connected; nothing was saved.",
                            display_id,
                        ),
                        snapshot: settle(app, Some(look)).ok_or("DISPLAY_LIST_FAILED: no list")?,
                    })
                }
            }
        }
        None => None,
    };
    shell_state::update_from_rust(app, |state| match record {
        Some(record) => put(state, record),
        None => {
            state.remove("selectedDisplayId");
            state.remove("captureDisplay");
            true
        }
    })?;
    let snapshot = settle(app, Some(look)).ok_or("DISPLAY_LIST_FAILED: no list")?;
    // A write from Rust re-applies nothing by itself. Said also when the value is the one that
    // was there: choosing the captured display again is how a capture that died starts over.
    note_settings_saved(app, ["selectedDisplayId"]);
    Ok(ChooseCaptureDisplayResult {
        status: choose_status(
            "CAPTURE_DISPLAY_SAVED",
            "The lights follow the chosen display.",
            display_id,
        ),
        snapshot,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::ambilight_capture::target::NativeDisplay;
    use crate::commands::shell_state::ShellStateStore;
    use serde_json::json;
    use tauri::test::MockRuntime;
    use tauri::App;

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

    /// A monitor on `port` that Windows calls `name`, captured by `handle`.
    fn monitor(name: &str, port: &str, unit: &str, handle: isize) -> ConnectedDisplay {
        ConnectedDisplay {
            old_id: format!("{name}:0:0"),
            identities: vec![DisplayIdentity {
                key: port.into(),
                model: Some("LMA1A2B".into()),
                unit: Some(unit.into()),
            }],
            native: Some(NativeDisplay::Monitor(handle)),
            info: display(port, name == "D1"),
        }
    }

    struct Desk {
        app: App<MockRuntime>,
    }

    impl Desk {
        fn new(state: Value, displays: Vec<ConnectedDisplay>) -> Self {
            let app = tauri::test::mock_app();
            app.manage(TestDisplays::new(Vec::new()));
            app.manage(DisplayState::default());
            app.manage(LightingRuntimeState::default());
            app.manage(ShellStateStore::in_memory());
            app.state::<ShellStateStore>()
                .patch(
                    state.as_object().unwrap().clone(),
                    Vec::new(),
                    None,
                    |_, _| {},
                )
                .unwrap();
            let desk = Self { app };
            // What a wait comes to; the wait itself has tests of its own.
            desk.waits(Duration::ZERO);
            desk.connect(displays);
            desk
        }

        fn waits(&self, wait: Duration) {
            self.app.state::<DisplayState>().wait_for_missing(wait);
        }

        fn connect(&self, displays: Vec<ConnectedDisplay>) {
            self.app.state::<TestDisplays>().answer_with(Ok(displays));
        }

        fn target(&self) -> CaptureTarget {
            self.app
                .state::<LightingRuntimeState>()
                .capture_target
                .read()
                .1
        }

        fn saved(&self) -> Option<SavedChoice> {
            shell_state::persisted(self.app.handle()).and_then(|state| SavedChoice::read(&state))
        }
    }

    fn chosen(port: &str, handle: isize) -> CaptureTarget {
        CaptureTarget::Chosen {
            key: port.into(),
            native: NativeDisplay::Monitor(handle),
        }
    }

    std::thread_local! {
        static LINES: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
    }

    /// By name, and by position as on macOS.
    const EITHER_WAY: [bool; 2] = [true, false];

    /// A 4K screen at 2x, 1920 points wide, right of a 1512 point one: 1.5.4 saved it as `TV:3024:0`.
    fn moved_tv() -> ConnectedDisplay {
        ConnectedDisplay {
            old_id: "TV:1512:0".into(),
            info: DisplayInfoPayload {
                x: 3024,
                width: 3840,
                height: 2160,
                scale_factor: 2.0,
                ..display("p2", false)
            },
            ..monitor("TV", "p2", "b", 2)
        }
    }

    #[test]
    fn a_choice_1_5_4_made_is_followed_and_saved_as_it_is_now() {
        EITHER_WAY.into_iter().for_each(follows_a_choice_of_1_5_4);
    }

    fn follows_a_choice_of_1_5_4(by_name: bool) {
        let desk = Desk::new(json!({ "selectedDisplayId": "TV:3024:0" }), Vec::new());
        desk.app.state::<DisplayState>().match_old_ids(by_name);
        desk.connect(vec![monitor("D1", "p1", "a", 1), moved_tv()]);
        let shown = refresh(desk.app.handle()).unwrap();
        assert_eq!(shown.capture.state, CaptureDisplayState::Chosen);
        assert!(!shown.save_failed);
        assert_eq!(desk.target(), chosen("p2", 2));
        let saved = desk.saved().unwrap();
        assert_eq!(
            (saved.old_id.as_str(), saved.key()),
            ("TV:1512:0", Some("p2"))
        );
        assert_eq!(refresh(desk.app.handle()).unwrap(), shown);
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
        let shown = refresh(app.handle()).unwrap();
        assert_eq!(shown.capture.state, CaptureDisplayState::Main);
    }
}
