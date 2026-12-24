//! The id a saved display has now, when no connected display has the saved one: 1.5.4 put physical
//! pixels in it, and any version's id changes when the display is moved. No system calls and no state.
//! docs/architecture/capture-source.md, "A saved display that no longer resolves".

use super::DisplayInfoPayload;

/// `None` when the saved id is right as it is, or when no display can be told to be the saved one.
pub(super) fn current(saved: &str, displays: &[DisplayInfoPayload]) -> Option<String> {
    find(saved, displays, BY_NAME)
}

/// Whether this system's capture finds a display by the name in its id, wherever it is
/// (`select_named_monitor`). macOS names a display after its model, so by name a missing one's twin
/// would take its place for good.
pub(super) const BY_NAME: bool = !cfg!(target_os = "macos");

pub(super) fn find(saved: &str, displays: &[DisplayInfoPayload], by_name: bool) -> Option<String> {
    if saved.trim().is_empty() || displays.iter().any(|display| display.id == saved) {
        return None;
    }
    let mut same = displays.iter().filter(|display| {
        if by_name {
            name_in(&display.id) == name_in(saved)
        } else {
            had_id(display, saved)
        }
    });
    match (same.next(), same.next()) {
        (Some(only), None) => Some(only.id.clone()),
        _ => None,
    }
}

/// The name in a `"<name>:<x>:<y>"` id, cut as `select_named_monitor` cuts it.
fn name_in(id: &str) -> &str {
    let id = id.trim();
    id.rsplitn(3, ':').nth(2).unwrap_or(id)
}

/// Whether `saved` is the id 1.5.4 gave this display, with its physical position. An unplugged twin's
/// id can read the same, so only where the twin would have overlapped this display.
fn had_id(display: &DisplayInfoPayload, saved: &str) -> bool {
    let overlaps = |at: i32, size: u32| {
        let at = f64::from(at);
        (at - at / display.scale_factor).abs() < f64::from(size) / display.scale_factor
    };
    format!("{}:{}:{}", display.label, display.x, display.y) == saved
        && overlaps(display.x, display.width)
        && overlaps(display.y, display.height)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(id: &str) -> DisplayInfoPayload {
        DisplayInfoPayload {
            id: id.into(),
            label: name_in(id).into(),
            built_in: false,
            width: 1920,
            height: 1080,
            x: 0,
            y: 0,
            scale_factor: 1.0,
            is_primary: false,
        }
    }

    const MAIN: &str = r"\\.\DISPLAY1:0:0";
    const SECOND: &str = r"\\.\DISPLAY2:1707:0";
    /// `SECOND` as 1.5.4 saved it.
    const SECOND_BEFORE: &str = r"\\.\DISPLAY2:2560:0";

    #[test]
    fn by_name_it_is_the_one_display_with_the_saved_name() {
        let now = find(SECOND_BEFORE, &[at(MAIN), at(SECOND)], true);
        assert_eq!(now.as_deref(), Some(SECOND));
    }

    #[test]
    fn it_stays_as_saved_when_two_displays_share_the_name_or_none_has_it() {
        let namesake = at(r"\\.\DISPLAY2:3414:0");
        let shared = [at(MAIN), at(SECOND), namesake];
        assert_eq!(find(SECOND_BEFORE, &shared, true), None);
        let gone = r"\\.\DISPLAY3:0:0";
        assert_eq!(find(gone, &[at(MAIN), at(SECOND)], true), None);
    }

    #[test]
    fn an_id_that_is_there_and_no_choice_at_all_have_no_other_one() {
        for by_name in [true, false] {
            for saved in [SECOND, "", "  "] {
                assert_eq!(find(saved, &[at(MAIN), at(SECOND)], by_name), None);
            }
        }
    }

    const MAC: &str = "Monitor #41042";

    /// A 4K monitor at 2x, 1920 points wide, whose left edge is at `left` points. macOS names a
    /// display after its model, so the missing one's twin carries the same name.
    fn twin(left: i32) -> DisplayInfoPayload {
        DisplayInfoPayload {
            label: MAC.into(),
            x: left * 2,
            width: 3840,
            height: 2160,
            scale_factor: 2.0,
            ..at(&format!("{MAC}:{left}:0"))
        }
    }

    #[test]
    fn on_macos_an_unplugged_display_does_not_become_its_twin() {
        // Right of a 1512 point screen, then right and left of a 1920 point one, where the twin that
        // is there stands at the physical position the missing one has in points.
        for (here, gone) in [(1512, 3432), (1920, 3840), (-1920, -3840)] {
            let displays = [at(MAIN), twin(here)];
            assert_eq!(find(&twin(gone).id, &displays, false), None, "{here}");
        }
    }

    #[test]
    fn on_macos_the_physical_position_1_5_4_saved_finds_it_beside_its_twin_too() {
        let displays = [at(MAIN), twin(1512), twin(3432)];
        let now = find(&format!("{MAC}:3024:0"), &displays, false);
        assert_eq!(now, Some(twin(1512).id));
    }
}
