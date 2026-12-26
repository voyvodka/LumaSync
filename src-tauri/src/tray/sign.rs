//! Which picture stands in the bar: the app's own icon, with a dot in its corner while something is wrong.
//! Drawn per size, for dark and light bars alike but for the dot.
//! docs/architecture/build-and-release.md, "The icons are drawn per size".

use tauri::image::Image;
use tauri::include_image;

use super::bar::Shade;

/// What the icon says.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Sign {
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
        return dotted(side, bar);
    }
    match side {
        16 => include_image!("icons/tray-16.png"),
        20 => include_image!("icons/tray-20.png"),
        24 => include_image!("icons/tray-24.png"),
        _ => include_image!("icons/tray-32.png"),
    }
}

/// White on a dark bar and black on a light one. Where nobody says which it is, Linux alone, grey
/// is seen on both, and the largest picture will do: the panel scales it.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn dotted(side: u32, bar: Option<Shade>) -> Image<'static> {
    match (bar, side) {
        (Some(Shade::Dark), 16) => include_image!("icons/tray-dot-white-16.png"),
        (Some(Shade::Dark), 20) => include_image!("icons/tray-dot-white-20.png"),
        (Some(Shade::Dark), 24) => include_image!("icons/tray-dot-white-24.png"),
        (Some(Shade::Dark), _) => include_image!("icons/tray-dot-white-32.png"),
        (Some(Shade::Light), 16) => include_image!("icons/tray-dot-black-16.png"),
        (Some(Shade::Light), 20) => include_image!("icons/tray-dot-black-20.png"),
        (Some(Shade::Light), 24) => include_image!("icons/tray-dot-black-24.png"),
        (Some(Shade::Light), _) => include_image!("icons/tray-dot-black-32.png"),
        (None, _) => include_image!("icons/tray-dot-32.png"),
    }
}

/// For the Mac's menu bar, which takes the shape alone and gives it the bar's own colour. 44 px, which
/// AppKit halves where the screen is no Retina one.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) fn as_template(sign: Sign) -> Image<'static> {
    if sign.dot {
        include_image!("icons/tray-icon-dot@2x.png")
    } else {
        include_image!("icons/tray-icon@2x.png")
    }
}
