//! On windows this file opens itself, in a second process that is this same program: LumaSync's own
//! are left out. They take the front for some seconds, so by hand, on a desktop nobody uses then:
//! `cargo test --lib app_light::windows -- --ignored --test-threads=1 --nocapture`

use std::io::{BufRead, BufReader, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, FindWindowW, PostQuitMessage,
    RegisterClassW, SetForegroundWindow, SetWindowLongPtrW, SetWindowPos, ShowWindow, HWND_TOP,
    SWP_FRAMECHANGED, SWP_SHOWWINDOW, SW_HIDE, SW_MAXIMIZE, SW_MINIMIZE, SW_RESTORE,
    SW_SHOWNOACTIVATE, WNDCLASSW, WS_OVERLAPPEDWINDOW, WS_POPUP, WS_VISIBLE,
};

use super::*;
use crate::app_light::saved::{AppLight, AppRule, AppRules};
use crate::app_light::watch::{Lights, NotStarted, Turn};

const ID: &str = "LumaSync.Test.AppLight";

// --- The program with the windows ---

/// Runs as a process of its own: each line it reads is done to its first window, and answered.
#[test]
#[ignore = "started by the others"]
fn the_other_program() {
    if std::env::var_os("LUMASYNC_TEST_WINDOW").is_none() {
        return;
    }
    let _com = Com::begin();
    let mut windows = vec![open_window()];
    println!("ready");
    let (tell, told) = mpsc::channel();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            let _ = tell.send(line);
        }
    });
    loop {
        // SAFETY: this thread's own queue and windows.
        unsafe {
            let mut message: MSG = std::mem::zeroed();
            while PeekMessageW(&mut message, null_mut(), 0, 0, 1) != 0 {
                DispatchMessageW(&message);
            }
        }
        match told.recv_timeout(Duration::from_millis(5)) {
            Ok(line) if line == "quit" => return,
            Ok(line) => {
                act(&line, &mut windows);
                println!("done");
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        }
    }
}

fn open_window() -> HWND {
    unsafe extern "system" fn procedure(window: HWND, message: u32, w: usize, l: isize) -> isize {
        // SAFETY: the default for this window's own message.
        unsafe { DefWindowProcW(window, message, w, l) }
    }
    let class = HSTRING::from("LumaSyncAppLightTest");
    // SAFETY: a plain window of this thread, which pumps its messages.
    unsafe {
        let mut kind: WNDCLASSW = std::mem::zeroed();
        kind.lpfnWndProc = Some(procedure);
        kind.lpszClassName = class.as_ptr();
        RegisterClassW(&kind);
        CreateWindowExW(
            0,
            class.as_ptr(),
            class.as_ptr(),
            WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            40,
            40,
            320,
            200,
            null_mut(),
            null_mut(),
            null_mut(),
            std::ptr::null(),
        )
    }
}

