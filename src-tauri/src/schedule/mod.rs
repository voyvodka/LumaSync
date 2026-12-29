//! The schedule of the lights: at a time of day they go off, or come on in Ambilight or a scene.
//! docs/architecture/light-schedule.md
//!
//! `table` decides what is due and `outputs/scheduled.rs` does it. In between is one thread, which there is only
//! once an entry is switched on.

pub(crate) mod saved;
mod table;

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};

use chrono::{DateTime, Local, Utc};
use serde::Serialize;
use serde_json::{Map, Value};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use self::saved::{read_list, Entry, Note, LIST_KEY};
use self::table::{Due, Table};
use crate::commands::lighting_mode::outputs::{
    keep_scheduled, run_scheduled, LightingOutcome, Went,
};
use crate::commands::shell_state::{self, ShellStateChanged};
use crate::lights::switch::{switch_lights, LightChoice};

/// `LightScheduleSnapshot` in `src/shared/contracts/lightSchedule.ts`.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightScheduleSnapshot {
    pub revision: u64,
    pub refused: Option<RefusedScheduleEntry>,
}

/// The same name in that contract.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefusedScheduleEntry {
    pub id: String,
    pub why: Option<Box<LightingOutcome>>,
}

#[derive(Default)]
struct State {
    table: Table,
    /// The launch is through with its own light.
    ready: bool,
    /// A save, for the thread to take over: nothing may be written where a save is told.
    next_list: Option<Vec<Entry>>,
    /// What is in the table is not in the file yet.
    unsaved: bool,
    has_thread: bool,
    /// Something was said that no wait may sleep over.
    woken: bool,
    /// How often the user chose a light.
    choices: u64,
    shown: LightScheduleSnapshot,
    over: bool,
}

#[derive(Default)]
struct Shared {
    state: Mutex<State>,
    wake: Condvar,
    /// Held from the look at what is due until it is written into what comes back, so a return never overtakes it.
    keeping: Mutex<()>,
}

/// The schedule, as the rest of the app holds it.
#[derive(Clone, Default)]
pub struct Schedule(Arc<Shared>);

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Schedule {
    fn state(&self) -> MutexGuard<'_, State> {
        locked(&self.0.state)
    }

    fn wake(&self, state: &mut State) {
        state.woken = true;
        self.0.wake.notify_all();
    }

    /// One look at the clock, and what is due by it.
    pub(crate) fn round<R: Runtime>(&self, app: &AppHandle<R>, now: DateTime<Utc>) {
        let keeping = locked(&self.0.keeping);
        let (due, choices) = {
            let mut state = self.state();
            if !state.ready || state.over {
                return;
            }
            (state.table.claim(&Local, now), state.choices)
        };
        let went = due.as_ref().and_then(|due| keep(app, due));
        drop(keeping);
        if let Some(due) = due {
            let went = went.unwrap_or_else(|| run(app, &due));
            self.settle(app, due, went, choices);
        }
        self.take_over_the_list(app, now);
    }

    fn settle<R: Runtime>(&self, app: &AppHandle<R>, due: Due, went: Went, choices: u64) {
        let mut state = self.state();
        state.unsaved = true;
        log::info!("[schedule] an entry was due: {}", said(&went));
        let refused = match went {
            Went::Waits => {
                // A light chosen by hand meanwhile stands.
                if state.choices == choices {
                    state.table.wait_with(due);
                }
                return;
            }
            Went::Refused(why) => Some(RefusedScheduleEntry {
                id: due.entry.id,
                why,
            }),
            Went::Done | Went::Overtaken => None,
        };
        show_refused(app, state, refused);
    }

    /// The list of a save since the last round, and whatever is to be saved.
    fn take_over_the_list<R: Runtime>(&self, app: &AppHandle<R>, now: DateTime<Utc>) {
        let note = {
            let mut state = self.state();
            if let Some(list) = state.next_list.take() {
                state.table.replace(list, now);
                state.unsaved = true;
            }
            std::mem::take(&mut state.unsaved).then(|| state.table.note())
        };
        if let Some(note) = note {
            write_note(app, |saved| {
                let lights = saved.lights.take();
                *saved = Note { lights, ..note };
            });
        }
    }

    fn begin_thread<R: Runtime>(&self, app: &AppHandle<R>, state: &mut State) {
        if state.has_thread || state.over || !state.ready || state.table.is_idle() {
            return;
        }
        let (schedule, app) = (self.clone(), app.clone());
        let spawned = std::thread::Builder::new()
            .name("light-schedule".into())
            .spawn(move || schedule.watch(&app));
        match spawned {
            Ok(_) => state.has_thread = true,
            Err(error) => log::warn!("[schedule] could not start its thread: {error}"),
        }
    }

    fn watch<R: Runtime>(&self, app: &AppHandle<R>) {
        loop {
            let round = || self.round(app, Utc::now());
            if catch_unwind(AssertUnwindSafe(round)).is_err() {
                log::error!("[schedule] a round broke off");
            }
            let mut state = self.state();
            while !state.woken {
                if state.over {
                    return;
                }
                state = match state.table.sleep(&Local, Utc::now()) {
                    None => self.0.wake.wait(state).unwrap_or_else(|p| p.into_inner()),
                    Some(left) => {
                        let waited = self.0.wake.wait_timeout(state, left);
                        let (mut state, timeout) = waited.unwrap_or_else(|p| p.into_inner());
                        state.woken |= timeout.timed_out();
                        state
                    }
                };
            }
            state.woken = false;
        }
    }
}

