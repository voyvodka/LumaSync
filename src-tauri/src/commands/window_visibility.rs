//! What a page of ours is told when its window is shown or hidden, and whether the main window is on
//! screen, as the native window reports it. WebView2 keeps `document.visibilityState` at "visible"
//! for a window that is minimised, or that a launch into the tray never showed, so a frontend poll
//! that trusts only the document keeps running for nobody. See docs/architecture/ui-and-shell.md,
//! "Background polls are visibility-aware".

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, WebviewWindow};

/// `SHELL_EVENTS.MAIN_WINDOW_VISIBILITY` in `src/shared/contracts/shell.ts`.
/// Defined in `crate::events`; re-exported here since this is the emit site.
pub use crate::events::MAIN_WINDOW_VISIBILITY_EVENT;

/// `MainWindowVisibility` in `shell.ts`: the `get_main_window_visibility`
/// response and the `shell://main-window-visibility` payload.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MainWindowVisibility {
    pub visible: bool,
}

/// The last value published, so a burst of window events emits once per change.
#[derive(Default)]
pub struct MainWindowVisibilityState {
    last: Mutex<Option<bool>>,
}

impl MainWindowVisibilityState {
    /// Records `visible` and answers whether it differs from the last one seen.
    fn observe(&self, visible: bool) -> bool {
        let previous = self
            .last
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .replace(visible);
        previous != Some(visible)
    }
}

/// How long a page is hidden before it is asked for its memory: a window closed and opened again at
/// once does not pay for that.
const REST_AFTER: Duration = Duration::from_secs(60);

/// What the pages were last told, by window label.
pub struct PageRest {
    after: Duration,
    pages: Mutex<HashMap<String, HiddenPage>>,
}

#[derive(Default)]
struct HiddenPage {
    hidden: bool,
    /// Which hide this is, so a wait begun by an earlier one ends in nothing.
    turn: u64,
}

impl Default for PageRest {
    fn default() -> Self {
        Self::after(REST_AFTER)
    }
}

impl PageRest {
    pub(crate) fn after(after: Duration) -> Self {
        Self {
            after,
            pages: Mutex::default(),
        }
    }

    fn hide(&self, label: &str) -> u64 {
        let mut pages = self.pages.lock().unwrap_or_else(|p| p.into_inner());
        let page = pages.entry(label.to_string()).or_default();
        page.hidden = true;
        page.turn += 1;
        page.turn
    }

    fn show(&self, label: &str) {
        let mut pages = self.pages.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(page) = pages.get_mut(label) {
            page.hidden = false;
        }
    }

    fn still_hidden(&self, label: &str, turn: u64) -> bool {
        let pages = self.pages.lock().unwrap_or_else(|p| p.into_inner());
        pages
            .get(label)
            .is_some_and(|page| page.hidden && page.turn == turn)
    }
}

/// Puts a window with a page of ours on screen. Every show and hide of one goes through this and
/// `hide_page`, so what its page does while nobody sees it is decided here. A window the frontend
/// shows itself (the launch show in `launchShow.ts`) was never hidden by `hide_page`.
///
/// The page is told first, or the window would open on what it drew last, or on nothing.
pub(crate) fn show_page<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    wake_page(window);
    window.show()
}

/// The page draws again, while its window is still hidden: for one that has something to lay out before it
/// is seen. `show_page` follows, or `let_page_rest`.
pub(crate) fn wake_page<R: Runtime>(window: &WebviewWindow<R>) {
    if let Some(rest) = window.try_state::<PageRest>() {
        rest.show(window.label());
    }
    #[cfg(windows)]
    webview2::tell(window, webview2::Page::Awake);
}

/// `show_page` for a window over the screen, which comes up beside whatever the user is in: the program
/// in front keeps the focus. Shown and hidden past the window library, whose own show activates the
/// window on Windows, so one shown by this is hidden by `hide_page_over_others`.
pub(crate) fn show_page_over_others<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    if let Some(rest) = window.try_state::<PageRest>() {
        rest.show(window.label());
    }
    #[cfg(windows)]
    {
        webview2::tell(window, webview2::Page::Awake);
        native::show(window);
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        crate::macos_window::order_front_regardless(window);
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    window.show()
}