fn act(line: &str, windows: &mut Vec<HWND>) {
    let window = windows[0];
    // SAFETY: windows of this thread.
    unsafe {
        match line {
            "hide" => {
                ShowWindow(window, SW_HIDE);
            }
            "show" => {
                ShowWindow(window, SW_SHOWNOACTIVATE);
            }
            "minimise" => {
                ShowWindow(window, SW_MINIMIZE);
            }
            "restore" => {
                ShowWindow(window, SW_RESTORE);
            }
            "maximise" => {
                ShowWindow(window, SW_MAXIMIZE);
            }
            "front" => {
                ShowWindow(window, SW_RESTORE);
                SetForegroundWindow(window);
            }
            "full screen" => {
                let mut info = MONITORINFO {
                    cbSize: size_of::<MONITORINFO>() as u32,
                    ..MONITORINFO::default()
                };
                GetMonitorInfoW(MonitorFromWindow(window, 1), &mut info);
                let display = info.rcMonitor;
                SetWindowLongPtrW(window, GWL_STYLE, (WS_POPUP | WS_VISIBLE) as isize);
                SetWindowPos(
                    window,
                    HWND_TOP,
                    display.left,
                    display.top,
                    display.right - display.left,
                    display.bottom - display.top,
                    SWP_FRAMECHANGED | SWP_SHOWWINDOW,
                );
            }
            "windowed" => {
                let style = (WS_OVERLAPPEDWINDOW | WS_VISIBLE) as isize;
                SetWindowLongPtrW(window, GWL_STYLE, style);
                SetWindowPos(window, HWND_TOP, 40, 40, 320, 200, SWP_FRAMECHANGED);
            }
            "tool window" => {
                ShowWindow(window, SW_HIDE);
                SetWindowLongPtrW(window, GWL_EXSTYLE, WS_EX_TOOLWINDOW as isize);
                ShowWindow(window, SW_SHOWNOACTIVATE);
            }
            "app id" => {
                let store: IPropertyStore =
                    SHGetPropertyStoreForWindow(windows::Win32::Foundation::HWND(window)).unwrap();
                store.SetValue(&APP_ID, &PROPVARIANT::from(ID)).unwrap();
            }
            // Does not answer Windows, as a game that loads.
            "hang" => std::thread::sleep(Duration::from_secs(9)),
            "another" => windows.push(open_window()),
            "close" => {
                DestroyWindow(windows.remove(0));
            }
            // As a program does that ends its loop with a window still open.
            "end" => PostQuitMessage(0),
            other => panic!("{other}?"),
        }
    }
}

// --- What is told of it ---

struct Program {
    process: Child,
    orders: ChildStdin,
    answers: BufReader<std::process::ChildStdout>,
}

impl Program {
    fn begin(path: &Path) -> Self {
        let mut process = Command::new(path)
            .args([
                "app_light::windows::tests::the_other_program",
                "--exact",
                "--ignored",
                "--nocapture",
            ])
            .env("LUMASYNC_TEST_WINDOW", "1")
            // Or a console opens for it, whose window comes to the front as well.
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let orders = process.stdin.take().unwrap();
        let answers = BufReader::new(process.stdout.take().unwrap());
        let mut program = Self {
            process,
            orders,
            answers,
        };
        program.until("ready");
        program
    }

    fn until(&mut self, answer: &str) {
        let mut line = String::new();
        while !line.trim_end().ends_with(answer) {
            line.clear();
            let read = self.answers.read_line(&mut line).unwrap();
            assert!(read > 0, "the other program ended before `{answer}`");
        }
    }

    fn does(&mut self, order: &str) {
        writeln!(self.orders, "{order}").unwrap();
        self.until("done");
    }

    fn windows(&self, desktop: &mut SystemDesktop) -> Vec<Seen> {
        let mut windows = desktop.open_windows();
        windows.retain(|seen| seen.window.process == self.process.id());
        windows
    }
}

impl Drop for Program {
    fn drop(&mut self) {
        let _ = writeln!(self.orders, "quit");
        let _ = self.process.wait();
    }
}

fn this_program() -> PathBuf {
    std::env::current_exe().unwrap()
}

fn key_of_path(path: &Path) -> AppKey {
    AppKey::file(path.to_str().unwrap()).unwrap()
}

