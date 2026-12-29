//! The ambilight worker's computation with every I/O edge cut off: no capture,
//! no sink, no telemetry. Two halves, run at different rates: `analyze` once
//! per new frame (sampling, the scene stage, the smoothing targets), and
//! `advance` on every output step (time-based smoothing, then the colour
//! pipeline for Hue). Time comes in as an argument, so the checks in
//! `frame_pipeline_tests` drive the same code the worker does —
//! docs/architecture/capture-and-pipeline.md.

use std::ops::Range;
use std::sync::Arc;
use std::time::{Duration, Instant};

use log::info;

use super::borrowed::Content;
use super::effects::{EffectDraw, EffectStage, Places};
use super::live::{AmbilightLiveSettings, RoomGeometryLive};
use super::sampling::{hue_sample_table, BlackBorderCache, FrameSampler, HueSampleTable};
use super::smoothing::{Pace, SMOOTHING_REFERENCE_INTERVAL};
use crate::commands::ambilight_capture::{BlackBorderInsets, CapturedFrame};
use crate::commands::ambilight_scene::{LightSetState, LightTopology, SceneAnalyzer};
use crate::commands::hue::frame::{HueAreaChannel, HueRgb};
use crate::commands::led_laps::Lap;
use crate::commands::led_output::correction::light_of_codes;
use crate::commands::led_output::correction::oklab::Oklab;
use crate::commands::led_output::{ColorCorrectionConfig, EncoderPlan};
use crate::models::room_map::RoomSampling;

mod delay;
mod stage;

use delay::DelayLine;
use stage::{aim, Stage};
pub(super) use stage::{Reads, StageConfig};

const SCENE_LOG_EVERY: u32 = 600;

/// Without a new frame for this long the screen stands still: twice the gap of a film's frames and more.
const STILL_AFTER: Duration = Duration::from_millis(100);

/// Hue's smoothing under an effect, per reference interval: τ ≈ 200 ms. The
/// bridge does not blend between 50 ms updates, so without it every update is
/// a visible step; the strip gets none, the patterns being continuous.
const EFFECT_HUE_ALPHA: f32 = 1.0 / 6.0;

/// Chain topology of a strip: closed only for one whole time round. With a second the last LED is somewhere on it,
/// while the first one of that lies beside the end of the first.
pub(super) fn strip_topology_for(laps: &[Lap]) -> LightTopology {
    LightTopology::Chain {
        closed: matches!(laps, [lap] if lap.shape.is_closed()),
    }
}

fn light_of_all(codes: &[[f32; 3]], out: &mut Vec<[f32; 3]>) {
    out.clear();
    out.extend(codes.iter().map(|&codes| light_of_codes(codes)));
}

/// Everything fixed for a worker's lifetime. A change to any of it restarts
/// the worker (see the fast-path guard in `apply_mode_change`), except the
/// room geometry, which arrives live through its cell, and the colour
/// correction, which `follow_correction` replaces.
pub(super) struct FramePipelineConfig {
    /// One stage per light but Hue, in the order the worker sends them. The frame and the
    /// scene stage's view of it are shared; each light samples, adapts and smooths on its own.
    pub stages: Vec<StageConfig>,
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

pub(super) struct AmbilightFramePipeline {
    /// Those the worker asked for, and Hue's behind them, which is there without a stream too: it has
    /// no points then.
    stages: Vec<Stage>,
    hue: usize,
    scene_enabled: bool,
    scene: SceneAnalyzer,
    scene_frame_count: u32,
    border_cache: BlackBorderCache,
    sampler: FrameSampler,
    painted: bool,
    hue_channels: Option<Vec<HueAreaChannel>>,
    room_geometry: Arc<RoomGeometryLive>,
    room_generation: u64,
    /// What an effect is laid out by, and the generation it is of.
    drawn_room: (u64, Option<RoomSampling>),
    /// The one the strips were placed by, which is done before the frame is read.
    strips_generation: u64,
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
            .map_or_else(HueSampleTable::default, |channels| {
                hue_sample_table(channels, initial_geometry.as_ref())
            });
        let hue = config.stages.len();
        let stages = config.stages.into_iter().chain([hue_table.into()]);
        let mut stages: Vec<Stage> = stages.map(Stage::new).collect();
        for stage in &mut stages {
            stage.place_in(initial_geometry.as_ref());
        }
        Self {
            stages,
            hue,
            scene_enabled: config.scene_enabled,
            scene: SceneAnalyzer::new(),
            scene_frame_count: 0,
            border_cache: BlackBorderCache::new(config.black_border_detection),
            sampler: FrameSampler::default(),
            painted: config.painted,
            hue_channels: config.hue_channels,
            room_geometry: config.room_geometry,
            room_generation,
            drawn_room: (room_generation, initial_geometry.clone()),
            strips_generation: room_generation,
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
            hue_out: Vec::new(),
            effect: config.effect.map(EffectStage::new),
            effect_light: Vec::new(),
        }
    }

