//! USB serial port enumeration, the connect and health-check commands, and the serial port watcher.
//! What is connected lives in `local_outputs::LocalOutputRegistry`.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use lights::driver::Usb;
use lights::drivers::lumasync::BOARDS;
use serde::Serialize;
use serialport::{available_ports, SerialPortInfo, SerialPortType};

use super::allowed_boards::{AllowedBoards, UsbBoard};
use super::device_handshake::{
    perform_handshake, probe_until_answered, FirmwareProbe, HandshakeError, HandshakePongResponse,
    SerialRoundTrip, TimedSerialPort, MAX_FW_MAJOR,
};
use super::led_output::{FirmwareProfile, WirePixelLayout, DEFAULT_SERIAL_BAUD, SERIAL_BAUD_RATES};
use super::lighting_mode::outputs::ConnectedBy;
use super::local_outputs::{self, LocalOutputRegistry, UsbOutputPlan};
use super::local_reconnect;
use super::port_gate::{Attempted, PortGates, PortHold, HELD_BY_A_KIT};
use super::status::CommandStatus;
use crate::lights::host::Plug;

const DEFAULT_CONNECT_BAUD_RATE: u32 = DEFAULT_SERIAL_BAUD;

/// Per-call read timeout on the serial port during the handshake round-trip.
/// Short enough that `TimedSerialPort` can poll tightly; the outer
/// `HANDSHAKE_ROUND_TRIP_TIMEOUT` governs the total window.
const HANDSHAKE_PORT_READ_TIMEOUT_MS: u64 = 50;

/// Total wall-clock budget for the PING → PONG round-trip.
///
/// Bumped from 1 000 ms to 2 000 ms to accommodate slower bootloaders and
/// older Nano variants. The post-open settle delay (`BOOTLOADER_SETTLE_DELAY_MS`)
/// consumes most of this window; the remaining budget covers the actual
/// round-trip which is typically < 5 ms on a healthy link.
const HANDSHAKE_ROUND_TRIP_TIMEOUT: Duration = Duration::from_millis(2_000);

/// What an Adalight board says when it starts, and once a second while nothing is sent to it.
const ADALIGHT_NAME: &[u8] = b"Ada";
/// Long enough to hear it said once more, should the first have been lost.
const LISTEN_FOR_NAME: Duration = Duration::from_secs(3);

/// The connect-time PING's window. Short because every silent device — every
/// Adalight sketch — pays it on every connect; a LumaSync firmware answers in
/// about 12 ms once the settle is over.
const CONNECT_HANDSHAKE_TIMEOUT: Duration = Duration::from_millis(250);

/// The window for a port no strip is on yet, asked again every `CONNECT_HANDSHAKE_TIMEOUT`: what the
/// controller answers here picks the strip's firmware, and a board still booting must not pass for a
/// silent one. Paid once, when a strip is added.
const NEW_STRIP_HANDSHAKE_WINDOW: Duration = Duration::from_millis(2_000);

/// Whose controller a connect asks for its firmware.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Asking {
    /// Set up already: one PING, and the connect stands whatever comes of it.
    SavedStrip,
    /// Asked for this long. A port that fails meanwhile is a failed connect: taken for a silent
    /// board, it would start the strip on a firmware nobody asked it about.
    NewStrip(Duration),
}

impl Asking {
    fn window(self, listening: Listening) -> Duration {
        match self {
            Asking::SavedStrip => listening.ping,
            Asking::NewStrip(window) => window,
        }
    }
}

/// How long the device behind an open port is listened to.
#[derive(Clone, Copy, Debug)]
pub struct Listening {
    /// After each PING of a connect.
    pub ping: Duration,
    /// After the PING of a health check.
    pub check: Duration,
    /// For the name of an Adalight board.
    pub name: Duration,
}

impl Listening {
    pub const TO_A_DEVICE: Self = Self {
        ping: CONNECT_HANDSHAKE_TIMEOUT,
        check: HANDSHAKE_ROUND_TRIP_TIMEOUT,
        name: LISTEN_FOR_NAME,
    };

    /// To a fake that never says a word.
    #[cfg(test)]
    pub const TO_NOBODY: Self = Self {
        ping: Duration::from_millis(10),
        check: Duration::from_millis(10),
        name: Duration::from_millis(10),
    };
}

/// Post-open settle delay before sending any bytes to the device — a PING
/// sent before the bootloader window closes is a guaranteed
/// `SERIAL_HEALTH_HANDSHAKE_TIMEOUT`. Must run inside `tokio::task::spawn_blocking`,
/// never on the IPC dispatcher thread. See docs/architecture/device-output.md.
pub(crate) const BOOTLOADER_SETTLE_DELAY_MS: u64 = 2_000;

/// Supported USB serial adapter VID:PID allowlist: the driver crate's list, by the name the rest of the
/// app and the documents know it. See docs/architecture/device-output.md for why an unrecognized port is
/// refused rather than opened.
const SUPPORTED_USB_DEVICE_ALLOWLIST: &[Usb] = BOARDS;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbPortMetadata {
    pub vid: u16,
    pub pid: u16,
    pub manufacturer: Option<String>,
    pub product: Option<String>,
    pub serial_number: Option<String>,
    /// The socket it is in, by its place in the USB tree. No window reads it.
    #[serde(skip)]
    pub location: Option<String>,
}

/// One enumerated serial port plus whether it matches the supported USB
/// adapter allowlist, or is a board the user allowed for a strip.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialPortDescriptor {
    pub name: String,
    pub kind: String,
    pub is_supported: bool,
    pub support_reason: String,
    pub usb: Option<UsbPortMetadata>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialPortListResponse {
    pub status: CommandStatus,
    pub ports: Vec<SerialPortDescriptor>,
}

/// A PONG the host accepted, as the frontend sees it. Advisory: nothing in Rust
/// switches profile or chip type from it; the window picks a new strip's profile by it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialFirmwareInfo {
    pub version: String,
    pub version_raw: u16,
    pub profile: FirmwareProfile,
    pub pixel_layout: WirePixelLayout,
}

impl SerialFirmwareInfo {
    fn from_pong(pong: &HandshakePongResponse) -> Self {
        Self {
            version: pong.version_string(),
            version_raw: pong.firmware_version,
            profile: pong.firmware_profile,
            pixel_layout: pong.pixel_layout,
        }
    }
}

/// What a connect came to. The registry holds what stays of it (`SerialOutputStatus`).
#[derive(Clone)]
pub struct SerialConnectionStatus {
    /// The port that was opened — `Some` exactly when `connected` is true.
    pub port_name: Option<String>,
    pub connected: bool,
    pub status: CommandStatus,
    pub updated_at_unix_ms: u128,
    /// The PONG answered to the connect-time PING. `None` for a device that
    /// stayed silent or answered garbage, which still connects.
    pub firmware: Option<SerialFirmwareInfo>,
}

impl SerialConnectionStatus {
    /// The port serial output may be written to: the recorded one, and only
    /// while connected.
    pub fn output_port(&self) -> Option<&str> {
        self.port_name.as_deref().filter(|_| self.connected)
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthStepResult {
    pub step: String,
    pub pass: bool,
    pub code: String,
    pub message: String,
    pub details: Option<String>,
}

/// Full outcome of `run_serial_health_check`: pass/fail per step, plus
/// round-trip and firmware metadata on a successful handshake.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthCheckResult {
    pub pass: bool,
    pub steps: Vec<HealthStepResult>,
    pub checked_at_unix_ms: u128,
    /// Round-trip latency of the handshake in milliseconds.
    /// Populated only when the HANDSHAKE step completes successfully.
    pub round_trip_ms: Option<u32>,
    /// Firmware version string as reported by the device (e.g. `"1.4"`).
    /// Populated only on a successful handshake.
    pub firmware_version: Option<String>,
    /// Firmware profile **advertised by the device** in the PONG profile byte.
    ///
    /// Distinct from `ShellState.firmwareProfile` (user-selected encoder).
    /// The Settings UI compares the two so the dropdown can disable the
    /// incompatible option.
    /// Populated only on a successful handshake.
    pub advertised_firmware_profile: Option<FirmwareProfile>,
    /// The whole accepted PONG, pixel layout included.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub firmware: Option<SerialFirmwareInfo>,
}

impl HealthCheckResult {
    /// A check that stopped at the last of `steps`, with no handshake data.
    fn failed(steps: Vec<HealthStepResult>) -> Self {
        Self {
            pass: false,
            steps,
            checked_at_unix_ms: now_unix_ms(),
            round_trip_ms: None,
            firmware_version: None,
            advertised_firmware_profile: None,
            firmware: None,
        }
    }
}

/// List every serial port the OS can see, flagging which ones match the
/// supported USB adapter allowlist.
// Off the main thread: enumeration walks the OS device tree and can stall.
#[tauri::command]
pub async fn list_serial_ports<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<SerialPortListResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        let allowed = AllowedBoards::saved(&app);
        list_serial_ports_blocking(&app.state::<SerialPortAccess>(), &allowed)
    })
    .await
    .unwrap_or_else(|error| {
        Err(format!(
            "LIST_PORTS_FAILED: Serial port enumeration did not complete ({error})"
        ))
    })
}

fn list_serial_ports_blocking(
    port_access: &SerialPortAccess,
    allowed: &AllowedBoards,
) -> Result<SerialPortListResponse, String> {
    let ports = port_access.available_ports().map_err(|error| {
        format!("LIST_PORTS_FAILED: Could not enumerate serial ports ({error})")
    })?;

    Ok(SerialPortListResponse {
        status: command_status("LIST_PORTS_OK", "Serial ports listed successfully.", None),
        ports: listed_ports(ports, allowed),
    })
}

/// The ports the UI is shown, each flagged against the allowlist and `allowed`. Connect and
/// the health check reach `open()` only through `admit_port`, which reads this
/// same listing, so nothing is opened that the list would not offer.
fn listed_ports(ports: Vec<SerialPortInfo>, allowed: &AllowedBoards) -> Vec<SerialPortDescriptor> {
    ports
        .into_iter()
        // macOS exposes every USB serial device under both /dev/cu.* (call-out,
        // non-blocking, correct for data) and /dev/tty.* (blocking, requires DCD
        // signal that CH340/FTDI/CP2102 don't assert). The tty.* sibling is
        // meaningless for LumaSync — exposing it leads to false-positive pairing
        // where port open() succeeds but data flow silently fails (real incident
        // on 2026-04-26 where tty.* pairing produced "Connect and verify Pass"
        // followed by handshake timeout). Filter tty.* siblings out of
        // enumeration on macOS only; Linux and Windows are not affected.
        .filter(|p| !is_macos_tty_path(&p.port_name))
        .map(|port| describe_port(port, allowed))
        .collect()
}

impl SerialPortDescriptor {
    pub(crate) fn plug(&self) -> Option<Plug> {
        let usb = self.usb.as_ref()?;
        Some(Plug {
            vid: usb.vid,
            pid: usb.pid,
            serial: usb.serial_number.clone(),
            location: usb.location.clone(),
        })
    }
}

