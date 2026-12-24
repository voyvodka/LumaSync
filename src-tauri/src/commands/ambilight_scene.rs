//! Scene-adaptive stage between the region samplers and the per-sink smoothers.
//!
//! One frame in, one decision out: how much to relate neighbouring lights, how
//! far each light leans towards the frame's ambience colour, and how fast every
//! sink may move this frame. Reasoning and the tuning story are in
//! `docs/architecture/capture-and-pipeline.md` §"Scene-adaptive stage".
//!
//! Sink-agnostic on purpose: it sees light colours plus a topology, never a
//! strip, a Hue channel or a WLED device.

use std::time::Duration;

use super::ambilight_capture::borders::scan_step;
use super::ambilight_capture::{BlackBorderInsets, CapturedFrame};
use super::lighting_mode::smoothing::{
    rate_for_interval, retention_for_interval, SMOOTHING_REFERENCE_INTERVAL,
};

// Tuning constants — tuned, not derived (no published number exists for this
// viewing situation); expressed in u′v′ / Y so a value means the same at every hue.
// The per-frame rates are per `SMOOTHING_REFERENCE_INTERVAL`, rescaled to the
// real gap between frames.

/// Bits per channel for the change histogram (Lienhart: 2 or 3). 2 → 64 bins.
const HIST_BITS: u32 = 2;
const HIST_BINS: usize = 1 << (3 * HIST_BITS);

/// Chroma difference unit — Δu′v′ of this size counts as "one unit" of Δ.
const CHROMA_UNIT: f32 = 0.05;
/// Luminance difference unit, in linear Y (0..1).
const LUMA_UNIT: f32 = 0.25;
/// Below this linear Y a light's chroma is treated as noise (weight ramps to 0).
const CHROMA_TRUST_Y: f32 = 0.20;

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

/// α floor as a fraction of the preset ceiling.
const ALPHA_FLOOR_RATIO: f32 = 0.3;
/// Change-envelope release per frame (attack is instant).
const CHANGE_RELEASE: f32 = 0.85;
/// smoothstep bounds on the change envelope that map floor → ceiling.
const CHANGE_LO: f32 = 0.008;
const CHANGE_HI: f32 = 0.15;

/// Ambience memory follows the frame's ambience colour at `alpha · AMBIENCE_RATE`.
const AMBIENCE_RATE: f32 = 0.25;
/// A frame-statistics sample counts `1 + AMBIENCE_CHROMA_GAIN · (max − min) / 255` towards the
/// ambience colour's chromaticity. 2 keeps a white UI's tint shift under ~0.005 Δu′v′ while a frame
/// whose colour sits in a fifth of it no longer averages to grey; 20 turned white UIs blue.
const AMBIENCE_CHROMA_GAIN: f32 = 2.0;
/// Ambience lean for an on-screen light, from a structured to a flat frame.
const AMBIENCE_LEAN_MIN: f32 = 0.05;
const AMBIENCE_LEAN_MAX: f32 = 0.35;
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
    let luma = |c: [f32; 3]| 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    let y_weighted = luma(weighted);
    if y_weighted < 1e-6 {
        return plain;
    }
    // Capped so no channel leaves the gamut: a later per-channel clamp would shift the hue.
    let peak = weighted[0].max(weighted[1]).max(weighted[2]);
    let scale = (luma(plain) / y_weighted).min(1.0 / peak);
    [
        weighted[0] * scale,
        weighted[1] * scale,
        weighted[2] * scale,
    ]
}

/// sRGB's own curve, which this stage was tuned on; it parts from the outputs' 2.2 in the dark. One
/// entry past the last code, for a code between two.
fn srgb_to_linear_lut() -> [f32; 257] {
    #[cfg(test)]
    SRGB_LUT_BUILDS.with(|n| n.set(n.get() + 1));
    std::array::from_fn(|code| {
        let c = code.min(255) as f32 / 255.0;
        if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    })
}