pub(crate) fn hide_page_over_others<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    #[cfg(windows)]
    {
        native::hide(window);
        webview2::tell(window, webview2::Page::Hidden);
        rest_unless_shown(window);
        Ok(())
    }
    #[cfg(not(windows))]
    hide_page(window)
}

/// The way back from `hide_page_over_others` for a window that is not to stay on top: where it stood among the
/// others, with the focus left where it is.
pub(crate) fn show_page_where_it_was<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    #[cfg(windows)]
    {
        wake_page(window);
        native::show_in_place(window);
        Ok(())
    }
    #[cfg(not(windows))]
    show_page(window)
}

/// Puts the window above every other one, the ones that stay on top included, and leaves the focus
/// where it is.
pub(crate) fn raise_over_others<R: Runtime>(window: &WebviewWindow<R>) {
    #[cfg(windows)]
    native::raise(window);
    #[cfg(target_os = "macos")]
    crate::macos_window::order_front_regardless(window);
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = window
        .set_always_on_top(false)
        .and_then(|()| window.set_always_on_top(true));
}

/// Moves and sizes the window in one step, in physical pixels, so nothing is drawn
/// between the two.
#[cfg(windows)]
pub(crate) fn place_in_one_step<R: Runtime>(
    window: &WebviewWindow<R>,
    at: (i32, i32),
    size: (u32, u32),
) {
    native::place(window, at, (size.0 as i32, size.1 as i32));
}

/// The window is the one the user is in. Asked of the system on Windows, where the page holds the
/// focus and the window library's own answer follows it a step behind.
pub(crate) fn in_front<R: Runtime>(window: &WebviewWindow<R>) -> bool {
    #[cfg(windows)]
    return native::is_foreground(window);
    #[cfg(not(windows))]
    window.is_focused().unwrap_or(false)
}

/// A mouse button is held, so a window that rests is still being dragged. `false` where it cannot
/// be asked.
pub(crate) fn a_button_is_down() -> bool {
    #[cfg(windows)]
    return native::a_button_is_down();
    #[cfg(target_os = "macos")]
    return crate::macos_window::a_button_is_down();
    #[cfg(not(any(windows, target_os = "macos")))]
    false
}

/// The window as Windows knows it.
#[cfg(windows)]
pub(crate) use native::handle;

#[cfg(windows)]
mod native {
    use std::ptr::null_mut;

    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use tauri::{Runtime, WebviewWindow};
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED,
    };
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, SetWindowPos, ShowWindow, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE, SW_SHOWNA,
    };

    pub(crate) fn handle<R: Runtime>(window: &WebviewWindow<R>) -> Option<HWND> {
        match window.window_handle().ok()?.as_raw() {
            RawWindowHandle::Win32(handle) => Some(handle.hwnd.get() as HWND),
            _ => None,
        }
    }

    fn set_topmost<R: Runtime>(window: &WebviewWindow<R>, flags: u32) {
        let Some(hwnd) = handle(window) else {
            return;
        };
        // SAFETY: a call on a window of ours; a handle that is gone makes it fail.
        let done = unsafe {
            SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | flags,
            )
        };
        if done == 0 {
            log::warn!("[window-visibility] {} was not raised", window.label());
        }
    }

    pub(super) fn show<R: Runtime>(window: &WebviewWindow<R>) {
        set_topmost(window, SWP_SHOWWINDOW);
    }

    pub(super) fn show_in_place<R: Runtime>(window: &WebviewWindow<R>) {
        if let Some(hwnd) = handle(window) {
            // SAFETY: as above. The answer is whether it was visible.
            unsafe { ShowWindow(hwnd, SW_SHOWNA) };
        }
    }

    pub(super) fn raise<R: Runtime>(window: &WebviewWindow<R>) {
        set_topmost(window, 0);
    }

    pub(super) fn hide<R: Runtime>(window: &WebviewWindow<R>) {
        if let Some(hwnd) = handle(window) {
            // SAFETY: as above. The answer is whether it was visible.
            unsafe { ShowWindow(hwnd, SW_HIDE) };
        }
    }

    /// `ShowWindow` waits for the window's own thread, so the fade is off for just this hide.
    pub(super) fn hide_without_fade<R: Runtime>(window: &WebviewWindow<R>) {
        let Some(hwnd) = handle(window) else {
            return;
        };
        let fades = |on: bool| {
            let off = i32::from(!on);
            // SAFETY: reads four bytes of ours, for a call on a window of ours.
            unsafe {
                DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_TRANSITIONS_FORCEDISABLED as u32,
                    (&raw const off).cast(),
                    size_of::<i32>() as u32,
                )
            };
        };
        fades(false);
        hide(window);
        fades(true);
    }

    pub(super) fn is_foreground<R: Runtime>(window: &WebviewWindow<R>) -> bool {
        // SAFETY: no arguments; null while the focus changes hands.
        let front = unsafe { GetForegroundWindow() };
        !front.is_null() && handle(window) == Some(front)
    }

    /// The physical buttons, so whichever one a left-handed mouse drags with.
    pub(super) fn a_button_is_down() -> bool {
        // SAFETY: reads the key state only; the top bit is "down now".
        let down = |key: u16| unsafe { GetAsyncKeyState(i32::from(key)) } < 0;
        down(VK_LBUTTON) || down(VK_RBUTTON)
    }

    pub(super) fn place<R: Runtime>(window: &WebviewWindow<R>, at: (i32, i32), size: (i32, i32)) {
        let Some(hwnd) = handle(window) else {
            return;
        };
        // Twice: moved to a display of another scale, the window is sized for that one on the way.
        for _ in 0..2 {
            // SAFETY: as above.
            let done = unsafe {
                SetWindowPos(
                    hwnd,
                    null_mut(),
                    at.0,
                    at.1,
                    size.0,
                    size.1,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                )
            };
            if done == 0 {
                log::warn!("[window-visibility] {} was not placed", window.label());
                return;
            }
        }
    }
}

