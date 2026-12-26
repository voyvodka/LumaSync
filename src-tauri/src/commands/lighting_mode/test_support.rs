//! Fakes for the lighting transaction's tests. Nothing here reaches a bridge,
//! opens a serial port or captures the screen: Hue is a driver that publishes
//! into a real `HueOutputLive`, the strip is a recording packet sender, and
//! capture is a still frame.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use serialport::{SerialPortInfo, SerialPortType, UsbPortInfo};
use tauri::test::MockRuntime;
use tauri::{App, AppHandle, Listener, Manager};

use super::hue_driver::{HueAreaVerdict, HueDriver, HueDriverHandle, HueFuture};
use super::outputs::WledPowerOffHandle;
use super::runtime::{frame_sources_over, LightingRuntimeOwner};
use super::{
    stop_lighting_blocking, AppliedModeProbe, LightingRuntimeState, ACTIVE_AMBILIGHT_WORKERS,
    AMBILIGHT_CAPTURE_ATTEMPTS,
};
use crate::commands::ambilight_capture::scripted::ScriptedCapture;
use crate::commands::ambilight_capture::{
    AmbilightCaptureError, AmbilightFrameSource, CapturedFrame, LatestFrame, Seen,
};
use crate::commands::device_connection::{SerialPortAccess, SerialPortIo, SettledPort};
use crate::commands::device_handshake::SerialRoundTrip;
use crate::commands::hue::commands::GiveUp;
use crate::commands::hue::frame::{
    HueAreaChannel, HueColorSender, HueColorUpdate, HueFrameRx, HueScreenRegion,
};
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::hue::state_store::{
    status_with, HueActiveOutputContext, HueOutputLive, HueRuntimeCommandResult, HueRuntimeState,
    HueRuntimeStateStore, HueRuntimeTriggerSource, StartHueStreamRequest,
};
use crate::commands::led_output::{LedOutputBridge, LedOutputError, LedPacketSender};
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::local_reconnect::WledAskHandle;
use crate::commands::on_screen::OnScreenState;
use crate::commands::runtime_telemetry::RuntimeTelemetryState;
use crate::commands::shell_state::{ShellStateStore, SHELL_STATE_CHANGED_EVENT};
use crate::commands::status::CommandStatus;
use crate::commands::wled_discovery::WledDeviceInfo;

use super::snapshot::LIGHTING_RUNTIME_CHANGED_EVENT;
use super::worker::{WorkerPacing, WorkerTime};
use crate::test_wait::wait_until;

pub(crate) const PORT: &str = "COM-TEST";

/// A board that answers nothing it is asked.
pub(crate) struct SilentBoard;

impl SerialRoundTrip for SilentBoard {
    fn write_all(&mut self, _bytes: &[u8]) -> std::io::Result<()> {
        Ok(())
    }

    fn read_with_timeout(&mut self, _buf: &mut [u8], _timeout: Duration) -> std::io::Result<usize> {
        Ok(0)
    }
}

pub(crate) fn listed_port(port_name: String) -> SerialPortInfo {
    SerialPortInfo {
        port_name,
        port_type: SerialPortType::UsbPort(UsbPortInfo {
            vid: 0x1A86,
            pid: 0x7523,
            serial_number: None,
            manufacturer: None,
            product: None,
            location: None,
        }),
    }
}

/// `PORT` is plugged in and opens whenever it is asked for.
struct PluggedIn;

impl SerialPortIo for PluggedIn {
    fn available_ports(&self) -> serialport::Result<Vec<SerialPortInfo>> {
        Ok(vec![listed_port(PORT.to_string())])
    }

    fn open_and_settle(&self, _port: &str) -> serialport::Result<SettledPort> {
        Ok(Box::new(SilentBoard))
    }
}

/// Aborts the test binary when the test holding it outlives `limit`. A worker
/// join, a sender wait or a drop that never returns otherwise holds `cargo
/// test` until the CI job times out — one such run sat for 13 hours. Declare
/// it first, so it is dropped last and covers the test's drops too.
pub(crate) struct Watchdog {
    done: Arc<(Mutex<bool>, std::sync::Condvar)>,
}

impl Watchdog {
    pub(crate) fn arm(test: &'static str, limit: Duration) -> Self {
        let done = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
        let flag = Arc::clone(&done);
        std::thread::spawn(move || {
            let (lock, finished) = &*flag;
            let mut guard = lock.lock().unwrap_or_else(|err| err.into_inner());
            // Counted, not timed: a machine that stands still counts no further.
            const LOOK: Duration = Duration::from_millis(10);
            for _ in 0..limit.as_millis() / LOOK.as_millis() {
                (guard, _) = finished
                    .wait_timeout_while(guard, LOOK, |done| !*done)
                    .unwrap_or_else(|err| err.into_inner());
                if *guard {
                    break;
                }
            }
            if !*guard {
                // Not `eprintln!`: the harness captures that, and an abort
                // throws the captured output away.
                use std::io::Write;
                let _ = writeln!(
                    std::io::stderr(),
                    "{test} still running after {limit:?}: aborting rather than hanging"
                );
                std::process::abort();
            }
        });
        Self { done }
    }
}

