//! Brings the saved strips that are on back by themselves: once at launch, and when a port that went away
//! is back. One that is off waits until it is switched on (`strips_on`). Every port comes
//! from the watcher's listing and is opened by `connect_port`, the user's own way in, in that port's turn.
//! A saved WLED device is asked for half a minute from the launch. Nothing here saves anything but the LED
//! count that device reports. docs/architecture/device-output.md ("Strips come back by themselves").

use std::collections::{BTreeSet, HashMap};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use tauri::{AppHandle, Manager, Runtime};

use super::device_connection::{connect_port_with, SerialPortDescriptor};
use super::lighting_mode::outputs::{
    drop_local_output, no_output_left, strip_left_off, ConnectedBy, Gone,
};
use super::lighting_mode::{strip_to_drive, LightingModeKind, LightingRuntimeState};
use super::local_outputs::{self, LocalOutputRegistry};
use super::shell_state::{self, SavedWledSink};
use super::status::CommandStatus;
use super::wled_discovery::{
    discover_wled_devices_blocking, sink_config, wled_connected, WledConnectRequest,
    WledDeviceInfo, WledDiscoveryRequest,
};
use crate::models::led_strips::{self, LedStrip, StripTransport};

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

/// The saved port is there and is no strip this session: off the allowlist, or it would not open,
/// most often because another app holds it.
const REFUSED: &[&str] = &["PORT_UNSUPPORTED", "PORT_NOT_FOUND", "CONNECT_IO_ERROR"];

/// A WLED controller on the strip's own supply can take this long to join the network after a power
/// cut, or after the PC and the room are switched on together. As long as the launch waits for a strip.
const WLED_RESTORE_EVERY: Duration = Duration::from_secs(5);
const WLED_RESTORE_WINDOW: Duration = Duration::from_secs(30);

/// How long the first strip that is there waits for the others of the launch. Each that comes later joins the
/// mode by a restart of what runs, so the lights would stand still at every start.
const LAUNCH_GATHERS_FOR: Duration = Duration::from_secs(1);

/// The ports of the launch that have not answered.
#[derive(Default)]
struct Gathering {
    left: usize,
    /// Set by the first that connected.
    until: Option<tokio::time::Instant>,
}

struct Gathered {
    now: Mutex<Gathering>,
    answered: tokio::sync::Notify,
    no_longer_than: Duration,
}

impl Default for Gathered {
    fn default() -> Self {
        Self {
            now: Mutex::default(),
            answered: tokio::sync::Notify::new(),
            no_longer_than: LAUNCH_GATHERS_FOR,
        }
    }
}

impl Gathered {
    /// Until every port has answered, and no longer than the first that connected waits. At once where none
    /// is connected yet.
    async fn wait(&self) {
        loop {
            let answered = self.answered.notified();
            tokio::pin!(answered);
            // Registered before the count is read, so an answer between the two wakes it.
            answered.as_mut().enable();
            let until = match *locked(&self.now) {
                Gathering { left: 0, .. } | Gathering { until: None, .. } => return,
                Gathering {
                    until: Some(until), ..
                } => until,
            };
            tokio::select! {
                () = answered => {}
                () = tokio::time::sleep_until(until) => return,
            }
        }
    }
}

/// A port of the launch, until it has answered or is given up on.
pub(crate) struct OneOfTheLaunch {
    of: Arc<Gathered>,
    told: bool,
}

impl OneOfTheLaunch {
    pub(super) async fn answered(mut self, connected: bool) {
        self.tell(connected);
        if connected {
            self.of.wait().await;
        }
    }

    fn tell(&mut self, connected: bool) {
        if std::mem::replace(&mut self.told, true) {
            return;
        }
        let mut now = locked(&self.of.now);
        now.left = now.left.saturating_sub(1);
        if connected {
            now.until
                .get_or_insert_with(|| tokio::time::Instant::now() + self.of.no_longer_than);
        }
        drop(now);
        self.of.answered.notify_waiters();
    }
}

