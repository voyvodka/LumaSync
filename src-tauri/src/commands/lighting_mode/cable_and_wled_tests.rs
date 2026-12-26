//! A strip on a cable and a WLED device under one run, in either order, and what is left of either by every end
//! a mode has.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tauri::async_runtime::block_on;
use tauri::Manager;

use super::app_light_life_tests::{
    closes, kind_only, request, scenes, solid, starts, with_the_rule,
};
use super::gone_output_tests::{unplug, wait_until};
use super::led_test_pattern::{
    start_led_test_pattern, stop_led_test_pattern, StartLedTestPatternPayload,
};
use super::outputs::{
    apply_outputs_with, output_connected, refresh_running_with, ConnectedBy, LightingOrigin,
};
use super::picture_press_tests::{start, with_preview};
use super::recording_tests::Device;
use super::test_support::{calibration, EventLog, Rig, RigSetup, PORT};
use super::tuning::{retune_lighting, LightingTuning};
use super::{LightingModeConfig, LightingModeKind};
use crate::app_light::saved::AppLight;
use crate::away::{note as note_away, Reason as AwayReason};
use crate::commands::led_output::{
    Late, LedOutputBridge, LedOutputError, LedPacketSender, NotSent, PortPacket,
};
use crate::commands::local_outputs::{disconnect_serial_with, LocalOutputRegistry, UsbOutputPlan};
use crate::commands::preview::scene::stop_preview_scene;
use crate::commands::preview::SceneKind;
use crate::commands::wled_discovery::let_go_of_wled;
use crate::commands::wled_sink::WledProtocol;
use crate::test_wait::Gate;

use LightingModeKind::{Ambilight, Effect, Off, Solid};

const CABLE_LEDS: u16 = 59;
const DEVICE_LEDS: u16 = 41;
/// Around the colours of a packet of the LumaSync wire: its header, and its checksum.
const CABLE_FRAME: (usize, usize) = (5, 1);
const DDP_HEADER: usize = 10;

fn is_lit(colours: &[u8]) -> bool {
    colours.iter().any(|byte| *byte != 0)
}

// ---------------------------------------------------------------------------
// The two of them
// ---------------------------------------------------------------------------

/// What a light was sent, each by its place among the events of the rig's log.
type Sent = Vec<(u64, Vec<u8>)>;

/// A port as the system has it: open for as long as somebody holds its writer.
struct Cable {
    log: Arc<EventLog>,
    sent: Mutex<Sent>,
    open: AtomicBool,
    /// Its driver takes the open and the write and answers neither.
    hangs: AtomicBool,
    /// It answers no write before this is opened, as a board that is still starting.
    starts: Mutex<Option<Gate>>,
}

impl Cable {
    fn answer(&self) -> Result<(), NotSent> {
        let error = LedOutputError {
            code: "LED_OUTPUT_WRITE_TIMED_OUT",
            details: None,
        };
        let late = Late::Now;
        match self.hangs.load(Ordering::SeqCst) {
            true => Err(NotSent { error, late }),
            false => Ok(()),
        }
    }
}

impl LedPacketSender for Cable {
    fn send(&self, _port_name: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        let mut sent = self.sent.lock().unwrap();
        sent.push((self.log.next(), packet.to_vec()));
        self.open.store(true, Ordering::SeqCst);
        Ok(())
    }

    fn send_all_and_wait(&self, sends: &[PortPacket]) -> Vec<Result<(), NotSent>> {
        let starts = self.starts.lock().unwrap().clone();
        if let Some(starts) = starts {
            starts.pass();
        }
        let send = |one: &PortPacket| {
            self.answer()?;
            self.send(&one.port, &one.packet).expect("it is sent");
            Ok(())
        };
        sends.iter().map(send).collect()
    }

    fn open_all(&self, port_names: &[&str]) -> Vec<Result<(), NotSent>> {
        port_names.iter().map(|_| self.answer()).collect()
    }

    fn disconnect_session(&self, _port_name: &str) {
        self.open.store(false, Ordering::SeqCst);
    }
}

/// The lights as they are saved, the first one the mode's own.
type Lights = &'static [&'static str];

static BOTH: [[&str; 2]; 2] = [["cable", "panel"], ["panel", "cable"]];

struct World {
    rig: Rig,
    lights: Lights,
    cable: Arc<Cable>,
    device: Arc<Device>,
    /// What the device was sent, by its place among the events of the rig's log.
    seen: Arc<Mutex<Sent>>,
}

fn layout(leds: u16) -> Value {
    let mut layout = calibration();
    layout["counts"]["top"] = json!(leds - 29);
    layout["totalLeds"] = json!(leds);
    layout
}

