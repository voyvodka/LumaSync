//! The way to a light, whatever it is made of: a UDP socket, a TCP connection, a serial port, a HID
//! device. Everything that comes from the light is told to its slot. What several lights share is here too:
//! whose turn it is to write, and which parts of one device the app holds.
//! docs/architecture/light-host.md, "A connection that several lights share".

use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

use lights::driver::{Before, Card, Held, Outcome, Request, Setup, Trouble, UsbDevice, UserStep};

use super::slot::Slot;

/// Where a light is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Place {
    Net(Ipv4Addr),
    /// A serial port, by its name.
    Port(String),
    /// A HID device, by the system's path to it.
    Hid(String),
    /// A program on this computer.
    Here,
}

impl Place {
    pub(super) fn ip(&self) -> Option<Ipv4Addr> {
        match self {
            Self::Net(ip) => Some(*ip),
            Self::Here => Some(Ipv4Addr::LOCALHOST),
            Self::Port(_) | Self::Hid(_) => None,
        }
    }
}

/// A light's saved login. It never shows in a log.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Secret(pub(crate) String);

impl std::fmt::Debug for Secret {
    fn fmt(&self, out: &mut std::fmt::Formatter) -> std::fmt::Result {
        out.write_str("Secret")
    }
}

/// Where a light's login is asked for. The light's own thread asks, when it first connects: a keychain that
/// waits for a password holds that light and no other.
#[derive(Clone)]
pub(crate) struct Key {
    reads: Option<Reads>,
    /// It is in no keychain yet, so no light that is in the list has it.
    is_new: bool,
}

type Reads = Arc<dyn Fn() -> Result<Option<Secret>, String> + Send + Sync>;

impl Key {
    /// The light needs none, or has none yet.
    pub(crate) fn none() -> Self {
        Self {
            reads: None,
            is_new: false,
        }
    }

    /// One that is in no keychain yet.
    pub(crate) fn held(secret: Secret) -> Self {
        Self {
            is_new: true,
            ..Self::kept(move || Ok(Some(secret.clone())))
        }
    }

    /// `Ok(None)`: there is none, and only a new pairing helps. `Err`: nobody can tell now, because the
    /// keychain is locked or absent. The two must not be mixed up, or a person pairs again for nothing.
    pub(crate) fn kept(
        reads: impl Fn() -> Result<Option<Secret>, String> + Send + Sync + 'static,
    ) -> Self {
        Self {
            reads: Some(Arc::new(reads)),
            is_new: false,
        }
    }

    pub(super) fn is_new(&self) -> bool {
        self.is_new
    }

    pub(in crate::lights) fn read(&self) -> Outcome<Option<Secret>> {
        let Some(reads) = &self.reads else {
            return Ok(None);
        };
        reads().map_err(|error| {
            log::debug!("[lights] a key cannot be read now: {error}");
            Trouble::Refused(KEYS_LOCKED)
        })
    }
}

impl std::fmt::Debug for Key {
    fn fmt(&self, out: &mut std::fmt::Formatter) -> std::fmt::Result {
        out.write_str("Key")
    }
}

/// In [`Trouble::Refused`]: the keychain cannot be read now. Tried again by itself, like any refusal. No
/// device says this number.
pub(crate) const KEYS_LOCKED: i64 = i64::MIN;

/// A shorter serial number tells nothing: many boards say `0001`, and Windows makes up a digit for one that
/// has none.
const SHORTEST_SERIAL: usize = 6;

/// A USB device, as far as the system tells one from another.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Plug {
    pub vid: u16,
    pub pid: u16,
    pub serial: Option<String>,
    /// The socket it is in, by its place in the USB tree.
    pub location: Option<String>,
}

impl Plug {
    /// The serial number, where it tells this device from the next one of its kind.
    pub(crate) fn own_serial(&self) -> Option<&str> {
        let serial = self.serial.as_ref()?.trim();
        let first = serial.chars().next()?;
        let says_something = serial.chars().any(|c| c != first);
        (serial.chars().count() >= SHORTEST_SERIAL && says_something).then_some(serial)
    }

