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
