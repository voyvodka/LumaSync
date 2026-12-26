//! Launch and replug, from the watcher's listing to the lights: which ports are opened, how often, and
//! what the session's outputs become. The ports are fakes and every open is recorded; the waits run on
//! Tokio's paused clock where one is named.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use serde_json::{json, Value};
use serialport::{SerialPortInfo, SerialPortType, UsbPortInfo};
use tauri::async_runtime::block_on;
use tauri::test::MockRuntime;

use super::*;
use crate::commands::device_connection::{
    serial_watch_tick, Listening, SerialPortAccess, SerialPortIo, SerialWatch, SettledPort,
};
use crate::commands::device_handshake::SerialRoundTrip;
use crate::commands::lighting_mode::outputs::{
    apply_outputs_with, ApplyOutputsRequest, ApplyOutputsResult, LightingOrigin,
};
use crate::commands::lighting_mode::snapshot::{
    LightingRuntimeSnapshot, OutputTarget::Usb, UsbHeldOutReason,
};
use crate::commands::lighting_mode::{
    calibration_for_tests, LightingModeConfig, LightingModeKind, Rig, RigSetup,
};
use crate::test_wait::wait_until;

const FIRST: &str = "COM3";
const SECOND: &str = "COM4";

/// A machine's ports: what is plugged in, and how each open goes.
#[derive(Default)]
struct Ports {
    there: Mutex<Vec<(String, bool)>>,
    opened: Mutex<Vec<String>>,
    /// The next opens' failures, in order; past them every open works.
    refusals: Mutex<VecDeque<serialport::Error>>,
    /// Opens wait while this is set.
    hold: AtomicBool,
    /// The same for these ports alone.
    held: Mutex<BTreeSet<String>>,
    listing_fails: AtomicBool,
}

impl Ports {
    fn with(ports: &[&str]) -> Arc<Self> {
        let machine = Arc::new(Self::default());
        for port in ports {
            machine.plug(port);
        }
        machine
    }

    fn plug(&self, port: &str) {
        locked(&self.there).push((port.to_string(), true));
    }

    fn unplug(&self, port: &str) {
        locked(&self.there).retain(|(name, _)| name != port);
    }

    fn opened(&self) -> Vec<String> {
        locked(&self.opened).clone()
    }
}

struct Silent;

impl SerialRoundTrip for Silent {
    fn write_all(&mut self, _bytes: &[u8]) -> std::io::Result<()> {
        Ok(())
    }

    fn read_with_timeout(&mut self, _buf: &mut [u8], _timeout: Duration) -> std::io::Result<usize> {
        Ok(0)
    }
}

impl SerialPortIo for Ports {
    fn available_ports(&self) -> serialport::Result<Vec<SerialPortInfo>> {
        if self.listing_fails.load(Ordering::SeqCst) {
            return Err(serialport::Error::new(
                serialport::ErrorKind::Unknown,
                "listing",
            ));
        }
        Ok(locked(&self.there)
            .iter()
            .map(|(name, supported)| SerialPortInfo {
                port_name: name.clone(),
                port_type: SerialPortType::UsbPort(UsbPortInfo {
                    vid: if *supported { 0x1A86 } else { 0xDEAD },
                    pid: 0x7523,
                    serial_number: None,
                    manufacturer: None,
                    product: None,
                    location: None,
                }),
            })
            .collect())
    }

    fn open_and_settle(&self, port_name: &str) -> serialport::Result<SettledPort> {
        locked(&self.opened).push(port_name.to_string());
        // Bounded, so a test that fails while it holds an open does not leave the run waiting.
        let held = || self.hold.load(Ordering::SeqCst) || locked(&self.held).contains(port_name);
        for _ in 0..5_000 {
            if !held() {
                break;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        match locked(&self.refusals).pop_front() {
            Some(error) => Err(error),
            None => Ok(Box::new(Silent)),
        }
    }

    fn listening(&self) -> Listening {
        Listening::TO_NOBODY
    }
}

fn strip(id: &str, port: &str) -> Value {
    json!({
        "id": id, "enabled": true, "hardware": {}, "layout": calibration_for_tests(),
        "transport": { "kind": "serial", "portName": port }
    })
}

/// The app as setup leaves it, on `ports`, before the window asks for the launch restore. A port that
/// is back is given a moment and not its driver's half second.
fn launching(ports: &Arc<Ports>, state: Value) -> Rig {
    launching_with(ports, state, LocalReconnect::default())
}

fn launching_with(ports: &Arc<Ports>, state: Value, reconnect: LocalReconnect) -> Rig {
    let rig = launching_on(ports, state, reconnect);
    wait_before_each_try(&rig, [Duration::from_millis(20), Duration::from_millis(40)]);
    rig
}

fn wait_before_each_try(rig: &Rig, waits: [Duration; 2]) {
    *locked(&rig.app.state::<LocalReconnect>().waits) = Some(waits);
}

/// `launching` with the waits of the app, for a paused clock.
fn launching_at_pace(ports: &Arc<Ports>, state: Value) -> Rig {
    launching_on(ports, state, LocalReconnect::default())
}

fn launching_on(ports: &Arc<Ports>, state: Value, reconnect: LocalReconnect) -> Rig {
    let hue_paired = state
        .get("lastHueBridge")
        .is_none_or(|bridge| !bridge.is_null());
    let mut seeded = json!({
        "ledStrips": [strip("strip-1", FIRST)],
        "lightingMode": { "kind": "ambilight", "ambilight": { "brightness": 1 } },
        "lastOutputTargets": ["usb"],
    });
    for (key, value) in state.as_object().cloned().unwrap_or_default() {
        seeded[key] = value;
    }
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        calibrated: false,
        hue_paired,
        state: seeded,
    });
    rig.app.manage(SerialPortAccess::from_io(
        Arc::clone(ports) as Arc<dyn SerialPortIo>
    ));
    rig.app.manage(reconnect);
    rig
}