    pub(super) fn device(&self) -> UsbDevice {
        UsbDevice {
            vid: self.vid,
            pid: self.pid,
            serial: self.serial.clone(),
        }
    }
}

/// Whom a search asks.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Asked {
    /// Whoever is at this address, and nobody else ever.
    Only(Place),
    /// The groups of the brand's [`Seek::Ask`](lights::driver::Seek::Ask): it reaches every light of the
    /// brand.
    Everybody,
}

/// Looking for lights, whether a host drives any or not.
pub(super) trait Seeks: Send + Sync {
    /// Asks once. Every answer is a sight in `slot` for as long as what is returned lives, and the brand's
    /// socket with it.
    fn search(&self, card: &'static Card, to: &Asked, slot: &Arc<Slot>) -> Outcome<Box<dyn Send>>;

    /// Something may be sent there. An answer from anywhere else is not one.
    fn reaches(&self, place: &Place) -> bool;
}

pub(super) trait Ways: Seeks {
    /// The way to the light at `place`. What comes from it from now on is told to `slot`. `plug`: the USB
    /// device it is, and none but that one is opened, wherever it is by now.
    fn open(
        &self,
        card: &'static Card,
        place: &Place,
        plug: Option<&Plug>,
        setup: &Setup,
        slot: &Arc<Slot>,
    ) -> Outcome<Box<dyn Way>>;

    /// Windows lights this device itself, by its Dynamic Lighting. That is read and never changed.
    fn system_lights(&self, _: &Place) -> bool {
        false
    }

    /// The firewall of this computer says that nothing sent to this UDP port gets to this app.
    fn shuts_out(&self, _port: u16) -> bool {
        false
    }
}

/// A light that is found, and whose answers the firewall is known to keep: only the user can let them in.
pub(super) const SHUT_OUT: Trouble = Trouble::NeedsUser(UserStep::AllowInFirewall);

/// `trouble` of a light of `card`, by what is known of the way it came.
pub(super) fn by_the_firewall(trouble: Trouble, card: &Card, ways: &dyn Ways) -> Trouble {
    match (trouble, card.wire.answers_on()) {
        (Trouble::Unheard, Some(port)) if ways.shuts_out(port) => SHUT_OUT,
        _ => trouble,
    }
}

pub(super) trait Way: Send {
    fn turns(&self) -> &Arc<Turns>;
    fn parts(&self) -> &Arc<Parts>;

    /// `port`: another one than the card's.
    fn send(&mut self, bytes: &[u8], port: Option<u16>) -> Outcome<()>;

    /// Beside everything else: [`Slot::answers`] is told how it went, with this number.
    fn ask(&mut self, request: &Request, secret: Option<&Secret>, question: u64);

    /// Something is expected from it. A cable is not listened to otherwise.
    fn listens(&mut self, _on: bool) {}

    fn feature(&mut self, _id: u8, _len: usize) -> Outcome<Vec<u8>> {
        Err(Trouble::Unsupported)
    }

    fn descriptor(&mut self) -> Outcome<Vec<u8>> {
        Err(Trouble::Unsupported)
    }

    /// The port it is at, which need not be the one that was asked for, and the device there.
    fn plug(&self) -> Option<(Place, Plug)> {
        None
    }

    /// What it needs after it was opened before it takes a byte.
    fn settles(&self) -> Duration {
        Duration::ZERO
    }

