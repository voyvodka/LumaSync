//! The serial transport: the coded error, the packet sender behind the
//! bridge, the per-port writer thread that keeps the worker off the port, and
//! `LedOutputBridge`.

use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use super::wire::{deaf_for, link_pacing, wire_duration, DEFAULT_SERIAL_BAUD};
#[cfg(test)]
use crate::commands::device_connection::SerialConnectionStatus;
use crate::commands::device_connection::{port_builder, BOOTLOADER_SETTLE_DELAY_MS};
use crate::commands::port_gate::{PortHold, HELD_BY_A_KIT};
use crate::commands::thread_priority;

mod many;
pub use many::{Late, NotSent, PortPacket};

const OUTPUT_TIMEOUT_MS: u64 = 500;

/// How many LEDs a packet is for.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PacketLeds {
    /// To the end of the strip, as it is now.
    pub strip: usize,
    /// In the packet. It goes on in black past that end while light may be left there.
    pub sent: usize,
}

/// How many frames to the old end a strip that got shorter is sent: the link says nothing of one that was lost on it.
const FRAMES_TO_THE_OLD_END: u8 = 3;

/// The frames that went to the old end, and the strip they were for.
#[derive(Debug, Default)]
struct Covered {
    strip: usize,
    frames: u8,
}

#[derive(Debug, Default)]
struct Reach {
    leds: AtomicUsize,
    covered: Mutex<Covered>,
}

/// How far along a port's strip light may still be left, in LEDs. It outlives the port's writer: a strip
/// keeps what it was sent. A strip that got shorter is sent black up to here until `FRAMES_TO_THE_OLD_END`
/// such packets are written. docs/architecture/device-output.md, "Every frame has the length of the strip".
#[derive(Clone, Debug, Default)]
pub struct PortReach(Arc<Reach>);

impl PortReach {
    /// What a packet for a strip of `strip` LEDs has to cover now. One atomic read, for every frame.
    pub fn packet_for(&self, strip: usize) -> PacketLeds {
        PacketLeds {
            strip,
            sent: strip.max(self.0.leds.load(Ordering::Acquire)),
        }
    }

    fn covered(&self) -> std::sync::MutexGuard<'_, Covered> {
        let covered = self.0.covered.lock();
        covered.unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// A writer has it, and may write any part of it from here on. Under the writer's lock, as `written` is.
    pub(super) fn given(&self, leds: PacketLeds) {
        let mut covered = self.covered();
        if leds.strip >= self.0.leds.load(Ordering::Acquire) {
            self.0.leds.store(leds.strip, Ordering::Release);
            *covered = Covered::default();
        }
    }

    /// It is out, with one for `waiting` LEDs behind it.
    pub(super) fn written(&self, leds: PacketLeds, waiting: usize) {
        let mut covered = self.covered();
        let reach = self.0.leds.load(Ordering::Acquire);
        if leds.strip >= reach || leds.sent < reach {
            return;
        }
        if leds.strip < covered.strip {
            covered.frames = 0;
        }
        covered.strip = leds.strip;
        covered.frames += 1;
        if covered.frames >= FRAMES_TO_THE_OLD_END {
            self.0
                .leds
                .store(leds.strip.max(waiting), Ordering::Release);
            *covered = Covered::default();
        }
    }

    /// The port did not take it. One that went on past its strip may have failed for that alone, and every one
    /// after it would again: a strip that is lit counts for more than light that may be left behind its end.
    pub(super) fn failed(&self, leds: PacketLeds) {
        if leds.sent > leds.strip {
            let mut covered = self.covered();
            self.0.leds.store(leds.strip, Ordering::Release);
            *covered = Covered::default();
        }
    }
}

// ---------------------------------------------------------------------------
// Error type
// ---------------------------------------------------------------------------

/// Coded failure from the serial output layer — `code` is the stable
/// machine identifier surfaced across the Tauri IPC boundary, `details` is
/// optional human context for logs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LedOutputError {
    pub code: &'static str,
    pub details: Option<String>,
}

impl LedOutputError {
    pub(super) fn new(code: &'static str, details: Option<String>) -> Self {
        Self { code, details }
    }

    /// Render as the `CODE` or `CODE: details` string used in coded error responses.
    pub fn as_reason(&self) -> String {
        match &self.details {
            Some(details) => format!("{}: {}", self.code, details),
            None => self.code.to_string(),
        }
    }
}

// ---------------------------------------------------------------------------
// LedPacketSender trait + SerialLedPacketSender
// ---------------------------------------------------------------------------

