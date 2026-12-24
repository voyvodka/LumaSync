//! The ambilight worker thread: capture, the per-frame step, and the sends to
//! every configured output. The computation itself is `frame_pipeline`; this
//! file keeps the I/O and the timing around it: each captured frame is
//! analysed once, and the outputs are stepped on their own clock —
//! docs/architecture/capture-and-pipeline.md.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use log::{info, warn};

use super::effects::EffectDraw;
use super::frame_pipeline::{
    strip_topology_for, AmbilightFramePipeline, FramePipelineConfig, FrameSettings,
    StripStageConfig,
};
use super::latency::{frame_level, LatencyMeter, LatencySink};
use super::live::{AmbilightLiveSettings, RoomGeometryLive};
use super::pacing::{repeat_at, resolve_quality_config, AmbilightWorkerQualityState, FrameRhythm};
use super::preview::{PreviewEmitContext, TwinFrameSink, TWIN_FRAME_INTERVAL_MS};
use super::runtime::LightingWorkerRuntime;
use super::sampling::{sample_window_for, strip_for_worker};
use super::strip_set::StripSpec;
use super::usb_output::{ActiveUsbSink, UsbOutputPlan};
use super::{ACTIVE_AMBILIGHT_WORKERS, AMBILIGHT_CAPTURE_ATTEMPTS, AMBILIGHT_FRAME_ATTEMPTS};
use crate::commands::ambilight_capture::{
    AmbilightCaptureError, AmbilightFrameSource, CapturedFrame, LatestFrame,
};
use crate::commands::hue::frame::HueMotion;
use crate::commands::hue::state_store::{
    apply_hue_channels_with_context, HueActiveOutputContext, HueOutputLive,
};
use crate::commands::led_calibration::sample_frame_for_sequence;
use crate::commands::led_output::{
    scale_brightness, FirmwareProfile, LedChipType, LedColorOrder, LedOutputBridge, SerialSink,
};
use crate::commands::preview::feed::{twin_colour, twin_colour_linear};
use crate::commands::runtime_quality::SendBeat;
use crate::commands::runtime_telemetry::{RuntimeTelemetryWindow, SharedRuntimeTelemetry};
use crate::commands::wled_sink::CorrectedWledSink;

/// Hue is handed its target at twice the sender's 50 ms rate, so the one it
/// picks up is never more than half a tick old.
const HUE_TARGET_INTERVAL: Duration = Duration::from_millis(25);

const TWIN_FRAME_INTERVAL: Duration = Duration::from_millis(TWIN_FRAME_INTERVAL_MS);

/// No single wait is longer, so a stop is seen within this long.
const MAX_WAIT: Duration = Duration::from_millis(50);

/// How often a push source that failed is read again. It never recovers, but
/// its error counts as ongoing only while the last one recorded is recent
/// (`CAPTURE_FAILURE_ONGOING_MAX_AGE_SECS`).
const FAILED_CAPTURE_INTERVAL: Duration = Duration::from_millis(500);

/// Where the smoothing reads time. Waits and send pacing read `WorkerTime`; a
/// test swaps this one alone to make the smoothing reproducible.
pub(super) type SmoothingClock = Arc<dyn Fn() -> Instant + Send + Sync>;

/// The clock of the loop and its one way to wait, together so a test can run
/// the real loop on time of its own (`send_timing_tests.rs`).
pub(super) trait WorkerTime: Send + Sync {
    fn now(&self) -> Instant;

    /// Until `until`, or until the slot holds a frame whose `seq` is not the one
    /// given: `true` when it does.
    fn wait_until(&self, until: Instant, frames: Option<(&LatestFrame, u64)>) -> bool;
}

struct RealTime;

impl WorkerTime for RealTime {
    fn now(&self) -> Instant {
        Instant::now()
    }

    fn wait_until(&self, until: Instant, frames: Option<(&LatestFrame, u64)>) -> bool {
        let wait = until.saturating_duration_since(Instant::now());
        match frames {
            Some((slot, seen)) => slot.wait_newer(seen, wait),
            None => {
                if !wait.is_zero() {
                    thread::sleep(wait);
                }
                false
            }
        }
    }
}

pub(super) struct WorkerPacing {
    /// What capture was asked for; a pull source is polled at this rate.
    pub capture_interval: Duration,
    pub clock: SmoothingClock,
    pub time: Arc<dyn WorkerTime>,
    /// The source draws its frames (an effect or a test pattern) rather than
    /// sampling a screen.
    pub synthetic: bool,
    /// An effect, drawn per light by the pipeline instead of sampled.
    pub effect: Option<EffectDraw>,
    /// A preview scene: the screen is captured as ever, but what it shows is a
    /// test, so it stays out of the runtime history.
    pub preview_scene: bool,
    /// The latency scene plays: the worker measures each flip's way to the
    /// output and reports here.
    pub latency: Option<LatencySink>,
}

