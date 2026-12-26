//! A light is added and given another device, over the real store, the real transaction and ports that are
//! opened once at a time, as a system has them.

use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Map, Value};
use serialport::{ErrorKind, SerialPortInfo, SerialPortType, UsbPortInfo};
use tauri::async_runtime::block_on;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::Manager;

use super::super::commands::forget_light;
use super::super::list::{snapshot, LightsState};
use super::super::run_tests::{choose, says, strip};
use super::super::search::WledBrowseHandle;
use super::super::switch::LightChoice;
use super::super::tests::listed;
use super::super::wire::LightDeviceResult;
use super::{add_in, add_light, find_light_at, move_in, replace_light, start_light_search};
use crate::commands::allowed_boards::UsbBoard;
use crate::commands::device_connection::{
    connect_port, follow_lost_ports, list_serial_ports, run_serial_health_check, serial_watch_tick,
    Listening, SerialPortAccess, SerialPortIo, SerialWatch, SettledPort,
};
use crate::commands::device_handshake::{SerialRoundTrip, FRAME_MAGIC, HANDSHAKE_OPCODE_PONG};
use crate::commands::led_output::{
    FirmwareProfile, LedOutputBridge, LedOutputError, LedPacketSender,
};
use crate::commands::lighting_mode::outputs::{
    apply_outputs_with, ApplyOutputsRequest, ConnectedBy, LightingOrigin,
};
use crate::commands::lighting_mode::{calibration_for_tests, LightingModeKind, Rig, RigSetup};
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::local_reconnect::LocalReconnect;
use crate::commands::port_gate::PortHold;
use crate::commands::room_feed;
use crate::commands::shell_state::ShellStateStore;
use crate::commands::wled_discovery::WledDeviceInfo;
use crate::models::led_strips::{strips_on, StripTransport};
use crate::test_wait::{wait_until, FAR_OFF};

const A: &str = "COM3";
const B: &str = "COM4";
const C: &str = "COM5";
const SHELF: &str = "192.168.1.60";

// ---------------------------------------------------------------------------
// The machine
// ---------------------------------------------------------------------------

#[derive(Default)]
struct Plugs {
    there: BTreeSet<String>,
    /// Open in the writer of the lights, so nobody else can open it.
    held: BTreeSet<String>,
    shows: BTreeMap<String, Vec<u8>>,
    opened: Vec<String>,
    refuses: BTreeMap<String, ErrorKind>,
    /// What a board answers a PING with.
    says: BTreeMap<String, Vec<u8>>,
    /// What is there in place of a CH340.
    is: BTreeMap<String, SerialPortType>,
}

#[derive(Default)]
struct Machine {
    plugs: Mutex<Plugs>,
    /// No open gets past its settle while this is held.
    settle: Mutex<()>,
}

struct Board(Vec<u8>);

impl SerialRoundTrip for Board {
    fn write_all(&mut self, _bytes: &[u8]) -> io::Result<()> {
        Ok(())
    }

    fn read_with_timeout(&mut self, buf: &mut [u8], _timeout: Duration) -> io::Result<usize> {
        let length = buf.len().min(self.0.len());
        buf[..length].copy_from_slice(&self.0[..length]);
        self.0.drain(..length);
        Ok(length)
    }
}

impl Machine {
    fn opened(&self) -> Vec<String> {
        self.plugs.lock().unwrap().opened.clone()
    }

    fn held(&self) -> Vec<String> {
        self.plugs.lock().unwrap().held.iter().cloned().collect()
    }

    fn shows(&self, port: &str) -> Vec<u8> {
        let plugs = self.plugs.lock().unwrap();
        plugs.shows.get(port).cloned().unwrap_or_default()
    }

    /// Any light in the last frame, past the header of its brand and ahead of a LumaSync checksum.
    fn lit(&self, port: &str) -> bool {
        let shows = self.shows(port);
        let pixels = match shows.as_slice() {
            [b'A', b'd', b'a', _, _, _, pixels @ ..] => pixels,
            [_, _, _, _, _, pixels @ .., _] => pixels,
            _ => &[],
        };
        pixels.iter().any(|byte| *byte != 0)
    }
}

impl SerialPortIo for Machine {
    fn available_ports(&self) -> serialport::Result<Vec<SerialPortInfo>> {
        let plugs = self.plugs.lock().unwrap();
        let usb = UsbPortInfo {
            vid: 0x1A86,
            pid: 0x7523,
            serial_number: None,
            manufacturer: None,
            product: None,
            location: None,
        };
        let ch340 = SerialPortType::UsbPort(usb);
        let listed = |name: &String| SerialPortInfo {
            port_name: name.clone(),
            port_type: plugs.is.get(name).unwrap_or(&ch340).clone(),
        };
        Ok(plugs.there.iter().map(listed).collect())
    }

    fn open_and_settle(&self, port: &str) -> serialport::Result<SettledPort> {
        self.plugs.lock().unwrap().opened.push(port.to_string());
        drop(self.settle.lock());
        let plugs = self.plugs.lock().unwrap();
        if let Some(kind) = plugs.refuses.get(port) {
            return Err(serialport::Error::new(*kind, "refused"));
        }
        if plugs.held.contains(port) {
            let kind = ErrorKind::Io(io::ErrorKind::PermissionDenied);
            return Err(serialport::Error::new(kind, "the app holds it itself"));
        }
        let says = plugs.says.get(port).cloned().unwrap_or_default();
        Ok(Box::new(Board(says)))
    }

    /// A board that answers is waited for as long as it takes.
    fn listening(&self) -> Listening {
        let plugs = self.plugs.lock().unwrap();
        let newest = plugs.opened.last();
        if newest.is_some_and(|port| plugs.says.contains_key(port)) {
            return Listening {
                ping: FAR_OFF,
                ..Listening::TO_NOBODY
            };
        }
        Listening::TO_NOBODY
    }
}

