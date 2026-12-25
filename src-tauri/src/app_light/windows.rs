//! The desktop as Windows tells it. A process is opened with the right to read its name and nothing
//! more, and a window is asked for its app id, class, place and style, never for its title.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ptr::null_mut;
use std::sync::mpsc;
use std::thread::JoinHandle;

use windows::core::{GUID, HSTRING, PWSTR};
use windows::Win32::Foundation::PROPERTYKEY;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_MULTITHREADED,
};
use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow};
use windows::Win32::UI::Shell::{
    IShellItem, IVirtualDesktopManager, SHCreateItemFromParsingName, VirtualDesktopManager,
    SIGDN_NORMALDISPLAY,
};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, RECT};
use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWM_CLOAKED_APP};
use windows_sys::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows_sys::Win32::Storage::FileSystem::{
    GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
};
use windows_sys::Win32::Storage::Packaging::Appx::{
    GetApplicationUserModelId, GetPackageFamilyName,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcessId, GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetAncestor, GetClassNameW, GetForegroundWindow, GetMessageW, GetWindowLongW,
    GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible, IsZoomed, PeekMessageW,
    PostThreadMessageW, EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZEEND, GA_ROOTOWNER,
    GWL_EXSTYLE, GWL_STYLE, MSG, PM_NOREMOVE, WINEVENT_OUTOFCONTEXT, WM_QUIT, WS_CAPTION,
    WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_THICKFRAME,
};

use super::desktop::{Desktop, OpenAppList, Seen, Stands, WindowId};
use super::key::AppKey;

/// `PKEY_AppUserModel_ID`.
const APP_ID: PROPERTYKEY = PROPERTYKEY {
    fmtid: GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3),
    pid: 5,
};

/// The window around a Store app. Its process is the same for all of them.
const STORE_FRAME: &str = "ApplicationFrameWindow";

/// The desktop, the taskbars, and what Windows itself draws over them, such as the Start menu.
const OF_WINDOWS: [&str; 5] = [
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "Windows.UI.Core.CoreWindow",
];

pub fn open_apps() -> OpenAppList {
    let desktop = SystemDesktop::new();
    let mut processes = HashMap::new();
    let windows = desktop
        .windows()
        .into_iter()
        .filter_map(|(window, id)| {
            let process = processes
                .entry(id.process)
                .or_insert_with(|| Process::of(id.process));
            let key = key_of(window, process.as_ref())?;
            Some((key, process.clone()))
        })
        .collect();
    OpenAppList::of(windows, |key, process| name_of(key, process.as_ref()))
}

pub struct SystemDesktop {
    own_process: u32,
    listener: Option<Listener>,
    virtual_desktops: Option<IVirtualDesktopManager>,
    /// Last, so it outlives every interface above.
    _com: Com,
}

impl SystemDesktop {
    pub fn new() -> Self {
        let com = Com::begin();
        // SAFETY: COM is up on this thread, and the interface stays on it.
        let virtual_desktops =
            unsafe { CoCreateInstance(&VirtualDesktopManager, None, CLSCTX_INPROC_SERVER) }.ok();
        Self {
            // SAFETY: no arguments, cannot fail.
            own_process: unsafe { GetCurrentProcessId() },
            listener: None,
            virtual_desktops,
            _com: com,
        }
    }

    /// Every open window of an app, from the top one down.
    fn windows(&self) -> Vec<(HWND, WindowId)> {
        unsafe extern "system" fn collect(window: HWND, windows: LPARAM) -> i32 {
            // SAFETY: the address of the vector below, which outlives the call that hands it in.
            unsafe { (*(windows as *mut Vec<HWND>)).push(window) };
            1
        }
        let mut windows: Vec<HWND> = Vec::with_capacity(512);
        // SAFETY: the callback is done with the vector when the call returns.
        unsafe { EnumWindows(Some(collect), &raw mut windows as LPARAM) };
        windows
            .into_iter()
            .filter_map(|window| Some((window, self.app_window(window)?)))
            .collect()
    }

