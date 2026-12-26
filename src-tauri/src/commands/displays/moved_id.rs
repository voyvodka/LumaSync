//! The connected display an old id names, `<name>:<x>:<y>`: all that is known of a choice no list with
//! identities has seen yet. 1.5.4 put physical pixels in it, and any version's id changes when the
//! display is moved. No system calls and no state.
//! docs/architecture/capture-source.md, "The chosen display".

use super::listing::ConnectedDisplay;

/// Whether a name is enough to tell a display by, wherever it is now. macOS names a display after its
/// model, so by name a missing one's twin would take its place for good.
pub(super) const BY_NAME: bool = !cfg!(target_os = "macos");

/// The very same id, else the only display that can be told to have had it. Of those that `counts`.
pub(super) fn find(
    old_id: &str,
    displays: &[ConnectedDisplay],
    by_name: bool,
    counts: impl Fn(&ConnectedDisplay) -> bool,
) -> Option<usize> {
    let old_id = old_id.trim();
    if old_id.is_empty() {
        return None;
    }
    let candidates = || {
        displays
            .iter()
            .enumerate()
            .filter(|(_, display)| counts(display))
    };
    if let Some((exact, _)) = candidates().find(|(_, display)| display.old_id == old_id) {
        return Some(exact);
    }
    let mut same = candidates().filter(|(_, display)| {
        if by_name {
            name_in(&display.old_id) == name_in(old_id)
        } else {
            had_id(display, old_id)
        }
    });
    match (same.next(), same.next()) {
        (Some((only, _)), None) => Some(only),
        _ => None,
    }
}

/// The name may hold colons of its own.
fn name_in(old_id: &str) -> &str {
    old_id.rsplitn(3, ':').nth(2).unwrap_or(old_id)
}

/// Whether `old_id` is the id 1.5.4 gave this display, with its physical position. An unplugged twin's
/// id can read the same, so only where the twin would have overlapped this display.
fn had_id(display: &ConnectedDisplay, old_id: &str) -> bool {
    let info = &display.info;
    let overlaps = |at: i32, size: u32| {
        let at = f64::from(at);
        (at - at / info.scale_factor).abs() < f64::from(size) / info.scale_factor
    };
    format!("{}:{}:{}", name_in(&display.old_id), info.x, info.y) == old_id
        && overlaps(info.x, info.width)
        && overlaps(info.y, info.height)
}
