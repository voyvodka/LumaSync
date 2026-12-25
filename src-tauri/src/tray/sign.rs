//! Which picture stands in the bar: filled while a light gets light, hollow while none does. One set for
//! dark and light bars alike, drawn per size. docs/architecture/build-and-release.md, "The icons are drawn
//! per size".

use tauri::image::Image;
use tauri::include_image;

/// What the icon says.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Sign {
    /// At least one light gets light.
    pub(super) lit: bool,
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
    match (sign.lit, side) {
        (true, 16) => include_image!("icons/tray-on-16.png"),
        (true, 20) => include_image!("icons/tray-on-20.png"),
        (true, 24) => include_image!("icons/tray-on-24.png"),
        (true, _) => include_image!("icons/tray-on-32.png"),
        (false, 16) => include_image!("icons/tray-off-16.png"),
        (false, 20) => include_image!("icons/tray-off-20.png"),
        (false, 24) => include_image!("icons/tray-off-24.png"),
        (false, _) => include_image!("icons/tray-off-32.png"),
    }
}

/// For the Mac's menu bar, which takes the shape alone and gives it the bar's own colour. 44 px, which
/// AppKit halves where the screen is no Retina one.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) fn as_template(sign: Sign) -> Image<'static> {
    if sign.lit {
        include_image!("icons/tray-icon@2x.png")
    } else {
        include_image!("icons/tray-icon-off@2x.png")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIT: Sign = Sign { lit: true };
    const DARK: Sign = Sign { lit: false };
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
        let pixels = image.rgba().chunks_exact(4);
        pixels
            .filter(|pixel| pixel[3] == 255)
            .map(|pixel| [pixel[0], pixel[1], pixel[2]])
            .collect()
    }

    fn filled(image: &Image<'_>) -> usize {
        let pixels = image.rgba().chunks_exact(4);
        pixels.filter(|pixel| pixel[3] > 127).count()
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
            for sign in [LIT, DARK] {
                let image = in_colour(sign, side);
                assert_eq!((image.width(), image.height()), (side, side), "{sign:?}");
            }
        }
    }

    /// 3 to 1 is what WCAG asks of a graphic.
    #[test]
    fn the_edge_is_seen_on_a_dark_and_on_a_light_bar() {
        for side in SIDES {
            for sign in [LIT, DARK] {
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
            for pixel in solid_pixels(&in_colour(DARK, side)) {
                assert!(BARS.iter().all(|bar| contrast(pixel, *bar) >= 3.0));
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

    #[test]
    fn the_menu_bars_pictures_are_a_shape_alone() {
        for sign in [LIT, DARK] {
            let image = as_template(sign);
            assert_eq!((image.width(), image.height()), (44, 44));
            assert!(solid_pixels(&image).iter().all(|pixel| *pixel == [0, 0, 0]));
        }
    }
}
