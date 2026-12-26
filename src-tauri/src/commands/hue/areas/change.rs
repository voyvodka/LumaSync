//! Create, save, delete and undo. Each reads the bridge, writes no more than it
//! has to, reads it again and reports what that second read shows.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

use log::{info, warn};
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

use super::super::super::lighting_mode::hue_driver::hue_driver_for;
use super::super::super::lighting_mode::outputs::{
    cancel_boot_hue_waits, change_area_with_hue_let_go, mode_is_on_hue, release_hue_of_its_area,
};
use super::super::super::lighting_mode::snapshot::OutputTarget;
use super::super::super::shell_state::{self, ShellStateStore};
use super::super::state_store::{HueRuntimeStateStore, StartsHeldOff};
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
    /// What was sent may be done all the same, or be done yet.
    is_open: bool,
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
            is_open: false,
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

    /// Of an area that was ours a moment ago: the bridge did not hear the end of our stream, or not yet.
    fn or_still_lit(self) -> Self {
        if self.came != Came::InUse {
            return self;
        }
        Self {
            came: Came::StillLit,
            ..self.saying("The bridge still reports a stream.".to_string())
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
    Create {
        made: Area,
    },
    /// `back` is the area as it was, but for what somebody else changed as we saved.
    Edit {
        back: Area,
        after: Area,
    },
    /// The delete was seen, or may have come through unseen: the undo looks first.
    Delete {
        copy: Area,
        was_chosen: bool,
        /// The areas there were when it was first sent to be made again, if nobody saw
        /// what came of that.
        tried_beside: Option<Vec<String>>,
    },
}

#[derive(Clone, Debug)]
struct Step {
    id: u64,
    /// The bridge it was made on: a deleted area must not come back on another.
    bridge: Option<String>,
    undoing: Undoing,
}

/// A delete that was sent, and nobody saw the end of.
struct Unseen {
    bridge: Option<String>,
    area_id: String,
    was_chosen: bool,
}

/// The changes made to areas in this session: one at a time, and the last of them.
#[derive(Default)]
pub struct HueAreaChanges {
    turn: tokio::sync::Mutex<()>,
    last: Mutex<Option<Step>>,
    unseen: Mutex<Option<Unseen>>,
    made: AtomicU64,
}

impl HueAreaChanges {
    fn last(&self) -> MutexGuard<'_, Option<Step>> {
        self.last.lock().unwrap_or_else(|gone| gone.into_inner())
    }

    fn unseen(&self) -> MutexGuard<'_, Option<Unseen>> {
        self.unseen.lock().unwrap_or_else(|gone| gone.into_inner())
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
        self.unseen().take();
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

/// This app streams to the area, starts to, or is bringing its stream back.
pub(super) fn is_ours<R: Runtime>(app: &AppHandle<R>, area_id: &str) -> bool {
    hue_driver_for(app).stream_area_id().as_deref() == Some(area_id)
        || app.state::<HueRuntimeStateStore>().is_opening(area_id)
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
    if answers.iter().all(Answer::is_a_no) {
        let (came, details) = came_to_nothing(answers);
        return Report::new(came, None).saying(details);
    }
    let report = match why {
        Unread::Auth => Report::new(Came::Auth, None),
        Unread::Silent(reason) => Report::new(Came::Unknown, None).saying(reason),
    };
    Report {
        is_open: true,
        ..report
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

    /// The list before a change.
    async fn list(&self) -> Result<Vec<Value>, Report> {
        let areas = self.bridge.areas().await.map_err(Report::unread)?;
        self.settle(&areas).await;
        Ok(areas)
    }

    /// What became of a delete nobody saw the end of, by a list read since.
    async fn settle(&self, areas: &[Value]) {
        let Some(unseen) = self.changes().unseen().take() else {
            return;
        };
        if unseen.bridge != paired_bridge(self.app) {
            return;
        }
        if Area::find(areas, &unseen.area_id).is_some() {
            // It was never gone, so there is nothing to take back.
            self.changes().last().take_if(|step| match &step.undoing {
                Undoing::Delete { copy, .. } => copy.id == unseen.area_id,
                _ => false,
            });
            self.keep_chosen(&unseen.area_id, unseen.was_chosen).await;
        } else {
            let _ = self
                .keep(move |state| drop_area(state, &unseen.area_id))
                .await;
        }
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
        let before = match self.list().await {
            Ok(areas) => areas,
            Err(report) => return report,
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
            let is_open = matches!(answer, Answer::Silent(_));
            let (came, details) = came_to_nothing(vec![answer]);
            return Report {
                is_open,
                ..Report::new(came, Some(after)).saying(details)
            };
        };
        info!("[hue-areas] made {}", made.id);
        Self::report_made(wanted, made, after)
    }

    fn report_made(wanted: &Wanted, made: Area, after: Vec<Value>) -> Report {
        let not_saved = wanted.missing_in(&made, &[Name, Lights, Places, Relay]);
        let came = if not_saved.is_empty() {
            Came::Done
        } else {
            Came::InPart
        };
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
            let (name, lights) = wanted.traces_in(&area, &after);
            let mut back = area;
            if name.is_foreign {
                back.name = after.name.clone();
            }
            // The list goes whole: there is no taking ours back beside theirs.
            if lights.is_foreign {
                back.lights = after.lights.clone();
            }
            if name.is_ours || (lights.is_ours && !lights.is_foreign) {
                let after = *after;
                changes.remember(self.app, Undoing::Edit { back, after });
            } else {
                changes.last().take();
            }
        }
        report
    }

    /// Somebody else has deleted it.
    async fn gone(&self, area_id: &str, areas: Vec<Value>) -> Report {
        let id = area_id.to_string();
        let _ = self.keep(move |state| drop_area(state, &id)).await;
        Report::new(Came::Gone, Some(areas))
    }

    /// The area as it is now, if it may be changed and is still the one the user saw.
    async fn read_for_change(
        &self,
        area_id: &str,
        revision: &str,
        asks: bool,
    ) -> Result<(Vec<Value>, Area), Report> {
        let areas = self.list().await?;
        let Some(area) = Area::find(&areas, area_id) else {
            return Err(self.gone(area_id, areas).await);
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

    /// Writes what `wanted` has and `area` has not. Lights that come or go make this app let go of an area
    /// it lights, for as long as that takes.
    async fn write_edit(&self, area: &Area, wanted: &Wanted, areas: Vec<Value>) -> Report {
        let store = self.app.state::<HueRuntimeStateStore>();
        let mut starts_wait = None;
        if wanted.missing_in(area, &[Lights]).contains(&Lights) {
            // Over both writes, so that no start takes the area between them.
            starts_wait = Some(store.hold_starts_off().await);
            if is_ours(self.app, &area.id) {
                // The lighting's turn comes first: a start may hold it, and wait for this.
                drop(starts_wait);
                let change = self.write_let_go(area, wanted);
                return change_area_with_hue_let_go(self.app, &area.id, change)
                    .await
                    .unwrap_or_else(|why| Report::new(Came::StillLit, None).saying(why));
            }
        }
        self.write(area, wanted, areas, starts_wait).await
    }

    /// `write_edit` once Hue is off the area. It is read again first: letting go takes a while.
    async fn write_let_go(&self, area: &Area, wanted: &Wanted) -> Report {
        let revision = area.revision();
        let (areas, now) = match self.read_for_change(&area.id, &revision, false).await {
            Ok(read) => read,
            Err(report) => return report.or_still_lit(),
        };
        let store = self.app.state::<HueRuntimeStateStore>();
        let starts_wait = store.hold_starts_off().await;
        if is_ours(self.app, &area.id) {
            let why = "Hue was started again meanwhile.".to_string();
            return Report::new(Came::StillLit, Some(areas))
                .with(now)
                .saying(why);
        }
        let wanted = wanted.clone().over(&now);
        self.write(&now, &wanted, areas, Some(starts_wait)).await
    }

    /// The name goes apart from the lights.
    async fn write(
        &self,
        area: &Area,
        wanted: &Wanted,
        areas: Vec<Value>,
        starts_wait: Option<StartsHeldOff<'_>>,
    ) -> Report {
        let mut asked = wanted.missing_in(area, &[Name, Lights, Places]);
        if asked.is_empty() {
            return Report::new(Came::NothingToDo, Some(areas)).with(area.clone());
        }
        if asked.contains(&Lights) && !asked.contains(&Places) {
            asked.push(Places);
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
        drop(starts_wait);
        let after = match self.bridge.areas().await {
            Ok(areas) => areas,
            Err(why) => return unread_after(answers, why),
        };
        let Some(now) = Area::find(&after, &area.id) else {
            return self.gone(&area.id, after).await;
        };
        let not_saved = wanted.missing_in(&now, &asked);
        let (came, details) = if not_saved.is_empty() {
            (Came::Done, None)
        } else {
            let (came, details) = came_to_nothing(answers);
            let (name, lights) = wanted.traces_in(area, &now);
            let is_nothing = !name.is_ours && !lights.is_ours;
            (if is_nothing { came } else { Came::InPart }, details)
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
            let tried_beside = None;
            changes.remember(
                self.app,
                Undoing::Delete {
                    copy,
                    was_chosen,
                    tried_beside,
                },
            );
        }
        report
    }

    /// The area as it was, once it is gone or may be, and whether it was the chosen one.
    async fn remove(
        &self,
        area_id: &str,
        revision: &str,
        asks: bool,
    ) -> (Report, Option<(Area, bool)>) {
        let mut copy = match self.read_for_change(area_id, revision, asks).await {
            Ok((_, area)) => area,
            Err(report) => return (report, None),
        };
        let store = self.app.state::<HueRuntimeStateStore>();
        let mut has_let_go = false;
        let starts_wait = loop {
            let starts_wait = store.hold_starts_off().await;
            // The release took Hue out of the mode: a press since has put it back, started or not.
            let is_wanted_again = has_let_go && mode_is_on_hue(self.app);
            if !is_ours(self.app, area_id) && !is_wanted_again {
                break starts_wait;
            }
            // The release waits for the lighting's turn, which a start may hold.
            drop(starts_wait);
            if has_let_go {
                let why = "Hue was switched on again meanwhile.".to_string();
                return (Report::new(Came::StillLit, None).saying(why), None);
            }
            copy = match self.let_go_of(area_id, revision).await {
                Ok(copy) => copy,
                Err(report) => return (report, None),
            };
            has_let_go = true;
        };
        let was_chosen = chosen_is(self.app, area_id);
        if was_chosen {
            // Before the delete, so that no start finds the area while it goes.
            cancel_boot_hue_waits(self.app, "the area is being deleted");
            let id = area_id.to_string();
            let _ = self.keep(move |state| unchoose(state, &id)).await;
        }
        let answer = self.bridge.delete_area(area_id).await;
        drop(starts_wait);
        let after = match self.bridge.areas().await {
            Ok(areas) => areas,
            Err(why) => {
                let report = unread_after(vec![answer], why);
                if !report.is_open {
                    self.keep_chosen(area_id, was_chosen).await;
                    return (report, None);
                }
                *self.changes().unseen() = Some(Unseen {
                    bridge: paired_bridge(self.app),
                    area_id: area_id.to_string(),
                    was_chosen,
                });
                return (report, Some((copy, was_chosen)));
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
        match release_hue_of_its_area(self.app).await {
            Ok(result) if result.outcome.stop_failed.contains(&OutputTarget::Hue) => {
                return Err(still_lit(
                    None,
                    "The stream did not confirm its end.".into(),
                ));
            }
            Ok(_) => {}
            Err(error) => return Err(still_lit(None, error)),
        }
        match self.read_for_change(area_id, revision, false).await {
            Ok((_, area)) => Ok(area),
            Err(report) => Err(report.or_still_lit()),
        }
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
            Undoing::Edit { back, after } => self.put_back(&back, &after).await,
            Undoing::Delete {
                copy,
                was_chosen,
                mut tried_beside,
            } => {
                let report = self.make_again(&copy, was_chosen, &mut tried_beside).await;
                if let Some(step) = changes.last().as_mut() {
                    step.undoing = Undoing::Delete {
                        copy,
                        was_chosen,
                        tried_beside,
                    };
                }
                report
            }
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

    async fn put_back(&self, back: &Area, after: &Area) -> Report {
        let found = self
            .read_for_change(&after.id, &after.revision(), false)
            .await;
        match found {
            Ok((areas, now)) => {
                let wanted = Wanted::back_to(back, &now);
                self.write_edit(&now, &wanted, areas).await
            }
            Err(report) => report,
        }
    }

    async fn make_again(
        &self,
        copy: &Area,
        was_chosen: bool,
        tried_beside: &mut Option<Vec<String>>,
    ) -> Report {
        let before = match self.list().await {
            Ok(areas) => areas,
            Err(report) => return report,
        };
        // The delete never came through, and `list` has chosen it again.
        if let Some(area) = Area::find(&before, &copy.id) {
            return Report::new(Came::Done, Some(before)).with(area);
        }
        let wanted = Wanted::like(copy);
        // An earlier try whose end nobody saw may have made it.
        let made_before = tried_beside.as_ref().and_then(|known| {
            let mut areas = before.iter().map(Area::read);
            areas.find(|area| {
                !known.contains(&area.id) && wanted.missing_in(area, &[Name, Lights]).is_empty()
            })
        });
        let mut report = match made_before {
            Some(made) => Self::report_made(&wanted, made, before),
            None => {
                let report = self.make(&wanted, &before).await;
                if report.is_open {
                    tried_beside.get_or_insert_with(|| ids_of(&before));
                }
                report
            }
        };
        let Some(made) = report.area.clone() else {
            return report;
        };
        let (old, new) = (copy.id.clone(), made.id.clone());
        if copy.lights.iter().any(|light| light.balance().is_some()) {
            self.give_balance_back(copy, &made, &wanted, &mut report)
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
        let missing = wanted.missing_in(&now, &[Name, Lights, Places, Balance, Relay]);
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
