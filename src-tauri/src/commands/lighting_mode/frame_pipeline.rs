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
    hue_sample_table, sample_screen_position_avg, BlackBorderCache, HueSampleTable,
};
use super::smoothing::{TimeSmoother, SMOOTHING_REFERENCE_INTERVAL};
use crate::commands::ambilight_capture::CapturedFrame;
use crate::commands::ambilight_scene::{LightSetState, LightTopology, SceneAnalyzer};
use crate::commands::hue::frame::{HueAreaChannel, HueRgb};
use crate::commands::led_calibration::{
    sample_frame_within_insets, LedCalibrationConfig, LedSegmentCounts, LedSequenceItem, StripShape,
};
use crate::commands::led_output::correction::light_of_codes;
use crate::commands::led_output::{ColorCorrectionConfig, EncoderPlan};

const SCENE_LOG_EVERY: u32 = 600;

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

/// What one strip samples and how its lights are chained, fixed for the worker's lifetime.
pub(super) struct StripStageConfig {
    pub led_sequence: Vec<LedSequenceItem>,
    pub strip_shape: StripShape,
    pub sample_window: f32,
    pub topology: LightTopology,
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
}

impl FrameSettings {
    /// Sync live-tunable settings from shared atomic state (zero-cost on hot path).
    pub(super) fn read(live_settings: &AmbilightLiveSettings) -> Self {
        Self {
            black_border_detection: live_settings.read_black_border_detection(),
            alpha_ceiling: live_settings.read_smoothing_alpha(),
            saturation: live_settings.read_saturation(),
        }
    }
}

/// One strip's share of the pipeline. The scene stage's frame-wide view is
/// shared, but each strip keeps its own adaptive state: a strip's spread and
/// lean are its lights', not the room's.
struct StripStage {
    led_sequence: Vec<LedSequenceItem>,
    strip_shape: StripShape,
    sample_window: f32,
    topology: LightTopology,
    scene_state: LightSetState,
    smoother: TimeSmoother,
    /// The light of `smoother`, 0 to 1 a channel, for the outputs.
    light: Vec<[f32; 3]>,
    /// The newest frame's samples, taken by `sample` while the worker still
    /// held the frame source, and turned into the target by `analyze`. Codes,
    /// 0 to 255, never rounded.
    sampled: Vec<[f32; 3]>,
}

impl StripStage {
    fn new(config: StripStageConfig) -> Self {
        Self {
            led_sequence: config.led_sequence,
            strip_shape: config.strip_shape,
            sample_window: config.sample_window,
            topology: config.topology,
            scene_state: LightSetState::default(),
            smoother: TimeSmoother::default(),
            light: Vec::new(),
            sampled: Vec::new(),
        }
    }

    fn refresh_light(&mut self) {
        self.light.clear();
        self.light.extend(
            self.smoother
                .state()
                .iter()
                .map(|&codes| light_of_codes(codes)),
        );
    }
}

