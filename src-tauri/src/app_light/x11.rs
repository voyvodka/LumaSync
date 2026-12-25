//! The desktop as an X11 window manager tells it, by the EWMH properties on the root window. Wayland
//! tells no program which app is in front, so there the feature is not offered.
//!
//! Written without a Linux desktop at hand. docs/architecture/app-light.md

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;

use xcb::{x, Connection, Xid, XidNew};

use super::desktop::{Desktop, OpenAppList, Seen, Stands, WindowId};
use super::key::AppKey;

pub fn open_apps() -> OpenAppList {
    let Some(server) = Server::connect() else {
        return OpenAppList::default();
    };
    let own = std::process::id();
    let windows = server
        .client_list()
        .into_iter()
        .filter_map(|window| server.app_window(window, own))
        .filter_map(|window| {
            let class = server.class(window)?;
            Some((AppKey::app_id(class.clone()), class))
        })
        .collect();
    OpenAppList::of(windows, |_, class| class)
}

pub struct SystemDesktop {
    server: Option<Server>,
    own_process: u32,
    listener: Option<Listener>,
}

impl SystemDesktop {
    pub fn new() -> Self {
        Self {
            server: Server::connect(),
            own_process: std::process::id(),
            listener: None,
        }
    }

    fn seen(&self, window: x::Window) -> Option<Seen> {
        let server = self.server.as_ref()?;
        let window = server.app_window(window, self.own_process)?;
        Some(Seen {
            window: server.id_of(window),
            key: server.class(window).map(AppKey::app_id),
            full_screen: server.is_full_screen(window),
        })
    }
}

impl Desktop for SystemDesktop {
    fn listen(&mut self, heard: Box<dyn Fn() + Send>) -> Result<(), String> {
        if self.server.is_none() {
            return Err("only an X11 session tells".into());
        }
        self.listener = Some(Listener::begin(heard).map_err(|error| error.to_string())?);
        Ok(())
    }

    fn front(&mut self) -> Option<Seen> {
        let window = self.server.as_ref()?.active_window()?;
        self.seen(window)
    }

    fn open_windows(&mut self) -> Vec<Seen> {
        let windows = self.server.as_ref().map(Server::client_list);
        windows
            .unwrap_or_default()
            .into_iter()
            .filter_map(|window| self.seen(window))
            .collect()
    }

    /// The window manager lists a minimised window, and not one that is withdrawn into the tray.
    fn still_open(&mut self, window: WindowId) -> Option<Stands> {
        let server = self.server.as_ref()?;
        let open = server
            .client_list()
            .into_iter()
            .find(|open| u64::from(open.resource_id()) == window.handle)?;
        (server.id_of(open) == window).then(|| {
            if server.is_hidden(open) {
                Stands::Aside
            } else if server.is_full_screen(open) {
                Stands::FullScreen
            } else {
                Stands::Normal
            }
        })
    }
}

struct Server {
    connection: Connection,
    root: x::Window,
    active_window: x::Atom,
    client_list: x::Atom,
    process: x::Atom,
    state: x::Atom,
    full_screen: x::Atom,
    hidden: x::Atom,
    kind: x::Atom,
    not_of_an_app: [x::Atom; 2],
}

impl Server {
    /// `None` in a Wayland session, where X11 knows of some windows only and of no app in front.
    fn connect() -> Option<Self> {
        let session = std::env::var("XDG_SESSION_TYPE").unwrap_or_default();
        if session == "wayland" || std::env::var_os("WAYLAND_DISPLAY").is_some() {
            return None;
        }
        Self::open()
            .inspect_err(|error| log::warn!("[app-light] X11 is not there: {error}"))
            .ok()
            .flatten()
    }

    fn open() -> xcb::Result<Option<Self>> {
        let (connection, screen) = Connection::connect(None)?;
        let root = connection
            .get_setup()
            .roots()
            .nth(usize::try_from(screen).unwrap_or_default())
            .map(|screen| screen.root());
        let Some(root) = root else {
            return Ok(None);
        };
        let atom = |name: &[u8]| -> xcb::Result<x::Atom> {
            let asked = connection.send_request(&x::InternAtom {
                only_if_exists: false,
                name,
            });
            Ok(connection.wait_for_reply(asked)?.atom())
        };
        let server = Self {
            active_window: atom(b"_NET_ACTIVE_WINDOW")?,
            client_list: atom(b"_NET_CLIENT_LIST_STACKING")?,
            process: atom(b"_NET_WM_PID")?,
            state: atom(b"_NET_WM_STATE")?,
            full_screen: atom(b"_NET_WM_STATE_FULLSCREEN")?,
            hidden: atom(b"_NET_WM_STATE_HIDDEN")?,
            kind: atom(b"_NET_WM_WINDOW_TYPE")?,
            not_of_an_app: [
                atom(b"_NET_WM_WINDOW_TYPE_DESKTOP")?,
                atom(b"_NET_WM_WINDOW_TYPE_DOCK")?,
            ],
            root,
            connection,
        };
        Ok(Some(server))
    }

    fn property(&self, window: x::Window, property: x::Atom) -> Option<x::GetPropertyReply> {
        let asked = self.connection.send_request(&x::GetProperty {
            delete: false,
            window,
            property,
            r#type: x::ATOM_ANY,
            long_offset: 0,
            long_length: 4_096,
        });
        // A window that is gone by now is an error, and has no property either.
        self.connection.wait_for_reply(asked).ok()
    }

