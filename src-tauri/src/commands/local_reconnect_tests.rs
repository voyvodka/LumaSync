//! Launch and replug, from the watcher's listing to the lights: which ports are opened, how often, and
//! what the session's outputs become. The ports are fakes and every open is recorded; the waits run on
//! Tokio's paused clock where one is named.

use std::collections::VecDeque;
use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Instant;

use serde_json::{json, Value};
use serialport::{SerialPortInfo, SerialPortType, UsbPortInfo};
use tauri::async_runtime::block_on;
use tauri::test::MockRuntime;

use super::*;
use crate::commands::device_connection::{
    open_for_a_new_light, run_serial_health_check, serial_watch_tick, Listening,
    SerialConnectionStatus, SerialPortAccess, SerialPortIo, SerialWatch, SettledPort,
};
use crate::commands::device_handshake::SerialRoundTrip;
use crate::commands::led_output::{LedOutputBridge, LedOutputError};
use crate::commands::lighting_mode::outputs::{
    apply_outputs_with, output_connected, restart_hue_with, ApplyOutputsRequest,
    ApplyOutputsResult, LightingOrigin,
};
use crate::commands::lighting_mode::snapshot::{
    LightingRuntimeSnapshot,
    OutputTarget::{Hue, Usb},
    UsbHeldOutReason,
};
use crate::commands::lighting_mode::{
    calibration_for_tests, LightingModeConfig, LightingModeKind, Rig, RigSetup,
};
use crate::commands::local_outputs::{disconnect_serial_with, UsbOutputPlan};
use crate::commands::wled_discovery::let_go_of_wled;
use crate::test_wait::{wait_until, FAR_OFF};

