//! Which picture stands in the bar: filled while a light gets light, hollow while none does, and with a dot
//! in its corner while something is wrong. One set for dark and light bars alike, drawn per size. docs/architecture/build-and-release.md, "The icons are drawn
//! per size".

use tauri::image::Image;
use tauri::include_image;

/// What the icon says.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Sign {
    /// At least one light gets light.
    pub(super) lit: bool,
    /// Something is there for the user to do.
    pub(super) dot: bool,
}

/// The colour pictures, smallest first, by their side in pixels.
#[cfg_attr(target_os = "macos", allow(dead_code))]
const SIDES: [u32; 4] = [16, 20, 24, 32];

/// The smallest picture a bar at `scale` need not enlarge. An icon there is 16 logical pixels.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(super) fn side_at(scale: f64) -> u32 {
    let wanted = (16.0 * scale).round() as u32;
    let fits = SIDES.into_iter().find(|side| *side >= wanted);
    fits.unwrap_or(SIDES[SIDES.len() - 1])
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(super) fn in_colour(sign: Sign, side: u32) -> Image<'static> {
    match (sign.lit, sign.dot, side) {
        (true, false, 16) => include_image!("icons/tray-on-16.png"),
        (true, false, 20) => include_image!("icons/tray-on-20.png"),
        (true, false, 24) => include_image!("icons/tray-on-24.png"),
        (true, false, _) => include_image!("icons/tray-on-32.png"),
        (true, true, 16) => include_image!("icons/tray-on-dot-16.png"),
        (true, true, 20) => include_image!("icons/tray-on-dot-20.png"),
        (true, true, 24) => include_image!("icons/tray-on-dot-24.png"),
        (true, true, _) => include_image!("icons/tray-on-dot-32.png"),
        (false, false, 16) => include_image!("icons/tray-off-16.png"),
        (false, false, 20) => include_image!("icons/tray-off-20.png"),
        (false, false, 24) => include_image!("icons/tray-off-24.png"),
        (false, false, _) => include_image!("icons/tray-off-32.png"),
        (false, true, 16) => include_image!("icons/tray-off-dot-16.png"),
        (false, true, 20) => include_image!("icons/tray-off-dot-20.png"),
        (false, true, 24) => include_image!("icons/tray-off-dot-24.png"),
        (false, true, _) => include_image!("icons/tray-off-dot-32.png"),
    }
}

