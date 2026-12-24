//! Opening the strips' outputs, and their first frame.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Instant;

use log::{info, warn};

use super::WorkerPacing;
use crate::commands::ambilight_capture::CapturedFrame;
use crate::commands::hue::frame::HueAreaChannel;
use crate::commands::led_calibration::sample_frame_for_sequence;
use crate::commands::led_output::{EncoderPlan, LedColorOrder, LedOutputBridge, SerialSink};
use crate::commands::lighting_mode::frame_pipeline::{
    strip_topology_for, AmbilightFramePipeline, FramePipelineConfig, StripStageConfig,
};
use crate::commands::lighting_mode::live::{AmbilightLiveSettings, RoomGeometryLive};
use crate::commands::lighting_mode::output_profile::OutputProfile;
use crate::commands::lighting_mode::pacing::StripPace;
use crate::commands::lighting_mode::sampling::{sample_window_for, strip_for_worker};
use crate::commands::lighting_mode::strip_set::StripSpec;
use crate::commands::lighting_mode::usb_output::{ActiveUsbSink, UsbOutputPlan};
use crate::commands::lighting_mode::AMBILIGHT_FRAME_ATTEMPTS;
use crate::commands::wled_sink::CorrectedWledSink;

/// One strip's output. The loop decides when it is served, by its `pace`; `send` decides what it
/// gets.
pub(super) struct StripOutput {
    /// The pipeline stage it sends.
    pub(super) stage: usize,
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
        self.send_colours(pipeline.strip_frame(self.stage), live_settings, brightness)
    }

    fn send_colours(
        &mut self,
        colours: &[[u8; 3]],
        live_settings: &AmbilightLiveSettings,
        brightness: f32,
    ) -> Result<(), String> {
        self.sink.set_brightness(brightness);
        self.sink.set_color_order(
            self.color_order
                .unwrap_or_else(|| live_settings.read_color_order()),
        );
        AMBILIGHT_FRAME_ATTEMPTS.fetch_add(1, Ordering::SeqCst);
        self.sink.send_frame(colours)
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

/// The strips' first colours, by their place in `strips`: sent before the pipeline exists, which then
/// starts from them.
pub(super) struct WarmUp(Vec<Vec<[u8; 3]>>);

impl WarmUp {
    pub(super) fn seed(&self, pipeline: &mut AmbilightFramePipeline, now: Instant) {
        pipeline.seed_strips(&self.0, now);
    }
}

/// Every strip's pipeline stage by its place in `strips`, and the outputs that opened.
pub(super) struct OpenedStrips {
    pub(super) stages: Vec<StripStageConfig>,
    pub(super) warm_up: WarmUp,
    pub(super) outputs: Vec<StripOutput>,
}

pub(super) fn open_strips(
    strips: &[StripSpec],
    output_bridge: &LedOutputBridge,
    live_settings: &AmbilightLiveSettings,
    initial_frame: &CapturedFrame,
    pacing: &WorkerPacing,
) -> Result<OpenedStrips, String> {
    let synthetic = pacing.synthetic;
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
        let pace = StripPace::of(plan, total_leds, spec.wire);
        let profile = OutputProfile::of_strip(spec, total_leds, pace.limits());

        // Built once at worker start; brightness and colour order are synced each
        // output step via `set_brightness` / `set_color_order` before `send_frame`,
        // the correction when it moves.
        let mut sink = match plan {
            UsbOutputPlan::Serial(port) => ActiveUsbSink::Serial(SerialSink::on_wire(
                output_bridge.clone(),
                Some(port.clone()),
                live_settings.read_brightness(),
                spec.wire,
                &profile.colour.correction,
            )),
            UsbOutputPlan::Wled(cfg) => ActiveUsbSink::Wled(CorrectedWledSink::new(
                cfg.build(),
                profile.colour.correction,
            )),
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
            leds: stages[stage].led_sequence.len(),
            pace,
            sink,
            color_order: spec.color_order,
        });
    }
    Ok(OpenedStrips {
        stages,
        warm_up: WarmUp(initial_sampled),
        outputs,
    })
}

/// The computation behind these strips, and behind Hue's `hue_channels`.
pub(super) fn build_pipeline(
    stages: Vec<StripStageConfig>,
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
        strips: stages,
        scene_enabled,
        hue_channels,
        room_geometry,
        black_border_detection: live_settings.read_black_border_detection(),
        // Hue and the twin take the first strip's correction, as they took the one strip's.
        color_correction: strips
            .first()
            .map(|spec| spec.correction.clone())
            .unwrap_or_default(),
        effect: pacing.effect.clone(),
    })
}

/// Sends every strip its warm-up colours and drops the ones that refuse them. `true` when any
/// strip took its frame.
pub(super) fn send_first_frame(
    outputs: &mut Vec<StripOutput>,
    warm_up: &WarmUp,
    live_settings: &AmbilightLiveSettings,
    now: Instant,
) -> Result<bool, String> {
    let mut warmed = false;
    let mut first_frame_failed = Vec::new();
    for (index, output) in outputs.iter_mut().enumerate() {
        if output.pace.take_turn(now) {
            let colours = &warm_up.0[output.stage];
            match output.send_colours(colours, live_settings, live_settings.read_brightness()) {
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
        outputs.remove(index).stop();
    }
    Ok(warmed)
}
