//! Subtitles are not light. A mean of light lets a line of white letters over a dark scene light the lamp
//! below it, so letters low in the picture are found, and count for nothing until they are not
//! letters any more but a white area.
//! docs/architecture/picture-quality.md, "Text is not light".

use super::ContentBounds;
use crate::commands::ambilight_capture::CapturedFrame;
use crate::commands::ambilight_scene::luminance;
use crate::commands::lighting_mode::smoothing::smoothstep;

/// Cells across the longer edge of a frame: every second pixel of 640.
const CELLS: usize = 320;

/// Pixels round one of a letter that count as part of it. Most of a thin letter is half covered.
const SOFT_EDGE: usize = 2;

/// Letters are white, or the yellow of subtitles: bright in red and green alike, and blue either as
/// bright or hardly there. Sand, skin and wood lie between the two.
const INK_LEVEL: u8 = 170;
const INK_APART: u8 = 24;
const YELLOW_BLUE: u8 = 110;

#[inline(always)]
fn is_ink([r, g, b]: [u8; 3]) -> bool {
    r > INK_LEVEL
        && g > INK_LEVEL
        && r.abs_diff(g) < INK_APART
        && (b < YELLOW_BLUE || b > INK_LEVEL && r.abs_diff(b).max(g.abs_diff(b)) < INK_APART)
}

/// Below this share of ink a region's white is letters, above the second an area, and it fades in
/// between.
const LETTERS: f32 = 0.15;
const AREA: f32 = 0.40;

/// Letters are more edge than ink, however close they stand, and an area is ink but for its rim: this
/// share of what is under both, to be one and the other. A line that fills a strip's whole depth has as
/// much ink as an area.
const STROKES: f32 = 0.55;
const SOLID: f32 = 0.80;

/// What is left of letters after that, the strokes too thin to be white, holds the region to this many
/// times the light most of it has.
const OVER_MEDIAN: f32 = 2.0;
/// Light as good as none.
const NO_LIGHT: f32 = 0.0015;

/// Where letters stand in the lowest quarter of a frame, away from its sides.
#[derive(Default)]
pub(super) struct TextGuard {
    step: usize,
    rows: std::ops::Range<usize>,
    cols: std::ops::Range<usize>,
    /// `u64`s a row of cells takes.
    words: usize,
    ink: Vec<u64>,
    near: Vec<u64>,
    found: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Under {
    Picture,
    /// The soft edge of a letter.
    Edge,
    Ink,
}

impl TextGuard {
    /// Letters nowhere: a picture painted for the lights.
    pub(super) fn clear(&mut self) {
        self.found = false;
    }

    /// Looks for letters in `frame` from `from_row` down.
    pub(super) fn read(
        &mut self,
        frame: &CapturedFrame,
        (rows, cols): &ContentBounds,
        from_row: usize,
    ) {
        let (w, h) = (frame.width as usize, frame.height as usize);
        self.found = false;
        self.step = (w.max(h) / CELLS).max(1);
        let side = cols.len() * 3 / 40;
        self.rows = from_row.max(rows.start).min(rows.end)..rows.end;
        self.cols = cols.start + side..cols.end - side;
        self.words = self.cols.len().div_ceil(self.step).div_ceil(64);
        self.ink.clear();
        self.ink
            .resize(self.words * self.rows.len().div_ceil(self.step), 0);
        if self.words == 0 {
            return;
        }
        let mut any = 0;
        let cells = self.rows.clone().step_by(self.step);
        for (row, line) in cells.zip(self.ink.chunks_mut(self.words)) {
            let Some(pixels) = frame
                .pixels_rgb
                .get(row * w + self.cols.start..row * w + self.cols.end)
            else {
                return;
            };
            for (cell, &px) in pixels.iter().step_by(self.step).enumerate() {
                if is_ink(px) {
                    line[cell / 64] |= 1 << (cell % 64);
                }
            }
            any |= line.iter().fold(0, |any, bits| any | bits);
        }
        self.found = any != 0;
        if self.found {
            self.spread();
        }
    }

    /// `near`: every cell within `SOFT_EDGE` of ink.
    fn spread(&mut self) {
        let reach = SOFT_EDGE.div_ceil(self.step);
        let lines = self.ink.len() / self.words;
        self.near.clear();
        self.near.resize(self.ink.len(), 0);
        for line in 0..lines {
            for from in line.saturating_sub(reach)..(line + reach + 1).min(lines) {
                let ink = &self.ink[from * self.words..(from + 1) * self.words];
                for word in 0..self.words {
                    let before = if word > 0 { ink[word - 1] } else { 0 };
                    let after = ink.get(word + 1).copied().unwrap_or(0);
                    let mut bits = ink[word];
                    for by in 1..=reach {
                        bits |= ink[word] << by | before >> (64 - by);
                        bits |= ink[word] >> by | after << (64 - by);
                    }
                    self.near[line * self.words + word] |= bits;
                }
            }
        }
    }

    pub(super) fn found(&self) -> bool {
        self.found
    }