    /// The Hue stream the worker follows was replaced or went away. A
    /// reconnect or restart may bring other channels, so the table is rebuilt;
    /// `None` stops Hue sampling until a stream is back.
    pub(super) fn set_hue_channels(&mut self, channels: Option<Vec<HueAreaChannel>>) {
        self.hue_channels = channels;
        self.place_hue();
        self.held_back.forget(self.hue);
        if let Some(effect) = self.effect.as_mut() {
            effect.invalidate();
        }
    }

    /// The light of a stage the worker asked for came, went, or is another one: nothing of what the
    /// stage showed is for it.
    pub(super) fn replace(&mut self, stage: usize, config: StageConfig) {
        self.stages[stage] = Stage::new(config);
        self.held_back.forget(stage);
        if let Some(effect) = self.effect.as_mut() {
            effect.invalidate();
        }
    }

    /// The zones of a stage are elsewhere in the picture. They glide on from what they show.
    pub(super) fn place(&mut self, stage: usize, config: StageConfig) {
        self.stages[stage].place(config);
        if let Some(effect) = self.effect.as_mut() {
            effect.invalidate();
        }
    }

    /// The room as it is now.
    pub(super) fn room(&self) -> &RoomGeometryLive {
        &self.room_geometry
    }

    /// The frame analysed last is another picture than the one before it.
    pub(super) fn is_cut(&self) -> bool {
        self.scene_enabled && self.effect.is_none() && self.scene.hurry() >= 1.0
    }

    /// Hue's points for the channels there are and the room as it is.
    fn place_hue(&mut self) {
        let table = match self.hue_channels.as_deref() {
            Some(channels) => {
                let (seen, geometry) = self.room_geometry.snapshot();
                self.room_generation = seen;
                hue_sample_table(channels, geometry.as_ref())
            }
            None => HueSampleTable::default(),
        };
        self.stages[self.hue].place(table.into());
    }

    /// Hue is corrected as `corrected` does from the next `advance` on.
    pub(super) fn follow_correction(&mut self, corrected: &EncoderPlan) {
        self.plan.follow(corrected);
    }

    /// A room-map change moved where the Hue channels, or a strip away from the
    /// screen, sample since the last analysis. The worker re-analyses the frame it
    /// has for it: a still screen brings no new frame to carry the change.
    pub(super) fn room_resample_due(&self) -> bool {
        let generation = self.room_geometry.generation();
        let is_seen = self.stages.iter().any(Stage::is_in_room);
        self.hue_resample_due() || (is_seen && generation != self.strips_generation)
    }

    fn hue_resample_due(&self) -> bool {
        self.hue_channels
            .as_deref()
            .is_some_and(|channels| !channels.is_empty())
            && self.room_geometry.generation() != self.room_generation
    }

    fn place_strips(&mut self) {
        if self.room_geometry.generation() == self.strips_generation {
            return;
        }
        let (seen, geometry) = self.room_geometry.snapshot();
        self.strips_generation = seen;
        for stage in &mut self.stages {
            stage.place_in(geometry.as_ref());
        }
    }

