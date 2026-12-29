//! The managed runtime: who owns the running worker, the capture factory it is
//! built from, and the locks a transition takes.

use std::future::Future;
#[cfg(test)]
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::Duration;

use log::{error, info};
#[cfg(test)]
use tauri::Manager;
use tauri::{AppHandle, Runtime};

use super::borrowed::PreviewRuntime;
use super::config::{LightingModeConfig, LightingModeKind, DEFAULT_SOLID};
use super::driven::{DrivenLight, Run, Shown, Still};
use super::effect_source::{create_effect_frame_source, EffectLiveSlot};
use super::effects::EffectClockSlot;
use super::live::{AmbilightLiveSettings, ColorCorrectionLive, RoomGeometryLive};
use super::outputs;
use super::snapshot::LightingSnapshotCell;
use super::strip_records::{StripRecords, StripState};
use super::tuning::TuningCell;
use super::usb_output::{SolidHold, UsbOutputPlan};
use super::worker::HostedSpec;
use super::worker::LeftOut;
use crate::commands::ambilight_capture::supervised::{CaptureWatch, ForRun, StartedBy};
use crate::commands::ambilight_capture::{
    open_live_source, platform_capture, AmbilightCaptureError, AmbilightFrameSource, CapturePlan,
    CaptureTarget, LatestFrame, OpenCapture, SourceState, TargetCell,
};
use crate::commands::hue::state_store::HueSolidHold;
use crate::commands::led_calibration::LedCalibrationConfig;
use crate::commands::led_output::{ColorCorrectionConfig, LedOutputBridge};
use crate::commands::room_feed::RoomFeed;
use crate::commands::runtime_telemetry::{clear_worker_stopped, SharedRuntimeTelemetry};
use crate::commands::test_pattern::{
    create_synthetic_frame_source, TestPatternConfig, TestPatternLiveSlot,
};
use crate::models::strip_tape::StripTape;

/// Request passed to the frame-source factory on worker start.
/// Carries both the display to capture and the LED calibration config
/// so the factory signature stays stable as v1.5/v2.0 sinks add fields.
#[derive(Clone, Debug)]
pub struct AmbilightCaptureRequest {
    /// `LightingRuntimeOwner::capture_target`.
    pub target: Arc<TargetCell>,
    pub started_by: StartedBy,
    /// `LightingRuntimeOwner::capture_watch`.
    pub watch: Arc<CaptureWatch>,
    /// Per-LED strip calibration, read only by the synthetic test-pattern
    /// source; the live worker takes its calibration from
    /// `LightingModeConfig` directly.
    pub led_calibration: Option<LedCalibrationConfig>,
    /// Of that strip, for how it is laid.
    pub tape: StripTape,
    /// The LED test: when `Some`, the frame-source factory builds a
    /// `SyntheticFrameSource` (test mode) instead of live screen capture.
    pub test_pattern: Option<TestPatternConfig>,
    /// Animation phase carried across the worker rebuild a pattern tweak forces.
    pub pattern_phase: Option<Arc<AtomicU32>>,
    /// Pattern + speed the source re-reads per frame, so a colour drag retunes.
    pub pattern_live: Option<TestPatternLiveSlot>,
    /// Shortest gap the OS is asked to leave between frames: `capture_interval_for`.
    pub frame_interval: Duration,
    /// The Effect mode's payload cell: when `Some`, the factory draws the
    /// effect instead of capturing, and the target is ignored.
    pub effect: Option<EffectLiveSlot>,
}

type AmbilightFrameSourceFactory = dyn Fn(AmbilightCaptureRequest) -> Result<Box<dyn AmbilightFrameSource>, AmbilightCaptureError>
    + Send
    + Sync;

/// What a worker reads for each kind of request, with the screen opened by `opener`.
pub(super) fn frame_sources_over(opener: Arc<dyn OpenCapture>) -> Arc<AmbilightFrameSourceFactory> {
    Arc::new(move |req: AmbilightCaptureRequest| {
        if req.effect.is_some() {
            Ok(create_effect_frame_source())
        } else if let Some(test) = req.test_pattern {
            Ok(create_synthetic_frame_source(
                test,
                req.led_calibration,
                req.tape,
                req.pattern_phase,
                req.pattern_live,
            ))
        } else {
            let platform: Arc<dyn OpenCapture> = Arc::new(ForRun {
                platform: Arc::clone(&opener),
                started_by: req.started_by,
                watch: req.watch,
            });
            open_live_source(
                &platform,
                &CapturePlan {
                    target: req.target,
                    interval: req.frame_interval,
                },
            )
        }
    })
}

