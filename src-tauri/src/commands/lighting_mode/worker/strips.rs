//! Opening the strips' outputs, and their first frame.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use log::{info, warn};

use super::WorkerPacing;
use crate::commands::ambilight_capture::{BlackBorderInsets, CapturedFrame};
use crate::commands::hue::frame::HueAreaChannel;
use crate::commands::led_output::correction::oklab::{oklab_of_lights, Oklab};
use crate::commands::led_output::output_stage::Rounding;
use crate::commands::led_output::{EncoderPlan, LedColorOrder, LedOutputBridge, SerialSink};
use crate::commands::lighting_mode::frame_pipeline::{
    AmbilightFramePipeline, FramePipelineConfig, Reads, StageConfig,
};
use crate::commands::lighting_mode::live::{AmbilightLiveSettings, RoomGeometryLive};
use crate::commands::lighting_mode::output_profile::OutputProfile;
use crate::commands::lighting_mode::pacing::StripPace;
use crate::commands::lighting_mode::sampling::{
    read_strip, sample_window_for, strip_for_worker, FrameSampler,
};
use crate::commands::lighting_mode::strip_in_room::StripInRoom;
use crate::commands::lighting_mode::strip_set::StripSpec;
use crate::commands::lighting_mode::usb_output::{ActiveUsbSink, UsbOutputPlan};
use crate::commands::lighting_mode::AMBILIGHT_FRAME_ATTEMPTS;
use crate::commands::wled_sink::CorrectedWledSink;
use crate::models::room_map::RoomSampling;

/// One strip's output. The loop decides when it is served, by its `pace`; `send` decides what it
/// gets.
pub(super) struct StripOutput {
    /// The pipeline stage it sends.
    pub(super) stage: usize,
    pub(super) plan: UsbOutputPlan,
    /// The colours the pipeline has for it: one without a layout, however many LEDs it is sent for.
    pub(super) leds: usize,
    pub(super) pace: StripPace,
    sink: ActiveUsbSink,
    /// Its own colour order, or `None` to follow the live one.
    color_order: Option<LedColorOrder>,
}

impl StripOutput {
    pub(super) fn send(
        &mut self,
        pipeline: &AmbilightFramePipeline,
        live_settings: &AmbilightLiveSettings,
        brightness: f32,
    ) -> Result<(), String> {
        self.send_light(
            pipeline.strip(self.stage),
            pipeline.saturation(),
            live_settings,
            brightness,
        )
    }

    fn send_light(
        &mut self,
        colours: &[Oklab],
        saturation: f32,
        live_settings: &AmbilightLiveSettings,
        brightness: f32,
    ) -> Result<(), String> {
        self.sink.set_brightness(brightness);
        self.sink.set_color_order(
            self.color_order
                .unwrap_or_else(|| live_settings.read_color_order()),
        );
        AMBILIGHT_FRAME_ATTEMPTS.fetch_add(1, Ordering::SeqCst);
        self.sink.send_light(colours, saturation)
    }

    pub(super) fn follow_correction(&mut self, corrected: &EncoderPlan) {
        self.sink.follow_correction(corrected);
    }

    /// When the last byte of what was sent last is out, for a link that knows: `None` means it was
    /// out when `send` returned, or that nobody measured it.
    pub(super) fn last_byte_at(&self) -> Option<Instant> {
        self.sink.last_byte_at()
    }

    pub(super) fn stop(&mut self) {
        let _ = self.sink.stop();
    }
}

/// The strips' first lights, by their place in `strips`: sent before the pipeline exists, which then
/// starts from them.
pub(super) struct WarmUp(Vec<Vec<[f32; 3]>>);

impl WarmUp {
    pub(super) fn seed(&self, pipeline: &mut AmbilightFramePipeline, now: Instant) {
        pipeline.seed_strips(&self.0, now);
    }
}

/// Every strip's pipeline stage by its place in `strips`, and the outputs that opened.
pub(super) struct OpenedStrips {
    pub(super) stages: Vec<StageConfig>,
    pub(super) warm_up: WarmUp,
    pub(super) outputs: Vec<StripOutput>,
    pub(super) left_out: Vec<LeftOut>,
}

/// A strip beside the mode's that did not start, by its place in the strips the worker was given, and
/// why.
pub(in super::super) type LeftOut = (usize, String);

/// A test pattern and the latency scene: they reach the strip byte for byte as painted.
pub(super) fn is_painted(pacing: &WorkerPacing) -> bool {
    pacing.synthetic && pacing.effect.is_none() || pacing.latency.is_some()
}

