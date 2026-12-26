//! A serial port for a kit. Opened only through the kit's own USB ids, and never one that belongs to a
//! strip: docs/architecture/light-host.md, "Who owns a port".

use std::io::{ErrorKind, Read, Write};
use std::sync::mpsc::channel;
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::Duration;

use lights::driver::{Card, Outcome, Request, Seek, Trouble, Usb};
use serialport::{ClearBuffer, SerialPortInfo, SerialPortType, UsbPortInfo};

use tauri::{AppHandle, Manager, Runtime};

use super::slot::Slot;
use super::way::{Parts, Place, Plug, Secret, Turns, Way};
use crate::commands::device_connection::{is_macos_tty_path, BOOTLOADER_SETTLE_DELAY_MS};
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::local_reconnect;
use crate::commands::port_gate::PortHold;

/// In [`Trouble::Refused`], on a cable: a strip has the port, or another program.
pub(crate) const TAKEN: i64 = -1;
/// A shorter serial number tells nothing: many boards say `0001`, and Windows makes up a digit for one that
/// has none.
const SHORTEST_SERIAL: usize = 6;
/// A board that stopped reading holds its own light's thread this long.
const WRITE: Duration = Duration::from_secs(2);
/// And this long when what it has taken is to leave before the port is closed.
const DRAIN: Duration = Duration::from_secs(2);
/// How often a cable is asked whether something came, and after how many looks without anything the
/// line is quiet.
const LOOK: Duration = Duration::from_millis(5);
const QUIET_LOOKS: u32 = 3;

/// The system's ports, behind a seam.
pub(super) trait Ports: Send + Sync {
    fn listed(&self) -> serialport::Result<Vec<SerialPortInfo>>;
    fn open(&self, port: &str, baud: u32, dtr: bool) -> serialport::Result<Box<dyn Cable>>;
}

pub(super) trait Cable: Send {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<()>;
    /// Returns once everything written has left. A board that does not read has no end to that.
    fn drain(&mut self);
    /// What is written and has not left is dropped.
    fn discard(&mut self);
    /// What came and was not read is dropped.
    fn forget(&mut self);
    /// The end that listens. The port stays open until that is dropped too.
    fn ear(&mut self) -> std::io::Result<Box<dyn CableEar>>;
}

pub(super) trait CableEar: Send {
    /// What is there already; `0` without a wait. A read that waits would hold up the writes on Windows.
    fn read_now(&mut self, bytes: &mut [u8]) -> std::io::Result<usize>;
}

struct SystemPorts;

struct SystemCable(Box<dyn serialport::SerialPort>);

impl Ports for SystemPorts {
    fn listed(&self) -> serialport::Result<Vec<SerialPortInfo>> {
        serialport::available_ports()
    }

    fn open(&self, port: &str, baud: u32, dtr: bool) -> serialport::Result<Box<dyn Cable>> {
        let port = serialport::new(port, baud)
            .timeout(WRITE)
            .dtr_on_open(dtr)
            .open()?;
        Ok(Box::new(SystemCable(port)))
    }
}

impl SystemCable {
    fn clears(&self, what: ClearBuffer) {
        if let Err(error) = self.0.clear(what) {
            log::debug!("[lights] a cable was not cleared: {error}");
        }
    }
}

impl Cable for SystemCable {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<()> {
        self.0.write_all(bytes)
    }

    fn drain(&mut self) {
        if let Err(error) = self.0.flush() {
            log::debug!("[lights] a cable was not drained: {error}");
        }
    }

    fn discard(&mut self) {
        self.clears(ClearBuffer::Output);
    }

    fn forget(&mut self) {
        self.clears(ClearBuffer::Input);
    }

    fn ear(&mut self) -> std::io::Result<Box<dyn CableEar>> {
        let port = self.0.try_clone().map_err(std::io::Error::from)?;
        Ok(Box::new(SystemCable(port)))
    }
}

impl CableEar for SystemCable {
    fn read_now(&mut self, bytes: &mut [u8]) -> std::io::Result<usize> {
        let waiting = self.0.bytes_to_read().map_err(std::io::Error::from)?;
        let length = bytes.len().min(waiting as usize);
        if length == 0 {
            return Ok(0);
        }
        self.0.read(&mut bytes[..length])
    }
}

/// Whether a strip has this port, or had it and is only unplugged.
pub(crate) type IsAStrips = Arc<dyn Fn(&str) -> bool + Send + Sync>;

