//! Create, save, delete and undo. Each reads the bridge, writes no more than it
//! has to, reads it again and reports what that second read shows.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

use log::{info, warn};
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

use super::super::super::lighting_mode::hue_driver::hue_driver_for;
use super::super::super::lighting_mode::outputs::{cancel_boot_hue_waits, release_hue_with};
use super::super::super::lighting_mode::snapshot::OutputTarget;
use super::super::super::shell_state::{self, ShellStateStore};
use super::super::state_store::{
    acquire_hue_runtime, HueRuntimeState, HueRuntimeStateStore, HueRuntimeTriggerSource,
};
use super::clip::{ids_of, Answer, Area, Bridge, Held, Unread};
use super::edit::Wanted;
use super::kept::{
    allow, choose_again, drop_area, is_chosen, keep, may_change, move_area, unchoose,
};
use super::wire::{
    HueAreaChange, HueAreaDraft, HueAreaPart, HueAreaPart::*, HueAreaUndo, HueAreaUndoOf,
};

/// What a change came to. Each command says it in its own codes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Came {
    Done,
    InPart,
    NothingToDo,
    ListChanged,
    Invalid,
    AskFirst,
    ChangedElsewhere,
    InUse,
    LightsWhileLit,
    StillLit,
    Gone,
    Expired,
    Refused,
    Full,
    BadAddress,
    Auth,
    NotReached,
    Unknown,
    NotKept,
}

#[derive(Debug)]
pub(super) struct Report {
    pub came: Came,
    pub details: Option<String>,
    /// The area as last read. Boxed: a report is an error as often as not.
    pub area: Option<Box<Area>>,
    /// The bridge's list as last read.
    pub areas: Option<Vec<Value>>,
    pub not_saved: Vec<HueAreaPart>,
    pub replaced: Option<String>,
}

impl Report {
    pub(super) fn new(came: Came, areas: Option<Vec<Value>>) -> Self {
        Self {
            came,
            details: None,
            area: None,
            areas,
            not_saved: Vec::new(),
            replaced: None,
        }
    }

    pub(super) fn saying(mut self, details: impl Into<Option<String>>) -> Self {
        self.details = details.into();
        self
    }

    fn with(mut self, area: Area) -> Self {
        self.area = Some(Box::new(area));
        self
    }

    pub(super) fn unread(why: Unread) -> Self {
        match why {
            Unread::Auth => Self::new(Came::Auth, None),
            Unread::Silent(reason) => Self::new(Came::NotReached, None).saying(reason),
        }
    }

    /// At least a part of it is on the bridge.
    fn has_landed(&self) -> bool {
        matches!(self.came, Came::Done | Came::InPart)
    }
}

/// How to take the last change back.
#[derive(Clone, Debug)]
enum Undoing {
    Create { made: Area },
    Edit { before: Area, after: Area },
    Delete { copy: Area, was_chosen: bool },
}

#[derive(Clone, Debug)]
struct Step {
    id: u64,
    /// The bridge it was made on: a deleted area must not come back on another.
    bridge: Option<String>,
    undoing: Undoing,
}

/// The changes made to areas in this session: one at a time, and the last of them.
#[derive(Default)]
pub struct HueAreaChanges {
    turn: tokio::sync::Mutex<()>,
    last: Mutex<Option<Step>>,
    made: AtomicU64,
}

impl HueAreaChanges {
    fn last(&self) -> MutexGuard<'_, Option<Step>> {
        self.last.lock().unwrap_or_else(|gone| gone.into_inner())
    }

    fn remember<R: Runtime>(&self, app: &AppHandle<R>, undoing: Undoing) {
        let id = self.made.fetch_add(1, Ordering::Relaxed) + 1;
        let bridge = paired_bridge(app);
        *self.last() = Some(Step {
            id,
            bridge,
            undoing,
        });
    }

    /// The last change, while the bridge it was made on is the paired one.
    fn step<R: Runtime>(&self, app: &AppHandle<R>) -> Option<Step> {
        let step = self.last().clone()?;
        (step.bridge == paired_bridge(app)).then_some(step)
    }

    /// The bridge is forgotten, and what was changed on it with it.
    pub fn forget(&self) {
        self.last().take();
    }

    pub(super) fn on_offer<R: Runtime>(&self, app: &AppHandle<R>) -> Option<HueAreaUndo> {
        let step = self.step(app)?;
        let (of, area) = match &step.undoing {
            Undoing::Create { made } => (HueAreaUndoOf::Create, made),
            Undoing::Edit { after, .. } => (HueAreaUndoOf::Edit, after),
            Undoing::Delete { copy, .. } => (HueAreaUndoOf::Delete, copy),
        };
        Some(HueAreaUndo {
            id: step.id,
            of,
            area_id: area.id.clone(),
            area_name: area.name.clone(),
        })
    }
}

