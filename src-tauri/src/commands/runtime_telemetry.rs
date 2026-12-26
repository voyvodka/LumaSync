//! Frame-rate and queue-health telemetry surfaced to the frontend — the USB
//! worker's rolling window plus a point-in-time read of Hue runtime health.
//!
//! Two consumers, two paths. The numbers (`get_runtime_telemetry`) are only
//! read while "stats for nerds" is on. The part the UI needs regardless — a
//! capture stall and the serial link budget — is pushed as `RuntimeHealth`
//! when it changes, so nothing polls for it. See
//! docs/architecture/capture-and-pipeline.md.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::State;

use super::ambilight_capture::supervised::{CaptureWatch, StoppedCapture};
use super::hue::state_store::{acquire_hue_runtime, HueRuntimeStateStore};
use super::local_outputs::UsbOutputPlan;

const TELEMETRY_WINDOW: Duration = Duration::from_secs(1);

/// Five minutes of one-per-window samples.
const HISTORY_CAPACITY: usize = 300;

/// `TELEMETRY_EVENTS.HEALTH_CHANGED` in `src/shared/contracts/telemetry.ts`.
/// Defined in `crate::events`; re-exported here since this is the emit site.
pub use crate::events::RUNTIME_HEALTH_CHANGED_EVENT;

/// How old the last failure may be and still count as going on: two windows plus slack, since one
/// window can pass before a fresh failure is flushed and a one-window threshold would flicker.
pub const CAPTURE_FAILURE_ONGOING_MAX_AGE_SECS: u64 = 3;

/// Slot-overwrite pressure band, derived from `RuntimeTelemetryWindow`'s
/// overwrite ratio for the last flush window.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TelemetryQueueHealth {
    Healthy,
    Warning,
    Critical,
}

/// USB output health for the last flushed telemetry window — the
/// `get_runtime_telemetry` command's `usb` field.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeTelemetrySnapshot {
    pub capture_fps: f32,
    pub send_fps: f32,
    pub queue_health: TelemetryQueueHealth,
    /// EWMA of capture+send cost in milliseconds. 0.0 before the first frame.
    pub frame_latency_ms: f32,
    /// The serial link **materially degrades** the effect (`link_max_fps < 30`)
    /// — NOT merely "at capacity". `SerialSendBudget::exceeds_link_budget` is
    /// the separate, stricter predicate that drives the send-interval clamp; it
    /// is true even for a 60-LED strip still running ~59 fps, which is why this
    /// user-facing flag deliberately does not track it.
    pub link_constrained: bool,
    /// Frames per second the serial link can physically carry for this strip.
    /// **0.0 means "no serial link in play"** (Hue-only, or before the first
    /// worker start), NOT "zero fps" — render it as absent, never as `0 fps`.
    pub link_max_fps: f32,
    /// Reason of the worker's most recent failed `capture_frame()`, sticky for
    /// the worker's lifetime. A start failure never lands here — it is
    /// `AMBILIGHT_MODE_START_FAILED`'s `details` and the worker never began.
    pub last_capture_error_code: Option<String>,
    /// Age of that failure in seconds at flush time. Each new failure resets
    /// it, so a small value means capture is failing *now*; a growing one
    /// means it recovered. Reading the code without this is how a display
    /// unplugged an hour ago looks identical to one unplugged a second ago.
    pub last_capture_error_at_secs: Option<u64>,
    /// The most frames per second capture was asked for — a ceiling, not a
    /// goal: capture counts distinct frames, so a still screen reads well
    /// under it with nothing wrong. **0.0 means no worker has started yet.**
    pub capture_target_fps: f32,
    /// Code of the worker's most recent failed send to a strip or WLED device
    /// (`LED_OUTPUT_WRITE_FAILED`, `WLED_SEND_FAILED`, …), sticky for its
    /// lifetime like the capture failure.
    pub last_output_error_code: Option<String>,
    /// Its age in seconds at flush time; the same "now or earlier" reading as
    /// `last_capture_error_at_secs`.
    pub last_output_error_at_secs: Option<u64>,
    /// The worker stopped on a panic while the mode still reads as running.
    /// Kept here, not only pushed, so a window reloaded after it still knows.
    pub worker_stopped: bool,
}

impl Default for RuntimeTelemetrySnapshot {
    fn default() -> Self {
        Self {
            capture_fps: 0.0,
            send_fps: 0.0,
            queue_health: TelemetryQueueHealth::Healthy,
            frame_latency_ms: 0.0,
            link_constrained: false,
            link_max_fps: 0.0,
            last_capture_error_code: None,
            last_capture_error_at_secs: None,
            capture_target_fps: 0.0,
            last_output_error_code: None,
            last_output_error_at_secs: None,
            worker_stopped: false,
        }
    }
}

/// One telemetry window of capture, for the stats-for-nerds history.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureFpsSample {
    /// Wall clock, for display. Samples are in the order they were taken; a
    /// clock that jumps back shows as a gap, not a reordering.
    pub epoch_ms: u64,
    pub fps: f32,
    pub target_fps: f32,
}

/// `get_runtime_telemetry_history` payload, oldest sample first.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeTelemetryHistory {
    pub samples: Vec<CaptureFpsSample>,
}

/// `CAPTURE_RECOVERY` in `telemetry.ts`: what is being done about a stopped capture.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CaptureRecovery {
    Retrying,
    KeepsStopping,
    NeedsUser,
}

/// What the UI shows whether or not stats for nerds is on. Pushed through
/// `RUNTIME_HEALTH_CHANGED_EVENT` when it changes; `RuntimeHealth` in
/// `telemetry.ts`. The default is "nothing to report".
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeHealth {
    /// Reason capture is failing *now*, `None` once it recovers: as the watch over it says, which
    /// keeps the first moments of an outage to itself, or else a last failure within
    /// `CAPTURE_FAILURE_ONGOING_MAX_AGE_SECS`.
    pub capture_failure_code: Option<String>,
    pub link_constrained: bool,
    /// 0.0 means "no serial link in play", as in `RuntimeTelemetrySnapshot`.
    pub link_max_fps: f32,
    /// Code of a send to a strip or WLED device failing *now* (the same age
    /// rule as capture), `None` once sends go through again.
    pub output_failure_code: Option<String>,
    /// The worker stopped on a panic: the lights hold their last frame or go
    /// dark, while the mode still reads as running. Cleared by the next start
    /// or stop.
    pub worker_stopped: bool,
    /// `None` while capture runs, or when nothing watches over it: beside a
    /// `capture_failure_code` it is a plain stall.
    pub capture_recovery: Option<CaptureRecovery>,
    /// A full-screen black picture while a program keeps the display awake.
    pub picture_black: bool,
    /// The speed of the strip `link_max_fps` is about; `None` with no serial link.
    pub link_baud: Option<u32>,
}

/// An output of the running worker whose sends fail now, by the age rule of `output_failure_code`.
#[derive(Clone, Debug, PartialEq)]
pub struct FailingOutput {
    pub output: UsbOutputPlan,
    pub code: String,
}

