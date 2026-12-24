//! The ambilight worker's computation with every I/O edge cut off: no capture,
//! no sink, no telemetry. Two halves, run at different rates: `analyze` once
//! per new frame (sampling, the scene stage, the smoothing targets), and
//! `advance` on every output step (time-based smoothing, then the colour
//! pipeline for Hue). Time comes in as an argument, so the checks in
//! `frame_pipeline_tests` drive the same code the worker does —
//! docs/architecture/capture-and-pipeline.md.

use std::sync::Arc;
use std::time::{Duration, Instant};

use log::info;

use super::effects::{EffectDraw, EffectStage};
use super::live::{AmbilightLiveSettings, RoomGeometryLive};
use super::sampling::{
    hue_sample_table, BlackBorderCache, FrameSampler, HueSampleTable, SampleWindow,
};
use super::smoothing::{Pace, TimeSmoother, SMOOTHING_REFERENCE_INTERVAL};
use crate::commands::ambilight_capture::CapturedFrame;
use crate::commands::ambilight_scene::{LightSetState, LightTopology, SceneAnalyzer};
use crate::commands::hue::frame::{HueAreaChannel, HueRgb};
use crate::commands::led_calibration::{
    sample_frame_within_insets, LedCalibrationConfig, LedSegmentCounts, LedSequenceItem, StripShape,
};
use crate::commands::led_output::correction::light_of_codes;
use crate::commands::led_output::correction::oklab::Oklab;
use crate::commands::led_output::{ColorCorrectionConfig, EncoderPlan};

mod delay;

use delay::DelayLine;

const SCENE_LOG_EVERY: u32 = 600;

/// Without a new frame for this long the screen stands still: twice the gap of a film's frames and more.
const STILL_AFTER: Duration = Duration::from_millis(100);

/// Hue's smoothing under an effect, per reference interval: τ ≈ 200 ms. The
/// bridge does not blend between 50 ms updates, so without it every update is
/// a visible step; the strip gets none, the patterns being continuous.
const EFFECT_HUE_ALPHA: f32 = 1.0 / 6.0;

/// Chain topology of the calibrated strip: closed only for a full perimeter.
pub(super) fn strip_topology_for(led_calibration: Option<&LedCalibrationConfig>) -> LightTopology {
    LightTopology::Chain {
        closed: led_calibration.is_some_and(|cal| {
            cal.counts.top > 0
                && cal.counts.right > 0
                && cal.counts.bottom > 0
                && cal.counts.left > 0
                && cal.bottom_missing == 0
        }),
    }
}

fn light_of_all(codes: &[[f32; 3]], out: &mut Vec<[f32; 3]>) {
    out.clear();
    out.extend(codes.iter().map(|&codes| light_of_codes(codes)));
}

/// What one strip samples and how its lights are chained, fixed for the worker's lifetime.
pub(super) struct StripStageConfig {
    pub led_sequence: Vec<LedSequenceItem>,
    pub strip_shape: StripShape,
    pub sample_window: SampleWindow,
    pub topology: LightTopology,
    /// Between two sends of its output; zero for a strip nothing is sent to.
    pub send_interval: Duration,
}

/// Everything fixed for a worker's lifetime. A change to any of it restarts
/// the worker (see the fast-path guard in `apply_mode_change`), except the
/// room geometry, which arrives live through its cell, and the colour
/// correction, which `follow_correction` replaces.
pub(super) struct FramePipelineConfig {
    /// One stage per strip, in the order the worker sends them. The frame, the
    /// scene stage's view of it and Hue are shared; each strip samples, adapts
    /// and smooths on its own.
    pub strips: Vec<StripStageConfig>,
    pub scene_enabled: bool,
    /// `None` with no Hue output at all; `Some(empty)` is an area that
    /// resolved no channels, and still builds its (empty) table.
    pub hue_channels: Option<Vec<HueAreaChannel>>,
    pub room_geometry: Arc<RoomGeometryLive>,
    pub black_border_detection: bool,
    pub color_correction: ColorCorrectionConfig,
    /// The frames are drawn to be shown as they are, a test pattern or the latency scene: what looks
    /// like letters in one is none.
    pub painted: bool,
    /// An effect drawn per light instead of a frame sampled.
    pub effect: Option<EffectDraw>,
}

