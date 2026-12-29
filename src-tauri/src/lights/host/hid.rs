//! A HID device. One thread owns it and does everything that is done to it, because no system ends a call
//! into a device that hangs. Whoever writes waits a second at most.
//! docs/architecture/light-host.md, "A HID device".

#[cfg(target_os = "windows")]
mod hardware;
mod system;

use std::io::ErrorKind;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Weak};
use std::time::Duration;

use lights::driver::{Card, Hid, Outcome, Request, Seek, Trouble, UserStep};
use lights::drivers::BRANDS;

use super::cable::TAKEN;
use super::journal::Journal;
use super::shared::Shared;
use super::slot::Slot;
use super::sockets::{Ear, Ears};
use super::way::{Parts, Place, Plug, Secret, Turns, Way};

/// In [`Trouble::Refused`], of a HID device: the system lets only its administrator open it. Linux does
/// that without `udev/60-lumasync.rules`.
pub(crate) const NO_PERMISSION: i64 = -2;
/// A device that has not done what it was told by then hangs.
const HANGS: Duration = Duration::from_secs(1);
/// One look at what a device says. Who lets go of it is heard of between two.
const READ: Duration = Duration::from_millis(100);
/// No light says more in one report.
const REPORT: usize = 4096;

/// The system's HID devices, behind a seam.
pub(super) trait Hids: Send + Sync {
    /// Those with one of these ids, one entry for each usage. Nothing is written to any.
    fn listed(&self, ids: &'static [Hid]) -> Result<Vec<Listed>, String>;
    fn open(&self, path: &str) -> Result<Box<dyn Handle>, Shut>;
    /// The system lights this device itself.
    fn lights_itself(&self, _path: &str) -> bool {
        false
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Listed {
    pub(super) path: String,
    pub(super) plug: Plug,
    /// Usage page and usage.
    pub(super) usage: (u16, u16),
    pub(super) name: Option<String>,
}

/// Why it did not open.
#[derive(Clone, Debug, PartialEq)]
pub(super) enum Shut {
    NoPermission,
    Other(String),
}

/// Every call may last for as long as the device hangs, and so may the end of it. `TimedOut`: the system
/// gave up by itself.
pub(super) trait Handle: Send {
    /// With its id in front, 0 for a device without.
    fn write(&mut self, report: &[u8], feature: bool) -> std::io::Result<()>;
    /// The feature report of this id, which stands in front.
    fn feature(&mut self, id: u8, len: usize) -> std::io::Result<Vec<u8>>;
    fn descriptor(&mut self) -> std::io::Result<Vec<u8>>;
    /// The next input report, `0` when none came.
    fn read(&mut self, report: &mut [u8], within: Duration) -> std::io::Result<usize>;
}

/// A light of a brand that is plugged into this computer.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Plugged {
    /// `Card::brand`.
    pub brand: &'static str,
    pub place: Place,
    pub plug: Plug,
    /// The device's own.
    pub name: Option<String>,
}

pub(super) struct HidDevices {
    lists: Arc<Lists>,
    /// By path.
    open: Shared<String, Device>,
    /// [`HANGS`], of a call to an open device.
    pub(super) calls: Duration,
}

struct Lists {
    system: Arc<dyn Hids>,
    /// By brand: the system asks each device for its name, and one may hang in that.
    reading: Shared<&'static str, Vec<Listed>>,
    hangs: Duration,
}

impl Lists {
    fn reads(&self, card: &'static Card, slot: &Arc<Slot>) -> Outcome<Arc<Vec<Listed>>> {
        let Seek::Hid(ids) = card.seek else {
            return Err(Trouble::Unsupported);
        };
        let system = Arc::clone(&self.system);
        let reads = move || {
            system.listed(ids).map(Arc::new).map_err(|error| {
                log::warn!("[lights] the HID devices could not be listed: {error}");
                Trouble::Silent
            })
        };
        let within = Some(self.hangs);
        // Never one that was read before: a plug may be out by now.
        self.reading.get(card.brand, |_| false, slot, within, reads)
    }

    /// One that hangs while it is asked for its name is still there.
    fn has(&self, card: &'static Card, path: &str) -> bool {
        self.reads(card, &Arc::default())
            .map_or(true, |all| all.iter().any(|on| on.path == path))
    }

    fn why(&self, card: &'static Card, path: &str, error: ErrorKind) -> Trouble {
        match error {
            _ if !self.has(card, path) => Trouble::Gone,
            ErrorKind::TimedOut => Trouble::NeedsUser(UserStep::Replug),
            // Windows opens one that another program has for itself, and takes no byte for it.
            ErrorKind::PermissionDenied => Trouble::Refused(TAKEN),
            // It may be on its way out of the list.
            _ => Trouble::Silent,
        }
    }
}

/// Whose a device with colours of its own is, by the vendor's number in USB.
const MAKERS: &[(u16, &str)] = &[
    (0x03F0, "HP"),
    (0x045E, "Microsoft"),
    (0x046A, "Cherry"),
    (0x046D, "Logitech"),
    (0x0B05, "ASUS"),
    (0x1038, "SteelSeries"),
    (0x1462, "MSI"),
    (0x1532, "Razer"),
    (0x17EF, "Lenovo"),
    (0x1B1C, "Corsair"),
    (0x1E7D, "Roccat"),
    (0x31E3, "Wooting"),
    (0x3434, "Keychron"),
    (0x413C, "Dell"),
];

fn with_its_maker(vid: u16, name: Option<&str>) -> Option<String> {
    let maker = MAKERS.iter().find(|(of, _)| *of == vid);
    let maker = maker.map(|(_, maker)| *maker);
    match (maker, name) {
        (Some(maker), Some(name)) if !name.to_lowercase().contains(&maker.to_lowercase()) => {
            Some(format!("{maker} {name}"))
        }
        (maker, name) => name.or(maker).map(str::to_string),
    }
}

/// Of a list the devices this brand may open, each once.
fn of_the_brand<'a>(ids: &[Hid], listed: &'a [Listed]) -> Vec<&'a Listed> {
    let mut ours: Vec<&Listed> = Vec::new();
    for on in listed {
        let is_it = |id: &Hid| {
            id.vid.is_none_or(|vid| vid == on.plug.vid)
                && id.pid.is_none_or(|pid| pid == on.plug.pid)
                && id.usage.is_none_or(|usage| usage == on.usage)
        };
        if ids.iter().any(is_it) && ours.iter().all(|other| other.path != on.path) {
            ours.push(on);
        }
    }
    ours
}

