//! The host: one thread for each light of a brand, beside the outputs the app has always had. The
//! drivers and the machines that say what to do are the crate `lights`; here are the threads, the
//! clock, the sockets and what has to outlive the app. `lights/roster.rs` gives it the lights of the list.
//! docs/architecture/light-host.md.

mod asked;
mod cable;
mod finder;
mod hid;
mod journal;
mod light;
mod limits;
mod names;
mod net;
mod script;
mod shared;
mod slot;
mod sockets;
mod time;
mod way;

use std::collections::{BTreeMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use lights::driver::{Driver, Met, Pace, Setup, Trouble, UserStep};
use lights::drivers::{self, Visit};
use lights::life;
use lights::shape::{CountFrom, Shape};

pub(crate) use asked::{Errand, Looked};
pub(crate) use cable::{found_again, strips_of, Cables, TAKEN};
#[cfg(test)]
pub(crate) use finder::Air;
pub(crate) use finder::{Finder, Searching, Sighting};
pub(crate) use hid::{is_plugged, plugged_at, Plugged, NO_PERMISSION};
pub(crate) use journal::{Journal, JOURNAL_FILE};
use light::Light;
use net::Net;
pub(crate) use slot::{Drawn, Found, Parts, Slot, Wish};
pub(crate) use sockets::Sockets;
use time::{HostTime, RealTime};
use way::Ways;
pub(crate) use way::{Asked, Key, Place, Plug, Secret, KEYS_LOCKED};

use crate::commands::ambilight_capture::{LatestFrame, WorkerWake};

/// How long a light that left the list is tried to be put back.
const FORGETTING: Duration = Duration::from_secs(30);
/// The same for one that is in the list again under its id. The journal hands what is left of its end to
/// the new thread, which stays dark for as long as this.
const REPLACED: Duration = Duration::from_secs(3);
/// Lines kept of a light, for a report the user writes.
const LINES: usize = 40;

/// A light as the list has it.
#[derive(Clone, Debug)]
pub(crate) struct LightSpec {
    pub id: String,
    /// `Card::brand`.
    pub brand: String,
    pub place: Place,
    /// The device's own name, by which it is known again at another address. `None`: the first one that
    /// answers there is taken for it.
    pub identity: Option<String>,
    /// Which USB device it is. `None`: whatever is at the port.
    pub plug: Option<Plug>,
    pub key: Key,
    pub setup: Setup,
}

/// What a light said of itself, for whoever draws its picture. There while it is open.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Facts {
    pub shape: Shape,
    pub to_scale: bool,
    pub pace: Pace,
    /// Which channel of a colour each place on its wire is given, for one that has an order.
    pub order: [usize; 3],
}

/// How a light is, for whoever shows it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Report {
    pub state: life::State,
    /// Why the last opening failed, while it is tried again.
    pub trouble: Option<Trouble>,
    /// Another device answered where it should be, the last time it was opened.
    pub stranger: bool,
    /// It is as dark as it was wanted last, and nothing more is done about it: it was left, or paused, or
    /// only its plug could help. `false` for a wish its thread has not seen yet.
    pub at_rest: bool,
    /// It still shows something of ours, or is dark because of us: its end is to come.
    pub owes: bool,
    /// It has something to go back to. `None`: it has not said yet.
    pub has_state: Option<bool>,
    pub facts: Option<Arc<Facts>>,
    pub met: Option<Met>,
    pub hint: Option<UserStep>,
    pub counts: Vec<u16>,
    pub count_from: Option<CountFrom>,
    /// Where it was found, when that is not where the list has it.
    pub moved_to: Option<Place>,
    /// The USB device it was reached through last.
    pub plug: Option<Plug>,
    /// Its thread ended on a panic.
    pub crashed: bool,
}

impl Default for Report {
    fn default() -> Self {
        Self {
            state: life::State::Off,
            trouble: None,
            stranger: false,
            at_rest: false,
            owes: false,
            has_state: None,
            facts: None,
            met: None,
            hint: None,
            counts: Vec::new(),
            count_from: None,
            moved_to: None,
            plug: None,
            crashed: false,
        }
    }
}

