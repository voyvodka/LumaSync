//! Subtitles are not light. A mean of light lets a line of white letters over a dark scene light the lamp
//! below it, so letters low in the picture are found, and count for nothing until they are not
//! letters any more but a white area.
//! docs/architecture/picture-quality.md, "Text is not light".

use super::ContentBounds;
use crate::commands::ambilight_capture::CapturedFrame;
use crate::commands::ambilight_scene::luminance;
use crate::commands::lighting_mode::smoothing::smoothstep;

/// Cells along the longer edge of a frame, and reads along a strip's: every second pixel of 640.
pub(super) const CELLS: usize = 320;

/// Pixels round one of a letter that count as part of it. Most of a thin letter is half covered.
const SOFT_EDGE: usize = 2;

/// Letters are grey up to white, or the yellow of subtitles: red and green alike, and blue either as
/// much or hardly there. Sand, skin and wood lie between the two.
const INK_APART: u8 = 24;

#[inline(always)]
fn is_ink([r, g, b]: [u8; 3]) -> bool {
    r.abs_diff(g) < INK_APART
        && (r.abs_diff(b).max(g.abs_diff(b)) < INK_APART
            || u16::from(b) * 9 < u16::from(g) * 4 + 120)
}

/// No stroke of a letter is this many cells wide both ways. What is, a lamp, a moon or a page, is the
/// picture, however white.
const THICK: usize = 6;
/// Nor is one this many cells long, however thin: that is the margin of a white band with a line on it.
const LONG: usize = 24;
const RIM: usize = THICK - 1;

/// Whether something thin stands out from what is behind it: by twice its light and a little. There is
/// no level of its own to it, or a line that fades in would light the lamps until it got there.
#[inline(always)]
fn stands_out(level: u8, behind: u8) -> bool {
    u16::from(level) * 8 > u16::from(behind) * 11 + 64
}

/// Every cell picked against the one `ahead` of it, which with `spare` is one vector step for many.
fn with_next(cells: &mut Vec<u8>, spare: &mut Vec<u8>, ahead: usize, pick: impl Fn(u8, u8) -> u8) {
    let (pairs, rest) = cells.split_at(cells.len().saturating_sub(ahead));
    spare.clear();
    spare.extend(
        pairs
            .iter()
            .zip(&cells[cells.len() - pairs.len()..])
            .map(|(&a, &b)| pick(a, b)),
    );
    spare.extend_from_slice(rest);
    std::mem::swap(cells, spare);
}

/// Takes off whatever is bright and does not fill a stretch of `1 + by` cells, `apart` from each other:
/// the least of every stretch, then the most of all those a cell is in. What was at a cell is as far
/// back as the stretch is long.
fn take_off_thin(cells: &mut Vec<u8>, spare: &mut Vec<u8>, by: &[usize], apart: &[usize]) {
    let steps = || {
        by.iter()
            .flat_map(|by| apart.iter().map(move |apart| by * apart))
    };
    steps().for_each(|ahead| with_next(cells, spare, ahead, u8::min));
    steps().for_each(|ahead| with_next(cells, spare, ahead, u8::max));
}

/// Below this share of ink a region's white is letters, above the second an area, and it fades in
/// between.
const LETTERS: f32 = 0.15;
const AREA: f32 = 0.40;

/// Letters are more edge than ink, however close they stand, and an area is ink but for its rim: this
/// share of what is under both, to be one and the other. A line that fills a strip's whole depth has as
/// much ink as an area, and in bold letters nearly six tenths of it is.
const STROKES: f32 = 0.62;
const SOLID: f32 = 0.75;

