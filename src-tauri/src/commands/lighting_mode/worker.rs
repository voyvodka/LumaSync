//! The ambilight worker thread: capture, the per-frame step, and the sends to
//! every configured output. The computation itself is `frame_pipeline`; this
//! file keeps the I/O and the timing around it: each captured frame is
//! analysed once, and the outputs are stepped on their own clock —
//! docs/architecture/capture-and-pipeline.md.
//!
//! The loop and its waits are here. `start` brings it up, `strips` opens the
//! strips' outputs, `hue_push` hands Hue its targets, `page` feeds the app's own pages
//! and the 3D room, and `source_watch` handles a source that fails.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use log::{info, warn};

use super::effects::EffectDraw;
use super::frame_pipeline::{AmbilightFramePipeline, FrameSettings};
use super::latency::{frame_level, LatencyMeter, LatencyResult, LatencySink};
use super::live::AmbilightLiveSettings;
use super::pacing::StripPace;
use super::schedule::{OutputSchedule, Turn};
use super::AMBILIGHT_CAPTURE_ATTEMPTS;
use crate::commands::ambilight_capture::{
    AmbilightFrameSource, CapturedFrame, LatestFrame, Seen, SourceState,
};
use crate::commands::hue::frame::HueMotion;
use crate::commands::led_output::EncoderPlan;
use crate::commands::room_feed::Cut;
use crate::commands::runtime_quality::SendBeat;
use crate::commands::runtime_telemetry::{RuntimeTelemetryWindow, SharedRuntimeTelemetry};
use crate::commands::test_pattern::{TestPatternKind, TestPatternLiveSlot};
use crate::commands::thread_priority;

mod hosted;
mod hue_push;
mod page;
mod source_watch;
mod start;
mod strips;

use hosted::HostedOutput;
// Nothing hands the worker one yet; the attribute goes with the first light that does.
#[cfg_attr(not(test), allow(unused_imports))]
pub(crate) use hosted::{Area, HostedSpec, PlaceSide};
pub(super) use hue_push::HueOutputFollower;
use page::PageFeed;
use source_watch::{SourceWatch, FAILED_CAPTURE_INTERVAL};
pub(super) use start::start_ambilight_worker;
pub(super) use strips::LeftOut;
use strips::StripOutput;

/// No single wait is longer, so a stop is seen within this long where nothing wakes the loop.
const MAX_WAIT: Duration = Duration::from_millis(50);

/// The longest wait while nothing moves. What changes then pokes; a change that forgot to is still
/// seen after this long.
const MAX_WAIT_AT_REST: Duration = Duration::from_millis(500);

/// Where the smoothing reads time. Waits and send pacing read `WorkerTime`; a
/// test swaps this one alone to make the smoothing reproducible.
pub(super) type SmoothingClock = Arc<dyn Fn() -> Instant + Send + Sync>;

/// The clock of the loop and its one way to wait, together so a test can run
/// the real loop on time of its own (`send_timing_tests.rs`).
pub(super) trait WorkerTime: Send + Sync {
    fn now(&self) -> Instant;

    /// `slot`'s pokes so far, for the turn of the loop that starts here.
    fn listen(&self, slot: &LatestFrame) -> u64 {
        slot.pokes()
    }

    /// Until `until`, or until the slot holds a frame that is news to `Seen` (`true`) or was poked
    /// since (`false`).
    fn wait_until(&self, until: Instant, frames: Option<(&LatestFrame, Seen)>) -> bool;

