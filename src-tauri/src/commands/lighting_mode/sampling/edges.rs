//! The strips' share of a frame: the light along each edge of the picture, summed once, so that any
//! LED's part of it is one subtraction whatever its length and however many LEDs there are.

use super::text::{one_in, Region, TextGuard, BEHIND, CELLS};
use super::ContentBounds;
use crate::commands::ambilight_capture::CapturedFrame;
use crate::commands::ambilight_scene::luminance;
use crate::commands::led_calibration::{
    led_to_screen_pos, LedSegment, LedSequenceItem, StripShape,
};
use crate::commands::led_output::correction::light_of_bytes;

/// How deep an edge is read, as a share of the picture. What lies at the very edge counts most and it
/// falls to nothing here.
const DEPTH: f32 = 0.06;

/// The least of an edge one LED takes, as a share of the picture. Fewer LEDs take more: no part of an
/// edge is out of sight of all of them.
const LEAST_LENGTH: f32 = 0.05;

#[derive(Default)]
struct Edge {
    /// The pixel the first read stands for, along the edge.
    from: f32,
    /// Weighted light up to each read, one more than there are reads. A window in a dark part beside a
    /// bright one is the small difference of two large sums, which `f32` cannot hold.
    light: Vec<[f64; 3]>,
    /// The same of what is under letters, its weight, that of the ink in it and that of
    /// the letters with their rims. Empty without letters.
    text: Vec<[f64; 6]>,
    /// The luminance behind the letters of each read, while there are any: what it has beside them, or
    /// where it is all letters what it has at its darkest.
    behind: Vec<f32>,
    /// What every read weighs.
    weight: f32,
    step: f32,
}

fn between<const N: usize>(sums: &[[f64; N]], from: f32, to: f32) -> [f32; N] {
    let last = sums.len() - 2;
    let up_to = |at: f32| -> [f64; N] {
        let below = (at.max(0.0) as usize).min(last);
        let part = f64::from((at - below as f32).clamp(0.0, 1.0));
        std::array::from_fn(|c| sums[below][c] + part * (sums[below + 1][c] - sums[below][c]))
    };
    let (upper, lower) = (up_to(to), up_to(from));
    std::array::from_fn(|c| (upper[c] - lower[c]) as f32)
}

impl Edge {
    /// The light from pixel `from` to pixel `to` along the edge.
    fn light(&self, from: f32, to: f32, scratch: &mut Vec<f32>) -> [f32; 3] {
        let reads = self.light.len().saturating_sub(1);
        if reads == 0 {
            return [0.0; 3];
        }
        let [from, to] = [from, to].map(|at| ((at - self.from) / self.step).min(reads as f32));
        let all = between(&self.light, from, to);
        let weight = (to - from) * self.weight;
        if self.text.is_empty() {
            return all.map(|v| v / weight);
        }
        let [r, g, b, text_weight, ink_weight, letter_weight] = between(&self.text, from, to);
        let text = [r, g, b];
        let region = Region {
            picture: std::array::from_fn(|c| (all[c] - text[c]).max(0.0)),
            picture_weight: (weight - text_weight).max(0.0),
            text,
            text_weight,
            ink_weight,
            letter_weight,
        };
        region.light(|| {
            scratch.clear();
            let reads = from as usize..(to.ceil() as usize).min(reads);
            scratch.extend_from_slice(&self.behind[reads]);
            one_in(BEHIND, scratch)
        })
    }

    fn start(&mut self, from: usize, step: usize) {
        self.from = from as f32;
        self.step = step as f32;
        self.light.clear();
        self.light.push([0.0; 3]);
        self.text.clear();
        self.behind.clear();
    }

    fn push(&mut self, light: [f32; 3]) {
        let last = self.light[self.light.len() - 1];
        self.light
            .push(std::array::from_fn(|c| last[c] + f64::from(light[c])));
    }

    fn push_text(&mut self, light: [f32; 3], text: [f32; 6], darkest: impl FnOnce() -> f32) {
        let last = self.text.last().copied().unwrap_or_default();
        if self.text.is_empty() {
            self.text.push(last);
        }
        self.text
            .push(std::array::from_fn(|c| last[c] + f64::from(text[c])));
        let weight = self.weight - text[3];
        self.behind.push(if weight > 1e-3 * self.weight {
            luminance(std::array::from_fn(|c| light[c] - text[c])) / weight
        } else {
            darkest()
        });
    }
}

/// How deep `edge` of a picture this long is read, in pixels, and what each depth weighs.
fn depths(length: usize, step: usize) -> impl Iterator<Item = (usize, f32)> + Clone {
    let depth = (length as f32 * DEPTH).max(1.0);
    (0..length)
        .step_by(step)
        .map(move |at| (at, 1.0 - (at as f32 + 0.5) / depth))
        .take_while(|&(_, weight)| weight > 0.0)
}