    pub(super) fn at(&self, row: usize, col: usize) -> Under {
        if !self.rows.contains(&row) || !self.cols.contains(&col) {
            return Under::Picture;
        }
        let line = (row - self.rows.start) / self.step * self.words;
        let cell = (col - self.cols.start) / self.step;
        let has = |bits: &[u64]| bits[line + cell / 64] >> (cell % 64) & 1 == 1;
        if !has(&self.near) {
            Under::Picture
        } else if has(&self.ink) {
            Under::Ink
        } else {
            Under::Edge
        }
    }
}

/// The light of one region, what is under letters apart from the rest.
#[derive(Clone, Copy, Default)]
pub(super) struct Region {
    pub(super) picture: [f32; 3],
    pub(super) picture_weight: f32,
    pub(super) text: [f32; 3],
    pub(super) text_weight: f32,
    pub(super) ink_weight: f32,
}

impl Region {
    #[inline(always)]
    pub(super) fn add(&mut self, light: [f32; 3], weight: f32, under: Under) {
        let (sum, of) = match under {
            Under::Picture => (&mut self.picture, &mut self.picture_weight),
            Under::Edge | Under::Ink => (&mut self.text, &mut self.text_weight),
        };
        for c in 0..3 {
            sum[c] += weight * light[c];
        }
        *of += weight;
        if under == Under::Ink {
            self.ink_weight += weight;
        }
    }

    /// The region's light. `median` is the luminance most of it has, asked for only where there is ink.
    pub(super) fn light(&self, median: impl FnOnce() -> f32) -> [f32; 3] {
        let weight = self.picture_weight + self.text_weight;
        if weight <= 0.0 {
            return [0.0; 3];
        }
        let all = || std::array::from_fn(|c| (self.picture[c] + self.text[c]) / weight);
        if self.ink_weight <= 0.0 {
            return all();
        }
        let area = smoothstep(LETTERS, AREA, self.ink_weight / weight)
            * smoothstep(STROKES, SOLID, self.ink_weight / self.text_weight);
        let counted = self.picture_weight + area * self.text_weight;
        let light: [f32; 3] = if counted > 0.0 {
            std::array::from_fn(|c| (self.picture[c] + area * self.text[c]) / counted)
        } else {
            all()
        };
        if area >= 1.0 {
            return light;
        }
        let most = (OVER_MEDIAN * median()).max(NO_LIGHT);
        let held = (most / luminance(light).max(1e-9)).min(1.0);
        light.map(|v| v * (held + (1.0 - held) * area))
    }
}

pub(super) fn median_of(values: &mut [f32]) -> f32 {
    if values.is_empty() {
        return 0.0;
    }
    let middle = values.len() / 2;
    *values.select_nth_unstable_by(middle, f32::total_cmp).1
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(w: usize, h: usize, white: impl Fn(usize, usize) -> bool) -> TextGuard {
        let pixels = (0..w * h)
            .map(|i| {
                if white(i / w, i % w) {
                    [230; 3]
                } else {
                    [40, 30, 20]
                }
            })
            .collect();
        let mut guard = TextGuard::default();
        guard.read(
            &CapturedFrame::new(w as u32, h as u32, pixels),
            &(0..h, 0..w),
            h * 3 / 4,
        );
        guard
    }

    #[test]
    fn a_letter_and_its_soft_edge_are_found_where_letters_stand() {
        // Rows of words that end in the middle of a `u64` and one that crosses two.
        for col in [100, 174, 176, 300, 500] {
            let guard = read(640, 360, |r, c| r == 320 && c == col);
            assert!(guard.found());
            for row in 316..325 {
                for near in col - 4..col + 5 {
                    let apart = row_col_apart(row, near, 320, col);
                    let under = guard.at(row, near);
                    if apart == 0 {
                        assert!(under == Under::Ink);
                    } else if apart <= 2 {
                        assert!(under != Under::Picture, "{row},{near} of {col}");
                    } else if apart > 3 {
                        assert!(under == Under::Picture, "{row},{near} of {col}");
                    }
                }
            }
        }
        let outside = |r: usize, c: usize| r < 270 || !(48..592).contains(&c);
        assert!(!read(640, 360, outside).found(), "above, and at the sides");
    }

    fn row_col_apart(row: usize, col: usize, to_row: usize, to_col: usize) -> usize {
        row.abs_diff(to_row).max(col.abs_diff(to_col))
    }

    #[test]
    fn letters_are_white_or_yellow() {
        for ink in [[235; 3], [171, 180, 190], [255, 255, 0], [250, 235, 60]] {
            assert!(is_ink(ink), "{ink:?}");
        }
        for other in [
            [170; 3],
            [255, 190, 180],
            [205, 185, 150],
            [255, 190, 90],
            [180, 190, 255],
        ] {
            assert!(!is_ink(other), "{other:?}");
        }
    }

    #[test]
    fn few_white_pixels_count_for_nothing_and_an_area_counts_in_full() {
        let region = |ink: f32| Region {
            picture: [0.01 * (1.0 - ink); 3],
            picture_weight: 1.0 - ink,
            text: [ink; 3],
            text_weight: ink,
            ink_weight: ink,
        };
        let light = |ink: f32| region(ink).light(|| 0.01)[1];
        assert!((light(0.1) - 0.01).abs() < 1e-6);
        assert!((light(0.5) - 0.505).abs() < 1e-6);
        let mut last = light(0.0);
        for step in 1..=100 {
            let now = light(step as f32 / 100.0);
            assert!(
                now >= last - 1e-6 && now - last < 0.12,
                "{step}: {last} to {now}"
            );
            last = now;
        }
    }

    /// Strokes too thin for any pixel of them to be white still brighten what is left.
    #[test]
    fn what_letters_leave_behind_is_held_to_what_most_of_the_region_shows() {
        let region = Region {
            picture: [0.1; 3],
            picture_weight: 0.9,
            text: [0.1; 3],
            text_weight: 0.1,
            ink_weight: 0.05,
        };
        assert!((luminance(region.light(|| 0.02)) - 0.04).abs() < 1e-6);
        assert!((luminance(region.light(|| 0.0)) - NO_LIGHT).abs() < 1e-6);
    }
}