/// What the running worker says of its sends, output by output. The health, which the windows get, has
/// one code for all of them.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SendTrouble {
    pub failing: Vec<FailingOutput>,
    /// Nothing is sent to any of them.
    pub worker_stopped: bool,
}

pub type RuntimeHealthSink = Arc<dyn Fn(&RuntimeHealth) + Send + Sync>;

/// Process-wide, like the telemetry state itself: the worker is handed only the
/// snapshot `Arc`, and a registered sink keeps its signature free of an emitter.
static RUNTIME_HEALTH_SINK: Mutex<Option<RuntimeHealthSink>> = Mutex::new(None);

/// Set once from `lib.rs` setup. Workers started before it publish nothing.
pub fn register_runtime_health_sink(sink: RuntimeHealthSink) {
    let previous = RUNTIME_HEALTH_SINK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .replace(sink);
    drop(previous);
}

fn registered_runtime_health_sink() -> Option<RuntimeHealthSink> {
    RUNTIME_HEALTH_SINK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

/// The latest window and the recent ones. Lives for the app, not a worker,
/// so the history spans mode changes; a stopped worker adds nothing and the
/// UI draws the gap.
#[derive(Debug)]
pub struct TelemetryStore {
    snapshot: RuntimeTelemetrySnapshot,
    history: VecDeque<CaptureFpsSample>,
    /// The health last given to the sink, for a window that starts late. Written before the push, and
    /// also where no sink is registered.
    health: RuntimeHealth,
    /// Kept with the health, and told of by the same push.
    failing: Vec<FailingOutput>,
    /// Who looks after the capture of the worker that writes here; `None` for one that draws its
    /// picture.
    capture: Option<Arc<CaptureWatch>>,
}

impl Default for TelemetryStore {
    fn default() -> Self {
        Self {
            snapshot: RuntimeTelemetrySnapshot::default(),
            // Allocated once, so a flush never allocates.
            history: VecDeque::with_capacity(HISTORY_CAPACITY),
            health: RuntimeHealth::default(),
            failing: Vec::new(),
            capture: None,
        }
    }
}

/// Before a worker starts: whose word its health takes on the capture.
pub fn watch_capture(snapshot: &SharedRuntimeTelemetry, capture: Option<Arc<CaptureWatch>>) {
    snapshot
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .capture = capture;
}

/// What the capture's own watch says; `None` where nothing watches over it.
fn watched_capture(snapshot: &SharedRuntimeTelemetry) -> Option<Option<StoppedCapture>> {
    let watch = snapshot
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .capture
        .clone()?;
    Some(watch.stopped())
}

/// Tauri-managed holder for the shared USB telemetry snapshot.
#[derive(Default)]
pub struct RuntimeTelemetryState {
    snapshot: SharedRuntimeTelemetry,
}

impl RuntimeTelemetryState {
    /// Clone the `Arc` handle the ambilight worker writes into and the
    /// `get_runtime_telemetry` command reads from.
    pub fn shared_snapshot(&self) -> SharedRuntimeTelemetry {
        Arc::clone(&self.snapshot)
    }
}

pub type SharedRuntimeTelemetry = Arc<Mutex<TelemetryStore>>;

/// Point-in-time Hue runtime health — the `get_runtime_telemetry` command's
/// `hue` field, `None` when Hue has never been active this session.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HueTelemetrySnapshot {
    pub state: String,
    pub uptime_secs: Option<u64>,
    pub packet_rate: f32,
    pub last_error_code: Option<String>,
    pub last_error_at_secs: Option<u64>,
    pub total_reconnects: u32,
    pub successful_reconnects: u32,
    pub failed_reconnects: u32,
    pub dtls_active: bool,
    pub dtls_cipher: Option<String>,
    pub dtls_connected_at_secs: Option<u64>,
}

/// Combined telemetry payload returned by the `get_runtime_telemetry` command.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FullTelemetrySnapshot {
    pub usb: RuntimeTelemetrySnapshot,
    pub hue: Option<HueTelemetrySnapshot>,
    /// The health as last published. A window that starts late reads it here.
    pub health: RuntimeHealth,
}

/// Collect Hue runtime health metrics from HueRuntimeStateStore.
/// Returns None if Hue has never been active in this session.
pub fn collect_hue_telemetry(hue_state: &HueRuntimeStateStore) -> Option<HueTelemetrySnapshot> {
    let arc = hue_state.runtime_arc();
    let mut owner = acquire_hue_runtime(&arc);

    // Only return telemetry if Hue has been active at some point.
    let state_str = format!("{:?}", owner.state);
    let is_active = owner.active_stream.is_some()
        || owner.stream_started_at.is_some()
        || owner.session_reconnect_total > 0;

    if !is_active {
        return None;
    }

    let now = Instant::now();

    let uptime_secs = owner
        .stream_started_at
        .map(|started| now.saturating_duration_since(started).as_secs());

    // Calculate packet rate from atomic counter.
    let current_count = owner
        .packet_send_count
        .load(std::sync::atomic::Ordering::Relaxed);
    let packet_rate = if let Some(sampled_at) = owner.packet_rate_sampled_at {
        let elapsed = now
            .saturating_duration_since(sampled_at)
            .as_secs_f32()
            .max(0.1);
        let delta = current_count.saturating_sub(owner.packet_rate_last_count);
        // Update sampling window.
        owner.packet_rate_sampled_at = Some(now);
        owner.packet_rate_last_count = current_count;
        round_two_decimals(delta as f32 / elapsed)
    } else {
        0.0
    };

    let last_error_at_secs = owner
        .last_error_at
        .map(|err_at| now.saturating_duration_since(err_at).as_secs());

    let dtls_connected_at_secs = owner
        .dtls_connected_at
        .map(|connected| now.saturating_duration_since(connected).as_secs());

    let uses_dtls = owner.active_stream.as_ref().is_some_and(|s| s.uses_dtls);

    Some(HueTelemetrySnapshot {
        state: state_str,
        uptime_secs,
        packet_rate,
        last_error_code: owner.last_error_code.clone(),
        last_error_at_secs,
        total_reconnects: owner.session_reconnect_total,
        successful_reconnects: owner.session_reconnect_success,
        failed_reconnects: owner
            .session_reconnect_total
            .saturating_sub(owner.session_reconnect_success),
        dtls_active: uses_dtls,
        dtls_cipher: owner.dtls_cipher.clone(),
        dtls_connected_at_secs,
    })
}

pub fn read_runtime_telemetry(
    snapshot: &SharedRuntimeTelemetry,
) -> Result<RuntimeTelemetrySnapshot, String> {
    snapshot
        .lock()
        .map(|store| store.snapshot.clone())
        .map_err(|error| format!("RUNTIME_TELEMETRY_STATE_LOCK_FAILED: {error}"))
}

/// The health as last published.
pub fn read_runtime_health(snapshot: &SharedRuntimeTelemetry) -> Result<RuntimeHealth, String> {
    snapshot
        .lock()
        .map(|store| store.health.clone())
        .map_err(|error| format!("RUNTIME_TELEMETRY_STATE_LOCK_FAILED: {error}"))
}