/// Whether the light that was at `path` is among those that are `plugged` in, by the rule it is opened by.
pub(crate) fn is_plugged(plugged: &[Plugged], path: &str, plug: Option<&Plug>) -> bool {
    plugged_at(plugged, path, plug).is_some()
}

/// The path it is at now, by the same rule.
pub(crate) fn plugged_at<'a>(
    plugged: &'a [Plugged],
    path: &str,
    plug: Option<&Plug>,
) -> Option<&'a str> {
    let there = plugged.iter().filter_map(|on| match &on.place {
        Place::Hid(path) => Some((path.as_str(), &on.plug)),
        _ => None,
    });
    let there: Vec<_> = there.collect();
    match plug {
        Some(plug) => found_again(&there, path, plug),
        None => there.iter().map(|(at, _)| *at).find(|at| *at == path),
    }
}

/// Where `plug` is by now, of the paths and devices that are `ours`. By its serial number it is known at any
/// path. Without one it is known by the socket it is in, and where the system names none, by being the only one:
/// unlike a serial chip's, these ids are on nothing but the brand's own devices.
fn found_again<'a>(ours: &[(&'a str, &Plug)], path: &str, plug: &Plug) -> Option<&'a str> {
    let own = plug.own_serial();
    let is_it = |(_, on): &&(&str, &Plug)| {
        (on.vid, on.pid) == (plug.vid, plug.pid) && on.own_serial() == own
    };
    let of_its_kind: Vec<_> = ours.iter().filter(is_it).copied().collect();
    let found = match of_its_kind[..] {
        [only] if own.is_some() || plug.location.is_none() => Some(only),
        _ => of_its_kind
            .into_iter()
            .find(|(at, on)| match &plug.location {
                Some(_) => on.location == plug.location,
                None => *at == path,
            }),
    };
    found.map(|(at, _)| at)
}