pub(super) struct LightingWorkerRuntime {
    pub(super) cancel: Arc<AtomicBool>,
    pub(super) handle: JoinHandle<()>,
    /// The frame source's slot, when the OS pushes frames into it.
    pub(super) frame_signal: Option<Arc<LatestFrame>>,
    pub(super) left_out: Vec<LeftOut>,
    /// Holds the frame source alongside the worker thread.
    ///
    /// The worker thread captures a clone of this Arc. When the thread exits it
    /// drops its clone (refcount → 1). Then `stop()` drops `self`, which drops
    /// this field (refcount → 0) from the calling thread — the Tauri command
    /// thread. This ensures `SCStream::stop_capture` is never called from the
    /// worker thread, preventing a macOS crash on rapid mode switches.
    pub(super) frame_source: Arc<Mutex<Box<dyn AmbilightFrameSource>>>,
    /// Where the worker reported a panic, cleared once it is let go.
    pub(super) telemetry: SharedRuntimeTelemetry,
}

impl LightingWorkerRuntime {
    /// It has no picture to send: its capture stopped, whether or not that comes back by itself, or
    /// its thread ended on a panic.
    pub(super) fn dead(&self) -> bool {
        self.handle.is_finished()
            || self.frame_signal.as_ref().is_some_and(|slot| slot.failed())
            || self
                .frame_source
                .lock()
                .is_ok_and(|source| source.state() != SourceState::Live)
    }

    /// A dead capture whose source brings it back itself: this worker can stay.
    pub(super) fn retry_capture(&self) -> bool {
        !self.handle.is_finished()
            && self
                .frame_source
                .lock()
                .is_ok_and(|source| source.retry_now())
    }

    pub(super) fn stop(self) {
        let t0 = std::time::Instant::now();
        self.cancel.store(true, Ordering::Relaxed);
        if let Some(slot) = &self.frame_signal {
            slot.poke();
        }
        if let Err(panic) = self.handle.join() {
            let message = panic
                .downcast_ref::<&str>()
                .map(|s| (*s).to_string())
                .or_else(|| panic.downcast_ref::<String>().cloned())
                .unwrap_or_else(|| "a panic with no message".to_string());
            error!("[stop-worker] the worker had stopped on a panic: {message}");
            clear_worker_stopped(&self.telemetry);
        }
        let join_ms = t0.elapsed().as_millis();
        info!("[stop-worker] join completed in {join_ms}ms");
        // `frame_source` drops here — from the calling (command) thread,
        // after the worker thread has already released its Arc clone.
        // MacOSCaptureSession::Drop spawns a thread to call stop_capture()
        // so this drop is non-blocking.
    }
}

pub(crate) struct LightingRuntimeOwner {
    pub(super) active_mode: LightingModeConfig,
    /// Every strip the runtime writes, wrote last or holds a session of. Kept by `stop_previous`,
    /// which deliberately leaves the cached serial handles open — reopening a port toggles DTR and
    /// resets the MCU; `StripRecords::release_others` lets go of the ones a new run drops.
    pub(super) strips: StripRecords,
    /// Resend a Solid colour while Solid runs, one for each strip (`SolidHold`).
    pub(super) solid_holds: Vec<SolidHold>,
    /// The colour a Solid mode keeps on Hue across its streams.
    pub(super) hue_solid_hold: Option<HueSolidHold>,
    pub(super) worker: Option<LightingWorkerRuntime>,
    /// Shared settings for the currently running ambilight worker.
    /// Updated in-place when only ambilight settings change, avoiding worker restart.
    pub(super) ambilight_live: Option<Arc<AmbilightLiveSettings>>,
    /// The correction the running mode shows, for whatever runs: written by an apply and by a retune,
    /// which takes no runtime lock, so `active_mode`'s copy may be older.
    pub(super) correction: Arc<ColorCorrectionLive>,
    /// Room geometry cell of the running ambilight worker; fresh per worker.
    pub(super) room_geometry_live: Option<Arc<RoomGeometryLive>>,
    /// The running effect's payload cell, which its source re-reads per frame.
    pub(super) effect_live: Option<EffectLiveSlot>,
    /// Where the effect has got to, kept across a worker rebuild so a change of
    /// layout or output does not restart the animation.
    pub(super) effect_clock: EffectClockSlot,
    pub(super) output_bridge: LedOutputBridge,
    /// The display every capture opens. Written by the display list alone (`displays.rs`), from the
    /// saved choice and what is connected; no mode carries it.
    pub(super) capture_target: Arc<TargetCell>,
    /// Hears for every capture what no capture hears itself: that the user went or is back, and that
    /// the displays changed.
    pub(super) capture_watch: Arc<CaptureWatch>,
    pub(super) frame_source_factory: Arc<AmbilightFrameSourceFactory>,
    /// What borrows the lights: the test pattern or scene that has them.
    pub(super) preview: PreviewRuntime,
    /// The colours the 3D room asks for; every worker started here reads whether anybody does.
    pub(super) room: Arc<RoomFeed>,
    /// `LightingRuntimeState::closing`, read under the runtime lock.
    pub(super) closing: Arc<AtomicBool>,
    /// The number of the run, for the lights with a thread of their own: another one with each start, and the
    /// same through a retune.
    pub(super) source: u64,
    /// The lights with a thread of their own that the running worker draws for.
    pub(super) hosted: Vec<HostedSpec>,
}