/// For a window that is moved right after: Windows fades one out for a tenth of a second and draws that where
/// the window stands by then.
pub(crate) fn hide_page_before_a_move<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    #[cfg(windows)]
    native::hide_without_fade(window);
    hide_page(window)
}

/// The page keeps running: the update check and some notices live in it.
pub(crate) fn hide_page<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    window.hide()?;
    let_page_rest(window);
    Ok(())
}

/// The page of a window that is hidden already.
pub(crate) fn let_page_rest<R: Runtime>(window: &WebviewWindow<R>) {
    #[cfg(windows)]
    webview2::tell(window, webview2::Page::Hidden);
    rest_unless_shown(window);
}

/// Asks a page nobody sees for its memory once it has been hidden for a while. Of its own for a
/// launch into the tray, whose window was never on screen to be hidden.
pub(crate) fn rest_unless_shown<R: Runtime>(window: &WebviewWindow<R>) {
    if window.label() == crate::MAIN_WINDOW_LABEL {
        crate::lights::search::stop(window.app_handle());
    }
    let Some(rest) = window.try_state::<PageRest>() else {
        return;
    };
    let turn = rest.hide(window.label());
    let after = rest.after;
    let (app, label) = (window.app_handle().clone(), window.label().to_string());
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(after).await;
        if !app.state::<PageRest>().still_hidden(&label, turn) {
            return;
        }
        if let Some(window) = app.get_webview_window(&label) {
            rest_now(&window, turn);
        }
    });
}

/// WebKit throttles a hidden page by itself, and has no such request.
#[cfg(not(windows))]
fn rest_now<R: Runtime>(_window: &WebviewWindow<R>, _turn: u64) {}

#[cfg(windows)]
fn rest_now<R: Runtime>(window: &WebviewWindow<R>, turn: u64) {
    let asked = window.clone();
    // Asked again on the main thread, where a show puts its own request behind this one: a page is
    // never left resting in a window on screen. The window itself is asked too, because the page
    // shows it without `show_page` at a launch.
    webview2::tell_if(window, webview2::Page::Resting, move || {
        asked.state::<PageRest>().still_hidden(asked.label(), turn)
            && !asked.is_visible().unwrap_or(false)
    });
}

/// Tauri hides the native window alone. WebView2 is told through its controller, or it goes on
/// drawing and keeps every cache for a page in the tray.
#[cfg(windows)]
mod webview2 {
    use tauri::{Runtime, WebviewWindow};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller, ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows::core::{Interface, Result};

    #[derive(Clone, Copy, Debug)]
    pub(super) enum Page {
        Awake,
        Hidden,
        /// Hidden, and with its caches given back.
        Resting,
    }

    pub(super) fn tell<R: Runtime>(window: &WebviewWindow<R>, page: Page) {
        tell_if(window, page, || true);
    }

