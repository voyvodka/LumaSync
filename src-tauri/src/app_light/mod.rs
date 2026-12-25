//! The light of an app: a listed game or player starts its light once it is in front, and the light
//! ends when the app closes. docs/architecture/app-light.md
//!
//! `rule` decides, `watch` runs it, and the one of `windows`, `macos` and `x11` that fits tells what is
//! on the desktop. What is done to the lights is behind `watch::Lights`.

pub mod desktop;
pub mod key;
pub mod rule;
pub mod saved;
pub mod watch;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "linux")]
mod x11;

use std::sync::Arc;

#[cfg(target_os = "macos")]
use self::macos as system;
#[cfg(target_os = "windows")]
use self::windows as system;
#[cfg(target_os = "linux")]
use self::x11 as system;

/// Over this system's desktop. Nothing runs until rules are set.
pub fn start(lights: Arc<dyn watch::Lights>) -> watch::AppLights {
    watch::AppLights::new(lights, Box::new(|| Box::new(system::SystemDesktop::new())))
}

/// The apps with a window open now, for the list a new entry is picked from. Takes tens of milliseconds, so
/// off the main thread.
pub fn open_apps() -> desktop::OpenAppList {
    system::open_apps()
}