impl Default for LightingRuntimeOwner {
    fn default() -> Self {
        Self {
            active_mode: LightingModeConfig::default(),
            strips: StripRecords::default(),
            solid_holds: Vec::new(),
            hue_solid_hold: None,
            worker: None,
            ambilight_live: None,
            correction: ColorCorrectionLive::new(ColorCorrectionConfig::default()),
            room_geometry_live: None,
            effect_live: None,
            effect_clock: EffectClockSlot::default(),
            output_bridge: LedOutputBridge::default(),
            preview: Default::default(),
            capture_target: TargetCell::new(CaptureTarget::Saved(None)),
            capture_watch: Arc::default(),
            frame_source_factory: frame_sources_over(platform_capture()),
            room: Arc::default(),
            closing: Arc::default(),
            source: 0,
            hosted: Vec::new(),
        }
    }
}

impl LightingRuntimeOwner {
    /// The mode the user has: the one that runs, or the one a test or a scene interrupted.
    pub(super) fn users_mode(&self) -> &LightingModeConfig {
        let preview = &self.preview;
        let interrupted = if preview.scene.is_some() {
            preview.session_prior.as_ref()
        } else if preview.active_test_pattern.is_some() {
            preview.test_prior.as_ref()
        } else {
            None
        };
        interrupted.unwrap_or(&self.active_mode)
    }

    /// The running worker draws for just these lights, each where it is. Whether one is on makes no
    /// difference: the worker knows them all, and one that is off reads nothing.
    pub(super) fn draws_for(&self, lights: &[DrivenLight]) -> bool {
        self.worker.is_none()
            || (self.hosted.len() == lights.len()
                && lights
                    .iter()
                    .zip(&self.hosted)
                    .all(|(light, spec)| light.is_drawn_by(spec)))
    }

    fn still(&self) -> Option<Still> {
        if self.active_mode.kind != LightingModeKind::Solid {
            return None;
        }
        let payload = self.active_mode.solid.clone().unwrap_or(DEFAULT_SOLID);
        Some(Still::new(payload, &self.correction.snapshot().1))
    }

    /// What runs, for the lights with a thread of their own.
    pub(super) fn run(&self) -> Option<Run> {
        if self.active_mode.kind == LightingModeKind::Off {
            return None;
        }
        let preview = &self.preview;
        let test = preview.test_payload.as_ref();
        let test = test.filter(|_| preview.active_test_pattern.is_some());
        let named = test.and_then(|test| test.lights.clone());
        let shown = match named {
            // The delay is measured on the strips and Hue.
            _ if preview.latency_worker => Shown::Only(Vec::new()),
            Some(ids) => Shown::Only(ids),
            None => Shown::All,
        };
        Some(Run {
            source: self.source,
            shown,
            borrowed: preview.has_the_lights(),
            still: self.still(),
        })
    }
}

/// The turn at the lights. However it ends, the lights that no target names are told what it left.
pub(super) struct AtTheLights<'a> {
    /// Let go of after the lights were told.
    _turn: tokio::sync::MutexGuard<'a, ()>,
    outputs: &'a outputs::OutputsState,
}

impl Drop for AtTheLights<'_> {
    fn drop(&mut self) {
        self.outputs.settle_after_a_turn();
    }
}

