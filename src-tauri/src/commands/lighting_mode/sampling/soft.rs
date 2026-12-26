//! The wide look at the picture: a lamp judges its side of it as a whole, the near part counting most,
//! and a strip takes a part of its light from deeper in than its edge.
//!
//! How far a light looks goes by what it is, never by how far it stands from anything, and never by
//! what is playing: one way of reading for every picture.
//! docs/architecture/picture-quality.md, "A light judges its side as a whole"

use super::text::{area_share, guard_from_afar, TextGuard, OVER_BEHIND};
use super::ContentBounds;
use crate::commands::ambilight_capture::CapturedFrame;
use crate::commands::ambilight_scene::luminance;
use crate::commands::hue::frame::HueAreaChannel;
use crate::commands::led_calibration::{
    led_to_screen_pos, LedSegment, LedSequenceItem, StripShape,
};
use crate::commands::led_output::correction::light_of_bytes;
use crate::commands::lighting_mode::smoothing::smoothstep;
use crate::models::room_map::HueFixture;

/// How far a lamp looks, as a share of the picture's width: most at its place and falling smoothly to
/// nothing there, as far up and down on the glass.
pub(in super::super) const BULB: f32 = 0.5;
/// One patch of wall, lit from a side.
const ONE_SIDED: f32 = 0.4;
/// A long wash of one colour.
const LIGHTSTRIP: f32 = 0.6;
/// One of several colours a light shows beside each other.
pub(in super::super) const SEGMENT: f32 = 0.25;
/// The whole room.
const OVERHEAD: f32 = 0.8;

fn reach_of(fixture: HueFixture) -> f32 {
    match fixture {
        HueFixture::PlayBar
        | HueFixture::Signe
        | HueFixture::Iris
        | HueFixture::Bloom
        | HueFixture::Spot
        | HueFixture::Wall
        | HueFixture::WallWasher
        | HueFixture::HexPanels
        | HueFixture::SquarePanels
        | HueFixture::TrianglePanels
        | HueFixture::LightLines => ONE_SIDED,
        HueFixture::Lightstrip | HueFixture::Tube | HueFixture::NeonRope => LIGHTSTRIP,
        HueFixture::Pendant | HueFixture::Ceiling | HueFixture::CeilingPanel => OVERHEAD,
        HueFixture::FloorLamp
        | HueFixture::TableLamp
        | HueFixture::GlowColumn
        | HueFixture::Go
        | HueFixture::Bulb => BULB,
    }
}

/// How far each of `channels` looks. The bridge gives a light a channel for each of its colours.
pub(in super::super) fn reaches(channels: &[HueAreaChannel]) -> Vec<f32> {
    let shares_a_lamp = |at: usize| {
        let mut others = channels
            .iter()
            .enumerate()
            .filter(|&(other, _)| other != at);
        others.any(|(_, other)| {
            other
                .light_ids
                .iter()
                .any(|id| channels[at].light_ids.contains(id))
        })
    };
    let reach = |(at, channel): (usize, &HueAreaChannel)| {
        if shares_a_lamp(at) {
            SEGMENT
        } else {
            channel.fixture.map_or(BULB, reach_of)
        }
    };
    channels.iter().enumerate().map(reach).collect()
}

/// This much of an LED's light is what its side shows further in, the rest is the very edge beside it.
const DEEP_SHARE: f32 = 1.0 / 3.0;
/// How far in that is, as a share of the picture's shorter edge, and how far along the edge each way, as a
/// share of its longer one: falling to nothing there.
const DEEP: f32 = 0.27;
const ALONG: f32 = 0.12;

/// A cell's light is that of the picture beside its letters where that is this much of it and those round
/// it. More than in the text guard: a few reads out of a page of letters say little.
const ENOUGH: f32 = 0.25;

const COLS: usize = 32;
const ROWS: usize = 18;

/// Reads along the longer edge of a frame, one of two rows of them set between those of the other.
const READS: usize = 160;

/// Light, and what it weighs.
type Sum = [f32; 4];

fn add(to: &mut Sum, from: &Sum, weight: f32) {
    for (sum, v) in to.iter_mut().zip(from) {
        *sum += weight * v;
    }
}

