//! A connection or a device that several lights share: made once, on a thread of its own, for every light
//! that wants it meanwhile. docs/architecture/light-host.md, "A connection that several lights share".

use std::collections::HashMap;
use std::hash::Hash;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant};

use lights::driver::{Outcome, Trouble};

use super::slot::Slot;

fn lock<T>(shared: &Mutex<T>) -> MutexGuard<'_, T> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

/// By where each is.
pub(super) struct Shared<K, T>(Mutex<HashMap<K, Arc<Mutex<At<T>>>>>);

impl<K, T> Default for Shared<K, T> {
    fn default() -> Self {
        Self(Mutex::default())
    }
}

/// The one that is there, or the one being made.
struct At<T> {
    there: Weak<T>,
    making: Option<Arc<Making<T>>>,
}

struct Making<T>(Mutex<Made<T>>);

struct Made<T> {
    it: Option<Outcome<Arc<T>>>,
    /// Rung when it is there, or failed.
    waiting: Vec<Arc<Slot>>,
}

impl<T> Making<T> {
    fn is_over(&self, it: Outcome<Arc<T>>) {
        let mut made = lock(&self.0);
        made.it = Some(it);
        let waiting = std::mem::take(&mut made.waiting);
        drop(made);
        waiting.iter().for_each(|slot| slot.ring());
    }

    fn waits(&self, slot: &Arc<Slot>, within: Option<Duration>) -> Outcome<Arc<T>> {
        let told = || (slot.wants(), slot.closing());
        let was = told();
        let began = Instant::now();
        lock(&self.0).waiting.push(Arc::clone(slot));
        loop {
            let rings = slot.rings();
            if let Some(it) = &lock(&self.0).it {
                return it.clone();
            }
            if told() != was {
                return Err(Trouble::Cancelled);
            }
            let left = within.map(|within| within.saturating_sub(began.elapsed()));
            if left.is_some_and(|left| left.is_zero()) {
                return Err(Trouble::TimedOut);
            }
            slot.wait(rings, left);
        }
    }
}

impl<K: Eq + Hash, T: Send + Sync + 'static> Shared<K, T> {
    fn at(&self, at: K) -> Arc<Mutex<At<T>>> {
        let mut all = lock(&self.0);
        let at = all.entry(at).or_insert_with(|| {
            Arc::new(Mutex::new(At {
                there: Weak::new(),
                making: None,
            }))
        });
        Arc::clone(at)
    }

    /// Whoever comes while one is being made gets that one, or its failure. [`Trouble::Cancelled`] when the
    /// light is wanted differently before that, and [`Trouble::TimedOut`] after `within`: the thread that
    /// makes it is left to it, and is still the only one the next time.
    pub(super) fn get(
        &self,
        at: K,
        is_good: impl FnOnce(&T) -> bool,
        slot: &Arc<Slot>,
        within: Option<Duration>,
        makes: impl FnOnce() -> Outcome<Arc<T>> + Send + 'static,
    ) -> Outcome<Arc<T>> {
        let place = self.at(at);
        let making = {
            let mut at = lock(&place);
            if let Some(there) = at.there.upgrade().filter(|there| is_good(there)) {
                return Ok(there);
            }
            match &at.making {
                Some(making) => Arc::clone(making),
                None => {
                    // Its thread finds itself there when it is done, because `place` is locked.
                    let making = begins(&place, makes)?;
                    at.making = Some(Arc::clone(&making));
                    making
                }
            }
        };
        making.waits(slot, within)
    }

    pub(super) fn there(&self, at: K) -> Option<Arc<T>> {
        let place = self.at(at);
        let at = lock(&place);
        at.there.upgrade()
    }

    /// How many wait for the one being made.
    #[cfg(test)]
    pub(super) fn waiting(&self, at: K) -> usize {
        let place = self.at(at);
        let making = lock(&place).making.clone();
        making.map_or(0, |making| lock(&making.0).waiting.len())
    }
}

fn begins<T: Send + Sync + 'static>(
    place: &Arc<Mutex<At<T>>>,
    makes: impl FnOnce() -> Outcome<Arc<T>> + Send + 'static,
) -> Outcome<Arc<Making<T>>> {
    let making = Arc::new(Making(Mutex::new(Made {
        it: None,
        waiting: Vec::new(),
    })));
    let (made, place) = (Arc::clone(&making), Arc::clone(place));
    std::thread::Builder::new()
        .name("lumasync-lights-open".into())
        .spawn(move || {
            let it = makes();
            {
                let mut at = lock(&place);
                at.making = None;
                at.there = it.as_ref().map_or_else(|_| Weak::new(), Arc::downgrade);
            }
            made.is_over(it);
        })
        .map_err(|error| {
            log::warn!("[lights] no thread for a connection: {error}");
            Trouble::Silent
        })?;
    Ok(making)
}