fn tick(rig: &Rig, watch: &mut SerialWatch) {
    // The registry clears only what connected before the listing, compared in milliseconds.
    std::thread::sleep(Duration::from_millis(3));
    serial_watch_tick::<MockRuntime>(&rig.handle(), watch);
}

fn boot(rig: &Rig) -> ApplyOutputsResult {
    ask(rig, None, None, LightingOrigin::Boot)
}

fn ask(
    rig: &Rig,
    kind: Option<LightingModeKind>,
    targets: Option<&[&str]>,
    origin: LightingOrigin,
) -> ApplyOutputsResult {
    let request = ApplyOutputsRequest {
        mode: kind.map(|kind| LightingModeConfig {
            kind,
            ..LightingModeConfig::default()
        }),
        targets: targets.map(|names| names.iter().map(|name| name.to_string()).collect()),
        lights: None,
        origin,
        scene: None,
    };
    block_on(apply_outputs_with(&rig.handle(), request)).expect("the request resolves")
}

fn shown(rig: &Rig) -> LightingRuntimeSnapshot {
    rig.state().snapshot.read()
}

fn connected(rig: &Rig) -> Vec<String> {
    rig.app
        .state::<LocalOutputRegistry>()
        .connected_serial_ports()
}

// ---------------------------------------------------------------------------
// Launch
// ---------------------------------------------------------------------------

#[test]
fn launch_brings_back_every_saved_strip_once() {
    let ports = Ports::with(&[FIRST, SECOND, "COM9"]);
    let rig = launching(
        &ports,
        json!({ "ledStrips": [strip("strip-1", FIRST), strip("strip-2", SECOND)] }),
    );
    let mut watch = SerialWatch::default();
    let saved = rig.saved("ledStrips");

    tick(&rig, &mut watch);
    tick(&rig, &mut watch);

    wait_until("both strips are back", || connected(&rig).len() == 2);
    rig.wait_for_rest();
    let mut opened = ports.opened();
    opened.sort();
    assert_eq!(
        opened,
        [FIRST, SECOND],
        "each once, and no port no strip names"
    );
    // It used to write the port it had just opened over the primary strip's.
    assert_eq!(rig.saved("ledStrips"), saved);
    assert!(rig.written_keys().is_empty());
}

#[test]
fn a_launch_restore_ahead_of_the_strip_resumes_on_it() {
    let ports = Ports::with(&[FIRST]);
    let rig = launching(&ports, json!({}));
    assert_eq!(boot(&rig).snapshot.mode.kind, LightingModeKind::Off);

    tick(&rig, &mut SerialWatch::default());

    wait_until("the mode never came back on the strip", || {
        shown(&rig).active_targets == vec![Usb]
    });
    assert_eq!(shown(&rig).usb_held_out_reason, None);
}

// ---------------------------------------------------------------------------
// Unplug and replug
// ---------------------------------------------------------------------------

#[test]
fn a_port_that_appears_later_is_a_replug() {
    let ports = Ports::with(&[FIRST]);
    let rig = launching_at_pace(&ports, json!({}));
    let mut watch = SerialWatch::default();
    boot(&rig);
    tick(&rig, &mut watch);
    wait_until("the mode runs on the strip", || {
        shown(&rig).active_targets == vec![Usb]
    });

    ports.unplug(FIRST);
    tick(&rig, &mut watch);
    tick(&rig, &mut watch);
    wait_until("the unplug ended the mode", || {
        shown(&rig).usb_held_out_reason == Some(UsbHeldOutReason::UnpluggedLightsOff)
    });
    assert!(connected(&rig).is_empty());

    let back = Instant::now();
    ports.plug(FIRST);
    tick(&rig, &mut watch);
    wait_until("the strip is back", || connected(&rig) == [FIRST]);
    assert!(back.elapsed() >= REPLUG_DELAY, "opened before the settle");
    assert_eq!(ports.opened().len(), 2);
    rig.wait_for_rest();
    assert_eq!(shown(&rig).mode.kind, LightingModeKind::Off);
}

/// A hub pulled out takes both strips in one poll.
#[test]
fn both_strips_unplugged_at_once_end_the_mode_and_both_come_back() {
    let ports = Ports::with(&[FIRST, SECOND]);
    let rig = launching(
        &ports,
        json!({ "ledStrips": [strip("strip-1", FIRST), strip("strip-2", SECOND)] }),
    );
    let mut watch = SerialWatch::default();
    boot(&rig);
    tick(&rig, &mut watch);
    let drives = |port: &str| rig.state().drives_serial(port);
    wait_until("both strips are lit", || drives(FIRST) && drives(SECOND));

    ports.unplug(FIRST);
    ports.unplug(SECOND);
    tick(&rig, &mut watch);
    tick(&rig, &mut watch);
    wait_until("the unplug ended the mode", || {
        shown(&rig).usb_held_out_reason == Some(UsbHeldOutReason::UnpluggedLightsOff)
    });
    assert_eq!(shown(&rig).mode.kind, LightingModeKind::Off);

    ports.plug(FIRST);
    ports.plug(SECOND);
    tick(&rig, &mut watch);
    wait_until("both are connected again", || connected(&rig).len() == 2);
    rig.wait_for_rest();
    assert_eq!(shown(&rig).mode.kind, LightingModeKind::Off);
    ask(
        &rig,
        Some(LightingModeKind::Ambilight),
        None,
        LightingOrigin::User,
    );
    assert!(drives(FIRST) && drives(SECOND));
}
