//! The lights of other brands, as they are saved: `lights` in the settings, which Rust alone writes. Of a
//! brand this build does not offer it lists, renames and forgets them, and whatever it does not know in the
//! file stays. What is made of a row that is driven is in `roster.rs`.
//! docs/architecture/contracts-and-state.md, "Brand lights have a key of their own".

use ::lights::driver::{Met, Part};
use ::lights::shape::Shape;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::host::{found_again, plugged_at, Plug, Plugged};
use super::saved::{address, hardware, trimmed};
use super::switch::LightChoice;
use super::wire::{LightBrand, LightHardware, LightPartKind, LightVariant, HUE_LIGHT_ID};
use crate::commands::led_calibration::{LedCalibrationConfig, LedSegment};
use crate::commands::led_output::LedColorOrder;
use crate::commands::lighting_mode::PlaceSide;
use crate::commands::local_outputs::LocalFacts;
use crate::commands::shell_state::{LIGHTS_KEY, LIGHTS_UNREAD_KEY};
use crate::models::room_map::HueFixture;

#[derive(Clone, Debug, PartialEq)]
pub(super) enum SavedBrand {
    Known(LightBrand),
    /// By its name, where it has one.
    Unknown(Option<String>),
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct BrandRow {
    /// The open room has a place for it. Not of the row itself.
    pub in_room: bool,
    pub id: String,
    pub brand: SavedBrand,
    pub name: Option<String>,
    pub address: Option<String>,
    /// What the device called itself, in lower case.
    pub identity: Option<String>,
    pub usb: Option<Plug>,
    pub on: bool,
    pub part: u16,
    pub part_identity: Option<String>,
    /// What its key is called in the keychain. Not the key.
    pub key: Option<String>,
    pub hardware: LightHardware,
    pub settings: Settings,
    pub layout: Option<LedCalibrationConfig>,
    pub sides: Vec<PlaceSide>,
    /// Off puts it back to what it was, where it has something to go back to.
    pub restores: bool,
    /// What the user says it is, `HUE_FIXTURES`. Nothing but a change of theirs writes it.
    pub look: Option<HueFixture>,
    pub known: Known,
}

/// What the user said of a light that cannot say it, or says it wrongly.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Settings {
    pub zones: Option<u16>,
    pub universe: Option<u16>,
    pub variant: Option<LightVariant>,
    pub blend: Option<bool>,
}

/// What the light said of itself last. Rust writes it by itself, and never for a press.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Known {
    pub zones: Option<u16>,
    pub model: Option<String>,
    pub name: Option<String>,
    pub shape: Option<KnownShape>,
    pub has_state: Option<bool>,
    pub part_kind: Option<LightPartKind>,
    /// While nobody has set one.
    pub color_order: Option<LedColorOrder>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum KnownShape {
    Point,
    Chain,
    Surface,
}

impl KnownShape {
    pub(super) fn of(shape: &Shape) -> Self {
        match shape {
            Shape::Point => Self::Point,
            Shape::Chain { .. } => Self::Chain,
            Shape::Surface { .. } => Self::Surface,
        }
    }
}

impl Known {
    pub(super) fn of(met: Option<&Met>, shape: Option<&Shape>, has_state: Option<bool>) -> Self {
        Self {
            zones: shape.and_then(|shape| u16::try_from(shape.zones()).ok()),
            model: met.and_then(|met| met.model.clone()),
            name: met.and_then(|met| met.name.clone()),
            shape: shape.map(KnownShape::of),
            has_state,
            part_kind: None,
            color_order: None,
        }
    }
}

/// A device that is there, by what tells it from another.
#[derive(Clone, Debug, Default)]
pub(super) struct Seen {
    /// The brand it answered for; none for what is on a cable, which is not asked.
    pub brand: Option<LightBrand>,
    pub address: String,
    pub identity: Option<String>,
    /// Which of its lights, for a brand that has several behind one connection. `None`: nobody asked it yet.
    pub part: Option<Part>,
    /// For a HID device all that are plugged in of its brand, itself among them.
    pub hids: Vec<Plugged>,
}

