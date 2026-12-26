//! What the window beside the icon needs of Windows, past the window library.

use std::time::Duration;

use tauri::{Runtime, WebviewWindow};
use windows_sys::Win32::Foundation::{HWND, POINT, RECT};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetDoubleClickTime;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetAncestor, GetClassNameW, GetWindowPlacement, GetWindowRect, SetWindowPlacement,
    WindowFromPoint, GA_ROOT, SW_HIDE, SW_SHOWNOACTIVATE, WINDOWPLACEMENT,
};

use super::place::Rect;
use crate::commands::window_visibility::{handle, place_in_one_step};

/// Where and how the window was, a maximized one with the size under that.
pub(super) struct Before {
    placement: WINDOWPLACEMENT,
    maximized: bool,
}

pub(super) fn before<R: Runtime>(window: &WebviewWindow<R>) -> Option<Before> {
    let hwnd = handle(window)?;
    let mut placement = WINDOWPLACEMENT {
        length: size_of::<WINDOWPLACEMENT>() as u32,
        ..Default::default()
    };
    // SAFETY: a structure of the size it says, for a window of ours.
    if unsafe { GetWindowPlacement(hwnd, &mut placement) } == 0 {
        log::warn!("[tray] where the window was is not known; it stays beside the icon");
        return None;
    }
    // Closed from its own minimize button. Placed as it is, it would stay an icon.
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    let maximized = window.is_maximized().unwrap_or(false);
    if maximized {
        let _ = window.unmaximize();
    }
    Some(Before {
        placement,
        maximized,
    })
}

pub(super) fn put_back<R: Runtime>(window: &WebviewWindow<R>, before: &Before, on_screen: bool) {
    let Some(hwnd) = handle(window) else {
        return;
    };
    let mut placement = before.placement;
    placement.showCmd = if on_screen {
        SW_SHOWNOACTIVATE as u32
    } else {
        SW_HIDE as u32
    };
    // Twice: moved to a display of another scale, the window is sized for that one on the way.
    for _ in 0..2 {
        // SAFETY: as it was read, for the same window.
        if unsafe { SetWindowPlacement(hwnd, &placement) } == 0 {
            log::warn!("[tray] the window was not put back where it was");
            return;
        }
    }
    if before.maximized {
        let _ = window.maximize();
    }
}

/// `at` and `size` are what is seen of the window; Windows counts its shadow's border to it. Answers where
/// the window library says it is then.
pub(super) fn place<R: Runtime>(
    window: &WebviewWindow<R>,
    at: (i32, i32),
    size: (u32, u32),
) -> (i32, i32) {
    // Twice: the border has another width on a display of another scale, known once it is there.
    let mut outer = at;
    for _ in 0..2 {
        let read = (
            window.outer_position(),
            window.outer_size(),
            window.inner_position(),
            window.inner_size(),
        );
        let (Ok(out_at), Ok(out_size), Ok(in_at), Ok(in_size)) = read else {
            log::warn!("[tray] the window's frame was not read");
            break;
        };
        outer = (at.0 - (in_at.x - out_at.x), at.1 - (in_at.y - out_at.y));
        let frame = (
            out_size.width.saturating_sub(in_size.width),
            out_size.height.saturating_sub(in_size.height),
        );
        place_in_one_step(window, outer, (size.0 + frame.0, size.1 + frame.1));
    }
    outer
}

/// The list behind the taskbar's ^, where the icon is in it and it is still open.
pub(super) fn flyout_over(icon: (i32, i32)) -> Option<Rect> {
    let point = POINT {
        x: icon.0,
        y: icon.1,
    };
    // SAFETY: takes a point by value; null where nothing is there.
    let root = unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) };
    if root.is_null() || !is_the_list(&class_of(root)) {
        return None;
    }
    let mut rect = RECT::default();
    // SAFETY: a rectangle of ours to write to.
    if unsafe { GetWindowRect(root, &mut rect) } == 0 {
        return None;
    }
    let RECT {
        left,
        top,
        right,
        bottom,
    } = rect;
    Some(Rect {
        left,
        top,
        right,
        bottom,
    })
}

fn class_of(window: HWND) -> String {
    let mut name = [0u16; 64];
    // SAFETY: the buffer's own length.
    let length = unsafe { GetClassNameW(window, name.as_mut_ptr(), name.len() as i32) };
    String::from_utf16_lossy(&name[..length.max(0) as usize])
}

/// Windows 11's and Windows 10's. By name: the desktop and the folder windows, which can be under the icon's
/// place once the list has closed, belong to the same process as it.
fn is_the_list(class: &str) -> bool {
    [
        "TopLevelWindowForOverflowXamlIsland",
        "NotifyIconOverflowWindow",
    ]
    .contains(&class)
}

pub(super) fn double_click_time() -> Duration {
    // SAFETY: takes nothing.
    Duration::from_millis(u64::from(unsafe { GetDoubleClickTime() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A window that fills the screen would send compact to the far edge of it.
    #[test]
    fn only_the_list_itself_is_stood_clear_of() {
        for (class, is) in [
            ("TopLevelWindowForOverflowXamlIsland", true),
            ("NotifyIconOverflowWindow", true),
            ("Shell_TrayWnd", false),
            ("Shell_SecondaryTrayWnd", false),
            ("Chrome_WidgetWin_1", false),
            ("CabinetWClass", false),
            ("Progman", false),
            ("", false),
        ] {
            assert_eq!(is_the_list(class), is, "{class}");
        }
    }
}