impl Drop for Watchdog {
    fn drop(&mut self) {
        let (lock, finished) = &*self.done;
        *lock.lock().unwrap_or_else(|err| err.into_inner()) = true;
        finished.notify_all();
    }
}

/// Every test that can start an ambilight worker takes this, since workers
/// share a process-wide counter other tests assert on. The workers of one that failed under it are
/// stopped here, or every test after it would count them and fail too.
pub(crate) fn worker_test_guard() -> MutexGuard<'static, ()> {
    let guard = super::WORKER_TEST_GUARD.lock();
    let mut started = super::WORKERS_UNDER_THE_GUARD.lock().unwrap();
    match guard {
        Ok(guard) => {
            started.clear();
            guard
        }
        Err(poisoned) => {
            super::WORKER_TEST_GUARD.clear_poison();
            for cancel in started.drain(..).filter_map(|cancel| cancel.upgrade()) {
                cancel.store(true, Ordering::Relaxed);
            }
            drop(started);
            wait_until("the workers of the test that failed are over", || {
                ACTIVE_AMBILIGHT_WORKERS.load(Ordering::SeqCst) == 0
            });
            poisoned.into_inner()
        }
    }
}

/// `run` over each of the cases on all cores, for work that is a processor's alone; the answers in the
/// order of the cases.
pub(super) fn side_by_side<T: Sync, R: Send>(cases: &[T], run: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let next = AtomicUsize::new(0);
    let done: Mutex<Vec<(usize, R)>> = Mutex::default();
    let at_once = std::thread::available_parallelism().map_or(1, usize::from);
    std::thread::scope(|scope| {
        for _ in 0..at_once.min(cases.len()) {
            scope.spawn(|| {
                while let Some((n, case)) = {
                    let n = next.fetch_add(1, Ordering::Relaxed);
                    cases.get(n).map(|case| (n, case))
                } {
                    let answer = run(case);
                    done.lock().expect("no answer panicked").push((n, answer));
                }
            });
        }
    });
    let mut done = done.into_inner().expect("no answer panicked");
    done.sort_by_key(|(n, _)| *n);
    done.into_iter().map(|(_, answer)| answer).collect()
}

/// A worker's time on which a wait is over at once, this much later than it was asked for. It stands
/// still from where `run_to` says on, however long the machine takes to get there and back.
pub(super) struct SteppedTime {
    started: Instant,
    late: Duration,
    now: Mutex<Duration>,
    ends: Mutex<Duration>,
}

impl SteppedTime {
    pub(super) fn late_by(late: Duration) -> Arc<Self> {
        Arc::new(Self {
            started: Instant::now(),
            late,
            now: Mutex::default(),
            ends: Mutex::new(Duration::MAX),
        })
    }

    /// Stands still until `run_to`.
    pub(super) fn standing() -> Arc<Self> {
        let time = Self::late_by(Duration::ZERO);
        *time.ends.lock().unwrap() = Duration::ZERO;
        time
    }

    /// Goes on to `ends`, and returns once the worker has done all there was to do on the way.
    pub(super) fn run_to(&self, ends: Duration) {
        *self.ends.lock().unwrap() = ends;
        wait_until("the worker comes to its end", || {
            *self.now.lock().unwrap() >= ends
        });
    }

    pub(super) fn pacing(self: &Arc<Self>, capture_interval: Duration) -> WorkerPacing {
        let clock = Arc::clone(self);
        WorkerPacing {
            clock: Arc::new(move || clock.now()),
            time: self.clone(),
            ..WorkerPacing::live(capture_interval)
        }
    }
}

impl WorkerTime for SteppedTime {
    fn now(&self) -> Instant {
        self.started + *self.now.lock().unwrap()
    }

    fn wait_until(&self, until: Instant, frames: Option<(&LatestFrame, Seen)>) -> bool {
        if let Some((slot, seen)) = frames {
            if slot.wait_beyond(seen, Duration::ZERO) {
                return true;
            }
            if slot.pokes() != seen.pokes {
                return false;
            }
        }
        if *self.now.lock().unwrap() >= *self.ends.lock().unwrap() {
            std::thread::sleep(Duration::from_millis(1));
            return false;
        }
        let mut now = self.now.lock().unwrap();
        let until = until.saturating_duration_since(self.started);
        if until > *now {
            *now = until + self.late;
        }
        false
    }
}

/// The running worker has looked at its picture `times` more: long enough for anything it does with one
/// to have happened. With `worker_test_guard`, since the count is the whole program's.
pub(super) fn let_the_worker_run(times: usize) {
    let from = AMBILIGHT_CAPTURE_ATTEMPTS.load(Ordering::SeqCst);
    wait_until("the worker stands still", || {
        AMBILIGHT_CAPTURE_ATTEMPTS.load(Ordering::SeqCst) >= from + times
    });
}

/// One ordered record of what the hardware saw, shared by every fake.
#[derive(Default)]
pub(crate) struct EventLog {
    seq: AtomicU64,
    /// USB writes fail until this entry is in the log.
    usb_fails_until: Mutex<Option<&'static str>>,
    entries: Mutex<Vec<(u64, String)>>,
    packets: Mutex<Vec<(u64, Vec<u8>)>>,
    /// Ports whose cached writer was dropped; kept apart from `entries`, which tests match exactly.
    forgotten: Mutex<Vec<String>>,
    /// Runs before each entry, for what came earlier and is not here yet.
    catch_up: std::sync::OnceLock<Box<dyn Fn() + Send + Sync>>,
}

