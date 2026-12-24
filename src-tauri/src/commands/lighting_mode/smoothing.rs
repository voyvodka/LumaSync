//! Time-based smoothing, shared by every sink. A step is derived from the time
//! elapsed since the last one, so a preset responds the same at any loop rate
//! and whatever outputs the worker drives —
//! docs/architecture/capture-and-pipeline.md, "Smoothing is time-based".

use std::time::Duration;

use crate::commands::led_output::correction::oklab::{oklab_of_lights, Oklab};

/// The cadence the smoothing presets and the scene stage's per-frame rates were
/// tuned at: the Hue-only worker loop, ~25 Hz.
pub(crate) const SMOOTHING_REFERENCE_INTERVAL: Duration = Duration::from_millis(40);

fn reference_steps(dt: Duration) -> f32 {
    dt.as_secs_f32() / SMOOTHING_REFERENCE_INTERVAL.as_secs_f32()
}

/// Time constant for a preset coefficient `a`: `T·(1 − a)/a`, the lag behind a
/// steady ramp of the per-frame EWMA `a` at the reference cadence `T`, so the
/// lights trail moving content by what they did before. `None` is no smoothing.
pub(crate) fn smoothing_tau(alpha_at_reference: f32) -> Option<Duration> {
    let a = alpha_at_reference.clamp(0.0, 1.0);
    if a >= 1.0 {
        return None;
    }
    let a = a.max(1e-3);
    Some(SMOOTHING_REFERENCE_INTERVAL.mul_f32((1.0 - a) / a))
}

/// How fast lights go to where a picture puts them: how fast at rest, and how fast at a cut.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Pace {
    /// At once: nothing is smoothed.
    AtOnce,
    /// `1/τ` at a cut, a second, and the logarithm of how many times longer τ is at rest.
    Eased { fast: f32, spread: f32 },
}

impl Pace {
    /// One speed whatever happens in the picture.
    pub(crate) fn steady(alpha_at_reference: f32) -> Self {
        smoothing_tau(alpha_at_reference).map_or(Self::AtOnce, |tau| Self::Eased {
            fast: 1.0 / tau.as_secs_f32(),
            spread: 0.0,
        })
    }

    /// A preset is the speed of a cut, `CUT_SHARE` of its time constant; a picture that stands gets
    /// the one of `REST_RATIO` of its coefficient.
    pub(crate) fn of_preset(alpha_at_reference: f32) -> Self {
        let tau = |alpha| {
            smoothing_tau(alpha)
                .unwrap_or(Duration::ZERO)
                .max(SHORTEST_EASE)
                .as_secs_f32()
        };
        let (slow, fast) = (
            tau(alpha_at_reference * REST_RATIO),
            tau(alpha_at_reference) * CUT_SHARE,
        );
        Self::Eased {
            fast: 1.0 / fast,
            spread: (slow / fast).ln(),
        }
    }

    /// No faster than an output that is served every `interval` can show: between two of its sends a
    /// quicker light would be there already, and every send a step.
    pub(crate) fn for_sends_every(self, interval: Duration) -> Self {
        let Self::Eased { fast, spread } = self else {
            return self;
        };
        let (at_a_cut, at_rest) = (1.0 / fast, spread.exp() / fast);
        let shortest = interval.as_secs_f32();
        if at_a_cut >= shortest {
            return self;
        }
        Self::Eased {
            fast: 1.0 / shortest,
            spread: (at_rest / shortest).max(1.0).ln(),
        }
    }

    /// `1/τ`, a second, at a hurry between 0 and 1, and nothing for no smoothing. The time constants are spaced evenly in ratio,
    /// so each step of hurry feels like the same change.
    #[inline(always)]
    pub(crate) fn rate(self, hurry: f32) -> f32 {
        match self {
            Self::AtOnce => 0.0,
            Self::Eased { fast, spread } => fast * decay((1.0 - hurry) * spread),
        }
    }
}