/// Tauri-managed holder for the lighting mode state machine — active mode,
/// the running worker (if any), live-tunable settings, and the output bridge.
pub struct LightingRuntimeState {
    pub(super) runtime: Mutex<LightingRuntimeOwner>,
    /// The owner's `output_bridge`, for a caller that must not wait for `runtime`.
    serial: Mutex<LedOutputBridge>,
    /// The owner's, for the display list, which must not wait for `runtime`.
    pub(crate) capture_target: Arc<TargetCell>,
    /// The owner's, for whoever must not wait for `runtime`.
    pub(crate) capture_watch: Arc<CaptureWatch>,
    /// The owner's, for the page that asks for them and lets go.
    pub(crate) room: Arc<RoomFeed>,
    /// The mode commands' turn order — see `run_mode_transition`.
    pub(super) transitions: tokio::sync::Mutex<()>,
    /// What waits for the turn, and what goes on in the background (`later`).
    #[cfg(test)]
    waiting: AtomicUsize,
    #[cfg(test)]
    under_way: Arc<AtomicUsize>,
    /// Set first by the quit path. A mode start checks it under the runtime
    /// lock, so no worker comes up after the quit's own stop has run.
    closing: Arc<AtomicBool>,
    /// What runs, for readers that must never wait on `runtime`.
    pub(crate) snapshot: Arc<LightingSnapshotCell>,
    pub(crate) outputs: outputs::OutputsState,
    pub(crate) tuning: Arc<TuningCell>,
}

impl Default for LightingRuntimeState {
    fn default() -> Self {
        Self::with_owner(LightingRuntimeOwner::default())
    }
}

impl LightingRuntimeState {
    fn with_owner(mut owner: LightingRuntimeOwner) -> Self {
        let closing = Arc::new(AtomicBool::new(false));
        owner.closing = Arc::clone(&closing);
        Self {
            serial: Mutex::new(owner.output_bridge.clone()),
            capture_target: Arc::clone(&owner.capture_target),
            capture_watch: Arc::clone(&owner.capture_watch),
            room: Arc::clone(&owner.room),
            runtime: Mutex::new(owner),
            transitions: tokio::sync::Mutex::new(()),
            #[cfg(test)]
            waiting: AtomicUsize::new(0),
            #[cfg(test)]
            under_way: Arc::default(),
            closing,
            snapshot: Arc::default(),
            outputs: outputs::OutputsState::default(),
            tuning: Arc::default(),
        }
    }

    /// The turn at the lights, first come first served.
    pub(super) async fn take_turn(&self) -> AtTheLights<'_> {
        #[cfg(test)]
        let _waits = Counted::one_more(&self.waiting);
        AtTheLights {
            _turn: self.transitions.lock().await,
            outputs: &self.outputs,
        }
    }

    /// Step 1 of the quit calls this before it stops anything.
    pub fn mark_closing(&self) {
        self.closing.store(true, Ordering::SeqCst);
        self.outputs.driven.close();
    }

    pub fn is_closing(&self) -> bool {
        self.closing.load(Ordering::SeqCst)
    }

    /// The runtime lock for a command, a poisoned one answered as a coded error.
    pub(super) fn lock_owner(&self) -> Result<MutexGuard<'_, LightingRuntimeOwner>, String> {
        self.runtime
            .lock()
            .map_err(|error| format!("LIGHTING_RUNTIME_STATE_LOCK_FAILED: {error}"))
    }

    /// A change panicked under the runtime lock, and nothing has cleared up after it yet.
    pub(super) fn is_broken(&self) -> bool {
        self.runtime.is_poisoned()
    }

    /// The runtime lock, a poisoned one recovered: for readers that must still
    /// learn what runs.
    pub(super) fn lock_owner_recovered(&self) -> MutexGuard<'_, LightingRuntimeOwner> {
        self.runtime
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The running mode writes the "usb" channel, or one of the strips beside it, to this port.
    pub fn drives_serial(&self, port_name: &str) -> bool {
        self.lock_owner_recovered()
            .strips
            .running()
            .any(|strip| matches!(&strip.plan, UsbOutputPlan::Serial(port) if port == port_name))
    }

    /// The running mode writes the "usb" channel, or one of the strips beside it, to the WLED
    /// device at `ip`.
    pub fn drives_wled(&self, ip: std::net::Ipv4Addr) -> bool {
        self.lock_owner_recovered()
            .strips
            .running()
            .any(|strip| matches!(&strip.plan, UsbOutputPlan::Wled(config) if config.ip == ip))
    }

    /// The run that ended lit `output`, and nothing has painted it black since.
    pub fn left_lit(&self, output: &UsbOutputPlan) -> bool {
        self.lock_owner_recovered()
            .strips
            .in_state(StripState::Ended)
            .any(|strip| strip.plan.is_same_output(output))
    }

    /// The running mode's worker has nothing to show, so choosing the mode again is a restart.
    pub(super) fn worker_dead(&self) -> bool {
        self.lock_owner_recovered()
            .worker
            .as_ref()
            .is_some_and(LightingWorkerRuntime::dead)
    }

    /// `port_name` is one of the ports whose cached writers the runtime holds.
    pub fn holds_port(&self, port_name: &str) -> bool {
        self.lock_owner_recovered()
            .strips
            .held_ports()
            .contains(&port_name)
    }

    /// Drops `port_name`'s cached serial writer: the next write opens the port afresh. The bridge is
    /// cloned under the runtime lock and the drop — which may wait for the writer to exit — runs
    /// after it.
    pub fn forget_serial_session(&self, port_name: &str) {
        self.forget_strip_on(port_name)
            .disconnect_session(port_name);
    }

    /// `forget_serial_session` for a port that was unplugged. A run still on it opens it no more, so
    /// the connect that brings the strip back does not meet the app's own handle.
    pub fn lose_serial_port(&self, port_name: &str) {
        self.forget_strip_on(port_name).port_lost(port_name);
    }

    fn forget_strip_on(&self, port_name: &str) -> LedOutputBridge {
        let mut owner = self.lock_owner_recovered();
        owner.strips.forget(port_name);
        owner.output_bridge.clone()
    }

    /// `port_name` is connected: what runs may write it. Never waits for the runtime lock, which a
    /// mode change can hold for seconds.
    pub(super) fn serial_port_back(&self, port_name: &str) {
        let bridge = self
            .serial
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        bridge.port_back(port_name);
    }
}

