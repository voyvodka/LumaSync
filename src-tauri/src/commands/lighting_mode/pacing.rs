//! How fast the worker captures and sends: the serial link's send budget, the
//! adaptive send gate, and the capture interval that follows the output plan.

use std::time::{Duration, Instant};

use log::{info, warn};

use super::output_profile::OutputLimits;
use super::schedule::{Turn, REST_REFRESH};
use super::usb_output::UsbOutputPlan;
use crate::commands::ambilight_capture::DEFAULT_CAPTURE_INTERVAL;
use crate::commands::led_output::{
    derive_base_interval_ms_for, frame_wire_bytes, frame_wire_time_ms, link_max_fps, link_pacing,
    wire::SHOWS_A_LED_IN, StripWire, WirePixelLayout,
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

    #[cfg(test)]
    pub(super) fn current_send_interval(&self) -> Duration {
        self.controller.current_send_interval()
    }

    pub(super) fn next_send_at(&self, now: Instant) -> Instant {
        self.controller.next_send_at(now)
    }

    fn sent_early(&mut self, now: Instant) {
        self.controller.sent_early(now);
    }
}

/// What a frame that lights the first `lit` LEDs takes over the wire, and the strip the time to show.
fn frame_leds(plan: &UsbOutputPlan, lit: u16, wire: StripWire) -> u16 {
    let length = plan.run_of(usize::from(lit), wire.tape).length;
    u16::try_from(length).unwrap_or(u16::MAX)
}

/// One strip's place in the schedule: when it is served, over which link, and how its sends went.
pub(super) struct StripPace {
    gate: AmbilightWorkerQualityState,
    /// `None` for WLED, which rides no serial link, and for a strip whose length is only assumed.
    link: Option<SerialLink>,
    limits: OutputLimits,
    /// A new picture has come that this strip was not sent anything of.
    fresh: bool,
    /// How soon after the last send a new picture may go, ahead of the beat. `None` where a packet
    /// ahead of it would only wait for the wire.
    fresh_gap: Option<Duration>,
    sent_at: Option<Instant>,
    /// How often the colours it came to rest on still go out at its beat.
    finals_left: u32,
    /// This output step's send time, for its gate's cost on a new frame.
    pub(super) send_ms: f32,
    pub(super) sent: u32,
    pub(super) failed: u32,
}

impl StripPace {
    pub(super) fn of(plan: &UsbOutputPlan, lit: u16, wire: StripWire) -> Self {
        let total_leds = frame_leds(plan, lit, wire);
        // Deliberately gated on the budget, not on the plan -- a WLED-only
        // session must report `link_max_fps: 0.0` / unconstrained, the same as
        // a Hue-only session (see contract note on `RuntimeTelemetrySnapshot`).
        let (config, budget) = resolve_quality_config(&Some(plan.clone()), total_leds, wire);
        let closest = Duration::from_millis(config.closest_ms);
        let fresh_gap = budget
            .is_none()
            .then(|| closest.max(SHOWS_A_LED_IN * u32::from(total_leds)));
        Self {
            limits: OutputLimits {
                interval: Duration::from_millis(config.base_interval_ms),
                min_gap: fresh_gap.unwrap_or(closest),
                refresh: REST_REFRESH,
                delay: Duration::ZERO,
            },
            fresh: false,
            fresh_gap,
            sent_at: None,
            finals_left: FINAL_SENDS,
            gate: AmbilightWorkerQualityState::new(config),
            link: budget.map(SerialSendBudget::link),
            send_ms: 0.0,
            sent: 0,
            failed: 0,
        }
    }

    /// Nobody has counted this strip, so what its link carries is told to nobody: "shorten the strip" would be
    /// said of LEDs it may not have.
    pub(super) fn of_assumed_length(mut self) -> Self {
        self.link = None;
        self
    }

    pub(super) fn limits(&self) -> OutputLimits {
        self.limits
    }

    pub(super) fn link(&self) -> Option<SerialLink> {
        self.link
    }

    /// The screen has changed, and this strip shows none of it yet.
    pub(super) fn note_new_picture(&mut self) {
        self.fresh = true;
    }