impl BrandRow {
    /// It could be behind this port, or on the network where there is none, and nothing tells: what says who it
    /// is would have been known.
    pub(super) fn could_be_on(&self, there: Option<&Plug>) -> bool {
        let is_its_kind = |own: &Plug| {
            let is_its_chip =
                there.is_some_and(|there| (own.vid, own.pid) == (there.vid, there.pid));
            is_its_chip && own.own_serial().is_none()
        };
        self.identity.is_none() && self.usb.as_ref().is_none_or(is_its_kind)
    }

    pub(super) fn is_of(&self, brand: LightBrand) -> bool {
        self.brand == SavedBrand::Known(brand)
    }

    /// One of several lights of its device, which has another name than they have.
    pub(super) fn is_a_part(&self) -> bool {
        matches!(self.brand, SavedBrand::Known(brand) if brand.has_parts())
    }

    pub(super) fn is_hid(&self) -> bool {
        matches!(self.brand, SavedBrand::Known(brand) if brand.is_hid())
    }

    /// The port its device is at now: of all that are listed, the one the host would open for it.
    pub(super) fn port<'a>(&self, local: &'a LocalFacts) -> Option<&'a str> {
        let was_at = self.address.as_deref().unwrap_or_default();
        let ports = local.ports.as_ref()?;
        match &self.usb {
            Some(usb) => {
                let there = ports.iter();
                let there = there.filter_map(|(port, on)| Some((port.as_str(), on.usb.as_ref()?)));
                found_again(there, was_at, usb)
            }
            None => ports.get_key_value(was_at).map(|(port, _)| port.as_str()),
        }
    }

    /// It is this very device. A name of its own counts before the address it has, which others get after it.
    pub(super) fn is_on(&self, seen: &Seen, local: &LocalFacts) -> bool {
        let Some(brand) = seen.brand else {
            return self.port(local) == Some(seen.address.as_str());
        };
        if brand.has_parts() && !seen.part.as_ref().is_some_and(|part| self.has_part(part)) {
            return false;
        }
        if brand.is_here() {
            return self.is_of(brand);
        }
        if !seen.hids.is_empty() {
            let was_at = self.address.as_deref().unwrap_or_default();
            let is_at = plugged_at(&seen.hids, was_at, self.usb.as_ref());
            return self.is_of(brand) && is_at == Some(seen.address.as_str());
        }
        match (&self.identity, &seen.identity) {
            (Some(own), Some(other)) if self.is_of(brand) => return own == other,
            // One that knows its own name would have answered for its own brand.
            (Some(_), _) if !self.is_of(brand) => return false,
            _ => {}
        }
        let here = self.address.as_deref().and_then(address);
        self.usb.is_none() && here.is_some() && here == address(&seen.address)
    }

    /// By its own name where it has one: its number can move.
    fn has_part(&self, part: &Part) -> bool {
        match (&self.part_identity, &part.identity) {
            (None, None) => self.part == part.part,
            (own, other) => own == other,
        }
    }
}

fn usb(value: &Value) -> Option<Plug> {
    let id = |field: &str| u16::try_from(value[field].as_u64()?).ok();
    Some(Plug {
        vid: id("vid")?,
        pid: id("pid")?,
        serial: trimmed(&value["serial"]).map(str::to_string),
        location: trimmed(&value["location"]).map(str::to_string),
    })
}

/// As a row has it.
pub(super) fn of_plug(plug: &Plug) -> Map<String, Value> {
    let mut usb = Map::new();
    usb.insert("vid".into(), plug.vid.into());
    usb.insert("pid".into(), plug.pid.into());
    for (field, said) in [("serial", &plug.serial), ("location", &plug.location)] {
        if let Some(said) = said {
            usb.insert(field.into(), said.as_str().into());
        }
    }
    usb
}

/// Who this installation is to a light, where the file says it.
pub(super) fn me(state: &Map<String, Value>) -> Option<[u8; 16]> {
    let me = state.get(LIGHTS_KEY)?.get("me")?.as_str()?;
    Some(uuid::Uuid::parse_str(me).ok()?.into_bytes())
}

