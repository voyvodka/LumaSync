//! What a light can be made of: the USB adapters that are plugged in, and what answered on the network
//! while somebody looked. No port is opened for it, and nobody is asked for a brand that is not offered. docs/architecture/contracts-and-state.md, "A light is
//! added from what was found".

use std::collections::BTreeMap;
use std::net::Ipv4Addr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use ::lights::driver::{Met, Outcome, Part};
use log::{info, warn};
use tauri::{AppHandle, Manager, Runtime};

use super::brand_rows::{BrandRow, Seen};
use super::host::{Asked as To, Finder, Place, Plug, Plugged, Searching, Secret, Sighting};
use super::list::{locked, note_changed, LightsState};
use super::pairing::stops_pairing;
use super::saved::{address, Device, Saved, Strip};
use super::wire::{FoundLight, LightBrand, LightNeeds, LightSearchState, LightSettings};
use crate::commands::hue::transport::is_valid_bridge_addr;
use crate::commands::local_outputs::{ListedPort, LocalFacts};
use crate::commands::local_reconnect::wled_asker;
use crate::commands::wled_discovery::{browse_wled_devices, WledDeviceInfo, WledRound};
use crate::network::mdns::MdnsBrowserError;
use crate::network::own::Network;

/// A window that shows what is found asks again every twenty seconds.
const LASTS: Duration = Duration::from_secs(30);
const BETWEEN_ROUNDS: Duration = Duration::from_secs(5);
/// A lost question is asked again soon.
const SECOND_ROUND: Duration = Duration::from_secs(1);
/// Rows of the other brands, the first that came: whoever is on the network can answer for as many lights as it
/// likes. WLED devices are not counted, or a home full of them would lose some.
const MOST_FOUND: usize = 64;

/// A light of another brand that answered, or that was typed because it answers nobody.
#[derive(Clone, Debug, Default, PartialEq)]
struct Other {
    met: Met,
    /// What the user said with its address, for the add that follows.
    said: LightSettings,
}

/// What the network answered, and until when anybody wants to know.
#[derive(Default)]
pub(super) struct Search {
    state: LightSearchState,
    devices: BTreeMap<Ipv4Addr, WledDeviceInfo>,
    /// A program on this computer is at `HERE`.
    others: BTreeMap<(Ipv4Addr, LightBrand), Other>,
    /// As the system listed them last. None is opened.
    hids: BTreeMap<LightBrand, Vec<Plugged>>,
    /// The lights behind one connection, by its `found_id`, once somebody pressed on it.
    parts: BTreeMap<String, Vec<Part>>,
    /// What a light gave whoever pressed its button, by its `found_id`. In no keychain before the light is added.
    keys: BTreeMap<String, Secret>,
    /// The other brands are asked and heard for as long as this is here.
    asking: Option<Searching>,
    until: Option<Instant>,
    /// Moves with every beginning and end, so a round that comes back late says nothing.
    turn: u64,
    /// Something waits for `until`.
    watched: bool,
}

/// Which device a `found_id` names, while it is there.
#[derive(Clone, Debug)]
pub(super) enum Candidate {
    /// What it is only the user knows, where it can be of several `brands`.
    Port {
        port: String,
        plug: Option<Plug>,
        brands: Vec<LightBrand>,
    },
    /// The port of a USB board nobody knows, to which the user said yes.
    Unknown(String),
    Wled(WledDeviceInfo),
    Other(Found),
}

/// A light of another brand, as far as it is known before it is opened.
#[derive(Clone, Debug)]
pub(super) struct Found {
    pub brand: LightBrand,
    /// As a row has it. `None` for a program on this computer.
    pub address: Option<String>,
    pub plug: Option<Plug>,
    pub met: Met,
    pub said: LightSettings,
    pub part: Option<Part>,
    pub key: Option<Secret>,
}

