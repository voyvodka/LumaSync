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
const THICK: usize = 7;
/// What stands behind all of them is as wide as this.
const GROUND: usize = 9;
/// A stroke is no wider than this many cells. What is between the two is as much picture as it is wide:
/// a yes or no for it would switch a lamp on the wall with every pixel a ball in the picture moves.
const STROKE: usize = 4;
/// Where the parts of a letter meet it is this many cells wider than a stroke.
const BULGE: f32 = 0.5;
/// Of a thing that stands alone and is no wider than this many cells the light can be summed up, which is
/// the same wherever it falls on the cells.
const ALONE: usize = 10;
/// It stands less and less alone until this many cells of white are right round the square it is in: an
/// arm of a bold letter is as many.
const ARM: f32 = 3.0;
/// It is a thing if this much of the light is in the darkest of four cells each way, and none below the
/// first: between the strokes of a small letter, narrower than a cell, there is not half of it.
const HOLLOW: f32 = 0.5;
const FILLED: f32 = 0.6;
/// No letter is this many cells long, however thin: that is the margin of a white band with a line on it.
const LONG: usize = 24;
/// Letters keep this share of the picture's width away from its sides, and of its height from where the
/// guard begins. They are looked for less and less on the way there.
const NEAR_THE_SIDE: f32 = 0.05;
const NEAR_THE_TOP: f32 = 0.05;
const RIM: usize = GROUND - 1;

/// Whether something thin stands out from what is behind it: by over half its light more, and a little.
/// There is no level of its own to it, or a line that fades in would light the lamps until it got there.
#[inline(always)]
fn stands_out(level: u8, behind: u8) -> bool {
    u16::from(level) * 8 > u16::from(behind) * 10 + 64
}

