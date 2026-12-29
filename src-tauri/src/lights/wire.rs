//! What crosses to the window: `src/shared/contracts/lights.ts`.

use ::lights::driver::PartKind;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub use super::brand_rows::KnownShape;
pub use super::brands::{LightBrand, Way as LightWay};
use super::host::Plug;
use crate::commands::device_connection::SerialFirmwareInfo;
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::led_output::{LedChipType, LedColorOrder, LedWhiteTone};
use crate::commands::status::CommandStatus;
use crate::models::room_map::HueFixture;
use crate::models::strip_tape::StripTape;

/// The one light that is no strip. A saved strip with this id is not listed.
pub const HUE_LIGHT_ID: &str = "hue";

/// The brands of a USB strip, as a window names one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UsbLightBrand {
    LumaSync,
    Adalight,
}

/// `LightVariant`: what a controller runs. ESPHome is sent the older of two protocols, so that one is named by it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LightVariant {
    Drgb,
    Tasmota,
}

impl LightVariant {
    pub(super) const ALL: [Self; 2] = [Self::Drgb, Self::Tasmota];

    /// As a row and the table of brands have it.
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Drgb => "drgb",
            Self::Tasmota => "tasmota",
        }
    }

    pub(super) fn named(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|variant| variant.name() == name)
    }
}

/// `LightSettings`, as far as they are said before a light is there.
#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LightSettings {
    pub zones: Option<u16>,
    pub universe: Option<u16>,
    pub variant: Option<LightVariant>,
}

impl LightSettings {
    /// None of its zones is no number of them.
    pub(super) fn read(self) -> Self {
        Self {
            zones: self.zones.filter(|zones| *zones > 0),
            ..self
        }
    }

    /// What is said now counts before what was said earlier.
    pub(super) fn or(self, earlier: Self) -> Self {
        Self {
            zones: self.zones.or(earlier.zones),
            universe: self.universe.or(earlier.universe),
            variant: self.variant.or(earlier.variant),
        }
    }
}

/// `LIGHT_STATE`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LightState {
    Off,
    Ready,
    Opening,
    Lit,
    Silent,
    Unplugged,
    Taken,
    Blocked,
}

/// `LIGHT_REASON`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LightReason {
    NoAnswer,
    PortInUse,
    PortRefused,
    PermissionDenied,
    Replug,
    NoDevice,
    SetZoneCount,
    NeedsPairing,
    NoLights,
    Held,
    OtherApp,
    NewerVersion,
    NotOffered,
    Unheard,
    PressButton,
    AllowLocalControl,
    UpdateFirmware,
    PowerCycle,
    SetUniverse,
    SwitchOffDynamicLighting,
    AllowInFirewall,
    OtherDevice,
    Unsupported,
    KeychainLocked,
    Fault,
}

/// A field that is unset, or saved in a shape this build cannot read, is left out.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightHardware {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chip_type: Option<LedChipType>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color_order: Option<LedColorOrder>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub serial_baud: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub white_tone: Option<LedWhiteTone>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightRow {
    pub id: String,
    pub brand: Option<LightBrand>,
    pub name: Option<String>,
    pub device_name: Option<String>,
    pub address: Option<String>,
    pub on: bool,
    /// `on` without the saved outputs.
    pub enabled: bool,
    pub state: LightState,
    pub reason: Option<LightReason>,
    pub detail: Option<String>,
    /// As it is saved, so what this build does not know in it comes back with an edit of the rest.
    pub layout: Option<Value>,
    /// `None` where nobody has said anything of it that this build can read.
    pub tape: Option<StripTape>,
    pub hardware: LightHardware,
    pub device_zones: Option<u32>,
    pub after_off: Option<HueLightsAfterStop>,
    pub firmware: Option<SerialFirmwareInfo>,
    /// `None` for a strip, a WLED device, Hue, and a brand this build does not drive.
    pub device: Option<LightDevice>,
}

/// A side of the screen, as a window names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LightSide {
    Left,
    Top,
    Right,
    Bottom,
}

/// `LightPlaceSide`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightPlaceSide {
    pub side: LightSide,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub turned: bool,
}

/// `LightSettings`, as the row has them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedLightSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub zones: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub universe: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub variant: Option<LightVariant>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blend: Option<bool>,
}

