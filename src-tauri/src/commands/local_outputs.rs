//! The local outputs — USB serial strips and the bound WLED device — as one registry of hardware
//! facts. It replaces a status that every connect attempt overwrote and a sink slot that a failed
//! serial attempt emptied. Several can be connected at once. The mode's strip is the saved primary
//! when it is connected, else the earliest connected, and every mode also drives the saved serial
//! strips that may run beside it (`lighting_mode/strip_set.rs`). See
//! docs/architecture/device-output.md.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;

use super::device_connection::{
    command_status, failed_connect_status, now_unix_ms, SerialConnectionStatus, SerialFirmwareInfo,
    SerialPortDescriptor, MISSES_BEFORE_LOST,
};
use super::status::CommandStatus;
use super::wled_sink::WledSinkConfig;

/// `SerialOutputStatus` in `src/shared/contracts/device.ts`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialOutputStatus {
    pub port_name: String,
    pub connected: bool,
    pub status: CommandStatus,
    pub firmware: Option<SerialFirmwareInfo>,
    pub updated_at_unix_ms: u128,
}

/// `WledOutputStatus` in `src/shared/contracts/device.ts`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WledOutputStatus {
    pub ip: String,
    pub led_count: u16,
    pub connected: bool,
    /// Whether the device answers its `/json/info` probe. For showing only: it
    /// never moves what the "usb" channel drives (UDP gives no error to go on,
    /// and dropping the output mid-session on a missed probe would be worse).
    pub reachable: bool,
}

/// `LocalOutputStatus` in `src/shared/contracts/device.ts`.
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LocalOutputStatus {
    Serial(SerialOutputStatus),
    Wled(WledOutputStatus),
}

/// `DrivenOutputRef` in `src/shared/contracts/device.ts`: which output the "usb" channel drives,
/// named so the frontend reads the rule instead of repeating it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DrivenOutputRef {
    Serial { port_name: String },
    Wled { ip: String },
}

/// `LocalOutputsSnapshot` in `src/shared/contracts/device.ts`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalOutputsSnapshot {
    pub revision: u64,
    pub outputs: Vec<LocalOutputStatus>,
    pub driven: Option<DrivenOutputRef>,
    /// The saved WLED device the launch is binding, or could not. `None` once a device is bound, and
    /// with none saved.
    pub wled_restore: Option<WledRestoreStatus>,
}

/// `WledRestoreStatus` in `src/shared/contracts/device.ts`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WledRestoreStatus {
    pub ip: String,
    /// `None` while the launch is still trying; then what the last try was refused with.
    pub status: Option<CommandStatus>,
}

/// One output of the "usb" channel — serial and WLED are alternate transports for the same logical
/// LED-strip output, not separate targets (see docs/architecture/device-output.md).
#[derive(Clone, Debug, PartialEq)]
pub enum UsbOutputPlan {
    Serial(String),
    Wled(WledSinkConfig),
}

impl UsbOutputPlan {
    /// The LED count and protocol of a WLED device can change under a run; its address is what it is.
    pub fn is_same_output(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Wled(one), Self::Wled(other)) => one.ip == other.ip,
            _ => self == other,
        }
    }
}

/// A serial port on the watcher's listing.
#[derive(Clone, Debug, PartialEq)]
pub struct ListedPort {
    pub supported: bool,
    /// What the adapter calls itself.
    pub product: Option<String>,
}

/// A strip a run asked for that did not start.
#[derive(Clone, Debug, PartialEq)]
pub struct NotStarted {
    pub output: UsbOutputPlan,
    /// The code its open or its first write failed with.
    pub code: String,
}

/// What the newest run came to. Copied here when it is known: the runtime's own record is behind a lock
/// that a mode change holds for seconds.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct LastRun {
    /// The outputs it writes, a test's or a scene's too.
    pub writes: Vec<UsbOutputPlan>,
    pub drives_hue: bool,
    /// Asked for beside the mode's strip.
    beside: Vec<NotStarted>,
    /// Asked to be the mode's strip, before the turn went on with another one or ended the mode.
    mode_strip: Vec<NotStarted>,
}

impl LastRun {
    pub fn writes(&self, output: &UsbOutputPlan) -> bool {
        self.writes.iter().any(|one| one.is_same_output(output))
    }

    /// The code `output` failed with, when it was asked for and did not start.
    pub fn failure_of(&self, output: &UsbOutputPlan) -> Option<&str> {
        self.beside
            .iter()
            .chain(&self.mode_strip)
            .find(|one| one.output.is_same_output(output))
            .map(|one| one.code.as_str())
    }

