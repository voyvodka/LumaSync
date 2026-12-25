//! Moving pictures of the size capture hands on, drawn from a seed, so no film and no desktop has to
//! be kept. Each is what one kind of screen does to the lights: nothing, a scroll, a slow drift,
//! cuts, a film with bars and subtitles, a camera that swings.

use std::sync::Arc;

use crate::commands::ambilight_capture::CapturedFrame;

pub(super) const WIDTH: usize = 640;
pub(super) const HEIGHT: usize = 360;

type Rgb = [u8; 3];

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Clip {
    Desktop,
    Page,
    Pan,
    Cuts,
    Film,
    Game,
}

/// Frames between two cuts.
const SHOT: usize = 12;
/// The bars of a 2.39:1 film.
const BAR: usize = 46;
/// Two lines, inside the lower bar.
const SUBTITLE_ROWS: [std::ops::Range<usize>; 2] = [320..330, 336..346];

impl Clip {
    pub(super) const ALL: [Self; 6] = [
        Self::Desktop,
        Self::Page,
        Self::Pan,
        Self::Cuts,
        Self::Film,
        Self::Game,
    ];

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Desktop => "still desktop",
            Self::Page => "scrolling page",
            Self::Pan => "slow pan",
            Self::Cuts => "hard cuts",
            Self::Film => "film with bars",
            Self::Game => "game camera",
        }
    }

    pub(super) fn frames(self, count: usize) -> Vec<Arc<CapturedFrame>> {
        let texture = Texture::new(0x51ED_270B);
        (0..count)
            .map(|t| {
                let mut pixels = Vec::with_capacity(WIDTH * HEIGHT);
                for y in 0..HEIGHT {
                    for x in 0..WIDTH {
                        pixels.push(self.pixel(&texture, x, y, t));
                    }
                }
                Arc::new(CapturedFrame::new(WIDTH as u32, HEIGHT as u32, pixels))
            })
            .collect()
    }

    fn pixel(self, texture: &Texture, x: usize, y: usize, t: usize) -> Rgb {
        match self {
            Self::Desktop => {
                let in_window = (60..400).contains(&x) && (40..300).contains(&y);
                if y >= HEIGHT - 14 {
                    [32, 34, 40]
                } else if in_window && y < 54 {
                    [70, 74, 84]
                } else if in_window {
                    text(x, y, [30; 3], [205; 3])
                } else {
                    let light = texture.at(x, y);
                    [light / 4, light / 3 + 20, light / 2 + 60]
                }
            }
            Self::Page => {
                let y = y + t * 9;
                // A picture between the paragraphs.
                if y % 240 < 90 && (120..520).contains(&x) {
                    let light = texture.at(x, y);
                    [light, light / 2 + 40, 90]
                } else {
                    text(x, y, [245; 3], [60; 3])
                }
            }
            Self::Pan => {
                let light = texture.at(x + t * 2, y);
                let sky = 200 * (HEIGHT - y) / HEIGHT;
                [light / 2 + 20, light / 2 + (sky / 4) as u8, sky as u8]
            }
            Self::Cuts => shot(texture, x, y, t, t / SHOT),
            Self::Film => {
                if !(BAR..HEIGHT - BAR).contains(&y) {
                    let subtitled = (t / 8) % 2 == 1 && (180..460).contains(&x);
                    let on_a_line = SUBTITLE_ROWS.iter().any(|rows| rows.contains(&y));
                    return if subtitled && on_a_line && !(x / 3).is_multiple_of(3) {
                        [235; 3]
                    } else {
                        [0; 3]
                    };
                }
                let grain = (texture.at(x * 7 + t * 31, y * 5 + t * 17) >> 5) as i16 - 4;
                shot(texture, x, y, t, t / (SHOT * 2))
                    .map(|value| (i16::from(value) / 2 + grain).clamp(0, 255) as u8)
            }
            Self::Game => {
                // The camera turns one way and back, and something bright goes off now and then.
                let swing = (t % 24).abs_diff(12) * 28;
                let horizon = 150 + (t % 16).abs_diff(8) * 3;
                let light = texture.at(x + swing, y);
                let flash = if t.is_multiple_of(9) && x.abs_diff(440) < 60 && y.abs_diff(170) < 50 {
                    120
                } else {
                    0
                };
                if y < horizon {
                    [60 + light / 8, 90 + light / 6, 150 + light / 4]
                } else {
                    [70 + light / 3, 60 + light / 4, 30 + light / 8]
                }
                .map(|value: u8| value.saturating_add(flash))
            }
        }
    }
}

