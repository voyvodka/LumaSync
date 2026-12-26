//! What each light with a thread of its own is told: when it is lit, and how it is left. Settled from what
//! runs and what was said, never from a list of places that end a mode. Nothing here waits for a light.
//! No row of the list reaches one yet. docs/architecture/lighting-transaction.md, "What a light with a
//! thread of its own is told".

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;

use lights::driver::End;
use lights::life::Want;
use lights::rounding::Rounding;

use super::config::SolidColorPayload;
use super::painting::lights_of;
use super::worker::{Area, HostedSpec};
use crate::commands::led_calibration::LedCalibrationConfig;
use crate::commands::led_output::{ColorCorrectionConfig, EncoderPlan};
use crate::lights::host::{Drawn, Hosted, Parts, Wish};

/// What a write of the lights' rows names when it changed anything a light is driven by, for
/// `note_settings_saved`. Never for a name, or for what a light said of itself.
pub(crate) const LIGHT_ROWS_CHANGED: &str = "lights:rows";

/// One that this build drives, as the list has it.
#[derive(Clone)]
pub(crate) struct DrivenLight {
    pub id: String,
    pub on: bool,
    /// Off puts it back to what it was, where another goes dark.
    pub restores: bool,
    pub light: Arc<Hosted>,
    pub area: Area,
}

impl DrivenLight {
    /// The user switched it off, or all of them.
    fn off(&self) -> Want {
        Want::Left(if self.restores {
            End::PutBack
        } else {
            End::Dark
        })
    }

    /// What the worker of the run `source` draws for it by.
    pub(super) fn for_worker(self, source: u64) -> HostedSpec {
        HostedSpec {
            light: self.light,
            source,
            area: self.area,
        }
    }

    /// Its LEDs along the screen, as many as it said last.
    pub(super) fn layout(&self) -> Option<LedCalibrationConfig> {
        let facts = self.light.facts();
        self.area.layout(facts.map(|facts| facts.shape.zones()))
    }

    /// A worker that has `spec` draws for this one, where it is. Whether it is on is none of its business.
    pub(super) fn is_drawn_by(&self, spec: &HostedSpec) -> bool {
        Arc::ptr_eq(&self.light, &spec.light) && self.area == spec.area
    }
}

/// What a run shows that has no worker to draw for the lights: the whole choice, asked for each of them.
#[derive(Clone)]
pub(crate) struct Still {
    payload: SolidColorPayload,
    correction: ColorCorrectionConfig,
}

impl std::fmt::Debug for Still {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.payload.fmt(f)
    }
}

impl Still {
    pub(crate) fn new(payload: SolidColorPayload, correction: &ColorCorrectionConfig) -> Self {
        Self {
            payload,
            correction: correction.clone(),
        }
    }

    /// The colour of all, or the light's own, as the strips and Hue have it. The correction is worked out here, so
    /// that a drag costs nothing where there is no such light. Its own are laid out by the light: how many zones it
    /// has may not be known yet, and it can come on long after the colour was chosen.
    fn of(&self, light: &DrivenLight) -> Drawn {
        let SolidColorPayload { r, g, b, .. } = self.payload;
        let plan = EncoderPlan::new(&self.correction);
        let colour = plan.correct_precise([r, g, b].map(f32::from));
        let parts = self.payload.paints(&light.id).then(|| {
            let (payload, id) = (self.payload.clone(), light.id.clone());
            Parts(Arc::new(move |zones| {
                let parts = payload.colours(&id, zones).unwrap_or_default();
                lights_of(&parts, |rgb| plan.correct_precise(rgb.map(f32::from)))
            }))
        });
        Drawn {
            parts,
            ..plain(colour, self.payload.brightness.clamp(0.0, 1.0))
        }
    }
}

fn plain(colour: [f32; 3], level: f32) -> Drawn {
    Drawn {
        light: vec![colour],
        fills: true,
        level,
        rounding: Rounding::Drawn,
        ..Drawn::default()
    }
}

