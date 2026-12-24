//! A page in the tray, in the system's own WebView2: that it comes back drawn every time, how long
//! that takes, and what its processes keep meanwhile. The window stands beside every screen and takes
//! no focus, so it may run while somebody works. Windows only, where the page has to be told.
//!
//! `cargo test --release --lib -- --ignored --nocapture tray_page`
//!
//! `LUMASYNC_BENCH_PAGE=http://localhost:1420` measures the app's own page, from `bun run dev:mock`.

use std::sync::mpsc;
use std::time::{Duration, Instant};

use tauri::test::{mock_context, noop_assets};
use tauri::{WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment8, ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
};
use windows::core::{Interface, BOOL};
use windows_sys::Win32::Foundation::{CloseHandle, HWND};
use windows_sys::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetPixel, ReleaseDC,
    SelectObject,
};
use windows_sys::Win32::Storage::Xps::PrintWindow;
use windows_sys::Win32::System::ProcessStatus::{
    GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
};
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, PW_RENDERFULLCONTENT, SM_CXVIRTUALSCREEN, SM_XVIRTUALSCREEN,
};

use super::report::{Report, Unit};
use crate::commands::lighting_mode::test_support::Watchdog;
use crate::commands::window_visibility::{hide_page, rest_unless_shown, show_page, PageRest};

const CYCLES: usize = 50;
const RELOADS: usize = 5;
/// Long enough for half of the cycles to end before it, and short enough for the others to wait.
const REST_AFTER: Duration = Duration::from_millis(500);
const LATE: Duration = Duration::from_secs(20);
/// For a page that has just loaded, been hidden or been asked for memory to come to rest.
const SETTLE: Duration = Duration::from_secs(20);
const SIZE: (f64, f64) = (900.0, 640.0);
/// Far from each other in every channel, so a display in HDR cannot make one read as another.
const COLOURS: [&str; 3] = ["rgb(255,0,0)", "rgb(0,255,0)", "rgb(0,0,255)"];

#[test]
#[ignore = "opens a window beside the screens, for a release build on a quiet machine"]
fn tray_page() {
    let _watchdog = Watchdog::arm("bench tray", Duration::from_secs(600));
    // In the build folder: the page's processes hold their files for as long as this one lives.
    let profile = std::env::current_exe()
        .expect("the test program")
        .with_file_name("bench-page");
    let page = std::env::var("LUMASYNC_BENCH_PAGE");
    let url = match &page {
        Ok(url) => WebviewUrl::External(url.parse().expect("LUMASYNC_BENCH_PAGE is no address")),
        Err(_) => WebviewUrl::CustomProtocol("bench://localhost/".parse().unwrap()),
    };

    let app = tauri::Builder::<tauri::Wry>::default()
        .any_thread()
        .manage(PageRest::after(REST_AFTER))
        .register_uri_scheme_protocol("bench", |_, _| {
            tauri::http::Response::builder()
                .header("Content-Type", "text/html")
                .body(b"<!doctype html><body>".to_vec())
                .unwrap()
        })
        .build(mock_context(noop_assets()))
        .expect("no app");
    // SAFETY: neither call takes a pointer.
    let beside =
        unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) + GetSystemMetrics(SM_CXVIRTUALSCREEN) };
    let window = WebviewWindowBuilder::new(&app, "page", url)
        .data_directory(profile)
        // A window nobody can see draws nothing, and this one stands where nobody can.
        .additional_browser_args("--disable-features=CalculateNativeWinOcclusion")
        .inner_size(SIZE.0, SIZE.1)
        .decorations(false)
        .skip_taskbar(true)
        .focusable(false)
        .visible(false)
        .build()
        .expect("no window");
    window
        .set_position(tauri::PhysicalPosition::new(beside + 200, 0))
        .expect("the window was not put aside");

    let end = EndOnDrop(app.handle().clone());
    let driver = std::thread::spawn(move || {
        let _end = end;
        measure(&window)
    });
    app.run_return(|_, _| {});
    match driver.join() {
        Ok(report) => report.finish(),
        Err(panic) => std::panic::resume_unwind(panic),
    }
}