/// Low-level write abstraction behind `LedOutputBridge`, so the bridge and
/// its callers can be tested without opening a real serial port.
pub trait LedPacketSender: Send + Sync {
    /// Hand `packet` over for writing. The serial implementation returns before
    /// the bytes are on the wire; a write that fails is reported by the next
    /// call for the same port.
    fn send(&self, port_name: &str, packet: &[u8]) -> Result<(), LedOutputError>;
    /// `send`, with how many LEDs the packet is for, for a sender that keeps their `reach`.
    fn send_frame(
        &self,
        port_name: &str,
        packet: &[u8],
        _leds: PacketLeds,
    ) -> Result<(), LedOutputError> {
        self.send(port_name, packet)
    }
    /// How far light may still be left on the strip of `port_name`, for whoever encodes its frames.
    fn reach(&self, _port_name: &str) -> PortReach {
        PortReach::default()
    }
    /// Like `send`, but returns once this packet has left the host, so a
    /// one-shot write (Solid) reports its own outcome.
    fn send_and_wait(&self, port_name: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        self.send(port_name, packet)
    }
    /// `send_and_wait` of one packet for each port, at once: a port that is slow, or hangs, holds back no
    /// other. An answer for each, in the order given.
    fn send_all_and_wait(&self, sends: &[PortPacket]) -> Vec<Result<(), NotSent>> {
        sends
            .iter()
            .map(|send| {
                self.send_and_wait(&send.port, &send.packet)
                    .map_err(NotSent::failed)
            })
            .collect()
    }
    /// Opens `port_name` unless it is open, and writes nothing. May take as long as the driver likes.
    fn open(&self, _port_name: &str) -> Result<(), LedOutputError> {
        Ok(())
    }
    /// `open` of several at once: a port that is slow, or hangs, holds back no other, and is not waited for
    /// for ever. An answer for each, in the order given.
    fn open_all(&self, port_names: &[&str]) -> Vec<Result<(), NotSent>> {
        let open = |port: &&str| self.open(port).map_err(NotSent::failed);
        port_names.iter().map(open).collect()
    }
    /// `send` for a frame the strip has had already: over a port that is open, and `false` where none is.
    fn repeat(
        &self,
        _port_name: &str,
        _packet: &[u8],
        _leds: PacketLeds,
    ) -> Result<bool, LedOutputError> {
        Ok(false)
    }
    /// The speed `port_name` is written at from its next open on. Said before a run's first packet,
    /// and again whenever it may have changed. A port open at another speed is closed.
    fn set_speed(&self, _port_name: &str, _baud: u32) {}
    /// When the newest packet given to `port_name`'s writer is off the wire: expected until the
    /// writer starts it, exact from then on. `None` while nobody says.
    fn last_byte_at(&self, _port_name: &str) -> Option<Instant> {
        None
    }
    /// Block until everything queued for `port_name` has been handled.
    #[cfg(test)]
    fn wait_idle(&self, _port_name: &str) {}
    /// Drop the cached writer for `port_name`. Called by `StripRecords::release_others`
    /// (lighting_mode/strip_records.rs) when the active port switches to a different one,
    /// so the abandoned port's OS handle is released instead of staying open
    /// until the app quits. Never called for a same-port overwrite — that
    /// would reopen the port and toggle DTR — see
    /// docs/architecture/device-output.md (DTR reset).
    fn disconnect_session(&self, port_name: &str);
    /// `disconnect_session` for several, with one wait for all of their writers.
    fn disconnect_sessions(&self, port_names: &[&str]) {
        for port_name in port_names {
            self.disconnect_session(port_name);
        }
    }
    /// `disconnect_session` for a port that was unplugged: nothing opens it again before `port_back`.
    fn port_lost(&self, port_name: &str) {
        self.disconnect_session(port_name);
    }
    /// `port_name` was connected again.
    fn port_back(&self, _port_name: &str) {}
}

/// Opens a port at a speed.
type PortFactory = dyn Fn(&str, u32) -> Result<Box<dyn Write + Send>, LedOutputError> + Send + Sync;

/// How long a writer waits before it starts the next packet, for one of this many bytes at this speed.
#[derive(Clone, Copy)]
pub(super) struct WriterPacing {
    /// From the start of one that is still going out.
    pub after_start: fn(usize, u32) -> Duration,
    /// From the end of one that was drained: the wire is free then, and the board may still be busy.
    pub after_drain: fn(usize, u32) -> Duration,
}

impl WriterPacing {
    pub(super) const LINK: Self = Self {
        after_start: link_pacing,
        after_drain: deaf_for,
    };

    #[cfg(test)]
    pub(super) const NONE: Self = Self {
        after_start: |_, _| Duration::ZERO,
        after_drain: |_, _| Duration::ZERO,
    };
}

/// What a writer knows of its link.
#[derive(Clone, Copy)]
struct Link {
    baud: u32,
    pacing: WriterPacing,
}

/// How long dropping a session waits for its writer to exit. A write already
/// in progress finishes or hits `OUTPUT_TIMEOUT_MS` first; past this bound the
/// writer is detached rather than stalling the caller.
pub(super) const WRITER_EXIT_TIMEOUT: Duration = Duration::from_millis(OUTPUT_TIMEOUT_MS + 100);

/// What a send that waits allows beyond its packet's wire time: a pacing wait for
/// the packet before it, then the write and the drain, each bounded by the
/// port timeout.
const CONFIRM_SLACK: Duration = Duration::from_millis(3 * OUTPUT_TIMEOUT_MS);

/// What a test says in place of the clock: whoever waits for this port has waited long enough.
#[cfg(test)]
pub(super) type TimeIsOver = Arc<dyn Fn(&str) -> bool + Send + Sync>;

/// Until when somebody waits for a port.
#[derive(Clone)]
struct Deadline {
    at: Instant,
    #[cfg(test)]
    told: Option<Arc<dyn Fn() -> bool + Send + Sync>>,
}

impl Deadline {
    fn at(at: Instant) -> Self {
        Self {
            at,
            #[cfg(test)]
            told: None,
        }
    }

    /// `None` once it is over.
    fn left(&self) -> Option<Duration> {
        let left = self.at.checked_duration_since(Instant::now());
        #[cfg(test)]
        if let Some(told) = &self.told {
            let far_off = self.at + crate::test_wait::FAR_OFF;
            let is_over = told() || Instant::now() >= far_off;
            return (!is_over).then_some(Duration::from_millis(2));
        }
        left.filter(|left| !left.is_zero())
    }
}

