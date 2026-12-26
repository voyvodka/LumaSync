//! Tells the lighting when the user goes away and comes back: the computer
//! locks, sleeps or blanks its display, and later unlocks, wakes or lights it
//! again. Each is tracked on its own, so the lights go out on the first and
//! come back only once none is left. docs/architecture/lighting-transaction.md
//! ("Away"). Its listeners hear of a changed display too, and pass it on to
//! `displays::watch`.

use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use log::{info, warn};
use tauri::{AppHandle, Manager, Runtime};

use crate::commands::displays::{user_is_back, watch as display_watch};
use crate::commands::lighting_mode::outputs::{
    end_borrowed_while_away, once_the_lights_are_told, prepare_away, AwayEdge,
};
use crate::commands::lighting_mode::{later, LightingRuntimeState};

// Linux reports none of these yet.
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    Locked,
    DisplayOff,
    Asleep,
}

impl Reason {
    fn bit(self) -> u8 {
        match self {
            Self::Locked => 1,
            Self::DisplayOff => 2,
            Self::Asleep => 4,
        }
    }
}

/// How long going to sleep waits for the strip to go dark and the Hue stream
/// to stop: the system suspends soon after it tells us, and a strip keeps the
/// last frame it was sent through the whole sleep.
const SLEEP_GRACE: Duration = Duration::from_secs(2);

#[derive(Default)]
pub struct AwayWatch {
    reasons: Mutex<u8>,
}

impl AwayWatch {
    /// The edge this report crosses, if any.
    fn note(&self, reason: Reason, active: bool) -> Option<AwayEdge> {
        let mut reasons = self
            .reasons
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let was_away = *reasons != 0;
        if active {
            *reasons |= reason.bit();
        } else {
            *reasons &= !reason.bit();
        }
        match (was_away, *reasons != 0) {
            (false, true) => Some(AwayEdge::Leave),
            (true, false) => Some(AwayEdge::Return),
            _ => None,
        }
    }
}

/// The user is away now. A report counts from the moment it is heard, before the lights follow.
pub fn is_away<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<AwayWatch>().is_some_and(|watch| {
        let reasons = watch
            .reasons
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *reasons != 0
    })
}

/// Called from the platform's notification, on whatever thread delivers it.
pub fn note<R: Runtime>(app: &AppHandle<R>, reason: Reason, active: bool) {
    let Some(watch) = app.try_state::<AwayWatch>() else {
        return;
    };
    let Some(edge) = watch.note(reason, active) else {
        if reason == Reason::Asleep && active {
            wait_for_the_lights(app);
        }
        return;
    };
    info!(
        "[away] {reason:?} {}: {edge:?}",
        if active { "on" } else { "off" }
    );
    match edge {
        AwayEdge::Leave => crate::app_light::away(app),
        AwayEdge::Return => crate::app_light::back(app),
    }
    crate::tray::follow_away(app);
    // Before anything asks whether the lights go out: a capture that goes on behind a lock is told too.
    let capture = app
        .try_state::<LightingRuntimeState>()
        .map(|state| Arc::clone(&state.capture_watch));
    match edge {
        AwayEdge::Leave => {
            if let Some(capture) = capture {
                capture.leave();
            }
        }
        AwayEdge::Return => {
            crate::commands::ambilight_capture::forget_refused_settings();
            user_is_back(app);
            if let Some(capture) = capture {
                capture.come_back();
            }
        }
    }
    // Prepared here, in the order the reports arrive; only the lights wait.
    let turn = prepare_away(app, edge);
    if turn.is_none() && edge == AwayEdge::Return {
        return;
    }
    let of = app.clone();
    let until = Instant::now() + SLEEP_GRACE;
    let (done, wait) = mpsc::channel();
    later(app, async move {
        let app = of;
        let ran = match turn {
            Some(turn) => turn.run(&app).await.map(|_| ()),
            // No mode to put out, but a test or a scene can light the strip over Off.
            None => end_borrowed_while_away(&app).await,
        };
        if let Err(error) = ran {
            warn!("[away] {edge:?} failed: {error}");
        }
        let _ = done.send(());
    });
    // On macOS this holds the main thread, which delays the sleep itself —
    // the point — and any notification posted behind it; nothing the Off does
    // needs the main thread, so it cannot wait on itself.
    if reason == Reason::Asleep && active {
        let state = app.try_state::<LightingRuntimeState>();
        if wait.recv_timeout(SLEEP_GRACE).is_err() {
            warn!("[away] the lights were still going off when the system went to sleep");
        } else if state.is_some_and(|state| !state.outputs.driven.is_dark_by(until)) {
            // They follow on threads of their own, once the turn has told them.
            warn!("[away] a light of a brand was still going off when the system went to sleep");
        }
    }
}