/// The rows of a picture `rows` long that its bottom edge is read from.
pub(super) fn bottom_rows(rows: &std::ops::Range<usize>) -> std::ops::Range<usize> {
    let deepest = depths(rows.len(), 1).last().map_or(0, |(at, _)| at);
    rows.end.saturating_sub(deepest + 1)..rows.end
}

/// The four edges of the newest frame.
#[derive(Default)]
pub(super) struct Edges {
    top: Edge,
    right: Edge,
    bottom: Edge,
    left: Edge,
    size: (usize, usize),
    content: ContentBounds,
    scratch: Vec<f32>,
    lines: Vec<[f32; 3]>,
    text_lines: Vec<[f32; 6]>,
}

impl Edges {
    /// Reads the edges of the picture inside `content` that `used` asks for.
    pub(super) fn read(
        &mut self,
        frame: &CapturedFrame,
        content: &ContentBounds,
        text: &TextGuard,
        used: impl Fn(LedSegment) -> bool,
    ) {
        let (w, h) = (frame.width as usize, frame.height as usize);
        self.size = (w, h);
        self.content = content.clone();
        let (rows, cols) = content;
        let step = (w.max(h) / CELLS).max(1);
        let light_of = light_of_bytes();
        let whole = rows.end <= h && cols.end <= w && frame.pixels_rgb.len() >= w * h;

        for (segment, edge) in [
            (LedSegment::Top, &mut self.top),
            (LedSegment::Bottom, &mut self.bottom),
        ] {
            edge.start(cols.start, step);
            if !whole || !used(segment) {
                continue;
            }
            let bottom = segment == LedSegment::Bottom;
            let reads = cols.len().div_ceil(step);
            self.lines.clear();
            self.lines.resize(reads, [0.0; 3]);
            let letters = bottom && text.found();
            self.text_lines.clear();
            self.text_lines
                .resize(if letters { reads } else { 0 }, [0.0; 6]);
            edge.weight = 0.0;
            for (depth, weight) in depths(rows.len(), step) {
                edge.weight += weight;
                let row = if bottom {
                    rows.end - 1 - depth
                } else {
                    rows.start + depth
                };
                let pixels = frame.pixels_rgb[row * w + cols.start..row * w + cols.end]
                    .iter()
                    .step_by(step);
                for (sum, px) in self.lines.iter_mut().zip(pixels) {
                    for c in 0..3 {
                        sum[c] += weight * light_of[px[c] as usize];
                    }
                }
                if !letters {
                    continue;
                }
                for (col, letter) in text.letters_in(row) {
                    let sum = &mut self.text_lines[(col - cols.start) / step];
                    let px = frame.pixels_rgb[row * w + col];
                    let weight = weight * (1.0 - letter.picture);
                    for c in 0..3 {
                        sum[c] += weight * light_of[px[c] as usize];
                    }
                    sum[3] += weight;
                    sum[4] += weight * letter.ink;
                    sum[5] += weight * letter.beside;
                }
            }
            for &light in &self.lines {
                edge.push(light);
            }
            for (read, (&light, &text)) in self.lines.iter().zip(&self.text_lines).enumerate() {
                edge.push_text(light, text, || {
                    let col = cols.start + read * step;
                    self.scratch.clear();
                    self.scratch
                        .extend(depths(rows.len(), step).map(|(depth, _)| {
                            let px = frame.pixels_rgb[(rows.end - 1 - depth) * w + col];
                            luminance(px.map(|code| light_of[code as usize]))
                        }));
                    one_in(BEHIND, &mut self.scratch)
                });
            }
        }

        let sides = [LedSegment::Left, LedSegment::Right].map(used);
        for edge in [&mut self.left, &mut self.right] {
            edge.start(rows.start, step);
            edge.weight = depths(cols.len(), step).map(|(_, weight)| weight).sum();
        }
        if !whole || sides == [false; 2] {
            return;
        }
        let depths = depths(cols.len(), step);
        for row in rows.clone().step_by(step) {
            let pixels = &frame.pixels_rgb[row * w + cols.start..row * w + cols.end];
            let (mut left, mut right) = ([0.0f32; 3], [0.0f32; 3]);
            for (depth, weight) in depths.clone() {
                let (from_left, from_right) = (pixels[depth], pixels[pixels.len() - 1 - depth]);
                for c in 0..3 {
                    left[c] += weight * light_of[from_left[c] as usize];
                    right[c] += weight * light_of[from_right[c] as usize];
                }
            }
            self.left.push(left);
            self.right.push(right);
        }
    }