impl HidDevices {
    pub(super) fn system() -> Self {
        Self::over(Arc::new(system::SystemHids), HANGS)
    }

    pub(super) fn over(system: Arc<dyn Hids>, hangs: Duration) -> Self {
        Self {
            lists: Arc::new(Lists {
                system,
                reading: Shared::default(),
                hangs,
            }),
            open: Shared::default(),
            calls: hangs,
        }
    }

    pub(super) fn system_lights(&self, path: &str) -> bool {
        self.lists.system.lights_itself(path)
    }

    /// What is plugged in of this brand. Nothing is opened. A device that another brand names by its ids is
    /// that brand's, whatever it can do besides. `Err`: nobody can tell now, which is no empty list.
    pub(super) fn plugged(&self, card: &'static Card) -> Outcome<Vec<Plugged>> {
        let Seek::Hid(ids) = card.seek else {
            return Err(Trouble::Unsupported);
        };
        let listed = self.lists.reads(card, &Arc::default())?;
        let is_anothers = |on: &&Listed| {
            let names = |id: &Hid| (id.vid, id.pid) == (Some(on.plug.vid), Some(on.plug.pid));
            BRANDS.iter().any(|other| {
                let ids = match other.card.seek {
                    Seek::Hid(ids) if other.card.brand != card.brand => ids,
                    _ => return false,
                };
                ids.iter().any(names)
            })
        };
        let ours = of_the_brand(ids, &listed).into_iter();
        let ours = ours.filter(|on| !is_anothers(on));
        let ours = ours.map(|on| Plugged {
            brand: card.brand,
            place: Place::Hid(on.path.clone()),
            plug: on.plug.clone(),
            name: match ids.iter().all(|id| id.vid.is_some()) {
                true => on.name.clone(),
                // Of any maker, and the brand says nothing of which.
                false => with_its_maker(on.plug.vid, on.name.as_deref()),
            },
        });
        Ok(ours.collect())
    }

    /// `path` and `plug` as [`Ways::open`](super::way::Ways::open) has them.
    pub(super) fn open(
        &self,
        card: &'static Card,
        path: &str,
        plug: Option<&Plug>,
        feature: bool,
        journal: &Arc<Journal>,
        slot: &Arc<Slot>,
    ) -> Outcome<Box<dyn Way>> {
        let Seek::Hid(ids) = card.seek else {
            return Err(Trouble::Unsupported);
        };
        let listed = self.lists.reads(card, slot)?;
        let ours = of_the_brand(ids, &listed);
        let there: Vec<_> = ours.iter().map(|on| (on.path.as_str(), &on.plug)).collect();
        let path = match plug {
            Some(plug) => found_again(&there, path, plug).ok_or(Trouble::Gone)?,
            None => path,
        };
        let found = ours.iter().find(|on| on.path == path).copied();
        let Listed { path, plug, .. } = found.ok_or(Trouble::Gone)?.clone();
        // Its thread is still in it, and a second one would only join that.
        let hangs = |device: &Arc<Device>| device.hangs.load(Ordering::Acquire);
        if self.open.there(path.clone()).as_ref().is_some_and(hangs) {
            return Err(Trouble::NeedsUser(UserStep::Replug));
        }
        let (lists, journal) = (Arc::clone(&self.lists), Arc::clone(journal));
        let at = path.clone();
        let makes = move || Device::open(lists, card, at, feature, &journal);
        let within = Some(self.lists.hangs);
        let is_good = |device: &Device| !device.over.load(Ordering::Acquire);
        let device = self
            .open
            .get(path.clone(), is_good, slot, within, makes)
            .map_err(|trouble| match trouble {
                Trouble::TimedOut => Trouble::NeedsUser(UserStep::Replug),
                other => other,
            })?;
        device.parts.joins(slot);
        let (tells, done) = channel();
        Ok(Box::new(HidWay {
            _ear: device.ears.joins(None, slot),
            slot: Arc::clone(slot),
            feature,
            calls: self.calls,
            at: (Place::Hid(path), plug),
            buffer: Vec::new(),
            tells,
            done,
            device,
        }))
    }
}