    fn forget(&mut self, output: &UsbOutputPlan) -> bool {
        let before = self.beside.len() + self.mode_strip.len();
        self.beside.retain(|one| !one.output.is_same_output(output));
        self.mode_strip
            .retain(|one| !one.output.is_same_output(output));
        before != self.beside.len() + self.mode_strip.len()
    }
}

/// Everything here that says how a strip is, read under one lock.
#[derive(Clone, Default)]
pub struct LocalFacts {
    /// `None` until the watcher's first listing.
    pub ports: Option<BTreeMap<String, ListedPort>>,
    /// Ports a connect is opening now.
    pub connecting: BTreeSet<String>,
    pub serial: BTreeMap<String, SerialOutputStatus>,
    /// Listed ports whose connect ended before it could open them, and its code. They get no entry
    /// (`serial_failed`).
    pub unopened: BTreeMap<String, String>,
    pub wled: Option<WledSinkConfig>,
    pub wled_reachable: bool,
    pub wled_restore: Option<WledRestoreStatus>,
    /// A WLED device was asked for or bound this session: the launch has had its look.
    pub wled_asked: bool,
    pub run: LastRun,
}

impl SerialOutputStatus {
    fn unplugged(&mut self) {
        let lost = failed_connect_status(
            &self.port_name,
            "PORT_NOT_FOUND",
            "The serial port went away.",
            Some("unplugged".to_string()),
        );
        self.connected = false;
        self.status = lost.status;
        self.updated_at_unix_ms = lost.updated_at_unix_ms;
    }
}

/// What `serial_disconnected` replaced.
pub struct DisconnectedSerial {
    entry: SerialOutputStatus,
    connected_at: u64,
}

struct Inner {
    revision: u64,
    serial: BTreeMap<String, SerialOutputStatus>,
    wled: Option<WledSinkConfig>,
    /// Connect order: stamped when an output becomes connected, so `driven_in` picks the earliest.
    next_connect: u64,
    serial_connected_at: BTreeMap<String, u64>,
    wled_connected_at: u64,
    /// The bound WLED device answered its last probes (see `wled_reachability`).
    wled_reachable: bool,
    /// Moves with every bind, so a probe of an earlier binding cannot mark the current one.
    wled_generation: u64,
    /// The launch's restore, until it is over. Under this lock with the binding itself, so a forget
    /// that lands while the device is being asked keeps it from being bound.
    wled_restore: Option<WledRestoreStatus>,
    wled_asked: bool,
    ports: Option<BTreeMap<String, ListedPort>>,
    /// Listings in a row that a port of `ports` was missing from.
    port_misses: BTreeMap<String, u8>,
    connecting: BTreeSet<String>,
    unopened: BTreeMap<String, String>,
    run: LastRun,
}

/// A connect under way, until its answer is recorded or this is dropped.
pub struct Connecting<'a> {
    registry: &'a LocalOutputRegistry,
    port: String,
}

impl Drop for Connecting<'_> {
    fn drop(&mut self) {
        self.registry.lock().connecting.remove(&self.port);
    }
}

pub struct LocalOutputRegistry {
    inner: Mutex<Inner>,
}

impl Default for LocalOutputRegistry {
    fn default() -> Self {
        Self {
            inner: Mutex::new(Inner {
                revision: 0,
                serial: BTreeMap::new(),
                wled: None,
                next_connect: 0,
                serial_connected_at: BTreeMap::new(),
                wled_connected_at: 0,
                wled_reachable: true,
                wled_generation: 0,
                wled_restore: None,
                wled_asked: false,
                ports: None,
                port_misses: BTreeMap::new(),
                connecting: BTreeSet::new(),
                unopened: BTreeMap::new(),
                run: LastRun::default(),
            }),
        }
    }
}

fn disconnected_status(message: &str, details: Option<String>) -> CommandStatus {
    command_status("DISCONNECTED", message, details)
}

