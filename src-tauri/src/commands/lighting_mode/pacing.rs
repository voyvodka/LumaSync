//! How fast the worker captures and sends: the serial link's send budget, the
//! adaptive send gate, and the capture interval that follows the output plan.

use std::time::{Duration, Instant};

use log::{info, warn};

use super::usb_output::UsbOutputPlan;
use crate::commands::ambilight_capture::DEFAULT_CAPTURE_INTERVAL;
use crate::commands::led_output::{
    derive_base_interval_ms_for, frame_wire_bytes, frame_wire_time_ms, link_max_fps, link_pacing,
    FirmwareProfile, LedChipType, WirePixelLayout,
};
use crate::commands::runtime_quality::{RuntimeQualityConfig, RuntimeQualityController};

pub(super) struct AmbilightWorkerQualityState {
    controller: RuntimeQualityController,
}

impl AmbilightWorkerQualityState {
    pub(super) fn new(config: RuntimeQualityConfig) -> Self {
        Self {
            controller: RuntimeQualityController::new(config),
        }
    }

    /// The strip's send gate: `true` at most once per send interval.
    pub(super) fn should_send_now(&mut self, now: Instant) -> bool {
        self.controller.should_send_now(now)
    }

    pub(super) fn observe_capture_and_send_cost(&mut self, capture_ms: f32, send_ms: f32) {
        self.controller.observe_timing(capture_ms, send_ms);
    }

    pub(super) fn observed_cost_ms(&self) -> f32 {
        self.controller.observed_cost_ms()
    }

    pub(super) fn current_send_interval(&self) -> Duration {
        self.controller.current_send_interval()
    }

    pub(super) fn next_send_at(&self, now: Instant) -> Instant {
        self.controller.next_send_at(now)
    }
}

/// When the screen brings its next frame, going by the last ones.
#[derive(Default)]
pub(super) struct FrameRhythm {
    last: Option<Instant>,
    gaps: [Option<Duration>; 2],
}

impl FrameRhythm {
    pub(super) fn observe(&mut self, now: Instant) {
        let gap = self.last.map(|last| now.saturating_duration_since(last));
        self.gaps = [gap, self.gaps[0]];
        self.last = Some(now);
    }

    /// The shorter of the last two gaps after the last frame: one frame held
    /// back somewhere must not push the next one's turn out.
    pub(super) fn next(&self) -> Option<Instant> {
        Some(self.last? + self.gaps.into_iter().flatten().min()?)
    }
}

/// A repeat goes out if its wire is free again no later than this after the
/// next frame, and otherwise waits for that frame.
const FREE_AFTER_FRAME: Duration = Duration::from_millis(5);

/// How long past its time a frame is waited for before the repeat goes anyway.
const FRAME_OVERDUE: Duration = Duration::from_millis(7);

/// When a serial strip with nothing new to show is sent its colours again.
/// They keep the wire busy for `interval`, and a frame that comes meanwhile
/// waits for all of it; docs/architecture/capture-and-pipeline.md, "A repeat
/// gives way to a frame that is due".
pub(super) fn repeat_at(due: Instant, interval: Duration, next_frame: Option<Instant>) -> Instant {
    match next_frame {
        Some(next) if due + interval > next + FREE_AFTER_FRAME && due < next + FRAME_OVERDUE => {
            next + FRAME_OVERDUE
        }
        _ => due,
    }
}

/// Below this many frames per second the ambient effect visibly steps, so the
/// serial budget is worth surfacing rather than silently absorbing.
const LINK_CONSTRAINED_FPS: f32 = 30.0;

/// How far a late wake may bring the next packet closer than the writer's pace.
/// The writer holds that packet back until the wire is free, so the lateness is
/// made up there instead of being added to every interval.
const WRITER_SLOT_WAIT_MS: u64 = 3;

/// Resolved 115 200-baud send budget for one calibrated strip.
///
/// Exists so the clamp arithmetic is unit-testable away from the worker.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct SerialSendBudget {
    /// Total on-wire size of one frame, header included.
    pub(super) bytes_per_frame: usize,
    /// Interval the LED-count heuristic asks for, before the physical clamp.
    pub(super) requested_ms: u64,
    /// Time the link physically needs to shift one frame — the hard floor.
    pub(super) wire_ms: u64,
    /// What the serial writer leaves between two frames, rounded up. A strip
    /// sent faster than this has every packet wait a little longer for the
    /// writer than the one before, up to a whole interval.
    pub(super) pace_ms: u64,
    pub(super) link_max_fps: f32,
}

impl SerialSendBudget {
    pub(super) fn for_strip(
        total_leds: u16,
        profile: FirmwareProfile,
        chip_type: LedChipType,
    ) -> Self {
        let bytes_per_pixel = WirePixelLayout::for_output(profile, chip_type).bytes_per_pixel();
        let bytes_per_frame = frame_wire_bytes(total_leds, bytes_per_pixel);
        Self {
            bytes_per_frame,
            requested_ms: derive_base_interval_ms_for(total_leds, bytes_per_pixel) as u64,
            wire_ms: frame_wire_time_ms(total_leds, bytes_per_pixel),
            pace_ms: link_pacing(bytes_per_frame).as_micros().div_ceil(1000) as u64,
            link_max_fps: link_max_fps(total_leds, bytes_per_pixel),
        }
    }

    /// True when the LED-count heuristic asks for a rate the link cannot carry.
    /// Holds even for a 1 ms shortfall, so it drives the clamp, not the log.
    pub(super) fn exceeds_link_budget(self) -> bool {
        self.requested_ms < self.wire_ms
    }