/// A region's light is that of the picture beside its letters, where that is this much of the region.
/// With less of it, no part at all in the end, it is the light of the whole, held to this many times
/// what is behind the letters.
const ENOUGH: f32 = 0.05;
const OVER_BEHIND: f32 = 1.25;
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
    /// How bright each cell is, by its green alone, which ink has as much of as of anything. With the
    /// `RIM` cells round them all: whatever thick thing reaches in from there is thick. Black outside
    /// the frame.
    levels: Vec<u8>,
    /// Cells from one line of `levels` to the next.
    padded: usize,
    /// `levels` with everything thinner than `THICK` taken off.
    behind: Vec<u8>,
    /// The cells of each line and one of black, with everything shorter than `LONG` taken off.
    long: Vec<u8>,
    spare: Vec<u8>,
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
        let side = cols.len() * 3 / 40 / self.step * self.step;
        self.rows = from_row.max(rows.start).min(rows.end)..rows.end;
        self.cols = cols.start + side..cols.end - side;
        self.words = self.cells().div_ceil(64);
        self.ink.clear();
        self.ink
            .resize(self.words * self.rows.len().div_ceil(self.step), 0);
        if self.words == 0 {
            return;
        }
        self.padded = self.cells() + 2 * RIM;
        let lines = self.rows.len().div_ceil(self.step);
        self.levels.clear();
        self.levels.resize(self.padded * (lines + 2 * RIM), 0);
        if frame.pixels_rgb.len() < w * h {
            return;
        }
        let rim = RIM * self.step;
        let first = rim.saturating_sub(self.cols.start).div_ceil(self.step);
        let left = self.cols.start + first * self.step - rim;
        for (line, levels) in self.levels.chunks_mut(self.padded).enumerate() {
            let row = self.rows.start + line * self.step;
            if (rim..rows.end + rim).contains(&row) {
                let pixels = &frame.pixels_rgb[(row - rim) * w + left..(row - rim + 1) * w];
                let cells = levels[first..].iter_mut().zip(pixels.chunks(self.step));
                cells.for_each(|(cell, pixels)| *cell = pixels[0][1]);
            }
        }
        self.behind.clone_from(&self.levels);
        let square = [1, self.padded];
        take_off_thin(&mut self.behind, &mut self.spare, &[1, 2, 2], &square);
        let width = self.cells();
        let cells = self.rows.clone().step_by(self.step);
        for (line, (row, ink)) in cells.zip(self.ink.chunks_mut(self.words)).enumerate() {
            let levels = (line + RIM) * self.padded + RIM;
            let levels = self.levels[levels..levels + width].chunks(64);
            let behind = line * self.padded;
            let behind = self.behind[behind..behind + width].chunks(64);
            for (word, (bits, (levels, behind))) in
                ink.iter_mut().zip(levels.zip(behind)).enumerate()
            {
                let mut pairs = levels.iter().zip(behind).map(|(&l, &b)| stands_out(l, b));
                // Most of a picture has nothing thin in it, and all of the pairs at once are one look.
                if !pairs.clone().fold(false, |any, out| any | out) {
                    continue;
                }
                let first = row * w + self.cols.start + word * 64 * self.step;
                for cell in 0..levels.len() {
                    if pairs.next() == Some(true)
                        && is_ink(frame.pixels_rgb[first + cell * self.step])
                    {
                        *bits |= 1 << cell;
                    }
                }
                self.found |= *bits != 0;
            }
        }
        if self.found {
            let brightest = self.keep_short();
            self.spread();
            // More letter than edge: at least half the light of the brightest.
            let half = (f32::from(brightest) * 0.5f32.powf(1.0 / 2.2)) as u8;
            self.keep(|_, _, _, level| level >= half);
        }
    }

    /// The levels of a line of cells.
    fn line(&self, line: usize) -> &[u8] {
        let start = (line + RIM) * self.padded + RIM;
        &self.levels[start..start + self.cells()]
    }

    /// Leaves as ink what is no part of something long, and says how bright the brightest of it is.
    fn keep_short(&mut self) -> u8 {
        let mut long = std::mem::take(&mut self.long);
        long.clear();
        long.resize(LONG - 1, 0);
        let lines = self.ink.len() / self.words;
        for line in 0..lines {
            long.extend_from_slice(self.line(line));
            long.push(0);
        }
        take_off_thin(&mut long, &mut self.spare, &[1, 2, 4, 8, 8], &[1]);
        self.long = long;
        let (apart, mut brightest) = (self.cells() + 1, 0);
        self.keep(|guard, line, cell, level| {
            let short = stands_out(level, guard.long[line * apart + cell]);
            brightest = brightest.max(if short { level } else { 0 });
            short
        });
        brightest
    }

    /// Leaves the ink that `still` is, asked with its line, cell and level.
    fn keep(&mut self, mut still: impl FnMut(&Self, usize, usize, u8) -> bool) {
        let mut ink = std::mem::take(&mut self.ink);
        for (line, ink) in ink.chunks_mut(self.words).enumerate() {
            let levels = self.line(line);
            for (word, bits) in ink.iter_mut().enumerate() {
                let mut left = *bits;
                while left != 0 {
                    let bit = left.trailing_zeros() as usize;
                    left &= left - 1;
                    let cell = word * 64 + bit;
                    if !still(self, line, cell, levels[cell]) {
                        *bits &= !(1 << bit);
                    }
                }
            }
        }
        self.ink = ink;
    }

    /// Cells across.
    fn cells(&self) -> usize {
        self.cols.len().div_ceil(self.step)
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

    /// The columns of `row` that lie under letters, and whether there is ink: a cell apart, from the
    /// first column of the picture on.
    pub(super) fn letters_in(&self, row: usize) -> impl Iterator<Item = (usize, bool)> + '_ {
        let line = if self.found && self.rows.contains(&row) {
            (row - self.rows.start) / self.step * self.words
        } else {
            self.near.len()
        };
        let near = self.near[line..].iter().take(self.words).enumerate();
        let letters = near.flat_map(move |(word, &near)| {
            let ink = self.ink[line + word];
            let next = |left: u64| (left != 0).then_some(left);
            let bits = std::iter::successors(next(near), move |left| next(left & (left - 1)));
            bits.map(move |left| {
                let bit = left.trailing_zeros() as usize;
                let col = self.cols.start + (word * 64 + bit) * self.step;
                (col, ink >> bit & 1 == 1)
            })
        });
        // The soft edge of the last cell may lie past it.
        letters.take_while(|&(col, _)| col < self.cols.end)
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

    /// The region's light. `behind` is the luminance behind its letters, asked for only where there is
    /// too little beside them to go by.
    pub(super) fn light(&self, behind: impl FnOnce() -> f32) -> [f32; 3] {
        let weight = self.picture_weight + self.text_weight;
        if weight <= 0.0 {
            return [0.0; 3];
        }
        let whole: [f32; 3] = std::array::from_fn(|c| (self.picture[c] + self.text[c]) / weight);
        if self.text_weight <= 0.0 {
            return whole;
        }
        let area = smoothstep(LETTERS, AREA, self.ink_weight / weight)
            * smoothstep(STROKES, SOLID, self.ink_weight / self.text_weight);
        let beside = smoothstep(0.0, ENOUGH, self.picture_weight / weight);
        let mut picture = [0.0; 3];
        if beside > 0.0 {
            picture = self.picture.map(|v| beside * v / self.picture_weight);
        }
        if beside < 1.0 {
            let most = (OVER_BEHIND * behind()).max(NO_LIGHT);
            let held = (most / luminance(whole).max(1e-9)).min(1.0);
            picture = std::array::from_fn(|c| picture[c] + (1.0 - beside) * held * whole[c]);
        }
        std::array::from_fn(|c| picture[c] + area * (whole[c] - picture[c]))
    }
}