/// Why nothing runs from here on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Said {
    /// The user switched the lights off.
    Off,
    /// The user went away, or an app has the lights off.
    Paused,
    /// The light of an app is over that ran over lights which were off.
    Ended,
}

/// Which lights what runs is for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Shown {
    All,
    /// A test that names its lights.
    Only(Vec<String>),
}

/// What runs. Each start of a run has a number, and a light takes the pictures of the one it was told.
#[derive(Clone, Debug)]
pub(crate) struct Run {
    pub source: u64,
    pub shown: Shown,
    /// Nobody chose it for the lights: a test, what is set on the screen, or the light of an app over lights
    /// that were off.
    pub borrowed: bool,
    /// Solid: nobody draws for the lights, and one that is lit is given this.
    pub still: Option<Still>,
}

/// The user chose it, so a light that somebody else took is taken back.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Press {
    All,
    One(String),
}

struct Row {
    light: DrivenLight,
    /// Its last word. `None` for one that had none yet: what becomes of what an earlier run of the app left
    /// on it is the first turn's to say, which may light it, and until then its thread does nothing.
    want: Option<Want>,
    /// The run it was told last.
    source: u64,
    /// What it was told before a borrowed run lit it, where it goes back to that: a pause, or an Off it has
    /// not heard yet. What was saved of it is from before that Off, so put back it would come on.
    back_to: Option<Want>,
    /// The request that chose it, until it was told so.
    pressed: Option<u64>,
    /// It blinks, and takes the pictures of this source in place of the run's. The rest here stays what the
    /// light is told as soon as that is over.
    blink: Option<u64>,
}

/// The sources of blinks, far from any run's.
const BLINKS: u64 = 1 << 63;

/// How bright a blink is, as one of a strip.
const BLINK_LEVEL: f32 = 0.5;

/// What a light is given while it blinks, white or dark.
pub(crate) fn blink_picture(white: bool) -> Drawn {
    Drawn {
        cut: true,
        ahead: true,
        ..plain([f32::from(u8::from(white)); 3], BLINK_LEVEL)
    }
}

/// Why a light does not blink.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum NoBlink {
    /// There is no such light, or the app quits.
    NotThere,
    /// It blinks already.
    Blinks,
}

/// One light that blinks, beside whatever runs. Dropped, the light is given what the run wants of it.
pub(crate) struct Blinking {
    driven: Arc<Driven>,
    id: String,
    source: u64,
    pub light: Arc<Hosted>,
}

impl Blinking {
    /// Paints it white or dark. `false`: it was told something else since, and the blink is over.
    pub(crate) fn shows(&self, white: bool) -> bool {
        let told = self.driven.lock();
        if told.blinks_at(self).is_none() {
            return false;
        }
        let slot = &self.light.slot;
        slot.put(self.source, &mut blink_picture(white));
        true
    }
}

impl Drop for Blinking {
    fn drop(&mut self) {
        let mut told = self.driven.lock();
        let Some(at) = told.blinks_at(self) else {
            return;
        };
        let row = &mut told.rows[at];
        row.blink = None;
        if let (Some(want), source) = (row.want, row.source) {
            let wish = told.next_wish(want, source, false);
            told.sends(at, wish);
        }
        let is_lit = told.rows[at].want == Some(Want::Lit);
        drop(told);
        if is_lit {
            // A worker whose picture stands still has nothing new for it.
            self.light.is_shown_anew();
        }
    }
}

impl Row {
    /// An Off it has still to follow. One that is out of its plug, or whose thread broke, rests too: it is
    /// as dark as can be, and lit by us when it comes back.
    fn owes_its_off(&self) -> bool {
        self.want == Some(Want::Left(End::Dark)) && {
            let report = self.light.light.report();
            !report.at_rest || report.owes
        }
    }
}

#[derive(Default)]
struct Told {
    rows: Vec<Row>,
    run: Option<Run>,
    /// Kept until the lights were told.
    said: Option<Said>,
    /// Counts what the lights are told, so that nothing older than the last word is followed.
    turn: u64,
    blinks: u64,
    /// The app quits: the lights are the host's to put back, and a turn still under way lights none.
    is_closed: bool,
    #[cfg(test)]
    log: Vec<Word>,
}