impl Found {
    /// What stands between it and an add, as far as that is known before it is opened.
    pub(super) fn needs(&self) -> Option<LightNeeds> {
        if self.brand.needs_a_key() {
            return self.key.is_none().then_some(LightNeeds::Pairing);
        }
        // A board answers, and a header of it says nothing of what is on it.
        let cannot_say = self.part.is_some() && self.brand.asks_for("zones");
        let lacks = self.said.zones.is_none() && cannot_say;
        (lacks || self.brand.lacks(self.said) == Some("zones")).then_some(LightNeeds::Zones)
    }
}

/// Where a program on this computer answers.
const HERE: Ipv4Addr = Ipv4Addr::LOCALHOST;

fn seen_on(port: &str) -> Seen {
    Seen {
        address: port.to_string(),
        ..Seen::default()
    }
}

fn seen_as_wled(device: &WledDeviceInfo) -> Seen {
    Seen {
        brand: Some(LightBrand::WLED),
        address: device.ip.clone(),
        identity: device.mac.as_ref().map(|mac| mac.to_lowercase()),
        ..Seen::default()
    }
}

fn id_of_port(port: &str) -> String {
    format!("usb:{port}")
}

fn id_of(brand: LightBrand, ip: Ipv4Addr) -> String {
    format!("{}:{ip}", brand.name())
}

fn id_of_wled(ip: Ipv4Addr) -> String {
    id_of(LightBrand::WLED, ip)
}

