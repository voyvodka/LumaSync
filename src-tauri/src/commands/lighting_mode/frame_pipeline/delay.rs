//! What was analysed and is not shown yet, for a screen that shows its picture later than the lights
//! get theirs.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use crate::commands::lighting_mode::smoothing::Pace;

/// Where one frame sends every light, and how fast: a cut held back hurries the lights when it is
/// shown and not before.
pub(super) struct Aim {
    seq: u64,
    captured_at: Instant,
    /// By stage; empty for one that is to stay where it is.
    pub(super) lights: Vec<Vec<[f32; 3]>>,
    pub(super) pace: Pace,
    pub(super) hurry: f32,
    /// Since the frame before it.
    pub(super) since: Duration,
}

/// Frames waiting at most: more than 300 ms of them at 60 a second. Past it the oldest is shown early.
const LONGEST: usize = 24;

/// The aims of the frames still held back, the oldest first. An aim that is through is kept to be filled
/// again.
#[derive(Default)]
pub(super) struct DelayLine {
    waiting: VecDeque<Aim>,
    spare: Vec<Aim>,
}

impl DelayLine {
    /// Holds back what `fill` writes for the frame `seq`. A frame analysed again, for a setting that
    /// moved, takes the place of what was waiting of it: one more instead would push a frame out. One
    /// that is looked at again later, on a screen that stands still, has a time of its own.
    pub(super) fn put(
        &mut self,
        (seq, captured_at): (u64, Instant),
        (pace, hurry, since): (Pace, f32, Duration),
        fill: impl FnOnce(&mut Aim),
    ) {
        if let Some(waiting) = self
            .waiting
            .back_mut()
            .filter(|aim| (aim.seq, aim.captured_at) == (seq, captured_at))
        {
            waiting.pace = pace;
            waiting.hurry = waiting.hurry.max(hurry);
            fill(waiting);
            return;
        }
        let mut aim = self.spare.pop().unwrap_or_else(|| Aim {
            seq,
            captured_at,
            lights: Vec::new(),
            pace,
            hurry,
            since,
        });
        (aim.seq, aim.captured_at) = (seq, captured_at);
        (aim.pace, aim.hurry, aim.since) = (pace, hurry, since);
        fill(&mut aim);
        self.waiting.push_back(aim);
    }

    /// When the oldest is to be shown.
    pub(super) fn next_due(&self, delay: Duration) -> Option<Instant> {
        self.waiting.front().map(|aim| aim.captured_at + delay)
    }

    /// The oldest one due by `now`, and when it was. Give it back with `through`.
    pub(super) fn take_due(&mut self, delay: Duration, now: Instant) -> Option<(Instant, Aim)> {
        let due = self.next_due(delay)?;
        if due > now && self.waiting.len() <= LONGEST {
            return None;
        }
        self.waiting.pop_front().map(|aim| (due.min(now), aim))
    }

    pub(super) fn through(&mut self, aim: Aim) {
        self.spare.push(aim);
    }

    /// A stage's zones are others now: what waits for the ones before is for none of them.
    pub(super) fn forget(&mut self, stage: usize) {
        let waiting = self.waiting.iter_mut();
        waiting.for_each(|aim| aim.lights[stage].clear());
    }

    pub(super) fn is_empty(&self) -> bool {
        self.waiting.is_empty()
    }
}