/// Everything but a picture: an effect too. Its dark colours are meant.
fn is_drawn(pacing: &WorkerPacing) -> bool {
    pacing.synthetic || pacing.latency.is_some()
}

/// A picture, and an effect, are light that neighbours share.
pub(super) fn rounding_for(pacing: &WorkerPacing, neighbours: bool) -> Rounding {
    if is_painted(pacing) {
        Rounding::Drawn
    } else if neighbours {
        Rounding::Shared
    } else {
        Rounding::Alone
    }
}

pub(super) fn open_strips(
    strips: &[StripSpec],
    output_bridge: &LedOutputBridge,
    live_settings: &AmbilightLiveSettings,
    initial_frame: &CapturedFrame,
    pacing: &WorkerPacing,
    room: Option<&RoomSampling>,
) -> Result<OpenedStrips, String> {
    let synthetic = pacing.synthetic;
    let mut stages = Vec::with_capacity(strips.len());
    let mut initial_sampled = Vec::with_capacity(strips.len());
    let mut outputs: Vec<StripOutput> = Vec::new();
    let mut left_out = Vec::new();
    // No border detection for the initial warmup frame — detection runs in the worker loop.
    let whole = BlackBorderInsets::default();
    let mut sampler = FrameSampler::default();
    let size = (initial_frame.width as usize, initial_frame.height as usize);
    let content = whole.content_bounds(size.0, size.1);
    sampler.read(initial_frame, &content, is_painted(pacing), true, |_| true);
    for (stage, spec) in strips.iter().enumerate() {
        // Per-LED calibration: build the strip's laps once at worker start. Each iteration calls
        // the sampler to produce per-LED colours from edge regions of the captured frame.
        let (laid, lit) =
            strip_for_worker(spec.layout.as_ref(), spec.wire.tape, spec.plan.is_some());
        // A synthetic test paints exact per-LED blocks; the live window is wider
        // than the whole comet, so it averaged in unlit screen and dimmed the head.
        let window = sample_window_for(synthetic, spec.layout.is_some(), spec.plan.is_some());
        info!(
            "[start_ambilight_worker] led sequence resolved — strip={stage} lit={lit} sample_window={window:?} synthetic={synthetic} calibration_present={} strip_output={}",
            spec.layout.is_some(),
            spec.plan.is_some()
        );
        let strip = StripInRoom::of(spec, laid, window, lit);
        // Only what is captured is read by the room: a test is painted, and an effect drawn, round the screen.
        let in_room = (!is_drawn(pacing) && spec.layout.is_some()).then_some(&strip);
        let (reads, topology) = strip.reads(in_room.and(room));
        let mut sampled = Vec::with_capacity(usize::from(lit));
        match &reads {
            Reads::Strip { laps, window } => read_strip(
                &mut sampler,
                initial_frame,
                laps,
                *window,
                &whole,
                &mut sampled,
            ),
            Reads::Points {
                points,
                reach,
                painted,
                ..
            } => sampler.lamps(initial_frame, points, reach, *painted, &mut sampled),
        }
        let leds = sampled.len();
        initial_sampled.push(sampled);
        stages.push(StageConfig {
            reads,
            topology,
            send_interval: Duration::ZERO,
            in_room: in_room.cloned(),
        });
        let Some(plan) = spec.plan.as_ref() else {
            continue;
        };
        let uncounted = spec.uncounted();
        let sent_leds = uncounted.unwrap_or(lit);
        let pace = StripPace::of(plan, sent_leds, spec.wire);
        let pace = match uncounted {
            Some(_) => pace.of_assumed_length(),
            None => pace,
        };
        let profile = OutputProfile::of_strip(spec, sent_leds, pace.limits());
        let neighbours = profile.colour.neighbours;
        stages[stage].send_interval = profile.limits.interval;

        // Built once at worker start; brightness and colour order are synced each
        // output step via `set_brightness` / `set_color_order` before `send_frame`,
        // the correction when it moves.
        let mut sink = match plan {
            UsbOutputPlan::Serial(port) => ActiveUsbSink::Serial(
                SerialSink::on_wire(
                    output_bridge.clone(),
                    Some(port.clone()),
                    live_settings.read_brightness(),
                    spec.wire,
                    &profile.colour.correction,
                )
                .rounding(rounding_for(pacing, neighbours))
                .uncounted(uncounted.map(usize::from))
                .drawn(is_drawn(pacing)),
            ),
            UsbOutputPlan::Wled(cfg) => ActiveUsbSink::Wled(
                CorrectedWledSink::new(cfg.build(), profile.colour.correction)
                    .on_tape(spec.wire.tape)
                    .rounding(rounding_for(pacing, neighbours))
                    .uncounted(uncounted.map(usize::from))
                    .drawn(is_drawn(pacing)),
            ),
        };
        if let Err(reason) = sink.start() {
            if stage == 0 {
                return Err(reason);
            }
            warn!("[start_ambilight_worker] strip {stage} left out — its output did not start: {reason}");
            left_out.push((stage, reason));
            continue;
        }
        outputs.push(StripOutput {
            stage,
            plan: plan.clone(),
            leds,
            pace,
            sink,
            color_order: spec.color_order,
        });
    }
    Ok(OpenedStrips {
        stages,
        warm_up: WarmUp(initial_sampled),
        outputs,
        left_out,
    })
}

