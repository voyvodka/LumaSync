//! The black bars around a film: where they end, and what of a frame is picture.

use super::CapturedFrame;

/// Detected black border insets, expressed as fractions of the frame dimensions.
///
/// Each field is in [0.0, 0.5]. A zero value means no border was found on
/// that edge. The strip, Hue and scene-stage sampling all shrink their bounds
/// by these insets.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct BlackBorderInsets {
    pub top: f32,
    pub bottom: f32,
    pub left: f32,
    pub right: f32,
}

impl BlackBorderInsets {
    /// The picture inside the bars of a `width`×`height` frame, as half-open
    /// pixel ranges `(rows, cols)`. Never empty, so a frame the detector
    /// reads as all border still has one row and column to sample.
    pub fn content_bounds(
        &self,
        width: usize,
        height: usize,
    ) -> (std::ops::Range<usize>, std::ops::Range<usize>) {
        let top = (height as f32 * self.top).round() as usize;
        let bottom = height
            .saturating_sub((height as f32 * self.bottom).round() as usize)
            .max(top + 1);
        let left = (width as f32 * self.left).round() as usize;
        let right = width
            .saturating_sub((width as f32 * self.right).round() as usize)
            .max(left + 1);
        (top..bottom, left..right)
    }
}

/// How finely a frame is read where not every pixel counts: this many steps along an edge, whatever
/// the size capture hands over. 8 pixels of 640.
const SCAN_STEPS: usize = 80;

/// Pixels between two samples along an `edge` of that many.
pub(crate) fn scan_step(edge: usize) -> usize {
    ((edge + SCAN_STEPS / 2) / SCAN_STEPS).max(1)
}

const BORDER_MAX_INSET: f32 = 0.40;

/// Brightness above which a pixel counts as content rather than letterbox, on
/// a frame whose bars are true black. Lives here, next to the detector,
/// because the live worker and the debug capture probe have to read the same
/// number for their answers to be comparable — a probe measuring a different
/// threshold measures nothing.
pub const BLACK_BORDER_THRESHOLD: u8 = 15;

/// The brightest a bar can be. A player that leaves video in limited range
/// draws its bars at 16, not 0, so the threshold follows the darkest edge's
/// own black up to here — and only for a flat edge: a dim picture or a dark
/// interface is uneven, and raising the threshold under it would crop it.
const BORDER_BLACK_CEILING: u8 = 24;
/// How much a bar's edge may vary and still be read as one flat black.
const BORDER_BLACK_FLATNESS: u8 = 4;
/// How far above that black a pixel must be to count as picture.
const BORDER_BLACK_MARGIN: u8 = 8;
/// A line is picture only with this many samples above the threshold, so a
/// cursor, a stray bright pixel or compression noise in a bar is not.
const BORDER_MIN_HITS: usize = 2;
/// Opposite bars further apart than this, in scan steps, are not one bar
/// drawn twice: something in one of them is not bar.
const BORDER_SYMMETRY_STEPS: usize = 2;
/// Bottom-bar content that stays inside this middle share of the width reads
/// as subtitles over the bar, not as picture.
const BORDER_SUBTITLE_SPAN: f32 = 0.85;

/// Samples above `threshold` along one row: how many, and the first and last
/// column they were found at.
fn row_hits(pixels: &[[u8; 3]], w: usize, row: usize, threshold: u8) -> (usize, usize, usize) {
    let mut hits = 0;
    let (mut first, mut last) = (usize::MAX, 0);
    for col in (0..w).step_by(scan_step(w)) {
        if let Some(pixel) = pixels.get(row * w + col) {
            if pixel[0].max(pixel[1]).max(pixel[2]) > threshold {
                hits += 1;
                first = first.min(col);
                last = col;
            }
        }
    }
    (hits, first, last)
}

fn row_has_content(pixels: &[[u8; 3]], w: usize, row: usize, threshold: u8) -> bool {
    row_hits(pixels, w, row, threshold).0 >= BORDER_MIN_HITS
}

fn col_has_content(pixels: &[[u8; 3]], w: usize, h: usize, col: usize, threshold: u8) -> bool {
    let mut hits = 0;
    for row in (0..h).step_by(scan_step(h)) {
        if let Some(pixel) = pixels.get(row * w + col) {
            if pixel[0].max(pixel[1]).max(pixel[2]) > threshold {
                hits += 1;
                if hits >= BORDER_MIN_HITS {
                    return true;
                }
            }
        }
    }
    false
}