/// State shared between a session and its writer thread. `packet` is a
/// latest-wins slot: a send overwrites whatever the writer has not taken yet.
struct WriterSlot {
    packet: Vec<u8>,
    leds: PacketLeds,
    pending: bool,
    queued: u64,
    written: u64,
    /// Packets up to this sequence number are drained after writing.
    drain_through: u64,
    /// The next packet does not start before this.
    wire_free_at: Instant,
    last_byte_at: Option<Instant>,
    failure: Option<LedOutputError>,
    closing: bool,
    exited: bool,
    /// Somebody waited for a packet in vain, and none was written since.
    late: bool,
    /// The writer's waits so far, and those of them with a packet in hand that may not go yet.
    #[cfg(test)]
    waits: usize,
    #[cfg(test)]
    held_back: usize,
}

impl WriterSlot {
    /// `ready_at`: when the port has settled.
    fn new(ready_at: Instant) -> Self {
        Self {
            packet: Vec::new(),
            leds: PacketLeds::default(),
            pending: false,
            queued: 0,
            written: 0,
            drain_through: 0,
            wire_free_at: ready_at,
            last_byte_at: None,
            failure: None,
            closing: false,
            exited: false,
            late: false,
            #[cfg(test)]
            waits: 0,
            #[cfg(test)]
            held_back: 0,
        }
    }
}

struct WriterShared {
    slot: Mutex<WriterSlot>,
    changed: Condvar,
    /// Nothing is written before this: the open asserted DTR, and bytes sent
    /// while the bootloader owns the bus are lost. The writer waits it out, not
    /// the caller, so opening one port never holds up a send to another.
    ready_at: Instant,
    reach: PortReach,
}

impl WriterShared {
    fn lock(&self) -> std::sync::MutexGuard<'_, WriterSlot> {
        self.slot
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Wait until the writer has finished packet `seq` (or a newer one).
    fn wait_written_until(&self, seq: u64, deadline: &Deadline) -> Result<(), NotSent> {
        let mut slot = self.lock();
        loop {
            if let Some(failure) = &slot.failure {
                return Err(NotSent::failed(failure.clone()));
            }
            if slot.written >= seq {
                return Ok(());
            }
            if slot.exited {
                return Err(NotSent::failed(LedOutputError::new(
                    "LED_OUTPUT_WRITE_FAILED",
                    Some("The serial writer stopped before the packet was out.".to_string()),
                )));
            }
            let Some(left) = deadline.left() else {
                let known = std::mem::replace(&mut slot.late, true);
                return Err(NotSent::late("LED_OUTPUT_WRITE_FAILED", known));
            };
            slot = self
                .changed
                .wait_timeout(slot, left)
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .0;
        }
    }
}

/// One open port and the thread that writes to it. See
/// docs/architecture/device-output.md, "The serial write never blocks the worker".
struct WriterSession {
    shared: Arc<WriterShared>,
    baud: u32,
    thread: Option<JoinHandle<()>>,
    /// Until when its end is waited for, where it was told before.
    close_by: Option<Deadline>,
    #[cfg(test)]
    told: Option<Arc<dyn Fn() -> bool + Send + Sync>>,
}

impl WriterSession {
    fn spawn(
        port: Box<dyn Write + Send>,
        hold: PortHold,
        link: Link,
        settle: Duration,
        reach: PortReach,
    ) -> Result<Self, LedOutputError> {
        let ready_at = Instant::now() + settle;
        let shared = Arc::new(WriterShared {
            slot: Mutex::new(WriterSlot::new(ready_at)),
            changed: Condvar::new(),
            ready_at,
            reach,
        });
        let for_thread = Arc::clone(&shared);
        let thread = std::thread::Builder::new()
            .name("lumasync-serial-writer".into())
            .spawn(move || run_writer(port, hold, &for_thread, link))
            .map_err(|error| {
                LedOutputError::new("LED_OUTPUT_PORT_UNAVAILABLE", Some(error.to_string()))
            })?;
        Ok(Self {
            shared,
            baud: link.baud,
            thread: Some(thread),
            close_by: None,
            #[cfg(test)]
            told: None,
        })
    }

    /// Replace the pending packet, or report the failure that ended the writer.
    /// Copies into a buffer the writer hands back, so it does not allocate once
    /// both buffers have grown to the frame size.
    fn queue(&self, packet: &[u8], leds: PacketLeds, drain: bool) -> Result<u64, LedOutputError> {
        let mut slot = self.shared.lock();
        if let Some(failure) = &slot.failure {
            return Err(failure.clone());
        }
        if slot.exited {
            return Err(LedOutputError::new(
                "LED_OUTPUT_PORT_UNAVAILABLE",
                Some("The serial writer has stopped.".to_string()),
            ));
        }
        slot.packet.clear();
        slot.packet.extend_from_slice(packet);
        slot.leds = leds;
        self.shared.reach.given(leds);
        slot.pending = true;
        slot.last_byte_at =
            Some(Instant::now().max(slot.wire_free_at) + wire_duration(packet.len(), self.baud));
        slot.queued += 1;
        let seq = slot.queued;
        if drain {
            slot.drain_through = seq;
        }
        drop(slot);
        self.shared.changed.notify_all();
        Ok(seq)
    }

