//! The whole way, from a pixel that changes on the screen to the packet that shows it: a small square
//! in the corner of the main display turns black and white, the system's own capture sees it, and the
//! outputs of `sends` note when it arrives. Windows only: the others either cannot be captured
//! without somebody's consent or show nothing on a machine without a screen.
//!
//! `LUMASYNC_BENCH_LIVE=1 cargo test --release --lib -- --ignored --nocapture live_pixel_to_packet`

use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{HWND, RECT};
use windows_sys::Win32::Graphics::Gdi::{
    FillRect, GdiFlush, GetDC, GetStockObject, ReleaseDC, BLACK_BRUSH, WHITE_BRUSH,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetSystemMetrics,
    PeekMessageW, RegisterClassW, ShowWindow, MSG, PM_REMOVE, SM_CXSCREEN, SM_CYSCREEN,
    SW_SHOWNOACTIVATE, WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};

use super::report::Report;
use super::sends::{report_run, run, Output, Turn};
use crate::commands::ambilight_capture::{
    open_live_source, platform_capture, CapturePlan, CaptureTarget, TargetCell,
};
use crate::commands::lighting_mode::test_support::{worker_test_guard, Watchdog};

const ROUND: Duration = Duration::from_secs(5);

/// Armed by a variable of its own, for it shows a flashing square on the screen of whoever sits
/// there.
#[test]
#[ignore = "flashes a square on the screen and captures it"]
fn live_pixel_to_packet() {
    if !std::env::var("LUMASYNC_BENCH_LIVE").is_ok_and(|armed| armed == "1") {
        println!("not run: LUMASYNC_BENCH_LIVE is not 1");
        return;
    }
    let rounds = super::rounds();
    let _watchdog = Watchdog::arm("bench live", ROUND * 8 * (rounds as u32 + 1));
    let _guard = worker_test_guard();
    let mut report = Report::new("live");
    for _ in 0..rounds {
        for output in [Output::Wled, Output::Usb(164)] {
            // Up before the capture, whose first frame starts the worker.
            let square = Square::show();
            square.fill(false);
            let plan = CapturePlan {
                target: TargetCell::new(CaptureTarget::Saved(None)),
                interval: output.capture_interval(),
            };
            let source = match open_live_source(&platform_capture(), &plan) {
                Ok(source) => source,
                Err(error) => {
                    println!("not measured, no capture: {}", error.as_reason());
                    return;
                }
            };
            let ran = run(output, source, |_| flash(&square));
            report_run(&mut report, "changed pixel", output, &ran);
        }
    }
    report.finish();
}

/// Turns the square every 300 to 450 ms, never at the same point of the screen's beat.
fn flash(square: &Square) -> Vec<Turn> {
    let until = Instant::now() + ROUND;
    let mut turns = Vec::new();
    let mut lit = false;
    for index in 0.. {
        let next = Instant::now() + Duration::from_millis(300 + index * 47 % 150);
        while Instant::now() < next {
            square.answer_messages();
            std::thread::sleep(Duration::from_millis(5));
        }
        if next >= until {
            break;
        }
        lit = !lit;
        square.fill(lit);
        turns.push(Turn {
            at: Instant::now(),
            lit,
        });
    }
    turns
}

/// A borderless window over the corner the strip's first LED looks at. It stays on the thread that
/// made it.
struct Square {
    window: HWND,
    area: RECT,
}

impl Square {
    fn show() -> Self {
        let class: Vec<u16> = "LumaSyncBenchSquare\0".encode_utf16().collect();
        // SAFETY: the class name outlives both calls, and the class needs nothing but the system's
        // own window procedure. A second registration fails and changes nothing.
        let (window, area) = unsafe {
            let module = GetModuleHandleW(std::ptr::null());
            RegisterClassW(&WNDCLASSW {
                lpfnWndProc: Some(DefWindowProcW),
                hInstance: module,
                lpszClassName: class.as_ptr(),
                ..std::mem::zeroed()
            });
            let area = RECT {
                left: 0,
                top: 0,
                right: GetSystemMetrics(SM_CXSCREEN) / 8,
                bottom: GetSystemMetrics(SM_CYSCREEN) / 6,
            };
            let window = CreateWindowExW(
                WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                class.as_ptr(),
                class.as_ptr(),
                WS_POPUP,
                0,
                0,
                area.right,
                area.bottom,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                module,
                std::ptr::null(),
            );
            (window, area)
        };
        assert!(!window.is_null(), "no window for the square");
        // SAFETY: the window is this thread's own.
        unsafe { ShowWindow(window, SW_SHOWNOACTIVATE) };
        let square = Self { window, area };
        square.answer_messages();
        square
    }

    fn fill(&self, lit: bool) {
        let brush = if lit { WHITE_BRUSH } else { BLACK_BRUSH };
        // SAFETY: the window lives as long as `self`, its context is given back, and a stock brush
        // needs no freeing.
        unsafe {
            let context = GetDC(self.window);
            FillRect(context, &self.area, GetStockObject(brush));
            ReleaseDC(self.window, context);
            // Drawing is batched per thread.
            GdiFlush();
        }
    }

    fn answer_messages(&self) {
        // SAFETY: the message is written before it is read.
        unsafe {
            let mut message: MSG = std::mem::zeroed();
            while PeekMessageW(&mut message, self.window, 0, 0, PM_REMOVE) != 0 {
                DispatchMessageW(&message);
            }
        }
    }
}

impl Drop for Square {
    fn drop(&mut self) {
        // SAFETY: the window is this thread's own and is not used again.
        unsafe { DestroyWindow(self.window) };
    }
}
