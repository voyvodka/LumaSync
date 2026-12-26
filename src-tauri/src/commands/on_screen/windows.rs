//! The windows of what is set on the screen. Both load `index.html`; `src/main.tsx` routes by label.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindow};

use crate::commands::displays::DisplayInfoPayload;
use crate::commands::overlay_window::{
    build_transparent_overlay, place_on_display, Clicks, OverlaySpec,
};
use crate::commands::window_visibility::{raise_over_others, show_page_over_others};

/// Mirrors `ON_SCREEN_LABEL_PREFIX` in `src/shared/contracts/onScreen.ts`.
/// Both labels end in a counter, never given to a second window: a label stays
/// reserved until its destroy completes (see overlay_window.rs
/// `OVERLAY_LABEL_COUNTER`), and a destroyed window's late `Destroyed` must not
/// be mistaken for the next session's. A kept window keeps its label from one
/// session to the next.
pub const ON_SCREEN_LABEL_PREFIX: &str = "on-screen-area-";

/// Mirrors `ON_SCREEN_PICTURE_LABEL_PREFIX` in `src/shared/contracts/onScreen.ts`.
pub const ON_SCREEN_PICTURE_LABEL_PREFIX: &str = "on-screen-picture-";

static LABEL_COUNTER: AtomicU64 = AtomicU64::new(0);

/// macOS places a window in a Space when it is first shown. Shown before
/// `elevate_overlay_window` gives it `CanJoinAllSpaces | FullScreenAuxiliary`,
/// it lands on the desktop, not over a full-screen app; so there both windows
/// are built hidden and shown once elevated.
const SHOW_AFTER_ELEVATING: bool = cfg!(target_os = "macos");

fn next_label(prefix: &str) -> String {
    let seq = LABEL_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}{seq}")
}

pub(super) fn next_overlay_label() -> String {
    next_label(ON_SCREEN_LABEL_PREFIX)
}

pub(super) fn next_picture_label() -> String {
    next_label(ON_SCREEN_PICTURE_LABEL_PREFIX)
}

pub fn is_on_screen_window(label: &str) -> bool {
    label.starts_with(ON_SCREEN_LABEL_PREFIX) || label.starts_with(ON_SCREEN_PICTURE_LABEL_PREFIX)
}

fn build<R: Runtime>(
    app: &AppHandle<R>,
    display: &DisplayInfoPayload,
    label: &str,
    clicks: Clicks,
) -> Result<WebviewWindow<R>, String> {
    let window = build_transparent_overlay(
        app,
        display,
        OverlaySpec {
            label,
            url: WebviewUrl::App(PathBuf::from("index.html")),
            title: "LumaSync",
            init_script: None,
            visible: !SHOW_AFTER_ELEVATING,
            clicks,
        },
    )?;
    #[cfg(target_os = "macos")]
    crate::macos_window::elevate_overlay_window(&window);
    Ok(window)
}

fn show_built<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    if SHOW_AFTER_ELEVATING {
        show_page_over_others(window).map_err(|error| format!("could not show it: {error}"))?;
    }
    Ok(())
}

/// The overlay over `display`: it takes the clicks, the keys and the focus, and is kept out of the capture.
pub(super) fn build_overlay<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    display: &DisplayInfoPayload,
) -> Result<(), String> {
    let window = build(app, display, label, Clicks::WithFocus)?;
    super::exclusion::protect(&window);
    show_built(&window)
}

/// The window of the app's own pictures, under the overlay, its page drawing opaque. Never kept out of the
/// capture: lighting the lamps from it is the point. Answers the window number the capture filter excepts it by
/// (macOS).
pub(super) fn build_picture<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    display: &DisplayInfoPayload,
) -> Result<Option<u32>, String> {
    let window = build(app, display, label, Clicks::PassThrough)?;
    show_built(&window)?;
    Ok(picture_window_number(&window))
}

/// A kept window, moved onto `display` and loaded afresh so it reads the session it now belongs to. Kept rather
/// than rebuilt: a destroyed webview window stays in memory for the life of the process (tao keeps its
/// NSWindow on macOS), so a new one per session grew without end.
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

/// The window number the capture filter excepts the picture by (macOS).
pub(super) fn picture_window_number<R: Runtime>(window: &WebviewWindow<R>) -> Option<u32> {
    #[cfg(target_os = "macos")]
    return crate::macos_window::window_number(window);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        None
    }
}

/// The windows named, each over the one before it.
pub(super) fn raise_in_order<R: Runtime>(app: &AppHandle<R>, labels: &[String]) {
    for label in labels {
        if let Some(window) = app.get_webview_window(label) {
            raise_over_others(&window);
        }
    }
}
