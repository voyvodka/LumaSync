//! The desktop as macOS tells it: the app in front from the workspace, its windows from the window
//! server, which gives owner, place and number of each without a permission. Its titles would need
//! one, and are not asked for.
//!
//! Written without a Mac at hand. What has to be tried on one is in docs/architecture/app-light.md.

use std::ptr::NonNull;

use block2::RcBlock;
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::{NSObjectProtocol, ProtocolObject};
use objc2_app_kit::{
    NSApplicationActivationPolicy, NSRunningApplication, NSWorkspace,
    NSWorkspaceDidActivateApplicationNotification,
};
use objc2_core_foundation::{
    CFArray, CFBoolean, CFDictionary, CFNumber, CFRetained, CFString, CFType, CGRect,
};
use objc2_core_graphics::{
    kCGWindowAlpha, kCGWindowBounds, kCGWindowIsOnscreen, kCGWindowLayer, kCGWindowNumber,
    kCGWindowOwnerPID, CGDisplayBounds, CGError, CGGetActiveDisplayList,
    CGRectMakeWithDictionaryRepresentation, CGWindowListCopyWindowInfo, CGWindowListOption,
};
use objc2_foundation::NSNotification;

use super::desktop::{Desktop, OpenAppList, Seen, Stands, WindowId};
use super::key::AppKey;

type Info = CFDictionary<CFString, CFType>;

pub fn open_apps() -> OpenAppList {
    autoreleasepool(|_| {
        let own = std::process::id();
        let mut apps: Vec<(AppKey, String)> = Vec::new();
        let mut seen = Vec::new();
        for window in windows() {
            if window.process == own || seen.contains(&window.process) {
                continue;
            }
            seen.push(window.process);
            let Some(app) = app_of(window.process) else {
                continue;
            };
            // Agents and helpers have windows too, and are no apps to the user.
            if app.activationPolicy() != NSApplicationActivationPolicy::Regular {
                continue;
            }
            if let (Some(key), Some(name)) = (key_of(&app), app.localizedName()) {
                apps.push((key, name.to_string()));
            }
        }
        OpenAppList::of(apps, |_, name| name)
    })
}

pub struct SystemDesktop {
    own_process: u32,
    listener: Option<Listener>,
}

impl SystemDesktop {
    pub fn new() -> Self {
        Self {
            own_process: std::process::id(),
            listener: None,
        }
    }
}

impl Desktop for SystemDesktop {
    fn listen(&mut self, heard: Box<dyn Fn() + Send>) -> Result<(), String> {
        self.listener = Some(Listener::begin(heard));
        Ok(())
    }

    fn front(&mut self) -> Option<Seen> {
        autoreleasepool(|_| {
            let app = NSWorkspace::sharedWorkspace().frontmostApplication()?;
            let process = u32::try_from(app.processIdentifier()).ok()?;
            if process == self.own_process {
                return None;
            }
            // An app stays in front after its last window is closed, and is then not open.
            let window = windows()
                .into_iter()
                .find(|window| window.process == process)?;
            Some(Seen {
                full_screen: window.is_full_screen(),
                window: window.id(),
                key: key_of(&app),
            })
        })
    }

    fn open_windows(&mut self) -> Vec<Seen> {
        autoreleasepool(|_| {
            windows()
                .into_iter()
                .filter(|window| window.process != self.own_process)
                .map(|window| Seen {
                    full_screen: window.is_full_screen(),
                    window: window.id(),
                    key: app_of(window.process).and_then(|app| key_of(&app)),
                })
                .collect()
        })
    }

    fn still_open(&mut self, window: WindowId) -> Option<Stands> {
        autoreleasepool(|_| {
            windows()
                .into_iter()
                .find(|open| open.id() == window)
                .map(|open| match open.is_full_screen() {
                    _ if !open.on_screen => Stands::Aside,
                    true => Stands::FullScreen,
                    false => Stands::Normal,
                })
        })
    }
}

fn app_of(process: u32) -> Option<Retained<NSRunningApplication>> {
    let process = i32::try_from(process).ok()?;
    NSRunningApplication::runningApplicationWithProcessIdentifier(process)
}

fn key_of(app: &NSRunningApplication) -> Option<AppKey> {
    match app.bundleIdentifier() {
        Some(id) => Some(AppKey::app_id(id.to_string())),
        None => AppKey::file(&app.executableURL()?.path()?.to_string()),
    }
}