pub(super) struct AmbilightFramePipeline {
    stages: Vec<StripStage>,
    scene_enabled: bool,
    scene: SceneAnalyzer,
    scene_frame_count: u32,
    border_cache: BlackBorderCache,
    hue_channels: Option<Vec<HueAreaChannel>>,
    room_geometry: Arc<RoomGeometryLive>,
    room_generation: u64,
    hue_table: HueSampleTable,
    hue_scene_state: LightSetState,
    hue_scene_scratch: Vec<[f32; 3]>,
    plan: EncoderPlan,
    /// The mode's, applied by each output on its way out, as one factor with its own.
    saturation: f32,
    /// The scene stage's α for the newest frame, per reference interval.
    frame_alpha: f32,
    last_analysis: Option<Instant>,
    last_advance: Option<Instant>,
    hue: TimeSmoother,
    hue_out: Vec<HueRgb>,
    effect: Option<EffectStage>,
    /// Hue's own smoothing rate, when it differs from the frame's (an effect).
    hue_alpha: Option<f32>,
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
            hue_channels: config.hue_channels,
            room_geometry: config.room_geometry,
            room_generation,
            hue_table,
            hue_scene_state: LightSetState::default(),
            hue_scene_scratch: Vec::new(),
            plan: EncoderPlan::new(&config.color_correction),
            saturation: 1.0,
            frame_alpha: 1.0,
            last_analysis: None,
            last_advance: None,
            hue: TimeSmoother::default(),
            hue_out: Vec::new(),
            hue_alpha: config.effect.is_some().then_some(EFFECT_HUE_ALPHA),
            effect: config.effect.map(EffectStage::new),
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
        for stage in &mut self.stages {
            sample_frame_within_insets(
                frame,
                &stage.led_sequence,
                &stage.strip_shape,
                stage.sample_window,
                insets,
                &mut stage.sampled,
            );
        }
    }

    /// The warm-up frame the worker sent before the pipeline existed, one per
    /// strip in stage order: each smoother starts from its own, at `now`.
    pub(super) fn seed_strips(&mut self, sampled: &[Vec<[f32; 3]>], now: Instant) {
        for (stage, sampled) in self.stages.iter_mut().zip(sampled) {
            stage.smoother.seed(sampled);
            stage.refresh_light();
        }
        self.last_advance = Some(now);
    }

    /// What the first strip's sink does to a light, for the twin overlay's feed.
    pub(super) fn correct(&self, light: [f32; 3]) -> [f32; 3] {
        self.plan.light(light, self.saturation)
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
        let since_previous = self
            .last_analysis
            .map_or(SMOOTHING_REFERENCE_INTERVAL, |at| {
                now.saturating_duration_since(at)
            });
        self.last_analysis = Some(now);
        // The old targets held until this moment: the smoothers get there
        // under them before the switch, so when an output step happens to run
        // never changes what the lights show.
        self.step_smoothers(now);
        // The preset is a ceiling; the scene stage decides how much of it this
        // frame gets to use, and every sink reads the same answer.
        let alpha_ceiling = settings.alpha_ceiling;
        self.frame_alpha = if self.scene_enabled {
            self.scene.observe_frame_after(
                raw_frame,
                self.border_cache.insets(),
                alpha_ceiling,
                since_previous,
            );
            for stage in &mut self.stages {
                self.scene.process(
                    &mut stage.sampled,
                    &stage.topology,
                    &[],
                    &mut stage.scene_state,
                );
            }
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
                    "[ambilight-worker] scene #{scene_frame_count} — alpha={:.3}/{alpha_ceiling:.3} change={:.3} env={:.3} ambience={:?} strip[sigma={ss:.2} med={sm:.2} spread={sp:.2} lean={sl:.2}] hue[sigma={hs:.2} med={hm:.2} spread={hp:.2} lean={hl:.2}]",
                    self.scene.alpha(),
                    self.scene.last_change(),
                    self.scene.change_envelope(),
                    self.scene.ambience_codes()
                );
            }
            self.scene.alpha()
        } else {
            alpha_ceiling
        };
        self.saturation = settings.saturation;
        for stage in &mut self.stages {
            stage.smoother.set_target(&stage.sampled);
        }
        self.retarget_hue(raw_frame);
    }

    /// Runs after the strip, so the scene stage has already observed this
    /// frame and resolved its alpha.
    fn retarget_hue(&mut self, raw_frame: &CapturedFrame) {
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
        self.hue_scene_scratch.clear();
        self.hue_scene_scratch
            .extend(
                self.hue_table
                    .sample_points
                    .iter()
                    .map(|&(sample_x, sample_y)| {
                        sample_screen_position_avg(raw_frame, sample_x, sample_y, &content)
                    }),
            );
        if self.scene_enabled {
            self.scene.process(
                &mut self.hue_scene_scratch,
                &self.hue_table.topology,
                &self.hue_table.affinity,
                &mut self.hue_scene_state,
            );
        }
        self.hue.set_target(&self.hue_scene_scratch);
    }

    /// The effect's step in place of an analysis: every light coloured where
    /// it is, nothing sampled, no scene stage (docs/architecture/
    /// capture-and-pipeline.md, "Effects").
    fn draw_effect(&mut self, now: Instant) {
        self.step_smoothers(now);
        self.frame_alpha = 1.0;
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
            stage.smoother.set_target(drawn.strip);
        }
        if self
            .hue_channels
            .as_deref()
            .is_some_and(|channels| channels.len() == drawn.hue.len() && !channels.is_empty())
        {
            self.hue.set_target(drawn.hue);
        }
    }

    fn step_smoothers(&mut self, now: Instant) {
        let dt = self
            .last_advance
            .map_or(Duration::ZERO, |at| now.saturating_duration_since(at));
        self.last_advance = Some(now);
        for stage in &mut self.stages {
            stage.smoother.advance(dt, self.frame_alpha);
        }
        self.hue
            .advance(dt, self.hue_alpha.unwrap_or(self.frame_alpha));
    }

    /// When something held back is due, on the clock frames are stamped with: the loop steps the
    /// outputs then, though nothing else is due. `None` while nothing is held back.
    pub(super) fn next_due(&self) -> Option<Instant> {
        None
    }

    /// Every light has arrived at its last target and none is on its way, so the loop need not look
    /// for another step: until a frame or a setting changes, `advance` gives what it gave last. Never
    /// under an effect, which is drawn anew each time.
    pub(super) fn at_rest(&self) -> bool {
        self.effect.is_none()
            && self.hue.at_rest()
            && self.stages.iter().all(|stage| stage.smoother.at_rest())
    }

    /// Move every smoother to `now` — by the time that passed, not by the
    /// number of calls — and refresh what `strip_light` and `hue_colors` read.
    pub(super) fn advance(&mut self, now: Instant) {
        self.step_smoothers(now);
        for stage in &mut self.stages {
            stage.refresh_light();
        }
        self.hue_out.clear();
        let (plan, saturation) = (&self.plan, self.saturation);
        self.hue_out.extend(
            self.hue
                .state()
                .iter()
                .map(|&codes| plan.light(light_of_codes(codes), saturation)),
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

    #[cfg(test)]
    pub(super) fn strip_state(&self, stage: usize) -> &[[f32; 3]] {
        self.stages[stage].smoother.state()
    }

    /// The smoothed light of a stage, for its sink (which corrects and rounds
    /// it) and the twin overlay; empty for a stage the pipeline does not have.
    pub(super) fn strip_light(&self, stage: usize) -> &[[f32; 3]] {
        self.stages.get(stage).map_or(&[], |stage| &stage.light)
    }

    /// Smoothed, corrected colour per Hue channel on the wire's 0–1 scale;
    /// `None` without channels or before the first frame reached them.
    pub(super) fn hue_colors(&self) -> Option<&[HueRgb]> {
        let channels = self.hue_channels.as_deref()?;
        (!channels.is_empty() && self.hue_out.len() == channels.len())
            .then_some(self.hue_out.as_slice())
    }
}