    pub(super) fn tell_if<R: Runtime>(
        window: &WebviewWindow<R>,
        page: Page,
        still: impl FnOnce() -> bool + Send + 'static,
    ) {
        let label = window.label().to_string();
        let asked = window.with_webview(move |webview| {
            if !still() {
                return;
            }
            if let Err(error) = apply(&webview.controller(), page) {
                log::warn!(
                    "[window-visibility] the page of {label} was not told {page:?}: {error}"
                );
            }
        });
        if let Err(error) = asked {
            log::warn!(
                "[window-visibility] the page of {} was not reached: {error}",
                window.label()
            );
        }
    }

    fn apply(controller: &ICoreWebView2Controller, page: Page) -> Result<()> {
        // SAFETY: `with_webview` runs this on the main thread, where the controller lives.
        unsafe {
            controller.SetIsVisible(matches!(page, Page::Awake))?;
            let level = match page {
                Page::Awake => COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
                Page::Resting => COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
                Page::Hidden => return Ok(()),
            };
            // An older runtime has no such request; its page is hidden and keeps its memory.
            match controller.CoreWebView2()?.cast::<ICoreWebView2_19>() {
                Ok(webview) => webview.SetMemoryUsageTargetLevel(level),
                Err(_) => Ok(()),
            }
        }
    }
}

/// Minimised counts as hidden. A failed read answers visible: the frontend
/// still honours `document.visibilityState`, so erring that way is the
/// behaviour before this signal existed, never a poll stopped for good.
pub(crate) fn main_window_is_on_screen<R: Runtime>(app: &AppHandle<R>) -> bool {
    let Some(window) = app.get_webview_window(crate::MAIN_WINDOW_LABEL) else {
        return true;
    };
    let shown = window.is_visible().unwrap_or(true);
    let minimized = window.is_minimized().unwrap_or(false);
    shown && !minimized
}

/// Re-reads the main window and tells it when the answer changed. Call after
/// anything that shows, hides, minimises or restores it.
pub(crate) fn refresh<R: Runtime>(app: &AppHandle<R>) -> MainWindowVisibility {
    note(app, main_window_is_on_screen(app))
}

/// `refresh` once the window has answered.
pub(super) fn note<R: Runtime>(app: &AppHandle<R>, visible: bool) -> MainWindowVisibility {
    let visibility = MainWindowVisibility { visible };
    if !visibility.visible {
        super::room_feed::page_leaves(app, "the window is not on screen");
    }
    let changed = app
        .try_state::<MainWindowVisibilityState>()
        .is_none_or(|state| state.observe(visibility.visible));
    if changed {
        if let Err(error) = app.emit_to(
            EventTarget::webview_window(crate::MAIN_WINDOW_LABEL),
            MAIN_WINDOW_VISIBILITY_EVENT,
            visibility,
        ) {
            log::warn!("[window-visibility] emit failed: {error}");
        }
    }
    visibility
}

/// A live read, not the cached value: the frontend asks again whenever the
/// document regains visibility or focus, which also covers a `show()` the
/// frontend made itself (the launch show in `launchShow.ts`).
#[tauri::command]
pub fn get_main_window_visibility<R: Runtime>(app: AppHandle<R>) -> MainWindowVisibility {
    refresh(&app)
}

#[cfg(test)]
mod tests {
    use super::{MainWindowVisibilityState, PageRest};

    #[test]
    fn a_page_rests_only_after_the_hide_that_still_holds() {
        let rest = PageRest::default();
        let first = rest.hide("main");
        assert!(rest.still_hidden("main", first));

        rest.show("main");
        assert!(!rest.still_hidden("main", first));

        let second = rest.hide("main");
        assert!(!rest.still_hidden("main", first), "its minute began again");
        assert!(rest.still_hidden("main", second));
        assert!(!rest.still_hidden("on-screen-area-1", second));
    }

    #[test]
    fn the_first_read_is_always_a_change() {
        let state = MainWindowVisibilityState::default();
        assert!(state.observe(true));
    }

    #[test]
    fn only_a_different_value_is_a_change() {
        let state = MainWindowVisibilityState::default();
        state.observe(true);
        assert!(!state.observe(true));
        assert!(state.observe(false));
        assert!(!state.observe(false));
        assert!(state.observe(true));
    }
}