fn paired_bridge<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    let id = shell_state::persisted(app)?.saved_hue_bridge_id()?;
    Some(id.to_ascii_lowercase())
}

/// This app streams to the area, starts to, or is bringing its stream back. A first
/// start has no stream to name its area by: it is the chosen one.
pub(super) fn is_ours<R: Runtime>(app: &AppHandle<R>, area_id: &str) -> bool {
    let is_starting = || {
        let store = app.state::<HueRuntimeStateStore>();
        let state = acquire_hue_runtime(&store.runtime).state.clone();
        state == HueRuntimeState::Starting && chosen_is(app, area_id)
    };
    hue_driver_for(app).stream_area_id().as_deref() == Some(area_id) || is_starting()
}

fn chosen_is<R: Runtime>(app: &AppHandle<R>, area_id: &str) -> bool {
    app.state::<ShellStateStore>()
        .with_state(|state| state.is_some_and(|state| is_chosen(state, area_id)))
}

/// Why nothing of a write is on the bridge: what the write was answered.
fn came_to_nothing(answers: Vec<Answer>) -> (Came, Option<String>) {
    let mut came = Came::Refused;
    let mut said = Vec::new();
    for answer in answers {
        match answer {
            Answer::Took { words, .. } => said
                .push(words.unwrap_or_else(|| "It said yes, and has nothing of it.".to_string())),
            Answer::Refused(why) => said.push(why),
            Answer::Full => came = Came::Full,
            Answer::Auth => came = Came::Auth,
            Answer::Silent(why) => {
                came = Came::NotReached;
                said.push(why);
            }
        }
    }
    (came, (!said.is_empty()).then(|| said.join("; ")))
}

/// The bridge could not be read after a write. A clear no needs no second word.
fn unread_after(answers: Vec<Answer>, why: Unread) -> Report {
    let was_refused = answers
        .iter()
        .all(|answer| matches!(answer, Answer::Refused(_) | Answer::Full | Answer::Auth));
    if was_refused {
        let (came, details) = came_to_nothing(answers);
        return Report::new(came, None).saying(details);
    }
    match why {
        Unread::Auth => Report::new(Came::Auth, None),
        Unread::Silent(reason) => Report::new(Came::Unknown, None).saying(reason),
    }
}

pub(super) struct Work<'a, R: Runtime> {
    pub app: &'a AppHandle<R>,
    pub bridge: Bridge,
}