    /// The last call. Returns once everything written has left, or after a limit: closing a port drops
    /// what is queued.
    fn drains(&mut self) {}
}

fn lock<T>(shared: &Mutex<T>) -> MutexGuard<'_, T> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Whose turn it is to write: over the lights of one cable or connection, and on UDP over the lights
/// of a brand.
pub(super) struct Turns {
    /// Between two writes, whoever makes them.
    apart: Duration,
    /// A script runs whole: nobody else writes until it is over.
    whole: bool,
    state: Mutex<Turn>,
}

#[derive(Default)]
struct Turn {
    script: Option<usize>,
    writes: Option<usize>,
    free_at: Duration,
    /// Rung when the turn is free.
    waiting: Vec<Arc<Slot>>,
}

/// A light is known here by its slot.
fn name(slot: &Arc<Slot>) -> usize {
    Arc::as_ptr(slot) as usize
}

/// What ends a wait for the turn.
pub(super) enum Not {
    Before(Duration),
    UntilRung,
}

impl Turns {
    pub(super) fn new(apart: Duration, whole: bool) -> Arc<Self> {
        Arc::new(Self {
            apart,
            whole,
            state: Mutex::default(),
        })
    }

    /// Nobody is in anybody's way.
    fn is_open(&self) -> bool {
        self.apart.is_zero() && !self.whole
    }

    fn wait(turn: &mut Turn, slot: &Arc<Slot>) -> Not {
        if turn.waiting.iter().all(|other| !Arc::ptr_eq(other, slot)) {
            turn.waiting.push(Arc::clone(slot));
        }
        Not::UntilRung
    }

    fn ring(turn: MutexGuard<'_, Turn>, waiting: Vec<Arc<Slot>>) {
        drop(turn);
        waiting.iter().for_each(|slot| slot.ring());
    }

    pub(super) fn begins_script(&self, slot: &Arc<Slot>) -> Result<(), Not> {
        if !self.whole {
            return Ok(());
        }
        let mut turn = lock(&self.state);
        let me = Some(name(slot));
        let free = |owner: Option<usize>| owner.is_none() || owner == me;
        if !free(turn.script) || !free(turn.writes) {
            return Err(Self::wait(&mut turn, slot));
        }
        turn.script = me;
        Ok(())
    }

    pub(super) fn ends_script(&self, slot: &Arc<Slot>) {
        let mut turn = lock(&self.state);
        if turn.script == Some(name(slot)) {
            turn.script = None;
            let waiting = std::mem::take(&mut turn.waiting);
            Self::ring(turn, waiting);
        }
    }

    pub(super) fn begins_write(&self, slot: &Arc<Slot>, now: Duration) -> Result<(), Not> {
        if self.is_open() {
            return Ok(());
        }
        let mut turn = lock(&self.state);
        let me = Some(name(slot));
        if turn.writes.is_some() || !(turn.script.is_none() || turn.script == me) {
            return Err(Self::wait(&mut turn, slot));
        }
        if now < turn.free_at {
            return Err(Not::Before(turn.free_at));
        }
        turn.writes = me;
        Ok(())
    }

    /// `rests`: how long the device is busy with it.
    pub(super) fn ends_write(&self, now: Duration, rests: Duration) {
        if self.is_open() {
            return;
        }
        let mut turn = lock(&self.state);
        turn.writes = None;
        turn.free_at = turn.free_at.max(now + self.apart.max(rests));
        let waiting = std::mem::take(&mut turn.waiting);
        Self::ring(turn, waiting);
    }
}

/// The parts of one device that the app has taken and not put back.
/// See [`Link::held`](lights::driver::Link::held).
#[derive(Default)]
pub(super) struct Parts {
    /// The device in the journal, for one whose parts have to be known after a restart of the app.
    pub(super) device: Option<String>,
    state: Mutex<Taken>,
}

#[derive(Default)]
struct Taken {
    changes: u64,
    held: Vec<Held>,
    lights: Vec<Weak<Slot>>,
}

impl Parts {
    /// `held`: what the journal knows of the device.
    pub(super) fn of(device: Option<String>, held: Vec<Held>) -> Arc<Self> {
        Arc::new(Self {
            device,
            state: Mutex::new(Taken {
                held,
                ..Taken::default()
            }),
        })
    }

    pub(super) fn joins(&self, slot: &Arc<Slot>) {
        lock(&self.state).lights.push(Arc::downgrade(slot));
    }

    /// The list, and a number that is another one after each change.
    pub(super) fn held(&self) -> (u64, Vec<Held>) {
        let state = lock(&self.state);
        (state.changes, state.held.clone())
    }