/// The strips of the app: every port that is connected, whether its row was saved or not, and every
/// one a row names. The strips' writer says for itself what it has open, by its `PortHold`.
pub(crate) fn strips_of<R: Runtime>(app: &AppHandle<R>) -> IsAStrips {
    let app = app.clone();
    Arc::new(move |port| {
        let registry = app.state::<LocalOutputRegistry>();
        let is_connected = registry
            .connected_serial_ports()
            .iter()
            .any(|on| on == port);
        is_connected || local_reconnect::is_saved(&app, port)
    })
}

pub(crate) struct Cables {
    ports: Box<dyn Ports>,
    is_a_strips: IsAStrips,
    settle: Duration,
    drain: Duration,
}

impl Cables {
    pub(crate) fn new(is_a_strips: IsAStrips) -> Self {
        Self {
            ports: Box::new(SystemPorts),
            is_a_strips,
            settle: Duration::from_millis(BOOTLOADER_SETTLE_DELAY_MS),
            drain: DRAIN,
        }
    }

    #[cfg(test)]
    pub(super) fn over(ports: Box<dyn Ports>, is_a_strips: IsAStrips) -> Self {
        Self {
            ports,
            is_a_strips,
            settle: Duration::ZERO,
            drain: crate::test_wait::FAR_OFF,
        }
    }

    pub(super) fn open(
        &self,
        card: &'static Card,
        port: &str,
        plug: Option<&Plug>,
        baud: u32,
        slot: &Arc<Slot>,
    ) -> Outcome<Box<dyn Way>> {
        let listed = self.ports.listed().map_err(|error| {
            log::warn!("[lights] the ports could not be listed: {error}");
            Trouble::Silent
        })?;
        let (port, plug, id) = admitted(&listed, port, plug, card)?;
        // First the hold and then the question, so that a strip that connects meanwhile either finds
        // the hold or is found here.
        let hold = PortHold::for_a_kit(port).ok_or(Trouble::Refused(TAKEN))?;
        if (self.is_a_strips)(port) {
            log::info!(
                "[lights] {port} belongs to a strip; {} leaves it",
                card.brand
            );
            return Err(Trouble::Refused(TAKEN));
        }
        let cable = self
            .ports
            .open(port, baud, id.dtr)
            .map_err(|error| self.why_not(port, &error))?;
        log::info!("[lights] {port} is open for {} at {baud} baud", card.brand);
        let parts = Parts::of(None, vec![]);
        parts.joins(slot);
        Ok(Box::new(CableWay {
            cable: Some((cable, hold)),
            is_stuck: false,
            ear: None,
            is_heard: false,
            slot: Arc::clone(slot),
            turns: Turns::new(card.apart, true),
            parts,
            at: (Place::Port(port.to_string()), plug),
            settle: self.settle,
            drain: self.drain,
        }))
    }

    /// The system says "no device" for a port that is gone and for one that another program has.
    fn why_not(&self, port: &str, error: &serialport::Error) -> Trouble {
        log::warn!("[lights] {port} did not open: {error}");
        let listed = self.ports.listed();
        let is_there = listed.map_or(true, |ports| ports.iter().any(|on| on.port_name == port));
        if is_there {
            Trouble::Refused(TAKEN)
        } else {
            Trouble::Gone
        }
    }
}

/// A brand opens a port only through its own ids: the same chip is in things that are no light. And where it
/// is known which device the light is, only that one: a printer with the same chip must not get a byte.
/// The port's name, the device there and the brand's id for it.
fn admitted<'a>(
    listed: &'a [SerialPortInfo],
    port: &str,
    plug: Option<&Plug>,
    card: &Card,
) -> Outcome<(&'a str, Plug, &'static Usb)> {
    let Seek::Serial(ids) = card.seek else {
        return Err(Trouble::Unsupported);
    };
    if is_macos_tty_path(port) {
        return Err(Trouble::Unsupported);
    }
    let there = |on: &'a SerialPortInfo| match &on.port_type {
        SerialPortType::UsbPort(info) => Some((on.port_name.as_str(), plug_of(info))),
        _ => None,
    };
    let port = match plug {
        Some(plug) => {
            let there: Vec<_> = listed.iter().filter_map(there).collect();
            let there = there.iter().map(|(port, plug)| (*port, plug));
            found_again(there, port, plug).ok_or(Trouble::Gone)?
        }
        None => port,
    };
    let found = listed.iter().find(|on| on.port_name == port);
    let found = found.ok_or(Trouble::Gone)?;
    let SerialPortType::UsbPort(info) = &found.port_type else {
        return Err(Trouble::Unsupported);
    };
    let is_it = |id: &&Usb| {
        (id.vid, id.pid) == (info.vid, info.pid)
            && id.product.is_none_or(|name| own_name(info) == Some(name))
    };
    let id = ids.iter().find(is_it).ok_or(Trouble::Unsupported)?;
    Ok((&found.port_name, plug_of(info), id))
}