    /// Per-LED colours of every strip, in physical order, sampled inside the
    /// black-border insets, for the next `analyze`. The worker calls this while
    /// it still holds the frame source, so the border cache is refreshed here,
    /// once for all of them: the strips, the scene stage and the lights at points
    /// then crop the frame identically.
    pub(super) fn sample(&mut self, frame: &CapturedFrame) {
        if self.effect.is_some() {
            // `analyze` draws the effect; the tick frame has nothing to sample.
            return;
        }
        self.place_strips();
        self.border_cache.update_if_due(frame);
        let insets = self.border_cache.insets();
        let content = insets.content_bounds(frame.width as usize, frame.height as usize);
        let stages = &self.stages;
        let lamps = stages.iter().any(Stage::has_points);
        self.sampler
            .read(frame, &content, self.painted, lamps, |segment| {
                stages.iter().any(|stage| stage.reads_edge(segment))
            });
        for stage in &mut self.stages {
            stage.read(&mut self.sampler, frame, insets);
        }
    }

    /// Where the picture lies in the frame, inside the bars the lights are read within.
    pub(super) fn content(&self) -> Content {
        let BlackBorderInsets {
            top,
            bottom,
            left,
            right,
        } = *self.border_cache.insets();
        Content {
            x: left,
            y: top,
            width: 1.0 - left - right,
            height: 1.0 - top - bottom,
        }
    }

    /// The warm-up frame the worker sent before the pipeline existed, one per
    /// strip in stage order: each smoother starts from its own, at `now`.
    pub(super) fn seed_strips(&mut self, sampled: &[Vec<[f32; 3]>], now: Instant) {
        for (stage, sampled) in self.stages[..self.hue].iter_mut().zip(sampled) {
            stage.smoother.seed(sampled);
        }
        self.last_advance = Some(now);
    }

    /// The light the first strip's sink makes of a colour, for the 3D room's feed.
    pub(super) fn correct(&self, colour: Oklab) -> [f32; 3] {
        self.plan.light(colour, self.saturation)
    }

    /// The mode's saturation, for the outputs.
    pub(super) fn saturation(&self) -> f32 {
        self.saturation
    }

    /// One new frame, after `sample`: the scene stage, and the new smoothing targets for every light.
    /// Call once per `sample`; `now` is the smoothing clock.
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
        // The setting is read after capture, so a toggle reaches the lights at
        // the next `sample`. Switching off clears the insets here, which
        // lets the scene stage drop the crop one frame before them.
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
        if self.hue_resample_due() {
            self.place_hue();
        }
        for stage in &mut self.stages {
            stage.take(&self.sampler, raw_frame);
        }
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
                let (ss, sm, sp, sl) = self.stages[..self.hue].first().map_or_else(
                    || LightSetState::default().debug_tuple(),
                    |stage| stage.scene_state.debug_tuple(),
                );
                let (hs, hm, hp, hl) = self.stages[self.hue].scene_state.debug_tuple();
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

    /// The frame analysed last, for a stage that was not there then. The others go on as they were. Not
    /// under an effect, which draws every light anew on its next frame.
    pub(super) fn read_for(&mut self, stage: usize, frame: &CapturedFrame) {
        if self.effect.is_some() {
            return;
        }
        let insets = self.border_cache.insets();
        let content = insets.content_bounds(frame.width as usize, frame.height as usize);
        let stage = &mut self.stages[stage];
        let sampler = &mut self.sampler;
        sampler.read(frame, &content, self.painted, stage.has_points(), |edge| {
            stage.reads_edge(edge)
        });
        stage.read(sampler, frame, insets);
        stage.take(sampler, frame);
        stage.relate(self.scene_enabled.then_some(&mut self.scene));
        let how = (self.pace, 0.0, Duration::ZERO);
        aim(
            &mut stage.smoother,
            &stage.related,
            stage.send_interval,
            how,
        );
    }