/// What a line of a light's own log can say. No name, address or number that tells one device from
/// another can get in here: a user sends these lines to people they do not know.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Event {
    State(life::State),
    Trouble(Trouble),
    Opened {
        zones: usize,
        gap: Duration,
    },
    /// It was found at another address.
    Moved,
    /// The user chose it.
    Pressed,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Line {
    /// Seconds since the host began.
    pub at: u64,
    pub what: Event,
}

/// Told on the light's own thread whenever a report is another one: it may ask for reports, and has to be
/// quick. It must not write what the light learned, or wait for a light.
pub(crate) type Changed = Arc<dyn Fn() + Send + Sync>;

/// One light, between its thread and everybody else.
#[derive(Default)]
pub(crate) struct Hosted {
    pub(crate) slot: Arc<Slot>,
    told: Mutex<Told>,
    /// Whoever waits for the light's rest looks again.
    moved: Condvar,
    /// How often somebody began to wait for it.
    #[cfg(test)]
    waits: AtomicU64,
    /// Moves when `Report::facts` does, and when it is to be shown its picture anew.
    generation: AtomicU64,
    wake: WorkerWake,
    changed: Option<Changed>,
}

#[derive(Default)]
struct Told {
    report: Report,
    /// The wish it is about: [`Slot::wishes`].
    of: u64,
    /// Nobody follows a wish any more.
    is_over: bool,
    lines: VecDeque<Line>,
    /// Who wants to know when the thread is gone.
    when_over: Vec<Box<dyn FnOnce() + Send>>,
}

/// The part of a report that moves while a light is looked after.
struct Standing<'a> {
    state: life::State,
    trouble: Option<Trouble>,
    facts: Option<&'a Arc<Facts>>,
    stranger: bool,
    at_rest: bool,
    owes: bool,
}

impl Standing<'_> {
    fn is_told(&self, report: &Report) -> bool {
        let same_facts = match (self.facts, &report.facts) {
            (Some(now), Some(told)) => Arc::ptr_eq(now, told) || now == told,
            (now, told) => now.is_none() && told.is_none(),
        };
        same_facts
            && (self.state, self.trouble) == (report.state, report.trouble)
            && (self.stranger, self.at_rest, self.owes)
                == (report.stranger, report.at_rest, report.owes)
    }
}

impl Hosted {
    fn telling(changed: Changed) -> Self {
        Self {
            changed: Some(changed),
            ..Self::default()
        }
    }

    fn lock(&self) -> MutexGuard<'_, Told> {
        self.told.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn report(&self) -> Report {
        let told = self.lock();
        let mut report = told.report.clone();
        report.at_rest = self.rests(&told);
        report
    }

    fn rests(&self, told: &Told) -> bool {
        told.report.at_rest && (told.is_over || told.of == self.slot.wishes())
    }

    /// Waits for [`Report::at_rest`], and no longer than `until`. `false`: it was not by then.
    pub(crate) fn rests_by(&self, until: Instant) -> bool {
        let mut told = self.lock();
        while !self.rests(&told) {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            #[cfg(test)]
            self.waits.fetch_add(1, Ordering::SeqCst);
            let waited = self.moved.wait_timeout(told, left);
            told = waited.unwrap_or_else(PoisonError::into_inner).0;
        }
        true
    }

    /// The light's thread has ended, whatever it came to.
    pub(crate) fn is_over(&self) -> bool {
        self.lock().is_over
    }

    /// Calls `tells` once the thread has ended and needs nothing any more: no key, no port. At once when it
    /// has. Else on that thread, with nothing locked.
    pub(crate) fn when_over(&self, tells: impl FnOnce() + Send + 'static) {
        let mut told = self.lock();
        if told.is_over {
            drop(told);
            return tells();
        }
        told.when_over.push(Box::new(tells));
    }

    /// The last forty, the oldest first.
    pub(crate) fn lines(&self) -> Vec<Line> {
        self.lock().lines.iter().copied().collect()
    }

    pub(crate) fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    pub(crate) fn facts(&self) -> Option<Arc<Facts>> {
        self.lock().report.facts.clone()
    }

    /// The worker gives it the picture on hand once more, as to one that has just come.
    pub(crate) fn is_shown_anew(&self) {
        self.generation.fetch_add(1, Ordering::Release);
        self.wake.wake();
    }