/// A yes counts for a USB board alone: no other kind of port asks `allowed`.
fn describe_port(port: SerialPortInfo, allowed: &AllowedBoards) -> SerialPortDescriptor {
    let name = port.port_name;

    match port.port_type {
        SerialPortType::UsbPort(usb_info) => {
            let is_known = is_supported_usb(usb_info.vid, usb_info.pid);
            let plug = Plug {
                vid: usb_info.vid,
                pid: usb_info.pid,
                serial: usb_info.serial_number.clone(),
                location: usb_info.location.as_ref().map(ToString::to_string),
            };
            let is_supported = is_known || allowed.allow(&name, &plug);
            let support_reason = if is_known {
                "Supported USB serial adapter".to_string()
            } else if is_supported {
                "USB device the user allowed for a strip".to_string()
            } else {
                format!(
                    "Unsupported USB device (VID: {:04X}, PID: {:04X})",
                    usb_info.vid, usb_info.pid
                )
            };

            SerialPortDescriptor {
                name,
                kind: "usb".to_string(),
                is_supported,
                support_reason,
                usb: Some(UsbPortMetadata {
                    vid: usb_info.vid,
                    pid: usb_info.pid,
                    manufacturer: usb_info.manufacturer,
                    product: usb_info.product,
                    serial_number: usb_info.serial_number,
                    location: plug.location,
                }),
            }
        }
        SerialPortType::PciPort => SerialPortDescriptor {
            name,
            kind: "pci".to_string(),
            is_supported: false,
            support_reason: "Non-USB serial port (out of current support scope)".to_string(),
            usb: None,
        },
        SerialPortType::BluetoothPort => SerialPortDescriptor {
            name,
            kind: "bluetooth".to_string(),
            is_supported: false,
            support_reason: "Bluetooth serial is not supported in this phase".to_string(),
            usb: None,
        },
        SerialPortType::Unknown => SerialPortDescriptor {
            name,
            kind: "unknown".to_string(),
            is_supported: false,
            support_reason: "Unknown serial port type".to_string(),
            usb: None,
        },
    }
}

/// Why `admit_port` refused a name. The variant only chooses the message; the
/// code is `PORT_NOT_FOUND` or `PORT_UNSUPPORTED`.
#[derive(Debug, PartialEq, Eq)]
enum PortRefusal {
    NotFound,
    /// The macOS `/dev/tty.*` sibling of a call-out device: it opens, then
    /// stalls on DCD. Carries the `/dev/cu.*` path that works.
    MacosTtySibling {
        call_out: String,
    },
    UnsupportedUsb {
        vid: u16,
        pid: u16,
    },
    /// Bluetooth, PCI, or an unknown port type.
    NotUsb,
}

impl PortRefusal {
    fn code(&self) -> &'static str {
        match self {
            PortRefusal::NotFound => "PORT_NOT_FOUND",
            _ => "PORT_UNSUPPORTED",
        }
    }

    fn details(&self) -> Option<String> {
        match self {
            PortRefusal::MacosTtySibling { call_out } => Some(format!("use {call_out:?}")),
            PortRefusal::UnsupportedUsb { vid, pid } => {
                Some(format!("VID={vid:04X}, PID={pid:04X}"))
            }
            PortRefusal::NotFound | PortRefusal::NotUsb => None,
        }
    }
}

const MACOS_TTY_REFUSED: &str = "macOS /dev/tty.* serial paths wait on a carrier signal USB adapters never raise; use the /dev/cu.* path.";

/// Admits `port_name` only when `listed_ports` shows it as supported. This is
/// the one gate between a name — picked, persisted as `lastSuccessfulPort`, or
/// sent over IPC directly — and `open()`.
fn admit_port(
    ports: Vec<SerialPortInfo>,
    port_name: &str,
    allowed: &AllowedBoards,
) -> Result<SerialPortDescriptor, PortRefusal> {
    if is_macos_tty_path(port_name) {
        let enumerated = ports.iter().any(|port| port.port_name == port_name);
        return Err(if enumerated {
            PortRefusal::MacosTtySibling {
                call_out: port_name.replacen("/dev/tty.", "/dev/cu.", 1),
            }
        } else {
            PortRefusal::NotFound
        });
    }

    let descriptor = listed_ports(ports, allowed)
        .into_iter()
        .find(|port| port.name == port_name)
        .ok_or(PortRefusal::NotFound)?;

    let there = descriptor.usb.as_ref().map(|usb| Plug {
        vid: usb.vid,
        pid: usb.pid,
        serial: usb.serial_number.clone(),
        location: usb.location.clone(),
    });
    if descriptor.is_supported && !allowed.asked_about_another(port_name, there.as_ref()) {
        return Ok(descriptor);
    }
    Err(match descriptor.usb {
        Some(usb) => PortRefusal::UnsupportedUsb {
            vid: usb.vid,
            pid: usb.pid,
        },
        None => PortRefusal::NotUsb,
    })
}

/// A settled port handle, handed back for the PING/PONG round-trip.
pub type SettledPort = Box<dyn SerialRoundTrip + Send>;

/// Enumeration and the open behind connect and the health check, behind a
/// seam so the IPC tests can drive `admit_port` with a synthetic inventory,
/// see whether `open()` was ever reached, and script what the device answers.
/// Production uses `SystemSerialPortIo`.
pub trait SerialPortIo: Send + Sync {
    fn available_ports(&self) -> serialport::Result<Vec<SerialPortInfo>>;
    /// Opens `port_name` at the connect baud and waits out the bootloader.
    /// The handshake runs on the returned handle: reopening would assert DTR
    /// and reset the board again. Blocks for ~2 s; call it on the blocking pool.
    fn open_and_settle(&self, port_name: &str) -> serialport::Result<SettledPort>;
    /// The same at `baud`. An inventory without real ports opens alike at every speed.
    fn open_and_settle_at(&self, port_name: &str, _baud: u32) -> serialport::Result<SettledPort> {
        self.open_and_settle(port_name)
    }
    fn listening(&self) -> Listening {
        Listening::TO_A_DEVICE
    }
}

struct SystemSerialPortIo;

impl SerialPortIo for SystemSerialPortIo {
    fn available_ports(&self) -> serialport::Result<Vec<SerialPortInfo>> {
        available_ports()
    }

    fn open_and_settle(&self, port_name: &str) -> serialport::Result<SettledPort> {
        self.open_and_settle_at(port_name, DEFAULT_CONNECT_BAUD_RATE)
    }

    fn open_and_settle_at(&self, port_name: &str, baud: u32) -> serialport::Result<SettledPort> {
        // A short per-read timeout: `TimedSerialPort` polls against its own
        // round-trip deadline, which a long one would overrun.
        let port = open_port(
            port_name,
            baud,
            Duration::from_millis(HANDSHAKE_PORT_READ_TIMEOUT_MS),
        )?;
        // Opening asserts DTR, which auto-resets Arduino-class boards; the
        // bootloader owns the bus for ~1.5–2 s. See `BOOTLOADER_SETTLE_DELAY_MS`.
        std::thread::sleep(Duration::from_millis(BOOTLOADER_SETTLE_DELAY_MS));
        Ok(Box::new(TimedSerialPort::new(port)))
    }
}

/// Tauri-managed serial port inventory behind listing and connect.
#[derive(Clone)]
pub struct SerialPortAccess {
    io: Arc<dyn SerialPortIo>,
    gates: Arc<PortGates>,
    new_strip_window: Duration,
}

impl Default for SerialPortAccess {
    fn default() -> Self {
        Self {
            io: Arc::new(SystemSerialPortIo),
            gates: Arc::default(),
            new_strip_window: NEW_STRIP_HANDSHAKE_WINDOW,
        }
    }
}

impl SerialPortAccess {
    /// Asks a new strip's board once: a fake that answers nothing would cost every test the window.
    #[cfg(test)]
    pub fn from_io(io: Arc<dyn SerialPortIo>) -> Self {
        Self {
            io,
            gates: Arc::default(),
            new_strip_window: CONNECT_HANDSHAKE_TIMEOUT,
        }
    }

    #[cfg(test)]
    pub fn asking_new_strips_for(mut self, window: Duration) -> Self {
        self.new_strip_window = window;
        self
    }

    fn available_ports(&self) -> serialport::Result<Vec<SerialPortInfo>> {
        self.io.available_ports()
    }

    fn io(&self) -> Arc<dyn SerialPortIo> {
        Arc::clone(&self.io)
    }
}

// ---------------------------------------------------------------------------
// Connecting a port
//
// IMPORTANT: `attempt_connect` is `async fn` and routes the heavy serial I/O —
// `available_ports()`, `serialport::open()`, the AVR bootloader settle sleep
// (`BOOTLOADER_SETTLE_DELAY_MS`, ~2 s) — through `tokio::task::spawn_blocking`
// so it runs on the blocking pool. If those steps execute on the Tauri IPC
// dispatcher thread the entire app stalls for ~2 s on every connect attempt
// (every other command, every emit, every UI re-render queues behind the
// blocking sleep). This regression was reported by users on v1.5.0-rc as
// "Run Health Check freezes the app and the network panel for 4 seconds".
// ---------------------------------------------------------------------------

/// Internal outcome of the blocking portion of a connect.
///
/// Carried back from the worker thread to the async front, where the registry is written.
enum ConnectOutcome {
    Connected {
        status: SerialConnectionStatus,
    },
    Failed {
        status: SerialConnectionStatus,
        /// The port passed admission. A refused name is never recorded: it came straight from IPC.
        admitted: bool,
    },
}

/// Connects `port_name` for the saved strip on it, in its turn: records and announces the answer, then lets
/// the lighting react to a strip that is there. A caller that joins an attempt under way gets its answer once
/// that is recorded.
pub(crate) async fn connect_port<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    port_name: &str,
    by: ConnectedBy,
) -> SerialConnectionStatus {
    connect_port_with(app, port_name, by, None).await
}

/// `connect_port` as one of `launch`'s: the lighting hears of a strip once the others have answered too.
pub(crate) async fn connect_port_with<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    port_name: &str,
    by: ConnectedBy,
    launch: Option<local_reconnect::OneOfTheLaunch>,
) -> SerialConnectionStatus {
    use tauri::Manager;
    let port_access = app.state::<SerialPortAccess>();
    let mut opened = false;
    let status = port_access
        .gates
        .connect(port_name, async {
            opened = true;
            attempt_connect(app, port_name, &port_access, MadeFor::SavedStrip, None).await
        })
        .await;
    if let Some(launch) = launch {
        launch.answered(status.connected).await;
    }
    if opened && status.connected {
        // A forget that came just before the port was recorded found nothing connected to let go of.
        if !local_reconnect::is_wanted(app, port_name) {
            // What it came to is logged there.
            let _ = local_outputs::disconnect_serial_with(app, port_name).await;
            return no_longer_saved(port_name);
        }
        super::lighting_mode::outputs::output_connected(
            app,
            &UsbOutputPlan::Serial(port_name.to_string()),
            by,
        );
    }
    status
}

/// Opens `port_name` for a light that is still to be saved on it, and asks what is on it. The lighting does
/// not hear of it yet: it would light a strip nobody knows anything of. `allowed` is the board the user said
/// is their strip; with another one on the port by now it is refused.
pub(crate) async fn open_for_a_new_light<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    port_name: &str,
    allowed: Option<UsbBoard>,
) -> SerialConnectionStatus {
    use tauri::Manager;
    let port_access = app.state::<SerialPortAccess>();
    port_access
        .gates
        .connect(
            port_name,
            attempt_connect(app, port_name, &port_access, MadeFor::NewLight, allowed),
        )
        .await
}