/// The `AmbilightLiveSettings` values the analysis reads, sampled once per
/// frame by the worker.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct FrameSettings {
    pub black_border_detection: bool,
    pub alpha_ceiling: f32,
    pub saturation: f32,
    /// The lights show a frame this long after it was captured.
    pub output_delay: Duration,
}

impl FrameSettings {
    /// Sync live-tunable settings from shared atomic state (zero-cost on hot path).
    pub(super) fn read(live_settings: &AmbilightLiveSettings) -> Self {
        Self {
            black_border_detection: live_settings.read_black_border_detection(),
            alpha_ceiling: live_settings.read_smoothing_alpha(),
            saturation: live_settings.read_saturation(),
            output_delay: live_settings.read_output_delay(),
        }
    }
}

/// One strip's share of the pipeline. The scene stage's frame-wide view is
/// shared, but each strip keeps its own adaptive state: a strip's spread and
/// lean are its lights', not the room's.
struct StripStage {
    led_sequence: Vec<LedSequenceItem>,
    strip_shape: StripShape,
    sample_window: SampleWindow,
    topology: LightTopology,
    send_interval: Duration,
    scene_state: LightSetState,
    smoother: TimeSmoother,
    /// The newest frame's samples, taken by `sample` while the worker still
    /// held the frame source. Light, 0 to 1, never rounded.
    fresh: Vec<[f32; 3]>,
    /// Those of the frame analysed last, as they were taken.
    sampled: Vec<[f32; 3]>,
    /// What the scene stage made of them: the smoother's target.
    related: Vec<[f32; 3]>,
}

impl StripStage {
    fn new(config: StripStageConfig) -> Self {
        Self {
            led_sequence: config.led_sequence,
            strip_shape: config.strip_shape,
            sample_window: config.sample_window,
            topology: config.topology,
            send_interval: config.send_interval,
            scene_state: LightSetState::default(),
            smoother: TimeSmoother::leading(config.send_interval),
            fresh: Vec::new(),
            sampled: Vec::new(),
            related: Vec::new(),
        }
    }
}

pub(super) struct AmbilightFramePipeline {
    stages: Vec<StripStage>,
    scene_enabled: bool,
    scene: SceneAnalyzer,
    scene_frame_count: u32,
    border_cache: BlackBorderCache,
    sampler: FrameSampler,
    painted: bool,
    hue_channels: Option<Vec<HueAreaChannel>>,
    room_geometry: Arc<RoomGeometryLive>,
    room_generation: u64,
    hue_table: HueSampleTable,
    hue_scene_state: LightSetState,
    /// What each Hue channel took of the frame analysed last, and what the scene stage made of it.
    hue_sampled: Vec<[f32; 3]>,
    hue_related: Vec<[f32; 3]>,
    plan: EncoderPlan,
    /// The mode's, applied by each output on its way out, as one factor with its own.
    saturation: f32,
    delay: Duration,
    held_back: DelayLine,
    /// When the last frame was analysed, or taken up again because none came after it.
    last_analysis: Option<Instant>,
    last_seq: u64,
    /// No frame has come for `STILL_AFTER`.
    still: bool,
    pace: Pace,
    last_advance: Option<Instant>,
    hue: TimeSmoother,
    hue_out: Vec<HueRgb>,
    effect: Option<EffectStage>,
    /// What an effect draws in codes, as light.
    effect_light: Vec<[f32; 3]>,
}

impl AmbilightFramePipeline {
    pub(super) fn new(config: FramePipelineConfig) -> Self {
        let (room_generation, initial_geometry) = config.room_geometry.snapshot();
        let hue_table = config
            .hue_channels
            .as_ref()
            .map_or_else(HueSampleTable::empty, |channels| {
                hue_sample_table(channels, initial_geometry.as_ref())
            });
        Self {
            stages: config.strips.into_iter().map(StripStage::new).collect(),
            scene_enabled: config.scene_enabled,
            scene: SceneAnalyzer::new(),
            scene_frame_count: 0,
            border_cache: BlackBorderCache::new(config.black_border_detection),
            sampler: FrameSampler::default(),
            painted: config.painted,
            hue_channels: config.hue_channels,
            room_geometry: config.room_geometry,
            room_generation,
            hue_table,
            hue_scene_state: LightSetState::default(),
            hue_sampled: Vec::new(),
            hue_related: Vec::new(),
            plan: EncoderPlan::new(&config.color_correction)
                .for_drawn(config.painted || config.effect.is_some()),
            saturation: 1.0,
            delay: Duration::ZERO,
            held_back: DelayLine::default(),
            last_analysis: None,
            last_seq: 0,
            still: false,
            pace: Pace::AtOnce,
            last_advance: None,
            hue: TimeSmoother::default(),
            hue_out: Vec::new(),
            effect: config.effect.map(EffectStage::new),
            effect_light: Vec::new(),
        }
    }

