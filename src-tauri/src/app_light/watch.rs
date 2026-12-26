//! Runs the rule: hears the desktop, looks at the windows that matter, and passes the answers on to
//! the lights. It has a thread of its own, and only while something is listed.
//! docs/architecture/app-light.md, "What runs, and when"

use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::desktop::{Desktop, Seen, Stands, WindowId};
use super::rule::{Answer, Event, Hold, Look, Machine, Subject, IN_FRONT_FOR};
use super::saved::{AppLight, AppRules};
use crate::commands::lighting_mode::outputs::LightingOutcome;

/// How often the windows of an app whose end is waited for are looked at.
const LOOKS_EVERY: Duration = Duration::from_secs(1);

/// The lighting's half. Called from the rule's own thread, which may wait in it.
pub trait Lights: Send + Sync {
    /// Runs `light` over what runs now, and keeps what was there before the first of these. An error
    /// where it did not come on and what ran before goes on.
    fn start(&self, light: &AppLight, turn: &Turn) -> Result<(), NotStarted>;
    /// What was there before the first `start` comes back; after an Off the lights are handed back.
    fn give_back(&self, turn: &Turn);
}

/// Why, as the lights answer a choice. `None` where it was not refused: the user chose meanwhile, is away,
/// or a test has the lights.
#[derive(Clone, Debug, Default)]
pub struct NotStarted(pub Option<Box<LightingOutcome>>);

/// When an answer was made, told by the choices of the user before it.
#[derive(Clone)]
pub struct Turn {
    before: u64,
    choices: Arc<AtomicU64>,
}

impl Turn {
    /// The user has chosen since, so the answer no longer counts. To be asked once the lighting has
    /// come to it, and not only as it arrives.
    pub fn is_overtaken(&self) -> bool {
        self.choices.load(Ordering::SeqCst) != self.before
    }
}

/// Makes the desktop on the thread that uses it.
type MakeDesktop = Box<dyn Fn() -> Box<dyn Desktop> + Send + Sync>;

/// Hears what the list says beside its rows, with no lock of the rule held. Two can come out of order.
type Announce = Box<dyn Fn(AppLightsSnapshot) + Send + Sync>;

/// `FULL_SCREEN_ROW` in `src/shared/contracts/appLight.ts`: no entry has it for an id.
const FULL_SCREEN_ROW: &str = "fullScreen";

/// `AppLightsSnapshot` in the same contract.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppLightsSnapshot {
    pub revision: u64,
    /// The row whose light is on.
    pub on: Option<String>,
    /// The row whose light was asked for last and did not start, and why. Until another light starts,
    /// or the list is another.
    pub refused: Option<RefusedAppLight>,
}

/// `RefusedAppLight` in the same contract.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefusedAppLight {
    pub row: String,
    pub why: Box<LightingOutcome>,
}

fn row_of(subject: &Subject) -> String {
    match subject {
        Subject::Listed(id) => id.clone(),
        Subject::FullScreen(_) => FULL_SCREEN_ROW.to_string(),
    }
}

enum Said {
    Event(Event),
    /// Another app may be in front.
    Front,
    HandChoice,
}

/// The light of an app, as the rest of the app holds it. Every call returns at once.
pub struct AppLights {
    shared: Arc<Shared>,
}

struct Shared {
    lights: Arc<dyn Lights>,
    desktop: MakeDesktop,
    announce: Announce,
    choices: Arc<AtomicU64>,
    state: Mutex<State>,
    clock: Clock,
}

/// The time the rule's thread goes by.
#[derive(Default)]
struct Clock {
    /// How far it is ahead, where a test has it skip every wait in which nothing is said.
    #[cfg(test)]
    ahead: Mutex<Option<Duration>>,
}

impl Clock {
    fn now(&self) -> Instant {
        #[cfg(test)]
        if let Some(ahead) = *self.ahead.lock().unwrap() {
            return Instant::now() + ahead;
        }
        Instant::now()
    }

    fn hear(&self, heard: &Receiver<Said>, due: Instant) -> Result<Said, RecvTimeoutError> {
        let left = due.saturating_duration_since(self.now());
        #[cfg(test)]
        if self.ahead.lock().unwrap().is_some() {
            let said = heard.recv_timeout(left.min(Duration::from_millis(1)));
            if matches!(said, Err(RecvTimeoutError::Timeout)) {
                *self.ahead.lock().unwrap().get_or_insert_default() += left;
            }
            return said;
        }
        heard.recv_timeout(left)
    }
}