fn said(went: &Went) -> &'static str {
    match went {
        Went::Done => "done",
        Went::Waits => "waits for the lights",
        Went::Overtaken => "overtaken by a choice",
        Went::Refused(_) => "refused",
    }
}

fn show_refused<R: Runtime>(
    app: &AppHandle<R>,
    mut state: MutexGuard<'_, State>,
    refused: Option<RefusedScheduleEntry>,
) {
    if state.shown.refused.is_none() && refused.is_none() {
        return;
    }
    state.shown.revision += 1;
    state.shown.refused = refused;
    let shown = state.shown.clone();
    drop(state);
    let said = app.emit_to(
        crate::MAIN_WINDOW_LABEL,
        crate::events::LIGHT_SCHEDULE_CHANGED_EVENT,
        shown,
    );
    if let Err(error) = said {
        log::warn!("[schedule] could not tell the page: {error}");
    }
}

fn keep<R: Runtime>(app: &AppHandle<R>, due: &Due) -> Option<Went> {
    let light = due.entry.light.as_ref()?;
    keep_scheduled(app, light, due.entry.lights.as_deref())
}

/// On the schedule's own thread. Held by a lock or an app that came in between, it waits for the next round, which
/// writes it into what comes back.
fn run<R: Runtime>(app: &AppHandle<R>, due: &Due) -> Went {
    let (app, entry) = (app.clone(), due.entry.clone());
    let done = tauri::async_runtime::spawn(async move {
        match &entry.light {
            Some(light) => run_scheduled(&app, light, entry.lights.as_deref()).await,
            None => Went::Overtaken,
        }
    });
    tauri::async_runtime::block_on(done).unwrap_or_else(|error| {
        log::warn!("[schedule] an entry broke off: {error}");
        Went::Overtaken
    })
}

fn write_note<R: Runtime>(app: &AppHandle<R>, change: impl FnOnce(&mut Note)) {
    let written = shell_state::update_from_rust(app, |state| {
        let was = Note::read(state);
        let mut note = was.clone();
        change(&mut note);
        if note == was {
            return false;
        }
        note.write(state);
        true
    });
    if let Err(error) = written {
        log::warn!("[schedule] could not save when it last looked: {error}");
    }
}

fn of<R: Runtime>(app: &AppHandle<R>) -> Option<Schedule> {
    app.try_state::<Schedule>()
        .map(|schedule| schedule.inner().clone())
}

/// Before anything lights: what an app's end was still to switch as LumaSync ended is switched now.
pub fn install<R: Runtime>(app: &AppHandle<R>) {
    app.manage(Schedule::default());
    let Some(lights) =
        shell_state::persisted(app).and_then(|saved| saved.light_schedule().1.lights)
    else {
        return;
    };
    let offered = crate::lights::offers(app);
    let written = shell_state::update_from_rust(app, |state| {
        if let Err(gone) = switch_lights(state, &lights, &offered) {
            log::warn!("[schedule] a light it was to switch is gone: {gone}");
        }
        let mut note = Note::read(state);
        note.lights = None;
        note.write(state);
        true
    });
    if let Err(error) = written {
        log::warn!("[schedule] could not switch the lights it owed: {error}");
    }
}

