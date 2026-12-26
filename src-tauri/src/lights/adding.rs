//! What is found becomes a light, or the new device of one that is there. The device is opened before
//! anything is written, and the write that saves it switches the light on, so a light that is in the list
//! had a device that worked. docs/architecture/contracts-and-state.md, "A light is added from what was
//! found".

use ::lights::driver::{Met, Outcome, Trouble, UserStep};
use log::{info, warn};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager, Runtime};

use super::brand_rows::{self, of_plug, BrandRow, Known, SavedBrand, Seen, Settings};
use super::commands::off_the_workers;
use super::host::{Key, LightSpec, Plug};
use super::keys;
use super::list::{snapshot, strips_now, LightsState};
use super::roster::{own_order, Roster, Threads};
use super::saved::{self, Device, Saved, MOST_LIGHTS};
use super::search::{self, ask_device, Asked, Candidate, Found};
use super::standing::{of_a_refusal, port_trouble};
use super::switch::{edit_rows, switch_lights, LightChoice, Switched};
use super::wire::{
    FindLightResult, LightBrand, LightDeviceResult, LightPartKind, LightReason, LightSettings,
    LightState, LightsSnapshot, UsbLightBrand, HUE_LIGHT_ID,
};
use crate::commands::allowed_boards::{to_keep, to_saved, UsbBoard};
use crate::commands::device_connection::open_for_a_new_light;
use crate::commands::led_output::FirmwareProfile;
use crate::commands::lighting_mode::outputs::{
    follow_switched, output_connected, port_is_back, ConnectedBy,
};
use crate::commands::local_outputs::{disconnect_serial_with, LocalOutputRegistry, UsbOutputPlan};
use crate::commands::shell_state::{update_from_rust, ShellStateStore};
use crate::commands::status::CommandStatus;
use crate::commands::wled_discovery::{sink_config, WledConnectRequest};
use crate::commands::wled_sink::WledProtocol;
use crate::models::led_strips::{
    add_strip, allow_board, edit_strip, new_strip_id, LedStrip, StripHardware, StripTransport,
};

// One constructor for each command: the contract check reads its codes there.

fn find_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

fn add_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

fn replace_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