/// The green under every cell, `step` pixels apart: the mean of four of them. Of one alone it would
/// depend on where it fell how wide a thing is.
fn read_greens(cells: &mut [u8], upper: &[[u8; 3]], lower: &[[u8; 3]], step: usize) {
    let mean = |upper: &[[u8; 3]], lower: &[[u8; 3]]| {
        let last = upper.len() - 1;
        let greens = [upper[0][1], upper[last][1], lower[0][1], lower[last][1]];
        ((greens.map(u16::from).iter().sum::<u16>() + 2) / 4) as u8
    };
    if step == 1 {
        cells
            .iter_mut()
            .zip(upper)
            .for_each(|(cell, px)| *cell = px[1]);
    } else if step == 2 {
        // Every frame of 640, and pairs of a known length take half the time.
        let (upper, lower) = (upper.as_chunks::<2>().0, lower.as_chunks::<2>().0);
        for ((cell, upper), lower) in cells.iter_mut().zip(upper).zip(lower) {
            *cell = mean(upper, lower);
        }
    } else {
        for ((cell, upper), lower) in cells
            .iter_mut()
            .zip(upper.chunks(step))
            .zip(lower.chunks(step))
        {
            *cell = mean(upper, &lower[..upper.len()]);
        }
    }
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

/// Every cell becomes the least of the stretch of `1 + by` cells that it begins, `apart` from each other.
fn least_of(cells: &mut Vec<u8>, spare: &mut Vec<u8>, by: &[usize], apart: &[usize]) {
    for (by, apart) in by
        .iter()
        .flat_map(|by| apart.iter().map(move |apart| (by, apart)))
    {
        with_next(cells, spare, by * apart, u8::min);
    }
}

/// The same with the most of the stretch.
fn spread_most(cells: &mut Vec<u8>, spare: &mut Vec<u8>, by: &[usize], apart: &[usize]) {
    for (by, apart) in by
        .iter()
        .flat_map(|by| apart.iter().map(move |apart| (by, apart)))
    {
        with_next(cells, spare, by * apart, u8::max);
    }
}

/// `spread_most` of `cells`, into `most`.
fn most_of(
    most: &mut Vec<u8>,
    cells: &Vec<u8>,
    spare: &mut Vec<u8>,
    by: &[usize],
    apart: &[usize],
) {
    most.clone_from(cells);
    spread_most(most, spare, by, apart);
}

/// Takes off whatever is bright and does not fill a stretch of `1 + by` cells: the least of every
/// stretch, then the most of all those a cell is in. What was at a cell is as far back as the stretch is
/// long.
fn take_off_thin(cells: &mut Vec<u8>, spare: &mut Vec<u8>, by: &[usize], apart: &[usize]) {
    least_of(cells, spare, by, apart);
    spread_most(cells, spare, by, apart);
}

/// The first row anything is looked for in.
pub(super) fn guarded_from(height: usize) -> usize {
    height * 3 / 4
}

/// The same for a light that looks at much of the picture (`soft.rs`). It has what is above the lowest
/// quarter in sight as well, and a thing that sinks across a border there would go out before its eyes: so
/// letters are looked for from further up, and more and more until it cannot be seen that they are.
pub(super) fn guarded_from_afar(height: usize) -> usize {
    height * 3 / 5
}
/// How much of a letter in `row` counts as one for such a light.
pub(super) fn guard_from_afar(row: usize, height: usize) -> f32 {
    guarded_at(row, guarded_from_afar(height), 0.09 * height as f32)
}

fn guarded_at(row: usize, from: usize, over: f32) -> f32 {
    1.0 - even_steps(1.0 - (row as f32 - from as f32) / over)
}

/// From 0 to 1 as light that grows by even steps for the eye.
fn even_steps(at: f32) -> f32 {
    at.clamp(0.0, 1.0).powi(3)
}

/// Below this share of ink a region's white is letters, above the second an area, and it fades in
/// between.
const LETTERS: f32 = 0.25;
const AREA: f32 = 0.50;

/// Letters are more edge than ink, however close they stand, and an area is ink but for its rim: this
/// share of what is under both, to be one and the other. A line that fills a strip's whole depth has as
/// much ink as an area, and in bold letters with soft edges over six tenths of it is.
const STROKES: f32 = 0.70;
const SOLID: f32 = 0.74;

/// A region's light is that of the picture beside its letters, where that is this much of the region.
/// With less of it, no part at all in the end, it is the light of the whole, held to this many times
/// what is behind the letters.
const ENOUGH: f32 = 0.05;
pub(super) const OVER_BEHIND: f32 = 1.25;
/// Light as good as none.
const NO_LIGHT: f32 = 0.0015;

/// Every cell whose bit is set, by its line.
fn each(bits: &[u64], words: usize, mut take: impl FnMut(usize, usize)) {
    for (line, bits) in bits.chunks(words).enumerate() {
        for (word, &bits) in bits.iter().enumerate() {
            let mut left = bits;
            while left != 0 {
                take(line, word * 64 + left.trailing_zeros() as usize);
                left &= left - 1;
            }
        }
    }
}

/// The brightest of the nine cells round `here`.
#[inline(always)]
fn brightest_round(levels: &[u8], here: usize, padded: usize) -> u8 {
    let rows = [here - padded, here, here + padded];
    let most = rows.map(|at| levels[at - 1].max(levels[at]).max(levels[at + 1]));
    most[0].max(most[1]).max(most[2])
}

/// From a cell of ink back to the first of those round the square of `ALONE` it is in the middle of.
const TO_ROUND: usize = ALONE / 2 + 1;

/// Whether less than `ARM` cells as bright as `most` are round a square of `ALONE`, by what is behind its
/// middle: a quick look before the exact one.
fn seems_alone(levels: &[u8], padded: usize, behind: u8, most: u8) -> bool {
    let light = |level: &u8| u16::from(level.saturating_sub(behind));
    let line = |line: usize| &levels[line * padded..][..ALONE + 2];
    let ends = [line(0), line(ALONE + 1)];
    let ends: u16 = ends.into_iter().flatten().map(light).sum();
    let arm = ARM as u16 * u16::from(most - behind);
    ends < arm
        && ends
            + (1..=ALONE)
                .map(|at| light(&line(at)[0]) + light(&line(at)[ALONE + 1]))
                .sum::<u16>()
            < arm
}

/// How far from a stroke to `THICK` what is in a square of `ALONE` cells is, if nothing but it is there.
/// `light` begins with the first line of the cells round the square, `padded` from line to line; `solid`
/// is what fills four cells both ways.
#[inline]
fn alone_in(light: &[u8], padded: usize, solid: u8) -> f32 {
    let line = |line: usize| &light[line * padded..][..ALONE + 2];
    let sum = |cells: &[u8]| cells.iter().map(|&level| u16::from(level)).sum::<u16>();
    let (first, last) = (line(0), line(ALONE + 1));
    // Most of what is looked at is a letter with arms.
    let mut round = sum(first) + sum(last);
    let all = 255 * ARM as u16;
    if round >= all {
        return 0.0;
    }
    let (mut area, mut longest, mut most) = (0u16, 0u16, 1u8);
    let mut columns = [0u16; ALONE];
    for at in 1..=ALONE {
        let cells = line(at);
        round += u16::from(cells[0]) + u16::from(cells[ALONE + 1]);
        if round >= all {
            return 0.0;
        }
        let cells = &cells[1..=ALONE];
        let across = sum(cells);
        area += across;
        longest = longest.max(across);
        most = cells.iter().fold(most, |most, &level| most.max(level));
        for (column, &level) in columns.iter_mut().zip(cells) {
            *column += u16::from(level);
        }
    }
    let in_cells = |sum: u16| f32::from(sum) / f32::from(most);
    let tallest = columns.into_iter().fold(0, u16::max);
    let width = in_cells(longest.min(tallest)).min(in_cells(area).sqrt());
    let alone = (1.0 - in_cells(round) / ARM).max(0.0);
    smoothstep(HOLLOW, FILLED, in_cells(u16::from(solid)))
        * alone
        * past_a_stroke(width - STROKE as f32)
}

/// How far from a stroke to `THICK` a thing so many cells wider than a stroke is, from 0 to 1.
fn past_a_stroke(wider: f32) -> f32 {
    ((wider - BULGE) / ((THICK - 1 - STROKE) as f32 - BULGE)).clamp(0.0, 1.0)
}

/// How wide what stands out is, in the lines that have ink.
#[derive(Default)]
struct Widths {
    /// The least of every square so far.
    eroded: Vec<u8>,
    /// The levels with everything thinner taken off, for the widths between a stroke's and `THICK`.
    openings: [Vec<u8>; THICK - STROKE],
    /// The same for `GROUND`.
    ground: Vec<u8>,
    /// How far from a stroke to `THICK` each cell of ink is, and what is near it.
    wide: Vec<u8>,
    /// The same for what stands alone.
    alone: Vec<u8>,
    /// The levels less those of `ground`.
    above: Vec<u8>,
    /// Down to which line what is in each column has been found to stand alone and to be no letter.
    done: Vec<usize>,
    /// `Letter::beside`.
    beside: Vec<u8>,
}

/// Where letters stand in the lower part of a frame, away from its sides: in its lowest quarter for a light
/// that reads what is beside it, and from three fifths down for one that looks at much of the picture.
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
    /// What each cell counts as that is ink or near it. Nothing else of it means anything.
    letters: Vec<Letter>,
    widths: Widths,
    ink: Vec<u64>,
    near: Vec<u64>,
    found: bool,
}