#[test]
#[ignore = "opens windows on the desktop"]
fn a_program_is_open_as_long_as_it_has_a_window_that_can_be_seen() {
    let mut desktop = SystemDesktop::new();
    let mut program = Program::begin(&this_program());
    let windows = program.windows(&mut desktop);
    assert_eq!(windows.len(), 1);
    assert_eq!(windows[0].key, Some(key_of_path(&this_program())));
    assert!(!windows[0].full_screen);
    let first = windows[0].window;

    program.does("minimise");
    assert_eq!(desktop.still_open(first), Some(Stands::Aside));
    assert_eq!(program.windows(&mut desktop).len(), 1);
    program.does("restore");

    // Into the tray, and out of it again.
    program.does("hide");
    assert_eq!(desktop.still_open(first), None);
    assert!(program.windows(&mut desktop).is_empty());
    program.does("show");
    assert_eq!(desktop.still_open(first), Some(Stands::Normal));

    program.does("another");
    assert_eq!(program.windows(&mut desktop).len(), 2);
    program.does("close");
    assert_eq!(desktop.still_open(first), None);
    assert_eq!(program.windows(&mut desktop).len(), 1);

    program.does("tool window");
    assert!(
        program.windows(&mut desktop).is_empty(),
        "no window of an app"
    );
}

#[test]
#[ignore = "opens windows on the desktop"]
fn full_screen_is_the_whole_display_and_not_a_maximised_window() {
    let mut desktop = SystemDesktop::new();
    let mut program = Program::begin(&this_program());
    let window = program.windows(&mut desktop)[0].window;
    program.does("maximise");
    assert_eq!(desktop.still_open(window), Some(Stands::Normal));
    program.does("restore");
    program.does("full screen");
    assert_eq!(desktop.still_open(window), Some(Stands::FullScreen));
    program.does("minimise");
    assert_eq!(desktop.still_open(window), Some(Stands::Aside));
    program.does("restore");
    assert_eq!(desktop.still_open(window), Some(Stands::FullScreen));
    program.does("windowed");
    assert_eq!(desktop.still_open(window), Some(Stands::Normal));
}

/// Windows draws a window of its own over one that does not answer for five seconds.
#[test]
#[ignore = "opens windows on the desktop"]
fn a_program_that_does_not_answer_for_a_while_is_open() {
    let mut desktop = SystemDesktop::new();
    let mut program = Program::begin(&this_program());
    program.does("front");
    let window = program.windows(&mut desktop)[0].window;
    writeln!(program.orders, "hang").unwrap();
    let begin = Instant::now();
    let (mut longest, mut ghosts) = (Duration::ZERO, 0);
    while begin.elapsed() < Duration::from_secs(8) {
        let look = Instant::now();
        assert_eq!(
            desktop.still_open(window),
            Some(Stands::Normal),
            "{:?}",
            begin.elapsed()
        );
        assert_eq!(program.windows(&mut desktop).len(), 1);
        desktop.front();
        longest = longest.max(look.elapsed());
        // SAFETY: no arguments but a class; null where there is none.
        ghosts += u32::from(
            !unsafe { FindWindowW(HSTRING::from("Ghost").as_ptr(), std::ptr::null()) }.is_null(),
        );
        std::thread::sleep(Duration::from_millis(200));
    }
    println!("{ghosts} looks met the window Windows draws over it; the longest took {longest:?}");
    program.until("done");
}

/// A Store app that the Start menu does not know, in the frame all of them share.
#[test]
fn a_shared_host_never_gives_its_own_name() {
    let _com = Com::begin();
    let host = Process {
        path: r"C:\Windows\System32\ApplicationFrameHost.exe".into(),
        package: None,
    };
    assert_eq!(name_of(&AppKey::app_id(ID), Some(&host)), ID);
    assert_eq!(name_of(&AppKey::app_id(ID), None), ID);
}

/// Python from the Store runs every script in its own package.
#[test]
fn a_runtime_in_a_package_does_not_name_what_it_runs() {
    let key = |file: &str| {
        let process = Process {
            path: format!(r"C:\Program Files\WindowsApps\Vendor.App_1.0_x64\{file}"),
            package: Some(("Vendor.App_1a2b3c".into(), None)),
        };
        process.key()
    };
    let package = Some(AppKey::package("Vendor.App_1a2b3c"));
    for runtime in ["pythonw3.12.exe", "javaw.exe", "node.exe", "dotnet.exe"] {
        assert_eq!(key(runtime), None, "{runtime}");
    }
    assert_eq!(key("game.exe"), package);
    // Each web app of the Store has a process of its own there, in its own package.
    assert_eq!(key("WWAHost.exe"), package);
}