/// One wish that was sent, for the tests of what may follow what.
#[cfg(test)]
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Word {
    pub id: String,
    pub wish: Wish,
    /// A pause was in force, as far as whoever settled knew.
    pub pausing: bool,
    pub said: Option<Said>,
    /// The light was switched on.
    pub on: bool,
    /// It was lit over an Off it had not heard.
    pub owed_an_off: bool,
    /// It had no word before.
    pub is_first: bool,
    /// Its word was given to another thread.
    pub is_said_again: bool,
    /// It has its word once more, over a blink that was cut short.
    pub ends_a_blink: bool,
}

#[derive(Default)]
pub(crate) struct Driven {
    told: Mutex<Told>,
    /// Some row of `told` is on.
    any_on: AtomicBool,
}

impl Told {
    fn shows(&self, light: &DrivenLight) -> Option<&Run> {
        let run = self.run.as_ref().filter(|_| light.on)?;
        let is_shown = match &run.shown {
            Shown::All => true,
            Shown::Only(ids) => ids.contains(&light.id),
        };
        is_shown.then_some(run)
    }

    /// What a light that is not to be lit is told now. Only one that is lit or paused can be told how it
    /// ends: an Off it has not answered yet is no end that anything later may turn into another.
    fn ends(&self, row: &Row, pausing: bool) -> Option<Want> {
        if matches!(row.want, Some(Want::Left(_))) {
            return row.want;
        }
        if !row.light.on || self.said == Some(Said::Off) {
            return Some(row.light.off());
        }
        if row.back_to == Some(Want::Left(End::Dark)) {
            return row.back_to;
        }
        let is_left_out = self.run.is_some();
        // One with no word yet can be dark from an earlier run, and put back come on over a lock screen.
        // To one that owes nothing a pause is no word at all.
        let was_paused = row.want.is_none() || row.back_to == Some(Want::Paused);
        let stays_dark = match self.said {
            Some(Said::Paused) => true,
            Some(Said::Ended) => pausing && was_paused,
            // A pause is over with what paused the lights, also where nothing came back after it. A mode
            // that ends in one leaves the lights to it.
            _ => pausing,
        };
        Some(if is_left_out || stays_dark {
            Want::Paused
        } else {
            Want::Left(End::PutBack)
        })
    }

    /// The user switched the lights off or is away, or an app has them off.
    fn wants_dark(&self, pausing: bool) -> bool {
        let is_said = matches!(self.said, Some(Said::Off | Said::Paused));
        self.run.is_none() && (pausing || is_said)
    }

    fn settle(&mut self, pausing: bool) {
        if self.is_closed {
            return;
        }
        for at in 0..self.rows.len() {
            let row = &self.rows[at];
            let Some(run) = self.shows(&row.light).cloned() else {
                let want = self.ends(row, pausing);
                let is_news = want != row.want;
                // Where the room is to be dark a blink is over too, also of a light whose word stays.
                let is_cut_short = row.blink.is_some() && self.wants_dark(pausing);
                if let Some(want) = want.filter(|_| is_news || is_cut_short) {
                    self.tell(at, want, false, pausing);
                    self.rows[at].back_to = None;
                    #[cfg(test)]
                    if let Some(word) = self.log.last_mut() {
                        word.ends_a_blink = !is_news;
                    }
                }
                continue;
            };
            let back_to = match row.want {
                _ if !run.borrowed => None,
                Some(Want::Lit) => row.back_to,
                Some(Want::Paused) => row.want,
                _ if row.owes_its_off() => row.want,
                _ => None,
            };
            let is_told = row.want == Some(Want::Lit) && row.source == run.source;
            let row = &mut self.rows[at];
            let is_pressed = row.pressed.take().is_some();
            (row.back_to, row.source) = (back_to, run.source);
            if !is_told || is_pressed {
                self.tell(at, Want::Lit, is_pressed, pausing);
            }
        }
        self.said = None;
    }