/// Going to sleep behind a lock, whose turn at the lights may still be under way and whose lamps may not be dark
/// yet. The strips and Hue go out in a turn that was waited for only by a sleep that came first.
fn wait_for_the_lights<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<LightingRuntimeState>() else {
        return;
    };
    if state.outputs.driven.is_empty() {
        return;
    }
    let until = Instant::now() + SLEEP_GRACE;
    let (done, wait) = mpsc::channel();
    let of = app.clone();
    later(app, async move {
        once_the_lights_are_told(&of).await;
        let _ = done.send(());
    });
    let is_over = wait.recv_timeout(SLEEP_GRACE).is_ok();
    if !is_over || !state.outputs.driven.is_dark_by(until) {
        warn!("[away] a light of a brand was still going off when the system went to sleep");
    }
}

/// Starts listening. After `AwayWatch`, the displays and the lighting runtime are managed.
pub fn watch<R: Runtime>(app: &AppHandle<R>) {
    display_watch::start(app);
    platform::watch(app);
}

#[cfg(target_os = "macos")]
mod platform {
    use std::ptr::NonNull;

    use block2::RcBlock;
    use objc2_app_kit::{
        NSApplicationDidChangeScreenParametersNotification, NSWorkspace,
        NSWorkspaceDidWakeNotification, NSWorkspaceScreensDidSleepNotification,
        NSWorkspaceScreensDidWakeNotification, NSWorkspaceWillSleepNotification,
    };
    use objc2_foundation::{
        NSDistributedNotificationCenter, NSNotification, NSNotificationCenter, NSString,
    };
    use tauri::{AppHandle, Runtime};

    use super::{display_watch, note, Reason};

    fn observe(center: &NSNotificationCenter, name: &NSString, heard: impl Fn() + Send + 'static) {
        let block = RcBlock::new(move |_: NonNull<NSNotification>| heard());
        // SAFETY: no object filter and no queue, so the block runs on the
        // posting thread (the main thread for all three centres); what it
        // calls is Send.
        let token = unsafe {
            center.addObserverForName_object_queue_usingBlock(Some(name), None, None, &block)
        };
        // The observers live as long as the app; nothing ever removes them.
        std::mem::forget(token);
    }

    pub fn watch<R: Runtime>(app: &AppHandle<R>) {
        let workspace = NSWorkspace::sharedWorkspace();
        let center = workspace.notificationCenter();
        // SAFETY: AppKit's notification-name constants, read once.
        let (will_sleep, did_wake, screens_sleep, screens_wake) = unsafe {
            (
                NSWorkspaceWillSleepNotification,
                NSWorkspaceDidWakeNotification,
                NSWorkspaceScreensDidSleepNotification,
                NSWorkspaceScreensDidWakeNotification,
            )
        };
        let away = |reason, active| {
            let app = app.clone();
            move || note(&app, reason, active)
        };
        observe(&center, will_sleep, away(Reason::Asleep, true));
        observe(&center, did_wake, away(Reason::Asleep, false));
        observe(&center, screens_sleep, away(Reason::DisplayOff, true));
        observe(&center, screens_wake, away(Reason::DisplayOff, false));
        // The lock has no public NSWorkspace notification; the screen saver's
        // distributed pair is what every macOS app reads.
        let distributed = NSDistributedNotificationCenter::defaultCenter();
        let locked = NSString::from_str("com.apple.screenIsLocked");
        let unlocked = NSString::from_str("com.apple.screenIsUnlocked");
        observe(&distributed, &locked, away(Reason::Locked, true));
        observe(&distributed, &unlocked, away(Reason::Locked, false));
        // SAFETY: AppKit's notification-name constant, read once.
        let displays = unsafe { NSApplicationDidChangeScreenParametersNotification };
        let app = app.clone();
        observe(
            &NSNotificationCenter::defaultCenter(),
            displays,
            move || display_watch::changed(&app),
        );
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use std::sync::OnceLock;

    use log::warn;
    use tauri::{AppHandle, Runtime};
    use windows_sys::core::GUID;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Power::{
        RegisterPowerSettingNotification, POWERBROADCAST_SETTING,
    };
    use windows_sys::Win32::System::RemoteDesktop::{
        WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
    };
    use windows_sys::Win32::System::SystemServices::GUID_CONSOLE_DISPLAY_STATE;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW,
        TranslateMessage, DEVICE_NOTIFY_WINDOW_HANDLE, MSG, PBT_APMRESUMEAUTOMATIC, PBT_APMSUSPEND,
        PBT_POWERSETTINGCHANGE, WM_DISPLAYCHANGE, WM_POWERBROADCAST, WM_WTSSESSION_CHANGE,
        WNDCLASSW, WS_OVERLAPPED, WTS_SESSION_LOCK, WTS_SESSION_UNLOCK,
    };

