//! Who may open a port, and what comes over one. The ports are made up; the threads are real.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};

use lights::driver::{ms, Wire};
use serde_json::json;

use super::*;
use crate::commands::device_connection::{
    connect_port, open_for_a_new_light, run_serial_health_check, serial_watch_tick, Listening,
    SerialConnectionStatus, SerialPortAccess, SerialPortIo, SerialWatch, SettledPort,
};
use crate::commands::device_handshake::SerialRoundTrip;
use crate::commands::led_output::{Late, LedOutputBridge, LedOutputError, PacketLeds, PortPacket};
use crate::commands::lighting_mode::outputs::ConnectedBy;
use crate::commands::lighting_mode::{calibration_for_tests, Rig, RigSetup};
use crate::commands::local_reconnect::LocalReconnect;
use crate::test_wait::{wait_until, Gate};

/// The chip that is on the strips' boards too.
const CHIP: (u16, u16) = (0x1A86, 0x7523);

const fn kit(brand: &'static str, ids: &'static [Usb]) -> Card {
    Card {
        brand,
        seek: Seek::Serial(ids),
        wire: Wire::Serial { baud: 115_200 },
        answers: true,
        apart: ms(0),
    }
}

static KIT: Card = kit("kit", &[Usb::id(CHIP.0, CHIP.1)]);
static OTHER_CHIP: Card = kit("other", &[Usb::id(1, 2)]);
static NAMED: Card = kit(
    "named",
    &[Usb {
        product: Some("Kit"),
        ..Usb::id(CHIP.0, CHIP.1)
    }],
);

fn listed(port: &str, (vid, pid): (u16, u16)) -> SerialPortInfo {
    SerialPortInfo {
        port_name: port.to_string(),
        port_type: SerialPortType::UsbPort(UsbPortInfo {
            vid,
            pid,
            serial_number: Some("S1".to_string()),
            manufacturer: None,
            product: Some("Kit".to_string()),
        }),
    }
}

/// What a made-up cable did, in order, and what it has to say.
#[derive(Default)]
struct FakeWire {
    did: Mutex<Vec<String>>,
    says: Mutex<VecDeque<Vec<u8>>>,
    ends: AtomicUsize,
    /// Its writes fail so.
    fails: Mutex<Option<std::io::ErrorKind>>,
    /// The board does not read, and what was written never leaves.
    takes_nothing: Mutex<Option<Gate>>,
}

impl FakeWire {
    fn did(&self) -> Vec<String> {
        self.did.lock().unwrap().clone()
    }
}

struct End(Arc<FakeWire>);

impl End {
    fn new(wire: &Arc<FakeWire>) -> Self {
        wire.ends.fetch_add(1, Ordering::SeqCst);
        Self(Arc::clone(wire))
    }
}

impl Drop for End {
    fn drop(&mut self) {
        if self.0.ends.fetch_sub(1, Ordering::SeqCst) == 1 {
            self.0.did.lock().unwrap().push("closed".to_string());
        }
    }
}

impl Cable for End {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<()> {
        if let Some(kind) = *self.0.fails.lock().unwrap() {
            return Err(kind.into());
        }
        let text = String::from_utf8_lossy(bytes).into_owned();
        self.0.did.lock().unwrap().push(text);
        Ok(())
    }

    fn drain(&mut self) {
        let gate = self.0.takes_nothing.lock().unwrap().clone();
        if let Some(gate) = gate {
            gate.pass();
        }
        self.0.did.lock().unwrap().push("drained".to_string());
    }

    fn discard(&mut self) {
        self.0.did.lock().unwrap().push("discarded".to_string());
    }

    fn forget(&mut self) {
        self.0.says.lock().unwrap().clear();
    }

    fn ear(&mut self) -> std::io::Result<Box<dyn CableEar>> {
        Ok(Box::new(End::new(&self.0)))
    }
}

impl CableEar for End {
    fn read_now(&mut self, bytes: &mut [u8]) -> std::io::Result<usize> {
        let Some(said) = self.0.says.lock().unwrap().pop_front() else {
            return Ok(0);
        };
        bytes[..said.len()].copy_from_slice(&said);
        Ok(said.len())
    }
}

/// One port with this chip behind it.
#[derive(Clone)]
struct OnePort {
    listed: Arc<Mutex<Vec<SerialPortInfo>>>,
    opened: Arc<Mutex<Vec<(u32, bool)>>>,
    wire: Arc<FakeWire>,
    refuses: bool,
}