/// The coefficient of a picture that stands, as a share of the preset's.
const REST_RATIO: f32 = 0.3;

/// The presets were tuned on codes. Lightness goes evenly where the code of a cut to bright ran ahead,
/// and this much shorter it gets there when it did.
const CUT_SHARE: f32 = 0.94;

/// The raw smoothing value reaches 1, no smoothing; between that and the slow end there has to be a
/// ratio.
const SHORTEST_EASE: Duration = Duration::from_millis(1);

/// A per-frame EWMA rate tuned at the reference cadence, for a gap of `dt`:
/// `1 − (1 − r)^(dt/T)`. Exactly `r` at the reference gap.
pub(crate) fn rate_for_interval(rate_at_reference: f32, dt: Duration) -> f32 {
    let r = rate_at_reference.clamp(0.0, 1.0);
    if dt == SMOOTHING_REFERENCE_INTERVAL {
        return r;
    }
    1.0 - (1.0 - r).powf(reference_steps(dt))
}

/// A per-frame decay (`x *= 0.85`) tuned at the reference cadence, for `dt`.
pub(crate) fn retention_for_interval(retention_at_reference: f32, dt: Duration) -> f32 {
    retention_at_reference
        .clamp(0.0, 1.0)
        .powf(reference_steps(dt))
}

/// `e^-x` for `x` from 0 up, to a few parts in ten million. The library's is a call per value, and
/// here it is taken for every light on every output step.
#[inline(always)]
pub(crate) fn decay(x: f32) -> f32 {
    // Past this the result is nothing, and the bits below would not hold it.
    let doublings = (x * -std::f32::consts::LOG2_E).max(-120.0);
    let whole = (doublings - 0.5) as i32;
    let x = (doublings - whole as f32) * std::f32::consts::LN_2;
    let part = 1.0
        + x * (1.0
            + x * (1.0 / 2.0
                + x * (1.0 / 6.0 + x * (1.0 / 24.0 + x * (1.0 / 120.0 + x * (1.0 / 720.0))))));
    part * f32::from_bits(((whole + 127) as u32) << 23)
}

/// A light this close to its target, on every axis of Oklab, is there. An exponential never arrives by
/// itself, and this far off no output shows a difference: a fortieth of a byte step of a strip at
/// the bright end, where a step is smallest, and a few of Hue's 65,536.
const ARRIVED: f32 = 0.000_03;

/// How far a light has to go, as a distance in Oklab, for its speed to begin to rise and for it to be
/// all of the preset's. Compression noise stays under the first, and an object that comes to the edge
/// of the screen is over the second.
const NEAR: f32 = 0.04;
const FAR: f32 = 0.14;

/// What is left of a hurry one reference interval later: it comes at once and goes slowly, so a light
/// does not crawl the last part of a way it has run.
pub(crate) const HURRY_KEPT: f32 = 0.85;