/// What a cell under a letter counts as.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct Letter {
    /// How much of it is picture all the same: by how wide the thing is, and how close to where nothing
    /// is looked for.
    pub(super) picture: f32,
    /// The same before anything is made of where it stands: up and down it does not say yet.
    pub(super) from_afar: f32,
    /// How much of it the letter covers, by the brightest letter of the lowest quarter.
    pub(super) ink: f32,
    /// The same by the brightest of them all, which may stand further up.
    pub(super) ink_from_afar: f32,
    /// How much of a letter is beside it, in its faint edge or past it.
    pub(super) beside: f32,
}

impl TextGuard {
    /// Letters nowhere: a picture painted for the lights.
    pub(super) fn clear(&mut self) {
        self.found = false;
    }

    /// Looks for letters in `frame`.
    pub(super) fn read(&mut self, frame: &CapturedFrame, (rows, cols): &ContentBounds) {
        let (w, h) = (frame.width as usize, frame.height as usize);
        self.found = false;
        self.step = (w.max(h) / CELLS).max(1);
        let side = cols.len() * 3 / 40 / self.step * self.step;
        // The lowest quarter begins with a cell.
        let top = guarded_from(h);
        let from_row = top - (top - guarded_from_afar(h)) / self.step * self.step;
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
                let pixels = |row: usize| &frame.pixels_rgb[row * w + left..(row + 1) * w];
                let (upper, row) = (row - rim, (row - rim + self.step - 1).min(rows.end - 1));
                read_greens(&mut levels[first..], pixels(upper), pixels(row), self.step);
            }
        }
        self.behind.clone_from(&self.levels);
        let square = [1, self.padded];
        take_off_thin(&mut self.behind, &mut self.spare, &[1, 2, 3], &square);
        let width = self.cells();
        let cells = self.rows.clone().step_by(self.step);
        for (line, (row, ink)) in cells.zip(self.ink.chunks_mut(self.words)).enumerate() {
            let levels = (line + RIM) * self.padded + RIM;
            let levels = self.levels[levels..levels + width].chunks(64);
            let behind = (line + RIM + 1 - THICK) * self.padded + RIM + 1 - THICK;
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
            self.leave_rims();
            let brightest = self.keep_short(top);
            self.spread();
            self.weigh(h, brightest);
        }
    }

    /// Leaves as ink what is no rim: within two cells of something thick, and no brighter. No thick square
    /// reaches into the rim of a disc.
    fn leave_rims(&mut self) {
        let mut thick = std::mem::take(&mut self.long);
        let square = [1, self.padded];
        most_of(
            &mut thick,
            &self.behind,
            &mut self.spare,
            &[1, 2, 1],
            &square,
        );
        self.keep(|guard, line, cell, level| {
            let two_on = (line + RIM + 1 - THICK - 2) * guard.padded + cell + RIM + 1 - THICK - 2;
            stands_out(level, thick[two_on])
        });
        self.long = thick;
    }

    /// The levels of a line of cells.
    fn line(&self, line: usize) -> &[u8] {
        let start = (line + RIM) * self.padded + RIM;
        &self.levels[start..start + self.cells()]
    }

    /// Leaves as ink what is no part of something long, and says how bright the brightest of it is, of
    /// all and of what is from row `top` down.
    fn keep_short(&mut self, top: usize) -> [u8; 2] {
        let mut long = std::mem::take(&mut self.long);
        long.clear();
        long.resize(LONG - 1, 0);
        let lines = self.ink.len() / self.words;
        for line in 0..lines {
            long.extend_from_slice(self.line(line));
            long.push(0);
        }
        take_off_thin(&mut long, &mut self.spare, &[1, 2, 4, 8, 8], &[1]);
        self.reach_from(&mut long);
        self.long = long;
        let (apart, mut brightest) = (self.cells() + 1, [0; 2]);
        let first = top.saturating_sub(self.rows.start) / self.step;
        self.keep(|guard, line, cell, level| {
            let short = stands_out(level, guard.long[line * apart + cell]);
            if short {
                brightest[0] = brightest[0].max(level);
                brightest[1] = brightest[1].max(if line >= first { level } else { 0 });
            }
            short
        });
        brightest
    }

    /// What is as bright above and below something long, with nothing dark between, belongs to it: the
    /// white between the letters of a page is its paper.
    fn reach_from(&self, long: &mut [u8]) {
        let (cells, lines) = (self.cells(), self.ink.len() / self.words);
        let apart = cells + 1;
        let mut reach = |from: usize, to: usize| {
            let (upper, lower) = long.split_at_mut(from.max(to) * apart);
            let (upper, lower) = (&mut upper[from.min(to) * apart..], &mut lower[..apart]);
            let (from, reached) = if from < to {
                (upper, lower)
            } else {
                (lower, upper)
            };
            let levels = self.line(to);
            for ((reached, &from), &level) in reached.iter_mut().zip(from.iter()).zip(levels) {
                *reached = (*reached).max(from.min(level));
            }
        };
        (1..lines).for_each(|line| reach(line - 1, line));
        (1..lines).rev().for_each(|line| reach(line, line - 1));
    }

    /// Says of what is ink or near it what it counts as. A yes or no for any of it, and a small thing
    /// that moves or grows by a pixel would switch the lights.
    fn weigh(&mut self, height: usize, [of_all, lowest]: [u8; 2]) {
        let (cells, words, padded) = (self.cells(), self.words, self.padded);
        let mut lines = self.ink.chunks(words).enumerate();
        let has_ink =
            |(line, ink): (usize, &[u64])| ink.iter().any(|&bits| bits != 0).then_some(line);
        let Some(first) = lines.by_ref().find_map(has_ink) else {
            return;
        };
        let last = lines.filter_map(has_ink).next_back().unwrap_or(first);
        // A thing's faint edge may be no ink.
        let first = first.saturating_sub(1);
        let last = (last + 1).min(self.ink.len() / words - 1);
        // What is open is looked at in the lines with ink alone, and as far round them as it reaches.
        let levels = &self.levels[first * padded..(last + 1 + 2 * RIM) * padded];
        let Widths {
            eroded,
            openings,
            ground,
            wide,
            alone,
            above,
            done,
            beside,
        } = &mut self.widths;
        let spare = &mut self.spare;
        eroded.clear();
        eroded.extend_from_slice(levels);
        let [four, five, six] = openings;
        let square = [1, padded];
        least_of(eroded, spare, &[1, 2], &square);
        most_of(four, eroded, spare, &[1, 2], &square);
        least_of(eroded, spare, &[1], &square);
        most_of(five, eroded, spare, &[1, 2, 1], &square);

        // An opening of one width lies as far back as it is wide.
        let at = |line: usize, cell: usize, width: usize| {
            (line - first + RIM + 1 - width) * padded + cell + RIM + 1 - width
        };
        let behind_at = |line: usize, cell: usize| {
            self.behind[(line + RIM + 1 - THICK) * padded + cell + RIM + 1 - THICK]
        };
        // In codes, as the picture was made small: half a cell of white is half of its code.
        let covered = |level: u8, behind: u8, most: u8| {
            let (of, whole) = (level.saturating_sub(behind), most.saturating_sub(behind));
            (f32::from(of) / f32::from(whole.max(1))).min(1.0)
        };
        beside.clear();
        beside.resize(levels.len(), 0);
        let (mut any_wide, mut any_alone) = (false, false);
        each(&self.ink, words, |line, cell| {
            let here = at(line, cell, 1);
            let behind = behind_at(line, cell);
            let most = brightest_round(levels, here, padded);
            any_wide |= five[at(line, cell, 5)] > behind;
            any_alone = any_alone
                || covered(four[at(line, cell, 4)], behind, most) > HOLLOW
                    && seems_alone(
                        &levels[here - TO_ROUND * (padded + 1)..],
                        padded,
                        behind,
                        most,
                    );
            beside[here] = (covered(levels[here], behind, most) * 255.0) as u8;
        });
        let reach = SOFT_EDGE.div_ceil(self.step);
        let round: &[usize] = if reach == 1 { &[1, 1] } else { &[1, 2, 1] };
        spread_most(beside, spare, round, &square);
        // Letters alone are the most common thing by far, and nothing of them is wide.
        let any_wide = any_wide || any_alone;
        if any_wide {
            least_of(eroded, spare, &[1], &square);
            most_of(six, eroded, spare, &[1, 2, 2], &square);
            least_of(eroded, spare, &[3], &square);
            most_of(ground, eroded, spare, &[1, 2, 4, 1], &square);
            wide.clear();
            wide.resize(levels.len(), 0);
            each(&self.ink, words, |line, cell| {
                let (five, behind) = (five[at(line, cell, 5)], behind_at(line, cell));
                if five <= behind {
                    return;
                }
                // Against the brightest beside it: a cell the thing covers half is as wide as the thing.
                let here = at(line, cell, 1);
                let ground = ground[at(line, cell, GROUND)];
                let most = brightest_round(levels, here, padded);
                let openings = [five, six[at(line, cell, 6)], behind];
                let wider: u16 = openings.iter().map(|level| u16::from(level - ground)).sum();
                let wider = past_a_stroke(f32::from(wider) / f32::from(most - ground));
                let alone = f32::from(five - behind) / f32::from(most - behind);
                let share = (alone * 4.0).min(1.0) * wider;
                wide[here] = (share * 255.0) as u8;
            });
            spread_most(wide, spare, round, &square);
        }
        if any_alone {
            above.clear();
            for (line, levels) in levels.chunks(padded).enumerate() {
                // Past the picture's lines and columns, what is behind the last of them.
                let ground =
                    &ground[line.saturating_sub(RIM).min(last - first) * padded..][..cells];
                let less = |(&level, &ground): (&u8, &u8)| level.saturating_sub(ground);
                let (left, rest) = levels.split_at(RIM);
                let (inside, right) = rest.split_at(cells);
                above.extend(left.iter().map(|level| less((level, &ground[0]))));
                above.extend(inside.iter().zip(ground).map(less));
                above.extend(right.iter().map(|level| less((level, &ground[cells - 1]))));
            }
            alone.clear();
            alone.resize(levels.len(), 0);
            done.clear();
            done.resize(cells, 0);
            each(&self.ink, words, |line, cell| {
                let four = four[at(line, cell, 4)];
                if four <= behind_at(line, cell) || line < done[cell] {
                    return;
                }
                let start = at(line, cell, 1) - TO_ROUND * (padded + 1);
                let solid = four - ground[at(line, cell, GROUND)];
                let share = alone_in(&above[start..], padded, solid);
                if share >= 1.0 {
                    let from = (cell + 1).saturating_sub(TO_ROUND);
                    let to = (cell + ALONE / 2).min(cells);
                    done[from..to].fill(line + ALONE / 2);
                }
                // `spread_most` takes a cell to those before it, so from the last that is near it.
                let end = start + (ALONE + reach) * (padded + 1);
                alone[end] = alone[end].max((share * 255.0) as u8);
            });
            spread_most(alone, spare, &[1, 2, 4, 2 + reach, reach], &square);
            // `wide` is `reach` behind.
            let ahead = &alone[reach * (padded + 1)..];
            for (wide, &alone) in wide.iter_mut().zip(ahead) {
                *wide = (*wide).max(alone);
            }
        }

        let side = NEAR_THE_SIDE * cells as f32;
        let mut letters = std::mem::take(&mut self.letters);
        letters.resize(cells * (self.ink.len() / words), Letter::default());
        for (line, near) in self.near.chunks(words).enumerate() {
            let row = self.rows.start + line * self.step;
            let guarded = guarded_at(row, guarded_from(height), NEAR_THE_TOP * height as f32);
            each(near, words, |_, cell| {
                let from_side = cell.min(cells - 1 - cell) as f32 + 0.5;
                let inside = if from_side < side {
                    1.0 - even_steps(1.0 - from_side / side)
                } else {
                    1.0
                };
                // Near ink and with none of its own, it may lie a line outside of those looked at.
                let here = (line + RIM - first) * padded + cell + RIM;
                let around = here - reach * (padded + 1);
                let share = |grid: &[u8]| f32::from(grid[around]) / 255.0;
                let wide = if any_wide {
                    even_steps(share(wide))
                } else {
                    0.0
                };
                let thin = (1.0 - wide) * inside;
                let ink = |most: u8| covered(levels[here], behind_at(line, cell), most);
                letters[line * cells + cell] = Letter {
                    picture: 1.0 - thin * guarded,
                    from_afar: 1.0 - thin,
                    ink: ink(lowest),
                    ink_from_afar: ink(of_all),
                    beside: share(beside),
                };
            });
        }
        self.letters = letters;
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
            // The soft edge of the last cell may lie past it.
            let past = self.words * 64 - self.cells();
            self.near[(line + 1) * self.words - 1] &= u64::MAX >> past;
        }
    }

    pub(super) fn found(&self) -> bool {
        self.found
    }

    /// The columns of `row` that lie under letters and what they count as: a cell apart, from the first
    /// column of the picture on.
    pub(super) fn letters_in(&self, row: usize) -> impl Iterator<Item = (usize, Letter)> + '_ {
        let (line, first) = if self.found && self.rows.contains(&row) {
            let line = (row - self.rows.start) / self.step;
            (line * self.words, line * self.cells())
        } else {
            (self.near.len(), 0)
        };
        let near = self.near[line..].iter().take(self.words).enumerate();
        near.flat_map(move |(word, &near)| {
            let next = |left: u64| (left != 0).then_some(left);
            let bits = std::iter::successors(next(near), move |left| next(left & (left - 1)));
            bits.map(move |left| {
                let cell = word * 64 + left.trailing_zeros() as usize;
                (
                    self.cols.start + cell * self.step,
                    self.letters[first + cell],
                )
            })
        })
    }

    /// Whether anything of `row` lies under letters.
    pub(super) fn has_letters(&self, row: usize) -> bool {
        self.letters_in(row).next().is_some()
    }

    /// How bright, in code, it is behind whatever is thin at a place that `at` finds a letter at.
    pub(super) fn behind(&self, row: usize, col: usize) -> u8 {
        let line = (row - self.rows.start) / self.step;
        let cell = (col - self.cols.start) / self.step;
        self.behind[(line + RIM + 1 - THICK) * self.padded + cell + RIM + 1 - THICK]
    }

    /// `None` where the picture is.
    pub(super) fn at(&self, row: usize, col: usize) -> Option<Letter> {
        if !self.rows.contains(&row) || !self.cols.contains(&col) {
            return None;
        }
        let line = (row - self.rows.start) / self.step;
        let cell = (col - self.cols.start) / self.step;
        let near = self.near[line * self.words + cell / 64] >> (cell % 64) & 1 == 1;
        near.then(|| self.letters[line * self.cells() + cell])
    }
}

