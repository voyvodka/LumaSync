//! The lights as they are saved: strips and WLED devices in `ledStrips` or the keys before it, the
//! switch of each in `lastOutputTargets`, Hue in keys of its own, other brands in `lights` (`brand_rows.rs`).
//! Nothing here is logged, since the list is read often; the readers that drive a light do that.

use std::net::Ipv4Addr;

use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

use super::brand_rows::{self, BrandRow, SavedBrand, Seen};
use super::wire::{LightBrand, LightHardware, HUE_LIGHT_ID};
use crate::commands::hue::hue_config::has_pairing;
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::led_calibration::LedCalibrationConfig;
use crate::commands::led_output::{FirmwareProfile, SERIAL_BAUD_RATES};
use crate::commands::local_outputs::LocalFacts;
use crate::models::led_strips::{
    strips_chosen, strips_with_unknown_kinds, tape_of, SavedStrip, StripTransport,
};
use crate::models::strip_tape::StripTape;

/// What a strip is behind.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Device {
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
    pub(crate) fn is_same(&self, other: &Self) -> bool {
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
    pub tape: Option<StripTape>,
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

/// Strips, brand lights and Hue together.
pub(super) const MOST_LIGHTS: usize = 32;

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Saved {
    pub strips: Vec<Strip>,
    pub brands: Vec<BrandRow>,
    pub hue: Option<Hue>,
}

impl Saved {
    /// The brand lights this build can add one of. It drives no other, and what is on such a light's address
    /// may be a light of its own here.
    pub(super) fn offered_rows<'a>(
        &'a self,
        offered: &'a [LightBrand],
    ) -> impl Iterator<Item = &'a BrandRow> + Clone {
        self.brands.iter().filter(move |row| match row.brand {
            SavedBrand::Known(brand) => offered.contains(&brand),
            SavedBrand::Unknown(_) => false,
        })
    }

    /// Those of them that have a thread: the list ends at `MOST_LIGHTS`, and what a hand wrote behind it stays in
    /// the file.
    pub(super) fn driven_rows<'a>(
        &'a self,
        offered: &'a [LightBrand],
    ) -> impl Iterator<Item = &'a BrandRow> + Clone {
        let before = self.strips.len() + usize::from(self.hue.is_some());
        let is_in = move |id: &str| {
            let place = self.brands.iter().position(|row| row.id == id);
            place.is_some_and(|at| before + at < MOST_LIGHTS)
        };
        let rows = self.offered_rows(offered);
        rows.filter(move |row| is_in(&row.id))
    }

    /// The light that is on this device already, in whichever list.
    pub(super) fn light_on(
        &self,
        seen: &Seen,
        local: &LocalFacts,
        offered: &[LightBrand],
    ) -> Option<String> {
        let device = match address(&seen.address) {
            Some(_) => Device::Wled {
                ip: seen.address.clone(),
                zones: None,
            },
            None => Device::Serial(seen.address.clone()),
        };
        let strip = self
            .strips
            .iter()
            .find(|strip| strip.device.is_same(&device));
        let row = || {
            self.offered_rows(offered)
                .find(|row| row.is_on(seen, local))
        };
        strip
            .map(|strip| strip.id.clone())
            .or_else(|| row().map(|row| row.id.clone()))
    }
}

fn known<T: DeserializeOwned>(value: Option<&Value>) -> Option<T> {
    T::deserialize(value?).ok()
}

/// As a light's row has it. What this build cannot read is left out.
pub(super) fn hardware(stored: &Value) -> LightHardware {
    let baud = stored["serialBaud"].as_f64();
    LightHardware {
        chip_type: known(Some(&stored["chipType"])),
        color_order: known(Some(&stored["colorOrder"])),
        serial_baud: SERIAL_BAUD_RATES
            .into_iter()
            .find(|rate| Some(f64::from(*rate)) == baud),
        white_tone: known(Some(&stored["whiteTone"])),
    }
}

fn text<'a>(state: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    trimmed(state.get(key)?)
}

pub(super) fn trimmed(value: &Value) -> Option<&str> {
    Some(value.as_str()?.trim()).filter(|text| !text.is_empty())
}

fn targets(state: &Map<String, Value>) -> Option<Vec<&str>> {
    let targets = state.get("lastOutputTargets")?.as_array()?;
    Some(targets.iter().filter_map(Value::as_str).collect())
}

fn bridge_ip(state: &Map<String, Value>) -> Option<&str> {
    trimmed(state.get("lastHueBridge")?.get("ip")?)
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
    let brands = brand_rows::read(state, |id| strips.iter().any(|strip| strip.id == id));
    Saved {
        strips,
        brands,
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
        tape: Some(tape_of(&strip)).filter(|tape| *tape != StripTape::default()),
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
pub(crate) fn address(ip: &str) -> Option<Ipv4Addr> {
    ip.trim().parse().ok()
}