impl OnePort {
    fn new(port: &str) -> Self {
        Self {
            listed: Arc::new(Mutex::new(vec![listed(port, CHIP)])),
            opened: Arc::default(),
            wire: Arc::default(),
            refuses: false,
        }
    }

    fn cables(&self, is_a_strips: IsAStrips) -> Cables {
        Cables::over(Box::new(self.clone()), is_a_strips)
    }

    fn of_no_strip(&self) -> Cables {
        self.cables(Arc::new(|_| false))
    }

    fn opens(&self) -> usize {
        self.opened.lock().unwrap().len()
    }
}

impl Ports for OnePort {
    fn listed(&self) -> serialport::Result<Vec<SerialPortInfo>> {
        Ok(self.listed.lock().unwrap().clone())
    }

    fn open(&self, _: &str, baud: u32, dtr: bool) -> serialport::Result<Box<dyn Cable>> {
        self.opened.lock().unwrap().push((baud, dtr));
        if self.refuses {
            let kind = serialport::ErrorKind::NoDevice;
            return Err(serialport::Error::new(kind, "Access is denied."));
        }
        Ok(Box::new(End::new(&self.wire)))
    }
}

fn open(cables: &Cables, card: &'static Card, port: &str) -> Outcome<(Box<dyn Way>, Arc<Slot>)> {
    let slot = Arc::default();
    Ok((cables.open(card, port, 500_000, &slot)?, slot))
}

fn why(opened: Outcome<(Box<dyn Way>, Arc<Slot>)>) -> Trouble {
    opened.err().expect("it stays shut")
}

#[test]
fn a_brand_opens_a_port_only_through_its_own_ids() {
    const PORT: &str = "COM-IDS";
    let port = OnePort::new(PORT);
    let cables = port.of_no_strip();
    assert_eq!(why(open(&cables, &OTHER_CHIP, PORT)), Trouble::Unsupported);
    assert_eq!(why(open(&cables, &KIT, "COM-NOBODY")), Trouble::Gone);
    let is_told = cfg!(not(target_os = "windows"));
    assert_eq!(open(&cables, &NAMED, PORT).is_ok(), is_told);
    let opens = port.opens();
    let (way, _) = open(&cables, &KIT, PORT).unwrap();
    assert_eq!(port.opens(), opens + 1);
    assert_eq!(port.opened.lock().unwrap().last(), Some(&(500_000, false)));
    let usb = way.usb().unwrap();
    assert_eq!(
        (usb.vid, usb.pid, usb.serial.as_deref()),
        (CHIP.0, CHIP.1, Some("S1"))
    );
}

#[test]
fn a_port_another_program_has_is_told_from_one_that_is_gone() {
    const PORT: &str = "COM-REFUSED";
    let mut port = OnePort::new(PORT);
    port.refuses = true;
    let cables = port.of_no_strip();
    assert_eq!(why(open(&cables, &KIT, PORT)), Trouble::Refused(TAKEN));
    assert!(PortHold::for_a_kit(PORT).is_some(), "nobody holds it");
}

#[test]
fn everything_written_has_left_before_the_port_is_closed_and_then_it_is_free() {
    const PORT: &str = "COM-DRAINED";
    let port = OnePort::new(PORT);
    let (mut way, _) = open(&port.of_no_strip(), &KIT, PORT).unwrap();
    way.listens(true);
    way.send(b"black", None).unwrap();
    assert!(PortHold::for_a_strip(PORT).is_none());
    way.drains();
    drop(way);
    assert_eq!(port.wire.did(), ["black", "drained", "closed"]);
    assert!(PortHold::for_a_strip(PORT).is_some());
}

#[test]
fn a_board_that_takes_nothing_holds_its_port_and_not_its_lights_thread() {
    const PORT: &str = "COM-HUNG";
    let port = OnePort::new(PORT);
    let gate = Gate::default();
    *port.wire.takes_nothing.lock().unwrap() = Some(gate.clone());
    let mut cables = port.of_no_strip();
    cables.drain = ms(1);
    let (mut way, _) = open(&cables, &KIT, PORT).unwrap();
    way.send(b"black", None).unwrap();
    way.drains();
    drop(way);
    assert_eq!(port.wire.did(), ["black"], "it waited for the board");
    assert!(PortHold::for_a_strip(PORT).is_none(), "it is still open");
    gate.open();
    wait_until("the port is free once the board takes it", || {
        PortHold::for_a_strip(PORT).is_some()
    });
    assert_eq!(port.wire.did(), ["black", "drained", "closed"]);
}