    /// Its writer takes nothing any more.
    fn is_dead(&self) -> bool {
        let slot = self.shared.lock();
        slot.failure.is_some() || slot.exited
    }

    #[cfg(test)]
    fn wait_idle(&self) {
        let seq = self.shared.lock().queued;
        let until = Instant::now().max(self.shared.ready_at) + crate::test_wait::FAR_OFF;
        let _ = self.shared.wait_written_until(seq, &Deadline::at(until));
    }
}

impl WriterSession {
    fn tell_to_close(&mut self, by: Instant) -> Deadline {
        self.shared.lock().closing = true;
        self.shared.changed.notify_all();
        let by = Deadline {
            #[cfg(test)]
            told: self.told.clone(),
            ..Deadline::at(by)
        };
        self.close_by.insert(by).clone()
    }
}

/// Drops them with one wait for all of their writers.
fn close_all(mut sessions: Vec<WriterSession>) {
    let by = Instant::now() + WRITER_EXIT_TIMEOUT;
    for session in &mut sessions {
        session.tell_to_close(by);
    }
}

impl Drop for WriterSession {
    fn drop(&mut self) {
        let deadline = match self.close_by.take() {
            Some(told) => told,
            None => self.tell_to_close(Instant::now() + WRITER_EXIT_TIMEOUT),
        };
        let mut slot = self.shared.lock();
        while !slot.exited {
            let Some(left) = deadline.left() else {
                break;
            };
            slot = self
                .shared
                .changed
                .wait_timeout(slot, left)
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .0;
        }
        let exited = slot.exited;
        drop(slot);

        if let Some(thread) = self.thread.take() {
            if exited {
                let _ = thread.join();
            } else {
                log::warn!(
                    "[serial-writer] writer still inside a write after {}ms; detached",
                    WRITER_EXIT_TIMEOUT.as_millis()
                );
            }
        }
    }
}

/// The writer thread: takes the newest packet, writes it, then waits out its
/// wire time before taking another, so the OS buffer never holds a backlog.
/// The first write also waits for the settle; a close cuts that wait short.
fn run_writer(mut port: Box<dyn Write + Send>, hold: PortHold, shared: &WriterShared, link: Link) {
    thread_priority::raise();
    let Link { baud, pacing } = link;
    let mut packet = Vec::new();
    loop {
        let (seq, leds, drain) = {
            let mut slot = shared.lock();
            loop {
                if slot.closing {
                    break;
                }
                let now = Instant::now();
                if slot.pending && now >= slot.wire_free_at {
                    slot.last_byte_at = Some(now + wire_duration(slot.packet.len(), baud));
                    // For what is queued while this one is written; what the write took is seen after it.
                    slot.wire_free_at = now + (pacing.after_start)(slot.packet.len(), baud);
                    break;
                }
                #[cfg(test)]
                {
                    slot.waits += 1;
                    slot.held_back += usize::from(slot.pending);
                }
                slot = if slot.pending {
                    let wire_free_in = slot.wire_free_at - now;
                    shared
                        .changed
                        .wait_timeout(slot, wire_free_in)
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .0
                } else {
                    shared
                        .changed
                        .wait(slot)
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                };
            }
            if slot.closing {
                break;
            }
            std::mem::swap(&mut packet, &mut slot.packet);
            slot.pending = false;
            (slot.queued, slot.leds, slot.queued <= slot.drain_through)
        };

        let started = Instant::now();
        let mut result = port.write_all(&packet).map_err(|error| {
            LedOutputError::new("LED_OUTPUT_WRITE_FAILED", Some(error.to_string()))
        });
        if drain && result.is_ok() {
            result = port.flush().map_err(|error| {
                LedOutputError::new("LED_OUTPUT_FLUSH_FAILED", Some(error.to_string()))
            });
        }
        // A drained packet is already off the wire; anything else is still
        // shifting out for its wire time from when it started.
        let wire_free_at = if drain {
            Instant::now() + (pacing.after_drain)(packet.len(), baud)
        } else {
            started + (pacing.after_start)(packet.len(), baud)
        };

        let mut slot = shared.lock();
        slot.wire_free_at = wire_free_at;
        slot.written = seq;
        // The failure is published with `written`, under one lock: a waiter woken in between
        // (by another send) would otherwise see its packet written and no failure, and
        // report a failed write as done.
        if let Err(error) = result {
            slot.failure = Some(error);
            shared.reach.failed(leds);
            drop(slot);
            break;
        }
        slot.late = false;
        let waiting = if slot.pending { slot.leds.strip } else { 0 };
        shared.reach.written(leds, waiting);
        drop(slot);
        shared.changed.notify_all();
    }

    // Closed before `exited` is published, so a reopen right after a
    // disconnect does not find the port still held.
    drop(port);
    drop(hold);
    let mut slot = shared.lock();
    slot.exited = true;
    drop(slot);
    shared.changed.notify_all();
}

/// The writers by port, and the ports being opened right now by a caller that let go of the lock
/// to do it.
#[derive(Default)]
struct Sessions {
    live: HashMap<String, WriterSession>,
    opening: HashSet<String>,
    /// Ports disconnected while their open was in flight: the open's handle is closed, not kept.
    dropped_while_opening: HashSet<String>,
    /// Ports whose open somebody waited for in vain, until it is over. Nobody else waits for it.
    late_opens: HashSet<String>,
    /// Ports that were unplugged and not connected since. A run that has not ended yet still writes to
    /// them, and would open one the moment it is back, exclusively, ahead of the connect that brings
    /// the strip back.
    lost: HashSet<String>,
    /// The speed each port is opened at; the default where none was said.
    speeds: HashMap<String, u32>,
    /// Kept when a port is closed.
    reach: HashMap<String, PortReach>,
}