#[test]
#[ignore = "opens windows on the desktop"]
fn the_id_of_the_window_goes_before_the_file_of_the_program() {
    let mut desktop = SystemDesktop::new();
    let mut program = Program::begin(&this_program());
    program.does("app id");
    assert_eq!(
        program.windows(&mut desktop)[0].key,
        Some(AppKey::app_id(ID))
    );
}

#[test]
#[ignore = "opens windows on the desktop"]
fn the_list_offers_the_program_once_and_never_this_one() {
    let elsewhere = this_program().with_file_name("app-light-elsewhere");
    std::fs::create_dir_all(&elsewhere).unwrap();
    let copy = elsewhere.join(this_program().file_name().unwrap());
    if !copy.exists() {
        std::fs::hard_link(this_program(), &copy).unwrap();
    }
    {
        let mut program = Program::begin(&this_program());
        program.does("another");
        let _other = Program::begin(&copy);
        let list = open_apps();
        assert!(list.supported);
        let places = |path: &Path| -> Vec<usize> {
            let key = key_of_path(path);
            let found = list.apps.iter().enumerate();
            found
                .filter(|(_, app)| app.key == key)
                .map(|(at, _)| at)
                .collect()
        };
        let (this, other) = (places(&this_program()), places(&copy));
        assert_eq!((this.len(), other.len()), (1, 1), "each once");
        assert!(other[0] < this[0], "the one opened last goes first");
        assert!(list.apps.iter().all(|app| !app.name.as_str().is_empty()));
        assert!(!list
            .apps
            .iter()
            .enumerate()
            .any(|(at, app)| list.apps[..at].iter().any(|before| before.key == app.key)));
    }
    std::fs::remove_file(&copy).unwrap();
    std::fs::remove_dir(&elsewhere).unwrap();
}

// --- The whole way ---