impl World {
    fn new(lights: Lights) -> Self {
        let device = Arc::new(Device::new());
        let config = device.config(WledProtocol::Ddp, DEVICE_LEDS);
        let strip = |id: &&str| {
            let (transport, leds) = match *id {
                "cable" => (json!({ "kind": "serial", "portName": PORT }), CABLE_LEDS),
                _ => {
                    let sink = json!({
                        "ip": config.ip.to_string(), "port": config.port,
                        "ledCount": config.led_count, "protocol": "ddp",
                    });
                    (json!({ "kind": "wled", "sink": sink }), DEVICE_LEDS)
                }
            };
            json!({
                "id": id, "enabled": true, "hardware": {}, "layout": layout(leds), "transport": transport,
            })
        };
        let strips: Vec<Value> = lights.iter().map(strip).collect();
        let rig = with_preview(Rig::new(RigSetup {
            serial_connected: lights.contains(&"cable"),
            calibrated: false,
            state: json!({
                "ledStrips": strips,
                "lastOutputTargets": ["usb"],
                "trayMenu": scenes(1.4),
            }),
            ..RigSetup::default()
        }));
        with_the_rule(&rig);
        let cable = Arc::new(Cable {
            log: Arc::clone(&rig.log),
            sent: Mutex::default(),
            open: AtomicBool::new(false),
            hangs: AtomicBool::new(false),
            starts: Mutex::default(),
        });
        rig.state()
            .replace_output_bridge_for_tests(LedOutputBridge::from_sender(cable.clone()));
        if lights.contains(&"panel") {
            let registry = rig.app.state::<LocalOutputRegistry>();
            registry.wled_bound(config);
        }
        let seen: Arc<Mutex<Sent>> = Arc::default();
        let world = Self {
            rig,
            lights,
            cable,
            device,
            seen,
        };
        let (device, seen) = (Arc::clone(&world.device), Arc::clone(&world.seen));
        let log = Arc::downgrade(&world.rig.log);
        world.rig.log.catch_up_with(move || {
            if let Some(log) = log.upgrade() {
                read(&device, &seen, &log);
            }
        });
        world
    }

    /// Both lit by a mode of this kind.
    fn lit_by(lights: Lights, kind: LightingModeKind) -> Self {
        let world = Self::new(lights);
        assert_eq!(world.choose(kind), "OUTPUTS_APPLIED");
        world.is_lit(lights);
        world
    }

    fn choose(&self, kind: LightingModeKind) -> String {
        let mode = match kind {
            Solid => solid(200, 0.8),
            _ => kind_only(kind),
        };
        self.send(Some(mode), None)
    }

    fn send(&self, mode: Option<LightingModeConfig>, targets: Option<&[&str]>) -> String {
        let request = request(mode, targets, LightingOrigin::User, None);
        let answer = block_on(apply_outputs_with(&self.rig.handle(), request)).unwrap();
        answer.status.code
    }

    fn to_device(&self) -> Sent {
        read(&self.device, &self.seen, &self.rig.log);
        self.seen.lock().unwrap().clone()
    }

    fn to_cable(&self) -> Sent {
        self.cable.sent.lock().unwrap().clone()
    }

    fn shows_on_device(&self) -> Option<Vec<u8>> {
        let last = self.to_device().pop();
        last.map(|(_, datagram)| datagram[DDP_HEADER..].to_vec())
    }

    fn shows_on_cable(&self) -> Option<Vec<u8>> {
        let (header, checksum) = CABLE_FRAME;
        let last = self.to_cable().pop();
        last.map(|(_, packet)| packet[header..packet.len() - checksum].to_vec())
    }

    fn shows(&self, id: &str) -> Option<Vec<u8>> {
        match id {
            "cable" => self.shows_on_cable(),
            _ => self.shows_on_device(),
        }
    }

    fn drives(&self, id: &str) -> bool {
        let state = self.rig.state();
        match id {
            "cable" => state.drives_serial(PORT),
            _ => state.drives_wled([127, 0, 0, 1].into()),
        }
    }

    fn is_lit(&self, ids: &[&str]) {
        for id in ids {
            assert!(self.drives(id), "{id} is no part of the run");
            wait_until("a light stays dark", || {
                self.shows(id).is_some_and(|colours| is_lit(&colours))
            });
        }
    }

    fn tests(&self, lights: &[&str]) {
        let payload: StartLedTestPatternPayload = serde_json::from_value(json!({
            "pattern": { "kind": "solid", "r": 0, "g": 255, "b": 0 },
            "brightness": 1.0,
            "lights": lights,
        }))
        .unwrap();
        let started = block_on(start_led_test_pattern(self.rig.handle(), payload)).unwrap();
        assert!(started.active, "{:?}", started.status);
    }

    fn ends_the_test(&self) {
        block_on(stop_led_test_pattern(self.rig.handle())).unwrap();
    }

