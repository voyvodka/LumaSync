//! Which display a capture opens: what it is told to, and the match by the saved id where the display
//! list has no handle for it.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

#[cfg(any(target_os = "windows", target_os = "linux"))]
use super::AmbilightCaptureError;

/// A connected display by the handle its system captures it with. The handle is good while the
/// display stays connected, and is never saved.
// Each system builds one of the three.
#[allow(dead_code)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NativeDisplay {
    /// Windows: `HMONITOR`.
    Monitor(isize),
    /// macOS: `CGDirectDisplayID`. With its size, since a stream is made for one.
    Display { id: u32, width: u32, height: u32 },
    /// X11: the RandR output's name.
    Output(String),
}

/// What a capture is told to open.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CaptureTarget {
    /// The platform finds the display itself, by its saved id, and takes the main one when none
    /// matches: where the display list and the capture cannot be brought together.
    Saved(Option<String>),
    /// Nothing is chosen: whatever is the main display.
    FollowMain(NativeDisplay),
    Chosen {
        key: String,
        native: NativeDisplay,
    },
    /// Which display was chosen cannot be told, and the main one stands in for it.
    StandIn {
        missing: String,
        native: NativeDisplay,
    },
    /// The chosen display is missing, or there is none at all. Nothing is opened. Never reaches a
    /// platform.
    Waiting,
}

/// The target of a running capture, which a change of display writes and the capture compares with
/// what it opened. So a change that comes while an open is in flight is still found after it.
#[derive(Debug)]
pub struct TargetCell {
    revision: AtomicU64,
    /// With its own copy of the revision, so the two are read as one.
    slot: Mutex<(u64, CaptureTarget)>,
}

impl TargetCell {
    pub fn new(target: CaptureTarget) -> Arc<Self> {
        Arc::new(Self {
            revision: AtomicU64::new(0),
            slot: Mutex::new((0, target)),
        })
    }

    pub fn read(&self) -> (u64, CaptureTarget) {
        self.slot
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .clone()
    }

    /// `false`, with the revision as it was, when `target` is the one that is there: nothing is
    /// opened again for it.
    pub fn set(&self, target: CaptureTarget) -> bool {
        let mut slot = self.slot.lock().unwrap_or_else(|err| err.into_inner());
        if slot.1 == target {
            return false;
        }
        slot.0 += 1;
        slot.1 = target;
        self.revision.store(slot.0, Ordering::Release);
        true
    }

    /// Without the lock, for a look every second.
    pub fn revision(&self) -> u64 {
        self.revision.load(Ordering::Acquire)
    }
}

/// Stable handle for a capture target enumerated by the platform adapter.
///
/// `id` must match the `DisplayInfoPayload.id` string produced by the
/// `get_displays` Tauri command so the frontend selection round-trips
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
#[cfg(any(target_os = "windows", target_os = "linux"))]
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
