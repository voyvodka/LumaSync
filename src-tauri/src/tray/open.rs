//! What the system says of the icon's place: whether its menu is open, while no line may change under the
//! pointer, and that the bar itself is another. Linux says nothing: there the desktop draws the menu itself
//! and follows each change at once.

use tauri::tray::TrayIcon;
use tauri::Runtime;

// macOS tells of the menu alone, Linux of nothing.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Heard {
    Opens,
    /// Once it has.
    Closes,
    /// Windows made its bar anew or scales it otherwise: what the icon last said may not have reached it,
    /// or in a picture of another size.
    BarChanged,
}

/// Calls `heard` on the main thread.
#[cfg(target_os = "windows")]
pub(super) fn watch<R: Runtime>(tray: &TrayIcon<R>, heard: impl Fn(Heard) + Send + 'static) {
    // The icon's own hidden window, which owns the menu.
    match tray.with_inner_tray_icon(|icon| icon.window_handle() as isize) {
        Ok(window) => {
            if !windows::subclass(window as _, Box::new(heard)) {
                log::warn!(
                    "[tray] the menu's window was not followed; lines can change while it is open"
                );
            }
        }
        Err(error) => log::warn!("[tray] the menu's window was not found: {error}"),
    }
}

#[cfg(target_os = "windows")]
mod windows {
    use std::sync::LazyLock;

    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        RegisterWindowMessageW, WM_DISPLAYCHANGE, WM_DPICHANGED, WM_ENTERMENULOOP, WM_EXITMENULOOP,
    };

    use super::Heard;

    pub(super) type Hears = Box<dyn Fn(Heard) + Send>;

    /// Sent to every window once Explorer has made its bar, at a login and after it broke off.
    static BAR_MADE: LazyLock<u32> = LazyLock::new(|| {
        let name: Vec<u16> = "TaskbarCreated\0".encode_utf16().collect();
        // SAFETY: a name that ends in a zero.
        unsafe { RegisterWindowMessageW(name.as_ptr()) }
    });

    fn meaning(message: u32) -> Option<Heard> {
        match message {
            WM_ENTERMENULOOP => Some(Heard::Opens),
            WM_EXITMENULOOP => Some(Heard::Closes),
            WM_DISPLAYCHANGE | WM_DPICHANGED => Some(Heard::BarChanged),
            message if message == *BAR_MADE => Some(Heard::BarChanged),
            _ => None,
        }
    }

    /// Any id `muda` does not use on the same window: a subclass is told apart by its procedure too.
    const SUBCLASS_ID: usize = 1;

    unsafe extern "system" fn follow(
        window: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _id: usize,
        heard: usize,
    ) -> LRESULT {
        // First: the icon is back in a new bar before it is told what to say.
        // SAFETY: the arguments are the ones this subclass was called with.
        let answer = unsafe { DefSubclassProc(window, message, wparam, lparam) };
        if let Some(what) = meaning(message) {
            // SAFETY: `subclass` leaked it, so it lives as long as any window it was given to.
            let heard = unsafe { &*(heard as *const Hears) };
            heard(what);
        }
        answer
    }

    /// The window is this thread's, as `SetWindowSubclass` needs.
    pub(super) fn subclass(window: HWND, heard: Hears) -> bool {
        let heard = Box::into_raw(Box::new(heard)) as usize;
        // SAFETY: `follow` matches the signature, and `heard` is never freed: the tray lives as long
        // as the app.
        unsafe { SetWindowSubclass(window, Some(follow), SUBCLASS_ID, heard) != 0 }
    }

    #[cfg(test)]
    mod tests {
        use std::sync::{Arc, Mutex};

        use windows_sys::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, SendMessageW, HWND_MESSAGE, WM_NULL,
        };

        use super::*;

        #[test]
        fn the_icons_window_says_when_its_menu_opens_and_when_the_bar_is_another() {
            let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
            // SAFETY: a message-only window of a system class, made, used and destroyed here.
            let window = unsafe {
                CreateWindowExW(
                    0,
                    class.as_ptr(),
                    std::ptr::null(),
                    0,
                    0,
                    0,
                    0,
                    0,
                    HWND_MESSAGE,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null(),
                )
            };
            assert!(!window.is_null());
            let said = Arc::new(Mutex::new(Vec::new()));
            let heard = Arc::clone(&said);
            assert!(subclass(
                window,
                Box::new(move |what| heard.lock().unwrap().push(what))
            ));
            for message in [
                WM_ENTERMENULOOP,
                WM_NULL,
                WM_EXITMENULOOP,
                *BAR_MADE,
                WM_DISPLAYCHANGE,
            ] {
                // SAFETY: the window is this thread's.
                unsafe { SendMessageW(window, message, 1, 0) };
            }
            // SAFETY: as above.
            unsafe { DestroyWindow(window) };
            assert_eq!(
                *said.lock().unwrap(),
                [
                    Heard::Opens,
                    Heard::Closes,
                    Heard::BarChanged,
                    Heard::BarChanged
                ]
            );
        }
    }
}

/// Any menu of the app counts, the page's own too: nothing is lost by waiting for one to close.
#[cfg(target_os = "macos")]
pub(super) fn watch<R: Runtime>(_tray: &TrayIcon<R>, heard: impl Fn(Heard) + Send + 'static) {
    use std::ptr::NonNull;
    use std::rc::Rc;

    use block2::RcBlock;
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSString};

    let heard = Rc::new(heard);
    let center = NSNotificationCenter::defaultCenter();
    for (name, what) in [
        ("NSMenuDidBeginTrackingNotification", Heard::Opens),
        ("NSMenuDidEndTrackingNotification", Heard::Closes),
    ] {
        let heard = Rc::clone(&heard);
        let block = RcBlock::new(move |_: NonNull<NSNotification>| heard(what));
        // SAFETY: no object filter and no queue, so the block runs on the posting thread, which for
        // a menu is the main thread this is called on.
        let token = unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(&NSString::from_str(name)),
                None,
                None,
                &block,
            )
        };
        // The observer lives as long as the app; nothing ever removes it.
        std::mem::forget(token);
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub(super) fn watch<R: Runtime>(_tray: &TrayIcon<R>, _heard: impl Fn(Heard) + Send + 'static) {}