    /// Forgets the presses of the requests up to `until`.
    fn forget_presses(&mut self, until: u64) {
        for row in &mut self.rows {
            row.pressed.take_if(|by| *by <= until);
        }
    }

    fn tell(&mut self, at: usize, want: Want, pressed: bool, _pausing: bool) {
        let row = &mut self.rows[at];
        #[cfg(test)]
        let is_first = row.want.is_none();
        // A run that starts anew, say for a setting, cuts no blink short. Any other word ends it.
        let blinks_on = row.blink.is_some() && (row.want, want) == (Some(Want::Lit), Want::Lit);
        row.want = Some(want);
        let source = row.source;
        let wish = self.next_wish(want, source, pressed);
        if !blinks_on {
            self.rows[at].blink = None;
            self.sends(at, wish);
        }
        #[cfg(test)]
        let row = &self.rows[at];
        #[cfg(test)]
        self.log.push(Word {
            id: row.light.id.clone(),
            wish,
            pausing: _pausing,
            said: self.said,
            on: row.light.on,
            owed_an_off: row.back_to == Some(Want::Left(End::Dark)),
            is_first,
            is_said_again: false,
            ends_a_blink: false,
        });
    }
}

impl Told {
    fn next_wish(&mut self, want: Want, source: u64, pressed: bool) -> Wish {
        self.turn += 1;
        Wish {
            want,
            turn: self.turn,
            source,
            pressed,
        }
    }

    /// `wish` to the light, with its colour where nobody draws one.
    fn sends(&self, at: usize, wish: Wish) {
        // `false` is a light that is being let go of for good.
        self.rows[at].light.light.slot.wish(wish);
        self.fills(at);
    }

    /// Where the light of `blink` is, for as long as that is not over.
    fn blinks_at(&self, blink: &Blinking) -> Option<usize> {
        let is_its = |row: &Row| row.light.id == blink.id && row.blink == Some(blink.source);
        let at = self.rows.iter().position(is_its);
        at.filter(|_| !self.is_closed)
    }

    /// Its colour to a light that is lit, where nobody draws one.
    fn fills(&self, at: usize) {
        let row = &self.rows[at];
        let takes_it = row.want == Some(Want::Lit) && row.blink.is_none();
        let run = self.run.as_ref().filter(|run| run.source == row.source);
        if let (true, Some(still)) = (takes_it, run.and_then(|run| run.still.as_ref())) {
            row.light
                .light
                .slot
                .put(row.source, &mut still.of(&row.light));
        }
    }
}

impl Driven {
    fn lock(&self) -> MutexGuard<'_, Told> {
        self.told
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// One is switched on, so a mode has something to run on whatever its targets say.
    pub(crate) fn any_on(&self) -> bool {
        self.any_on.load(Ordering::SeqCst)
    }

    pub(crate) fn has(&self, id: &str) -> bool {
        self.lock().rows.iter().any(|row| row.light.id == id)
    }

    /// One of `ids` is switched on.
    pub(crate) fn any_on_of(&self, ids: &[String]) -> bool {
        let told = self.lock();
        let mut rows = told.rows.iter().map(|row| &row.light);
        rows.any(|light| light.on && ids.contains(&light.id))
    }

    pub(crate) fn light(&self, id: &str) -> Option<DrivenLight> {
        let told = self.lock();
        let mut rows = told.rows.iter().map(|row| &row.light);
        rows.find(|light| light.id == id).cloned()
    }

    /// Every one of them, on or off, in the order they came.
    pub(crate) fn all(&self) -> Vec<DrivenLight> {
        let told = self.lock();
        told.rows.iter().map(|row| row.light.clone()).collect()
    }

