//! Launch and replug, from the watcher's listing to the lights: which ports are opened, how often, and
//! what the session's outputs become. The ports are fakes and every open is recorded; the waits run on
//! Tokio's paused clock where one is named.

use std::collections::VecDeque;
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use serde_json::{json, Value};
use serialport::{SerialPortInfo, SerialPortType, UsbPortInfo};
use tauri::async_runtime::block_on;
use tauri::test::MockRuntime;

use super::*;
use crate::commands::device_connection::{
    connect_serial_port, serial_watch_tick, SerialPortAccess, SerialPortIo, SerialWatch,
    SettledPort,
};
use crate::commands::device_handshake::SerialRoundTrip;
use crate::commands::lighting_mode::outputs::{
    apply_outputs_with, ApplyOutputsRequest, ApplyOutputsResult, LightingOrigin,
};
use crate::commands::lighting_mode::snapshot::{
    LightingRuntimeSnapshot,
    OutputTarget::{Hue, Usb},
    UsbHeldOutReason,
};
use crate::commands::lighting_mode::{
    calibration_for_tests, LightingModeConfig, LightingModeKind, Rig, RigSetup,
};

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

    /// Listed, and off the allowlist.
    fn plug_unsupported(&self, port: &str) {
        locked(&self.there).push((port.to_string(), false));
    }

    fn unplug(&self, port: &str) {
        locked(&self.there).retain(|(name, _)| name != port);
    }

    fn refuse(&self, kind: serialport::ErrorKind, description: &str) {
        locked(&self.refusals).push_back(serialport::Error::new(kind, description));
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
                }),
            })
            .collect())
    }

    fn open_and_settle(&self, port_name: &str) -> serialport::Result<SettledPort> {
        locked(&self.opened).push(port_name.to_string());
        while self.hold.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(2));
        }
        match locked(&self.refusals).pop_front() {
            Some(error) => Err(error),
            None => Ok(Box::new(Silent)),
        }
    }
}

fn strip(id: &str, port: &str) -> Value {
    json!({
        "id": id, "enabled": true, "hardware": {}, "layout": calibration_for_tests(),
        "transport": { "kind": "serial", "portName": port }
    })
}

/// The app as setup leaves it, on `ports`, before the window asks for the launch restore.
fn launching(ports: &Arc<Ports>, state: Value) -> Rig {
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
    rig.app.manage(LocalReconnect::default());
    rig
}