    fn is_dark(&self, id: &str) -> bool {
        self.shows(id).is_some_and(|colours| !is_lit(&colours))
    }

    /// Black, and a device is told so once more by the one that keeps it so.
    fn keeps_dark(&self, id: &str) {
        assert!(!self.drives(id) && self.is_dark(id), "{id} is not dark");
        if id == "panel" {
            let state = self.rig.state();
            let repeats = || {
                let owner = state.lock_owner_recovered();
                let [hold] = owner.solid_holds.as_slice() else {
                    panic!("nobody keeps the device dark");
                };
                hold.repeats()
            };
            wait_until("the device is told nothing more", || repeats() > 0);
        }
        assert!(self.is_dark(id));
    }

    fn switched_off(&self) -> usize {
        let events = self.rig.log.events();
        let offs = events.iter().filter(|event| event.starts_with("wled:off"));
        offs.count()
    }

    /// What is left of the light once everything is at rest.
    fn left(&self, id: &str) -> &'static str {
        if !self.lights.contains(&id) {
            return "";
        }
        let events = self.rig.log.events_in_order();
        let offs: Vec<u64> = events
            .iter()
            .filter(|(_, event)| event.starts_with("wled:off"))
            .map(|(seq, _)| *seq)
            .collect();
        if self.drives(id) {
            return match (id, offs.as_slice()) {
                ("panel", [_, ..]) => "runs, and was switched off",
                _ => "runs",
            };
        }
        let state = self.rig.state();
        if self.rig.running().kind == Off {
            let holds = state.lock_owner_recovered().solid_holds.len();
            assert_eq!(holds, 0, "something is still sent");
        }
        let is_dark = |shown: Option<Vec<u8>>| shown.is_some_and(|colours| !is_lit(&colours));
        if self.shows(id).is_none() {
            return "untouched";
        }
        if id == "cable" {
            return if is_dark(self.shows_on_cable()) {
                "dark"
            } else {
                "left lit"
            };
        }
        let sent = self.to_device();
        let last = sent.last().map_or(0, |(seq, _)| *seq);
        match (is_dark(self.shows_on_device()), offs.as_slice()) {
            (true, [off]) if *off > last => "off",
            (true, []) => "dark, then its own light",
            (false, []) => "its own light",
            _ => "switched off in another way",
        }
    }

    fn worker(&self) -> Option<std::thread::ThreadId> {
        let state = self.rig.state();
        let owner = state.lock_owner_recovered();
        let worker = owner.worker.as_ref();
        worker.map(|worker| worker.handle.thread().id())
    }
}

fn read(device: &Device, seen: &Mutex<Sent>, log: &EventLog) {
    let mut seen = seen.lock().unwrap();
    for (_, datagram) in device.received() {
        seen.push((log.next(), datagram));
    }
}

#[test]
fn both_are_lit_each_at_its_own_length() {
    for lights in &BOTH {
        for kind in [Solid, Ambilight, Effect] {
            let world = World::lit_by(lights, kind);
            let (header, checksum) = CABLE_FRAME;
            let length = usize::from(CABLE_LEDS) * 3 + header + checksum;
            let sent = world.to_cable();
            assert!(sent.iter().all(|(_, packet)| packet.len() == length));
            let length = usize::from(DEVICE_LEDS) * 3 + DDP_HEADER;
            let sent = world.to_device();
            assert!(sent.iter().all(|(_, datagram)| datagram.len() == length));
        }
    }
}

/// Whichever of them is saved first. One without a layout is lit in one colour, and the other shows the picture.
#[test]
fn one_without_a_layout_takes_its_colour_and_the_other_the_picture() {
    for lights in &BOTH {
        for bare in lights {
            let world = World::new(lights);
            let mut strips = world.rig.saved("ledStrips").unwrap();
            for strip in strips.as_array_mut().unwrap() {
                if strip["id"] == *bare {
                    strip["layout"] = Value::Null;
                }
            }
            world.rig.seed(json!({ "ledStrips": strips }));
            assert_eq!(world.choose(Ambilight), "OUTPUTS_APPLIED");
            world.is_lit(lights);
            for id in lights {
                let shown = world.shows(id).unwrap();
                let leds = shown.as_chunks::<3>().0;
                // The last step of a colour is shared out among the LEDs.
                let one_colour = leds
                    .iter()
                    .all(|led| led.iter().zip(leds[0]).all(|(a, b)| a.abs_diff(b) <= 1));
                assert_eq!(one_colour, id == bare, "{lights:?}, {id}: {shown:?}");
                let leds = match (*id, id == bare) {
                    ("cable", true) => 300,
                    ("cable", false) => CABLE_LEDS,
                    _ => DEVICE_LEDS,
                };
                assert_eq!(shown.len(), usize::from(leds) * 3, "{lights:?}, {id}");
            }
        }
    }
}

