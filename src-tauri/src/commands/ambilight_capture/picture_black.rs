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

#[cfg(test)]
mod tests {
    use super::*;

    const WIDTH: u32 = 640;
    const HEIGHT: u32 = 360;

    /// Black, with `level` in the pixels `paints` picks.
    fn picture(level: u8, paints: impl Fn(f32, f32) -> bool) -> CapturedFrame {
        let mut pixels = Vec::with_capacity((WIDTH * HEIGHT) as usize);
        for y in 0..HEIGHT {
            for x in 0..WIDTH {
                let (x, y) = (x as f32 / WIDTH as f32, y as f32 / HEIGHT as f32);
                pixels.push([if paints(x, y) { level } else { 0 }; 3]);
            }
        }
        CapturedFrame::new(WIDTH, HEIGHT, pixels)
    }

    #[test]
    fn only_a_picture_that_is_black_from_edge_to_edge_reads_black() {
        let rows: [(&str, CapturedFrame, bool); 9] = [
            ("nothing at all", picture(0, |_, _| false), true),
            ("the noise of an encoder", picture(2, |_, _| true), true),
            (
                "a subtitle",
                picture(255, |x, y| {
                    (0.3..0.6).contains(&x) && (0.86..0.91).contains(&y)
                }),
                true,
            ),
            (
                "a player's buttons",
                picture(255, |x, y| x < 0.12 && y > 0.94),
                true,
            ),
            ("a taskbar", picture(40, |_, y| y > 0.955), false),
            ("a dark film", picture(3, |_, _| true), false),
            (
                "a light in the dark",
                picture(200, |x, y| {
                    (0.5..0.52).contains(&x) && (0.4..0.43).contains(&y)
                }),
                false,
            ),
            (
                "end credits",
                picture(180, |x, y| {
                    (0.4..0.6).contains(&x) && (0.3..0.33).contains(&y)
                }),
                false,
            ),
            ("a video in a window", picture(90, |x, _| x > 0.8), false),
        ];
        for (what, frame, black) in rows {
            assert_eq!(reads_black(&frame), black, "{what}");
        }
        assert!(reads_black(&CapturedFrame::new(2, 2, vec![[0; 3]; 4])));
        assert!(!reads_black(&CapturedFrame::new(0, 0, Vec::new())));
    }

    fn black() -> CapturedFrame {
        picture(0, |_, _| false)
    }

    /// When it is said, in seconds, over a minute of looks. `at` acts before the look of its second.
    fn said(kept_on: fn() -> bool, mut at: impl FnMut(u64, &mut PictureBlack) -> bool) -> Vec<u64> {
        let start = Instant::now();
        let mut watch = PictureBlack::asking(kept_on);
        (0..60)
            .filter(|&second| {
                let captures = at(second, &mut watch);
                watch.look(captures, start + Duration::from_secs(second))
            })
            .collect()
    }

    #[test]
    fn it_is_said_after_twenty_seconds_and_for_as_long_as_it_lasts() {
        // One frame, then none: a protected video may send no more.
        let once = said(
            || true,
            |second, watch| {
                if second == 0 {
                    watch.saw(&black());
                }
                true
            },
        );
        assert_eq!(once, (20..60).collect::<Vec<_>>());

        let bright_for_a_moment = said(
            || true,
            |second, watch| {
                watch.saw(&if second == 15 {
                    picture(80, |_, _| true)
                } else {
                    black()
                });
                true
            },
        );
        assert_eq!(bright_for_a_moment, (36..60).collect::<Vec<_>>());
    }

    #[test]
    fn a_black_screen_nothing_keeps_on_is_no_film() {
        let wallpaper = said(
            || false,
            |_, watch| {
                watch.saw(&black());
                true
            },
        );
        assert!(wallpaper.is_empty(), "{wallpaper:?}");
    }

    /// A lost capture, a display that is not there, an effect, a test: the black is ours.
    #[test]
    fn a_black_of_our_own_is_never_said() {
        let not_captured = said(
            || true,
            |_, watch| {
                watch.saw(&black());
                false
            },
        );
        assert!(not_captured.is_empty(), "{not_captured:?}");

        let held = said(
            || true,
            |_, watch| {
                let mut frame = black();
                frame.held = true;
                watch.saw(&frame);
                true
            },
        );
        assert!(held.is_empty(), "{held:?}");

        // The capture is back with the old scene still black: the time starts over.
        let back = said(
            || true,
            |second, watch| {
                watch.saw(&black());
                second != 30
            },
        );
        assert_eq!(back, (20..30).chain(51..60).collect::<Vec<_>>());
    }

    /// The system answers, whatever plays on the machine that runs this.
    #[test]
    fn the_system_can_be_asked() {
        let _ = display_is_kept_on();
    }
}