    use super::{display_watch, Reason};

    enum Heard {
        Away(Reason, bool),
        Displays,
    }

    type Report = Box<dyn Fn(Heard) + Send + Sync>;

    /// The window procedure has no user data to carry the app in.
    static REPORT: OnceLock<Report> = OnceLock::new();

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn same_guid(a: &GUID, b: &GUID) -> bool {
        a.data1 == b.data1 && a.data2 == b.data2 && a.data3 == b.data3 && a.data4 == b.data4
    }

    unsafe extern "system" fn window_proc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let tell = |heard| {
            if let Some(report) = REPORT.get() {
                report(heard);
            }
        };
        let report = |reason, active| tell(Heard::Away(reason, active));
        match message {
            // Sent to every top-level window, a hidden one too.
            WM_DISPLAYCHANGE => tell(Heard::Displays),
            WM_POWERBROADCAST => match wparam as u32 {
                PBT_APMSUSPEND => report(Reason::Asleep, true),
                PBT_APMRESUMEAUTOMATIC => report(Reason::Asleep, false),
                PBT_POWERSETTINGCHANGE if lparam != 0 => {
                    // SAFETY: for PBT_POWERSETTINGCHANGE, lParam points at a
                    // POWERBROADCAST_SETTING that lives for this call.
                    let setting = unsafe { &*(lparam as *const POWERBROADCAST_SETTING) };
                    if same_guid(&setting.PowerSetting, &GUID_CONSOLE_DISPLAY_STATE)
                        && setting.DataLength >= 1
                    {
                        // 0 off, 1 on, 2 dimmed: dimmed still counts as there.
                        report(Reason::DisplayOff, setting.Data[0] == 0);
                    }
                }
                _ => {}
            },
            WM_WTSSESSION_CHANGE => match wparam as u32 {
                WTS_SESSION_LOCK => report(Reason::Locked, true),
                WTS_SESSION_UNLOCK => report(Reason::Locked, false),
                _ => {}
            },
            _ => {}
        }
        // SAFETY: the default procedure for this window's own message.
        unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
    }

    /// A hidden top-level window on its own thread: it receives the power
    /// broadcast, and registers for the display state and the session lock.
    pub fn watch<R: Runtime>(app: &AppHandle<R>) {
        let app = app.clone();
        let _ = REPORT.set(Box::new(move |heard| match heard {
            Heard::Away(reason, active) => super::note(&app, reason, active),
            Heard::Displays => display_watch::changed(&app),
        }));
        let spawned = std::thread::Builder::new()
            .name("away-watch".into())
            .spawn(|| {
                let class = wide("LumaSyncAwayWatch");
                // SAFETY: plain Win32 window creation on this thread, which
                // then pumps its messages for the life of the process.
                unsafe {
                    let instance = GetModuleHandleW(std::ptr::null());
                    let mut wc: WNDCLASSW = std::mem::zeroed();
                    wc.lpfnWndProc = Some(window_proc);
                    wc.hInstance = instance;
                    wc.lpszClassName = class.as_ptr();
                    if RegisterClassW(&wc) == 0 {
                        warn!("[away] could not register the watch window class");
                        return;
                    }
                    let hwnd = CreateWindowExW(
                        0,
                        class.as_ptr(),
                        class.as_ptr(),
                        WS_OVERLAPPED,
                        0,
                        0,
                        0,
                        0,
                        std::ptr::null_mut(),
                        std::ptr::null_mut(),
                        instance,
                        std::ptr::null(),
                    );
                    if hwnd.is_null() {
                        warn!("[away] could not create the watch window");
                        return;
                    }
                    if RegisterPowerSettingNotification(
                        hwnd,
                        &GUID_CONSOLE_DISPLAY_STATE,
                        DEVICE_NOTIFY_WINDOW_HANDLE,
                    ) == 0
                    {
                        warn!("[away] display on/off will not be heard");
                    }
                    if WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION) == 0 {
                        warn!("[away] lock and unlock will not be heard");
                    }
                    let mut msg: MSG = std::mem::zeroed();
                    while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                        TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                }
            });
        if let Err(error) = spawned {
            warn!("[away] could not start the watch thread: {error}");
        }
    }

    #[cfg(test)]
    mod tests {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        use super::*;

        #[test]
        fn a_change_of_the_displays_is_passed_on() {
            let heard = Arc::new(AtomicUsize::new(0));
            let counter = Arc::clone(&heard);
            let set = REPORT.set(Box::new(move |heard| {
                if matches!(heard, Heard::Displays) {
                    counter.fetch_add(1, Ordering::SeqCst);
                }
            }));
            assert!(set.is_ok(), "no other test may listen");
            // SAFETY: the procedure of a window that is not there, whose default does nothing.
            unsafe {
                window_proc(std::ptr::null_mut(), WM_DISPLAYCHANGE, 32, 0);
                window_proc(std::ptr::null_mut(), WM_POWERBROADCAST, 0, 0);
            }
            assert_eq!(heard.load(Ordering::SeqCst), 1);
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod platform {
    use tauri::{AppHandle, Runtime};

    /// Not yet heard on Linux: logind's PrepareForSleep and session Lock
    /// signals are the way in. The lights stay as they are.
    pub fn watch<R: Runtime>(_app: &AppHandle<R>) {
        // Nothing calls `note` here yet; naming it keeps the away path
        // compiled and linted on Linux rather than dead code.
        let _ = super::note::<R>;
        log::info!("[away] lock and sleep are not watched on this platform");
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use tauri::Manager;

    use super::{note, AwayWatch, Reason};
    use crate::commands::ambilight_capture::{refused_settings_are_known, start_with_a_refusal};
    use crate::commands::lighting_mode::outputs::AwayEdge;
    use crate::commands::lighting_mode::LightingRuntimeState;

    /// With the lights off too: what Windows refused once is asked for again after the user was
    /// away.
    #[test]
    fn a_return_lets_the_capture_ask_for_everything_again() {
        let app = tauri::test::mock_app();
        app.manage(LightingRuntimeState::default());
        app.manage(AwayWatch {
            reasons: Mutex::new(Reason::Locked.bit() | Reason::Asleep.bit()),
        });
        start_with_a_refusal();

        note(app.handle(), Reason::Asleep, false);
        assert!(refused_settings_are_known(), "still locked");
        note(app.handle(), Reason::Locked, false);
        assert!(!refused_settings_are_known());
    }

    #[test]
    fn the_first_reason_leaves_and_the_last_one_returns() {
        let watch = AwayWatch::default();
        assert_eq!(watch.note(Reason::Locked, true), Some(AwayEdge::Leave));
        assert_eq!(watch.note(Reason::DisplayOff, true), None);
        assert_eq!(watch.note(Reason::Asleep, true), None);
        assert_eq!(watch.note(Reason::Asleep, false), None);
        assert_eq!(watch.note(Reason::DisplayOff, false), None);
        assert_eq!(watch.note(Reason::Locked, false), Some(AwayEdge::Return));
    }

    /// Waking to a lock screen is not coming back: the lights wait for the unlock.
    #[test]
    fn waking_to_a_lock_screen_keeps_the_lights_off() {
        let watch = AwayWatch::default();
        watch.note(Reason::Locked, true);
        watch.note(Reason::Asleep, true);
        assert_eq!(watch.note(Reason::Asleep, false), None);
        assert_eq!(watch.note(Reason::Locked, false), Some(AwayEdge::Return));
    }

    /// A repeated or unmatched report crosses no edge.
    #[test]
    fn a_repeat_or_a_stray_return_does_nothing() {
        let watch = AwayWatch::default();
        assert_eq!(watch.note(Reason::DisplayOff, false), None);
        assert_eq!(watch.note(Reason::DisplayOff, true), Some(AwayEdge::Leave));
        assert_eq!(watch.note(Reason::DisplayOff, true), None);
        assert_eq!(
            watch.note(Reason::DisplayOff, false),
            Some(AwayEdge::Return)
        );
    }
}