/// Work on the lights that goes on after whoever asked for it has its answer.
pub(crate) fn later<R: Runtime>(
    app: &AppHandle<R>,
    work: impl Future<Output = ()> + Send + 'static,
) {
    #[cfg(test)]
    let under_way = one_more_under_way(app);
    #[cfg(not(test))]
    let _ = app;
    tauri::async_runtime::spawn(async move {
        work.await;
        #[cfg(test)]
        drop(under_way);
    });
}

/// Work on the lights that `has_work_under_way` sees until this is dropped.
#[cfg(test)]
pub(super) fn one_more_under_way<R: Runtime>(app: &AppHandle<R>) -> Option<impl Send + 'static> {
    app.try_state::<LightingRuntimeState>()
        .map(|state| Counted::one_more(Arc::clone(&state.under_way)))
}

/// One more until it is dropped.
#[cfg(test)]
struct Counted<C: std::ops::Deref<Target = AtomicUsize>>(C);

#[cfg(test)]
impl<C: std::ops::Deref<Target = AtomicUsize>> Counted<C> {
    fn one_more(count: C) -> Self {
        count.fetch_add(1, Ordering::SeqCst);
        Self(count)
    }
}

#[cfg(test)]
impl<C: std::ops::Deref<Target = AtomicUsize>> Drop for Counted<C> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

#[cfg(test)]
impl LightingRuntimeState {
    /// How many wait for the turn somebody else has.
    pub(crate) fn waiting_for_the_turn(&self) -> usize {
        self.waiting.load(Ordering::SeqCst)
    }

    /// Something still goes on in the background, which can change the lights.
    pub(crate) fn has_work_under_way(&self) -> bool {
        self.under_way.load(Ordering::SeqCst) > 0
    }

    /// A runtime over a test owner — fake capture, recording serial bridge.
    pub(crate) fn for_tests(owner: LightingRuntimeOwner) -> Self {
        Self::with_owner(owner)
    }

    /// Swaps the serial write path, so an IPC test sees every write — and
    /// every port open — a mode change would make.
    pub(crate) fn replace_output_bridge_for_tests(&self, bridge: LedOutputBridge) {
        *self.serial.lock().expect("serial bridge lock poisoned") = bridge.clone();
        self.runtime
            .lock()
            .expect("lighting runtime lock poisoned")
            .output_bridge = bridge;
    }

    /// Takes the mode commands' turn, as a command in flight would hold it.
    pub(crate) fn hold_transition_for_tests(&self) -> tokio::sync::MutexGuard<'_, ()> {
        let _waits = Counted::one_more(&self.waiting);
        self.transitions.blocking_lock()
    }

    /// Holds the runtime lock, as a worker join mid-transition does.
    pub(crate) fn hold_runtime_for_tests(&self) -> std::sync::MutexGuard<'_, LightingRuntimeOwner> {
        self.lock_owner_recovered()
    }
}
