//! What a change does to a saved light. Checked whole before any of it is written, and merged into the
//! row field by field, so whatever this build does not know in it stays.

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{Map, Value};

use super::brand_rows::{self, BrandRow, KnownShape, SavedBrand};
use super::saved::{self, Device};
use super::wire::{LightBrand, LightPlaceSide, LightVariant, HUE_LIGHT_ID};
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::led_calibration::LedCalibrationConfig;
use crate::commands::led_output::{
    FirmwareProfile, LedChipType, LedColorOrder, LedWhiteTone, SERIAL_BAUD_RATES,
};
use crate::models::led_strips::edit_strip;
use crate::models::room_map::HueFixture;
use crate::models::strip_tape::StripTape;

/// As the name field on a strip's page takes it.
const NAME_CHARS: usize = 40;

#[derive(Debug, PartialEq)]
pub(super) enum Refusal {
    NotFound,
    /// The field that is not one of this light's, or has a value it cannot have.
    Invalid(String),
}

fn invalid(field: impl Into<String>) -> Refusal {
    Refusal::Invalid(field.into())
}

/// `LightChange`: an absent field is left alone, `null` clears it.
pub(super) fn update_in(
    state: &mut Map<String, Value>,
    id: &str,
    change: &Value,
    offered: &[LightBrand],
) -> Result<(), Refusal> {
    let lights = saved::read(state);
    let fields = change.as_object().ok_or_else(|| invalid("change"))?;
    if id == HUE_LIGHT_ID {
        lights.hue.ok_or(Refusal::NotFound)?;
        return update_hue(state, fields);
    }
    if let Some(row) = lights.brands.iter().find(|row| row.id == id) {
        let is_driven = lights.driven_rows(offered).any(|row| row.id == id);
        return update_brand_row(state, row, is_driven, fields);
    }
    let strip = lights.strips.into_iter().find(|strip| strip.id == id);
    let device = strip.ok_or(Refusal::NotFound)?.device;

    let mut row = Map::new();
    let mut hardware = Map::new();
    let mut tape = Map::new();
    for (field, value) in fields {
        match field.as_str() {
            "name" => {
                row.insert(field.clone(), name(value)?);
            }
            "layout" => {
                row.insert(field.clone(), layout(value)?);
            }
            "brand" => {
                let profile = usb_brand(value).filter(|_| matches!(device, Device::Serial(_)));
                let profile = profile.ok_or_else(|| invalid(field))?;
                hardware.insert("firmwareProfile".into(), profile);
            }
            "hardware" => hardware.extend(parts(field, value, is_hardware)?),
            "tape" => tape.extend(parts(field, value, StripTape::takes)?),
            _ => return Err(invalid(field)),
        }
    }
    edit_strip(state, id, |stored| {
        merge(stored, row);
        merge_parts(stored, "hardware", hardware);
        merge_parts(stored, "tape", tape);
    });
    Ok(())
}

/// The two ways to say where a light runs. One is written, and takes the place of the other.
const PLACES: [&str; 2] = ["layout", "sides"];

/// `is_driven`: this build has a thread for it. Of another its name is all that can be set.
fn update_brand_row(
    state: &mut Map<String, Value>,
    row: &BrandRow,
    is_driven: bool,
    fields: &Map<String, Value>,
) -> Result<(), Refusal> {
    let brand = match row.brand {
        SavedBrand::Known(brand) if is_driven => Some(brand),
        _ => None,
    };
    let is_no_chain = matches!(
        row.known.shape,
        Some(KnownShape::Point | KnownShape::Surface)
    );
    let mut set = Map::new();
    let mut hardware = Map::new();
    let mut settings = Map::new();
    let mut placed = None;
    for (field, value) in fields {
        let Some(brand) = brand.filter(|_| field != "name") else {
            if field != "name" {
                return Err(invalid(field));
            }
            set.insert(field.clone(), name(value)?);
            continue;
        };
        match field.as_str() {
            "layout" if is_no_chain && !value.is_null() => return Err(invalid(field)),
            "layout" => {
                set.insert(field.clone(), layout(value)?);
            }
            "sides" => {
                set.insert(field.clone(), sides(value, row)?);
            }
            "look" if value.is_null() || reads_as::<HueFixture>(value) => {
                set.insert(field.clone(), value.clone());
            }
            "afterOff" => {
                let restores = row.known.has_state == Some(true);
                let is_one = restores && reads_as::<HueLightsAfterStop>(value);
                if !(is_one || value.is_null()) {
                    return Err(invalid(field));
                }
                set.insert(field.clone(), value.clone());
            }
            "hardware" => hardware.extend(parts(field, value, |part, value| {
                brand.takes_hardware(part) && is_hardware(part, value)
            })?),
            "settings" => settings.extend(parts(field, value, |part, value| {
                brand.asks_for(part) && is_a_setting(part, value)
            })?),
            _ => return Err(invalid(field)),
        }
        if PLACES.contains(&field.as_str()) && !set[field].is_null() {
            if placed.is_some() {
                return Err(invalid(field));
            }
            placed = Some(field.as_str());
        }
    }
    // The newest count is the one that is lit, and a layout says one.
    let laid_out = set.get("layout").and_then(|layout| layout.get("totalLeds"));
    if let (Some(brand), Some(total)) = (brand, laid_out) {
        if brand.asks_for("zones") {
            settings.entry("zones").or_insert_with(|| total.clone());
        }
    }
    if let Some(placed) = placed {
        for other in PLACES.iter().filter(|other| **other != placed) {
            set.insert((*other).into(), Value::Null);
        }
    }
    if !(set.is_empty() && hardware.is_empty() && settings.is_empty()) {
        brand_rows::edit(state, &row.id, |stored| {
            merge(stored, set);
            merge_parts(stored, "hardware", hardware);
            merge_parts(stored, "settings", settings);
        });
    }
    Ok(())
}

