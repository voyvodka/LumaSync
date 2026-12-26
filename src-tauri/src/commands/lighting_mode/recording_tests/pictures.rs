//! The pictures of the recording, in whole numbers alone, so every computer draws the same.

use crate::commands::ambilight_capture::CapturedFrame;

const WIDTH: i32 = 64;
const HEIGHT: i32 = 36;

#[derive(Clone, Copy)]
pub(super) enum Picture {
    /// Colours that pass over the screen.
    Day,
    /// Something else altogether, for a cut.
    Other,
    /// The same as by day at a tenth of the signal and less, where a byte is a large step.
    Night,
    /// By day, between two black bars.
    Film,
    /// A test: black but for one light that runs along the edges.
    Drawn,
}

/// Up and down again between 0 and 255.
fn wave(at: i32) -> i32 {
    (at.rem_euclid(510) - 255).abs()
}

fn day(x: i32, y: i32, step: i32) -> [i32; 3] {
    [
        wave(x * 7 + step * 9),
        wave(y * 11 + x * 2 + 160 - step * 5),
        wave((x + y) * 4 + 330 + step * 3),
    ]
}

impl Picture {
    fn pixel(self, x: i32, y: i32, step: i32) -> [i32; 3] {
        match self {
            Self::Day => day(x, y, step),
            Self::Other => [wave(y * 13), wave(x * 5 + 90) / 3, 255 - wave(x * 7) / 2],
            Self::Night => day(x, y, step).map(|level| level / 10),
            Self::Film if (5..HEIGHT - 5).contains(&y) => day(x, y, step),
            Self::Film => [0; 3],
            Self::Drawn => {
                let along = if y < HEIGHT / 2 { x } else { 2 * WIDTH - x };
                match (along - step * 3).rem_euclid(2 * WIDTH) {
                    0..12 => [255, 255, 255],
                    12..24 => [0, 90, 255],
                    _ => [0; 3],
                }
            }
        }
    }

    /// `step` is how far what moves has come.
    pub(super) fn frame(self, step: i32) -> CapturedFrame {
        let pixels = (0..HEIGHT).flat_map(|y| (0..WIDTH).map(move |x| (x, y)));
        let pixels = pixels.map(|(x, y)| self.pixel(x, y, step).map(|level| level as u8));
        CapturedFrame::new(WIDTH as u32, HEIGHT as u32, pixels.collect())
    }
}