impl LedPacketSender for Machine {
    fn send(&self, port: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        let mut plugs = self.plugs.lock().unwrap();
        if !plugs.there.contains(port) {
            return Err(LedOutputError {
                code: "LED_OUTPUT_WRITE_FAILED",
                details: None,
            });
        }
        plugs.held.insert(port.to_string());
        plugs.shows.insert(port.to_string(), packet.to_vec());
        Ok(())
    }

    fn disconnect_session(&self, port: &str) {
        self.plugs.lock().unwrap().held.remove(port);
    }
}

/// The answer of a board that runs `format`, one of the profile's.
fn pong(format: u8) -> Vec<u8> {
    let mut frame = vec![FRAME_MAGIC[0], FRAME_MAGIC[1], HANDSHAKE_OPCODE_PONG];
    frame.extend([0x04, 0x01, format]);
    frame.push(frame.iter().fold(0, |sum, byte| sum ^ byte));
    frame
}

/// The rig with `strips`, whose lights that are on and plugged in are connected.
fn room(strips: Value, plugged: &[&str]) -> (Rig, Arc<Machine>) {
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        calibrated: false,
        hue_paired: false,
        state: json!({ "ledStrips": strips, "lastOutputTargets": ["usb"] }),
    });
    let machine = Arc::new(Machine::default());
    rig.state()
        .replace_output_bridge_for_tests(LedOutputBridge::from_sender(machine.clone()));
    let io = Arc::clone(&machine) as Arc<dyn SerialPortIo>;
    rig.app.manage(SerialPortAccess::from_io(io));
    rig.app.manage(LocalReconnect::default());
    rig.app.manage(LightsState::default());
    plug(&rig, &machine, plugged);
    for port in plugged {
        block_on(connect_port(&rig.handle(), port, ConnectedBy::Itself));
    }
    rig.wait_for_rest();
    machine.plugs.lock().unwrap().opened.clear();
    (rig, machine)
}

/// These ports alone are plugged in from here on.
fn plug(rig: &Rig, machine: &Machine, ports: &[&str]) {
    let there = ports.iter().map(|port| port.to_string()).collect();
    machine.plugs.lock().unwrap().there = there;
    let ports: Vec<_> = ports.iter().map(|port| listed(port, true, None)).collect();
    let registry = rig.app.state::<LocalOutputRegistry>();
    // One listing without a port is no unplug.
    registry.ports_listed(&ports);
    registry.ports_listed(&ports);
}

fn said(result: &LightDeviceResult) -> String {
    let reason = json!(result.reason);
    let words = [
        Some(result.status.code.as_str()),
        result.light_id.as_deref(),
        reason.as_str(),
        result.status.details.as_deref(),
    ];
    let words: Vec<&str> = words.into_iter().flatten().collect();
    words.join(" ")
}

fn add(rig: &Rig, port: &str) -> String {
    let id = format!("usb:{port}");
    let added = said(&block_on(add_light(rig.handle(), id, None, None, None)));
    rig.wait_for_rest();
    added
}

fn replace(rig: &Rig, id: &str, found_id: &str) -> String {
    let (id, found_id) = (id.to_string(), found_id.to_string());
    let replaced = said(&block_on(replace_light(
        rig.handle(),
        id,
        found_id,
        None,
        None,
    )));
    rig.wait_for_rest();
    replaced
}

fn row(rig: &Rig, id: &str) -> Value {
    let strips = rig.saved("ledStrips").unwrap();
    let mut strips = strips.as_array().unwrap().iter();
    strips.find(|strip| strip["id"] == id).unwrap().clone()
}

fn press(rig: &Rig, id: &str, on: bool) {
    let request = ApplyOutputsRequest {
        mode: None,
        targets: None,
        lights: Some(LightChoice::from([(id.to_string(), on)])),
        origin: LightingOrigin::User,
        scene: None,
    };
    block_on(apply_outputs_with(&rig.handle(), request)).unwrap();
    rig.wait_for_rest();
}

/// What LED Setup leaves on a new strip.
fn lay_out(rig: &Rig, id: &str) {
    let change = json!({ "layout": calibration_for_tests() });
    let update = super::super::update_light(rig.handle(), id.to_string(), change);
    assert_eq!(block_on(update).status.code, "LIGHT_UPDATED");
}

fn off(mut strip: Value) -> Value {
    strip["enabled"] = json!(false);
    strip
}

// ---------------------------------------------------------------------------
// Adding
// ---------------------------------------------------------------------------

#[test]
fn a_second_and_a_third_strip_are_added_beside_the_first_which_stays_lit() {
    for kind in [
        LightingModeKind::Solid,
        LightingModeKind::Ambilight,
        LightingModeKind::Effect,
    ] {
        let (rig, machine) = room(json!([strip("desk", A)]), &[A]);
        choose(&rig, kind);
        let desk = row(&rig, "desk");
        plug(&rig, &machine, &[A, B, C]);
        // Listing what is there opened nothing.
        assert_eq!(snapshot(&rig.handle()).found.len(), 3);
        assert!(machine.opened().is_empty());

        assert_eq!(add(&rig, B), "LIGHT_ADDED strip-1");
        assert_eq!(add(&rig, C), "LIGHT_ADDED strip-2");
        assert_eq!(machine.opened(), [B, C], "each once");
        assert_eq!(row(&rig, "desk"), desk);
        assert_eq!(
            says(&rig),
            [
                "desk: lit",
                "strip-1: lit setZoneCount",
                "strip-2: lit setZoneCount"
            ]
        );
        // An effect on one LED is dark now and then.
        wait_until("a new strip stays dark", || {
            [B, C].iter().all(|port| machine.lit(port))
        });
        for id in ["strip-1", "strip-2"] {
            lay_out(&rig, id);
        }
        wait_until("one of them does not light", || {
            says(&rig) == ["desk: lit", "strip-1: lit", "strip-2: lit"]
        });
        rig.wait_for_rest();
        if kind != LightingModeKind::Effect {
            assert!([A, B, C].iter().all(|port| machine.lit(port)), "{kind:?}");
        }

        choose(&rig, LightingModeKind::Off);
        rig.wait_for_rest();
        for port in [A, B, C] {
            assert!(!machine.shows(port).is_empty(), "{kind:?} {port}");
            assert!(!machine.lit(port), "{kind:?} {port}");
        }
    }
}