fn no_longer_saved(port_name: &str) -> SerialConnectionStatus {
    failed_connect_status(
        port_name,
        "DISCONNECTED",
        "The strip on the port is forgotten, moved or switched off by now.",
        None,
    )
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum MadeFor {
    /// The connect ends with the strip.
    SavedStrip,
    NewLight,
}

async fn attempt_connect<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    port_name: &str,
    port_access: &SerialPortAccess,
    made_for: MadeFor,
    board: Option<UsbBoard>,
) -> Attempted {
    use tauri::Manager;
    let registry = app.state::<LocalOutputRegistry>();
    let io = port_access.io();
    let is_over = || made_for == MadeFor::SavedStrip && !local_reconnect::is_wanted(app, port_name);
    if is_over() {
        return Attempted::Dropped(no_longer_saved(port_name));
    }
    let asking = if local_reconnect::is_saved(app, port_name) {
        Asking::SavedStrip
    } else {
        Asking::NewStrip(port_access.new_strip_window)
    };
    // Until the answer is recorded: a kit that looks after that finds the strip connected.
    let Some(_hold) = PortHold::for_a_strip(port_name) else {
        let status = failed_connect_status(port_name, "CONNECT_IO_ERROR", HELD_BY_A_KIT, None);
        local_outputs::announce(app, registry.serial_failed(Some(port_name), status.clone()));
        return Attempted::Answered(status);
    };
    let connecting = registry.connect_started(port_name);
    crate::lights::note_changed(app);
    let port_name_for_blocking = port_name.to_string();
    let allowed = AllowedBoards::saved(app).and_asked(port_name, board);
    let outcome = tokio::task::spawn_blocking(move || {
        connect_port_blocking(io.as_ref(), port_name_for_blocking, asking, &allowed)
    })
    .await
    .unwrap_or_else(|join_error| ConnectOutcome::Failed {
        status: failed_connect_status(
            port_name,
            "CONNECT_FAILED",
            "Serial connect worker terminated unexpectedly.",
            Some(join_error.to_string()),
        ),
        admitted: false,
    });

    // The open and its settle take two seconds, in which the strip can be forgotten, moved or switched off.
    if is_over() {
        drop(connecting);
        crate::lights::note_changed(app);
        return Attempted::Dropped(no_longer_saved(port_name));
    }

    let (status, snapshot) = match outcome {
        ConnectOutcome::Connected { status } => {
            let snapshot = registry.serial_connected(status.clone());
            (status, snapshot)
        }
        ConnectOutcome::Failed { status, admitted } => {
            let admitted_port = admitted.then_some(port_name);
            if !admitted {
                registry.connect_refused(port_name, &status.status.code);
            }
            let snapshot = registry.serial_failed(admitted_port, status.clone());
            (status, snapshot)
        }
    };
    local_outputs::announce(app, snapshot);
    Attempted::Answered(status)
}

/// Synchronous core of a connect, run on the blocking pool.
///
/// Performs every operation that may block for a non-trivial amount of time:
///   - `available_ports()` (USB enumeration; up to ~50 ms on Windows).
///   - `serialport::new(...).open()` (driver call; can stall on permission).
///   - `BOOTLOADER_SETTLE_DELAY_MS` (~2 s std::thread::sleep).
///   - the PING/PONG firmware probe.
fn connect_port_blocking(
    io: &dyn SerialPortIo,
    port_name: String,
    asking: Asking,
    allowed: &AllowedBoards,
) -> ConnectOutcome {
    let known_ports = match io.available_ports() {
        Ok(ports) => ports,
        Err(error) => {
            return ConnectOutcome::Failed {
                status: failed_connect_status(
                    &port_name,
                    "LIST_PORTS_FAILED",
                    "Connection check failed while reading available serial ports.",
                    Some(error.to_string()),
                ),
                admitted: false,
            };
        }
    };

    // Reject non-USB serial ports up-front — macOS phantom endpoints accept
    // open()/write() and go nowhere. See docs/architecture/device-output.md.
    if let Err(refusal) = admit_port(known_ports, &port_name, allowed) {
        let message = match &refusal {
            PortRefusal::NotFound => "Selected serial port is not available.",
            PortRefusal::MacosTtySibling { .. } => MACOS_TTY_REFUSED,
            PortRefusal::UnsupportedUsb { .. } => {
                "Selected USB serial adapter is not in the supported allowlist, or not the one that was allowed."
            }
            PortRefusal::NotUsb => {
                "Only USB serial adapters are supported (Bluetooth and PCI serial ports cannot drive LED strips)."
            }
        };
        return ConnectOutcome::Failed {
            status: failed_connect_status(&port_name, refusal.code(), message, refusal.details()),
            admitted: false,
        };
    }

    match io.open_and_settle(&port_name) {
        Ok(mut handle) => {
            let window = asking.window(io.listening());
            let probe = probe_until_answered(handle.as_mut(), io.listening().ping, window);
            // Released before connect returns; the output path opens its own
            // handle and settles again. See docs/architecture/device-output.md.
            drop(handle);
            if let (Asking::NewStrip(_), FirmwareProbe::PortFailed(reason)) = (asking, &probe) {
                log::warn!(
                    "[connect-port] {port_name} failed while a new strip's firmware was \
                     asked for: {reason}"
                );
                let gone = serialport::Error::new(serialport::ErrorKind::NoDevice, reason.as_str());
                return ConnectOutcome::Failed {
                    status: failed_connect_status(
                        &port_name,
                        connect_error_code(io, &port_name, &gone),
                        "Serial port was lost while its controller was asked for its firmware.",
                        Some(reason.clone()),
                    ),
                    admitted: true,
                };
            }
            let (firmware, details) = connect_firmware_outcome(&port_name, &probe, window);

            ConnectOutcome::Connected {
                status: SerialConnectionStatus {
                    port_name: Some(port_name),
                    connected: true,
                    status: command_status(
                        "CONNECT_OK",
                        "Serial port connection attempt succeeded.",
                        details,
                    ),
                    updated_at_unix_ms: now_unix_ms(),
                    firmware,
                },
            }
        }
        Err(error) => ConnectOutcome::Failed {
            status: failed_connect_status(
                &port_name,
                connect_error_code(io, &port_name, &error),
                "Serial port connection attempt failed.",
                Some(error.to_string()),
            ),
            admitted: true,
        },
    }
}

/// What connect reports about its probe. A silent or garbled device connects
/// exactly as it did before the probe existed: no firmware, no details. A saved
/// strip's port that failed under the probe connects too — it did open — with
/// the reason.
fn connect_firmware_outcome(
    port_name: &str,
    probe: &FirmwareProbe,
    window: Duration,
) -> (Option<SerialFirmwareInfo>, Option<String>) {
    match probe {
        FirmwareProbe::Answered(pong) => {
            log::info!(
                "[connect-port] firmware answered on {port_name}: v{} profile={:?} layout={:?}",
                pong.version_string(),
                pong.firmware_profile,
                pong.pixel_layout
            );
            let details = version_window_warning(pong);
            if let Some(warning) = &details {
                log::warn!("[connect-port] {warning}");
            }
            (Some(SerialFirmwareInfo::from_pong(pong)), details)
        }
        FirmwareProbe::Silent => {
            log::info!(
                "[connect-port] no PONG from {port_name} within {}ms — unknown firmware \
                 (Adalight or a pre-handshake sketch); connected without firmware info",
                window.as_millis()
            );
            (None, None)
        }
        FirmwareProbe::Garbled(error) => {
            log::info!(
                "[connect-port] unreadable reply from {port_name} ({error:?}) — unknown \
                 firmware; connected without firmware info"
            );
            (None, None)
        }
        FirmwareProbe::PortFailed(reason) => {
            log::warn!("[connect-port] {port_name} failed under the firmware probe: {reason}");
            (None, Some(format!("firmware probe: {reason}")))
        }
    }
}

/// `SERIAL_HEALTH_VERSION_MISMATCH` text for a PONG outside the host's window,
/// or `None` inside it. Streaming carries on either way.
fn version_window_warning(pong: &HandshakePongResponse) -> Option<String> {
    (!pong.is_version_supported()).then(|| {
        format!(
            "SERIAL_HEALTH_VERSION_MISMATCH: firmware {} is outside the 1.0–{MAX_FW_MAJOR}.x \
             versions this app knows; streaming LumaSync v1 frames anyway.",
            pong.version_string()
        )
    })
}

/// Run a multi-step health check on `port_name`.
///
/// Steps:
/// 1. `PORT_VISIBLE`    — port appears in the OS serial inventory.
/// 2. `PORT_SUPPORTED`  — VID:PID matches the allowlist.
/// 3. `CONNECT_AND_VERIFY` — port can be opened, at `baud_rate` or else at 115 200 baud.
/// 4. `HANDSHAKE`       — LumaSync v1 PING → PONG round-trip succeeded.
///    Firmware that does not speak it (Adalight, older sketches) fails this step.
///    With a `baud_rate`, `SPEED` takes its place: whether the board says its name at that speed.
///    One that is not in `SERIAL_BAUD_RATES` counts as none.
///
/// The command never throws; it always returns a `HealthCheckResult`.
///
/// IMPORTANT: this command is `async fn` and routes every blocking step
/// (`available_ports()`, `open()`, `BOOTLOADER_SETTLE_DELAY_MS` sleep, the
/// PING/PONG round-trip read) through `tokio::task::spawn_blocking` so the
/// Tauri IPC dispatcher stays free to service UI events, telemetry, and
/// other commands while the health check runs (~4 s end-to-end).
#[tauri::command]
pub async fn run_serial_health_check<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    port_name: String,
    baud_rate: Option<u32>,
) -> HealthCheckResult {
    use tauri::Manager;
    let speed = baud_rate.filter(|baud| SERIAL_BAUD_RATES.contains(baud));
    let port_access = app.state::<SerialPortAccess>();
    let io = port_access.io();
    let port = port_name.clone();
    let handle = app.clone();
    let result = port_access
        .gates
        .check(&port, async {
            tokio::task::spawn_blocking(move || {
                release_idle_writer(&handle, &port_name);
                let allowed = AllowedBoards::saved(&handle);
                run_serial_health_check_blocking(io.as_ref(), port_name, speed, &allowed)
            })
            .await
        })
        .await
        .unwrap_or_else(|join_error| {
            HealthCheckResult::failed(vec![HealthStepResult {
                step: "HEALTH_CHECK_WORKER".to_string(),
                pass: false,
                code: "SERIAL_HEALTH_WORKER_PANIC".to_string(),
                message: "Health check worker terminated unexpectedly.".to_string(),
                details: Some(join_error.to_string()),
            }])
        });
    // Not waited for: the runtime lock can be held for as long as a mode takes to start.
    tauri::async_runtime::spawn_blocking(move || hand_port_back(&app, &port));
    result
}

/// A mode started while the check held the port was refused it and runs without the strip, which is
/// still connected, so no connect follows to bring it in. The lighting is told as if one had.
fn hand_port_back<R: tauri::Runtime>(app: &tauri::AppHandle<R>, port_name: &str) {
    use super::lighting_mode::{snapshot::UsbHeldOutReason, LightingModeKind};
    use tauri::Manager;
    let Some(lighting) = app.try_state::<super::lighting_mode::LightingRuntimeState>() else {
        return;
    };
    let connected = app
        .state::<LocalOutputRegistry>()
        .connected_serial_ports()
        .iter()
        .any(|port| port == port_name);
    // `Deselected` is the user's word on a strip that came by itself, and stays.
    let deselected =
        lighting.snapshot.read().usb_held_out_reason == Some(UsbHeldOutReason::Deselected);
    let off =
        local_reconnect::is_saved(app, port_name) && !local_reconnect::is_wanted(app, port_name);
    if !connected
        || off
        || deselected
        || lighting.outputs.intent().kind == LightingModeKind::Off
        || lighting.drives_serial(port_name)
    {
        return;
    }
    super::lighting_mode::outputs::output_connected(
        app,
        &UsbOutputPlan::Serial(port_name.to_string()),
        ConnectedBy::User,
    );
}

/// The lighting keeps a strip's writer after Off, so that the next mode does not reset the board, and
/// the writer holds the port exclusively. A running mode's is left: its next frame would open the port
/// again, under the check.
fn release_idle_writer<R: tauri::Runtime>(app: &tauri::AppHandle<R>, port_name: &str) {
    use tauri::Manager;
    let Some(lighting) = app.try_state::<super::lighting_mode::LightingRuntimeState>() else {
        return;
    };
    if !lighting.drives_serial(port_name) {
        lighting.forget_serial_session(port_name);
    }
}

