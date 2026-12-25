//! The host: one thread for each light of a brand, beside the outputs the app has always had. The
//! drivers and the machines that say what to do are the crate `lights`; here are the threads, the
//! clock, the sockets and what has to outlive the app. No light of the list goes through it yet.
//! docs/architecture/light-host.md.

mod cable;
mod journal;
mod light;
mod net;
mod script;
mod slot;
mod time;
mod way;

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread::JoinHandle;
use std::time::Duration;

use lights::driver::{Driver, Met, Pace, Setup, Trouble, UserStep};
use lights::drivers::{self, Visit};
use lights::life;
use lights::shape::{CountFrom, Shape};

pub(crate) use cable::Cables;
pub(crate) use journal::{Journal, JOURNAL_FILE};
use light::Light;
pub(crate) use net::Net;
pub(crate) use slot::{Drawn, Slot, Wish};
use time::{HostTime, RealTime};
use way::Ways;
pub(crate) use way::{Place, Secret};

use crate::commands::ambilight_capture::{LatestFrame, WorkerWake};

/// How long a light that left the list is tried to be put back.
const FORGETTING: Duration = Duration::from_secs(30);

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
    pub secret: Option<Secret>,
    pub setup: Setup,
}

/// What a light said of itself, for whoever draws its picture. There while it is open.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Facts {
    pub shape: Shape,
    pub to_scale: bool,
    pub pace: Pace,
}

/// How a light is, for whoever shows it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Report {
    pub state: life::State,
    /// Why the last opening failed, while it is tried again.
    pub trouble: Option<Trouble>,
    pub facts: Option<Arc<Facts>>,
    pub met: Option<Met>,
    pub hint: Option<UserStep>,
    pub counts: Vec<u16>,
    pub count_from: Option<CountFrom>,
    /// Where it was found, when that is not where the list has it.
    pub moved_to: Option<Place>,
    /// Its thread ended on a panic.
    pub crashed: bool,
}

impl Default for Report {
    fn default() -> Self {
        Self {
            state: life::State::Off,
            trouble: None,
            facts: None,
            met: None,
            hint: None,
            counts: Vec::new(),
            count_from: None,
            moved_to: None,
            crashed: false,
        }
    }
}

/// One light, between its thread and everybody else.
#[derive(Default)]
pub(crate) struct Hosted {
    pub(crate) slot: Arc<Slot>,
    report: Mutex<Report>,
    /// Moves when `Report::facts` does.
    generation: AtomicU64,
    wake: WorkerWake,
}

impl Hosted {
    fn lock(&self) -> MutexGuard<'_, Report> {
        self.report.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn report(&self) -> Report {
        self.lock().clone()
    }

    pub(crate) fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    pub(crate) fn facts(&self) -> Option<Arc<Facts>> {
        self.lock().facts.clone()
    }

    /// A light that comes or goes wakes the worker that waits on `slot`.
    pub(crate) fn wakes(&self, slot: Option<&Arc<LatestFrame>>) {
        self.wake.attach(slot);
    }

    fn tells(&self, change: impl FnOnce(&mut Report)) {
        let mut report = self.lock();
        let before = report.facts.clone();
        change(&mut report);
        let is_news = report.facts != before;
        if is_news {
            self.generation.fetch_add(1, Ordering::Release);
        }
        drop(report);
        if is_news {
            self.wake.poke();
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

    pub(crate) fn given(&self) -> Option<Drawn> {
        let mut picture = Drawn::default();
        self.slot.take_picture(&mut picture).then_some(picture)
    }
}

struct Running {
    hosted: Arc<Hosted>,
    thread: Option<JoinHandle<()>>,
}

pub(crate) struct Host {
    time: Arc<dyn HostTime>,
    ways: Arc<dyn Ways>,
    journal: Arc<Journal>,
    lights: Mutex<BTreeMap<String, Running>>,
    /// Threads of lights that are out of the list and still being put back.
    leaving: Mutex<Vec<JoinHandle<()>>>,
}

impl Host {
    pub(crate) fn new(cables: Cables, journal: Arc<Journal>) -> Self {
        let ways = Arc::new(Net::new(cables, Arc::clone(&journal)));
        Self::over(Arc::new(RealTime::new()), ways, journal)
    }

    fn over(time: Arc<dyn HostTime>, ways: Arc<dyn Ways>, journal: Arc<Journal>) -> Self {
        Self {
            time,
            ways,
            journal,
            lights: Mutex::default(),
            leaving: Mutex::default(),
        }
    }

    fn lock(&self) -> MutexGuard<'_, BTreeMap<String, Running>> {
        self.lights.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Starts the light's thread, which does nothing before the first wish. One of the same id gives way
    /// first, and the new one waits until that has let go of its port. `None`: a brand this build does
    /// not know, or no thread for it.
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
        let before = lights.remove(&spec.id).and_then(|before| {
            before
                .hosted
                .slot
                .close(self.time.now() + FORGETTING, false);
            before.thread
        });
        let (id, hosted) = (spec.id.clone(), Arc::<Hosted>::default());
        let shown = Arc::clone(&hosted);
        let (time, ways) = (Arc::clone(&self.time), Arc::clone(&self.ways));
        let journal = Arc::clone(&self.journal);
        #[cfg(test)]
        time.counts(true);
        let thread = std::thread::Builder::new()
            .name("lumasync-light".into())
            .spawn(move || {
                // Never two owners of one port, however long the one before takes.
                waits_for(before.as_slice(), &*time, None);
                Light::<D>::new(spec, shown, time, ways, journal).run();
            })
            .inspect_err(|error| log::error!("[lights] no thread for a light: {error}"))
            .ok()?;
        let running = Running {
            hosted: Arc::clone(&hosted),
            thread: Some(thread),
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
        let Some(light) = self.lock().remove(id) else {
            return;
        };
        light.hosted.slot.close(self.time.now() + FORGETTING, true);
        let mut leaving = self.leaving.lock().unwrap_or_else(PoisonError::into_inner);
        leaving.retain(|thread| !thread.is_finished());
        leaving.extend(light.thread);
    }

    /// Puts every light back, all at once, and waits for them no longer than `within`. What has not got
    /// through by then is in the journal.
    pub(crate) fn quit(&self, within: Duration) {
        let until = self.time.now() + within;
        let lights = std::mem::take(&mut *self.lock());
        for light in lights.values() {
            light.hosted.slot.close(until, false);
        }
        let mut leaving = self.leaving.lock().unwrap_or_else(PoisonError::into_inner);
        let threads = lights.into_values().filter_map(|light| light.thread);
        let threads: Vec<_> = leaving.drain(..).chain(threads).collect();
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