impl Drop for OneOfTheLaunch {
    fn drop(&mut self) {
        self.tell(false);
    }
}

/// For a launch restore: strips of which one is there and others are being opened are waited for together.
pub(crate) async fn launch_gathered<R: Runtime>(app: &AppHandle<R>) {
    let gathered = app
        .try_state::<LocalReconnect>()
        .map(|reconnect| Arc::clone(&reconnect.gathered));
    if let Some(gathered) = gathered {
        gathered.wait().await;
    }
}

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
    gathered: Arc<Gathered>,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl LocalReconnect {
    /// An attempt that does not wait for the listing.
    fn started(&self) {
        locked(&self.launch).pending += 1;
    }

    fn listed(&self, attempts: usize) {
        let mut launch = locked(&self.launch);
        launch.listed = true;
        launch.pending += attempts;
    }

    /// The first strip waits for the others however long they take.
    #[cfg(test)]
    fn gathering_all() -> Self {
        Self {
            gathered: Arc::new(Gathered {
                no_longer_than: Duration::from_secs(600),
                ..Gathered::default()
            }),
            ..Self::default()
        }
    }

    fn one_more_port(&self) -> OneOfTheLaunch {
        locked(&self.gathered.now).left += 1;
        OneOfTheLaunch {
            of: Arc::clone(&self.gathered),
            told: false,
        }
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

fn ports_of(strips: Vec<LedStrip>) -> BTreeSet<String> {
    strips
        .into_iter()
        .filter_map(|strip| match strip.transport {
            Some(StripTransport::Serial { port_name }) => Some(port_name),
            _ => None,
        })
        .collect()
}

/// The ports of the strips that are on, as the state holds them now.
fn ports_to_bring_back<R: Runtime>(app: &AppHandle<R>) -> BTreeSet<String> {
    let saved = shell_state::persisted(app);
    ports_of(saved.map(|state| state.strips_on()).unwrap_or_default())
}

/// A saved strip is on `port`, switched on or not.
pub(super) fn is_saved<R: Runtime>(app: &AppHandle<R>, port: &str) -> bool {
    let saved = shell_state::persisted(app);
    ports_of(saved.map(|state| state.strips()).unwrap_or_default()).contains(port)
}

/// A connect of `port` still has the strip it was made for. The user's own turns on one that is off;
/// any other ends with a strip that was switched off meanwhile.
pub(super) fn is_wanted<R: Runtime>(app: &AppHandle<R>, port: &str, by: ConnectedBy) -> bool {
    match by {
        ConnectedBy::User => is_saved(app, port),
        ConnectedBy::Retry | ConnectedBy::Itself => ports_to_bring_back(app).contains(port),
    }
}

/// `port` is there and nothing opens it by itself.
fn left_alone<R: Runtime>(app: &AppHandle<R>, port: &str) {
    if let Some(snapshot) = app.state::<LocalOutputRegistry>().port_is_there(port) {
        local_outputs::announce(app, snapshot);
    }
}

/// Of the ports that are there, those of strips that are off.
fn ports_of_strips_that_are_off<'p, R: Runtime>(
    app: &AppHandle<R>,
    there: impl Iterator<Item = &'p str>,
) -> Vec<&'p str> {
    let on = ports_to_bring_back(app);
    there
        .filter(|port| !on.contains(*port) && is_saved(app, port))
        .collect()
}

fn closing<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<LightingRuntimeState>()
        .is_some_and(|lighting| lighting.is_closing())
}

