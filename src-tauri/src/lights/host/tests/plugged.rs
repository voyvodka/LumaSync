//! HID devices: made up, under the host's own threads.

use std::collections::{BTreeSet, VecDeque};
use std::io::ErrorKind;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use lights::driver::{ms, Card, Driver, End, Hid, Outcome, Seek, Setup, Trouble, UserStep, Wire};
use lights::drivers::{Brand, BRANDS};
use lights::life::{State, Want};

use super::super::hid::{Handle, HidDevices, Hids, Listed, Shut};
use super::super::net::Net;
use super::super::slot::{Found, Slot, Wish};
use super::super::time::RealTime;
use super::super::way::Way;
use super::super::{
    Cables, Finder, Host, Journal, Key, LightSpec, Place, Plug, Sockets, NO_PERMISSION, TAKEN,
};
use super::fakes::{picture, Board, BoardFake};
use crate::test_wait::{wait_until, Gate, FAR_OFF};

pub(super) type Answers = Box<dyn FnMut(&[u8]) -> Option<Vec<u8>> + Send>;
pub(super) type Features = Box<dyn FnMut(u8) -> Vec<u8> + Send>;

#[derive(Default)]
pub(super) struct Device {
    /// What was written, and `closed` for each handle.
    did: Mutex<Vec<Vec<u8>>>,
    /// Who writes stands here.
    hangs: Mutex<Option<Gate>>,
    fails: Mutex<Option<ErrorKind>>,
    /// Input reports nobody has read.
    says: Mutex<VecDeque<Vec<u8>>>,
    said: Condvar,
    handles: AtomicUsize,
    pub(super) answers: Mutex<Option<Answers>>,
    /// What it says in a feature report, by its id.
    pub(super) features: Mutex<Option<Features>>,
    pub(super) descriptor: Mutex<Vec<u8>>,
}

impl Device {
    fn says(&self, report: &[u8]) {
        self.says.lock().unwrap().push_back(report.to_vec());
        self.said.notify_all();
    }

    fn fails(&self, with: Option<ErrorKind>) {
        *self.fails.lock().unwrap() = with;
        self.said.notify_all();
    }

    pub(super) fn did(&self) -> Vec<Vec<u8>> {
        self.did.lock().unwrap().clone()
    }

    fn handles(&self) -> usize {
        self.handles.load(Ordering::SeqCst)
    }

    fn hangs(&self) -> Gate {
        let gate = Gate::default();
        *self.hangs.lock().unwrap() = Some(gate.clone());
        gate
    }

    fn does(&self) -> std::io::Result<()> {
        let hangs = self.hangs.lock().unwrap().clone();
        if let Some(gate) = hangs {
            gate.pass();
        }
        match *self.fails.lock().unwrap() {
            Some(kind) => Err(kind.into()),
            None => Ok(()),
        }
    }
}

struct Open(Arc<Device>);