    /// `light` is as the list has it from here on; the turn that follows a change of it settles the rest. A
    /// new thread does nothing before its first word, so it is given the one its light had. A light that is
    /// new here has none, and its thread waits for the end of the next turn.
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn put(&self, light: DrivenLight) {
        let mut told = self.lock();
        if told.is_closed {
            return;
        }
        let at = told
            .rows
            .iter()
            .position(|row| row.light.id == light.id)
            .unwrap_or(told.rows.len());
        let last = match told.rows.get_mut(at) {
            Some(row) => {
                let before = std::mem::replace(&mut row.light, light);
                let is_new = !Arc::ptr_eq(&before.light, &row.light.light);
                row.want.filter(|_| is_new)
            }
            None => {
                told.rows.push(Row {
                    light,
                    want: None,
                    source: 0,
                    back_to: None,
                    pressed: None,
                    blink: None,
                });
                None
            }
        };
        if let Some(want) = last {
            // The blink was the other thread's.
            told.rows[at].blink = None;
            told.tell(at, want, false, true);
            #[cfg(test)]
            if let Some(word) = told.log.last_mut() {
                word.is_said_again = true;
            }
        }
        self.count(&told);
    }

    /// It is out of the list, and the host puts it back.
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn take_out(&self, id: &str) {
        let mut told = self.lock();
        told.rows.retain(|row| row.light.id != id);
        self.count(&told);
    }

    fn count(&self, told: &Told) {
        let any_on = told.rows.iter().any(|row| row.light.on);
        self.any_on.store(any_on, Ordering::SeqCst);
    }

    /// Something else runs, or nothing. With nothing the lights are not told yet: the turn can fail on one
    /// output and go on without it, and whoever ends the lights says how (`ends`).
    pub(crate) fn runs(&self, mut run: Option<Run>) {
        let mut told = self.lock();
        if told.is_closed {
            return;
        }
        // A choice that was refused left what ran, and a drag may have changed its colour since it began.
        let goes_on = |was: &&mut Run| run.as_ref().is_some_and(|run| run.source == was.source);
        let shown = told.run.as_mut().filter(goes_on);
        let shown = shown.and_then(|was| was.still.take());
        if let (Some(run), Some(shown)) = (&mut run, shown) {
            run.still = Some(shown);
        }
        let is_lit = run.is_some();
        told.run = run;
        if is_lit {
            told.said = None;
            // Before the turn goes on to wait for a bridge.
            told.settle(true);
        }
    }

    /// Nothing runs any more, and why. An Off is taken back by nothing but the next run. `by`: the request
    /// that wanted it. One that came after it, and waits for its turn, keeps its presses.
    pub(crate) fn ends(&self, said: Said, by: u64) {
        let mut told = self.lock();
        told.run = None;
        if said == Said::Off {
            told.forget_presses(by);
        }
        if told.said != Some(Said::Off) {
            told.said = Some(said);
        }
        told.settle(true);
    }

    /// Another colour for the run `source`, while it runs.
    pub(crate) fn fill(&self, source: u64, still: Still) {
        let mut told = self.lock();
        let Some(run) = told.run.as_mut().filter(|run| run.source == source) else {
            return;
        };
        run.still = Some(still);
        if !told.is_closed {
            for at in 0..told.rows.len() {
                told.fills(at);
            }
        }
    }

    /// Lights the light `id` for a blink of its own, on or off as it is, and takes it back from whoever has
    /// it. It is dark or lit as before once the blink is dropped.
    pub(crate) fn blink(self: &Arc<Self>, id: &str) -> Result<Blinking, NoBlink> {
        let mut told = self.lock();
        let at = told.rows.iter().position(|row| row.light.id == id);
        let at = at.filter(|_| !told.is_closed).ok_or(NoBlink::NotThere)?;
        if told.rows[at].blink.is_some() {
            return Err(NoBlink::Blinks);
        }
        told.blinks += 1;
        let source = BLINKS + told.blinks;
        let row = &mut told.rows[at];
        let light = Arc::clone(&row.light.light);
        // It reads how the light is before it lights it, and puts that back: dark, once an Off was heard.
        // Asked before the wish, which it has not answered either.
        if matches!(row.want, None | Some(Want::Left(End::Dark))) && !row.owes_its_off() {
            row.want = Some(Want::Left(End::PutBack));
        }
        row.blink = Some(source);
        let wish = told.next_wish(Want::Lit, source, true);
        light.slot.wish(wish);
        drop(told);
        let blinking = Blinking {
            driven: Arc::clone(self),
            id: id.to_string(),
            source,
            light,
        };
        blinking.shows(true);
        Ok(blinking)
    }