fn mean_of(sum: &Sum) -> Option<[f32; 3]> {
    (sum[3] > 1e-4).then(|| std::array::from_fn(|c| (sum[c] / sum[3]).max(0.0)))
}

#[inline(always)]
fn sum_of(reads: impl Iterator<Item = [u8; 3]>) -> Sum {
    let light_of = light_of_bytes();
    reads.fold([0.0; 4], |sum, px| {
        let [r, g, b] = px.map(|code| light_of[code as usize]);
        [sum[0] + r, sum[1] + g, sum[2] + b, sum[3] + 1.0]
    })
}

/// From most at 0 to nothing at 1, without a corner.
fn bell(at: f32) -> f32 {
    if at.abs() < 1.0 {
        0.5 + 0.5 * (std::f32::consts::PI * at).cos()
    } else {
        0.0
    }
}

/// The picture inside its bars, small: read once a frame, for every light that looks at much of it.
#[derive(Default)]
pub(super) struct Grid {
    cells: Vec<Sum>,
    /// Of what is under letters: its light and weight and how bright it is behind them, with what the ink
    /// weighs and the letters with their rims, wherever they stand. Empty without letters.
    letters: Vec<[f32; 7]>,
    /// All of them, for a light whose part is nothing but letters.
    whole: [f32; 3],
    /// The picture's width over its height, on the glass.
    wide: f32,
    size: (usize, usize),
    content: ContentBounds,
    /// What each edge shows further in, in the order of `LedSegment::ORDER`.
    sides: Vec<[[f32; 3]; COLS + 1]>,
}

impl Grid {
    pub(super) fn read(
        &mut self,
        frame: &CapturedFrame,
        (rows, cols): &ContentBounds,
        text: &TextGuard,
    ) {
        let (w, h) = (frame.width as usize, frame.height as usize);
        self.cells.clear();
        self.cells.resize(COLS * ROWS, [0.0; 4]);
        self.letters.clear();
        self.whole = [0.0; 3];
        self.size = (w, h);
        self.content = (rows.clone(), cols.clone());
        self.wide = cols.len().max(1) as f32 / rows.len().max(1) as f32;
        if rows.end > h || cols.end > w || frame.pixels_rgb.len() < w * h {
            return;
        }
        if text.found() {
            self.letters.resize(COLS * ROWS, [0.0; 7]);
        }
        let step = ((w.max(h) + READS / 2) / READS).max(1);
        let light_of = light_of_bytes();
        let starts: [usize; COLS + 1] =
            std::array::from_fn(|cell| cols.start + (cell * cols.len()).div_ceil(COLS));
        // From both ends to the middle, so that a picture and the same on its head are read alike.
        let down = (0..rows.len().div_ceil(2)).step_by(step).enumerate();
        let up = (0..rows.len() / 2).step_by(step).enumerate();
        let down = down.map(|(at, by)| (at, rows.start + by));
        for (at, row) in down.chain(up.map(|(at, by)| (at, rows.end - 1 - by))) {
            let line = (row - rows.start) * ROWS / rows.len() * COLS;
            let pixels = &frame.pixels_rgb[row * w..(row + 1) * w];
            let first = at % 2 * (step / 2);
            for (cell, sum) in self.cells[line..line + COLS].iter_mut().enumerate() {
                let pixels = &pixels[starts[cell]..starts[cell + 1]];
                let read = match (step, pixels.as_chunks::<4>()) {
                    // Every frame of 640, and steps of a known length take two thirds of the time.
                    (4, (steps, [])) => sum_of(steps.iter().map(|step| step[first])),
                    _ => {
                        let first = first.min(pixels.len().saturating_sub(1));
                        sum_of(pixels[first..].iter().step_by(step).copied())
                    }
                };
                add(sum, &read, 1.0);
            }
            if self.letters.is_empty() || !text.has_letters(row) {
                continue;
            }
            let guarded = guard_from_afar(row, h);
            for (cell, sums) in self.letters[line..line + COLS].iter_mut().enumerate() {
                for col in (starts[cell] + first..starts[cell + 1]).step_by(step) {
                    let Some(letter) = text.at(row, col) else {
                        continue;
                    };
                    let thin = 1.0 - letter.from_afar;
                    let under = guarded * thin;
                    let px = pixels[col];
                    for c in 0..3 {
                        sums[c] += under * light_of[px[c] as usize];
                    }
                    sums[3] += under;
                    sums[4] += thin * letter.ink_from_afar;
                    sums[5] += thin * letter.beside;
                    sums[6] += under * light_of[text.behind(row, col) as usize];
                }
            }
        }
        self.leave_out_letters();
        let mut whole = [0.0; 4];
        self.cells
            .iter()
            .for_each(|cell| add(&mut whole, cell, 1.0));
        self.whole = mean_of(&whole).unwrap_or_default();
    }