/// What `find_light_at` comes to.
#[derive(Clone, Debug)]
pub(super) enum Find {
    /// By its `found_id`.
    Found(String),
    AddressInvalid,
    NoAnswer(Option<String>),
    OtherDevice(Option<String>),
    /// What the user has to say of it, since it cannot.
    NeedsSetting(&'static str),
}

impl Find {
    pub(super) fn answer(self, snapshot: LightsSnapshot) -> FindLightResult {
        let mut found_id = None;
        let status = match self {
            Self::Found(id) => {
                found_id = Some(id);
                find_status("LIGHT_FOUND", "There is a light at the address.", None)
            }
            Self::AddressInvalid => find_status(
                "LIGHT_ADDRESS_INVALID",
                "This is no address in the local network.",
                None,
            ),
            Self::NoAnswer(details) => find_status(
                "LIGHT_NO_ANSWER",
                "Nothing answered at the address.",
                details,
            ),
            Self::OtherDevice(details) => find_status(
                "LIGHT_OTHER_DEVICE",
                "What answered is no light of this brand.",
                details,
            ),
            Self::NeedsSetting(setting) => find_status(
                "LIGHT_NEEDS_SETTING",
                "Such a light cannot say this of itself.",
                Some(setting.to_string()),
            ),
        };
        FindLightResult {
            status,
            found_id,
            snapshot,
        }
    }
}

/// What `add_light` comes to.
#[derive(Clone, Debug)]
pub(super) enum Add {
    /// By the light's id, as in `AlreadyAdded`.
    Added(String),
    AlreadyAdded(String),
    Gone,
    NotOpened(LightReason, Option<String>),
    LimitReached,
    NotSaved(String),
    /// What the user has to say of it, since it cannot.
    NeedsSetting(&'static str),
    /// Each of them is in what was found by now, and becomes a light by itself.
    HasParts,
    KeyNotSaved(String),
}

impl Add {
    pub(super) fn answer(self, snapshot: LightsSnapshot) -> LightDeviceResult {
        let (mut light_id, mut reason) = (None, None);
        let status = match self {
            Self::Added(id) => {
                light_id = Some(id);
                add_status("LIGHT_ADDED", "The light was added.", None)
            }
            Self::AlreadyAdded(id) => {
                light_id = Some(id);
                add_status(
                    "LIGHT_ALREADY_ADDED",
                    "The device is a light already.",
                    None,
                )
            }
            Self::Gone => add_status("LIGHT_GONE", "The device is not there any more.", None),
            Self::NotOpened(why, details) => {
                reason = Some(why);
                add_status(
                    "LIGHT_NOT_OPENED",
                    "The device could not be opened.",
                    details,
                )
            }
            Self::LimitReached => {
                add_status("LIGHT_LIMIT_REACHED", "There are too many lights.", None)
            }
            Self::NotSaved(error) => {
                add_status("LIGHT_NOT_SAVED", "The light was not saved.", Some(error))
            }
            Self::NeedsSetting(setting) => add_status(
                "LIGHT_NEEDS_SETTING",
                "Such a light cannot say this of itself.",
                Some(setting.to_string()),
            ),
            Self::HasParts => add_status(
                "LIGHT_HAS_PARTS",
                "The device has several lights, which are found one by one now.",
                None,
            ),
            Self::KeyNotSaved(error) => add_status(
                "LIGHT_SECRET_NOT_SAVED",
                "The keychain did not take the light's key.",
                Some(error),
            ),
        };
        LightDeviceResult {
            status,
            light_id,
            reason,
            snapshot,
        }
    }
}

/// What `replace_light` comes to.
#[derive(Clone, Debug)]
pub(super) enum Replace {
    /// By the light's id, as in `AlreadyAdded`.
    Replaced(String),
    AlreadyAdded(String),
    Gone,
    NotOpened(LightReason, Option<String>),
    NotFound,
    Unsupported,
    NotSaved(String),
    NeedsSetting(&'static str),
    HasParts,
    KeyNotSaved(String),
}

/// What stands between a found device and a row is the same for both.
impl From<Add> for Replace {
    fn from(add: Add) -> Self {
        match add {
            Add::Added(id) => Self::Replaced(id),
            Add::AlreadyAdded(id) => Self::AlreadyAdded(id),
            Add::Gone => Self::Gone,
            Add::NotOpened(reason, details) => Self::NotOpened(reason, details),
            Add::NotSaved(error) => Self::NotSaved(error),
            Add::NeedsSetting(setting) => Self::NeedsSetting(setting),
            Add::HasParts => Self::HasParts,
            Add::KeyNotSaved(error) => Self::KeyNotSaved(error),
            // It takes no place in the list.
            Add::LimitReached => Self::Unsupported,
        }
    }
}

impl Replace {
    pub(super) fn answer(self, snapshot: LightsSnapshot) -> LightDeviceResult {
        let (mut light_id, mut reason) = (None, None);
        let status = match self {
            Self::Replaced(id) => {
                light_id = Some(id);
                replace_status("LIGHT_REPLACED", "The light has the new device.", None)
            }
            Self::AlreadyAdded(id) => {
                light_id = Some(id);
                replace_status(
                    "LIGHT_ALREADY_ADDED",
                    "The device is a light already.",
                    None,
                )
            }
            Self::Gone => replace_status("LIGHT_GONE", "The device is not there any more.", None),
            Self::NotOpened(why, details) => {
                reason = Some(why);
                replace_status(
                    "LIGHT_NOT_OPENED",
                    "The device could not be opened.",
                    details,
                )
            }
            Self::NotFound => replace_status("LIGHT_NOT_FOUND", "There is no such light.", None),
            Self::Unsupported => replace_status(
                "LIGHT_UNSUPPORTED",
                "What this light is on is not changed here.",
                None,
            ),
            Self::NotSaved(error) => {
                replace_status("LIGHT_NOT_SAVED", "The change was not saved.", Some(error))
            }
            Self::NeedsSetting(setting) => replace_status(
                "LIGHT_NEEDS_SETTING",
                "Such a light cannot say this of itself.",
                Some(setting.to_string()),
            ),
            Self::HasParts => replace_status(
                "LIGHT_HAS_PARTS",
                "The device has several lights, which are found one by one now.",
                None,
            ),
            Self::KeyNotSaved(error) => replace_status(
                "LIGHT_SECRET_NOT_SAVED",
                "The keychain did not take the light's key.",
                Some(error),
            ),
        };
        LightDeviceResult {
            status,
            light_id,
            reason,
            snapshot,
        }
    }
}

/// Looks for lights on the network until a while after it was last asked for.
#[tauri::command]
pub async fn start_light_search<R: Runtime>(app: AppHandle<R>) -> LightsSnapshot {
    search::start(&app);
    snapshot(&app)
}

#[tauri::command]
pub async fn stop_light_search<R: Runtime>(app: AppHandle<R>) -> LightsSnapshot {
    search::stop(&app);
    snapshot(&app)
}

/// Asks one address, and nobody else. What answers joins what was found, and so does a light of a named
/// brand that never answers. With no brand named the first of them that answers has it.
#[tauri::command]
pub async fn find_light_at<R: Runtime>(
    app: AppHandle<R>,
    address: String,
    brand: Option<String>,
    settings: Option<LightSettings>,
) -> FindLightResult {
    let settings = settings.unwrap_or_default();
    let asked = search::ask(&app, &address, brand.as_deref(), settings).await;
    let find = match asked {
        Asked::Found(id) => Find::Found(id),
        Asked::Invalid => Find::AddressInvalid,
        Asked::NoAnswer(code) => Find::NoAnswer(code),
        Asked::NoWled(code) => Find::OtherDevice(Some(code)),
        Asked::Needs(setting) => Find::NeedsSetting(setting),
    };
    find.answer(snapshot(&app))
}

/// Makes a found device a light of its own, switched on. `allow_board` is the user's yes to a USB board nobody
/// knows; it is kept with the light.
#[tauri::command]
pub async fn add_light<R: Runtime>(
    app: AppHandle<R>,
    found_id: String,
    brand: Option<String>,
    settings: Option<LightSettings>,
    allow_board: Option<UsbBoard>,
) -> LightDeviceResult {
    let settings = settings.unwrap_or_default().read();
    let added = add_with(&app, &found_id, brand.as_deref(), settings, allow_board).await;
    info!("[lights] {found_id} to be added: {added:?}");
    added.answer(snapshot(&app))
}

/// Gives a light the device that was found in place of its own.
#[tauri::command]
pub async fn replace_light<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    found_id: String,
    brand: Option<UsbLightBrand>,
    allow_board: Option<UsbBoard>,
) -> LightDeviceResult {
    let replaced = replace_with(&app, &id, &found_id, brand, allow_board).await;
    info!("[lights] {id} to be moved to {found_id}: {replaced:?}");
    replaced.answer(snapshot(&app))
}

/// A device that works, as a row holds it.
struct Opened {
    transport: StripTransport,
    /// What the user said it runs, or it said itself.
    profile: Option<FirmwareProfile>,
    /// A board nobody knows, which the user allowed: now, or for the light that has it or had it elsewhere.
    allowed: Option<Plug>,
}

impl Opened {
    fn port(&self) -> Option<&str> {
        match &self.transport {
            StripTransport::Serial { port_name } => Some(port_name),
            StripTransport::Wled { .. } => None,
        }
    }
}

enum NotOpened {
    Gone,
    /// With the port's or the device's own code.
    Because(LightReason, String),
}

/// Nothing is written on it. A USB controller is asked what it runs, which takes some seconds.
async fn open<R: Runtime>(
    app: &AppHandle<R>,
    candidate: &Candidate,
    brand: Option<UsbLightBrand>,
    asked: Option<UsbBoard>,
) -> Result<Opened, NotOpened> {
    match candidate {
        Candidate::Unknown(port) => open_port(app, port, brand, asked).await,
        Candidate::Port { port, brands, .. } if brands.contains(&LightBrand::LUMASYNC) => {
            open_port(app, port, brand, asked).await
        }
        Candidate::Wled(device) => open_wled(app, device.ip.clone()).await,
        // `who_is_it` has sent them another way.
        Candidate::Port { .. } | Candidate::Other(_) => Err(NotOpened::Gone),
    }
}

async fn open_port<R: Runtime>(
    app: &AppHandle<R>,
    port: &str,
    brand: Option<UsbLightBrand>,
    asked: Option<UsbBoard>,
) -> Result<Opened, NotOpened> {
    // A window that connected it before it was a light has asked it by then.
    let registry = app.state::<LocalOutputRegistry>();
    let plug = || registry.facts().ports?.remove(port)?.usb;
    let connected = registry.facts().serial.remove(port);
    let firmware = match connected.filter(|entry| entry.connected) {
        Some(entry) => {
            let is_another = |board: &UsbBoard| !plug().is_some_and(|plug| board.is(&plug));
            if asked.as_ref().is_some_and(is_another) {
                let code = "PORT_UNSUPPORTED".to_string();
                return Err(NotOpened::Because(LightReason::PortRefused, code));
            }
            entry.firmware
        }
        None => {
            let answer = open_for_a_new_light(app, port, asked.clone()).await;
            if !answer.connected {
                let code = answer.status.code;
                let standing = port_trouble(&code);
                return Err(match standing.reason {
                    _ if standing.state == LightState::Unplugged => NotOpened::Gone,
                    Some(reason) => NotOpened::Because(reason, code),
                    None => NotOpened::Because(LightReason::Fault, code),
                });
            }
            answer.firmware
        }
    };
    let said = brand.map(|brand| match brand {
        UsbLightBrand::LumaSync => FirmwareProfile::LumaSyncV1,
        UsbLightBrand::Adalight => FirmwareProfile::Adalight,
    });
    Ok(Opened {
        transport: StripTransport::Serial {
            port_name: port.to_string(),
        },
        profile: said.or(firmware.map(|firmware| firmware.profile)),
        allowed: to_keep(asked, plug()),
    })
}

/// Asked once more: UDP answers nothing, so a device that went since the search would be bound all the same.
async fn open_wled<R: Runtime>(app: &AppHandle<R>, ip: String) -> Result<Opened, NotOpened> {
    let device = ask_device(app, ip).await.map_err(|code| {
        let reason = match code.as_str() {
            "WLED_PROTOCOL_MISMATCH" => LightReason::Fault,
            _ => LightReason::NoAnswer,
        };
        NotOpened::Because(reason, code)
    })?;
    let request = WledConnectRequest {
        device,
        port: None,
        protocol: None,
    };
    let config = sink_config(request).await.map_err(|status| {
        let reason = match status.code.as_str() {
            "WLED_INVALID_LED_COUNT" => LightReason::SetZoneCount,
            _ => LightReason::Fault,
        };
        NotOpened::Because(reason, status.code)
    })?;
    let protocol = match config.protocol {
        WledProtocol::Ddp => "ddp",
        WledProtocol::Drgb => "drgb",
    };
    Ok(Opened {
        transport: StripTransport::Wled {
            sink: json!({
                "ip": config.ip.to_string(),
                "port": config.port,
                "ledCount": config.led_count,
                "protocol": protocol,
            }),
        },
        profile: None,
        allowed: None,
    })
}

fn is_full(lights: &Saved) -> bool {
    let strips_and_hue = lights.strips.len() + usize::from(lights.hue.is_some());
    strips_and_hue + lights.brands.len() >= MOST_LIGHTS
}

/// The write that saves the light and switches it. `edit` says what it was refused for, and nothing is
/// written then.
async fn save<R: Runtime, T: Send + 'static>(
    app: &AppHandle<R>,
    edit: impl FnOnce(&mut Map<String, Value>) -> Result<T, T> + Send + 'static,
) -> Result<Result<T, T>, String> {
    off_the_workers(app, move |app| {
        let mut edited = None;
        update_from_rust(app, |state| {
            let result = edit(state);
            let written = result.is_ok();
            edited = Some(result);
            written
        })?;
        edited.ok_or_else(|| "the settings were not read".to_string())
    })
    .await
}

/// A port that is no light's holds its board and keeps every other app off it.
async fn let_go_again<R: Runtime>(app: &AppHandle<R>, opened: &Opened) {
    if let Some(port) = opened.port() {
        // What it came to is logged there.
        let _ = disconnect_serial_with(app, port).await;
    }
}

/// The lights take it up as they do after a press of its switch.
async fn light_it<R: Runtime>(app: &AppHandle<R>, id: &str, opened: &Opened, switched: Switched) {
    if let Some(port) = opened.port() {
        port_is_back(app, port);
    }
    let choice = LightChoice::from([(id.to_string(), true)]);
    if let Err(error) = follow_switched(app, &choice, switched).await {
        warn!("[lights] {id} was saved, and the lights did not take it up: {error}");
    }
    // The turn has it by now. What is left is for a mode that waited for a strip.
    if let Some(port) = opened.port() {
        let output = UsbOutputPlan::Serial(port.to_string());
        output_connected(app, &output, ConnectedBy::User);
    }
}

async fn add_with<R: Runtime>(
    app: &AppHandle<R>,
    found_id: &str,
    named: Option<&str>,
    settings: LightSettings,
    allow_board: Option<UsbBoard>,
) -> Add {
    let (saved, local) = strips_now(app);
    let Some((candidate, seen)) = search::candidate(app, &local, found_id, allow_board.is_some())
    else {
        return Add::Gone;
    };
    let offered = search::offers(app);
    if let Some(id) = saved.light_on(&seen, &local, &offered) {
        return Add::AlreadyAdded(id);
    }
    if is_full(&saved) {
        return Add::LimitReached;
    }
    let (candidate, brand) = match who_is_it(candidate, named) {
        Ok(Who::OfABrand(found)) => {
            return take_of_a_brand(app, found_id, found, seen, settings, None).await
        }
        Ok(Who::AStrip(candidate, brand)) => (candidate, brand),
        Err(setting) => return Add::NeedsSetting(setting),
    };
    let opened = match open(app, &candidate, brand, allow_board).await {
        Ok(opened) => opened,
        Err(NotOpened::Gone) => return Add::Gone,
        Err(NotOpened::Because(reason, code)) => return Add::NotOpened(reason, Some(code)),
    };
    let (transport, allowed) = (opened.transport.clone(), opened.allowed.clone());
    // A silent controller runs Adalight: no LumaSync firmware is out, and Adalight cannot answer.
    let on_a_port = opened.port().is_some();
    let profile = on_a_port.then(|| opened.profile.unwrap_or(FirmwareProfile::Adalight));
    let saved = save(app, move |state| {
        // The open takes seconds, in which another window can have added it.
        let lights = saved::read(state);
        if let Some(id) = lights.light_on(&seen, &local, &offered) {
            return Err((Add::AlreadyAdded(id), Switched::default()));
        }
        if is_full(&lights) {
            return Err((Add::LimitReached, Switched::default()));
        }
        let (id, switched) = add_in(state, transport, profile);
        keep_allowed(state, &id, allowed);
        Ok((Add::Added(id), switched))
    });
    match saved.await {
        Ok(Ok((added, switched))) => {
            if let Add::Added(id) = &added {
                light_it(app, id, &opened, switched).await;
            }
            added
        }
        Ok(Err((refused, _))) => {
            // The light that is on it has the port now.
            if !matches!(refused, Add::AlreadyAdded(_)) {
                let_go_again(app, &opened).await;
            }
            refused
        }
        Err(error) => {
            let_go_again(app, &opened).await;
            Add::NotSaved(error)
        }
    }
}

/// The yes goes with the device it was given for: `transport` is a new one each time.
fn keep_allowed(state: &mut Map<String, Value>, id: &str, board: Option<Plug>) {
    if let Some(board) = board {
        allow_board(state, id, to_saved(&board));
    }
}

pub(super) enum Who {
    AStrip(Candidate, Option<UsbLightBrand>),
    OfABrand(Found),
}

fn strip_named(name: &str) -> Option<UsbLightBrand> {
    match LightBrand::named(name)? {
        LightBrand::LUMASYNC => Some(UsbLightBrand::LumaSync),
        LightBrand::ADALIGHT => Some(UsbLightBrand::Adalight),
        _ => None,
    }
}

/// `named`: what the user says it is. `Err`: the user has to say it, or said what it cannot be.
pub(super) fn who_is_it(candidate: Candidate, named: Option<&str>) -> Result<Who, &'static str> {
    let (port, plug, brands) = match candidate {
        Candidate::Other(found) => return Ok(Who::OfABrand(found)),
        // The yes was to a strip's controller.
        candidate @ Candidate::Unknown(_) => {
            let strip = named.map(|named| strip_named(named).ok_or("brand"));
            return Ok(Who::AStrip(candidate, strip.transpose()?));
        }
        Candidate::Port { port, plug, brands } => (port, plug, brands),
        candidate @ Candidate::Wled(_) => return Ok(Who::AStrip(candidate, None)),
    };
    let is_a_strips = brands.contains(&LightBrand::LUMASYNC);
    let brand = match (named, &brands[..]) {
        (Some(named), _) => {
            let mut brands = brands.iter();
            Some(brands.find(|brand| brand.name() == named).ok_or("brand")?)
        }
        // A strip's controller can say itself what it runs.
        (None, _) if is_a_strips => None,
        (None, [only]) => Some(only),
        (None, _) => return Err("brand"),
    };
    let strip = brand.and_then(|brand| strip_named(brand.name()));
    match brand {
        Some(&brand) if strip.is_none() => Ok(Who::OfABrand(Found {
            brand,
            address: Some(port),
            plug,
            met: Met::default(),
            said: LightSettings::default(),
            part: None,
            key: None,
        })),
        _ => Ok(Who::AStrip(Candidate::Port { port, plug, brands }, strip)),
    }
}