    /// The Hue stream the worker follows was replaced or went away. A
    /// reconnect or restart may bring other channels, so the table is rebuilt;
    /// `None` stops Hue sampling until a stream is back.
    pub(super) fn set_hue_channels(&mut self, channels: Option<Vec<HueAreaChannel>>) {
        if let Some(channels) = channels.as_deref() {
            let (seen, geometry) = self.room_geometry.snapshot();
            self.room_generation = seen;
            self.hue_table = hue_sample_table(channels, geometry.as_ref());
        }
        self.hue_channels = channels;
        self.hue_sampled.clear();
        self.held_back.forget_hue();
        if let Some(effect) = self.effect.as_mut() {
            effect.invalidate();
        }
    }

    /// Hue and the twin are corrected as `corrected` does from the next `advance` on.
    pub(super) fn follow_correction(&mut self, corrected: &EncoderPlan) {
        self.plan.follow(corrected);
    }

    /// A room-map change moved where the Hue channels sample since the last
    /// analysis. The worker re-analyses the frame it has for it: a still
    /// screen brings no new frame to carry the change.
    pub(super) fn hue_resample_due(&self) -> bool {
        self.hue_channels
            .as_deref()
            .is_some_and(|channels| !channels.is_empty())
            && self.room_geometry.generation() != self.room_generation
    }

    /// Per-LED colours of every strip, in physical order, sampled inside the
    /// black-border insets, for the next `analyze`. The worker calls this while
    /// it still holds the frame source, so the border cache is refreshed here,
    /// once for all of them: the strips, the scene stage and Hue then crop the
    /// frame identically.
    pub(super) fn sample(&mut self, frame: &CapturedFrame) {
        if self.effect.is_some() {
            // `analyze` draws the effect; the tick frame has nothing to sample.
            return;
        }
        self.border_cache.update_if_due(frame);
        let insets = self.border_cache.insets();
        let content = insets.content_bounds(frame.width as usize, frame.height as usize);
        let lamps = self.hue_channels.as_ref().is_some_and(|c| !c.is_empty());
        let stages = &self.stages;
        self.sampler
            .read(frame, &content, self.painted, lamps, |segment| {
                stages.iter().any(|stage| {
                    stage.sample_window == SampleWindow::Edge
                        && stage.strip_shape.pitches(segment) > 0
                })
            });
        for stage in &mut self.stages {
            let (leds, shape) = (&stage.led_sequence, &stage.strip_shape);
            match stage.sample_window {
                SampleWindow::Edge => self.sampler.strip(leds, shape, &mut stage.fresh),
                SampleWindow::Box(share) => {
                    let out = &mut stage.fresh;
                    sample_frame_within_insets(frame, leds, shape, share, insets, out);
                }
            }
        }
    }

    /// The warm-up frame the worker sent before the pipeline existed, one per
    /// strip in stage order: each smoother starts from its own, at `now`.
    pub(super) fn seed_strips(&mut self, sampled: &[Vec<[f32; 3]>], now: Instant) {
        for (stage, sampled) in self.stages.iter_mut().zip(sampled) {
            stage.smoother.seed(sampled);
        }
        self.last_advance = Some(now);
    }

    /// The light the first strip's sink makes of a colour, for the twin overlay's feed.
    pub(super) fn correct(&self, colour: Oklab) -> [f32; 3] {
        self.plan.light(colour, self.saturation)
    }

    /// The mode's saturation, for the outputs.
    pub(super) fn saturation(&self) -> f32 {
        self.saturation
    }