const FIRST: &str = "COM3";
const SECOND: &str = "COM4";
const THIRD: &str = "COM5";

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

    fn hold_port(&self, port: &str) {
        locked(&self.held).insert(port.to_string());
    }

    fn let_port_open(&self, port: &str) {
        locked(&self.held).remove(port);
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

/// The same strip, switched off.
fn off(mut strip: Value) -> Value {
    strip["enabled"] = json!(false);
    strip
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

/// One that was opened all the same took the mode when the strip that is on was slow or unplugged, and
/// its page offered nothing that turns it on.
#[test]
fn launch_leaves_a_strip_that_is_off_alone() {
    let ports = Ports::with(&[FIRST, SECOND]);
    let rig = launching(
        &ports,
        json!({ "ledStrips": [strip("strip-1", FIRST), off(strip("strip-2", SECOND))] }),
    );
    tick(&rig, &mut SerialWatch::default());
    wait_until("the strip is back", || connected(&rig) == [FIRST]);
    rig.wait_for_rest();
    assert_eq!(ports.opened(), [FIRST]);
}

#[test]
fn the_lights_wait_for_the_only_strip_that_is_on() {
    let ports = Ports::with(&[SECOND]);
    let rig = launching(
        &ports,
        json!({ "ledStrips": [strip("strip-1", FIRST), off(strip("strip-2", SECOND))] }),
    );
    let mut watch = SerialWatch::default();
    boot(&rig);
    tick(&rig, &mut watch);
    rig.wait_for_rest();
    assert!(ports.opened().is_empty(), "a strip that is off was opened");
    assert_eq!(shown(&rig).selected_targets, vec![Usb]);

    ports.plug(FIRST);
    tick(&rig, &mut watch);
    wait_until("the mode never came back on the strip that is on", || {
        shown(&rig).active_targets == vec![Usb] && rig.state().drives_serial(FIRST)
    });
    assert_eq!(ports.opened(), [FIRST]);
}

/// It used to bring back every one of them.
#[test]
fn launch_brings_no_strip_back_when_all_are_off() {
    let ports = Ports::with(&[FIRST, SECOND]);
    let rig = launching(
        &ports,
        json!({ "ledStrips": [off(strip("strip-1", FIRST)), off(strip("strip-2", SECOND)), off(wled_strip())] }),
    );
    assert!(saved_wled(&rig.handle()).is_none());
    tick(&rig, &mut SerialWatch::default());
    rig.wait_for_rest();
    assert!(ports.opened().is_empty() && connected(&rig).is_empty());
}

fn three_strips() -> (Arc<Ports>, Value) {
    let ports = Ports::with(&[FIRST, SECOND, THIRD]);
    let strips = [
        strip("strip-1", FIRST),
        strip("strip-2", SECOND),
        strip("strip-3", THIRD),
    ];
    (ports, json!({ "ledStrips": strips }))
}

/// The ports the mode writes, its own strip's first.
fn written(rig: &Rig) -> Vec<String> {
    let run = rig.app.state::<LocalOutputRegistry>().facts().run;
    let port = |output: UsbOutputPlan| match output {
        UsbOutputPlan::Serial(port) => Some(port),
        UsbOutputPlan::Wled(_) => None,
    };
    run.writes.into_iter().filter_map(port).collect()
}

/// Each that joined by itself had the capture and the worker started once more.
#[test]
fn a_launch_with_several_strips_starts_its_mode_once_on_all_of_them() {
    let (ports, saved) = three_strips();
    let rig = launching_with(&ports, saved, LocalReconnect::gathering_all());
    ports.hold_port(FIRST);
    ports.hold_port(THIRD);
    boot(&rig);
    tick(&rig, &mut SerialWatch::default());
    wait_until("the second is there", || connected(&rig) == [SECOND]);
    ports.let_port_open(THIRD);
    wait_until("the third is there", || connected(&rig).len() == 2);
    assert_eq!(shown(&rig).mode.kind, LightingModeKind::Off);

    // The one the mode is for comes last, and carries it all the same.
    ports.let_port_open(FIRST);
    wait_until("the mode never ran on all of them", || {
        written(&rig) == [FIRST, SECOND, THIRD]
    });
    wait_until("something goes on", || !rig.state().has_work_under_way());
    assert_eq!(rig.capture.asked().len(), 1);
}

#[test]
fn a_launch_restore_that_finds_one_of_several_strips_waits_for_the_others() {
    let (ports, saved) = three_strips();
    let rig = launching_with(&ports, saved, LocalReconnect::gathering_all());
    ports.hold_port(FIRST);
    tick(&rig, &mut SerialWatch::default());
    wait_until("two are there", || connected(&rig).len() == 2);
    let handle = rig.handle();
    let restore = std::thread::spawn(move || {
        let request = ApplyOutputsRequest {
            mode: None,
            targets: None,
            lights: None,
            origin: LightingOrigin::Boot,
            scene: None,
        };
        block_on(apply_outputs_with(&handle, request)).expect("the request resolves")
    });
    wait_until("the restore never came", || {
        shown(&rig).selected_targets == vec![Usb]
    });
    ports.let_port_open(FIRST);
    restore.join().unwrap();
    wait_until("something goes on", || !rig.state().has_work_under_way());
    assert_eq!(written(&rig)[0], FIRST);
    assert_eq!(written(&rig).len(), 3);
    assert_eq!(rig.capture.asked().len(), 1);
}

#[test]
fn a_strip_that_hangs_at_the_launch_holds_the_others_back_for_a_moment_alone() {
    let (ports, saved) = three_strips();
    let rig = launching(&ports, saved);
    ports.hold_port(THIRD);
    boot(&rig);
    tick(&rig, &mut SerialWatch::default());
    wait_until("the mode waits for the one that hangs", || {
        written(&rig) == [FIRST, SECOND]
    });
    ports.let_port_open(THIRD);
    wait_until("it never joined", || written(&rig).len() == 3);
}

/// One that is refused has answered too.
#[test]
fn a_strip_that_is_refused_at_the_launch_keeps_nobody_waiting() {
    let (ports, saved) = three_strips();
    let rig = launching_with(&ports, saved, LocalReconnect::gathering_all());
    ports.refuse(serialport::ErrorKind::NoDevice, "busy");
    boot(&rig);
    tick(&rig, &mut SerialWatch::default());
    wait_until("the mode never ran on the two", || written(&rig).len() == 2);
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

/// The launch is the first listing that worked.
#[test]
fn a_listing_that_failed_first_only_puts_the_launch_off() {
    let ports = Ports::with(&[FIRST]);
    ports.listing_fails.store(true, Ordering::SeqCst);
    let rig = launching(&ports, json!({}));
    let mut watch = SerialWatch::default();
    boot(&rig);
    tick(&rig, &mut watch);
    rig.wait_for_rest();
    assert!(ports.opened().is_empty());

    ports.listing_fails.store(false, Ordering::SeqCst);
    // Taken for a replug it would wait first, and for longer than the test does.
    wait_before_each_try(&rig, [FAR_OFF; 2]);
    tick(&rig, &mut watch);
    wait_until("the launch opened the port", || !ports.opened().is_empty());
    wait_until("the mode never came back on the strip", || {
        shown(&rig).active_targets == vec![Usb]
    });
}

/// The window reloads while the strip is out: its restore waits for the strip as the launch's did.
#[test]
fn a_reload_while_the_strip_is_unplugged_waits_for_it_again() {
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
        shown(&rig).active_targets == vec![Hue]
    });

    boot(&rig);
    assert_eq!(shown(&rig).active_targets, vec![Hue]);

    ports.plug(FIRST);
    tick(&rig, &mut watch);
    wait_until("the strip is lit again", || {
        shown(&rig).active_targets == vec![Usb, Hue]
    });
}

/// Not there is not refused: the strip may be a slow enumeration, or unplugged.
#[test]
fn a_saved_port_that_is_not_listed_is_not_tried_and_keeps_its_place() {
    let ports = Ports::with(&[]);
    let rig = launching(&ports, json!({}));
    let mut watch = SerialWatch::default();
    boot(&rig);

    tick(&rig, &mut watch);
    rig.wait_for_rest();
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
            rig.wait_for_rest();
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
    // Not "unplugged", which the page takes for a strip that comes back by itself.
    assert_eq!(
        registry(&rig)["outputs"][0]["status"]["code"],
        json!("CONNECT_IO_ERROR")
    );

    // Fixed, and connected by the user: the output comes back by itself, still saved as it was.
    let user = block_on(as_a_light_is_added(rig.handle(), FIRST));
    assert!(user.connected);
    assert_eq!(shown(&rig).selected_targets, vec![Usb]);
    assert_eq!(shown(&rig).usb_held_out_reason, None);
}

/// "Busy" asks the user to pull the cable. Once it is out, that is what the strip has to say, and the
/// session keeps what the refusal made of it.
#[test]
fn a_refused_strip_whose_cable_is_pulled_reads_unplugged() {
    let ports = Ports::with(&[FIRST]);
    ports.refuse(serialport::ErrorKind::NoDevice, "busy");
    let rig = launching(&ports, json!({}));
    let mut watch = SerialWatch::default();
    boot(&rig);
    tick(&rig, &mut watch);
    wait_until("the launch runs on Hue", || {
        shown(&rig).active_targets == vec![Hue]
    });
    let code = || registry(&rig)["outputs"][0]["status"]["code"].clone();
    assert_eq!(code(), json!("CONNECT_IO_ERROR"));

    ports.unplug(FIRST);
    tick(&rig, &mut watch);
    assert_eq!(
        code(),
        json!("CONNECT_IO_ERROR"),
        "one listing is no unplug"
    );
    tick(&rig, &mut watch);

    assert_eq!(code(), json!("PORT_NOT_FOUND"));
    rig.wait_for_rest();
    assert_eq!(
        shown(&rig).usb_held_out_reason,
        Some(UsbHeldOutReason::PortRefused)
    );
    assert_eq!(shown(&rig).active_targets, vec![Hue]);

    ports.plug(FIRST);
    tick(&rig, &mut watch);
    wait_until("the strip is back", || connected(&rig) == [FIRST]);
}

#[test]
fn a_refused_port_says_nothing_when_usb_is_off() {
    let ports = Ports::with(&[]);
    ports.plug_unsupported(FIRST);
    let rig = launching(&ports, json!({ "lastOutputTargets": ["hue"] }));
    boot(&rig);

    tick(&rig, &mut SerialWatch::default());
    rig.wait_for_rest();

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
    let reconnect = rig.app.state::<LocalReconnect>();
    wait_until("the first one was refused", || {
        locked(&reconnect.launch).refused
    });
    assert!(!locked(&reconnect.launch).decided, "decided too soon");
    assert_eq!(shown(&rig).selected_targets, vec![Usb]);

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
    let mut watch = SerialWatch::default();
    boot(&rig);

    tick(&rig, &mut watch);
    wait_until("the attempt answered", || {
        locked(&rig.app.state::<LocalReconnect>().launch).decided
    });
    tick(&rig, &mut watch);
    rig.wait_for_rest();

    assert_eq!(ports.opened().len(), 1);
    assert_eq!(shown(&rig).selected_targets, vec![Usb]);
    assert_eq!(shown(&rig).usb_held_out_reason, None);
}

/// It used to switch USB back on and save that, and then to open the port for a strip that stays dark.
#[test]
fn a_launch_with_usb_off_leaves_the_strip_alone_and_tells_of_it() {
    let ports = Ports::with(&[FIRST]);
    let rig = launching(&ports, json!({ "lastOutputTargets": ["hue"] }));
    boot(&rig);

    tick(&rig, &mut SerialWatch::default());
    rig.wait_for_rest();
    assert!(ports.opened().is_empty(), "another app may have the port");

    assert_eq!(shown(&rig).active_targets, vec![Hue]);
    assert_eq!(shown(&rig).selected_targets, vec![Hue]);
    assert_eq!(
        shown(&rig).usb_held_out_reason,
        Some(UsbHeldOutReason::Deselected)
    );
    assert!(rig.written_keys().is_empty());
}

/// Rust can have the strip before the window asks for the launch restore.
#[test]
fn a_strip_that_came_first_is_told_of_by_the_launch_restore() {
    let ports = Ports::with(&[FIRST]);
    let rig = launching(&ports, json!({ "lastOutputTargets": ["hue"] }));
    tick(&rig, &mut SerialWatch::default());
    rig.wait_for_rest();
    assert_eq!(
        shown(&rig).usb_held_out_reason,
        None,
        "nothing is chosen yet"
    );

    boot(&rig);

    assert_eq!(
        shown(&rig).usb_held_out_reason,
        Some(UsbHeldOutReason::Deselected)
    );
}

#[test]
fn a_dark_strip_is_told_of_until_usb_is_chosen_or_it_goes() {
    let ports = Ports::with(&[FIRST]);
    let rig = launching(&ports, json!({ "lastOutputTargets": ["hue"] }));
    let mut watch = SerialWatch::default();
    boot(&rig);
    tick(&rig, &mut watch);
    let told = || shown(&rig).usb_held_out_reason;
    let dark = Some(UsbHeldOutReason::Deselected);
    wait_until("the launch tells of the strip", || told() == dark);

    // A mode picked for Hue is no answer to it.
    ask(
        &rig,
        Some(LightingModeKind::Off),
        None,
        LightingOrigin::User,
    );
    assert_eq!(told(), dark);

    // Unplugged, and back: a replug tells again.
    ports.unplug(FIRST);
    tick(&rig, &mut watch);
    tick(&rig, &mut watch);
    wait_until("the unplug takes it back", || told().is_none());
    ports.plug(FIRST);
    tick(&rig, &mut watch);
    wait_until("the replug tells of it", || told() == dark);

    ask(&rig, None, Some(&["usb", "hue"]), LightingOrigin::User);
    assert_eq!(told(), None);
    // Turned off by the user with the strip there: they know.
    ask(&rig, None, Some(&["hue"]), LightingOrigin::User);
    assert_eq!(told(), None);
}

/// A port opened for the user, and the lighting told of it once it is there.
async fn as_a_light_is_added(
    app: tauri::AppHandle<tauri::test::MockRuntime>,
    port: &str,
) -> SerialConnectionStatus {
    let answer = open_for_a_new_light(&app, port, None).await;
    if answer.connected {
        let output = UsbOutputPlan::Serial(port.to_string());
        output_connected(&app, &output, ConnectedBy::User);
    }
    answer
}

#[test]
fn a_strip_the_user_connected_or_let_go_of_is_not_told_of() {
    let ports = Ports::with(&[FIRST]);
    let rig = launching(&ports, json!({ "lastOutputTargets": ["hue"] }));
    boot(&rig);
    let user = block_on(as_a_light_is_added(rig.handle(), FIRST));
    assert!(user.connected);
    assert_eq!(shown(&rig).usb_held_out_reason, None);
    assert_eq!(
        block_on(disconnect_serial_with(&rig.handle(), FIRST)),
        Ok(())
    );
    assert_eq!(shown(&rig).usb_held_out_reason, None);

    tick(&rig, &mut SerialWatch::default());
    wait_until("the launch tells of the strip", || {
        shown(&rig).usb_held_out_reason == Some(UsbHeldOutReason::Deselected)
    });
    ask(&rig, None, Some(&["usb", "hue"]), LightingOrigin::User);
    ask(&rig, None, Some(&["hue"]), LightingOrigin::User);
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

/// Plugged in while it is off: it stays closed, and no longer reads as a strip whose cable is out,
/// which its page takes for one that comes back by itself.
#[test]
fn a_strip_that_is_off_is_not_opened_when_it_is_plugged_in() {
    let ports = Ports::with(&[FIRST, SECOND]);
    let rig = launching(
        &ports,
        json!({ "ledStrips": [strip("strip-1", FIRST), strip("strip-2", SECOND)] }),
    );
    let mut watch = SerialWatch::default();
    tick(&rig, &mut watch);
    wait_until("both strips are back", || connected(&rig).len() == 2);
    // A port is recorded before the launch's last look at whether its strip is on.
    rig.wait_for_rest();
    let code = || registry(&rig)["outputs"][1]["status"]["code"].clone();

    rig.seed(json!({ "ledStrips": [strip("strip-1", FIRST), off(strip("strip-2", SECOND))] }));
    ports.unplug(SECOND);
    tick(&rig, &mut watch);
    tick(&rig, &mut watch);
    assert_eq!(code(), json!("PORT_NOT_FOUND"));
    ports.plug(SECOND);
    tick(&rig, &mut watch);
    rig.wait_for_rest();

    assert_eq!(connected(&rig), [FIRST]);
    assert_eq!(ports.opened().len(), 2, "opened again");
    assert_eq!(code(), json!("DISCONNECTED"));
}

/// The launch looks once more whether a strip is on when all of them have answered.
#[test]
fn a_strip_switched_off_while_the_launch_waits_for_the_others_is_let_go_of() {
    let ports = Ports::with(&[FIRST, SECOND]);
    let saved = json!({ "ledStrips": [strip("strip-1", FIRST), strip("strip-2", SECOND)] });
    let rig = launching_with(&ports, saved, LocalReconnect::gathering_all());
    ports.hold_port(FIRST);
    let mut watch = SerialWatch::default();
    tick(&rig, &mut watch);
    wait_until("the second is there", || connected(&rig) == [SECOND]);

    rig.seed(json!({ "ledStrips": [strip("strip-1", FIRST), off(strip("strip-2", SECOND))] }));
    ports.let_port_open(FIRST);
    rig.wait_for_rest();
    assert_eq!(connected(&rig), [FIRST]);

    // Off stays off with the cable out, and once it is back.
    let code = || registry(&rig)["outputs"][1]["status"]["code"].clone();
    ports.unplug(SECOND);
    tick(&rig, &mut watch);
    tick(&rig, &mut watch);
    assert_eq!(code(), json!("DISCONNECTED"));
    ports.plug(SECOND);
    tick(&rig, &mut watch);
    rig.wait_for_rest();
    assert_eq!(connected(&rig), [FIRST]);
    assert_eq!(ports.opened().len(), 2, "opened again");
    assert_eq!(code(), json!("DISCONNECTED"));
}

/// Another one was connected in its place.
fn switch_first_off(rig: &Rig) {
    rig.seed(json!({ "ledStrips": [off(strip("strip-1", FIRST)), wled_strip()] }));
}

#[test]
fn a_strip_switched_off_before_its_port_is_opened_stays_closed() {
    let ports = Ports::with(&[FIRST]);
    let rig = launching_at_pace(&ports, json!({}));
    let handle = rig.handle();
    paused(async {
        let switched = async {
            tokio::time::sleep(REPLUG_DELAY / 2).await;
            switch_first_off(&rig);
        };
        tokio::join!(bring_back(&handle, FIRST), switched);
    });
    assert!(ports.opened().is_empty());
}

#[test]
fn a_strip_switched_off_while_its_port_opens_stays_out() {
    let ports = Ports::with(&[FIRST]);
    ports.hold.store(true, Ordering::SeqCst);
    let rig = launching(&ports, json!({}));
    tick(&rig, &mut SerialWatch::default());
    wait_until("the launch is opening the port", || {
        !ports.opened().is_empty()
    });
    switch_first_off(&rig);
    ports.hold.store(false, Ordering::SeqCst);
    wait_until("the attempt answered", || {
        locked(&rig.app.state::<LocalReconnect>().launch).decided
    });
    rig.wait_for_rest();
    assert!(connected(&rig).is_empty());
}

#[test]
fn a_port_no_strip_names_is_left_alone() {
    let ports = Ports::with(&[]);
    let rig = launching(&ports, json!({}));
    let mut watch = SerialWatch::default();
    tick(&rig, &mut watch);
    ports.plug("COM9");
    tick(&rig, &mut watch);
    rig.wait_for_rest();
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
        let rig = launching_at_pace(&ports, json!({}));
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
    let rig = launching_at_pace(&ports, json!({}));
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

#[test]
fn a_port_the_user_connected_meanwhile_is_not_opened_again() {
    let ports = Ports::with(&[FIRST]);
    let rig = launching_at_pace(&ports, json!({}));
    let handle = rig.handle();

    paused(async {
        let press = async {
            tokio::time::sleep(REPLUG_DELAY / 2).await;
            as_a_light_is_added(rig.handle(), FIRST).await
        };
        let (_, user) = tokio::join!(bring_back(&handle, FIRST), press);
        assert!(user.connected);
    });

    assert_eq!(ports.opened(), [FIRST]);
}

/// In and out again while the first return still waits: the older wait gives way.
#[test]
fn a_second_return_takes_over_from_the_first() {
    let ports = Ports::with(&[FIRST]);
    ports.refuse(serialport::ErrorKind::Io(std::io::ErrorKind::Other), "io");
    ports.refuse(serialport::ErrorKind::Io(std::io::ErrorKind::Other), "io");
    let rig = launching_at_pace(&ports, json!({}));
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
    let rig = launching_at_pace(&ports, json!({}));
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
    let mut user = Box::pin(as_a_light_is_added(handle, FIRST));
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

    assert!(status.connected);
    assert_eq!(ports.opened(), [FIRST]);
}

/// Forgotten, or moved to a WLED device, while its port was being opened.
#[test]
fn a_strip_that_goes_while_its_port_opens_is_not_connected() {
    for refused in [false, true] {
        let ports = Ports::with(&[FIRST]);
        ports.hold.store(true, Ordering::SeqCst);
        if refused {
            ports.refuse(serialport::ErrorKind::NoDevice, "busy");
        }
        let rig = launching(&ports, no_hue());
        boot(&rig);
        tick(&rig, &mut SerialWatch::default());
        wait_until("the launch is opening the port", || {
            !ports.opened().is_empty()
        });

        rig.seed(json!({ "ledStrips": [] }));
        ports.hold.store(false, Ordering::SeqCst);
        wait_until("the attempt answered", || {
            locked(&rig.app.state::<LocalReconnect>().launch).decided
        });
        rig.wait_for_rest();

        assert_eq!(registry(&rig)["outputs"], json!([]), "refused={refused}");
        assert_eq!(shown(&rig).active_targets, vec![]);
        assert_eq!(shown(&rig).usb_held_out_reason, None);
    }
}

/// Added again during that open: the press gets a connect of its own, not the dropped one's answer.
#[test]
fn a_users_connect_that_meets_a_dropped_attempt_still_connects() {
    let ports = Ports::with(&[FIRST]);
    ports.hold.store(true, Ordering::SeqCst);
    let rig = launching(&ports, json!({}));
    tick(&rig, &mut SerialWatch::default());
    wait_until("the launch is opening the port", || {
        !ports.opened().is_empty()
    });
    rig.seed(json!({ "ledStrips": [] }));

    let mut user = Box::pin(as_a_light_is_added(rig.handle(), FIRST));
    let status = block_on(async {
        std::future::poll_fn(|context| {
            assert!(user.as_mut().poll(context).is_pending());
            std::task::Poll::Ready(())
        })
        .await;
        ports.hold.store(false, Ordering::SeqCst);
        user.await
    });

    assert!(status.connected);
    assert_eq!(connected(&rig), [FIRST]);
}

fn solid() -> LightingModeConfig {
    serde_json::from_value(json!({
        "kind": "solid",
        "solid": { "r": 200, "g": 20, "b": 30, "brightness": 1.0 }
    }))
    .expect("a solid mode")
}

/// The strip connected and lit by a Solid colour, on `targets`.
fn lit_solid(ports: &Arc<Ports>, targets: &[&str]) -> (Rig, SerialWatch) {
    let rig = launching(ports, json!({}));
    let mut watch = SerialWatch::default();
    tick(&rig, &mut watch);
    wait_until("the strip is back", || connected(&rig) == [FIRST]);
    let request = ApplyOutputsRequest {
        mode: Some(solid()),
        targets: Some(targets.iter().map(|name| name.to_string()).collect()),
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    };
    block_on(apply_outputs_with(&rig.handle(), request)).expect("the request resolves");
    assert_eq!(shown(&rig).mode.kind, LightingModeKind::Solid);
    (rig, watch)
}

/// Out for one poll, and the cached session dies with the cable: the next `failures` writes fail.
fn bounce(rig: &Rig, ports: &Ports, watch: &mut SerialWatch, failures: usize) {
    ports.unplug(FIRST);
    tick(rig, watch);
    rig.fail_usb_writes(failures);
    ports.plug(FIRST);
    tick(rig, watch);
}

/// Out and back between two polls: too short for an unplug, long enough for the controller to start
/// again without a frame. Solid writes one and then nothing.
#[test]
fn a_strip_back_after_one_missed_poll_gets_its_solid_colour_again() {
    let ports = Ports::with(&[FIRST]);
    let (rig, mut watch) = lit_solid(&ports, &["usb"]);
    let sent = || rig.log.packets().len();
    let colour = rig.log.packets().last().expect("a frame").1.clone();
    let before = sent();

    bounce(&rig, &ports, &mut watch, 1);

    wait_until("the colour is sent again", || sent() > before);
    assert_eq!(rig.log.packets().last().expect("a frame").1, colour);
    assert_eq!(shown(&rig).mode.kind, LightingModeKind::Solid);
    assert_eq!(connected(&rig), [FIRST]);
    // And once more, for a port that refused the first. A port that stays is then left alone.
    wait_until("the second try", || sent() == before + 2);
    tick(&rig, &mut watch);
    rig.wait_for_rest();
    assert_eq!(sent(), before + 2);
}

/// The write on the dead session fails, and so does the reopen: a CH340 just listed can refuse its
/// first open. That is the strip's trouble alone.
#[test]
fn a_bounced_strip_that_refuses_its_colour_takes_no_other_light_with_it() {
    for targets in [&["usb", "hue"][..], &["usb"]] {
        let ports = Ports::with(&[FIRST]);
        let (rig, mut watch) = lit_solid(&ports, targets);
        let lit = shown(&rig).active_targets;
        let before = rig.log.packets().len();

        bounce(&rig, &ports, &mut watch, 2);

        wait_until("the colour is tried again", || {
            rig.log.packets().len() > before
        });
        assert_eq!(shown(&rig).mode.kind, LightingModeKind::Solid);
        assert_eq!(shown(&rig).active_targets, lit);
        assert_eq!(rig.hue.streaming(), targets.contains(&"hue"));
        assert_eq!(rig.hue.stop_lights(), []);
    }
}

/// A loose cable: back for one poll, and then out for good.
#[test]
fn a_strip_that_bounces_and_then_goes_is_told_of_as_unplugged() {
    let ports = Ports::with(&[FIRST]);
    let (rig, mut watch) = lit_solid(&ports, &["usb"]);

    bounce(&rig, &ports, &mut watch, usize::MAX);
    wait_until("the colour was refused", || {
        rig.log.seq_of("usb:write-failed").is_some()
    });
    rig.wait_for_rest();
    ports.unplug(FIRST);
    tick(&rig, &mut watch);
    tick(&rig, &mut watch);

    wait_until("the unplug is said", || {
        shown(&rig).usb_held_out_reason == Some(UsbHeldOutReason::UnpluggedLightsOff)
    });
    assert_eq!(shown(&rig).mode.kind, LightingModeKind::Off);
}

/// Start again on the Hue page, with a bridge that takes its time: the turn at the lights is held, and
/// the strip is not what it is about, so nothing in it writes the strip.
fn hue_holds_the_lights(rig: &Rig) -> Arc<tokio::sync::Semaphore> {
    let gate = rig.hue.hold_starts();
    let asked = rig.hue.starts_entered();
    let handle = rig.handle();
    tauri::async_runtime::spawn(async move { restart_hue_with(&handle).await });
    wait_until("the restart reached the bridge", || {
        rig.hue.starts_entered() > asked
    });
    gate
}

/// The unplug waited behind the bridge and found the strip back: the same mode on the same outputs, so
/// it wrote nothing, and the controller had started again dark.
#[test]
fn a_solid_strip_unplugged_and_back_while_hue_holds_the_lights_is_lit_again() {
    let ports = Ports::with(&[FIRST]);
    let (rig, mut watch) = lit_solid(&ports, &["usb", "hue"]);
    let sent = || rig.log.packets().len();
    let colour = rig.log.packets().last().expect("a frame").1.clone();
    let before = sent();
    let gate = hue_holds_the_lights(&rig);

    ports.unplug(FIRST);
    tick(&rig, &mut watch);
    tick(&rig, &mut watch);
    wait_until("the unplug is recorded", || {
        !rig.state().outputs.intent().targets.contains(&Usb)
    });
    ports.plug(FIRST);
    tick(&rig, &mut watch);
    wait_until("the strip is selected again", || {
        connected(&rig) == [FIRST] && rig.state().outputs.intent().targets.contains(&Usb)
    });
    gate.add_permits(8);

    wait_until("the colour is sent again", || sent() > before);
    assert_eq!(rig.log.packets().last().expect("a frame").1, colour);
    assert_eq!(shown(&rig).mode.kind, LightingModeKind::Solid);
    assert_eq!(shown(&rig).active_targets, vec![Usb, Hue]);
}

/// Both tries fell inside the bridge's turn, and a restart leaves the strip as it is.
#[test]
fn a_strip_that_bounces_while_hue_holds_the_lights_gets_its_solid_colour_after() {
    let ports = Ports::with(&[FIRST]);
    let (rig, _watch) = lit_solid(&ports, &["usb", "hue"]);
    let sent = || rig.log.packets().len();
    let colour = rig.log.packets().last().expect("a frame").1.clone();
    let before = sent();
    let gate = hue_holds_the_lights(&rig);

    paused(send_solid_again(&rig.handle(), FIRST));
    assert_eq!(sent(), before);
    gate.add_permits(8);

    wait_until("the colour is sent again", || sent() > before);
    assert_eq!(rig.log.packets().last().expect("a frame").1, colour);
}

/// A check holds the port for some seconds, and the lights can be switched on meanwhile.
#[test]
fn a_mode_started_during_a_health_check_takes_the_strip_when_the_check_ends() {
    let ports = Ports::with(&[FIRST]);
    let rig = launching(&ports, json!({}));
    tick(&rig, &mut SerialWatch::default());
    wait_until("the strip is back", || connected(&rig) == [FIRST]);
    // One holder at a time, as the OS has it.
    let held = Arc::clone(&ports);
    rig.state()
        .replace_output_bridge_for_tests(LedOutputBridge::with_serial_writer_for_tests(
            move |_| {
                if held.hold.load(Ordering::SeqCst) {
                    return Err(LedOutputError {
                        code: "LED_OUTPUT_PORT_OPEN_FAILED",
                        details: Some("Access is denied.".to_string()),
                    });
                }
                Ok(Box::new(std::io::sink()))
            },
        ));

    ports.hold.store(true, Ordering::SeqCst);
    let check = tauri::async_runtime::spawn(run_serial_health_check(
        rig.handle(),
        FIRST.to_string(),
        None,
    ));
    wait_until("the check has the port", || ports.opened().len() == 2);
    ask(
        &rig,
        Some(LightingModeKind::Solid),
        Some(&["usb", "hue"]),
        LightingOrigin::User,
    );
    assert_eq!(shown(&rig).active_targets, vec![Hue]);

    ports.hold.store(false, Ordering::SeqCst);
    block_on(check).expect("the check answers");

    wait_until("the strip joins the mode", || {
        shown(&rig).active_targets == vec![Usb, Hue]
    });
    assert_eq!(shown(&rig).selected_targets, vec![Usb, Hue]);
    assert!(rig.hue.streaming());
}

/// Nothing to hand over, so nothing is touched: neither a mode that runs without the strip by the
/// user's choice, nor lights that are off.
#[test]
fn a_health_check_changes_nothing_for_a_strip_the_mode_was_not_asked_to_light() {
    let ports = Ports::with(&[FIRST]);
    let rig = launching(&ports, json!({ "lastOutputTargets": ["hue"] }));
    let user = block_on(as_a_light_is_added(rig.handle(), FIRST));
    assert!(user.connected);
    // The connect ends in two turns that ask whether the strip joins; each publishes once.
    wait_until("the connect's own turns are over", || {
        shown(&rig).revision == 2
    });
    let check = || {
        let before = shown(&rig).revision;
        block_on(run_serial_health_check(
            rig.handle(),
            FIRST.to_string(),
            None,
        ));
        rig.wait_for_rest();
        assert_eq!(shown(&rig).revision, before);
    };

    check();
    ask(
        &rig,
        Some(LightingModeKind::Solid),
        None,
        LightingOrigin::User,
    );
    assert_eq!(shown(&rig).active_targets, vec![Hue]);
    check();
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

// ---------------------------------------------------------------------------
// The saved WLED device
// ---------------------------------------------------------------------------

/// An address reserved for documentation (RFC 5737): no device has it.
const WLED: &str = "192.0.2.10";

fn wled_strip() -> Value {
    json!({
        "id": "strip-w", "enabled": true, "hardware": {}, "layout": calibration_for_tests(),
        "transport": {
            "kind": "wled",
            "sink": { "ip": WLED, "port": 21324, "ledCount": 60, "protocol": "drgb" }
        }
    })
}

fn device(led_count: u16) -> WledDeviceInfo {
    WledDeviceInfo {
        ip: WLED.to_string(),
        mac: None,
        led_count,
        name: None,
    }
}

fn silent() -> CommandStatus {
    CommandStatus::new("WLED_DISCOVERY_UNREACHABLE", "no answer", None)
}

/// A device that answers from its `answers_at`th ask on, and how often it was asked.
#[derive(Clone)]
struct Device {
    asked: Arc<AtomicUsize>,
    answers_at: usize,
    led_count: u16,
}

impl Device {
    fn answering_at(answers_at: usize) -> Self {
        Self {
            asked: Arc::default(),
            answers_at,
            led_count: 60,
        }
    }

    fn ask(
        &self,
    ) -> impl Fn(&str) -> Result<WledDeviceInfo, CommandStatus> + Clone + Send + 'static {
        let this = self.clone();
        move |ip: &str| {
            assert_eq!(ip, WLED);
            let asked = this.asked.fetch_add(1, Ordering::SeqCst) + 1;
            if asked >= this.answers_at {
                Ok(device(this.led_count))
            } else {
                Err(silent())
            }
        }
    }

    fn asked(&self) -> usize {
        self.asked.load(Ordering::SeqCst)
    }
}

fn wled_launch(rig: &Rig, device: &Device) -> Duration {
    let handle = rig.handle();
    let saved = saved_wled(&handle).expect("a WLED device is saved");
    handle.state::<LocalReconnect>().started();
    paused(async {
        let started = tokio::time::Instant::now();
        bring_wled_back(&handle, saved, device.ask()).await;
        started.elapsed()
    })
}

fn registry(rig: &Rig) -> Value {
    serde_json::to_value(rig.app.state::<LocalOutputRegistry>().snapshot()).unwrap()
}

#[test]
fn a_saved_wled_device_is_bound_again_and_the_launch_resumes_on_it() {
    let rig = launching(&Ports::with(&[]), json!({ "ledStrips": [wled_strip()] }));
    boot(&rig);
    let device = Device::answering_at(1);

    wled_launch(&rig, &device);

    let bound = rig
        .app
        .state::<LocalOutputRegistry>()
        .wled_config()
        .unwrap();
    assert_eq!((bound.port, bound.led_count), (21324, 60));
    assert_eq!(
        bound.protocol,
        crate::commands::wled_sink::WledProtocol::Drgb
    );
    assert_eq!(registry(&rig)["wledRestore"], Value::Null);
    wait_until("the mode never came back on the device", || {
        shown(&rig).active_targets == vec![Usb]
    });
    assert!(rig.written_keys().is_empty());
}

/// Bound all the same, it took the mode while the strip was still settling. Of two devices the first
/// was bound whichever was on, which undid the user's choice at every start.
#[test]
fn the_launch_asks_for_the_wled_device_that_is_on() {
    let other = || {
        let mut other = wled_strip();
        other["id"] = json!("strip-x");
        other["transport"]["sink"]["ip"] = json!("192.0.2.77");
        other
    };
    for (strips, asked) in [
        (json!([strip("strip-1", FIRST), off(wled_strip())]), None),
        (json!([off(other()), wled_strip()]), Some(WLED)),
        (json!([wled_strip(), other()]), Some(WLED)),
    ] {
        let rig = launching(&Ports::with(&[]), json!({ "ledStrips": strips }));
        let saved = saved_wled(&rig.handle());
        assert_eq!(saved.map(|saved| saved.ip).as_deref(), asked);
    }
}

/// The user connected a strip in its place while it was still being asked.
#[test]
fn a_wled_device_switched_off_while_it_is_asked_is_not_bound() {
    let left = json!({ "ledStrips": [strip("strip-1", FIRST), off(wled_strip())] });
    let rig = launching(&Ports::with(&[]), json!({ "ledStrips": [wled_strip()] }));
    let handle = rig.handle();
    let saved = saved_wled(&handle).unwrap();
    let device = Device::answering_at(3);
    let ask = device.ask();
    let switching = handle.clone();

    paused(bring_wled_back(&handle, saved, move |ip: &str| {
        let store = switching.state::<shell_state::ShellStateStore>();
        let left = left.as_object().cloned().unwrap();
        store.patch(left, Vec::new(), None, |_, _| {}).unwrap();
        ask(ip)
    }));

    assert_eq!(device.asked(), 1, "asked on for a device that is off");
    let after = registry(&rig);
    assert_eq!(after["outputs"], json!([]));
    assert_eq!(after["wledRestore"], Value::Null);
}

/// Nothing asks it, so nobody can say that it is there.
#[test]
fn a_wled_device_is_not_asked_for_with_usb_off() {
    let rig = launching(
        &Ports::with(&[]),
        json!({ "ledStrips": [wled_strip()], "lastOutputTargets": ["hue"] }),
    );
    boot(&rig);

    assert!(saved_wled(&rig.handle()).is_none());
    assert_eq!(shown(&rig).selected_targets, vec![Hue]);
    assert_eq!(shown(&rig).usb_held_out_reason, None);
}

#[test]
fn a_wled_device_slow_to_join_the_network_is_asked_again() {
    let rig = launching(&Ports::with(&[]), json!({ "ledStrips": [wled_strip()] }));
    let device = Device::answering_at(4);

    let waited = wled_launch(&rig, &device);

    assert_eq!(device.asked(), 4);
    assert!(waited >= 3 * WLED_RESTORE_EVERY && waited < 4 * WLED_RESTORE_EVERY);
    assert_eq!(registry(&rig)["outputs"][0]["ip"], json!(WLED));
}

#[test]
fn a_wled_device_that_never_answers_is_given_up_and_said() {
    let rig = launching(&Ports::with(&[]), json!({ "ledStrips": [wled_strip()] }));
    boot(&rig);
    let device = Device::answering_at(usize::MAX);

    let waited = wled_launch(&rig, &device);

    assert!(waited >= WLED_RESTORE_WINDOW && waited < WLED_RESTORE_WINDOW + WLED_RESTORE_EVERY);
    assert_eq!(device.asked(), 7);
    let after = registry(&rig);
    assert_eq!(after["outputs"], json!([]));
    assert_eq!(after["wledRestore"]["ip"], json!(WLED));
    assert_eq!(
        after["wledRestore"]["status"]["code"],
        json!("WLED_DISCOVERY_UNREACHABLE")
    );
    // Not a refused port: the device may only be off.
    assert_eq!(shown(&rig).selected_targets, vec![Usb]);
    assert_eq!(shown(&rig).usb_held_out_reason, None);
}

/// The answer lands after the device was let go of. Its strip stays in the file.
#[test]
fn letting_go_during_the_launch_probe_wins() {
    let rig = launching(&Ports::with(&[]), json!({ "ledStrips": [wled_strip()] }));
    let handle = rig.handle();
    let saved = saved_wled(&handle).unwrap();
    let letting_go = handle.clone();

    paused(bring_wled_back(&handle, saved, move |_ip: &str| {
        let let_go = block_on(let_go_of_wled(&letting_go, WLED.parse().unwrap()));
        assert_eq!(let_go, Ok(()));
        Ok(device(60))
    }));

    let after = registry(&rig);
    assert_eq!(after["outputs"], json!([]));
    assert_eq!(after["wledRestore"], Value::Null);
    assert!(rig.written_keys().is_empty());
}

/// The check of the saved strips and the binding are two steps; a forget between them still wins.
#[test]
fn a_forgotten_restore_can_not_be_bound() {
    let registry = LocalOutputRegistry::default();
    registry.wled_restore_started(WLED).unwrap();
    assert!(registry.wled_restore_dropped(WLED).is_some());

    let config = crate::commands::wled_sink::WledSinkConfig {
        ip: WLED.parse().unwrap(),
        port: 21324,
        led_count: 60,
        protocol: crate::commands::wled_sink::WledProtocol::Drgb,
    };
    assert!(registry.wled_restored(WLED, config).is_none());
    assert!(registry.wled_config().is_none());
}

#[test]
fn a_device_no_strip_is_on_any_more_is_not_bound() {
    let rig = launching(&Ports::with(&[]), json!({ "ledStrips": [wled_strip()] }));
    let handle = rig.handle();
    let saved = saved_wled(&handle).unwrap();
    // The user moved the strip to a serial port while the device was still being asked.
    rig.seed(json!({ "ledStrips": [strip("strip-w", FIRST)] }));

    paused(bring_wled_back(
        &handle,
        saved,
        Device::answering_at(1).ask(),
    ));

    let after = registry(&rig);
    assert_eq!(after["outputs"], json!([]));
    assert_eq!(after["wledRestore"], Value::Null);
}

#[test]
fn a_device_the_user_bound_meanwhile_is_left_alone() {
    let rig = launching(&Ports::with(&[]), json!({ "ledStrips": [wled_strip()] }));
    let handle = rig.handle();
    let saved = saved_wled(&handle).unwrap();
    let other = crate::commands::wled_sink::WledSinkConfig {
        ip: "192.0.2.77".parse().unwrap(),
        port: 21324,
        led_count: 30,
        protocol: crate::commands::wled_sink::WledProtocol::Drgb,
    };
    let bound = handle.clone();

    paused(bring_wled_back(&handle, saved, move |_ip: &str| {
        bound.state::<LocalOutputRegistry>().wled_bound(other);
        Ok(device(60))
    }));

    assert_eq!(
        rig.app.state::<LocalOutputRegistry>().wled_config(),
        Some(other)
    );
}

#[test]
fn a_restored_device_heals_its_saved_led_count() {
    let rig = launching(&Ports::with(&[]), json!({ "ledStrips": [wled_strip()] }));
    let mut trimmed = Device::answering_at(1);
    trimmed.led_count = 48;

    wled_launch(&rig, &trimmed);

    let saved = saved_wled(&rig.handle()).unwrap();
    assert_eq!(saved.led_count, Some(48));
    assert_eq!((saved.ip.as_str(), saved.port), (WLED, Some(21324)));
    assert_eq!(rig.written_keys(), ["ledStrips"]);
}

#[test]
fn a_quit_stops_asking_the_saved_device() {
    let rig = launching(&Ports::with(&[]), json!({ "ledStrips": [wled_strip()] }));
    rig.state().mark_closing();
    let device = Device::answering_at(1);

    wled_launch(&rig, &device);

    assert_eq!(device.asked(), 0);
    assert_eq!(registry(&rig)["outputs"], json!([]));
}

/// The refused port alone does not decide: the other strip is a WLED device being asked.
#[test]
fn a_refused_port_waits_for_the_wled_devices_first_answer() {
    for (answers_at, stays) in [(1, true), (usize::MAX, false)] {
        let ports = Ports::with(&[]);
        ports.plug_unsupported(FIRST);
        let rig = launching(
            &ports,
            json!({ "ledStrips": [strip("strip-1", FIRST), wled_strip()] }),
        );
        let handle = rig.handle();
        let saved = saved_wled(&handle).unwrap();
        handle.state::<LocalReconnect>().started();
        boot(&rig);
        tick(&rig, &mut SerialWatch::default());
        rig.wait_for_rest();
        assert_eq!(shown(&rig).selected_targets, vec![Usb], "decided too soon");

        let device = Device::answering_at(answers_at);
        paused(bring_wled_back(&handle, saved, device.ask()));

        wait_until("the launch was decided", || {
            let refused = shown(&rig).usb_held_out_reason == Some(UsbHeldOutReason::PortRefused);
            refused != stays
        });
        let expected = if stays { vec![Usb] } else { vec![Hue] };
        wait_until("the lights follow the decision", || {
            shown(&rig).active_targets == expected
        });
    }
}