impl Sessions {
    fn speed_of(&self, port_name: &str) -> u32 {
        *self.speeds.get(port_name).unwrap_or(&DEFAULT_SERIAL_BAUD)
    }

    fn reach_of(&mut self, port_name: &str) -> PortReach {
        let of_the_port = self.reach.entry(port_name.to_string());
        of_the_port.or_default().clone()
    }

    /// Takes the session out for the caller to drop once it has let go of the lock, and has an open
    /// that is in flight throw its handle away.
    fn take_out(&mut self, port_name: &str) -> Option<WriterSession> {
        if self.opening.contains(port_name) {
            self.dropped_while_opening.insert(port_name.to_string());
        }
        self.live.remove(port_name)
    }
}

/// A packet given to a writer.
struct Queued {
    shared: Arc<WriterShared>,
    seq: u64,
}

pub(super) struct SerialLedPacketSender(Arc<PortWriters>);

/// What the sender keeps, shared with the threads that open a port for it.
struct PortWriters {
    sessions: Mutex<Sessions>,
    /// Woken when an open finishes, for callers waiting on the same port.
    opened: Condvar,
    port_factory: Arc<PortFactory>,
    /// How long a newly opened handle's writer holds its first byte back.
    settle: Duration,
    pacing: WriterPacing,
    #[cfg(test)]
    time_is_over: Option<TimeIsOver>,
}

impl SerialLedPacketSender {
    fn new(port_factory: Arc<PortFactory>, settle: Duration, pacing: WriterPacing) -> Self {
        Self(Arc::new(PortWriters {
            sessions: Mutex::new(Sessions::default()),
            opened: Condvar::new(),
            port_factory,
            settle,
            pacing,
            #[cfg(test)]
            time_is_over: None,
        }))
    }

    #[cfg(test)]
    pub(super) fn with_port_factory_for_tests<F>(factory: F) -> Self
    where
        F: Fn(&str) -> Result<Box<dyn Write + Send>, LedOutputError> + Send + Sync + 'static,
    {
        Self::new(at_any_speed(factory), Duration::ZERO, WriterPacing::NONE)
    }

    #[cfg(test)]
    pub(super) fn with_settle_for_tests<F>(factory: F, settle: Duration) -> Self
    where
        F: Fn(&str) -> Result<Box<dyn Write + Send>, LedOutputError> + Send + Sync + 'static,
    {
        Self::new(at_any_speed(factory), settle, WriterPacing::NONE)
    }

    #[cfg(test)]
    pub(super) fn with_pacing_for_tests<F>(factory: F, pacing: WriterPacing) -> Self
    where
        F: Fn(&str) -> Result<Box<dyn Write + Send>, LedOutputError> + Send + Sync + 'static,
    {
        Self::new(at_any_speed(factory), Duration::ZERO, pacing)
    }

    /// At its production pace, over ports that are told their speed.
    #[cfg(test)]
    pub(super) fn with_speeds_for_tests<F>(factory: F) -> Self
    where
        F: Fn(&str, u32) -> Result<Box<dyn Write + Send>, LedOutputError> + Send + Sync + 'static,
    {
        Self::new(Arc::new(factory), Duration::ZERO, WriterPacing::LINK)
    }

    #[cfg(test)]
    pub(super) fn writer_waits(&self, port_name: &str) -> usize {
        let sessions = self.0.sessions.lock().expect("sessions lock");
        let waits = sessions.live[port_name].shared.lock().waits;
        waits
    }

    /// How often `port_name`'s writer had a packet in hand and had to wait before it.
    #[cfg(test)]
    pub(super) fn writer_held_back(&self, port_name: &str) -> usize {
        let sessions = self.0.sessions.lock().expect("sessions lock");
        let held_back = sessions.live[port_name].shared.lock().held_back;
        held_back
    }

    /// What the ports opened from here on take to settle.
    #[cfg(test)]
    pub(super) fn settle_for_tests(&mut self, settle: Duration) {
        self.before_its_use().settle = settle;
    }

    #[cfg(test)]
    fn before_its_use(&mut self) -> &mut PortWriters {
        Arc::get_mut(&mut self.0).expect("nobody opens a port meanwhile")
    }

    /// Nobody gives up on a port before `is_over` says so of it.
    #[cfg(test)]
    pub(super) fn on_time_for_tests(mut self, is_over: TimeIsOver) -> Self {
        self.before_its_use().time_is_over = Some(is_over);
        self
    }
}

impl PortWriters {
    /// For whoever waits for all of `ports`.
    #[cfg_attr(not(test), allow(unused_variables))]
    fn until(&self, ports: &[&str], at: Instant) -> Deadline {
        #[cfg(test)]
        let told = self.time_is_over.clone().map(|is_over| {
            let ports: Vec<String> = ports.iter().map(|port| port.to_string()).collect();
            Arc::new(move || ports.iter().all(|port| is_over(port)))
                as Arc<dyn Fn() -> bool + Send + Sync>
        });
        Deadline {
            #[cfg(test)]
            told,
            ..Deadline::at(at)
        }
    }

