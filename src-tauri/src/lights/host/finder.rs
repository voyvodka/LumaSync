//! Looking for lights that are in no list yet. It needs no [`Host`](super::Host): only the sockets, which
//! a host shares with it, so that a brand's port is bound once.
//! docs/architecture/light-host.md, "The search".

use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use lights::driver::{Card, Driver, Met, Outcome, Seek, Trouble, SIGHT};
use lights::drivers::{self, Visit, BRANDS};

use super::hid::{HidDevices, Plugged};
use super::limits;
use super::slot::Slot;
use super::sockets::Sockets;
use super::time::{HostTime, RealTime};
use super::way::{Asked, Place, Seeks};

/// How often one address is asked before nobody is there.
const TRIES: usize = 3;

/// An answer, as its brand reads it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Sighting {
    /// `Card::brand`.
    pub brand: &'static str,
    pub place: Place,
    pub met: Met,
}

type Tells = Arc<dyn Fn(Sighting) + Send + Sync>;

pub(crate) struct Finder {
    pub(super) time: Arc<dyn HostTime>,
    pub(super) seeks: Arc<dyn Seeks>,
    pub(super) hids: HidDevices,
}

impl Finder {
    pub(crate) fn new(sockets: &Sockets) -> Self {
        Self {
            time: Arc::new(RealTime::new()),
            seeks: Arc::new(sockets.clone()),
            hids: HidDevices::system(),
        }
    }

    /// The HID devices of this brand, as the system lists them. None is opened. Blocks for up to a second
    /// where one hangs, and is an `Err` then: nobody can tell what is there.
    pub(crate) fn plugged(&self, brand: &str) -> Outcome<Vec<Plugged>> {
        let brand = BRANDS.iter().find(|one| one.card.brand == brand);
        self.hids.plugged(&brand.ok_or(Trouble::Unsupported)?.card)
    }

    /// Asks once for lights of these brands, and tells every answer while what is returned lives, on
    /// threads of its own and as often as it comes. A brand that cannot be found so is left out: one that
    /// is looked for by its name where one address is asked, one on a cable, and one that never answers.
    /// Whether a brand is offered is for the caller to know.
    pub(crate) fn asks(
        &self,
        brands: &[&str],
        to: Asked,
        tells: impl Fn(Sighting) + Send + Sync + 'static,
    ) -> Searching {
        let mut searching = Searching {
            seeks: Arc::clone(&self.seeks),
            to,
            brands: Vec::new(),
        };
        let tells: Tells = Arc::new(tells);
        for brand in brands {
            let begins = Begins(self, &searching.to, Arc::clone(&tells));
            searching
                .brands
                .extend(drivers::visit(brand, begins).flatten());
        }
        searching
    }

    /// Who is at this one address: nobody else is asked. Where several brands know its answer the first of
    /// `brands` has it. Waits for the answer, or for as long as all tries take.
    pub(crate) fn at(&self, brands: &[&str], place: &Place) -> Option<Sighting> {
        let bell = Arc::<Slot>::default();
        let best = Arc::<Mutex<Option<(usize, Sighting)>>>::default();
        let order: Vec<String> = brands.iter().map(ToString::to_string).collect();
        let (rings, found) = (Arc::clone(&bell), Arc::clone(&best));
        let tells = move |sighting: Sighting| {
            let Some(rank) = order.iter().position(|brand| brand == sighting.brand) else {
                return;
            };
            let mut found = found.lock().unwrap_or_else(PoisonError::into_inner);
            if found.as_ref().is_none_or(|(before, _)| rank < *before) {
                *found = Some((rank, sighting));
            }
            drop(found);
            rings.ring();
        };
        let mut searching = self.asks(brands, Asked::Only(place.clone()), tells);
        let first = searching.brands.first()?.card.brand;
        for tried in 0..TRIES {
            if tried > 0 {
                searching.again();
            }
            let until = self.time.now() + SIGHT;
            loop {
                let rings = bell.rings();
                let is_over = self.time.now() >= until;
                let mut best = best.lock().unwrap_or_else(PoisonError::into_inner);
                // One further down may be right, and a better one is waited for.
                if best
                    .as_ref()
                    .is_some_and(|(_, found)| is_over || found.brand == first)
                {
                    return best.take().map(|(_, sighting)| sighting);
                }
                drop(best);
                if is_over {
                    break;
                }
                self.time.wait(&bell, rings, Some(until));
            }
        }
        None
    }
}

/// Dropped, it lets go of the sockets at once. An answer that is being told by then still arrives.
pub(crate) struct Searching {
    seeks: Arc<dyn Seeks>,
    to: Asked,
    brands: Vec<Asking>,
}

struct Asking {
    card: &'static Card,
    slot: Arc<Slot>,
    /// Answers come for as long as this lives.
    hears: Box<dyn Send>,
}