/// An open device, for every light on it.
struct Device {
    card: &'static Card,
    path: String,
    lists: Arc<Lists>,
    tasks: Sender<Task>,
    /// It has not done what it was told. Nothing more is written to it.
    hangs: AtomicBool,
    /// Nobody listens to it any more.
    over: Arc<AtomicBool>,
    ears: Arc<Ears>,
    turns: Arc<Turns>,
    parts: Arc<Parts>,
}

struct Task {
    does: Does,
    /// What is written, and what came back.
    bytes: Vec<u8>,
    done: Sender<Done>,
}

enum Does {
    Write { feature: bool },
    Feature { id: u8, len: usize },
    Descriptor,
}

type Done = std::io::Result<Vec<u8>>;

impl Device {
    fn open(
        lists: Arc<Lists>,
        card: &'static Card,
        path: String,
        feature: bool,
        journal: &Journal,
    ) -> Outcome<Arc<Self>> {
        let opens = || {
            lists.system.open(&path).map_err(|shut| {
                log::warn!("[lights] a HID device of {} is shut: {shut:?}", card.brand);
                match shut {
                    Shut::NoPermission => Trouble::Refused(NO_PERMISSION),
                    Shut::Other(_) if lists.has(card, &path) => Trouble::Refused(TAKEN),
                    Shut::Other(_) => Trouble::Gone,
                }
            })
        };
        let handle = opens()?;
        // Who writes cannot read meanwhile. One that takes feature reports answers in them too.
        let ear = (card.answers && !feature).then(opens).transpose()?;
        let (tasks, told) = channel();
        let device = format!("hid:{path}");
        let held = journal.held(&device);
        let device = Arc::new(Self {
            card,
            path,
            lists,
            tasks,
            hangs: AtomicBool::new(false),
            over: Arc::default(),
            ears: Arc::default(),
            turns: Turns::new(card.apart, true),
            parts: Parts::of(Some(device), held),
        });
        let owned = Arc::downgrade(&device);
        let runs = |name: &str, run: Box<dyn FnOnce() + Send>| {
            let thread = std::thread::Builder::new().name(name.into()).spawn(run);
            thread.map(drop).map_err(|error| {
                log::warn!("[lights] no thread for a HID device: {error}");
                Trouble::Silent
            })
        };
        runs(
            "lumasync-lights-hid",
            Box::new(move || owns(handle, &told, &owned)),
        )?;
        if let Some(ear) = ear {
            let listens = Listens {
                card,
                path: device.path.clone(),
                lists: Arc::clone(&device.lists),
                over: Arc::clone(&device.over),
                ears: Arc::clone(&device.ears),
            };
            runs("lumasync-lights-hid-ear", Box::new(|| listens.runs(ear)))?;
        }
        Ok(device)
    }

    fn gives_up(&self) {
        self.hangs.store(true, Ordering::Release);
        self.over.store(true, Ordering::Release);
    }
}

impl Drop for Device {
    fn drop(&mut self) {
        self.over.store(true, Ordering::Release);
    }
}