/// What a port can be. The allowlist's adapters carry any strip; one beyond it only what its ids name.
fn brands_on(port: &ListedPort, offered: &[LightBrand]) -> Vec<LightBrand> {
    const OF_A_STRIP: [LightBrand; 2] = [LightBrand::LUMASYNC, LightBrand::ADALIGHT];
    let strips = OF_A_STRIP.iter().filter(|_| port.supported);
    let named = offered
        .iter()
        .filter(|brand| !OF_A_STRIP.contains(brand) && brand.can_be_on(port));
    strips.chain(named).copied().collect()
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
        self.asking = None;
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

    /// True when it is news. What the user said of it stays where nothing else is said.
    fn joins(&mut self, key: (Ipv4Addr, LightBrand), mut other: Other) -> bool {
        let known = self.others.get(&key);
        if let Some(Other { said, .. }) = known {
            other.said = other.said.or(*said);
        }
        let is_news = known != Some(&other);
        self.others.insert(key, other);
        is_news
    }

    /// The other brands are asked from now on, unless `turn` is over by now.
    fn asks(&mut self, turn: u64, asking: Searching) -> bool {
        let is_on = turn == self.turn;
        if is_on {
            self.asking = Some(asking);
        }
        is_on
    }

    /// The next round. False when there is none.
    fn asks_again(&mut self, turn: u64) -> bool {
        match self.asking.as_mut().filter(|_| turn == self.turn) {
            Some(asking) => {
                asking.again();
                true
            }
            None => false,
        }
    }

    /// An answer to the search of `turn`. True when it is news: every light answers every round.
    fn sighted(&mut self, turn: u64, sighting: Sighting) -> bool {
        let Some((key, other)) = read(sighting).filter(|_| turn == self.turn) else {
            return false;
        };
        let has_a_place = self.others.contains_key(&key) || self.others.len() < MOST_FOUND;
        has_a_place && self.joins(key, other)
    }

    /// Nobody asked for so long that nobody looks any more.
    fn is_over(&self, now: Instant) -> bool {
        self.until.is_none_or(|until| now >= until)
    }

    /// USB devices first, each kind in the order of its addresses.
    pub(super) fn found(
        &self,
        saved: &Saved,
        local: &LocalFacts,
        offered: &[LightBrand],
    ) -> Vec<FoundLight> {
        let light_on = |seen: &Seen| saved.light_on(seen, local, offered);
        let ports = local.ports.iter().flatten();
        let cables = ports.map(|(port, listed)| FoundLight {
            found_id: id_of_port(port),
            brands: brands_on(listed, offered),
            device_name: listed.product.clone(),
            model: None,
            variant: None,
            address: port.clone(),
            part: None,
            part_kind: None,
            needs: match &brands_on(listed, offered)[..] {
                [only] => (only.lacks(LightSettings::default()) == Some("zones"))
                    .then_some(LightNeeds::Zones),
                _ => None,
            },
            device_zones: None,
            light_id: light_on(&seen_on(port)),
            maybe_light_id: None,
        });
        let cables = cables.filter(|found| !found.brands.is_empty());
        let devices = self.devices.iter().map(|(ip, device)| FoundLight {
            found_id: id_of_wled(*ip),
            brands: vec![LightBrand::WLED],
            device_name: device.name.clone(),
            model: None,
            variant: None,
            address: ip.to_string(),
            part: None,
            part_kind: None,
            needs: None,
            device_zones: (device.led_count > 0).then_some(u32::from(device.led_count)),
            light_id: light_on(&seen_as_wled(device)),
            maybe_light_id: None,
        });
        let others = self.of_others().map(|(found_id, found, seen)| {
            let needs = found.needs();
            let on_the_network = found.address.filter(|_| !found.brand.is_hid());
            let is_the_only_one = self.parts.contains_key(&found_id);
            let name = match found.part {
                Some(Part { ref name, .. }) if !is_the_only_one => name.clone(),
                _ => found.met.name,
            };
            let part = found.part.filter(|_| !is_the_only_one);
            FoundLight {
                found_id,
                brands: vec![found.brand],
                device_name: name,
                model: found.met.model,
                variant: found.said.variant,
                address: on_the_network.unwrap_or_default(),
                part_kind: part.as_ref().and_then(|part| Some(part.kind?.into())),
                part: part.map(|part| part.part),
                needs,
                device_zones: found.said.zones.map(u32::from),
                light_id: light_on(&seen),
                maybe_light_id: None,
            }
        });
        let mut found: Vec<FoundLight> = cables.chain(devices).chain(others).collect();
        // Where it has no address of its own nothing says which one is missing.
        let has_an_address = |one: &&mut FoundLight| !one.address.is_empty();
        for one in found.iter_mut().filter(has_an_address) {
            if one.light_id.is_none() {
                one.maybe_light_id = self.perhaps(one, saved, local, offered);
            }
        }
        found
    }

    /// The lights of the other brands, one row for each part of a device whose parts are known.
    fn of_others(&self) -> impl Iterator<Item = (String, Found, Seen)> + '_ {
        let answered = self.others.iter().map(|((ip, brand), other)| {
            let found = Found {
                brand: *brand,
                address: (!brand.is_here()).then(|| ip.to_string()),
                plug: None,
                met: other.met.clone(),
                said: other.said,
                part: None,
                key: self.keys.get(&id_of(*brand, *ip)).cloned(),
            };
            let seen = Seen {
                brand: Some(*brand),
                address: ip.to_string(),
                identity: other.met.identity.clone(),
                ..Seen::default()
            };
            (id_of(*brand, *ip), found, seen)
        });
        let plugged = self.hids.iter().flat_map(|(brand, all)| {
            all.iter().filter_map(|on| {
                let Place::Hid(path) = &on.place else {
                    return None;
                };
                let found = Found {
                    brand: *brand,
                    address: Some(path.clone()),
                    plug: Some(on.plug.clone()),
                    met: Met {
                        name: on.name.clone(),
                        ..Met::default()
                    },
                    said: LightSettings::default(),
                    part: None,
                    key: None,
                };
                let seen = Seen {
                    brand: Some(*brand),
                    address: path.clone(),
                    hids: all.clone(),
                    ..Seen::default()
                };
                Some((format!("{}:{path}", brand.name()), found, seen))
            })
        });
        let whole = answered.chain(plugged);
        whole.flat_map(|(id, found, seen)| {
            let Some(parts) = self.parts.get(&id) else {
                return vec![(id, found, seen)];
            };
            let each = parts.iter().map(|part| {
                let (mut found, mut seen) = (found.clone(), seen.clone());
                found.part = Some(part.clone());
                seen.part = Some(part.clone());
                // The only one is the device itself.
                let id = match parts.len() {
                    1 => id.clone(),
                    _ => format!("{id}#{}", part.part),
                };
                (id, found, seen)
            });
            each.collect()
        })
    }

    /// The system's list of that brand in the search of `turn`. True when it is news.
    fn lists(&mut self, turn: u64, brand: LightBrand, plugged: Vec<Plugged>) -> bool {
        if turn != self.turn {
            return false;
        }
        let before = self.hids.insert(brand, plugged);
        before.unwrap_or_default() != self.hids[&brand]
    }

    /// The one light such a device could be: of these brands, and without its own. With two of them the
    /// question would be a guess.
    fn perhaps(
        &self,
        found: &FoundLight,
        saved: &Saved,
        local: &LocalFacts,
        offered: &[LightBrand],
    ) -> Option<String> {
        let brands = &found.brands;
        let port = local
            .ports
            .as_ref()
            .and_then(|ports| ports.get(&found.address));
        let usb = port.and_then(|port| port.usb.as_ref());
        let is_a_strip = |strip: &&Strip| {
            let on_a_cable = brands.contains(&LightBrand::LUMASYNC) && lacks_its_port(strip, local);
            let is_wled = brands.contains(&LightBrand::WLED);
            on_a_cable || (is_wled && self.lacks_its_device(strip, local))
        };
        let is_a_row = |row: &&BrandRow| {
            let is_of_these = brands.iter().any(|brand| row.is_of(*brand));
            is_of_these && row.could_be_on(usb) && self.lacks_its_light(row, local)
        };
        let strips = saved.strips.iter().filter(is_a_strip);
        let rows = saved.offered_rows(offered).filter(is_a_row);
        let ids = strips.map(|strip| &strip.id).chain(rows.map(|row| &row.id));
        let mut missing = ids.cloned();
        let one = missing.next()?;
        missing.next().is_none().then_some(one)
    }

    fn lacks_its_light(&self, row: &BrandRow, local: &LocalFacts) -> bool {
        let Some(place) = row.address.as_deref() else {
            return true;
        };
        match address(place) {
            Some(ip) => {
                let is_here = |(at, brand): &(Ipv4Addr, LightBrand)| *at == ip && row.is_of(*brand);
                self.state == LightSearchState::Listening && !self.others.keys().any(is_here)
            }
            None => local.ports.is_some() && row.port(local).is_none(),
        }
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

    fn candidate(
        &self,
        found_id: &str,
        local: &LocalFacts,
        offered: &[LightBrand],
    ) -> Option<(Candidate, Seen)> {
        let mut ports = local.ports.iter().flatten();
        let is_it = |(port, listed): &(&String, &ListedPort)| {
            id_of_port(port) == found_id && !brands_on(listed, offered).is_empty()
        };
        if let Some((port, listed)) = ports.find(is_it) {
            let candidate = Candidate::Port {
                port: port.clone(),
                plug: listed.usb.clone(),
                brands: brands_on(listed, offered),
            };
            return Some((candidate, seen_on(port)));
        }
        let mut devices = self.devices.iter();
        if let Some((_, device)) = devices.find(|(ip, _)| id_of_wled(**ip) == found_id) {
            return Some((Candidate::Wled(device.clone()), seen_as_wled(device)));
        }
        let mut others = self.of_others();
        let (_, found, seen) = others.find(|(id, ..)| id == found_id)?;
        Some((Candidate::Other(found), seen))
    }
}