    fn lock_sessions(&self) -> Result<std::sync::MutexGuard<'_, Sessions>, LedOutputError> {
        self.sessions.lock().map_err(lock_failed)
    }

    /// The sessions with `port_name`'s writer in them, opening the port first if needed. The
    /// open runs with the lock let go: a CH340 or FTDI port takes over 100 ms to open, and every
    /// other port's frames would wait behind it. A second caller for the same port waits for that
    /// open instead of starting its own.
    fn ensure_open(
        &self,
        port_name: &str,
    ) -> Result<std::sync::MutexGuard<'_, Sessions>, LedOutputError> {
        let mut sessions = self.lock_sessions()?;
        loop {
            if sessions.live.contains_key(port_name) {
                return Ok(sessions);
            }
            if sessions.opening.contains(port_name) {
                if sessions.late_opens.contains(port_name) {
                    return Err(still_opening());
                }
                sessions = self.opened.wait(sessions).map_err(lock_failed)?;
                continue;
            }
            if sessions.lost.contains(port_name) {
                return Err(LedOutputError::new(
                    "LED_OUTPUT_PORT_OPEN_FAILED",
                    Some("The port was unplugged and has not been connected since.".to_string()),
                ));
            }
            sessions.opening.insert(port_name.to_string());
            let link = Link {
                baud: sessions.speed_of(port_name),
                pacing: self.pacing,
            };
            let reach = sessions.reach_of(port_name);
            drop(sessions);
            let session = PortHold::for_a_strip(port_name)
                .ok_or_else(|| {
                    let why = Some(HELD_BY_A_KIT.to_string());
                    LedOutputError::new("LED_OUTPUT_PORT_OPEN_FAILED", why)
                })
                .and_then(|hold| Ok((hold, (self.port_factory)(port_name, link.baud)?)))
                .and_then(|(hold, opened)| {
                    WriterSession::spawn(opened, hold, link, self.settle, reach)
                });
            #[cfg(test)]
            let session = session.map(|mut session| {
                session.told = self.until(&[port_name], Instant::now()).told;
                session
            });
            let mut relocked = self.lock_sessions()?;
            relocked.opening.remove(port_name);
            relocked.late_opens.remove(port_name);
            let dropped = relocked.dropped_while_opening.remove(port_name);
            self.opened.notify_all();
            match session {
                Ok(session) if dropped => {
                    drop(relocked);
                    drop(session);
                    return Err(LedOutputError::new(
                        "LED_OUTPUT_PORT_UNAVAILABLE",
                        Some("The port was disconnected while it was being opened.".to_string()),
                    ));
                }
                Ok(session) => {
                    relocked.live.insert(port_name.to_string(), session);
                    return Ok(relocked);
                }
                Err(error) => return Err(error),
            }
        }
    }

    /// Queue `packet` on the port's writer, opening the port first if needed.
    /// The open stays on the caller, so a port that will not open fails this
    /// call with its coded error; the settle after it is the writer's. A writer
    /// that has failed is removed here, so the error reaches the caller once
    /// and the next send reopens the port.
    fn queue(
        &self,
        port_name: &str,
        packet: &[u8],
        leds: PacketLeds,
        drain: bool,
    ) -> Result<Queued, LedOutputError> {
        let sessions = self.ensure_open(port_name)?;
        Self::queue_on(sessions, port_name, packet, leds, drain)?.ok_or_else(|| {
            LedOutputError::new(
                "LED_OUTPUT_PORT_UNAVAILABLE",
                Some("Port session could not be created for output write.".to_string()),
            )
        })
    }

    /// `queue` over a port that is open; `None` where it is not.
    fn queue_on(
        mut sessions: std::sync::MutexGuard<'_, Sessions>,
        port_name: &str,
        packet: &[u8],
        leds: PacketLeds,
        drain: bool,
    ) -> Result<Option<Queued>, LedOutputError> {
        let Some(session) = sessions.live.get(port_name) else {
            return Ok(None);
        };

        match session.queue(packet, leds, drain) {
            Ok(seq) => Ok(Some(Queued {
                shared: Arc::clone(&session.shared),
                seq,
            })),
            Err(error) => {
                let dead = sessions.live.remove(port_name);
                drop(sessions);
                // On the caller, once per failure: it waits (at most `WRITER_EXIT_TIMEOUT`) for
                // the port to close, so the next send's reopen does not find it still held.
                drop(dead);
                Err(error)
            }
        }
    }

    /// Remove `port_name`'s session if it is still the one behind `shared`.
    fn remove_if_current(&self, port_name: &str, shared: &Arc<WriterShared>) {
        let removed = self.lock_sessions().ok().and_then(|mut sessions| {
            let current = sessions
                .live
                .get(port_name)
                .is_some_and(|session| Arc::ptr_eq(&session.shared, shared));
            current.then(|| sessions.live.remove(port_name)).flatten()
        });
        drop(removed);
    }
}

impl Default for SerialLedPacketSender {
    fn default() -> Self {
        Self::new(
            Arc::new(|port_name: &str, baud| {
                port_builder(port_name, baud)
                    .timeout(Duration::from_millis(OUTPUT_TIMEOUT_MS))
                    .open()
                    .map(|port| port as Box<dyn Write + Send>)
                    .map_err(|error| {
                        LedOutputError::new("LED_OUTPUT_PORT_OPEN_FAILED", Some(error.to_string()))
                    })
            }),
            // Connect opens, settles, verifies and then *drops* its handle, so
            // this open is a second DTR assert and a second auto-reset. Frame 1
            // is written into the bootloader without it.
            Duration::from_millis(BOOTLOADER_SETTLE_DELAY_MS),
            WriterPacing::LINK,
        )
    }
}