#[test]
fn what_a_board_did_not_take_is_not_waited_for() {
    const PORT: &str = "COM-STUCK";
    let port = OnePort::new(PORT);
    let (mut way, _) = open(&port.of_no_strip(), &KIT, PORT).unwrap();
    *port.wire.fails.lock().unwrap() = Some(ErrorKind::TimedOut);
    assert_eq!(way.send(b"x", None), Err(Trouble::TimedOut));
    way.drains();
    assert_eq!(port.wire.did(), ["discarded", "closed"]);
}

#[test]
fn what_came_while_nobody_listened_answers_nothing() {
    const PORT: &str = "COM-LATE";
    let port = OnePort::new(PORT);
    let (mut way, slot) = open(&port.of_no_strip(), &KIT, PORT).unwrap();
    let says = |text: &[u8]| port.wire.says.lock().unwrap().push_back(text.to_vec());
    says(b"late");
    way.listens(true);
    says(b"new");
    let mut heard = None;
    wait_until("the answer is heard", || {
        heard = heard.take().or_else(|| slot.take_heard());
        heard.is_some()
    });
    assert_eq!(heard.unwrap(), b"new");
}

#[test]
fn what_comes_over_a_cable_is_one_answer_until_the_line_is_quiet() {
    const PORT: &str = "COM-HEARD";
    let port = OnePort::new(PORT);
    let (mut way, slot) = open(&port.of_no_strip(), &KIT, PORT).unwrap();
    assert!(slot.take_heard().is_none());
    way.listens(true);
    port.wire
        .says
        .lock()
        .unwrap()
        .extend([b"Ad".to_vec(), b"a\n".to_vec()]);
    let mut heard = None;
    wait_until("the answer is whole", || {
        heard = heard.take().or_else(|| slot.take_heard());
        heard.is_some()
    });
    assert_eq!(heard.unwrap(), b"Ada\n");
}

#[test]
fn a_cable_that_is_out_is_told_from_a_board_that_hangs() {
    const PORT: &str = "COM-OUT";
    let port = OnePort::new(PORT);
    let (mut way, _) = open(&port.of_no_strip(), &KIT, PORT).unwrap();
    *port.wire.fails.lock().unwrap() = Some(std::io::ErrorKind::PermissionDenied);
    assert_eq!(way.send(b"x", None), Err(Trouble::Gone));
    // Windows calls a write that ran out of time a success with nothing written.
    for kind in [ErrorKind::TimedOut, ErrorKind::WriteZero] {
        *port.wire.fails.lock().unwrap() = Some(kind);
        assert_eq!(way.send(b"x", None), Err(Trouble::TimedOut), "{kind}");
    }
}

// --- Whose port it is ---

/// The app's own way to a port: it opens when the gate is open.
struct StripPorts {
    listed: Vec<SerialPortInfo>,
    gate: Gate,
    opened: AtomicUsize,
}

struct Silent;

impl SerialRoundTrip for Silent {
    fn write_all(&mut self, _: &[u8]) -> std::io::Result<()> {
        Ok(())
    }

    fn read_with_timeout(&mut self, _: &mut [u8], _: Duration) -> std::io::Result<usize> {
        Ok(0)
    }
}

impl SerialPortIo for StripPorts {
    fn available_ports(&self) -> serialport::Result<Vec<SerialPortInfo>> {
        Ok(self.listed.clone())
    }

    fn open_and_settle(&self, _: &str) -> serialport::Result<SettledPort> {
        self.opened.fetch_add(1, Ordering::SeqCst);
        self.gate.pass();
        Ok(Box::new(Silent))
    }

    fn listening(&self) -> Listening {
        Listening::TO_NOBODY
    }
}

/// An app without a strip, and its way to `port`.
fn app_with(port: &str) -> (Rig, Arc<StripPorts>) {
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        hue_paired: false,
        state: json!({ "ledStrips": [] }),
        ..RigSetup::default()
    });
    let ports = Arc::new(StripPorts {
        listed: vec![listed(port, CHIP)],
        gate: Gate::default(),
        opened: AtomicUsize::new(0),
    });
    rig.app.manage(SerialPortAccess::from_io(ports.clone()));
    (rig, ports)
}