/// The device's own thread, until the last light has let go of it. The one that is inside a call keeps the
/// device from being opened a second time.
fn owns(mut handle: Box<dyn Handle>, tasks: &Receiver<Task>, device: &Weak<Device>) {
    while let Ok(Task { does, bytes, done }) = tasks.recv() {
        let Some(device) = device.upgrade() else {
            return;
        };
        let answer = match does {
            Does::Write { feature } => handle.write(&bytes, feature).map(|()| bytes),
            Does::Feature { id, len } => handle.feature(id, len),
            Does::Descriptor => handle.descriptor(),
        };
        if matches!(&answer, Err(error) if error.kind() == ErrorKind::TimedOut) {
            device.gives_up();
        }
        let _ = done.send(answer);
        if device.hangs.load(Ordering::Acquire) {
            // This may take as long as what it did not do.
            drop(handle);
            return;
        }
    }
}

/// The thread that hears a device for as long as it is open. An answer nobody reads can hang one.
struct Listens {
    card: &'static Card,
    path: String,
    lists: Arc<Lists>,
    over: Arc<AtomicBool>,
    ears: Arc<Ears>,
}

impl Listens {
    fn runs(self, mut ear: Box<dyn Handle>) {
        let mut report = vec![0; REPORT];
        while !self.over.load(Ordering::Acquire) {
            match ear.read(&mut report, READ) {
                Ok(0) => {}
                Ok(length) => self
                    .ears
                    .each(|_, slot| slot.hear(report[..length].to_vec())),
                Err(error) if error.kind() == ErrorKind::Interrupted => {}
                Err(error) => {
                    log::debug!("[lights] a HID device stopped being heard: {error}");
                    // First, so that nobody told here gets this one again.
                    self.over.store(true, Ordering::Release);
                    let trouble = self.lists.why(self.card, &self.path, error.kind());
                    return self.ears.each(|_, slot| slot.broke(trouble));
                }
            }
        }
    }
}

struct HidWay {
    device: Arc<Device>,
    _ear: Ear,
    slot: Arc<Slot>,
    feature: bool,
    calls: Duration,
    at: (Place, Plug),
    /// Goes to the device's thread and comes back.
    buffer: Vec<u8>,
    tells: Sender<Done>,
    done: Receiver<Done>,
}

impl HidWay {
    fn does(&mut self, does: Does, bytes: Vec<u8>) -> Outcome<Vec<u8>> {
        let device = &self.device;
        let why = |error| device.lists.why(device.card, &device.path, error);
        if device.hangs.load(Ordering::Acquire) {
            return Err(why(ErrorKind::TimedOut));
        }
        let done = self.tells.clone();
        let is_told = device.tasks.send(Task { does, bytes, done });
        is_told.map_err(|_| Trouble::Gone)?;
        match self.done.recv_timeout(self.calls) {
            Ok(Ok(bytes)) => Ok(bytes),
            Ok(Err(error)) => {
                log::warn!("[lights] a HID device did not do it: {error}");
                Err(why(error.kind()))
            }
            Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => {
                log::warn!("[lights] a HID device hangs; its thread is left to it");
                device.gives_up();
                Err(why(ErrorKind::TimedOut))
            }
        }
    }
}

impl Way for HidWay {
    fn turns(&self) -> &Arc<Turns> {
        &self.device.turns
    }

    fn parts(&self) -> &Arc<Parts> {
        &self.device.parts
    }

    fn send(&mut self, bytes: &[u8], _: Option<u16>) -> Outcome<()> {
        let mut report = std::mem::take(&mut self.buffer);
        report.clear();
        report.extend_from_slice(bytes);
        let feature = self.feature;
        self.buffer = self.does(Does::Write { feature }, report)?;
        Ok(())
    }

    /// No device has another port.
    fn ask(&mut self, _: &Request, _: Option<&Secret>, question: u64) {
        self.slot.answers(question, Err(Trouble::Unsupported));
    }

    fn feature(&mut self, id: u8, len: usize) -> Outcome<Vec<u8>> {
        self.does(Does::Feature { id, len }, Vec::new())
    }

    fn descriptor(&mut self) -> Outcome<Vec<u8>> {
        self.does(Does::Descriptor, Vec::new())
    }

    fn plug(&self) -> Option<(Place, Plug)> {
        Some(self.at.clone())
    }
}