#[test]
fn each_of_several_strips_has_its_switch_and_can_be_forgotten_and_unplugged() {
    for kind in [LightingModeKind::Solid, LightingModeKind::Ambilight] {
        let strips = json!([strip("a", A), strip("b", B), strip("c", C)]);
        let (rig, machine) = room(strips, &[A, B, C]);
        choose(&rig, kind);
        assert_eq!(says(&rig), ["a: lit", "b: lit", "c: lit"]);

        press(&rig, "b", false);
        assert_eq!(says(&rig), ["a: lit", "b: off", "c: lit"], "{kind:?}");
        assert!(!machine.lit(B), "{kind:?}");
        assert_eq!(machine.held(), [A, C], "{kind:?}");
        press(&rig, "b", true);
        assert_eq!(says(&rig), ["a: lit", "b: lit", "c: lit"], "{kind:?}");

        // The mode's own strip goes, and another carries it.
        let forgotten = block_on(forget_light(rig.handle(), "a".to_string()));
        assert_eq!(forgotten.status.code, "LIGHT_FORGOTTEN");
        rig.wait_for_rest();
        assert_eq!(says(&rig), ["b: lit", "c: lit"], "{kind:?}");
        assert!(!machine.lit(A), "{kind:?}");
        assert_eq!(machine.held(), [B, C], "{kind:?}");

        plug(&rig, &machine, &[C]);
        let registry = rig.app.state::<LocalOutputRegistry>();
        registry.serial_lost(B, u128::MAX);
        follow_lost_ports(&rig.handle(), &[B.to_string()], true);
        rig.wait_for_rest();
        assert_eq!(rig.running().kind, kind);
        let now = says(&rig);
        assert!(now[0].starts_with("b: unplugged"), "{now:?}");
        assert_eq!(now[1], "c: lit");
    }
}

// ---------------------------------------------------------------------------
// A board nobody knows
// ---------------------------------------------------------------------------

const ITS_SERIAL: &str = "7C:DF:A1:00:11:22";

fn unknown(serial: &str) -> UsbBoard {
    UsbBoard {
        vid: 0xDEAD,
        pid: 0xBEEF,
        serial_number: Some(serial.to_string()),
    }
}

/// `port` alone is plugged in, with `what` on it, and the system lists it.
fn plug_in(rig: &Rig, machine: &Machine, port: &str, what: SerialPortType) {
    {
        let mut plugs = machine.plugs.lock().unwrap();
        plugs.there = BTreeSet::from([port.to_string()]);
        plugs.is = BTreeMap::from([(port.to_string(), what)]);
    }
    list(rig);
}

/// Each port is in a socket of its own.
fn plug_in_unknown(rig: &Rig, machine: &Machine, port: &str, serial: &str) {
    let socket = if port == A { 2 } else { 3 };
    plug_in_socket(rig, machine, port, serial, socket);
}

fn plug_in_socket(rig: &Rig, machine: &Machine, port: &str, serial: &str, socket: u8) {
    let UsbBoard {
        vid,
        pid,
        serial_number,
    } = unknown(serial);
    let board = UsbPortInfo {
        vid,
        pid,
        serial_number,
        manufacturer: None,
        product: None,
        location: Some(serialport::Location::new("1".to_string(), vec![socket])),
    };
    plug_in(rig, machine, port, SerialPortType::UsbPort(board));
}

/// Twice, since one listing without a port is no unplug.
fn list(rig: &Rig) {
    for _ in 0..2 {
        serial_watch_tick(&rig.handle(), &mut SerialWatch::default());
    }
    rig.wait_for_rest();
}

fn add_allowed(rig: &Rig, port: &str, board: UsbBoard) -> String {
    let id = format!("usb:{port}");
    let added = said(&block_on(add_light(
        rig.handle(),
        id,
        None,
        None,
        Some(board),
    )));
    rig.wait_for_rest();
    added
}

/// Whether each way to a port takes `port` for one LumaSync opens.
fn is_opened(rig: &Rig, port: &str) -> bool {
    let ports = block_on(list_serial_ports(rig.handle())).unwrap().ports;
    let listed = ports
        .iter()
        .any(|each| each.name == port && each.is_supported);
    let check = block_on(run_serial_health_check(rig.handle(), port.into(), None));
    let step = check
        .steps
        .iter()
        .find(|step| step.step == "PORT_SUPPORTED");
    assert_eq!(step.unwrap().pass, listed, "the check and the list differ");
    listed
}

#[test]
fn an_unknown_board_is_opened_after_a_yes_to_that_very_board_alone() {
    let (rig, machine) = room(json!([]), &[]);
    plug_in_unknown(&rig, &machine, A, ITS_SERIAL);
    assert_eq!(add(&rig, A), "LIGHT_GONE");
    // It was swapped for another one of its kind while the question stood.
    let other = add_allowed(&rig, A, unknown("7C:DF:A1:00:11:23"));
    assert_eq!(other, "LIGHT_NOT_OPENED portRefused PORT_UNSUPPORTED");
    assert!(!is_opened(&rig, A));
    assert_eq!(machine.opened(), Vec::<String>::new());
    assert_eq!(rig.saved("ledStrips"), Some(json!([])), "nothing is kept");

    assert_eq!(
        add_allowed(&rig, A, unknown(ITS_SERIAL)),
        "LIGHT_ADDED strip-1"
    );
    assert_eq!(machine.opened(), [A]);
    let on = |port: &str, socket: &str| {
        let board = json!({
            "vid": 0xDEAD, "pid": 0xBEEF, "serialNumber": ITS_SERIAL, "location": socket,
        });
        json!({ "kind": "serial", "portName": port, "allowedBoard": board })
    };
    assert_eq!(row(&rig, "strip-1")["transport"], on(A, "1-2"));
    list(&rig);
    assert!(is_opened(&rig, A));

    // In another socket it is the same board, and moving its strip there keeps the yes.
    plug_in_unknown(&rig, &machine, B, ITS_SERIAL);
    assert_eq!(
        replace(&rig, "strip-1", "usb:COM4"),
        "LIGHT_REPLACED strip-1"
    );
    assert_eq!(row(&rig, "strip-1")["transport"], on(B, "1-3"));
    list(&rig);
    assert!(is_opened(&rig, B));
}