impl Inner {
    fn snapshot(&self) -> LocalOutputsSnapshot {
        let mut outputs: Vec<LocalOutputStatus> = self
            .serial
            .values()
            .cloned()
            .map(LocalOutputStatus::Serial)
            .collect();
        if let Some(config) = self.wled {
            outputs.push(LocalOutputStatus::Wled(WledOutputStatus {
                ip: config.ip.to_string(),
                led_count: config.led_count,
                connected: true,
                reachable: self.wled_reachable,
            }));
        }
        LocalOutputsSnapshot {
            revision: self.revision,
            outputs,
            driven: connected_in(self)
                .into_iter()
                .next()
                .map(|driven| match driven {
                    UsbOutputPlan::Serial(port_name) => DrivenOutputRef::Serial { port_name },
                    UsbOutputPlan::Wled(config) => DrivenOutputRef::Wled {
                        ip: config.ip.to_string(),
                    },
                }),
            wled_restore: self.wled_restore.clone(),
        }
    }

    fn changed(&mut self) -> LocalOutputsSnapshot {
        self.revision += 1;
        self.snapshot()
    }

    fn stamp(&mut self) -> u64 {
        self.next_connect += 1;
        self.next_connect
    }

    /// Every connected serial port stops being connected: the app is shutting down.
    fn release_all_serial(&mut self, by: &str) {
        let now = now_unix_ms();
        for entry in self.serial.values_mut() {
            if entry.connected {
                entry.connected = false;
                entry.status = disconnected_status("Disconnected.", Some(by.to_string()));
                entry.updated_at_unix_ms = now;
            }
        }
    }
}

/// Every connected local output, earliest connected first. The sort is stable, so outputs stamped
/// alike keep the order they are listed in — serial ports by name, then the WLED device.
fn connected_in(inner: &Inner) -> Vec<UsbOutputPlan> {
    let serial = inner
        .serial
        .values()
        .filter(|entry| entry.connected)
        .map(|entry| {
            let at = inner
                .serial_connected_at
                .get(&entry.port_name)
                .copied()
                .unwrap_or(u64::MAX);
            (at, UsbOutputPlan::Serial(entry.port_name.clone()))
        });
    let wled = inner
        .wled
        .map(|config| (inner.wled_connected_at, UsbOutputPlan::Wled(config)));
    let mut outputs: Vec<(u64, UsbOutputPlan)> = serial.chain(wled).collect();
    outputs.sort_by_key(|(at, _)| *at);
    outputs.into_iter().map(|(_, output)| output).collect()
}

fn bind_wled(inner: &mut Inner, config: WledSinkConfig) -> LocalOutputsSnapshot {
    if inner.wled.is_none_or(|bound| bound.ip != config.ip) {
        inner.wled_connected_at = inner.stamp();
    }
    inner.wled = Some(config);
    inner.wled_restore = None;
    inner.wled_asked = true;
    // Answering until the probe says otherwise: both callers read `/json/info` just before
    // binding — the add row's discover and the launch's probe.
    inner.wled_reachable = true;
    inner.wled_generation += 1;
    inner.run.forget(&UsbOutputPlan::Wled(config));
    inner.changed()
}

fn restore_wanted(inner: &Inner, ip: &str) -> bool {
    inner.wled.is_none()
        && inner
            .wled_restore
            .as_ref()
            .is_some_and(|restore| restore.status.is_none() && restore.ip == ip)
}

impl LocalOutputRegistry {
    // A poisoned lock still holds the last consistent facts; every writer replaces whole values.
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// A connect that succeeded. The other local outputs stay connected; a port connected again keeps
    /// its place in the connect order.
    pub fn serial_connected(&self, status: SerialConnectionStatus) -> LocalOutputsSnapshot {
        let mut inner = self.lock();
        if let Some(port) = status.output_port().map(str::to_owned) {
            let already = inner.serial.get(&port).is_some_and(|entry| entry.connected);
            if !already {
                let at = inner.stamp();
                inner.serial_connected_at.insert(port.clone(), at);
            }
            inner.connecting.remove(&port);
            inner.unopened.remove(&port);
            inner.run.forget(&UsbOutputPlan::Serial(port.clone()));
            inner.serial.insert(
                port.clone(),
                SerialOutputStatus {
                    port_name: port,
                    connected: true,
                    status: status.status.clone(),
                    firmware: status.firmware.clone(),
                    updated_at_unix_ms: status.updated_at_unix_ms,
                },
            );
        }
        inner.changed()
    }