fn plug_of(info: &UsbPortInfo) -> Plug {
    Plug {
        vid: info.vid,
        pid: info.pid,
        serial: info.serial_number.clone(),
        location: info.location.as_ref().map(ToString::to_string),
    }
}

/// One that tells this device from the next one of its kind.
pub(crate) fn usable(serial: Option<&String>) -> Option<&str> {
    let serial = serial?.trim();
    let first = serial.chars().next()?;
    let says_something = serial.chars().any(|c| c != first);
    (serial.chars().count() >= SHORTEST_SERIAL && says_something).then_some(serial)
}

/// The port `plug` is at, of all that are `listed`; `port` is where it was. By its serial number it is known
/// under any name. Without one it is known only where it was: the same name, the same chip and the same
/// socket, and a stranger put in there passes for it.
pub(crate) fn found_again<'a, 'b>(
    listed: impl Iterator<Item = (&'a str, &'b Plug)>,
    port: &str,
    plug: &Plug,
) -> Option<&'a str> {
    let own = usable(plug.serial.as_ref());
    let is_its_kind = |(name, there): &(&str, &Plug)| {
        (there.vid, there.pid) == (plug.vid, plug.pid)
            // One that says its number is not the one that had none.
            && usable(there.serial.as_ref()) == own
            // macOS lists each port twice.
            && !is_macos_tty_path(name)
    };
    let all: Vec<_> = listed.filter(is_its_kind).collect();
    if let (Some(_), [(only, _)]) = (own, &all[..]) {
        return Some(*only);
    }
    // With a serial number there are two ports of one device then, or a maker who gives every board the same.
    let mut all = all.into_iter();
    all.find(|(name, there)| *name == port && !is_in_another_socket(plug, there))
        .map(|(name, _)| name)
}

/// Where the system does not say the socket of one of them nobody can tell, and the name has to do: it does so
/// on Windows alone, which keeps a name for the socket of a board without a number.
fn is_in_another_socket(one: &Plug, other: &Plug) -> bool {
    let sockets = one.location.as_ref().zip(other.location.as_ref());
    sockets.is_some_and(|(one, other)| one != other)
}

/// The name the device gives itself. Windows' listing has the driver's name for the port in its place,
/// so there a brand that asks for one opens nothing.
fn own_name(info: &UsbPortInfo) -> Option<&str> {
    if cfg!(target_os = "windows") {
        None
    } else {
        info.product.as_deref()
    }
}

struct CableWay {
    /// The hold last: the port is another's once both its ends are closed.
    cable: Option<(Box<dyn Cable>, PortHold)>,
    /// The last write did not get through.
    is_stuck: bool,
    ear: Option<Listener>,
    is_heard: bool,
    slot: Arc<Slot>,
    turns: Arc<Turns>,
    parts: Arc<Parts>,
    /// The port and the device there.
    at: (Place, Plug),
    settle: Duration,
    drain: Duration,
}

impl Drop for CableWay {
    fn drop(&mut self) {
        self.ear = None;
        self.cable = None;
    }
}

impl Way for CableWay {
    fn turns(&self) -> &Arc<Turns> {
        &self.turns
    }

    fn parts(&self) -> &Arc<Parts> {
        &self.parts
    }

    fn send(&mut self, bytes: &[u8], _: Option<u16>) -> Outcome<()> {
        let (cable, _) = self.cable.as_mut().ok_or(Trouble::Gone)?;
        let sent = cable.write(bytes);
        self.is_stuck = sent.is_err();
        sent.map_err(|error| {
            log::warn!("[lights] a write to a cable failed: {error}");
            match error.kind() {
                // On Windows a write that ran out of time succeeds with nothing written.
                ErrorKind::TimedOut | ErrorKind::WriteZero => Trouble::TimedOut,
                _ => Trouble::Gone,
            }
        })
    }