/// Synchronous core of `run_serial_health_check`, run on the blocking pool.
///
/// Performs the full 4-step probe (port enum → support gate → open + settle
/// → PING/PONG, or listening at `speed`). Total wall time on a healthy Arduino-class link is
/// ~`BOOTLOADER_SETTLE_DELAY_MS` (~2 s) plus the round-trip read window.
fn run_serial_health_check_blocking(
    io: &dyn SerialPortIo,
    port_name: String,
    speed: Option<u32>,
    allowed: &AllowedBoards,
) -> HealthCheckResult {
    let mut steps = Vec::new();

    // -----------------------------------------------------------------------
    // Step 1: PORT_VISIBLE
    // -----------------------------------------------------------------------
    let ports = match io.available_ports() {
        Ok(ports) => ports,
        Err(error) => {
            steps.push(HealthStepResult {
                step: "PORT_VISIBLE".to_string(),
                pass: false,
                code: "LIST_PORTS_FAILED".to_string(),
                message: "Could not read serial ports for health check.".to_string(),
                details: Some(error.to_string()),
            });
            return HealthCheckResult::failed(steps);
        }
    };

    // Same gate as connect: a name the listing would not offer as supported
    // (including a macOS `/dev/tty.*` sibling) is never opened.
    let admission = admit_port(ports, &port_name, allowed);
    if matches!(admission, Err(PortRefusal::NotFound)) {
        steps.push(HealthStepResult {
            step: "PORT_VISIBLE".to_string(),
            pass: false,
            code: "PORT_NOT_FOUND".to_string(),
            message: "Selected serial port is not visible.".to_string(),
            details: Some("Refresh ports and verify cable connection.".to_string()),
        });
        return HealthCheckResult::failed(steps);
    }
    steps.push(HealthStepResult {
        step: "PORT_VISIBLE".to_string(),
        pass: true,
        code: "PORT_VISIBLE".to_string(),
        message: "Port is visible in serial inventory.".to_string(),
        details: None,
    });

    // -----------------------------------------------------------------------
    // Step 2: PORT_SUPPORTED
    // -----------------------------------------------------------------------
    let refusal = match admission {
        Ok(descriptor) => {
            steps.push(HealthStepResult {
                step: "PORT_SUPPORTED".to_string(),
                pass: true,
                code: "PORT_SUPPORTED".to_string(),
                message: "Port matches supported USB adapter allowlist.".to_string(),
                details: descriptor
                    .usb
                    .map(|usb| format!("VID={:04X}, PID={:04X}", usb.vid, usb.pid)),
            });
            None
        }
        Err(refusal) => Some(refusal),
    };
    if let Some(refusal) = refusal {
        let message = match &refusal {
            PortRefusal::MacosTtySibling { .. } => MACOS_TTY_REFUSED,
            PortRefusal::UnsupportedUsb { .. } => {
                "Port is visible but not in supported adapter allowlist."
            }
            PortRefusal::NotUsb | PortRefusal::NotFound => {
                "Only supported USB serial adapters are eligible."
            }
        };
        steps.push(HealthStepResult {
            step: "PORT_SUPPORTED".to_string(),
            pass: false,
            code: "PORT_UNSUPPORTED".to_string(),
            message: message.to_string(),
            details: refusal.details(),
        });
        return HealthCheckResult::failed(steps);
    }

    // -----------------------------------------------------------------------
    // Step 3: CONNECT_AND_VERIFY — open the port and wait out the bootloader
    // (inside `open_and_settle`), on the blocking pool, never the IPC thread.
    // -----------------------------------------------------------------------
    let hold = PortHold::for_a_strip(&port_name);
    let opened = match (&hold, speed) {
        (None, _) => Err(serialport::Error::new(
            serialport::ErrorKind::NoDevice,
            HELD_BY_A_KIT,
        )),
        (Some(_), Some(baud)) => io.open_and_settle_at(&port_name, baud),
        (Some(_), None) => io.open_and_settle(&port_name),
    };
    let mut port_handle = match opened {
        Ok(handle) => {
            steps.push(HealthStepResult {
                step: "CONNECT_AND_VERIFY".to_string(),
                pass: true,
                code: "CONNECT_OK".to_string(),
                message: "Port opened successfully.".to_string(),
                details: None,
            });
            handle
        }
        Err(error) => {
            steps.push(HealthStepResult {
                step: "CONNECT_AND_VERIFY".to_string(),
                pass: false,
                code: connect_error_code(io, &port_name, &error).to_string(),
                message: "Could not open serial port for health check.".to_string(),
                details: Some(error.to_string()),
            });
            return HealthCheckResult::failed(steps);
        }
    };

    // -----------------------------------------------------------------------
    // Step 4 at a speed: SPEED — listen for the name of an Adalight board,
    // which never answers a PING.
    // -----------------------------------------------------------------------
    if let Some(baud) = speed {
        let heard = says_its_name(port_handle.as_mut(), io.listening().name);
        log::info!("[health-check] {port_name} at {baud} baud: heard={heard:?}");
        steps.push(speed_step(heard));
        return HealthCheckResult {
            pass: steps.iter().all(|step| step.pass),
            ..HealthCheckResult::failed(steps)
        };
    }

    // -----------------------------------------------------------------------
    // Step 4: HANDSHAKE — LumaSync v1 PING → PONG round-trip
    //
    // Non-LumaSync firmware fails here. The step is non-fatal (pass=false) so
    // the UI can explain it without blocking the user from using the port with
    // the Adalight profile.
    // -----------------------------------------------------------------------
    let handshake = perform_handshake(port_handle.as_mut(), io.listening().check);
    if let Err(error) = &handshake {
        log::warn!("[health-check] no valid PONG from {port_name}: {error:?}");
    }
    let verdict = handshake_verdict(handshake);
    steps.push(verdict.step);
    let pass = steps.iter().all(|s| s.pass);
    let pong = verdict.pong;
    HealthCheckResult {
        pass,
        steps,
        checked_at_unix_ms: now_unix_ms(),
        round_trip_ms: verdict.round_trip_ms,
        firmware_version: pong.as_ref().map(HandshakePongResponse::version_string),
        advertised_firmware_profile: pong.as_ref().map(|pong| pong.firmware_profile),
        firmware: pong.as_ref().map(SerialFirmwareInfo::from_pong),
    }
}

/// Whether an Adalight board is heard within `timeout`. At another speed than the board's its name
/// arrives as other bytes.
fn says_its_name(
    port: &mut (dyn SerialRoundTrip + Send),
    timeout: Duration,
) -> std::io::Result<bool> {
    let deadline = Instant::now() + timeout;
    let mut heard = Vec::new();
    let mut chunk = [0u8; 64];
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Ok(false);
        }
        let read = port.read_with_timeout(&mut chunk, left)?;
        heard.extend_from_slice(&chunk[..read]);
        if heard
            .windows(ADALIGHT_NAME.len())
            .any(|bytes| bytes == ADALIGHT_NAME)
        {
            return Ok(true);
        }
        // Its start may be the end of what has come so far.
        heard.drain(..heard.len().saturating_sub(ADALIGHT_NAME.len() - 1));
    }
}

/// The SPEED step: whether the board was heard at the speed it was opened at. Both answers pass, as
/// many sketches never say a word; the frontend must not show the silent one as a strip that works.
fn speed_step(heard: std::io::Result<bool>) -> HealthStepResult {
    let (pass, code, message, details) = match heard {
        Ok(true) => (
            true,
            "SERIAL_SPEED_CONFIRMED",
            "The controller answered at this speed.",
            None,
        ),
        Ok(false) => (
            true,
            "SERIAL_SPEED_UNCONFIRMED",
            "Nothing was heard from the controller at this speed.",
            None,
        ),
        Err(error) => (
            false,
            "SERIAL_HEALTH_IO_ERROR",
            "The serial port reported an error.",
            Some(error.to_string()),
        ),
    };
    HealthStepResult {
        step: "SPEED".to_string(),
        pass,
        code: code.to_string(),
        message: message.to_string(),
        details,
    }
}

/// The HANDSHAKE step and the handshake data it lets the result carry.
struct HandshakeVerdict {
    step: HealthStepResult,
    round_trip_ms: Option<u32>,
    pong: Option<HandshakePongResponse>,
}