/// `row` at the end of the list. `own`: what is written down for `me` with the first one.
pub(super) fn add(state: &mut Map<String, Value>, row: Map<String, Value>, own: [u8; 16]) {
    let is_known = me(state).is_some();
    let Some(lights) = to_edit(state) else { return };
    if !is_known {
        let own = uuid::Uuid::from_bytes(own).simple().to_string();
        lights.insert("me".into(), own.into());
    }
    if let Some(rows) = lights.get_mut("rows").and_then(Value::as_array_mut) {
        rows.push(row.clone().into());
    }
    uses_its_key(state, &row);
}

fn uses_its_key(state: &mut Map<String, Value>, row: &Map<String, Value>) {
    if let Some(key) = row.get("keyRef").and_then(trimmed) {
        forget_old_keys(state, &[&key.to_string()]);
    }
}

/// A row without an id of its own is kept in the file and not listed: nothing could name it.
/// `is_taken` says which ids the strips have.
pub(super) fn read(state: &Map<String, Value>, is_taken: impl Fn(&str) -> bool) -> Vec<BrandRow> {
    let rows = state.get(LIGHTS_KEY).and_then(|lights| lights.get("rows"));
    let mut listed: Vec<BrandRow> = Vec::new();
    for row in rows.and_then(Value::as_array).into_iter().flatten() {
        let Some(id) = row["id"].as_str().filter(|id| !id.trim().is_empty()) else {
            continue;
        };
        if id != HUE_LIGHT_ID && !is_taken(id) && listed.iter().all(|other| other.id != id) {
            listed.push(BrandRow {
                in_room: is_in_room(state, id),
                id: id.to_string(),
                brand: brand(&row["brand"]),
                name: trimmed(&row["name"]).map(str::to_string),
                address: trimmed(&row["address"]).map(str::to_string),
                identity: trimmed(&row["identity"]).map(str::to_lowercase),
                usb: usb(&row["usb"]),
                on: row["on"] == true,
                part: whole(&row["part"]).unwrap_or(0),
                part_identity: trimmed(&row["partIdentity"]).map(str::to_string),
                key: trimmed(&row["keyRef"]).map(str::to_string),
                hardware: hardware(&row["hardware"]),
                settings: settings(&row["settings"]),
                layout: LedCalibrationConfig::deserialize(&row["layout"])
                    .ok()
                    .filter(|layout| layout.validate().is_ok()),
                sides: sides(&row["sides"]),
                restores: row["afterOff"] == "restore",
                look: HueFixture::deserialize(&row["look"]).ok(),
                known: known(&row["known"]),
            });
        }
    }
    listed
}

/// As `light_places` looks for it.
fn is_in_room(state: &Map<String, Value>, id: &str) -> bool {
    let entries = |key: &str| {
        let room = state.get("roomMap").and_then(|room| room.get(key));
        room.and_then(Value::as_array).into_iter().flatten()
    };
    let lamps = entries("structures").filter(|entry| entry["kind"] == "lamp");
    lamps
        .chain(entries("usbStrips"))
        .any(|entry| entry["lightId"] == id)
}

fn whole(value: &Value) -> Option<u16> {
    u16::try_from(value.as_u64()?).ok()
}

fn settings(value: &Value) -> Settings {
    Settings {
        zones: whole(&value["zones"]).filter(|zones| *zones > 0),
        universe: whole(&value["universe"]),
        variant: value["variant"].as_str().and_then(LightVariant::named),
        blend: value["blend"].as_bool(),
    }
}

/// Field by field, as everything a hand may have written.
fn known(value: &Value) -> Known {
    Known {
        zones: whole(&value["zones"]).filter(|zones| *zones > 0),
        model: trimmed(&value["model"]).map(str::to_string),
        name: trimmed(&value["name"]).map(str::to_string),
        shape: KnownShape::deserialize(&value["shape"]).ok(),
        has_state: value["hasState"].as_bool(),
        part_kind: LightPartKind::deserialize(&value["partKind"]).ok(),
        color_order: LedColorOrder::deserialize(&value["colorOrder"]).ok(),
    }
}