/// Linux gave its twin the port name of the strip after a restart, and it was opened and written to.
#[test]
fn a_twin_without_a_number_in_another_socket_is_not_opened_for_the_strip() {
    let (rig, machine) = room(json!([]), &[]);
    plug_in_socket(&rig, &machine, A, "0001", 2);
    let added = add_allowed(&rig, A, unknown("0001"));
    assert_eq!(added, "LIGHT_ADDED strip-1");
    list(&rig);
    assert!(is_opened(&rig, A));
    let opened = machine.opened().len();
    plug_in_socket(&rig, &machine, A, "0001", 4);
    assert!(!is_opened(&rig, A));
    assert_eq!(machine.opened().len(), opened);
    assert_eq!(add(&rig, A), "LIGHT_GONE");
}

/// The board of the question was taken out and an adapter everybody knows put in its place: the yes was for
/// neither that one nor a device on the network.
#[test]
fn a_yes_to_one_board_opens_no_other_not_even_a_known_one() {
    let (rig, machine) = room(json!([]), &[]);
    plug(&rig, &machine, &[A]);
    let other = add_allowed(&rig, A, unknown(ITS_SERIAL));
    assert_eq!(other, "LIGHT_NOT_OPENED portRefused PORT_UNSUPPORTED");
    assert_eq!(machine.opened(), Vec::<String>::new());
    shelf_answers(&rig);
    let shelf = find_shelf(&rig);
    let on_the_network = add_light(rig.handle(), shelf, None, None, Some(unknown(ITS_SERIAL)));
    assert_eq!(said(&block_on(on_the_network)), "LIGHT_GONE");
    assert_eq!(rig.saved("ledStrips"), Some(json!([])), "nothing is kept");

    let ch340 = UsbBoard {
        vid: 0x1A86,
        pid: 0x7523,
        serial_number: None,
    };
    assert_eq!(add_allowed(&rig, A, ch340), "LIGHT_ADDED strip-1");
    let transport = row(&rig, "strip-1")["transport"].clone();
    let expected = json!({ "kind": "serial", "portName": A });
    assert_eq!(transport, expected, "a known one needs no yes");
}

#[test]
fn a_yes_ends_with_the_strip_it_was_given_for() {
    for forget in [true, false] {
        let (rig, machine) = room(json!([]), &[]);
        plug_in_unknown(&rig, &machine, A, ITS_SERIAL);
        let added = add_allowed(&rig, A, unknown(ITS_SERIAL));
        assert_eq!(added, "LIGHT_ADDED strip-1");
        list(&rig);
        if forget {
            block_on(forget_light(rig.handle(), "strip-1".to_string()));
            rig.wait_for_the_settings();
        } else {
            machine.plugs.lock().unwrap().there.insert(B.to_string());
            list(&rig);
            assert_eq!(
                replace(&rig, "strip-1", "usb:COM4"),
                "LIGHT_REPLACED strip-1"
            );
        }
        list(&rig);
        machine.plugs.lock().unwrap().opened.clear();
        assert!(!is_opened(&rig, A), "forget={forget}");
        assert_eq!(add(&rig, A), "LIGHT_GONE", "forget={forget}");
        assert_eq!(machine.opened(), Vec::<String>::new(), "forget={forget}");
    }
}

/// A strip whose board was changed for one nobody knows is not opened, and it was no use to say yes to that.
#[test]
fn a_strip_that_is_on_the_port_of_an_unknown_board_is_given_the_yes() {
    let (rig, machine) = room(json!([strip("desk", A), strip("shelf", B)]), &[]);
    plug_in_unknown(&rig, &machine, A, ITS_SERIAL);
    let give = |id: &str| {
        let (id, found) = (id.to_string(), format!("usb:{A}"));
        let given = replace_light(rig.handle(), id, found, None, Some(unknown(ITS_SERIAL)));
        let given = said(&block_on(given));
        rig.wait_for_rest();
        given
    };
    assert_eq!(give("shelf"), "LIGHT_ALREADY_ADDED desk");
    assert_eq!(machine.opened(), Vec::<String>::new());
    assert_eq!(give("desk"), "LIGHT_REPLACED desk");
    list(&rig);
    assert!(is_opened(&rig, A));
}

/// It takes an open and every byte, and lights nothing. A file from elsewhere can say yes to it as well.
#[test]
fn a_bluetooth_port_is_not_opened_with_any_yes() {
    let mut said_yes = strip("strip-1", A);
    said_yes["transport"]["allowedBoard"] = json!(unknown(ITS_SERIAL));
    for kind in [
        SerialPortType::BluetoothPort,
        SerialPortType::PciPort,
        SerialPortType::Unknown,
    ] {
        let (rig, machine) = room(json!([said_yes]), &[]);
        plug_in(&rig, &machine, A, kind);
        assert!(!is_opened(&rig, A));
        assert_eq!(add_allowed(&rig, A, unknown(ITS_SERIAL)), "LIGHT_GONE");
        assert_eq!(machine.opened(), Vec::<String>::new());
    }
}