/// A PONG outside the version window still passes, with
/// `SERIAL_HEALTH_VERSION_MISMATCH` as a warning: streaming continues, so
/// failing the check would claim a fault the strip does not show.
fn handshake_verdict(
    result: Result<(HandshakePongResponse, u32), HandshakeError>,
) -> HandshakeVerdict {
    match result {
        Ok((response, elapsed_ms)) => {
            let (code, message) = match version_window_warning(&response) {
                Some(warning) => ("SERIAL_HEALTH_VERSION_MISMATCH", warning),
                None => (
                    "SERIAL_HEALTH_OK",
                    format!(
                        "Handshake succeeded: firmware {} ({:?}, {:?} pixels), round-trip {}ms.",
                        response.version_string(),
                        response.firmware_profile,
                        response.pixel_layout,
                        elapsed_ms
                    ),
                ),
            };
            HandshakeVerdict {
                step: HealthStepResult {
                    step: "HANDSHAKE".to_string(),
                    pass: true,
                    code: code.to_string(),
                    message,
                    details: Some(format!("round_trip_ms={elapsed_ms}")),
                },
                round_trip_ms: Some(elapsed_ms),
                pong: Some(response),
            }
        }
        Err(err) => {
            let (message, hint) = handshake_error_ui_message(&err);
            HandshakeVerdict {
                step: HealthStepResult {
                    step: "HANDSHAKE".to_string(),
                    pass: false,
                    code: err.as_status_code().to_string(),
                    message,
                    details: Some(hint),
                },
                round_trip_ms: None,
                pong: None,
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

pub(crate) fn is_supported_usb(vid: u16, pid: u16) -> bool {
    SUPPORTED_USB_DEVICE_ALLOWLIST
        .iter()
        .any(|allowed| allowed.vid == vid && allowed.pid == pid)
}

/// A chip with USB of its own reads nothing while DTR is low, and behind a USB-to-serial chip a high one
/// resets the board. What nobody knows is taken for the first kind.
fn raises_lines(vid: u16, pid: u16) -> bool {
    let known = BOARDS
        .iter()
        .find(|board| (board.vid, board.pid) == (vid, pid));
    known.is_none_or(|board| board.dtr)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Line {
    Dtr,
    Rts,
}

/// Every open of a strip's port.
pub(crate) fn open_port(
    port_name: &str,
    baud: u32,
    timeout: Duration,
) -> serialport::Result<Box<dyn serialport::SerialPort>> {
    let open = || serialport::new(port_name, baud).timeout(timeout).open();
    let raise = |port: &mut Box<dyn serialport::SerialPort>, line| {
        let raised = match line {
            Line::Dtr => port.write_data_terminal_ready(true),
            Line::Rts => port.write_request_to_send(true),
        };
        if let Err(error) = raised {
            log::debug!("[serial] {line:?} of {port_name} was not raised: {error}");
        }
    };
    open_and_raise(port_name, open, available_ports, raise)
}

/// Windows opens a port with both lines low, every other system with both high. The listing is asked for only
/// once the port is open: a pulled strip is tried again and again, on the one thread that opens.
fn open_and_raise<P>(
    port_name: &str,
    open: impl FnOnce() -> serialport::Result<P>,
    listed: impl FnOnce() -> serialport::Result<Vec<SerialPortInfo>>,
    mut raise: impl FnMut(&mut P, Line),
) -> serialport::Result<P> {
    let mut port = open()?;
    if !cfg!(windows) {
        return Ok(port);
    }
    let ports = listed().unwrap_or_default();
    let on_it = ports.into_iter().find(|port| port.port_name == port_name);
    if let Some(SerialPortType::UsbPort(usb)) = on_it.map(|port| port.port_type) {
        if raises_lines(usb.vid, usb.pid) {
            raise(&mut port, Line::Dtr);
            raise(&mut port, Line::Rts);
        }
    }
    Ok(port)
}

/// Returns `true` for paths that should be suppressed from enumeration on macOS
/// — the `/dev/tty.*` sibling of a `/dev/cu.*` port stalls on DCD instead of
/// failing outright. See docs/architecture/device-output.md. No-op on
/// Linux/Windows.
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
pub(crate) fn is_macos_tty_path(name: &str) -> bool {
    #[cfg(target_os = "macos")]
    {
        name.starts_with("/dev/tty.")
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// serialport answers `NoDevice` both for a port that is gone and for one another program holds
/// (Windows' "access denied", `EBUSY`, a failed `flock`); the listing tells them apart.
fn connect_error_code(
    io: &dyn SerialPortIo,
    port_name: &str,
    error: &serialport::Error,
) -> &'static str {
    let still_listed = || {
        io.available_ports()
            .map_or(true, |ports| ports.iter().any(|p| p.port_name == port_name))
    };
    match error.kind() {
        // The macOS CH340 driver can wedge — after the app was killed mid-stream, or after rapid
        // open/close — and then refuses every open's termios setup with EINVAL until the cable is
        // re-plugged. serialport keeps no errno, only nix's fixed description for it.
        serialport::ErrorKind::Unknown if error.description == "Invalid argument" => {
            "CONNECT_REPLUG_REQUIRED"
        }
        serialport::ErrorKind::NoDevice if still_listed() => "CONNECT_IO_ERROR",
        serialport::ErrorKind::NoDevice => "PORT_NOT_FOUND",
        serialport::ErrorKind::InvalidInput => "CONNECT_INVALID_INPUT",
        serialport::ErrorKind::Io(std::io::ErrorKind::PermissionDenied) => {
            "CONNECT_PERMISSION_DENIED"
        }
        serialport::ErrorKind::Io(std::io::ErrorKind::TimedOut) => "CONNECT_TIMEOUT",
        serialport::ErrorKind::Io(_) => "CONNECT_IO_ERROR",
        _ => "CONNECT_FAILED",
    }
}

/// Map a `HandshakeError` to a user-facing (message, hint) pair.
fn handshake_error_ui_message(err: &HandshakeError) -> (String, String) {
    match err {
        HandshakeError::TooShort => (
            "Handshake timed out: no response from firmware within 2 s.".to_string(),
            "If using non-LumaSync firmware, switch to the Adalight profile in Device settings."
                .to_string(),
        ),
        HandshakeError::BadMagic => (
            "Handshake failed: unexpected magic bytes in response.".to_string(),
            "Check baud rate and cable integrity. Non-LumaSync firmware will not respond to PING."
                .to_string(),
        ),
        HandshakeError::WrongOpcode => (
            "Handshake failed: wrong opcode in firmware response.".to_string(),
            "Firmware may be running an older protocol version.".to_string(),
        ),
        HandshakeError::BadChecksum => (
            "Handshake failed: checksum mismatch in PONG frame.".to_string(),
            "Possible cable noise or a firmware bug. Try a different USB cable.".to_string(),
        ),
        HandshakeError::UnknownProfile => (
            "Handshake failed: firmware advertised an unknown profile byte.".to_string(),
            "Upgrade firmware or select a compatible profile in Device settings.".to_string(),
        ),
        HandshakeError::UnknownPixelLayout => (
            "Handshake failed: firmware advertised an unknown pixel layout.".to_string(),
            "Upgrade firmware; this app knows RGB and RGBW pixels under LumaSync v1.".to_string(),
        ),
        HandshakeError::Io(reason) => (
            "Handshake failed: the serial port reported an error.".to_string(),
            reason.clone(),
        ),
    }
}

// Not `CommandStatus::new`: `verify:shell-contracts` harvests the serial wire
// union from `command_status("CODE"` literals here and in `local_outputs.rs`.
pub fn command_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus {
        code: code.to_string(),
        message: message.to_string(),
        details,
    }
}

/// Status for a connect that did not end with an open port. It never carries
/// the attempted name as `port_name`: an echoed name reads as the connected
/// port to the frontend, and before `apply_mode_change` also required
/// `connected` it was opened by the next mode change — past the allowlist. See
/// docs/architecture/device-output.md. The name goes in `details` instead.
pub(crate) fn failed_connect_status(
    attempted_port: &str,
    code: &str,
    message: &str,
    details: Option<String>,
) -> SerialConnectionStatus {
    let details = match details {
        Some(details) => format!("port={attempted_port:?}; {details}"),
        None => format!("port={attempted_port:?}"),
    };
    SerialConnectionStatus {
        port_name: None,
        connected: false,
        status: command_status(code, message, Some(details)),
        updated_at_unix_ms: now_unix_ms(),
        firmware: None,
    }
}

// ---------------------------------------------------------------------------
// Serial port watcher — notices a strip unplugged and plugged back in
// ---------------------------------------------------------------------------

/// `SerialPortsChangedEvent` in `src/shared/contracts/device.ts`.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialPortsChangedEvent {
    pub ports: Vec<SerialPortDescriptor>,
    /// Supported ports that were not there at the last poll.
    pub appeared: Vec<String>,
    /// Supported ports gone for `MISSES_BEFORE_LOST` polls in a row.
    pub lost: Vec<String>,
}

pub const SERIAL_WATCH_INTERVAL: Duration = Duration::from_millis(1_500);
/// One listing that misses a port is not an unplug.
pub(crate) const MISSES_BEFORE_LOST: u8 = 2;

/// What one poll decided: the event to announce, the ports whose cached writers to drop, the
/// connected ports that were missing for less than an unplug, and the registry after any port it
/// cleared. `strip_lost` says one of those was connected.
#[derive(Default)]
pub struct SerialWatchOutcome {
    pub event: Option<SerialPortsChangedEvent>,
    pub forget: Vec<String>,
    pub bounced: Vec<String>,
    pub registry: Option<local_outputs::LocalOutputsSnapshot>,
    pub strip_lost: bool,
}

/// The watcher's memory between polls. Enumeration opens nothing on any platform, so a poll never
/// collides with a connect or its settle.
#[derive(Default)]
pub struct SerialWatch {
    /// Supported ports seen at the last poll; `None` before the first, which is a baseline.
    present: Option<BTreeSet<String>>,
    misses: BTreeMap<String, u8>,
    listing_fails: bool,
}

impl SerialWatch {
    /// Notes whether this poll's listing failed; true when the last one went the other way, so a
    /// fault that lasts is logged once rather than on every poll.
    pub(crate) fn listing_changed(&mut self, fails: bool) -> bool {
        std::mem::replace(&mut self.listing_fails, fails) != fails
    }

    /// One poll over a listing taken at `listed_at`. Every connected port is checked on every poll,
    /// so a connect that finished after its port vanished is still caught; a connect that finished
    /// after the listing is never cleared by it.
    pub fn poll(
        &mut self,
        ports: Vec<SerialPortDescriptor>,
        listed_at: u128,
        registry: &LocalOutputRegistry,
    ) -> SerialWatchOutcome {
        let now: BTreeSet<String> = ports
            .iter()
            .filter(|port| port.is_supported)
            .map(|port| port.name.clone())
            .collect();
        let connected = registry.connected_serial_ports();

        let Some(present) = self.present.as_mut() else {
            self.present = Some(now);
            return SerialWatchOutcome::default();
        };
        let mut watched: BTreeSet<String> = present.clone();
        watched.extend(connected.clone());
        let mut lost = Vec::new();
        let mut bounced = Vec::new();
        for name in &watched {
            if now.contains(name) {
                let missed = self.misses.remove(name).unwrap_or(0);
                if (1..MISSES_BEFORE_LOST).contains(&missed) && connected.contains(name) {
                    bounced.push(name.clone());
                }
                continue;
            }
            let count = self
                .misses
                .get(name)
                .copied()
                .unwrap_or(0)
                .saturating_add(1);
            self.misses.insert(name.clone(), count);
            if count == MISSES_BEFORE_LOST {
                lost.push(name.clone());
            }
        }
        for name in &lost {
            present.remove(name);
        }
        let appeared: Vec<String> = now.difference(present).cloned().collect();
        present.extend(appeared.iter().cloned());

        // Every lost port's writer is dropped, connected or not — a port let go of may still hold
        // its cached exclusive handle — unless a connect landed after the listing.
        let mut forget: Vec<String> = lost
            .iter()
            .filter(|port| !registry.connected_since(port, listed_at))
            .cloned()
            .collect();
        let mut cleared = None;
        let mut strip_lost = false;
        for port in &lost {
            if let Some(snapshot) = registry.serial_lost(port, listed_at) {
                cleared = Some(snapshot);
                strip_lost = true;
            } else if let Some(snapshot) = registry.refused_port_left(port, listed_at) {
                cleared = Some(snapshot);
            }
        }
        // `>=`, not `lost`: a connect that finished after the listing skips the clear once, and the
        // port stays in `watched` while it is a connected one, so the next poll tries again.
        for port in connected.into_iter().filter(|port| {
            !lost.contains(port)
                && self
                    .misses
                    .get(port)
                    .is_some_and(|m| *m >= MISSES_BEFORE_LOST)
        }) {
            if let Some(snapshot) = registry.serial_lost(&port, listed_at) {
                cleared = Some(snapshot);
                strip_lost = true;
                forget.push(port);
            }
        }

        if appeared.is_empty() && lost.is_empty() && cleared.is_none() {
            return SerialWatchOutcome {
                bounced,
                ..SerialWatchOutcome::default()
            };
        }
        SerialWatchOutcome {
            event: Some(SerialPortsChangedEvent {
                ports,
                appeared,
                lost,
            }),
            forget,
            bounced,
            registry: cleared,
            strip_lost,
        }
    }
}

/// Polls the serial inventory for the life of the app. Not tied to window visibility: lighting runs
/// from the tray with every window hidden.
pub fn spawn_serial_watch<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    let spawned = std::thread::Builder::new()
        .name("lumasync-serial-watch".into())
        .spawn(move || {
            let mut watch = SerialWatch::default();
            loop {
                serial_watch_tick(&app, &mut watch);
                std::thread::sleep(SERIAL_WATCH_INTERVAL);
            }
        });
    if let Err(error) = spawned {
        log::warn!("[serial-watch] could not start: {error}");
    }
}

pub(crate) fn serial_watch_tick<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    watch: &mut SerialWatch,
) {
    use tauri::{Emitter, Manager};
    let listed_at = now_unix_ms();
    let allowed = AllowedBoards::saved(app);
    let listing = list_serial_ports_blocking(&app.state::<SerialPortAccess>(), &allowed);
    let changed = watch.listing_changed(listing.is_err());
    let listing = match listing {
        Ok(listing) => listing,
        Err(reason) => {
            if changed {
                log::warn!("[serial-watch] unplugs go unnoticed until this ends: {reason}");
            }
            return;
        }
    };
    if changed {
        log::info!("[serial-watch] the port listing works again");
    }
    if app
        .state::<LocalOutputRegistry>()
        .ports_listed(&listing.ports)
    {
        crate::lights::note_changed(app);
    }
    crate::lights::ports_listed(app, &listing.ports);
    if watch.present.is_none() {
        local_reconnect::ports_listed(app, &listing.ports);
    }
    let outcome = watch.poll(
        listing.ports,
        listed_at,
        &app.state::<LocalOutputRegistry>(),
    );
    // The registry first: a reader that sees a port go learns from it whether the strip was lost.
    if let Some(snapshot) = outcome.registry {
        local_outputs::announce(app, snapshot);
    }
    if let Some(event) = outcome.event {
        log::info!(
            "[serial-watch] appeared={:?} lost={:?}",
            event.appeared,
            event.lost
        );
        if !event.lost.is_empty() {
            local_reconnect::ports_went(app, &event.ports);
        }
        local_reconnect::ports_appeared(app, &event.appeared);
        if let Err(error) = app.emit_to(
            crate::MAIN_WINDOW_LABEL,
            crate::events::DEVICE_SERIAL_PORTS_CHANGED_EVENT,
            event,
        ) {
            log::warn!("[serial-watch] could not announce the change: {error}");
        }
    }
    local_reconnect::ports_bounced(app, outcome.bounced);
    follow_lost_ports(app, &outcome.forget, outcome.strip_lost);
}

/// Drops the lost ports' cached writers. When the running mode wrote to one of them and another
/// output remains, it moves onto that one; with nothing left, `usb` leaves the session and the mode
/// goes on without it or ends. `strip_lost` says a connected strip was on one of them.
pub(crate) fn follow_lost_ports<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    lost: &[String],
    strip_lost: bool,
) {
    use super::lighting_mode::outputs::{drop_local_output, refresh_running_with, Gone};
    use super::lighting_mode::{later, strip_to_drive};
    use tauri::Manager;
    let Some(lighting) = app.try_state::<super::lighting_mode::LightingRuntimeState>() else {
        return;
    };
    let registry = app.state::<LocalOutputRegistry>();
    let connected = registry.connected_serial_ports();
    let left = strip_to_drive(app).is_some();
    let moves = left && lost.iter().any(|port| lighting.drives_serial(port));
    for port in lost {
        // Connected again since the listing that missed it, the port is in use.
        if connected.contains(port) {
            lighting.forget_serial_session(port);
        } else {
            lighting.lose_serial_port(port);
        }
    }
    if moves {
        let of = app.clone();
        later(app, async move {
            if let Err(error) = refresh_running_with(&of).await {
                log::warn!("[serial-watch] the mode did not move onto what remains: {error}");
            }
        });
    } else if strip_lost && !left {
        let of = app.clone();
        later(app, async move {
            if let Err(error) = drop_local_output(&of, Gone::Unplugged).await {
                log::warn!("[serial-watch] the lighting did not let go of the strip: {error}");
            }
        });
    }
}

pub(crate) fn now_unix_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    use crate::test_wait::FAR_OFF;

    use serialport::{SerialPortInfo, SerialPortType, UsbPortInfo};

    use super::super::allowed_boards::AllowedBoards;
    use super::super::device_handshake::{SerialRoundTrip, FRAME_MAGIC, HANDSHAKE_OPCODE_PONG};
    use super::super::led_output::{FirmwareProfile, WirePixelLayout};
    use super::super::local_outputs::LocalOutputRegistry;
    use super::{
        is_macos_tty_path, is_supported_usb, run_serial_health_check_blocking, HealthCheckResult,
        HealthStepResult, SerialFirmwareInfo, SerialPortIo, SettledPort,
        SUPPORTED_USB_DEVICE_ALLOWLIST,
    };

    #[test]
    fn the_socket_a_board_is_in_reaches_the_registry_and_no_window() {
        let port = super::describe_port(
            SerialPortInfo {
                port_name: "COM3".to_string(),
                port_type: SerialPortType::UsbPort(UsbPortInfo {
                    vid: 0x1A86,
                    pid: 0x7523,
                    serial_number: None,
                    manufacturer: None,
                    product: None,
                    location: Some(serialport::Location::new("1".to_string(), vec![4, 2])),
                }),
            },
            &AllowedBoards::default(),
        );
        let registry = LocalOutputRegistry::default();
        registry.ports_listed(std::slice::from_ref(&port));
        let listed = registry.facts().ports.unwrap()["COM3"].usb.clone();
        assert_eq!(listed.unwrap().location.as_deref(), Some("1-4.2"));
        let said = serde_json::to_value(&port).unwrap();
        assert!(said["usb"].get("location").is_none(), "{said}");
    }

    /// Many sketches never say a word, so silence is no failure. The codes are what tells the two apart.
    #[test]
    fn a_silent_board_passes_the_speed_step_under_a_code_of_its_own() {
        let (heard, silent) = (super::speed_step(Ok(true)), super::speed_step(Ok(false)));
        assert!(heard.pass && silent.pass);
        assert_eq!(
            (heard.step.as_str(), silent.step.as_str()),
            ("SPEED", "SPEED")
        );
        assert_eq!(heard.code, "SERIAL_SPEED_CONFIRMED");
        assert_eq!(silent.code, "SERIAL_SPEED_UNCONFIRMED");
    }

    // ---------------------------------------------------------------------------
    // Serial port watcher
    // ---------------------------------------------------------------------------

    fn supported(name: &str) -> super::SerialPortDescriptor {
        super::SerialPortDescriptor {
            name: name.to_string(),
            kind: "usb".to_string(),
            is_supported: true,
            support_reason: "PORT_SUPPORTED".to_string(),
            usb: None,
        }
    }

    fn connected_at(state: &super::LocalOutputRegistry, port: &str, at: u128) {
        state.set_serial_for_tests(port, true, at);
    }

    fn is_connected(state: &super::LocalOutputRegistry) -> bool {
        state.connected_serial_port().is_some()
    }

    #[test]
    fn the_first_poll_is_a_baseline_and_announces_nothing() {
        let mut watch = super::SerialWatch::default();
        let state = super::LocalOutputRegistry::default();
        let outcome = watch.poll(vec![supported("COM3")], 10, &state);
        assert!(outcome.event.is_none());
        assert!(outcome.forget.is_empty());
    }

    #[test]
    fn a_listing_that_keeps_failing_is_noted_once_each_way() {
        let mut watch = super::SerialWatch::default();
        let noted: Vec<bool> = [false, true, true, true, false, false, true]
            .into_iter()
            .map(|fails| watch.listing_changed(fails))
            .collect();
        assert_eq!(noted, [false, true, false, false, true, false, true]);
    }

    // One listing that misses a port is not an unplug.
    #[test]
    fn a_connected_port_is_lost_after_two_missed_polls_and_its_status_cleared() {
        let mut watch = super::SerialWatch::default();
        let state = super::LocalOutputRegistry::default();
        connected_at(&state, "COM3", 5);
        watch.poll(vec![supported("COM3")], 10, &state);

        let first = watch.poll(Vec::new(), 20, &state);
        assert!(first.event.is_none());
        assert!(is_connected(&state));

        let second = watch.poll(Vec::new(), 30, &state);
        let event = second.event.expect("the loss is announced");
        assert_eq!(event.lost, vec!["COM3".to_string()]);
        assert_eq!(second.forget, vec!["COM3".to_string()]);
        assert!(!is_connected(&state));
        let snapshot = second.registry.expect("the registry is announced");
        let entry =
            serde_json::to_value(&snapshot).expect("snapshot serialises")["outputs"][0].clone();
        assert_eq!(entry["connected"], false);
        assert_eq!(entry["status"]["code"], "PORT_NOT_FOUND");

        let back = watch.poll(vec![supported("COM3")], 40, &state);
        assert_eq!(
            back.event.expect("the return is announced").appeared,
            vec!["COM3".to_string()]
        );
    }

    // Not an unplug, but the cable may have been out: whoever writes only once has to write again.
    #[test]
    fn a_connected_port_back_after_one_missed_poll_has_bounced() {
        let mut watch = super::SerialWatch::default();
        let state = super::LocalOutputRegistry::default();
        connected_at(&state, "COM3", 5);
        let both = || vec![supported("COM3"), supported("COM4")];
        watch.poll(both(), 10, &state);
        assert!(watch.poll(Vec::new(), 20, &state).bounced.is_empty());

        let back = watch.poll(both(), 30, &state);
        // The connected one alone: no strip runs on the other.
        assert_eq!(back.bounced, vec!["COM3".to_string()]);
        assert!(back.event.is_none());
        assert!(back.forget.is_empty());
        assert!(watch.poll(both(), 40, &state).bounced.is_empty());

        // A whole unplug is a loss and a return, not a bounce.
        for at in [50, 60, 70] {
            assert!(watch.poll(Vec::new(), at, &state).bounced.is_empty());
        }
        assert!(watch.poll(both(), 80, &state).bounced.is_empty());
    }

    // A replug connect that landed after the listing was taken is not wiped by it.
    #[test]
    fn a_connect_newer_than_the_listing_is_left_alone() {
        let mut watch = super::SerialWatch::default();
        let state = super::LocalOutputRegistry::default();
        watch.poll(vec![supported("COM3")], 10, &state);
        watch.poll(Vec::new(), 20, &state);
        connected_at(&state, "COM3", 35);

        let outcome = watch.poll(Vec::new(), 30, &state);

        assert!(outcome.forget.is_empty());
        assert!(is_connected(&state));
    }

    // The loss is announced once, but a connected port still missing is cleared on a later poll.
    #[test]
    fn a_connected_port_that_skipped_its_clear_is_cleared_on_the_next_poll() {
        let mut watch = super::SerialWatch::default();
        let state = super::LocalOutputRegistry::default();
        watch.poll(vec![supported("COM3")], 10, &state);
        watch.poll(Vec::new(), 20, &state);
        connected_at(&state, "COM3", 35);
        let skipped = watch.poll(Vec::new(), 30, &state);
        assert!(skipped.forget.is_empty());

        let next = watch.poll(Vec::new(), 40, &state);

        assert_eq!(next.forget, vec!["COM3".to_string()]);
        let event = next.event.expect("the clear is announced");
        assert!(event.lost.is_empty());
        assert!(next.registry.is_some());
        assert!(!is_connected(&state));
    }

    // A port let go of is no longer connected, yet its cached writer may still hold it.
    #[test]
    fn a_lost_port_that_was_not_connected_still_has_its_writer_dropped() {
        let mut watch = super::SerialWatch::default();
        let state = super::LocalOutputRegistry::default();
        watch.poll(vec![supported("COM3")], 10, &state);
        watch.poll(Vec::new(), 20, &state);

        let outcome = watch.poll(Vec::new(), 30, &state);

        assert_eq!(outcome.forget, vec!["COM3".to_string()]);
        assert!(outcome.registry.is_none());
    }

    // The lighting drops `usb` for a lost strip, and a port that was only refused lit nothing.
    #[test]
    fn a_refused_port_that_leaves_is_announced_and_is_no_lost_strip() {
        let mut watch = super::SerialWatch::default();
        let state = super::LocalOutputRegistry::default();
        state.serial_failed(
            Some("COM3"),
            super::failed_connect_status("COM3", "CONNECT_IO_ERROR", "busy", None),
        );
        let later = super::now_unix_ms() + 10;
        watch.poll(vec![supported("COM3")], later, &state);
        watch.poll(Vec::new(), later, &state);

        let refused = watch.poll(Vec::new(), later, &state);
        assert!(refused.registry.is_some());
        assert!(!refused.strip_lost);

        connected_at(&state, "COM3", later);
        let connected = watch.poll(Vec::new(), later + 1, &state);
        assert!(connected.strip_lost);
    }

    #[test]
    fn a_port_the_system_refuses_asks_for_a_replug() {
        let code = |description| {
            let error = serialport::Error::new(serialport::ErrorKind::Unknown, description);
            super::connect_error_code(&OnePort { reply: Vec::new() }, PORT, &error)
        };
        assert_eq!(code("Invalid argument"), "CONNECT_REPLUG_REQUIRED");
        assert_eq!(code("Something else"), "CONNECT_FAILED");
    }

    // ---------------------------------------------------------------------------
    // Original v1.x allowlist entries (regression)
    // ---------------------------------------------------------------------------

    #[test]
    fn ch340_is_supported() {
        assert!(
            is_supported_usb(0x1A86, 0x7523),
            "CH340 must be in allowlist"
        );
    }

    #[test]
    fn ftdi_ft232r_is_supported() {
        assert!(
            is_supported_usb(0x0403, 0x6001),
            "FTDI FT232R must be in allowlist"
        );
    }

    #[test]
    fn cp2102_is_supported() {
        assert!(
            is_supported_usb(0x10C4, 0xEA60),
            "CP2102 must be in allowlist"
        );
    }

    #[test]
    fn arduino_uno_r3_is_supported() {
        assert!(
            is_supported_usb(0x2341, 0x0043),
            "Arduino Uno R3+ must be in allowlist"
        );
    }

    #[test]
    fn arduino_uno_earlier_is_supported() {
        assert!(
            is_supported_usb(0x2341, 0x0001),
            "Arduino Uno (earlier) must be in allowlist"
        );
    }

    // ---------------------------------------------------------------------------
    // The four entries added after the first five
    // ---------------------------------------------------------------------------

    #[test]
    fn pl2303_is_supported() {
        assert!(
            is_supported_usb(0x067B, 0x2303),
            "PL2303 (Prolific) must be in v1.5 G5 allowlist"
        );
    }

    #[test]
    fn ch341_is_supported() {
        assert!(
            is_supported_usb(0x1A86, 0x5523),
            "CH341 (WinChipHead) must be in v1.5 G5 allowlist"
        );
    }

    #[test]
    fn cp2104_is_supported() {
        assert!(
            is_supported_usb(0x10C4, 0xEA70),
            "CP2105 (Silicon Labs) must be in v1.5 G5 allowlist"
        );
    }

    #[test]
    fn ft232h_is_supported() {
        assert!(
            is_supported_usb(0x0403, 0x6014),
            "FT232H (FTDI Hi-Speed) must be in v1.5 G5 allowlist"
        );
    }

    // ---------------------------------------------------------------------------
    // Non-allowlist device is rejected
    // ---------------------------------------------------------------------------

    #[test]
    fn unknown_vid_pid_is_not_supported() {
        assert!(
            !is_supported_usb(0xDEAD, 0xBEEF),
            "Unknown VID:PID must not be in allowlist"
        );
    }

    #[test]
    fn the_lines_go_up_for_a_chip_with_usb_of_its_own_and_for_no_adapter() {
        for (vid, pid, raised) in [
            (0x1A86, 0x7523, false),
            (0x0403, 0x6001, false),
            (0x10C4, 0xEA60, false),
            (0x2341, 0x0043, false),
            (0x2341, 0x0001, false),
            (0x067B, 0x2303, false),
            (0x1A86, 0x5523, false),
            (0x10C4, 0xEA70, false),
            (0x0403, 0x6014, false),
            (0x1A86, 0x55D4, false),
            (0x303A, 0x1001, true),
            (0x2E8A, 0x000A, true),
            (0xDEAD, 0xBEEF, true),
        ] {
            assert_eq!(super::raises_lines(vid, pid), raised, "{vid:04X}:{pid:04X}");
            let mut lines = Vec::new();
            let listed = || {
                Ok(vec![SerialPortInfo {
                    port_name: PORT.to_string(),
                    port_type: SerialPortType::UsbPort(UsbPortInfo {
                        vid,
                        pid,
                        serial_number: None,
                        manufacturer: None,
                        product: None,
                        location: None,
                    }),
                }])
            };
            super::open_and_raise(PORT, || Ok(()), listed, |_, line| lines.push(line)).unwrap();
            let expected: &[super::Line] = match raised && cfg!(windows) {
                true => &[super::Line::Dtr, super::Line::Rts],
                false => &[],
            };
            assert_eq!(lines, expected, "{vid:04X}:{pid:04X}");
        }
    }

    /// Every retry of a pulled strip listed all the ports first, and the other strip's open waited behind it.
    #[test]
    fn a_port_that_does_not_open_asks_for_no_listing() {
        let gone = serialport::Error::new(serialport::ErrorKind::NoDevice, "gone");
        let opened = super::open_and_raise::<()>(
            PORT,
            || Err(gone),
            || panic!("the ports were listed"),
            |(), _| panic!("a line was raised"),
        );
        assert!(opened.is_err());
    }

    #[test]
    fn allowlist_has_twelve_entries() {
        assert_eq!(
            SUPPORTED_USB_DEVICE_ALLOWLIST.len(),
            12,
            "The allowlist, its mirror and the note name the same chips"
        );
    }

    // ---------------------------------------------------------------------------
    // macOS tty.* filter — is_macos_tty_path
    //
    // On macOS the filter must suppress /dev/tty.* siblings while leaving
    // /dev/cu.* call-out paths, non-serial paths, and Windows/Linux COM paths
    // untouched. On non-macOS targets the function is a compile-time false
    // and all paths pass through unchanged.
    // ---------------------------------------------------------------------------

    // The two filter-positive assertions only hold on macOS — on Linux/Windows
    // `is_macos_tty_path` is a compile-time `false`, so these tests would fire
    // bogus failures from the cross-platform CI legs. Gate them per target.

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_tty_usbserial_is_filtered() {
        // The exact path from the real incident on 2026-04-26.
        assert!(
            is_macos_tty_path("/dev/tty.usbserial-10"),
            "/dev/tty.usbserial-10 must be filtered on macOS"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_tty_usbmodem_is_filtered() {
        // Arduino Uno via ATmega16U2 — tty.* sibling must also be suppressed.
        assert!(
            is_macos_tty_path("/dev/tty.usbmodem14201"),
            "/dev/tty.usbmodem* must be filtered on macOS"
        );
    }

    #[test]
    fn macos_cu_usbserial_passes_through() {
        assert!(
            !is_macos_tty_path("/dev/cu.usbserial-10"),
            "/dev/cu.usbserial-10 must NOT be filtered — it is the correct call-out path"
        );
    }

    #[test]
    fn macos_cu_usbmodem_passes_through() {
        assert!(
            !is_macos_tty_path("/dev/cu.usbmodem14201"),
            "/dev/cu.usbmodem* must NOT be filtered"
        );
    }

    #[test]
    fn macos_bluetooth_incoming_passes_through() {
        // Bluetooth virtual port — already gated by no VID/PID, but must not
        // be incorrectly caught by the tty filter either.
        assert!(
            !is_macos_tty_path("/dev/cu.Bluetooth-Incoming-Port"),
            "Bluetooth cu.* port must not be filtered"
        );
    }

    #[test]
    fn windows_com_port_passes_through() {
        // On non-macOS the function always returns false.
        assert!(
            !is_macos_tty_path("COM3"),
            "Windows COM3 must not be filtered on any platform"
        );
    }

    #[test]
    fn linux_ttyusb_passes_through() {
        // Linux uses /dev/ttyUSB0 — uppercase, no dot separator. Must not be
        // filtered even on macOS because it won't appear in macOS enumeration,
        // and on Linux the cfg guard ensures false.
        assert!(
            !is_macos_tty_path("/dev/ttyUSB0"),
            "/dev/ttyUSB0 must not be filtered — Linux path, no dot after tty"
        );
    }

    // ---------------------------------------------------------------------------
    // Health check over the `SerialPortIo` seam — the real blocking core,
    // with the device's reply scripted.
    // ---------------------------------------------------------------------------

    /// A settled handle that answers every read with the scripted bytes once.
    struct ScriptedPort {
        reply: Vec<u8>,
    }

    impl SerialRoundTrip for ScriptedPort {
        fn write_all(&mut self, _bytes: &[u8]) -> std::io::Result<()> {
            Ok(())
        }

        fn read_with_timeout(
            &mut self,
            buf: &mut [u8],
            _timeout: Duration,
        ) -> std::io::Result<usize> {
            let n = buf.len().min(self.reply.len());
            buf[..n].copy_from_slice(&self.reply[..n]);
            self.reply.drain(..n);
            Ok(n)
        }
    }

    struct OnePort {
        reply: Vec<u8>,
    }

    const PORT: &str = "/dev/cu.usbserial-health";

    impl SerialPortIo for OnePort {
        fn available_ports(&self) -> serialport::Result<Vec<SerialPortInfo>> {
            Ok(vec![SerialPortInfo {
                port_name: PORT.to_string(),
                port_type: SerialPortType::UsbPort(UsbPortInfo {
                    vid: 0x1A86,
                    pid: 0x7523,
                    serial_number: None,
                    manufacturer: None,
                    product: None,
                    location: None,
                }),
            }])
        }

        fn open_and_settle(&self, _port_name: &str) -> serialport::Result<SettledPort> {
            Ok(Box::new(ScriptedPort {
                reply: self.reply.clone(),
            }))
        }
    }

    /// Build a correctly checksummed 7-byte PONG frame.
    fn build_pong(fw_version: u16, format_byte: u8) -> Vec<u8> {
        let ver = fw_version.to_le_bytes();
        let mut frame = vec![
            FRAME_MAGIC[0],
            FRAME_MAGIC[1],
            HANDSHAKE_OPCODE_PONG,
            ver[0],
            ver[1],
            format_byte,
        ];
        let checksum = frame.iter().fold(0_u8, |acc, b| acc ^ b);
        frame.push(checksum);
        frame
    }

    fn health_check_with_reply(reply: Vec<u8>) -> HealthCheckResult {
        run_serial_health_check_blocking(
            &OnePort { reply },
            PORT.to_string(),
            None,
            &AllowedBoards::default(),
        )
    }

    fn handshake_step(result: &HealthCheckResult) -> &HealthStepResult {
        result
            .steps
            .iter()
            .find(|step| step.step == "HANDSHAKE")
            .expect("the check reached the HANDSHAKE step")
    }

    #[test]
    fn health_check_carries_the_advertised_profile_and_layout() {
        let result = health_check_with_reply(build_pong(0x0105, 0x11));

        assert!(result.pass, "every step passes");
        assert_eq!(handshake_step(&result).code, "SERIAL_HEALTH_OK");
        assert_eq!(result.firmware_version.as_deref(), Some("1.5"));
        assert_eq!(
            result.advertised_firmware_profile,
            Some(FirmwareProfile::LumaSyncV1)
        );
        assert_eq!(
            result.firmware,
            Some(SerialFirmwareInfo {
                version: "1.5".to_string(),
                version_raw: 0x0105,
                profile: FirmwareProfile::LumaSyncV1,
                pixel_layout: WirePixelLayout::Rgbw,
            })
        );
    }

    #[test]
    fn health_check_reports_an_adalight_advertisement() {
        let result = health_check_with_reply(build_pong(0x0105, 0x02));
        assert_eq!(
            result.advertised_firmware_profile,
            Some(FirmwareProfile::Adalight)
        );
        assert!(result.pass);
    }

    #[test]
    fn a_version_outside_the_window_passes_with_a_mismatch_warning() {
        for version in [0x0200_u16, 0x0009] {
            let result = health_check_with_reply(build_pong(version, 0x01));
            let step = handshake_step(&result);

            assert!(step.pass, "a warning, not a failure ({version:#06x})");
            assert!(result.pass, "streaming continues, so the check passes");
            assert_eq!(step.code, "SERIAL_HEALTH_VERSION_MISMATCH");
            assert!(
                result.firmware.is_some(),
                "the PONG is still reported ({version:#06x})"
            );
        }
    }

    #[test]
    fn a_silent_device_fails_the_handshake_with_no_firmware_data() {
        let result = health_check_with_reply(Vec::new());
        let step = handshake_step(&result);

        assert!(!step.pass);
        assert!(!result.pass);
        assert_eq!(step.code, "SERIAL_HEALTH_HANDSHAKE_TIMEOUT");
        assert_eq!(result.advertised_firmware_profile, None);
        assert_eq!(result.round_trip_ms, None);
        assert_eq!(result.firmware, None);
    }

    /// A board pulled out after its port opened: every read fails.
    struct UnpluggedPort;

    impl SerialRoundTrip for UnpluggedPort {
        fn write_all(&mut self, _bytes: &[u8]) -> std::io::Result<()> {
            Ok(())
        }

        fn read_with_timeout(&mut self, _: &mut [u8], _: Duration) -> std::io::Result<usize> {
            Err(std::io::Error::other("device not configured"))
        }
    }

    impl SerialPortIo for UnpluggedPort {
        fn available_ports(&self) -> serialport::Result<Vec<SerialPortInfo>> {
            OnePort { reply: Vec::new() }.available_ports()
        }

        fn open_and_settle(&self, _port_name: &str) -> serialport::Result<SettledPort> {
            Ok(Box::new(UnpluggedPort))
        }
    }

    /// A listed port whose open answers what serialport says of a port that is gone and of one
    /// another program holds. `vanishes`: it leaves the listing as it is opened.
    struct RefusedPort {
        vanishes: bool,
        opened: std::sync::atomic::AtomicBool,
    }

    impl RefusedPort {
        fn new(vanishes: bool) -> Self {
            Self {
                vanishes,
                opened: std::sync::atomic::AtomicBool::new(false),
            }
        }
    }

    impl SerialPortIo for RefusedPort {
        fn available_ports(&self) -> serialport::Result<Vec<SerialPortInfo>> {
            if self.vanishes && self.opened.load(std::sync::atomic::Ordering::SeqCst) {
                return Ok(Vec::new());
            }
            OnePort { reply: Vec::new() }.available_ports()
        }

        fn open_and_settle(&self, _port_name: &str) -> serialport::Result<SettledPort> {
            self.opened.store(true, std::sync::atomic::Ordering::SeqCst);
            Err(serialport::Error::new(
                serialport::ErrorKind::NoDevice,
                "Access is denied.",
            ))
        }
    }

    #[test]
    fn a_port_another_program_holds_is_not_called_missing() {
        for (vanishes, code) in [(false, "CONNECT_IO_ERROR"), (true, "PORT_NOT_FOUND")] {
            let outcome = super::connect_port_blocking(
                &RefusedPort::new(vanishes),
                PORT.to_string(),
                super::Asking::SavedStrip,
                &AllowedBoards::default(),
            );
            let super::ConnectOutcome::Failed { status, admitted } = outcome else {
                panic!("the open was refused");
            };
            assert!(admitted);
            assert_eq!(status.status.code, code, "connect, vanishes={vanishes}");
            let details = status.status.details.expect("the reason is carried");
            assert!(details.contains("Access is denied."), "got {details}");

            let check = run_serial_health_check_blocking(
                &RefusedPort::new(vanishes),
                PORT.to_string(),
                None,
                &AllowedBoards::default(),
            );
            let step = check.steps.last().expect("a step");
            assert_eq!(
                (step.step.as_str(), step.code.as_str()),
                ("CONNECT_AND_VERIFY", code),
                "check, vanishes={vanishes}"
            );
        }
    }

    #[test]
    fn a_port_lost_during_the_check_says_so_instead_of_blaming_the_firmware() {
        let result = run_serial_health_check_blocking(
            &UnpluggedPort,
            PORT.to_string(),
            None,
            &AllowedBoards::default(),
        );
        let step = handshake_step(&result);

        assert!(!step.pass);
        assert_eq!(step.code, "SERIAL_HEALTH_IO_ERROR");
        let details = step.details.as_deref().expect("the reason is carried");
        assert!(details.contains("device not configured"), "got {details}");
        assert!(!details.contains("Adalight"), "got {details}");
    }

    /// A board built for one speed: at another its words arrive as other bytes.
    struct BoardAt {
        baud: u32,
        says: &'static [u8],
    }

    impl SerialPortIo for BoardAt {
        fn available_ports(&self) -> serialport::Result<Vec<SerialPortInfo>> {
            OnePort { reply: Vec::new() }.available_ports()
        }

        fn open_and_settle(&self, _port_name: &str) -> serialport::Result<SettledPort> {
            panic!("a check at a speed opens the port at it");
        }

        fn open_and_settle_at(
            &self,
            _port_name: &str,
            baud: u32,
        ) -> serialport::Result<SettledPort> {
            assert_eq!(baud, self.baud);
            Ok(Box::new(ScriptedPort {
                reply: self.says.to_vec(),
            }))
        }
    }

    #[test]
    fn a_check_at_a_speed_opens_the_port_at_it_and_listens_instead_of_asking() {
        let board = BoardAt {
            baud: 500_000,
            says: b"Ada\n",
        };
        let result = run_serial_health_check_blocking(
            &board,
            PORT.to_string(),
            Some(500_000),
            &AllowedBoards::default(),
        );
        assert!(result.pass);
        let steps: Vec<_> = result
            .steps
            .iter()
            .map(|step| (step.step.as_str(), step.code.as_str()))
            .collect();
        assert_eq!(
            steps,
            [
                ("PORT_VISIBLE", "PORT_VISIBLE"),
                ("PORT_SUPPORTED", "PORT_SUPPORTED"),
                ("CONNECT_AND_VERIFY", "CONNECT_OK"),
                ("SPEED", "SERIAL_SPEED_CONFIRMED"),
            ]
        );
    }

    #[test]
    fn only_the_name_of_the_board_confirms_a_speed() {
        const SHORT: Duration = Duration::from_millis(20);
        // `None`: it had all there was to hear and listened on.
        let hears_within = |chunks: &[&[u8]], timeout: Duration| {
            struct InPieces(Vec<Vec<u8>>);
            impl SerialRoundTrip for InPieces {
                fn write_all(&mut self, _: &[u8]) -> std::io::Result<()> {
                    panic!("a check at a speed says nothing");
                }

                fn read_with_timeout(
                    &mut self,
                    buf: &mut [u8],
                    timeout: Duration,
                ) -> std::io::Result<usize> {
                    if self.0.is_empty() {
                        if timeout > SHORT {
                            return Err(std::io::ErrorKind::UnexpectedEof.into());
                        }
                        std::thread::sleep(timeout);
                        return Ok(0);
                    }
                    let piece = self.0.remove(0);
                    buf[..piece.len()].copy_from_slice(&piece);
                    Ok(piece.len())
                }
            }
            let mut port = InPieces(chunks.iter().map(|piece| piece.to_vec()).collect());
            super::says_its_name(&mut port, timeout).ok()
        };
        let hears = |chunks: &[&[u8]]| hears_within(chunks, FAR_OFF) == Some(true);
        assert!(hears(&[b"Ada\n"]));
        assert!(hears(&[b"\x00\xffA", b"", b"d", b"a\n"]), "in pieces");
        assert!(hears(&[b"AdAda\n"]), "after a false start");
        assert_eq!(hears_within(&[], SHORT), Some(false), "a silent sketch");
        let another_speed: &[&[u8]] = &[b"\xf8\x1c\x9e", b"\x00\x81"];
        assert_eq!(hears_within(another_speed, FAR_OFF), None);
        assert_eq!(hears_within(&[b"Ad", b"\x00", b"a"], FAR_OFF), None);
    }

    #[test]
    fn a_port_lost_while_it_is_listened_to_fails_the_speed_step() {
        let result = run_serial_health_check_blocking(
            &UnpluggedPort,
            PORT.to_string(),
            Some(230_400),
            &AllowedBoards::default(),
        );
        assert!(!result.pass);
        let step = result.steps.last().expect("a step");
        assert_eq!(
            (step.step.as_str(), step.code.as_str()),
            ("SPEED", "SERIAL_HEALTH_IO_ERROR")
        );
        let details = step.details.as_deref().expect("the reason is carried");
        assert!(details.contains("device not configured"), "got {details}");
    }

    #[test]
    fn a_new_strips_port_lost_during_the_probe_does_not_connect() {
        let outcome = super::connect_port_blocking(
            &UnpluggedPort,
            PORT.to_string(),
            super::Asking::NewStrip(super::NEW_STRIP_HANDSHAKE_WINDOW),
            &AllowedBoards::default(),
        );
        let super::ConnectOutcome::Failed { status, admitted } = outcome else {
            panic!("nothing is known about the firmware, so no strip may be made of it");
        };

        assert!(admitted);
        assert_eq!(status.status.code, "CONNECT_IO_ERROR");
        let details = status.status.details.expect("the reason is carried");
        assert!(details.contains("device not configured"), "got {details}");
    }

    #[test]
    fn a_saved_strips_port_lost_during_the_probe_still_connects_and_carries_the_reason() {
        let outcome = super::connect_port_blocking(
            &UnpluggedPort,
            PORT.to_string(),
            super::Asking::SavedStrip,
            &AllowedBoards::default(),
        );
        let super::ConnectOutcome::Connected { status } = outcome else {
            panic!("the port opened, so the connect stands");
        };

        assert_eq!(status.status.code, "CONNECT_OK");
        assert_eq!(status.firmware, None);
        let details = status.status.details.expect("the reason is carried");
        assert!(details.contains("device not configured"), "got {details}");
    }

    /// A board still in its bootloader, or greeting on its serial line, when the first PINGs arrive.
    struct LateBoard {
        ignores: usize,
        greeting: Vec<u8>,
        pings: usize,
        /// Every ping it was ever sent, whichever open that was.
        asked: Arc<AtomicUsize>,
    }

    impl SerialRoundTrip for LateBoard {
        fn write_all(&mut self, _bytes: &[u8]) -> std::io::Result<()> {
            self.pings += 1;
            self.asked.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }

        fn read_with_timeout(&mut self, buf: &mut [u8], _: Duration) -> std::io::Result<usize> {
            let reply = if self.pings > self.ignores {
                build_pong(0x0104, 0x01)
            } else {
                std::mem::take(&mut self.greeting)
            };
            buf[..reply.len()].copy_from_slice(&reply);
            Ok(reply.len())
        }
    }

    impl SerialPortIo for LateBoard {
        fn available_ports(&self) -> serialport::Result<Vec<SerialPortInfo>> {
            OnePort { reply: Vec::new() }.available_ports()
        }

        fn open_and_settle(&self, _port_name: &str) -> serialport::Result<SettledPort> {
            Ok(Box::new(LateBoard {
                ignores: self.ignores,
                greeting: self.greeting.clone(),
                pings: 0,
                asked: Arc::clone(&self.asked),
            }))
        }

        fn listening(&self) -> super::Listening {
            super::Listening::TO_NOBODY
        }
    }

    fn firmware_after_connect(io: &dyn SerialPortIo, asking: super::Asking) -> Option<String> {
        let outcome =
            super::connect_port_blocking(io, PORT.to_string(), asking, &AllowedBoards::default());
        let super::ConnectOutcome::Connected { status } = outcome else {
            panic!("the port opened, so the connect stands");
        };
        status.firmware.map(|firmware| firmware.version)
    }

    #[test]
    fn a_new_strips_board_that_answers_late_is_asked_again() {
        for greeting in [Vec::new(), b"Ada\n".to_vec()] {
            let board = LateBoard {
                ignores: 2,
                greeting,
                pings: 0,
                asked: Arc::default(),
            };
            assert_eq!(
                firmware_after_connect(&board, super::Asking::NewStrip(FAR_OFF)).as_deref(),
                Some("1.4")
            );
        }
    }

    #[test]
    fn a_saved_strips_silent_board_costs_one_ping() {
        let board = LateBoard {
            ignores: 1,
            greeting: Vec::new(),
            pings: 0,
            asked: Arc::default(),
        };
        assert_eq!(
            firmware_after_connect(&board, super::Asking::SavedStrip),
            None
        );
        assert_eq!(board.asked.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_garbled_reply_is_a_protocol_error_with_no_firmware_data() {
        let result = health_check_with_reply(vec![0xDE, 0xAD, 0xBE, 0xEF, 0x11, 0x22, 0x33]);
        let step = handshake_step(&result);

        assert!(!step.pass);
        assert_eq!(step.code, "SERIAL_HEALTH_PROTOCOL_ERROR");
        assert_eq!(result.advertised_firmware_profile, None);
        assert_eq!(result.firmware, None);
    }

    #[test]
    fn an_unknown_layout_nibble_is_a_protocol_error() {
        let result = health_check_with_reply(build_pong(0x0105, 0x21));
        assert_eq!(handshake_step(&result).code, "SERIAL_HEALTH_PROTOCOL_ERROR");
        assert_eq!(result.firmware, None);
    }

    #[test]
    fn firmware_is_left_off_the_wire_when_absent() {
        let result = health_check_with_reply(Vec::new());
        let json = serde_json::to_value(&result).expect("serialises");
        assert!(json.get("firmware").is_none(), "got: {json}");

        let answered = health_check_with_reply(build_pong(0x0104, 0x11));
        let json = serde_json::to_value(&answered).expect("serialises");
        assert_eq!(json["firmware"]["pixelLayout"], "rgbw");
        assert_eq!(json["firmware"]["versionRaw"], 0x0104);
        assert_eq!(json["firmware"]["profile"], "lumasync-v1");
    }
}
