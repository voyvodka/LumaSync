//! Scene-adaptive stage between the region samplers and the per-sink smoothers.
//!
//! One frame in, one decision out: how much to relate neighbouring lights, how
//! far each light leans towards the frame's ambience colour, and how fast every
//! sink may move this frame. Reasoning and the tuning story are in
//! `docs/architecture/picture-quality.md` §"Scene-adaptive stage".
//!
//! Sink-agnostic on purpose: it sees light colours plus a topology, never a
//! strip, a Hue channel or a WLED device.

use std::time::Duration;

use super::ambilight_capture::borders::scan_step;
use super::ambilight_capture::{BlackBorderInsets, CapturedFrame};
use super::led_output::correction::light_of_bytes;
use super::led_output::correction::oklab::{oklab_of_lights, Oklab};
use super::lighting_mode::smoothing::{
    decay, rate_for_interval, retention_for_interval, smoothstep, Pace, HURRY_KEPT,
    SMOOTHING_REFERENCE_INTERVAL,
};

// Tuning constants — tuned, not derived (no published number exists for this
// viewing situation); differences are distances in Oklab, so a value means the
// same at every hue and in the dark as in the light.
// The per-frame rates are per `SMOOTHING_REFERENCE_INTERVAL`, rescaled to the
// real gap between frames.

/// Levels a channel is counted in for the change signal.
const LEVELS: usize = 64;
type Levels = [[u32; LEVELS]; 3];

/// One unit of Δ, in lightness and in chroma.
const LIGHTNESS_UNIT: f32 = 0.115;
const CHROMA_UNIT: f32 = 0.055;
/// Below this lightness a light's chroma is treated as noise (weight ramps to 0).
const CHROMA_TRUST_LIGHTNESS: f32 = 0.35;

/// σ_r = clamp(k · median adjacent Δ, min, max), in Δ units.
const RANGE_GAIN: f32 = 2.0;
const RANGE_SIGMA_MIN: f32 = 0.35;
const RANGE_SIGMA_MAX: f32 = 3.0;
/// EWMA rate for the σ_r envelope (both directions).
const RANGE_ENVELOPE_RATE: f32 = 0.2;

/// Chain radius, in lights, over which chroma is related.
const CHAIN_RADIUS: usize = 5;
/// Spatial σ for chroma (wide) and luminance (narrow) — in lights for chains,
/// in position units for point sets.
const CHROMA_SPATIAL_SIGMA_CHAIN: f32 = 2.5;
const LUMA_SPATIAL_SIGMA_CHAIN: f32 = 1.5;
const CHROMA_SPATIAL_SIGMA_POINTS: f32 = 0.6;
const LUMA_SPATIAL_SIGMA_POINTS: f32 = 0.3;
/// Up to this many lights at places are each related to every other. A Hue area has fewer.
const MOST_ALL_RELATED: usize = 32;
/// Of a larger set, each light is related to this many nearest to it.
const NEAREST: usize = 8;

/// smoothstep bounds on the change envelope that map a picture at rest to a cut. A
/// picture one code brighter everywhere is a change of at most 0.016.
const CHANGE_LO: f32 = 0.02;
const CHANGE_HI: f32 = 0.12;

/// The ambience memory follows the frame's ambience colour this many times slower than the
/// lights, in a picture at rest and at a cut, where it must not hold them back.
const AMBIENCE_LAG_REST: f32 = 4.0;
const AMBIENCE_LAG_CUT: f32 = 0.5;
/// This close to its target, in light, the memory of a screen that stands still is there: under one
/// of Hue's 65,536 steps.
const AMBIENCE_THERE: f32 = 0.000_01;
/// A frame-statistics sample counts `1 + AMBIENCE_CHROMA_GAIN · (max − min) / 255` towards the
/// ambience colour's chromaticity. 2 keeps a white UI's tint shift under ~0.005 Δu′v′ while a frame
/// whose colour sits in a fifth of it no longer averages to grey; 20 turned white UIs blue.
const AMBIENCE_CHROMA_GAIN: f32 = 2.0;
/// Ambience lean for an on-screen light, from a structured to a flat frame.
const AMBIENCE_LEAN_MIN: f32 = 0.05;
const AMBIENCE_LEAN_MAX: f32 = 0.35;
/// Between a plain picture's and one with much in it, for what is drawn of a light with no picture at hand.
pub(crate) const AMBIENCE_LEAN_USUAL: f32 = (AMBIENCE_LEAN_MIN + AMBIENCE_LEAN_MAX) / 2.0;
/// Mean Δ between the lights and the ambience colour at or above which the
/// frame counts as fully structured (leaning would wash it out).
const CONTRAST_REF: f32 = 1.5;

// ---------------------------------------------------------------------------
// Colour helpers
// ---------------------------------------------------------------------------

/// The colour the ambience memory moves towards: the chroma-weighted mean's chromaticity at the
/// plain mean's luminance. A plain mean goes grey wherever neutral areas dilute the frame's colour;
/// weighting by chroma keeps the hue, and keeping the plain luminance stops one saturated element
/// from setting the room's brightness. One continuous method for every frame and every light.
fn ambience_target(plain: [f32; 3], weighted: [f32; 3]) -> [f32; 3] {
    let y_weighted = luminance(weighted);
    if y_weighted < 1e-6 {
        return plain;
    }
    // Capped so no channel leaves the gamut: a later per-channel clamp would shift the hue.
    let peak = weighted[0].max(weighted[1]).max(weighted[2]);
    let scale = (luminance(plain) / y_weighted).min(1.0 / peak);
    [
        weighted[0] * scale,
        weighted[1] * scale,
        weighted[2] * scale,
    ]
}

/// How far the picture's light has to be moved along the scale to go from one frame to the other, as
/// a share of the scale: the largest of the three channels. It counts what is on the screen, not
/// where, so a slow pan is a small change; and it counts how far, where a comparison of coarse
/// levels one by one saw nothing move inside a level and everything between two.
fn moved(before: &Levels, of_before: u32, now: &Levels, of_now: u32) -> f32 {
    let channel = |before: &[u32; LEVELS], now: &[u32; LEVELS]| {
        let (mut up_to_before, mut up_to_now, mut apart) = (0u32, 0u32, 0.0f32);
        for (before, now) in before.iter().zip(now) {
            up_to_before += before;
            up_to_now += now;
            apart +=
                (up_to_before as f32 / of_before as f32 - up_to_now as f32 / of_now as f32).abs();
        }
        apart / LEVELS as f32
    };
    let channels = before.iter().zip(now);
    channels.map(|(b, n)| channel(b, n)).fold(0.0, f32::max)
}