#[test]
fn a_port_a_strip_is_connected_on_is_no_kits_though_no_row_was_saved() {
    const PORT: &str = "COM-UNSAVED";
    let (rig, ports) = app_with(PORT);
    let port = OnePort::new(PORT);
    let cables = port.cables(strips_of(&rig.handle()));
    let app = rig.handle();
    let connect = std::thread::spawn(move || {
        tauri::async_runtime::block_on(open_for_a_new_light(&app, PORT))
    });
    ports.gate.wait_for_one();
    assert_eq!(
        why(open(&cables, &KIT, PORT)),
        Trouble::Refused(TAKEN),
        "opening"
    );
    ports.gate.open();
    assert!(connect.join().unwrap().connected);
    assert!(!local_reconnect::is_saved(&rig.handle(), PORT));
    assert_eq!(why(open(&cables, &KIT, PORT)), Trouble::Refused(TAKEN));
    assert_eq!(port.opens(), 0);
    rig.wait_for_rest();
}

#[test]
fn a_port_a_row_names_is_no_kits_while_the_strip_is_unplugged_or_switched_off() {
    const PORT: &str = "COM-NAMED";
    let (rig, _) = app_with(PORT);
    let port = OnePort::new(PORT);
    let cables = port.cables(strips_of(&rig.handle()));
    for enabled in [true, false] {
        rig.seed(json!({ "ledStrips": [{
            "id": "strip-1", "enabled": enabled, "hardware": {}, "layout": calibration_for_tests(),
            "transport": { "kind": "serial", "portName": PORT }
        }] }));
        assert_eq!(why(open(&cables, &KIT, PORT)), Trouble::Refused(TAKEN));
    }
    rig.seed(json!({ "ledStrips": [] }));
    assert!(open(&cables, &KIT, PORT).is_ok(), "nobody's by now");
}

/// The strips' writer over ports that take everything.
fn writer() -> LedOutputBridge {
    LedOutputBridge::with_serial_writer_for_tests(|_| Ok(Box::new(std::io::sink())))
}

/// A Solid colour on every one of `ports`: how each took it.
fn lights(strips: &LedOutputBridge, ports: &[&str]) -> Vec<Result<(), &'static str>> {
    let packet = |port: &&str| PortPacket {
        port: port.to_string(),
        packet: b"red".to_vec(),
        leds: PacketLeds::default(),
    };
    let packets: Vec<PortPacket> = ports.iter().map(packet).collect();
    let sent = strips.send_all_and_wait(&packets).into_iter();
    sent.map(|sent| {
        sent.map_err(|failure| {
            assert_eq!(failure.late, Late::No, "it was waited for");
            failure.error.code
        })
    })
    .collect()
}

#[test]
fn a_port_the_strips_writer_keeps_open_after_an_off_is_no_kits() {
    const PORT: &str = "COM-WARM";
    let port = OnePort::new(PORT);
    let cables = port.of_no_strip();
    let strips = writer();
    assert_eq!(lights(&strips, &[PORT]), [Ok(())]);
    assert_eq!(why(open(&cables, &KIT, PORT)), Trouble::Refused(TAKEN));
    strips.disconnect_session(PORT);
    assert!(open(&cables, &KIT, PORT).is_ok());
}

#[test]
fn a_port_a_kit_has_is_no_strips() {
    const PORT: &str = "COM-KIT";
    let (rig, ports) = app_with(PORT);
    ports.gate.open();
    let port = OnePort::new(PORT);
    let (kit, _) = open(&port.cables(strips_of(&rig.handle())), &KIT, PORT).unwrap();

    let connects = || tauri::async_runtime::block_on(open_for_a_new_light(&rig.handle(), PORT));
    let refused = connects();
    assert!(!refused.connected);
    assert_eq!(refused.status.code, "CONNECT_IO_ERROR");
    let check = || {
        let check = run_serial_health_check(rig.handle(), PORT.to_string(), None);
        let steps = tauri::async_runtime::block_on(check).steps;
        let step = steps
            .into_iter()
            .find(|step| step.step == "CONNECT_AND_VERIFY");
        step.expect("the step that opens it").code
    };
    assert_eq!(check(), "CONNECT_IO_ERROR");
    assert_eq!(ports.opened.load(Ordering::SeqCst), 0);
    let strips = writer();
    let refused: LedOutputError = strips
        .send_packet_to_port(PORT, b"x", PacketLeds::default())
        .unwrap_err();
    assert_eq!(refused.code, "LED_OUTPUT_PORT_OPEN_FAILED");

    drop(kit);
    assert_eq!(check(), "CONNECT_OK");
    assert!(connects().connected);
    assert_eq!(lights(&strips, &[PORT]), [Ok(())]);
    rig.wait_for_rest();
}