/// Each its own colours, by its id: at the start, at a step of a drag, when it is sent again, over Off and back, and
/// after the cable was out. The mode's own strip had no id, so a user with one strip would have seen nothing.
#[test]
fn a_painted_strip_keeps_its_colours_through_everything() {
    let desk = json!([
        { "from": 0, "to": 5000, "r": 255, "g": 0, "b": 0 },
        { "from": 5000, "to": 10000, "r": 0, "g": 0, "b": 255, "share": 50 },
    ]);
    let painted = |green: u8, painting: Value| -> LightingModeConfig {
        serde_json::from_value(json!({ "kind": "solid", "solid": {
            "r": 0, "g": green, "b": 0, "brightness": 1.0, "painted": painting } }))
        .unwrap()
    };
    let lone: [Lights; 2] = [&["cable"], &["panel"]];
    for lights in lone.into_iter().chain(BOTH.iter().map(|both| &both[..])) {
        let world = World::new(lights);
        let keeps = |what: &str| {
            wait_until("it is sent again", || {
                let state = world.rig.state();
                let owner = state.lock_owner_recovered();
                let holds = &owner.solid_holds;
                holds.len() == lights.len() && holds.iter().all(|hold| hold.repeats() > 0)
            });
            for id in lights {
                let what = format!("{lights:?}, {id}, {what}");
                let shown = world.shows(id).unwrap();
                let leds = shown.as_chunks::<3>().0;
                let (red, blue) = leds.split_at(leds.len() / 2);
                // The odd one in the middle belongs to the second half.
                assert!(
                    red.iter().all(|led| *led == [255, 0, 0]),
                    "{what}: {shown:?}"
                );
                assert!(blue.iter().all(|led| led[0] == 0 && led[1] == 0), "{what}");
                assert!(blue.iter().all(|led| led[2].abs_diff(128) <= 1), "{what}");
            }
        };
        let of_all = json!({ "cable": desk, "panel": desk, "gone": desk });
        assert_eq!(
            world.send(Some(painted(200, of_all)), None),
            "OUTPUTS_APPLIED"
        );
        keeps("at the start");

        let mut nudge = painted(90, Value::Null);
        nudge.solid.as_mut().unwrap().painted = None;
        let tuning = LightingTuning {
            solid: nudge.solid,
            ..LightingTuning::default()
        };
        block_on(retune_lighting(world.rig.handle(), tuning)).unwrap();
        keeps("after a step of a drag");

        assert_eq!(world.choose(Off), "OUTPUTS_APPLIED");
        assert!(lights.iter().all(|id| world.is_dark(id)));
        assert_eq!(world.send(Some(kind_only(Solid)), None), "OUTPUTS_APPLIED");
        keeps("over Off and back");

        if lights.len() == 2 {
            unplug(&world.rig);
            wait_until("the cable is out", || !world.drives("cable"));
            world.rig.set_serial_connected(true);
            let cable = UsbOutputPlan::Serial(PORT.to_string());
            output_connected(&world.rig.handle(), &cable, ConnectedBy::Itself);
            wait_until("the cable is back", || world.drives("cable"));
            keeps("after the cable was out");
        }
    }
}

/// A white is stored as it was asked for, by its temperature, and a step of the brightness names no painting: it
/// was laid out from what stands beside the temperature, and went dark.
#[test]
fn a_painted_white_stays_white_at_a_change_that_names_no_painting() {
    let world = World::new(&["cable"]);
    let white = json!([{ "from": 0, "to": 10000, "r": 1, "g": 1, "b": 1, "kelvin": 2000 }]);
    let mode: LightingModeConfig = serde_json::from_value(json!({ "kind": "solid", "solid": {
        "r": 0, "g": 200, "b": 0, "brightness": 1.0, "painted": { "cable": white } } }))
    .unwrap();
    let mut dimmer = mode.solid.clone().unwrap();
    dimmer.painted = None;
    dimmer.brightness = 0.5;
    assert_eq!(world.send(Some(mode), None), "OUTPUTS_APPLIED");
    // The frame says its brightness beside the pixels, so they stay what they are.
    let warm = world.shows("cable").unwrap();
    assert!(warm[0] == 255 && (1..200).contains(&warm[1]), "{warm:?}");
    let shown = || {
        let snapshot = world.rig.state().snapshot.read();
        json!(snapshot.mode.solid.unwrap().painted)["cable"][0]["r"].clone()
    };
    let sent = world.to_cable().len();
    let tuning = LightingTuning {
        solid: Some(dimmer),
        ..LightingTuning::default()
    };
    block_on(retune_lighting(world.rig.handle(), tuning)).unwrap();
    assert!(world.to_cable().len() > sent);
    assert_eq!(world.shows("cable").unwrap(), warm);
    assert_eq!(shown(), json!(255));

    // Sent once more by a commit, over another mode.
    world.choose(Ambilight);
    assert_eq!(world.send(Some(kind_only(Solid)), None), "OUTPUTS_APPLIED");
    assert_eq!(world.shows("cable").unwrap(), warm);
}