/// The row such a light gets, as far as that is known before it was opened.
pub(super) fn new_row(found: &Found, said: LightSettings) -> Map<String, Value> {
    let mut row = Map::new();
    row.insert("id".into(), uuid::Uuid::new_v4().to_string().into());
    row.insert("brand".into(), found.brand.name().into());
    row.insert("on".into(), true.into());
    brand_rows::says(&mut row, &said_of(found.brand, said));
    is_on(&mut row, found);
    row
}

/// What of `said` a light of `brand` is asked, as its row has it.
fn said_of(brand: LightBrand, said: LightSettings) -> Map<String, Value> {
    let said = [
        ("zones", said.zones.map(Value::from)),
        ("universe", said.universe.map(Value::from)),
        ("variant", said.variant.map(|variant| variant.name().into())),
    ];
    let asked = said.into_iter().filter(|(name, _)| brand.asks_for(name));
    asked
        .filter_map(|(name, said)| Some((name.to_string(), said?)))
        .collect()
}

/// `row` with the device that was found in place of its own.
fn is_on(row: &mut Map<String, Value>, found: &Found) {
    brand_rows::without_its_device(row);
    let mut has = |field: &str, value: Value| {
        row.insert(field.into(), value);
    };
    if let Some(address) = &found.address {
        has("address", address.as_str().into());
    }
    if let Some(identity) = &found.met.identity {
        has("identity", identity.as_str().into());
    }
    if let Some(plug) = &found.plug {
        has("usb", of_plug(plug).into());
    }
    if let Some(part) = &found.part {
        has("part", part.part.into());
        if let Some(identity) = &part.identity {
            has("partIdentity", identity.as_str().into());
        }
    }
}

