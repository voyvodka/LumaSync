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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::displays::DisplayInfoPayload;

    fn at(old_id: &str) -> ConnectedDisplay {
        ConnectedDisplay {
            info: DisplayInfoPayload {
                id: format!("key of {old_id}"),
                // What a person reads, which is no part of the id.
                label: "Luma 27".into(),
                built_in: false,
                width: 1920,
                height: 1080,
                x: 0,
                y: 0,
                scale_factor: 1.0,
                is_primary: false,
            },
            old_id: old_id.into(),
            identities: Vec::new(),
            native: None,
        }
    }

    /// The id the found display has now.
    fn now(saved: &str, displays: &[ConnectedDisplay], by_name: bool) -> Option<String> {
        find(saved, displays, by_name, |_| true).map(|at| displays[at].old_id.clone())
    }

    const MAIN: &str = r"\\.\DISPLAY1:0:0";
    const SECOND: &str = r"\\.\DISPLAY2:1707:0";
    /// `SECOND` as 1.5.4 saved it.
    const SECOND_BEFORE: &str = r"\\.\DISPLAY2:2560:0";

    #[test]
    fn by_name_it_is_the_one_display_with_the_saved_name() {
        let now = now(SECOND_BEFORE, &[at(MAIN), at(SECOND)], true);
        assert_eq!(now.as_deref(), Some(SECOND));
    }

    #[test]
    fn it_is_none_when_two_displays_share_the_name_or_none_has_it() {
        let namesake = at(r"\\.\DISPLAY2:3414:0");
        let shared = [at(MAIN), at(SECOND), namesake];
        assert_eq!(now(SECOND_BEFORE, &shared, true), None);
        let gone = r"\\.\DISPLAY3:0:0";
        assert_eq!(now(gone, &[at(MAIN), at(SECOND)], true), None);
    }

    #[test]
    fn an_id_that_is_there_is_its_own_and_no_choice_at_all_names_none() {
        let displays = [at(MAIN), at(SECOND), at(r"\\.\DISPLAY2:3414:0")];
        for by_name in [true, false] {
            assert_eq!(now(SECOND, &displays, by_name).as_deref(), Some(SECOND));
            for blank in ["", "  "] {
                assert_eq!(now(blank, &displays, by_name), None);
            }
        }
    }

    #[test]
    fn a_display_that_does_not_count_is_passed_over() {
        let displays = [at(SECOND), at(MAIN)];
        for saved in [SECOND, SECOND_BEFORE] {
            let found = find(saved, &displays, true, |display| display.old_id != SECOND);
            assert_eq!(found, None);
        }
    }

    const MAC: &str = "Monitor #41042";

    /// A 4K monitor at 2x, 1920 points wide, whose left edge is at `left` points. macOS names a
    /// display after its model, so the missing one's twin carries the same name.
    fn twin(left: i32) -> ConnectedDisplay {
        let display = at(&format!("{MAC}:{left}:0"));
        ConnectedDisplay {
            info: DisplayInfoPayload {
                x: left * 2,
                width: 3840,
                height: 2160,
                scale_factor: 2.0,
                ..display.info
            },
            ..display
        }
    }

    #[test]
    fn on_macos_an_unplugged_display_does_not_become_its_twin() {
        // Right of a 1512 point screen, then right and left of a 1920 point one, where the twin that
        // is there stands at the physical position the missing one has in points.
        for (here, gone) in [(1512, 3432), (1920, 3840), (-1920, -3840)] {
            let displays = [at(MAIN), twin(here)];
            assert_eq!(now(&twin(gone).old_id, &displays, false), None, "{here}");
        }
    }

    #[test]
    fn on_macos_the_physical_position_1_5_4_saved_finds_it_beside_its_twin_too() {
        let displays = [at(MAIN), twin(1512), twin(3432)];
        let now = now(&format!("{MAC}:3024:0"), &displays, false);
        assert_eq!(now, Some(twin(1512).old_id));
    }
}