impl WorkerPacing {
    pub(super) fn live(capture_interval: Duration) -> Self {
        Self {
            capture_interval,
            clock: Arc::new(Instant::now),
            time: Arc::new(RealTime),
            synthetic: false,
            effect: None,
            preview_scene: false,
            latency: None,
        }
    }

    pub(super) fn drawn(capture_interval: Duration, effect: EffectDraw) -> Self {
        Self {
            synthetic: true,
            effect: Some(effect),
            ..Self::live(capture_interval)
        }
    }
}

/// The worker's copy of the Hue runtime's live output. Its sender clone is the
/// only one the worker holds, and it is replaced or dropped within a frame of
/// the runtime publishing, so a reconnect reaches the new sender and a stop's
/// sender can exit while the worker keeps driving USB or WLED. See
/// docs/architecture/hue.md.
pub(super) struct HueOutputFollower {
    live: Arc<HueOutputLive>,
    seen: u64,
    pub(super) context: Option<HueActiveOutputContext>,
}

impl HueOutputFollower {
    pub(super) fn new(live: Arc<HueOutputLive>) -> Self {
        let (seen, context) = live.snapshot();
        Self {
            live,
            seen,
            context,
        }
    }

    /// One relaxed load per frame when nothing moved. `true` when the context
    /// was swapped.
    pub(super) fn refresh(&mut self) -> bool {
        if self.live.generation() == self.seen {
            return false;
        }
        self.context = None;
        let (seen, context) = self.live.snapshot();
        self.seen = seen;
        self.context = context;
        true
    }
}

/// A running worker in `ACTIVE_AMBILIGHT_WORKERS`, counted out when it drops:
/// on a normal exit and on a panic alike, so a crashed loop does not leave the
/// app counting a worker that is gone.
struct ActiveWorker;

impl ActiveWorker {
    fn enter() -> Self {
        ACTIVE_AMBILIGHT_WORKERS.fetch_add(1, Ordering::SeqCst);
        Self
    }
}

