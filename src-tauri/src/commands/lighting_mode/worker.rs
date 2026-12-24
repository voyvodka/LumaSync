//! The ambilight worker thread: capture, the per-frame step, and the sends to
//! every configured output. The computation itself is `frame_pipeline`; this
//! file keeps the I/O and the timing around it: each captured frame is
//! analysed once, and the outputs are stepped on their own clock —
//! docs/architecture/capture-and-pipeline.md.
//!
//! The loop and its waits are here. `start` brings it up, `strips` opens the
//! strips' outputs, `hue_push` hands Hue its targets, `twin` feeds the preview,
//! and `source_watch` handles a source that fails.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use log::{info, warn};

use super::effects::EffectDraw;
use super::frame_pipeline::{AmbilightFramePipeline, FrameSettings};
use super::latency::{frame_level, LatencyMeter, LatencySink};
use super::live::AmbilightLiveSettings;
use super::pacing::AmbilightWorkerQualityState;
use super::{AMBILIGHT_CAPTURE_ATTEMPTS, AMBILIGHT_FRAME_ATTEMPTS};
use crate::commands::ambilight_capture::{AmbilightFrameSource, CapturedFrame, LatestFrame, Seen};
use crate::commands::hue::frame::HueMotion;
use crate::commands::runtime_quality::SendBeat;
use crate::commands::runtime_telemetry::{RuntimeTelemetryWindow, SharedRuntimeTelemetry};

mod hue_push;
mod source_watch;
mod start;
mod strips;
mod twin;

pub(super) use hue_push::HueOutputFollower;
use source_watch::{SourceWatch, FAILED_CAPTURE_INTERVAL};
pub(super) use start::start_ambilight_worker;
use strips::StripOutput;
use twin::TwinOutput;

/// No single wait is longer, so a stop is seen within this long where nothing wakes the loop.
const MAX_WAIT: Duration = Duration::from_millis(50);

/// Where the smoothing reads time. Waits and send pacing read `WorkerTime`; a
/// test swaps this one alone to make the smoothing reproducible.
pub(super) type SmoothingClock = Arc<dyn Fn() -> Instant + Send + Sync>;

/// The clock of the loop and its one way to wait, together so a test can run
/// the real loop on time of its own (`send_timing_tests.rs`).
pub(super) trait WorkerTime: Send + Sync {
    fn now(&self) -> Instant;

    /// Until `until`, or until the slot holds a frame newer than `Seen` (`true`) or was poked
    /// since (`false`).
    fn wait_until(&self, until: Instant, frames: Option<(&LatestFrame, Seen)>) -> bool;
}

struct RealTime;

impl WorkerTime for RealTime {
    fn now(&self) -> Instant {
        Instant::now()
    }

    fn wait_until(&self, until: Instant, frames: Option<(&LatestFrame, Seen)>) -> bool {
        let wait = until.saturating_duration_since(Instant::now());
        match frames {
            Some((slot, seen)) => slot.wait_beyond(seen, wait),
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

/// Which of a run of failures reaches the log: the first five, then every
/// fiftieth, so a failure that repeats every frame is seen without flooding it.
pub(super) fn is_logged_failure(count: u32) -> bool {
    count <= 5 || count.is_multiple_of(50)
}

/// Sync live-tunable settings from shared atomic state (zero-cost on hot path).
fn read_frame_settings(live_settings: &AmbilightLiveSettings) -> FrameSettings {
    FrameSettings {
        black_border_detection: live_settings.read_black_border_detection(),
        alpha_ceiling: live_settings.read_smoothing_alpha(),
        saturation: live_settings.read_saturation(),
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
    source_watch: SourceWatch,
    /// 0 is never a frame's seq, so the first frame on hand — the warm-up
    /// one, if nothing newer came — is analysed.
    seen_seq: u64,
    last_frame: Option<Arc<CapturedFrame>>,
    analyzed_with: Option<FrameSettings>,
    /// A still screen sends no new frame, so a change to what the analysis
    /// reads is applied by re-analysing the one on hand.
    reanalyze: bool,
    last_poll: Option<Instant>,
    /// When a frame the system pushed is next read. One it paces is never early for it; before
    /// Windows 11 24H2 it paces none, and a frame a refresh would each be analysed and handed on.
    capture_beat: SendBeat,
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
            // Before anything a poke stands for is read, so one that comes after ends the wait.
            let pokes = self.frame_signal.as_ref().map_or(0, |slot| slot.pokes());
            self.follow_hue_stream();
            self.watch_source(self.time.now());
            let next_step = self.next_step();
            let frame_ready = self.wait_for_frame(next_step, pokes);
            if self.cancelled() {
                break;
            }
            let capture_ms = if frame_ready { self.capture() } else { None };
            let retuned = capture_ms.is_none() && self.reanalyze_if_changed();

            let now = self.time.now();
            if capture_ms.is_none() && !retuned && now < next_step {
                continue;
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

    /// When the first strip is due, or with none the next target for Hue.
    fn output_due(&self, now: Instant) -> Instant {
        self.outputs
            .iter()
            .map(|output| output.gate.next_send_at(now))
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
    fn wait_for_frame(&self, next_step: Instant, pokes: u64) -> bool {
        let now = self.time.now();
        match &self.frame_signal {
            Some(signal) => {
                let until = next_step.min(now + MAX_WAIT);
                let seen = Seen {
                    seq: self.seen_seq,
                    pokes,
                };
                if self.time.wait_until(until, Some((signal, seen))) {
                    // The slot keeps the newest until its turn, so the last one before a still
                    // screen is never the one passed over.
                    let due = self.capture_beat.due(now);
                    if self.time.now() < due {
                        self.time.wait_until(until.min(due), None);
                    }
                    return self.time.now() >= due;
                }
                signal.failed()
                    && self.last_poll.is_none_or(|at| {
                        self.time.now().saturating_duration_since(at) >= FAILED_CAPTURE_INTERVAL
                    })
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
        let asked = self.pacing.capture_interval;
        self.capture_beat.take(capture_started, asked, asked / 2);
        if let Some(meter) = self.latency_meter.as_mut() {
            meter.observe_frame(frame_level(&frame), frame.captured_at);
        }
        self.source_watch.saw(&frame);
        self.analyze(&frame, read_frame_settings(&self.live_settings));
        // Unique frames of the screen only: this is what capture fps reports.
        if !frame.held {
            self.telemetry_window.record_capture();
            if self.unsent_frame {
                self.telemetry_window.record_slot_overwrite();
            }
        }
        self.last_frame = Some(frame);
        self.unsent_frame = true;
        Some(ms_between(capture_started, self.time.now()))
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
        let frame_age_ms = step.frame_age_ms;
        let send_started = self.time.now();
        let mut sent = false;
        for output in &mut self.outputs {
            output.send_ms = 0.0;
            if !output.gate.should_send_now(send_started) {
                continue;
            }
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