    /// `None` for a window that is closed, hidden, LumaSync's own, or none of an app.
    fn app_window(&self, window: HWND) -> Option<WindowId> {
        // SAFETY: each of these takes any window handle, one that is gone too, and says no.
        unsafe {
            if IsWindowVisible(window) == 0 {
                return None;
            }
            let mut process = 0;
            GetWindowThreadProcessId(window, &mut process);
            if process == 0 || process == self.own_process {
                return None;
            }
            let extended = GetWindowLongW(window, GWL_EXSTYLE) as u32;
            if extended & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) != 0
                && extended & WS_EX_APPWINDOW == 0
            {
                return None;
            }
            let has_size = rect_of(window)
                .is_some_and(|rect| rect.right > rect.left && rect.bottom > rect.top);
            if !has_size && IsIconic(window) == 0 {
                return None;
            }
            let class = class_of(window);
            if OF_WINDOWS.contains(&class.as_str()) || self.is_put_away(window, &class) {
                return None;
            }
            Some(WindowId {
                handle: window as usize as u64,
                process,
            })
        }
    }

    /// Visible by its own account and yet shown nowhere. A window on another virtual desktop looks the
    /// same and is open; what Windows keeps of a closed Store app is on none.
    fn is_put_away(&self, window: HWND, class: &str) -> bool {
        let mut cloaked = 0_u32;
        // SAFETY: the attribute is a DWORD, and the address is of one.
        let known = unsafe {
            DwmGetWindowAttribute(
                window,
                DWMWA_CLOAKED as u32,
                (&raw mut cloaked).cast(),
                size_of::<u32>() as u32,
            )
        };
        if known < 0 || cloaked == 0 {
            return false;
        }
        if cloaked & DWM_CLOAKED_APP != 0 {
            return true;
        }
        class == STORE_FRAME && !self.is_on_a_desktop(window)
    }

    fn is_on_a_desktop(&self, window: HWND) -> bool {
        self.virtual_desktops.as_ref().is_some_and(|desktops| {
            // SAFETY: any window handle, one that is gone is an error.
            unsafe { desktops.GetWindowDesktopId(windows::Win32::Foundation::HWND(window)) }
                .is_ok_and(|desktop| desktop != GUID::zeroed())
        })
    }
}

impl Desktop for SystemDesktop {
    fn listen(&mut self, heard: Box<dyn Fn() + Send>) -> Result<(), String> {
        self.listener = Some(Listener::begin(heard)?);
        Ok(())
    }

    fn front(&mut self) -> Option<Seen> {
        // SAFETY: no arguments; null while nothing is in front.
        let window = unsafe { GetForegroundWindow() };
        let id = self.app_window(window)?;
        Some(Seen {
            window: id,
            key: key_of(window, Process::of(id.process).as_ref()),
            full_screen: is_full_screen(window),
        })
    }

    fn open_windows(&mut self) -> Vec<Seen> {
        let mut processes = HashMap::new();
        self.windows()
            .into_iter()
            .map(|(window, id)| {
                let process = processes
                    .entry(id.process)
                    .or_insert_with(|| Process::of(id.process));
                Seen {
                    window: id,
                    key: key_of(window, process.as_ref()),
                    full_screen: is_full_screen(window),
                }
            })
            .collect()
    }

    fn still_open(&mut self, window: WindowId) -> Option<Stands> {
        let handle = window.handle as usize as HWND;
        (self.app_window(handle)? == window).then(|| {
            // SAFETY: any window handle.
            if unsafe { IsIconic(handle) } != 0 {
                Stands::Aside
            } else if is_full_screen(handle) {
                Stands::FullScreen
            } else {
                Stands::Normal
            }
        })
    }
}

fn rect_of(window: HWND) -> Option<RECT> {
    let mut rect = RECT::default();
    // SAFETY: any window handle, and the address of a RECT.
    (unsafe { GetWindowRect(window, &mut rect) } != 0).then_some(rect)
}

fn class_of(window: HWND) -> String {
    let mut class = [0_u16; 64];
    // SAFETY: the length is the buffer's.
    let length = unsafe { GetClassNameW(window, class.as_mut_ptr(), class.len() as i32) };
    String::from_utf16_lossy(&class[..usize::try_from(length).unwrap_or(0)])
}

/// The window covers its whole display. One that is only maximised can as well, where the taskbar
/// hides by itself, and still has its frame.
fn is_full_screen(window: HWND) -> bool {
    // SAFETY: each of these takes any window handle; the info says its own size first.
    unsafe {
        if IsIconic(window) != 0 {
            return false;
        }
        let style = GetWindowLongW(window, GWL_STYLE) as u32;
        let framed = style & WS_CAPTION == WS_CAPTION || style & WS_THICKFRAME != 0;
        if framed && IsZoomed(window) != 0 {
            return false;
        }
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..MONITORINFO::default()
        };
        let monitor = MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST);
        let Some(rect) = rect_of(window).filter(|_| GetMonitorInfoW(monitor, &mut info) != 0)
        else {
            return false;
        };
        let display = info.rcMonitor;
        rect.left <= display.left
            && rect.top <= display.top
            && rect.right >= display.right
            && rect.bottom >= display.bottom
    }
}

// --- What an app is known by ---