fn linear_to_srgb_code(c: f32) -> f32 {
    let c = c.clamp(0.0, 1.0);
    let s = if c <= 0.003_130_8 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    };
    s * 255.0
}

// Per-thread, like `GAMMA_LUT_BUILDS`, so concurrent tests do not disturb the
// frame-budget guard that reads it.
#[cfg(test)]
thread_local! {
    static SRGB_LUT_BUILDS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
pub(crate) fn srgb_lut_builds_on_this_thread() -> usize {
    SRGB_LUT_BUILDS.with(|n| n.get())
}

/// Linear sRGB (D65) → (Y, u′, v′). Black maps to D65 white chroma so a black
/// light differs from anything only in luminance.
fn linear_to_yuv(rgb: [f32; 3]) -> (f32, f32, f32) {
    let [r, g, b] = rgb;
    let x = 0.4124 * r + 0.3576 * g + 0.1805 * b;
    let y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let z = 0.0193 * r + 0.1192 * g + 0.9505 * b;
    let denom = x + 15.0 * y + 3.0 * z;
    if denom <= 1e-6 {
        return (0.0, 0.1978, 0.4683);
    }
    (y, 4.0 * x / denom, 9.0 * y / denom)
}

fn smoothstep(lo: f32, hi: f32, x: f32) -> f32 {
    let t = ((x - lo) / (hi - lo)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Perceptual distance² between two lights, in Δ units. Chroma counts only as
/// far as the darker of the two is bright enough for its chroma to mean
/// anything; luminance always counts.
fn light_distance_sq(a: (f32, f32, f32), b: (f32, f32, f32)) -> f32 {
    let du = a.1 - b.1;
    let dv = a.2 - b.2;
    let chroma_trust = (a.0.min(b.0) / CHROMA_TRUST_Y).clamp(0.0, 1.0);
    let chroma = (du * du + dv * dv) / (CHROMA_UNIT * CHROMA_UNIT);
    let dy = (a.0 - b.0) / LUMA_UNIT;
    chroma_trust * chroma + dy * dy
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
    /// Free-standing lights at 2-D positions in one shared unit (Hue space).
    Points(Vec<(f32, f32)>),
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
    lut: [f32; 257],
    hist_prev: Option<[u32; HIST_BINS]>,
    hist_cur: [u32; HIST_BINS],
    change_env: f32,
    last_change: f32,
    frame_mean: [f32; 3],
    ambience: Option<[f32; 3]>,
    /// α resolved for the current frame by `observe_frame`.
    alpha: f32,
    /// Time since the previous observed frame; scales the per-frame rates.
    frame_interval: Duration,
    // Scratch, reused so the hot path allocates nothing after warm-up.
    lin: Vec<[f32; 3]>,
    yuv: Vec<(f32, f32, f32)>,
    adjacent: Vec<f32>,
    wide: Vec<[f32; 3]>,
    y_narrow: Vec<f32>,
}

impl Default for SceneAnalyzer {
    fn default() -> Self {
        Self::new()
    }
}

impl SceneAnalyzer {
    pub fn new() -> Self {
        Self {
            lut: srgb_to_linear_lut(),
            hist_prev: None,
            hist_cur: [0; HIST_BINS],
            change_env: 0.0,
            last_change: 0.0,
            frame_mean: [0.0; 3],
            ambience: None,
            alpha: 0.0,
            frame_interval: SMOOTHING_REFERENCE_INTERVAL,
            lin: Vec::new(),
            yuv: Vec::new(),
            adjacent: Vec::new(),
            wide: Vec::new(),
            y_narrow: Vec::new(),
        }
    }

    /// The next frame measures no change: the rectangle it is read in moved
    /// (the black-border crop), so a histogram difference would be the move,
    /// not the picture, and would read as a cut.
    pub fn forget_previous_frame(&mut self) {
        self.hist_prev = None;
    }

    /// `observe_frame_after` one reference interval after the previous frame.
    #[cfg(test)]
    pub fn observe_frame(
        &mut self,
        frame: &CapturedFrame,
        insets: &BlackBorderInsets,
        alpha_ceiling: f32,
    ) {
        self.observe_frame_after(frame, insets, alpha_ceiling, SMOOTHING_REFERENCE_INTERVAL);
    }

    /// One pass over the frame (inside the border insets): frame mean, change
    /// histogram, and from those the movement envelope, this frame's α, and
    /// the ambience memory. Call once per new frame, before `process`;
    /// `since_previous` is the time since the last call.
    pub fn observe_frame_after(
        &mut self,
        frame: &CapturedFrame,
        insets: &BlackBorderInsets,
        alpha_ceiling: f32,
        since_previous: Duration,
    ) {
        self.frame_interval = since_previous;
        let w = frame.width as usize;
        let h = frame.height as usize;
        let alpha_ceiling = alpha_ceiling.clamp(0.05, 1.0);
        let alpha_floor = alpha_ceiling * ALPHA_FLOOR_RATIO;

        self.hist_cur = [0; HIST_BINS];
        let mut sum = [0f32; 3];
        let mut weighted = [0f32; 3];
        let mut weight_total = 0f32;
        let mut count = 0u32;
        if w > 0 && h > 0 && !frame.pixels_rgb.is_empty() {
            let (rows, cols) = insets.content_bounds(w, h);
            let shift = 8 - HIST_BITS;
            // 640×360 → ~3 600 samples.
            let stride = scan_step(w.max(h));
            let mut row = rows.start;
            while row < rows.end {
                let mut col = cols.start;
                while col < cols.end {
                    if let Some(px) = frame.pixels_rgb.get(row * w + col) {
                        let lin = [
                            self.lut[px[0] as usize],
                            self.lut[px[1] as usize],
                            self.lut[px[2] as usize],
                        ];
                        sum[0] += lin[0];
                        sum[1] += lin[1];
                        sum[2] += lin[2];
                        let spread = px[0].max(px[1]).max(px[2]) - px[0].min(px[1]).min(px[2]);
                        let weight = 1.0 + AMBIENCE_CHROMA_GAIN * f32::from(spread) / 255.0;
                        weighted[0] += weight * lin[0];
                        weighted[1] += weight * lin[1];
                        weighted[2] += weight * lin[2];
                        weight_total += weight;
                        let bin = (((px[0] >> shift) as usize) << (2 * HIST_BITS))
                            | (((px[1] >> shift) as usize) << HIST_BITS)
                            | ((px[2] >> shift) as usize);
                        self.hist_cur[bin] += 1;
                        count += 1;
                    }
                    col += stride;
                }
                row += stride;
            }
        }

        let change = match (count, self.hist_prev.as_ref()) {
            (0, _) | (_, None) => 0.0,
            (n, Some(prev)) => {
                let l1: u32 = self
                    .hist_cur
                    .iter()
                    .zip(prev.iter())
                    .map(|(a, b)| a.abs_diff(*b))
                    .sum();
                (l1 as f32 / (2.0 * n as f32)).clamp(0.0, 1.0)
            }
        };
        if count > 0 {
            self.hist_prev = Some(self.hist_cur);
            let n = count as f32;
            self.frame_mean = [sum[0] / n, sum[1] / n, sum[2] / n];
        }

        // Instant attack, slow release: a cut is followed at once, a lull is
        // trusted only after it has lasted.
        self.last_change = change;
        self.change_env = if change > self.change_env {
            change
        } else {
            self.change_env * retention_for_interval(CHANGE_RELEASE, self.frame_interval)
        };
        self.alpha = alpha_floor
            + (alpha_ceiling - alpha_floor) * smoothstep(CHANGE_LO, CHANGE_HI, self.change_env);

        if count > 0 {
            let target = ambience_target(
                self.frame_mean,
                [
                    weighted[0] / weight_total,
                    weighted[1] / weight_total,
                    weighted[2] / weight_total,
                ],
            );
            let rate = rate_for_interval(self.alpha * AMBIENCE_RATE, self.frame_interval);
            self.ambience = Some(match self.ambience {
                None => target,
                Some(prev) => [
                    prev[0] + rate * (target[0] - prev[0]),
                    prev[1] + rate * (target[1] - prev[1]),
                    prev[2] + rate * (target[2] - prev[2]),
                ],
            });
        }
    }

    /// EWMA α every sink must use this frame. Never above the ceiling passed to
    /// `observe_frame`.
    pub fn alpha(&self) -> f32 {
        self.alpha
    }

    /// Movement envelope in [0, 1] — exposed for telemetry and tests.
    pub fn change_envelope(&self) -> f32 {
        self.change_env
    }

    /// Raw histogram change of the last frame, before the envelope.
    pub fn last_change(&self) -> f32 {
        self.last_change
    }

    /// Ambience colour in codes, if a frame has been observed.
    pub fn ambience_codes(&self) -> Option<[u8; 3]> {
        self.ambience
            .map(|light| light.map(|v| linear_to_srgb_code(v).round() as u8))
    }

    /// Relate the lights of one set to each other and to the ambience colour,
    /// in place: codes from 0 to 255, whole or not, and never rounded. `affinity` is per light (`1.0` = on the screen edge); a
    /// shorter slice is treated as `1.0` for the missing tail.
    pub fn process(
        &mut self,
        codes: &mut [[f32; 3]],
        topology: &LightTopology,
        affinity: &[f32],
        state: &mut LightSetState,
    ) {
        let n = codes.len();
        if n == 0 {
            return;
        }
        self.lin.clear();
        self.yuv.clear();
        for rgb in codes.iter() {
            let lin = rgb.map(|code| {
                let below = (code.clamp(0.0, 255.0)) as usize;
                self.lut[below] + (code - below as f32) * (self.lut[below + 1] - self.lut[below])
            });
            self.lin.push(lin);
            self.yuv.push(linear_to_yuv(lin));
        }

        // Per-frame separation scale: what "unusually different" means here.
        self.adjacent.clear();
        match topology {
            LightTopology::Chain { closed } => {
                for i in 0..n.saturating_sub(1) {
                    self.adjacent
                        .push(light_distance_sq(self.yuv[i], self.yuv[i + 1]).sqrt());
                }
                if *closed && n > 2 {
                    self.adjacent
                        .push(light_distance_sq(self.yuv[n - 1], self.yuv[0]).sqrt());
                }
            }
            LightTopology::Points(pos) => {
                for i in 0..n {
                    for j in (i + 1)..n {
                        if pos.len() > i && pos.len() > j {
                            self.adjacent
                                .push(light_distance_sq(self.yuv[i], self.yuv[j]).sqrt());
                        }
                    }
                }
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

        // Bilateral pass: wide kernel on RGB (chroma), narrow kernel on Y.
        self.wide.clear();
        self.wide.resize(n, [0.0; 3]);
        self.y_narrow.clear();
        self.y_narrow.resize(n, 0.0);
        let (chroma_sigma, luma_sigma) = match topology {
            LightTopology::Chain { .. } => (CHROMA_SPATIAL_SIGMA_CHAIN, LUMA_SPATIAL_SIGMA_CHAIN),
            LightTopology::Points(_) => (CHROMA_SPATIAL_SIGMA_POINTS, LUMA_SPATIAL_SIGMA_POINTS),
        };
        let inv_2sc2 = 1.0 / (2.0 * chroma_sigma * chroma_sigma);
        let inv_2sy2 = 1.0 / (2.0 * luma_sigma * luma_sigma);

        for i in 0..n {
            let mut acc = [0f32; 3];
            let mut wsum_c = 0f32;
            let mut acc_y = 0f32;
            let mut wsum_y = 0f32;
            let mut visit = |j: usize, dist_sq: f32, this: &Self| {
                let range = (-light_distance_sq(this.yuv[i], this.yuv[j]) * inv_2sr2).exp();
                let wc = (-dist_sq * inv_2sc2).exp() * range;
                let wy = (-dist_sq * inv_2sy2).exp() * range;
                acc[0] += wc * this.lin[j][0];
                acc[1] += wc * this.lin[j][1];
                acc[2] += wc * this.lin[j][2];
                wsum_c += wc;
                acc_y += wy * this.yuv[j].0;
                wsum_y += wy;
            };
            match topology {
                LightTopology::Chain { closed } => {
                    for k in 1..=CHAIN_RADIUS {
                        let d = (k * k) as f32;
                        if i >= k {
                            visit(i - k, d, self);
                        } else if *closed && n > CHAIN_RADIUS * 2 {
                            visit(n - (k - i), d, self);
                        }
                        if i + k < n {
                            visit(i + k, d, self);
                        } else if *closed && n > CHAIN_RADIUS * 2 {
                            visit(i + k - n, d, self);
                        }
                    }
                }
                LightTopology::Points(pos) => {
                    if let Some(&(xi, yi)) = pos.get(i) {
                        for (j, &(xj, yj)) in pos.iter().enumerate().take(n) {
                            if j != i {
                                let dx = xi - xj;
                                let dy = yi - yj;
                                visit(j, dx * dx + dy * dy, self);
                            }
                        }
                    }
                }
            }
            // Self weight is 1 on both kernels.
            acc[0] += self.lin[i][0];
            acc[1] += self.lin[i][1];
            acc[2] += self.lin[i][2];
            wsum_c += 1.0;
            acc_y += self.yuv[i].0;
            wsum_y += 1.0;

            self.wide[i] = [acc[0] / wsum_c, acc[1] / wsum_c, acc[2] / wsum_c];
            self.y_narrow[i] = acc_y / wsum_y;
        }

        // Ambience lean for an on-screen light this frame. Structure is how far
        // the lights sit from the ambience colour — not neighbour contrast, which
        // reads a two-flat-region frame (sky over grass) as flat.
        let ambience = self.ambience.unwrap_or(self.frame_mean);
        let ambience_yuv = linear_to_yuv(ambience);
        let spread = self
            .yuv
            .iter()
            .map(|&l| light_distance_sq(l, ambience_yuv).sqrt())
            .sum::<f32>()
            / n as f32;
        let contrast = (spread / CONTRAST_REF).clamp(0.0, 1.0);
        let lean = AMBIENCE_LEAN_MIN + (AMBIENCE_LEAN_MAX - AMBIENCE_LEAN_MIN) * (1.0 - contrast);
        state.last_spread = spread;
        state.last_lean = lean;

        for (i, code) in codes.iter_mut().enumerate() {
            let wide = self.wide[i];
            let y_wide = 0.2126 * wide[0] + 0.7152 * wide[1] + 0.0722 * wide[2];
            let scale = if y_wide > 1e-6 {
                self.y_narrow[i] / y_wide
            } else {
                1.0
            };
            let filtered = [wide[0] * scale, wide[1] * scale, wide[2] * scale];
            let aff = affinity.get(i).copied().unwrap_or(1.0).clamp(0.0, 1.0);
            let b = 1.0 - aff * (1.0 - lean);
            for c in 0..3 {
                code[c] = linear_to_srgb_code(filtered[c] + b * (ambience[c] - filtered[c]));
            }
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

    /// `process`, to the nearest whole code.
    fn relate(
        scene: &mut SceneAnalyzer,
        colors: &mut [[u8; 3]],
        topology: &LightTopology,
        affinity: &[f32],
        state: &mut LightSetState,
    ) {
        let mut codes: Vec<[f32; 3]> = colors.iter().map(|rgb| rgb.map(f32::from)).collect();
        scene.process(&mut codes, topology, affinity, state);
        for (color, code) in colors.iter_mut().zip(codes) {
            *color = code.map(|v| v.round() as u8);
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
        let lut = srgb_to_linear_lut();
        let yuv: Vec<_> = colors
            .iter()
            .map(|c| linear_to_yuv([lut[c[0] as usize], lut[c[1] as usize], lut[c[2] as usize]]))
            .collect();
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
    fn alpha_never_exceeds_ceiling_and_reaches_floor_when_static() {
        let mut a = SceneAnalyzer::new();
        let ceiling = 0.35;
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
            a.observe_frame(&f, &insets, ceiling);
            assert!(a.alpha() <= ceiling + 1e-6, "alpha {} > ceiling", a.alpha());
            assert!(a.alpha() >= ceiling * ALPHA_FLOOR_RATIO - 1e-6);
        }
        for _ in 0..60 {
            a.observe_frame(&uniform([10, 10, 10]), &insets, ceiling);
        }
        assert!(
            (a.alpha() - ceiling * ALPHA_FLOOR_RATIO).abs() < 1e-3,
            "{}",
            a.alpha()
        );
    }

    // Measured on film content (Big Buck Bunny, 25 fps capture): ordinary motion
    // gives change ≈ 0.007–0.012, a hard cut ≈ 0.3. The window must let ordinary
    // motion lift alpha partway and a cut saturate it.
    #[test]
    fn ordinary_motion_lifts_alpha_partway_and_a_cut_saturates() {
        assert!(smoothstep(CHANGE_LO, CHANGE_HI, 0.012) > 0.0);
        assert!(smoothstep(CHANGE_LO, CHANGE_HI, 0.012) < 0.2);
        assert!(smoothstep(CHANGE_LO, CHANGE_HI, 0.005) == 0.0);
        assert!(smoothstep(CHANGE_LO, CHANGE_HI, 0.3) == 1.0);
    }

    #[test]
    fn hard_change_hits_ceiling_and_releases_gradually() {
        let mut a = SceneAnalyzer::new();
        let insets = BlackBorderInsets::default();
        for _ in 0..30 {
            a.observe_frame(&uniform([200, 40, 40]), &insets, 0.6);
        }
        assert!(a.alpha() < 0.2);
        a.observe_frame(&uniform([40, 40, 200]), &insets, 0.6);
        assert!((a.alpha() - 0.6).abs() < 1e-3, "{}", a.alpha());
        let mut last = a.alpha();
        let mut released = 0;
        for _ in 0..40 {
            a.observe_frame(&uniform([40, 40, 200]), &insets, 0.6);
            assert!(a.alpha() <= last + 1e-6);
            if a.alpha() < last {
                released += 1;
            }
            last = a.alpha();
        }
        assert!(
            released >= 5,
            "release should span several frames, got {released}"
        );
        assert!(last < 0.2);
    }

    #[test]
    fn slow_drift_keeps_alpha_at_floor() {
        let mut a = SceneAnalyzer::new();
        let insets = BlackBorderInsets::default();
        for i in 0..120u8 {
            a.observe_frame(&uniform([100 + i / 2, 80, 60]), &insets, 0.35);
        }
        assert!(a.alpha() < 0.35 * ALPHA_FLOOR_RATIO + 0.02, "{}", a.alpha());
    }

    fn luma(c: [f32; 3]) -> f32 {
        0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
    }

    fn chroma(c: [f32; 3]) -> f32 {
        let y = luma(c).max(1e-6);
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
        let (y, y_mean) = (luma(ambience), luma(a.frame_mean));
        assert!((y - y_mean).abs() <= 0.01 * y_mean, "{y} vs {y_mean}");
    }

    #[test]
    fn a_far_light_shows_the_minority_colour_the_plain_mean_greys_out() {
        let mut a = first_ambience(&grey_with_red(8));
        let plain = a.frame_mean.map(|v| linear_to_srgb_code(v).round() as u8);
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