/// What a silent controller is taken for, what it says itself, and the user's word over both.
#[test]
fn a_new_strip_runs_what_its_controller_or_the_user_says() {
    let (rig, machine) = room(json!([]), &[]);
    plug(&rig, &machine, &[A, B, C]);
    let speaks = |port: &str| {
        let mut plugs = machine.plugs.lock().unwrap();
        plugs.says.insert(port.to_string(), pong(0x01));
    };
    speaks(B);
    speaks(C);
    add(&rig, A);
    add(&rig, B);
    let named = add_light(
        rig.handle(),
        format!("usb:{C}"),
        Some("adalight".to_string()),
        None,
        None,
    );
    assert_eq!(said(&block_on(named)), "LIGHT_ADDED strip-3");
    let runs = |id: &str| row(&rig, id)["hardware"]["firmwareProfile"].clone();
    let (adalight, lumasync) = (
        json!(FirmwareProfile::Adalight),
        json!(FirmwareProfile::LumaSyncV1),
    );
    assert_eq!(runs("strip-1"), adalight);
    assert_eq!(runs("strip-2"), lumasync);
    assert_eq!(runs("strip-3"), adalight);
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

#[test]
fn what_cannot_be_added_says_why_and_saves_nothing() {
    let (rig, machine) = room(json!([strip("desk", A)]), &[A]);
    plug(&rig, &machine, &[A, B]);
    let before = rig.saved("ledStrips");
    let refuses = |kind: ErrorKind| {
        let mut plugs = machine.plugs.lock().unwrap();
        plugs.refuses.insert(B.to_string(), kind);
    };

    assert_eq!(add(&rig, A), "LIGHT_ALREADY_ADDED desk");
    assert_eq!(add(&rig, C), "LIGHT_GONE");
    refuses(ErrorKind::NoDevice);
    assert_eq!(add(&rig, B), "LIGHT_NOT_OPENED portInUse CONNECT_IO_ERROR");
    // Listed a moment ago, and out by now.
    machine.plugs.lock().unwrap().there.remove(B);
    assert_eq!(add(&rig, B), "LIGHT_GONE");
    assert_eq!(rig.saved("ledStrips"), before);
    assert!(rig.written_keys().is_empty());
    let connected = rig.app.state::<LocalOutputRegistry>();
    assert_eq!(connected.connected_serial_ports(), [A]);
}

#[test]
fn a_list_that_is_full_takes_no_other_and_opens_nothing_for_it() {
    let strips: Vec<Value> = (0..32)
        .map(|n| off(strip(&format!("s{n}"), &format!("COM{}", 100 + n))))
        .collect();
    let (rig, machine) = room(json!(strips), &[]);
    plug(&rig, &machine, &[A]);
    assert_eq!(add(&rig, A), "LIGHT_LIMIT_REACHED");
    assert!(machine.opened().is_empty());
}

#[test]
fn two_windows_that_add_one_strip_make_one_light() {
    let (rig, machine) = room(json!([]), &[]);
    plug(&rig, &machine, &[A]);
    let held = machine.settle.lock().unwrap();
    let adds: Vec<_> = (0..2)
        .map(|_| {
            let handle = rig.handle();
            std::thread::spawn(move || {
                said(&block_on(add_light(
                    handle,
                    format!("usb:{A}"),
                    None,
                    None,
                    None,
                )))
            })
        })
        .collect();
    wait_until("nobody opens it", || machine.opened() == [A]);
    drop(held);
    let mut answers: Vec<String> = adds.into_iter().map(|add| add.join().unwrap()).collect();
    answers.sort();
    assert_eq!(
        answers,
        ["LIGHT_ADDED strip-1", "LIGHT_ALREADY_ADDED strip-1"]
    );
    let connected = rig.app.state::<LocalOutputRegistry>();
    assert_eq!(connected.connected_serial_ports(), [A]);
    assert_eq!(rig.saved("ledStrips").unwrap().as_array().unwrap().len(), 1);
}

// ---------------------------------------------------------------------------
// WLED
// ---------------------------------------------------------------------------

/// The device answers from here on, and the search hears it.
fn shelf_answers(rig: &Rig) {
    rig.wled_there.lock().unwrap().push(SHELF.to_string());
}

fn find_shelf(rig: &Rig) -> String {
    let brand = Some("wled".to_string());
    let found = block_on(find_light_at(rig.handle(), SHELF.to_string(), brand, None));
    found.found_id.expect("it answers")
}

#[test]
fn a_wled_device_is_added_beside_the_strips_which_stay_as_they_are() {
    let strips = json!([strip("a", A), strip("b", B), strip("c", C)]);
    let (rig, machine) = room(strips, &[A, B, C]);
    shelf_answers(&rig);
    choose(&rig, LightingModeKind::Solid);
    let before = rig.saved("ledStrips").unwrap();
    let shelf = find_shelf(&rig);
    let added = block_on(add_light(rig.handle(), shelf, None, None, None));
    assert_eq!(said(&added), "LIGHT_ADDED strip-1");
    rig.wait_for_rest();

    let after = rig.saved("ledStrips").unwrap();
    for (at, was) in before.as_array().unwrap().iter().enumerate() {
        assert_eq!(after[at], *was);
    }
    let sink = json!({ "ip": SHELF, "port": 4048, "ledCount": 59, "protocol": "ddp" });
    let device = json!({ "kind": "wled", "sink": sink });
    assert_eq!(after[3]["transport"], device);
    assert_eq!(after[3]["enabled"], json!(true));
    assert!([A, B, C].iter().all(|port| machine.lit(port)));
    assert!(rig
        .app
        .state::<LocalOutputRegistry>()
        .wled_config()
        .is_some());
    // As a cable that is added beside others does.
    let rows = says(&rig);
    assert_eq!(rows[3], "strip-1: lit setZoneCount");
    assert!(rows[..3].iter().all(|row| row.ends_with(": lit")));
}

#[test]
fn a_device_that_went_since_it_was_found_is_not_saved() {
    let (rig, _machine) = room(json!([]), &[]);
    shelf_answers(&rig);
    let shelf = find_shelf(&rig);
    rig.wled_there.lock().unwrap().clear();
    let added = block_on(add_light(rig.handle(), shelf, None, None, None));
    assert_eq!(
        said(&added),
        "LIGHT_NOT_OPENED noAnswer WLED_BRIDGE_UNREACHABLE"
    );
    assert_eq!(rig.saved("ledStrips"), Some(json!([])));
}

#[test]
fn a_search_opens_no_port() {
    let (rig, machine) = room(json!([strip("desk", A)]), &[A]);
    plug(&rig, &machine, &[A, B]);
    rig.app.manage(WledBrowseHandle(Arc::new(|| {
        Ok(vec![WledDeviceInfo {
            ip: SHELF.to_string(),
            mac: None,
            led_count: 94,
            name: None,
        }])
    })));
    block_on(start_light_search(rig.handle()));
    wait_until("nothing was found", || {
        snapshot(&rig.handle()).found.len() == 3
    });
    assert!(machine.opened().is_empty());
}

// ---------------------------------------------------------------------------
// Another device for a light
// ---------------------------------------------------------------------------

#[test]
fn a_strip_moved_to_another_port_keeps_everything_and_leaves_the_old_one_dark_and_free() {
    let mut desk = strip("desk", A);
    desk["name"] = json!("Desk");
    desk["later"] = json!({ "kept": true });
    desk["hardware"] = json!({ "colorOrder": "grb", "dimmer": 3 });
    desk["tape"] = json!({ "leds": 180 });
    let (rig, machine) = room(json!([desk.clone(), strip("shelf", B)]), &[A, B]);
    choose(&rig, LightingModeKind::Solid);
    plug(&rig, &machine, &[A, B, C]);
    machine.plugs.lock().unwrap().opened.clear();

    assert_eq!(replace(&rig, "desk", "usb:COM5"), "LIGHT_REPLACED desk");
    desk["transport"]["portName"] = json!(C);
    // It said nothing, and the strip ran LumaSync, which an absent profile means.
    desk["hardware"]["firmwareProfile"] = json!(FirmwareProfile::LumaSyncV1);
    assert_eq!(row(&rig, "desk"), desk);
    assert_eq!(says(&rig), ["desk: lit", "shelf: lit"]);
    assert_eq!(machine.opened(), [C]);
    assert!(machine.lit(C) && machine.lit(B) && !machine.lit(A));
    assert_eq!(machine.held(), [B, C]);
}

#[test]
fn a_strip_that_is_off_moves_and_stays_off() {
    let strips = json!([off(strip("desk", A)), strip("shelf", B)]);
    let (rig, machine) = room(strips, &[B]);
    plug(&rig, &machine, &[B, C]);
    // The page asks whether it is the one that is missing.
    let found = snapshot(&rig.handle()).found;
    assert_eq!(found[1].maybe_light_id.as_deref(), Some("desk"));
    assert_eq!(replace(&rig, "desk", "usb:COM5"), "LIGHT_REPLACED desk");
    assert_eq!(row(&rig, "desk")["enabled"], json!(false));
    assert_eq!(row(&rig, "desk")["transport"]["portName"], json!(C));
    assert_eq!(says(&rig), ["desk: off", "shelf: ready"]);
    let connected = rig.app.state::<LocalOutputRegistry>();
    assert_eq!(connected.connected_serial_ports(), [B]);
}

#[test]
fn a_light_without_a_device_comes_on_with_the_one_it_is_given() {
    let mut wall = strip("wall", "");
    wall["transport"] = Value::Null;
    let (rig, machine) = room(json!([strip("desk", A), wall]), &[A]);
    choose(&rig, LightingModeKind::Solid);
    plug(&rig, &machine, &[A, B]);
    assert_eq!(replace(&rig, "wall", "usb:COM4"), "LIGHT_REPLACED wall");
    assert_eq!(says(&rig), ["desk: lit", "wall: lit"]);
    let runs = &row(&rig, "wall")["hardware"]["firmwareProfile"];
    assert_eq!(*runs, json!(FirmwareProfile::Adalight));
}

#[test]
fn what_cannot_take_another_device_says_why_and_keeps_its_own() {
    let mut newer = strip("newer", "");
    newer["transport"] = json!({ "kind": "matter", "node": 7 });
    let strips = json!([strip("desk", A), strip("shelf", B), newer]);
    let (rig, machine) = room(strips, &[A, B]);
    rig.seed(json!({
        "lastHueBridge": { "ip": "192.168.1.50" }, "lastHueAreaId": "area-1", "hueAppKey": "key",
    }));
    plug(&rig, &machine, &[A, B, C]);
    let before = rig.saved("ledStrips");
    assert_eq!(replace(&rig, "attic", "usb:COM5"), "LIGHT_NOT_FOUND");
    assert_eq!(replace(&rig, "hue", "usb:COM5"), "LIGHT_UNSUPPORTED");
    assert_eq!(replace(&rig, "newer", "usb:COM5"), "LIGHT_UNSUPPORTED");
    assert_eq!(replace(&rig, "desk", "usb:COM9"), "LIGHT_GONE");
    let taken = replace(&rig, "desk", "usb:COM4");
    assert_eq!(taken, "LIGHT_ALREADY_ADDED shelf");
    let refused = ErrorKind::Io(io::ErrorKind::PermissionDenied);
    machine
        .plugs
        .lock()
        .unwrap()
        .refuses
        .insert(C.to_string(), refused);
    let blocked = replace(&rig, "desk", "usb:COM5");
    assert!(blocked.starts_with("LIGHT_NOT_OPENED "), "{blocked}");
    assert_eq!(rig.saved("ledStrips"), before);
    assert_eq!(says(&rig)[0], "desk: ready");
}

// ---------------------------------------------------------------------------
// The rows
// ---------------------------------------------------------------------------

fn state(of: Value) -> Map<String, Value> {
    of.as_object().cloned().unwrap()
}

fn cable(port: &str) -> StripTransport {
    StripTransport::Serial {
        port_name: port.to_string(),
    }
}

/// A file from before there was a list, whose outputs name nothing it could light: its strip is on, and
/// stays on beside the new one.
#[test]
fn adding_to_an_older_file_leaves_its_strip_on() {
    for targets in [json!([]), json!(["hue"]), json!(["usb"]), Value::Null] {
        let mut old = state(json!({
            "lastSuccessfulPort": A, "ledCalibration": calibration_for_tests(),
            "lastOutputTargets": targets,
        }));
        let (id, switched) = add_in(&mut old, cable(B), Some(FirmwareProfile::Adalight));
        assert_eq!(id, "strip-2");
        assert!(switched.off.is_empty(), "{targets}");
        assert_eq!(old["ledStrips"][0]["enabled"], json!(true), "{targets}");
        assert_eq!(old["ledStrips"][1]["enabled"], json!(true), "{targets}");
        let names = old["lastOutputTargets"].as_array().unwrap();
        assert!(names.contains(&json!("usb")), "{targets}");
    }
}

/// Whoever has a brand light alone and every output off has a file that reads like an older one's.
#[test]
fn a_first_strip_beside_a_brand_light_comes_on_and_brings_nothing_else() {
    let bars = json!({ "rows": [{ "id": "bars", "brand": "govee" }] });
    let mut state = state(json!({ "lastOutputTargets": [], "lights": bars }));
    assert!(strips_on(&state).is_empty());

    let (id, _) = add_in(&mut state, cable(A), None);

    let on: Vec<String> = strips_on(&state)
        .into_iter()
        .map(|strip| strip.id)
        .collect();
    assert_eq!(on, [id]);
    assert_eq!(state["lastOutputTargets"], json!(["usb"]));
    assert_eq!(state["lights"], bars);
}

/// The room keeps the drawing of a strip that was forgotten: the next strip is not that one.
#[test]
fn a_new_strip_takes_the_id_of_the_drawing_on_its_port_and_no_other() {
    let room = json!({ "usbStrips": [
        { "stripId": "strip-1", "portName": A }, { "stripId": "drawn", "portName": C },
    ] });
    let with = |strips: Value| state(json!({ "ledStrips": strips, "roomMap": room }));
    let id = |mut state: Map<String, Value>, port: &str| add_in(&mut state, cable(port), None).0;
    assert_eq!(id(with(json!([])), B), "strip-1", "the first is the first");
    let one = || with(json!([strip("desk", A)]));
    assert_eq!(id(one(), C), "drawn");
    assert_eq!(id(one(), B), "strip-2");
}

#[test]
fn a_strip_keeps_what_its_controller_ran_through_a_wled_device() {
    let wled = || StripTransport::Wled {
        sink: json!({ "ip": SHELF, "port": 4048, "ledCount": 94, "protocol": "ddp" }),
    };
    let ran = |hardware: Value| {
        let mut desk = strip("desk", A);
        desk["hardware"] = hardware;
        let mut saved = state(json!({ "ledStrips": [desk], "lastOutputTargets": ["usb"] }));
        move_in(&mut saved, "desk", wled(), None).unwrap().unwrap();
        move_in(&mut saved, "desk", cable(B), None)
            .unwrap()
            .unwrap();
        saved["ledStrips"][0]["hardware"]["firmwareProfile"].clone()
    };
    assert_eq!(ran(json!({})), json!(FirmwareProfile::LumaSyncV1));
    let adalight = json!(FirmwareProfile::Adalight);
    assert_eq!(ran(json!({ "firmwareProfile": adalight })), adalight);
}

/// The first write that fails leaves nothing behind, and the port to whoever wants it.
#[test]
fn a_light_that_could_not_be_saved_is_not_there() {
    const PORT: &str = "COM-NOT-SAVED";
    let (rig, machine) = room(json!([]), &[]);
    let app = tauri::test::mock_app();
    // A file where the folder of the settings should be.
    let nowhere = std::env::current_exe().unwrap().join("shell-state.json");
    app.manage(ShellStateStore::new(nowhere));
    app.manage(LocalOutputRegistry::default());
    app.manage(LightsState::default());
    app.manage(crate::commands::lighting_mode::LightingRuntimeState::default());
    let io = Arc::clone(&machine) as Arc<dyn SerialPortIo>;
    app.manage(SerialPortAccess::from_io(io));
    plug(&rig, &machine, &[PORT]);
    let registry = app.state::<LocalOutputRegistry>();
    registry.ports_listed(&[listed(PORT, true, None)]);
    let added = block_on(add_light(
        app.handle().clone(),
        format!("usb:{PORT}"),
        None,
        None,
        None,
    ));
    assert_eq!(added.status.code, "LIGHT_NOT_SAVED");
    assert!(added.snapshot.lights.is_empty());
    assert_eq!(machine.opened(), [PORT]);
    assert!(registry.connected_serial_ports().is_empty());
    assert!(PortHold::for_a_kit(PORT).is_some(), "the port is nobody's");
}

/// Nothing is opened that another light of the app has, and what could not be opened is free again.
#[test]
fn a_port_a_kit_has_is_not_added_and_not_given_to_another_light() {
    const B: &str = "COM-OF-A-KIT";
    let (rig, machine) = room(json!([strip("desk", A)]), &[A]);
    plug(&rig, &machine, &[A, B]);
    let before = rig.saved("ledStrips");
    let kit = PortHold::for_a_kit(B).expect("nobody has it");
    let in_use = "LIGHT_NOT_OPENED portInUse CONNECT_IO_ERROR";
    assert_eq!(add(&rig, B), in_use);
    assert_eq!(replace(&rig, "desk", &format!("usb:{B}")), in_use);
    assert!(machine.opened().is_empty());
    assert_eq!(rig.saved("ledStrips"), before);

    drop(kit);
    let refused = ErrorKind::NoDevice;
    let refuse = |port: &str| {
        let mut plugs = machine.plugs.lock().unwrap();
        plugs.refuses.insert(port.to_string(), refused);
    };
    refuse(B);
    assert_eq!(add(&rig, B), in_use);
    assert!(PortHold::for_a_kit(B).is_some(), "its open failed");
    machine.plugs.lock().unwrap().refuses.clear();
    assert_eq!(add(&rig, B), "LIGHT_ADDED strip-1");
}

// ---------------------------------------------------------------------------
// The 3D room, which shows each light in the colours it is sent
// ---------------------------------------------------------------------------

/// What the page that draws the room has: whose colours the frames are, and the last of them.
struct RoomPage {
    app: tauri::AppHandle<tauri::test::MockRuntime>,
    frame: Arc<Mutex<Vec<u8>>>,
}

impl RoomPage {
    fn open(rig: &Rig) -> Self {
        let frame = Arc::<Mutex<Vec<u8>>>::default();
        let to = Arc::clone(&frame);
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Raw(bytes) = body {
                *to.lock().unwrap() = bytes;
            }
            Ok(())
        });
        room_feed::look_for_tests(&rig.handle(), channel);
        Self {
            app: rig.handle(),
            frame,
        }
    }

    fn names(&self) -> Vec<String> {
        let layout = room_feed::layout_for_tests(&self.app).expect("somebody looks");
        let strips = layout.strips.into_iter();
        strips
            .map(|strip| strip.id.unwrap_or_else(|| "nobody's".to_string()))
            .collect()
    }

    /// Frames of these lights come, in this order and of no other. Asked once the lights are at rest.
    fn shows(&self, ids: &[&str]) {
        assert_eq!(self.names(), ids);
        let layout = room_feed::layout_for_tests(&self.app).expect("somebody looks");
        let leds: usize = layout.strips.iter().map(|strip| strip.leds).sum();
        let revision = layout.layout_revision.to_le_bytes();
        wait_until("no frame of these lights comes", || {
            let frame = self.frame.lock().unwrap();
            frame.len() == 16 + 3 * leds && frame[4..8] == revision
        });
    }
}