/// What holds with no thread there to know it.
#[derive(Default)]
struct State {
    /// To the thread, while there is one.
    thread: Option<Sender<Said>>,
    /// The list as it was last told.
    rules: AppRules,
    ready: bool,
    away: bool,
    holds: Vec<Hold>,
    /// The last thread broke off with a light from before still kept, and this many choices made by then.
    /// After another choice there is nothing to give back.
    owed: Option<u64>,
    /// What the list says beside its rows.
    shown: AppLightsSnapshot,
    over: bool,
    /// Everything that was told, thread or not.
    #[cfg(test)]
    heard: Vec<String>,
}

impl AppLights {
    pub fn new(lights: Arc<dyn Lights>, desktop: MakeDesktop, announce: Announce) -> Self {
        Self {
            shared: Arc::new(Shared {
                lights,
                desktop,
                announce,
                choices: Arc::default(),
                state: Mutex::default(),
                clock: Clock::default(),
            }),
        }
    }

    /// From here on its thread waits for no time to pass.
    #[cfg(test)]
    pub(crate) fn hurry(&self) {
        *self.shared.clock.ahead.lock().unwrap() = Some(Duration::ZERO);
    }

    /// The rules as they are saved now. An empty list ends what listens, and any list begins it again
    /// where its thread broke off.
    pub fn set_rules(&self, rules: AppRules) {
        let mut state = self.shared.state();
        if state.over {
            return;
        }
        // Whether the entry is still there, and with that light, is for the next try to find out.
        let mut news = None;
        if state.rules != rules {
            news = state.show(|shown| shown.refused.take().is_some());
            state.rules.clone_from(&rules);
        }
        if state.thread.is_some() {
            state.tell(Said::Event(Event::Rules(rules)));
        } else if !rules.is_empty() || state.owed.is_some() {
            self.shared.begin(&mut state, rules);
        }
        drop(state);
        self.shared.announce(news);
    }

    /// `set_rules` after a write that left the list as it was: a thread that broke off begins again.
    pub fn set_same_rules(&self) {
        let rules = self.shared.state().rules.clone();
        self.set_rules(rules);
    }

    /// The launch has put its own light on, or has none.
    pub fn ready(&self) {
        let mut state = self.shared.state();
        state.ready = true;
        state.tell(Said::Event(Event::Ready));
    }

    /// The user chose a light, in a window, the tray or by a shortcut. Before that choice takes its
    /// turn at the lights: from here on an answer made before it counts for nothing.
    pub fn hand_choice(&self) {
        let mut state = self.shared.state();
        self.shared.choices.fetch_add(1, Ordering::SeqCst);
        state.tell(Said::HandChoice);
    }

    pub fn away(&self) {
        let mut state = self.shared.state();
        state.away = true;
        state.tell(Said::Event(Event::Away));
    }

    pub fn back(&self) {
        let mut state = self.shared.state();
        state.away = false;
        state.tell(Said::Event(Event::Back));
    }

    pub fn hold(&self, hold: Hold) {
        let mut state = self.shared.state();
        if state.holds.contains(&hold) {
            return;
        }
        state.holds.push(hold);
        state.tell(Said::Event(Event::Hold(hold)));
    }

    pub fn go_on(&self, hold: Hold) {
        let mut state = self.shared.state();
        // The end of a hold asks for a refused light again, so it is no end twice.
        if !state.holds.contains(&hold) {
            return;
        }
        state.holds.retain(|held| *held != hold);
        state.tell(Said::Event(Event::GoOn(hold)));
    }

    pub fn is_held(&self) -> bool {
        !self.shared.state().holds.is_empty()
    }

    /// What the list says beside its rows.
    pub fn shown(&self) -> AppLightsSnapshot {
        self.shared.state().shown.clone()
    }

    /// The running light ended by itself, as when the last output that ran it was unplugged.
    pub fn light_ended(&self) {
        let mut state = self.shared.state();
        state.owed = None;
        state.tell(Said::Event(Event::LightEnded));
    }

    /// Before the lights are put out for good. Nothing is answered after it.
    pub fn quit(&self) {
        let mut state = self.shared.state();
        // An answer on its way to the lights is late as well.
        self.shared.choices.fetch_add(1, Ordering::SeqCst);
        state.tell(Said::Event(Event::Quit));
        state.over = true;
        state.thread = None;
    }

    /// An answer made now.
    #[cfg(test)]
    pub(crate) fn turn_for_tests(&self) -> Turn {
        Turn {
            before: self.shared.choices.load(Ordering::SeqCst),
            choices: Arc::clone(&self.shared.choices),
        }
    }

    #[cfg(test)]
    pub(crate) fn heard_for_tests(&self) -> Vec<String> {
        self.shared.state().heard.clone()
    }

    #[cfg(test)]
    pub(super) fn is_running(&self) -> bool {
        self.shared.state().thread.is_some()
    }
}

