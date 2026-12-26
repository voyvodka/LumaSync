//! What a light can be made of: the USB adapters that are plugged in, and what answered on the network
//! while somebody looked. No port is opened for it. docs/architecture/contracts-and-state.md, "A light is
//! added from what was found".

use std::collections::BTreeMap;
use std::net::Ipv4Addr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use log::{info, warn};
use tauri::{AppHandle, Manager, Runtime};

use super::list::{locked, note_changed, LightsState};
use super::saved::{address, Device, Saved, Strip};
use super::wire::{FoundLight, LightBrand, LightSearchState};
use crate::commands::hue::transport::is_valid_bridge_addr;
use crate::commands::local_outputs::LocalFacts;
use crate::commands::local_reconnect::wled_asker;
use crate::commands::wled_discovery::{browse_wled_devices, WledDeviceInfo, WledRound};
use crate::network::mdns::MdnsBrowserError;

/// A window that shows what is found asks again every twenty seconds.
const LASTS: Duration = Duration::from_secs(30);
const BETWEEN_ROUNDS: Duration = Duration::from_secs(5);

/// What the network answered, and until when anybody wants to know.
#[derive(Default)]
pub(super) struct Search {
    state: LightSearchState,
    devices: BTreeMap<Ipv4Addr, WledDeviceInfo>,
    until: Option<Instant>,
    /// Moves with every beginning and end, so a round that comes back late says nothing.
    turn: u64,
    /// Something waits for `until`.
    watched: bool,
}

/// Which device a `found_id` names, while it is there.
#[derive(Clone, Debug)]
pub(super) enum Candidate {
    Port(String),
    Wled(WledDeviceInfo),
}

impl Candidate {
    pub(super) fn device(&self) -> Device {
        match self {
            Self::Port(port) => Device::Serial(port.clone()),
            Self::Wled(device) => Device::Wled {
                ip: device.ip.clone(),
                zones: Some(u32::from(device.led_count)),
            },
        }
    }
}

fn id_of_port(port: &str) -> String {
    format!("usb:{port}")
}

fn id_of_wled(ip: Ipv4Addr) -> String {
    format!("wled:{ip}")
}

impl Search {
    pub(super) fn state(&self) -> LightSearchState {
        self.state
    }

    /// The turn that is to look, unless one does or this computer cannot.
    fn begin(&mut self, now: Instant) -> Option<u64> {
        self.until = Some(now + LASTS);
        if !matches!(
            self.state,
            LightSearchState::Idle | LightSearchState::Failed
        ) {
            return None;
        }
        self.state = LightSearchState::Searching;
        self.turn += 1;
        Some(self.turn)
    }

    fn end(&mut self) {
        let turn = self.turn + 1;
        let watched = self.watched;
        *self = Self {
            turn,
            watched,
            ..Self::default()
        };
    }

    /// What a round of `turn` came to. True when another is to follow.
    fn heard(&mut self, turn: u64, round: WledRound) -> bool {
        if turn != self.turn {
            return false;
        }
        match round {
            Ok(devices) => {
                self.state = LightSearchState::Listening;
                // One that is not heard this time stays: a lost advert is no device that went.
                for device in devices {
                    self.answered(device);
                }
                true
            }
            Err(error) => {
                warn!("[lights] the search ended: {error}");
                self.state = match error {
                    MdnsBrowserError::Unsupported => LightSearchState::Unsupported,
                    _ => LightSearchState::Failed,
                };
                false
            }
        }
    }

    fn answered(&mut self, device: WledDeviceInfo) -> Option<Ipv4Addr> {
        let ip = address(&device.ip)?;
        self.devices.insert(ip, device);
        Some(ip)
    }

    /// Nobody asked for so long that nobody looks any more.
    fn is_over(&self, now: Instant) -> bool {
        self.until.is_none_or(|until| now >= until)
    }