/// The computation behind these strips, and behind Hue's `hue_channels`.
pub(super) fn build_pipeline(
    stages: Vec<StageConfig>,
    strips: &[StripSpec],
    live_settings: &AmbilightLiveSettings,
    pacing: &WorkerPacing,
    hue_channels: Option<Vec<HueAreaChannel>>,
    room_geometry: Arc<RoomGeometryLive>,
) -> AmbilightFramePipeline {
    // Scene-adaptive stage (docs/architecture/capture-and-pipeline.md). Off
    // for synthetic test frames, which must reach the strip exactly as
    // painted, and under LUMASYNC_AMBILIGHT_LEGACY=1 for A/B bisecting.
    // Off for the latency scene too: its adaptive smoothing would hold a
    // flip back, and the flip reaching the output is what it measures.
    let scene_enabled = !pacing.synthetic
        && pacing.latency.is_none()
        && std::env::var("LUMASYNC_AMBILIGHT_LEGACY").map_or(true, |v| v != "1");
    info!(
        "[ambilight-worker] scene-adaptive stage {}",
        if scene_enabled { "on" } else { "off" }
    );
    AmbilightFramePipeline::new(FramePipelineConfig {
        stages,
        scene_enabled,
        hue_channels,
        room_geometry,
        black_border_detection: live_settings.read_black_border_detection(),
        // Hue takes the first strip's correction, as it took the one strip's.
        color_correction: strips
            .first()
            .map(|spec| spec.correction.clone())
            .unwrap_or_default(),
        painted: is_painted(pacing),
        effect: pacing.effect.clone(),
    })
}

/// Sends every strip its warm-up colours and moves the ones that refuse them to `left_out`. `true`
/// when any strip took its frame.
pub(super) fn send_first_frame(
    outputs: &mut Vec<StripOutput>,
    left_out: &mut Vec<LeftOut>,
    warm_up: &WarmUp,
    live_settings: &AmbilightLiveSettings,
    now: Instant,
) -> Result<bool, String> {
    let mut warmed = false;
    let mut first_frame_failed = Vec::new();
    for (index, output) in outputs.iter_mut().enumerate() {
        if output.pace.take_turn(now) {
            let mut colours = Vec::new();
            oklab_of_lights(&warm_up.0[output.stage], &mut colours);
            let brightness = live_settings.read_brightness();
            match output.send_light(&colours, 1.0, live_settings, brightness) {
                Ok(()) => warmed = true,
                Err(reason) if output.stage == 0 => return Err(reason),
                Err(reason) => {
                    warn!(
                        "[start_ambilight_worker] strip {} left out — its first frame failed: {reason}",
                        output.stage
                    );
                    left_out.push((output.stage, reason));
                    first_frame_failed.push(index);
                }
            }
        }
    }
    for index in first_frame_failed.into_iter().rev() {
        outputs.remove(index).stop();
    }
    Ok(warmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_is_painted_for_the_strip_is_rounded_as_drawn() {
        let live = || WorkerPacing::live(Duration::from_millis(33));
        assert_eq!(rounding_for(&live(), true), Rounding::Shared);
        assert_eq!(rounding_for(&live(), false), Rounding::Alone);

        let pattern = WorkerPacing {
            synthetic: true,
            ..live()
        };
        assert_eq!(rounding_for(&pattern, true), Rounding::Drawn);
        let latency = WorkerPacing {
            latency: Some(Arc::new(|_| {})),
            ..live()
        };
        assert_eq!(rounding_for(&latency, true), Rounding::Drawn);

        let effect = crate::commands::lighting_mode::effects::EffectDraw {
            live: Arc::new(std::sync::Mutex::new(
                crate::commands::lighting_mode::config::DEFAULT_EFFECT,
            )),
            clock: Default::default(),
        };
        let effect = WorkerPacing::drawn(Duration::from_millis(16), effect);
        assert_eq!(rounding_for(&effect, true), Rounding::Shared);
    }
}