/// The darkest and brightest sample along each of the frame's outermost rows
/// and columns.
fn edge_ranges(pixels: &[[u8; 3]], w: usize, h: usize) -> [(u8, u8); 4] {
    let range = |cells: &mut dyn Iterator<Item = usize>| {
        cells
            .filter_map(|i| pixels.get(i))
            .map(|p| p[0].max(p[1]).max(p[2]))
            .fold((u8::MAX, 0), |(lo, hi), v| (lo.min(v), hi.max(v)))
    };
    let (rows, cols) = ((0..h).step_by(scan_step(h)), (0..w).step_by(scan_step(w)));
    [
        range(&mut cols.clone()),
        range(&mut cols.map(|c| (h - 1) * w + c)),
        range(&mut rows.clone().map(|r| r * w)),
        range(&mut rows.map(|r| r * w + w - 1)),
    ]
}

/// Depth of the bar on each edge, in pixels: the first scanned line with
/// picture on it, or `None` when no line has any.
fn edge_depths(px: &[[u8; 3]], w: usize, h: usize, threshold: u8) -> Option<[usize; 4]> {
    let (rows, cols) = (scan_step(h), scan_step(w));
    let top = (0..h)
        .step_by(rows)
        .find(|&row| row_has_content(px, w, row, threshold))?;
    let bottom = (0..h)
        .step_by(rows)
        .find(|&depth| row_has_content(px, w, h - 1 - depth, threshold))?;
    let left = (0..w)
        .step_by(cols)
        .find(|&col| col_has_content(px, w, h, col, threshold))?;
    let right = (0..w)
        .step_by(cols)
        .find(|&depth| col_has_content(px, w, h, w - 1 - depth, threshold))?;
    Some([top, bottom, left, right])
}

/// One bar depth for two opposite edges. A bar on one side only is dark
/// picture, not a bar: players centre the picture, so real bars come in pairs.
/// A pair that disagrees takes the shallower depth, so no picture is cropped —
/// except where `subtitles` says the bottom's extra content is subtitles over
/// the bar, when the top's depth holds for both.
fn paired_depth(near: usize, far: usize, step: usize, subtitles: impl FnOnce() -> bool) -> usize {
    if near == 0 || far == 0 {
        return 0;
    }
    if near.abs_diff(far) <= BORDER_SYMMETRY_STEPS * step {
        return near.min(far);
    }
    if far < near && subtitles() {
        return near;
    }
    near.min(far)
}

/// Whether what a scanned line holds stays inside the middle of the width, where subtitles are.
fn is_in_the_middle(w: usize, first: usize, last: usize) -> bool {
    let margin = ((1.0 - BORDER_SUBTITLE_SPAN) / 2.0 * w as f32) as usize;
    first >= margin && last + margin < w
}

/// Whether the content the bottom scan met between `depths` (from the bottom
/// edge) is subtitles over the bar: every line of it inside the middle of the
/// width, and bar again between it and the picture. A lit object at the
/// bottom of a picture whose top is dark runs on into the picture instead.
fn band_is_subtitles(
    px: &[[u8; 3]],
    w: usize,
    h: usize,
    depths: std::ops::Range<usize>,
    threshold: u8,
) -> bool {
    let (mut text, mut bar_above) = (false, false);
    for depth in depths.step_by(scan_step(h)) {
        let (hits, first, last) = row_hits(px, w, h - 1 - depth, threshold);
        if hits < BORDER_MIN_HITS {
            bar_above = text;
        } else if is_in_the_middle(w, first, last) {
            (text, bar_above) = (true, false);
        } else {
            return false;
        }
    }
    bar_above
}

/// How deep the bottom edge is before content reaches the sides: the bar itself, whatever is
/// written over it. A share of the height.
fn bottom_free_of_picture(px: &[[u8; 3]], w: usize, h: usize, threshold: u8) -> f32 {
    let most = (h as f32 * BORDER_MAX_INSET) as usize;
    (0..most)
        .step_by(scan_step(h))
        .find(|&depth| {
            let (hits, first, last) = row_hits(px, w, h - 1 - depth, threshold);
            hits >= BORDER_MIN_HITS && !is_in_the_middle(w, first, last)
        })
        .map_or(BORDER_MAX_INSET, |depth| depth as f32 / h as f32)
}

/// What one frame says of its bars.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct BarRead {
    /// The crop it asks for by itself, opposite bars paired.
    pub insets: BlackBorderInsets,
    /// How deep the top bar is, whatever the bottom shows. A share of the height, like the next.
    pub top: f32,
    /// `bottom_free_of_picture`: a crop already settled is held by it while subtitles come and go.
    pub bottom_free: f32,
}

/// Detect letterbox / pillarbox black borders in `frame`.
///
/// Scans inward from each edge (a [`scan_step`] at a time, for speed) until a line with picture on it is found, then pairs opposite edges (see
/// [`paired_depth`]). Returns the insets as fractions of the frame dimensions,
/// capped at `BORDER_MAX_INSET`, or `None` for a frame with nothing to measure
/// against — black, or too dark to tell — so the caller keeps its last answer
/// instead of dropping the crop through a fade.
pub fn detect_black_borders(frame: &CapturedFrame, threshold: u8) -> Option<BlackBorderInsets> {
    read_bars(frame, threshold).map(|read| read.insets)
}