impl EventLog {
    pub(crate) fn next(&self) -> u64 {
        self.seq.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// `before` runs ahead of every entry from here on. It writes none itself.
    pub(crate) fn catch_up_with(&self, before: impl Fn() + Send + Sync + 'static) {
        assert!(self.catch_up.set(Box::new(before)).is_ok(), "set once");
    }

    /// The events with their places in the order of everything that took a `next`.
    pub(crate) fn events_in_order(&self) -> Vec<(u64, String)> {
        self.entries.lock().unwrap().clone()
    }

    pub(crate) fn record(&self, entry: impl Into<String>) -> u64 {
        if let Some(catch_up) = self.catch_up.get() {
            catch_up();
        }
        let seq = self.next();
        self.entries.lock().unwrap().push((seq, entry.into()));
        seq
    }

    /// The events, minus strip packets.
    pub(crate) fn events(&self) -> Vec<String> {
        self.entries
            .lock()
            .unwrap()
            .iter()
            .map(|(_, e)| e.clone())
            .collect()
    }

    pub(crate) fn seq_of(&self, entry: &str) -> Option<u64> {
        self.entries
            .lock()
            .unwrap()
            .iter()
            .find(|(_, e)| e == entry)
            .map(|(seq, _)| *seq)
    }

    pub(crate) fn packets(&self) -> Vec<(u64, Vec<u8>)> {
        self.packets.lock().unwrap().clone()
    }

    pub(crate) fn forgotten(&self) -> Vec<String> {
        self.forgotten.lock().unwrap().clone()
    }

    pub(crate) fn clear(&self) {
        self.entries.lock().unwrap().clear();
        self.packets.lock().unwrap().clear();
    }
}

/// Records every packet; the next `failures` writes fail the way a dead
/// session's write does after an unplug and replug.
struct RecordingUsb {
    log: Arc<EventLog>,
    failures: Arc<AtomicUsize>,
}

impl LedPacketSender for RecordingUsb {
    fn send(&self, _port_name: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        let failing = self
            .failures
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1))
            .is_ok();
        let until = *self.log.usb_fails_until.lock().unwrap();
        if failing || until.is_some_and(|entry| self.log.seq_of(entry).is_none()) {
            self.log.record("usb:write-failed");
            return Err(LedOutputError {
                code: "LED_OUTPUT_WRITE_FAILED",
                details: Some("Broken pipe".to_string()),
            });
        }
        let seq = self.log.next();
        self.log
            .packets
            .lock()
            .unwrap()
            .push((seq, packet.to_vec()));
        Ok(())
    }

    fn disconnect_session(&self, port_name: &str) {
        self.log
            .forgotten
            .lock()
            .unwrap()
            .push(port_name.to_string());
    }
}

/// The same frame on every capture, at once unless `paced`.
pub(super) struct StillFrame {
    frame: CapturedFrame,
    pace: Duration,
}

impl StillFrame {
    pub(super) fn new(frame: CapturedFrame) -> Self {
        Self {
            frame,
            pace: Duration::ZERO,
        }
    }

    fn paced(mut self, pace: Duration) -> Self {
        self.pace = pace;
        self
    }
}

impl AmbilightFrameSource for StillFrame {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        std::thread::sleep(self.pace);
        Ok(Arc::new(self.frame.clone()))
    }
}

fn rig_frame() -> CapturedFrame {
    CapturedFrame::new(
        2,
        2,
        vec![[200, 40, 10], [10, 200, 40], [40, 10, 200], [90, 90, 90]],
    )
}

/// Hands out one frame — a worker never starts without its warm-up — then
/// whatever `then` does on every call after it: an error, or a panic.
pub(super) struct ServesOnce {
    frame: Option<Arc<CapturedFrame>>,
    then: fn() -> AmbilightCaptureError,
}

impl ServesOnce {
    pub(super) fn new(frame: CapturedFrame, then: fn() -> AmbilightCaptureError) -> Self {
        Self {
            frame: Some(Arc::new(frame)),
            then,
        }
    }
}

impl AmbilightFrameSource for ServesOnce {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        self.frame.take().ok_or_else(self.then)
    }
}

/// A push source, as ScreenCaptureKit and WGC are: the test publishes into its
/// slot, or fails it, from outside the worker. Counts the worker's reads.
pub(super) struct PushSource {
    pub(super) slot: Arc<LatestFrame>,
    pub(super) reads: Arc<AtomicUsize>,
    /// The worker's looks at it, which it makes once a second.
    pub(super) ticks: Arc<AtomicUsize>,
}

impl PushSource {
    pub(super) fn holding(first: CapturedFrame) -> Self {
        let slot = LatestFrame::new();
        slot.publish(first);
        Self::over(slot)
    }

    pub(super) fn over(slot: Arc<LatestFrame>) -> Self {
        Self {
            slot,
            reads: Arc::default(),
            ticks: Arc::default(),
        }
    }
}