impl State {
    fn tell(&mut self, said: Said) {
        #[cfg(test)]
        self.heard.push(match &said {
            Said::Event(event) => format!("{event:?}"),
            Said::Front => "Front".into(),
            Said::HandChoice => "HandChoice".into(),
        });
        if let Some(thread) = &self.thread {
            let _ = thread.send(said);
        }
    }

    /// `change` says whether it changed anything. What is to be announced then, once the lock is free.
    fn show(
        &mut self,
        change: impl FnOnce(&mut AppLightsSnapshot) -> bool,
    ) -> Option<AppLightsSnapshot> {
        change(&mut self.shown).then(|| {
            self.shown.revision += 1;
            self.shown.clone()
        })
    }
}

impl Shared {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn announce(&self, news: Option<AppLightsSnapshot>) {
        if let Some(shown) = news {
            (self.announce)(shown);
        }
    }

    /// Says which light is on, once the lights are through with what was decided.
    fn show_on(&self, subject: Option<&Subject>) {
        let on = subject.map(row_of);
        let news = self.state().show(|shown| {
            let changes = shown.on != on;
            shown.on = on;
            changes
        });
        self.announce(news);
    }

    fn show_refused(&self, refused: Option<RefusedAppLight>) {
        let news = self.state().show(|shown| {
            let changes = shown.refused.is_some() || refused.is_some();
            shown.refused = refused;
            changes
        });
        self.announce(news);
    }

    fn begin(self: &Arc<Self>, state: &mut State, rules: AppRules) {
        let (tell, heard) = mpsc::channel();
        let shared = Arc::clone(self);
        let from_desktop = tell.clone();
        let choices = self.choices.load(Ordering::SeqCst);
        let mut owed = state.owed.filter(|before| *before == choices);
        let spawned = std::thread::Builder::new()
            .name("app-light".into())
            .spawn(move || {
                let run = || shared.run(from_desktop, &heard, choices, &mut owed);
                if catch_unwind(AssertUnwindSafe(run)).is_err() {
                    log::error!("[app-light] its thread broke off; the next save begins it again");
                    let mut state = shared.state();
                    state.thread = None;
                    state.owed = owed;
                }
            });
        if let Err(error) = spawned {
            log::warn!("[app-light] could not start its thread: {error}");
            return;
        }
        state.thread = Some(tell);
        state.owed = None;
        state.tell(Said::Event(Event::Rules(rules)));
        if state.away {
            state.tell(Said::Event(Event::Away));
        }
        for hold in state.holds.clone() {
            state.tell(Said::Event(Event::Hold(hold)));
        }
        // Last: it is decided on at once where a light is still owed.
        if state.ready {
            state.tell(Said::Event(Event::Ready));
        }
    }

    fn run(
        &self,
        tell: Sender<Said>,
        heard: &Receiver<Said>,
        choices: u64,
        owed: &mut Option<u64>,
    ) {
        let mut desktop = (self.desktop)();
        let listens = desktop.listen(Box::new(move || {
            let _ = tell.send(Said::Front);
        }));
        match listens {
            Ok(()) => log::info!("[app-light] listens for the app in front"),
            Err(error) => log::warn!("[app-light] cannot hear which app is in front: {error}"),
        }
        let mut watch = Watch::new(desktop, Arc::clone(&self.lights), &self.choices, choices);
        watch.tell = Box::new(|refused| self.show_refused(refused));
        watch.machine = Machine::taking_over(owed.is_some());
        'listening: loop {
            let said = match watch.next() {
                Some(due) => self.clock.hear(heard, due),
                None => heard.recv().map_err(|_| RecvTimeoutError::Disconnected),
            };
            match said {
                Ok(said) => watch.hear(self.clock.now(), said),
                Err(RecvTimeoutError::Timeout) => watch.wake(self.clock.now()),
                Err(RecvTimeoutError::Disconnected) => break,
            }
            self.show_on(watch.machine.holds().as_ref());
            *owed = watch.owed();
            while watch.machine.is_idle() {
                // Under the lock everything is said under, so nothing is said to a thread that is gone.
                let mut state = self.state();
                let Ok(said) = heard.try_recv() else {
                    state.thread = None;
                    break 'listening;
                };
                drop(state);
                watch.hear(self.clock.now(), said);
                self.show_on(watch.machine.holds().as_ref());
                *owed = watch.owed();
            }
        }
        log::info!("[app-light] listens no more");
    }
}

/// The rule with the desktop on one side and the lights on the other.
struct Watch<'a> {
    machine: Machine,
    desktop: Box<dyn Desktop>,
    lights: Arc<dyn Lights>,
    choices: &'a Arc<AtomicU64>,
    /// How many of them the machine has heard of.
    known_choices: u64,
    /// The window each app that is watched was last seen with.
    windows: HashMap<Subject, WindowId>,
    next_look: Option<Instant>,
    /// One more look after a window that is no listed app came to the front: some programs do before
    /// their window shows, or name themselves after it is there, and nobody tells of either.
    second_look: Option<Instant>,
    /// Hears of each light that was asked for whether it was refused.
    tell: Box<dyn Fn(Option<RefusedAppLight>) + 'a>,
}