    /// Leaves of what is under letters what an area of white has, by the cell and those round it, more of
    /// them the way a line of letters runs: by fewer it would go by where the letters fall on them. Where letters stand so close that hardly
    /// anything is beside them, a cell has the light behind them.
    fn leave_out_letters(&mut self) {
        if self.letters.iter().all(|sums| sums[3] <= 0.0) {
            return;
        }
        let near = |at: usize, by: usize, of: usize| at.saturating_sub(by)..(at + by + 1).min(of);
        let mut left = [[0.0; 4]; COLS * ROWS];
        for (at, left) in left.iter_mut().enumerate() {
            let (cell, under) = (&self.cells[at], &self.letters[at]);
            if under[3] <= 0.0 {
                *left = *cell;
                continue;
            }
            let (mut weight, mut letters, mut ink, mut with_rims) = (0.0, 0.0, 0.0, 0.0);
            for row in near(at / COLS, 1, ROWS) {
                for at in near(at % COLS, 3, COLS).map(|col| row * COLS + col) {
                    weight += self.cells[at][3];
                    letters += self.letters[at][3];
                    ink += self.letters[at][4];
                    with_rims += self.letters[at][5];
                }
            }
            let area = area_share(ink, with_rims, weight);
            let beside = smoothstep(0.0, ENOUGH, 1.0 - letters / weight);
            let level = luminance([cell[0], cell[1], cell[2]]) / cell[3];
            let held = (OVER_BEHIND * under[6] / under[3] / level.max(1e-9)).min(1.0);
            // Its weight stays, or the few reads between letters would be all there is of it.
            let [r, g, b, weight] = *cell;
            let behind = [r * held, g * held, b * held, weight];
            let picture = std::array::from_fn(|c| (cell[c] - under[c]).max(0.0));
            add(left, cell, area);
            add(left, &picture, (1.0 - area) * beside);
            add(left, &behind, (1.0 - area) * (1.0 - beside));
        }
        self.cells.copy_from_slice(&left);
    }

    /// What a lamp sees that looks `reach` of the picture's width far round `(x, y)`, from -1 at the left
    /// and at the bottom edge to 1 at the right and at the top one.
    pub(super) fn lamp(&self, (x, y): (f32, f32), reach: f32) -> [f32; 3] {
        let (x, y) = (
            (x.clamp(-1.0, 1.0) + 1.0) / 2.0,
            (1.0 - y.clamp(-1.0, 1.0)) / 2.0,
        );
        if self.cells.is_empty() {
            return self.whole;
        }
        let within = |at: f32, reach: f32, cells: usize| {
            let end = |at: f32| (at * cells as f32).clamp(0.0, cells as f32);
            end(at - reach) as usize..end(at + reach).ceil() as usize
        };
        // Never less than a cell, or a light on a very narrow picture would look between two.
        let down = (reach * self.wide).max(1.0 / ROWS as f32);
        let reach = reach.max(1.0 / COLS as f32);
        let cols = within(x, reach, COLS);
        let of_col: [f32; COLS] = std::array::from_fn(|n| {
            bell(((cols.start + n) as f32 + 0.5) / COLS as f32 / reach - x / reach)
        });
        let mut sum = [0.0; 4];
        for row in within(y, down, ROWS) {
            let of_row = bell(((row as f32 + 0.5) / ROWS as f32 - y) / down);
            let cells = &self.cells[row * COLS..][cols.clone()];
            for (cell, of_col) in cells.iter().zip(of_col) {
                add(&mut sum, cell, of_row * of_col);
            }
        }
        mean_of(&sum).unwrap_or(self.whole)
    }