/// Why it is no light yet, from what kept the host from asking it.
fn not_looked_at(brand: LightBrand, trouble: Trouble) -> Add {
    match (trouble, of_a_refusal(trouble, brand.is_on_a_cable())) {
        (Trouble::NeedsUser(UserStep::SetZoneCount), _) if brand.asks_for("zones") => {
            Add::NeedsSetting("zones")
        }
        (Trouble::NeedsUser(UserStep::SetUniverse), _) if brand.asks_for("universe") => {
            Add::NeedsSetting("universe")
        }
        (_, Some((reason, code))) => Add::NotOpened(reason, Some(code)),
        (_, None) => Add::Gone,
    }
}

/// Asks the light that `row` would be, with nothing changed on it. Off the workers: it takes seconds.
pub(super) async fn asks<R: Runtime, T: Send + 'static>(
    app: &AppHandle<R>,
    row: &Map<String, Value>,
    ask: impl FnOnce(&dyn Threads, LightSpec) -> Outcome<T> + Send + 'static,
) -> Outcome<T> {
    let (app, row) = (app.clone(), row.clone());
    let asked = tauri::async_runtime::spawn_blocking(move || match app.try_state::<Roster>() {
        Some(roster) => roster.asks(&app, &row, ask),
        None => Err(Trouble::Unsupported),
    });
    asked.await.unwrap_or_else(|error| {
        warn!("[lights] the question to a new light died: {error}");
        Err(Trouble::Garbled("driver"))
    })
}