impl<'a> Watch<'a> {
    fn new(
        desktop: Box<dyn Desktop>,
        lights: Arc<dyn Lights>,
        choices: &'a Arc<AtomicU64>,
        known_choices: u64,
    ) -> Self {
        Self {
            machine: Machine::default(),
            desktop,
            lights,
            choices,
            known_choices,
            windows: HashMap::new(),
            next_look: None,
            second_look: None,
            tell: Box::new(|_| {}),
        }
    }

    fn next(&self) -> Option<Instant> {
        [self.machine.next(), self.next_look, self.second_look]
            .into_iter()
            .flatten()
            .min()
    }

    fn hear(&mut self, now: Instant, said: Said) {
        match said {
            Said::Front => {
                let front = self.front();
                let subject = front
                    .as_ref()
                    .and_then(|seen| self.machine.subject_of(seen));
                let is_listed = matches!(subject, Some(Subject::Listed(_)));
                self.second_look = (!is_listed).then(|| now + IN_FRONT_FOR);
                self.pass_on(now, Event::Front(front));
            }
            Said::HandChoice => {
                self.known_choices += 1;
                let open = self.desktop.open_windows();
                self.pass_on(now, Event::HandChoice(open));
            }
            Said::Event(event) => {
                let looks = matches!(event, Event::Rules(_) | Event::Back | Event::GoOn(_));
                self.pass_on(now, event);
                if looks && !self.machine.is_away() {
                    self.look(now);
                }
            }
        }
        if self.machine.is_away() {
            self.second_look = None;
        }
        self.plan_look(now);
    }

    fn wake(&mut self, now: Instant) {
        if self.second_look.is_some_and(|due| due <= now) {
            self.second_look = None;
        }
        self.look(now);
        self.next_look = None;
        self.plan_look(now);
    }

    fn look(&mut self, now: Instant) {
        let front = self.front();
        let mut open = None;
        let mut gone = self.machine.watched();
        gone.retain(|subject| !self.is_open(subject, &mut open));
        self.pass_on(now, Event::Look(Look { front, gone }));
        let watched = self.machine.watched();
        self.windows.retain(|subject, _| watched.contains(subject));
    }

    fn front(&mut self) -> Option<Seen> {
        let seen = self.desktop.front()?;
        if let Some(subject) = self.machine.subject_of(&seen) {
            self.windows.insert(subject, seen.window);
        }
        Some(seen)
    }

    /// See [`State::owed`].
    fn owed(&self) -> Option<u64> {
        self.machine.keeps().then_some(self.known_choices)
    }

    fn is_open(&mut self, subject: &Subject, open: &mut Option<Vec<Seen>>) -> bool {
        if let Subject::FullScreen(window) = subject {
            // Put aside it can come back in full screen, so only a normal window has left it.
            let stands = self.desktop.still_open(*window);
            return matches!(stands, Some(Stands::FullScreen | Stands::Aside));
        }
        // The window it was seen with, for the price of one look; all of them only once that is gone.
        if let Some(window) = self.windows.get(subject) {
            if self.desktop.still_open(*window).is_some() {
                return true;
            }
        }
        let open = open.get_or_insert_with(|| self.desktop.open_windows());
        let other = open
            .iter()
            .find(|seen| self.machine.subject_of(seen).as_ref() == Some(subject));
        match other {
            Some(seen) => {
                self.windows.insert(subject.clone(), seen.window);
                true
            }
            None => false,
        }
    }

    fn plan_look(&mut self, now: Instant) {
        let looks = self.machine.watches_full_screen() || !self.machine.watched().is_empty();
        self.next_look = looks.then(|| self.next_look.unwrap_or(now + LOOKS_EVERY));
    }

    fn pass_on(&mut self, now: Instant, event: Event) {
        let mut answer = self.machine.on(now, event);
        loop {
            let turn = Turn {
                before: self.known_choices,
                choices: Arc::clone(self.choices),
            };
            match answer {
                Answer::Nothing => return,
                Answer::GiveBack => return self.lights.give_back(&turn),
                Answer::Start(light) => {
                    let subject = self.machine.holds();
                    let started = self.lights.start(&light, &turn);
                    let refused = match &started {
                        Ok(()) => None,
                        Err(NotStarted(why)) => why.clone().and_then(|why| {
                            Some(RefusedAppLight {
                                row: row_of(&subject?),
                                why,
                            })
                        }),
                    };
                    (self.tell)(refused);
                    if started.is_ok() {
                        return;
                    }
                    answer = self.machine.on(now, Event::NotStarted);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests;