    /// `by`: the request it came with.
    pub(crate) fn press(&self, press: Press, by: u64) {
        let mut told = self.lock();
        let chosen = |row: &&mut Row| match &press {
            Press::All => true,
            Press::One(id) => *id == row.light.id,
        };
        for row in told.rows.iter_mut().filter(chosen) {
            row.pressed = Some(by);
        }
    }

    /// A turn at the lights is over. `overtaken`: another request waits, which runs a mode or says how the
    /// lights end, so with nothing said here they are left to it. `pausing`: the user is away, or an app has
    /// the lights off.
    pub(crate) fn turn_is_over(&self, overtaken: bool, pausing: bool) {
        let mut told = self.lock();
        let nothing_runs = told.run.is_none();
        if nothing_runs && told.said.is_none() && overtaken {
            return;
        }
        told.settle(pausing);
        // Whoever it lit was told so. One that is off, or left out, is not chosen for later.
        if !overtaken {
            told.forget_presses(u64::MAX);
        }
    }

    /// No light is told anything from here on. The host puts back what is lit then, so one that is lit over an
    /// Off or a pause, by a blink, a test or an app, is given that word first.
    pub(crate) fn close(&self) {
        let mut told = self.lock();
        if told.is_closed {
            return;
        }
        for at in 0..told.rows.len() {
            let row = &told.rows[at];
            let is_lit = row.want == Some(Want::Lit);
            let left = row.back_to.filter(|_| is_lit);
            let left = left.or(row.want.filter(|_| row.blink.is_some() && !is_lit));
            if let Some(want) = left {
                told.tell(at, want, false, true);
            }
        }
        told.is_closed = true;
    }

    /// Every light that is wanted dark is as dark as it will be, by `until`. One that is wanted lit, as where
    /// the lights stay on for a user who is away, is not waited for.
    pub(crate) fn is_dark_by(&self, until: Instant) -> bool {
        let lights: Vec<Arc<Hosted>> = {
            let told = self.lock();
            let dark = |row: &&Row| !matches!(row.want, None | Some(Want::Lit));
            let rows = told.rows.iter().filter(dark);
            rows.map(|row| Arc::clone(&row.light.light)).collect()
        };
        lights.iter().all(|light| light.rests_by(until))
    }

    /// Whether anybody is there to be told.
    pub(crate) fn is_empty(&self) -> bool {
        self.lock().rows.is_empty()
    }
}

#[cfg(test)]
impl Driven {
    /// The light `id` is there from here on, switched `on` or off, with a thread that stands still.
    pub(crate) fn put_for_tests(&self, id: &str, on: bool) {
        let light = self.light(id).unwrap_or_else(|| DrivenLight {
            id: id.to_string(),
            on,
            restores: false,
            light: Arc::default(),
            area: Area::Screen {
                left: -1.0,
                bottom: -1.0,
                right: 1.0,
                top: 1.0,
            },
        });
        self.put(DrivenLight { on, ..light });
    }

    pub(crate) fn light_for_tests(&self, id: &str) -> Option<DrivenLight> {
        self.light(id)
    }

    /// The last word of the light, and the run it was told.
    pub(crate) fn word_for_tests(&self, id: &str) -> (Option<Want>, u64) {
        let told = self.lock();
        let row = told.rows.iter().find(|row| row.light.id == id).unwrap();
        (row.want, row.source)
    }

    /// Every thread has done what it was told.
    pub(crate) fn hear_for_tests(&self) {
        for row in &self.lock().rows {
            row.light.light.says(|report| report.at_rest = true);
        }
    }

    pub(crate) fn log(&self) -> Vec<Word> {
        self.lock().log.clone()
    }

    pub(crate) fn run(&self) -> Option<Run> {
        self.lock().run.clone()
    }
}

#[cfg(test)]
#[path = "driven_said_tests.rs"]
mod tests;
