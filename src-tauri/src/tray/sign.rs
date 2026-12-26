//! Which picture stands in the bar: filled while a light gets light, hollow while none does, and with a dot
//! in its corner while something is wrong. Drawn per size, for dark and light bars alike but for the dot.
//! docs/architecture/build-and-release.md, "The icons are drawn per size".

use tauri::image::Image;
use tauri::include_image;

use super::bar::Shade;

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
pub(super) fn in_colour(sign: Sign, side: u32, bar: Option<Shade>) -> Image<'static> {
    if sign.dot {
        return dotted(sign.lit, side, bar);
    }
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

/// White on a dark bar and black on a light one. Where nobody says which it is, Linux alone, the edge's grey
/// is seen on both, and the largest picture will do: the panel scales it.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn dotted(lit: bool, side: u32, bar: Option<Shade>) -> Image<'static> {
    match (lit, bar, side) {
        (true, Some(Shade::Dark), 16) => include_image!("icons/tray-on-dot-white-16.png"),
        (true, Some(Shade::Dark), 20) => include_image!("icons/tray-on-dot-white-20.png"),
        (true, Some(Shade::Dark), 24) => include_image!("icons/tray-on-dot-white-24.png"),
        (true, Some(Shade::Dark), _) => include_image!("icons/tray-on-dot-white-32.png"),
        (true, Some(Shade::Light), 16) => include_image!("icons/tray-on-dot-black-16.png"),
        (true, Some(Shade::Light), 20) => include_image!("icons/tray-on-dot-black-20.png"),
        (true, Some(Shade::Light), 24) => include_image!("icons/tray-on-dot-black-24.png"),
        (true, Some(Shade::Light), _) => include_image!("icons/tray-on-dot-black-32.png"),
        (true, None, _) => include_image!("icons/tray-on-dot-32.png"),
        (false, Some(Shade::Dark), 16) => include_image!("icons/tray-off-dot-white-16.png"),
        (false, Some(Shade::Dark), 20) => include_image!("icons/tray-off-dot-white-20.png"),
        (false, Some(Shade::Dark), 24) => include_image!("icons/tray-off-dot-white-24.png"),
        (false, Some(Shade::Dark), _) => include_image!("icons/tray-off-dot-white-32.png"),
        (false, Some(Shade::Light), 16) => include_image!("icons/tray-off-dot-black-16.png"),
        (false, Some(Shade::Light), 20) => include_image!("icons/tray-off-dot-black-20.png"),
        (false, Some(Shade::Light), 24) => include_image!("icons/tray-off-dot-black-24.png"),
        (false, Some(Shade::Light), _) => include_image!("icons/tray-off-dot-black-32.png"),
        (false, None, _) => include_image!("icons/tray-off-dot-32.png"),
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
    use super::super::bar::{luminance, shade_of};
    use super::*;

    const LIT: Sign = Sign {
        lit: true,
        dot: false,
    };
    const DARK: Sign = Sign {
        lit: false,
        dot: false,
    };
    const ALL: [Sign; 4] = [LIT, DARK, with_dot(LIT), with_dot(DARK)];

    const fn with_dot(sign: Sign) -> Sign {
        Sign { dot: true, ..sign }
    }

    /// Windows 11's bar in its dark and its light colours.
    const BARS: [[u8; 3]; 2] = [[0x1c, 0x1c, 0x1c], [0xee, 0xee, 0xee]];

    /// What the system says of its bar, and the bars that can stand behind it.
    const SAID: [(Option<Shade>, &[[u8; 3]]); 3] = [
        (Some(Shade::Dark), &[BARS[0]]),
        (Some(Shade::Light), &[BARS[1]]),
        (None, &BARS),
    ];

    /// The dot's middle and its radius, by the side of the picture.
    const DOTS: [(u32, f64, f64); 4] = [
        (16, 12.5, 3.5),
        (20, 16.0, 4.0),
        (24, 19.5, 4.5),
        (32, 25.5, 6.5),
    ];

    /// The pictures a bar can get: every side where its shade is known, the largest where it is not.
    fn sides(bar: Option<Shade>) -> impl Iterator<Item = (u32, f64, f64)> {
        let all = DOTS.into_iter();
        all.filter(move |(side, ..)| bar.is_some() || *side == side_at(f64::INFINITY))
    }

    fn contrast(a: [u8; 3], b: [u8; 3]) -> f64 {
        let (a, b) = (luminance(a), luminance(b));
        (a.max(b) + 0.05) / (a.min(b) + 0.05)
    }

    fn rgba(image: &Image<'_>, x: u32, y: u32) -> [u8; 4] {
        let at = ((y * image.width() + x) * 4) as usize;
        image.rgba()[at..at + 4].try_into().unwrap()
    }

    /// Every pixel, and whether it is in the dot's place.
    fn pixels(image: &Image<'_>) -> Vec<([u8; 4], bool)> {
        let side = image.width();
        let (_, middle, radius) = DOTS.into_iter().find(|(of, ..)| *of == side).unwrap();
        let from = |at: u32| f64::from(at) + 0.5 - middle;
        (0..side * side)
            .map(|at| (at % side, at / side))
            .map(|(x, y)| {
                let in_the_dot = from(x).hypot(from(y)) < radius + 0.75;
                (rgba(image, x, y), in_the_dot)
            })
            .collect()
    }

    /// The solid pixels in the dot's place, or all the others.
    fn solid(image: &Image<'_>, in_the_dot: bool) -> Vec<[u8; 3]> {
        let solid = pixels(image).into_iter();
        solid
            .filter(|(pixel, there)| pixel[3] == 255 && *there == in_the_dot)
            .map(|([r, g, b, _], _)| [r, g, b])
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
                for bar in [Shade::Dark, Shade::Light] {
                    let image = in_colour(sign, side, Some(bar));
                    assert_eq!((image.width(), image.height()), (side, side), "{sign:?}");
                }
            }
        }
    }

    /// 3 to 1 is what WCAG asks of a graphic.
    #[test]
    fn the_edge_is_seen_on_a_dark_and_on_a_light_bar() {
        for (bar, _) in SAID {
            for (side, ..) in sides(bar) {
                for sign in ALL {
                    let image = in_colour(sign, side, bar);
                    for (x, y) in [(side / 2, 0), (0, side / 2)] {
                        let [r, g, b, alpha] = rgba(&image, x, y);
                        assert_eq!(alpha, 255, "{sign:?} {side}");
                        for behind in BARS {
                            let seen = contrast([r, g, b], behind);
                            assert!(seen >= 3.0, "{sign:?} {side} on {behind:?}: {seen:.2}");
                        }
                    }
                }
                let plain = in_colour(DARK, side, bar);
                let dotted = in_colour(with_dot(DARK), side, bar);
                let hollow = [
                    solid(&plain, true),
                    solid(&plain, false),
                    solid(&dotted, false),
                ];
                for pixel in hollow.concat() {
                    assert!(BARS.iter().all(|behind| contrast(pixel, *behind) >= 3.0));
                }
            }
        }
    }

    #[test]
    fn the_dot_is_seen_on_its_own_bar() {
        for (bar, behind) in SAID {
            for (side, ..) in sides(bar) {
                for sign in [LIT, DARK] {
                    let dot = solid(&in_colour(with_dot(sign), side, bar), true);
                    assert!(dot.len() > 20, "{sign:?} {side}: {}", dot.len());
                    for pixel in dot {
                        for behind in behind {
                            let seen = contrast(pixel, *behind);
                            assert!(seen >= 3.0, "{bar:?} {side} on {behind:?}: {seen:.2}");
                        }
                    }
                }
            }
        }
    }

    /// A contrast theme can have any background.
    #[test]
    fn the_dot_is_seen_on_every_background() {
        let levels = || (0..=255).step_by(17);
        for background in
            levels().flat_map(|r| levels().flat_map(move |g| levels().map(move |b| [r, g, b])))
        {
            let bar = shade_of(None, Some(background));
            let [r, g, b, _] = rgba(&in_colour(with_dot(LIT), 16, Some(bar)), 12, 12);
            let seen = contrast([r, g, b], background);
            assert!(seen >= 3.0, "{bar:?} on {background:?}: {seen:.2}");
        }
    }

    /// White and black change the dot and no other pixel.
    #[test]
    fn the_bars_shade_changes_the_dot_alone() {
        for sign in [LIT, DARK] {
            for side in SIDES {
                let on = |bar| pixels(&in_colour(with_dot(sign), side, bar));
                let white = on(Some(Shade::Dark));
                let mut others = vec![on(Some(Shade::Light))];
                if side == side_at(f64::INFINITY) {
                    others.push(on(None));
                }
                for (one, (other, in_the_dot)) in
                    others.iter().flat_map(|other| white.iter().zip(other))
                {
                    let (one, _) = one;
                    assert_eq!(one[3], other[3], "{sign:?} {side}: the shape");
                    assert!(*in_the_dot || one == other, "{sign:?} {side}: {one:?}");
                }
            }
        }
    }

    /// Told apart by shape, for eyes and bars without colour.
    #[test]
    fn lit_is_filled_and_dark_is_hollow() {
        for side in SIDES {
            let (lit, dark) = (in_colour(LIT, side, None), in_colour(DARK, side, None));
            assert!(filled(&lit) > 2 * filled(&dark), "{side}");
        }
        assert!(filled(&as_template(LIT)) > 2 * filled(&as_template(DARK)));
    }

    /// Apart from the body by a gap that shows the bar, so it reads without colour too.
    #[test]
    fn the_dot_stands_alone_in_the_corner() {
        let check = |image: &Image<'_>, plain: &Image<'_>, box_at: u32, side: u32, centre: f64| {
            let alpha = |image: &Image<'_>, x: u32, y: u32| rgba(image, x, y)[3];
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
            for (bar, _) in SAID {
                for (side, centre, _) in sides(bar) {
                    let of = |sign| in_colour(sign, side, bar);
                    check(&of(with_dot(sign)), &of(sign), 0, side, centre);
                }
            }
            check(
                &as_template(with_dot(sign)),
                &as_template(sign),
                6,
                32,
                25.5,
            );
        }
    }

    #[test]
    fn the_menu_bars_pictures_are_a_shape_alone() {
        for sign in ALL {
            let image = as_template(sign);
            assert_eq!((image.width(), image.height()), (44, 44));
            let (pixels, _) = image.rgba().as_chunks::<4>();
            let mut solid = pixels.iter().filter(|pixel| pixel[3] == 255);
            assert!(solid.all(|pixel| pixel[..3] == [0, 0, 0]));
        }
    }
}