impl AmbilightFrameSource for PushSource {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        self.reads.fetch_add(1, Ordering::SeqCst);
        self.slot.latest()
    }

    fn frame_signal(&self) -> Option<Arc<LatestFrame>> {
        Some(Arc::clone(&self.slot))
    }

    fn tick(&mut self) {
        self.ticks.fetch_add(1, Ordering::SeqCst);
    }
}

/// A Hue runtime that answers from a script. A start that succeeds publishes
/// a one-channel stream into its `HueOutputLive`, exactly as
/// `set_active_stream` does, so a worker naming Hue really drives it.
pub(crate) struct FakeHue {
    log: Arc<EventLog>,
    live: Arc<HueOutputLive>,
    active: AtomicBool,
    /// Let go of, with the lights still to be put back.
    owed: AtomicBool,
    /// Bringing the session back by itself: a start finds it, whatever is scripted.
    reconnecting: AtomicBool,
    starts: Mutex<VecDeque<(&'static str, Option<&'static str>)>>,
    /// The area each start asked for, in order.
    start_areas: Mutex<Vec<String>>,
    /// The area the live or returning stream is on; `None` for one opened elsewhere.
    live_area: Mutex<Option<String>>,
    stops: Mutex<VecDeque<&'static str>>,
    probes: Mutex<VecDeque<HueAreaVerdict>>,
    gate: Mutex<Option<Arc<tokio::sync::Semaphore>>>,
    stop_gate: Mutex<Option<Arc<tokio::sync::Semaphore>>>,
    probe_gate: Mutex<Option<Arc<tokio::sync::Semaphore>>>,
    entered: AtomicUsize,
    stops_entered: AtomicUsize,
    let_go_answers: Mutex<VecDeque<&'static str>>,
    let_go_entered: AtomicUsize,
    probed: AtomicUsize,
    receivers: Mutex<Vec<HueFrameRx>>,
    /// What each stop was told to do to the lights, in order.
    stop_lights: Mutex<Vec<HueLightsAfterStop>>,
    /// What the newest start was told to ask between its steps.
    unwanted: Mutex<Option<GiveUp>>,
}

impl FakeHue {
    pub(crate) fn new(log: Arc<EventLog>) -> Arc<Self> {
        Arc::new(Self {
            log,
            live: HueOutputLive::new(),
            active: AtomicBool::new(false),
            owed: AtomicBool::new(false),
            reconnecting: AtomicBool::new(false),
            starts: Mutex::default(),
            start_areas: Mutex::default(),
            live_area: Mutex::default(),
            stops: Mutex::default(),
            probes: Mutex::default(),
            gate: Mutex::default(),
            stop_gate: Mutex::default(),
            probe_gate: Mutex::default(),
            entered: AtomicUsize::new(0),
            stops_entered: AtomicUsize::new(0),
            let_go_answers: Mutex::default(),
            let_go_entered: AtomicUsize::new(0),
            probed: AtomicUsize::new(0),
            receivers: Mutex::default(),
            stop_lights: Mutex::default(),
            unwanted: Mutex::default(),
        })
    }