    /// A light that comes or goes wakes the worker that waits on `slot`.
    pub(crate) fn wakes(&self, slot: Option<&Arc<LatestFrame>>) {
        self.wake.attach(slot);
    }

    fn notes(&self, now: Duration, what: Event) {
        let mut told = self.lock();
        if told.lines.len() == LINES {
            told.lines.pop_front();
        }
        let at = now.as_secs();
        told.lines.push_back(Line { at, what });
    }

    fn tells(&self, change: impl FnOnce(&mut Report)) {
        let mut told = self.lock();
        let before = told.report.clone();
        change(&mut told.report);
        self.announces(told, &before);
    }

    /// The last report.
    fn ends(&self, last: impl FnOnce(&mut Report) -> Report) {
        let mut told = self.lock();
        let before = told.report.clone();
        told.is_over = true;
        told.report = last(&mut told.report);
        let when_over = std::mem::take(&mut told.when_over);
        self.announces(told, &before);
        self.slot.ends();
        for tells in when_over {
            // It may be the end of a panic already, and a second one would end the app.
            let told = std::panic::catch_unwind(std::panic::AssertUnwindSafe(tells));
            if told.is_err() {
                log::error!("[lights] whoever waited for the end of a light broke");
            }
        }
    }

    /// Whoever waits on the report hears of it, once nothing is locked.
    fn announces(&self, told: MutexGuard<'_, Told>, before: &Report) {
        let is_other = told.report != *before;
        let comes_or_goes = told.report.facts != before.facts;
        if comes_or_goes {
            self.generation.fetch_add(1, Ordering::Release);
        }
        drop(told);
        self.moved.notify_all();
        if comes_or_goes {
            self.wake.wake();
        }
        if let (true, Some(changed)) = (is_other, &self.changed) {
            changed();
        }
    }

    /// Called at every turn of a light, and nearly always the same. `of`: the wish it stands by.
    fn stands(&self, now: Duration, of: u64, standing: &Standing) {
        let mut told = self.lock();
        let is_answered = standing.at_rest && told.of != of;
        told.of = of;
        if standing.is_told(&told.report) {
            drop(told);
            if is_answered {
                self.moved.notify_all();
            }
            // It read as not at rest since the wish came.
            if let (true, Some(changed)) = (is_answered, &self.changed) {
                changed();
            }
            return;
        }
        let before = told.report.clone();
        let report = &mut told.report;
        (report.state, report.trouble) = (standing.state, standing.trouble);
        (report.stranger, report.at_rest, report.owes) =
            (standing.stranger, standing.at_rest, standing.owes);
        // The same ones again are no news to who draws.
        if report.facts.as_ref() != standing.facts {
            report.facts = standing.facts.cloned();
        }
        self.announces(told, &before);
        if standing.state != before.state {
            self.notes(now, Event::State(standing.state));
        }
        if let Some(trouble) = standing
            .trouble
            .filter(|_| standing.trouble != before.trouble)
            // That is only another wish.
            .filter(|trouble| *trouble != Trouble::Cancelled)
        {
            self.notes(now, Event::Trouble(trouble));
        }
    }
}

/// A light for the worker's tests, which has no thread.
#[cfg(test)]
impl Hosted {
    /// The number its pictures come under.
    pub(crate) const SOURCE: u64 = 1;

    pub(crate) fn wanted_lit() -> Arc<Self> {
        let light = Arc::<Self>::default();
        light.slot.wish(Wish {
            want: life::Want::Lit,
            turn: 1,
            source: Self::SOURCE,
            pressed: false,
        });
        light
    }

    /// It is there from now on, or gone.
    pub(crate) fn comes(&self, facts: Option<Facts>) {
        self.tells(|report| report.facts = facts.map(Arc::new));
    }

    /// Its thread says this of it, by the wish it has now.
    pub(crate) fn says(&self, change: impl FnOnce(&mut Report)) {
        self.lock().of = self.slot.wishes();
        self.tells(change);
    }

    pub(crate) fn notes_for_tests(&self, seconds: u64) {
        self.notes(Duration::from_secs(seconds), Event::Pressed);
    }