#[test]
fn the_room_follows_a_strip_that_is_added_moved_and_forgotten_while_somebody_looks() {
    for kind in [
        LightingModeKind::Solid,
        LightingModeKind::Ambilight,
        LightingModeKind::Effect,
    ] {
        let (rig, machine) = room(json!([strip("desk", A)]), &[A]);
        choose(&rig, kind);
        let page = RoomPage::open(&rig);
        page.shows(&["desk"]);

        plug(&rig, &machine, &[A, B, C]);
        assert_eq!(add(&rig, B), "LIGHT_ADDED strip-1");
        // In its one colour, and the frames are cut for that.
        page.shows(&["desk", "strip-1"]);
        lay_out(&rig, "strip-1");
        rig.wait_for_the_settings();
        page.shows(&["desk", "strip-1"]);

        let before = room_feed::layout_for_tests(&rig.handle()).unwrap();
        assert_eq!(replace(&rig, "desk", "usb:COM5"), "LIGHT_REPLACED desk");
        page.shows(&["desk", "strip-1"]);
        let after = room_feed::layout_for_tests(&rig.handle()).unwrap();
        assert!(
            after.layout_revision > before.layout_revision,
            "a frame for the old port could still be taken for one of the new"
        );

        press(&rig, "desk", false);
        page.shows(&["strip-1"]);
        press(&rig, "desk", true);
        page.shows(&["desk", "strip-1"]);

        block_on(forget_light(rig.handle(), "desk".to_string()));
        rig.wait_for_the_settings();
        page.shows(&["strip-1"]);
    }
}