    /// The newest start is told to stop short.
    pub(crate) fn start_unwanted(&self) -> bool {
        self.unwanted
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|unwanted| unwanted())
    }

    /// What each stop so far was told to do to the lights.
    pub(crate) fn stop_lights(&self) -> Vec<HueLightsAfterStop> {
        self.stop_lights.lock().unwrap().clone()
    }

    pub(crate) fn script_starts(&self, codes: &[&'static str]) {
        self.starts
            .lock()
            .unwrap()
            .extend(codes.iter().map(|code| (*code, None)));
    }

    /// What the starts from here on answer, in place of what was still to come.
    pub(crate) fn rescript_starts(&self, starts: &[(&'static str, Option<&'static str>)]) {
        *self.starts.lock().unwrap() = starts.iter().copied().collect();
    }

    /// A start that answers `code` with the status `details` the real start
    /// gate writes — its blocker tokens.
    pub(crate) fn script_start_with_details(&self, code: &'static str, details: &'static str) {
        self.starts.lock().unwrap().push_back((code, Some(details)));
    }

    /// The area each start asked for, in order.
    pub(crate) fn start_areas(&self) -> Vec<String> {
        self.start_areas.lock().unwrap().clone()
    }

    /// The area the live stream holds.
    pub(crate) fn live_area(&self) -> Option<String> {
        self.live_area.lock().unwrap().clone()
    }

    pub(crate) fn script_stops(&self, codes: &[&'static str]) {
        self.stops.lock().unwrap().extend(codes);
    }

    /// What the times the stream is let go of answer, in order.
    pub(crate) fn script_let_go(&self, codes: &[&'static str]) {
        self.let_go_answers.lock().unwrap().extend(codes);
    }

    pub(crate) fn let_go_entered(&self) -> usize {
        self.let_go_entered.load(Ordering::SeqCst)
    }

    pub(crate) fn script_probes(&self, verdicts: &[HueAreaVerdict]) {
        self.probes.lock().unwrap().extend(verdicts);
    }

    /// Starts wait at the door until a permit is added to the returned gate.
    pub(crate) fn hold_starts(&self) -> Arc<tokio::sync::Semaphore> {
        let gate = Arc::new(tokio::sync::Semaphore::new(0));
        self.gate.lock().unwrap().replace(Arc::clone(&gate));
        gate
    }

    pub(crate) fn starts_entered(&self) -> usize {
        self.entered.load(Ordering::SeqCst)
    }

    /// Stops wait at the door until a permit is added to the returned gate.
    pub(crate) fn hold_stops(&self) -> Arc<tokio::sync::Semaphore> {
        let gate = Arc::new(tokio::sync::Semaphore::new(0));
        self.stop_gate.lock().unwrap().replace(Arc::clone(&gate));
        gate
    }

    pub(crate) fn stops_entered(&self) -> usize {
        self.stops_entered.load(Ordering::SeqCst)
    }

    /// Probes wait at the door until a permit is added to the returned gate. A
    /// probe held there is not a timer, so a paused clock cannot run the area
    /// wait past it.
    pub(crate) fn hold_probes(&self) -> Arc<tokio::sync::Semaphore> {
        let gate = Arc::new(tokio::sync::Semaphore::new(0));
        self.probe_gate.lock().unwrap().replace(Arc::clone(&gate));
        gate
    }

    pub(crate) fn probes_made(&self) -> usize {
        self.probed.load(Ordering::SeqCst)
    }

    /// A stream someone else opened: up, with nothing here asking for it.
    pub(crate) fn stream_up(&self) {
        self.publish_stream();
        self.active.store(true, Ordering::SeqCst);
    }

    /// The stream went away under the runtime (a reconnect teardown).
    pub(crate) fn stream_drops(&self) {
        self.live.publish(None);
    }

    /// `stream_drops`, with the runtime at work on the next one, until a stop or a restart ends it.
    pub(crate) fn starts_to_reconnect(&self) {
        self.stream_drops();
        self.reconnecting.store(true, Ordering::SeqCst);
    }

    /// The stream is over for good, and the runtime with it.
    pub(crate) fn stream_ends(&self) {
        self.live.publish(None);
        self.active.store(false, Ordering::SeqCst);
    }

    pub(crate) fn streaming(&self) -> bool {
        self.live.current().is_some()
    }

    /// Frames the worker handed the stream, newest first, within `wait`.
    pub(crate) fn received_frame(&self, wait: Duration) -> bool {
        let receivers = self.receivers.lock().unwrap();
        receivers
            .last()
            .is_some_and(|rx| rx.recv_timeout(wait).is_ok())
    }

    /// The newest colours handed to the live stream since the last look, if any.
    pub(crate) fn newest_target(&self) -> Option<HueColorUpdate> {
        let receivers = self.receivers.lock().unwrap();
        receivers.last()?.try_recv().ok()
    }

    /// Answers from the script, once the gate lets it through.
    async fn bring_up(&self, request: StartHueStreamRequest) -> HueRuntimeCommandResult {
        self.start_areas
            .lock()
            .unwrap()
            .push(request.area_id.clone());
        self.entered.fetch_add(1, Ordering::SeqCst);
        let gate = self.gate.lock().unwrap().clone();
        if let Some(gate) = gate {
            gate.acquire().await.expect("gate open").forget();
        }
        let (code, details) = self
            .starts
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(("HUE_STREAM_RUNNING_DTLS", None));
        let (state, active) = match code {
            "HUE_STREAM_RUNNING" | "HUE_STREAM_RUNNING_DTLS" => {
                self.publish_stream();
                self.live_area.lock().unwrap().replace(request.area_id);
                (HueRuntimeState::Running, true)
            }
            "HUE_START_NOOP_ALREADY_ACTIVE" => (HueRuntimeState::Running, true),
            "HUE_STREAM_STARTING" => (HueRuntimeState::Starting, true),
            "TRANSIENT_RETRY_SCHEDULED" => (HueRuntimeState::Reconnecting, true),
            "AUTH_INVALID_CREDENTIALS" => (HueRuntimeState::Failed, false),
            _ => (HueRuntimeState::Idle, false),
        };
        // A start that did not come up leaves what was owed before it.
        let owed = !active && self.owed.load(Ordering::SeqCst);
        self.owed.store(owed, Ordering::SeqCst);
        self.active.store(active || owed, Ordering::SeqCst);
        Self::result(state, code, details, active)
    }

    fn publish_stream(&self) {
        let (color_sender, rx) = HueColorSender::with_mailbox(1);
        self.receivers.lock().unwrap().push(rx);
        self.live.publish(Some(HueActiveOutputContext {
            channels: vec![HueAreaChannel {
                channel_id: 0,
                light_key: None,
                bridge_position: None,
                light_ids: vec!["light-1".to_string()],
                screen_region: HueScreenRegion::Center,
                position_x: 0.0,
                position_y: 0.5,
                position_z: None,
                fixture: None,
            }],
            color_sender,
        }));
    }

    fn result(
        state: HueRuntimeState,
        code: &str,
        details: Option<&str>,
        active: bool,
    ) -> HueRuntimeCommandResult {
        HueRuntimeCommandResult {
            active,
            status: status_with(
                state,
                code,
                "fake",
                details.map(str::to_string),
                HueRuntimeTriggerSource::System,
            ),
        }
    }
}

impl HueDriver for FakeHue {
    fn start(
        &self,
        request: StartHueStreamRequest,
        unwanted: GiveUp,
    ) -> HueFuture<'_, HueRuntimeCommandResult> {
        self.unwanted.lock().unwrap().replace(unwanted);
        Box::pin(async move {
            self.log.record("hue:start");
            if self.reconnecting.load(Ordering::SeqCst) {
                let code = "HUE_START_NOOP_ALREADY_ACTIVE";
                return Self::result(HueRuntimeState::Reconnecting, code, None, true);
            }
            self.bring_up(request).await
        })
    }

    /// The old stream is down before the bridge is asked, and its lights stay
    /// owed a restore when the new one does not come up.
    fn restart(
        &self,
        request: StartHueStreamRequest,
        unwanted: GiveUp,
    ) -> HueFuture<'_, HueRuntimeCommandResult> {
        self.unwanted.lock().unwrap().replace(unwanted);
        Box::pin(async move {
            self.log.record("hue:restart");
            let lights_owed = self.runtime_active();
            self.reconnecting.store(false, Ordering::SeqCst);
            self.live.publish(None);
            self.live_area.lock().unwrap().take();
            let result = self.bring_up(request).await;
            if lights_owed {
                self.active.store(true, Ordering::SeqCst);
            }
            result
        })
    }

    fn stop(
        &self,
        trigger: HueRuntimeTriggerSource,
        lights: HueLightsAfterStop,
    ) -> HueFuture<'_, HueRuntimeCommandResult> {
        Box::pin(async move {
            let trigger = serde_json::to_value(&trigger).unwrap();
            self.log
                .record(format!("hue:stop:{}", trigger.as_str().unwrap_or_default()));
            self.stop_lights.lock().unwrap().push(lights);
            self.stops_entered.fetch_add(1, Ordering::SeqCst);
            let gate = self.stop_gate.lock().unwrap().clone();
            if let Some(gate) = gate {
                gate.acquire().await.expect("gate open").forget();
            }
            let code = self
                .stops
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or("HUE_STREAM_STOPPED");
            self.reconnecting.store(false, Ordering::SeqCst);
            self.live.publish(None);
            self.live.release_solid();
            self.live_area.lock().unwrap().take();
            self.owed.store(false, Ordering::SeqCst);
            self.active.store(false, Ordering::SeqCst);
            Self::result(HueRuntimeState::Idle, code, None, false)
        })
    }

    /// The lights stay owed, and a Solid colour held.
    fn let_go(&self) -> HueFuture<'_, HueRuntimeCommandResult> {
        Box::pin(async move {
            self.log.record("hue:let-go");
            self.let_go_entered.fetch_add(1, Ordering::SeqCst);
            let gate = self.stop_gate.lock().unwrap().clone();
            if let Some(gate) = gate {
                gate.acquire().await.expect("gate open").forget();
            }
            let code = self.let_go_answers.lock().unwrap().pop_front();
            self.live.publish(None);
            self.live_area.lock().unwrap().take();
            self.owed.store(true, Ordering::SeqCst);
            self.active.store(true, Ordering::SeqCst);
            let code = code.unwrap_or("HUE_STREAM_STOPPED");
            Self::result(HueRuntimeState::Idle, code, None, false)
        })
    }

    fn probe_area(&self, _request: StartHueStreamRequest) -> HueFuture<'_, HueAreaVerdict> {
        Box::pin(async move {
            self.probed.fetch_add(1, Ordering::SeqCst);
            self.log.record("hue:probe");
            let gate = self.probe_gate.lock().unwrap().clone();
            if let Some(gate) = gate {
                gate.acquire().await.expect("gate open").forget();
            }
            self.probes
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or(HueAreaVerdict::Free)
        })
    }

    fn runtime_active(&self) -> bool {
        self.active.load(Ordering::SeqCst) || self.live.current().is_some()
    }

    fn output_live(&self) -> Arc<HueOutputLive> {
        Arc::clone(&self.live)
    }

    fn stream_area_id(&self) -> Option<String> {
        self.live_area().filter(|_| self.runtime_active())
    }
}