fn lacks_its_port(strip: &Strip, local: &LocalFacts) -> bool {
    match &strip.device {
        Device::None => true,
        Device::Serial(port) => is_unplugged(port, local),
        Device::Wled { .. } | Device::Unknown(_) => false,
    }
}

fn is_unplugged(port: &str, local: &LocalFacts) -> bool {
    let ports = local.ports.as_ref();
    ports.is_some_and(|ports| !ports.contains_key(port))
}

fn read(sighting: Sighting) -> Option<((Ipv4Addr, LightBrand), Other)> {
    let ip = match sighting.place {
        Place::Net(ip) => ip,
        Place::Here => HERE,
        Place::Port(_) | Place::Hid(_) => return None,
    };
    let brand = LightBrand::named(sighting.brand)?;
    let other = Other {
        met: sighting.met,
        said: LightSettings::default(),
    };
    Some(((ip, brand), other))
}

/// Managed only by tests: the brands that are offered, and a network of made-up lights.
#[cfg(test)]
pub(crate) struct BrandsHandle {
    pub(crate) offered: Vec<&'static str>,
    pub(crate) air: Arc<super::host::Air>,
    /// This computer's.
    pub(crate) networks: Vec<Network>,
}

/// The brands a light can be added of. Everything here asks this, and no brand beside it.
pub(crate) fn offers<R: Runtime>(app: &AppHandle<R>) -> Vec<LightBrand> {
    #[cfg(test)]
    if let Some(handle) = app.try_state::<BrandsHandle>() {
        let named = handle
            .offered
            .iter()
            .filter_map(|name| LightBrand::named(name));
        return named.collect();
    }
    #[cfg(not(test))]
    let _ = app;
    LightBrand::offered()
}