/// What is saved now has this light already. `of`: the light that is to have it.
fn is_taken<R: Runtime>(app: &AppHandle<R>, seen: &Seen, of: Option<&str>) -> Option<Add> {
    let (saved, local) = strips_now(app);
    if let Some(id) = saved.light_on(seen, &local, &search::offers(app)) {
        return Some(Add::AlreadyAdded(id));
    }
    (of.is_none() && is_full(&saved)).then_some(Add::LimitReached)
}

/// One of the brands that have a thread of their own, as a light of its own or in place of the device `of` had. One
/// at a time: a second look at a kit would find its port taken by the first.
async fn take_of_a_brand<R: Runtime>(
    app: &AppHandle<R>,
    found_id: &str,
    found: Found,
    seen: Seen,
    settings: LightSettings,
    of: Option<&BrandRow>,
) -> Add {
    let taken = {
        let lights = app.state::<LightsState>();
        let _one_at_a_time = lights.one_at_a_time().await;
        // Whoever was ahead can have added it.
        match is_taken(app, &seen, of.map(|row| row.id.as_str())) {
            Some(refused) => refused,
            None => look_and_save(app, found_id, found, seen, settings, of).await,
        }
    };
    if let (Add::Added(id), true) = (&taken, of.is_none_or(|row| row.on)) {
        follows(app, id, true).await;
    }
    taken
}

