//! What the app sets on the real screen: which part of the picture a lamp takes its colour from, and how late the
//! lights are.
//!
//! - `session` — the state and its commands; every way out goes through `end_session`.
//! - `windows` — how the overlay and the app's own pictures are built.
//! - `exclusion` — keeping the overlay out of the live capture.
//! - `scene` — what plays meanwhile, and the lights it borrows.
//! - `looks` — where a light is told to look, live and saved.
//! - `delay` — how long the lights are held back, live and saved.
//! - `strip` — a strip that is set up by pressing where its LEDs are.
//! - `colours` — the lamps' colours, for the overlay.

pub mod colours;
pub mod delay;
pub mod exclusion;
pub mod looks;
pub mod scene;
pub mod session;
pub mod strip;
pub mod windows;

pub use scene::SceneKind;
pub(crate) use scene::{choice_answered, choice_pressed, scene_superseded, test_pressed};
pub(crate) use session::{end_if_on, follow_displays, hue_is_gone, strip_test_is_over, EndedBy};
pub use session::{end_session, focus_moved, on_session_window_destroyed, OnScreenState};
pub use windows::is_on_screen_window;