/// Two rows are on one port, and the first of them drives it. Once that is forgotten the port is the second's, in
/// its colours, on the wire and in the room.
#[test]
fn a_port_that_becomes_another_strips_has_that_ones_colours() {
    let world = World::new(&["cable"]);
    let first = world.rig.saved("ledStrips").unwrap()[0].clone();
    let mut second = first.clone();
    second["id"] = json!("second");
    world.rig.seed(json!({ "ledStrips": [first, second] }));
    let whole = |b: u8| json!([{ "from": 0, "to": 10000, "r": 0, "g": 0, "b": b }]);
    let mode = serde_json::from_value(json!({ "kind": "solid", "solid": {
        "r": 0, "g": 0, "b": 0, "brightness": 1.0,
        "painted": { "cable": whole(255), "second": whole(180) } } }));
    assert_eq!(world.send(Some(mode.unwrap()), None), "OUTPUTS_APPLIED");
    let blue = || world.shows("cable").unwrap()[2];
    assert_eq!(blue(), 255);

    world.rig.seed(json!({ "ledStrips": [second] }));
    let keys = ["ledCalibration"];
    super::outputs::note_settings_saved(&world.rig.handle(), keys);
    wait_until("it is the second strip's", || (1..255).contains(&blue()));
    assert_eq!(world.rig.running().strip_id.as_deref(), Some("second"));
}

/// The first saved has no layout: it took the preview and the test, which then had no LED to show, and the one
/// that has them was held black.
#[test]
fn the_preview_and_a_test_are_for_the_one_that_is_laid_out() {
    for lights in &BOTH {
        let [first, second] = *lights;
        let world = World::new(lights);
        let mut strips = world.rig.saved("ledStrips").unwrap();
        strips[0]["layout"] = Value::Null;
        world.rig.seed(json!({ "ledStrips": strips }));
        let own = strips[1]["layout"]["totalLeds"].as_u64();
        let app = world.rig.handle();
        let preview = app.state::<crate::commands::preview::PreviewSessionState>();
        preview.subscribe_for_test("led-twin-overlay-1", tauri::ipc::Channel::new(|_| Ok(())));
        let drawn = || {
            crate::commands::preview::feed::refresh(&app);
            let layout = preview.twin_layout_for_test().unwrap().leds;
            layout.map(|layout| u64::from(layout.total_leds))
        };
        assert_eq!(drawn(), own, "{lights:?}, with nothing on");
        assert_eq!(world.choose(Ambilight), "OUTPUTS_APPLIED");
        world.is_lit(lights);
        assert_eq!(drawn(), own, "{lights:?}");

        let payload = json!({
            "pattern": { "kind": "solid", "r": 0, "g": 255, "b": 0 }, "brightness": 1.0,
        });
        let payload = serde_json::from_value(payload).unwrap();
        let started = block_on(start_led_test_pattern(world.rig.handle(), payload)).unwrap();
        assert!(started.active, "{:?}", started.status);
        world.is_lit(&[second]);
        assert!(!world.drives(first), "{lights:?}");
        world.ends_the_test();
        world.is_lit(lights);
    }
}

/// The first saved gets the very layout the mode runs with, which is another strip's.
#[test]
fn a_layout_like_the_running_one_reaches_the_strip_it_is_saved_for() {
    let world = World::new(&BOTH[0]);
    let mut strips = world.rig.saved("ledStrips").unwrap();
    strips[0]["layout"] = Value::Null;
    world.rig.seed(json!({ "ledStrips": strips }));
    assert_eq!(world.choose(Ambilight), "OUTPUTS_APPLIED");
    world.is_lit(world.lights);

    strips[0]["layout"] = strips[1]["layout"].clone();
    world.rig.seed(json!({ "ledStrips": strips }));
    super::outputs::note_settings_saved(&world.rig.handle(), ["ledCalibration"]);
    let length = usize::from(DEVICE_LEDS) * 3;
    wait_until("the cable is lit along its layout", || {
        world
            .shows("cable")
            .is_some_and(|shown| shown.len() == length)
    });
}