/// The value one in `parts` of `values` are under.
pub(super) fn one_in(parts: usize, values: &mut [f32]) -> f32 {
    if values.is_empty() {
        return 0.0;
    }
    let at = values.len() / parts;
    *values.select_nth_unstable_by(at, f32::total_cmp).1
}

/// Letters cover less than three quarters of anything, so what a quarter of it is under is behind them.
pub(super) const BEHIND: usize = 4;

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
            [170, 140, 170],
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

    /// Letters that fill a region leave nothing beside them, and it still has a light.
    #[test]
    fn a_region_full_of_letters_has_the_light_behind_them() {
        let region = |beside: f32| Region {
            picture: [0.1 * beside; 3],
            picture_weight: beside,
            text: [0.4 * (1.0 - beside); 3],
            text_weight: 1.0 - beside,
            ink_weight: 0.45 * (1.0 - beside),
        };
        for beside in [0.0, 1e-6, 1e-3] {
            let light = region(beside).light(|| 0.1)[1];
            assert!((light - 0.125).abs() < 1e-3, "{beside}: {light}");
        }
        assert!((region(0.5).light(|| 0.0)[1] - 0.1).abs() < 1e-6);
        // As bright behind as in front, there were no letters.
        assert!((region(0.0).light(|| 0.4)[1] - 0.4).abs() < 1e-6);
    }
}