/// Its row is written with what it said, and the write starts its thread.
async fn look_and_save<R: Runtime>(
    app: &AppHandle<R>,
    found_id: &str,
    mut found: Found,
    mut seen: Seen,
    settings: LightSettings,
    of: Option<&BrandRow>,
) -> Add {
    let brand = found.brand;
    let is_known = |settings: Settings| LightSettings {
        zones: settings.zones,
        universe: settings.universe,
        variant: settings.variant,
    };
    let of_the_row = of.map(|row| is_known(row.settings)).unwrap_or_default();
    // Of the new device, which the user may have counted a moment ago.
    let of_it = settings.or(found.said);
    let said = of_it.or(of_the_row);
    let of_it = said_of(brand, of_it);
    if let Some(setting) = brand.lacks(said) {
        return Add::NeedsSetting(setting);
    }
    let of = of.map(|row| row.id.clone());
    // As it is asked: a light that takes another device keeps what the user set.
    let row_with = |found: &Found| {
        let stored = of.as_ref().and_then(|id| {
            let store = app.state::<ShellStateStore>();
            store.with_state(|state| brand_rows::stored(state?, id))
        });
        match stored {
            Some(mut row) => {
                is_on(&mut row, found);
                brand_rows::says(&mut row, &of_it);
                row
            }
            None => new_row(found, said),
        }
    };
    if brand.has_parts() && found.part.is_none() {
        let parts = asks(app, &row_with(&found), |threads, light| {
            threads.parts_of(light)
        })
        .await;
        let mut parts = match parts {
            Ok(parts) if parts.is_empty() => {
                return Add::NotOpened(LightReason::NoDevice, None);
            }
            Ok(parts) => parts,
            Err(trouble) => return not_looked_at(brand, trouble),
        };
        if let [only] = &mut parts[..] {
            // It is the device itself, by whatever name that has.
            only.name = only.name.take().or(found.met.name.clone());
        }
        let has_several = parts.len() > 1;
        // A program on this computer can have another light in a moment. A board has the headers it has.
        let stays = has_several || !brand.is_here();
        let is_there = stays && search::has_parts(app, found_id, parts.clone());
        if has_several {
            return if is_there { Add::HasParts } else { Add::Gone };
        }
        found.part = parts.pop();
        seen.part.clone_from(&found.part);
        if let Some(refused) = is_taken(app, &seen, of.as_deref()) {
            return refused;
        }
    }
    let mut row = row_with(&found);
    let key = found.key.clone();
    let looked = asks(app, &row, |threads, mut light| {
        light.key = key.map_or_else(Key::none, Key::held);
        threads.looks_at(light)
    });
    let looked = match looked.await {
        Ok(looked) if looked.stranger => {
            return Add::NotOpened(LightReason::OtherDevice, None);
        }
        Ok(looked) => looked,
        Err(trouble) => return not_looked_at(brand, trouble),
    };
    if let Some(identity) = looked.met.as_ref().and_then(|met| met.identity.as_ref()) {
        row.insert("identity".into(), identity.as_str().into());
        seen.identity = Some(identity.clone());
    }
    if let Some(plug) = &looked.plug {
        row.insert("usb".into(), of_plug(plug).into());
    }
    let shape = looked.facts.as_ref().map(|facts| &facts.shape);
    let mut known = Known::of(looked.met.as_ref(), shape, looked.has_state);
    known.model = known.model.or(found.met.model);
    let set = saved::hardware(row.get("hardware").unwrap_or(&Value::Null));
    known.color_order = own_order(brand, &set, looked.facts.as_deref());
    let kind = found.part.as_ref().and_then(|part| part.kind);
    known.part_kind = kind.map(LightPartKind::from);
    known.name = match found.part {
        Some(part) => part.name,
        None => known.name.or(found.met.name),
    };
    if let Ok(Value::Object(mut known)) = serde_json::to_value(known) {
        known.retain(|_, said| !said.is_null());
        row.insert("known".into(), known.into());
    }
    let id = row["id"].as_str().unwrap_or_default().to_string();
    let Some(own) = app.try_state::<Roster>().map(|roster| roster.me()) else {
        return Add::NotOpened(LightReason::Fault, None);
    };
    // The key first: a light without one would be asked for its button again.
    let key = match found.key {
        None => None,
        Some(key) => match off_the_workers(app, move |app| keys::keep(app, &key)).await {
            Ok(name) => Some(name),
            Err(error) => return Add::KeyNotSaved(error),
        },
    };
    if let Some(name) = &key {
        row.insert("keyRef".into(), name.as_str().into());
    }
    let ((_, local), offered) = (strips_now(app), search::offers(app));
    let saved = save(app, move |state| {
        // The question takes seconds, in which another window can have added a strip.
        let lights = saved::read(state);
        if let Some(id) = lights.light_on(&seen, &local, &offered) {
            return Err(Add::AlreadyAdded(id));
        }
        if of.is_some() {
            return match brand_rows::moves_onto(state, &id, &row, &of_it) {
                true => Ok(Add::Added(id)),
                false => Err(Add::Gone),
            };
        }
        if is_full(&lights) {
            return Err(Add::LimitReached);
        }
        brand_rows::add(state, row, own);
        Ok(Add::Added(id))
    });
    let result = match saved.await {
        Ok(Ok(result) | Err(result)) => result,
        Err(error) => Add::NotSaved(error),
    };
    if let Some(name) = key.filter(|_| !matches!(result, Add::Added(_))) {
        let taken_back = off_the_workers(app, move |app| {
            keys::take_back(app, &name);
            Ok(())
        });
        let _ = taken_back.await;
    }
    result
}

/// The turn of a press on the switch of a brand light, whose row says so by now.
pub(super) async fn follows<R: Runtime>(app: &AppHandle<R>, id: &str, on: bool) {
    let choice = LightChoice::from([(id.to_string(), on)]);
    if let Err(error) = follow_switched(app, &choice, Switched::default()).await {
        warn!("[lights] {id} was saved, and the lights did not follow: {error}");
    }
}

/// A new row at the end, switched on, which switches off what cannot run beside it.
fn add_in(
    state: &mut Map<String, Value>,
    transport: StripTransport,
    profile: Option<FirmwareProfile>,
) -> (String, Switched) {
    let port = match &transport {
        StripTransport::Serial { port_name } => Some(port_name.clone()),
        StripTransport::Wled { .. } => None,
    };
    let id = new_strip_id(state, port.as_deref());
    let strip = LedStrip {
        id: id.clone(),
        name: None,
        // Until it is switched on, which is what switches another WLED device off.
        enabled: false,
        transport: Some(transport),
        hardware: StripHardware {
            firmware_profile: profile.map(|profile| json!(profile)),
            ..StripHardware::default()
        },
        layout: None,
        tape: None,
        color_correction: None,
    };
    edit_rows(state, |state| add_strip(state, &strip));
    let switched = switch_on(state, &id);
    (id, switched)
}

fn switch_on(state: &mut Map<String, Value>, id: &str) -> Switched {
    let choice = LightChoice::from([(id.to_string(), true)]);
    // Only an id that is in no row is refused.
    switch_lights(state, &choice, &[]).unwrap_or_default()
}

/// The light keeps its brand: what is set on it means nothing to another one.
async fn replace_of_a_brand<R: Runtime>(
    app: &AppHandle<R>,
    row: &BrandRow,
    found_id: &str,
    is_a_board: bool,
) -> Replace {
    let brand = match row.brand {
        SavedBrand::Known(brand) if search::offers(app).contains(&brand) && !is_a_board => brand,
        _ => return Replace::Unsupported,
    };
    let (_, local) = strips_now(app);
    let Some((candidate, seen)) = search::candidate(app, &local, found_id, false) else {
        return Replace::Gone;
    };
    let found = match who_is_it(candidate, Some(brand.name())) {
        Ok(Who::OfABrand(found)) if found.brand == brand => found,
        _ => return Replace::Unsupported,
    };
    let none = LightSettings::default();
    let taken = take_of_a_brand(app, found_id, found, seen, none, Some(row)).await;
    match taken {
        // It was forgotten while its new device was asked.
        Add::Gone if strips_now(app).0.brands.iter().all(|now| now.id != row.id) => {
            Replace::NotFound
        }
        taken => taken.into(),
    }
}

