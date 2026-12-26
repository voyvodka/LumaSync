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
    /// Windows made its bar anew or scales it otherwise: what the icon last said may not have reached it, or
    /// in a picture for the bar as it was.
    BarChanged,
    /// A colour of Windows is another, the bar's or not. Comes several times for each change.
    BarColoured,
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
        RegisterWindowMessageW, SPI_SETHIGHCONTRAST, WM_DISPLAYCHANGE, WM_DPICHANGED,
        WM_ENTERMENULOOP, WM_EXITMENULOOP, WM_SETTINGCHANGE, WM_SYSCOLORCHANGE,
    };

    use super::Heard;

    pub(super) type Hears = Box<dyn Fn(Heard) + Send>;

    /// Sent to every window once Explorer has made its bar, at a login and after it broke off.
    static BAR_MADE: LazyLock<u32> = LazyLock::new(|| {
        let name: Vec<u16> = "TaskbarCreated\0".encode_utf16().collect();
        // SAFETY: a name that ends in a zero.
        unsafe { RegisterWindowMessageW(name.as_ptr()) }
    });

    /// The light or dark theme is another, or the accent colour.
    ///
    /// # Safety
    /// `named` is the `lparam` of a `WM_SETTINGCHANGE`: nothing, or a text that ends in a zero.
    unsafe fn names_the_theme(named: LPARAM) -> bool {
        let named = named as *const u16;
        let mut theme = "ImmersiveColorSet\0".encode_utf16().enumerate();
        // SAFETY: the first letter that differs ends it, the closing zero at the latest.
        !named.is_null() && theme.all(|(at, letter)| unsafe { *named.add(at) } == letter)
    }

    /// # Safety
    /// The arguments are those of a message a window was sent.
    unsafe fn meaning(message: u32, wparam: WPARAM, lparam: LPARAM) -> Option<Heard> {
        match message {
            WM_ENTERMENULOOP => Some(Heard::Opens),
            WM_EXITMENULOOP => Some(Heard::Closes),
            WM_DISPLAYCHANGE | WM_DPICHANGED => Some(Heard::BarChanged),
            // A contrast theme comes and goes with these two.
            WM_SYSCOLORCHANGE => Some(Heard::BarColoured),
            WM_SETTINGCHANGE if wparam == SPI_SETHIGHCONTRAST as WPARAM => Some(Heard::BarColoured),
            // SAFETY: the caller's word.
            WM_SETTINGCHANGE if unsafe { names_the_theme(lparam) } => Some(Heard::BarColoured),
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
        // SAFETY: as above.
        if let Some(what) = unsafe { meaning(message, wparam, lparam) } {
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