/// The code the connect was refused with. `None` when it connected, or did not count: the app is
/// closing, or by now the port is connected, no strip's, or that of one that is off.
async fn attempt<R: Runtime>(
    app: &AppHandle<R>,
    port: &str,
    launch: Option<OneOfTheLaunch>,
) -> Option<String> {
    let connected = app
        .state::<LocalOutputRegistry>()
        .connected_serial_ports()
        .iter()
        .any(|connected| connected == port);
    if closing(app) || connected {
        return None;
    }
    let wanted = || is_wanted(app, port, ConnectedBy::Itself);
    if !wanted() {
        left_alone(app, port);
        return None;
    }
    let status = connect_port_with(app, port, ConnectedBy::Itself, launch).await;
    if status.connected {
        log::info!("[reconnect] {port} is back");
        return None;
    }
    if !wanted() {
        log::info!("[reconnect] {port} is not to be brought back any more; let go");
        left_alone(app, port);
        return None;
    }
    log::warn!(
        "[reconnect] {port} refused: {} {}",
        status.status.code,
        status.status.details.as_deref().unwrap_or_default()
    );
    Some(status.status.code)
}

/// The first listing: every strip to bring back whose port is on it gets the launch's one attempt. A port
/// that is not listed is no refusal; its strip may still be enumerating, and `usb` waits for it.
pub(super) fn ports_listed<R: Runtime>(app: &AppHandle<R>, ports: &[SerialPortDescriptor]) {
    let Some(reconnect) = app.try_state::<LocalReconnect>() else {
        return;
    };
    let saved = ports_to_bring_back(app);
    let there: Vec<String> = ports
        .iter()
        .filter(|port| saved.contains(&port.name))
        .map(|port| port.name.clone())
        .collect();
    if !saved.is_empty() {
        log::info!("[reconnect] launch: wanted {saved:?}, there {there:?}");
    }
    reconnect.listed(there.len());
    let openable = ports.iter().filter(|port| port.is_supported);
    let off = ports_of_strips_that_are_off(app, openable.map(|port| port.name.as_str()));
    if !off.is_empty() {
        log::info!("[reconnect] launch: {off:?} left alone, switched off");
        strip_left_off(app);
    }
    // Counted before any is tried, or the first would find itself the only one.
    let there: Vec<(String, OneOfTheLaunch)> = there
        .into_iter()
        .map(|port| (port, reconnect.one_more_port()))
        .collect();
    for (port, launch) in there {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let code = attempt(&app, &port, Some(launch)).await;
            let refused = code.is_some_and(|code| REFUSED.contains(&code.as_str()));
            launch_answered(&app, refused).await;
        });
    }
}

/// One of the launch's attempts answered. The last one decides: with a saved port refused and nothing
/// else connected, `usb` is out for this session.
async fn launch_answered<R: Runtime>(app: &AppHandle<R>, refused: bool) {
    let refused = app.state::<LocalReconnect>().answered(refused);
    if !refused || strip_to_drive(app).is_some() {
        return;
    }
    if let Err(error) = drop_local_output(app, Gone::Refused).await {
        log::warn!("[reconnect] the lighting did not take the refused port out: {error}");
    }
}

/// Ports that were not on the last listing. One that a strip to bring back is on is opened.
pub(super) fn ports_appeared<R: Runtime>(app: &AppHandle<R>, appeared: &[String]) {
    if app.try_state::<LocalReconnect>().is_none() {
        return;
    }
    if !ports_of_strips_that_are_off(app, appeared.iter().map(String::as_str)).is_empty() {
        strip_left_off(app);
    }
    let saved = ports_to_bring_back(app);
    for port in appeared {
        if !saved.contains(port) {
            left_alone(app, port);
            continue;
        }
        let app = app.clone();
        let port = port.clone();
        tauri::async_runtime::spawn(async move { bring_back(&app, &port).await });
    }
}

/// `listed` is what is left after a port went. With no strip there that is off, nobody need be told of one.
pub(super) fn ports_went<R: Runtime>(app: &AppHandle<R>, listed: &[SerialPortDescriptor]) {
    if app.try_state::<LocalReconnect>().is_none() {
        return;
    }
    let left = listed.iter().filter(|port| port.is_supported);
    let left = left.map(|port| port.name.as_str());
    if ports_of_strips_that_are_off(app, left).is_empty() {
        no_output_left(app);
    }
}

