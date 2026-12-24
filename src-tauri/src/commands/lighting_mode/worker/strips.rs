//! Opening the strips' outputs, and their first frame.

use std::sync::atomic::Ordering;
use std::time::Instant;

use log::{info, warn};

use crate::commands::ambilight_capture::CapturedFrame;
use crate::commands::led_calibration::sample_frame_for_sequence;
use crate::commands::led_output::{LedColorOrder, LedOutputBridge, SerialSink};
use crate::commands::lighting_mode::frame_pipeline::{strip_topology_for, StripStageConfig};
use crate::commands::lighting_mode::live::AmbilightLiveSettings;
use crate::commands::lighting_mode::pacing::{resolve_quality_config, AmbilightWorkerQualityState};
use crate::commands::lighting_mode::sampling::{sample_window_for, strip_for_worker};
use crate::commands::lighting_mode::strip_set::StripSpec;
use crate::commands::lighting_mode::usb_output::{ActiveUsbSink, UsbOutputPlan};
use crate::commands::lighting_mode::AMBILIGHT_FRAME_ATTEMPTS;
use crate::commands::wled_sink::CorrectedWledSink;

/// One strip's output: the sink, the gate that paces its sends, and its counts for the log.
pub(super) struct StripOutput {
    /// The pipeline stage it sends.
    pub(super) stage: usize,
    pub(super) sink: ActiveUsbSink,
    /// Its own colour order, or `None` to follow the live one.
    pub(super) color_order: Option<LedColorOrder>,
    /// A serial link's top frame rate and whether it holds the effect back; `None` for WLED.
    pub(super) link: Option<(f32, bool)>,
    pub(super) gate: AmbilightWorkerQualityState,
    /// This output step's send time, for its gate's cost on a new frame.
    pub(super) send_ms: f32,
    pub(super) send_count: u32,
    pub(super) fail_count: u32,
}

/// Every strip's pipeline stage and its warm-up colours, by its place in `strips`, and the outputs
/// that opened.
pub(super) struct OpenedStrips {
    pub(super) stages: Vec<StripStageConfig>,
    pub(super) initial_sampled: Vec<Vec<[u8; 3]>>,
    pub(super) outputs: Vec<StripOutput>,
}

pub(super) fn open_strips(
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
pub(super) fn send_first_frame(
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