fn finder<R: Runtime>(app: &AppHandle<R>) -> Finder {
    #[cfg(test)]
    if let Some(handle) = app.try_state::<BrandsHandle>() {
        return Finder::over(&handle.air);
    }
    if cfg!(test) {
        panic!("a test would look for lights on the network — manage a BrandsHandle");
    }
    Finder::new(&app.state::<LightsState>().sockets)
}

/// The HID devices of `brand`, as the system lists them. Blocks for as long as one hangs.
pub(super) fn plugged<R: Runtime>(app: &AppHandle<R>, brand: &str) -> Outcome<Vec<Plugged>> {
    let state = app.state::<LightsState>();
    state.finder.get_or_init(|| finder(app)).plugged(brand)
}

/// The networks this computer stands in.
async fn networks<R: Runtime>(app: &AppHandle<R>) -> Vec<Network> {
    #[cfg(test)]
    if let Some(handle) = app.try_state::<BrandsHandle>() {
        return handle.networks.clone();
    }
    if cfg!(test) {
        // A test says the same on every computer.
        return Vec::new();
    }
    #[cfg(not(test))]
    let _ = app;
    let own = tauri::async_runtime::spawn_blocking(Network::own).await;
    own.unwrap_or_default()
}

/// The names of those that answer a question.
fn asked(brands: &[LightBrand]) -> Vec<&'static str> {
    let asked = brands.iter().filter(|brand| brand.is_asked());
    asked.map(|brand| brand.name()).collect()
}

/// Lists the HID devices of the brands that are offered for as long as `turn` lasts. Beside the questions: a list
/// can hang on one device.
fn look_for_hids<R: Runtime>(app: &AppHandle<R>, turn: u64) {
    let mut brands = offers(app);
    brands.retain(|brand| brand.is_hid());
    if brands.is_empty() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let (of, brands) = (app.clone(), brands.clone());
            let looked = tauri::async_runtime::spawn_blocking(move || {
                for brand in brands {
                    // A list that did not come is no empty one.
                    let Ok(plugged) = plugged(&of, brand.name()) else {
                        continue;
                    };
                    let state = of.state::<LightsState>();
                    let is_news = locked(&state.search).lists(turn, brand, plugged);
                    if is_news {
                        note_changed(&of);
                    }
                }
            });
            if let Err(error) = looked.await {
                return warn!("[lights] the look for HID devices died: {error}");
            }
            tokio::time::sleep(BETWEEN_ROUNDS).await;
            if locked(&app.state::<LightsState>().search).turn != turn {
                return;
            }
        }
    });
}