struct Window {
    number: u64,
    process: u32,
    bounds: CGRect,
    on_screen: bool,
}

impl Window {
    fn id(&self) -> WindowId {
        WindowId {
            handle: self.number,
            process: self.process,
        }
    }

    fn is_full_screen(&self) -> bool {
        self.on_screen && displays().contains(&self.bounds)
    }

    /// `None` for one that is no app's: a menu, the Dock, a panel that floats over everything, or one
    /// that shows nothing.
    fn read(info: &Info) -> Option<Self> {
        // SAFETY: the window server's own names for its fields, constants of the framework.
        let (number, process, layer, alpha, bounds, on_screen) = unsafe {
            (
                kCGWindowNumber,
                kCGWindowOwnerPID,
                kCGWindowLayer,
                kCGWindowAlpha,
                kCGWindowBounds,
                kCGWindowIsOnscreen,
            )
        };
        let whole = |key: &CFString| info.get(key)?.downcast::<CFNumber>().ok()?.as_i64();
        if whole(layer)? != 0 {
            return None;
        }
        let shown = info.get(alpha)?.downcast::<CFNumber>().ok()?.as_f64()?;
        let place = info.get(bounds)?.downcast::<CFDictionary>().ok()?;
        let mut rect = CGRect::default();
        // SAFETY: the dictionary the window server made of a rectangle, and the address of one.
        let known = unsafe { CGRectMakeWithDictionaryRepresentation(Some(&place), &mut rect) };
        if shown <= 0.0 || !known || rect.size.width < 2.0 || rect.size.height < 2.0 {
            return None;
        }
        Some(Self {
            number: u64::try_from(whole(number)?).ok()?,
            process: u32::try_from(whole(process)?).ok()?,
            bounds: rect,
            on_screen: info
                .get(on_screen)
                .and_then(|value| value.downcast::<CFBoolean>().ok())
                .is_some_and(|value| value.as_bool()),
        })
    }
}

/// Every window of an app, those on the screen first and from the front one back. A minimised window is
/// in the list and not on the screen, and so is one an app closed and kept: such an app counts as open
/// until it quits.
fn windows() -> Vec<Window> {
    let list = |which: CGWindowListOption| -> Vec<Window> {
        let which = which | CGWindowListOption::ExcludeDesktopElements;
        let Some(list) = CGWindowListCopyWindowInfo(which, 0) else {
            return Vec::new();
        };
        // SAFETY: the window server documents an array of dictionaries with text for keys.
        let list: CFRetained<CFArray<Info>> = unsafe { CFRetained::cast_unchecked(list) };
        list.iter().filter_map(|info| Window::read(&info)).collect()
    };
    let mut windows = list(CGWindowListOption::OptionOnScreenOnly);
    let others = list(CGWindowListOption::OptionAll);
    windows.extend(others.into_iter().filter(|window| !window.on_screen));
    windows
}

fn displays() -> Vec<CGRect> {
    let mut ids = [0_u32; 16];
    let mut count = 0;
    // SAFETY: the length is the buffer's, and the count comes back.
    let told = unsafe { CGGetActiveDisplayList(ids.len() as u32, ids.as_mut_ptr(), &mut count) };
    if told != CGError::Success {
        return Vec::new();
    }
    ids[..count as usize]
        .iter()
        .map(|id| CGDisplayBounds(*id))
        .collect()
}

/// Hears of every app that comes to the front, on the main thread.
struct Listener {
    token: Retained<ProtocolObject<dyn NSObjectProtocol>>,
}

impl Listener {
    fn begin(heard: Box<dyn Fn() + Send>) -> Self {
        let center = NSWorkspace::sharedWorkspace().notificationCenter();
        let block = RcBlock::new(move |_: NonNull<NSNotification>| heard());
        // SAFETY: the name is AppKit's own constant; no object filter and no queue, so the block runs on
        // the posting thread, and what it calls is `Send`.
        let token = unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(NSWorkspaceDidActivateApplicationNotification),
                None,
                None,
                &block,
            )
        };
        Self { token }
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        let center = NSWorkspace::sharedWorkspace().notificationCenter();
        // SAFETY: the token this centre gave.
        unsafe { center.removeObserver(self.token.as_ref()) };
    }
}