pub(crate) fn smoothstep(lo: f32, hi: f32, x: f32) -> f32 {
    let t = ((x - lo) / (hi - lo)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// One exponential smoother per light, in Oklab: a filter on each channel of the
/// light makes a change of colour slower than one of lightness, and a dark one
/// slower than a bright one. Nothing here is rounded: a `u8` state stalled a few
/// levels short of the target at low alpha, and a `u8` target moved a fade in steps.
///
/// Each light has its own speed. One for all of them was the whole picture's, and a
/// flash in a corner is no change of the whole picture, so the lights beside it crawled.
///
/// The caller advances to the moment a new target arrives before setting it,
/// so the output at any instant depends on when targets arrived and nothing
/// else — not on how often `advance` was called in between.
#[derive(Debug, Default)]
pub(crate) struct TimeSmoother {
    state: Vec<Oklab>,
    target: Vec<Oklab>,
    /// How far from its target each light was found, 0 to 1, let go slowly.
    hurry: Vec<f32>,
    /// `1/τ` of each light, a second.
    rate: Vec<f32>,
    /// `Pace::AtOnce`: no speed is one.
    at_once: bool,
    /// How far ahead of the state its output is given it, in seconds.
    lead: f32,
    /// What of the way to its target each light goes in that time.
    lead_share: Vec<f32>,
    /// The state that far ahead.
    shown: Vec<Oklab>,
    /// Some light was still on its way at the last step, or was given a new target since.
    moving: bool,
}

impl TimeSmoother {
    /// For an output that shows what it is given for this long: it gets each light as it will be at the
    /// end of that and not as it was at the beginning. The state itself is no further.
    pub(crate) fn leading(lead: Duration) -> Self {
        Self {
            lead: lead.as_secs_f32(),
            ..Self::default()
        }
    }

    /// Start from `lights` with nothing left to move.
    pub(crate) fn seed(&mut self, lights: &[[f32; 3]]) {
        oklab_of_lights(lights, &mut self.target);
        self.state.clone_from(&self.target);
        self.hurry.clear();
        self.hurry.resize(lights.len(), 0.0);
        self.rate.clear();
        self.rate.resize(lights.len(), 0.0);
        self.lead_share.clear();
        self.lead_share.resize(lights.len(), 0.0);
        self.shown.clone_from(&self.state);
        self.moving = false;
    }

    /// A new frame's lights, and how fast to go there: `hurry` is the whole picture's, and a light far
    /// from its target takes its own where that is more. `since` is the time since the last frame. A
    /// different light count (another strip, an area switch) restarts from them rather than blending
    /// unrelated lights.
    pub(crate) fn aim(&mut self, lights: &[[f32; 3]], pace: Pace, hurry: f32, since: Duration) {
        if lights.len() != self.state.len() {
            self.seed(lights);
            return;
        }
        oklab_of_lights(lights, &mut self.target);
        self.moving |= self.state != self.target;
        self.at_once = pace == Pace::AtOnce;
        let kept = retention_for_interval(HURRY_KEPT, since);
        let ways = self.state.iter().zip(&self.target);
        let speeds = self.rate.iter_mut().zip(&mut self.lead_share);
        for (((Oklab(state), Oklab(target)), own), (rate, lead_share)) in
            ways.zip(&mut self.hurry).zip(speeds)
        {
            let left: [f32; 3] = std::array::from_fn(|c| target[c] - state[c]);
            let far = (left[0] * left[0] + left[1] * left[1] + left[2] * left[2]).sqrt();
            *own = (*own * kept).max(smoothstep(NEAR, FAR, far));
            *rate = pace.rate(own.max(hurry));
            *lead_share = 1.0 - decay(*rate * self.lead);
        }
    }

    /// Move towards the target by what `dt` is worth at each light's speed.
    pub(crate) fn advance(&mut self, dt: Duration) {
        self.step(dt);
        if self.lead > 0.0 {
            // Never past the target, whatever the lead: the share is at most all of the way.
            let ways = self.state.iter().zip(&self.target).zip(&self.lead_share);
            for (Oklab(shown), ((Oklab(state), Oklab(target)), share)) in
                self.shown.iter_mut().zip(ways)
            {
                *shown = std::array::from_fn(|c| state[c] + share * (target[c] - state[c]));
            }
        }
    }

    fn step(&mut self, dt: Duration) {
        if self.at_once {
            self.state.clone_from(&self.target);
            self.moving = false;
            return;
        }
        if dt.is_zero() {
            return;
        }
        let dt = dt.as_secs_f32();
        let ways = self.state.iter_mut().zip(&self.target);
        self.moving = false;
        for ((Oklab(state), Oklab(target)), &rate) in ways.zip(&self.rate) {
            let k = 1.0 - decay(rate * dt);
            for c in 0..3 {
                let left = target[c] - state[c];
                let there = left.abs() <= ARRIVED;
                state[c] = if there {
                    target[c]
                } else {
                    state[c] + k * left
                };
                self.moving |= !there;
            }
        }
    }

    /// Every light is on its target, and another step would change nothing.
    pub(crate) fn at_rest(&self) -> bool {
        !self.moving
    }

    pub(crate) fn state(&self) -> &[Oklab] {
        &self.state
    }

    /// What the output is given: the state, ahead by the lead.
    pub(crate) fn shown(&self) -> &[Oklab] {
        if self.lead > 0.0 {
            &self.shown
        } else {
            &self.state
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WHITE: [[f32; 3]; 1] = [[1.0; 3]];
    const BLACK: [[f32; 3]; 1] = [[0.0; 3]];
    const FRAME: Duration = Duration::from_millis(33);

    /// A black-to-white step held for `span`, advanced in `steps` equal steps.
    fn step_response(steps: u32, span: Duration, alpha: f32) -> f32 {
        let mut smoother = TimeSmoother::default();
        smoother.seed(&BLACK);
        smoother.aim(&WHITE, Pace::steady(alpha), 0.0, FRAME);
        for _ in 0..steps {
            smoother.advance(span / steps);
        }
        smoother.state()[0].0[0]
    }

    /// Review item 17: smoothing ran once per loop iteration, so the same
    /// preset moved faster with a USB strip on (a faster loop) than on Hue
    /// alone. Time-based, the response at a given moment is the same at 20,
    /// 25 and 60 Hz.
    #[test]
    fn the_response_is_the_same_at_20_25_and_60_hz() {
        let span = Duration::from_millis(200);
        for alpha in [0.105, 0.15, 0.35, 0.6] {
            let at_20 = step_response(4, span, alpha);
            let at_25 = step_response(5, span, alpha);
            let at_60 = step_response(12, span, alpha);
            for (hz, value) in [(25, at_25), (60, at_60)] {
                assert!(
                    (value - at_20).abs() < 0.000_04,
                    "alpha {alpha}: {value} at {hz} Hz vs {at_20} at 20 Hz"
                );
            }
            assert!(
                at_20 > 0.004 && at_20 < 1.0,
                "alpha {alpha} never moved or snapped"
            );
        }
    }

    /// The per-frame EWMA `a` at the 40 ms reference cadence trails a steady
    /// ramp by `40·(1 − a)/a` ms; the time-based filter trails it by the same,
    /// so a preset keeps the lag it had on the Hue-only loop.
    #[test]
    fn a_preset_keeps_the_ramp_lag_of_the_per_frame_filter() {
        for (alpha, lag_ms) in [(0.15, 226.7), (0.35, 74.3), (0.6, 26.7)] {
            let mut smoother = TimeSmoother::default();
            smoother.seed(&BLACK);
            smoother.aim(&BLACK, Pace::steady(alpha), 0.0, FRAME);
            // 0.0002 of lightness per ms, advanced a millisecond at a time.
            let step = Duration::from_millis(1);
            let mut level = 0.0f32;
            for _ in 0..3000 {
                smoother.advance(step);
                level += 0.0002;
                smoother.target[0] = Oklab([level; 3]);
            }
            let behind_ms = (level - smoother.state()[0].0[0]) / 0.0002;
            assert!(
                (behind_ms - lag_ms).abs() < 1.5,
                "alpha {alpha}: trails by {behind_ms} ms, expected {lag_ms}"
            );
        }
    }

    #[test]
    fn decay_is_the_exponential() {
        for n in 0..=4000 {
            let x = n as f32 * 0.005;
            let (is, should) = (decay(x), (-x).exp());
            assert!((is / should - 1.0).abs() < 5e-6, "{x}: {is} for {should}");
        }
        assert_eq!(decay(0.0), 1.0);
        for x in [90.0, 1e6, f32::INFINITY] {
            assert!((0.0..1e-30).contains(&decay(x)));
        }
    }

    #[test]
    fn no_smoothing_is_there_at_once() {
        let mut smoother = TimeSmoother::default();
        smoother.seed(&BLACK);
        smoother.aim(&WHITE, Pace::steady(1.0), 0.0, FRAME);
        smoother.advance(Duration::ZERO);
        assert_eq!(smoother.state(), WHITE.map(Oklab::of_light));
        assert!(smoother.at_rest());
    }

    #[test]
    fn the_reference_gap_is_the_tuned_rate() {
        assert_eq!(rate_for_interval(0.2, SMOOTHING_REFERENCE_INTERVAL), 0.2);
        assert_eq!(
            retention_for_interval(0.85, SMOOTHING_REFERENCE_INTERVAL),
            0.85
        );
    }

    /// The `u8` state this replaced rounded every step, and at the scene
    /// stage's floor (30 % of Moderate) it parked a few levels short of the
    /// target for good.
    #[test]
    fn a_low_alpha_reaches_the_target() {
        let mut smoother = TimeSmoother::default();
        smoother.seed(&[[0.95; 3]]);
        smoother.aim(&WHITE, Pace::steady(0.105), 0.0, FRAME);
        for _ in 0..200 {
            smoother.advance(SMOOTHING_REFERENCE_INTERVAL);
        }
        assert_eq!(smoother.state()[0], Oklab::of_light(WHITE[0]));
    }

    /// At rest only once the last step has put every light on its target, to the last bit: what the
    /// outputs were given then is what they would be given for ever.
    #[test]
    fn a_smoother_comes_to_rest_on_its_target() {
        for alpha in [0.105, 0.35, 0.6, 1.0] {
            let mut smoother = TimeSmoother::default();
            smoother.seed(&[[0.1; 3], [0.2, 0.3, 0.4]]);
            assert!(smoother.at_rest());
            let target = [[0.1; 3], [0.2, 0.8, 0.4]];
            smoother.aim(&target, Pace::of_preset(alpha), 0.0, FRAME);
            assert!(!smoother.at_rest(), "one light of the two has to move");
            let mut steps = 0;
            while !smoother.at_rest() {
                assert_ne!(steps, 1000, "alpha {alpha} never came to rest");
                smoother.advance(Duration::from_millis(16));
                steps += 1;
            }
            assert_eq!(smoother.state(), target.map(Oklab::of_light));

            smoother.aim(&target, Pace::of_preset(alpha), 0.0, FRAME);
            assert!(smoother.at_rest(), "the same picture again moves nothing");
        }
    }

    #[test]
    fn a_step_of_no_time_is_not_an_arrival() {
        let mut smoother = TimeSmoother::default();
        smoother.seed(&BLACK);
        smoother.aim(&WHITE, Pace::steady(0.35), 0.0, FRAME);
        smoother.advance(Duration::ZERO);
        assert!(!smoother.at_rest());
    }

    /// Moderate: 341 ms in a picture at rest, 70 at a cut, and even steps of ratio between.
    #[test]
    fn a_preset_has_a_speed_at_rest_and_one_at_a_cut() {
        let pace = Pace::of_preset(0.35);
        let tau_ms = |hurry: f32| 1000.0 / pace.rate(hurry);
        assert!((tau_ms(0.0) - 341.0).abs() < 1.0, "{}", tau_ms(0.0));
        assert!((tau_ms(1.0) - 69.8).abs() < 0.2, "{}", tau_ms(1.0));
        assert!((tau_ms(0.5) - (tau_ms(0.0) * tau_ms(1.0)).sqrt()).abs() < 0.1);
        let raw = Pace::of_preset(1.0);
        assert!(raw.rate(1.0).is_finite() && raw.rate(0.0) < raw.rate(1.0));
    }

    /// Seen at its own sends, a light that has five of them a second takes a cut in steps no larger than
    /// `1 − 1/e` of what is left. At the 25 ms of Intense it would be there in one.
    #[test]
    fn a_slow_output_is_not_moved_faster_than_it_shows() {
        let interval = Duration::from_millis(200);
        let largest_step = |pace: Pace| {
            let mut smoother = TimeSmoother::default();
            smoother.seed(&BLACK);
            smoother.aim(&WHITE, pace, 1.0, FRAME);
            let mut largest = 0.0f32;
            for _ in 0..10 {
                let before = smoother.state()[0].0[0];
                smoother.advance(interval);
                largest = largest.max(smoother.state()[0].0[0] - before);
            }
            largest
        };
        for alpha in [0.35, 0.6] {
            assert!(largest_step(Pace::of_preset(alpha)) > 0.9);
            let step = largest_step(Pace::of_preset(alpha).for_sends_every(interval));
            assert!((step - 0.632).abs() < 0.001, "{alpha}: {step}");
        }
        // An output that is fast enough changes nothing, nor does one of a picture not smoothed.
        let moderate = Pace::of_preset(0.35);
        assert_eq!(
            moderate.for_sends_every(Duration::from_millis(45)),
            moderate
        );
        assert_eq!(Pace::AtOnce.for_sends_every(interval), Pace::AtOnce);
        // At rest it is what it was, unless that is too fast as well.
        let slow = moderate.for_sends_every(interval);
        assert!((slow.rate(0.0) - moderate.rate(0.0)).abs() < 1e-3);
        let slowest = moderate.for_sends_every(Duration::from_secs(1));
        assert_eq!(slowest.rate(0.0), slowest.rate(1.0));
    }

    /// A flash beside one light of a strip: that one goes at the speed of a cut, one beside a picture
    /// that only trembles stays at the slow one, and a cut takes them all along.
    #[test]
    fn a_light_far_from_its_target_hurries_and_a_near_one_does_not() {
        let start = [[0.02; 3]; 2];
        let pace = Pace::of_preset(0.35);
        let step = Duration::from_millis(74);
        let shown = |hurry: f32| {
            let mut smoother = TimeSmoother::default();
            smoother.seed(&start);
            let target = [[0.5; 3], [0.022; 3]];
            smoother.aim(&target, pace, hurry, FRAME);
            smoother.advance(step);
            [0, 1].map(|i| {
                let [from, to] = [start[i], target[i]].map(|light| Oklab::of_light(light).0[0]);
                (smoother.state()[i].0[0] - from) / (to - from)
            })
        };
        let [rest, cut] = [0.0, 1.0].map(|h| 1.0 - decay(pace.rate(h) * step.as_secs_f32()));
        for (hurry, expected) in [(0.0, [cut, rest]), (1.0, [cut, cut])] {
            let is = shown(hurry);
            for (is, expected) in is.iter().zip(expected) {
                assert!((is - expected).abs() < 1e-4, "{is} for {expected}");
            }
        }
    }

    /// The last part of a long way is gone at the speed of the way, not slower and slower.
    #[test]
    fn a_hurry_is_let_go_slowly() {
        let mut smoother = TimeSmoother::default();
        smoother.seed(&BLACK);
        let mut hurries = Vec::new();
        for _ in 0..40 {
            smoother.aim(&WHITE, Pace::of_preset(0.35), 0.0, FRAME);
            hurries.push(smoother.hurry[0]);
            smoother.advance(FRAME);
        }
        assert_eq!(hurries[0], 1.0);
        for pair in hurries.windows(2) {
            let kept = retention_for_interval(HURRY_KEPT, FRAME);
            assert!(pair[1] >= pair[0] * kept && pair[1] <= pair[0]);
        }
        assert!(hurries[39] < 0.1);
    }

    #[test]
    fn a_new_light_count_restarts_from_the_target() {
        let mut smoother = TimeSmoother::default();
        smoother.seed(&BLACK);
        let two = [[0.1, 0.2, 0.3], [0.4, 0.5, 0.6]];
        smoother.aim(&two, Pace::steady(0.35), 0.0, FRAME);
        assert_eq!(smoother.state(), two.map(Oklab::of_light));
    }
}