    /// USB devices first, each kind in the order of its addresses.
    pub(super) fn found(&self, saved: &Saved, local: &LocalFacts) -> Vec<FoundLight> {
        let light_on = |device: &Device| {
            let mut strips = saved.strips.iter();
            let strip = strips.find(|strip| strip.device.is_same(device));
            strip.map(|strip| strip.id.clone())
        };
        let ports = local.ports.iter().flatten();
        let cables = ports.filter(|(_, listed)| listed.supported);
        let cables = cables.map(|(port, listed)| FoundLight {
            found_id: id_of_port(port),
            brands: vec![LightBrand::LumaSync, LightBrand::Adalight],
            device_name: listed.product.clone(),
            address: port.clone(),
            device_zones: None,
            light_id: light_on(&Device::Serial(port.clone())),
            maybe_light_id: None,
        });
        let devices = self.devices.iter().map(|(ip, device)| FoundLight {
            found_id: id_of_wled(*ip),
            brands: vec![LightBrand::Wled],
            device_name: device.name.clone(),
            address: ip.to_string(),
            device_zones: (device.led_count > 0).then_some(u32::from(device.led_count)),
            light_id: light_on(&Device::Wled {
                ip: ip.to_string(),
                zones: None,
            }),
            maybe_light_id: None,
        });
        let missing_cable = only_one(saved, |strip| lacks_its_port(strip, local));
        let missing_device = only_one(saved, |strip| self.lacks_its_device(strip, local));
        let mut found: Vec<FoundLight> = cables.chain(devices).collect();
        for one in found.iter_mut().filter(|one| one.light_id.is_none()) {
            let is_wled = one.brands.contains(&LightBrand::Wled);
            let missing = if is_wled {
                &missing_device
            } else {
                &missing_cable
            };
            one.maybe_light_id.clone_from(missing);
        }
        found
    }

    /// Only where something says so: a device that is off is asked by nobody.
    fn lacks_its_device(&self, strip: &Strip, local: &LocalFacts) -> bool {
        let ip = match &strip.device {
            Device::None => return true,
            Device::Wled { ip, .. } => address(ip),
            Device::Serial(_) | Device::Unknown(_) => return false,
        };
        let Some(ip) = ip else { return true };
        if self.devices.contains_key(&ip) {
            return false;
        }
        if local.wled.is_some_and(|bound| bound.ip == ip) {
            return !local.wled_reachable;
        }
        let gave_up = local
            .wled_restore
            .as_ref()
            .is_some_and(|restore| restore.status.is_some() && address(&restore.ip) == Some(ip));
        gave_up || self.state == LightSearchState::Listening
    }

    fn candidate(&self, found_id: &str, local: &LocalFacts) -> Option<Candidate> {
        let mut ports = local.ports.iter().flatten();
        let port = ports.find(|(port, listed)| listed.supported && id_of_port(port) == found_id);
        if let Some((port, _)) = port {
            return Some(Candidate::Port(port.clone()));
        }
        let mut devices = self.devices.iter();
        let device = devices.find(|(ip, _)| id_of_wled(**ip) == found_id);
        device.map(|(_, device)| Candidate::Wled(device.clone()))
    }
}

fn lacks_its_port(strip: &Strip, local: &LocalFacts) -> bool {
    match &strip.device {
        Device::None => true,
        Device::Serial(port) => local
            .ports
            .as_ref()
            .is_some_and(|ports| !ports.contains_key(port)),
        Device::Wled { .. } | Device::Unknown(_) => false,
    }
}

/// With two of them the question would be a guess.
fn only_one(saved: &Saved, lacks: impl Fn(&Strip) -> bool) -> Option<String> {
    let mut missing = saved.strips.iter().filter(|strip| lacks(strip));
    let one = missing.next()?;
    missing.next().is_none().then(|| one.id.clone())
}

type Browse = dyn Fn() -> WledRound + Send + Sync;

/// Managed only by tests: what a round of the search comes to in place of the network's answer.
pub(crate) struct WledBrowseHandle(pub(crate) Arc<Browse>);

fn browser<R: Runtime>(app: &AppHandle<R>) -> Arc<Browse> {
    if let Some(handle) = app.try_state::<WledBrowseHandle>() {
        return Arc::clone(&handle.0);
    }
    if cfg!(test) {
        panic!("a test would look for WLED devices on the network — manage a WledBrowseHandle");
    }
    Arc::new(browse_wled_devices)
}