    /// When its next turn comes, `now` before the first.
    pub(super) fn due(&self, now: Instant) -> Instant {
        let beat = self.gate.next_send_at(now);
        match (self.fresh, self.fresh_gap, self.sent_at) {
            (true, Some(gap), Some(sent_at)) => beat.min(sent_at + gap),
            _ => beat,
        }
    }

    /// `true` when its turn has come, which is then taken.
    pub(super) fn take_turn(&mut self, now: Instant) -> bool {
        if now < self.due(now) {
            return false;
        }
        if !self.gate.should_send_now(now) {
            self.gate.sent_early(now);
        }
        self.fresh = false;
        self.sent_at = Some(now);
        true
    }

    /// What this strip is sent has changed, or is about to.
    pub(super) fn stir(&mut self) {
        self.finals_left = FINAL_SENDS;
    }

    /// It has been sent the colours it rests on often enough. Only while nothing moves does it wait
    /// for the refresh then.
    pub(super) fn is_quiet(&self) -> bool {
        self.finals_left == 0
    }

    /// `take_turn` on a step of the running loop, where a strip at rest is served with all others.
    pub(super) fn serve(&mut self, now: Instant, turn: Turn) -> bool {
        if turn.rests && self.is_quiet() && !turn.refreshes {
            return false;
        }
        let due = self.take_turn(now);
        if due && turn.rests {
            self.finals_left = self.finals_left.saturating_sub(1);
        }
        due
    }

    pub(super) fn note_cost(&mut self, capture_ms: f32, send_ms: f32) {
        self.gate.observe_capture_and_send_cost(capture_ms, send_ms);
    }

    pub(super) fn cost_ms(&self) -> f32 {
        self.gate.observed_cost_ms()
    }
}

/// WLED is spoken to over UDP, and one lost packet must not leave a strip beside the colour it rests
/// on.
const FINAL_SENDS: u32 = 3;

/// Below this many frames per second the ambient effect visibly steps, so the
/// serial budget is worth surfacing rather than silently absorbing.
const LINK_CONSTRAINED_FPS: f32 = 30.0;

/// How far a late wake may bring the next packet closer than the writer's pace.
/// The writer holds that packet back until the wire is free, so the lateness is
/// made up there instead of being added to every interval.
const WRITER_SLOT_WAIT_MS: u64 = 3;

/// Send budget of one calibrated strip at the speed of its link.
///
/// Exists so the clamp arithmetic is unit-testable away from the worker.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct SerialSendBudget {
    /// Total on-wire size of one frame, header included.
    pub(super) bytes_per_frame: usize,
    /// Interval the LED-count heuristic asks for, before the physical clamp.
    pub(super) requested_ms: u64,
    /// Time one frame keeps the link and its board busy — the hard floor.
    pub(super) wire_ms: u64,
    /// What the serial writer leaves between two frames, rounded up. A strip
    /// sent faster than this has every packet wait a little longer for the
    /// writer than the one before, up to a whole interval.
    pub(super) pace_ms: u64,
    pub(super) link_max_fps: f32,
    pub(super) baud: u32,
}

/// What the telemetry says of one strip's serial link, as one value: the frames it carries and the
/// speed they are carried at are always the same strip's.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct SerialLink {
    pub(super) max_fps: f32,
    /// It holds the effect back (`is_link_constrained`).
    pub(super) constrained: bool,
    pub(super) baud: u32,
}

impl SerialSendBudget {
    pub(super) fn link(self) -> SerialLink {
        SerialLink {
            max_fps: self.link_max_fps,
            constrained: self.is_link_constrained(),
            baud: self.baud,
        }
    }

    pub(super) fn for_strip(total_leds: u16, wire: StripWire) -> Self {
        let bytes_per_pixel =
            WirePixelLayout::for_output(wire.profile, wire.chip).bytes_per_pixel();
        let bytes_per_frame = frame_wire_bytes(total_leds, bytes_per_pixel);
        Self {
            bytes_per_frame,
            requested_ms: derive_base_interval_ms_for(total_leds, bytes_per_pixel, wire.baud)
                as u64,
            wire_ms: frame_wire_time_ms(total_leds, bytes_per_pixel, wire.baud),
            pace_ms: link_pacing(bytes_per_frame, wire.baud)
                .as_micros()
                .div_ceil(1000) as u64,
            link_max_fps: link_max_fps(total_leds, bytes_per_pixel, wire.baud),
            baud: wire.baud,
        }
    }