pub fn send_trouble(snapshot: &SharedRuntimeTelemetry) -> SendTrouble {
    let store = snapshot
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    SendTrouble {
        failing: store.failing.clone(),
        worker_stopped: store.snapshot.worker_stopped,
    }
}

fn keep_health(
    snapshot: &SharedRuntimeTelemetry,
    health: &RuntimeHealth,
    failing: &[FailingOutput],
) {
    let mut store = snapshot
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    store.health.clone_from(health);
    store.failing = failing.to_vec();
}

pub fn read_runtime_telemetry_history(
    snapshot: &SharedRuntimeTelemetry,
) -> Result<RuntimeTelemetryHistory, String> {
    let samples = snapshot
        .lock()
        .map(|store| store.history.iter().cloned().collect())
        .map_err(|error| format!("RUNTIME_TELEMETRY_STATE_LOCK_FAILED: {error}"))?;
    Ok(RuntimeTelemetryHistory { samples })
}

/// Replace the shared snapshot with `next` and append `sample` to the
/// history. Called by `RuntimeTelemetryWindow::flush_if_due` once per window.
pub fn write_runtime_telemetry(
    snapshot: &SharedRuntimeTelemetry,
    next: RuntimeTelemetrySnapshot,
    sample: Option<CaptureFpsSample>,
) -> Result<(), String> {
    let mut store = snapshot
        .lock()
        .map_err(|error| format!("RUNTIME_TELEMETRY_STATE_LOCK_FAILED: {error}"))?;
    store.snapshot = next;
    if let Some(sample) = sample {
        if store.history.len() == HISTORY_CAPACITY {
            store.history.pop_front();
        }
        store.history.push_back(sample);
    }
    Ok(())
}

#[tauri::command]
pub fn get_runtime_telemetry(
    telemetry_state: State<'_, RuntimeTelemetryState>,
    hue_state: State<'_, HueRuntimeStateStore>,
) -> Result<FullTelemetrySnapshot, String> {
    let shared = telemetry_state.shared_snapshot();
    let usb = read_runtime_telemetry(&shared)?;
    let health = read_runtime_health(&shared)?;
    let hue = collect_hue_telemetry(&hue_state);
    Ok(FullTelemetrySnapshot { usb, hue, health })
}

#[tauri::command]
pub fn get_runtime_telemetry_history(
    telemetry_state: State<'_, RuntimeTelemetryState>,
) -> Result<RuntimeTelemetryHistory, String> {
    read_runtime_telemetry_history(&telemetry_state.shared_snapshot())
}

/// Accumulates per-frame counters for one `TELEMETRY_WINDOW` and flushes them
/// into the shared snapshot as capture/send fps once the window elapses.
pub struct RuntimeTelemetryWindow {
    started_at: Instant,
    capture_count: u32,
    send_count: u32,
    slot_overwrite_count: u32,
    /// Last observed frame latency (capture+send EWMA cost) in ms. Updated
    /// every frame via `record_latency`; surfaces on the next window flush.
    latest_latency_ms: f32,
    /// Serial link budget, fixed for the worker's lifetime. Survives each
    /// flush — unlike the counters, it is a property of the strip, not the
    /// window.
    link_constrained: bool,
    link_max_fps: f32,
    link_baud: Option<u32>,
    /// Last capture failure, sticky across flushes like the link budget: a
    /// counter reset would erase the only evidence of an ongoing outage.
    last_capture_error: Option<(String, Instant)>,
    /// Last failed send, sticky like the capture failure.
    last_output_error: Option<(String, Instant)>,
    /// The last failed send of each output that had one lately.
    failed_outputs: Vec<(FailingOutput, Instant)>,
    capture_target_fps: f32,
    picture_black: bool,
    /// Off for a synthetic test pattern: it captures nothing, so its rate
    /// would read as capture in the history.
    records_history: bool,
    health_sink: Option<RuntimeHealthSink>,
    /// `None` until this worker's first flush, so that flush always publishes
    /// and overwrites whatever the previous worker left behind.
    published_health: Option<(RuntimeHealth, Vec<FailingOutput>)>,
    /// The snapshot this window flushes into, held so a panic can be written
    /// there as it unwinds: `Drop` is handed nothing.
    snapshot: Option<SharedRuntimeTelemetry>,
}

impl RuntimeTelemetryWindow {
    pub fn new(started_at: Instant) -> Self {
        Self::with_health_sink(started_at, registered_runtime_health_sink())
    }

    fn with_health_sink(started_at: Instant, health_sink: Option<RuntimeHealthSink>) -> Self {
        Self {
            started_at,
            capture_count: 0,
            send_count: 0,
            slot_overwrite_count: 0,
            latest_latency_ms: 0.0,
            link_constrained: false,
            link_max_fps: 0.0,
            link_baud: None,
            last_capture_error: None,
            last_output_error: None,
            failed_outputs: Vec::new(),
            capture_target_fps: 0.0,
            picture_black: false,
            records_history: true,
            health_sink,
            published_health: None,
            snapshot: None,
        }
    }

    /// Record the resolved serial budget. Left unset on the Hue-only path,
    /// where there is no serial link to constrain the frame rate.
    pub fn set_link_budget(&mut self, link_max_fps: f32, link_constrained: bool, link_baud: u32) {
        self.link_max_fps = link_max_fps.max(0.0);
        self.link_constrained = link_constrained;
        self.link_baud = Some(link_baud);
    }

    /// Capture's shortest gap between frames, from the output plan.
    pub fn set_capture_interval(&mut self, interval: Duration) {
        let secs = interval.as_secs_f32();
        self.capture_target_fps = if secs > 0.0 {
            round_two_decimals(1.0 / secs)
        } else {
            0.0
        };
    }

    /// The snapshot a panic is written to; the flushes still name theirs.
    pub fn attach(&mut self, snapshot: SharedRuntimeTelemetry) {
        self.snapshot = Some(snapshot);
    }

    /// Told with the next flush.
    pub fn set_picture_black(&mut self, black: bool) {
        self.picture_black = black;
    }

    pub fn skip_history(&mut self) {
        self.records_history = false;
    }

    pub fn record_capture(&mut self) {
        self.capture_count = self.capture_count.saturating_add(1);
    }

    pub fn record_send(&mut self) {
        self.send_count = self.send_count.saturating_add(1);
    }

    pub fn record_slot_overwrite(&mut self) {
        self.slot_overwrite_count = self.slot_overwrite_count.saturating_add(1);
    }

    /// Record the latest capture+send EWMA cost, surfaced on the next flush.
    pub fn record_latency(&mut self, ms: f32) {
        self.latest_latency_ms = ms.max(0.0);
    }

    /// Stamp a failed `capture_frame()`. A sustained outage calls this every
    /// loop iteration, so the reason is only cloned when it actually changes;
    /// the timestamp always moves, because its whole job is to say "still".
    pub fn record_capture_error(&mut self, reason: &str, now: Instant) {
        match &mut self.last_capture_error {
            Some((code, at)) if code == reason => *at = now,
            slot => *slot = Some((reason.to_string(), now)),
        }
    }