/// Ends the event loop, also when a step failed: nothing else does.
struct EndOnDrop(tauri::AppHandle);

impl Drop for EndOnDrop {
    fn drop(&mut self) {
        self.0.exit(0);
    }
}

fn measure(window: &WebviewWindow) -> Report {
    let mut report = Report::new("tray");
    show_page(window).expect("shown");
    until("the page", || {
        ask(
            window,
            "location.href !== 'about:blank' && document.readyState === 'complete'",
        ) == "true"
    });
    std::thread::sleep(SETTLE);
    paint(window, 0);
    until("the first picture", || shows(window, 0));
    let shown = memory(window);
    for (index, name) in ["private", "working set"].into_iter().enumerate() {
        report.add(
            &format!("page on screen, {name}"),
            Unit::Megabytes,
            [shown[index]],
        );
    }

    hide_page(window).expect("hidden");
    until("the request for memory", || rests(window));
    assert_eq!(ask(window, "document.visibilityState"), "\"hidden\"");
    std::thread::sleep(SETTLE);
    let resting = memory(window);
    for (index, name) in ["private", "working set"].into_iter().enumerate() {
        report.add(
            &format!("page in the tray, {name}"),
            Unit::Megabytes,
            [resting[index]],
        );
    }

    for cycle in 1..=CYCLES {
        let rested = cycle % 2 == 0;
        if cycle > 1 {
            hide_page(window).expect("hidden");
        }
        // Drawn into the hidden page, so what the window opens on cannot be what it closed on.
        paint(window, cycle);
        if rested {
            until("the request for memory", || rests(window));
        }
        let pressed = Instant::now();
        show_page(window).expect("shown");
        until(&format!("the picture of show {cycle}"), || {
            shows(window, cycle)
        });
        let took = pressed.elapsed().as_secs_f64() * 1e3;
        assert!(!rests(window), "a page on screen was left resting");
        assert_eq!(ask(window, "document.visibilityState"), "\"visible\"");
        let name = if rested {
            "opened after a rest"
        } else {
            "opened at once again"
        };
        report.add(name, Unit::Millis, [took]);
    }

    // What a kept preview window does: loaded afresh while it rests, then shown.
    for cycle in CYCLES + 1..=CYCLES + RELOADS {
        hide_page(window).expect("hidden");
        until("the request for memory", || rests(window));
        window.reload().expect("loaded again");
        show_page(window).expect("shown");
        until("the page to load again", || {
            ask(
                window,
                "!document.getElementById('bench-over') && document.readyState === 'complete'",
            ) == "true"
        });
        paint(window, cycle);
        until("the picture of a page loaded again", || {
            shows(window, cycle)
        });
    }

    // A launch into the tray whose page shows the window itself, as it does when it cannot read how
    // it was launched. No event says that a wait ended in nothing, so it is given ten of its length.
    window.hide().expect("hidden");
    rest_unless_shown(window);
    window.show().expect("shown");
    std::thread::sleep(REST_AFTER * 10);
    assert!(!rests(window), "a page on screen was asked for its memory");
    report
}

fn until(what: &str, mut seen: impl FnMut() -> bool) {
    let late = Instant::now() + LATE;
    while !seen() {
        assert!(Instant::now() < late, "waited {LATE:?} for {what}");
        std::thread::sleep(Duration::from_millis(1));
    }
}

/// Over whatever the page shows, and run by the page itself.
fn paint(window: &WebviewWindow, cycle: usize) {
    let colour = COLOURS[cycle % COLOURS.len()];
    ask(
        window,
        &format!(
            "(() => {{ let over = document.getElementById('bench-over');
               if (!over) {{ over = document.createElement('div'); over.id = 'bench-over';
                 over.style.cssText = 'position:fixed;inset:0;z-index:2147483647';
                 document.documentElement.append(over); }}
               over.style.background = '{colour}'; return true; }})()"
        ),
    );
}

