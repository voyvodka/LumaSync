//! What each light with a thread of its own is told: when it is lit, and how it is left. Settled from what
//! runs and what was said, never from a list of places that end a mode. Nothing here waits for a light.
//! No row of the list reaches one yet. docs/architecture/lighting-transaction.md, "What a light with a
//! thread of its own is told".

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use lights::driver::End;
use lights::life::Want;

use super::worker::Area;
use crate::lights::host::{Hosted, Wish};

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
    /// For the worker that draws for it, which is given none yet.
    #[allow(dead_code)]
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
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Run {
    pub source: u64,
    pub shown: Shown,
    /// Nobody chose it for the lights: a test, a scene of the preview, or the light of an app over lights
    /// that were off.
    pub borrowed: bool,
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

    fn settle(&mut self, pausing: bool) {
        if self.is_closed {
            return;
        }
        for at in 0..self.rows.len() {
            let row = &self.rows[at];
            let Some(run) = self.shows(&row.light).cloned() else {
                let want = self.ends(row, pausing);
                if let Some(want) = want.filter(|_| want != row.want) {
                    self.tell(at, want, false, pausing);
                    self.rows[at].back_to = None;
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
        self.turn += 1;
        let row = &mut self.rows[at];
        #[cfg(test)]
        let is_first = row.want.is_none();
        row.want = Some(want);
        let wish = Wish {
            want,
            turn: self.turn,
            source: row.source,
            pressed,
        };
        // `false` is a light that is being let go of for good.
        row.light.light.slot.wish(wish);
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
        });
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
                });
                None
            }
        };
        if let Some(want) = last {
            told.tell(at, want, false, true);
            #[cfg(test)]
            told.log
                .iter_mut()
                .last()
                .map(|word| word.is_said_again = true);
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
    pub(crate) fn runs(&self, run: Option<Run>) {
        let mut told = self.lock();
        if told.is_closed {
            return;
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

    /// No light is told anything from here on.
    pub(crate) fn close(&self) {
        self.lock().is_closed = true;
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
        let light = self.light_for_tests(id).unwrap_or_else(|| DrivenLight {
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
        let told = self.lock();
        let mut rows = told.rows.iter().map(|row| &row.light);
        rows.find(|light| light.id == id).cloned()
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