/// What a test starts from.
pub(crate) struct RigSetup {
    pub(crate) serial_connected: bool,
    pub(crate) calibrated: bool,
    pub(crate) hue_paired: bool,
    /// Merged over the persisted state the three flags produce.
    pub(crate) state: Value,
}

impl Default for RigSetup {
    fn default() -> Self {
        Self {
            serial_connected: true,
            calibrated: true,
            hue_paired: true,
            state: json!({}),
        }
    }
}

/// A mock app carrying the managed state `lib.rs` registers, wired to fakes.
pub(crate) struct Rig {
    pub(crate) app: App<MockRuntime>,
    pub(crate) log: Arc<EventLog>,
    pub(crate) hue: Arc<FakeHue>,
    /// The screen, behind the production capture path.
    pub(crate) capture: Arc<ScriptedCapture>,
    /// The addresses at which a WLED device answers.
    pub(crate) wled_there: Arc<Mutex<Vec<String>>>,
    usb_failures: Arc<AtomicUsize>,
    snapshots: Arc<Mutex<Vec<Value>>>,
    shell_writes: Arc<Mutex<Vec<Value>>>,
    _worker_guard: MutexGuard<'static, ()>,
}

pub(crate) fn calibration() -> Value {
    json!({
        "templateId": "monitor-34-ultrawide",
        "counts": { "top": 30, "right": 14, "bottom": 0, "left": 15 },
        "bottomMissing": 0,
        "cornerOwnership": "horizontal",
        "visualPreset": "vivid",
        "startAnchor": "left-end",
        "direction": "cw",
        "totalLeds": 59
    })
}

