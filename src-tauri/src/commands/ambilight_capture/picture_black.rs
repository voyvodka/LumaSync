//! Whether a captured picture reads as black while something plays: what the system hands a capture in
//! place of protected video. Told from pixels alone a black wallpaper would read the same, so a program
//! has to be keeping the display awake too. docs/architecture/capture-source.md, "A black picture".

use std::time::{Duration, Instant};

use super::CapturedFrame;

/// Longer than any fade or black scene but the rarest.
const BLACK_FOR: Duration = Duration::from_secs(20);

/// No channel above this. Real pictures carry noise.
const BLACK_LEVEL: u8 = 2;

/// Of the middle of the picture no sample may show anything; the strips above and below may hold a
/// subtitle or a player's buttons. A visible taskbar is more than that, so only a full screen counts.
const MIDDLE: (f32, f32) = (0.15, 0.70);
const EDGES_BLACK: f32 = 0.92;

const COLUMNS: u32 = 80;
const ROWS: u32 = 45;

/// Stops at the first bright sample of the middle, which an ordinary picture has among the first.
fn reads_black(frame: &CapturedFrame) -> bool {
    if frame.width == 0 || frame.height == 0 {
        return false;
    }
    let at = |row: u32, column: u32| {
        let y = (row * 2 + 1) * frame.height / (ROWS * 2);
        let x = (column * 2 + 1) * frame.width / (COLUMNS * 2);
        frame
            .pixels_rgb
            .get((y * frame.width + x) as usize)
            .is_some_and(|pixel| pixel.iter().all(|&channel| channel <= BLACK_LEVEL))
    };
    let middle = |row: &u32| {
        let height = (*row as f32 + 0.5) / ROWS as f32;
        (MIDDLE.0..MIDDLE.1).contains(&height)
    };
    let mut rows = (0..ROWS).filter(middle);
    if !rows.all(|row| (0..COLUMNS).all(|column| at(row, column))) {
        return false;
    }
    let edges: Vec<u32> = (0..ROWS).filter(|row| !middle(row)).collect();
    let black: usize = edges
        .iter()
        .map(|&row| (0..COLUMNS).filter(|&column| at(row, column)).count())
        .sum();
    black as f32 >= EDGES_BLACK * (edges.len() as u32 * COLUMNS) as f32
}

/// Some program asks the system to keep the display on, as whatever plays a video does.
fn display_is_kept_on() -> bool {
    platform::display_is_kept_on()
}

/// Counts how long the picture has been black. It counts seconds and not frames: a protected video may
/// send none at all.
pub(crate) struct PictureBlack {
    /// The newest frame of the screen reads black; `None` before one came and after a held one.
    newest: Option<bool>,
    since: Option<Instant>,
    kept_on: fn() -> bool,
}

impl Default for PictureBlack {
    fn default() -> Self {
        Self::asking(display_is_kept_on)
    }
}

impl PictureBlack {
    fn asking(kept_on: fn() -> bool) -> Self {
        Self {
            newest: None,
            since: None,
            kept_on,
        }
    }

    /// A held frame is our own black, never the screen's.
    pub(crate) fn saw(&mut self, frame: &CapturedFrame) {
        self.newest = (!frame.held).then(|| reads_black(frame));
        // Here and not at the next look, which a flash between two looks would get past.
        if self.newest != Some(true) {
            self.since = None;
        }
    }

    /// Once a second. `captures`: the picture is the screen's own, as it is now.
    pub(crate) fn look(&mut self, captures: bool, now: Instant) -> bool {
        // The system is asked only about a picture that is black.
        if !captures || self.newest != Some(true) || !(self.kept_on)() {
            self.since = None;
            return false;
        }
        let since = *self.since.get_or_insert(now);
        now.saturating_duration_since(since) >= BLACK_FOR
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use windows_sys::Win32::System::Power::{
        CallNtPowerInformation, SystemExecutionState, ES_DISPLAY_REQUIRED,
    };

    pub(super) fn display_is_kept_on() -> bool {
        let mut state: u32 = 0;
        // SAFETY: the call takes nothing and fills the four bytes it is given.
        let status = unsafe {
            CallNtPowerInformation(
                SystemExecutionState,
                std::ptr::null(),
                0,
                (&raw mut state).cast(),
                size_of::<u32>() as u32,
            )
        };
        status == 0 && state & ES_DISPLAY_REQUIRED != 0
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use objc2_foundation::NSString;

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOPMCopyAssertionsStatus(status: *mut *const std::ffi::c_void) -> i32;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFDictionaryGetValue(
            dictionary: *const std::ffi::c_void,
            key: *const std::ffi::c_void,
        ) -> *const std::ffi::c_void;
        fn CFNumberGetValue(
            number: *const std::ffi::c_void,
            kind: isize,
            value: *mut std::ffi::c_void,
        ) -> u8;
        fn CFRelease(object: *const std::ffi::c_void);
    }

    const CF_NUMBER_INT_TYPE: isize = 9;

    fn is_held(status: *const std::ffi::c_void, assertion: &str) -> bool {
        // A CFString by another name: the two are toll-free bridged.
        let key = NSString::from_str(assertion);
        let key: *const NSString = &*key;
        let mut level: i32 = 0;
        // SAFETY: `status` is the dictionary of CFString to CFNumber the caller holds, and `level` is
        // an int for as long as the call lasts.
        unsafe {
            let number = CFDictionaryGetValue(status, key.cast());
            !number.is_null()
                && CFNumberGetValue(number, CF_NUMBER_INT_TYPE, (&raw mut level).cast()) != 0
                && level != 0
        }
    }

    pub(super) fn display_is_kept_on() -> bool {
        let mut status = std::ptr::null();
        // SAFETY: fills the pointer with a dictionary that is ours to release.
        if unsafe { IOPMCopyAssertionsStatus(&mut status) } != 0 || status.is_null() {
            return false;
        }
        let held = is_held(status, "PreventUserIdleDisplaySleep")
            || is_held(status, "NoDisplaySleepAssertion");
        // SAFETY: released once, after its last use.
        unsafe { CFRelease(status) };
        held
    }
}

/// X11 has no such list, so nothing is said there.
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
mod platform {
    pub(super) fn display_is_kept_on() -> bool {
        false
    }
}