    /// A script's word on whether the lights have arrived, in place of the pipeline's.
    #[cfg(test)]
    fn lights_have_arrived(&self) -> Option<bool> {
        None
    }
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
    /// The test pattern that is drawn, as it is now.
    pub pattern: Option<TestPatternLiveSlot>,
    /// Lights with a thread of their own that are given their colours beside the strips.
    pub hosted: Vec<HostedSpec>,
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
            pattern: None,
            hosted: Vec::new(),
        }
    }

    /// Each place on the wire is lit alone, to be asked about.
    fn probes_a_channel(&self) -> bool {
        self.pattern.as_ref().is_some_and(|pattern| {
            let pattern = pattern
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            matches!(pattern.kind, TestPatternKind::ChannelProbe { .. })
        })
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

/// What the outputs are given on one output step.
struct OutputStep {
    now: Instant,
    turn: Turn,
    /// The capture and analysis cost of the frame this step brings, or `None` between frames.
    capture_ms: Option<f32>,
    /// The frame on hand was analysed again for changed settings.
    retuned: bool,
    brightness: f32,
    frame_age_ms: u128,
}

/// What the start hands the loop.
struct WorkerParts {
    cancel: Arc<AtomicBool>,
    frame_source: Arc<Mutex<Box<dyn AmbilightFrameSource>>>,
    frame_signal: Option<Arc<LatestFrame>>,
    source_watch: SourceWatch,
    live_settings: Arc<AmbilightLiveSettings>,
    /// The generation of the correction the outputs were opened with.
    correction_seen: u64,
    pipeline: AmbilightFramePipeline,
    outputs: Vec<StripOutput>,
    hosted: Vec<HostedOutput>,
    /// The pipeline's stages that are strips; those of `hosted` come behind them.
    strips: usize,
    schedule: OutputSchedule,
    hue_output: Option<HueOutputFollower>,
    page: PageFeed,
    pacing: WorkerPacing,
    telemetry_snapshot: SharedRuntimeTelemetry,
    telemetry_window: RuntimeTelemetryWindow,
}

/// The worker thread's state, and one method per step of its loop.
struct WorkerLoop {
    cancel: Arc<AtomicBool>,
    frame_source: Arc<Mutex<Box<dyn AmbilightFrameSource>>>,
    frame_signal: Option<Arc<LatestFrame>>,
    live_settings: Arc<AmbilightLiveSettings>,
    correction_seen: u64,
    pacing: WorkerPacing,
    time: Arc<dyn WorkerTime>,
    pipeline: AmbilightFramePipeline,
    outputs: Vec<StripOutput>,
    hosted: Vec<HostedOutput>,
    strips: usize,
    schedule: OutputSchedule,
    hue_output: Option<HueOutputFollower>,
    hue_motion: HueMotion,
    hue_send_count: u32,
    page: PageFeed,
    /// Which lights a frame for the 3D room is of.
    room_cut: Cut,
    latency_meter: Option<LatencyMeter>,
    /// The output, by its place in `outputs`, whose link still carries the flip being measured.
    flip_on: Option<usize>,
    source_watch: SourceWatch,
    /// 0 is never a frame's seq, so the first frame on hand — the warm-up
    /// one, if nothing newer came — is analysed.
    seen_seq: u64,
    /// The slot's changes that the outputs have been stirred for.
    heard_changes: u64,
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
    fn new(parts: WorkerParts) -> Self {
        let WorkerParts {
            cancel,
            frame_source,
            frame_signal,
            source_watch,
            live_settings,
            correction_seen,
            pipeline,
            outputs,
            hosted,
            strips,
            schedule,
            hue_output,
            page,
            pacing,
            telemetry_snapshot,
            telemetry_window,
        } = parts;
        let measuring = pacing.latency.is_some();
        let room_cut = Cut {
            strips: outputs
                .iter()
                .map(|output| (output.plan.clone(), output.leds))
                .collect(),
            hue: hue_output.as_ref().map(HueOutputFollower::seen),
        };
        Self {
            cancel,
            frame_source,
            frame_signal,
            live_settings,
            correction_seen,
            time: Arc::clone(&pacing.time),
            pipeline,
            outputs,
            hosted,
            strips,
            schedule,
            hue_output,
            // A test pattern is painted exactly and must reach the lamps that way.
            hue_motion: if pacing.synthetic || measuring {
                HueMotion::Snap
            } else {
                HueMotion::Ease
            },
            hue_send_count: 0,
            page,
            room_cut,
            latency_meter: measuring.then(LatencyMeter::default),
            flip_on: None,
            source_watch,
            seen_seq: 0,
            heard_changes: 0,
            last_frame: None,
            analyzed_with: None,
            reanalyze: false,
            last_poll: None,
            capture_beat: SendBeat::default(),
            unsent_frame: false,
            pacing,
            telemetry_snapshot,
            telemetry_window,
        }
    }

    fn run(mut self) {
        thread_priority::raise();
        loop {
            // Before anything a poke stands for is read, the stop included, so one that comes after
            // ends the wait.
            let pokes = self
                .frame_signal
                .as_ref()
                .map_or(0, |slot| self.time.listen(slot));
            if self.cancelled() {
                break;
            }
            let changes = self.frame_signal.as_ref().map_or(0, |slot| slot.changes());
            if changes != self.heard_changes {
                self.heard_changes = changes;
                self.stir();
            }
            self.follow_hue_stream();
            self.follow_hosted();
            self.watch_source(self.time.now());
            let next_step = self.next_step();
            let room_due = self.room_due();
            let wakes = room_due.map_or(next_step, |due| due.min(next_step));
            let frame_ready = self.wait_for_frame(wakes, pokes);
            if self.cancelled() {
                break;
            }
            let capture_ms = if frame_ready { self.capture() } else { None };
            let retuned = capture_ms.is_none() && self.reanalyze_if_changed();
            let has_new_light = self.read_for_new_hosted(capture_ms.is_some() || retuned);

            let now = self.time.now();
            if capture_ms.is_none() && !retuned && !has_new_light && now < next_step {
                if room_due.is_some_and(|due| now >= due) {
                    self.serve_room(now, Turn::AT_REST);
                }
                continue;
            }
            self.step_outputs(now, capture_ms, retuned);
        }

        // Stop every strip's sink cleanly before the worker thread exits.
        for output in &mut self.outputs {
            output.stop();
        }
    }

    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    /// Something that is sent has changed, whatever the lights do.
    fn stir(&mut self) {
        self.schedule
            .stir(self.outputs.iter_mut().map(|output| &mut output.pace));
        self.stir_hosted();
    }

    /// Nothing moves until a new frame or a poke. A source that draws is never at rest: its next
    /// frame is another one. A light with a thread of its own that still glides is not asked: it is
    /// served on its own beat, and no strip is sent its last colours more often for it.
    fn at_rest(&self) -> bool {
        #[cfg(test)]
        if let Some(arrived) = self.time.lights_have_arrived() {
            return arrived;
        }
        let hosted = self.strips..self.strips + self.hosted.len();
        !self.pacing.synthetic && self.pipeline.rests_but(hosted)
    }

    fn paces(&self) -> impl Iterator<Item = &StripPace> {
        self.outputs.iter().map(|output| &output.pace)
    }

    /// When the first of the outputs is due that have no thread of their own.
    fn next_output(&self, now: Instant) -> Instant {
        let hue_streams = self
            .hue_output
            .as_ref()
            .is_some_and(|hue| hue.context.is_some());
        self.schedule
            .next(self.paces(), hue_streams, self.page.subscribed(), now)
    }

    /// When whatever is due first is due.
    fn next_step(&self) -> Instant {
        let now = self.time.now();
        let next = self.next_output(now);
        let next = self.hosted_due(now).map_or(next, |due| next.min(due));
        self.pipeline.next_due().map_or(next, |due| next.min(due))
    }

    /// When a frame the app draws is due. One light with a thread of its own beside a strip or Hue is
    /// given what was drawn for those.
    fn frame_due(&self, now: Instant) -> Instant {
        let is_alone = self.outputs.is_empty() && self.hue_output.is_none();
        self.hosted_due(now)
            .filter(|_| is_alone)
            .unwrap_or_else(|| self.schedule.frame_due(self.paces(), now))
    }

    /// Sleeps until there is a frame to capture or the next output step is due. `true` when the
    /// source is to be read.
    fn wait_for_frame(&self, next_step: Instant, pokes: u64) -> bool {
        let now = self.time.now();
        match &self.frame_signal {
            Some(signal) => {
                let longest = if self.at_rest() {
                    MAX_WAIT_AT_REST
                } else {
                    MAX_WAIT
                };
                let until = next_step.min(now + longest);
                let seen = Seen {
                    seq: Some(self.seen_seq),
                    pokes,
                };
                if self.time.wait_until(until, Some((signal, seen))) {
                    // The slot keeps the newest until its turn, so the last one before a still
                    // screen is never the one passed over.
                    let due = self.capture_beat.due(now);
                    if self.time.now() < due {
                        let seen = Seen { seq: None, pokes };
                        self.time.wait_until(until.min(due), Some((signal, seen)));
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
                        self.frame_due(now)
                    } else if self.source_watch.rests() {
                        at + FAILED_CAPTURE_INTERVAL.max(self.pacing.capture_interval)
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
                let read = src.capture_frame();
                self.source_watch
                    .read(if read.as_ref().is_ok_and(|frame| !frame.held) {
                        SourceState::Live
                    } else {
                        src.state()
                    });
                read.map_err(|e| e.as_reason()).map(|frame| {
                    let held = frame.held;
                    // A frame already analysed is not sampled again.
                    let new = (frame.seq != self.seen_seq).then(|| {
                        self.pipeline.sample(&frame);
                        frame
                    });
                    (new, held)
                })
            }
            Err(_) => Err("AMBILIGHT_CAPTURE_FRAME_LOCK_FAILED".to_string()),
        };
        let frame = match captured {
            Ok((new, held)) => {
                if held {
                    self.report_failure_behind_held_frame();
                }
                new?
            }
            Err(reason) => {
                self.report_capture_failure(&reason);
                return None;
            }
        };
        self.seen_seq = frame.seq;
        let asked = self.pacing.capture_interval;
        self.capture_beat.take(capture_started, asked, asked / 2);
        if let Some(meter) = self.latency_meter.as_mut() {
            let held_back = self.live_settings.read_output_delay();
            meter.observe_frame(frame_level(&frame), frame.captured_at, held_back);
        }
        self.source_watch.saw(&frame);
        self.analyze(&frame, FrameSettings::read(&self.live_settings));
        // Unique frames of the screen only: this is what capture fps reports.
        if !frame.held {
            self.telemetry_window.record_capture();
            if self.unsent_frame {
                self.telemetry_window.record_slot_overwrite();
            }
        }
        self.last_frame = Some(frame);
        self.unsent_frame = true;
        // A frame the app draws is drawn for the strip that is due.
        if !self.pacing.synthetic {
            for output in &mut self.outputs {
                output.pace.note_new_picture();
            }
            self.note_new_picture_for_hosted();
        }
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
        let settings = FrameSettings::read(&self.live_settings);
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
        self.follow_correction();
        self.pipeline.advance((self.pacing.clock)());
        let rests = self.at_rest();
        let moves = capture_ms.is_some() || retuned || !rests;
        if moves {
            self.stir();
        }
        let turn = if moves || self.hosted.is_empty() || now >= self.next_output(now) {
            self.schedule.begin(now, rests)
        } else {
            self.schedule.passes()
        };
        let step = OutputStep {
            now,
            turn,
            capture_ms,
            retuned,
            brightness: self.live_settings.read_brightness(),
            frame_age_ms: self.last_frame.as_ref().map_or(0, |frame| {
                now.saturating_duration_since(frame.captured_at).as_millis()
            }),
        };
        self.send_strips(&step);
        let lamps_watched = self.page.subscribed();
        self.push_hue(&step, lamps_watched);
        self.give_hosted(&step);
        if let Some(capture_ms) = capture_ms {
            self.schedule.note_frame(
                self.outputs.iter_mut().map(|output| &mut output.pace),
                capture_ms,
            );
            let cost_ms = self.schedule.cost_ms(self.paces());
            self.telemetry_window.record_latency(cost_ms);
        }
        self.flush_telemetry();
        // With nobody looking this is skipped whole.
        if lamps_watched && self.schedule.take_lamp_turn(self.time.now(), step.turn) {
            self.feed_lamps(&step);
        }
        self.serve_room(step.now, step.turn);
    }

    /// Takes over a correction that moved, for every strip, Hue and the pages between the same two
    /// steps, so no light shows it before another. Its tables are built once for all of them.
    fn follow_correction(&mut self) {
        let live = self.live_settings.correction();
        if live.generation() == self.correction_seen {
            return;
        }
        let (seen, correction) = live.snapshot();
        self.correction_seen = seen;
        let corrected = EncoderPlan::new(&correction);
        self.pipeline.follow_correction(&corrected);
        for output in &mut self.outputs {
            output.follow_correction(&corrected);
        }
    }

    fn send_strips(&mut self, step: &OutputStep) {
        let frame_age_ms = step.frame_age_ms;
        let send_started = self.time.now();
        let mut sent = false;
        // Of the outputs that took this step, the one done last, if it says when.
        let mut done_last = None;
        for (index, output) in self.outputs.iter_mut().enumerate() {
            output.pace.send_ms = 0.0;
            if !output.pace.serve(send_started, step.turn) {
                continue;
            }
            // By now its writer has started the packet with the flip, and says when that began
            // instead of when it should have.
            if self.flip_on.take_if(|on| *on == index).is_some() {
                let out_at = output.last_byte_at().unwrap_or(send_started);
                let meter = self.latency_meter.as_mut();
                report_latency(
                    meter.and_then(|meter| meter.observe_last_byte(out_at)),
                    self.pacing.latency.as_ref(),
                );
            }
            let output_started = self.time.now();
            match output.send(&self.pipeline, &self.live_settings, step.brightness) {
                Ok(()) => {
                    sent = true;
                    if self.latency_meter.is_some() {
                        let last_byte_at = output.last_byte_at().map(|at| (at, index));
                        done_last = done_last.max(last_byte_at);
                    }
                    output.pace.sent += 1;
                    let count = output.pace.sent;
                    if count <= 3 || count.is_multiple_of(200) {
                        info!(
                            "[ambilight-worker] usb update #{count} — strip={} led_count={} frame_age_ms={frame_age_ms}",
                            output.stage,
                            output.leds
                        );
                    }
                    output.pace.send_ms = ms_between(output_started, self.time.now());
                }
                Err(e) => {
                    // Every one kept for telemetry; the log keeps the first few and a
                    // sample after, as for capture, so a dead strip does not flood it.
                    output.pace.failed += 1;
                    self.telemetry_window
                        .record_failed_send(&output.plan, &e, self.time.now());
                    if is_logged_failure(output.pace.failed) {
                        warn!(
                            "[ambilight-worker] strip {} send failed #{}: {e}",
                            output.stage, output.pace.failed
                        );
                    }
                }
            }
        }
        // One send per step, however many strips took it.
        if sent {
            self.record_sent(done_last.map(|(_, index)| index));
        }
    }

    /// A step's frame went out: to a strip, or to Hue when there is none. `carried_by` is the output
    /// whose link is not done with it.
    fn record_sent(&mut self, carried_by: Option<usize>) {
        self.telemetry_window.record_send();
        self.unsent_frame = false;
        let now = self.time.now();
        let Some(meter) = self.latency_meter.as_mut() else {
            return;
        };
        if carried_by.is_some() {
            if meter.observe_queued(now) {
                self.flip_on = carried_by;
            }
        } else {
            let result = meter.observe_sent(now);
            report_latency(result, self.pacing.latency.as_ref());
        }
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

fn report_latency(result: Option<LatencyResult>, sink: Option<&LatencySink>) {
    if let (Some(result), Some(sink)) = (result, sink) {
        sink(&result);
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
