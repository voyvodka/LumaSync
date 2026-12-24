//! Which display a capture opens for the id the user chose.

#[cfg(any(target_os = "windows", target_os = "linux", test))]
use super::AmbilightCaptureError;

/// Stable handle for a capture target enumerated by the platform adapter.
///
/// `id` must match the `DisplayInfoPayload.id` string produced by the
/// `list_displays` Tauri command so the frontend selection round-trips
/// losslessly. `is_primary` is the fallback beacon used by
/// [`select_display_index`] when the requested id is missing (display
/// unplugged / replugged with a different native handle, first launch
/// before the user has picked one, etc).
#[cfg_attr(
    not(any(target_os = "macos", target_os = "windows", target_os = "linux")),
    allow(dead_code)
)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DisplayCandidate {
    pub id: String,
    pub is_primary: bool,
}

/// Pick a display from `candidates` by matching the optional hint against
/// the stable `DisplayCandidate.id`. Falls back to the first primary
/// candidate, then the first candidate overall. Returns `None` only when
/// the list is empty (platform returned zero displays).
///
/// The primary-fallback rule is required for volatile native handles
/// (macOS `SCDisplay` ordering can change on replug, Windows `HMONITOR`
/// is recycled) — the worker must not fail hard when a persisted id no
/// longer resolves.
#[cfg_attr(
    not(any(target_os = "macos", target_os = "windows", target_os = "linux")),
    allow(dead_code)
)]
pub fn select_display_index(
    id_hint: Option<&str>,
    candidates: &[DisplayCandidate],
) -> Option<usize> {
    if candidates.is_empty() {
        return None;
    }

    if let Some(hint) = id_hint.and_then(|value| {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    }) {
        if let Some(index) = candidates.iter().position(|candidate| candidate.id == hint) {
            return Some(index);
        }
    }

    if let Some(index) = candidates.iter().position(|candidate| candidate.is_primary) {
        return Some(index);
    }

    Some(0)
}

/// The monitor a `"<name>:<x>:<y>"` display id names, where the capture API
/// reports the same name but no position. The `:x:y` tail is dropped, so a
/// moved or resized display still matches; one that is gone falls back as
/// [`select_display_index`] says.
#[cfg(any(target_os = "windows", target_os = "linux", test))]
pub(super) fn select_named_monitor<M>(
    monitors: Vec<M>,
    display_id: Option<&str>,
    describe: impl Fn(&M) -> DisplayCandidate,
) -> Result<M, AmbilightCaptureError> {
    let candidates: Vec<DisplayCandidate> = monitors.iter().map(describe).collect();
    let name = display_id.map(|raw| {
        let id = raw.trim();
        id.rsplitn(3, ':').nth(2).unwrap_or(id)
    });
    select_display_index(name, &candidates)
        .and_then(|index| monitors.into_iter().nth(index))
        .ok_or(AmbilightCaptureError::InvalidFrame(
            "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND",
        ))
}

#[cfg(test)]
mod tests {
    use super::{select_display_index, select_named_monitor, DisplayCandidate};

    // ------------------------------------------------------------------
    // select_display_index — display selection helper
    // ------------------------------------------------------------------

    fn sample_candidates() -> Vec<DisplayCandidate> {
        vec![
            DisplayCandidate {
                id: "secondary:1920:0".to_string(),
                is_primary: false,
            },
            DisplayCandidate {
                id: "primary:0:0".to_string(),
                is_primary: true,
            },
            DisplayCandidate {
                id: "third:-1920:0".to_string(),
                is_primary: false,
            },
        ]
    }

    #[test]
    fn select_display_index_returns_none_when_no_candidates() {
        assert_eq!(select_display_index(Some("anything"), &[]), None);
        assert_eq!(select_display_index(None, &[]), None);
    }

    #[test]
    fn select_display_index_falls_back_to_primary_when_hint_absent() {
        let candidates = sample_candidates();
        let index = select_display_index(None, &candidates).expect("candidate expected");
        assert_eq!(candidates[index].id, "primary:0:0");
        assert!(candidates[index].is_primary);
    }

    #[test]
    fn select_display_index_falls_back_to_primary_when_hint_unknown() {
        // Simulates the unplugged / replugged monitor case: the persisted
        // id no longer resolves to any enumerated candidate.
        let candidates = sample_candidates();
        let index = select_display_index(Some("removed-monitor:9999:9999"), &candidates)
            .expect("candidate expected");
        assert!(candidates[index].is_primary);
        assert_eq!(candidates[index].id, "primary:0:0");
    }

    #[test]
    fn select_display_index_matches_exact_id_when_hint_present() {
        let candidates = sample_candidates();
        let index = select_display_index(Some("secondary:1920:0"), &candidates)
            .expect("candidate expected");
        assert_eq!(candidates[index].id, "secondary:1920:0");
        assert!(!candidates[index].is_primary);
    }

    #[test]
    fn select_display_index_ignores_blank_or_whitespace_hint() {
        let candidates = sample_candidates();
        let index = select_display_index(Some("   "), &candidates).expect("candidate expected");
        assert!(candidates[index].is_primary);
    }

    #[test]
    fn select_display_index_falls_back_to_first_when_no_primary_flagged() {
        let candidates = vec![
            DisplayCandidate {
                id: "a".to_string(),
                is_primary: false,
            },
            DisplayCandidate {
                id: "b".to_string(),
                is_primary: false,
            },
        ];
        let index = select_display_index(Some("missing"), &candidates).expect("candidate expected");
        assert_eq!(candidates[index].id, "a");
    }

    #[test]
    fn a_named_monitor_is_found_wherever_the_display_moved_to() {
        let pick = |id: Option<&str>| {
            select_named_monitor(vec!["eDP-1", r"\\.\DISPLAY2"], id, |name| {
                DisplayCandidate {
                    id: name.to_string(),
                    is_primary: *name == "eDP-1",
                }
            })
        };
        assert_eq!(pick(Some(r"\\.\DISPLAY2:-1920:0")), Ok(r"\\.\DISPLAY2"));
        assert_eq!(pick(Some(r" \\.\DISPLAY2 ")), Ok(r"\\.\DISPLAY2"));
        for unmatched in [None, Some("  "), Some("HDMI-1:0:0")] {
            assert_eq!(pick(unmatched), Ok("eDP-1"), "{unmatched:?}");
        }
        assert_eq!(
            select_named_monitor(Vec::<&str>::new(), None, |_| unreachable!()),
            Err(super::AmbilightCaptureError::InvalidFrame(
                "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND"
            ))
        );
    }
}
