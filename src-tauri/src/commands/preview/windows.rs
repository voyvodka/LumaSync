//! The preview's windows. They all load `index.html`; `src/main.tsx` routes by
//! label. The twin learns its layout and display when it subscribes.
//!
//! The bar's window keeps the label `led-control-popup-`, from the days it was one.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use super::bar::{self, Bar};
use crate::commands::displays::DisplayInfoPayload;
use crate::commands::overlay_window::{
    build_transparent_overlay, place_on_display, Clicks, OverlaySpec,
};
use crate::commands::shell_state;
use crate::commands::window_visibility::{raise_over_others, show_page_over_others};

/// Mirrors `LED_TWIN_OVERLAY_LABEL_PREFIX` in `src/shared/contracts/preview.ts`.
/// Both preview labels end in a counter, never given to a second window: a
/// label stays reserved until its destroy completes (see overlay_window.rs
/// `OVERLAY_LABEL_COUNTER`), and a destroyed window's late `Destroyed` must not
/// be mistaken for the next session's. A kept window keeps its label from one
/// session to the next.
pub const LED_TWIN_OVERLAY_LABEL_PREFIX: &str = "led-twin-overlay-";

/// Mirrors `LED_PREVIEW_SCENE_LABEL_PREFIX` in `src/shared/contracts/preview.ts`.
pub const LED_PREVIEW_SCENE_LABEL_PREFIX: &str = "led-preview-scene-";

/// Mirrors `LED_CONTROL_POPUP_LABEL_PREFIX` in `src/shared/contracts/preview.ts`.
pub const LED_CONTROL_POPUP_LABEL_PREFIX: &str = "led-control-popup-";

static LABEL_COUNTER: AtomicU64 = AtomicU64::new(0);

/// macOS places a window in a Space when it is first shown. Shown before
/// `elevate_overlay_window` gives it `CanJoinAllSpaces | FullScreenAuxiliary`,
/// it lands on the desktop, not over the full-screen app the user is in; so
/// there both preview windows are built hidden and shown once elevated.
const SHOW_AFTER_ELEVATING: bool = cfg!(target_os = "macos");

fn next_label(prefix: &str) -> String {
    let seq = LABEL_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}{seq}")
}

pub(super) fn next_twin_label() -> String {
    next_label(LED_TWIN_OVERLAY_LABEL_PREFIX)
}

pub(super) fn next_popup_label() -> String {
    next_label(LED_CONTROL_POPUP_LABEL_PREFIX)
}

pub(super) fn next_scene_label() -> String {
    next_label(LED_PREVIEW_SCENE_LABEL_PREFIX)
}

pub fn is_preview_window(label: &str) -> bool {
    label.starts_with(LED_TWIN_OVERLAY_LABEL_PREFIX)
        || label.starts_with(LED_CONTROL_POPUP_LABEL_PREFIX)
        || label.starts_with(LED_PREVIEW_SCENE_LABEL_PREFIX)
}

/// The click-through twin over `display`, raised into full-screen Spaces on
/// macOS so it stays over a full-screen film or game.
pub(super) fn build_twin<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    display: &DisplayInfoPayload,
) -> Result<WebviewWindow<R>, String> {
    let window = build_transparent_overlay(
        app,
        display,
        OverlaySpec {
            label,
            url: WebviewUrl::App(PathBuf::from("index.html")),
            title: "LumaSync LED Twin",
            init_script: None,
            visible: !SHOW_AFTER_ELEVATING,
            clicks: Clicks::PassThrough,
        },
    )?;
    #[cfg(target_os = "macos")]
    crate::macos_window::elevate_overlay_window(&window);
    super::exclusion::protect(&window);
    if SHOW_AFTER_ELEVATING {
        show_page_over_others(&window)
            .map_err(|error| format!("could not show the LED twin: {error}"))?;
    }
    Ok(window)
}

/// A kept twin or scene window, moved onto `display` and loaded afresh so it
/// reads the session it now belongs to. Kept rather than rebuilt: a destroyed
/// webview window stays in memory for the life of the process (tao keeps its
/// NSWindow on macOS), so a new one per session or scene grew without end.
pub(super) fn reuse_on_display<R: Runtime>(
    window: &WebviewWindow<R>,
    display: &DisplayInfoPayload,
) -> Result<(), String> {
    place_on_display(window, display)
        .map_err(|error| format!("could not bring {} back: {error}", window.label()))?;
    window
        .reload()
        .and_then(|()| show_page_over_others(window))
        .map_err(|error| format!("could not bring {} back: {error}", window.label()))
}

/// A bar kept from an earlier session, loaded afresh: it reads the new
/// session on mount.
pub(super) fn reuse_popup<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
    display: &DisplayInfoPayload,
    bar: &Bar,
) -> Result<(), String> {
    bar.put_on(app, window, display);
    window
        .reload()
        .and_then(|()| show_page_over_others(window))
        .map_err(|error| format!("could not bring the bar back: {error}"))
}

/// The scene over `display`, under the twin and the bar, its page drawing it
/// opaque. It takes clicks, one of which ends it, and no focus. Never kept out of
/// the capture — lighting the strip from it is the point. Answers the window
/// number the capture filter excepts it by (macOS).
pub(super) fn build_scene<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    display: &DisplayInfoPayload,
) -> Result<(WebviewWindow<R>, Option<u32>), String> {
    let window = build_transparent_overlay(
        app,
        display,
        OverlaySpec {
            label,
            url: WebviewUrl::App(PathBuf::from("index.html")),
            title: "LumaSync LED Scene",
            init_script: None,
            visible: !SHOW_AFTER_ELEVATING,
            clicks: Clicks::Taken,
        },
    )?;
    #[cfg(target_os = "macos")]
    crate::macos_window::elevate_overlay_window(&window);
    if SHOW_AFTER_ELEVATING {
        show_page_over_others(&window)
            .map_err(|error| format!("could not show the scene: {error}"))?;
    }
    let number = scene_window_number(&window);
    Ok((window, number))
}