    /// One new frame, after `sample`: the scene stage, and the new smoothing targets for every strip and Hue. Call once per `sample`;
    /// `now` is the smoothing clock.
    pub(super) fn analyze(
        &mut self,
        raw_frame: &CapturedFrame,
        settings: FrameSettings,
        now: Instant,
    ) {
        if self.effect.is_some() {
            self.draw_effect(now);
            return;
        }
        // The setting is read after capture, so a toggle reaches the strip at
        // the next `sample_strip`. Switching off clears the insets here, which
        // lets Hue and the scene stage drop the crop one frame before the strip.
        self.border_cache
            .set_enabled(settings.black_border_detection);
        if self.border_cache.take_changed() {
            self.scene.forget_previous_frame();
        }
        self.delay = if self.painted {
            Duration::ZERO
        } else {
            settings.output_delay
        };
        // The old targets held until this moment: the smoothers get there
        // under them before the switch, so when an output step happens to run
        // never changes what the lights show.
        self.move_to(now);
        let since_previous = self
            .last_analysis
            .map_or(SMOOTHING_REFERENCE_INTERVAL, |at| {
                now.saturating_duration_since(at)
            });
        self.last_analysis = Some(now);
        (self.last_seq, self.still) = (raw_frame.seq, false);
        for stage in &mut self.stages {
            std::mem::swap(&mut stage.sampled, &mut stage.fresh);
        }
        self.sample_hue(raw_frame);
        // The preset is the speed of a cut; the scene stage says how much of one this
        // frame is, every sink reads the same answer, and a light far from its target may
        // go faster than that.
        self.saturation = settings.saturation;
        if self.scene_enabled {
            let pace = Pace::of_preset(settings.alpha_ceiling);
            self.pace = pace;
            self.scene.observe_frame_after(
                raw_frame,
                self.border_cache.insets(),
                pace,
                since_previous,
            );
            self.relate();
            self.scene_frame_count += 1;
            if self.scene_frame_count <= 2 || self.scene_frame_count.is_multiple_of(SCENE_LOG_EVERY)
            {
                let scene_frame_count = self.scene_frame_count;
                let (ss, sm, sp, sl) = self.stages.first().map_or_else(
                    || LightSetState::default().debug_tuple(),
                    |stage| stage.scene_state.debug_tuple(),
                );
                let (hs, hm, hp, hl) = self.hue_scene_state.debug_tuple();
                info!(
                    "[ambilight-worker] scene #{scene_frame_count} — hurry={:.3} change={:.3} env={:.3} ambience={:?} strip[sigma={ss:.2} med={sm:.2} spread={sp:.2} lean={sl:.2}] hue[sigma={hs:.2} med={hm:.2} spread={hp:.2} lean={hl:.2}]",
                    self.scene.hurry(),
                    self.scene.last_change(),
                    self.scene.change_envelope(),
                    self.scene.ambience_codes()
                );
            }
        } else {
            self.pace = Pace::steady(settings.alpha_ceiling);
            self.relate();
        }
        self.aim(raw_frame.captured_at, since_previous);
        // A frame that is late already, or shown and analysed again, waits for nothing.
        self.show_due(now);
    }

    /// Every light's target from what was sampled of the last frame, and what the scene stage makes
    /// of it now.
    fn relate(&mut self) {
        for stage in &mut self.stages {
            stage.related.clone_from(&stage.sampled);
            if self.scene_enabled {
                let (lights, state) = (&mut stage.related, &mut stage.scene_state);
                self.scene.process(lights, &stage.topology, &[], state);
            }
        }
        self.hue_related.clone_from(&self.hue_sampled);
        if self.scene_enabled {
            self.scene.process(
                &mut self.hue_related,
                &self.hue_table.topology,
                &self.hue_table.affinity,
                &mut self.hue_scene_state,
            );
        }
    }

    /// Sends the smoothers to what `relate` found, or holds it back for a screen that shows a frame of
    /// `captured_at` later.
    fn aim(&mut self, captured_at: Instant, since: Duration) {
        let pace = self.pace;
        let hurry = if self.scene_enabled {
            self.scene.hurry()
        } else {
            0.0
        };
        if self.delay.is_zero() {
            for stage in &mut self.stages {
                let pace = pace.for_sends_every(stage.send_interval);
                stage.smoother.aim(&stage.related, pace, hurry, since);
            }
            if !self.hue_related.is_empty() {
                self.hue.aim(&self.hue_related, pace, hurry, since);
            }
            return;
        }
        let (stages, hue) = (&self.stages, &self.hue_related);
        let frame = (self.last_seq, captured_at);
        self.held_back.put(frame, (pace, hurry, since), |aim| {
            aim.strips.resize_with(stages.len(), Vec::new);
            for (kept, stage) in aim.strips.iter_mut().zip(stages) {
                kept.clone_from(&stage.related);
            }
            aim.hue.clone_from(hue);
        });
    }

