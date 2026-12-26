//! The latency scene's measurement: pipeline delay, from the moment a frame
//! was captured to the moment the last byte of the output that carries it is
//! out. The scene flips the screen between black and white; a frame on the far
//! side of a flip starts a sample, and the first send of it ends one: with the
//! lights held back that is not the first after it. What
//! the strip then does with the bytes, and the display's own delay, are not in
//! it.

use std::collections::VecDeque;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::commands::ambilight_capture::CapturedFrame;

/// `LatencyResult` in `src/shared/contracts/onScreen.ts`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LatencyResult {
    /// The newest samples, oldest first, in milliseconds.
    pub samples_ms: Vec<f32>,
    pub median_ms: f32,
    /// Flips that reached no output in time, or were overtaken by the next.
    pub dropped: u32,
}

/// Hands a new result to the session on the screen; without the Tauri runtime type.
pub type LatencySink = Arc<dyn Fn(&LatencyResult) + Send + Sync>;

/// Samples kept for the median: a few seconds of flips.
const KEPT: usize = 15;
/// Above this a frame reads as the white half of the scene, below `DARK` as the
/// black; between, a transition caught mid-way, which decides nothing.
const BRIGHT: f32 = 0.6;
const DARK: f32 = 0.25;
/// A flip whose send has not come so long after it was due was lost, not slow.
const LOST_AFTER: Duration = Duration::from_millis(500);

/// A flip on its way: when it was captured, and when the lights are to show it.
#[derive(Clone, Copy)]
struct Flip {
    captured_at: Instant,
    due_at: Instant,
}

#[derive(Default)]
pub(super) struct LatencyMeter {
    lit: Option<bool>,
    pending: Option<Flip>,
    /// The flip a link is still carrying.
    on_the_wire: Option<Flip>,
    samples: VecDeque<f32>,
    dropped: u32,
}

impl LatencyMeter {
    /// A newly captured frame at `level` (0..1 mean light). The first frame
    /// only says where the scene is; each change after it starts a sample.
    /// The lights show it `held_back` later.
    pub(super) fn observe_frame(&mut self, level: f32, captured_at: Instant, held_back: Duration) {
        let lit = if level >= BRIGHT {
            true
        } else if level <= DARK {
            false
        } else {
            return;
        };
        let previous = self.lit.replace(lit);
        if previous.is_none() || previous == Some(lit) {
            return;
        }
        let flip = Flip {
            captured_at,
            due_at: captured_at + held_back,
        };
        if self.pending.replace(flip).is_some() {
            self.dropped += 1;
        }
    }

    /// An output went out at `sent_at`. `Some` when that ended a sample.
    pub(super) fn observe_sent(&mut self, sent_at: Instant) -> Option<LatencyResult> {
        let flip = self.pending.take_if(|flip| flip.due_at <= sent_at)?;
        Some(self.sample(flip, sent_at))
    }

    /// An output was handed to a link that is not done with it. `true` when that carries a flip, and
    /// `observe_last_byte` ends its sample.
    pub(super) fn observe_queued(&mut self, at: Instant) -> bool {
        let Some(flip) = self.pending.take_if(|flip| flip.due_at <= at) else {
            return false;
        };
        if self.on_the_wire.replace(flip).is_some() {
            self.dropped += 1;
        }
        true
    }

    pub(super) fn observe_last_byte(&mut self, at: Instant) -> Option<LatencyResult> {
        let flip = self.on_the_wire.take()?;
        Some(self.sample(flip, at))
    }

    fn sample(&mut self, flip: Flip, out_at: Instant) -> LatencyResult {
        let delay = out_at.saturating_duration_since(flip.captured_at);
        if out_at.saturating_duration_since(flip.due_at) > LOST_AFTER {
            self.dropped += 1;
        } else {
            if self.samples.len() == KEPT {
                self.samples.pop_front();
            }
            self.samples.push_back(delay.as_secs_f32() * 1000.0);
        }
        self.result()
    }

    fn result(&self) -> LatencyResult {
        let mut sorted: Vec<f32> = self.samples.iter().copied().collect();
        sorted.sort_by(f32::total_cmp);
        let median_ms = match sorted.len() {
            0 => 0.0,
            n if n % 2 == 1 => sorted[n / 2],
            n => (sorted[n / 2 - 1] + sorted[n / 2]) / 2.0,
        };
        LatencyResult {
            samples_ms: self.samples.iter().copied().collect(),
            median_ms,
            dropped: self.dropped,
        }
    }
}