    /// Stamp a failed send, by the code before the error's first `:` (the
    /// rest is the OS's words and would change every time).
    pub fn record_output_error(&mut self, error: &str, now: Instant) {
        let code = output_failure_code(error);
        match &mut self.last_output_error {
            Some((last, at)) if last == code => *at = now,
            slot => *slot = Some((code.to_string(), now)),
        }
    }

    /// `record_output_error`, with the output it failed on.
    pub fn record_failed_send(&mut self, output: &UsbOutputPlan, error: &str, now: Instant) {
        self.record_output_error(error, now);
        let code = output_failure_code(error);
        let known = self
            .failed_outputs
            .iter_mut()
            .find(|(failed, _)| failed.output == *output);
        match known {
            Some((failed, at)) => {
                *at = now;
                if failed.code != code {
                    failed.code = code.to_string();
                }
            }
            None => {
                let failed = FailingOutput {
                    output: output.clone(),
                    code: code.to_string(),
                };
                self.failed_outputs.push((failed, now));
            }
        }
    }

    /// Publish accumulated counters to `snapshot` and reset the window, but
    /// only once `TELEMETRY_WINDOW` has elapsed since the last flush.
    pub fn flush_if_due(
        &mut self,
        now: Instant,
        snapshot: &SharedRuntimeTelemetry,
    ) -> Result<(), String> {
        let elapsed = now.saturating_duration_since(self.started_at);
        if elapsed < TELEMETRY_WINDOW {
            return Ok(());
        }

        let elapsed_secs = elapsed.as_secs_f32().max(1.0);
        let overwrite_ratio = if self.capture_count == 0 {
            0.0
        } else {
            self.slot_overwrite_count as f32 / self.capture_count as f32
        };

        let (last_capture_error_code, last_capture_error_at_secs) = match &self.last_capture_error {
            Some((code, at)) => (
                Some(code.clone()),
                Some(now.saturating_duration_since(*at).as_secs()),
            ),
            None => (None, None),
        };
        let capture_failure_code = match (&last_capture_error_code, last_capture_error_at_secs) {
            (Some(code), Some(age)) if age <= CAPTURE_FAILURE_ONGOING_MAX_AGE_SECS => {
                Some(code.clone())
            }
            _ => None,
        };
        let (capture_failure_code, capture_recovery) = match watched_capture(snapshot) {
            None => (capture_failure_code, None),
            Some(stopped) => stopped.map_or((None, None), |stopped| {
                (Some(stopped.reason), Some(stopped.recovery))
            }),
        };
        let (last_output_error_code, last_output_error_at_secs) = match &self.last_output_error {
            Some((code, at)) => (
                Some(code.clone()),
                Some(now.saturating_duration_since(*at).as_secs()),
            ),
            None => (None, None),
        };
        let output_failure_code = match (&last_output_error_code, last_output_error_at_secs) {
            (Some(code), Some(age)) if age <= CAPTURE_FAILURE_ONGOING_MAX_AGE_SECS => {
                Some(code.clone())
            }
            _ => None,
        };
        self.failed_outputs.retain(|(_, at)| {
            now.saturating_duration_since(*at).as_secs() <= CAPTURE_FAILURE_ONGOING_MAX_AGE_SECS
        });
        let failing = self.failed_outputs.iter().map(|(failed, _)| failed.clone());
        let failing = failing.collect();
        let link_max_fps = round_two_decimals(self.link_max_fps);
        let capture_fps = round_two_decimals(self.capture_count as f32 / elapsed_secs);
        let sample = self.records_history.then(|| CaptureFpsSample {
            epoch_ms: epoch_ms_now(),
            fps: capture_fps,
            target_fps: self.capture_target_fps,
        });

        write_runtime_telemetry(
            snapshot,
            RuntimeTelemetrySnapshot {
                capture_fps,
                send_fps: round_two_decimals(self.send_count as f32 / elapsed_secs),
                queue_health: queue_health_from_ratio(overwrite_ratio),
                frame_latency_ms: round_two_decimals(self.latest_latency_ms),
                link_constrained: self.link_constrained,
                link_max_fps,
                last_capture_error_code,
                last_capture_error_at_secs,
                capture_target_fps: self.capture_target_fps,
                last_output_error_code,
                last_output_error_at_secs,
                worker_stopped: false,
            },
            sample,
        )?;
        self.publish_health(
            RuntimeHealth {
                capture_failure_code,
                link_constrained: self.link_constrained,
                link_max_fps,
                output_failure_code,
                worker_stopped: false,
                capture_recovery,
                picture_black: self.picture_black,
                link_baud: self.link_baud,
            },
            failing,
            snapshot,
        );

        self.started_at = now;
        self.capture_count = 0;
        self.send_count = 0;
        self.slot_overwrite_count = 0;

        Ok(())
    }

    /// At most once per flush, and only on a change — a steady worker emits
    /// once, at its first flush.
    fn publish_health(
        &mut self,
        health: RuntimeHealth,
        failing: Vec<FailingOutput>,
        snapshot: &SharedRuntimeTelemetry,
    ) {
        let next = Some((health, failing));
        if self.published_health == next {
            return;
        }
        self.published_health = next;
        if let Some((health, failing)) = &self.published_health {
            keep_health(snapshot, health, failing);
            if let Some(sink) = &self.health_sink {
                sink(health);
            }
        }
    }
}

impl Drop for RuntimeTelemetryWindow {
    /// The worker is ending: a stall or a link budget it reported must not
    /// outlive it on screen. Ending on a panic is the one thing to report here
    /// instead — the window is the last of the worker's state to drop, so
    /// nothing after it overwrites what it says.
    fn drop(&mut self) {
        if std::thread::panicking() {
            let stopped = RuntimeHealth {
                worker_stopped: true,
                ..RuntimeHealth::default()
            };
            if let Some(snapshot) = &self.snapshot {
                let mut store = snapshot
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                store.snapshot.worker_stopped = true;
                store.health = stopped.clone();
                store.failing.clear();
            }
            if let Some(sink) = &self.health_sink {
                // A second panic escaping a destructor mid-unwind aborts the whole app.
                let published = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    sink(&stopped);
                }));
                if published.is_err() {
                    log::error!("[runtime-health] publishing the stopped worker panicked");
                }
            }
            return;
        }
        let reported_something = self
            .published_health
            .as_ref()
            .is_some_and(|(health, _)| *health != RuntimeHealth::default());
        if !reported_something {
            return;
        }
        if let Some(snapshot) = &self.snapshot {
            keep_health(snapshot, &RuntimeHealth::default(), &[]);
        }
        if let Some(sink) = &self.health_sink {
            sink(&RuntimeHealth::default());
        }
    }
}

/// A sink's error reads `CODE: detail`. One that does not is published as the generic write
/// failure, never as a code made up from its text.
fn output_failure_code(error: &str) -> &str {
    let code = error.split_once(':').map_or(error, |(code, _)| code).trim();
    let coded = !code.is_empty()
        && code
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_');
    if coded {
        code
    } else {
        "LED_OUTPUT_WRITE_FAILED"
    }
}

