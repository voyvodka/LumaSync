use std::time::{Duration, Instant};

#[derive(Clone, Debug)]
pub struct RuntimeQualityConfig {
    pub base_interval_ms: u64,
    pub min_interval_ms: u64,
    pub max_interval_ms: u64,
    /// The least time between two sends when a late wake put the first off.
    pub closest_ms: u64,
    pub pressure_ewma_alpha: f32,
}

impl Default for RuntimeQualityConfig {
    fn default() -> Self {
        Self {
            base_interval_ms: 16,
            min_interval_ms: 8,
            max_interval_ms: 80,
            closest_ms: 8,
            pressure_ewma_alpha: 0.25,
        }
    }
}

/// When something sent over and over is due again. The next turn is counted
/// from when this one was due, not from when a late wake got to it: counted
/// from the wake, any wake less late than the one before finds its turn a hair
/// away and loses a whole interval. See docs/architecture/capture-and-pipeline.md,
/// "Every output has its own beat".
#[derive(Debug, Default)]
pub struct SendBeat {
    due: Option<Instant>,
}

impl SendBeat {
    /// When the next turn comes, `now` before the first.
    pub fn due(&self, now: Instant) -> Instant {
        self.due.unwrap_or(now)
    }

    /// `true` when the turn has come, which is then taken. `closest` is the
    /// least time to the next one, for a turn taken late.
    pub fn take(&mut self, now: Instant, interval: Duration, closest: Duration) -> bool {
        let due = self.due(now);
        if now < due {
            return false;
        }
        self.due = Some((due + interval).max(now + closest));
        true
    }

    /// Sent out of turn: the next one is an interval away.
    pub fn restart(&mut self, now: Instant, interval: Duration) {
        self.due = Some(now + interval);
    }
}

#[derive(Debug)]
pub struct RuntimeQualityController {
    config: RuntimeQualityConfig,
    observed_cost_ewma_ms: Option<f32>,
    beat: SendBeat,
}

impl RuntimeQualityController {
    pub fn new(config: RuntimeQualityConfig) -> Self {
        Self {
            config,
            observed_cost_ewma_ms: None,
            beat: SendBeat::default(),
        }
    }

    pub fn observe_timing(&mut self, capture_ms: f32, send_ms: f32) {
        let sample_cost = (capture_ms + send_ms).max(0.0);
        let ewma_alpha = self.config.pressure_ewma_alpha.clamp(0.0, 1.0);

        self.observed_cost_ewma_ms = Some(match self.observed_cost_ewma_ms {
            Some(previous) => (ewma_alpha * sample_cost) + ((1.0 - ewma_alpha) * previous),
            None => sample_cost,
        });
    }

    pub fn current_send_interval(&self) -> Duration {
        let base_interval_ms = self.config.base_interval_ms.max(1);
        let min_interval_ms = self.config.min_interval_ms.max(1);
        let max_interval_ms = self.config.max_interval_ms.max(min_interval_ms);

        let adaptive_ms = match self.observed_cost_ewma_ms {
            Some(observed) if observed > 0.0 => {
                let pressure_ratio = (observed / base_interval_ms as f32).max(1.0);
                (base_interval_ms as f32 * pressure_ratio).round() as u64
            }
            _ => base_interval_ms,
        };

        Duration::from_millis(adaptive_ms.clamp(min_interval_ms, max_interval_ms))
    }

    /// Current smoothed capture+send cost in milliseconds. Returns 0.0 before
    /// the first observation lands.
    pub fn observed_cost_ms(&self) -> f32 {
        self.observed_cost_ewma_ms.unwrap_or(0.0)
    }

    pub fn should_send_now(&mut self, now: Instant) -> bool {
        let interval = self.current_send_interval();
        let closest = Duration::from_millis(self.config.closest_ms);
        self.beat.take(now, interval, closest)
    }

    /// Sent before its turn, which is then an interval away.
    pub fn sent_early(&mut self, now: Instant) {
        self.beat.restart(now, self.current_send_interval());
    }

    pub fn next_send_at(&self, now: Instant) -> Instant {
        self.beat.due(now)
    }
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::{RuntimeQualityConfig, RuntimeQualityController, SendBeat};

    const BEAT: Duration = Duration::from_millis(16);
    const CLOSEST: Duration = Duration::from_millis(8);

    #[test]
    fn a_wake_less_late_than_the_one_before_still_finds_its_turn() {
        let start = Instant::now();
        let mut beat = SendBeat::default();
        for (turn, late_us) in [0, 300, 100, 2_900, 0].into_iter().enumerate() {
            let now = start + BEAT * turn as u32 + Duration::from_micros(late_us);
            assert!(beat.take(now, BEAT, CLOSEST), "turn {turn}");
            assert_eq!(beat.due(now), start + BEAT * (turn as u32 + 1));
        }
    }

    #[test]
    fn a_long_stall_is_followed_by_one_turn_and_not_by_all_it_missed() {
        let start = Instant::now();
        let mut beat = SendBeat::default();
        assert!(beat.take(start, BEAT, CLOSEST));
        let late = start + Duration::from_millis(200);
        assert!(beat.take(late, BEAT, CLOSEST));
        assert!(!beat.take(late + Duration::from_millis(7), BEAT, CLOSEST));
        assert!(beat.take(late + CLOSEST, BEAT, CLOSEST));
        assert_eq!(beat.due(late), late + CLOSEST + BEAT);
    }

    #[test]
    fn adapts_interval_under_pressure() {
        let mut controller = RuntimeQualityController::new(RuntimeQualityConfig {
            base_interval_ms: 16,
            min_interval_ms: 8,
            max_interval_ms: 64,
            closest_ms: 8,
            pressure_ewma_alpha: 1.0,
        });

        let base_interval = controller.current_send_interval();
        assert_eq!(base_interval.as_millis(), 16);

        controller.observe_timing(36.0, 20.0);

        let adapted_interval = controller.current_send_interval();
        assert!(adapted_interval > base_interval);
        assert!(adapted_interval.as_millis() <= 64);
    }
}