    pub(super) fn changes(&self) -> u64 {
        lock(&self.state).changes
    }

    fn change(&self, change: impl FnOnce(&mut Vec<Held>)) -> Vec<Held> {
        let mut state = lock(&self.state);
        change(&mut state.held);
        state.changes += 1;
        state.lights.retain(|light| light.strong_count() > 0);
        let lights: Vec<_> = state.lights.iter().filter_map(Weak::upgrade).collect();
        let held = state.held.clone();
        drop(state);
        lights.iter().for_each(|slot| slot.ring());
        held
    }

    pub(super) fn hold(&self, part: u16, before: Option<&Before>) -> Vec<Held> {
        self.change(|held| {
            held.retain(|held| held.part != part);
            held.push(Held {
                part,
                lit: true,
                before: before.cloned(),
            });
        })
    }

    pub(super) fn darken(&self, part: u16) -> Vec<Held> {
        self.change(|held| {
            for held in held.iter_mut().filter(|held| held.part == part) {
                held.lit = false;
            }
        })
    }

    pub(super) fn let_go(&self, part: u16) -> Vec<Held> {
        self.change(|held| held.retain(|held| held.part != part))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: Duration = Duration::from_millis(1);

    #[test]
    fn a_script_on_a_cable_keeps_everybody_else_from_writing() {
        let turns = Turns::new(Duration::ZERO, true);
        let (one, other) = (Arc::default(), Arc::default());
        assert!(turns.begins_script(&one).is_ok());
        assert!(turns.begins_script(&other).is_err());
        assert!(turns.begins_write(&other, MS).is_err());
        assert!(turns.begins_write(&one, MS).is_ok());
        turns.ends_write(MS, Duration::ZERO);
        assert!(turns.begins_write(&other, MS).is_err(), "it goes on");
        let rings = other.rings();
        turns.ends_script(&one);
        assert!(other.rings() > rings, "who waits is told");
        assert!(turns.begins_write(&other, MS).is_ok());
    }

    #[test]
    fn a_script_waits_for_a_write_under_way() {
        let turns = Turns::new(Duration::ZERO, true);
        let (one, other) = (Arc::default(), Arc::default());
        assert!(turns.begins_write(&one, MS).is_ok());
        assert!(turns.begins_script(&other).is_err());
        turns.ends_write(MS, Duration::ZERO);
        assert!(turns.begins_script(&other).is_ok());
    }

    #[test]
    fn the_longer_of_the_brands_gap_and_the_devices_rest_counts_from_the_end_of_a_write() {
        let turns = Turns::new(4 * MS, false);
        let slot = Arc::default();
        let next = |now| match turns.begins_write(&slot, now) {
            Err(Not::Before(at)) => at,
            _ => panic!("it may write already"),
        };
        assert!(turns.begins_write(&slot, 10 * MS).is_ok());
        turns.ends_write(12 * MS, Duration::ZERO);
        assert_eq!(next(13 * MS), 16 * MS);
        assert!(turns.begins_write(&slot, 16 * MS).is_ok());
        turns.ends_write(17 * MS, 50 * MS);
        assert_eq!(next(18 * MS), 67 * MS);
    }

    #[test]
    fn every_light_of_a_device_hears_of_a_part_that_comes_or_goes() {
        let parts = Parts::of(None, vec![]);
        let slot = Arc::default();
        parts.joins(&slot);
        let rings = slot.rings();
        parts.hold(2, None);
        assert_eq!(slot.rings(), rings + 1);
        let lit = |parts: &Parts| -> Vec<(u16, bool)> {
            let held = parts.held().1;
            held.iter().map(|held| (held.part, held.lit)).collect()
        };
        assert_eq!(lit(&parts), [(2, true)]);
        parts.darken(2);
        assert_eq!(lit(&parts), [(2, false)], "dark is not put back");
        parts.let_go(2);
        assert!(lit(&parts).is_empty());
        assert_eq!(parts.changes(), 3);
    }
}