/// The frame's mean light, 0..1, from a sparse grid: a flip is the whole
/// screen, so a thousand pixels say as much as all of them.
pub(super) fn frame_level(frame: &CapturedFrame) -> f32 {
    let pixels = &frame.pixels_rgb;
    if pixels.is_empty() {
        return 0.0;
    }
    let step = (pixels.len() / 1024).max(1);
    let (sum, count) = pixels
        .iter()
        .step_by(step)
        .fold((0u64, 0u64), |(sum, count), [r, g, b]| {
            (
                sum + u64::from(*r) + u64::from(*g) + u64::from(*b),
                count + 1,
            )
        });
    sum as f32 / (count as f32 * 3.0 * 255.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn a_flip_followed_by_a_send_is_one_sample() {
        let t0 = Instant::now();
        let mut meter = LatencyMeter::default();
        meter.observe_frame(0.0, t0, Duration::ZERO);
        assert_eq!(meter.observe_sent(t0 + ms(5)), None, "no flip yet");

        meter.observe_frame(1.0, t0 + ms(500), Duration::ZERO);
        let result = meter.observe_sent(t0 + ms(523)).expect("a sample");

        assert_eq!(result.samples_ms.len(), 1);
        assert!((result.median_ms - 23.0).abs() < 0.01);
        assert_eq!(result.dropped, 0);
        assert_eq!(meter.observe_sent(t0 + ms(540)), None, "one send ends it");
    }

    #[test]
    fn a_flip_on_a_link_ends_with_its_last_byte_whatever_comes_after_it() {
        let t0 = Instant::now();
        let mut meter = LatencyMeter::default();
        meter.observe_frame(0.0, t0, Duration::ZERO);
        assert!(!meter.observe_queued(t0), "no flip yet");
        meter.observe_frame(1.0, t0 + ms(500), Duration::ZERO);
        assert!(meter.observe_queued(t0 + ms(510)));
        assert!(
            !meter.observe_queued(t0 + ms(520)),
            "the next packet carries no flip"
        );
        meter.observe_frame(0.0, t0 + ms(560), Duration::ZERO);

        let result = meter.observe_last_byte(t0 + ms(543)).expect("a sample");

        assert!((result.median_ms - 43.0).abs() < 0.01);
        let result = meter.observe_sent(t0 + ms(570)).expect("the next flip's");
        assert!((result.samples_ms[1] - 10.0).abs() < 0.01);
        assert_eq!(result.dropped, 0);
    }

    /// The strip goes on getting the old colours until then, and a rest sends them too.
    #[test]
    fn a_flip_that_is_held_back_ends_with_the_first_send_it_is_in() {
        let t0 = Instant::now();
        let mut meter = LatencyMeter::default();
        meter.observe_frame(0.0, t0, ms(120));
        meter.observe_frame(1.0, t0 + ms(500), ms(120));
        assert_eq!(meter.observe_sent(t0 + ms(510)), None);
        assert!(!meter.observe_queued(t0 + ms(619)));

        let result = meter.observe_sent(t0 + ms(640)).expect("a sample");

        assert!((result.median_ms - 140.0).abs() < 0.01);
        assert_eq!(result.dropped, 0);
    }

    #[test]
    fn a_mid_transition_frame_decides_nothing() {
        let t0 = Instant::now();
        let mut meter = LatencyMeter::default();
        meter.observe_frame(0.0, t0, Duration::ZERO);
        meter.observe_frame(0.45, t0 + ms(500), Duration::ZERO);
        assert_eq!(meter.observe_sent(t0 + ms(510)), None);
        meter.observe_frame(0.9, t0 + ms(533), Duration::ZERO);
        let result = meter.observe_sent(t0 + ms(550)).expect("a sample");
        assert!((result.median_ms - 17.0).abs() < 0.01);
    }

    #[test]
    fn a_flip_overtaken_or_sent_too_late_is_dropped() {
        let t0 = Instant::now();
        let mut meter = LatencyMeter::default();
        meter.observe_frame(0.0, t0, Duration::ZERO);
        meter.observe_frame(1.0, t0 + ms(500), Duration::ZERO);
        meter.observe_frame(0.0, t0 + ms(1000), Duration::ZERO);
        let late = meter.observe_sent(t0 + ms(1600)).expect("an answer");
        assert_eq!(late.dropped, 2);
        assert!(late.samples_ms.is_empty());
    }

    #[test]
    fn the_median_keeps_the_newest_samples() {
        let t0 = Instant::now();
        let mut meter = LatencyMeter::default();
        meter.observe_frame(0.0, t0, Duration::ZERO);
        let mut last = None;
        for i in 0..20u64 {
            let at = t0 + ms(500 * (i + 1));
            meter.observe_frame(if i % 2 == 0 { 1.0 } else { 0.0 }, at, Duration::ZERO);
            last = meter.observe_sent(at + ms(10 + i));
        }
        let result = last.expect("samples");
        assert_eq!(result.samples_ms.len(), KEPT);
        assert!(
            (result.samples_ms[0] - 15.0).abs() < 0.01,
            "the oldest five are gone"
        );
        assert!((result.median_ms - 22.0).abs() < 0.01);
    }

    #[test]
    fn the_level_of_a_white_frame_is_one_and_of_a_black_zero() {
        let white = CapturedFrame::new(64, 40, vec![[255, 255, 255]; 64 * 40]);
        let black = CapturedFrame::new(64, 40, vec![[0, 0, 0]; 64 * 40]);
        assert!((frame_level(&white) - 1.0).abs() < 1e-6);
        assert!(frame_level(&black).abs() < 1e-6);
    }
}