impl<R: Runtime> Work<'_, R> {
    fn changes(&self) -> tauri::State<'_, HueAreaChanges> {
        self.app.state::<HueAreaChanges>()
    }

    async fn keep(
        &self,
        edit: impl FnOnce(&mut serde_json::Map<String, Value>) -> bool + Send + 'static,
    ) -> Result<(), String> {
        let kept = keep(self.app, edit).await;
        if let Err(error) = &kept {
            warn!("[hue-areas] the settings were not written: {error}");
        }
        kept
    }

    // -----------------------------------------------------------------------
    // Create
    // -----------------------------------------------------------------------

    pub(super) async fn create(&self, draft: &HueAreaDraft, seen: &[String]) -> Report {
        let wanted = match Wanted::new_area(draft) {
            Ok(wanted) => wanted,
            Err(field) => return Report::new(Came::Invalid, None).saying(field),
        };
        let changes = self.changes();
        let _turn = changes.turn.lock().await;
        let before = match self.bridge.areas().await {
            Ok(areas) => areas,
            Err(why) => return Report::unread(why),
        };
        if ids_of(&before).iter().any(|id| !seen.contains(id)) {
            return Report::new(Came::ListChanged, Some(before));
        }
        let report = self.make(&wanted, &before).await;
        if let Some(made) = report.area.clone() {
            let id = made.id.clone();
            let _ = self.keep(move |state| allow(state, &id)).await;
            changes.remember(self.app, Undoing::Create { made: *made });
        }
        report
    }

    /// Makes the area and finds it again. `area` is set only where there is one.
    async fn make(&self, wanted: &Wanted, before: &[Value]) -> Report {
        let known = ids_of(before);
        let answer = self.bridge.make_area(&wanted.new_body()).await;
        let after = match self.bridge.areas().await {
            Ok(areas) => areas,
            Err(why) => return unread_after(vec![answer], why),
        };
        let given = match &answer {
            Answer::Took { id: Some(id), .. } => Some(id.clone()),
            _ => None,
        };
        let is_new = |area: &Area| !known.contains(&area.id);
        // Without an id in the answer, or without an answer: the new one of that
        // name with those lights.
        let made = given
            .and_then(|id| Area::find(&after, &id))
            .filter(is_new)
            .or_else(|| {
                let areas = after.iter().map(Area::read);
                let mut like_it = areas.filter(|area| {
                    is_new(area) && wanted.missing_in(area, &[Name, Lights]).is_empty()
                });
                like_it.next()
            });
        let Some(made) = made else {
            let (came, details) = came_to_nothing(vec![answer]);
            return Report::new(came, Some(after)).saying(details);
        };
        let not_saved = wanted.missing_in(&made, &[Name, Lights, Places]);
        let came = if not_saved.is_empty() {
            Came::Done
        } else {
            Came::InPart
        };
        info!("[hue-areas] made {} ({came:?})", made.id);
        Report {
            not_saved,
            ..Report::new(came, Some(after)).with(made)
        }
    }

    // -----------------------------------------------------------------------
    // Save
    // -----------------------------------------------------------------------

    pub(super) async fn save(
        &self,
        area_id: &str,
        revision: &str,
        change: &HueAreaChange,
    ) -> Report {
        let changes = self.changes();
        let _turn = changes.turn.lock().await;
        let (areas, area) = match self.read_for_change(area_id, revision, true).await {
            Ok(found) => found,
            Err(report) => return report,
        };
        let wanted = match Wanted::after(&area, change) {
            Ok(wanted) => wanted,
            Err(field) => {
                return Report::new(Came::Invalid, Some(areas))
                    .with(area)
                    .saying(field)
            }
        };
        let report = self.write_edit(&area, &wanted, areas).await;
        if let (true, Some(after)) = (report.has_landed(), report.area.clone()) {
            changes.remember(
                self.app,
                Undoing::Edit {
                    before: area,
                    after: *after,
                },
            );
        }
        report
    }

    /// The area as it is now, if it may be changed and is still the one the user saw.
    async fn read_for_change(
        &self,
        area_id: &str,
        revision: &str,
        asks: bool,
    ) -> Result<(Vec<Value>, Area), Report> {
        let areas = self.bridge.areas().await.map_err(Report::unread)?;
        let Some(area) = Area::find(&areas, area_id) else {
            let id = area_id.to_string();
            let _ = self.keep(move |state| drop_area(state, &id)).await;
            return Err(Report::new(Came::Gone, Some(areas)));
        };
        let stopped_by = if area.is_streamed && !is_ours(self.app, area_id) {
            Came::InUse
        } else if asks && !may_change(self.app, area_id) {
            Came::AskFirst
        } else if area.revision() != revision {
            Came::ChangedElsewhere
        } else {
            return Ok((areas, area));
        };
        Err(Report::new(stopped_by, Some(areas)).with(area))
    }

    /// Writes what `wanted` has and `area` has not, the name apart from the lights.
    async fn write_edit(&self, area: &Area, wanted: &Wanted, areas: Vec<Value>) -> Report {
        let mut asked = wanted.missing_in(area, &[Name, Lights, Places]);
        if asked.is_empty() {
            return Report::new(Came::NothingToDo, Some(areas)).with(area.clone());
        }
        if asked.contains(&Lights) {
            if is_ours(self.app, &area.id) {
                return Report::new(Came::LightsWhileLit, Some(areas)).with(area.clone());
            }
            if !asked.contains(&Places) {
                asked.push(Places);
            }
        }
        let mut answers = Vec::new();
        if asked.contains(&Name) {
            answers.push(self.bridge.change_area(&area.id, &wanted.name_body()).await);
        }
        // A bridge that has gone silent is not asked again: the read waits for it anyway.
        let is_silent = matches!(answers.last(), Some(Answer::Silent(_)));
        if asked.contains(&Places) && !is_silent {
            answers.push(
                self.bridge
                    .change_area(&area.id, &wanted.lights_body())
                    .await,
            );
        }
        let after = match self.bridge.areas().await {
            Ok(areas) => areas,
            Err(why) => return unread_after(answers, why),
        };
        let Some(now) = Area::find(&after, &area.id) else {
            return Report::new(Came::Gone, Some(after));
        };
        let not_saved = wanted.missing_in(&now, &asked);
        let (came, details) = if not_saved.is_empty() {
            (Came::Done, None)
        } else {
            let (came, details) = came_to_nothing(answers);
            // An added light that did not come has no place to compare, so `Lights`
            // missing is enough for nothing of the second write to be there.
            let is_all = asked.iter().all(|part| {
                not_saved.contains(part) || (*part == Places && not_saved.contains(&Lights))
            });
            (if is_all { came } else { Came::InPart }, details)
        };
        info!("[hue-areas] saved {} ({came:?}, {asked:?})", area.id);
        Report {
            not_saved,
            ..Report::new(came, Some(after)).with(now).saying(details)
        }
    }

    // -----------------------------------------------------------------------
    // Delete
    // -----------------------------------------------------------------------

    pub(super) async fn delete(&self, area_id: &str, revision: &str) -> Report {
        let changes = self.changes();
        let _turn = changes.turn.lock().await;
        let (report, deleted) = self.remove(area_id, revision, true).await;
        if let Some((copy, was_chosen)) = deleted {
            changes.remember(self.app, Undoing::Delete { copy, was_chosen });
        }
        report
    }

    /// The area as it was, once it is gone, and whether it was the chosen one.
    async fn remove(
        &self,
        area_id: &str,
        revision: &str,
        asks: bool,
    ) -> (Report, Option<(Area, bool)>) {
        let area = match self.read_for_change(area_id, revision, asks).await {
            Ok((_, area)) => area,
            Err(report) => return (report, None),
        };
        let copy = if is_ours(self.app, area_id) {
            match self.let_go_of(area_id, revision).await {
                Ok(copy) => copy,
                Err(report) => return (report, None),
            }
        } else {
            area
        };
        let was_chosen = chosen_is(self.app, area_id);
        if was_chosen {
            // Before the delete, so that no start finds the area while it goes.
            cancel_boot_hue_waits(self.app, "the area is being deleted");
            let id = area_id.to_string();
            let _ = self.keep(move |state| unchoose(state, &id)).await;
        }
        let answer = self.bridge.delete_area(area_id).await;
        let after = match self.bridge.areas().await {
            Ok(areas) => areas,
            Err(why) => {
                let report = unread_after(vec![answer], why);
                if report.came != Came::Unknown {
                    self.keep_chosen(area_id, was_chosen).await;
                }
                return (report, None);
            }
        };
        if let Some(still) = Area::find(&after, area_id) {
            self.keep_chosen(area_id, was_chosen).await;
            let (came, details) = came_to_nothing(vec![answer]);
            return (
                Report::new(came, Some(after)).with(still).saying(details),
                None,
            );
        }
        let id = area_id.to_string();
        let _ = self.keep(move |state| drop_area(state, &id)).await;
        info!("[hue-areas] deleted {area_id}");
        (
            Report::new(Came::Done, Some(after)),
            Some((copy, was_chosen)),
        )
    }

    async fn keep_chosen(&self, area_id: &str, was_chosen: bool) {
        if was_chosen {
            let id = area_id.to_string();
            let _ = self.keep(move |state| choose_again(state, &id)).await;
        }
    }

    /// Hue leaves the running mode, and the area is read once more: the copy an undo
    /// is made from is of the moment before the delete.
    async fn let_go_of(&self, area_id: &str, revision: &str) -> Result<Area, Report> {
        let still_lit = |areas, why: String| Report::new(Came::StillLit, areas).saying(why);
        match release_hue_with(self.app, HueRuntimeTriggerSource::DeviceSurface).await {
            Ok(result) if result.outcome.stop_failed.contains(&OutputTarget::Hue) => {
                return Err(still_lit(
                    None,
                    "The stream did not confirm its end.".into(),
                ));
            }
            Ok(_) if is_ours(self.app, area_id) => {
                return Err(still_lit(None, "Hue was started again meanwhile.".into()));
            }
            Ok(_) => {}
            Err(error) => return Err(still_lit(None, error)),
        }
        let (areas, area) = self.read_for_change(area_id, revision, false).await?;
        if area.is_streamed {
            let why = "The bridge still reports a stream.".into();
            return Err(still_lit(Some(areas), why).with(area));
        }
        Ok(area)
    }

    // -----------------------------------------------------------------------
    // Undo
    // -----------------------------------------------------------------------

    pub(super) async fn undo(&self, id: u64) -> Report {
        let changes = self.changes();
        let _turn = changes.turn.lock().await;
        let step = changes.step(self.app).filter(|step| step.id == id);
        let Some(step) = step else {
            return Report::new(Came::Expired, None);
        };
        let report = match step.undoing {
            Undoing::Create { made } => self.remove(&made.id, &made.revision(), false).await.0,
            Undoing::Edit { before, after } => self.put_back(&before, &after).await,
            Undoing::Delete { copy, was_chosen } => self.make_again(copy, was_chosen).await,
        };
        let is_over = report.has_landed()
            || matches!(
                report.came,
                Came::NothingToDo | Came::ChangedElsewhere | Came::Gone | Came::NotKept
            );
        if is_over {
            changes.last().take();
        }
        report
    }

    async fn put_back(&self, before: &Area, after: &Area) -> Report {
        let found = self
            .read_for_change(&after.id, &after.revision(), false)
            .await;
        match found {
            Ok((areas, now)) => {
                let wanted = Wanted::back_to(before, &now);
                self.write_edit(&now, &wanted, areas).await
            }
            Err(report) => report,
        }
    }

    async fn make_again(&self, copy: Area, was_chosen: bool) -> Report {
        let before = match self.bridge.areas().await {
            Ok(areas) => areas,
            Err(why) => return Report::unread(why),
        };
        let wanted = Wanted::like(&copy);
        let mut report = self.make(&wanted, &before).await;
        let Some(made) = report.area.clone() else {
            return report;
        };
        let (old, new) = (copy.id.clone(), made.id.clone());
        if copy.lights.iter().any(|light| light.balance().is_some()) {
            self.give_balance_back(&copy, &made, &wanted, &mut report)
                .await;
        }
        let ids = (old.clone(), new.clone());
        let moved = self.keep(move |state| {
            move_area(state, &ids.0, &ids.1);
            if was_chosen {
                choose_again(state, &ids.1);
            }
            true
        });
        if let Err(error) = moved.await {
            report.came = Came::NotKept;
            report.details = Some(error);
        }
        report.replaced = Some(old);
        report
    }

    /// A new area is made with every light at its full share; the shares go in a
    /// write of their own.
    async fn give_balance_back(
        &self,
        copy: &Area,
        made: &Area,
        wanted: &Wanted,
        report: &mut Report,
    ) {
        let with_share = |light: &Held| {
            let mut light = light.clone();
            let share = copy.light(&light.service_id).and_then(Held::balance);
            if let Some(share) = share {
                light.entry["equalization_factor"] = share.into();
            }
            light
        };
        let mut balanced = Wanted::like(made);
        balanced.lights = made.lights.iter().map(with_share).collect();
        let answer = self
            .bridge
            .change_area(&made.id, &balanced.lights_body())
            .await;
        let after = self.bridge.areas().await.ok();
        let now = after.as_ref().and_then(|areas| Area::find(areas, &made.id));
        let Some(now) = now else {
            report.not_saved.push(Balance);
            report.came = Came::InPart;
            return;
        };
        let missing = wanted.missing_in(&now, &[Name, Lights, Places, Balance]);
        if missing.contains(&Balance) {
            report.details = came_to_nothing(vec![answer]).1;
        }
        report.came = if missing.is_empty() {
            Came::Done
        } else {
            Came::InPart
        };
        report.not_saved = missing;
        report.areas = after;
        report.area = Some(Box::new(now));
    }
}