/// Connected ports a listing missed once. The cable may have been out for a second, and a controller
/// that lost its power comes back dark. A worker's next frame lights it; a Solid colour was one frame,
/// so it is sent again.
pub(super) fn ports_bounced<R: Runtime>(app: &AppHandle<R>, bounced: Vec<String>) {
    for port in bounced {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { send_solid_again(&app, &port).await });
    }
}

/// As a retune would send it, whose failed write is logged and changes nothing else. Applying the mode
/// again would end it, Hue with it, on a port that refuses its first open. A dead session is reopened
/// by the write, and a live one shows what it showed. Whether the write landed is not told, so it is
/// always sent twice.
async fn send_solid_again<R: Runtime>(app: &AppHandle<R>, port: &str) {
    let Some(lighting) = app.try_state::<LightingRuntimeState>() else {
        return;
    };
    for wait in [REPLUG_DELAY, REPLUG_RETRY] {
        tokio::time::sleep(wait).await;
        let running = lighting.snapshot.read();
        let there = app
            .state::<LocalOutputRegistry>()
            .connected_serial_ports()
            .iter()
            .any(|connected| connected == port);
        if running.mode.kind != LightingModeKind::Solid || !there || !lighting.drives_serial(port) {
            return;
        }
        log::info!("[reconnect] {port} was gone for a moment; sending its colour again");
        lighting.tuning.resend_solid(running.mode.solid).await;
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
        match attempt(app, port, None).await {
            Some(code) if TRANSIENT.contains(&code.as_str()) => {}
            _ => return,
        }
    }
}

/// Binds the saved WLED device that is on again, if there is one. Called before the watcher starts, so
/// that a refused port waits for this device's first answer too.
pub fn restore_wled<R: Runtime>(app: &AppHandle<R>) {
    let Some(saved) = saved_wled(app) else {
        return;
    };
    app.state::<LocalReconnect>().started();
    let app = app.clone();
    tauri::async_runtime::spawn(async move { bring_wled_back(&app, saved, ask_wled).await });
}

/// The one device to bring back: the registry holds one.
pub(crate) fn saved_wled<R: Runtime>(app: &AppHandle<R>) -> Option<SavedWledSink> {
    shell_state::persisted(app)?.wled_sink_to_bring_back()
}

type AskWled = dyn Fn(&str) -> Result<WledDeviceInfo, CommandStatus> + Send + Sync;

/// Managed only by tests: who answers for a WLED device in place of the network.
pub(crate) struct WledAskHandle(pub(crate) Arc<AskWled>);

/// `ask_wled`, for a caller that is given nobody to ask.
pub(crate) fn wled_asker<R: Runtime>(
    app: &AppHandle<R>,
) -> impl Fn(&str) -> Result<WledDeviceInfo, CommandStatus> + Send + 'static {
    let handle = app.try_state::<WledAskHandle>();
    let answers = handle.map(|handle| Arc::clone(&handle.0));
    if cfg!(test) && answers.is_none() {
        panic!("a test would ask the network for a WLED device — manage a WledAskHandle");
    }
    move |ip| match &answers {
        Some(answers) => answers(ip),
        None => ask_wled(ip),
    }
}

/// What the device says of itself. Asked first because UDP answers nothing: binding a device that is
/// not there succeeds, and the frames go nowhere.
pub(crate) fn ask_wled(ip: &str) -> Result<WledDeviceInfo, CommandStatus> {
    let mut found = discover_wled_devices_blocking(WledDiscoveryRequest { ip: ip.to_string() });
    found.devices.pop().ok_or(found.status)
}