pub(super) fn start<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<LightsState>() else {
        return;
    };
    let turn = locked(&state.search).begin(Instant::now());
    end_when_over(app);
    let Some(turn) = turn else { return };
    note_changed(app);
    let browse = browser(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<LightsState>();
        loop {
            let browse = Arc::clone(&browse);
            let round = match tauri::async_runtime::spawn_blocking(move || browse()).await {
                Ok(round) => round,
                Err(error) => return warn!("[lights] the search died: {error}"),
            };
            let goes_on = locked(&state.search).heard(turn, round);
            note_changed(&app);
            if !goes_on {
                return;
            }
            tokio::time::sleep(BETWEEN_ROUNDS).await;
            if locked(&state.search).turn != turn {
                return;
            }
        }
    });
}

/// Nobody looks any more: what the network answered goes with it.
pub(crate) fn stop<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<LightsState>() else {
        return;
    };
    let was_wanted = {
        let mut search = locked(&state.search);
        let was_wanted = search.until.is_some();
        search.end();
        was_wanted
    };
    if was_wanted {
        note_changed(app);
    }
}

fn end_when_over<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<LightsState>();
    if std::mem::replace(&mut locked(&state.search).watched, true) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<LightsState>();
        loop {
            let until = {
                let mut search = locked(&state.search);
                if search.is_over(Instant::now()) {
                    let was_wanted = search.until.is_some();
                    search.end();
                    search.watched = false;
                    drop(search);
                    if was_wanted {
                        info!("[lights] nobody asked for the search any more");
                        note_changed(&app);
                    }
                    return;
                }
                search.until
            };
            let until = until.unwrap_or_else(Instant::now);
            tokio::time::sleep_until(until.into()).await;
        }
    });
}

/// What became of a typed address.
pub(super) enum Asked {
    Found(String),
    Invalid,
    NoAnswer(String),
    NoWled(String),
}

/// Asks the WLED device at `typed`, and nobody outside the local network: a name or a public address would
/// have the app fetch from it.
pub(super) async fn ask<R: Runtime>(app: &AppHandle<R>, typed: &str) -> Asked {
    let ip = typed.trim().to_string();
    if !is_valid_bridge_addr(&ip) {
        return Asked::Invalid;
    }
    let device = match ask_device(app, ip).await {
        Ok(device) => device,
        Err(code) if code == "WLED_PROTOCOL_MISMATCH" => return Asked::NoWled(code),
        Err(code) => return Asked::NoAnswer(code),
    };
    let Some(state) = app.try_state::<LightsState>() else {
        return Asked::NoAnswer(String::new());
    };
    let ip = {
        let mut search = locked(&state.search);
        search.until = Some(Instant::now() + LASTS);
        search.answered(device)
    };
    end_when_over(app);
    note_changed(app);
    ip.map_or(Asked::Invalid, |ip| Asked::Found(id_of_wled(ip)))
}

/// What the device says of itself, or the code it was not heard with.
pub(super) async fn ask_device<R: Runtime>(
    app: &AppHandle<R>,
    ip: String,
) -> Result<WledDeviceInfo, String> {
    let ask = wled_asker(app);
    let asked = ip.clone();
    let answer = tauri::async_runtime::spawn_blocking(move || ask(&asked)).await;
    match answer {
        Ok(Ok(device)) => Ok(device),
        Ok(Err(status)) => {
            let why = status.details.as_deref().unwrap_or_default();
            info!("[lights] {ip} is no light: {} {why}", status.code);
            Err(status.code)
        }
        Err(error) => {
            warn!("[lights] asking {ip} died: {error}");
            Err("WLED_DISCOVERY_WORKER_FAILED".to_string())
        }
    }
}

/// The device `found_id` names, unless it has gone.
pub(super) fn candidate<R: Runtime>(
    app: &AppHandle<R>,
    local: &LocalFacts,
    found_id: &str,
) -> Option<Candidate> {
    let state = app.try_state::<LightsState>()?;
    let candidate = locked(&state.search).candidate(found_id, local);
    candidate
}

#[cfg(test)]
#[path = "search_tests.rs"]
mod tests;