#[derive(Default)]
struct Asked(Mutex<Vec<(Instant, &'static str)>>);

impl Lights for Asked {
    fn start(&self, _: &AppLight, _: &Turn) -> Result<(), NotStarted> {
        self.0.lock().unwrap().push((Instant::now(), "start"));
        Ok(())
    }

    fn give_back(&self, _: &Turn) {
        self.0.lock().unwrap().push((Instant::now(), "give back"));
    }
}

impl Asked {
    /// Waits for the next answer, at most ten seconds.
    fn next(&self) -> Option<(Instant, &'static str)> {
        let until = Instant::now() + Duration::from_secs(10);
        while Instant::now() < until {
            if let Some(asked) = self.0.lock().unwrap().pop() {
                return Some(asked);
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        None
    }
}

#[test]
#[ignore = "opens windows on the desktop"]
fn a_program_that_comes_to_the_front_starts_its_light_and_ends_it_as_it_closes() {
    let asked = Arc::new(Asked::default());
    let apps = crate::app_light::over_this_desktop(Arc::clone(&asked) as Arc<dyn Lights>, |_| {});
    apps.ready();
    apps.set_rules(AppRules {
        listed: vec![AppRule {
            id: "test".into(),
            key: key_of_path(&this_program()),
            light: Some(AppLight::Scene("scene".into())),
        }],
        full_screen: None,
    });
    let mut program = Program::begin(&this_program());
    program.does("front");
    let front = Instant::now();
    let (at, what) = asked.next().expect("no light started");
    println!("started {:?} after it came to the front", at - front);
    assert_eq!(what, "start");
    assert!(at - front > Duration::from_millis(1_500));

    program.does("minimise");
    program.does("restore");
    program.does("minimise");
    std::thread::sleep(Duration::from_secs(4));
    assert!(
        asked.0.lock().unwrap().is_empty(),
        "minimised is not closed"
    );

    program.does("close");
    let closed = Instant::now();
    let (at, what) = asked.next().expect("nothing was given back");
    println!("given back {:?} after it closed", at - closed);
    assert_eq!(what, "give back");
    apps.quit();
}

#[test]
#[ignore = "opens windows on the desktop"]
fn the_listener_hears_a_window_come_to_the_front_and_nothing_after_it_is_dropped() {
    let heard = Arc::new(AtomicUsize::new(0));
    let counter = Arc::clone(&heard);
    let mut desktop = SystemDesktop::new();
    desktop
        .listen(Box::new(move || {
            counter.fetch_add(1, Ordering::SeqCst);
        }))
        .unwrap();
    let mut program = Program::begin(&this_program());
    program.does("front");
    std::thread::sleep(Duration::from_millis(500));
    let before = heard.load(Ordering::SeqCst);
    assert!(before > 0);
    let front = desktop.front().expect("nothing in front");
    assert_eq!(front.window.process, program.process.id());

    desktop.listener = None;
    program.does("front");
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(heard.load(Ordering::SeqCst), before);
}

/// How many frames of Store apps the desktop hides, and how many of those are on a virtual desktop.
/// Counts alone: they are the user's.
fn hidden_frames(desktop: &SystemDesktop) -> (usize, usize, usize) {
    unsafe extern "system" fn collect(window: HWND, windows: LPARAM) -> i32 {
        // SAFETY: the vector below outlives the call.
        unsafe { (*(windows as *mut Vec<HWND>)).push(window) };
        1
    }
    let mut all: Vec<HWND> = Vec::new();
    // SAFETY: the callback is done with the vector when the call returns.
    unsafe { EnumWindows(Some(collect), &raw mut all as LPARAM) };
    // SAFETY: any window handle.
    all.retain(|window| unsafe { IsWindowVisible(*window) } != 0);
    let cloaked = |window: HWND| {
        let mut cloaked = 0_u32;
        // SAFETY: a DWORD of its own.
        unsafe { DwmGetWindowAttribute(window, 14, (&raw mut cloaked).cast(), 4) };
        cloaked
    };
    let hidden: Vec<HWND> = all.into_iter().filter(|w| cloaked(*w) != 0).collect();
    let frames: Vec<HWND> = hidden
        .iter()
        .copied()
        .filter(|window| class_of(*window) == STORE_FRAME)
        .collect();
    let on_a_desktop = frames
        .iter()
        .filter(|window| desktop.is_on_a_desktop(**window))
        .count();
    (hidden.len(), frames.len(), on_a_desktop)
}

/// Numbers alone are printed: these look at every window there is.
#[test]
#[ignore = "measures"]
fn what_a_look_costs() {
    fn time(what: &str, times: u32, mut look: impl FnMut()) {
        let mut each: Vec<Duration> = (0..times)
            .map(|_| {
                let begin = Instant::now();
                look();
                begin.elapsed()
            })
            .collect();
        each.sort();
        println!(
            "{what}: median {:?}, 95 % under {:?}",
            each[each.len() / 2],
            each[each.len() * 95 / 100]
        );
    }
    let mut desktop = SystemDesktop::new();
    let program = Program::begin(&this_program());
    let window = program.windows(&mut desktop)[0].window;
    println!("{} open windows", desktop.open_windows().len());
    println!("{} apps to offer", open_apps().apps.len());
    time("one look at an app's window", 1_000, || {
        assert!(desktop.still_open(window).is_some());
    });
    time("the window in front", 1_000, || {
        desktop.front();
    });
    time("every open window, once the known one is gone", 200, || {
        desktop.open_windows();
    });
    let com = SystemDesktop::new();
    time("the list without its names", 200, || {
        com.windows();
    });
    time("the list with its names", 50, || {
        open_apps();
    });
    println!("{:?}", hidden_frames(&desktop));
}