/// The launch, a cable that is back and a strip that is switched on.
#[test]
fn a_saved_strip_waits_for_the_kit_that_was_at_its_port_first() {
    const PORT: &str = "COM-FIRST";
    let (rig, ports) = app_with(PORT);
    ports.gate.open();
    rig.app.manage(LocalReconnect::default());
    let port = OnePort::new(PORT);
    let (kit, _) = open(&port.cables(strips_of(&rig.handle())), &KIT, PORT).unwrap();
    rig.seed(json!({ "ledStrips": [{
        "id": "strip-1", "enabled": true, "hardware": {}, "layout": calibration_for_tests(),
        "transport": { "kind": "serial", "portName": PORT }
    }] }));
    let connects = |by| -> SerialConnectionStatus {
        tauri::async_runtime::block_on(connect_port(&rig.handle(), PORT, by))
    };

    serial_watch_tick(&rig.handle(), &mut SerialWatch::default());
    rig.wait_for_rest();
    let registry = rig.app.state::<LocalOutputRegistry>();
    let last = registry.facts().serial.remove(PORT).expect("it was tried");
    assert_eq!(last.status.code, "CONNECT_IO_ERROR");
    for by in [ConnectedBy::Itself, ConnectedBy::Retry] {
        assert_eq!(connects(by).status.code, "CONNECT_IO_ERROR");
    }
    assert_eq!(ports.opened.load(Ordering::SeqCst), 0);

    drop(kit);
    assert!(connects(ConnectedBy::Itself).connected);
    rig.wait_for_rest();
}

#[test]
fn a_kit_at_one_of_several_ports_keeps_no_strip_from_the_others() {
    const PORT: &str = "COM-KIT-OF-THREE";
    let port = OnePort::new(PORT);
    let (kit, _) = open(&port.of_no_strip(), &KIT, PORT).unwrap();
    let ports = ["COM-LEFT", PORT, "COM-RIGHT"];
    let refused = Err("LED_OUTPUT_PORT_OPEN_FAILED");
    let strips = writer();
    let opened = strips.open_all(&ports).into_iter();
    let opened: Vec<_> = opened
        .map(|opened| opened.map_err(|failure| (failure.error.code, failure.late)))
        .collect();
    let late = Late::No;
    assert_eq!(
        opened,
        [Ok(()), Err(("LED_OUTPUT_PORT_OPEN_FAILED", late)), Ok(())]
    );
    assert_eq!(lights(&strips, &ports), [Ok(()), refused, Ok(())]);
    drop(kit);
    assert_eq!(lights(&strips, &ports), [Ok(()); 3]);
}

#[test]
fn a_strip_and_a_kit_that_come_at_once_are_never_both_let_in() {
    const PORT: &str = "COM-TIE";
    let port = OnePort::new(PORT);
    let inside = Arc::new(AtomicUsize::new(0));
    let both = Arc::new(AtomicUsize::new(0));
    let enters = |inside: &AtomicUsize, both: &AtomicUsize| {
        if inside.fetch_add(1, Ordering::SeqCst) > 0 {
            both.fetch_add(1, Ordering::SeqCst);
        }
        std::thread::yield_now();
        inside.fetch_sub(1, Ordering::SeqCst);
    };
    std::thread::scope(|scope| {
        scope.spawn(|| {
            for _ in 0..500 {
                if let Some(_hold) = PortHold::for_a_strip(PORT) {
                    enters(&inside, &both);
                }
            }
        });
        let cables = port.of_no_strip();
        for _ in 0..500 {
            if let Ok(_kit) = open(&cables, &KIT, PORT) {
                enters(&inside, &both);
            }
        }
    });
    assert_eq!(both.load(Ordering::SeqCst), 0);
}