fn ask(window: &WebviewWindow, script: &str) -> String {
    let (answer, answered) = mpsc::channel();
    window
        .eval_with_callback(script, move |value| {
            let _ = answer.send(value);
        })
        .expect("the page was not reached");
    answered
        .recv_timeout(LATE)
        .expect("the page did not answer")
}

/// Whether the middle of the window, as the system composes it, has the colour of `cycle`.
fn shows(window: &WebviewWindow, cycle: usize) -> bool {
    let window: HWND = window.hwnd().expect("a window").0;
    let (width, height) = (SIZE.0 as i32 / 2 + 1, SIZE.1 as i32 / 2 + 1);
    // SAFETY: the window outlives the call, and each object made here is let go of before its owner.
    let pixel = unsafe {
        let screen = GetDC(std::ptr::null_mut());
        let memory = CreateCompatibleDC(screen);
        let picture = CreateCompatibleBitmap(screen, width, height);
        let before = SelectObject(memory, picture);
        PrintWindow(window, memory, PW_RENDERFULLCONTENT);
        let pixel = GetPixel(memory, width - 1, height - 1);
        SelectObject(memory, before);
        DeleteObject(picture);
        DeleteDC(memory);
        ReleaseDC(std::ptr::null_mut(), screen);
        pixel
    };
    let channel = |index: usize| (pixel >> (8 * index)) & 0xff;
    let lit = cycle % COLOURS.len();
    channel(lit) > 100 && (0..3).all(|index| index == lit || channel(index) < channel(lit) / 2)
}

/// Runs `read` on the main thread, where the page's objects live.
fn of_page<T: Send + 'static>(
    window: &WebviewWindow,
    read: impl FnOnce(tauri::webview::PlatformWebview) -> windows::core::Result<T> + Send + 'static,
) -> T {
    let (answer, answered) = mpsc::channel();
    window
        .with_webview(move |webview| {
            let _ = answer.send(read(webview));
        })
        .expect("the page was not reached");
    answered
        .recv_timeout(LATE)
        .expect("the main thread did not answer")
        .expect("the page refused")
}

/// Whether the page has been asked for its memory, and knows it is hidden.
fn rests(window: &WebviewWindow) -> bool {
    of_page(window, |webview| {
        let controller = webview.controller();
        let (mut visible, mut level) = (BOOL::default(), Default::default());
        // SAFETY: both pointers outlive the calls, on the controller's own thread.
        unsafe {
            controller.IsVisible(&mut visible)?;
            controller
                .CoreWebView2()?
                .cast::<ICoreWebView2_19>()?
                .MemoryUsageTargetLevel(&mut level)?;
        }
        Ok(!visible.as_bool() && level == COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW)
    })
}

/// Private memory and working set of every process behind the page, in megabytes.
fn memory(window: &WebviewWindow) -> [f64; 2] {
    let processes = of_page(window, |webview| {
        let environment: ICoreWebView2Environment8 = webview.environment().cast()?;
        // SAFETY: on the environment's own thread, and every pointer outlives its call.
        unsafe {
            let infos = environment.GetProcessInfos()?;
            let mut count = 0;
            infos.Count(&mut count)?;
            (0..count)
                .map(|index| {
                    let mut id = 0;
                    infos.GetValueAtIndex(index)?.ProcessId(&mut id)?;
                    Ok(id as u32)
                })
                .collect::<windows::core::Result<Vec<u32>>>()
        }
    });
    processes
        .into_iter()
        .map(|id| {
            // SAFETY: the structure starts with the one the call names and says its own size.
            unsafe {
                let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, id);
                let mut counters: PROCESS_MEMORY_COUNTERS_EX = std::mem::zeroed();
                counters.cb = size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
                let counted = GetProcessMemoryInfo(
                    process,
                    (&raw mut counters).cast::<PROCESS_MEMORY_COUNTERS>(),
                    counters.cb,
                );
                CloseHandle(process);
                assert!(counted != 0, "the memory of process {id} was not read");
                [counters.PrivateUsage, counters.WorkingSetSize]
            }
        })
        .fold([0.0; 2], |sum, bytes| {
            [0, 1].map(|index| sum[index] + bytes[index] as f64 / f64::from(1 << 20))
        })
}