    /// Mixes what each LED's side shows further in into its light.
    pub(super) fn deepen(
        &mut self,
        sequence: &[LedSequenceItem],
        shape: &StripShape,
        lights: &mut [[f32; 3]],
    ) {
        if self.cells.is_empty() {
            return;
        }
        self.sides.resize(4, [[0.0; 3]; COLS + 1]);
        for (at, segment) in LedSegment::ORDER.into_iter().enumerate() {
            let pitches = shape.pitches(segment);
            if pitches > 0 {
                // A strip of few LEDs leaves no part of its side out of sight.
                self.sides[at] = self.side(segment, 1.0 / f32::from(pitches.max(2) - 1));
            }
        }
        for (item, light) in sequence.iter().zip(lights) {
            let (x, y) = led_to_screen_pos(item, shape);
            let across = matches!(item.segment, LedSegment::Top | LedSegment::Bottom);
            let (at, whole, picture, cells) = if across {
                (x, self.size.0, &self.content.1, COLS)
            } else {
                (y, self.size.1, &self.content.0, ROWS)
            };
            let at = (at * whole as f32 - picture.start as f32) / picture.len().max(1) as f32;
            let at = at.clamp(0.0, 1.0) * cells as f32;
            let below = (at as usize).min(cells - 1);
            let side = LedSegment::ORDER.iter().position(|&of| of == item.segment);
            let side = &self.sides[side.expect("one of the four")];
            let (one, next, part) = (side[below], side[below + 1], at - below as f32);
            for c in 0..3 {
                let deep = one[c] + part * (next[c] - one[c]);
                light[c] += DEEP_SHARE * (deep - light[c]);
            }
        }
    }