    /// When the last frame is to be looked at again because no other came: a screen that stands still
    /// sends none, and the scene stage's memory of what was there before is still in the lights. On a
    /// beat of its own, so that it is no matter when the outputs are stepped. `None` once it is gone.
    fn next_still_look(&self) -> Option<Instant> {
        let looked = self
            .last_analysis
            .filter(|_| self.effect.is_none() && !self.scene.ambience_arrived())?;
        let wait = if self.still {
            SMOOTHING_REFERENCE_INTERVAL
        } else {
            STILL_AFTER
        };
        Some(looked + wait)
    }

    fn look_again(&mut self, at: Instant) {
        let since = self
            .last_analysis
            .map_or(STILL_AFTER, |last| at.saturating_duration_since(last));
        (self.last_analysis, self.still) = (Some(at), true);
        self.scene.observe_still(self.pace, since);
        self.relate();
        // No time passes for a light's own hurry, which would let it go and slow the light down.
        self.aim(at, Duration::ZERO);
    }

    /// What every Hue channel gets of the frame, into `hue_sampled`; nothing without any.
    fn sample_hue(&mut self, raw_frame: &CapturedFrame) {
        self.hue_sampled.clear();
        let Some(channels) = self
            .hue_channels
            .as_deref()
            .filter(|channels| !channels.is_empty())
        else {
            return;
        };
        if self.room_geometry.generation() != self.room_generation {
            let (seen, geometry) = self.room_geometry.snapshot();
            self.room_generation = seen;
            self.hue_table = hue_sample_table(channels, geometry.as_ref());
        }
        let content = self
            .border_cache
            .insets()
            .content_bounds(raw_frame.width as usize, raw_frame.height as usize);
        for &(x, y) in &self.hue_table.sample_points {
            let light = self.sampler.lamp(raw_frame, x, y, &content);
            self.hue_sampled.push(light);
        }
    }

    /// The effect's step in place of an analysis: every light coloured where
    /// it is, nothing sampled, no scene stage (docs/architecture/
    /// capture-and-pipeline.md, "Effects").
    fn draw_effect(&mut self, now: Instant) {
        self.step_smoothers(now);
        let (generation, geometry) = self.room_geometry.snapshot();
        let effect = self.effect.as_mut().expect("checked by the caller");
        if generation != self.room_generation {
            self.room_generation = generation;
            effect.invalidate();
        }
        // The first strip only, until the effect engine draws per strip.
        let no_strip;
        let (sequence, shape) = match self.stages.first() {
            Some(stage) => (&stage.led_sequence[..], &stage.strip_shape),
            None => {
                no_strip = StripShape {
                    counts: LedSegmentCounts {
                        top: 0,
                        right: 0,
                        bottom: 0,
                        left: 0,
                    },
                    bottom_missing: 0,
                };
                (&[][..], &no_strip)
            }
        };
        let drawn = effect.draw(
            now,
            sequence,
            shape,
            self.hue_channels.as_deref(),
            geometry.as_ref(),
        );
        if let Some(stage) = self.stages.first_mut() {
            light_of_all(drawn.strip, &mut self.effect_light);
            let smoother = &mut stage.smoother;
            smoother.aim(&self.effect_light, Pace::AtOnce, 0.0, Duration::ZERO);
        }
        if self
            .hue_channels
            .as_deref()
            .is_some_and(|channels| channels.len() == drawn.hue.len() && !channels.is_empty())
        {
            light_of_all(drawn.hue, &mut self.effect_light);
            let pace = Pace::steady(EFFECT_HUE_ALPHA);
            self.hue.aim(&self.effect_light, pace, 0.0, Duration::ZERO);
        }
    }