impl Rig {
    pub(crate) fn new(setup: RigSetup) -> Self {
        let worker_guard = worker_test_guard();
        let log = Arc::new(EventLog::default());
        let hue = FakeHue::new(Arc::clone(&log));
        let capture = ScriptedCapture::pulling(|| {
            Box::new(StillFrame::new(rig_frame()).paced(Duration::from_millis(5)))
        });
        let usb_failures: Arc<AtomicUsize> = Arc::default();
        let owner = LightingRuntimeOwner {
            output_bridge: LedOutputBridge::from_sender(Arc::new(RecordingUsb {
                log: Arc::clone(&log),
                failures: Arc::clone(&usb_failures),
            })),
            frame_source_factory: frame_sources_over(capture.clone()),
            ..LightingRuntimeOwner::default()
        };

        let app = tauri::test::mock_app();
        app.manage(LightingRuntimeState::for_tests(owner));
        app.manage(HueDriverHandle(hue.clone()));
        let wled_log = Arc::clone(&log);
        app.manage(WledPowerOffHandle(Arc::new(move |ip| {
            wled_log.record(format!("wled:off:{ip}"));
            Ok(())
        })));
        let wled_there: Arc<Mutex<Vec<String>>> = Arc::default();
        let there = Arc::clone(&wled_there);
        app.manage(WledAskHandle(Arc::new(move |ip| {
            if !there.lock().unwrap().iter().any(|answers| answers == ip) {
                return Err(CommandStatus::new("WLED_BRIDGE_UNREACHABLE", "fake", None));
            }
            Ok(WledDeviceInfo {
                ip: ip.to_string(),
                mac: None,
                led_count: 59,
                name: None,
            })
        })));
        app.manage(HueRuntimeStateStore::streaming_into(hue.output_live()));
        app.manage(LocalOutputRegistry::default());
        app.manage(OnScreenState::default());
        app.manage(crate::commands::displays::DisplayState::default());
        app.manage(RuntimeTelemetryState::default());
        app.manage(ShellStateStore::in_memory());

        let rig = Self {
            app,
            log,
            hue,
            capture,
            wled_there,
            usb_failures,
            snapshots: Arc::default(),
            shell_writes: Arc::default(),
            _worker_guard: worker_guard,
        };
        rig.set_serial_connected(setup.serial_connected);

        let mut state = json!({});
        if setup.calibrated {
            state["ledCalibration"] = calibration();
        }
        if setup.hue_paired {
            state["lastHueBridge"] = json!({ "ip": "192.168.1.50", "id": "abc" });
            state["lastHueAreaId"] = json!("area-1");
            state["hueAppKey"] = json!("app-key");
            state["hueClientKey"] = json!("client-key");
        }
        for (key, value) in setup.state.as_object().cloned().unwrap_or_default() {
            state[key] = value;
        }
        rig.seed(state);

        let log = Arc::clone(&rig.log);
        rig.app.manage(AppliedModeProbe(Box::new(move |mode| {
            let config = serde_json::to_value(mode).unwrap();
            let targets = config["targets"]
                .as_array()
                .map(|t| {
                    t.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(",")
                })
                .unwrap_or_default();
            log.record(format!(
                "mode:{}:{targets}",
                config["kind"].as_str().unwrap_or_default()
            ));
        })));
        let snapshots = Arc::clone(&rig.snapshots);
        rig.app
            .listen(LIGHTING_RUNTIME_CHANGED_EVENT, move |event| {
                snapshots
                    .lock()
                    .unwrap()
                    .push(serde_json::from_str(event.payload()).unwrap());
            });
        let writes = Arc::clone(&rig.shell_writes);
        rig.app.listen(SHELL_STATE_CHANGED_EVENT, move |event| {
            let payload: Value = serde_json::from_str(event.payload()).unwrap();
            writes.lock().unwrap().push(payload["set"].clone());
        });
        rig
    }

    pub(crate) fn handle(&self) -> AppHandle<MockRuntime> {
        self.app.handle().clone()
    }