/// The cable's board starts for two seconds, and the device goes back to its own light in about that.
#[test]
fn a_device_is_told_its_colour_again_while_a_cable_is_still_opening() {
    for lights in &BOTH {
        let world = World::new(lights);
        let starts = Gate::default();
        *world.cable.starts.lock().unwrap() = Some(starts.clone());
        std::thread::scope(|scope| {
            let app = world.rig.handle();
            let chosen = scope.spawn(move || {
                let mode = Some(solid(200, 0.8));
                let request = request(mode, None, LightingOrigin::User, None);
                block_on(apply_outputs_with(&app, request)).unwrap()
            });
            starts.wait_for_one();
            wait_until("the device is told nothing more", || {
                world.to_device().len() > 2
            });
            assert!(world.to_cable().is_empty() && is_lit(&world.shows("panel").unwrap()));
            starts.open();
            assert_eq!(chosen.join().unwrap().status.code, "OUTPUTS_APPLIED");
        });
        world.is_lit(lights);
        let state = world.rig.state();
        assert_eq!(state.lock_owner_recovered().solid_holds.len(), 2);
    }
}

/// A sleep waits two seconds for the lights, and a cable that does not answer takes most of them.
#[test]
fn a_device_is_switched_off_while_a_cable_does_not_answer() {
    for lights in &BOTH {
        for kind in [Solid, Ambilight] {
            let world = World::lit_by(lights, kind);
            let starts = Gate::default();
            *world.cable.starts.lock().unwrap() = Some(starts.clone());
            std::thread::scope(|scope| {
                let app = world.rig.handle();
                scope.spawn(move || note_away(&app, AwayReason::Asleep, true));
                starts.wait_for_one();
                wait_until("the device waits for the cable", || {
                    world.switched_off() == 1
                });
                assert!(!world.is_dark("cable") && world.is_dark("panel"));
                starts.open();
            });
            world.rig.wait_for_rest();
            assert_eq!(world.left("cable"), "dark");
            assert_eq!(world.left("panel"), "off");
        }
    }
}

#[test]
fn a_cable_that_hangs_is_left_out_and_the_device_is_lit() {
    for lights in &BOTH {
        for kind in [Solid, Ambilight, Effect] {
            let world = World::new(lights);
            world.cable.hangs.store(true, Ordering::SeqCst);
            assert_eq!(world.choose(kind), "OUTPUTS_APPLIED", "{lights:?} {kind:?}");
            world.is_lit(&["panel"]);
            assert!(!world.drives("cable"));
            assert!(world.to_cable().is_empty());
        }
    }
}

/// The device has to be told again and again, or its own light comes up in the middle of a test.
#[test]
fn a_run_on_one_of_them_keeps_the_other_dark_and_gives_it_back() {
    for lights in &BOTH {
        for kind in [Solid, Ambilight] {
            for &[shown, other] in &BOTH {
                let world = World::lit_by(lights, kind);
                world.tests(&[shown]);
                world.is_lit(&[shown]);
                world.keeps_dark(other);
                // A run of its own, with neither of them.
                world.tests(&["hue"]);
                world.keeps_dark("cable");
                world.keeps_dark("panel");
                world.ends_the_test();
                world.is_lit(lights);
                assert_eq!(world.switched_off(), 0);
            }

            // A picture is the mode's strip's alone.
            let world = World::lit_by(lights, kind);
            block_on(start(&world.rig, SceneKind::Spiral)).unwrap();
            world.is_lit(&lights[..1]);
            world.keeps_dark(lights[1]);
            block_on(start(&world.rig, SceneKind::Sunset)).unwrap();
            world.keeps_dark(lights[1]);
            block_on(stop_preview_scene(world.rig.handle())).unwrap();
            world.is_lit(lights);
            assert_eq!(world.switched_off(), 0);
        }
    }
}

#[test]
fn a_mode_that_is_chosen_again_keeps_its_worker() {
    for lights in &BOTH {
        for kind in [Ambilight, Effect] {
            let world = World::lit_by(lights, kind);
            let worker = world.worker();
            assert_eq!(world.choose(kind), "OUTPUTS_APPLIED");
            block_on(refresh_running_with(&world.rig.handle())).unwrap();
            assert_eq!(world.worker(), worker, "{lights:?} {kind:?}");
            world.is_lit(lights);
        }
    }
}

#[test]
fn a_cable_that_leaves_the_run_is_dark_and_closed() {
    for lights in &BOTH {
        for kind in [Solid, Ambilight, Effect] {
            let world = World::lit_by(lights, kind);
            let mut strips = world.rig.saved("ledStrips").unwrap();
            for strip in strips.as_array_mut().unwrap() {
                strip["enabled"] = json!(strip["id"] == "panel");
            }
            world.rig.seed(json!({ "ledStrips": strips }));
            assert_eq!(world.choose(kind), "OUTPUTS_APPLIED");
            assert!(!world.drives("cable") && world.is_dark("cable"));
            assert!(!world.cable.open.load(Ordering::SeqCst));
            world.is_lit(&["panel"]);
        }
    }
}