fn still_opening() -> LedOutputError {
    LedOutputError::new(
        "LED_OUTPUT_PORT_OPEN_FAILED",
        Some("The port is still being opened.".to_string()),
    )
}

impl LedPacketSender for SerialLedPacketSender {
    fn send(&self, port_name: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        self.send_frame(port_name, packet, PacketLeds::default())
    }

    fn send_frame(
        &self,
        port_name: &str,
        packet: &[u8],
        leds: PacketLeds,
    ) -> Result<(), LedOutputError> {
        self.0.queue(port_name, packet, leds, false).map(|_| ())
    }

    fn reach(&self, port_name: &str) -> PortReach {
        let sessions = self.0.lock_sessions();
        sessions.map_or_else(
            |_| PortReach::default(),
            |mut sessions| sessions.reach_of(port_name),
        )
    }

    fn repeat(
        &self,
        port_name: &str,
        packet: &[u8],
        leds: PacketLeds,
    ) -> Result<bool, LedOutputError> {
        PortWriters::queue_on(self.0.lock_sessions()?, port_name, packet, leds, false)
            .map(|queued| queued.is_some())
    }

    fn send_and_wait(&self, port_name: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        let (port, packet) = (port_name.to_string(), packet.to_vec());
        let leds = PacketLeds::default();
        let mut sent = self.send_all_and_wait(&[PortPacket { port, packet, leds }]);
        sent.pop()
            .unwrap_or(Ok(()))
            .map_err(|failure| failure.error)
    }

    fn send_all_and_wait(&self, sends: &[PortPacket]) -> Vec<Result<(), NotSent>> {
        self.0.send_all_and_wait(sends)
    }

    fn open(&self, port_name: &str) -> Result<(), LedOutputError> {
        self.0.ensure_open(port_name).map(|_| ())
    }

    fn open_all(&self, port_names: &[&str]) -> Vec<Result<(), NotSent>> {
        self.0.open_all(port_names)
    }

    fn set_speed(&self, port_name: &str, baud: u32) {
        let removed = self.0.lock_sessions().ok().and_then(|mut sessions| {
            if sessions.speed_of(port_name) == baud {
                return None;
            }
            sessions.speeds.insert(port_name.to_string(), baud);
            sessions.take_out(port_name)
        });
        drop(removed);
    }

    fn last_byte_at(&self, port_name: &str) -> Option<Instant> {
        let sessions = self.0.lock_sessions().ok()?;
        let session = sessions.live.get(port_name)?;
        let slot = session.shared.lock();
        slot.last_byte_at
    }

    #[cfg(test)]
    fn wait_idle(&self, port_name: &str) {
        let sessions = self.0.sessions.lock().expect("sessions lock");
        if let Some(session) = sessions.live.get(port_name) {
            session.wait_idle();
        }
    }

    fn disconnect_session(&self, port_name: &str) {
        let removed = self
            .0
            .lock_sessions()
            .ok()
            .and_then(|mut sessions| sessions.take_out(port_name));
        drop(removed);
    }

    fn disconnect_sessions(&self, port_names: &[&str]) {
        let removed: Vec<WriterSession> = self
            .0
            .lock_sessions()
            .map(|mut sessions| {
                let ports = port_names.iter();
                ports.filter_map(|port| sessions.take_out(port)).collect()
            })
            .unwrap_or_default();
        close_all(removed);
    }

    fn port_lost(&self, port_name: &str) {
        // Before the drop, so no send in between opens it again.
        if let Ok(mut sessions) = self.0.lock_sessions() {
            sessions.lost.insert(port_name.to_string());
        }
        self.disconnect_session(port_name);
    }

    fn port_back(&self, port_name: &str) {
        if let Ok(mut sessions) = self.0.lock_sessions() {
            sessions.lost.remove(port_name);
        }
    }
}

// ---------------------------------------------------------------------------
// LedOutputBridge
// ---------------------------------------------------------------------------

/// Owns the serial packet sender and exposes the encode-agnostic write path
/// shared by the Solid and Ambilight runtimes and by `SerialSink`.
#[derive(Clone)]
pub struct LedOutputBridge {
    sender: Arc<dyn LedPacketSender>,
}

impl LedOutputBridge {
    /// Build a bridge backed by the real `serialport` crate.
    pub fn new() -> Self {
        Self {
            sender: Arc::new(SerialLedPacketSender::default()),
        }
    }

    /// Build a bridge over an injected sender, for tests that need to
    /// observe writes without opening a real port.
    #[cfg(test)]
    pub fn from_sender(sender: Arc<dyn LedPacketSender>) -> Self {
        Self { sender }
    }

    /// The production serial writer over injected ports, unpaced and unsettled.
    #[cfg(test)]
    pub fn with_serial_writer_for_tests<F>(factory: F) -> Self
    where
        F: Fn(&str) -> Result<Box<dyn Write + Send>, LedOutputError> + Send + Sync + 'static,
    {
        Self {
            sender: Arc::new(SerialLedPacketSender::with_port_factory_for_tests(factory)),
        }
    }