    fn step_smoothers(&mut self, now: Instant) {
        let dt = self
            .last_advance
            .map_or(Duration::ZERO, |at| now.saturating_duration_since(at));
        self.last_advance = Some(now);
        for stage in &mut self.stages {
            stage.smoother.advance(dt);
        }
        self.hue.advance(dt);
    }

    /// Moves the lights to `now`, by way of every look at a still picture that was due before it.
    fn move_to(&mut self, now: Instant) {
        while let Some(at) = self.next_still_look().filter(|&at| at <= now) {
            self.show_due(at);
            self.look_again(at);
        }
        self.show_due(now);
    }

    /// Moves the lights to `now`, by way of every frame that was due before it: each takes over at its
    /// own moment, whenever the step that finds it runs.
    fn show_due(&mut self, now: Instant) {
        while let Some((due, aim)) = self.held_back.take_due(self.delay, now) {
            let at = self.last_advance.map_or(due, |last| due.max(last));
            self.step_smoothers(at);
            for (stage, lights) in self.stages.iter_mut().zip(&aim.strips) {
                let pace = aim.pace.for_sends_every(stage.send_interval);
                stage.smoother.aim(lights, pace, aim.hurry, aim.since);
            }
            if !aim.hue.is_empty() {
                self.hue.aim(&aim.hue, aim.pace, aim.hurry, aim.since);
            }
            self.held_back.through(aim);
        }
        self.step_smoothers(now);
    }

    /// When something held back is due, on the clock frames are stamped with: the loop steps the
    /// outputs then, though nothing else is due. `None` while nothing is held back.
    pub(super) fn next_due(&self) -> Option<Instant> {
        self.held_back.next_due(self.delay)
    }

    /// Every light has arrived at its last target and none is on its way, so the loop need not look
    /// for another step: until a frame or a setting changes, `advance` gives what it gave last. Never
    /// under an effect, which is drawn anew each time.
    pub(super) fn at_rest(&self) -> bool {
        self.effect.is_none()
            && self.held_back.is_empty()
            && self.next_still_look().is_none()
            && self.hue.at_rest()
            && self.stages.iter().all(|stage| stage.smoother.at_rest())
    }

    /// Move every smoother to `now` — by the time that passed, not by the
    /// number of calls — and refresh what `hue_colors` reads.
    pub(super) fn advance(&mut self, now: Instant) {
        self.move_to(now);
        self.hue_out.clear();
        let (plan, saturation) = (&self.plan, self.saturation);
        self.hue_out.extend(
            self.hue
                .state()
                .iter()
                .map(|&colour| plan.light(colour, saturation)),
        );
        self.hold_hue_floor();
    }

    /// An effect on a few bulbs is never all dark on the wire: after smoothing and correction —
    /// what the bridge will actually get — every lamp is raised by one factor until the brightest
    /// shows the floor. docs/architecture/capture-and-pipeline.md ("A few lamps are never all dark")
    fn hold_hue_floor(&mut self) {
        let Some(floor) = self.effect.as_ref().and_then(EffectStage::hue_wire_floor) else {
            return;
        };
        let level = self.hue_out.iter().flatten().fold(0.0f32, |a, &c| a.max(c));
        if level <= 1e-6 || level >= floor {
            return;
        }
        let gain = floor / level;
        for rgb in self.hue_out.iter_mut() {
            rgb.clone_from(&rgb.map(|c| (c * gain).min(1.0)));
        }
    }

    /// Where a stage's lights are, which its output is ahead of.
    #[cfg(test)]
    pub(super) fn state_of(&self, stage: usize) -> &[Oklab] {
        self.stages[stage].smoother.state()
    }

    /// The smoothed colours of a stage, for its sink (which corrects and rounds
    /// them) and the twin overlay, as they will be when the strip is served next;
    /// empty for a stage the pipeline does not have.
    pub(super) fn strip(&self, stage: usize) -> &[Oklab] {
        self.stages
            .get(stage)
            .map_or(&[], |stage| stage.smoother.shown())
    }

    /// Smoothed, corrected colour per Hue channel on the wire's 0–1 scale;
    /// `None` without channels or before the first frame reached them.
    pub(super) fn hue_colors(&self) -> Option<&[HueRgb]> {
        let channels = self.hue_channels.as_deref()?;
        (!channels.is_empty() && self.hue_out.len() == channels.len())
            .then_some(self.hue_out.as_slice())
    }
}