#[test]
fn the_room_leaves_out_a_strip_that_did_not_start_and_gives_the_next_one_its_own_colours() {
    for kind in [LightingModeKind::Solid, LightingModeKind::Ambilight] {
        let strips = json!([strip("a", A), strip("b", B), strip("c", C)]);
        let (rig, machine) = room(strips, &[A, B, C]);
        let page = RoomPage::open(&rig);
        machine.plugs.lock().unwrap().there.remove(B);
        choose(&rig, kind);
        page.shows(&["a", "c"]);
    }
}

/// The run stays as it is, and its strip is another light from then on.
#[test]
fn the_room_names_the_light_that_is_left_of_two_on_one_port() {
    for kind in [LightingModeKind::Solid, LightingModeKind::Ambilight] {
        let (rig, _machine) = room(json!([strip("old", A), strip("new", A)]), &[A]);
        choose(&rig, kind);
        let page = RoomPage::open(&rig);
        page.shows(&["old"]);
        block_on(forget_light(rig.handle(), "old".to_string()));
        wait_until("the room still has the light that was forgotten", || {
            page.names() == ["new"]
        });
        page.shows(&["new"]);
    }
}

#[test]
fn a_colour_that_is_chosen_after_an_add_reaches_every_strip() {
    let (rig, machine) = room(json!([strip("a", A), strip("b", B)]), &[A, B]);
    choose(&rig, LightingModeKind::Solid);
    let tuning = serde_json::from_value(json!({
        "solid": { "r": 1, "g": 200, "b": 3, "brightness": 1.0 }
    }));
    let retune =
        crate::commands::lighting_mode::tuning::retune_lighting(rig.handle(), tuning.unwrap());
    assert_eq!(block_on(retune).unwrap().status.code, "RETUNE_APPLIED");
    assert_eq!(machine.shows(A), machine.shows(B));
}