/// `LIGHT_PART_KIND`: what a device or one of several lights on it is, where that says so.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LightPartKind {
    Keyboard,
    Mouse,
    GraphicsCard,
    Memory,
    Motherboard,
    MousePad,
    Headset,
    HeadsetStand,
    Gamepad,
    Speakers,
    Microphone,
    Case,
}

impl From<PartKind> for LightPartKind {
    fn from(kind: PartKind) -> Self {
        match kind {
            PartKind::Keyboard => Self::Keyboard,
            PartKind::Mouse => Self::Mouse,
            PartKind::GraphicsCard => Self::GraphicsCard,
            PartKind::Memory => Self::Memory,
            PartKind::Motherboard => Self::Motherboard,
            PartKind::MousePad => Self::MousePad,
            PartKind::Headset => Self::Headset,
            PartKind::HeadsetStand => Self::HeadsetStand,
            PartKind::Gamepad => Self::Gamepad,
            PartKind::Speakers => Self::Speakers,
            PartKind::Microphone => Self::Microphone,
            PartKind::Case => Self::Case,
        }
    }
}

/// `LIGHT_COUNT_FROM`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LightCountFrom {
    Device,
    Table,
    User,
}

/// Which product is on the cable.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct LightUsb {
    pub vid: u16,
    pub pid: u16,
}

impl From<&Plug> for LightUsb {
    fn from(plug: &Plug) -> Self {
        Self {
            vid: plug.vid,
            pid: plug.pid,
        }
    }
}

/// What only a light of another brand has.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightDevice {
    /// Until the user names it.
    pub called: String,
    /// What it is, where it says so.
    pub part_kind: Option<LightPartKind>,
    /// What the user says it is and looks like.
    pub look: Option<HueFixture>,
    pub usb: Option<LightUsb>,
    pub model: Option<String>,
    pub shape: Option<KnownShape>,
    pub sides: Option<Vec<LightPlaceSide>>,
    /// The open room has a place for it, and that says what it takes of the picture.
    pub in_room: bool,
    pub settings: SavedLightSettings,
    /// How many zones it can be told to have, where it offers a choice.
    pub counts: Vec<u16>,
    pub count_from: Option<LightCountFrom>,
    /// It is lit, and something could be better.
    pub hint: Option<LightReason>,
    /// It says when a picture has arrived.
    pub confirmed: bool,
    /// The order it takes its colours in while nobody has set one.
    pub color_order: Option<LedColorOrder>,
}

/// `get_light_brands`: one brand on this computer.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightBrandOffer {
    pub brand: LightBrand,
    /// This build adds lights of it.
    pub offered: bool,
    /// This system can reach one, whether this build offers it or not.
    pub reachable: bool,
    pub way: LightWay,
}

/// `report_light`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightReportResult {
    pub status: CommandStatus,
    pub text: Option<String>,
    pub snapshot: LightsSnapshot,
}

/// `LightNeeds`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LightNeeds {
    Pairing,
    Zones,
}

/// A device a light can be made of.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundLight {
    pub found_id: String,
    pub brands: Vec<LightBrand>,
    pub device_name: Option<String>,
    /// As the device says it.
    pub model: Option<String>,
    /// What the user said with its address.
    pub variant: Option<LightVariant>,
    pub address: String,
    /// Which light of its device, for one that has several.
    pub part: Option<u16>,
    pub part_kind: Option<LightPartKind>,
    pub usb: Option<LightUsb>,
    /// What stands between it and an add.
    pub needs: Option<LightNeeds>,
    pub device_zones: Option<u32>,
    pub light_id: Option<String>,
    pub maybe_light_id: Option<String>,
}

/// `LIGHT_SEARCH_STATE`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LightSearchState {
    #[default]
    Idle,
    Searching,
    Listening,
    Unsupported,
    Failed,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightsSnapshot {
    pub revision: u64,
    pub lights: Vec<LightRow>,
    pub found: Vec<FoundLight>,
    pub search: LightSearchState,
    pub offered: Vec<LightBrand>,
}

/// What every command of one light answers. None of them rejects.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightCommandResult {
    pub status: CommandStatus,
    /// The list as it is by now.
    pub snapshot: LightsSnapshot,
}

/// `find_light_at`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FindLightResult {
    pub status: CommandStatus,
    pub found_id: Option<String>,
    pub snapshot: LightsSnapshot,
}

/// `add_light` and `replace_light`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightDeviceResult {
    pub status: CommandStatus,
    pub light_id: Option<String>,
    pub reason: Option<LightReason>,
    pub snapshot: LightsSnapshot,
}