async fn bring_wled_back<R, Ask>(app: &AppHandle<R>, saved: SavedWledSink, ask: Ask)
where
    R: Runtime,
    Ask: Fn(&str) -> Result<WledDeviceInfo, CommandStatus> + Clone + Send + 'static,
{
    let registry = app.state::<LocalOutputRegistry>();
    let ip = saved.ip.as_str();
    if let Some(snapshot) = registry.wled_restore_started(ip) {
        local_outputs::announce(app, snapshot);
    }
    let started = tokio::time::Instant::now();
    let mut first = true;
    loop {
        let refused = try_wled(app, &saved, ask.clone(), ConnectedBy::Itself)
            .await
            .err();
        if std::mem::take(&mut first) {
            launch_answered(app, false).await;
        }
        let Some(status) = refused else {
            return;
        };
        if closing(app) || !registry.wled_restore_wanted(ip) {
            return;
        }
        if started.elapsed() >= WLED_RESTORE_WINDOW {
            log::warn!(
                "[reconnect] WLED {ip} did not come back: {} {}",
                status.code,
                status.details.as_deref().unwrap_or_default()
            );
            if let Some(snapshot) = registry.wled_restore_failed(ip, status) {
                local_outputs::announce(app, snapshot);
            }
            return;
        }
        tokio::time::sleep(WLED_RESTORE_EVERY).await;
    }
}

/// The user asked for the saved device again: one try, told of as the launch's are. Does nothing while
/// a device is bound.
pub(crate) async fn retry_wled<R, Ask>(app: &AppHandle<R>, ask: Ask)
where
    R: Runtime,
    Ask: Fn(&str) -> Result<WledDeviceInfo, CommandStatus> + Send + 'static,
{
    let registry = app.state::<LocalOutputRegistry>();
    let Some(saved) = saved_wled(app) else {
        return;
    };
    let Some(snapshot) = registry.wled_restore_started(&saved.ip) else {
        return;
    };
    local_outputs::announce(app, snapshot);
    if let Err(status) = try_wled(app, &saved, ask, ConnectedBy::User).await {
        if let Some(snapshot) = registry.wled_restore_failed(&saved.ip, status) {
            local_outputs::announce(app, snapshot);
        }
    }
}

/// One try. `Ok` when the device was bound, and when it is not wanted any more.
async fn try_wled<R, Ask>(
    app: &AppHandle<R>,
    saved: &SavedWledSink,
    ask: Ask,
    by: ConnectedBy,
) -> Result<(), CommandStatus>
where
    R: Runtime,
    Ask: Fn(&str) -> Result<WledDeviceInfo, CommandStatus> + Send + 'static,
{
    let registry = app.state::<LocalOutputRegistry>();
    let ip = saved.ip.clone();
    if closing(app) || !registry.wled_restore_wanted(&ip) {
        return Ok(());
    }
    // Another device can be saved in its place by now, or a strip, or it was switched off for one.
    let dropped = || {
        let gone = saved_wled(app).is_none_or(|now| now.ip != ip);
        if let Some(snapshot) = gone.then(|| registry.wled_restore_dropped(&ip)).flatten() {
            local_outputs::announce(app, snapshot);
        }
        gone
    };
    if dropped() {
        return Ok(());
    }
    let asked = ip.clone();
    let answer = tokio::task::spawn_blocking(move || ask(&asked))
        .await
        .unwrap_or_else(|error| {
            Err(CommandStatus::new(
                "WLED_DISCOVERY_WORKER_FAILED",
                "WLED discovery worker terminated unexpectedly.",
                Some(error.to_string()),
            ))
        });
    // Not said of a device that is off by now that it did not answer.
    if dropped() {
        return Ok(());
    }
    let device = answer?;
    let led_count = device.led_count;
    let config = sink_config(WledConnectRequest {
        device,
        port: saved.port,
        protocol: saved.protocol.clone(),
    })
    .await?;
    if closing(app) || dropped() {
        return Ok(());
    }
    let Some(snapshot) = registry.wled_restored(&ip, config) else {
        return Ok(());
    };
    log::info!("[reconnect] WLED {ip} is back with {led_count} LEDs");
    wled_connected(app, snapshot, config, by);
    // The device owns its LED count: one trimmed in WLED since heals here.
    if saved.led_count != Some(led_count) {
        let update = shell_state::update_from_rust(app, |state| {
            led_strips::set_wled_led_count(state, &ip, led_count)
        });
        if let Err(error) = update {
            log::warn!("[reconnect] the LED count of WLED {ip} was not saved: {error}");
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "local_reconnect_tests.rs"]
mod tests;
