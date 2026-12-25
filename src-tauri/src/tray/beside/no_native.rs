//! Only Windows opens the window beside its icon, so only Windows has anything to put back.

use std::time::Duration;

use tauri::{Runtime, WebviewWindow};

use super::place::{Rect, Screen};

/// There never is one.
pub(super) enum Before {}

pub(super) fn before<R: Runtime>(_window: &WebviewWindow<R>) -> Option<Before> {
    None
}

pub(super) fn put_back<R: Runtime>(_window: &WebviewWindow<R>, _before: &Before, _on_screen: bool) {
}

pub(super) fn place<R: Runtime>(
    _window: &WebviewWindow<R>,
    at: (i32, i32),
    _size: (u32, u32),
) -> (i32, i32) {
    at
}

pub(super) fn flyout_over(_icon: (i32, i32), _screen: &Screen) -> Option<Rect> {
    None
}

pub(super) fn double_click_time() -> Duration {
    Duration::from_millis(500)
}