    /// A connect that failed. `admitted_port` is the port when it passed admission — a refused name
    /// never becomes an entry. Another connected port and a bound WLED device are left alone, and so
    /// is this port when it is connected: a second attempt on a live port (two boot reconnects racing)
    /// fails on the open, and must not mark the strip that is lighting as off.
    pub fn serial_failed(
        &self,
        admitted_port: Option<&str>,
        status: SerialConnectionStatus,
    ) -> LocalOutputsSnapshot {
        let mut inner = self.lock();
        if let Some(port) = admitted_port {
            inner.connecting.remove(port);
        }
        let live = admitted_port
            .is_some_and(|port| inner.serial.get(port).is_some_and(|entry| entry.connected));
        if let Some(port) = admitted_port.filter(|_| !live) {
            inner.unopened.remove(port);
            inner.serial.insert(
                port.to_string(),
                SerialOutputStatus {
                    port_name: port.to_string(),
                    connected: false,
                    status: status.status.clone(),
                    firmware: None,
                    updated_at_unix_ms: status.updated_at_unix_ms,
                },
            );
        }
        inner.changed()
    }

    /// A connect of `port` starts.
    pub fn connect_started(&self, port: &str) -> Connecting<'_> {
        self.lock().connecting.insert(port.to_string());
        Connecting {
            registry: self,
            port: port.to_string(),
        }
    }

    /// A connect of `port` ended with `code` before it could open it. Kept for a listed port alone: any
    /// other name came straight from IPC.
    pub fn connect_refused(&self, port: &str, code: &str) {
        let mut inner = self.lock();
        inner.connecting.remove(port);
        let listed = inner
            .ports
            .as_ref()
            .is_some_and(|ports| ports.contains_key(port));
        if listed {
            inner.unopened.insert(port.to_string(), code.to_string());
        }
    }

    /// The watcher's listing, unsupported ports included. A port is off it after as many listings
    /// without it as make an unplug. True when that changed something.
    pub fn ports_listed(&self, listed: &[SerialPortDescriptor]) -> bool {
        let mut inner = self.lock();
        let before = inner.ports.take();
        let mut now: BTreeMap<String, ListedPort> = listed
            .iter()
            .map(|port| {
                let product = port.usb.as_ref().and_then(|usb| usb.product.clone());
                let supported = port.is_supported;
                (port.name.clone(), ListedPort { supported, product })
            })
            .collect();
        inner.port_misses.retain(|name, _| !now.contains_key(name));
        for (name, port) in before.iter().flatten() {
            if now.contains_key(name) {
                continue;
            }
            let misses = inner.port_misses.entry(name.clone()).or_default();
            *misses += 1;
            if *misses < MISSES_BEFORE_LOST {
                now.insert(name.clone(), port.clone());
            }
        }
        inner.port_misses.retain(|name, _| now.contains_key(name));
        inner.unopened.retain(|name, _| now.contains_key(name));
        let changed = before.as_ref() != Some(&now);
        inner.ports = Some(now);
        changed
    }

    /// A mode was applied, or ended: what it writes now, and what it asked for beside its own strip and
    /// did not get.
    pub fn run_applied(
        &self,
        writes: Vec<UsbOutputPlan>,
        drives_hue: bool,
        beside: Vec<NotStarted>,
    ) -> bool {
        let mut inner = self.lock();
        let mut run = LastRun {
            writes,
            drives_hue,
            beside,
            mode_strip: inner.run.mode_strip.clone(),
        };
        let writes = run.writes.clone();
        run.mode_strip.retain(|one| {
            !writes
                .iter()
                .any(|output| output.is_same_output(&one.output))
        });
        let changed = inner.run != run;
        inner.run = run;
        changed
    }

    /// A turn at the lights is over: the strips it asked to carry the mode that did not start.
    pub fn turn_ended(&self, failed: Vec<NotStarted>) -> bool {
        let mut inner = self.lock();
        let changed = inner.run.mode_strip != failed;
        inner.run.mode_strip = failed;
        changed
    }

    /// `output` counts as not asked yet. True when a run had asked it and it did not start.
    pub fn forget_failure(&self, output: &UsbOutputPlan) -> bool {
        self.lock().run.forget(output)
    }

    pub fn facts(&self) -> LocalFacts {
        let inner = self.lock();
        LocalFacts {
            ports: inner.ports.clone(),
            connecting: inner.connecting.clone(),
            serial: inner.serial.clone(),
            unopened: inner.unopened.clone(),
            wled: inner.wled,
            wled_reachable: inner.wled_reachable,
            wled_restore: inner.wled_restore.clone(),
            wled_asked: inner.wled_asked,
            run: inner.run.clone(),
        }
    }

    /// A WLED device bound to the "usb" channel. Connected strips stay connected; the same device bound
    /// again keeps its place in the connect order, a different one takes a new place.
    pub fn wled_bound(&self, config: WledSinkConfig) -> LocalOutputsSnapshot {
        bind_wled(&mut self.lock(), config)
    }

    /// The launch starts bringing the saved device at `ip` back. `None` when one is bound already.
    pub fn wled_restore_started(&self, ip: &str) -> Option<LocalOutputsSnapshot> {
        let mut inner = self.lock();
        if inner.wled.is_some() {
            return None;
        }
        inner.wled_asked = true;
        inner.wled_restore = Some(WledRestoreStatus {
            ip: ip.to_string(),
            status: None,
        });
        Some(inner.changed())
    }

    /// The launch still wants the device at `ip`: nothing was bound, and it was not forgotten.
    pub fn wled_restore_wanted(&self, ip: &str) -> bool {
        restore_wanted(&self.lock(), ip)
    }

    /// The launch gave up on the device at `ip`.
    pub fn wled_restore_failed(
        &self,
        ip: &str,
        status: CommandStatus,
    ) -> Option<LocalOutputsSnapshot> {
        let mut inner = self.lock();
        if !restore_wanted(&inner, ip) {
            return None;
        }
        inner.wled_restore = Some(WledRestoreStatus {
            ip: ip.to_string(),
            status: Some(status),
        });
        Some(inner.changed())
    }

    /// The launch binds the saved device, `ip` as it was saved. `None` when it is not wanted any more.
    pub fn wled_restored(&self, ip: &str, config: WledSinkConfig) -> Option<LocalOutputsSnapshot> {
        let mut inner = self.lock();
        restore_wanted(&inner, ip).then(|| bind_wled(&mut inner, config))
    }

    /// The device at `ip` is not to be brought back: it was forgotten, or is no strip's any more.
    pub fn wled_restore_dropped(&self, ip: &str) -> Option<LocalOutputsSnapshot> {
        let mut inner = self.lock();
        inner
            .wled_restore
            .take_if(|restore| restore.ip.trim() == ip.trim())?;
        Some(inner.changed())
    }

    /// Binds `config` again in the place it had, for a forget the lighting refused. `None` when
    /// another device was bound meanwhile.
    pub fn restore_wled(
        &self,
        config: WledSinkConfig,
        connected_at: u64,
    ) -> Option<LocalOutputsSnapshot> {
        let mut inner = self.lock();
        if inner.wled.is_some() {
            return None;
        }
        inner.wled = Some(config);
        inner.wled_connected_at = connected_at;
        // Nothing talked to it: what the probe last said still stands.
        inner.wled_generation += 1;
        Some(inner.changed())
    }

    /// `output` is the bound WLED device, and it has stopped answering.
    pub fn is_silent(&self, output: &UsbOutputPlan) -> bool {
        let inner = self.lock();
        let bound = inner.wled.map(UsbOutputPlan::Wled);
        !inner.wled_reachable && bound.is_some_and(|bound| bound.is_same_output(output))
    }

    /// The bound WLED device to probe, with the binding it belongs to.
    pub fn wled_probe_target(&self) -> Option<(std::net::Ipv4Addr, u64)> {
        let inner = self.lock();
        inner.wled.map(|config| (config.ip, inner.wled_generation))
    }

    /// A probe's answer for the device bound as `generation`. A snapshot only when the
    /// reachability changed for that same binding; a probe that outlived its binding says nothing.
    pub fn wled_reachability(
        &self,
        ip: std::net::Ipv4Addr,
        generation: u64,
        reachable: bool,
    ) -> Option<LocalOutputsSnapshot> {
        let mut inner = self.lock();
        let current = inner
            .wled
            .is_some_and(|config| config.ip == ip && inner.wled_generation == generation);
        if !current || inner.wled_reachable == reachable {
            return None;
        }
        inner.wled_reachable = reachable;
        Some(inner.changed())
    }

    /// Where the bound WLED device stands in the connect order, for `restore_wled`.
    pub fn wled_connected_at(&self) -> u64 {
        self.lock().wled_connected_at
    }

    /// Unbinds the WLED device at `ip`; `None` when a different one (or none) is bound.
    pub fn wled_forgotten(&self, ip: std::net::Ipv4Addr) -> Option<LocalOutputsSnapshot> {
        let mut inner = self.lock();
        if inner.wled.is_some_and(|config| config.ip == ip) {
            inner.wled = None;
            Some(inner.changed())
        } else {
            None
        }
    }

    /// The watcher found `port` gone. Cleared only when nothing connected it after `listed_at`:
    /// a replug that landed after the listing is not undone by it.
    pub fn serial_lost(&self, port: &str, listed_at: u128) -> Option<LocalOutputsSnapshot> {
        let mut inner = self.lock();
        let mut changed = false;
        if let Some(entry) = inner.serial.get_mut(port) {
            if entry.connected && entry.updated_at_unix_ms < listed_at {
                entry.unplugged();
                changed = true;
            }
        }
        changed.then(|| inner.changed())
    }

    /// The watcher found `port` gone, and what its entry says is that an open of it was refused. That is
    /// over with the port: the strip is unplugged now, and comes back by itself. No strip was lost by
    /// it, so nothing follows for the lighting.
    pub fn refused_port_left(&self, port: &str, listed_at: u128) -> Option<LocalOutputsSnapshot> {
        let mut inner = self.lock();
        let entry = inner.serial.get_mut(port)?;
        let refused = !matches!(
            entry.status.code.as_str(),
            "DISCONNECTED" | "PORT_NOT_FOUND"
        );
        if entry.connected || !refused || entry.updated_at_unix_ms >= listed_at {
            return None;
        }
        entry.unplugged();
        Some(inner.changed())
    }

    /// `port` is on the listing again and nothing opens it by itself: what its entry says of a cable that is
    /// out is over, and it reads as let go of.
    pub fn port_is_there(&self, port: &str) -> Option<LocalOutputsSnapshot> {
        let mut inner = self.lock();
        let entry = inner.serial.get_mut(port)?;
        if entry.connected || entry.status.code != "PORT_NOT_FOUND" {
            return None;
        }
        entry.status = disconnected_status("Plugged in and not connected.", None);
        entry.updated_at_unix_ms = now_unix_ms();
        Some(inner.changed())
    }

    /// The user let go of `port`. `None` when it is not the connected one; otherwise the snapshot
    /// and what it replaced, for `restore_serial` when the lighting could not let go.
    pub fn serial_disconnected(
        &self,
        port: &str,
    ) -> Option<(LocalOutputsSnapshot, DisconnectedSerial)> {
        let mut inner = self.lock();
        let connected_at = inner.serial_connected_at.get(port).copied().unwrap_or(0);
        let entry = inner.serial.get_mut(port).filter(|entry| entry.connected)?;
        let before_entry = entry.clone();
        entry.connected = false;
        entry.status = disconnected_status("Disconnected.", None);
        entry.updated_at_unix_ms = now_unix_ms();
        Some((
            inner.changed(),
            DisconnectedSerial {
                entry: before_entry,
                connected_at,
            },
        ))
    }

    /// Puts back a disconnect the lighting refused, in its old place in the connect order — unless the
    /// port was connected again since, which is newer than what this would restore.
    pub fn restore_serial(&self, previous: DisconnectedSerial) -> Option<LocalOutputsSnapshot> {
        let mut inner = self.lock();
        let port = previous.entry.port_name.clone();
        if inner.serial.get(&port).is_some_and(|entry| entry.connected) {
            return None;
        }
        inner
            .serial_connected_at
            .insert(port.clone(), previous.connected_at);
        inner.serial.insert(port, previous.entry);
        Some(inner.changed())
    }

    /// Shutdown: nothing is driven any more.
    pub fn clear(&self) {
        let mut inner = self.lock();
        inner.wled = None;
        inner.release_all_serial("shutdown");
        inner.changed();
    }

    /// What the "usb" channel drives: the earliest connected of the local outputs. A connect never
    /// moves it — a strip lighting a running mode keeps lighting it when another is connected — only
    /// a leave does.
    #[cfg(test)]
    pub fn driven(&self) -> Option<UsbOutputPlan> {
        self.connected_outputs().into_iter().next()
    }

    /// Every connected output, earliest connected first.
    pub fn connected_outputs(&self) -> Vec<UsbOutputPlan> {
        connected_in(&self.lock())
    }

    /// `connected_outputs` for a mode apply, which refuses on a poisoned lock rather than plan an
    /// output from facts a panicking writer may have left half-written.
    pub fn connected_outputs_checked(&self) -> Result<Vec<UsbOutputPlan>, String> {
        self.inner
            .lock()
            .map(|inner| connected_in(&inner))
            .map_err(|error| format!("LIGHTING_CONNECTION_STATE_LOCK_FAILED: {error}"))
    }

    #[cfg(test)]
    pub fn poison_for_tests(&self) {
        let _ = std::thread::scope(|scope| {
            scope
                .spawn(|| {
                    let _guard = self.inner.lock();
                    panic!("poisoning the registry on purpose");
                })
                .join()
        });
    }

    /// `port` was connected at or after `listed_at` — a listing that missed it predates the connect.
    pub fn connected_since(&self, port: &str, listed_at: u128) -> bool {
        self.lock()
            .serial
            .get(port)
            .is_some_and(|entry| entry.connected && entry.updated_at_unix_ms >= listed_at)
    }

    #[cfg(test)]
    pub fn connected_serial_port(&self) -> Option<String> {
        self.lock()
            .serial
            .values()
            .find(|entry| entry.connected)
            .map(|entry| entry.port_name.clone())
    }

    /// Every connected serial port: the watcher checks each one on every poll.
    pub fn connected_serial_ports(&self) -> Vec<String> {
        self.lock()
            .serial
            .values()
            .filter(|entry| entry.connected)
            .map(|entry| entry.port_name.clone())
            .collect()
    }

    pub fn wled_config(&self) -> Option<WledSinkConfig> {
        self.lock().wled
    }

    pub fn snapshot(&self) -> LocalOutputsSnapshot {
        self.lock().snapshot()
    }

    /// Test rigs: `port` connected (or merely named, `connected: false`) without a real connect.
    #[cfg(test)]
    pub fn set_serial_for_tests(&self, port: &str, connected: bool, updated_at_unix_ms: u128) {
        if connected {
            self.serial_connected(SerialConnectionStatus {
                port_name: Some(port.to_string()),
                connected,
                status: command_status("CONNECT_OK", "test", None),
                updated_at_unix_ms,
                firmware: None,
            });
        } else {
            let mut inner = self.lock();
            inner.serial.insert(
                port.to_string(),
                SerialOutputStatus {
                    port_name: port.to_string(),
                    connected: false,
                    status: disconnected_status("test", None),
                    firmware: None,
                    updated_at_unix_ms,
                },
            );
            inner.changed();
        }
    }

    /// Test rigs: nobody has tried `port` yet.
    #[cfg(test)]
    pub fn forget_serial_for_tests(&self, port: &str) {
        self.lock().serial.remove(port);
    }
}