impl Drop for Open {
    fn drop(&mut self) {
        self.0.handles.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Handle for Open {
    fn write(&mut self, report: &[u8], feature: bool) -> std::io::Result<()> {
        self.0.does()?;
        let kind = if feature { &b"feature "[..] } else { b"" };
        self.0.did.lock().unwrap().push([kind, report].concat());
        if let Some(answers) = &mut *self.0.answers.lock().unwrap() {
            answers(report)
                .into_iter()
                .for_each(|said| self.0.says(&said));
        }
        Ok(())
    }

    fn feature(&mut self, id: u8, len: usize) -> std::io::Result<Vec<u8>> {
        self.0.does()?;
        match &mut *self.0.features.lock().unwrap() {
            Some(features) => Ok(features(id)),
            None => Ok(vec![id; len]),
        }
    }

    fn descriptor(&mut self) -> std::io::Result<Vec<u8>> {
        self.0.does()?;
        Ok(self.0.descriptor.lock().unwrap().clone())
    }

    fn read(&mut self, report: &mut [u8], within: Duration) -> std::io::Result<usize> {
        let says = self.0.says.lock().unwrap();
        let quiet = |says: &mut VecDeque<Vec<u8>>| {
            says.is_empty() && self.0.fails.lock().unwrap().is_none()
        };
        let (mut says, _) = self.0.said.wait_timeout_while(says, within, quiet).unwrap();
        if let Some(kind) = *self.0.fails.lock().unwrap() {
            return Err(kind.into());
        }
        let Some(said) = says.pop_front() else {
            return Ok(0);
        };
        report[..said.len()].copy_from_slice(&said);
        Ok(said.len())
    }
}

/// What the system would say of the devices of this computer.
#[derive(Default)]
pub(super) struct System {
    listed: Mutex<Vec<Listed>>,
    devices: Mutex<Vec<(String, Arc<Device>)>>,
    shut: Mutex<Option<Shut>>,
    /// Handles that were asked for.
    opens: AtomicUsize,
    lists: AtomicUsize,
    /// Whoever reads the list stands here, and whoever opens a device.
    list_hangs: Mutex<Option<Gate>>,
    open_hangs: Mutex<Option<Gate>>,
    /// Windows' switch for Dynamic Lighting.
    pub(super) lights_itself: AtomicBool,
}

impl Hids for System {
    fn listed(&self, _: &'static [Hid]) -> Result<Vec<Listed>, String> {
        self.lists.fetch_add(1, Ordering::SeqCst);
        let hangs = self.list_hangs.lock().unwrap().clone();
        if let Some(gate) = hangs {
            gate.pass();
        }
        Ok(self.listed.lock().unwrap().clone())
    }

    fn open(&self, path: &str) -> Result<Box<dyn Handle>, Shut> {
        self.opens.fetch_add(1, Ordering::SeqCst);
        let hangs = self.open_hangs.lock().unwrap().clone();
        if let Some(gate) = hangs {
            gate.pass();
        }
        if let Some(shut) = self.shut.lock().unwrap().clone() {
            return Err(shut);
        }
        let devices = self.devices.lock().unwrap();
        let device = devices.iter().find(|(at, _)| at == path);
        let device = Arc::clone(&device.expect("a device that was listed").1);
        device.handles.fetch_add(1, Ordering::SeqCst);
        Ok(Box::new(Open(device)))
    }

    fn lights_itself(&self, _: &str) -> bool {
        self.lights_itself.load(Ordering::SeqCst)
    }
}

impl System {
    fn opens(&self) -> usize {
        self.opens.load(Ordering::SeqCst)
    }

    pub(super) fn plugs(&self, on: Listed) -> Arc<Device> {
        let device = Arc::<Device>::default();
        let mut devices = self.devices.lock().unwrap();
        devices.push((on.path.clone(), Arc::clone(&device)));
        self.listed.lock().unwrap().push(on);
        device
    }

    fn unplugs(&self, path: &str) {
        self.listed.lock().unwrap().retain(|on| on.path != path);
        self.devices.lock().unwrap().retain(|(at, _)| at != path);
    }

    fn devices(self: &Arc<Self>) -> HidDevices {
        HidDevices::over(Arc::clone(self) as Arc<dyn Hids>, FAR_OFF)
    }
}

const IDS: (u16, u16) = (0xB0A2, 1);
const USAGE: (u16, u16) = (0xFF00, 1);

fn on(path: &str, serial: Option<&str>, location: Option<&str>) -> Listed {
    Listed {
        path: path.to_string(),
        plug: Plug {
            vid: IDS.0,
            pid: IDS.1,
            serial: serial.map(str::to_string),
            location: location.map(str::to_string),
        },
        usage: USAGE,
        name: None,
    }
}

const OURS: &[Hid] = &[Hid::id(IDS.0, IDS.1).usage(USAGE.0, USAGE.1)];

const fn card(answers: bool, feature: bool) -> Card {
    Card {
        brand: "hid",
        seek: Seek::Hid(OURS),
        wire: Wire::Hid { feature },
        answers,
        apart: ms(0),
    }
}

static TALKS: Card = card(true, false);
static BY_FEATURES: Card = card(true, true);

type Opened = Outcome<(Box<dyn Way>, Arc<Slot>)>;

fn open_as(devices: &HidDevices, card: &'static Card, path: &str, plug: Option<&Plug>) -> Opened {
    let slot = Arc::default();
    let journal = Arc::new(Journal::in_memory());
    let Wire::Hid { feature } = card.wire else {
        panic!("a card for a HID device");
    };
    let way = devices.open(card, path, plug, feature, &journal, &slot)?;
    Ok((way, slot))
}

fn open(devices: &HidDevices, path: &str) -> (Box<dyn Way>, Arc<Slot>) {
    open_as(devices, &TALKS, path, None).expect("a way")
}

fn why(opened: Opened) -> Trouble {
    opened.err().expect("it stays shut")
}

const REPLUG: Trouble = Trouble::NeedsUser(UserStep::Replug);

fn heard(slot: &Slot) -> Vec<u8> {
    let mut heard = None;
    wait_until("something is heard", || {
        heard = heard.take().or_else(|| slot.take_heard());
        heard.is_some()
    });
    heard.unwrap()
}

#[test]
fn a_device_that_hangs_in_a_write_holds_its_own_light_alone() {
    let system = Arc::<System>::default();
    let hung = system.plugs(on("hung", None, Some("1")));
    let other = system.plugs(on("other", None, Some("2")));
    let devices = system.devices();
    let (mut healthy, _) = open(&devices, "other");
    let (mut way, _) = open(&devices, "hung");
    let gate = hung.hangs();
    std::thread::scope(|scope| {
        let writes = scope.spawn(|| way.send(b"one", None));
        gate.wait_for_one();
        healthy.send(b"two", None).unwrap();
        assert!(!gate.has_opened());
        gate.open();
        assert_eq!(writes.join().unwrap(), Ok(()), "it was only slow");
    });
    assert_eq!(other.did(), [b"two"]);
}

#[test]
fn a_device_that_does_not_come_back_gets_nothing_more_and_is_not_opened_again() {
    let system = Arc::<System>::default();
    let device = system.plugs(on("hung", None, Some("1")));
    let mut devices = system.devices();
    devices.calls = ms(1);
    let (mut way, _) = open(&devices, "hung");
    let (mut header, _) = open(&devices, "hung");
    let gate = device.hangs();
    assert_eq!(way.send(b"one", None), Err(REPLUG));
    gate.wait_for_one();
    assert_eq!(way.send(b"two", None), Err(REPLUG));
    assert_eq!(header.send(b"three", None), Err(REPLUG), "nor another part");
    drop((way, header));
    let opens = system.opens();
    assert_eq!(why(open_as(&devices, &TALKS, "hung", None)), REPLUG);
    assert_eq!(system.opens(), opens, "a second thread would only join it");
    assert_eq!(gate.came(), 1);

    // The plug ends the call, and it is as new.
    gate.open();
    wait_until("it is closed", || device.handles() == 0);
    *device.hangs.lock().unwrap() = None;
    devices.calls = FAR_OFF;
    let mut again = None;
    wait_until("it opens again", || {
        again = open_as(&devices, &TALKS, "hung", None).ok();
        again.is_some()
    });
    assert_eq!(again.unwrap().0.send(b"four", None), Ok(()));
    assert_eq!(device.did(), [&b"one"[..], b"four"]);
}

#[test]
fn a_device_that_hung_and_is_gone_is_unplugged() {
    let system = Arc::<System>::default();
    let device = system.plugs(on("hung", None, Some("1")));
    let mut devices = system.devices();
    devices.calls = ms(1);
    let (mut way, _) = open(&devices, "hung");
    let gate = device.hangs();
    system.unplugs("hung");
    assert_eq!(way.send(b"one", None), Err(Trouble::Gone));
    gate.open();
}

#[test]
fn a_write_the_system_gave_up_is_one_that_hangs() {
    let system = Arc::<System>::default();
    let device = system.plugs(on("hung", None, Some("1")));
    let devices = system.devices();
    let (mut way, _) = open_as(&devices, &BY_FEATURES, "hung", None).unwrap();
    device.fails(Some(ErrorKind::TimedOut));
    assert_eq!(way.send(b"one", None), Err(REPLUG));
    device.fails(None);
    assert_eq!(way.send(b"two", None), Err(REPLUG), "half a report is out");
    wait_until("it is closed", || device.handles() == 0);
}

#[test]
fn a_feature_report_and_the_descriptor_come_back_by_the_devices_thread() {
    let system = Arc::<System>::default();
    let device = system.plugs(on("board", None, Some("1")));
    let mut devices = system.devices();
    let (mut way, _) = open_as(&devices, &BY_FEATURES, "board", None).unwrap();
    assert_eq!(device.handles(), 1, "nobody listens for what never comes");
    assert_eq!(way.feature(7, 3), Ok(vec![7; 3]));
    *device.descriptor.lock().unwrap() = b"descriptor".to_vec();
    assert_eq!(way.descriptor(), Ok(b"descriptor".to_vec()));
    way.send(b"set", None).unwrap();
    assert_eq!(device.did(), [b"feature set"]);

    // Windows waits for one without an end.
    devices.calls = ms(1);
    let (mut way, _) = open_as(&devices, &BY_FEATURES, "board", None).unwrap();
    let gate = device.hangs();
    assert_eq!(way.feature(7, 3), Err(REPLUG));
    gate.open();
}

#[test]
fn two_headers_opened_at_once_share_the_device_and_whose_turn_it_is() {
    let system = Arc::<System>::default();
    let device = system.plugs(on("board", None, Some("1")));
    let devices = system.devices();
    let gate = Gate::default();
    *system.open_hangs.lock().unwrap() = Some(gate.clone());
    let opens = || open_as(&devices, &BY_FEATURES, "board", None).unwrap().0;
    let (one, two) = std::thread::scope(|scope| {
        let (one, two) = (scope.spawn(opens), scope.spawn(opens));
        gate.wait_for_one();
        wait_until("both wait", || devices.waiting("board") == 2);
        gate.open();
        (one.join().unwrap(), two.join().unwrap())
    });
    assert_eq!(system.opens(), 1);
    assert!(Arc::ptr_eq(one.turns(), two.turns()));
    one.parts().hold(1, None);
    assert_eq!(two.parts().held().1.len(), 1);
    let (first, second) = (Arc::default(), Arc::default());
    assert!(one.turns().begins_script(&first).is_ok());
    assert!(two.turns().begins_script(&second).is_err(), "it runs whole");
    drop(one);
    assert_eq!(device.handles(), 1);
    drop(two);
    wait_until("the last one closes it", || device.handles() == 0);
}

#[test]
fn every_light_of_a_device_hears_what_it_says() {
    let system = Arc::<System>::default();
    let device = system.plugs(on("strip", None, Some("1")));
    let devices = system.devices();
    let ((way, one), (_way, two)) = (open(&devices, "strip"), open(&devices, "strip"));
    assert_eq!(system.opens(), 2, "one to write to and one to listen to");
    device.says(b"pressed");
    assert_eq!(
        (heard(&one), heard(&two)),
        (b"pressed".to_vec(), b"pressed".to_vec())
    );
    drop(way);
    device.says(b"again");
    assert_eq!(heard(&two), b"again");
    assert!(one.take_heard().is_none());
}

#[test]
fn a_plug_that_is_pulled_is_told_from_a_report_that_failed() {
    let system = Arc::<System>::default();
    let device = system.plugs(on("strip", None, Some("1")));
    let devices = system.devices();
    let (mut way, slot) = open_as(&devices, &BY_FEATURES, "strip", None).unwrap();
    device.fails(Some(ErrorKind::BrokenPipe));
    assert_eq!(way.send(b"x", None), Err(Trouble::Silent), "it is listed");
    device.fails(Some(ErrorKind::PermissionDenied));
    assert_eq!(way.send(b"x", None), Err(Trouble::Refused(TAKEN)));
    system.unplugs("strip");
    assert_eq!(way.send(b"x", None), Err(Trouble::Gone));
    assert!(slot.take_fault().is_none());

    // One that is listened to is not written to to find out.
    let device = system.plugs(on("other", None, Some("2")));
    let (_way, slot) = open(&devices, "other");
    system.unplugs("other");
    device.fails(Some(ErrorKind::BrokenPipe));
    wait_until("its light is told", || {
        slot.take_fault() == Some(Trouble::Gone)
    });
}

#[test]
fn a_device_that_stays_shut_says_why() {
    let system = Arc::<System>::default();
    system.plugs(on("strip", None, Some("1")));
    let devices = system.devices();
    let shut = |shut| {
        *system.shut.lock().unwrap() = Some(shut);
        why(open_as(&devices, &TALKS, "strip", None))
    };
    assert_eq!(shut(Shut::NoPermission), Trouble::Refused(NO_PERMISSION));
    let other = || Shut::Other("sharing".to_string());
    assert_eq!(shut(other()), Trouble::Refused(TAKEN));
    assert_eq!(
        why(open_as(&devices, &TALKS, "nobody", None)),
        Trouble::Gone
    );
}

#[test]
fn only_the_cards_own_collection_is_opened() {
    let system = Arc::<System>::default();
    let keyboard = Listed {
        usage: (1, 6),
        ..on("keyboard", None, Some("1"))
    };
    let mut stranger = on("stranger", None, Some("1"));
    stranger.plug.vid = 1;
    for on in [keyboard, stranger] {
        system.plugs(on);
    }
    // Linux and macOS have a line for each usage of a device.
    let strip = on("strip", None, Some("1"));
    system.plugs(strip.clone());
    system.plugs(strip);
    let devices = system.devices();
    for path in ["keyboard", "stranger"] {
        assert_eq!(why(open_as(&devices, &TALKS, path, None)), Trouble::Gone);
    }
    assert_eq!(system.opens(), 0);
    let plugged = devices.plugged(&TALKS).unwrap();
    let paths: Vec<_> = plugged.into_iter().map(|on| on.place).collect();
    assert_eq!(paths, [Place::Hid("strip".to_string())]);
}

#[test]
fn a_device_is_known_again_by_its_number_or_by_its_socket() {
    /// The path that is opened for the light `was`, when `now` is plugged in.
    fn opened(was: &Listed, now: &[Listed]) -> Option<String> {
        let system = Arc::<System>::default();
        for on in now {
            system.plugs(on.clone());
        }
        let again = open_as(&system.devices(), &TALKS, &was.path, Some(&was.plug));
        let Ok((way, _)) = again else {
            assert_eq!(system.opens(), 0, "it was opened to find out");
            return None;
        };
        let (Place::Hid(path), _) = way.plug().unwrap() else {
            panic!("a HID device");
        };
        Some(path)
    }
    let ours = Some("N2310177");
    let is = |path: &str| Some(path.to_string());
    let numbered = on("a", ours, Some("1"));
    assert_eq!(opened(&numbered, &[on("b", ours, Some("2"))]), is("b"));
    for stranger in [None, Some("0001"), Some("N9999999")] {
        let there = on("a", stranger, Some("1"));
        assert_eq!(opened(&numbered, &[there]), None, "{stranger:?}");
    }
    let twins = [on("b", ours, Some("2")), on("c", ours, Some("1"))];
    assert_eq!(opened(&numbered, &twins), is("c"));

    // Linux numbers its paths as they come.
    let nameless = on("hidraw1", Some("0001"), Some("1-3"));
    let swapped = [
        on("hidraw1", None, Some("1-4")),
        on("hidraw2", None, Some("1-3")),
    ];
    assert_eq!(opened(&nameless, &swapped), is("hidraw2"));
    assert_eq!(opened(&nameless, &swapped[..1]), None);

    // macOS says no socket, and has a new path for it after each start.
    let unplaced = on("4294970011", None, None);
    let later = [on("4294970099", None, None), on("4294970100", None, None)];
    assert_eq!(opened(&unplaced, &later[..1]), is("4294970099"));
    assert_eq!(
        opened(&unplaced, &later),
        None,
        "nobody can tell them apart"
    );
}

#[test]
fn a_device_that_hangs_while_it_is_listed_or_opened_costs_one_thread() {
    let system = Arc::<System>::default();
    system.plugs(on("strip", None, Some("1")));
    let devices = HidDevices::over(Arc::clone(&system) as Arc<dyn Hids>, ms(1));
    let list = Gate::default();
    *system.list_hangs.lock().unwrap() = Some(list.clone());
    for _ in 0..3 {
        let shut = why(open_as(&devices, &TALKS, "strip", None));
        assert_eq!(shut, Trouble::TimedOut);
    }
    list.wait_for_one();
    assert_eq!(list.came(), 1);
    list.open();

    let devices = system.devices();
    let gate = Gate::default();
    *system.open_hangs.lock().unwrap() = Some(gate.clone());
    std::thread::scope(|scope| {
        let first = scope.spawn(|| open_as(&devices, &TALKS, "strip", None).is_ok());
        gate.wait_for_one();
        let second = scope.spawn(|| open_as(&devices, &TALKS, "strip", None).is_ok());
        wait_until("both wait", || devices.waiting("strip") == 2);
        gate.open();
        assert!(first.join().unwrap() && second.join().unwrap());
    });
    assert_eq!(system.opens(), 2, "one to write to and one to listen to");
}

/// The devices of a brand that is switched on, as `udev/60-lumasync.rules` has to name them.
fn rules(is_named: impl Fn(&Brand) -> bool) -> BTreeSet<String> {
    let ids = BRANDS.iter().filter(|brand| is_named(brand));
    let ids = ids.filter_map(|brand| match brand.card.seek {
        Seek::Hid(ids) => Some(ids),
        _ => None,
    });
    // One that is known by its usage alone has no line: it would open every device.
    let ids = ids.flatten().filter_map(|id| id.vid.zip(id.pid));
    ids.map(|(vid, pid)| {
        format!(
            r#"KERNEL=="hidraw*", ATTRS{{idVendor}}=="{vid:04x}", ATTRS{{idProduct}}=="{pid:04x}", TAG+="uaccess""#
        )
    })
    .collect()
}

#[test]
fn linux_opens_the_devices_of_the_lights_that_are_switched_on_and_no_other() {
    let file = include_str!("../../../../udev/60-lumasync.rules");
    let lines = file.lines().map(str::trim);
    let (off, on): (Vec<_>, Vec<_>) = lines
        .filter(|line| !line.is_empty())
        .partition(|line| line.starts_with('#'));
    let on: BTreeSet<String> = on.into_iter().map(str::to_string).collect();
    assert_eq!(on, rules(|brand| brand.enabled));
    // A line that waits is one that will be right.
    let known = rules(|_| true);
    let waiting = off.into_iter().filter_map(|line| line.strip_prefix('#'));
    for line in waiting.filter(|line| line.starts_with("KERNEL")) {
        assert!(known.contains(line), "of no brand: {line}");
    }

    let config: serde_json::Value =
        serde_json::from_str(include_str!("../../../../tauri.conf.json")).unwrap();
    for package in ["deb", "rpm"] {
        assert_eq!(
            config["bundle"]["linux"][package]["files"]["/usr/lib/udev/rules.d/60-lumasync.rules"],
            "udev/60-lumasync.rules"
        );
    }
}

/// Lists and opens nothing.
#[test]
#[ignore = "of the devices of this computer"]
fn report_what_the_system_lists() {
    static ANY: Card = Card {
        seek: Seek::Hid(&[Hid {
            vid: None,
            pid: None,
            usage: None,
        }]),
        ..card(false, false)
    };
    let system = HidDevices::system();
    let all = system.plugged(&ANY).unwrap();
    for on in &all {
        let Place::Hid(path) = &on.place else {
            continue;
        };
        let by_windows = system.system_lights(path);
        println!(
            "{:04x}:{:04x} {:?} lit by the system: {by_windows}",
            on.plug.vid, on.plug.pid, on.name
        );
    }
    println!("{} devices, and of the brands", all.len());
    let finder = Finder::new(&Sockets::default());
    let brands = BRANDS.iter().map(|brand| brand.card.brand);
    for on in brands
        .filter_map(|brand| finder.plugged(brand).ok())
        .flatten()
    {
        println!("{on:#?}");
    }
}

// --- Under the host ---

pub(super) fn host(system: &Arc<System>, calls: Duration) -> (Host, Arc<Journal>) {
    let journal = Arc::new(Journal::in_memory());
    let cables = Cables::new(Arc::new(|_| false));
    let mut net = Net::new(cables, Arc::clone(&journal), Sockets::default());
    net.hids = system.devices();
    net.hids.calls = calls;
    let time = Arc::new(RealTime::new());
    let host = Host::over(time, Arc::new(net), Arc::clone(&journal), Arc::new(|| ()));
    (host, journal)
}

fn header(id: &str, part: u16) -> LightSpec {
    LightSpec {
        id: id.to_string(),
        brand: Board::CARD.brand.to_string(),
        place: Place::Hid("board".to_string()),
        identity: None,
        plug: None,
        key: Key::none(),
        setup: Setup {
            part,
            ..Setup::default()
        },
    }
}

pub(super) fn wish(want: Want, turn: u64) -> Wish {
    Wish {
        want,
        turn,
        source: 1,
        pressed: false,
    }
}

/// A board as [`Board`] knows it.
fn plugs_board(system: &System) -> (Arc<Device>, Arc<Mutex<BoardFake>>) {
    let device = system.plugs(on("board", None, Some("1")));
    let board = Arc::new(Mutex::new(BoardFake {
        register: [1, 2],
        got: vec![],
    }));
    let hears = Arc::clone(&board);
    let answers: Answers = Box::new(move |bytes| hears.lock().unwrap().hear(bytes));
    *device.answers.lock().unwrap() = Some(answers);
    (device, board)
}

#[test]
fn the_headers_of_a_board_are_lit_unplugged_and_lit_again() {
    let system = Arc::<System>::default();
    let (device, board) = plugs_board(&system);
    let (host, journal) = host(&system, FAR_OFF);
    let lights = [("first", 0), ("second", 1)].map(|(id, part)| {
        let light = host.start::<Board>(header(id, part)).expect("a thread");
        light.slot.wish(wish(Want::Lit, 1));
        light.slot.put(1, &mut picture(50, 1));
        light
    });
    let all_are = |state| lights.iter().all(|light| light.report().state == state);
    wait_until("both are lit", || all_are(State::Lit));
    assert_eq!(board.lock().unwrap().register, [100, 101]);
    assert_eq!(journal.held("hid:board").len(), 2, "known after a restart");
    let plug = lights[0].report().plug.expect("the device it is");
    assert_eq!((plug.vid, plug.pid), IDS);

    system.unplugs("board");
    device.fails(Some(ErrorKind::BrokenPipe));
    wait_until("both say so", || all_are(State::Unplugged));
    wait_until("nobody has it open", || device.handles() == 0);

    let (_, board) = plugs_board(&system);
    lights
        .iter()
        .for_each(|light| light.slot.found(Found::Again));
    wait_until("both are lit again", || all_are(State::Lit));
    assert_eq!(board.lock().unwrap().register, [100, 101]);
    host.quit(FAR_OFF);
    assert_eq!(board.lock().unwrap().register, [1, 2]);
}

#[test]
fn the_app_ends_past_a_device_that_hangs() {
    let system = Arc::<System>::default();
    let (device, _) = plugs_board(&system);
    let (host, journal) = host(&system, FAR_OFF);
    let light = host.start::<Board>(header("light", 0)).expect("a thread");
    light.slot.wish(wish(Want::Lit, 1));
    light.slot.put(1, &mut picture(50, 1));
    wait_until("it is lit", || light.report().state == State::Lit);
    let gate = device.hangs();
    light.slot.put(1, &mut picture(60, 1));
    gate.wait_for_one();
    host.quit(ms(20));
    assert!(!gate.has_opened() && !light.is_over());
    assert!(journal.owed("light").is_some(), "the next run puts it back");
    gate.open();
}

#[test]
fn a_light_whose_device_hangs_waits_for_its_plug() {
    let system = Arc::<System>::default();
    let (device, _) = plugs_board(&system);
    let (host, _) = host(&system, FAR_OFF);
    device.fails(Some(ErrorKind::TimedOut));
    let light = host.start::<Board>(header("light", 0)).expect("a thread");
    light.slot.wish(wish(Want::Lit, 1));
    wait_until("it says what to do", || {
        light.report().state == State::Blocked(REPLUG)
    });
    light.slot.wish(wish(Want::Left(End::Dark), 2));
    wait_until("an Off is nothing it waits for", || light.report().at_rest);
    assert_eq!(system.opens(), 2, "one to write to and one to listen to");
}
