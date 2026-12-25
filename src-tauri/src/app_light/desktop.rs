//! What the rule needs to know of the desktop, the same on every system. No title of a window is read
//! anywhere in here, and nothing that names an app is logged.

use serde::Serialize;

use super::key::{AppKey, Private};

/// A window as the system numbers it. The process goes with it, since a number is given out again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct WindowId {
    pub handle: u64,
    pub process: u32,
}

/// A window that is open now. A minimised one is, one that went to the tray is not.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Seen {
    pub window: WindowId,
    /// `None` where the app cannot be told apart from others.
    pub key: Option<AppKey>,
    pub full_screen: bool,
}

/// How an open window stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stands {
    Normal,
    FullScreen,
    /// Put aside, whatever it was before: minimised, or on a Mac on a space that is not shown.
    Aside,
}

/// One system's desktop, used from the thread that made it.
pub trait Desktop {
    /// Calls `heard` when another app may have come to the front, until this is dropped.
    fn listen(&mut self, heard: Box<dyn Fn() + Send>) -> Result<(), String>;
    /// The window in front. `None` for LumaSync's own, the desktop and the lock screen.
    fn front(&mut self) -> Option<Seen>;
    /// Every open window but LumaSync's, last used first.
    fn open_windows(&mut self) -> Vec<Seen>;
    /// `None` once that window is closed.
    fn still_open(&mut self, window: WindowId) -> Option<Stands>;
}

/// `OpenApp` in `src/shared/contracts/appLight.ts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenApp {
    #[serde(rename = "match")]
    pub key: AppKey,
    pub name: Private,
}

impl OpenApp {
    pub fn new(key: AppKey, name: impl Into<String>) -> Self {
        Self {
            key,
            name: Private::new(name),
        }
    }
}

/// `OpenAppList` in the same contract.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenAppList {
    pub supported: bool,
    pub apps: Vec<OpenApp>,
}

impl OpenAppList {
    /// From the open windows, last used first: each app once, under the name `name` finds for it.
    pub fn of<W>(windows: Vec<(AppKey, W)>, mut name: impl FnMut(&AppKey, W) -> String) -> Self {
        let mut apps: Vec<OpenApp> = Vec::new();
        for (key, window) in windows {
            if !apps.iter().any(|app| app.key == key) {
                let name = name(&key, window);
                apps.push(OpenApp::new(key, name));
            }
        }
        Self {
            supported: true,
            apps,
        }
    }
}