/// What a process says of the app it is.
#[derive(Clone)]
struct Process {
    path: String,
    /// The package it came in, and its app id in there.
    package: Option<(String, Option<String>)>,
}

impl Process {
    fn of(id: u32) -> Option<Self> {
        // SAFETY: the handle is closed below, on every way out.
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, id) };
        if handle.is_null() {
            return None;
        }
        let package = text_of(handle, GetPackageFamilyName)
            .map(|family| (family, text_of(handle, GetApplicationUserModelId)));
        let path = path_of(handle);
        // SAFETY: opened above and used by nobody else.
        unsafe { CloseHandle(handle) };
        Some(Self {
            path: path?,
            package,
        })
    }

    fn key(&self) -> Option<AppKey> {
        match &self.package {
            Some((family, _)) => AppKey::packaged(family, &self.path),
            None => AppKey::file(&self.path),
        }
    }
}

fn path_of(process: HANDLE) -> Option<String> {
    let mut path = vec![0_u16; 32_768];
    let mut length = path.len() as u32;
    // SAFETY: the length is the buffer's, and comes back as what was written.
    let told = unsafe { QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut length) };
    (told != 0).then(|| String::from_utf16_lossy(&path[..length as usize]))
}

/// `None` for a process that came in no package.
fn text_of(
    process: HANDLE,
    ask: unsafe extern "system" fn(HANDLE, *mut u32, *mut u16) -> u32,
) -> Option<String> {
    let mut text = [0_u16; 256];
    let mut length = text.len() as u32;
    // SAFETY: the length is the buffer's, and comes back with the closing zero.
    let failed = unsafe { ask(process, &mut length, text.as_mut_ptr()) };
    let written = (length as usize).checked_sub(1).filter(|_| failed == 0)?;
    Some(String::from_utf16_lossy(&text[..written]))
}

/// The window's own app id first: it tells apart what one program shows, a Store app in the shared
/// frame or a web app of the browser.
fn key_of(window: HWND, process: Option<&Process>) -> Option<AppKey> {
    // SAFETY: any window handle; null where it is gone.
    let owner = unsafe { GetAncestor(window, GA_ROOTOWNER) };
    let own_id = app_id_of(window)
        // A dialog says nothing, the window it belongs to does.
        .or_else(|| (owner != window).then(|| app_id_of(owner)).flatten());
    if let Some(id) = own_id {
        return Some(AppKey::app_id(id));
    }
    process?.key()
}

fn app_id_of(window: HWND) -> Option<String> {
    let window = windows::Win32::Foundation::HWND(window);
    // SAFETY: COM is up on this thread; the store and the value are let go of as they are dropped.
    let value = unsafe {
        let store: IPropertyStore = SHGetPropertyStoreForWindow(window).ok()?;
        store.GetValue(&APP_ID).ok()?
    };
    Some(value.to_string()).filter(|id| !id.trim().is_empty())
}

// --- What an app is called ---

/// What the Start menu calls it, else what the program calls itself, else the name of its file. A
/// program that runs others' apps would name itself, so there the id has to do.
fn name_of(key: &AppKey, process: Option<&Process>) -> String {
    let start_menu = match key {
        AppKey::AppId { app_id } => name_in_start_menu(app_id.as_str()),
        AppKey::Package { .. } => process
            .and_then(|process| process.package.as_ref()?.1.as_deref())
            .and_then(name_in_start_menu),
        AppKey::File { .. } => None,
    };
    let program = || {
        let path = &process?.path;
        AppKey::file(path)?;
        description_of(path).or_else(|| {
            let file = path.rsplit('\\').next()?;
            Some(file.strip_suffix(".exe").unwrap_or(file).to_string())
        })
    };
    start_menu.or_else(program).unwrap_or_else(|| match key {
        AppKey::AppId { app_id: name }
        | AppKey::Package { package: name }
        | AppKey::File { file: name, .. } => name.as_str().to_string(),
    })
}

fn name_in_start_menu(app_id: &str) -> Option<String> {
    let path = HSTRING::from(format!(r"shell:AppsFolder\{app_id}"));
    // SAFETY: COM is up on this thread, and the text is freed once it is read.
    let name = unsafe {
        let item: IShellItem = SHCreateItemFromParsingName(&path, None).ok()?;
        let text: PWSTR = item.GetDisplayName(SIGDN_NORMALDISPLAY).ok()?;
        let name = text.to_string().ok();
        CoTaskMemFree(Some(text.as_ptr().cast()));
        name
    };
    filled(name?)
}