/// One side counts once, the first that names it.
fn sides(value: &Value) -> Vec<PlaceSide> {
    let mut sides: Vec<PlaceSide> = Vec::new();
    for one in value.as_array().into_iter().flatten() {
        let side = match one["side"].as_str() {
            Some("left") => LedSegment::Left,
            Some("top") => LedSegment::Top,
            Some("right") => LedSegment::Right,
            Some("bottom") => LedSegment::Bottom,
            _ => continue,
        };
        if sides.iter().all(|other| other.side != side) {
            let turned = one["turned"] == true;
            sides.push(PlaceSide { side, turned });
        }
    }
    sides
}

/// Switches the lights of `choice` that are in the list. The others of it are somebody else's.
pub(super) fn switch(state: &mut Map<String, Value>, choice: &LightChoice) {
    for (id, on) in choice {
        edit(state, id, |row| {
            row.insert("on".into(), Value::Bool(*on));
        });
    }
}

fn brand(value: &Value) -> SavedBrand {
    // These have keys of their own here, so a build that keeps them in this list is a later one.
    const KEPT_ELSEWHERE: [LightBrand; 4] = [
        LightBrand::LUMASYNC,
        LightBrand::ADALIGHT,
        LightBrand::WLED,
        LightBrand::HUE,
    ];
    let name = trimmed(value);
    let known = name.and_then(LightBrand::named);
    match known.filter(|brand| !KEPT_ELSEWHERE.contains(brand)) {
        Some(brand) => SavedBrand::Known(brand),
        None => SavedBrand::Unknown(name.map(str::to_string)),
    }
}

/// The list to write in, with its rows. What stood there and cannot be read as one is set aside first.
fn to_edit(state: &mut Map<String, Value>) -> Option<&mut Map<String, Value>> {
    let is_a_list = |lights: &Value| match lights.as_object() {
        Some(lights) => lights.get("rows").is_none_or(Value::is_array),
        None => false,
    };
    if !state.get(LIGHTS_KEY).is_some_and(is_a_list) {
        let unread = state.insert(LIGHTS_KEY.into(), json!({}));
        if let Some(unread) = unread.filter(|unread| !unread.is_null()) {
            let kept = state.entry(LIGHTS_UNREAD_KEY).or_insert_with(|| json!([]));
            match kept.as_array_mut() {
                Some(kept) => kept.push(unread),
                None => *kept = json!([kept.take(), unread]),
            }
        }
    }
    let lights = state.get_mut(LIGHTS_KEY)?.as_object_mut()?;
    for part in ["took", "rows"] {
        lights.entry(part).or_insert_with(|| json!([]));
    }
    Some(lights)
}

fn has_id(row: &Value, id: &str) -> bool {
    row["id"].as_str() == Some(id)
}

/// Runs `edit` on the row of light `id`; false where there is none.
pub(super) fn edit(
    state: &mut Map<String, Value>,
    id: &str,
    edit: impl FnOnce(&mut Map<String, Value>),
) -> bool {
    let rows = to_edit(state).and_then(|lights| lights.get_mut("rows")?.as_array_mut());
    let row = rows.and_then(|rows| rows.iter_mut().find(|row| has_id(row, id)));
    match row.and_then(Value::as_object_mut) {
        Some(row) => {
            edit(row);
            true
        }
        None => false,
    }
}

/// The names of the keys that are to be deleted. One a row still has is none of them, whatever the list says.
pub(super) fn old_keys(state: &Map<String, Value>) -> Vec<String> {
    let lights = state.get(LIGHTS_KEY);
    let list = |field: &str| lights?.get(field)?.as_array();
    let used: Vec<&str> = list("rows")
        .into_iter()
        .flatten()
        .filter_map(|row| trimmed(&row["keyRef"]))
        .collect();
    let old = list("oldKeys").into_iter().flatten().filter_map(trimmed);
    old.filter(|name| !used.contains(name))
        .map(str::to_string)
        .collect()
}

/// They are deleted. False where none of them was named.
pub(super) fn forget_old_keys(state: &mut Map<String, Value>, gone: &[&String]) -> bool {
    let old = state
        .get_mut(LIGHTS_KEY)
        .and_then(|lights| lights.get_mut("oldKeys")?.as_array_mut());
    let Some(old) = old else { return false };
    let before = old.len();
    old.retain(|name| !trimmed(name).is_some_and(|name| gone.iter().any(|gone| *gone == name)));
    old.len() != before
}