    /// No kit has another port.
    fn ask(&mut self, _: &Request, _: Option<&Secret>, question: u64) {
        self.slot.answers(question, Err(Trouble::Unsupported));
    }

    fn listens(&mut self, on: bool) {
        if on && !std::mem::replace(&mut self.is_heard, on) {
            // It came while nobody listened, and would pass for the answer to what is asked next.
            if let Some((cable, _)) = &mut self.cable {
                cable.forget();
            }
        }
        self.is_heard = on;
        if self.ear.is_none() && on {
            let ear = self.cable.as_mut().map(|(cable, _)| cable.ear());
            self.ear = ear.and_then(|ear| {
                ear.and_then(|ear| Listener::over(ear, &self.slot))
                    .inspect_err(|error| log::warn!("[lights] a cable is not heard: {error}"))
                    .ok()
            });
        }
        if let Some(ear) = &self.ear {
            ear.tell(if on { Hears::Yes } else { Hears::No });
        }
    }

    fn plug(&self) -> Option<(Place, Plug)> {
        Some(self.at.clone())
    }

    fn settles(&self) -> Duration {
        self.settle
    }

    /// Closes the port too. On a thread of its own, which is left behind with the port and its hold when
    /// the board takes nothing: neither a drain nor a close has an end of its own then.
    fn drains(&mut self) {
        // First, or on Windows it would wait for the drain.
        self.ear = None;
        let Some((mut cable, hold)) = self.cable.take() else {
            return;
        };
        let is_stuck = self.is_stuck;
        let (closed, is_closed) = channel();
        let closes = std::thread::Builder::new()
            .name("lumasync-lights-close".into())
            .spawn(move || {
                if is_stuck {
                    cable.discard();
                } else {
                    cable.drain();
                }
                drop(cable);
                drop(hold);
                let _ = closed.send(());
            });
        if closes.is_ok() && is_closed.recv_timeout(self.drain).is_err() {
            log::warn!("[lights] a cable takes nothing; its port stays held until it does");
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Hears {
    Yes,
    No,
    Over,
}

type Told = Arc<(Mutex<Hears>, Condvar)>;

/// The thread that collects what comes over a cable, asleep while nothing is expected.
struct Listener {
    told: Told,
    thread: Option<JoinHandle<()>>,
}

impl Listener {
    fn over(ear: Box<dyn CableEar>, slot: &Arc<Slot>) -> std::io::Result<Self> {
        let told: Told = Arc::new((Mutex::new(Hears::No), Condvar::new()));
        let (tells, slot) = (Arc::clone(&told), Arc::clone(slot));
        let thread = std::thread::Builder::new()
            .name("lumasync-lights-cable".into())
            .spawn(move || listen(ear, &tells, &slot))?;
        Ok(Self {
            told,
            thread: Some(thread),
        })
    }

    fn tell(&self, hears: Hears) {
        let (told, moved) = &*self.told;
        *told.lock().unwrap_or_else(PoisonError::into_inner) = hears;
        moved.notify_all();
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.tell(Hears::Over);
        // It never waits for the cable, so this is short.
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn listen(mut ear: Box<dyn CableEar>, (told, moved): &(Mutex<Hears>, Condvar), slot: &Slot) {
    let mut heard = Vec::new();
    let mut quiet = 0;
    let mut bytes = [0; 1024];
    loop {
        {
            let told = told.lock().unwrap_or_else(PoisonError::into_inner);
            let told = moved
                .wait_while(told, |told| *told == Hears::No)
                .unwrap_or_else(PoisonError::into_inner);
            if *told == Hears::Over {
                return;
            }
        }
        match ear.read_now(&mut bytes) {
            Ok(0) if heard.is_empty() => {}
            Ok(0) => {
                quiet += 1;
                if quiet >= QUIET_LOOKS {
                    slot.hear(std::mem::take(&mut heard));
                }
            }
            Ok(length) => {
                quiet = 0;
                heard.extend_from_slice(&bytes[..length]);
                // A board that never pauses is cut somewhere.
                if heard.len() >= lights::driver::LONGEST_ANSWER {
                    slot.hear(std::mem::take(&mut heard));
                }
                continue;
            }
            Err(error) => {
                log::debug!("[lights] a cable stopped being heard: {error}");
                slot.broke(Trouble::Gone);
                return;
            }
        }
        std::thread::sleep(LOOK);
    }
}

#[cfg(test)]
mod tests;