/// Each side once, and no more of them than the light has zones. A lamp or panels stand at one.
fn sides(value: &Value, row: &BrandRow) -> Result<Value, Refusal> {
    if value.is_null() || value.as_array().is_some_and(Vec::is_empty) {
        return Ok(Value::Null);
    }
    let sides = Vec::<LightPlaceSide>::deserialize(value).map_err(|_| invalid("sides"))?;
    let is_twice = |at: usize| sides[..at].iter().any(|one| one.side == sides[at].side);
    let most = match row.known.shape {
        Some(KnownShape::Point | KnownShape::Surface) => 1,
        _ => usize::from(row.settings.zones.or(row.known.zones).unwrap_or(u16::MAX)),
    };
    if sides.len() > most || (0..sides.len()).any(is_twice) {
        return Err(invalid("sides"));
    }
    serde_json::to_value(sides).map_err(|_| invalid("sides"))
}

fn is_a_setting(part: &str, value: &Value) -> bool {
    let whole = value.as_u64().and_then(|number| u16::try_from(number).ok());
    match part {
        "zones" => whole.is_some_and(|zones| zones > 0),
        "universe" => whole.is_some(),
        "variant" => reads_as::<LightVariant>(value),
        "blend" => value.is_boolean(),
        _ => false,
    }
}

/// The parts of a field that is merged part by part, each `null` or one the field can have.
fn parts(
    field: &str,
    value: &Value,
    takes: impl Fn(&str, &Value) -> bool,
) -> Result<Map<String, Value>, Refusal> {
    let parts = value.as_object().ok_or_else(|| invalid(field))?;
    let wrong = parts
        .iter()
        .find(|(part, value)| !(value.is_null() || takes(part, value)));
    match wrong {
        Some((part, _)) => Err(invalid(format!("{field}.{part}"))),
        None => Ok(parts.clone()),
    }
}

fn merge_parts(row: &mut Map<String, Value>, field: &str, parts: Map<String, Value>) {
    if parts.is_empty() {
        return;
    }
    let kept = row
        .entry(field)
        .or_insert_with(|| Value::Object(Map::new()));
    if !kept.is_object() {
        *kept = Value::Object(Map::new());
    }
    if let Some(kept) = kept.as_object_mut() {
        merge(kept, parts);
    }
}

fn update_hue(state: &mut Map<String, Value>, fields: &Map<String, Value>) -> Result<(), Refusal> {
    let mut set = Map::new();
    for (field, value) in fields {
        if field != "afterOff" || !(value.is_null() || reads_as::<HueLightsAfterStop>(value)) {
            return Err(invalid(field));
        }
        set.insert("hueOffBehavior".into(), value.clone());
    }
    merge(state, set);
    Ok(())
}

fn merge(into: &mut Map<String, Value>, fields: Map<String, Value>) {
    for (field, value) in fields {
        if value.is_null() {
            into.remove(&field);
        } else {
            into.insert(field, value);
        }
    }
}

fn reads_as<T: DeserializeOwned>(value: &Value) -> bool {
    T::deserialize(value).is_ok()
}

/// A blank name is no name; a longer one is cut.
fn name(value: &Value) -> Result<Value, Refusal> {
    if value.is_null() {
        return Ok(Value::Null);
    }
    let name = value.as_str().ok_or_else(|| invalid("name"))?;
    let name: String = name.trim().chars().take(NAME_CHARS).collect();
    let name = name.trim_end();
    Ok(if name.is_empty() {
        Value::Null
    } else {
        name.into()
    })
}

fn layout(value: &Value) -> Result<Value, Refusal> {
    if value.is_null() {
        return Ok(Value::Null);
    }
    let layout: LedCalibrationConfig =
        serde_json::from_value(value.clone()).map_err(|_| invalid("layout"))?;
    layout.validate().map_err(|_| invalid("layout"))?;
    Ok(value.clone())
}

/// The two framings a strip on a cable can be sent.
fn usb_brand(value: &Value) -> Option<Value> {
    let profile = match value.as_str()? {
        "lumasync" => FirmwareProfile::LumaSyncV1,
        "adalight" => FirmwareProfile::Adalight,
        _ => return None,
    };
    serde_json::to_value(profile).ok()
}

fn is_hardware(part: &str, value: &Value) -> bool {
    match part {
        "chipType" => reads_as::<LedChipType>(value),
        "colorOrder" => reads_as::<LedColorOrder>(value),
        "whiteTone" => reads_as::<LedWhiteTone>(value),
        "serialBaud" => SERIAL_BAUD_RATES
            .iter()
            .any(|rate| value.as_u64() == Some(u64::from(*rate))),
        _ => false,
    }
}