impl Searching {
    /// Asks the same once more.
    pub(crate) fn again(&mut self) {
        for asking in &mut self.brands {
            // The old one goes after the new one is there, and the socket stays.
            if let Ok(hears) = self.seeks.search(asking.card, &self.to, &asking.slot) {
                asking.hears = hears;
            }
        }
    }
}

impl Drop for Asking {
    fn drop(&mut self) {
        self.slot.close(Duration::ZERO, true);
    }
}

struct Begins<'a>(&'a Finder, &'a Asked, Tells);

impl Visit for Begins<'_> {
    type Output = Option<Asking>;

    fn visit<D: Driver>(self) -> Self::Output {
        let Self(Finder { time, seeks, .. }, to, tells) = self;
        let slot = Arc::<Slot>::default();
        let hears = seeks.search(&D::CARD, to, &slot).ok()?;
        let only = match to {
            Asked::Only(place) => Some(place.ip()?),
            Asked::Everybody => None,
        };
        let listens = Listens {
            slot: Arc::clone(&slot),
            time: Arc::clone(time),
            seeks: Arc::clone(seeks),
            only,
            tells,
        };
        #[cfg(test)]
        time.counts(true);
        std::thread::Builder::new()
            .name("lumasync-lights-find".into())
            .spawn(move || listens.run::<D>())
            .inspect_err(|error| log::warn!("[lights] no thread for a search: {error}"))
            .ok()?;
        Some(Asking {
            card: &D::CARD,
            slot,
            hears,
        })
    }
}

struct Listens {
    slot: Arc<Slot>,
    time: Arc<dyn HostTime>,
    seeks: Arc<dyn Seeks>,
    only: Option<Ipv4Addr>,
    tells: Tells,
}

#[cfg(test)]
impl Drop for Listens {
    fn drop(&mut self) {
        self.time.counts(false);
    }
}

impl Listens {
    fn run<D: Driver>(self) {
        loop {
            let rings = self.slot.rings();
            while self.slot.closing().is_none() {
                let Some((from, sight)) = self.slot.take_sight() else {
                    break;
                };
                let sighting = match D::CARD.seek {
                    // It listens, and that is all that is known of it.
                    Seek::Here => Some((Place::Here, Met::default())),
                    _ => from.and_then(|ip| self.place(ip)).zip(D::met(&sight)),
                };
                if let Some((place, met)) = sighting {
                    (self.tells)(Sighting {
                        brand: D::CARD.brand,
                        place,
                        met: limits::met(met),
                    });
                }
            }
            if self.slot.closing().is_some() {
                return;
            }
            self.time.wait(&self.slot, rings, None);
        }
    }

    /// A light that nothing could be sent to is none, and a socket hears more than was asked for here.
    fn place(&self, from: Ipv4Addr) -> Option<Place> {
        let place = Place::Net(from);
        let is_meant = self.only.is_none_or(|only| only == from);
        (is_meant && self.seeks.reaches(&place)).then_some(place)
    }
}

#[cfg(test)]
use super::hid::{Handle, Hids, Listed, Shut};
#[cfg(test)]
use super::way::Plug;
#[cfg(test)]
use lights::driver::Hid;