/// A stopped worker's report is over once it is let go (a mode change or Off):
/// the snapshot and the pushed health both read "nothing to report" again.
pub fn clear_worker_stopped(snapshot: &SharedRuntimeTelemetry) {
    let was = {
        let mut store = snapshot
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let was = std::mem::replace(&mut store.snapshot.worker_stopped, false);
        if was {
            store.health = RuntimeHealth::default();
        }
        was
    };
    if let (true, Some(sink)) = (was, registered_runtime_health_sink()) {
        sink(&RuntimeHealth::default());
    }
}

fn queue_health_from_ratio(ratio: f32) -> TelemetryQueueHealth {
    if ratio >= 0.5 {
        TelemetryQueueHealth::Critical
    } else if ratio >= 0.2 {
        TelemetryQueueHealth::Warning
    } else {
        TelemetryQueueHealth::Healthy
    }
}

fn epoch_ms_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}

fn round_two_decimals(value: f32) -> f32 {
    (value * 100.0).round() / 100.0
}

#[cfg(test)]
mod tests {
    use super::{
        queue_health_from_ratio, read_runtime_telemetry, read_runtime_telemetry_history,
        RuntimeHealth, RuntimeHealthSink, RuntimeTelemetrySnapshot, RuntimeTelemetryWindow,
        SharedRuntimeTelemetry, TelemetryQueueHealth, UsbOutputPlan, HISTORY_CAPACITY,
    };
    use std::sync::{Arc, Mutex};
    use std::thread;
    use std::time::{Duration, Instant};

    fn shared() -> SharedRuntimeTelemetry {
        SharedRuntimeTelemetry::default()
    }

    type Published = Arc<Mutex<Vec<RuntimeHealth>>>;

    fn recording_window(base: Instant) -> (RuntimeTelemetryWindow, Published) {
        let published: Published = Arc::default();
        let sink_log = Arc::clone(&published);
        let sink: RuntimeHealthSink = Arc::new(move |health: &RuntimeHealth| {
            sink_log
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .push(health.clone());
        });
        (
            RuntimeTelemetryWindow::with_health_sink(base, Some(sink)),
            published,
        )
    }

    /// A copy, so no assertion holds the lock the window's `Drop` publishes through.
    fn published_so_far(published: &Published) -> Vec<RuntimeHealth> {
        published.lock().unwrap().clone()
    }

    fn stall(code: &str) -> RuntimeHealth {
        RuntimeHealth {
            capture_failure_code: Some(code.to_string()),
            ..RuntimeHealth::default()
        }
    }

    #[test]
    fn a_steady_worker_publishes_its_health_once() {
        // The first flush always publishes — it replaces whatever the previous
        // worker left on screen — and an unchanged one never again.
        let metrics = shared();
        let base = Instant::now();
        let (mut window, published) = recording_window(base);
        window.set_link_budget(22.996, true, 115_200);

        for second in 1..=5 {
            window.record_capture();
            window
                .flush_if_due(base + Duration::from_secs(second), &metrics)
                .expect("flush should succeed");
        }

        assert_eq!(
            published_so_far(&published),
            vec![RuntimeHealth {
                capture_failure_code: None,
                link_constrained: true,
                link_max_fps: 23.0,
                link_baud: Some(115_200),
                ..RuntimeHealth::default()
            }]
        );
    }

    #[test]
    fn a_capture_stall_is_published_when_it_starts_and_when_it_clears() {
        let metrics = shared();
        let base = Instant::now();
        let (mut window, published) = recording_window(base);

        window.record_capture();
        window
            .flush_if_due(base + Duration::from_secs(1), &metrics)
            .expect("flush should succeed");
        for second in 2..=4 {
            let at = base + Duration::from_secs(second);
            window.record_capture_error("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND", at);
            window
                .flush_if_due(at, &metrics)
                .expect("flush should succeed");
        }
        // Recovered at 4 s; still "now" at 7 s, cleared once the age passes 3 s.
        for second in 5..=8 {
            window.record_capture();
            window
                .flush_if_due(base + Duration::from_secs(second), &metrics)
                .expect("flush should succeed");
        }

        assert_eq!(
            published_so_far(&published),
            vec![
                RuntimeHealth::default(),
                stall("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND"),
                RuntimeHealth::default(),
            ]
        );
    }

    /// The watch over a capture says when there is something to tell, whatever the reads say.
    #[test]
    fn a_watched_capture_is_told_from_two_seconds_on_and_gone_with_its_first_frame() {
        use super::super::ambilight_capture::scripted::ScriptedCapture;
        use super::super::ambilight_capture::supervised::{CaptureWatch, ForRun, StartedBy};
        use super::super::ambilight_capture::target::{CaptureTarget, TargetCell};
        use super::super::ambilight_capture::{
            open_live_source, AmbilightCaptureError, CapturePlan, CapturedFrame, OpenCapture,
            SourceState,
        };
        const LOST: &str = "AMBILIGHT_CAPTURE_DEVICE_LOST";
        let secs = Duration::from_secs_f64;

        let screen = ScriptedCapture::pushing(|| CapturedFrame::new(1, 1, vec![[9; 3]]));
        let time = screen.on_manual_time();
        let watch: Arc<CaptureWatch> = Arc::default();
        let opener: Arc<dyn OpenCapture> = Arc::new(ForRun {
            platform: screen.clone(),
            started_by: StartedBy::Press,
            watch: Arc::clone(&watch),
        });
        let plan = CapturePlan {
            target: TargetCell::new(CaptureTarget::Saved(None)),
            interval: Duration::from_millis(33),
        };
        let mut source = open_live_source(&opener, &plan).expect("opens");

        let metrics = shared();
        super::watch_capture(&metrics, Some(watch));
        let base = Instant::now();
        let (mut window, published) = recording_window(base);
        let mut flushes = 0;
        let mut flush = |failing: bool| {
            flushes += 1;
            let at = base + Duration::from_secs(flushes);
            if failing {
                window.record_capture_error(LOST, at);
            }
            window.flush_if_due(at, &metrics).expect("flush");
        };
        let mut lose = || {
            // One whose open has not landed yet is not heard to fail by this read, and there is no other.
            crate::test_wait::wait_until("it is not live", || source.state() == SourceState::Live);
            screen
                .newest_session()
                .fail(AmbilightCaptureError::InvalidFrame(LOST));
            let _ = source.capture_frame();
            assert_ne!(source.state(), SourceState::Live);
        };
        let back = || {
            crate::test_wait::wait_until("it is opened again", || screen.running() > 0);
        };

        flush(false);
        // Gone for a moment, and back before anything is said.
        lose();
        time.advance(secs(0.4));
        flush(true);
        time.advance(secs(0.1));
        back();
        flush(false);
        assert_eq!(published_so_far(&published), vec![RuntimeHealth::default()]);

        screen.refuse(Some(LOST));
        lose();
        flush(true);
        time.advance(secs(3.0));
        flush(true);
        flush(true);
        screen.refuse(None);
        // A try that was refused just now counts its pause from after this, so the clock goes on.
        crate::test_wait::wait_until("it is opened again", || {
            time.advance(secs(60.0));
            screen.running() > 0
        });
        crate::test_wait::wait_until("the loss is over", || {
            flush(false);
            published_so_far(&published).len() >= 3
        });
        assert_eq!(
            published_so_far(&published),
            vec![
                RuntimeHealth::default(),
                RuntimeHealth {
                    capture_recovery: Some(super::CaptureRecovery::Retrying),
                    ..stall(LOST)
                },
                RuntimeHealth::default(),
            ]
        );
    }

