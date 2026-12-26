//! A strip on a cable and a WLED device under one run, in either order.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tauri::async_runtime::block_on;
use tauri::Manager;

use super::app_light_life_tests::{kind_only, request, solid};
use super::gone_output_tests::wait_until;
use super::led_test_pattern::{
    start_led_test_pattern, stop_led_test_pattern, StartLedTestPatternPayload,
};
use super::outputs::{apply_outputs_with, refresh_running_with, LightingOrigin};
use super::picture_press_tests::{start, with_preview};
use super::recording_tests::Device;
use super::test_support::{calibration, EventLog, Rig, RigSetup, PORT};
use super::LightingModeKind;
use crate::commands::led_output::{
    Late, LedOutputBridge, LedOutputError, LedPacketSender, NotSent, PortPacket,
};
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::preview::scene::stop_preview_scene;
use crate::commands::preview::SceneKind;
use crate::commands::wled_sink::WledProtocol;

use LightingModeKind::{Ambilight, Effect, Solid};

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

/// A port as the system has it: open for as long as somebody holds its writer.
struct Cable {
    log: Arc<EventLog>,
    sent: Mutex<Vec<(u64, Vec<u8>)>>,
    open: AtomicBool,
    /// Its driver takes the open and the write and answers neither.
    hangs: AtomicBool,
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
type Lights = [&'static str; 2];

const BOTH: [Lights; 2] = [["cable", "panel"], ["panel", "cable"]];

struct World {
    rig: Rig,
    cable: Arc<Cable>,
    device: Arc<Device>,
    /// What the device was sent, by its place among the events of the rig's log.
    seen: Arc<Mutex<Vec<(u64, Vec<u8>)>>>,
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
            calibrated: false,
            state: json!({
                "ledStrips": strips,
                "lastOutputTargets": ["usb"],
            }),
            ..RigSetup::default()
        }));
        let cable = Arc::new(Cable {
            log: Arc::clone(&rig.log),
            sent: Mutex::default(),
            open: AtomicBool::new(false),
            hangs: AtomicBool::new(false),
        });
        rig.state()
            .replace_output_bridge_for_tests(LedOutputBridge::from_sender(cable.clone()));
        let registry = rig.app.state::<LocalOutputRegistry>();
        registry.wled_bound(config);
        let seen: Arc<Mutex<Vec<(u64, Vec<u8>)>>> = Arc::default();
        let world = Self {
            rig,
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
        world.is_lit(&lights);
        world
    }

    fn choose(&self, kind: LightingModeKind) -> String {
        let mode = match kind {
            Solid => solid(200, 0.8),
            _ => kind_only(kind),
        };
        let request = request(Some(mode), None, LightingOrigin::User, None);
        let answer = block_on(apply_outputs_with(&self.rig.handle(), request)).unwrap();
        answer.status.code
    }

    fn to_device(&self) -> Vec<(u64, Vec<u8>)> {
        read(&self.device, &self.seen, &self.rig.log);
        self.seen.lock().unwrap().clone()
    }

    fn to_cable(&self) -> Vec<(u64, Vec<u8>)> {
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

    fn worker(&self) -> Option<std::thread::ThreadId> {
        let state = self.rig.state();
        let owner = state.lock_owner_recovered();
        let worker = owner.worker.as_ref();
        worker.map(|worker| worker.handle.thread().id())
    }
}

fn read(device: &Device, seen: &Mutex<Vec<(u64, Vec<u8>)>>, log: &EventLog) {
    let mut seen = seen.lock().unwrap();
    for (_, datagram) in device.received() {
        seen.push((log.next(), datagram));
    }
}

#[test]
fn both_are_lit_each_at_its_own_length() {
    for lights in BOTH {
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

#[test]
fn a_cable_that_hangs_is_left_out_and_the_device_is_lit() {
    for lights in BOTH {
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
    for lights in BOTH {
        for kind in [Solid, Ambilight] {
            for [shown, other] in BOTH {
                let world = World::lit_by(lights, kind);
                world.tests(&[shown]);
                world.is_lit(&[shown]);
                world.keeps_dark(other);
                // A run of its own, with neither of them.
                world.tests(&["hue"]);
                world.keeps_dark("cable");
                world.keeps_dark("panel");
                world.ends_the_test();
                world.is_lit(&lights);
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
            world.is_lit(&lights);
            assert_eq!(world.switched_off(), 0);
        }
    }
}

#[test]
fn a_mode_that_is_chosen_again_keeps_its_worker() {
    for lights in BOTH {
        for kind in [Ambilight, Effect] {
            let world = World::lit_by(lights, kind);
            let worker = world.worker();
            assert_eq!(world.choose(kind), "OUTPUTS_APPLIED");
            block_on(refresh_running_with(&world.rig.handle())).unwrap();
            assert_eq!(world.worker(), worker, "{lights:?} {kind:?}");
            world.is_lit(&lights);
        }
    }
}

#[test]
fn a_cable_that_leaves_the_run_is_dark_and_closed() {
    for lights in BOTH {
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
    for lights in BOTH {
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