pub(crate) fn luminance([r, g, b]: [f32; 3]) -> f32 {
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

/// How different two lights look, squared, in Δ units. Chroma counts only as
/// far as the darker of the two is light enough for its chroma to mean
/// anything; lightness always counts.
#[inline(always)]
fn difference_sq(Oklab(a): Oklab, Oklab(b): Oklab) -> f32 {
    let trust = (a[0].min(b[0]) / CHROMA_TRUST_LIGHTNESS).clamp(0.0, 1.0);
    let lightness = (a[0] - b[0]) / LIGHTNESS_UNIT;
    let (green_red, blue_yellow) = ((a[1] - b[1]) / CHROMA_UNIT, (a[2] - b[2]) / CHROMA_UNIT);
    lightness * lightness + trust * (green_red * green_red + blue_yellow * blue_yellow)
}

// ---------------------------------------------------------------------------
// Topology
// ---------------------------------------------------------------------------

/// How the lights of one set sit relative to each other.
#[derive(Clone, Debug)]
pub enum LightTopology {
    /// Lights in physical order along a strip. `closed` when the last light is
    /// physically next to the first (a full perimeter).
    Chain { closed: bool },
    /// Lights that are not related at all.
    Apart,
    /// A few free-standing lights at 2-D positions in one shared unit (Hue space).
    Points(Vec<(f32, f32)>),
    /// Many lights at places, only those near each other related: all pairs of 600 are 180,000.
    Near(Vec<NearPair>),
}

/// Two lights of a large set, and what each weighs for the other when they look alike.
#[derive(Clone, Copy, Debug)]
pub struct NearPair {
    lights: (usize, usize),
    wide: f32,
    narrow: f32,
}

impl LightTopology {
    /// Lights at places of their own. Each pair of a large set is compared once here, so not per frame.
    pub fn at(places: Vec<(f32, f32)>) -> Self {
        if places.len() <= MOST_ALL_RELATED {
            return Self::Points(places);
        }
        let mut pairs = Vec::with_capacity(places.len() * NEAREST);
        let mut gaps = Vec::with_capacity(places.len());
        let mut others = Vec::with_capacity(places.len());
        for (i, &(x, y)) in places.iter().enumerate() {
            others.clear();
            others.extend(places.iter().enumerate().filter(|&(j, _)| j != i).map(
                |(j, &(other_x, other_y))| {
                    let (dx, dy) = (x - other_x, y - other_y);
                    (dx * dx + dy * dy, j)
                },
            ));
            others.select_nth_unstable_by(NEAREST - 1, |a, b| a.0.total_cmp(&b.0));
            let near = &others[..NEAREST];
            gaps.push(near.iter().map(|&(gap, _)| gap).fold(f32::MAX, f32::min));
            pairs.extend(near.iter().map(|&(gap, j)| (i.min(j), i.max(j), gap)));
        }
        pairs.sort_unstable_by_key(|&(i, j, _)| (i, j));
        pairs.dedup_by_key(|&mut (i, j, _)| (i, j));
        // Counted in lights, like a strip's: the usual gap between two is one.
        let middle = gaps.len() / 2;
        let one = *gaps.select_nth_unstable_by(middle, f32::total_cmp).1;
        let one = one.max(f32::MIN_POSITIVE);
        let pair = |(i, j, gap): (usize, usize, f32)| NearPair {
            lights: (i, j),
            wide: near(gap / one, CHROMA_SPATIAL_SIGMA_CHAIN),
            narrow: near(gap / one, LUMA_SPATIAL_SIGMA_CHAIN),
        };
        Self::Near(pairs.into_iter().map(pair).collect())
    }
}

/// What a light weighs for one `dist_sq` away, by distance alone.
fn near(dist_sq: f32, sigma: f32) -> f32 {
    decay(dist_sq / (2.0 * sigma * sigma))
}

/// Per-set state that has to survive across frames.
#[derive(Clone, Debug, Default)]
pub struct LightSetState {
    range_sigma: Option<f32>,
    last_median: f32,
    last_spread: f32,
    last_lean: f32,
}

impl LightSetState {
    /// (σ_r, median adjacent Δ, mean Δ to ambience, ambience lean) of the last
    /// `process` call — observability for tuning, read by the worker log.
    pub fn debug_tuple(&self) -> (f32, f32, f32, f32) {
        (
            self.range_sigma.unwrap_or(0.0),
            self.last_median,
            self.last_spread,
            self.last_lean,
        )
    }
}

/// Where a light sits relative to the screen: `1.0` on the screen edge, → `0`
/// far away. Drives how much of the frame-wide ambience it receives.
pub fn hue_default_screen_affinity(position_y: f32) -> f32 {
    // Hue +y is the TV wall, −y behind the viewer (docs/architecture/hue.md).
    ((position_y.clamp(-1.0, 1.0) + 1.0) / 2.0).clamp(0.0, 1.0)
}

// ---------------------------------------------------------------------------
// Analyzer
// ---------------------------------------------------------------------------

/// Cross-frame scene state plus scratch buffers. One per worker.
#[derive(Debug)]
pub struct SceneAnalyzer {
    levels_prev: Option<(Levels, u32)>,
    levels_cur: Levels,
    change_env: f32,
    last_change: f32,
    frame_mean: [f32; 3],
    ambience: Option<[f32; 3]>,
    /// The last frame's own ambience colour, which the memory is on its way to.
    ambience_target: [f32; 3],
    /// The ambience the lights lean towards this frame: the memory, and as far as the frame is a
    /// cut, the frame's own, which what is remembered of the last scene must not hold back.
    ambience_now: [f32; 3],
    /// How fast the lights go this frame, 0 for a picture at rest to 1 for a cut.
    hurry: f32,
    /// Time since the previous observed frame; scales the per-frame rates.
    frame_interval: Duration,
    // Scratch, reused so the hot path allocates nothing after warm-up.
    oklab: Vec<Oklab>,
    adjacent: Vec<f32>,
    related: Vec<Related>,
}

/// What a light and those around it add up to: its colour over the wide neighbourhood and its
/// luminance over the narrow one, each beside its weight.
#[derive(Clone, Copy, Debug)]
struct Related {
    light: [f32; 3],
    weight: f32,
    luminance: f32,
    luminance_weight: f32,
}

impl Related {
    fn alone(light: [f32; 3]) -> Self {
        Self {
            light,
            weight: 1.0,
            luminance: luminance(light),
            luminance_weight: 1.0,
        }
    }

    #[inline(always)]
    fn add(&mut self, light: [f32; 3], weight: f32, luminance_weight: f32) {
        for (sum, v) in self.light.iter_mut().zip(light) {
            *sum += weight * v;
        }
        self.weight += weight;
        self.luminance += luminance_weight * luminance(light);
        self.luminance_weight += luminance_weight;
    }
}

impl Default for SceneAnalyzer {
    fn default() -> Self {
        Self::new()
    }
}

impl SceneAnalyzer {
    pub fn new() -> Self {
        Self {
            levels_prev: None,
            levels_cur: [[0; LEVELS]; 3],
            change_env: 0.0,
            last_change: 0.0,
            frame_mean: [0.0; 3],
            ambience: None,
            ambience_target: [0.0; 3],
            ambience_now: [0.0; 3],
            hurry: 0.0,
            frame_interval: SMOOTHING_REFERENCE_INTERVAL,
            oklab: Vec::new(),
            adjacent: Vec::new(),
            related: Vec::new(),
        }
    }

    /// The next frame measures no change: the rectangle it is read in moved
    /// (the black-border crop), so a difference would be the move,
    /// not the picture, and would read as a cut.
    pub fn forget_previous_frame(&mut self) {
        self.levels_prev = None;
    }

    /// `observe_frame_after` one reference interval after the previous frame.
    #[cfg(test)]
    pub fn observe_frame(
        &mut self,
        frame: &CapturedFrame,
        insets: &BlackBorderInsets,
        alpha_ceiling: f32,
    ) {
        let pace = Pace::of_preset(alpha_ceiling);
        self.observe_frame_after(frame, insets, pace, SMOOTHING_REFERENCE_INTERVAL);
    }

    /// One pass over the frame (inside the border insets): frame mean and how
    /// far it is from the last one, and from those the movement envelope, how
    /// fast the lights go, and the ambience memory. Call once per new frame,
    /// before `process`; `since_previous` is the time since the last call.
    pub fn observe_frame_after(
        &mut self,
        frame: &CapturedFrame,
        insets: &BlackBorderInsets,
        pace: Pace,
        since_previous: Duration,
    ) {
        self.frame_interval = since_previous;
        let w = frame.width as usize;
        let h = frame.height as usize;

        self.levels_cur = [[0; LEVELS]; 3];
        let mut sum = [0f32; 3];
        let mut weighted = [0f32; 3];
        let mut weight_total = 0f32;
        let mut count = 0u32;
        if w > 0 && h > 0 && !frame.pixels_rgb.is_empty() {
            let (rows, cols) = insets.content_bounds(w, h);
            let light_of = light_of_bytes();
            // 640×360 → ~3 600 samples.
            let stride = scan_step(w.max(h));
            let mut row = rows.start;
            while row < rows.end {
                let mut col = cols.start;
                while col < cols.end {
                    if let Some(px) = frame.pixels_rgb.get(row * w + col) {
                        let lin = px.map(|code| light_of[code as usize]);
                        sum[0] += lin[0];
                        sum[1] += lin[1];
                        sum[2] += lin[2];
                        let spread = px[0].max(px[1]).max(px[2]) - px[0].min(px[1]).min(px[2]);
                        let weight = 1.0 + AMBIENCE_CHROMA_GAIN * f32::from(spread) / 255.0;
                        weighted[0] += weight * lin[0];
                        weighted[1] += weight * lin[1];
                        weighted[2] += weight * lin[2];
                        weight_total += weight;
                        for (levels, code) in self.levels_cur.iter_mut().zip(px) {
                            levels[*code as usize * LEVELS / 256] += 1;
                        }
                        count += 1;
                    }
                    col += stride;
                }
                row += stride;
            }
        }

        let change = match &self.levels_prev {
            Some((before, of)) if count > 0 => moved(before, *of, &self.levels_cur, count),
            _ => 0.0,
        };
        if count > 0 {
            self.levels_prev = Some((self.levels_cur, count));
            let n = count as f32;
            self.frame_mean = [sum[0] / n, sum[1] / n, sum[2] / n];
        }

        // Instant attack, slow release: a cut is followed at once, a lull is
        // trusted only after it has lasted.
        self.last_change = change;
        self.change_env = if change > self.change_env {
            change
        } else {
            self.change_env * retention_for_interval(HURRY_KEPT, self.frame_interval)
        };
        self.hurry = smoothstep(CHANGE_LO, CHANGE_HI, self.change_env);

        if count > 0 {
            self.ambience_target = ambience_target(
                self.frame_mean,
                [
                    weighted[0] / weight_total,
                    weighted[1] / weight_total,
                    weighted[2] / weight_total,
                ],
            );
            let lag = AMBIENCE_LAG_REST + (AMBIENCE_LAG_CUT - AMBIENCE_LAG_REST) * self.hurry;
            self.follow_ambience(pace, lag);
        }
    }

    /// The last frame still stands, `since_previous` after it was observed or this was called: what
    /// the lights lean towards goes on to its ambience colour, from where it is and as fast as at a
    /// cut, there being no movement to keep out of the lights. A screen that stands still sends no
    /// frame to carry it there.
    pub fn observe_still(&mut self, pace: Pace, since_previous: Duration) {
        self.frame_interval = since_previous;
        // The lights go on at the speed the frame gave them: slower, one shown ahead would step back.
        self.last_change = 0.0;
        self.change_env *= retention_for_interval(HURRY_KEPT, since_previous);
        // Not from the memory: after a cut the lights have left that behind, and would turn back to it.
        self.ambience = self.ambience.map(|_| self.ambience_now);
        self.follow_ambience(pace, AMBIENCE_LAG_CUT);
        let target = self.ambience_target;
        let left = self.ambience.unwrap_or(target).into_iter().zip(target);
        if left.fold(0.0, |most, (m, t)| f32::max(most, (m - t).abs())) < AMBIENCE_THERE {
            self.ambience = Some(target);
        }
        self.ambience_now = self.ambience.unwrap_or(target);
    }

    /// The memory is where the last frame sends it: another look at that frame would change nothing.
    pub fn ambience_arrived(&self) -> bool {
        self.ambience
            .is_none_or(|memory| memory == self.ambience_target)
    }

    fn follow_ambience(&mut self, pace: Pace, lag: f32) {
        let target = self.ambience_target;
        let rate = pace.rate(self.hurry) / lag;
        let rate = 1.0 - decay(rate * self.frame_interval.as_secs_f32());
        let towards = |from: [f32; 3], share: f32| -> [f32; 3] {
            std::array::from_fn(|c| from[c] + share * (target[c] - from[c]))
        };
        let memory = self.ambience.map_or(target, |prev| towards(prev, rate));
        self.ambience = Some(memory);
        self.ambience_now = towards(memory, self.hurry);
    }

    /// How fast every light goes this frame at least: 0 at the preset's speed for
    /// a picture at rest, 1 at its speed for a cut.
    pub(crate) fn hurry(&self) -> f32 {
        self.hurry
    }

    /// Movement envelope in [0, 1] — exposed for telemetry and tests.
    pub fn change_envelope(&self) -> f32 {
        self.change_env
    }

    /// The change of the last frame, before the envelope.
    pub fn last_change(&self) -> f32 {
        self.last_change
    }

    /// Ambience colour in codes, if a frame has been observed.
    pub fn ambience_codes(&self) -> Option<[u8; 3]> {
        self.ambience
            .map(|light| light.map(|v| (v.powf(1.0 / 2.2) * 255.0).round() as u8))
    }

    /// Relate the lights of one set to each other and to the ambience colour,
    /// in place. `affinity` is per light (`1.0` = on the screen edge); a
    /// shorter slice is treated as `1.0` for the missing tail.
    pub fn process(
        &mut self,
        lights: &mut [[f32; 3]],
        topology: &LightTopology,
        affinity: &[f32],
        state: &mut LightSetState,
    ) {
        let n = lights.len();
        if n == 0 {
            return;
        }
        oklab_of_lights(lights, &mut self.oklab);
        let oklab = &self.oklab;

        let lit = |pair: &&NearPair| pair.lights.1 < n;

        // Per-frame separation scale: what "unusually different" means here.
        self.adjacent.clear();
        match topology {
            LightTopology::Apart => {}
            LightTopology::Chain { closed } => {
                self.adjacent
                    .extend(oklab.windows(2).map(|w| difference_sq(w[0], w[1]).sqrt()));
                if *closed && n > 2 {
                    self.adjacent
                        .push(difference_sq(oklab[n - 1], oklab[0]).sqrt());
                }
            }
            LightTopology::Points(pos) => {
                let placed = n.min(pos.len());
                for i in 0..placed {
                    self.adjacent
                        .extend((i + 1..placed).map(|j| difference_sq(oklab[i], oklab[j]).sqrt()));
                }
            }
            LightTopology::Near(pairs) => {
                let apart = |&NearPair { lights: (i, j), .. }: &NearPair| {
                    difference_sq(oklab[i], oklab[j]).sqrt()
                };
                self.adjacent.extend(pairs.iter().filter(lit).map(apart));
            }
        }
        let median = if self.adjacent.is_empty() {
            0.0
        } else {
            let mid = self.adjacent.len() / 2;
            *self
                .adjacent
                .select_nth_unstable_by(mid, |a, b| a.total_cmp(b))
                .1
        };
        let target_sigma = (RANGE_GAIN * median).clamp(RANGE_SIGMA_MIN, RANGE_SIGMA_MAX);
        let sigma_r = match state.range_sigma {
            None => target_sigma,
            Some(prev) => {
                prev + rate_for_interval(RANGE_ENVELOPE_RATE, self.frame_interval)
                    * (target_sigma - prev)
            }
        };
        state.range_sigma = Some(sigma_r);
        state.last_median = median;
        let inv_2sr2 = 1.0 / (2.0 * sigma_r * sigma_r);

        // Bilateral pass: wide kernel on RGB (chroma), narrow kernel on luminance. Two lights
        // weigh as much for each other either way, so each pair is worked out once.
        let related = &mut self.related;
        related.clear();
        related.extend(lights.iter().map(|&light| Related::alone(light)));
        let mut relate = |i: usize, j: usize, wide: f32, narrow: f32| {
            let alike = decay(difference_sq(oklab[i], oklab[j]) * inv_2sr2);
            related[i].add(lights[j], wide * alike, narrow * alike);
            related[j].add(lights[i], wide * alike, narrow * alike);
        };
        match topology {
            LightTopology::Apart => {}
            LightTopology::Chain { closed } => {
                let wraps = *closed && n > CHAIN_RADIUS * 2;
                for k in 1..=CHAIN_RADIUS.min(n - 1) {
                    let dist_sq = (k * k) as f32;
                    let wide = near(dist_sq, CHROMA_SPATIAL_SIGMA_CHAIN);
                    let narrow = near(dist_sq, LUMA_SPATIAL_SIGMA_CHAIN);
                    for i in 0..n - k {
                        relate(i, i + k, wide, narrow);
                    }
                    if wraps {
                        for i in n - k..n {
                            relate(i, i + k - n, wide, narrow);
                        }
                    }
                }
            }
            LightTopology::Points(pos) => {
                let placed = n.min(pos.len());
                for i in 0..placed {
                    for j in i + 1..placed {
                        let (dx, dy) = (pos[i].0 - pos[j].0, pos[i].1 - pos[j].1);
                        let dist_sq = dx * dx + dy * dy;
                        let wide = near(dist_sq, CHROMA_SPATIAL_SIGMA_POINTS);
                        relate(i, j, wide, near(dist_sq, LUMA_SPATIAL_SIGMA_POINTS));
                    }
                }
            }
            LightTopology::Near(pairs) => {
                for pair in pairs.iter().filter(lit) {
                    relate(pair.lights.0, pair.lights.1, pair.wide, pair.narrow);
                }
            }
        }

        // Ambience lean for an on-screen light this frame. Structure is how far
        // the lights sit from the ambience colour — not neighbour contrast, which
        // reads a two-flat-region frame (sky over grass) as flat.
        let ambience = self.ambience_now;
        let ambience_oklab = Oklab::of_light(ambience);
        let spread = oklab
            .iter()
            .map(|&light| difference_sq(light, ambience_oklab).sqrt())
            .sum::<f32>()
            / n as f32;
        let contrast = (spread / CONTRAST_REF).clamp(0.0, 1.0);
        let lean = AMBIENCE_LEAN_MIN + (AMBIENCE_LEAN_MAX - AMBIENCE_LEAN_MIN) * (1.0 - contrast);
        state.last_spread = spread;
        state.last_lean = lean;

        for (i, (light, related)) in lights.iter_mut().zip(&self.related).enumerate() {
            let wide = related.light.map(|sum| sum / related.weight);
            let y_wide = luminance(wide);
            let scale = if y_wide > 1e-6 {
                related.luminance / related.luminance_weight / y_wide
            } else {
                1.0
            };
            let aff = affinity.get(i).copied().unwrap_or(1.0).clamp(0.0, 1.0);
            let b = 1.0 - aff * (1.0 - lean);
            *light = std::array::from_fn(|c| {
                let own = wide[c] * scale;
                own + b * (ambience[c] - own)
            });
        }
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(w: usize, h: usize, f: impl Fn(usize, usize) -> [u8; 3]) -> CapturedFrame {
        let mut px = Vec::with_capacity(w * h);
        for y in 0..h {
            for x in 0..w {
                px.push(f(x, y));
            }
        }
        CapturedFrame::new(w as u32, h as u32, px)
    }

    fn light_of(rgb: [u8; 3]) -> [f32; 3] {
        rgb.map(|code| light_of_bytes()[code as usize])
    }

    fn code_of(light: [f32; 3]) -> [u8; 3] {
        light.map(|v| (v.powf(1.0 / 2.2) * 255.0).round() as u8)
    }

    /// Luminance and CIE u′v′: a measure the stage itself does not work in.
    fn linear_to_yuv([r, g, b]: [f32; 3]) -> (f32, f32, f32) {
        let x = 0.4124 * r + 0.3576 * g + 0.1805 * b;
        let y = luminance([r, g, b]);
        let z = 0.0193 * r + 0.1192 * g + 0.9505 * b;
        let denom = x + 15.0 * y + 3.0 * z;
        (y, 4.0 * x / denom, 9.0 * y / denom)
    }

    /// `process`, to the nearest whole code.
    fn relate(
        scene: &mut SceneAnalyzer,
        colors: &mut [[u8; 3]],
        topology: &LightTopology,
        affinity: &[f32],
        state: &mut LightSetState,
    ) {
        let mut lights: Vec<[f32; 3]> = colors.iter().map(|&rgb| light_of(rgb)).collect();
        scene.process(&mut lights, topology, affinity, state);
        for (color, light) in colors.iter_mut().zip(lights) {
            *color = code_of(light);
        }
    }

    fn uniform(rgb: [u8; 3]) -> CapturedFrame {
        frame(64, 36, |_, _| rgb)
    }

    /// Deterministic pseudo-noise, no RNG dependency.
    fn noise(i: usize, amp: i32) -> i32 {
        let mut x = (i as u64).wrapping_add(0x9E37_79B9_7F4A_7C15);
        x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        x = (x ^ (x >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        x ^= x >> 31;
        (x % (2 * amp as u64 + 1)) as i32 - amp
    }

    /// Neighbour-difference variance split into (chroma in u′v′, luminance Y) —
    /// the design claim is that chroma is related far more than luminance.
    fn neighbour_variance(colors: &[[u8; 3]]) -> (f32, f32) {
        let yuv: Vec<_> = colors.iter().map(|&c| linear_to_yuv(light_of(c))).collect();
        let mut chroma = 0f32;
        let mut luma = 0f32;
        for w in yuv.windows(2) {
            let du = w[0].1 - w[1].1;
            let dv = w[0].2 - w[1].2;
            chroma += du * du + dv * dv;
            let dy = w[0].0 - w[1].0;
            luma += dy * dy;
        }
        let n = (colors.len() - 1) as f32;
        (chroma / n, luma / n)
    }

    #[test]
    fn coherence_relates_chroma_strongly_and_luminance_gently() {
        let mut a = SceneAnalyzer::new();
        a.observe_frame(&uniform([120, 90, 60]), &BlackBorderInsets::default(), 0.35);
        let mut colors: Vec<[u8; 3]> = (0..60)
            .map(|i| {
                [
                    (120 + noise(i, 25)).clamp(0, 255) as u8,
                    (90 + noise(i + 1000, 25)).clamp(0, 255) as u8,
                    (60 + noise(i + 2000, 25)).clamp(0, 255) as u8,
                ]
            })
            .collect();
        let (chroma_before, luma_before) = neighbour_variance(&colors);
        let mut state = LightSetState::default();
        relate(
            &mut a,
            &mut colors,
            &LightTopology::Chain { closed: false },
            &[],
            &mut state,
        );
        let (chroma_after, luma_after) = neighbour_variance(&colors);
        assert!(
            chroma_after * 8.0 < chroma_before,
            "chroma before={chroma_before} after={chroma_after}"
        );
        assert!(
            luma_after * 2.0 < luma_before,
            "luma before={luma_before} after={luma_after}"
        );
        assert!(
            chroma_before / chroma_after > luma_before / luma_after,
            "chroma must be related more than luminance: chroma {chroma_before}->{chroma_after}, luma {luma_before}->{luma_after}"
        );
    }

    #[test]
    fn genuine_boundary_survives_the_filter() {
        // Sky over grass: a strip whose first half is blue and second half green.
        let mut a = SceneAnalyzer::new();
        a.observe_frame(
            &frame(
                64,
                36,
                |_, y| if y < 18 { [40, 90, 220] } else { [40, 160, 50] },
            ),
            &BlackBorderInsets::default(),
            0.35,
        );
        let mut colors: Vec<[u8; 3]> = (0..40)
            .map(|i| if i < 20 { [40, 90, 220] } else { [40, 160, 50] })
            .collect();
        let mut state = LightSetState::default();
        relate(
            &mut a,
            &mut colors,
            &LightTopology::Chain { closed: false },
            &[],
            &mut state,
        );
        // Away from the boundary each side keeps its own colour…
        assert!(
            colors[5][2] > 150 && colors[5][1] < 130,
            "sky side {:?}",
            colors[5]
        );
        assert!(
            colors[34][1] > 120 && colors[34][2] < 110,
            "grass side {:?}",
            colors[34]
        );
        // …and the boundary is still a step, not a ramp across the whole strip.
        let step = colors[19][2] as i32 - colors[20][2] as i32;
        assert!(
            step > 60,
            "boundary step {step}, {:?} / {:?}",
            colors[19],
            colors[20]
        );
    }

    #[test]
    fn affinity_zero_yields_ambience_and_one_keeps_region() {
        let mut a = SceneAnalyzer::new();
        // Frame is mid grey; the region colours are strongly red — a structured
        // frame (high contrast between the two lights) so the on-screen lean is small.
        a.observe_frame(
            &uniform([128, 128, 128]),
            &BlackBorderInsets::default(),
            0.35,
        );
        let ambience = a.ambience_codes().unwrap();
        let mut colors = vec![[220, 30, 30], [30, 30, 220]];
        let mut state = LightSetState::default();
        relate(
            &mut a,
            &mut colors,
            &LightTopology::Points(vec![(-0.8, 0.9), (0.8, -0.9)]),
            &[1.0, 0.0],
            &mut state,
        );
        assert!(
            colors[0][0] > 180 && colors[0][2] < 90,
            "on-screen light {:?}",
            colors[0]
        );
        for c in 0..3 {
            assert!(
                (colors[1][c] as i32 - ambience[c] as i32).abs() <= 2,
                "far light {:?} vs ambience {:?}",
                colors[1],
                ambience
            );
        }
    }

    #[test]
    fn a_still_picture_comes_to_rest_however_it_jumped_before() {
        let mut a = SceneAnalyzer::new();
        let insets = BlackBorderInsets::default();
        for i in 0..200usize {
            let f = if i % 17 == 0 {
                uniform([
                    (i * 37 % 256) as u8,
                    (i * 91 % 256) as u8,
                    (i * 13 % 256) as u8,
                ])
            } else {
                uniform([10, 10, 10])
            };
            a.observe_frame(&f, &insets, 0.35);
            assert!((0.0..=1.0).contains(&a.hurry()), "{}", a.hurry());
        }
        for _ in 0..60 {
            a.observe_frame(&uniform([10, 10, 10]), &insets, 0.35);
        }
        assert_eq!(a.hurry(), 0.0);
    }

    /// A cut is as much of one in the dark as in the light, and a step no eye would call one is none.
    #[test]
    fn a_change_is_how_far_the_light_moved_on_the_scale() {
        let change = |from: [u8; 3], to: [u8; 3]| {
            let mut a = SceneAnalyzer::new();
            for rgb in [from, to] {
                a.observe_frame(&uniform(rgb), &BlackBorderInsets::default(), 0.35);
            }
            (a.last_change(), a.hurry())
        };
        for (from, to) in [
            ([16; 3], [50; 3]),
            ([70; 3], [120; 3]),
            ([200; 3], [250; 3]),
            ([10, 12, 30], [45, 25, 12]),
            ([16; 3], [200; 3]),
        ] {
            assert_eq!(change(from, to).1, 1.0, "{from:?} to {to:?} is a cut");
            assert_eq!(change(to, from).1, 1.0, "and back");
        }
        for code in [3u8, 63, 127, 200] {
            let (moved, hurry) = change([code; 3], [code + 1; 3]);
            assert!(moved <= 1.0 / 64.0 && hurry == 0.0, "{code}: {moved}");
        }
    }

    #[test]
    fn a_cut_is_followed_at_once_and_let_go_gradually() {
        let mut a = SceneAnalyzer::new();
        let insets = BlackBorderInsets::default();
        for _ in 0..30 {
            a.observe_frame(&uniform([200, 40, 40]), &insets, 0.6);
        }
        assert_eq!(a.hurry(), 0.0);
        a.observe_frame(&uniform([40, 40, 200]), &insets, 0.6);
        assert_eq!(a.hurry(), 1.0);
        let mut last = a.hurry();
        let mut released = 0;
        for _ in 0..40 {
            a.observe_frame(&uniform([40, 40, 200]), &insets, 0.6);
            assert!(a.hurry() <= last);
            if a.hurry() < last {
                released += 1;
            }
            last = a.hurry();
        }
        assert!(
            released >= 5,
            "release should span several frames, got {released}"
        );
        assert_eq!(last, 0.0);
    }

    #[test]
    fn slow_drift_is_a_picture_at_rest() {
        let mut a = SceneAnalyzer::new();
        let insets = BlackBorderInsets::default();
        for i in 0..120u8 {
            a.observe_frame(&uniform([100 + i / 2, 80, 60]), &insets, 0.35);
            assert_eq!(a.hurry(), 0.0);
        }
    }

    fn chroma(c: [f32; 3]) -> f32 {
        let y = luminance(c).max(1e-6);
        (c[0].max(c[1]).max(c[2]) - c[0].min(c[1]).min(c[2])) / y
    }

    /// The first observed frame seeds the memory with that frame's target.
    fn first_ambience(f: &CapturedFrame) -> SceneAnalyzer {
        let mut a = SceneAnalyzer::new();
        a.observe_frame(f, &BlackBorderInsets::default(), 0.35);
        a
    }

    /// A tenth of the frame in red over grey: the plain mean is a pale pink, the ambience keeps red.
    fn grey_with_red(red_cols: usize) -> CapturedFrame {
        frame(64, 36, |x, _| {
            if x < red_cols {
                [220, 30, 30]
            } else {
                [128, 128, 128]
            }
        })
    }

    #[test]
    fn a_minority_colour_survives_in_the_ambience_at_the_mean_brightness() {
        let a = first_ambience(&grey_with_red(8));
        let ambience = a.ambience.unwrap();
        assert!(
            chroma(ambience) > 1.2 * chroma(a.frame_mean),
            "{ambience:?} vs {:?}",
            a.frame_mean
        );
        let (y, y_mean) = (luminance(ambience), luminance(a.frame_mean));
        assert!((y - y_mean).abs() <= 0.01 * y_mean, "{y} vs {y_mean}");
    }

    #[test]
    fn a_far_light_shows_the_minority_colour_the_plain_mean_greys_out() {
        let mut a = first_ambience(&grey_with_red(8));
        let plain = code_of(a.frame_mean);
        let mut colors = vec![[220, 30, 30], [128, 128, 128]];
        let mut state = LightSetState::default();
        relate(
            &mut a,
            &mut colors,
            &LightTopology::Points(vec![(-0.8, 0.9), (0.8, -0.9)]),
            &[1.0, 0.0],
            &mut state,
        );
        let far = colors[1];
        let red_lead = |c: [u8; 3]| c[0] as i32 - c[2] as i32;
        assert!(
            red_lead(far) > red_lead(plain) + 10,
            "far light {far:?} should be clearly redder than the plain mean {plain:?}"
        );
    }

    #[test]
    fn a_uniform_frame_ambience_is_its_plain_mean() {
        let a = first_ambience(&uniform([200, 40, 40]));
        let (ambience, mean) = (a.ambience.unwrap(), a.frame_mean);
        for i in 0..3 {
            assert!(
                (ambience[i] - mean[i]).abs() < 1e-5,
                "{ambience:?} vs {mean:?}"
            );
        }
    }

    #[test]
    fn a_black_frame_gives_a_black_ambience() {
        let a = first_ambience(&uniform([0, 0, 0]));
        assert_eq!(a.ambience.unwrap(), [0.0, 0.0, 0.0]);
    }

    #[test]
    fn the_ambience_never_leaves_the_gamut() {
        let a = first_ambience(&frame(64, 36, |x, _| {
            if x < 6 {
                [0, 0, 255]
            } else {
                [250, 250, 250]
            }
        }));
        let ambience = a.ambience.unwrap();
        assert!(
            ambience.iter().all(|c| (0.0..=1.0).contains(c)),
            "{ambience:?}"
        );
    }

    #[test]
    fn the_ambience_moves_smoothly_as_a_colour_grows() {
        // Each step adds one sampled column in 80.
        let mut last: Option<[f32; 3]> = None;
        for step in 0..=13 {
            let red_cols = step * scan_step(640);
            let f = frame(640, 36, |x, _| {
                if x < red_cols {
                    [220, 30, 30]
                } else {
                    [128, 128, 128]
                }
            });
            let ambience = first_ambience(&f).ambience.unwrap();
            if let Some(prev) = last {
                let step = (0..3)
                    .map(|i| (ambience[i] - prev[i]).abs())
                    .fold(0.0, f32::max);
                assert!(step < 0.04, "{red_cols}: {prev:?} -> {ambience:?}");
            }
            last = Some(ambience);
        }
    }

    #[test]
    fn a_noisy_frame_ambience_is_no_less_stable_than_its_mean() {
        let mut a = SceneAnalyzer::new();
        let insets = BlackBorderInsets::default();
        let (mut ambience_var, mut mean_var) = (0f32, 0f32);
        let mut prev: Option<([f32; 3], [f32; 3])> = None;
        for i in 0..200usize {
            let f = frame(64, 36, |x, y| {
                let n = noise(i * 4096 + y * 64 + x, 12);
                let base: [i32; 3] = if x < 16 {
                    [60, 140, 200]
                } else {
                    [120, 110, 100]
                };
                base.map(|c| (c + n).clamp(0, 255) as u8)
            });
            a.observe_frame(&f, &insets, 0.35);
            let now = (a.ambience.unwrap(), a.frame_mean);
            if let Some((pa, pm)) = prev {
                ambience_var += (0..3).map(|k| (now.0[k] - pa[k]).powi(2)).sum::<f32>();
                mean_var += (0..3).map(|k| (now.1[k] - pm[k]).powi(2)).sum::<f32>();
            }
            prev = Some(now);
        }
        assert!(ambience_var <= mean_var, "{ambience_var} > {mean_var}");
    }

    #[test]
    fn ambience_memory_follows_a_cut_but_drifts_inside_a_scene() {
        let mut a = SceneAnalyzer::new();
        let insets = BlackBorderInsets::default();
        for _ in 0..60 {
            a.observe_frame(&uniform([200, 40, 40]), &insets, 0.35);
        }
        let before = a.ambience_codes().unwrap();
        assert!(before[0] > 180 && before[2] < 60);
        a.observe_frame(&uniform([40, 40, 200]), &insets, 0.35);
        let one_frame = a.ambience_codes().unwrap();
        // Moved, but not all the way — memory, not a reset.
        assert!(
            one_frame[2] > before[2] + 10 && one_frame[2] < 190,
            "{:?}",
            one_frame
        );
        for _ in 0..200 {
            a.observe_frame(&uniform([40, 40, 200]), &insets, 0.35);
        }
        let settled = a.ambience_codes().unwrap();
        assert!(settled[2] > 190 && settled[0] < 60, "{:?}", settled);
    }

    #[test]
    fn deterministic_for_identical_input() {
        let run = || {
            let mut a = SceneAnalyzer::new();
            let mut state = LightSetState::default();
            let mut out = Vec::new();
            for i in 0..10usize {
                a.observe_frame(
                    &frame(64, 36, |x, y| {
                        [(x * 4) as u8, (y * 7) as u8, (i * 20) as u8]
                    }),
                    &BlackBorderInsets::default(),
                    0.35,
                );
                let mut colors: Vec<[u8; 3]> = (0..30)
                    .map(|k| [(k * 8) as u8, 100, (255 - k * 8) as u8])
                    .collect();
                relate(
                    &mut a,
                    &mut colors,
                    &LightTopology::Chain { closed: true },
                    &[],
                    &mut state,
                );
                out.push(colors);
            }
            out
        };
        assert_eq!(run(), run());
    }

    #[test]
    fn empty_frame_and_empty_set_are_harmless() {
        let mut a = SceneAnalyzer::new();
        a.observe_frame(
            &CapturedFrame::new(0, 0, Vec::new()),
            &BlackBorderInsets::default(),
            0.35,
        );
        let mut empty: Vec<[u8; 3]> = Vec::new();
        let mut state = LightSetState::default();
        relate(
            &mut a,
            &mut empty,
            &LightTopology::Chain { closed: true },
            &[],
            &mut state,
        );
        let mut one = vec![[10, 20, 30]];
        relate(
            &mut a,
            &mut one,
            &LightTopology::Points(vec![]),
            &[],
            &mut state,
        );
        assert_eq!(one.len(), 1);
    }

    /// `across` by `down` places spread over the whole screen.
    fn wall(across: usize, down: usize) -> Vec<(f32, f32)> {
        let at = |i: usize, of: usize| (2 * i + 1) as f32 / of as f32 - 1.0;
        (0..down)
            .flat_map(|y| (0..across).map(move |x| (at(x, across), at(y, down))))
            .collect()
    }

    fn related_at(places: Vec<(f32, f32)>, lights: &mut [[f32; 3]]) -> usize {
        let mut scene = SceneAnalyzer::new();
        let topology = LightTopology::at(places);
        scene.process(lights, &topology, &[], &mut LightSetState::default());
        scene.adjacent.len()
    }

    /// Every strip and Hue wait for the worker while it relates one light's zones.
    #[test]
    fn what_a_wall_costs_goes_with_its_zones_and_not_with_their_pairs() {
        for (across, down) in [(16, 8), (30, 20)] {
            let zones = across * down;
            let pairs = related_at(wall(across, down), &mut vec![[0.2; 3]; zones]);
            assert!(pairs <= 8 * zones, "{zones} zones: {pairs} pairs");
        }
    }

    #[test]
    fn the_lamps_of_a_hue_area_are_each_related_to_every_other() {
        assert_eq!(related_at(wall(5, 4), &mut [[0.2; 3]; 20]), 190);
    }

    #[test]
    fn a_long_row_of_places_is_related_as_a_strip_is() {
        let lights = |i: usize| [0.3 + 0.1 * (i % 3) as f32, 0.2, i as f32 / 100.0];
        let mut row: Vec<_> = (0..100).map(lights).collect();
        let mut strip = row.clone();
        related_at(wall(100, 1), &mut row);
        SceneAnalyzer::new().process(
            &mut strip,
            &LightTopology::Chain { closed: false },
            &[],
            &mut LightSetState::default(),
        );
        for (i, (row, strip)) in row.iter().zip(&strip).enumerate() {
            let apart = (0..3).map(|c| (row[c] - strip[c]).abs());
            let apart = apart.fold(0.0, f32::max);
            assert!(apart < 0.01, "light {i}: {row:?}, a strip's {strip:?}");
        }
    }

    #[test]
    fn an_edge_across_a_large_wall_stays_an_edge() {
        let (red, blue) = ([0.5, 0.02, 0.02], [0.02, 0.02, 0.5]);
        let mut lights: Vec<_> = (0..600)
            .map(|i| if i % 30 < 15 { red } else { blue })
            .collect();
        related_at(wall(30, 20), &mut lights);
        for row in lights.chunks(30) {
            for (beside, far) in [(14, 0), (15, 29)] {
                let apart = (0..3).map(|c| (row[beside][c] - row[far][c]).abs());
                assert!(apart.fold(0.0, f32::max) < 0.01, "{row:?}");
            }
        }
    }

    /// All zones in one place, one zone far from the rest, and fewer lights than places.
    #[test]
    fn odd_places_still_give_every_zone_its_light() {
        let mut far = wall(8, 8);
        far[63] = (90.0, 90.0);
        for (places, zones) in [(vec![(0.0, 0.0); 64], 64), (far, 64), (wall(8, 8), 40)] {
            let mut lights = vec![[0.4, 0.3, 0.2]; zones];
            assert!(related_at(places, &mut lights) > 0);
            let first = lights[0];
            assert!(first[0] > 0.1 && first.iter().all(|v| v.is_finite()));
            for light in lights {
                assert!((0..3).all(|c| (light[c] - first[c]).abs() < 1e-4));
            }
        }
    }

    #[test]
    fn hue_affinity_maps_tv_wall_to_one_and_behind_viewer_to_zero() {
        assert!((hue_default_screen_affinity(1.0) - 1.0).abs() < 1e-6);
        assert!(hue_default_screen_affinity(-1.0).abs() < 1e-6);
        assert!((hue_default_screen_affinity(0.0) - 0.5).abs() < 1e-6);
    }

    #[test]
    #[ignore = "timing print only — run with --ignored --nocapture"]
    fn cost_on_a_full_frame() {
        use std::time::Instant;
        let mut a = SceneAnalyzer::new();
        let f = frame(640, 360, |x, y| {
            [(x % 256) as u8, (y % 256) as u8, ((x + y) % 256) as u8]
        });
        let insets = BlackBorderInsets::default();
        let mut colors: Vec<[u8; 3]> = (0..200)
            .map(|k| {
                [
                    (k * 3 % 256) as u8,
                    (k * 7 % 256) as u8,
                    (k * 11 % 256) as u8,
                ]
            })
            .collect();
        let mut state = LightSetState::default();
        // Warm up.
        for _ in 0..10 {
            a.observe_frame(&f, &insets, 0.35);
            relate(
                &mut a,
                &mut colors,
                &LightTopology::Chain { closed: true },
                &[],
                &mut state,
            );
        }
        let t = Instant::now();
        for _ in 0..100 {
            a.observe_frame(&f, &insets, 0.35);
        }
        let observe_us = t.elapsed().as_secs_f64() * 1e6 / 100.0;
        let t = Instant::now();
        for _ in 0..100 {
            relate(
                &mut a,
                &mut colors,
                &LightTopology::Chain { closed: true },
                &[],
                &mut state,
            );
        }
        let process_us = t.elapsed().as_secs_f64() * 1e6 / 100.0;
        println!("observe_frame ≈ {observe_us:.1} µs, process(200 LEDs) ≈ {process_us:.1} µs");
    }

    // A black-border crop that moves changes the rectangle the histogram is
    // read in; measured, the move would read as a cut and snap the lights.
    #[test]
    fn a_frame_after_the_crop_moved_measures_no_change() {
        let flat = |v: u8| CapturedFrame::new(8, 8, vec![[v, v, v]; 64]);
        let insets = BlackBorderInsets::default();
        let mut scene = SceneAnalyzer::new();
        scene.observe_frame(&flat(40), &insets, 0.35);
        scene.forget_previous_frame();
        scene.observe_frame(&flat(220), &insets, 0.35);
        assert_eq!(scene.last_change(), 0.0);
        scene.observe_frame(&flat(40), &insets, 0.35);
        assert!(scene.last_change() > 0.5, "the next frame measures again");
    }
}
