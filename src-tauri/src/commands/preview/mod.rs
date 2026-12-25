//! The LED preview: one session that owns the bar and the twin over the
//! captured display.
//!
//! - `session` — the state and its commands; every way out goes through
//!   `end_session`.
//! - `windows` — how the bar, the twin and the scene are built.
//! - `bar` — where the bar stands, and whether it is open or small.
//! - `exclusion` — keeping them out of the live capture.
//! - `feed` — the twin's layout and frames.
//! - `lights` — what the bar says about the strip and Hue.
//! - `lamp_names` — the Hue lamps' names, for a twin with no strip.
//! - `scene` — the test scenes Ambilight captures, and the lights they borrow.

pub mod bar;
pub mod exclusion;
pub mod feed;
mod lamp_names;
pub mod lights;
pub mod scene;
pub mod session;
pub mod windows;

pub(crate) use scene::{choice_answered, choice_pressed, test_pressed};
pub use scene::{scene_superseded, SceneKind};
pub use session::{end_session, on_session_window_destroyed, PreviewSessionState};
pub(crate) use session::{follow_displays, toggle_from_tray};
#[cfg(test)]
pub use windows::LED_CONTROL_POPUP_LABEL_PREFIX;
pub use windows::{apply_ui_zoom_later, is_preview_window, watch_front_app};