/// For the Mac's menu bar, which takes the shape alone and gives it the bar's own colour. 44 px, which
/// AppKit halves where the screen is no Retina one.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) fn as_template(sign: Sign) -> Image<'static> {
    match (sign.lit, sign.dot) {
        (true, false) => include_image!("icons/tray-icon@2x.png"),
        (true, true) => include_image!("icons/tray-icon-dot@2x.png"),
        (false, false) => include_image!("icons/tray-icon-off@2x.png"),
        (false, true) => include_image!("icons/tray-icon-off-dot@2x.png"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIT: Sign = Sign {
        lit: true,
        dot: false,
    };
    const DARK: Sign = Sign {
        lit: false,
        dot: false,
    };
    const ALL: [Sign; 4] = [LIT, DARK, dotted(LIT), dotted(DARK)];

    const fn dotted(sign: Sign) -> Sign {
        Sign { dot: true, ..sign }
    }

    /// Windows 11's bar in its dark and its light colours.
    const BARS: [[u8; 3]; 2] = [[0x1c, 0x1c, 0x1c], [0xee, 0xee, 0xee]];

    fn luminance([r, g, b]: [u8; 3]) -> f64 {
        let channel = |value: u8| {
            let value = f64::from(value) / 255.0;
            if value <= 0.040_45 {
                value / 12.92
            } else {
                ((value + 0.055) / 1.055).powf(2.4)
            }
        };
        0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
    }

    fn contrast(a: [u8; 3], b: [u8; 3]) -> f64 {
        let (a, b) = (luminance(a), luminance(b));
        (a.max(b) + 0.05) / (a.min(b) + 0.05)
    }

    fn solid_pixels(image: &Image<'_>) -> Vec<[u8; 3]> {
        let (pixels, _) = image.rgba().as_chunks::<4>();
        pixels
            .iter()
            .filter(|pixel| pixel[3] == 255)
            .map(|pixel| [pixel[0], pixel[1], pixel[2]])
            .collect()
    }

    fn filled(image: &Image<'_>) -> usize {
        let (pixels, _) = image.rgba().as_chunks::<4>();
        pixels.iter().filter(|pixel| pixel[3] > 127).count()
    }

    #[test]
    fn each_scale_gets_a_picture_it_need_not_enlarge() {
        for (scale, side) in [
            (1.0, 16),
            (1.25, 20),
            (1.5, 24),
            (1.75, 32),
            (2.0, 32),
            (3.0, 32),
        ] {
            assert_eq!(side_at(scale), side, "{scale}");
            for sign in ALL {
                let image = in_colour(sign, side);
                assert_eq!((image.width(), image.height()), (side, side), "{sign:?}");
            }
        }
    }

    /// 3 to 1 is what WCAG asks of a graphic.
    #[test]
    fn the_edge_is_seen_on_a_dark_and_on_a_light_bar() {
        for side in SIDES {
            for sign in ALL {
                let image = in_colour(sign, side);
                let edge = |x: u32, y: u32| {
                    let at = ((y * side + x) * 4) as usize;
                    let pixel = &image.rgba()[at..at + 4];
                    assert_eq!(pixel[3], 255, "{sign:?} {side}");
                    [pixel[0], pixel[1], pixel[2]]
                };
                for pixel in [edge(side / 2, 0), edge(0, side / 2)] {
                    for bar in BARS {
                        let seen = contrast(pixel, bar);
                        assert!(seen >= 3.0, "{sign:?} {side} on {bar:?}: {seen:.2}");
                    }
                }
            }
            for sign in [DARK, dotted(DARK)] {
                for pixel in solid_pixels(&in_colour(sign, side)) {
                    assert!(BARS.iter().all(|bar| contrast(pixel, *bar) >= 3.0));
                }
            }
        }
    }

    /// Told apart by shape, for eyes and bars without colour.
    #[test]
    fn lit_is_filled_and_dark_is_hollow() {
        for side in SIDES {
            let (lit, dark) = (in_colour(LIT, side), in_colour(DARK, side));
            assert!(filled(&lit) > 2 * filled(&dark), "{side}");
        }
        assert!(filled(&as_template(LIT)) > 2 * filled(&as_template(DARK)));
    }

    /// Apart from the body by a gap that shows the bar, so it reads without colour too.
    #[test]
    fn the_dot_stands_alone_in_the_corner() {
        let alpha = |image: &Image<'_>, x: u32, y: u32| {
            image.rgba()[((y * image.width() + x) * 4 + 3) as usize]
        };
        let check = |image: &Image<'_>, plain: &Image<'_>, box_at: u32, side: u32, centre: f64| {
            let seen = |distance: f64| {
                // Towards the middle of the icon, where the body is or was.
                let at = f64::from(box_at) + centre - distance / 2f64.sqrt();
                alpha(image, at as u32, at as u32)
            };
            assert_eq!(seen(0.0), 255, "{side}: the dot");
            let gap = (0..side * 2).map(|half| seen(f64::from(half) / 2.0));
            assert!(gap.min().unwrap() < 90, "{side}: no gap");
            assert_eq!(
                alpha(image, box_at + side / 2, box_at),
                alpha(plain, box_at + side / 2, box_at),
                "{side}: the rest is as it was"
            );
        };
        for sign in [LIT, DARK] {
            for (side, centre) in [(16, 12.5), (20, 16.0), (24, 19.5), (32, 25.5)] {
                let (dot, plain) = (in_colour(dotted(sign), side), in_colour(sign, side));
                check(&dot, &plain, 0, side, centre);
            }
            check(&as_template(dotted(sign)), &as_template(sign), 6, 32, 25.5);
        }
    }

    #[test]
    fn the_menu_bars_pictures_are_a_shape_alone() {
        for sign in ALL {
            let image = as_template(sign);
            assert_eq!((image.width(), image.height()), (44, 44));
            assert!(solid_pixels(&image).iter().all(|pixel| *pixel == [0, 0, 0]));
        }
    }
}