/// How much of an area and no letters the white of a region of `weight` is, by its ink and what is under
/// the letters with their rims.
pub(super) fn area_share(ink: f32, with_rims: f32, weight: f32) -> f32 {
    let area = smoothstep(LETTERS, AREA, ink / weight.max(1e-6))
        * smoothstep(STROKES, SOLID, ink / with_rims.max(1e-6));
    even_steps(area)
}

/// The light of one region, what is under letters apart from the rest.
#[derive(Clone, Copy, Default)]
pub(super) struct Region {
    pub(super) picture: [f32; 3],
    pub(super) picture_weight: f32,
    pub(super) text: [f32; 3],
    pub(super) text_weight: f32,
    pub(super) ink_weight: f32,
    /// The letters with their rims, by how much of a letter each part is beside.
    pub(super) letter_weight: f32,
}

impl Region {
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
        let area = area_share(self.ink_weight, self.letter_weight, weight);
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
                        let letter = under.expect("a letter");
                        assert!(letter.picture == 0.0 && letter.ink > 0.9, "{letter:?}");
                    } else if apart <= 2 {
                        assert!(under.is_some(), "{row},{near} of {col}");
                    } else if apart > 3 {
                        assert!(under.is_none(), "{row},{near} of {col}");
                    }
                }
            }
        }
        let outside = |r: usize, c: usize| r < 216 || !(48..592).contains(&c);
        assert!(!read(640, 360, outside).found(), "above, and at the sides");
    }

    /// A little above the lowest quarter it is one for a light that sees much of the picture alone.
    #[test]
    fn a_letter_further_up_is_one_from_afar() {
        let counts = |row: usize| {
            let letter = read(640, 360, |r, c| r == row && c == 300).at(row, 300);
            letter.map(|letter| {
                (
                    letter.picture,
                    guard_from_afar(row, 360) * (1.0 - letter.from_afar),
                )
            })
        };
        assert_eq!(counts(200), None);
        let (near, afar) = counts(224).expect("a letter");
        assert!(near == 1.0 && (0.2..0.8).contains(&afar), "{near} {afar}");
        assert_eq!(counts(256), Some((1.0, 1.0)));
        assert_eq!(counts(320), Some((0.0, 1.0)));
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
            letter_weight: ink,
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
            letter_weight: 1.0 - beside,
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