/// Announces the registry to the main window after a change.
pub fn announce<R: tauri::Runtime>(app: &tauri::AppHandle<R>, snapshot: LocalOutputsSnapshot) {
    use tauri::Emitter;
    crate::commands::preview::lights::outputs_changed(app);
    if let Err(error) = app.emit_to(
        crate::MAIN_WINDOW_LABEL,
        crate::events::DEVICE_LOCAL_OUTPUTS_CHANGED_EVENT,
        snapshot,
    ) {
        log::warn!("[local-outputs] could not announce the change: {error}");
    }
    crate::lights::note_changed(app);
}

/// Every local output this session knows of. Never fails: a poisoned lock still holds the last
/// consistent facts.
#[tauri::command]
pub fn get_local_outputs(registry: tauri::State<'_, LocalOutputRegistry>) -> LocalOutputsSnapshot {
    registry.snapshot()
}

/// `SerialDisconnectResult` in `src/shared/contracts/device.ts`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialDisconnectResult {
    pub port_name: String,
    pub status: CommandStatus,
}

fn disconnect_result(
    port: &str,
    code: &str,
    message: &str,
    details: Option<String>,
) -> SerialDisconnectResult {
    SerialDisconnectResult {
        port_name: port.to_string(),
        status: CommandStatus::new(code, message, details),
    }
}