    #[test]
    fn a_worker_that_ends_mid_stall_clears_it() {
        let metrics = shared();
        let base = Instant::now();
        let (mut window, published) = recording_window(base);
        window.record_capture_error("AMBILIGHT_CAPTURE_PERMISSION_DENIED", base);
        window
            .flush_if_due(base + Duration::from_secs(1), &metrics)
            .expect("flush should succeed");

        drop(window);

        assert_eq!(
            published_so_far(&published),
            vec![
                stall("AMBILIGHT_CAPTURE_PERMISSION_DENIED"),
                RuntimeHealth::default()
            ]
        );
    }

    #[test]
    fn a_worker_with_nothing_to_report_ends_silently() {
        let metrics = shared();
        let base = Instant::now();
        let (mut window, published) = recording_window(base);
        window.record_capture();
        window
            .flush_if_due(base + Duration::from_secs(1), &metrics)
            .expect("flush should succeed");

        drop(window);

        assert_eq!(published_so_far(&published), vec![RuntimeHealth::default()]);
    }

    fn kept(metrics: &SharedRuntimeTelemetry) -> RuntimeHealth {
        super::read_runtime_health(metrics).expect("health should be readable")
    }

    /// A window that starts late reads the health instead of hearing it, so the two must never differ.
    #[test]
    fn the_kept_health_is_the_last_one_published() {
        let metrics = shared();
        let base = Instant::now();
        let (mut window, published) = recording_window(base);
        window.attach(Arc::clone(&metrics));
        window.set_link_budget(22.996, true, 500_000);
        let last = || published_so_far(&published).last().cloned();

        window.record_capture_error("AMBILIGHT_CAPTURE_FRAME_UNAVAILABLE", base);
        window
            .flush_if_due(base + Duration::from_secs(1), &metrics)
            .expect("flush should succeed");
        assert_eq!(Some(kept(&metrics)), last());
        assert_eq!(kept(&metrics).link_baud, Some(500_000));
        assert!(kept(&metrics).capture_failure_code.is_some());

        // The mode ended: neither the stall nor the link of the worker that is gone is left.
        drop(window);
        assert_eq!(Some(kept(&metrics)), last());
        assert_eq!(kept(&metrics), RuntimeHealth::default());
    }

    #[test]
    fn the_health_is_kept_where_nobody_listens_yet() {
        let metrics = shared();
        let base = Instant::now();
        let mut window = RuntimeTelemetryWindow::with_health_sink(base, None);
        window.attach(Arc::clone(&metrics));
        window.record_output_error("WLED_SEND_FAILED: refused", base);
        window
            .flush_if_due(base + Duration::from_secs(1), &metrics)
            .expect("flush should succeed");
        assert_eq!(
            kept(&metrics).output_failure_code.as_deref(),
            Some("WLED_SEND_FAILED")
        );
    }

    #[test]
    fn a_worker_that_panicked_is_kept_until_it_is_let_go() {
        let metrics = shared();
        let worker = Arc::clone(&metrics);
        let _ = thread::spawn(move || {
            let mut window = RuntimeTelemetryWindow::with_health_sink(Instant::now(), None);
            window.attach(worker);
            panic!("the worker broke");
        })
        .join();
        assert!(kept(&metrics).worker_stopped);

        super::clear_worker_stopped(&metrics);
        assert_eq!(kept(&metrics), RuntimeHealth::default());
    }

    #[test]
    fn runtime_health_serializes_as_camel_case() {
        let json = serde_json::to_string(&stall("AMBILIGHT_CAPTURE_FRAME_UNAVAILABLE"))
            .expect("health should serialize");
        assert_eq!(
            json,
            r#"{"captureFailureCode":"AMBILIGHT_CAPTURE_FRAME_UNAVAILABLE","linkConstrained":false,"linkMaxFps":0.0,"outputFailureCode":null,"workerStopped":false,"captureRecovery":null,"pictureBlack":false,"linkBaud":null}"#
        );
    }

    #[test]
    fn runtime_telemetry_snapshot_defaults_all_required_fields() {
        let snapshot = RuntimeTelemetrySnapshot::default();
        assert_eq!(snapshot.capture_fps, 0.0);
        assert_eq!(snapshot.send_fps, 0.0);
        assert_eq!(snapshot.queue_health, TelemetryQueueHealth::Healthy);
        assert_eq!(snapshot.frame_latency_ms, 0.0);
        // A consumer that ignores both link fields must see today's behaviour.
        assert!(!snapshot.link_constrained);
        assert_eq!(snapshot.link_max_fps, 0.0);
        assert!(snapshot.last_capture_error_code.is_none());
        assert!(snapshot.last_capture_error_at_secs.is_none());
        assert_eq!(snapshot.capture_target_fps, 0.0);
    }

    #[test]
    fn link_budget_defaults_to_absent_when_never_set() {
        // The Hue-only path never calls `set_link_budget` — there is no serial
        // link to constrain, so the flush must not claim one is degraded.
        let metrics = shared();
        let base = Instant::now();
        let mut window = RuntimeTelemetryWindow::new(base);
        window.record_capture();

        window
            .flush_if_due(base + Duration::from_secs(1), &metrics)
            .expect("flush should succeed");

        let snapshot = read_runtime_telemetry(&metrics).expect("snapshot should be readable");
        assert!(!snapshot.link_constrained);
        assert_eq!(snapshot.link_max_fps, 0.0);
    }

    #[test]
    fn link_budget_survives_window_resets() {
        // The counters reset each flush; the link budget is a property of the
        // strip and must persist for the worker's lifetime.
        let metrics = shared();
        let base = Instant::now();
        let mut window = RuntimeTelemetryWindow::new(base);
        window.set_link_budget(19.012, true, 115_200);

        window.record_capture();
        window
            .flush_if_due(base + Duration::from_secs(1), &metrics)
            .expect("first flush should succeed");
        let first = read_runtime_telemetry(&metrics).expect("snapshot should be readable");
        assert!(first.link_constrained);
        assert_eq!(first.link_max_fps, 19.01);

        window.record_capture();
        window
            .flush_if_due(base + Duration::from_secs(2), &metrics)
            .expect("second flush should succeed");
        let second = read_runtime_telemetry(&metrics).expect("snapshot should be readable");
        assert!(second.link_constrained);
        assert_eq!(second.link_max_fps, 19.01);
    }

    #[test]
    fn link_max_fps_never_serializes_negative() {
        let mut window = RuntimeTelemetryWindow::new(Instant::now());
        window.set_link_budget(-5.0, false, 115_200);
        assert_eq!(window.link_max_fps, 0.0);
    }