/// A network of made-up answers, for the tests of whoever looks for lights: it notes what was asked and
/// of whom, and answers at once.
#[cfg(test)]
#[derive(Default)]
pub(crate) struct Air {
    lights: Mutex<Vec<(&'static str, Place, Vec<u8>)>>,
    asked: Mutex<Vec<(&'static str, Asked)>>,
    listening: Arc<()>,
    plugged: Mutex<Vec<Listed>>,
    /// The system cannot list them.
    fails: std::sync::atomic::AtomicBool,
    /// Held while one of them hangs in the list.
    hangs: Mutex<()>,
    asks_for_plugs: std::sync::atomic::AtomicUsize,
}

/// Time for a question to that network: whoever waits for an answer waits until every thread that listens has
/// read what there is, however long the machine takes, and then the time is over at once.
#[cfg(test)]
#[derive(Default)]
struct AirTime {
    state: Mutex<AirState>,
    moved: std::sync::Condvar,
}

#[cfg(test)]
#[derive(Default)]
struct AirState {
    now: Duration,
    listeners: usize,
    resting: usize,
}

#[cfg(test)]
impl AirTime {
    fn change(&self, change: impl FnOnce(&mut AirState)) {
        change(&mut self.state.lock().unwrap());
        self.moved.notify_all();
    }
}

#[cfg(test)]
impl HostTime for AirTime {
    fn now(&self) -> Duration {
        self.state.lock().unwrap().now
    }

    fn wait(&self, slot: &Slot, seen: u64, until: Option<Duration>) {
        let Some(until) = until else {
            // It answers at once: what a listener was not told before its first rest nobody will say.
            self.change(|state| state.resting += 1);
            slot.wait(seen, None);
            return self.change(|state| state.resting -= 1);
        };
        let works = |state: &mut AirState| state.resting < state.listeners;
        let state = self.state.lock().unwrap();
        let far_off = crate::test_wait::FAR_OFF;
        let (mut state, waited) = self
            .moved
            .wait_timeout_while(state, far_off, works)
            .unwrap();
        assert!(!waited.timed_out(), "a thread that listens never rests");
        if slot.rings() == seen {
            state.now = state.now.max(until);
        }
    }

    fn wall(&self) -> u64 {
        0
    }

    fn counts(&self, begins: bool) {
        self.change(|state| match begins {
            true => state.listeners += 1,
            false => state.listeners -= 1,
        });
    }
}

#[cfg(test)]
impl Air {
    /// Whoever asks for `brand` there gets these bytes, wherever `place` is.
    pub(crate) fn light(&self, brand: &'static str, place: Place, answer: &[u8]) {
        let light = (brand, place, answer.to_vec());
        self.lights.lock().unwrap().push(light);
    }

    /// A HID device is there, or is another one now. `usage`: page and usage.
    pub(crate) fn plugs(&self, path: &str, plug: Plug, usage: (u16, u16), name: Option<&str>) {
        self.unplugs(path);
        self.plugged.lock().unwrap().push(Listed {
            path: path.to_string(),
            plug,
            usage,
            name: name.map(str::to_string),
        });
    }

    pub(crate) fn fails(&self, fails: bool) {
        self.fails.store(fails, std::sync::atomic::Ordering::SeqCst);
    }

    /// Whoever asks for the list waits until this is dropped. How many wait is counted from here on.
    pub(crate) fn holds(&self) -> impl Drop + '_ {
        let held = self.hangs.lock().unwrap();
        let none = std::sync::atomic::Ordering::SeqCst;
        self.asks_for_plugs.store(0, none);
        held
    }

    pub(crate) fn asks_for_plugs(&self) -> usize {
        self.asks_for_plugs
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    pub(crate) fn unplugs(&self, path: &str) {
        self.plugged.lock().unwrap().retain(|on| on.path != path);
    }

    /// Every question so far.
    pub(crate) fn asked(&self) -> Vec<(&'static str, Asked)> {
        self.asked.lock().unwrap().clone()
    }

    /// A search is under way: something would be heard.
    pub(crate) fn is_heard(&self) -> bool {
        Arc::strong_count(&self.listening) > 1
    }
}

#[cfg(test)]
impl Seeks for Air {
    fn search(
        &self,
        card: &'static Card,
        to: &Asked,
        slot: &Arc<Slot>,
    ) -> lights::driver::Outcome<Box<dyn Send>> {
        let is_asked = match card.seek {
            Seek::Ask { .. } => true,
            Seek::Mdns(_) => *to == Asked::Everybody,
            Seek::Here => matches!(to, Asked::Everybody | Asked::Only(Place::Here)),
            Seek::Serial(_) | Seek::Hid(_) | Seek::ByHand => false,
        };
        if !is_asked {
            return Err(lights::driver::Trouble::Unsupported);
        }
        self.asked.lock().unwrap().push((card.brand, to.clone()));
        for (brand, place, answer) in &*self.lights.lock().unwrap() {
            let hears = match to {
                Asked::Only(asked) => asked == place,
                Asked::Everybody => true,
            };
            if hears && *brand == card.brand {
                slot.see((place.ip(), answer.clone()));
            }
        }
        Ok(Box::new(Arc::clone(&self.listening)))
    }

    fn reaches(&self, place: &Place) -> bool {
        Sockets::default().reaches(place)
    }
}

#[cfg(test)]
impl Hids for Air {
    fn listed(&self, _: &'static [Hid]) -> Result<Vec<Listed>, String> {
        let now = std::sync::atomic::Ordering::SeqCst;
        self.asks_for_plugs.fetch_add(1, now);
        drop(self.hangs.lock().unwrap());
        if self.fails.load(now) {
            return Err("made up".to_string());
        }
        Ok(self.plugged.lock().unwrap().clone())
    }

    fn open(&self, _: &str) -> Result<Box<dyn Handle>, Shut> {
        panic!("whoever looks for lights opens none");
    }
}

#[cfg(test)]
impl Finder {
    pub(crate) fn over(air: &Arc<Air>) -> Self {
        Self {
            time: Arc::new(AirTime::default()),
            seeks: Arc::clone(air) as Arc<dyn Seeks>,
            hids: HidDevices::over(Arc::clone(air) as Arc<dyn Hids>, crate::test_wait::FAR_OFF),
        }
    }
}