    /// True when the strip is long enough that 115 200 baud materially degrades
    /// the effect — worth telling the user about, unlike a 1 ms rounding clamp.
    /// ~126 LEDs on GRB, ~94 on RGBW.
    pub(super) fn is_link_constrained(self) -> bool {
        self.link_max_fps < LINK_CONSTRAINED_FPS
    }

    pub(super) fn into_quality_config(self) -> RuntimeQualityConfig {
        // `pace_ms` pins every bound: the 10 fps floor in the derive helper and
        // the 80 ms default cap each breach the baud budget on a long strip.
        let default_max_ms = RuntimeQualityConfig::default().max_interval_ms;
        RuntimeQualityConfig {
            base_interval_ms: self.requested_ms.max(self.pace_ms),
            min_interval_ms: self.pace_ms,
            max_interval_ms: default_max_ms.max(self.pace_ms),
            closest_ms: self.pace_ms.saturating_sub(WRITER_SLOT_WAIT_MS),
            ..RuntimeQualityConfig::default()
        }
    }
}

/// Resolve the worker's send cadence for its resolved USB-channel sink.
///
/// Pure and side-effect free (besides logging) so the WLED-vs-serial budget
/// divergence is unit-testable without spinning up a worker thread: only a
/// real serial link is bound by the 115 200-baud budget; WLED rides UDP and
/// gets the same capture-paced defaults as a Hue-only session, and the
/// returned `SerialSendBudget` is `None` in both non-serial cases so the
/// caller's telemetry `link_max_fps` stays at its `0.0` "no serial link"
/// default.
pub(super) fn resolve_quality_config(
    usb_plan: &Option<UsbOutputPlan>,
    total_leds: u16,
    profile: FirmwareProfile,
    chip_type: LedChipType,
) -> (RuntimeQualityConfig, Option<SerialSendBudget>) {
    match usb_plan {
        Some(UsbOutputPlan::Serial(_)) => {
            let budget = SerialSendBudget::for_strip(total_leds, profile, chip_type);
            if budget.is_link_constrained() {
                warn!(
                    "[ambilight-worker] strip exceeds the 115 200-baud budget — \
                     leds={total_leds} profile={profile:?} chip={chip_type:?} bytes_per_frame={} \
                     link_max_fps={:.1} (below {LINK_CONSTRAINED_FPS:.0}); \
                     send interval clamped to {}ms. Shorten the strip or split it \
                     across controllers for a smoother effect.",
                    budget.bytes_per_frame, budget.link_max_fps, budget.pace_ms
                );
            } else {
                info!(
                    "[ambilight-worker] serial budget — leds={total_leds} profile={profile:?} chip={chip_type:?} \
                     bytes_per_frame={} link_max_fps={:.1} send_interval={}ms clamped={}",
                    budget.bytes_per_frame,
                    budget.link_max_fps,
                    budget.requested_ms.max(budget.pace_ms),
                    budget.exceeds_link_budget()
                );
            }
            (budget.into_quality_config(), Some(budget))
        }
        Some(UsbOutputPlan::Wled(_)) => {
            // No baud budget to clamp against -- let capture-cost pacing
            // govern the rate via the plain defaults (~60 fps target).
            info!("[ambilight-worker] wled sink — unconstrained by a serial link budget");
            (RuntimeQualityConfig::default(), None)
        }
        None => {
            // Hue-only path. Bridge enforces 50 ms minimum (20 Hz); target
            // ~25 FPS capture to stay just above the send rate without
            // flooding the queue.
            let config = RuntimeQualityConfig {
                base_interval_ms: 40,
                min_interval_ms: 30,
                max_interval_ms: 100,
                ..RuntimeQualityConfig::default()
            };
            (config, None)
        }
    }
}

/// A strip is fed at 30 Hz — more than Hue's 20 Hz floor can use, and enough
/// for the strip's own glide between frames — but always slower than its link
/// takes one. Hue alone gets its floor. See
/// docs/architecture/capture-and-pipeline.md, "Capture rate follows the output
/// plan".
const STRIP_CAPTURE_INTERVAL: Duration = Duration::from_millis(33);

/// A serial strip's capture runs this much slower than its writer, so a frame that
/// once found the wire busy finds it free a little sooner each time. At the same
/// pace every frame would wait as long as the first one happened to.
const CAPTURE_MARGIN_MS: u64 = 1;

/// How one strip limits the capture rate: a serial link by the pace of its writer, a WLED or a
/// preview-only strip not at all past the strip rate.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum StripRate {
    Wire { pace_ms: u64 },
    Unpaced,
}

/// One capture feeds every strip, so it runs at the fastest strip's pace — never above the strip
/// rate, never below Hue's floor — and a slower strip skips frames at its own send gate instead of
/// holding the others back. No strip at all is Hue alone at its default.
pub(super) fn capture_interval_for(strips: &[StripRate]) -> Duration {
    strips
        .iter()
        .map(|rate| match rate {
            StripRate::Wire { pace_ms } => {
                Duration::from_millis(*pace_ms + CAPTURE_MARGIN_MS).max(STRIP_CAPTURE_INTERVAL)
            }
            StripRate::Unpaced => STRIP_CAPTURE_INTERVAL,
        })
        .min()
        .map_or(DEFAULT_CAPTURE_INTERVAL, |fastest| {
            fastest.min(DEFAULT_CAPTURE_INTERVAL)
        })
}