async fn replace_with<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    found_id: &str,
    brand: Option<UsbLightBrand>,
    allow_board: Option<UsbBoard>,
) -> Replace {
    let (saved, local) = strips_now(app);
    if id == HUE_LIGHT_ID {
        return match saved.hue {
            Some(_) => Replace::Unsupported,
            None => Replace::NotFound,
        };
    }
    if let Some(row) = saved.brands.iter().find(|row| row.id == id) {
        return replace_of_a_brand(app, row, found_id, allow_board.is_some()).await;
    }
    match saved.strips.iter().find(|strip| strip.id == id) {
        None => return Replace::NotFound,
        // Nothing here knows what its row says.
        Some(strip) if matches!(strip.device, Device::Unknown(_)) => return Replace::Unsupported,
        Some(_) => {}
    }
    let Some((candidate, seen)) = search::candidate(app, &local, found_id, allow_board.is_some())
    else {
        return Replace::Gone;
    };
    let offered = search::offers(app);
    // A strip that is on this port already, with a board it was not opened for, is given the yes to that.
    let is_its_own = matches!(candidate, Candidate::Unknown(_));
    let is_taken = move |on: &String, id: &str| !(is_its_own && on == id);
    let holder = saved.light_on(&seen, &local, &offered);
    if let Some(on) = holder.filter(|on| is_taken(on, id)) {
        return Replace::AlreadyAdded(on);
    }
    // A strip is not given a light of another brand.
    let is_a_strips = match &candidate {
        Candidate::Port { brands, .. } => brands.contains(&LightBrand::LUMASYNC),
        Candidate::Unknown(_) | Candidate::Wled(_) => true,
        Candidate::Other(_) => false,
    };
    if !is_a_strips {
        return Replace::Unsupported;
    }
    let opened = match open(app, &candidate, brand, allow_board).await {
        Ok(opened) => opened,
        Err(NotOpened::Gone) => return Replace::Gone,
        Err(NotOpened::Because(reason, code)) => return Replace::NotOpened(reason, Some(code)),
    };
    let (transport, profile) = (opened.transport.clone(), opened.profile);
    let allowed = opened.allowed.clone();
    let of = id.to_string();
    let saved = save(app, move |state| {
        let holder = saved::read(state).light_on(&seen, &local, &offered);
        if let Some(on) = holder.filter(|on| is_taken(on, &of)) {
            return Err((Replace::AlreadyAdded(on), None));
        }
        match move_in(state, &of, transport, profile) {
            Some(switched) => {
                keep_allowed(state, &of, allowed);
                Ok((Replace::Replaced(of), switched))
            }
            None => Err((Replace::NotFound, None)),
        }
    });
    match saved.await {
        Ok(Ok((replaced, Some(switched)))) => {
            light_it(app, id, &opened, switched).await;
            replaced
        }
        // It is off, so nothing holds its port.
        Ok(Ok((replaced, None))) => {
            let_go_again(app, &opened).await;
            replaced
        }
        Ok(Err((refused, _))) => {
            if !matches!(refused, Replace::AlreadyAdded(_)) {
                let_go_again(app, &opened).await;
            }
            refused
        }
        Err(error) => {
            let_go_again(app, &opened).await;
            Replace::NotSaved(error)
        }
    }
}

/// Strip `id` on `transport`, with the rest of its row as it was. `None` where there is no such strip, and
/// within that what it did to the lights: a strip that is off stays off, and one without a device, which had
/// no switch, comes on.
fn move_in(
    state: &mut Map<String, Value>,
    id: &str,
    transport: StripTransport,
    profile: Option<FirmwareProfile>,
) -> Option<Option<Switched>> {
    let before = saved::read(state);
    let strip = before.strips.into_iter().find(|strip| strip.id == id)?;
    let was_on = strip.on || strip.device == Device::None;
    let on_a_port = matches!(strip.device, Device::Serial(_));
    let (row, to_a_port) = match transport {
        StripTransport::Serial { port_name } => {
            (json!({ "kind": "serial", "portName": port_name }), true)
        }
        StripTransport::Wled { sink } => (json!({ "kind": "wled", "sink": sink }), false),
    };
    edit_rows(state, |state| {
        edit_strip(state, id, |stored| {
            stored.insert("transport".into(), row);
            let hardware = stored.entry("hardware").or_insert_with(|| json!({}));
            if !hardware.is_object() {
                *hardware = json!({});
            }
            let had = hardware["firmwareProfile"].as_str().is_some();
            // A silent controller keeps what the strip ran. On a port with nothing said that was LumaSync,
            // which only the port tells, so a strip that leaves it for a WLED device has it written down.
            let runs = match profile.filter(|_| to_a_port) {
                Some(said) => Some(said),
                None if had => None,
                None if on_a_port => Some(FirmwareProfile::LumaSyncV1),
                None => to_a_port.then_some(FirmwareProfile::Adalight),
            };
            if let Some(runs) = runs {
                hardware["firmwareProfile"] = json!(runs);
            }
        });
    });
    if !was_on {
        return Some(None);
    }
    let mut switched = switch_on(state, id);
    let lights = saved::read(state).strips;
    let in_use = lights
        .iter()
        .any(|other| other.on && other.device.is_same(&strip.device));
    if strip.device != Device::None && !in_use {
        switched.off.push(strip.device);
    }
    Some(Some(switched))
}

