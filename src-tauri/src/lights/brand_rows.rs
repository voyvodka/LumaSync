//! The lights of other brands, as they are saved: `lights` in the settings, which Rust alone writes. This
//! build drives none of them. It lists those a later one saved, renames and forgets them, and leaves alone
//! whatever else is in the file. docs/architecture/contracts-and-state.md, "Brand lights have a key of
//! their own".

use serde_json::{json, Map, Value};

use super::saved::{address, trimmed};
use super::wire::{LightBrand, HUE_LIGHT_ID};
use crate::commands::local_outputs::UsbPort;
use crate::commands::shell_state::{LIGHTS_KEY, LIGHTS_UNREAD_KEY};

#[derive(Clone, Debug, PartialEq)]
pub(super) enum SavedBrand {
    Known(LightBrand),
    /// By its name, where it has one.
    Unknown(Option<String>),
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct BrandRow {
    pub id: String,
    pub brand: SavedBrand,
    pub name: Option<String>,
    pub address: Option<String>,
    /// What the device called itself, in lower case.
    pub identity: Option<String>,
    pub usb: Option<UsbPort>,
}

/// A device that is there, by what tells it from another.
#[derive(Clone, Debug)]
pub(super) struct Seen {
    /// The brand it answered for; none for what is on a cable, which is not asked.
    pub brand: Option<LightBrand>,
    pub address: String,
    pub identity: Option<String>,
    pub usb: Option<UsbPort>,
}

impl BrandRow {
    pub(super) fn is_of(&self, brand: LightBrand) -> bool {
        self.brand == SavedBrand::Known(brand)
    }

    /// It is this very device. A name of its own counts before the address it has, which others get after it.
    pub(super) fn is_on(&self, seen: &Seen) -> bool {
        let serials = (serial_of(&self.usb), serial_of(&seen.usb));
        if let (Some(own), other) = serials {
            return Some(own) == other && ids_of(&self.usb) == ids_of(&seen.usb);
        }
        if seen.brand.is_some_and(|brand| self.is_of(brand)) {
            if let (Some(own), Some(other)) = (&self.identity, &seen.identity) {
                return own == other;
            }
        }
        let here = self.address.as_deref();
        let same_ids = self.usb.is_none() || ids_of(&self.usb) == ids_of(&seen.usb);
        let is_named = here == Some(seen.address.as_str());
        let is_reached = here
            .and_then(address)
            .is_some_and(|ip| Some(ip) == address(&seen.address));
        same_ids && (is_named || is_reached)
    }
}

fn ids_of(usb: &Option<UsbPort>) -> Option<(u16, u16)> {
    usb.as_ref().map(|usb| (usb.vid, usb.pid))
}

/// Many boards carry the serial number their maker's example had, which tells nothing.
fn serial_of(usb: &Option<UsbPort>) -> Option<&str> {
    let serial = usb.as_ref()?.serial.as_deref()?.trim();
    let first = serial.chars().next()?;
    let tells = serial.chars().count() >= 6 && serial.chars().any(|c| c != first);
    tells.then_some(serial)
}

fn usb(value: &Value) -> Option<UsbPort> {
    let id = |field: &str| u16::try_from(value[field].as_u64()?).ok();
    Some(UsbPort {
        vid: id("vid")?,
        pid: id("pid")?,
        serial: trimmed(&value["serial"]).map(str::to_string),
    })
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
                id: id.to_string(),
                brand: brand(&row["brand"]),
                name: trimmed(&row["name"]).map(str::to_string),
                address: trimmed(&row["address"]).map(str::to_string),
                identity: trimmed(&row["identity"]).map(str::to_lowercase),
                usb: usb(&row["usb"]),
            });
        }
    }
    listed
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

/// Takes light `id` out; false where there is none. Its key stays in the keychain, and its name is left to
/// the build that put it there, which deletes the ones in `oldKeys` when it starts.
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
    if let Some(key) = trimmed(&row["keyRef"]) {
        let old = lights.entry("oldKeys").or_insert_with(|| json!([]));
        if !old.is_array() {
            *old = json!([]);
        }
        if let Some(old) = old.as_array_mut() {
            old.push(key.into());
        }
    }
    true
}