/// [`detect_black_borders`], with what a caller that keeps a crop decides by.
pub(crate) fn read_bars(frame: &CapturedFrame, threshold: u8) -> Option<BarRead> {
    let w = frame.width as usize;
    let h = frame.height as usize;
    if w == 0 || h == 0 || frame.pixels_rgb.len() < w * h {
        return None;
    }
    let px = frame.pixels_rgb.as_slice();

    let (darkest_lo, darkest_hi) = edge_ranges(px, w, h)
        .into_iter()
        .min_by_key(|&(_, hi)| hi)
        .unwrap_or((0, 0));
    if darkest_hi > BORDER_BLACK_CEILING {
        // Picture on all four edges: no bars.
        return Some(BarRead::default());
    }
    let flat = darkest_hi - darkest_lo <= BORDER_BLACK_FLATNESS;
    let threshold = if flat {
        threshold.max(darkest_hi.saturating_add(BORDER_BLACK_MARGIN))
    } else {
        threshold
    };
    let [top, bottom, left, right] = edge_depths(px, w, h, threshold)?;

    let letterbox = paired_depth(top, bottom, scan_step(h), || {
        band_is_subtitles(px, w, h, bottom..top, threshold)
    });
    let pillarbox = paired_depth(left, right, scan_step(w), || false);
    let rows = (letterbox as f32 / h as f32).min(BORDER_MAX_INSET);
    let cols = (pillarbox as f32 / w as f32).min(BORDER_MAX_INSET);
    Some(BarRead {
        insets: BlackBorderInsets {
            top: rows,
            bottom: rows,
            left: cols,
            right: cols,
        },
        top: top as f32 / h as f32,
        bottom_free: bottom_free_of_picture(px, w, h, threshold),
    })
}

#[cfg(test)]
mod tests {
    // ── Black-border detection ──────────────────────────────────────────────

    use super::{
        detect_black_borders, scan_step, BlackBorderInsets, CapturedFrame, BLACK_BORDER_THRESHOLD,
    };

    const H: u32 = 360;
    /// A 2.39:1 film on a 16:9 frame: 46 rows of bar above and below.
    const BAR: u32 = 46;

    fn frame_sized(w: u32, h: u32, paint: impl Fn(u32, u32) -> [u8; 3]) -> CapturedFrame {
        let pixels = (0..h)
            .flat_map(|y| (0..w).map(move |x| (x, y)))
            .map(|(x, y)| paint(x, y))
            .collect();
        CapturedFrame::new(w, h, pixels)
    }

    /// A busy picture: bright everywhere, varied enough to never read as bar.
    fn picture(x: u32, y: u32) -> [u8; 3] {
        [80 + (x % 120) as u8, 90 + (y % 100) as u8, 120]
    }

    /// The sizes capture hands over: a 16:9 display today, one shrunk on the graphics card, 21:9.
    const SIZES: [(u32, u32); 3] = [(640, 360), (480, 270), (860, 360)];

    fn detect(frame: &CapturedFrame) -> Option<BlackBorderInsets> {
        detect_black_borders(frame, BLACK_BORDER_THRESHOLD)
    }

    #[test]
    fn the_crop_lands_on_the_bars_at_every_frame_size() {
        for (w, h) in SIZES {
            let bar = h * BAR / H;
            let film = |x: u32, y: u32| {
                if (bar..h - bar).contains(&y) {
                    picture(x, y)
                } else {
                    [0, 0, 0]
                }
            };
            let step = scan_step(h as usize);
            let rows = |frame: &CapturedFrame| {
                let (rows, _) = detect(frame)
                    .unwrap()
                    .content_bounds(w as usize, h as usize);
                (rows.start, h as usize - rows.end)
            };
            let clean = rows(&frame_sized(w, h, film));
            assert_eq!(clean.0, clean.1, "{w}x{h}");
            assert!(
                (bar as usize..bar as usize + step).contains(&clean.0),
                "{w}x{h}: {} rows of a {bar}-row bar",
                clean.0
            );
            // Two lines of letters inside the bar, a gap of bar round each.
            let line = |y: u32, share: u32| {
                let top = h - bar + bar * share / 100;
                (top..top + bar * 30 / 100).contains(&y)
            };
            let written = rows(&frame_sized(w, h, |x, y| {
                let text = line(y, 15) || line(y, 60);
                if text && (w / 4..w * 3 / 4).contains(&x) && x % 5 < 3 {
                    [235, 235, 235]
                } else {
                    film(x, y)
                }
            }));
            assert_eq!(written, clean, "{w}x{h} with two lines");
        }
    }
}