    /// `with_serial_writer_for_tests` where nobody gives up on a port before `is_over` says so of it.
    #[cfg(test)]
    pub fn with_serial_writer_on_time_for_tests<F>(
        factory: F,
        is_over: impl Fn(&str) -> bool + Send + Sync + 'static,
    ) -> Self
    where
        F: Fn(&str) -> Result<Box<dyn Write + Send>, LedOutputError> + Send + Sync + 'static,
    {
        let sender = SerialLedPacketSender::with_port_factory_for_tests(factory);
        Self {
            sender: Arc::new(sender.on_time_for_tests(Arc::new(is_over))),
        }
    }

    /// The production serial writer at its production pace, over injected ports.
    #[cfg(test)]
    pub fn with_paced_serial_writer_for_tests<F>(factory: F) -> Self
    where
        F: Fn(&str) -> Result<Box<dyn Write + Send>, LedOutputError> + Send + Sync + 'static,
    {
        Self {
            sender: Arc::new(SerialLedPacketSender::with_pacing_for_tests(
                factory,
                WriterPacing::LINK,
            )),
        }
    }

    #[cfg(test)]
    pub fn wait_idle_for_tests(&self, port_name: &str) {
        self.sender.wait_idle(port_name);
    }

    /// Drop the cached port handle for `port_name`. `SerialSink::stop` still
    /// never calls this on a same-port transition — see the rationale
    /// comment there — but `release_others` (lighting_mode/strip_records.rs) calls it
    /// when the active port switches to a different one, and a failed write
    /// still drops its dead handle on the next `SerialLedPacketSender::send`.
    pub fn disconnect_session(&self, port_name: &str) {
        self.sender.disconnect_session(port_name);
    }

    /// `disconnect_session` for several, with one wait for all of their writers.
    pub fn disconnect_sessions(&self, port_names: &[&str]) {
        self.sender.disconnect_sessions(port_names);
    }

    /// `port_name` was unplugged: drops its handle, and refuses every write to it until `port_back`.
    pub fn port_lost(&self, port_name: &str) {
        self.sender.port_lost(port_name);
    }

    /// `port_name` was connected again: writes open it as before.
    pub fn port_back(&self, port_name: &str) {
        self.sender.port_back(port_name);
    }

    /// `LedPacketSender::repeat`.
    pub fn repeat_packet(
        &self,
        port_name: &str,
        packet: &[u8],
        leds: PacketLeds,
    ) -> Result<bool, LedOutputError> {
        self.sender.repeat(port_name, packet, leds)
    }

    /// `LedPacketSender::reach`.
    pub fn reach(&self, port_name: &str) -> PortReach {
        self.sender.reach(port_name)
    }

    /// `LedPacketSender::set_speed`.
    pub fn set_speed(&self, port_name: &str, baud: u32) {
        self.sender.set_speed(port_name, baud);
    }

    /// `LedPacketSender::last_byte_at`.
    pub fn last_byte_at(&self, port_name: &str) -> Option<Instant> {
        self.sender.last_byte_at(port_name)
    }

    /// Write `packet` to the port `status` names as connected. Test-only convenience over
    /// `send_packet_to_port`.
    #[cfg(test)]
    pub fn send_packet(
        &self,
        status: &SerialConnectionStatus,
        packet: &[u8],
    ) -> Result<(), LedOutputError> {
        if !status.connected {
            return Err(LedOutputError::new(
                "LED_OUTPUT_DEVICE_NOT_CONNECTED",
                Some("Last known device state is disconnected.".to_string()),
            ));
        }

        let port_name = status.port_name.clone().ok_or_else(|| {
            LedOutputError::new(
                "LED_OUTPUT_PORT_UNAVAILABLE",
                Some("No connected serial port is recorded in connection state.".to_string()),
            )
        })?;

        self.send_packet_to_port(&port_name, packet, PacketLeds::default())
    }

    /// Write `packet` to `port_name`, opening or reusing a cached session on
    /// the underlying sender as needed.
    pub fn send_packet_to_port(
        &self,
        port_name: &str,
        packet: &[u8],
        leds: PacketLeds,
    ) -> Result<(), LedOutputError> {
        self.sender.send_frame(port_name, packet, leds)
    }

    /// One-shot writes, one for each port: returns once each packet has left the host, with an answer
    /// for each in the order given.
    pub fn send_all_and_wait(&self, sends: &[PortPacket]) -> Vec<Result<(), NotSent>> {
        self.sender.send_all_and_wait(sends)
    }

    /// `LedPacketSender::open`.
    pub fn open(&self, port_name: &str) -> Result<(), LedOutputError> {
        self.sender.open(port_name)
    }

    /// `LedPacketSender::open_all`.
    pub fn open_all(&self, port_names: &[&str]) -> Vec<Result<(), NotSent>> {
        self.sender.open_all(port_names)
    }
}

impl Default for LedOutputBridge {
    fn default() -> Self {
        Self::new()
    }
}

fn lock_failed<T>(error: std::sync::PoisonError<T>) -> LedOutputError {
    LedOutputError::new("LED_OUTPUT_SESSION_LOCK_FAILED", Some(error.to_string()))
}

#[cfg(test)]
fn at_any_speed<F>(factory: F) -> Arc<PortFactory>
where
    F: Fn(&str) -> Result<Box<dyn Write + Send>, LedOutputError> + Send + Sync + 'static,
{
    Arc::new(move |port_name: &str, _| factory(port_name))
}