fn no_hue() -> Value {
    json!({ "lastHueBridge": null })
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
        origin,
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

fn wait_until(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(6);
    while !done() {
        assert!(Instant::now() < deadline, "timed out: {what}");
        std::thread::sleep(Duration::from_millis(3));
    }
}

/// Long enough for anything that was wrongly started to have reached the port.
fn settle() {
    std::thread::sleep(Duration::from_millis(150));
}

fn paused<F: Future>(work: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .start_paused(true)
        .build()
        .unwrap()
        .block_on(work)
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
    settle();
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

/// Not there is not refused: the strip may be a slow enumeration, or unplugged.
#[test]
fn a_saved_port_that_is_not_listed_is_not_tried_and_keeps_its_place() {
    let ports = Ports::with(&[]);
    let rig = launching(&ports, json!({}));
    let mut watch = SerialWatch::default();
    boot(&rig);

    tick(&rig, &mut watch);
    settle();
    assert!(ports.opened().is_empty());
    assert_eq!(shown(&rig).selected_targets, vec![Usb]);
    assert_eq!(shown(&rig).usb_held_out_reason, None);

    // The launch still waits for it.
    ports.plug(FIRST);
    tick(&rig, &mut watch);
    wait_until("the mode never came back on the late strip", || {
        shown(&rig).active_targets == vec![Usb]
    });
}

#[test]
fn a_refused_saved_port_leaves_the_session_on_hue_and_saves_nothing() {
    // Whichever comes first, the refusal or the window's launch restore.
    for restore_first in [false, true] {
        let ports = Ports::with(&[]);
        ports.plug_unsupported(FIRST);
        let rig = launching(&ports, json!({}));
        if restore_first {
            boot(&rig);
        }
        tick(&rig, &mut SerialWatch::default());
        if !restore_first {
            wait_until("the refusal was decided", || {
                locked(&rig.app.state::<LocalReconnect>().launch).decided
            });
            settle();
            boot(&rig);
        }

        wait_until("the launch never ran on Hue", || {
            shown(&rig).active_targets == vec![Hue]
        });
        assert_eq!(
            shown(&rig).usb_held_out_reason,
            Some(UsbHeldOutReason::PortRefused)
        );
        assert_eq!(shown(&rig).selected_targets, vec![Hue]);
        assert!(ports.opened().is_empty(), "an unsupported port was opened");
        assert!(rig.written_keys().is_empty(), "{:?}", rig.written_keys());

        // A reload asks again, and is told the same.
        assert_eq!(boot(&rig).snapshot.selected_targets, vec![Hue]);
        assert_eq!(
            shown(&rig).usb_held_out_reason,
            Some(UsbHeldOutReason::PortRefused)
        );
    }
}

#[test]
fn a_refused_port_with_no_hue_to_stand_in_leaves_the_lights_off() {
    let ports = Ports::with(&[FIRST]);
    // Windows says this of a port another app has open.
    ports.refuse(serialport::ErrorKind::NoDevice, "busy");
    let rig = launching(&ports, no_hue());
    boot(&rig);

    tick(&rig, &mut SerialWatch::default());

    wait_until("the refusal was never said", || {
        shown(&rig).usb_held_out_reason == Some(UsbHeldOutReason::PortRefused)
    });
    assert!(shown(&rig).selected_targets.is_empty());
    assert_eq!(shown(&rig).mode.kind, LightingModeKind::Off);
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb"])));

    // Fixed, and connected by the user: the output comes back by itself, still saved as it was.
    let user = block_on(connect_serial_port(rig.handle(), FIRST.to_string(), None)).unwrap();
    assert!(user.connected);
    assert_eq!(shown(&rig).selected_targets, vec![Usb]);
    assert_eq!(shown(&rig).usb_held_out_reason, None);
}

#[test]
fn a_refused_port_says_nothing_when_usb_is_off() {
    let ports = Ports::with(&[]);
    ports.plug_unsupported(FIRST);
    let rig = launching(&ports, json!({ "lastOutputTargets": ["hue"] }));
    boot(&rig);

    tick(&rig, &mut SerialWatch::default());
    settle();

    assert_eq!(shown(&rig).selected_targets, vec![Hue]);
    assert_eq!(shown(&rig).usb_held_out_reason, None);
}

/// One strip refused at once, the other still in its settle.
#[test]
fn a_refused_port_waits_for_the_other_strips_answer() {
    let ports = Ports::with(&[SECOND]);
    ports.plug_unsupported(FIRST);
    ports.hold.store(true, Ordering::SeqCst);
    let rig = launching(
        &ports,
        json!({ "ledStrips": [strip("strip-1", FIRST), strip("strip-2", SECOND)] }),
    );
    boot(&rig);
    tick(&rig, &mut SerialWatch::default());
    wait_until("the second strip is opening", || ports.opened() == [SECOND]);
    settle();
    assert_eq!(shown(&rig).selected_targets, vec![Usb], "decided too soon");

    ports.hold.store(false, Ordering::SeqCst);

    wait_until("the mode never came back on the second strip", || {
        shown(&rig).active_targets == vec![Usb]
    });
    assert_eq!(shown(&rig).usb_held_out_reason, None);
}

/// A refusal that passes is no reason to give up on the output for the session.
#[test]
fn a_transient_failure_at_launch_is_not_retried_and_drops_nothing() {
    let ports = Ports::with(&[FIRST]);
    ports.refuse(
        serialport::ErrorKind::Io(std::io::ErrorKind::TimedOut),
        "slow",
    );
    let rig = launching(&ports, json!({}));
    boot(&rig);

    tick(&rig, &mut SerialWatch::default());
    wait_until("the attempt answered", || {
        locked(&rig.app.state::<LocalReconnect>().launch).decided
    });
    settle();

    assert_eq!(ports.opened().len(), 1);
    assert_eq!(shown(&rig).selected_targets, vec![Usb]);
    assert_eq!(shown(&rig).usb_held_out_reason, None);
}

/// It used to switch USB back on and save that.
#[test]
fn a_launch_with_usb_off_connects_the_strip_and_leaves_it_dark() {
    let ports = Ports::with(&[FIRST]);
    let rig = launching(&ports, json!({ "lastOutputTargets": ["hue"] }));
    boot(&rig);

    tick(&rig, &mut SerialWatch::default());
    wait_until("the strip is back", || connected(&rig) == [FIRST]);
    settle();

    assert_eq!(shown(&rig).active_targets, vec![Hue]);
    assert_eq!(shown(&rig).selected_targets, vec![Hue]);
    assert!(rig.written_keys().is_empty());
}

// ---------------------------------------------------------------------------
// Unplug and replug
// ---------------------------------------------------------------------------

#[test]
fn a_port_that_appears_later_is_a_replug() {
    let ports = Ports::with(&[FIRST]);
    let rig = launching(&ports, json!({}));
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
    settle();
    assert_eq!(shown(&rig).mode.kind, LightingModeKind::Off);
}

#[test]
fn a_port_no_strip_names_is_left_alone() {
    let ports = Ports::with(&[]);
    let rig = launching(&ports, json!({}));
    let mut watch = SerialWatch::default();
    tick(&rig, &mut watch);
    ports.plug("COM9");
    tick(&rig, &mut watch);
    std::thread::sleep(REPLUG_DELAY + Duration::from_millis(150));
    assert!(ports.opened().is_empty());

    // A strip that moved to WLED during the wait names the port no more.
    ports.plug(FIRST);
    let handle = rig.handle();
    paused(async {
        let back = bring_back(&handle, FIRST);
        rig.seed(json!({ "ledStrips": [] }));
        back.await;
    });
    assert!(ports.opened().is_empty());
}

#[test]
fn a_replug_retries_once() {
    for (failures, opens, back) in [(0, 1, true), (1, 2, true), (3, 2, false)] {
        let ports = Ports::with(&[FIRST]);
        for _ in 0..failures {
            ports.refuse(serialport::ErrorKind::Io(std::io::ErrorKind::Other), "io");
        }
        let rig = launching(&ports, json!({}));
        let handle = rig.handle();

        let waited = paused(async {
            let started = tokio::time::Instant::now();
            bring_back(&handle, FIRST).await;
            started.elapsed()
        });

        assert_eq!(ports.opened().len(), opens, "{failures} failures");
        assert_eq!(connected(&rig).len(), usize::from(back));
        let waits = if failures == 0 {
            REPLUG_DELAY
        } else {
            REPLUG_DELAY + REPLUG_RETRY
        };
        assert!(waited >= waits && waited < waits + Duration::from_secs(1));
    }
}

#[test]
fn a_wedged_driver_is_never_retried() {
    let ports = Ports::with(&[FIRST]);
    ports.refuse(serialport::ErrorKind::Unknown, "Invalid argument");
    let rig = launching(&ports, json!({}));
    let handle = rig.handle();

    paused(bring_back(&handle, FIRST));

    assert_eq!(ports.opened().len(), 1);
    let entry = serde_json::to_value(rig.app.state::<LocalOutputRegistry>().snapshot()).unwrap();
    assert_eq!(
        entry["outputs"][0]["status"]["code"],
        json!("CONNECT_REPLUG_REQUIRED"),
        "the window reads it from here"
    );
}

/// In and out again while the first return still waits: the older wait gives way.
#[test]
fn a_second_return_takes_over_from_the_first() {
    let ports = Ports::with(&[FIRST]);
    ports.refuse(serialport::ErrorKind::Io(std::io::ErrorKind::Other), "io");
    ports.refuse(serialport::ErrorKind::Io(std::io::ErrorKind::Other), "io");
    let rig = launching(&ports, json!({}));
    let handle = rig.handle();

    paused(async {
        let second = async {
            tokio::time::sleep(REPLUG_DELAY / 2).await;
            bring_back(&handle, FIRST).await;
        };
        tokio::join!(bring_back(&handle, FIRST), second);
    });

    assert_eq!(ports.opened().len(), 2, "one return's two tries, not two's");
}

#[test]
fn a_quit_drops_a_pending_reconnect() {
    let ports = Ports::with(&[FIRST]);
    let rig = launching(&ports, json!({}));
    let handle = rig.handle();

    paused(async {
        let quit = async {
            tokio::time::sleep(REPLUG_DELAY / 2).await;
            rig.state().mark_closing();
        };
        tokio::join!(bring_back(&handle, FIRST), quit);
    });

    assert!(ports.opened().is_empty());
}

/// The user's Connect meets the reconnect: one open, and both are answered.
#[test]
fn two_connects_of_one_port_open_it_once() {
    let ports = Ports::with(&[FIRST]);
    ports.hold.store(true, Ordering::SeqCst);
    let rig = launching(&ports, json!({}));
    tick(&rig, &mut SerialWatch::default());
    wait_until("the launch is opening the port", || {
        !ports.opened().is_empty()
    });

    let handle = rig.handle();
    let mut user = Box::pin(connect_serial_port(handle, FIRST.to_string(), None));
    let status = block_on(async {
        // Polled once, so the press has taken its place behind the launch's open.
        std::future::poll_fn(|context| {
            assert!(user.as_mut().poll(context).is_pending());
            std::task::Poll::Ready(())
        })
        .await;
        ports.hold.store(false, Ordering::SeqCst);
        user.await
    });

    assert!(status.unwrap().connected);
    assert_eq!(ports.opened(), [FIRST]);
}

/// The other strip stays lit through it, and is not opened again.
#[test]
fn a_second_strip_replugged_joins_the_running_mode() {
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

    ports.unplug(SECOND);
    tick(&rig, &mut watch);
    tick(&rig, &mut watch);
    wait_until("the lost strip left the mode", || !drives(SECOND));
    assert!(drives(FIRST));
    assert_eq!(
        shown(&rig).usb_held_out_reason,
        None,
        "a strip still lights"
    );

    ports.plug(SECOND);
    tick(&rig, &mut watch);
    wait_until("the strip joined again", || drives(FIRST) && drives(SECOND));
    let first = ports.opened().iter().filter(|port| *port == FIRST).count();
    assert_eq!(first, 1);
    assert!(!rig.log.forgotten().contains(&FIRST.to_string()));
}

#[test]
fn a_mode_on_both_goes_on_with_hue_and_takes_the_strip_back() {
    let ports = Ports::with(&[FIRST]);
    let rig = launching(&ports, json!({ "lastOutputTargets": ["usb", "hue"] }));
    let mut watch = SerialWatch::default();
    boot(&rig);
    tick(&rig, &mut watch);
    wait_until("both are lit", || {
        shown(&rig).active_targets == vec![Usb, Hue]
    });

    ports.unplug(FIRST);
    tick(&rig, &mut watch);
    tick(&rig, &mut watch);
    wait_until("Hue goes on alone", || {
        let shown = shown(&rig);
        shown.active_targets == vec![Hue]
            && shown.usb_held_out_reason == Some(UsbHeldOutReason::Unplugged)
    });

    ports.plug(FIRST);
    tick(&rig, &mut watch);
    wait_until("the strip is lit again", || {
        shown(&rig).active_targets == vec![Usb, Hue]
    });
    assert_eq!(shown(&rig).usb_held_out_reason, None);
    assert!(rig.written_keys().is_empty(), "{:?}", rig.written_keys());
}