#[cfg(test)]
#[path = "adding_tests.rs"]
mod adding_tests;

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn empty() -> LightsSnapshot {
        LightsSnapshot::default()
    }

    #[test]
    fn a_find_names_the_device_only_when_there_is_one() {
        for (find, code, found) in [
            (Find::Found("a".into()), "LIGHT_FOUND", json!("a")),
            (Find::AddressInvalid, "LIGHT_ADDRESS_INVALID", json!(null)),
            (Find::NoAnswer(None), "LIGHT_NO_ANSWER", json!(null)),
            (Find::OtherDevice(None), "LIGHT_OTHER_DEVICE", json!(null)),
            (
                Find::NeedsSetting("zones"),
                "LIGHT_NEEDS_SETTING",
                json!(null),
            ),
        ] {
            let answer = json!(find.answer(empty()));
            assert_eq!(answer["status"]["code"], code);
            assert_eq!(answer["foundId"], found, "{code}");
        }
    }

    #[test]
    fn an_add_and_a_replace_say_which_light_and_why_not() {
        let busy = || (LightReason::PortInUse, Some("CONNECT_IO_ERROR".to_string()));
        let desk = || "desk".to_string();
        let (light, none, port) = (json!("desk"), json!(null), json!("portInUse"));
        for (answer, code, id, reason) in [
            (
                Add::Added(desk()).answer(empty()),
                "LIGHT_ADDED",
                &light,
                &none,
            ),
            (
                Add::AlreadyAdded(desk()).answer(empty()),
                "LIGHT_ALREADY_ADDED",
                &light,
                &none,
            ),
            (Add::Gone.answer(empty()), "LIGHT_GONE", &none, &none),
            (
                Add::NotOpened(busy().0, busy().1).answer(empty()),
                "LIGHT_NOT_OPENED",
                &none,
                &port,
            ),
            (
                Add::LimitReached.answer(empty()),
                "LIGHT_LIMIT_REACHED",
                &none,
                &none,
            ),
            (
                Add::NotSaved("full".into()).answer(empty()),
                "LIGHT_NOT_SAVED",
                &none,
                &none,
            ),
            (
                Add::NeedsSetting("zones").answer(empty()),
                "LIGHT_NEEDS_SETTING",
                &none,
                &none,
            ),
            (
                Add::HasParts.answer(empty()),
                "LIGHT_HAS_PARTS",
                &none,
                &none,
            ),
            (
                Add::KeyNotSaved("locked".into()).answer(empty()),
                "LIGHT_SECRET_NOT_SAVED",
                &none,
                &none,
            ),
            (
                Replace::from(Add::KeyNotSaved("locked".into())).answer(empty()),
                "LIGHT_SECRET_NOT_SAVED",
                &none,
                &none,
            ),
            (
                Replace::from(Add::HasParts).answer(empty()),
                "LIGHT_HAS_PARTS",
                &none,
                &none,
            ),
            (
                Replace::from(Add::NeedsSetting("zones")).answer(empty()),
                "LIGHT_NEEDS_SETTING",
                &none,
                &none,
            ),
            (
                Replace::Replaced(desk()).answer(empty()),
                "LIGHT_REPLACED",
                &light,
                &none,
            ),
            (
                Replace::AlreadyAdded(desk()).answer(empty()),
                "LIGHT_ALREADY_ADDED",
                &light,
                &none,
            ),
            (Replace::Gone.answer(empty()), "LIGHT_GONE", &none, &none),
            (
                Replace::NotOpened(busy().0, busy().1).answer(empty()),
                "LIGHT_NOT_OPENED",
                &none,
                &port,
            ),
            (
                Replace::NotFound.answer(empty()),
                "LIGHT_NOT_FOUND",
                &none,
                &none,
            ),
            (
                Replace::Unsupported.answer(empty()),
                "LIGHT_UNSUPPORTED",
                &none,
                &none,
            ),
            (
                Replace::NotSaved("full".into()).answer(empty()),
                "LIGHT_NOT_SAVED",
                &none,
                &none,
            ),
        ] {
            let answer = json!(answer);
            assert_eq!(answer["status"]["code"], code);
            assert_eq!(
                (&answer["lightId"], &answer["reason"]),
                (id, reason),
                "{code}"
            );
        }
    }

    /// Both languages read these: a member of one alone fails here or in the contract's test.
    #[test]
    fn a_found_light_and_every_state_of_the_search_are_as_in_the_fixture() {
        use super::super::wire::{FoundLight, LightNeeds, LightSearchState};
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../src/shared/contracts/__tests__/fixtures/lights.json"
        ))
        .unwrap();
        let usb = FoundLight {
            found_id: "usb:COM11".into(),
            brands: vec![LightBrand::LUMASYNC, LightBrand::ADALIGHT],
            device_name: Some("USB2.0-Serial".into()),
            model: None,
            variant: None,
            address: "COM11".into(),
            device_zones: None,
            light_id: None,
            maybe_light_id: Some("desk".into()),
            part: None,
            part_kind: None,
            needs: None,
        };
        let wled = FoundLight {
            found_id: "wled:192.168.1.42".into(),
            brands: vec![LightBrand::WLED],
            device_name: Some("Desk Lamp".into()),
            model: None,
            variant: None,
            address: "192.168.1.42".into(),
            device_zones: Some(120),
            light_id: Some("panel".into()),
            maybe_light_id: None,
            part: None,
            part_kind: None,
            needs: None,
        };
        let lamp = FoundLight {
            found_id: "yeelight:192.168.1.43".into(),
            brands: vec![LightBrand::named("yeelight").unwrap()],
            device_name: Some("Bedside".into()),
            model: Some("color4".into()),
            variant: None,
            address: "192.168.1.43".into(),
            device_zones: None,
            light_id: None,
            maybe_light_id: None,
            part: None,
            part_kind: None,
            needs: None,
        };
        let header = FoundLight {
            found_id: "asus:hid-1#1".into(),
            brands: vec![LightBrand::named("asus").unwrap()],
            device_name: Some("Header 2".into()),
            model: None,
            variant: None,
            address: String::new(),
            device_zones: None,
            light_id: None,
            maybe_light_id: None,
            part: Some(1),
            part_kind: None,
            needs: Some(LightNeeds::Zones),
        };
        assert_eq!(json!([usb, wled, lamp, header]), fixture["found"]);
        let states = [
            LightSearchState::Idle,
            LightSearchState::Searching,
            LightSearchState::Listening,
            LightSearchState::Unsupported,
            LightSearchState::Failed,
        ];
        assert_eq!(json!(states), fixture["search"]);
    }
}