/// Let go of a connected strip: a running mode stops sending to it the way it does after an unplug
/// (session only; a mode it ran alone ends as Off does), then its cached writer closes the port.
#[tauri::command]
pub async fn disconnect_serial_port<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    port_name: String,
) -> SerialDisconnectResult {
    disconnect_serial_with(&app, &port_name).await
}

pub(crate) async fn disconnect_serial_with<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    port: &str,
) -> SerialDisconnectResult {
    use tauri::Manager;

    let registry = app.state::<LocalOutputRegistry>();
    // Marked first, so the lighting re-plans onto what remains rather than onto this port again.
    let Some((snapshot, previous)) = registry.serial_disconnected(port) else {
        return disconnect_result(
            port,
            "SERIAL_DISCONNECT_NOT_CONNECTED",
            "That strip is not connected.",
            None,
        );
    };
    announce(app, snapshot);

    if let Err(error) = let_go(app, &UsbOutputPlan::Serial(port.to_string())).await {
        log::warn!("[serial-disconnect] the lighting did not let go of {port}: {error}");
        if let Some(snapshot) = registry.restore_serial(previous) {
            announce(app, snapshot);
        }
        return disconnect_result(
            port,
            "SERIAL_DISCONNECT_FAILED",
            "The strip was not disconnected.",
            Some(error),
        );
    }
    log::info!("[serial-disconnect] {port} disconnected");
    disconnect_result(
        port,
        "SERIAL_DISCONNECT_OK",
        "The strip was disconnected.",
        None,
    )
}