    pub(crate) fn state(&self) -> tauri::State<'_, LightingRuntimeState> {
        self.app.state::<LightingRuntimeState>()
    }

    pub(crate) fn seed(&self, state: Value) {
        let set = state.as_object().cloned().unwrap_or_default();
        self.app
            .state::<ShellStateStore>()
            .patch(set, Vec::new(), None, |_, _| {})
            .expect("seed the shell state");
    }

    pub(crate) fn saved(&self, key: &str) -> Option<Value> {
        self.app
            .state::<ShellStateStore>()
            .snapshot()
            .state
            .and_then(|state| state.get(key).cloned())
    }

    /// Every key Rust wrote to the shell state since the rig was built.
    pub(crate) fn written_keys(&self) -> Vec<String> {
        self.shell_writes
            .lock()
            .unwrap()
            .iter()
            .flat_map(|set| {
                set.as_object()
                    .map(|o| o.keys().cloned().collect::<Vec<_>>())
                    .unwrap_or_default()
            })
            .collect()
    }

    /// By revision: two that are published at once can arrive the other way round, and a page keeps the higher.
    pub(crate) fn published(&self) -> Vec<Value> {
        let mut snapshots = self.snapshots.lock().unwrap().clone();
        snapshots.sort_by_key(|snapshot| snapshot["revision"].as_u64());
        snapshots
    }

    /// The strip is saved as the light `id`, on, and its port can be opened again once it was let go of: it
    /// has a switch of its own.
    pub(crate) fn save_strip_as(&self, id: &str) {
        self.app
            .manage(SerialPortAccess::from_io(Arc::new(PluggedIn)));
        self.seed(json!({ "ledStrips": [{
            "id": id, "enabled": true, "hardware": {}, "layout": calibration(),
            "transport": { "kind": "serial", "portName": PORT },
        }] }));
    }

    pub(crate) fn set_serial_connected(&self, connected: bool) {
        let registry = self.app.state::<LocalOutputRegistry>();
        if connected {
            registry.set_serial_for_tests(PORT, true, 0);
        } else {
            registry.serial_disconnected(PORT);
        }
    }

    /// The next `writes` USB writes fail with `LED_OUTPUT_WRITE_FAILED`.
    pub(crate) fn fail_usb_writes(&self, writes: usize) {
        self.usb_failures.store(writes, Ordering::SeqCst);
    }

    /// USB writes fail until `entry` is in the log. For a failure at a start while a worker still runs:
    /// a counted one can be used up by that worker's next frame.
    pub(crate) fn fail_usb_writes_until(&self, entry: &'static str) {
        self.log.usb_fails_until.lock().unwrap().replace(entry);
    }

    pub(crate) fn fail_capture(&self, reason: Option<&'static str>) {
        self.capture.refuse(reason);
    }

    /// Captures opened from here on push their frames; each starts with `first`.
    pub(super) fn push_frames(
        &self,
        first: impl Fn() -> CapturedFrame + Send + Sync + 'static,
    ) -> Arc<ScriptedCapture> {
        let capture = ScriptedCapture::pushing(first);
        self.state().lock_owner_recovered().frame_source_factory =
            frame_sources_over(capture.clone());
        capture
    }

    /// Every worker start from here on reads what `open` hands out, whatever it is for, in place of
    /// the whole capture path.
    pub(super) fn capture_from(
        &self,
        open: impl Fn() -> Box<dyn AmbilightFrameSource> + Send + Sync + 'static,
    ) {
        self.state().lock_owner_recovered().frame_source_factory =
            Arc::new(move |_request| Ok(open()));
    }

    pub(crate) fn running(&self) -> super::LightingModeConfig {
        self.state()
            .runtime
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .active_mode
            .clone()
    }

    /// `count` requests wait for the turn at the lights that somebody else has.
    pub(crate) fn wait_in_the_queue(&self, count: usize) {
        wait_until("not all of them wait for their turn", || {
            self.state().waiting_for_the_turn() == count
        });
    }

    /// Whatever was asked for so far has had its turn, and what goes on in the background is over.
    pub(crate) fn wait_for_rest(&self) {
        wait_until("something still goes on in the background", || {
            !self.state().has_work_under_way() && self.state().waiting_for_the_turn() == 0
        });
    }

    /// What was saved so far is on the lights: the edit has settled, and the turn that read it is over.
    pub(crate) fn wait_for_the_settings(&self) {
        let state = self.state();
        wait_until("nobody read what was saved", || {
            !state.outputs.has_settings_to_read()
        });
        if state.snapshot.read().mode.kind != super::LightingModeKind::Off {
            wait_until("the lights were not given what was saved", || {
                state.tuning.is_current()
            });
        }
        drop(state.hold_transition_for_tests());
        self.wait_for_rest();
    }

    /// Asks for something that finds the lights not free for it and waits. It is back once that has had
    /// its turn, and has looked.
    pub(crate) fn let_it_look<T>(&self, asks: impl FnOnce() -> T) -> T {
        let state = self.state();
        let turn = state.hold_transition_for_tests();
        let asked = asks();
        self.wait_in_the_queue(1);
        drop(turn);
        // The turn goes round, so this one comes after its.
        drop(state.hold_transition_for_tests());
        asked
    }

    pub(crate) fn worker_running(&self) -> bool {
        self.state()
            .runtime
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .worker
            .is_some()
    }
}

impl Drop for Rig {
    /// As the app quits: what a test left on its way starts nothing any more.
    fn drop(&mut self) {
        self.state().mark_closing();
        let _ = stop_lighting_blocking(self.app.handle());
        if !std::thread::panicking() {
            // One left behind would run on under every later test, which all count them.
            wait_until("this test's worker is over", || {
                ACTIVE_AMBILIGHT_WORKERS.load(Ordering::SeqCst) == 0
            });
        }
    }
}
