//! What each command puts on the lights, in order and without a time: a solid colour, a retune, Off,
//! a lock, a test and its end, a change of mode, a strip that is let go of, the quit.
//!
//! What a running worker sends is `timed`'s to record: how many of its packets fall between two
//! commands is the machine's to say. So is how often a held colour goes out again. Both are told from
//! what the commands send by who sent it, the thread or the socket, and left out. What is left is the
//! same on every machine. That none of the left out follows the last packet of a command is checked.

use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::thread::ThreadId;

use serde_json::{json, Value};
use tauri::async_runtime::block_on;
use tauri::Manager;

use super::super::config::DEFAULT_EFFECT;
use super::super::gone_output_tests::wait_until;
use super::super::led_test_pattern::{
    start_led_test_pattern, stop_led_test_pattern, StartLedTestPatternPayload,
};
use super::super::outputs::{
    apply_outputs_with, away_with, ApplyOutputsRequest, AwayEdge, LightingOrigin,
};
use super::super::test_support::{calibration, EventLog, Rig, RigSetup, PORT};
use super::super::tuning::{retune_lighting, LightingTuning};
use super::super::{AmbilightPayload, LightingModeConfig, LightingModeKind, SolidColorPayload};
use super::{hold_to_the_recording, of_hue, Device, Page};
use crate::commands::led_output::{
    ColorCorrectionConfig, LedOutputBridge, LedOutputError, LedPacketSender, PacketLeds,
    DEFAULT_SERIAL_BAUD,
};
use crate::commands::local_outputs::{disconnect_serial_with, LocalOutputRegistry};
use crate::commands::test_pattern::TestPatternKind;
use crate::commands::wled_discovery::let_go_of_wled;
use crate::commands::wled_sink::{WledProtocol, KEPT_SOCKETS};

const SECOND_PORT: &str = "COM-B";
const LEDS: u16 = 59;

/// Who sent a packet: the thread that wrote to a port, or the socket a datagram came from.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum By {
    Thread(ThreadId),
    Socket(SocketAddr),
}

struct Sent {
    /// Its place among the events of the rig's log.
    seq: u64,
    by: By,
    to: String,
    bytes: Vec<u8>,
}

/// The wires of a rig: its serial ports and its WLED device.
struct Wires {
    log: Arc<EventLog>,
    device: Option<Device>,
    sent: Mutex<Vec<Sent>>,
    speeds: Mutex<HashMap<String, u32>>,
}

impl Wires {
    fn add(&self, by: By, to: String, bytes: &[u8]) {
        let mut sent = self.sent.lock().unwrap();
        sent.push(Sent {
            seq: self.log.next(),
            by,
            to,
            bytes: bytes.to_vec(),
        });
    }

    /// Takes in what the device was sent up to now, ahead of whatever is written down next.
    fn read_device(&self) {
        for (from, datagram) in self.device.iter().flat_map(Device::received) {
            self.add(By::Socket(from), "wled".to_string(), &datagram);
        }
    }
}

impl LedPacketSender for Wires {
    fn send(&self, port_name: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        let baud = *self
            .speeds
            .lock()
            .unwrap()
            .get(port_name)
            .unwrap_or(&DEFAULT_SERIAL_BAUD);
        let by = By::Thread(std::thread::current().id());
        self.add(by, format!("{port_name} {baud}"), packet);
        Ok(())
    }

    /// A held colour, over a port that is open.
    fn repeat(
        &self,
        _port_name: &str,
        _packet: &[u8],
        _leds: PacketLeds,
    ) -> Result<bool, LedOutputError> {
        Ok(true)
    }

    fn set_speed(&self, port_name: &str, baud: u32) {
        self.speeds
            .lock()
            .unwrap()
            .insert(port_name.to_string(), baud);
    }

    fn disconnect_session(&self, port_name: &str) {
        self.log.record(format!("{port_name} is let go of"));
    }
}

/// While it is here no sink gets the port of an earlier one, so a socket is known by its address: some
/// systems hand out ports at random, and the same one again within the day.
struct PortsOnce;