    #[test]
    fn link_fields_serialize_as_camel_case() {
        let json = serde_json::to_string(&RuntimeTelemetrySnapshot::default())
            .expect("snapshot should serialize");
        assert!(json.contains("\"linkConstrained\":false"), "got: {json}");
        assert!(json.contains("\"linkMaxFps\":0.0"), "got: {json}");
    }

    #[test]
    fn telemetry_window_flushes_stable_snapshot_metrics() {
        let metrics = shared();
        let base = Instant::now();
        let mut window = RuntimeTelemetryWindow::new(base);

        for _ in 0..60 {
            window.record_capture();
        }
        for _ in 0..30 {
            window.record_send();
        }
        for _ in 0..6 {
            window.record_slot_overwrite();
        }
        window.record_latency(12.345);

        window
            .flush_if_due(base + Duration::from_secs(1), &metrics)
            .expect("flush should succeed");

        let snapshot = read_runtime_telemetry(&metrics).expect("snapshot should be readable");
        assert_eq!(snapshot.capture_fps, 60.0);
        assert_eq!(snapshot.send_fps, 30.0);
        assert_eq!(snapshot.queue_health, TelemetryQueueHealth::Healthy);
        assert_eq!(snapshot.frame_latency_ms, 12.35);
    }

    #[test]
    fn capture_error_survives_window_resets_and_ages() {
        // A display unplugged mid-stream keeps failing; the counters reset each
        // flush, so a per-window field would erase the only evidence of it.
        let metrics = shared();
        let base = Instant::now();
        let mut window = RuntimeTelemetryWindow::new(base);

        window.record_capture_error("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND", base);
        window
            .flush_if_due(base + Duration::from_secs(1), &metrics)
            .expect("first flush should succeed");
        let first = read_runtime_telemetry(&metrics).expect("snapshot should be readable");
        assert_eq!(
            first.last_capture_error_code.as_deref(),
            Some("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND")
        );
        assert_eq!(first.last_capture_error_at_secs, Some(1));

        window
            .flush_if_due(base + Duration::from_secs(9), &metrics)
            .expect("second flush should succeed");
        let second = read_runtime_telemetry(&metrics).expect("snapshot should be readable");
        assert_eq!(
            second.last_capture_error_code.as_deref(),
            Some("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND")
        );
        // Age grows once the failures stop — that is how a consumer tells a
        // recovered worker from one still failing right now.
        assert_eq!(second.last_capture_error_at_secs, Some(9));
    }

    #[test]
    fn repeated_identical_failures_keep_the_age_at_zero() {
        let metrics = shared();
        let base = Instant::now();
        let mut window = RuntimeTelemetryWindow::new(base);

        window.record_capture_error("AMBILIGHT_CAPTURE_FRAME_UNAVAILABLE", base);
        window.record_capture_error(
            "AMBILIGHT_CAPTURE_FRAME_UNAVAILABLE",
            base + Duration::from_secs(4),
        );
        window
            .flush_if_due(base + Duration::from_secs(4), &metrics)
            .expect("flush should succeed");

        let snapshot = read_runtime_telemetry(&metrics).expect("snapshot should be readable");
        assert_eq!(snapshot.last_capture_error_at_secs, Some(0));
    }

    #[test]
    fn a_new_reason_replaces_the_previous_one() {
        let metrics = shared();
        let base = Instant::now();
        let mut window = RuntimeTelemetryWindow::new(base);

        window.record_capture_error("AMBILIGHT_CAPTURE_FRAME_UNAVAILABLE", base);
        window.record_capture_error(
            "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND",
            base + Duration::from_secs(1),
        );
        window
            .flush_if_due(base + Duration::from_secs(1), &metrics)
            .expect("flush should succeed");

        let snapshot = read_runtime_telemetry(&metrics).expect("snapshot should be readable");
        assert_eq!(
            snapshot.last_capture_error_code.as_deref(),
            Some("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND")
        );
        assert_eq!(snapshot.last_capture_error_at_secs, Some(0));
    }

    #[test]
    fn a_healthy_worker_reports_no_capture_error() {
        let metrics = shared();
        let base = Instant::now();
        let mut window = RuntimeTelemetryWindow::new(base);
        window.record_capture();

        window
            .flush_if_due(base + Duration::from_secs(1), &metrics)
            .expect("flush should succeed");

        let snapshot = read_runtime_telemetry(&metrics).expect("snapshot should be readable");
        assert!(snapshot.last_capture_error_code.is_none());
        assert!(snapshot.last_capture_error_at_secs.is_none());
    }

    #[test]
    fn capture_error_fields_serialize_as_camel_case() {
        let json = serde_json::to_string(&RuntimeTelemetrySnapshot::default())
            .expect("snapshot should serialize");
        assert!(
            json.contains("\"lastCaptureErrorCode\":null"),
            "got: {json}"
        );
        assert!(
            json.contains("\"lastCaptureErrorAtSecs\":null"),
            "got: {json}"
        );
    }

    #[test]
    fn queue_health_maps_to_latest_slot_pressure_bands() {
        assert_eq!(queue_health_from_ratio(0.0), TelemetryQueueHealth::Healthy);
        assert_eq!(queue_health_from_ratio(0.25), TelemetryQueueHealth::Warning);
        assert_eq!(queue_health_from_ratio(0.7), TelemetryQueueHealth::Critical);
    }

    #[test]
    fn lock_failures_return_coded_runtime_telemetry_error() {
        let poisoned = shared();
        let clone = Arc::clone(&poisoned);

        let _ = thread::spawn(move || {
            let _guard = clone.lock().expect("lock should succeed before poisoning");
            panic!("poison runtime telemetry lock");
        })
        .join();

        let err =
            read_runtime_telemetry(&poisoned).expect_err("poisoned lock should return coded error");
        assert!(err.starts_with("RUNTIME_TELEMETRY_STATE_LOCK_FAILED:"));
    }

    fn run_windows(
        metrics: &SharedRuntimeTelemetry,
        window: &mut RuntimeTelemetryWindow,
        base: Instant,
        seconds: std::ops::RangeInclusive<u64>,
    ) {
        for second in seconds {
            window.record_capture();
            window
                .flush_if_due(base + Duration::from_secs(second), metrics)
                .expect("flush should succeed");
        }
    }

    #[test]
    fn each_window_adds_one_history_sample_with_its_target() {
        let metrics = shared();
        let base = Instant::now();
        let mut window = RuntimeTelemetryWindow::new(base);
        window.set_capture_interval(Duration::from_millis(50));

        run_windows(&metrics, &mut window, base, 1..=3);

        let history = read_runtime_telemetry_history(&metrics).expect("history");
        assert_eq!(history.samples.len(), 3);
        assert!(history
            .samples
            .iter()
            .all(|s| s.fps == 1.0 && s.target_fps == 20.0));
        assert!(history
            .samples
            .windows(2)
            .all(|w| w[0].epoch_ms <= w[1].epoch_ms));
        let snapshot = read_runtime_telemetry(&metrics).expect("snapshot");
        assert_eq!(snapshot.capture_target_fps, 20.0);
    }