/// `name` is among the old ones until a row has it.
pub(super) fn names_key(state: &mut Map<String, Value>, name: &str) -> bool {
    let Some(lights) = to_edit(state) else {
        return false;
    };
    leaves_key(lights, name);
    true
}

fn leaves_its_key(lights: &mut Map<String, Value>, row: &Map<String, Value>) {
    if let Some(key) = row.get("keyRef").and_then(trimmed) {
        leaves_key(lights, key);
    }
}

fn leaves_key(lights: &mut Map<String, Value>, key: &str) {
    let old = lights.entry("oldKeys").or_insert_with(|| json!([]));
    if !old.is_array() {
        *old = json!([]);
    }
    if let Some(old) = old.as_array_mut() {
        old.push(key.into());
    }
}

/// Row `id` as it is written.
pub(super) fn stored(state: &Map<String, Value>, id: &str) -> Option<Map<String, Value>> {
    let rows = state.get(LIGHTS_KEY)?.get("rows")?.as_array()?;
    rows.iter()
        .find(|row| has_id(row, id))?
        .as_object()
        .cloned()
}

/// What of a row says which device it is, and what that is.
const OF_THE_DEVICE: [&str; 7] = [
    "address",
    "identity",
    "usb",
    "part",
    "partIdentity",
    "keyRef",
    "known",
];

/// `row` without its device.
pub(super) fn without_its_device(row: &mut Map<String, Value>) {
    OF_THE_DEVICE.iter().for_each(|field| {
        row.remove(*field);
    });
}

/// `said` over the settings of `row`, whose others stay.
pub(super) fn says(row: &mut Map<String, Value>, said: &Map<String, Value>) {
    if said.is_empty() {
        return;
    }
    let settings = row.entry("settings").or_insert_with(|| json!({}));
    if !settings.is_object() {
        *settings = json!({});
    }
    if let Some(settings) = settings.as_object_mut() {
        settings.extend(said.clone());
    }
}

/// Light `id` has the device that `new` names, of which the user `said` this, and the rest of its row as it was.
/// False where there is no such light.
pub(super) fn moves_onto(
    state: &mut Map<String, Value>,
    id: &str,
    new: &Map<String, Value>,
    said: &Map<String, Value>,
) -> bool {
    let Some(before) = stored(state, id) else {
        return false;
    };
    let moved = edit(state, id, |row| {
        without_its_device(row);
        for field in OF_THE_DEVICE {
            if let Some(value) = new.get(field) {
                row.insert(field.into(), value.clone());
            }
        }
        says(row, said);
    });
    if let Some(lights) = to_edit(state).filter(|_| moved) {
        leaves_its_key(lights, &before);
        uses_its_key(state, new);
    }
    moved
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum HasKey {
    Yes,
    NoLight,
    /// Its key is another one than when the light was asked: it was paired or given another device since.
    NotAsItWas,
}

/// Light `id` has a new key, in place of `was`.
pub(super) fn has_key(
    state: &mut Map<String, Value>,
    id: &str,
    was: Option<&str>,
    name: &str,
) -> HasKey {
    let Some(before) = stored(state, id) else {
        return HasKey::NoLight;
    };
    if before.get("keyRef").and_then(trimmed) != was {
        return HasKey::NotAsItWas;
    }
    edit(state, id, |row| {
        row.insert("keyRef".into(), name.into());
    });
    if let Some(lights) = to_edit(state) {
        leaves_its_key(lights, &before);
    }
    forget_old_keys(state, &[&name.to_string()]);
    HasKey::Yes
}

/// Takes light `id` out; false where there is none. The name of its key is left among the old ones (`keys.rs`).
pub(super) fn forget(state: &mut Map<String, Value>, id: &str) -> bool {
    let Some(lights) = to_edit(state) else {
        return false;
    };
    let rows = lights.get_mut("rows").and_then(Value::as_array_mut);
    let forgotten = rows.and_then(|rows| {
        let at = rows.iter().position(|row| has_id(row, id))?;
        Some(rows.remove(at))
    });
    let Some(row) = forgotten else {
        return false;
    };
    if let Some(row) = row.as_object() {
        leaves_its_key(lights, row);
    }
    true
}