/// Asks for lights of the other brands for as long as `turn` lasts. While none of them is offered, nothing
/// is sent and no socket is there.
fn ask_the_others<R: Runtime>(app: &AppHandle<R>, turn: u64) {
    let mut brands = offers(app);
    brands.retain(|brand| brand.is_searched());
    let brands: Vec<_> = brands.into_iter().map(LightBrand::name).collect();
    if brands.is_empty() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let (of, state) = (app.clone(), app.state::<LightsState>());
        // It can wait for a port that is just being let go of.
        let begun = tauri::async_runtime::spawn_blocking(move || {
            // The page can have been left before this thread had its turn.
            if locked(&of.state::<LightsState>().search).turn != turn {
                return None;
            }
            let tells = of.clone();
            let asking = finder(&of).asks(&brands, To::Everybody, move |sighting| {
                let state = tells.state::<LightsState>();
                let is_news = locked(&state.search).sighted(turn, sighting);
                if is_news {
                    note_changed(&tells);
                }
            });
            Some(asking)
        });
        match begun.await {
            Ok(Some(asking)) => {
                if !locked(&state.search).asks(turn, asking) {
                    return;
                }
            }
            Ok(None) => return,
            Err(error) => return warn!("[lights] the search for other brands died: {error}"),
        }
        let mut pause = SECOND_ROUND;
        loop {
            tokio::time::sleep(pause).await;
            if !locked(&state.search).asks_again(turn) {
                return;
            }
            pause = BETWEEN_ROUNDS;
        }
    });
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
    ask_the_others(app, turn);
    look_for_hids(app, turn);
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