/// The window number the capture filter excepts a scene window by (macOS).
pub(super) fn scene_window_number<R: Runtime>(window: &WebviewWindow<R>) -> Option<u32> {
    #[cfg(target_os = "macos")]
    return crate::macos_window::window_number(window);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        None
    }
}

/// The windows named, each over the one before it: a scene, then the twin and the
/// bar, which share its level and would lie under it.
pub(super) fn raise_in_order<R: Runtime>(app: &AppHandle<R>, labels: &[String]) {
    for label in labels {
        if let Some(window) = app.get_webview_window(label) {
            raise_over_others(&window);
        }
    }
}

/// A regular (Dock) app's windows are not put over another app's full-screen
/// Space by their collection behaviour alone, and activating it switches the
/// user to the Space its main window lives on. While a session is open the app
/// runs as an accessory, which may float over full-screen apps; its Dock icon
/// goes for that time and comes back when the session ends. Turning an active
/// app into an accessory deactivates it, so a session opened from inside the
/// app waits until the user is in another one (`watch_front_app`).
pub(super) fn float_over_full_screen<R: Runtime>(app: &AppHandle<R>, float: bool) {
    #[cfg(target_os = "macos")]
    {
        let policy = if float {
            tauri::ActivationPolicy::Accessory
        } else {
            tauri::ActivationPolicy::Regular
        };
        if let Err(error) = app.set_activation_policy(policy) {
            log::warn!("[preview] activation policy not changed (float={float}): {error}");
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, float);
}

/// While a session is open, note each app the user goes to (macOS).
pub fn watch_front_app<R: Runtime>(app: &AppHandle<R>) {
    #[cfg(target_os = "macos")]
    {
        use std::ptr::NonNull;

        use block2::RcBlock;
        use objc2_app_kit::{NSWorkspace, NSWorkspaceDidActivateApplicationNotification};
        use objc2_foundation::NSNotification;

        let app = app.clone();
        let block = RcBlock::new(move |_: NonNull<NSNotification>| {
            if let Some(pid) = crate::macos_window::frontmost_other_app() {
                super::session::on_other_app_activated(&app, pid);
            }
        });
        let center = NSWorkspace::sharedWorkspace().notificationCenter();
        // SAFETY: AppKit's notification-name constant; no object filter and no
        // queue, so the block runs on the posting thread, NSWorkspace's main
        // thread. It only clones an `AppHandle`, which is Send.
        let token = unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(NSWorkspaceDidActivateApplicationNotification),
                None,
                None,
                &block,
            )
        };
        // Lives as long as the app; nothing ever removes it.
        std::mem::forget(token);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// The app the user was in when the preview opened, if not this one — on
/// macOS, where closing hands focus back to it rather than to the main window.
pub(super) fn app_in_front() -> Option<i32> {
    #[cfg(target_os = "macos")]
    return crate::macos_window::frontmost_other_app();
    #[cfg(not(target_os = "macos"))]
    None
}

/// The bar, on the lit screen where the user left it there. Transparent, for its
/// corners alone: the window is as large as the bar, so nothing beside it is hit.
/// It comes up without the focus and takes it with a press.
pub(super) fn build_popup<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    display: &DisplayInfoPayload,
    bar: &Bar,
) -> Result<WebviewWindow<R>, String> {
    let zoom = shell_state::persisted(app).map_or(1.0, |state| state.ui_zoom());
    let size = bar::first_size(bar.open);
    let builder =
        WebviewWindowBuilder::new(app, label, WebviewUrl::App(PathBuf::from("index.html")))
            .title("LumaSync")
            .inner_size(size.width, size.height)
            .decorations(false)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .shadow(false)
            .transparent(true)
            // A press on it while another program is in front is a press, not only a way here.
            .accept_first_mouse(true)
            .focused(false)
            .visible(!SHOW_AFTER_ELEVATING);
    // Set before the first show, unlike the twin's.
    #[cfg(target_os = "windows")]
    let builder = builder.content_protected(super::exclusion::supported());
    let window = builder
        .build()
        .map_err(|error| format!("could not create the bar: {error}"))?;
    bar.put_on(app, &window, display);

    if zoom != 1.0 {
        if let Err(error) = window.set_zoom(zoom) {
            log::warn!("[ui-zoom] the preview's bar was not zoomed: {error}");
        }
    }

    #[cfg(target_os = "macos")]
    crate::macos_window::elevate_overlay_window(&window);
    super::exclusion::protect(&window);
    if SHOW_AFTER_ELEVATING {
        show_page_over_others(&window)
            .map_err(|error| format!("could not show the bar: {error}"))?;
    }
    Ok(window)
}

/// Settings → Interface size, on the bar: its window grows with it. The main window
/// zooms itself, inside the content fade that hides the reflow (`useUIMode`); zooming
/// it from here too reflowed the visible page a moment before or after that. Off the
/// store's lock, since a window call there would wait on the main thread while holding
/// it. The value is read when the task runs, not passed in: tasks from quick
/// changes (⌘+ held) may run in any order, and whichever runs last applies the
/// latest.
pub fn apply_ui_zoom_later<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { bar::follow_zoom(&app) });
}