    /// Every light's target from what was sampled of the last frame, and what the scene stage makes
    /// of it now.
    fn relate(&mut self) {
        for stage in &mut self.stages {
            stage.relate(self.scene_enabled.then_some(&mut self.scene));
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
                let (smoother, lights) = (&mut stage.smoother, &stage.related);
                aim(smoother, lights, stage.send_interval, (pace, hurry, since));
            }
            return;
        }
        let stages = &self.stages;
        let frame = (self.last_seq, captured_at);
        self.held_back.put(frame, (pace, hurry, since), |aim| {
            aim.lights.resize_with(stages.len(), Vec::new);
            for (kept, stage) in aim.lights.iter_mut().zip(stages) {
                kept.clone_from(&stage.related);
            }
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

    /// The effect's step in place of an analysis: every light coloured where
    /// it is, nothing sampled, no scene stage (docs/architecture/
    /// capture-and-pipeline.md, "Effects").
    fn draw_effect(&mut self, now: Instant) {
        self.step_smoothers(now);
        let effect = self.effect.as_mut().expect("checked by the caller");
        // The room is copied whole, and an effect is drawn at every step.
        if self.room_geometry.generation() != self.drawn_room.0 {
            self.drawn_room = self.room_geometry.snapshot();
            self.room_generation = self.drawn_room.0;
            effect.invalidate();
        }
        let geometry = &self.drawn_room.1;
        let hue = self.hue;
        let channels = self.hue_channels.as_deref().unwrap_or_default();
        let stages = self.stages.iter().enumerate();
        let places = stages.map(|(at, stage)| match &stage.reads {
            _ if at == hue => Places::Hue(channels),
            Reads::Strip { laps, .. } => Places::Strip(laps),
            Reads::Points { points, .. } => Places::Screen(points),
        });
        let drawn = effect.draw(now, places, geometry.as_ref());
        for (at, (stage, codes)) in self.stages.iter_mut().zip(drawn).enumerate() {
            light_of_all(codes, &mut self.effect_light);
            let pace = if at == hue {
                Pace::steady(EFFECT_HUE_ALPHA)
            } else {
                Pace::AtOnce
            };
            let (smoother, lights) = (&mut stage.smoother, &self.effect_light);
            aim(
                smoother,
                lights,
                stage.send_interval,
                (pace, 0.0, Duration::ZERO),
            );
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
        while let Some((due, held)) = self.held_back.take_due(self.delay, now) {
            let at = self.last_advance.map_or(due, |last| due.max(last));
            self.step_smoothers(at);
            for (stage, lights) in self.stages.iter_mut().zip(&held.lights) {
                let how = (held.pace, held.hurry, held.since);
                aim(&mut stage.smoother, lights, stage.send_interval, how);
            }
            self.held_back.through(held);
        }
        self.step_smoothers(now);
    }

    /// When something held back is due, on the clock frames are stamped with: the loop steps the
    /// outputs then, though nothing else is due. `None` while nothing is held back.
    pub(super) fn next_due(&self) -> Option<Instant> {
        self.held_back.next_due(self.delay)
    }

    /// Every light but those of `others` has arrived at its last target and none is on its way, so the
    /// loop need not look for another step: until a frame or a setting changes, `advance` gives what it
    /// gave last. Never under an effect, which is drawn anew each time.
    pub(super) fn rests_but(&self, others: Range<usize>) -> bool {
        let mut stages = self.stages.iter().enumerate();
        self.has_no_target_to_come()
            && stages.all(|(at, stage)| others.contains(&at) || stage.smoother.at_rest())
    }

    /// `rests_but` for one light alone.
    pub(super) fn rests_at(&self, stage: usize) -> bool {
        self.has_no_target_to_come() && self.stages[stage].smoother.at_rest()
    }

    fn has_no_target_to_come(&self) -> bool {
        self.effect.is_none() && self.held_back.is_empty() && self.next_still_look().is_none()
    }

    /// Move every smoother to `now` — by the time that passed, not by the
    /// number of calls — and refresh what `hue_colors` reads.
    pub(super) fn advance(&mut self, now: Instant) {
        self.move_to(now);
        self.hue_out.clear();
        let (plan, saturation) = (&self.plan, self.saturation);
        self.hue_out.extend(
            self.stages[self.hue]
                .smoother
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
        let Some(floor) = self
            .effect
            .as_ref()
            .and_then(|effect| effect.wire_floor(self.hue))
        else {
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

    /// The smoothed colours of a stage the worker asked for, for its sink (which corrects and rounds
    /// them) and the room, as they will be when the strip is served next;
    /// empty for a stage the pipeline does not have.
    pub(super) fn strip(&self, stage: usize) -> &[Oklab] {
        self.stages[..self.hue]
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
