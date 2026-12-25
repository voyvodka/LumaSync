//! Whether the menu is open, as the system says it. While it is, no line changes under the pointer.
//! Linux says nothing: there the desktop draws the menu itself and follows each change at once.

use tauri::tray::TrayIcon;
use tauri::Runtime;

/// Calls `heard` with `true` as the menu opens and `false` once it has closed, on the main thread.
#[cfg(target_os = "windows")]
pub(super) fn watch<R: Runtime>(tray: &TrayIcon<R>, heard: impl Fn(bool) + Send + 'static) {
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
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{WM_ENTERMENULOOP, WM_EXITMENULOOP};

    pub(super) type Heard = Box<dyn Fn(bool) + Send>;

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
        if message == WM_ENTERMENULOOP || message == WM_EXITMENULOOP {
            // SAFETY: `subclass` leaked it, so it lives as long as any window it was given to.
            let heard = unsafe { &*(heard as *const Heard) };
            heard(message == WM_ENTERMENULOOP);
        }
        // SAFETY: the arguments are the ones this subclass was called with.
        unsafe { DefSubclassProc(window, message, wparam, lparam) }
    }

    /// The window is this thread's, as `SetWindowSubclass` needs.
    pub(super) fn subclass(window: HWND, heard: Heard) -> bool {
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
        fn the_menus_window_says_when_it_opens_and_closes() {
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
                Box::new(move |open| heard.lock().unwrap().push(open))
            ));
            for message in [WM_ENTERMENULOOP, WM_NULL, WM_EXITMENULOOP] {
                // SAFETY: the window is this thread's.
                unsafe { SendMessageW(window, message, 1, 0) };
            }
            // SAFETY: as above.
            unsafe { DestroyWindow(window) };
            assert_eq!(*said.lock().unwrap(), [true, false]);
        }
    }
}

/// Any menu of the app counts, the page's own too: nothing is lost by waiting for one to close.
#[cfg(target_os = "macos")]
pub(super) fn watch<R: Runtime>(_tray: &TrayIcon<R>, heard: impl Fn(bool) + Send + 'static) {
    use std::ptr::NonNull;
    use std::rc::Rc;

    use block2::RcBlock;
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSString};

    let heard = Rc::new(heard);
    let center = NSNotificationCenter::defaultCenter();
    for (name, open) in [
        ("NSMenuDidBeginTrackingNotification", true),
        ("NSMenuDidEndTrackingNotification", false),
    ] {
        let heard = Rc::clone(&heard);
        let block = RcBlock::new(move |_: NonNull<NSNotification>| heard(open));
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
pub(super) fn watch<R: Runtime>(_tray: &TrayIcon<R>, _heard: impl Fn(bool) + Send + 'static) {}