    fn numbers(&self, window: x::Window, property: x::Atom) -> Vec<u32> {
        self.property(window, property)
            .filter(|reply| reply.format() == 32)
            .map(|reply| reply.value::<u32>().to_vec())
            .unwrap_or_default()
    }

    fn active_window(&self) -> Option<x::Window> {
        let window = *self.numbers(self.root, self.active_window).first()?;
        (window != 0).then(|| x::Window::new(window))
    }

    /// Of every app, from the top one down.
    fn client_list(&self) -> Vec<x::Window> {
        self.numbers(self.root, self.client_list)
            .into_iter()
            .rev()
            .map(x::Window::new)
            .collect()
    }

    fn id_of(&self, window: x::Window) -> WindowId {
        WindowId {
            handle: window.resource_id().into(),
            process: self
                .numbers(window, self.process)
                .first()
                .copied()
                .unwrap_or_default(),
        }
    }

    /// `None` for LumaSync's own, the desktop and the panels.
    fn app_window(&self, window: x::Window, own_process: u32) -> Option<x::Window> {
        let is_own = self.id_of(window).process == own_process;
        let kinds = self.numbers(window, self.kind);
        let is_no_app = self
            .not_of_an_app
            .iter()
            .any(|kind| kinds.contains(&kind.resource_id()));
        (!is_own && !is_no_app).then_some(window)
    }

    fn is_hidden(&self, window: x::Window) -> bool {
        let states = self.numbers(window, self.state);
        states.contains(&self.hidden.resource_id())
    }

    fn is_full_screen(&self, window: x::Window) -> bool {
        let states = self.numbers(window, self.state);
        states.contains(&self.full_screen.resource_id())
            && !states.contains(&self.hidden.resource_id())
    }

    /// The second of the two texts in `WM_CLASS`: the first can be a window's own.
    fn class(&self, window: x::Window) -> Option<String> {
        let reply = self.property(window, x::ATOM_WM_CLASS)?;
        if reply.format() != 8 {
            return None;
        }
        let class = reply.value::<u8>().split(|byte| *byte == 0).nth(1)?;
        Some(String::from_utf8_lossy(class).trim().to_string()).filter(|class| !class.is_empty())
    }
}

/// Waits on a connection of its own for the window manager to name another active window.
struct Listener {
    connection: Arc<Connection>,
    /// Unmapped. A change of a property on it wakes the thread to end.
    own_window: x::Window,
    over: Arc<AtomicBool>,
    running: Option<JoinHandle<()>>,
}

impl Listener {
    fn begin(heard: Box<dyn Fn() + Send>) -> Result<Self, xcb::Error> {
        let (connection, screen) = Connection::connect(None)?;
        let root = connection
            .get_setup()
            .roots()
            .nth(usize::try_from(screen).unwrap_or_default())
            .map(|screen| screen.root())
            .ok_or(xcb::ConnError::ClosedInvalidScreen)?;
        let asked = connection.send_request(&x::InternAtom {
            only_if_exists: false,
            name: b"_NET_ACTIVE_WINDOW",
        });
        let active_window = connection.wait_for_reply(asked)?.atom();
        connection.send_and_check_request(&x::ChangeWindowAttributes {
            window: root,
            value_list: &[x::Cw::EventMask(x::EventMask::PROPERTY_CHANGE)],
        })?;
        let own_window = connection.generate_id();
        connection.send_and_check_request(&x::CreateWindow {
            depth: 0,
            wid: own_window,
            parent: root,
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            border_width: 0,
            class: x::WindowClass::InputOnly,
            visual: x::COPY_FROM_PARENT,
            value_list: &[x::Cw::EventMask(x::EventMask::PROPERTY_CHANGE)],
        })?;
        let connection = Arc::new(connection);
        let over = Arc::new(AtomicBool::new(false));
        let running = std::thread::Builder::new()
            .name("app-light-front".into())
            .spawn({
                let (connection, over) = (Arc::clone(&connection), Arc::clone(&over));
                move || loop {
                    match connection.wait_for_event() {
                        _ if over.load(Ordering::SeqCst) => return,
                        Ok(xcb::Event::X(x::Event::PropertyNotify(change))) => {
                            if change.atom() == active_window {
                                heard();
                            }
                        }
                        Ok(_) | Err(xcb::Error::Protocol(_)) => {}
                        Err(error) => {
                            log::warn!("[app-light] X11 tells no more: {error}");
                            return;
                        }
                    }
                }
            })
            .inspect_err(|error| log::warn!("[app-light] could not start its thread: {error}"))
            .ok();
        Ok(Self {
            connection,
            own_window,
            over,
            running,
        })
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.over.store(true, Ordering::SeqCst);
        let woken = self.connection.send_and_check_request(&x::ChangeProperty {
            mode: x::PropMode::Replace,
            window: self.own_window,
            property: x::ATOM_WM_NAME,
            r#type: x::ATOM_STRING,
            data: b"over",
        });
        // With the connection lost the thread has ended by itself.
        if let (Ok(()), Some(running)) = (woken, self.running.take()) {
            let _ = running.join();
        }
    }
}