/// `FileDescription` in the version block of the program's file.
fn description_of(path: &str) -> Option<String> {
    let path = HSTRING::from(path);
    // SAFETY: every size is the one Windows gave or the buffer's own, and what `VerQueryValueW` points
    // at lies in `block`, which lives until the end.
    unsafe {
        let size = GetFileVersionInfoSizeW(path.as_ptr(), null_mut());
        if size == 0 {
            return None;
        }
        // Read as numbers below, so laid out for them.
        let mut block = vec![0_u32; (size as usize).div_ceil(4)];
        if GetFileVersionInfoW(path.as_ptr(), 0, size, block.as_mut_ptr().cast()) == 0 {
            return None;
        }
        let ask = |what: &str| {
            let what = HSTRING::from(what);
            let (mut found, mut length) = (null_mut(), 0);
            let known = VerQueryValueW(
                block.as_ptr().cast(),
                what.as_ptr(),
                &mut found,
                &mut length,
            );
            (known != 0 && !found.is_null() && length > 0)
                .then_some((found.cast::<u16>(), length as usize))
        };
        // Pairs of a language and a code page, the program's first one first.
        let (language, _) = ask(r"\VarFileInfo\Translation").filter(|(_, bytes)| *bytes >= 4)?;
        let block_name = format!("{:04x}{:04x}", *language, *language.add(1));
        let (text, length) = ask(&format!(r"\StringFileInfo\{block_name}\FileDescription"))?;
        let text = std::slice::from_raw_parts(text, length);
        filled(String::from_utf16_lossy(text))
    }
}

fn filled(text: String) -> Option<String> {
    let text = text.trim_matches(|c: char| c.is_whitespace() || c == '\0');
    (!text.is_empty()).then(|| text.to_string())
}

// --- Who comes to the front ---

thread_local! {
    /// The hook takes no data along, and calls on the thread that set it.
    static HEARD: RefCell<Option<Box<dyn Fn() + Send>>> = const { RefCell::new(None) };
}

/// A thread that waits for Windows to say that another window is in front. It is woken by nothing
/// else.
struct Listener {
    thread: u32,
    running: Option<JoinHandle<()>>,
}

impl Listener {
    fn begin(heard: Box<dyn Fn() + Send>) -> Result<Self, String> {
        let (tell, told) = mpsc::channel();
        let running = std::thread::Builder::new()
            .name("app-light-front".into())
            .spawn(move || listen(heard, &tell))
            .map_err(|error| error.to_string())?;
        let thread = told
            .recv()
            .unwrap_or_else(|_| Err("its thread ended".into()))?;
        Ok(Self {
            thread,
            running: Some(running),
        })
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        // SAFETY: a thread that `listen` gave a queue before it told its id.
        unsafe { PostThreadMessageW(self.thread, WM_QUIT, 0, 0) };
        if let Some(running) = self.running.take() {
            let _ = running.join();
        }
    }
}

fn listen(heard: Box<dyn Fn() + Send>, tell: &mpsc::Sender<Result<u32, String>>) {
    unsafe extern "system" fn on_event(
        _: HWINEVENTHOOK,
        _: u32,
        _: HWND,
        _: i32,
        _: i32,
        _: u32,
        _: u32,
    ) {
        HEARD.with_borrow(|heard| {
            if let Some(heard) = heard {
                heard();
            }
        });
    }

    HEARD.set(Some(heard));
    // SAFETY: the hooks run no code in other programs, are set and taken back on this thread, and call
    // from the loop below alone.
    unsafe {
        let mut message: MSG = std::mem::zeroed();
        PeekMessageW(&mut message, null_mut(), 0, 0, PM_NOREMOVE);
        // A window that comes back from the taskbar can be in front without the first of them.
        let hooks = [EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZEEND].map(|event| {
            SetWinEventHook(
                event,
                event,
                null_mut(),
                Some(on_event),
                0,
                0,
                WINEVENT_OUTOFCONTEXT,
            )
        });
        let hears = hooks.iter().all(|hook| !hook.is_null());
        let _ = tell.send(if hears {
            Ok(GetCurrentThreadId())
        } else {
            Err("Windows refused the listener".into())
        });
        if hears {
            while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {}
        }
        for hook in hooks.into_iter().filter(|hook| !hook.is_null()) {
            UnhookWinEvent(hook);
        }
    }
    HEARD.set(None);
}

/// COM on this thread, for as long as it is held.
struct Com {
    began: bool,
}

impl Com {
    fn begin() -> Self {
        // SAFETY: balanced in `Drop`. A thread that has it in another mode keeps that one.
        let began = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
        Self { began }
    }
}

impl Drop for Com {
    fn drop(&mut self) {
        if self.began {
            // SAFETY: the other half of `begin`, on the same thread: the desktop is not `Send`.
            unsafe { CoUninitialize() };
        }
    }
}

#[cfg(test)]
mod tests;