    /// The light of every LED of a strip, into `out`. An LED keeps its place on the screen, one
    /// beside a black bar takes the picture's nearest edge, and none looks into the bars.
    pub(super) fn strip(
        &mut self,
        sequence: &[LedSequenceItem],
        shape: &StripShape,
        out: &mut Vec<[f32; 3]>,
    ) {
        out.clear();
        let (w, h) = self.size;
        let (rows, cols) = &self.content;
        for item in sequence {
            let (x, y) = led_to_screen_pos(item, shape);
            let (edge, at, whole, picture) = match item.segment {
                LedSegment::Top => (&self.top, x, w, cols),
                LedSegment::Bottom => (&self.bottom, x, w, cols),
                LedSegment::Left => (&self.left, y, h, rows),
                LedSegment::Right => (&self.right, y, h, rows),
            };
            let whole = whole as f32;
            let pitches = shape.pitches(item.segment).saturating_sub(1).max(1);
            let length = (picture.len() as f32 * LEAST_LENGTH).max(whole / f32::from(pitches));
            let (start, end) = (picture.start as f32, picture.end as f32);
            let middle = (at * whole).clamp(start, end);
            let (from, to) = (middle - length / 2.0, middle + length / 2.0);
            out.push(edge.light(from.max(start), to.min(end), &mut self.scratch));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::led_calibration::LedSegmentCounts;

    const W: usize = 640;
    const H: usize = 360;

    fn frame(paint: impl Fn(usize, usize) -> [u8; 3]) -> CapturedFrame {
        let pixels = (0..W * H).map(|i| paint(i / W, i % W)).collect();
        CapturedFrame::new(W as u32, H as u32, pixels)
    }

    fn shape(top: u16, right: u16, bottom: u16, left: u16) -> StripShape {
        StripShape {
            counts: LedSegmentCounts {
                top,
                right,
                bottom,
                left,
            },
            bottom_missing: 0,
        }
    }

    fn leds(segment: LedSegment, count: u16) -> Vec<LedSequenceItem> {
        (0..count)
            .map(|local_index| LedSequenceItem {
                index: usize::from(local_index),
                segment,
                local_index,
            })
            .collect()
    }

    fn light(
        frame: &CapturedFrame,
        content: ContentBounds,
        leds: &[LedSequenceItem],
        shape: &StripShape,
    ) -> Vec<[f32; 3]> {
        let mut text = TextGuard::default();
        text.read(frame, &content, H * 3 / 4);
        let (mut edges, mut out) = (Edges::default(), Vec::new());
        edges.read(frame, &content, &text, |_| true);
        edges.strip(leds, shape, &mut out);
        out
    }

    /// Whatever the number of LEDs, together they see all of the edge: a line of light anywhere on it
    /// lights one of them.
    #[test]
    fn no_part_of_an_edge_is_out_of_sight() {
        for count in [1u16, 2, 5, 10, 40, 120] {
            for col in (0..W).step_by(23) {
                let line = frame(|_, c| [if c.abs_diff(col) < 2 { 255 } else { 0 }; 3]);
                let leds = leds(LedSegment::Top, count);
                let seen = light(&line, (0..H, 0..W), &leds, &shape(count, 0, 0, 0));
                assert!(
                    seen.iter().any(|rgb| rgb[1] > 0.001),
                    "{count} LEDs, column {col}"
                );
            }
        }
    }

    /// A thing that moves along an edge lights its LEDs as much between two of them as at one.
    #[test]
    fn neighbours_hand_a_moving_thing_on_without_a_gap() {
        let count = 17u16;
        let leds = leds(LedSegment::Right, count);
        let shape = shape(0, count, 0, 0);
        let totals: Vec<f32> = (24..H - 40)
            .map(|top| {
                let thing = frame(|r, c| {
                    [if (top..top + 12).contains(&r) && c > 600 {
                        255
                    } else {
                        0
                    }; 3]
                });
                let seen = light(&thing, (0..H, 0..W), &leds, &shape);
                seen.iter().map(|rgb| rgb[1]).sum()
            })
            .collect();
        let (least, most) = totals
            .iter()
            .fold((f32::MAX, 0.0f32), |(a, b), &v| (a.min(v), b.max(v)));
        assert!(least > 0.0 && most / least < 1.01, "{least} to {most}");
    }

    #[test]
    fn what_is_at_the_edge_counts_most_and_nothing_counts_from_far_in() {
        let at = |rows: std::ops::Range<usize>| {
            let line = frame(|r, _| [if rows.contains(&r) { 255 } else { 0 }; 3]);
            let leds = leds(LedSegment::Top, 1);
            light(&line, (0..H, 0..W), &leds, &shape(1, 0, 0, 0))[0][0]
        };
        assert!(at(0..4) > at(4..8) && at(4..8) > at(16..20));
        assert_eq!(at(22..H), 0.0);
    }

    /// Dark beside bright is exactly as dark as alone.
    #[test]
    fn a_dark_part_beside_a_bright_one_keeps_its_light() {
        let half = frame(|_, c| [if c < W / 2 { 255 } else { 3 }; 3]);
        let leds = leds(LedSegment::Top, 50);
        let seen = light(&half, (0..H, 0..W), &leds, &shape(50, 0, 0, 0));
        let dark = light_of_bytes()[3];
        for rgb in &seen[27..] {
            assert!((rgb[0] / dark - 1.0).abs() < 1e-3, "{rgb:?} for {dark}");
        }
    }

    /// Beside black bars an LED shows what is next to it on the screen; one beside a bar takes the
    /// picture's edge, and none sees the bar.
    #[test]
    fn leds_beside_black_bars_keep_their_place_on_the_screen() {
        const BAR: usize = 46;
        let inside = BAR..H - BAR;
        let film = frame(|r, _| {
            if inside.contains(&r) {
                [(r / 2) as u8 + 40; 3]
            } else {
                [0; 3]
            }
        });
        let whole = frame(|r, _| [(r / 2) as u8 + 40; 3]);
        let (leds, shape) = (leds(LedSegment::Left, 32), shape(0, 0, 0, 32));
        let full = light(&whole, (0..H, 0..W), &leds, &shape);
        let cropped = light(&film, (inside.clone(), 0..W), &leds, &shape);
        for ((led, full), cropped) in leds.iter().zip(&full).zip(&cropped) {
            let place = led_to_screen_pos(led, &shape).1 * H as f32;
            if (BAR as f32 + 9.0..(H - BAR) as f32 - 9.0).contains(&place) {
                // The least length is a share of the picture, so the two windows differ by a few rows.
                assert!((cropped[0] / full[0] - 1.0).abs() < 0.005, "{led:?}");
            } else {
                let edge = if place < H as f32 / 2.0 { BAR } else { H - BAR };
                let edge = light_of_bytes()[edge / 2 + 40];
                assert!(
                    (cropped[0] / edge - 1.0).abs() < 0.12,
                    "{led:?}: {cropped:?}"
                );
            }
        }
        // A strip above and below the picture is lit by its rows, not by the bars.
        for segment in [LedSegment::Top, LedSegment::Bottom] {
            let leds = self::leds(segment, 20);
            let seen = light(
                &film,
                (inside.clone(), 0..W),
                &leds,
                &self::shape(20, 0, 20, 0),
            );
            assert!(seen.iter().all(|rgb| rgb[0] > 0.02));
        }
    }

    #[test]
    fn a_frame_of_any_size_is_read() {
        for (w, h) in [(1usize, 1usize), (2, 3), (5, 3), (64, 36), (860, 360)] {
            let frame = CapturedFrame::new(w as u32, h as u32, vec![[128; 3]; w * h]);
            let leds: Vec<_> = LedSegment::ORDER
                .iter()
                .flat_map(|&segment| self::leds(segment, 7))
                .collect();
            for rgb in light(&frame, (0..h, 0..w), &leds, &shape(7, 7, 7, 7)) {
                assert!(
                    (rgb[0] / light_of_bytes()[128] - 1.0).abs() < 1e-5,
                    "{w}x{h}: {rgb:?}"
                );
            }
        }
        // White at the end of the last row, where a letter's soft edge would lie past the frame.
        for (w, h) in [
            (2usize, 2usize),
            (3, 9),
            (5, 3),
            (64, 36),
            (127, 36),
            (641, 361),
        ] {
            let mut pixels = vec![[20; 3]; w * h];
            pixels[w * h - 1] = [255; 3];
            let frame = CapturedFrame::new(w as u32, h as u32, pixels);
            let leds = self::leds(LedSegment::Bottom, 7);
            let seen = light(&frame, (0..h, 0..w), &leds, &shape(0, 0, 7, 0));
            assert!(seen.iter().flatten().all(|v| v.is_finite()), "{w}x{h}");
        }
        let nothing = CapturedFrame::new(0, 0, Vec::new());
        let leds = leds(LedSegment::Top, 3);
        let seen = light(&nothing, (0..1, 0..1), &leds, &shape(3, 0, 0, 0));
        assert_eq!(seen, [[0.0; 3]; 3]);
    }
}
