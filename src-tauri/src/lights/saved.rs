//! The lights as they are saved: strips and WLED devices in `ledStrips` or the keys before it, the
//! switch of each in `lastOutputTargets`, Hue in keys of its own. Nothing here is logged, since the
//! list is read often; the readers that drive a light do that.

use std::net::Ipv4Addr;

use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

use super::wire::{LightHardware, HUE_LIGHT_ID};
use crate::commands::hue::hue_config::has_pairing;
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::led_calibration::LedCalibrationConfig;
use crate::commands::led_output::{FirmwareProfile, SERIAL_BAUD_RATES};
use crate::models::led_strips::{strips_with_unknown_kinds, SavedStrip, StripTransport};

/// What a strip is behind.
#[derive(Clone, Debug, PartialEq)]
pub(super) enum Device {
    None,
    /// A transport a newer build saved, by its name.
    Unknown(String),
    Serial(String),
    Wled {
        ip: String,
        zones: Option<u32>,
    },
}

impl Device {
    /// By its address: the LED count of a WLED device is not what it is.
    pub(super) fn is_same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Wled { ip: one, .. }, Self::Wled { ip: other, .. }) => {
                one == other || address(one).is_some_and(|one| Some(one) == address(other))
            }
            _ => self == other,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Strip {
    pub id: String,
    pub name: Option<String>,
    pub on: bool,
    pub enabled: bool,
    pub device: Device,
    pub profile: FirmwareProfile,
    pub layout: Option<Value>,
    /// The layout says how many LEDs there are.
    pub laid_out: bool,
    pub hardware: LightHardware,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Hue {
    pub on: bool,
    pub bridge_name: Option<String>,
    pub ip: String,
    pub has_key: bool,
    pub has_area: bool,
    pub after_off: HueLightsAfterStop,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Saved {
    pub strips: Vec<Strip>,
    pub hue: Option<Hue>,
}

fn known<T: DeserializeOwned>(value: Option<&Value>) -> Option<T> {
    T::deserialize(value?).ok()
}

fn text<'a>(state: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    trimmed(state.get(key)?)
}

fn trimmed(value: &Value) -> Option<&str> {
    Some(value.as_str()?.trim()).filter(|text| !text.is_empty())
}

fn targets(state: &Map<String, Value>) -> Option<Vec<&str>> {
    let targets = state.get("lastOutputTargets")?.as_array()?;
    Some(targets.iter().filter_map(Value::as_str).collect())
}

fn bridge_ip(state: &Map<String, Value>) -> Option<&str> {
    trimmed(state.get("lastHueBridge")?.get("ip")?)
}

/// Whether the saved outputs let the strips light. In a file with no `ledStrips` a list that names
/// nothing it could light is no choice: up to schema 6 the app wrote `[]` and `["hue"]` by itself after
/// a refused port. From `ledStrips` on it is the user's.
pub(super) fn strips_chosen(state: &Map<String, Value>) -> bool {
    let Some(targets) = targets(state) else {
        return true;
    };
    if targets.contains(&"usb") {
        return true;
    }
    if state.get("ledStrips").is_some_and(|rows| !rows.is_null()) {
        return false;
    }
    let hue_could_run = bridge_ip(state).is_some() && text(state, "lastHueAreaId").is_some();
    !(targets.contains(&"hue") && hue_could_run)
}

pub(super) fn read(state: &Map<String, Value>) -> Saved {
    let chosen = strips_chosen(state);
    let mut strips: Vec<Strip> = Vec::new();
    for saved in strips_with_unknown_kinds(state) {
        let id = saved.strip.id.as_str();
        // An id names one light: a file edited by hand can hold it twice.
        if id != HUE_LIGHT_ID && strips.iter().all(|strip| strip.id != id) {
            strips.push(strip(saved, chosen));
        }
    }
    Saved {
        strips,
        hue: hue(state),
    }
}

fn strip(saved: SavedStrip, chosen: bool) -> Strip {
    let SavedStrip {
        strip,
        unknown_kind,
    } = saved;
    let device = match (&strip.transport, unknown_kind) {
        (_, Some(kind)) => Device::Unknown(kind),
        (Some(StripTransport::Serial { port_name }), None) => Device::Serial(port_name.clone()),
        (Some(StripTransport::Wled { sink }), None) => match sink.get("ip").and_then(trimmed) {
            Some(ip) => Device::Wled {
                ip: ip.to_string(),
                zones: known(sink.get("ledCount")).filter(|count| *count > 0),
            },
            None => Device::None,
        },
        (None, None) => Device::None,
    };
    let layout: Option<LedCalibrationConfig> = known(strip.layout.as_ref());
    let hardware = &strip.hardware;
    let baud = hardware.serial_baud.as_ref().and_then(Value::as_f64);
    Strip {
        on: strip.enabled && chosen && device != Device::None,
        enabled: strip.enabled,
        device,
        profile: known(hardware.firmware_profile.as_ref()).unwrap_or_default(),
        laid_out: layout
            .as_ref()
            .is_some_and(LedCalibrationConfig::drives_leds),
        hardware: LightHardware {
            chip_type: known(hardware.chip_type.as_ref()),
            color_order: known(hardware.color_order.as_ref()),
            serial_baud: SERIAL_BAUD_RATES
                .into_iter()
                .find(|rate| Some(f64::from(*rate)) == baud),
            white_tone: known(hardware.white_tone.as_ref()),
        },
        layout: strip.layout.filter(|_| layout.is_some()),
        id: strip.id,
        name: strip.name,
    }
}

/// `None` while there is no Hue to speak of. A bridge alone is none: a typed address is saved before
/// anything is paired.
fn hue(state: &Map<String, Value>) -> Option<Hue> {
    let ip = bridge_ip(state)?;
    let app_key = text(state, "hueAppKey");
    let backend = text(state, "credentialStorageBackend");
    let has_area = text(state, "lastHueAreaId").is_some();
    if !has_area && app_key.is_none() && backend.is_none() {
        return None;
    }
    let bridge_name = state.get("lastHueBridge")?.get("name").and_then(trimmed);
    Some(Hue {
        on: targets(state).is_some_and(|targets| targets.contains(&"hue")),
        bridge_name: bridge_name.map(str::to_string),
        ip: ip.to_string(),
        has_key: has_pairing(app_key, backend),
        has_area,
        after_off: known(state.get("hueOffBehavior")).unwrap_or(HueLightsAfterStop::TurnOff),
    })
}

/// The address of a saved WLED device, as the registry compares it.
pub(super) fn address(ip: &str) -> Option<Ipv4Addr> {
    ip.trim().parse().ok()
}