    #[test]
    fn history_keeps_only_the_last_five_minutes() {
        let metrics = shared();
        let base = Instant::now();
        let mut window = RuntimeTelemetryWindow::new(base);

        run_windows(
            &metrics,
            &mut window,
            base,
            1..=(HISTORY_CAPACITY as u64 + 20),
        );

        let history = read_runtime_telemetry_history(&metrics).expect("history");
        assert_eq!(history.samples.len(), HISTORY_CAPACITY);
    }

    #[test]
    fn history_outlives_the_worker_that_wrote_it() {
        // A mode change ends one worker and starts another on the same store.
        let metrics = shared();
        let base = Instant::now();
        let mut first = RuntimeTelemetryWindow::new(base);
        first.set_capture_interval(Duration::from_millis(50));
        run_windows(&metrics, &mut first, base, 1..=2);
        drop(first);

        let mut second = RuntimeTelemetryWindow::new(base);
        second.set_capture_interval(Duration::from_millis(33));
        run_windows(&metrics, &mut second, base, 1..=2);

        let targets: Vec<f32> = read_runtime_telemetry_history(&metrics)
            .expect("history")
            .samples
            .iter()
            .map(|s| s.target_fps)
            .collect();
        assert_eq!(targets, vec![20.0, 20.0, 30.3, 30.3]);
    }

    #[test]
    fn a_test_pattern_leaves_no_history() {
        // It captures nothing; its rate in the history would read as capture.
        let metrics = shared();
        let base = Instant::now();
        let mut window = RuntimeTelemetryWindow::new(base);
        window.skip_history();

        run_windows(&metrics, &mut window, base, 1..=3);

        assert!(read_runtime_telemetry_history(&metrics)
            .expect("history")
            .samples
            .is_empty());
        assert_eq!(
            read_runtime_telemetry(&metrics)
                .expect("snapshot")
                .capture_fps,
            1.0
        );
    }

    #[test]
    fn history_serializes_as_camel_case() {
        let metrics = shared();
        let base = Instant::now();
        let mut window = RuntimeTelemetryWindow::new(base);
        run_windows(&metrics, &mut window, base, 1..=1);

        let json = serde_json::to_value(read_runtime_telemetry_history(&metrics).expect("history"))
            .expect("history should serialize");
        let sample = &json["samples"][0];
        for key in ["epochMs", "fps", "targetFps"] {
            assert!(sample[key].is_number(), "`{key}` missing in {json}");
        }
    }

    #[test]
    fn only_a_leading_code_is_taken_as_the_failure_code() {
        for (error, code) in [
            ("WLED_SEND_FAILED: os error 65", "WLED_SEND_FAILED"),
            ("LED_OUTPUT_WRITE_FAILED", "LED_OUTPUT_WRITE_FAILED"),
            ("Broken pipe (os error 32)", "LED_OUTPUT_WRITE_FAILED"),
            ("send failed: timed out", "LED_OUTPUT_WRITE_FAILED"),
            ("", "LED_OUTPUT_WRITE_FAILED"),
        ] {
            assert_eq!(super::output_failure_code(error), code, "{error}");
        }
    }

    #[test]
    fn a_failing_send_is_published_by_its_code_while_it_fails_and_cleared_after() {
        let base = Instant::now();
        let metrics = shared();
        let (mut window, published) = recording_window(base);
        window.record_output_error(
            "WLED_SEND_FAILED: UDP send_to 10.0.0.2:4048 failed -- os error 65",
            base,
        );
        window
            .flush_if_due(base + Duration::from_secs(1), &metrics)
            .expect("flush");
        {
            let store = metrics.lock().unwrap();
            assert_eq!(
                store.snapshot.last_output_error_code.as_deref(),
                Some("WLED_SEND_FAILED")
            );
        }
        // Sends go through again: past the ongoing window, the health clears.
        window
            .flush_if_due(base + Duration::from_secs(8), &metrics)
            .expect("flush");
        let health = published_so_far(&published);
        assert_eq!(
            health[0].output_failure_code.as_deref(),
            Some("WLED_SEND_FAILED")
        );
        assert_eq!(health.last().unwrap().output_failure_code, None);
    }

    /// The health has one code for all of them, so a second strip that fails leaves it as it was.
    #[test]
    fn each_output_that_fails_is_known_and_told_of() {
        let base = Instant::now();
        let at = |secs| base + Duration::from_secs(secs);
        let metrics = shared();
        let (mut window, published) = recording_window(base);
        window.attach(Arc::clone(&metrics));
        let failing = || -> Vec<UsbOutputPlan> {
            let trouble = super::send_trouble(&metrics);
            trouble.failing.into_iter().map(|one| one.output).collect()
        };
        let [desk, shelf] = ["COM3", "COM4"].map(|port| UsbOutputPlan::Serial(port.to_string()));

        window.record_failed_send(&desk, "LED_OUTPUT_WRITE_FAILED: gone", at(0));
        window.flush_if_due(at(1), &metrics).expect("flush");
        assert_eq!(failing(), std::slice::from_ref(&desk));

        window.record_failed_send(&desk, "LED_OUTPUT_WRITE_FAILED: gone", at(2));
        window.record_failed_send(&shelf, "LED_OUTPUT_WRITE_FAILED: gone", at(2));
        window.flush_if_due(at(3), &metrics).expect("flush");
        assert_eq!(failing(), [desk, shelf.clone()]);
        assert_eq!(published_so_far(&published).len(), 2);

        window.record_failed_send(&shelf, "LED_OUTPUT_WRITE_FAILED: gone", at(6));
        window.flush_if_due(at(7), &metrics).expect("flush");
        assert_eq!(failing(), [shelf]);

        drop(window);
        assert!(failing().is_empty(), "the run is over");
    }

    #[test]
    fn a_worker_that_panics_says_so_in_the_snapshot_and_the_health_until_let_go() {
        let base = Instant::now();
        let metrics = shared();
        let (mut window, published) = recording_window(base);
        window.attach(Arc::clone(&metrics));
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
            let _window = window;
            panic!("worker broke");
        }));
        assert!(result.is_err());
        assert!(metrics.lock().unwrap().snapshot.worker_stopped);
        assert!(published_so_far(&published).last().unwrap().worker_stopped);

        super::clear_worker_stopped(&metrics);
        assert!(!metrics.lock().unwrap().snapshot.worker_stopped);
    }

    #[test]
    fn a_sink_that_panics_while_a_worker_panics_does_not_abort_the_app() {
        let metrics = shared();
        let sink: RuntimeHealthSink = Arc::new(|_: &RuntimeHealth| panic!("emit broke"));
        let mut window = RuntimeTelemetryWindow::with_health_sink(Instant::now(), Some(sink));
        window.attach(Arc::clone(&metrics));
        let worker = thread::spawn(move || {
            let _window = window;
            panic!("worker broke");
        });
        assert!(worker.join().is_err());
        assert!(metrics.lock().unwrap().snapshot.worker_stopped);
    }
}