impl Drop for ActiveWorker {
    fn drop(&mut self) {
        ACTIVE_AMBILIGHT_WORKERS.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Which of a run of failures reaches the log: the first five, then every
/// fiftieth, so a failure that repeats every frame is seen without flooding it.
pub(super) fn is_logged_failure(count: u32) -> bool {
    count <= 5 || count.is_multiple_of(50)
}

fn log_hue_output(context: Option<&HueActiveOutputContext>) {
    let Some(ctx) = context else {
        info!("[ambilight-worker] hue output released — no live stream");
        return;
    };
    // Where the bridge (or the room map) puts each channel. Not where it samples
    // the screen: that is the pipeline's sample table, which room-aware sampling
    // moves off this position, so a screen point derived from it here misled.
    for ch in &ctx.channels {
        info!(
            "[ambilight-worker] hue ch#{} bridge_pos=({:.3},{:.3}) z={:?}",
            ch.channel_id, ch.position_x, ch.position_y, ch.position_z
        );
    }
}

/// One strip's output: the sink, the gate that paces its sends, and its counts for the log.
struct StripOutput {
    /// The pipeline stage it sends.
    stage: usize,
    sink: ActiveUsbSink,
    /// Its own colour order, or `None` to follow the live one.
    color_order: Option<LedColorOrder>,
    /// A serial link's top frame rate and whether it holds the effect back; `None` for WLED.
    link: Option<(f32, bool)>,
    gate: AmbilightWorkerQualityState,
    /// It has not been sent the newest analysis yet; without one a send repeats
    /// the last colours, moved on by the smoothing.
    has_news: bool,
    /// This output step's send time, for its gate's cost on a new frame.
    send_ms: f32,
    send_count: u32,
    fail_count: u32,
}

impl StripOutput {
    fn due(&self, now: Instant, next_frame: Option<Instant>) -> Instant {
        let due = self.gate.next_send_at(now);
        // A WLED device takes a frame in under a millisecond, so there a repeat is in nobody's way.
        if self.has_news || self.link.is_none() {
            return due;
        }
        repeat_at(due, self.gate.current_send_interval(), next_frame)
    }
}

/// Sync live-tunable settings from shared atomic state (zero-cost on hot path).
fn read_frame_settings(live_settings: &AmbilightLiveSettings) -> FrameSettings {
    FrameSettings {
        black_border_detection: live_settings.read_black_border_detection(),
        alpha_ceiling: live_settings.read_smoothing_alpha(),
        saturation: live_settings.read_saturation(),
    }
}

/// macOS SCStream (and Windows WGC) deliver the first frame asynchronously.
/// Retry for up to ~1 s to give the capture session time to warm up.
fn first_frame(source: &mut dyn AmbilightFrameSource) -> Result<Arc<CapturedFrame>, String> {
    const MAX_ATTEMPTS: u32 = 20;
    const RETRY_MS: u64 = 50;
    for _ in 0..MAX_ATTEMPTS {
        match source.capture_frame() {
            Ok(frame) => return Ok(frame),
            Err(AmbilightCaptureError::FrameUnavailable) => {
                thread::sleep(Duration::from_millis(RETRY_MS));
            }
            Err(other) => return Err(other.as_reason()),
        }
    }
    Err(AmbilightCaptureError::FrameUnavailable.as_reason())
}

/// Every strip's pipeline stage and its warm-up colours, by its place in `strips`, and the outputs
/// that opened.
struct OpenedStrips {
    stages: Vec<StripStageConfig>,
    initial_sampled: Vec<Vec<[u8; 3]>>,
    outputs: Vec<StripOutput>,
}

fn open_strips(
    strips: &[StripSpec],
    output_bridge: &LedOutputBridge,
    live_settings: &AmbilightLiveSettings,
    initial_frame: &CapturedFrame,
    synthetic: bool,
) -> Result<OpenedStrips, String> {
    let mut stages = Vec::with_capacity(strips.len());
    let mut initial_sampled = Vec::with_capacity(strips.len());
    let mut outputs: Vec<StripOutput> = Vec::new();
    for (stage, spec) in strips.iter().enumerate() {
        // Per-LED calibration: build the strip sequence once at worker start. Each iteration calls
        // sample_frame_for_sequence to produce per-LED colours from edge regions of the captured frame.
        let (led_sequence, strip_shape, total_leds) =
            strip_for_worker(spec.layout.as_ref(), spec.plan.is_some());
        info!(
            "[start_ambilight_worker] led sequence resolved — strip={stage} total_leds={total_leds} sequence_len={} calibration_present={}",
            led_sequence.len(),
            spec.layout.is_some()
        );
        // A synthetic test paints exact per-LED blocks; the live 0.05 box is wider
        // than the whole comet, so it averaged in unlit screen and dimmed the head.
        let sample_window =
            sample_window_for(synthetic, spec.layout.is_some(), spec.plan.is_some());
        info!(
            "[start_ambilight_worker] sample_window={sample_window} synthetic={synthetic} calibration_present={} strip_output={}",
            spec.layout.is_some(),
            spec.plan.is_some()
        );
        // No border detection for the initial warmup frame — detection runs in the worker loop.
        initial_sampled.push(sample_frame_for_sequence(
            initial_frame,
            &led_sequence,
            &strip_shape,
            sample_window,
        ));
        stages.push(StripStageConfig {
            led_sequence,
            strip_shape,
            sample_window,
            topology: strip_topology_for(spec.layout.as_ref()),
        });
        let Some(plan) = spec.plan.as_ref() else {
            continue;
        };
        let (quality_config, serial_budget) =
            resolve_quality_config(&spec.plan, total_leds, spec.profile, spec.chip);
        // Deliberately gated on `serial_budget`, not on the plan -- a WLED-only
        // session must report `link_max_fps: 0.0` / unconstrained, the same as
        // a Hue-only session (see contract note on `RuntimeTelemetrySnapshot`).

        // Built once at worker start; brightness and colour order are synced each
        // output step via `set_brightness` / `set_color_order` before `send_frame`.
        let mut sink = match plan {
            UsbOutputPlan::Serial(port) => ActiveUsbSink::Serial(SerialSink::with_chip_type(
                output_bridge.clone(),
                Some(port.clone()),
                live_settings.read_brightness(),
                spec.profile,
                spec.correction.clone(),
                spec.chip,
            )),
            UsbOutputPlan::Wled(cfg) => {
                ActiveUsbSink::Wled(CorrectedWledSink::new(cfg.build(), spec.correction.clone()))
            }
        };
        if let Err(reason) = sink.start() {
            if stage == 0 {
                return Err(reason);
            }
            warn!("[start_ambilight_worker] strip {stage} left out — its output did not start: {reason}");
            continue;
        }
        outputs.push(StripOutput {
            stage,
            sink,
            color_order: spec.color_order,
            link: serial_budget.map(|budget| (budget.link_max_fps, budget.is_link_constrained())),
            gate: AmbilightWorkerQualityState::new(quality_config),
            has_news: false,
            send_ms: 0.0,
            send_count: 0,
            fail_count: 0,
        });
    }
    Ok(OpenedStrips {
        stages,
        initial_sampled,
        outputs,
    })
}

/// Sends every strip its warm-up colours and drops the ones that refuse them. `true` when any
/// strip took its frame.
fn send_first_frame(
    outputs: &mut Vec<StripOutput>,
    initial_sampled: &[Vec<[u8; 3]>],
    live_settings: &AmbilightLiveSettings,
    now: Instant,
) -> Result<bool, String> {
    let mut warmed = false;
    let mut first_frame_failed = Vec::new();
    for (index, output) in outputs.iter_mut().enumerate() {
        output.sink.set_brightness(live_settings.read_brightness());
        output.sink.set_color_order(
            output
                .color_order
                .unwrap_or_else(|| live_settings.read_color_order()),
        );
        if output.gate.should_send_now(now) {
            AMBILIGHT_FRAME_ATTEMPTS.fetch_add(1, Ordering::SeqCst);
            match output.sink.send_frame(&initial_sampled[output.stage]) {
                Ok(()) => warmed = true,
                Err(reason) if output.stage == 0 => return Err(reason),
                Err(reason) => {
                    warn!(
                        "[start_ambilight_worker] strip {} left out — its first frame failed: {reason}",
                        output.stage
                    );
                    first_frame_failed.push(index);
                }
            }
        }
    }
    for index in first_frame_failed.into_iter().rev() {
        let mut dropped = outputs.remove(index);
        let _ = dropped.sink.stop();
    }
    Ok(warmed)
}

/// `strips` are sampled and sent in order; one with no plan is sampled for the preview and sent
/// nowhere. The first is the strip the mode is for: an output of it that cannot start fails the
/// worker, as the one strip always did. Any other that cannot is left out with a warning, and
/// `started` says which ran. `hue_output` is the Hue runtime's slot, handed over only when the
/// mode's targets name Hue.
#[allow(clippy::too_many_arguments)]
pub(super) fn start_ambilight_worker(
    output_bridge: LedOutputBridge,
    strips: Vec<StripSpec>,
    live_settings: Arc<AmbilightLiveSettings>,
    mut frame_source: Box<dyn AmbilightFrameSource>,
    telemetry_snapshot: SharedRuntimeTelemetry,
    hue_output: Option<Arc<HueOutputLive>>,
    twin_sink: Option<TwinFrameSink>,
    preview: Option<PreviewEmitContext>,
    room_geometry: Arc<RoomGeometryLive>,
    pacing: WorkerPacing,
) -> Result<LightingWorkerRuntime, String> {
    let initial_frame = first_frame(frame_source.as_mut())?;
    let hue_output = hue_output.map(HueOutputFollower::new);
    let time = Arc::clone(&pacing.time);
    let mut telemetry_window = RuntimeTelemetryWindow::new(time.now());
    telemetry_window.attach(telemetry_snapshot.clone());
    let telemetry_snapshot_for_stop = telemetry_snapshot.clone();

    AMBILIGHT_CAPTURE_ATTEMPTS.fetch_add(1, Ordering::SeqCst);
    telemetry_window.set_capture_interval(pacing.capture_interval);
    if pacing.synthetic || pacing.preview_scene {
        telemetry_window.skip_history();
    }

    let OpenedStrips {
        stages,
        initial_sampled,
        mut outputs,
    } = open_strips(
        &strips,
        &output_bridge,
        &live_settings,
        &initial_frame,
        pacing.synthetic,
    )?;
    telemetry_window.record_capture();
    // With no strip output, a Hue-only gate keeps the capture cost for the latency report.
    let mut hue_only_gate = outputs.is_empty().then(|| {
        AmbilightWorkerQualityState::new(
            resolve_quality_config(&None, 0, FirmwareProfile::default(), LedChipType::default()).0,
        )
    });

    let send_started = time.now();
    let warmed = send_first_frame(&mut outputs, &initial_sampled, &live_settings, send_started)?;
    // The strips whose outputs run, by their place in `strips`.
    let started: Vec<usize> = outputs.iter().map(|output| output.stage).collect();
    // The link the slowest strip that runs leaves: what the telemetry reports for the run.
    let worst_link = outputs
        .iter()
        .filter_map(|output| output.link)
        .reduce(|(fps, constrained), (other, tight)| (fps.min(other), constrained || tight));
    if let Some((fps, constrained)) = worst_link {
        telemetry_window.set_link_budget(fps, constrained);
    }
    if warmed {
        telemetry_window.record_send();
    }
    // Hue-only: no initial USB send needed, just apply Hue from capture
    let warmup_ms = ms_between(send_started, time.now());
    for output in &mut outputs {
        output.gate.observe_capture_and_send_cost(0.0, warmup_ms);
    }
    if let Some(gate) = hue_only_gate.as_mut() {
        gate.observe_capture_and_send_cost(0.0, warmup_ms);
    }
    telemetry_window.record_latency(observed_cost_ms(&outputs, hue_only_gate.as_ref()));
    telemetry_window.flush_if_due(time.now(), &telemetry_snapshot)?;

    let cancel = Arc::new(AtomicBool::new(false));
    let cancel_flag = Arc::clone(&cancel);

    let frame_signal = frame_source.frame_signal();
    // Wrap the frame source in Arc<Mutex<...>> so ownership stays on the command
    // thread. The worker receives only a clone (refcount=2). When the worker loop
    // exits it drops its clone (refcount→1). Then LightingWorkerRuntime::stop()
    // drops `self` from the command thread, dropping the last Arc (refcount→0) and
    // calling SCStream::stop_capture safely — never from the worker thread.
    let frame_source_arc: Arc<Mutex<Box<dyn AmbilightFrameSource>>> =
        Arc::new(Mutex::new(frame_source));
    let worker_source = Arc::clone(&frame_source_arc);
    let kept_signal = frame_signal.clone();
    let seeded_at = (pacing.clock)();

    let handle = thread::spawn(move || {
        let _active = ActiveWorker::enter();
        let initial_hue = hue_output.as_ref().and_then(|f| f.context.as_ref());
        let has_hue = initial_hue.map(|c| !c.channels.is_empty()).unwrap_or(false);
        info!(
            "[ambilight-worker] started — sinks={:?} chips={:?} hue={} channels={} capture_interval={:?} push_source={}",
            strips.iter().map(|spec| &spec.plan).collect::<Vec<_>>(),
            strips.iter().map(|spec| spec.chip).collect::<Vec<_>>(),
            has_hue,
            initial_hue.map(|c| c.channels.len()).unwrap_or(0),
            pacing.capture_interval,
            frame_signal.is_some()
        );
        if initial_hue.is_some() {
            log_hue_output(initial_hue);
        }
        // Scene-adaptive stage (docs/architecture/capture-and-pipeline.md). Off
        // for synthetic test frames, which must reach the strip exactly as
        // painted, and under LUMASYNC_AMBILIGHT_LEGACY=1 for A/B bisecting.
        // Off for the latency scene too: its adaptive smoothing would hold a
        // flip back, and the flip reaching the output is what it measures.
        let measuring = pacing.latency.is_some();
        let scene_enabled = !pacing.synthetic
            && !measuring
            && std::env::var("LUMASYNC_AMBILIGHT_LEGACY").map_or(true, |v| v != "1");
        let mut pipeline = AmbilightFramePipeline::new(FramePipelineConfig {
            strips: stages,
            scene_enabled,
            hue_channels: initial_hue.map(|ctx| ctx.channels.clone()),
            room_geometry,
            black_border_detection: live_settings.read_black_border_detection(),
            // Hue and the twin take the first strip's correction, as they took the one strip's.
            color_correction: strips
                .first()
                .map(|spec| spec.correction.clone())
                .unwrap_or_default(),
            effect: pacing.effect.clone(),
        });
        pipeline.seed_strips(&initial_sampled, seeded_at);
        info!(
            "[ambilight-worker] scene-adaptive stage {}",
            if scene_enabled { "on" } else { "off" }
        );
        WorkerLoop {
            cancel: cancel_flag,
            frame_source: worker_source,
            frame_signal,
            live_settings,
            pipeline,
            outputs,
            hue_only_gate,
            hue_output,
            // A test pattern is painted exactly and must reach the lamps that way.
            hue_motion: if pacing.synthetic || measuring {
                HueMotion::Snap
            } else {
                HueMotion::Ease
            },
            hue_send_count: 0,
            hue_beat: SendBeat::default(),
            twin: TwinOutput::new(twin_sink, preview),
            latency_meter: measuring.then(LatencyMeter::default),
            capture_fail_count: 0,
            seen_seq: 0,
            last_frame: None,
            analyzed_with: None,
            reanalyze: false,
            last_poll: None,
            rhythm: FrameRhythm::default(),
            time,
            unsent_frame: false,
            pacing,
            telemetry_snapshot,
            telemetry_window,
        }
        .run();
    });

    Ok(LightingWorkerRuntime {
        cancel,
        handle,
        frame_signal: kept_signal,
        started,
        telemetry: telemetry_snapshot_for_stop,
        _frame_source: frame_source_arc,
    })
}

/// The twin's feed and the buffers it reuses every twin frame rather than allocating per tick.
struct TwinOutput {
    sink: Option<TwinFrameSink>,
    preview: Option<PreviewEmitContext>,
    beat: SendBeat,
    /// The twin's copy of the Hue lamps' linear colours, kept only while it
    /// is fed — in f32, since a u8 here bands dark scenes once screen-encoded.
    hue_colors: Vec<[f32; 3]>,
    leds: Vec<[u8; 3]>,
    lamps: Vec<[u8; 3]>,
}

impl TwinOutput {
    fn new(sink: Option<TwinFrameSink>, preview: Option<PreviewEmitContext>) -> Self {
        Self {
            sink,
            preview,
            beat: SendBeat::default(),
            hue_colors: Vec::new(),
            leds: Vec::new(),
            lamps: Vec::new(),
        }
    }

    fn subscribed(&self) -> bool {
        self.preview.as_ref().is_some_and(|ctx| ctx.should_enrich())
    }

    fn feed(&mut self, now: Instant, pipeline: &AmbilightFramePipeline, brightness: f32) {
        if !self
            .beat
            .take(now, TWIN_FRAME_INTERVAL, TWIN_FRAME_INTERVAL / 2)
        {
            return;
        }
        let Some(sink) = self.sink.as_ref() else {
            return;
        };
        // The light the strip makes: the sink's correction, then
        // brightness, then encoded for a screen. Hue arrives
        // corrected already, so it takes brightness only.
        self.leds.clear();
        // The first strip, until the twin draws every strip.
        self.leds.extend(
            pipeline
                .strip_frame(0)
                .iter()
                .map(|&rgb| twin_colour(scale_brightness(pipeline.correct_rgb(rgb), brightness))),
        );
        self.lamps.clear();
        self.lamps.extend(
            self.hue_colors
                .iter()
                .map(|&linear| twin_colour_linear(linear.map(|v| v * brightness))),
        );
        sink(&self.leds, &self.lamps);
    }
}

/// What the outputs are given on one output step.
struct OutputStep {
    now: Instant,
    /// The capture and analysis cost of the frame this step brings, or `None` between frames.
    capture_ms: Option<f32>,
    /// The frame on hand was analysed again for changed settings.
    retuned: bool,
    brightness: f32,
    frame_age_ms: u128,
}

/// The worker thread's state, and one method per step of its loop.
struct WorkerLoop {
    cancel: Arc<AtomicBool>,
    frame_source: Arc<Mutex<Box<dyn AmbilightFrameSource>>>,
    frame_signal: Option<Arc<LatestFrame>>,
    live_settings: Arc<AmbilightLiveSettings>,
    pacing: WorkerPacing,
    time: Arc<dyn WorkerTime>,
    pipeline: AmbilightFramePipeline,
    outputs: Vec<StripOutput>,
    hue_only_gate: Option<AmbilightWorkerQualityState>,
    hue_output: Option<HueOutputFollower>,
    hue_motion: HueMotion,
    hue_send_count: u32,
    hue_beat: SendBeat,
    twin: TwinOutput,
    latency_meter: Option<LatencyMeter>,
    capture_fail_count: u32,
    /// 0 is never a frame's seq, so the first frame on hand — the warm-up
    /// one, if nothing newer came — is analysed.
    seen_seq: u64,
    last_frame: Option<Arc<CapturedFrame>>,
    analyzed_with: Option<FrameSettings>,
    /// A still screen sends no new frame, so a change to what the analysis
    /// reads is applied by re-analysing the one on hand.
    reanalyze: bool,
    last_poll: Option<Instant>,
    rhythm: FrameRhythm,
    /// A frame analysed but not yet sent anywhere; a second one replacing
    /// it is the old slot overwrite, for queue health.
    unsent_frame: bool,
    telemetry_snapshot: SharedRuntimeTelemetry,
    /// Last, so it drops last: on a panic it says the worker stopped, and
    /// nothing may overwrite that.
    telemetry_window: RuntimeTelemetryWindow,
}

impl WorkerLoop {
    fn run(mut self) {
        while !self.cancelled() {
            self.follow_hue_stream();
            let next_step = self.next_step();
            let frame_ready = self.wait_for_frame(next_step);
            if self.cancelled() {
                break;
            }
            let capture_ms = if frame_ready { self.capture() } else { None };
            let retuned = capture_ms.is_none() && self.reanalyze_if_changed();

            let now = self.time.now();
            if capture_ms.is_none() && !retuned && now < next_step {
                continue;
            }
            if capture_ms.is_some() || retuned {
                for output in &mut self.outputs {
                    output.has_news = true;
                }
            }
            self.step_outputs(now, capture_ms, retuned);
        }

        // Stop every strip's sink cleanly before the worker thread exits.
        for output in &mut self.outputs {
            let _ = output.sink.stop();
        }
    }

    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    fn follow_hue_stream(&mut self) {
        let Some(follower) = self.hue_output.as_mut() else {
            return;
        };
        if !follower.refresh() {
            return;
        }
        log_hue_output(follower.context.as_ref());
        if follower.context.is_none() {
            self.twin.hue_colors.clear();
        }
        self.pipeline
            .set_hue_channels(follower.context.as_ref().map(|ctx| ctx.channels.clone()));
        self.reanalyze = true;
    }

    /// When the first strip is due, or with none the next target for Hue.
    fn output_due(&self, now: Instant) -> Instant {
        let next_frame = self.rhythm.next();
        self.outputs
            .iter()
            .map(|output| output.due(now, next_frame))
            .min()
            .unwrap_or_else(|| self.hue_beat.due(now))
    }

    /// When whatever is due first is due. Each of them takes its turn on the step that follows, or
    /// the loop would come straight back.
    fn next_step(&self) -> Instant {
        let now = self.time.now();
        let mut next = self.output_due(now);
        if self
            .hue_output
            .as_ref()
            .is_some_and(|hue| hue.context.is_some())
        {
            next = next.min(self.hue_beat.due(now));
        }
        if self.twin.subscribed() {
            next = next.min(self.twin.beat.due(now));
        }
        next
    }

    /// Sleeps until there is a frame to capture or the next output step is due. `true` when the
    /// source is to be read.
    fn wait_for_frame(&self, next_step: Instant) -> bool {
        let now = self.time.now();
        match &self.frame_signal {
            Some(signal) => {
                let until = next_step.min(now + MAX_WAIT);
                self.time.wait_until(until, Some((signal, self.seen_seq)))
                    || (signal.failed()
                        && self.last_poll.is_none_or(|at| {
                            self.time.now().saturating_duration_since(at) >= FAILED_CAPTURE_INTERVAL
                        }))
            }
            None => {
                // A synthetic pattern animates per call, so it is drawn when an
                // output is due rather than at the screen's rate.
                let poll_due = self.last_poll.map_or(now, |at| {
                    if self.pacing.synthetic {
                        self.output_due(now)
                    } else {
                        at + self.pacing.capture_interval
                    }
                });
                let until = next_step.min(poll_due).min(now + MAX_WAIT);
                self.time.wait_until(until, None);
                self.time.now() >= poll_due
            }
        }
    }

    /// Reads the source and analyses what it holds. The time that took for a new frame, `None`
    /// for one already seen or a failed capture.
    fn capture(&mut self) -> Option<f32> {
        let capture_started = self.time.now();
        self.last_poll = Some(capture_started);
        let captured = match self.frame_source.lock() {
            Ok(mut src) => {
                AMBILIGHT_CAPTURE_ATTEMPTS.fetch_add(1, Ordering::SeqCst);
                src.capture_frame().map_err(|e| e.as_reason()).map(|frame| {
                    // A frame already analysed is not sampled again.
                    (frame.seq != self.seen_seq).then(|| {
                        self.pipeline.sample(&frame);
                        frame
                    })
                })
            }
            Err(_) => Err("AMBILIGHT_CAPTURE_FRAME_LOCK_FAILED".to_string()),
        };
        let frame = match captured {
            Ok(frame) => frame?,
            Err(reason) => {
                self.report_capture_failure(&reason);
                return None;
            }
        };
        self.seen_seq = frame.seq;
        // A drawn frame comes when an output is due, so none is ever waited for.
        if !self.pacing.synthetic {
            self.rhythm.observe(capture_started);
        }
        if let Some(meter) = self.latency_meter.as_mut() {
            meter.observe_frame(frame_level(&frame), frame.captured_at);
        }
        self.analyze(&frame, read_frame_settings(&self.live_settings));
        self.last_frame = Some(frame);
        // Unique frames only: this is what capture fps reports.
        self.telemetry_window.record_capture();
        if self.unsent_frame {
            self.telemetry_window.record_slot_overwrite();
        }
        self.unsent_frame = true;
        Some(ms_between(capture_started, self.time.now()))
    }

    fn report_capture_failure(&mut self, reason: &str) {
        self.capture_fail_count += 1;
        let count = self.capture_fail_count;
        if is_logged_failure(count) {
            warn!("[ambilight-worker] capture failed #{count}: {reason}");
        }
        // `step_outputs` owns the only other flush, so without
        // this one a sustained outage freezes telemetry at the
        // last good frame.
        self.telemetry_window
            .record_capture_error(reason, self.time.now());
        self.flush_telemetry();
    }

    fn analyze(&mut self, frame: &CapturedFrame, settings: FrameSettings) {
        self.pipeline
            .analyze(frame, settings, (self.pacing.clock)());
        self.analyzed_with = Some(settings);
        self.reanalyze = false;
    }

    /// Analyses the frame on hand again when something the analysis reads has changed since.
    fn reanalyze_if_changed(&mut self) -> bool {
        let Some(frame) = self.last_frame.as_ref() else {
            return false;
        };
        let settings = read_frame_settings(&self.live_settings);
        if !self.reanalyze
            && self.analyzed_with == Some(settings)
            && !self.pipeline.hue_resample_due()
        {
            return false;
        }
        let frame = Arc::clone(frame);
        self.pipeline.sample(&frame);
        self.analyze(&frame, settings);
        true
    }

    /// One output step: every smoother moves by the time that passed,
    /// then each sink takes its share.
    fn step_outputs(&mut self, now: Instant, capture_ms: Option<f32>, retuned: bool) {
        self.pipeline.advance((self.pacing.clock)());
        let step = OutputStep {
            now,
            capture_ms,
            retuned,
            brightness: self.live_settings.read_brightness(),
            frame_age_ms: self.last_frame.as_ref().map_or(0, |frame| {
                now.saturating_duration_since(frame.captured_at).as_millis()
            }),
        };
        self.send_strips(&step);
        let twin_subscribed = self.twin.subscribed();
        self.push_hue(&step, twin_subscribed);
        if let Some(capture_ms) = capture_ms {
            for output in &mut self.outputs {
                output
                    .gate
                    .observe_capture_and_send_cost(capture_ms, output.send_ms);
            }
            if let Some(gate) = self.hue_only_gate.as_mut() {
                gate.observe_capture_and_send_cost(capture_ms, 0.0);
            }
            self.telemetry_window
                .record_latency(observed_cost_ms(&self.outputs, self.hue_only_gate.as_ref()));
        }
        self.flush_telemetry();
        // With no twin subscribed this is skipped whole.
        if twin_subscribed {
            self.twin
                .feed(self.time.now(), &self.pipeline, step.brightness);
        }
    }

    fn send_strips(&mut self, step: &OutputStep) {
        let color_order = self.live_settings.read_color_order();
        let next_frame = self.rhythm.next();
        let frame_age_ms = step.frame_age_ms;
        let send_started = self.time.now();
        let mut sent = false;
        for output in &mut self.outputs {
            output.send_ms = 0.0;
            if send_started < output.due(send_started, next_frame)
                || !output.gate.should_send_now(send_started)
            {
                continue;
            }
            output.has_news = false;
            let output_started = self.time.now();
            output.sink.set_brightness(step.brightness);
            output
                .sink
                .set_color_order(output.color_order.unwrap_or(color_order));
            AMBILIGHT_FRAME_ATTEMPTS.fetch_add(1, Ordering::SeqCst);
            let strip = self.pipeline.strip_frame(output.stage);
            match output.sink.send_frame(strip) {
                Ok(()) => {
                    sent = true;
                    output.send_count += 1;
                    let count = output.send_count;
                    if count <= 3 || count.is_multiple_of(200) {
                        info!(
                            "[ambilight-worker] usb update #{count} — strip={} led_count={} frame_age_ms={frame_age_ms}",
                            output.stage,
                            strip.len()
                        );
                    }
                    output.send_ms = ms_between(output_started, self.time.now());
                }
                Err(e) => {
                    // Every one kept for telemetry; the log keeps the first few and a
                    // sample after, as for capture, so a dead strip does not flood it.
                    output.fail_count += 1;
                    self.telemetry_window
                        .record_output_error(&e, self.time.now());
                    if is_logged_failure(output.fail_count) {
                        warn!(
                            "[ambilight-worker] strip {} send failed #{}: {e}",
                            output.stage, output.fail_count
                        );
                    }
                }
            }
        }
        // One send per step, however many strips took it.
        if sent {
            self.record_sent();
        }
    }

    /// Hue: the sender streams at its own 50 ms floor and eases between
    /// the targets it finds, so the worker only keeps the newest one
    /// on hand — on every new frame and at least every half tick.
    fn push_hue(&mut self, step: &OutputStep, twin_subscribed: bool) {
        let new_frame = step.capture_ms.is_some();
        let mut due = self
            .hue_beat
            .take(step.now, HUE_TARGET_INTERVAL, HUE_TARGET_INTERVAL / 2);
        if !due && (new_frame || step.retuned) {
            self.hue_beat.restart(step.now, HUE_TARGET_INTERVAL);
            due = true;
        }
        let context = self.hue_output.as_ref().and_then(|f| f.context.as_ref());
        let (true, Some(context), Some(colors)) = (due, context, self.pipeline.hue_colors()) else {
            return;
        };
        if new_frame {
            self.hue_send_count += 1;
            let count = self.hue_send_count;
            if count <= 3 || count.is_multiple_of(200) {
                info!(
                    "[ambilight-worker] hue update #{count} — frame_age_ms={} colors: {:?}",
                    step.frame_age_ms,
                    &colors[..colors.len().min(3)]
                );
            }
        }
        // Only the twin reads this; allocating it unconditionally
        // burned a Vec per frame at up to 60 Hz.
        if twin_subscribed {
            self.twin.hue_colors.clear();
            self.twin.hue_colors.extend_from_slice(colors);
        }
        let _ = apply_hue_channels_with_context(
            context,
            colors.to_vec(),
            step.brightness,
            self.hue_motion,
        );
        // Ends at the hand-off to the stream, which sends on its own
        // 50 ms beat; the popup says so.
        if new_frame && self.outputs.is_empty() {
            self.record_sent();
        }
    }

    /// A step's frame went out: to a strip, or to Hue when there is none.
    fn record_sent(&mut self) {
        self.telemetry_window.record_send();
        self.unsent_frame = false;
        report_latency(
            &mut self.latency_meter,
            self.pacing.latency.as_ref(),
            self.time.now(),
        );
    }

    fn flush_telemetry(&mut self) {
        let _ = self
            .telemetry_window
            .flush_if_due(self.time.now(), &self.telemetry_snapshot);
    }
}

fn ms_between(from: Instant, to: Instant) -> f32 {
    to.saturating_duration_since(from).as_secs_f32() * 1000.0
}

/// What the latency telemetry reports: the slowest strip's capture and send cost, or the Hue-only
/// gate's with no strip.
fn observed_cost_ms(
    outputs: &[StripOutput],
    hue_only_gate: Option<&AmbilightWorkerQualityState>,
) -> f32 {
    outputs
        .iter()
        .map(|output| output.gate.observed_cost_ms())
        .chain(hue_only_gate.map(AmbilightWorkerQualityState::observed_cost_ms))
        .fold(0.0, f32::max)
}

/// An output just went out: the latency scene's sample ends here, if one began.
fn report_latency(meter: &mut Option<LatencyMeter>, sink: Option<&LatencySink>, now: Instant) {
    if let (Some(meter), Some(sink)) = (meter.as_mut(), sink) {
        if let Some(result) = meter.observe_sent(now) {
            sink(&result);
        }
    }
}

#[cfg(test)]
mod failure_log_tests {
    use super::is_logged_failure;

    #[test]
    fn a_repeating_failure_logs_the_first_five_then_every_fiftieth() {
        let logged: Vec<u32> = (1..=200).filter(|&n| is_logged_failure(n)).collect();
        assert_eq!(logged, vec![1, 2, 3, 4, 5, 50, 100, 150, 200]);
    }
}
