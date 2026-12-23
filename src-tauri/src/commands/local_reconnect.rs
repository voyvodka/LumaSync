//! Brings the saved strips back by themselves: once at launch, and when a port that went away is back.
//! Every port comes from the watcher's listing and is opened by `connect_port`, the user's own way in,
//! in that port's turn. Nothing here saves anything. docs/architecture/device-output.md ("Strips
//! reconnect in Rust").

use std::collections::{BTreeSet, HashMap};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use tauri::{AppHandle, Manager, Runtime};

use super::device_connection::{connect_port, SerialPortDescriptor};
use super::lighting_mode::outputs::{drop_local_output, Gone};
use super::lighting_mode::LightingRuntimeState;
use super::local_outputs::LocalOutputRegistry;
use super::shell_state;
use crate::models::led_strips::StripTransport;

/// The driver is still settling when the port is first listed.
const REPLUG_DELAY: Duration = Duration::from_millis(500);
/// A just-enumerated CH340 can refuse its first open; a second try usually lands.
const REPLUG_RETRY: Duration = Duration::from_secs(2);

/// Worth that second try. Never `CONNECT_REPLUG_REQUIRED`: opening a wedged driver again is what
/// wedges it.
const TRANSIENT: &[&str] = &[
    "PORT_NOT_FOUND",
    "CONNECT_TIMEOUT",
    "CONNECT_IO_ERROR",
    "CONNECT_FAILED",
];

/// The saved port is there and is no strip this session: off the allowlist, or taken by another app,
/// which Windows reports as a port that does not exist.
const REFUSED: &[&str] = &["PORT_UNSUPPORTED", "PORT_NOT_FOUND"];

/// What the launch's attempts came to. The outputs are changed only once each has answered: one strip
/// can be refused at once while another is still in its settle.
#[derive(Default)]
struct Launch {
    listed: bool,
    pending: usize,
    refused: bool,
    decided: bool,
}

#[derive(Default)]
pub struct LocalReconnect {
    launch: Mutex<Launch>,
    /// The newest return of each port, so an older one's wait gives way to it.
    returns: Mutex<HashMap<String, u64>>,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl LocalReconnect {
    fn listed(&self, attempts: usize) {
        let mut launch = locked(&self.launch);
        launch.listed = true;
        launch.pending += attempts;
    }

    /// One attempt answered. True once, when it was the last of them and a saved port was refused.
    fn answered(&self, refused: bool) -> bool {
        let mut launch = locked(&self.launch);
        launch.pending = launch.pending.saturating_sub(1);
        launch.refused |= refused;
        if !launch.listed || launch.pending > 0 || launch.decided {
            return false;
        }
        launch.decided = true;
        launch.refused
    }

    fn came_back(&self, port: &str) -> u64 {
        let mut returns = locked(&self.returns);
        let newest = returns.entry(port.to_string()).or_default();
        *newest += 1;
        *newest
    }

    fn is_newest(&self, port: &str, turn: u64) -> bool {
        locked(&self.returns).get(port) == Some(&turn)
    }
}

/// The ports the saved strips are on, as the state holds them now.
fn saved_ports<R: Runtime>(app: &AppHandle<R>) -> BTreeSet<String> {
    shell_state::persisted(app)
        .map(|state| state.strips())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|strip| match strip.transport {
            Some(StripTransport::Serial { port_name }) => Some(port_name),
            _ => None,
        })
        .collect()
}

/// The code the connect was refused with. `None` when it connected, or was not tried: the app is
/// closing, or by now the port is connected or no strip's.
async fn attempt<R: Runtime>(app: &AppHandle<R>, port: &str) -> Option<String> {
    let closing = app
        .try_state::<LightingRuntimeState>()
        .is_some_and(|lighting| lighting.is_closing());
    let connected = app
        .state::<LocalOutputRegistry>()
        .connected_serial_ports()
        .iter()
        .any(|connected| connected == port);
    if closing || connected || !saved_ports(app).contains(port) {
        return None;
    }
    let status = connect_port(app, port).await;
    if status.connected {
        log::info!("[reconnect] {port} is back");
        return None;
    }
    log::warn!(
        "[reconnect] {port} refused: {} {}",
        status.status.code,
        status.status.details.as_deref().unwrap_or_default()
    );
    Some(status.status.code)
}

/// The first listing: every saved strip whose port is on it gets the launch's one attempt. A port that
/// is not listed is no refusal; its strip may still be enumerating, and `usb` waits for it.
pub(super) fn ports_listed<R: Runtime>(app: &AppHandle<R>, ports: &[SerialPortDescriptor]) {
    let Some(reconnect) = app.try_state::<LocalReconnect>() else {
        return;
    };
    let saved = saved_ports(app);
    let there: Vec<String> = ports
        .iter()
        .filter(|port| saved.contains(&port.name))
        .map(|port| port.name.clone())
        .collect();
    if !saved.is_empty() {
        log::info!("[reconnect] launch: saved {saved:?}, there {there:?}");
    }
    reconnect.listed(there.len());
    for port in there {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let code = attempt(&app, &port).await;
            let refused = code.is_some_and(|code| REFUSED.contains(&code.as_str()));
            launch_answered(&app, refused).await;
        });
    }
}

/// One of the launch's attempts answered. The last one decides: with a saved port refused and nothing
/// else connected, `usb` is out for this session.
async fn launch_answered<R: Runtime>(app: &AppHandle<R>, refused: bool) {
    let refused = app.state::<LocalReconnect>().answered(refused);
    if !refused || app.state::<LocalOutputRegistry>().driven().is_some() {
        return;
    }
    if let Err(error) = drop_local_output(app, Gone::Refused).await {
        log::warn!("[reconnect] the lighting did not take the refused port out: {error}");
    }
}

/// Ports that were not on the last listing. One a saved strip is on is brought back.
pub(super) fn ports_appeared<R: Runtime>(app: &AppHandle<R>, appeared: &[String]) {
    if app.try_state::<LocalReconnect>().is_none() {
        return;
    }
    let saved = saved_ports(app);
    for port in appeared.iter().filter(|port| saved.contains(*port)) {
        let app = app.clone();
        let port = port.clone();
        tauri::async_runtime::spawn(async move { bring_back(&app, &port).await });
    }
}

/// One attempt after the driver's settle, and one more on a refusal that passes.
async fn bring_back<R: Runtime>(app: &AppHandle<R>, port: &str) {
    let reconnect = app.state::<LocalReconnect>();
    let turn = reconnect.came_back(port);
    for wait in [REPLUG_DELAY, REPLUG_RETRY] {
        tokio::time::sleep(wait).await;
        if !reconnect.is_newest(port, turn) {
            return;
        }
        match attempt(app, port).await {
            Some(code) if TRANSIENT.contains(&code.as_str()) => {}
            _ => return,
        }
    }
}

#[cfg(test)]
#[path = "local_reconnect_tests.rs"]
mod tests;
