//! Starting the worker: the first frame, the strips on the caller's thread,
//! then the thread itself.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use log::info;

use super::hosted;
use super::hue_push::{log_hue_output, HueOutputFollower};
use super::page::PageFeed;
use super::source_watch::SourceWatch;
use super::strips::{build_pipeline, open_strips, send_first_frame, OpenedStrips};
use super::{ms_between, WorkerLoop, WorkerPacing, WorkerParts};
use crate::commands::ambilight_capture::{
    AmbilightCaptureError, AmbilightFrameSource, CapturedFrame,
};
use crate::commands::hue::state_store::HueOutputLive;
use crate::commands::led_output::LedOutputBridge;
use crate::commands::lighting_mode::borrowed::{LampSink, PreviewEmitContext};
use crate::commands::lighting_mode::live::{AmbilightLiveSettings, RoomGeometryLive};
use crate::commands::lighting_mode::runtime::LightingWorkerRuntime;
use crate::commands::lighting_mode::schedule::OutputSchedule;
use crate::commands::lighting_mode::strip_set::StripSpec;
use crate::commands::lighting_mode::{ACTIVE_AMBILIGHT_WORKERS, AMBILIGHT_CAPTURE_ATTEMPTS};
use crate::commands::runtime_telemetry::{RuntimeTelemetryWindow, SharedRuntimeTelemetry};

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

/// macOS SCStream (and Windows WGC) deliver the first frame asynchronously.
/// Retry for up to ~1 s to give the capture session time to warm up. Then the source has its look: one
/// nobody pressed for hands out black here and goes on waiting.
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
    source.tick();
    source.capture_frame().map_err(|error| error.as_reason())
}

/// `strips` are sampled and sent in order; one with no plan is sampled for a test and sent
/// nowhere. The first is the strip the mode is for: an output of it that cannot start fails the
/// worker, as the one strip always did. Any other that cannot is left out with a warning, and
/// `left_out` says which. `hue_output` is the Hue runtime's slot, handed over only when the
/// mode's targets name Hue.
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn start_ambilight_worker(
    output_bridge: LedOutputBridge,
    strips: Vec<StripSpec>,
    live_settings: Arc<AmbilightLiveSettings>,
    mut frame_source: Box<dyn AmbilightFrameSource>,
    telemetry_snapshot: SharedRuntimeTelemetry,
    hue_output: Option<Arc<HueOutputLive>>,
    lamp_sink: Option<LampSink>,
    preview: Option<PreviewEmitContext>,
    room_geometry: Arc<RoomGeometryLive>,
    mut pacing: WorkerPacing,
) -> Result<LightingWorkerRuntime, String> {
    let initial_frame = first_frame(frame_source.as_mut())?;
    let frame_signal = frame_source.frame_signal();
    let waits_on = frame_signal.as_ref();
    live_settings.wakes(waits_on);
    room_geometry.wakes(waits_on);
    if let Some(preview) = &preview {
        preview.wakes(waits_on);
    }
    let hue_output = hue_output.map(HueOutputFollower::new);
    if let Some(hue) = &hue_output {
        hue.wakes(waits_on);
    }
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
        mut stages,
        warm_up,
        mut outputs,
        mut left_out,
    } = open_strips(
        &strips,
        &output_bridge,
        &live_settings,
        &initial_frame,
        &pacing,
        room_geometry.snapshot().1.as_ref(),
    )?;
    let hosted = hosted::beside(&mut stages, &mut pacing, waits_on);
    if !initial_frame.held {
        telemetry_window.record_capture();
    }
    let mut schedule = OutputSchedule::new(!outputs.is_empty());

    let send_started = time.now();
    let warmed = send_first_frame(
        &mut outputs,
        &mut left_out,
        &warm_up,
        &live_settings,
        send_started,
    )?;
    // The link the slowest strip that runs leaves: what the telemetry reports for the run.
    let slowest = outputs
        .iter()
        .filter_map(|output| output.pace.link())
        .min_by(|one, other| one.max_fps.total_cmp(&other.max_fps));
    if let Some(link) = slowest {
        telemetry_window.set_link_budget(link.max_fps, link.constrained, link.baud);
    }
    if warmed {
        telemetry_window.record_send();
    }
    // Hue-only: no initial USB send needed, just apply Hue from capture
    let warmup_ms = ms_between(send_started, time.now());
    schedule.note_warm_up(outputs.iter_mut().map(|output| &mut output.pace), warmup_ms);
    telemetry_window.record_latency(schedule.cost_ms(outputs.iter().map(|output| &output.pace)));
    telemetry_window.flush_if_due(time.now(), &telemetry_snapshot)?;

    // Read here, where no retune can reach the worker yet: one that comes before its thread runs is
    // then newer than what the strips were opened with.
    let correction_seen = live_settings.correction().generation();
    let cancel = Arc::new(AtomicBool::new(false));
    let cancel_flag = Arc::clone(&cancel);
    #[cfg(test)]
    crate::commands::lighting_mode::WORKERS_UNDER_THE_GUARD
        .lock()
        .unwrap()
        .push(Arc::downgrade(&cancel));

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
            strips.iter().map(|spec| spec.wire.chip).collect::<Vec<_>>(),
            has_hue,
            initial_hue.map(|c| c.channels.len()).unwrap_or(0),
            pacing.capture_interval,
            frame_signal.is_some()
        );
        if initial_hue.is_some() {
            log_hue_output(initial_hue);
        }
        let mut pipeline = build_pipeline(
            stages,
            &strips,
            &live_settings,
            &pacing,
            initial_hue.map(|ctx| ctx.channels.clone()),
            room_geometry,
        );
        warm_up.seed(&mut pipeline, seeded_at);
        WorkerLoop::new(WorkerParts {
            cancel: cancel_flag,
            frame_source: worker_source,
            frame_signal,
            source_watch: SourceWatch::new(time.now()),
            live_settings,
            correction_seen,
            pipeline,
            outputs,
            hosted,
            strips: strips.len(),
            schedule,
            hue_output,
            page: PageFeed::new(lamp_sink, preview),
            pacing,
            telemetry_snapshot,
            telemetry_window,
        })
        .run();
    });

    Ok(LightingWorkerRuntime {
        cancel,
        handle,
        frame_signal: kept_signal,
        left_out,
        telemetry: telemetry_snapshot_for_stop,
        frame_source: frame_source_arc,
    })
}
