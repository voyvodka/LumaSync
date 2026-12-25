//! Whether this desktop shows tray icons at all. Windows and macOS always do; a plain GNOME does not,
//! and a window hidden there would be gone for good, with the lights still on. Asked when something
//! hangs on it, never polled, and off the main thread: each question waits for another process.

#[cfg(not(target_os = "linux"))]
pub(crate) fn shows_icons() -> bool {
    true
}

/// An icon is drawn by whoever hosts status notifiers, or by a system tray of the X server, which the
/// icon falls back to. A desktop that does not answer counts as one without: a minimised window can be
/// found again.
#[cfg(target_os = "linux")]
pub(crate) fn shows_icons() -> bool {
    match linux::notifier_host() {
        Ok(true) => return true,
        Ok(false) => log::info!("[tray] no status notifier host on this desktop"),
        Err(error) => log::info!("[tray] no status notifier watcher on this desktop: {error}"),
    }
    match linux::x_system_tray() {
        Ok(owned) => owned,
        Err(error) => {
            log::info!("[tray] no X system tray: {error}");
            false
        }
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::time::Duration;

    use xcb::{x, Xid};

    const WATCHER: &str = "org.kde.StatusNotifierWatcher";
    /// The watcher is on this machine; one that hangs must not hold the close back.
    const PATIENCE: Duration = Duration::from_secs(1);

    pub(super) fn notifier_host() -> zbus::Result<bool> {
        let bus = zbus::blocking::connection::Builder::session()?
            .method_timeout(PATIENCE)
            .build()?;
        zbus::blocking::Proxy::new(&bus, WATCHER, "/StatusNotifierWatcher", WATCHER)?
            .get_property("IsStatusNotifierHostRegistered")
    }

    /// Wayland has none, and asking there could start an X server for the question.
    pub(super) fn x_system_tray() -> xcb::Result<bool> {
        if std::env::var_os("WAYLAND_DISPLAY").is_some() {
            return Ok(false);
        }
        let (server, screen) = xcb::Connection::connect(None)?;
        let selection = server
            .wait_for_reply(server.send_request(&x::InternAtom {
                only_if_exists: true,
                name: format!("_NET_SYSTEM_TRAY_S{screen}").as_bytes(),
            }))?
            .atom();
        if selection.is_none() {
            return Ok(false);
        }
        let owner = server
            .wait_for_reply(server.send_request(&x::GetSelectionOwner { selection }))?
            .owner();
        Ok(!owner.is_none())
    }
}