impl PortsOnce {
    fn new() -> Self {
        *KEPT_SOCKETS.lock().unwrap() = Some(Vec::new());
        Self
    }
}

impl Drop for PortsOnce {
    fn drop(&mut self) {
        *KEPT_SOCKETS.lock().unwrap() = None;
    }
}

/// A user in front of the lights of one page.
struct Room {
    /// Above the rig, whose guard keeps every other room out.
    _ports: PortsOnce,
    rig: Rig,
    wires: Arc<Wires>,
    targets: &'static [&'static str],
    has_a_port: bool,
    page: Page,
    /// The workers so far, and the sockets that have sent a frame.
    streams: HashSet<By>,
    /// What each output shows, as far as it was written down.
    shown: HashMap<String, Vec<u8>>,
}

fn strip(id: &str, port: &str, top: u16, hardware: Value) -> Value {
    let mut layout = calibration();
    layout["counts"]["top"] = json!(top);
    layout["totalLeds"] = json!(top + 29);
    json!({
        "id": id, "enabled": true,
        "transport": { "kind": "serial", "portName": port },
        "hardware": hardware, "layout": layout
    })
}

fn colour(r: u8, g: u8, b: u8) -> SolidColorPayload {
    SolidColorPayload {
        r,
        g,
        b,
        brightness: 0.8,
        kelvin: None,
        painted: None,
    }
}

fn mode(kind: LightingModeKind) -> LightingModeConfig {
    let is = |other| kind == other;
    LightingModeConfig {
        kind,
        solid: is(LightingModeKind::Solid).then(|| colour(20, 200, 90)),
        ambilight: is(LightingModeKind::Ambilight).then(|| AmbilightPayload {
            brightness: 0.8,
            ..AmbilightPayload::default()
        }),
        effect: is(LightingModeKind::Effect).then_some(DEFAULT_EFFECT),
        ..LightingModeConfig::default()
    }
}

/// The strip on the page's device.
fn panel(top: u16) -> Value {
    json!({ "transport": { "kind": "wled" }, "layout": strip("panel", "", top, json!({}))["layout"],
        "id": "panel", "enabled": true, "hardware": {} })
}

impl Room {
    fn new(page: Page, lights: &Lights) -> Self {
        let device = lights.wled.map(|protocol| (Device::new(), protocol));
        let mut strips = lights.strips.clone();
        let is_on_the_device = |strip: &Value| strip["transport"]["kind"] == "wled";
        let ports = strips.iter().filter(|one| !is_on_the_device(one)).count();
        for strip in strips.iter_mut().filter(|one| is_on_the_device(one)) {
            let (device, protocol) = device.as_ref().expect("the page has a device");
            let port = device.config(*protocol, LEDS).port;
            strip["transport"]["sink"] =
                json!({ "ip": "127.0.0.1", "port": port, "ledCount": LEDS, "protocol": "ddp" });
        }
        let rig = Rig::new(RigSetup {
            serial_connected: ports > 0,
            state: match strips.as_slice() {
                [] => json!({}),
                strips => json!({ "ledStrips": strips }),
            },
            ..RigSetup::default()
        });
        let registry = rig.app.state::<LocalOutputRegistry>();
        if ports > 1 {
            registry.set_serial_for_tests(SECOND_PORT, true, 0);
        }
        let device = device.map(|(device, protocol)| {
            registry.wled_bound(device.config(protocol, LEDS));
            device
        });
        let wires = Arc::new(Wires {
            log: Arc::clone(&rig.log),
            device,
            sent: Mutex::default(),
            speeds: Mutex::default(),
        });
        let ahead = Arc::downgrade(&wires);
        rig.log.catch_up_with(move || {
            if let Some(wires) = ahead.upgrade() {
                wires.read_device();
            }
        });
        rig.state()
            .replace_output_bridge_for_tests(LedOutputBridge::from_sender(wires.clone()));
        Self {
            _ports: PortsOnce::new(),
            rig,
            wires,
            targets: lights.targets,
            has_a_port: ports > 0,
            page,
            streams: HashSet::new(),
            shown: HashMap::new(),
        }
    }