/// Nobody looks any more: what the network answered goes with it, and nobody is there to press a button.
pub(crate) fn stop<R: Runtime>(app: &AppHandle<R>) {
    stops_pairing(app);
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

/// The end of the search comes to be noticed, as if its time were over: `was_wanted`, or it had been ended before.
#[cfg(test)]
pub(super) fn is_noticed_as_over<R: Runtime>(app: &AppHandle<R>, was_wanted: bool) {
    let state = app.state::<LightsState>();
    {
        let mut search = locked(&state.search);
        search.watched = false;
        search.until = was_wanted.then(Instant::now);
    }
    end_when_over(app);
    crate::test_wait::wait_until("nobody noticed", || !locked(&state.search).watched);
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
                    // One that was ended before had its pairing stopped then, and another may be under way.
                    if was_wanted {
                        stops_pairing(&app);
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
    /// With the code of whoever was asked, where there is one.
    NoAnswer(Option<String>),
    NoWled(String),
    /// The setting that is missing.
    Needs(&'static str),
}

/// Nobody was asked: the brand is not offered, or no address finds one of it.
const NOT_ASKED: &str = "no light of this brand is asked for at an address";

/// Asks who is at `typed`, and nobody outside the local network: a name or a public address would have the
/// app fetch from it. `named`: only that brand is asked, and one that never answers is taken as typed.
pub(super) async fn ask<R: Runtime>(
    app: &AppHandle<R>,
    typed: &str,
    named: Option<&str>,
    settings: LightSettings,
) -> Asked {
    let typed = typed.trim().to_string();
    let ip = address(&typed).filter(|_| is_valid_bridge_addr(&typed));
    let Some(ip) = ip else {
        return Asked::Invalid;
    };
    if networks(app).await.iter().any(|own| own.is_no_device(ip)) {
        return Asked::Invalid;
    }
    let settings = settings.read();
    let mut brands = offers(app);
    if let Some(named) = named {
        brands.retain(|brand| brand.name() == named);
        if let Some(brand) = brands.first().filter(|brand| brand.is_mute()) {
            return take_as_typed(app, *brand, ip, settings);
        }
    }
    let asks_wled = brands.contains(&LightBrand::WLED);
    let others = asked(&brands);
    if !asks_wled && others.is_empty() {
        return Asked::NoAnswer(Some(NOT_ASKED.to_string()));
    }
    // Beside each other, and WLED is before the others in the crate's order.
    let wled = async {
        match asks_wled {
            true => ask_device(app, typed).await.map_err(Some),
            false => Err(None),
        }
    };
    let (wled, other) = tokio::join!(wled, look_at(app, others, ip));
    match (wled, other) {
        (Ok(device), _) => {
            let id = joins(app, |search| search.answered(device));
            id.map_or(Asked::Invalid, |ip| Asked::Found(id_of_wled(ip)))
        }
        (Err(_), Some((key, other))) => {
            let said = settings;
            joins(app, |search| search.joins(key, Other { said, ..other }));
            Asked::Found(id_of(key.1, key.0))
        }
        (Err(Some(code)), None) if code == "WLED_PROTOCOL_MISMATCH" => Asked::NoWled(code),
        (Err(code), None) => Asked::NoAnswer(code),
    }
}

/// Without a packet: it would answer none.
fn take_as_typed<R: Runtime>(
    app: &AppHandle<R>,
    brand: LightBrand,
    ip: Ipv4Addr,
    settings: LightSettings,
) -> Asked {
    if !(ip.is_private() || ip.is_link_local()) {
        return Asked::Invalid;
    }
    if let Some(setting) = brand.lacks(settings) {
        return Asked::Needs(setting);
    }
    let other = Other {
        said: settings,
        ..Other::default()
    };
    joins(app, |search| search.joins((ip, brand), other));
    Asked::Found(id_of(brand, ip))
}

/// What is at a typed address stays for as long as the answer to a search does.
fn joins<R: Runtime, T>(app: &AppHandle<R>, join: impl FnOnce(&mut Search) -> T) -> T {
    let state = app.state::<LightsState>();
    let joined = {
        let mut search = locked(&state.search);
        search.until = Some(Instant::now() + LASTS);
        join(&mut search)
    };
    end_when_over(app);
    note_changed(app);
    joined
}

/// `found_id` has these lights, and several take its place in what was found. False where it has gone.
pub(super) fn has_parts<R: Runtime>(app: &AppHandle<R>, found_id: &str, parts: Vec<Part>) -> bool {
    joins(app, |search| {
        let is_there = search.of_others().any(|(id, ..)| id == found_id);
        if is_there {
            search.parts.insert(found_id.to_string(), parts);
        }
        is_there
    })
}

/// `found_id` gave its key, which goes with what was found. False where it has gone.
pub(super) fn has_key<R: Runtime>(app: &AppHandle<R>, found_id: &str, key: Secret) -> bool {
    joins(app, |search| {
        let is_there = search.of_others().any(|(id, ..)| id == found_id);
        if is_there {
            search.keys.insert(found_id.to_string(), key);
        }
        is_there
    })
}

async fn look_at<R: Runtime>(
    app: &AppHandle<R>,
    brands: Vec<&'static str>,
    ip: Ipv4Addr,
) -> Option<((Ipv4Addr, LightBrand), Other)> {
    if brands.is_empty() {
        return None;
    }
    let app = app.clone();
    let looked =
        tauri::async_runtime::spawn_blocking(move || finder(&app).at(&brands, &Place::Net(ip)));
    match looked.await {
        Ok(sighting) => read(sighting?),
        Err(error) => {
            warn!("[lights] looking at {ip} died: {error}");
            None
        }
    }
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

/// A USB port that is listed and not opened.
fn unknown_board(local: &LocalFacts, found_id: &str) -> Option<(Candidate, Seen)> {
    let mut ports = local.ports.iter().flatten();
    let (port, _) = ports.find(|(port, listed)| {
        id_of_port(port) == found_id && !listed.supported && listed.usb.is_some()
    })?;
    Some((Candidate::Unknown(port.clone()), seen_on(port)))
}

/// The device `found_id` names, unless it has gone. `is_allowed`: the user said yes to a USB board there, so
/// nothing but a USB port is it.
pub(super) fn candidate<R: Runtime>(
    app: &AppHandle<R>,
    local: &LocalFacts,
    found_id: &str,
    is_allowed: bool,
) -> Option<(Candidate, Seen)> {
    let unknown = is_allowed.then(|| unknown_board(local, found_id)).flatten();
    if unknown.is_some() {
        return unknown;
    }
    let state = app.try_state::<LightsState>()?;
    let offered = offers(app);
    let candidate = locked(&state.search).candidate(found_id, local, &offered);
    candidate.filter(|(candidate, _)| !is_allowed || matches!(candidate, Candidate::Port { .. }))
}

#[cfg(test)]
#[path = "search_tests.rs"]
mod tests;