    /// True when the LED-count heuristic asks for a rate the link cannot carry.
    /// Holds even for a 1 ms shortfall, so it drives the clamp, not the log.
    pub(super) fn exceeds_link_budget(self) -> bool {
        self.requested_ms < self.wire_ms
    }

    /// True when the strip is long enough that its link materially degrades
    /// the effect — worth telling the user about, unlike a 1 ms rounding clamp.
    /// At 115 200 baud ~126 LEDs on GRB, ~94 on RGBW.
    pub(super) fn is_link_constrained(self) -> bool {
        self.link_max_fps < LINK_CONSTRAINED_FPS
    }

    pub(super) fn into_quality_config(self) -> RuntimeQualityConfig {
        // `pace_ms` pins every bound: the 10 fps floor in the derive helper and
        // the 80 ms default cap each breach the budget on a long strip.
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
/// real serial link is bound by a budget; WLED rides UDP and
/// gets the same capture-paced defaults as a Hue-only session, and the
/// returned `SerialSendBudget` is `None` in both non-serial cases so the
/// caller's telemetry `link_max_fps` stays at its `0.0` "no serial link"
/// default.
pub(super) fn resolve_quality_config(
    usb_plan: &Option<UsbOutputPlan>,
    total_leds: u16,
    wire: StripWire,
) -> (RuntimeQualityConfig, Option<SerialSendBudget>) {
    match usb_plan {
        Some(UsbOutputPlan::Serial(_)) => {
            let budget = SerialSendBudget::for_strip(total_leds, wire);
            let StripWire {
                profile,
                chip,
                baud,
                ..
            } = wire;
            if budget.is_link_constrained() {
                warn!(
                    "[ambilight-worker] strip exceeds the {baud}-baud budget — \
                     leds={total_leds} profile={profile:?} chip={chip:?} bytes_per_frame={} \
                     link_max_fps={:.1} (below {LINK_CONSTRAINED_FPS:.0}); \
                     send interval clamped to {}ms. Shorten the strip or split it \
                     across controllers for a smoother effect.",
                    budget.bytes_per_frame, budget.link_max_fps, budget.pace_ms
                );
            } else {
                info!(
                    "[ambilight-worker] serial budget — baud={baud} leds={total_leds} profile={profile:?} chip={chip:?} \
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
/// for the strip's own glide between frames — but never faster than its link
/// takes a frame. Hue alone gets its floor. See
/// docs/architecture/capture-and-pipeline.md, "Capture rate follows the output
/// plan".
const STRIP_CAPTURE_INTERVAL: Duration = Duration::from_millis(33);

/// How one strip limits the capture rate: a serial link by the time a frame takes on the wire, a
/// WLED or a preview-only strip not at all past the strip rate.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum StripRate {
    Wire { wire_ms: u64 },
    Unpaced,
}

impl StripRate {
    pub(super) fn of(plan: &UsbOutputPlan, lit: u16, wire: StripWire) -> Self {
        match plan {
            UsbOutputPlan::Serial(_) => Self::Wire {
                wire_ms: SerialSendBudget::for_strip(frame_leds(plan, lit, wire), wire).wire_ms,
            },
            UsbOutputPlan::Wled(_) => Self::Unpaced,
        }
    }
}

/// One capture feeds every strip, so it runs at the fastest strip's pace — never above the strip
/// rate, never below Hue's floor — and a slower strip skips frames at its own send gate instead of
/// holding the others back. No strip at all is Hue alone at its default.
pub(super) fn capture_interval_for(strips: &[StripRate]) -> Duration {
    strips
        .iter()
        .map(|rate| match rate {
            StripRate::Wire { wire_ms } => {
                Duration::from_millis(*wire_ms).max(STRIP_CAPTURE_INTERVAL)
            }
            StripRate::Unpaced => STRIP_CAPTURE_INTERVAL,
        })
        .min()
        .map_or(DEFAULT_CAPTURE_INTERVAL, |fastest| {
            fastest.min(DEFAULT_CAPTURE_INTERVAL)
        })
}