    /// Runs one command to its end and writes down what it sent.
    fn does(&mut self, note: &str, command: impl FnOnce(&Self)) {
        self.page.note(note);
        command(self);
        self.wires.read_device();
        let worker = {
            let state = self.rig.state();
            let owner = state.lock_owner_recovered();
            owner
                .worker
                .as_ref()
                .map(|worker| worker.handle.thread().id())
        };
        self.streams.extend(worker.map(By::Thread));

        let events = self.rig.log.events_in_order();
        let mut lines: Vec<(u64, Option<Sent>, String)> = events
            .into_iter()
            // Which modes the runtime went through is not what the lights saw.
            .filter(|(_, event)| !event.starts_with("mode:"))
            .map(|(seq, event)| (seq, None, event))
            .collect();
        // Whether the last packet to each output that a command sent one is the command's.
        let mut last = HashMap::new();
        let all_sent = std::mem::take(&mut *self.wires.sent.lock().unwrap());
        for sent in all_sent {
            let is_written_down = self.is_a_commands(&sent);
            if let Some(is_last) = last.get_mut(&sent.to) {
                *is_last = is_written_down;
            }
            if is_written_down {
                last.insert(sent.to.clone(), true);
                self.shown.insert(sent.to.clone(), sent.bytes.clone());
                lines.push((sent.seq, Some(sent), String::new()));
            }
        }
        let holds = self.rig.running().kind == LightingModeKind::Solid;
        if worker.is_none() {
            for (to, is_last) in last {
                assert!(is_last || holds, "{note}: {to} is sent more after it");
            }
        }
        // Beside a cable a device is switched off while the cable gets its black, in no order.
        let is_beside = self.wires.device.is_some() && self.has_a_port;
        let is_off = |event: &str| is_beside && event.starts_with("wled:off");
        lines.sort_by_key(|(seq, _, event)| (is_off(event), *seq));
        for (_, sent, event) in lines {
            match sent {
                Some(Sent { to, bytes, .. }) => self.page.sent(to, &bytes),
                None => self.page.says(event),
            }
        }
        // Under any other mode what waits here is the worker's.
        let target = self.rig.hue.newest_target();
        if let Some(target) = target.filter(|_| holds) {
            let (bytes, light) = of_hue(&target);
            self.page.weighed("hue", &bytes, &light);
        }
        self.rig.log.clear();
    }

    /// Whether a command sent this, and neither the worker nor the hold of a solid colour. A command
    /// opens a socket for one frame and a worker keeps its own, whose first frame is still the
    /// command's; a hold keeps one too, and repeats what is shown.
    fn is_a_commands(&mut self, sent: &Sent) -> bool {
        match sent.by {
            By::Thread(_) => !self.streams.contains(&sent.by),
            By::Socket(_) => {
                let is_dark = || sent.bytes[10..].iter().all(|byte| *byte == 0);
                let repeats = self.shown.get(&sent.to) == Some(&sent.bytes) && !is_dark();
                self.streams.insert(sent.by) && !repeats
            }
        }
    }

    fn leave(self) -> Page {
        self.page
    }

    fn chooses(&mut self, note: &str, kind: LightingModeKind) {
        self.does(note, |room| {
            let request = ApplyOutputsRequest {
                mode: Some(mode(kind)),
                targets: Some(room.targets.iter().map(ToString::to_string).collect()),
                lights: None,
                origin: LightingOrigin::User,
                scene: None,
            };
            let result = block_on(apply_outputs_with(&room.rig.handle(), request)).unwrap();
            assert_eq!(result.status.code, "OUTPUTS_APPLIED", "{result:?}");
        });
    }

    fn retunes(&mut self, note: &str, tuning: LightingTuning) {
        self.does(note, |room| {
            let retuned = block_on(retune_lighting(room.rig.handle(), tuning)).unwrap();
            assert_eq!(retuned.status.code, "RETUNE_APPLIED");
        });
    }

