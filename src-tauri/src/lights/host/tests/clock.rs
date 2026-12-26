//! Time for the lights' real threads: it stands still while any of them works and goes on to whatever
//! is due next once all of them wait. So a run is the same on every machine.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, Weak};
use std::time::Duration;

use super::super::slot::Slot;
use super::super::time::HostTime;
use crate::test_wait::{Gate, FAR_OFF};

type Event = Box<dyn FnOnce() + Send>;

#[derive(Default)]
struct State {
    now: Duration,
    limit: Duration,
    /// Threads that have to wait before time goes on.
    threads: usize,
    /// Who waits: until when, and at which change it last saw nothing for itself.
    waiting: BTreeMap<u64, (Option<Duration>, u64)>,
    /// Moves whenever somebody may have been rung.
    change: u64,
    number: u64,
    events: BTreeMap<(Duration, u64), Event>,
    late_up_to: Duration,
    /// How often a thread that waits was woken.
    woken: u64,
}

#[derive(Default)]
pub(super) struct Clock {
    state: Mutex<State>,
    moved: Condvar,
    /// Rung for the test alone, once all wait at the limit. Told each other, two threads that rest there woke one
    /// another without an end: on Windows, which favours who was just woken, the rest of the run stood still.
    rested: Condvar,
    me: Weak<Clock>,
}

/// One thread less for the clock, once this one is gone.
struct Leaves(Weak<Clock>);

impl Drop for Leaves {
    fn drop(&mut self) {
        if let Some(clock) = self.0.upgrade() {
            clock.lock().threads -= 1;
            clock.stirs();
        }
    }
}

thread_local! {
    /// Dropped behind everything else a thread does, when whoever waits for its end sees it ended.
    static LEAVES: RefCell<Vec<Leaves>> = const { RefCell::new(Vec::new()) };
}

/// The same for the same moment, whoever waits for it.
fn lateness(due: Duration, up_to: Duration) -> Duration {
    if up_to.is_zero() {
        return Duration::ZERO;
    }
    let mut mixed = (due.as_nanos() as u64).wrapping_add(0x9E37_79B9_7F4A_7C15);
    mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    mixed ^= mixed >> 31;
    Duration::from_micros(mixed % (up_to.as_micros() as u64 + 1))
}

impl Clock {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|err| err.into_inner())
    }

    /// Every wait that ends by its time ends up to this much later.
    pub(super) fn wakes_late_by(&self, up_to: Duration) {
        self.lock().late_up_to = up_to;
    }

    pub(super) fn at(&self, at: Duration, event: impl FnOnce() + Send + 'static) {
        let mut state = self.lock();
        state.number += 1;
        let key = (at, state.number);
        state.events.insert(key, Box::new(event));
    }

    fn all_wait(state: &State) -> bool {
        let quiet = |(_, seen): &(Option<Duration>, u64)| *seen == state.change;
        state.waiting.len() == state.threads && state.waiting.values().all(quiet)
    }

    /// To what is due next. Called by whoever finds that everybody waits.
    fn go_on<'a>(&'a self, mut state: MutexGuard<'a, State>) -> MutexGuard<'a, State> {
        let due = state.waiting.values().filter_map(|(until, _)| *until);
        let due = due.chain(state.events.keys().map(|(at, _)| *at));
        let next = due.min().unwrap_or(state.limit).min(state.limit);
        state.now = state.now.max(next);
        state.change += 1;
        let now = state.now;
        let later = state.events.split_off(&(now, u64::MAX));
        let events = std::mem::replace(&mut state.events, later);
        drop(state);
        events.into_values().for_each(|event| event());
        let mut state = self.lock();
        state.change += 1;
        self.moved.notify_all();
        state
    }

    fn waits(&self, until: Option<Duration>, is_rung: impl Fn() -> bool) {
        let mut state = self.lock();
        let until = until.map(|until| until + lateness(until, state.late_up_to));
        state.number += 1;
        state.change += 1;
        let me = state.number;
        state.waiting.insert(me, (until, 0));
        self.moved.notify_all();
        while !is_rung() && until.is_none_or(|until| state.now < until) {
            let seen = state.change;
            state.waiting.insert(me, (until, seen));
            if Self::all_wait(&state) {
                if state.now < state.limit {
                    state = self.go_on(state);
                    continue;
                }
                self.rested.notify_all();
            }
            state = self.moved.wait(state).unwrap();
            state.woken += 1;
        }
        state.waiting.remove(&me);
    }

    /// For a fake that hangs.
    pub(super) fn sleep(&self, time: Duration) {
        let until = self.now() + time;
        self.waits(Some(until), || false);
    }

    /// Lets the threads live until `limit`, and returns once all of them wait there.
    pub(super) fn run_until(&self, limit: Duration) {
        let mut state = self.lock();
        state.limit = limit;
        state.change += 1;
        self.moved.notify_all();
        loop {
            if state.threads == 0 && state.now < limit {
                state = self.go_on(state);
                continue;
            }
            if state.now >= limit && Self::all_wait(&state) {
                return;
            }
            let (rested, waited) = self.rested.wait_timeout(state, FAR_OFF).unwrap();
            assert!(
                !waited.timed_out(),
                "a thread waits for something that never comes"
            );
            state = rested;
        }
    }

    pub(super) fn threads(&self) -> usize {
        self.lock().threads
    }

    pub(super) fn run_for(&self, time: Duration) {
        self.run_until(self.now() + time);
    }
}

impl HostTime for Clock {
    fn now(&self) -> Duration {
        self.lock().now
    }

    fn wait(&self, slot: &Slot, seen: u64, until: Option<Duration>) {
        self.waits(until, || slot.rings() != seen);
    }

    fn wall(&self) -> u64 {
        1_000_000 + self.now().as_secs()
    }

    /// A thread that ends works until it is gone. Counted out sooner, the time of the next one, which waits
    /// for that, ran on without it: seconds went by before a busy machine let it end.
    fn counts(&self, begins: bool) {
        if begins {
            self.lock().threads += 1;
            self.stirs();
        } else {
            LEAVES.with_borrow_mut(|leaves| leaves.push(Leaves(self.me.clone())));
        }
    }
}

impl Clock {
    pub(super) fn new() -> Arc<Self> {
        Arc::new_cyclic(|me| Self {
            me: me.clone(),
            ..Self::default()
        })
    }

    fn stirs(&self) {
        self.lock().change += 1;
        self.moved.notify_all();
        self.rested.notify_all();
    }
}

#[test]
fn time_waits_for_a_thread_that_is_on_its_way_out() {
    let (clock, gate) = (Clock::new(), Gate::default());
    clock.counts(true);
    let (time, stands) = (Arc::clone(&clock), gate.clone());
    let thread = std::thread::spawn(move || {
        time.counts(false);
        stands.pass();
    });
    gate.wait_for_one();
    assert_eq!(clock.threads(), 1, "it is not gone yet");
    gate.open();
    clock.run_for(Duration::from_secs(1));
    assert!(thread.is_finished());
    assert_eq!(clock.threads(), 0);
}

#[test]
fn threads_that_rest_let_each_other_sleep() {
    let clock = Clock::new();
    for _ in 0..3 {
        clock.counts(true);
        let time = Arc::clone(&clock);
        std::thread::spawn(move || time.waits(None, || false));
    }
    clock.run_for(Duration::from_secs(1));
    let woken = clock.lock().woken;
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(clock.lock().woken, woken);
}