    /// What `segment` of the picture shows further in at each end of its cells, looking `least` of the side
    /// along it at least.
    fn side(&self, segment: LedSegment, least: f32) -> [[f32; 3]; COLS + 1] {
        let across = matches!(segment, LedSegment::Top | LedSegment::Bottom);
        // In widths of the picture, its height is one over `wide`.
        let (longer, shorter) = (1.0f32.max(1.0 / self.wide), 1.0f32.min(1.0 / self.wide));
        let (long, deep, length, depth) = if across {
            (COLS, ROWS, 1.0, 1.0 / self.wide)
        } else {
            (ROWS, COLS, 1.0 / self.wide, 1.0)
        };
        let deep_cells = DEEP * shorter / depth * deep as f32;
        let along_cells = (ALONG * longer / length).max(least) * long as f32;
        let mut line = [[0.0; 4]; COLS];
        for d in 0..deep {
            let weight = bell((d as f32 + 0.5) / deep_cells);
            if weight <= 0.0 {
                break;
            }
            for (at, sum) in line[..long].iter_mut().enumerate() {
                let cell = match segment {
                    LedSegment::Top => d * COLS + at,
                    LedSegment::Bottom => (ROWS - 1 - d) * COLS + at,
                    LedSegment::Left => at * COLS + d,
                    LedSegment::Right => at * COLS + COLS - 1 - d,
                };
                add(sum, &self.cells[cell], weight);
            }
        }
        // One end is as far from the middles of the cells on both sides of it.
        let near: [f32; COLS] = std::array::from_fn(|n| bell((n as f32 + 0.5) / along_cells));
        let near = &near[..near.iter().take_while(|&&weight| weight > 0.0).count()];
        std::array::from_fn(|end| {
            let mut sum = [0.0; 4];
            for (n, &weight) in near.iter().enumerate() {
                for cell in [end.checked_sub(n + 1), Some(end + n)]
                    .into_iter()
                    .flatten()
                {
                    if cell < long {
                        add(&mut sum, &line[cell], weight);
                    }
                }
            }
            mean_of(&sum).unwrap_or(self.whole)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::hue::frame::HueScreenRegion;
    use crate::commands::led_calibration::{
        build_led_sequence, LedCalibrationConfig, LedSegmentCounts,
    };

    const SIZE: (usize, usize) = (640, 360);

    fn picture(paint: impl Fn(usize, usize) -> [u8; 3]) -> CapturedFrame {
        let (w, h) = SIZE;
        let pixels = (0..h).flat_map(|y| (0..w).map(move |x| (x, y)));
        let pixels = pixels.map(|(x, y)| paint(x, y)).collect();
        CapturedFrame::new(w as u32, h as u32, pixels)
    }

    fn read(frame: &CapturedFrame, content: &ContentBounds) -> Grid {
        let mut grid = Grid::default();
        grid.read(frame, content, &TextGuard::default());
        grid
    }

    fn channel(lights: &[&str], fixture: Option<HueFixture>) -> HueAreaChannel {
        HueAreaChannel {
            channel_id: 0,
            light_key: None,
            bridge_position: None,
            light_ids: lights.iter().map(|id| id.to_string()).collect(),
            screen_region: HueScreenRegion::Center,
            position_x: 0.0,
            position_y: 0.0,
            position_z: None,
            fixture,
        }
    }

    /// The most from right beside it, less and less further in, and nothing past its reach.
    #[test]
    fn a_lamp_sees_its_side_and_the_near_part_most() {
        let seen = |reach: f32| -> Vec<f32> {
            let stripe = |at: usize| picture(move |x, _| [if x / 40 == at { 255 } else { 0 }; 3]);
            (0..16)
                .map(|at| luminance(read(&stripe(at), &(0..360, 0..640)).lamp((-1.0, 0.0), reach)))
                .collect()
        };
        for (reach, stripes) in [(SEGMENT, 4), (BULB, 8), (OVERHEAD, 13)] {
            let seen = seen(reach);
            let (near, far) = seen.split_at(stripes);
            assert!(near.windows(2).all(|w| w[0] > w[1]), "{reach}: {seen:?}");
            assert!(far.iter().all(|&light| light == 0.0), "{reach}: {seen:?}");
        }
    }

    /// The page and the screen draw a light's area by `weightAt` in `areaLight.ts`, which reads this file too.
    #[test]
    fn what_is_drawn_of_a_light_is_what_it_reads() {
        #[derive(serde::Deserialize)]
        struct Case {
            name: String,
            x: f32,
            y: f32,
            reach: f32,
            aspect: f32,
            cells: Vec<Cell>,
        }
        #[derive(serde::Deserialize)]
        struct Cell {
            col: usize,
            row: usize,
            share: f32,
        }
        let cases: Vec<Case> = serde_json::from_str(include_str!("soft_weight.json")).unwrap();
        for case in cases {
            for cell in &case.cells {
                let mut grid = Grid {
                    cells: vec![[0.0, 0.0, 0.0, 1.0]; COLS * ROWS],
                    wide: case.aspect,
                    ..Default::default()
                };
                grid.cells[cell.row * COLS + cell.col] = [1.0; 4];
                let place = (case.x * 2.0 - 1.0, 1.0 - case.y * 2.0);
                let seen = grid.lamp(place, case.reach)[0];
                assert!(
                    (seen - cell.share).abs() < 1e-5,
                    "{}, {}:{}: {seen}, drawn {}",
                    case.name,
                    cell.col,
                    cell.row,
                    cell.share
                );
            }
        }
    }

    #[test]
    fn what_a_lamp_is_says_how_far_it_looks() {
        let of = |fixture| reaches(&[channel(&["a"], fixture)])[0];
        assert_eq!(of(None), BULB);
        assert_eq!(of(Some(HueFixture::FloorLamp)), BULB);
        assert_eq!(of(Some(HueFixture::PlayBar)), ONE_SIDED);
        assert_eq!(of(Some(HueFixture::Lightstrip)), LIGHTSTRIP);
        assert_eq!(of(Some(HueFixture::Pendant)), OVERHEAD);
        assert_eq!(of(Some(HueFixture::CeilingPanel)), OVERHEAD);
        assert_eq!(of(Some(HueFixture::HexPanels)), ONE_SIDED);
        assert_eq!(of(Some(HueFixture::NeonRope)), LIGHTSTRIP);
        assert_eq!(of(Some(HueFixture::GlowColumn)), BULB);
        // Three colours of one strip, and a strip that has one.
        let strip = Some(HueFixture::Lightstrip);
        let area = [["a"], ["a"], ["a"], ["b"]].map(|lights| channel(&lights, strip));
        assert_eq!(reaches(&area), [SEGMENT, SEGMENT, SEGMENT, LIGHTSTRIP]);
    }

    /// A film for a phone between black sides: a zone of a wall there reaches less than a cell up and down.
    #[test]
    fn a_light_on_a_very_narrow_picture_looks_at_its_own_place() {
        let phone = picture(|_, y| [if y < 180 { 255 } else { 0 }; 3]);
        let grid = read(&phone, &(0..360, 296..344));
        // Between two cells, where neither is within its reach.
        for (line, lit) in [(3.0, 1.0), (6.0, 1.0), (12.0, 0.0), (15.0, 0.0)] {
            let at = 1.0 - 2.0 * line / ROWS as f32;
            assert_eq!(luminance(grid.lamp((0.0, at), SEGMENT / 5.0)), lit, "{at}");
        }
    }

    fn strip_of(counts: [u16; 4]) -> (Vec<LedSequenceItem>, StripShape) {
        let [top, right, bottom, left] = counts;
        let layout = LedCalibrationConfig {
            template_id: None,
            counts: LedSegmentCounts {
                top,
                right,
                bottom,
                left,
            },
            bottom_missing: 0,
            corner_ownership: "horizontal".to_string(),
            visual_preset: "subtle".to_string(),
            start_anchor: "top-start".to_string(),
            start_local_index: None,
            direction: "cw".to_string(),
            total_leds: top + right + bottom + left,
        };
        (build_led_sequence(&layout), StripShape::of(&layout))
    }

    /// The light of each LED of a strip whose edge is dark.
    fn deep(frame: &CapturedFrame, content: &ContentBounds, counts: [u16; 4]) -> Vec<f32> {
        let (sequence, shape) = strip_of(counts);
        let mut lights = vec![[0.0; 3]; sequence.len()];
        read(frame, content).deepen(&sequence, &shape, &mut lights);
        lights.into_iter().map(luminance).collect()
    }

    /// A third of it, as far in on the glass on every side, and nothing of the middle of the picture.
    #[test]
    fn an_led_takes_a_part_of_its_light_from_further_in() {
        let whole = 0..360;
        let lit = |at: fn(usize) -> bool| {
            picture(move |x, y| {
                [if at(x.min(639 - x).min(y).min(359 - y)) {
                    255
                } else {
                    0
                }; 3]
            })
        };
        let content = (whole, 0..640);
        for (what, frame, least, most) in [
            ("all", lit(|_| true), 0.333, 0.334),
            (
                "past the depth of its edge",
                lit(|far| far > 21),
                0.08,
                0.25,
            ),
            ("the middle", lit(|far| far > 100), 0.0, 0.0),
        ] {
            for light in deep(&frame, &content, [50, 32, 50, 32]) {
                assert!((least..=most).contains(&light), "{what}: {light}");
            }
        }
    }

    /// Three LEDs on a side see a thing wherever along it it is, one of them as much as another or, at an end, twice.
    #[test]
    fn a_strip_of_few_leds_overlooks_no_part_of_its_side() {
        let seen: Vec<f32> = (100..540)
            .step_by(20)
            .map(|at| {
                let thing = picture(move |x, _| [if x.abs_diff(at) < 20 { 255 } else { 0 }; 3]);
                deep(&thing, &(0..360, 0..640), [3, 0, 0, 0]).iter().sum()
            })
            .collect();
        let (least, most) = seen
            .iter()
            .fold((f32::MAX, 0.0f32), |(a, b), &v| (a.min(v), b.max(v)));
        assert!(least > 0.0 && most / least < 2.2, "{seen:?}");
    }

    /// Black bars are no part of what a lamp sees, whatever its place, nor an LED beside one.
    #[test]
    fn a_lamp_looks_past_no_bar() {
        let film = picture(|_, y| {
            if (45..315).contains(&y) {
                [200, 80, 40]
            } else {
                [0; 3]
            }
        });
        let light = light_of_bytes();
        let colour = [200, 80, 40].map(|code: usize| light[code]);
        for place in [(0.0, 1.0), (1.0, -1.0), (-1.0, 0.0)] {
            let seen = read(&film, &(45..315, 0..640)).lamp(place, BULB);
            let off = (0..3).map(|c| (seen[c] - colour[c]).abs());
            assert!(off.fold(0.0, f32::max) < 1e-4, "{place:?}: {seen:?}");
        }
        for light in deep(&film, &(45..315, 0..640), [9, 9, 9, 9]) {
            assert!((light / DEEP_SHARE - luminance(colour)).abs() < 1e-4);
        }
    }
}