    fn goes(&mut self, note: &str, edge: AwayEdge) {
        self.does(note, |room| {
            let gone = block_on(away_with(&room.rig.handle(), edge)).unwrap();
            assert!(gone.is_some(), "the lights follow");
        });
    }

    fn tests(&mut self, note: &str) {
        self.does(note, |room| {
            let payload = StartLedTestPatternPayload {
                pattern: TestPatternKind::ChannelProbe { slot: 1 },
                brightness: 0.5,
                speed: None,
                targets: None,
                lights: None,
                led_calibration: None,
                tape: None,
            };
            let started = block_on(start_led_test_pattern(room.rig.handle(), payload)).unwrap();
            assert_eq!(started.status.code, "LED_TEST_PATTERN_STARTED");
            // A device beside the test's strip is kept black: that it is told so again is written down once.
            let state = room.rig.state();
            wait_until("a device is not kept black", || {
                let owner = state.lock_owner_recovered();
                owner.solid_holds.iter().all(|hold| hold.repeats() > 0)
            });
        });
        self.does("and the test ends", |room| {
            let ended = block_on(stop_led_test_pattern(room.rig.handle())).unwrap();
            assert_eq!(ended.status.code, "LED_TEST_PATTERN_STOPPED");
        });
    }

    fn lets_go(&mut self) {
        self.does("the output is let go of", |room| {
            let handle = room.rig.handle();
            match &room.wires.device {
                Some(_) => block_on(let_go_of_wled(&handle, [127, 0, 0, 1].into())).unwrap(),
                None => block_on(disconnect_serial_with(&handle, PORT)).unwrap(),
            }
        });
    }

    /// The lighting's step of the quit.
    fn quits(&mut self) {
        self.does("the app quits", |room| {
            let steps = crate::shutdown::app_cleanup_steps(&room.rig.handle());
            (steps.stop_lighting)().expect("the lighting stops");
        });
    }
}

/// The lights of one page, and what the user chose of them.
struct Lights {
    strips: Vec<Value>,
    wled: Option<WledProtocol>,
    targets: &'static [&'static str],
}

impl Lights {
    fn usb(strips: Vec<Value>) -> Self {
        Self {
            strips,
            wled: None,
            targets: &["usb"],
        }
    }

    fn wled(protocol: WledProtocol) -> Self {
        Self {
            wled: Some(protocol),
            ..Self::usb(Vec::new())
        }
    }
}

/// One day with these lights.
fn a_day(name: &'static str, lights: Lights) -> Page {
    use LightingModeKind::{Ambilight, Effect, Off, Solid};
    let has_strip = lights.targets.contains(&"usb");
    // A test over a mode on Hue takes its stream from the bridge's own runtime, which is not here.
    let is_tested = !lights.targets.contains(&"hue");

    let mut room = Room::new(Page::new(name), &lights);
    room.chooses("a solid colour", Solid);
    for (note, solid) in [
        ("a drag of the colour", colour(200, 60, 20)),
        ("goes on", colour(255, 0, 3)),
        ("and ends in the dark", colour(30, 34, 52)),
    ] {
        let solid = Some(solid);
        let tuning = LightingTuning {
            solid,
            ..LightingTuning::default()
        };
        room.retunes(note, tuning);
    }
    let correction = ColorCorrectionConfig {
        kelvin: 4_000,
        tint: 0.2,
        gamma_g: 1.8,
        dark_threshold: 0.0,
        ..ColorCorrectionConfig::default()
    };
    room.retunes(
        "the colour correction moves",
        LightingTuning {
            color_correction: Some(correction),
            ..LightingTuning::default()
        },
    );
    room.goes("the screen locks", AwayEdge::Leave);
    room.goes("and is unlocked", AwayEdge::Return);
    if is_tested {
        room.tests("a test over the solid colour");
    }
    room.chooses("the screen is followed", Ambilight);
    if is_tested {
        room.tests("a test over the followed screen");
    }
    room.goes("the screen locks while it is followed", AwayEdge::Leave);
    room.goes("and is unlocked again", AwayEdge::Return);
    room.chooses("an effect", Effect);
    room.chooses("the screen again", Ambilight);
    room.chooses("a solid colour after it", Solid);
    room.chooses("off", Off);
    room.chooses("off once more", Off);
    room.chooses("an effect from the dark", Effect);
    room.chooses("off from the effect", Off);
    room.chooses("the screen from the dark", Ambilight);
    room.chooses("off from the screen", Off);
    if has_strip {
        room.chooses("a solid colour before the end", Solid);
        room.lets_go();
    }

    let page = room.leave();
    [Solid, Ambilight].into_iter().fold(page, |page, kind| {
        let mut room = Room::new(page, &lights);
        room.chooses("another day begins", kind);
        room.quits();
        room.leave()
    })
}