/// Runs after `left` stopped being connected in the registry. A mode writing to it moves onto what
/// remains — the earliest connected output — or, with nothing left, drops `usb` as an unplug does
/// (session only; a mode it ran alone ends as Off does). Then a strip it lit is painted black — a
/// strip holds its last frame, a Solid colour indefinitely — and a WLED device it lit is switched
/// off. `Err` when the lighting still writes to `left`.
pub(crate) async fn let_go<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    left: &UsbOutputPlan,
) -> Result<(), String> {
    use super::lighting_mode::outputs::{
        drop_local_output, no_output_left, power_off_left_wled, refresh_running_with, Gone,
    };
    use super::lighting_mode::{strip_to_drive, LightingRuntimeState};
    use tauri::Manager;

    if strip_to_drive(app).is_none() {
        no_output_left(app);
    }
    let lighting = app.state::<LightingRuntimeState>();
    // An app's light over lights that were off is handed back: a device it lit returns to its own.
    let hands_back = lighting.outputs.hands_back();
    let drives = |lighting: &LightingRuntimeState| match left {
        UsbOutputPlan::Serial(port) => lighting.drives_serial(port),
        UsbOutputPlan::Wled(config) => lighting.drives_wled(config.ip),
    };
    let drove = drives(&lighting);
    let before = lighting.snapshot.read();

    if drove {
        let moved = if strip_to_drive(app).is_some() {
            refresh_running_with(app).await.map(|_| ())
        } else {
            drop_local_output(app, Gone::Released).await.map(|_| ())
        };
        moved?;
        // A refusal can answer `Ok` too: what counts is whether the output is still written to.
        if drives(&lighting) {
            return Err("the running mode still drives it".to_string());
        }
    }

    // The black frame and the session drop block on the port (a dead session retries, a stuck writer
    // is waited out): off the async runtime, as every other blank is.
    let ended = before.mode.clone();
    match left {
        UsbOutputPlan::Serial(port) => {
            // Moving onto another strip already painted it black through its session. With nothing
            // left, no apply reached `release_others`, so the runtime still names this port: that
            // stale record is what tells the blank below to run.
            // The turn of the choice that switched the strip off has moved the mode already.
            let blank = (drove && lighting.holds_port(port)) || lighting.left_lit(left);
            let port = port.clone();
            let handle = app.clone();
            let released = tauri::async_runtime::spawn_blocking(move || {
                if blank {
                    if let Err(reason) =
                        super::lighting_mode::transition::blank_serial_port(&handle, &port, &ended)
                    {
                        log::warn!("[let-go] {port} kept its last frame: {reason}");
                    }
                }
                // A connect of the same port meanwhile owns the cached writer now.
                let registry = handle.state::<LocalOutputRegistry>();
                if !registry.connected_serial_ports().contains(&port) {
                    handle
                        .state::<LightingRuntimeState>()
                        .forget_serial_session(&port);
                }
            })
            .await;
            if let Err(error) = released {
                log::warn!("[let-go] releasing the port did not run: {error}");
            }
        }
        UsbOutputPlan::Wled(config) => {
            if (drove || lighting.left_lit(left)) && !hands_back {
                let config = *config;
                let handle = app.clone();
                let blanked = tauri::async_runtime::spawn_blocking(move || {
                    super::lighting_mode::transition::blank_wled(&handle, config, &ended)
                })
                .await
                .unwrap_or_else(|error| Err(error.to_string()));
                if let Err(reason) = blanked {
                    log::warn!("[let-go] WLED {} kept its last frame: {reason}", config.ip);
                }
                power_off_left_wled(app, config.ip).await;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "local_outputs_tests.rs"]
mod tests;