    /// Its thread has ended.
    pub(crate) fn is_gone(&self) {
        self.ends(|report| report.clone());
    }

    /// How often its thread was told anything.
    pub(crate) fn rings(&self) -> u64 {
        self.slot.rings()
    }

    /// The wish it was given last.
    pub(crate) fn wished(&self) -> Option<Wish> {
        self.slot.wished()
    }

    pub(crate) fn given(&self) -> Option<Drawn> {
        let mut picture = Drawn::default();
        self.slot.take_picture(&mut picture).then_some(picture)
    }
}

/// Which light of which device a thread drives, whatever the list calls it.
#[derive(Clone, PartialEq)]
struct Target {
    brand: String,
    place: Place,
    part: u16,
}

impl Target {
    fn of(spec: &LightSpec) -> Self {
        Self {
            brand: spec.brand.clone(),
            place: spec.place.clone(),
            part: spec.setup.part,
        }
    }
}

struct Running {
    hosted: Arc<Hosted>,
    target: Target,
    identity: Option<String>,
    thread: JoinHandle<()>,
}

impl Running {
    /// Whoever is called `identity` can be this light: another device can have its address by now. What it was
    /// started as counts, since what answers its thread can be that other one.
    fn may_be(&self, identity: Option<&str>) -> bool {
        let own = self
            .identity
            .clone()
            .or_else(|| self.hosted.report().met?.identity);
        let pair = own.as_deref().zip(identity);
        pair.is_none_or(|(own, identity)| own.eq_ignore_ascii_case(identity))
    }

    fn drives(&self, target: &Target) -> bool {
        let moved_to = self.hosted.report().moved_to;
        let place = moved_to.as_ref().unwrap_or(&self.target.place);
        *place == target.place
            && (&self.target.brand, self.target.part) == (&target.brand, target.part)
    }
}

pub(crate) struct Host {
    time: Arc<dyn HostTime>,
    ways: Arc<dyn Ways>,
    journal: Arc<Journal>,
    changed: Changed,
    lights: Mutex<BTreeMap<String, Running>>,
    /// Lights that are out of the list and still being put back, by the id they had. Locked after
    /// `lights`.
    leaving: Mutex<Vec<(String, Running)>>,
    pairing: Mutex<Pairing>,
}

/// The pairing under way.
#[derive(Default)]
struct Pairing {
    /// The number of the last that began or was stopped.
    turn: u64,
    /// Closed, it stops.
    slot: Option<Arc<Slot>>,
}

impl Host {
    /// `sockets`: the ones whoever looks for new lights has too. `changed`: a report is another one.
    pub(crate) fn new(
        cables: Cables,
        journal: Arc<Journal>,
        sockets: &Sockets,
        changed: Changed,
    ) -> Self {
        let ways = Net::new(cables, Arc::clone(&journal), sockets.clone());
        Self::over(Arc::new(RealTime::new()), Arc::new(ways), journal, changed)
    }

    fn over(
        time: Arc<dyn HostTime>,
        ways: Arc<dyn Ways>,
        journal: Arc<Journal>,
        changed: Changed,
    ) -> Self {
        Self {
            time,
            ways,
            journal,
            changed,
            lights: Mutex::default(),
            leaving: Mutex::default(),
            pairing: Mutex::default(),
        }
    }

    fn lock(&self) -> MutexGuard<'_, BTreeMap<String, Running>> {
        self.lights.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn leaving(&self) -> MutexGuard<'_, Vec<(String, Running)>> {
        self.leaving.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn pairing(&self) -> MutexGuard<'_, Pairing> {
        self.pairing.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Starts the light's thread, which does nothing before the first wish. One of the same id, or one
    /// that is still being put back on the same light, gives way first, and the new one waits until that
    /// is over. `None`: a brand this build does not know, or no thread for it.
    pub(crate) fn add(&self, spec: LightSpec) -> Option<Arc<Hosted>> {
        struct Starts<'a>(&'a Host, LightSpec);

        impl Visit for Starts<'_> {
            type Output = Option<Arc<Hosted>>;

