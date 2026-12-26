//! What a change does to a saved light. Checked whole before any of it is written, and merged into the
//! row field by field, so whatever this build does not know in it stays.

use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

use super::brand_rows;
use super::saved::{self, Device};
use super::wire::HUE_LIGHT_ID;
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::led_calibration::LedCalibrationConfig;
use crate::commands::led_output::{
    FirmwareProfile, LedChipType, LedColorOrder, LedWhiteTone, SERIAL_BAUD_RATES,
};
use crate::models::led_strips::edit_strip;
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
) -> Result<(), Refusal> {
    let lights = saved::read(state);
    let fields = change.as_object().ok_or_else(|| invalid("change"))?;
    if id == HUE_LIGHT_ID {
        lights.hue.ok_or(Refusal::NotFound)?;
        return update_hue(state, fields);
    }
    if lights.brands.iter().any(|row| row.id == id) {
        return update_brand_row(state, id, fields);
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

/// Its name is all this build can set on it.
fn update_brand_row(
    state: &mut Map<String, Value>,
    id: &str,
    fields: &Map<String, Value>,
) -> Result<(), Refusal> {
    let mut set = Map::new();
    for (field, value) in fields {
        if field != "name" {
            return Err(invalid(field));
        }
        set.insert(field.clone(), name(value)?);
    }
    if !set.is_empty() {
        brand_rows::edit(state, id, |stored| merge(stored, set));
    }
    Ok(())
}

/// The parts of a field that is merged part by part, each `null` or one the field can have.
fn parts(
    field: &str,
    value: &Value,
    takes: fn(&str, &Value) -> bool,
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