/// Unless its own page says how long its strip is, and that is what the device says too.
#[test]
fn a_device_longer_than_its_layout_is_told_of_wherever_it_stands() {
    for lights in &BOTH {
        let world = World::new(lights);
        let longer = world.device.config(WledProtocol::Ddp, 60);
        let registry = world.rig.app.state::<LocalOutputRegistry>();
        registry.wled_bound(longer);
        let told = || {
            let request = request(Some(solid(200, 0.8)), None, LightingOrigin::User, None);
            let answer = block_on(apply_outputs_with(&world.rig.handle(), request)).unwrap();
            let told = answer.outcome.wled_advisory;
            told.map(|told| (told.frame_led_count, told.sink_led_count))
        };
        assert_eq!(told(), Some((DEVICE_LEDS, 60)), "{lights:?}");

        let mut strips = world.rig.saved("ledStrips").unwrap();
        for strip in strips.as_array_mut().unwrap() {
            if strip["id"] == "panel" {
                strip["tape"] = json!({ "leds": 60 });
            }
        }
        world.rig.seed(json!({ "ledStrips": strips }));
        assert_eq!(told(), None, "{lights:?}");
    }
}

// ---------------------------------------------------------------------------
// Every end of a mode
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq)]
enum End {
    Off,
    OffTwice,
    Quit,
    Locked,
    Asleep,
    /// The light of an app over lights that were off.
    AppClosesOverOff,
    AppClosesOverTheMode,
    /// The lights are off for an app while it runs.
    AppWantsThemOff,
    /// The user's Off while an app has the lights.
    OffDuringAnApp,
    CableUnplugged,
    CableSwitchedOff,
    DeviceSwitchedOff,
    /// Another Hue area while Hue runs beside, and the bridge has it or not.
    AreaChanges,
    AreaRefused,
    HueAlone,
    PictureOverOff,
    PictureOverTheMode,
    OffDuringAPicture,
    /// A second picture over the first, and then its end.
    TwoPictures,
    TestOverOff,
    /// A test of the first light alone.
    TestOfTheFirst,
    TestOfTheLast,
    TestOfBoth,
    OffDuringATestOfTheFirst,
    OffDuringATestOfTheLast,
    QuitDuringATestOfTheFirst,
    OffDuringATestOfHue,
    /// The next mode cannot see the screen.
    StartRefused,
}

fn end(kind: LightingModeKind, end: End, lights: Lights) -> World {
    let first = &lights[..1];
    let last = &lights[lights.len() - 1..];
    let over_off = || {
        let world = World::new(lights);
        world.choose(Off);
        world
    };
    let world = match end {
        End::AppClosesOverOff | End::PictureOverOff | End::TestOverOff => over_off(),
        _ => World::lit_by(lights, kind),
    };
    let rig = &world.rig;
    let app = rig.handle();
    let quits = || {
        let steps = crate::shutdown::app_cleanup_steps(&app);
        (steps.stop_lighting)().expect("the lighting stops");
    };
    let party = AppLight::Scene("party".to_string());
    match end {
        End::Off => {
            world.choose(Off);
        }
        End::OffTwice => {
            world.choose(Off);
            world.choose(Off);
        }
        End::Quit => quits(),
        End::Locked => note_away(&app, AwayReason::Locked, true),
        End::Asleep => note_away(&app, AwayReason::Asleep, true),
        End::AppClosesOverOff | End::AppClosesOverTheMode => {
            starts(rig, &party).unwrap();
            world.is_lit(lights);
            closes(rig);
        }
        End::AppWantsThemOff => starts(rig, &AppLight::Kind(Off)).unwrap(),
        End::OffDuringAnApp => {
            starts(rig, &party).unwrap();
            world.choose(Off);
        }
        End::CableUnplugged => unplug(rig),
        End::CableSwitchedOff => {
            block_on(disconnect_serial_with(&app, PORT)).unwrap();
        }
        End::DeviceSwitchedOff => {
            block_on(let_go_of_wled(&app, [127, 0, 0, 1].into())).unwrap();
        }
        End::AreaChanges | End::AreaRefused => {
            world.send(None, Some(&["usb", "hue"]));
            assert!(rig.hue.streaming());
            if end == End::AreaRefused {
                rig.hue.script_starts(&["HUE_ENTERTAINMENT_AREA_IN_USE"; 4]);
            }
            rig.seed(json!({ "lastHueAreaId": "area-2" }));
            block_on(refresh_running_with(&app)).unwrap();
        }
        End::HueAlone => {
            world.send(None, Some(&["hue"]));
        }
        End::PictureOverOff | End::PictureOverTheMode => {
            block_on(start(rig, SceneKind::Spiral)).unwrap();
            block_on(stop_preview_scene(app.clone())).unwrap();
        }
        End::OffDuringAPicture => {
            block_on(start(rig, SceneKind::Spiral)).unwrap();
            world.choose(Off);
        }
        End::TwoPictures => {
            block_on(start(rig, SceneKind::Spiral)).unwrap();
            block_on(start(rig, SceneKind::Sunset)).unwrap();
            block_on(stop_preview_scene(app.clone())).unwrap();
        }
        End::TestOverOff | End::TestOfBoth => {
            world.tests(lights);
            world.is_lit(lights);
            world.ends_the_test();
        }
        End::TestOfTheFirst => {
            world.tests(first);
            world.ends_the_test();
        }
        End::TestOfTheLast => {
            world.tests(last);
            world.ends_the_test();
        }
        End::OffDuringATestOfTheFirst => {
            world.tests(first);
            world.choose(Off);
        }
        End::OffDuringATestOfTheLast => {
            world.tests(last);
            world.choose(Off);
        }
        End::QuitDuringATestOfTheFirst => {
            world.tests(first);
            quits();
        }
        End::OffDuringATestOfHue => {
            // The test's own targets then name no strip.
            world.send(None, Some(&["usb", "hue"]));
            world.tests(&["hue"]);
            world.choose(Off);
        }
        End::StartRefused => {
            world.choose(Solid);
            rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));
            world.choose(Ambilight);
        }
    }
    rig.wait_for_rest();
    world
}