            fn visit<D: Driver>(self) -> Self::Output {
                self.0.start::<D>(self.1)
            }
        }

        let brand = spec.brand.clone();
        drivers::visit(&brand, Starts(self, spec))?
    }

    fn start<D: Driver>(&self, spec: LightSpec) -> Option<Arc<Hosted>> {
        let mut lights = self.lock();
        let target = Target::of(&spec);
        let is_before = |(id, light): &mut (String, Running)| {
            !light.thread.is_finished() && (*id == spec.id || light.drives(&target))
        };
        let replaced = lights
            .remove(&spec.id)
            .map(|light| (spec.id.clone(), light));
        let before: Vec<_> = (self.leaving().extract_if(.., is_before))
            .chain(replaced)
            .map(|(id, light)| {
                // One of another id is given all of its time: nobody takes over what it owes.
                if id == spec.id {
                    let until = self.time.now() + REPLACED;
                    light.hosted.slot.close(until, false);
                }
                light.thread
            })
            .collect();
        let hosted = Arc::new(Hosted::telling(Arc::clone(&self.changed)));
        let (id, identity) = (spec.id.clone(), spec.identity.clone());
        let shown = Arc::clone(&hosted);
        let (time, ways) = (Arc::clone(&self.time), Arc::clone(&self.ways));
        let journal = Arc::clone(&self.journal);
        #[cfg(test)]
        time.counts(true);
        let thread = std::thread::Builder::new()
            .name("lumasync-light".into())
            .spawn(move || {
                // Never two threads for one light, however long the one before takes.
                waits_for(&before, &*time, None);
                Light::<D>::new(spec, shown, time, ways, journal).run();
            })
            .inspect_err(|error| log::error!("[lights] no thread for a light: {error}"))
            .ok()?;
        let running = Running {
            hosted: Arc::clone(&hosted),
            target,
            identity,
            thread,
        };
        lights.insert(id, running);
        Some(hosted)
    }

    pub(crate) fn light(&self, id: &str) -> Option<Arc<Hosted>> {
        self.lock().get(id).map(|light| Arc::clone(&light.hosted))
    }

    /// What each of these lights is to do, all of them in one go. A light it does not name goes on.
    pub(crate) fn wish(&self, wishes: &[(&str, Wish)]) {
        let lights = self.lock();
        for (id, wish) in wishes {
            if let Some(light) = lights.get(*id) {
                light.hosted.slot.wish(*wish);
            }
        }
    }

    /// Out of the list: it is put back, and its thread ends.
    pub(crate) fn remove(&self, id: &str) {
        // Held until it is among those that leave, or one that is added meanwhile would not wait for it.
        let mut lights = self.lock();
        let Some(light) = lights.remove(id) else {
            return;
        };
        light.hosted.slot.close(self.time.now() + FORGETTING, true);
        let mut leaving = self.leaving();
        leaving.retain(|(_, light)| !light.thread.is_finished());
        leaving.push((id.to_string(), light));
    }

    /// Puts every light back, all at once, and waits for them no longer than `within`. What has not got
    /// through by then is in the journal.
    pub(crate) fn quit(&self, within: Duration) {
        self.stop_pairing();
        let until = self.time.now() + within;
        let lights = std::mem::take(&mut *self.lock());
        for light in lights.values() {
            light.hosted.slot.close(until, false);
        }
        let leaving = std::mem::take(&mut *self.leaving());
        let leaving = leaving.into_iter().map(|(_, light)| light);
        let threads = leaving.chain(lights.into_values());
        let threads: Vec<_> = threads.map(|light| light.thread).collect();
        // A thread inside a write cannot be told that its time is over.
        waits_for(&threads, &*self.time, Some(until));
    }
}

/// Until all of `threads` are over, or `until`.
fn waits_for(threads: &[JoinHandle<()>], time: &dyn HostTime, until: Option<Duration>) {
    let slot = Slot::default();
    while threads.iter().any(|thread| !thread.is_finished()) {
        let now = time.now();
        if until.is_some_and(|until| now >= until) {
            return;
        }
        let look = now + Duration::from_millis(5);
        let look = until.map_or(look, |until| look.min(until));
        time.wait(&slot, slot.rings(), Some(look));
    }
}

#[cfg(test)]
mod tests;