fn pages_of(pages: Vec<(&'static str, Lights)>) -> impl Iterator<Item = Page> {
    pages.into_iter().map(|(name, lights)| a_day(name, lights))
}

fn usb_pages() -> impl Iterator<Item = Page> {
    let on = |hardware| Lights::usb(vec![strip("strip-1", PORT, 30, hardware)]);
    pages_of(vec![
        ("commands-usb-lumasync", on(json!({}))),
        (
            "commands-usb-adalight",
            on(json!({
                "firmwareProfile": "adalight", "serialBaud": 500_000, "colorOrder": "grb"
            })),
        ),
        (
            "commands-usb-rgbw-warm",
            on(json!({ "chipType": "sk6812-rgbw", "whiteTone": "warm" })),
        ),
    ])
}

fn wled_pages() -> impl Iterator<Item = Page> {
    pages_of(vec![
        ("commands-wled-ddp", Lights::wled(WledProtocol::Ddp)),
        ("commands-wled-drgb", Lights::wled(WledProtocol::Drgb)),
    ])
}

fn two_strips_page() -> impl Iterator<Item = Page> {
    let second = json!({ "firmwareProfile": "adalight", "serialBaud": 500_000 });
    let strips = vec![
        strip("strip-1", PORT, 30, json!({})),
        strip("strip-2", SECOND_PORT, 20, second),
    ];
    pages_of(vec![("commands-two-strips", Lights::usb(strips))])
}

fn cable_and_wled_pages() -> impl Iterator<Item = Page> {
    let cable = || strip("strip-1", PORT, 30, json!({}));
    let of = |strips| Lights {
        strips,
        ..Lights::wled(WledProtocol::Ddp)
    };
    pages_of(vec![
        ("commands-cable-and-wled", of(vec![cable(), panel(20)])),
        ("commands-wled-and-cable", of(vec![panel(20), cable()])),
    ])
    .map(Page::cable_first)
}

fn hue_pages() -> impl Iterator<Item = Page> {
    let alone = Lights {
        targets: &["hue"],
        ..Lights::usb(Vec::new())
    };
    let beside = Lights {
        targets: &["usb", "hue"],
        ..Lights::usb(vec![strip("strip-1", PORT, 30, json!({}))])
    };
    pages_of(vec![
        ("commands-hue", alone),
        ("commands-hue-beside-usb", beside),
    ])
}

pub(super) fn pages() -> impl Iterator<Item = Page> {
    usb_pages()
        .chain(wled_pages())
        .chain(two_strips_page())
        .chain(cable_and_wled_pages())
        .chain(hue_pages())
}

#[test]
fn commands_put_on_a_usb_strip_what_was_recorded() {
    hold_to_the_recording(usb_pages());
}

#[test]
fn commands_put_on_a_wled_device_what_was_recorded() {
    hold_to_the_recording(wled_pages());
}

#[test]
fn commands_put_on_two_strips_what_was_recorded() {
    hold_to_the_recording(two_strips_page());
}

#[test]
fn commands_put_on_a_cable_and_a_wled_device_what_was_recorded() {
    hold_to_the_recording(cable_and_wled_pages());
}

#[test]
fn commands_put_on_hue_what_was_recorded() {
    hold_to_the_recording(hue_pages());
}