/// One of a few palettes, over a picture that moves a little.
fn shot(texture: &Texture, x: usize, y: usize, t: usize, number: usize) -> Rgb {
    const PALETTES: [Rgb; 4] = [[230, 120, 40], [30, 70, 190], [20, 24, 18], [200, 210, 220]];
    let light = u32::from(texture.at(x + t * 3 + number * 97, y));
    PALETTES[number % PALETTES.len()].map(|value| (u32::from(value) * (light + 128) / 384) as u8)
}

/// Rows of words on a page.
fn text(x: usize, y: usize, page: Rgb, ink: Rgb) -> Rgb {
    let on_a_line = y % 12 < 6 && !(y / 12).is_multiple_of(7);
    let in_a_word = (x / 4 + y / 12 * 5) % 9 > 1 && !x.is_multiple_of(4);
    if on_a_line && in_a_word {
        ink
    } else {
        page
    }
}

/// Soft patches of light, the same for the same seed, repeating every `SIDE` pixels.
struct Texture(Vec<u8>);

const SIDE: usize = 512;
const PATCH: usize = 32;

impl Texture {
    fn new(seed: u32) -> Self {
        const NODES: usize = SIDE / PATCH;
        let mut state = seed;
        let nodes: Vec<f32> = (0..NODES * NODES)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                (state >> 24) as f32
            })
            .collect();
        let node = |x: usize, y: usize| nodes[y % NODES * NODES + x % NODES];
        let soft = |at: usize| {
            let share = (at % PATCH) as f32 / PATCH as f32;
            share * share * (3.0 - 2.0 * share)
        };
        let mut light = Vec::with_capacity(SIDE * SIDE);
        for y in 0..SIDE {
            for x in 0..SIDE {
                let (left, up) = (x / PATCH, y / PATCH);
                let row = |up| {
                    let (from, to) = (node(left, up), node(left + 1, up));
                    from + (to - from) * soft(x)
                };
                light.push((row(up) + (row(up + 1) - row(up)) * soft(y)) as u8);
            }
        }
        Self(light)
    }

    fn at(&self, x: usize, y: usize) -> u8 {
        self.0[y % SIDE * SIDE + x % SIDE]
    }
}

/// A native frame of the system's, four bytes a pixel.
pub(super) fn native_frame(width: usize, height: usize) -> Vec<u8> {
    let texture = Texture::new(0x51ED_270B);
    let mut bytes = Vec::with_capacity(width * height * 4);
    for y in 0..height {
        for x in 0..width {
            let light = texture.at(x, y);
            bytes.extend([light, 255 - light, light / 2, 255]);
        }
    }
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::ambilight_capture::{detect_black_borders, BLACK_BORDER_THRESHOLD};

    /// How much of the picture differs between two frames.
    fn changed(one: &CapturedFrame, other: &CapturedFrame) -> f64 {
        let pairs = one.pixels_rgb.iter().zip(&other.pixels_rgb);
        pairs.filter(|(a, b)| a != b).count() as f64 / one.pixels_rgb.len() as f64
    }

    #[test]
    fn a_clip_is_the_same_every_time() {
        for clip in Clip::ALL {
            let (one, other) = (clip.frames(2), clip.frames(2));
            for (a, b) in one.iter().zip(&other) {
                assert_eq!(changed(a, b), 0.0, "{}", clip.name());
                assert_ne!(a.seq, b.seq, "each is a frame of its own");
            }
        }
    }

    #[test]
    fn each_clip_moves_the_way_it_says() {
        for clip in Clip::ALL {
            let frames = clip.frames(2);
            let moved = changed(&frames[0], &frames[1]);
            let still = clip == Clip::Desktop;
            assert_eq!(moved == 0.0, still, "{}: {moved}", clip.name());
        }
    }

    #[test]
    fn the_film_has_bars_and_writes_its_subtitles_in_the_lower_one() {
        let frames = Clip::Film.frames(9);
        let bars = detect_black_borders(&frames[0], BLACK_BORDER_THRESHOLD).expect("bars");
        let share = BAR as f32 / HEIGHT as f32;
        assert!((bars.top - share).abs() < 0.02 && (bars.bottom - share).abs() < 0.02);

        let lit = |frame: &CapturedFrame, rows: std::ops::Range<usize>| {
            let rows = rows.start * WIDTH..rows.end * WIDTH;
            frame.pixels_rgb[rows].iter().any(|pixel| *pixel != [0; 3])
        };
        assert!(!lit(&frames[0], HEIGHT - BAR..HEIGHT));
        for rows in SUBTITLE_ROWS {
            assert!(lit(&frames[8], rows));
        }
        assert!(!lit(&frames[8], 0..BAR));
    }
}