static ALL: [Lights; 4] = [
    &["panel"],
    &["cable"],
    &["cable", "panel"],
    &["panel", "cable"],
];

/// What is left of the cable and of the device: with the device alone, the cable alone, the cable first and
/// the device first. `""` where there is no such light, and `None` where that end cannot be.
type Left = [Option<[&'static str; 2]>; 4];

const fn left(device: &'static str, cable: &'static str) -> Left {
    let both = Some([cable, device]);
    [Some(["", device]), Some([cable, ""]), both, both]
}

const DARK: Left = left("off", "dark");
const RUNS: Left = left("runs", "runs");
/// As every end but an Off leaves them: a WLED device goes back to its own light, a strip keeps its frame.
const LET_GO: Left = left("its own light", "left lit");

/// An Off beside a cable once left the device black for as long as that lasts, and its own light came up.
const ENDS: [(End, Left); 28] = [
    (End::Off, DARK),
    (End::OffTwice, DARK),
    (End::Quit, LET_GO),
    (End::Locked, DARK),
    (End::Asleep, DARK),
    (End::AppClosesOverOff, left("its own light", "dark")),
    (End::AppClosesOverTheMode, RUNS),
    (End::AppWantsThemOff, DARK),
    (End::OffDuringAnApp, DARK),
    (End::CableUnplugged, without(0, left("runs", "left lit"))),
    (End::CableSwitchedOff, without(0, left("runs", "dark"))),
    (End::DeviceSwitchedOff, without(1, left("off", "runs"))),
    (End::AreaChanges, RUNS),
    (End::AreaRefused, RUNS),
    (End::HueAlone, DARK),
    // On the mode's own light alone.
    (
        End::PictureOverOff,
        [
            DARK[0],
            DARK[1],
            Some(["dark", "untouched"]),
            Some(["untouched", "off"]),
        ],
    ),
    (End::PictureOverTheMode, RUNS),
    (End::OffDuringAPicture, DARK),
    (End::TwoPictures, RUNS),
    (End::TestOverOff, DARK),
    (End::TestOfTheFirst, RUNS),
    (End::TestOfTheLast, RUNS),
    (End::TestOfBoth, RUNS),
    (End::OffDuringATestOfTheFirst, DARK),
    (End::OffDuringATestOfTheLast, DARK),
    (End::QuitDuringATestOfTheFirst, DARK),
    (End::OffDuringATestOfHue, DARK),
    (End::StartRefused, LET_GO),
];

const fn without(alone: usize, mut left: Left) -> Left {
    left[alone] = None;
    left
}

#[test]
fn every_end_of_a_mode_leaves_each_light_as_it_should() {
    let mut wrong = Vec::new();
    for (one, wanted) in ENDS {
        for kind in [Solid, Ambilight, Effect] {
            for (lights, wanted) in ALL.into_iter().zip(wanted) {
                let Some(wanted) = wanted else { continue };
                let world = end(kind, one, lights);
                let is = ["cable", "panel"].map(|id| world.left(id));
                if is != wanted {
                    wrong.push(format!(
                        "{one:?} of {kind:?} on {lights:?}: {is:?}, wanted {wanted:?}"
                    ));
                }
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}