/// Reads the list. Nothing is done before `ready`.
pub fn begin<R: Runtime>(app: &AppHandle<R>) {
    let Some(schedule) = of(app) else { return };
    let (list, note) = shell_state::persisted(app)
        .map(|saved| saved.light_schedule())
        .unwrap_or_default();
    let mut state = schedule.state();
    state.table.begin(list, note, Utc::now());
    schedule.begin_thread(app, &mut state);
}

/// The launch is through with its own light.
pub fn ready<R: Runtime>(app: &AppHandle<R>) {
    let Some(schedule) = of(app) else { return };
    let mut state = schedule.state();
    state.ready = true;
    schedule.begin_thread(app, &mut state);
}

/// The user chose a light, which stands until the next entry.
pub fn hand_choice<R: Runtime>(app: &AppHandle<R>) {
    let Some(schedule) = of(app) else { return };
    let mut state = schedule.state();
    state.choices += 1;
    if state.table.drop_waiting() {
        state.unsaved = true;
        schedule.wake(&mut state);
    }
}

/// The lights may be free again.
pub fn try_again<R: Runtime>(app: &AppHandle<R>) {
    let Some(schedule) = of(app) else { return };
    schedule.wake(&mut schedule.state());
}

pub fn left<R: Runtime>(app: &AppHandle<R>) {
    let Some(schedule) = of(app) else { return };
    schedule.state().table.is_away = true;
}

/// Before anything comes back, on the thread that heard of the return: a computer that slept did nothing at the
/// time, and what came due since is part of what comes back.
pub fn before_the_return<R: Runtime>(app: &AppHandle<R>) {
    if let Some(schedule) = of(app) {
        schedule.before_the_return(app, Utc::now());
    }
}

impl Schedule {
    fn before_the_return<R: Runtime>(&self, app: &AppHandle<R>, now: DateTime<Utc>) {
        let _keeping = locked(&self.0.keeping);
        let (due, choices) = {
            let mut state = self.state();
            let due = (state.ready && !state.over)
                .then(|| state.table.claim(&Local, now))
                .flatten();
            state.table.is_away = false;
            (due, state.choices)
        };
        let Some(due) = due else { return };
        // The lights were kept on: it runs as for somebody who is there, on the thread that may wait.
        let went = keep(app, &due).unwrap_or(Went::Waits);
        self.settle(app, due, went, choices);
        self.wake(&mut self.state());
    }
}

#[cfg(test)]
impl Schedule {
    /// `begin` and `ready` for a test that calls each round itself.
    pub(crate) fn begin_without_a_thread<R: Runtime>(&self, app: &AppHandle<R>) {
        self.state().has_thread = true;
        begin(app);
        ready(app);
    }
}

/// Before the quit puts the lights out.
pub fn quit<R: Runtime>(app: &AppHandle<R>) {
    let Some(schedule) = of(app) else { return };
    let mut state = schedule.state();
    state.over = true;
    schedule.wake(&mut state);
}

/// Every write to the settings file lands here, under its lock, so nothing below may read or write the file.
/// `state` is what it holds now.
pub fn note_saved<R: Runtime>(
    app: &AppHandle<R>,
    changed: &ShellStateChanged,
    state: &Map<String, Value>,
) {
    let named = |key: &str| {
        changed.set.contains_key(key) || changed.remove.iter().any(|removed| removed == key)
    };
    let is_new_list = named(LIST_KEY);
    if !is_new_list && !(named("scenes") && state.contains_key(LIST_KEY)) {
        return;
    }
    let Some(schedule) = of(app) else { return };
    let mut held = schedule.state();
    let list = read_list(state);
    if held.has_thread {
        held.next_list = Some(list);
    } else {
        held.table.replace(list, Utc::now());
        held.unsaved = true;
        schedule.begin_thread(app, &mut held);
    }
    schedule.wake(&mut held);
    if is_new_list {
        // Whether the entry is still there, and with that light, is for its next time to find out.
        show_refused(app, held, None);
    }
}

/// Lights an entry named under an app's light, until that gives the lights back. `None` leaves none of them.
pub(crate) fn owe_lights<R: Runtime>(app: &AppHandle<R>, lights: Option<&LightChoice>) {
    write_note(app, |note| note.lights = lights.cloned());
}

pub(crate) fn forget_owed_lights<R: Runtime>(app: &AppHandle<R>) {
    owe_lights(app, None);
}

#[tauri::command]
pub fn get_light_schedule<R: Runtime>(app: AppHandle<R>) -> LightScheduleSnapshot {
    of(&app)
        .map(|schedule| schedule.state().shown.clone())
        .unwrap_or_default()
}
