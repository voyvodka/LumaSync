//! The one owner of `shell-state.json`: every read and write in the process
//! goes through `ShellStateStore`. Design, `.bak` policy and downgrade
//! compatibility: docs/architecture/contracts-and-state.md, "Shell-state
//! ownership".

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use log::{error, info, warn};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

use super::displays::SavedDisplay;
use super::hue::hue_config::{HueStartView, PlacementRecord, RoomPlacementView, ZoneFrame};
use super::hue::light_restore::HueLightsAfterStop;
use super::hue_intensity::LightingSmoothingPreset;
use super::led_calibration::LedCalibrationConfig;
use super::led_output::{
    ColorCorrectionConfig, FirmwareProfile, LedChipType, LedColorOrder, LedWhiteTone,
    SERIAL_BAUD_RATES,
};
use super::lighting_mode::{AmbilightPayload, LightingModeConfig, LightingModeKind};
use crate::app_light::saved::AppRules;
use crate::models::led_strips::{self, tape_of, LedStrip, SavedStrip, StripTransport};
use crate::models::room_map::{RoomDimensions, TvAnchorPlacement};
use crate::models::strip_tape::StripTape;

pub const SHELL_STATE_FILE: &str = "shell-state.json";
/// `SavedLightingMode.sceneLevel` in `src/shared/contracts/shell.ts`.
pub const SCENE_LEVEL_KEY: &str = "sceneLevel";
/// `ShellState.lastLitKind`.
pub const LAST_LIT_KIND_KEY: &str = "lastLitKind";
/// `ShellState.lightingIntensityPreset`: Ambilight's smoothing.
pub const SMOOTHING_KEY: &str = "lightingIntensityPreset";
/// `ShellState.trayMenu`: the tray's own, which no window writes.
const TRAY_MENU_KEY: &str = "trayMenu";
/// The list of brand lights, which Rust alone writes (`lights/brand_rows.rs`).
pub const LIGHTS_KEY: &str = "lights";
/// What stood under it and was no such list.
pub const LIGHTS_UNREAD_KEY: &str = "lightsUnread";
/// No window writes these. One that replaces the whole object leaves them as they are.
const KEYS_OF_RUST: [&str; 2] = [LIGHTS_KEY, LIGHTS_UNREAD_KEY];
/// `SHELL_STORE_KEY` in `src/shared/contracts/shell.ts`.
pub const SHELL_STORE_KEY: &str = "shell-state";
/// `SHELL_EVENTS.STATE_CHANGED` in `src/shared/contracts/shell.ts`. Defined in
/// `crate::events`; re-exported here since this is the emit site.
pub use crate::events::SHELL_STATE_CHANGED_EVENT;

const SHELL_STATE_WRITE_FAILED: &str = "SHELL_STATE_WRITE_FAILED";
const SHELL_STATE_KEY_REFUSED: &str = "SHELL_STATE_KEY_REFUSED";

/// `writerId` on a change Rust made itself. No window holds it, so no window
/// drops the event as its own echo.
pub const RUST_WRITER_ID: &str = "rust";

pub(crate) type StateMap = Map<String, Value>;

// ---------------------------------------------------------------------------
// Typed reads
// ---------------------------------------------------------------------------

/// `uiZoom` as a factor, for a value read or just written; `resolveUiZoom` in TS.
pub fn ui_zoom_factor(value: Option<&Value>) -> f64 {
    match value.and_then(Value::as_u64) {
        Some(percent @ (90 | 100 | 110 | 125)) => percent as f64 / 100.0,
        _ => 1.0,
    }
}

/// `lastLitKind`, for a value read or just written; `resolveLitModeKind` in TS.
pub fn lit_mode_kind(value: Option<&Value>) -> LightingModeKind {
    match value.and_then(Value::as_str) {
        Some("solid") => LightingModeKind::Solid,
        Some("effect") => LightingModeKind::Effect,
        _ => LightingModeKind::Ambilight,
    }
}

/// `lightingIntensityPreset`, for a value read or just written.
pub fn smoothing_preset(value: Option<&Value>) -> Option<LightingSmoothingPreset> {
    read_value(value?, SMOOTHING_KEY)
}

/// `WledUdpSinkConfig` in `src/shared/contracts/device.ts`, as far as a file from any version holds
/// it. `protocol` is what `sink_config` takes, a retired name included.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SavedWledSink {
    pub ip: String,
    pub port: Option<u16>,
    pub led_count: Option<u16>,
    pub protocol: Option<String>,
}

/// A copy of the persisted object, read through the accessors below so each
/// key Rust depends on is spelled in exactly one place.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PersistedShellState(StateMap);

/// `SavedSceneLevel` in `src/shared/contracts/shell.ts`. A build without scene levels carries the key
/// along while it changes the mode around it, so it holds the look it was written for and counts for no
/// other.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedSceneLevel {
    level: f32,
    kind: Value,
    /// The kind's payload as `lightingMode` has it.
    look: Value,
}

impl SavedSceneLevel {
    /// `level` for the look `mode` keeps of `kind`; `None` for Off, which has none.
    pub(crate) fn beside(
        mode: &Map<String, Value>,
        kind: LightingModeKind,
        level: f32,
    ) -> Option<Self> {
        let kind = serde_json::to_value(kind).ok()?;
        let look = mode.get(kind.as_str()?)?.clone();
        Some(Self { level, kind, look })
    }

    /// The level and whose it is, while `mode` still has the look it was saved with.
    fn of_look(self, mode: &Map<String, Value>) -> Option<(LightingModeKind, f32)> {
        let kind: LightingModeKind = serde_json::from_value(self.kind).ok()?;
        let now = mode.get(kind_key(kind)?)?;
        (*now == self.look && self.level.is_finite()).then(|| (kind, self.level.clamp(0.0, 1.0)))
    }
}

/// The key of a kind's look in `lightingMode`.
fn kind_key(kind: LightingModeKind) -> Option<&'static str> {
    match kind {
        LightingModeKind::Off => None,
        LightingModeKind::Ambilight => Some("ambilight"),
        LightingModeKind::Solid => Some("solid"),
        LightingModeKind::Effect => Some("effect"),
    }
}

impl PersistedShellState {
    /// The object under `shell-state` in a file body, as the loader reads it.
    #[cfg(test)]
    pub fn from_file_json(raw: &str) -> Option<Self> {
        parse_root(raw.as_bytes())
            .ok()
            .and_then(|root| state_of(&root).cloned())
            .map(Self)
    }

    /// `None` for an absent key and for `null`. A value this build cannot
    /// decode is logged rather than treated as absent without a trace.
    fn read<T: DeserializeOwned>(&self, key: &str) -> Option<T> {
        read_value(self.0.get(key)?, key)
    }

    /// Every strip the saved setup describes.
    pub fn strips(&self) -> Vec<LedStrip> {
        led_strips::strips_of(&self.0)
    }

    /// The same, for a reader that tells a device a newer build added from no device at all.
    pub fn strips_with_unknown_kinds(&self) -> Vec<SavedStrip> {
        led_strips::strips_with_unknown_kinds(&self.0)
    }

    /// The strips that are on.
    pub fn strips_on(&self) -> Vec<LedStrip> {
        led_strips::strips_on(&self.0)
    }

    /// The saved outputs let the strips light.
    pub fn strips_chosen(&self) -> bool {
        led_strips::strips_chosen(&self.0)
    }

    /// The strip a setting with no strip named applies to.
    pub fn primary_strip(&self) -> Option<LedStrip> {
        led_strips::primary_strip(&self.0)
    }

    pub fn led_calibration(&self) -> Option<LedCalibrationConfig> {
        decode_strip(&self.primary_strip()?).layout
    }

    /// `lightingMode.ambilight` — the last Ambilight settings the user saved.
    pub fn ambilight(&self) -> Option<AmbilightPayload> {
        read_value(
            self.0.get("lightingMode")?.get("ambilight")?,
            "lightingMode.ambilight",
        )
    }

    /// Clamped as the frontend's normaliser clamps it, so a value an older
    /// build saved still runs rather than failing the mode's range check.
    /// Read from the top-level key, not a strip: one plan corrects Hue too.
    pub fn color_correction(&self) -> Option<ColorCorrectionConfig> {
        self.read("colorCorrection")
            .map(super::lighting_mode::config_check::clamp_color_correction)
    }

    pub fn firmware_profile(&self) -> Option<FirmwareProfile> {
        decode_strip(&self.primary_strip()?).firmware_profile
    }

    pub fn chip_type(&self) -> Option<LedChipType> {
        decode_strip(&self.primary_strip()?).chip_type
    }

    pub fn color_order(&self) -> Option<LedColorOrder> {
        decode_strip(&self.primary_strip()?).color_order
    }

    pub fn selected_display_id(&self) -> Option<String> {
        self.read("selectedDisplayId")
    }

    /// The chosen display's record, while it is about the choice `selectedDisplayId` holds. Every
    /// write of the record writes both, so where they differ an older build, which reads only the
    /// old key, has chosen since: the record is out of date and reads as absent.
    pub fn capture_display(&self) -> Option<SavedDisplay> {
        self.read::<SavedDisplay>("captureDisplay")
            .filter(|record| {
                record.legacy_id.is_some() && record.legacy_id == self.selected_display_id()
            })
    }

    pub fn update_channel(&self) -> Option<String> {
        self.read("updateChannel")
    }

    /// Every image path a room references: `imageLayers[].path` plus the legacy
    /// `backgroundImagePath`, of `roomMap` and of each of the `kept_rooms`.
    /// `None` when `roomMap.imageLayers` is not an array, or a list of rooms
    /// is there but unreadable, so a store this build cannot read whole never
    /// reads as "no image is used".
    pub fn room_map_image_paths(&self) -> Option<Vec<String>> {
        fn paths_of(room: &Value, layers: &[Value], out: &mut Vec<String>) {
            out.extend(
                layers
                    .iter()
                    .filter_map(|layer| layer.get("path")?.as_str())
                    .chain(room.get("backgroundImagePath").and_then(Value::as_str))
                    .map(str::to_owned),
            );
        }
        let room_map = self.0.get("roomMap")?;
        let mut paths = Vec::new();
        paths_of(
            room_map,
            room_map.get("imageLayers")?.as_array()?,
            &mut paths,
        );
        for config in kept_rooms(&self.0)? {
            let layers = match config.get("imageLayers") {
                None => &[][..],
                Some(layers) => layers.as_array()?.as_slice(),
            };
            paths_of(config, layers, &mut paths);
        }
        Some(paths)
    }

    /// The mode last chosen. Its `targets` is not the saved selection —
    /// `last_output_targets` is.
    pub fn lighting_mode(&self) -> Option<LightingModeConfig> {
        self.read("lightingMode")
    }

    /// The one brightness every mode runs at. A file from a build that kept one
    /// per mode reads as the last lit mode's: `lastLitKind`, else the saved
    /// `lightingMode.kind` when it is lit and has one — no released build wrote
    /// `lastLitKind`, so an upgraded file's last lit mode is the one it ran —
    /// else Ambilight's. A file with none reads as full.
    pub fn lighting_brightness(&self) -> f32 {
        let is_lit = |kind: &&str| matches!(*kind, "ambilight" | "solid" | "effect");
        let mode = self.0.get("lightingMode");
        let brightness_of = |kind: &str| {
            mode.and_then(|mode| mode.get(kind))
                .and_then(|payload| payload.get("brightness"))
                .and_then(Value::as_f64)
                .filter(|brightness| brightness.is_finite())
        };
        let last_lit = self
            .0
            .get("lastLitKind")
            .and_then(Value::as_str)
            .filter(is_lit);
        let brightness = match last_lit {
            Some(kind) => brightness_of(kind),
            None => mode
                .and_then(|mode| mode.get("kind"))
                .and_then(Value::as_str)
                .filter(is_lit)
                .and_then(brightness_of)
                .or_else(|| brightness_of("ambilight")),
        };
        brightness.map_or(1.0, |brightness| brightness.clamp(0.0, 1.0) as f32)
    }

    /// The level the scene in `lightingMode` was playing at, which its payload does not say: that holds
    /// the user's brightness.
    pub fn scene_level(&self) -> Option<f32> {
        let (kind, level) = self.last_scene_level()?;
        (self.lighting_mode()?.kind == kind).then_some(level)
    }

    /// The same for the last scene that lit, the lights on or switched off since, and the mode it is of.
    pub fn last_scene_level(&self) -> Option<(LightingModeKind, f32)> {
        let mode = self.0.get("lightingMode")?.as_object()?;
        let saved: SavedSceneLevel = read_value(mode.get(SCENE_LEVEL_KEY)?, SCENE_LEVEL_KEY)?;
        let (kind, level) = saved.of_look(mode)?;
        let now = self.lighting_mode()?.kind;
        (now == kind || now == LightingModeKind::Off).then_some((kind, level))
    }

    /// `lightingMode` as stored, for a write that changes some fields and
    /// must carry the rest through as they are.
    pub fn lighting_mode_object(&self) -> Option<Map<String, Value>> {
        self.0.get("lightingMode")?.as_object().cloned()
    }

    /// The last mode that lit something: what turning the lights on brings back.
    pub fn last_lit_kind(&self) -> LightingModeKind {
        lit_mode_kind(self.0.get(LAST_LIT_KIND_KEY))
    }

    /// The tray menu as the last run left it.
    pub fn tray_menu(&self) -> Option<&Map<String, Value>> {
        self.0.get(TRAY_MENU_KEY)?.as_object()
    }

    /// The user's scene `id` as the page worked it out for the tray, whose list has every one of them.
    pub(crate) fn tray_scene(&self, id: &str) -> Option<crate::tray::TrayScene> {
        let scenes = self.tray_menu()?.get("scenes")?.as_array()?;
        let scene = scenes
            .iter()
            .find(|scene| scene.get("id").and_then(Value::as_str) == Some(id))?;
        read_value(scene, "trayMenu.scenes[]")
    }

    pub fn last_output_targets(&self) -> Option<Vec<String>> {
        self.read("lastOutputTargets")
    }

    /// `lastHueBridge.id` — the bridge the saved pairing belongs to.
    pub fn saved_hue_bridge_id(&self) -> Option<String> {
        self.0
            .get("lastHueBridge")
            .and_then(|bridge| bridge.get("id"))
            .and_then(|id| read_value(id, "lastHueBridge.id"))
    }

    /// The entertainment areas this computer may change: made here, or allowed by
    /// the user. `commands::hue::areas` alone writes them.
    pub fn hue_changeable_areas(&self) -> Vec<String> {
        self.read("hueChangeableAreas").unwrap_or_default()
    }

    /// The WLED device a launch binds again: the first of the strips that are on
    /// which is on one, whether or not that strip is the primary one.
    pub fn wled_sink_to_bring_back(&self) -> Option<SavedWledSink> {
        let sink = self
            .strips_on()
            .into_iter()
            .find_map(|strip| match strip.transport {
                Some(StripTransport::Wled { sink }) => Some(sink),
                _ => None,
            })?;
        read_value(&sink, "lastWledSink")
    }

    pub fn lighting_intensity_preset(&self) -> Option<LightingSmoothingPreset> {
        smoothing_preset(self.0.get(SMOOTHING_KEY))
    }

    /// What a user's Off does to the Hue lights. Absent — every install that
    /// never chose — switches them off.
    pub fn hue_off_behavior(&self) -> HueLightsAfterStop {
        self.read("hueOffBehavior")
            .unwrap_or(HueLightsAfterStop::TurnOff)
    }

    /// The interface size as a factor. Whole percents only, matching
    /// `resolveUiZoom`: anything but a listed step is 100 %.
    pub fn ui_zoom(&self) -> f64 {
        ui_zoom_factor(self.0.get("uiZoom"))
    }

    /// Settings → Close button. Anything but `"quit"` hides to the tray.
    pub fn close_quits(&self) -> bool {
        self.read::<String>("closeAction").as_deref() == Some("quit")
    }

    /// Settings → Notifications. Anything but `"off"` shows them.
    pub fn notifications_off(&self) -> bool {
        self.read::<String>("notifications").as_deref() == Some("off")
    }

    /// Settings → Lights on launch. Anything but `"off"` resumes the saved mode.
    pub fn launch_lights_off(&self) -> bool {
        self.read::<String>("launchLights").as_deref() == Some("off")
    }

    /// Settings → Lights when away. Anything but `"keep"` turns them off.
    pub fn away_lights_kept(&self) -> bool {
        self.read::<String>("awayLights").as_deref() == Some("keep")
    }

    /// `appRules` and `fullScreenRule`: the apps with a light of their own.
    pub fn app_rules(&self) -> AppRules {
        AppRules::read(&self.0)
    }

    /// Bridge, area and pairing evidence for a Hue start. The legacy keys are
    /// what an install that predates the keychain still has on disk.
    pub fn hue_start_view(&self) -> HueStartView {
        HueStartView {
            bridge_ip: self
                .0
                .get("lastHueBridge")
                .and_then(|bridge| bridge.get("ip"))
                .and_then(|ip| read_value(ip, "lastHueBridge.ip")),
            app_key: self.read("hueAppKey"),
            client_key: self.read("hueClientKey"),
            credential_backend: self.read("credentialStorageBackend"),
            area_id: self.read("lastHueAreaId"),
        }
    }

    /// Only what channel placement and room geometry read out of `roomMap`. A
    /// record this build cannot read is skipped and logged, not fatal to the rest.
    pub fn room_placement_view(&self) -> Option<RoomPlacementView> {
        let room = self.0.get("roomMap")?.as_object()?;
        let records = |key: &str| -> Vec<&Value> {
            room.get(key)
                .and_then(Value::as_array)
                .map(|items| items.iter().collect())
                .unwrap_or_default()
        };
        let lights = |key: &str, name: &str| -> Vec<PlacementRecord> {
            records(key)
                .into_iter()
                .filter_map(|record| read_value::<PlacementRecord>(record, name))
                .collect()
        };
        Some(RoomPlacementView {
            hue_channels: lights("hueChannels", "roomMap.hueChannels[]"),
            lights_aside: lights("hueLightsAside", "roomMap.hueLightsAside[]"),
            zones: records("zones")
                .into_iter()
                .filter_map(|record| read_value::<ZoneFrame>(record, "roomMap.zones[]"))
                .collect(),
            tv_anchor: room
                .get("tvAnchor")
                .and_then(|anchor| read_value::<TvAnchorPlacement>(anchor, "roomMap.tvAnchor")),
            dimensions: room
                .get("dimensions")
                .and_then(|dims| read_value::<RoomDimensions>(dims, "roomMap.dimensions")),
        })
    }
}

/// A saved strip's own layout and hardware, each `None` when absent or in a shape this build
/// cannot read (logged). The primary strip's readers above and the fan-out read through this.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DecodedStrip {
    pub layout: Option<LedCalibrationConfig>,
    pub firmware_profile: Option<FirmwareProfile>,
    /// The chip picker persists under `selectedChipType`; `chipType` is only the IPC field name.
    pub chip_type: Option<LedChipType>,
    /// Persisted as `ledColorOrder`; `colorOrder` is only the IPC field name.
    pub color_order: Option<LedColorOrder>,
    /// One of `SERIAL_BAUD_RATES`, as saved. Not the speed to send at: `effective_serial_baud` is.
    pub serial_baud: Option<u32>,
    pub white_tone: Option<LedWhiteTone>,
    pub tape: StripTape,
}

/// A speed this build does not offer reads as none; it stays in the file.
fn saved_baud(value: &Value) -> Option<u32> {
    let known = value.as_f64().and_then(|saved| {
        SERIAL_BAUD_RATES
            .into_iter()
            .find(|rate| f64::from(*rate) == saved)
    });
    if known.is_none() {
        warn!("[shell-state] `serialBaud` holds {value}, which this build does not offer; ignoring it");
    }
    known
}

pub fn decode_strip(strip: &LedStrip) -> DecodedStrip {
    DecodedStrip {
        layout: strip
            .layout
            .as_ref()
            .and_then(|v| read_value(v, "ledCalibration")),
        firmware_profile: strip
            .hardware
            .firmware_profile
            .as_ref()
            .and_then(|v| read_value(v, "firmwareProfile")),
        chip_type: strip
            .hardware
            .chip_type
            .as_ref()
            .and_then(|v| read_value(v, "selectedChipType")),
        color_order: strip
            .hardware
            .color_order
            .as_ref()
            .and_then(|v| read_value(v, "ledColorOrder")),
        serial_baud: strip.hardware.serial_baud.as_ref().and_then(saved_baud),
        white_tone: strip
            .hardware
            .white_tone
            .as_ref()
            .and_then(|v| read_value(v, "whiteTone")),
        tape: tape_of(strip),
    }
}

/// The lists of rooms beside `roomMap`, each under its key: `src/shared/contracts/roomLayouts.ts` and
/// `roomCopies.ts`. The lights follow none of them.
const ROOM_LISTS: [(&str, &str); 3] = [
    ("roomLayouts", "rooms"),
    ("roomCopies", "changed"),
    ("roomCopies", "removed"),
];

/// Every room the file keeps beside the open one, the copy inside a removed one included. `None` when a
/// key is there and its list is not.
fn kept_rooms(state: &StateMap) -> Option<Vec<&Value>> {
    let mut rooms = Vec::new();
    for (key, list) in ROOM_LISTS {
        let Some(kept) = state.get(key) else {
            continue;
        };
        for entry in kept.get(list)?.as_array()? {
            rooms.extend(entry.get("config"));
            rooms.extend(entry.get("before").and_then(|copy| copy.get("config")));
        }
    }
    Some(rooms)
}

/// The open room and those kept beside it, as far as they can be read.
pub(crate) fn rooms(state: &StateMap) -> Vec<&Value> {
    let mut rooms: Vec<&Value> = state.get("roomMap").into_iter().collect();
    for (key, list) in ROOM_LISTS {
        let entries = state.get(key).and_then(|kept| kept.get(list));
        for entry in entries.and_then(Value::as_array).into_iter().flatten() {
            rooms.extend(entry.get("config"));
            rooms.extend(entry.get("before").and_then(|copy| copy.get("config")));
        }
    }
    rooms
}

/// The same rooms to change, as far as they can be read.
pub(crate) fn for_each_kept_room(state: &mut StateMap, mut edit: impl FnMut(&mut Value)) {
    for (key, list) in ROOM_LISTS {
        let entries = state
            .get_mut(key)
            .and_then(|kept| kept.get_mut(list))
            .and_then(Value::as_array_mut);
        for entry in entries.into_iter().flatten() {
            if let Some(config) = entry.get_mut("config") {
                edit(config);
            }
            let copy = entry.get_mut("before");
            if let Some(config) = copy.and_then(|copy| copy.get_mut("config")) {
                edit(config);
            }
        }
    }
}

fn read_value<T: DeserializeOwned>(value: &Value, key: &str) -> Option<T> {
    if value.is_null() {
        return None;
    }
    match T::deserialize(value) {
        Ok(parsed) => Some(parsed),
        Err(error) => {
            warn!("[shell-state] `{key}` is stored in a shape this build cannot read ({error}); ignoring it");
            None
        }
    }
}

/// The persisted state for a Rust reader, or `None` when nothing is stored.
/// Always the in-memory copy — never the file, which only this module touches.
pub fn persisted<R: Runtime>(app: &AppHandle<R>) -> Option<PersistedShellState> {
    app.try_state::<ShellStateStore>()?.persisted()
}

// ---------------------------------------------------------------------------
// Wire shapes — `src/shared/contracts/shell.ts`
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellStateSnapshot {
    pub state: Option<StateMap>,
    pub revision: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellStateWriteResult {
    pub applied: bool,
    pub revision: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellStateChanged {
    pub set: StateMap,
    pub remove: Vec<String>,
    pub revision: u64,
    pub writer_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellStatePatchRequest {
    #[serde(default)]
    pub set: StateMap,
    #[serde(default)]
    pub remove: Vec<String>,
    #[serde(default)]
    pub writer_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellStateReplaceRequest {
    pub state: StateMap,
    pub expected_revision: u64,
    #[serde(default)]
    pub writer_id: Option<String>,
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

struct Loaded {
    root: StateMap,
    /// Accepted writes since load; the compare-and-swap token for `replace`.
    revision: u64,
    /// Whether the file now on disk may be rotated into `.bak`. A file that
    /// failed to load must never be, or it would overwrite the last good copy.
    disk_is_good: bool,
    /// The file could not be read, so this began from what stood in its place: `.bak`, or nothing.
    is_recovered: bool,
    /// The state as an earlier run left it, until this run raises its version: Rust writes before
    /// the window that upgrades it has loaded. `None` for what this run began, since a new install's
    /// first writes carry no version and its first load raises one without anything being upgraded.
    as_found: Option<StateMap>,
}

pub struct ShellStateStore {
    /// `None` keeps the state for this process only.
    path: Option<PathBuf>,
    inner: Mutex<Option<Loaded>>,
}

impl ShellStateStore {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path: Some(path),
            inner: Mutex::new(None),
        }
    }

    pub fn in_memory() -> Self {
        Self {
            path: None,
            inner: Mutex::new(None),
        }
    }

    /// `<app data dir>/shell-state.json`, or memory-only when there is no
    /// app data dir — the app still starts, and says the settings will not stick.
    pub fn for_app<R: Runtime>(app: &AppHandle<R>) -> Self {
        match app.path().app_data_dir() {
            Ok(dir) => {
                let path = dir.join(SHELL_STATE_FILE);
                info!("[shell-state] settings live in {}", path.display());
                Self::new(path)
            }
            Err(error) => {
                error!(
                    "[shell-state] no app data dir ({error}); settings last for this session only"
                );
                Self::in_memory()
            }
        }
    }

    fn lock(&self) -> MutexGuard<'_, Option<Loaded>> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn with_loaded<T>(&self, f: impl FnOnce(&mut Loaded) -> T) -> T {
        let mut guard = self.lock();
        let loaded = guard.get_or_insert_with(|| load(self.path.as_deref()));
        f(loaded)
    }

    pub fn snapshot(&self) -> ShellStateSnapshot {
        self.with_loaded(|loaded| ShellStateSnapshot {
            state: state_of(&loaded.root).cloned(),
            revision: loaded.revision,
        })
    }

    /// The settings of this run began from the backup.
    pub(crate) fn is_recovered(&self) -> bool {
        self.with_loaded(|loaded| loaded.is_recovered)
    }

    /// `read` over the state object, `None` when nothing is stored. Under the lock and without the copy
    /// `persisted` makes; it must not touch the store.
    pub fn with_state<T>(&self, read: impl FnOnce(Option<&StateMap>) -> T) -> T {
        self.with_loaded(|loaded| read(state_of(&loaded.root)))
    }

    pub fn persisted(&self) -> Option<PersistedShellState> {
        self.with_loaded(|loaded| state_of(&loaded.root).cloned().map(PersistedShellState))
    }

    /// Merges top-level keys and writes. `notify` runs under the lock, so the
    /// change events leave in the order the writes landed; it must not touch
    /// the store again (the lock is not re-entrant).
    pub fn patch(
        &self,
        set: StateMap,
        remove: Vec<String>,
        writer_id: Option<String>,
        notify: impl FnOnce(&ShellStateChanged, StateTransition<'_>),
    ) -> Result<u64, String> {
        self.with_loaded(|loaded| {
            let mut root = loaded.root.clone();
            let state = state_entry(&mut root);
            for (key, value) in &set {
                state.insert(key.clone(), value.clone());
            }
            for key in &remove {
                state.remove(key);
            }
            let before = self.commit(loaded, root)?;
            notify(
                &ShellStateChanged {
                    set,
                    remove,
                    revision: loaded.revision,
                    writer_id,
                },
                StateTransition::between(&before, &loaded.root),
            );
            Ok(loaded.revision)
        })
    }

    /// A read-modify-write of the whole state object under the lock, for Rust's
    /// own edits of a nested key. `edit` returns `false` to write nothing; the
    /// announced change is the top-level diff, as for `replace`.
    pub fn update(
        &self,
        writer_id: Option<String>,
        edit: impl FnOnce(&mut StateMap) -> bool,
        notify: impl FnOnce(&ShellStateChanged, StateTransition<'_>),
    ) -> Result<Option<u64>, String> {
        self.with_loaded(|loaded| {
            let previous = state_of(&loaded.root).cloned().unwrap_or_default();
            let mut next = previous.clone();
            if !edit(&mut next) {
                return Ok(None);
            }
            let (set, remove) = diff(&previous, &next);
            if set.is_empty() && remove.is_empty() {
                return Ok(None);
            }
            let mut root = loaded.root.clone();
            root.insert(SHELL_STORE_KEY.to_string(), Value::Object(next));
            let before = self.commit(loaded, root)?;
            notify(
                &ShellStateChanged {
                    set,
                    remove,
                    revision: loaded.revision,
                    writer_id,
                },
                StateTransition::between(&before, &loaded.root),
            );
            Ok(Some(loaded.revision))
        })
    }

    /// Replaces the whole object only if no write landed since `expected_revision`
    /// was read — a concurrent patch is refused, never overwritten. What is Rust's
    /// alone stays as it is stored, whatever `next` has under it or leaves out.
    pub fn replace(
        &self,
        mut next: StateMap,
        expected_revision: u64,
        writer_id: Option<String>,
        notify: impl FnOnce(&ShellStateChanged, StateTransition<'_>),
    ) -> Result<ShellStateWriteResult, String> {
        self.with_loaded(|loaded| {
            if loaded.revision != expected_revision {
                return Ok(ShellStateWriteResult {
                    applied: false,
                    revision: loaded.revision,
                });
            }
            let previous = state_of(&loaded.root).cloned().unwrap_or_default();
            for key in KEYS_OF_RUST {
                match previous.get(key) {
                    Some(stored) => next.insert(key.to_string(), stored.clone()),
                    None => next.remove(key),
                };
            }
            let (set, remove) = diff(&previous, &next);

            let mut root = loaded.root.clone();
            root.insert(SHELL_STORE_KEY.to_string(), Value::Object(next));
            let before = self.commit(loaded, root)?;
            notify(
                &ShellStateChanged {
                    set,
                    remove,
                    revision: loaded.revision,
                    writer_id,
                },
                StateTransition::between(&before, &loaded.root),
            );
            Ok(ShellStateWriteResult {
                applied: true,
                revision: loaded.revision,
            })
        })
    }

    /// Disk first: a failed write leaves memory as it was, so what is held
    /// never runs ahead of what the next launch will read. Returns the root
    /// the write replaced.
    fn commit(&self, loaded: &mut Loaded, root: StateMap) -> Result<StateMap, String> {
        let raises_version = schema_version(&root) > schema_version(&loaded.root);
        if let Some(path) = &self.path {
            if let Some(found) = loaded.as_found.as_ref().filter(|_| raises_version) {
                keep_pre_upgrade_copy(path, found);
            }
            write_state_file(path, &root, loaded.disk_is_good).map_err(|error| {
                error!("[shell-state] could not write {}: {error}", path.display());
                format!("{SHELL_STATE_WRITE_FAILED}: {error}")
            })?;
        }
        if raises_version {
            loaded.as_found = None;
        }
        let before = std::mem::replace(&mut loaded.root, root);
        loaded.revision += 1;
        loaded.disk_is_good = true;
        Ok(before)
    }
}

/// The state object before and after one accepted write, for a listener that
/// needs more than the changed keys.
#[derive(Clone, Copy)]
pub struct StateTransition<'a> {
    pub before: &'a StateMap,
    pub after: &'a StateMap,
}

impl<'a> StateTransition<'a> {
    fn between(before_root: &'a StateMap, after_root: &'a StateMap) -> Self {
        static EMPTY: std::sync::OnceLock<StateMap> = std::sync::OnceLock::new();
        let empty = EMPTY.get_or_init(StateMap::new);
        Self {
            before: state_of(before_root).unwrap_or(empty),
            after: state_of(after_root).unwrap_or(empty),
        }
    }
}

/// Top-level keys `next` sets or changes, and those it drops.
fn diff(previous: &StateMap, next: &StateMap) -> (StateMap, Vec<String>) {
    let set = next
        .iter()
        .filter(|(key, value)| previous.get(*key) != Some(*value))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    let remove = previous
        .keys()
        .filter(|key| !next.contains_key(*key))
        .cloned()
        .collect();
    (set, remove)
}

const NEVER_RELEASED_KEY: &str = "ledPreviewBar";

fn state_of(root: &StateMap) -> Option<&StateMap> {
    root.get(SHELL_STORE_KEY).and_then(Value::as_object)
}

/// Absent, or not a number, reads as 1, as `loadShellState` reads it.
fn schema_version(root: &StateMap) -> u64 {
    state_of(root)
        .and_then(|state| state.get("schemaVersion"))
        .and_then(Value::as_u64)
        .unwrap_or(1)
}

fn state_entry(root: &mut StateMap) -> &mut StateMap {
    if !matches!(root.get(SHELL_STORE_KEY), Some(Value::Object(_))) {
        root.insert(SHELL_STORE_KEY.to_string(), Value::Object(Map::new()));
    }
    match root.get_mut(SHELL_STORE_KEY) {
        Some(Value::Object(state)) => state,
        _ => unreachable!("inserted as an object above"),
    }
}

// ---------------------------------------------------------------------------
// Disk
// ---------------------------------------------------------------------------

fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| SHELL_STATE_FILE.to_string());
    path.with_file_name(format!("{name}{suffix}"))
}

pub fn backup_path(path: &Path) -> PathBuf {
    sibling(path, ".bak")
}

/// `shell-state.before-upgrade.json`, beside the settings file.
pub fn pre_upgrade_path(path: &Path) -> PathBuf {
    path.with_extension("before-upgrade.json")
}

pub fn corrupt_path(path: &Path) -> PathBuf {
    sibling(path, ".corrupt")
}

/// The root object, with `shell-state` (when present) an object too.
fn parse_root(bytes: &[u8]) -> Result<StateMap, String> {
    let root = match serde_json::from_slice::<Value>(bytes) {
        Ok(Value::Object(root)) => root,
        Ok(_) => return Err("the top level is not a JSON object".to_string()),
        Err(error) => return Err(format!("not valid JSON ({error})")),
    };
    match root.get(SHELL_STORE_KEY) {
        Some(Value::Object(_)) | None => Ok(root),
        Some(_) => Err(format!("`{SHELL_STORE_KEY}` is not an object")),
    }
}

fn load(path: Option<&Path>) -> Loaded {
    let fresh = |mut root: StateMap, disk_is_good: bool| {
        // Only builds between two releases wrote it, so it goes without a schema step.
        if let Some(state) = root.get_mut(SHELL_STORE_KEY).and_then(Value::as_object_mut) {
            state.remove(NEVER_RELEASED_KEY);
        }
        Loaded {
            as_found: state_of(&root).is_some().then(|| root.clone()),
            root,
            revision: 0,
            disk_is_good,
            is_recovered: false,
        }
    };
    let recovered = |path: &Path| Loaded {
        is_recovered: true,
        ..fresh(load_backup(path), false)
    };
    let Some(path) = path else {
        return fresh(Map::new(), false);
    };

    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        // Deleting the file is how a user resets, so `.bak` is not consulted.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return fresh(Map::new(), false);
        }
        Err(error) => {
            warn!(
                "[shell-state] could not read {} ({error}); trying the backup",
                path.display()
            );
            return recovered(path);
        }
    };

    match parse_root(&bytes) {
        Ok(root) => fresh(root, true),
        Err(reason) => {
            let aside = corrupt_path(path);
            match replace_file(&aside, &bytes) {
                Ok(()) => warn!(
                    "[shell-state] {} is unreadable: {reason}; kept a copy at {} and trying the backup",
                    path.display(),
                    aside.display()
                ),
                Err(error) => warn!(
                    "[shell-state] {} is unreadable: {reason}; could not keep a copy ({error}); trying the backup",
                    path.display()
                ),
            }
            recovered(path)
        }
    }
}

fn load_backup(path: &Path) -> StateMap {
    let backup = backup_path(path);
    let outcome = fs::read(&backup)
        .map_err(|error| error.to_string())
        .and_then(|bytes| parse_root(&bytes));
    match outcome {
        Ok(root) => {
            warn!("[shell-state] recovered settings from {}", backup.display());
            root
        }
        Err(reason) => {
            error!(
                "[shell-state] no usable backup at {} ({reason}); starting from defaults",
                backup.display()
            );
            Map::new()
        }
    }
}

/// The settings as the older build left them, for going back to the build that wrote
/// them: an older build opens a newer file but cannot read all of it. Written once, whole and before
/// the upgrade itself, so a crash leaves the old file or both. The Hue keys stay out of it, since
/// this copy is never cleaned up. A failure costs the way back, not the upgrade.
fn keep_pre_upgrade_copy(path: &Path, root: &StateMap) {
    let copy = pre_upgrade_path(path);
    match copy.try_exists() {
        Ok(false) => {}
        Ok(true) => return,
        Err(error) => {
            warn!(
                "[shell-state] could not look for {} ({error}); no copy kept from before the upgrade",
                copy.display()
            );
            return;
        }
    }
    let mut root = root.clone();
    let state = state_entry(&mut root);
    for key in ["hueAppKey", "hueClientKey"] {
        state.remove(key);
    }
    let kept = serde_json::to_vec_pretty(&root)
        .map_err(std::io::Error::other)
        .and_then(|body| replace_file(&copy, &body));
    match kept {
        Ok(()) => info!(
            "[shell-state] kept the settings from before the upgrade (schema {}) in {}",
            schema_version(&root),
            copy.display()
        ),
        Err(error) => warn!(
            "[shell-state] could not keep {} ({error}); upgrading without a copy",
            copy.display()
        ),
    }
}

/// Byte-compatible with plugin-store's `to_vec_pretty`, so a downgrade reads it.
fn write_state_file(path: &Path, root: &StateMap, rotate_backup: bool) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let body = serde_json::to_vec_pretty(root).map_err(std::io::Error::other)?;
    if rotate_backup {
        // A failed rotation costs the fallback, not the user's write.
        let rotated =
            fs::read(path).and_then(|previous| replace_file(&backup_path(path), &previous));
        if let Err(error) = rotated {
            if error.kind() != std::io::ErrorKind::NotFound {
                warn!(
                    "[shell-state] could not refresh {} ({error}); writing without it",
                    backup_path(path).display()
                );
            }
        }
    }
    replace_file(path, &body)
}

/// Temp file, fsync, rename: a crash leaves the old file or the new one, never half of either.
pub(crate) fn replace_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let temp = sibling(path, &format!(".{}.tmp", std::process::id()));
    let written = (|| {
        let mut file = fs::File::create(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temp, path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written?;
    sync_parent_dir(path);
    Ok(())
}

/// The rename is durable only once the directory entry is; best effort, since
/// the data itself is already on disk.
#[cfg(unix)]
fn sync_parent_dir(path: &Path) {
    if let Some(parent) = path.parent() {
        if let Err(error) = fs::File::open(parent).and_then(|dir| dir.sync_all()) {
            log::debug!("[shell-state] directory fsync skipped: {error}");
        }
    }
}

#[cfg(not(unix))]
fn sync_parent_dir(_path: &Path) {}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/// A write Rust makes on its own behalf, announced to every window exactly as
/// a webview's `patch_shell_state` is, so the frontend cache follows it.
pub fn patch_from_rust<R: Runtime>(app: &AppHandle<R>, set: StateMap) -> Result<u64, String> {
    let Some(store) = app.try_state::<ShellStateStore>() else {
        return Err(format!("{SHELL_STATE_WRITE_FAILED}: no shell-state store"));
    };
    store.patch(
        set,
        Vec::new(),
        Some(RUST_WRITER_ID.to_string()),
        |changed, transition| emit_changed(app, changed, transition),
    )
}

/// A read-modify-write Rust makes on its own behalf, announced the way
/// [`patch_from_rust`] is. `edit` runs under the store lock and must not touch
/// the store; returning `false` writes nothing. It does
/// not re-apply the running mode: `update_as_user` does.
pub fn update_from_rust<R: Runtime>(
    app: &AppHandle<R>,
    edit: impl FnOnce(&mut StateMap) -> bool,
) -> Result<Option<u64>, String> {
    let Some(store) = app.try_state::<ShellStateStore>() else {
        return Err(format!("{SHELL_STATE_WRITE_FAILED}: no shell-state store"));
    };
    store.update(
        Some(RUST_WRITER_ID.to_string()),
        edit,
        |changed, transition| emit_changed(app, changed, transition),
    )
}

/// `update_from_rust` for a change the user made by hand, which has to reach the running lights as a
/// window's write does. Blocks on the disk.
pub(crate) fn update_as_user<R: Runtime>(
    app: &AppHandle<R>,
    edit: impl FnOnce(&mut StateMap) -> bool,
) -> Result<Option<u64>, String> {
    let Some(store) = app.try_state::<ShellStateStore>() else {
        return Err(format!("{SHELL_STATE_WRITE_FAILED}: no shell-state store"));
    };
    let retuned = super::lighting_mode::outputs::corrections_retuned(app);
    store.update(
        Some(RUST_WRITER_ID.to_string()),
        edit,
        |changed, transition| window_wrote(app, changed, transition, retuned),
    )
}

/// Removes `keys` on Rust's own behalf, announced the way [`patch_from_rust`] is.
pub fn remove_from_rust<R: Runtime>(app: &AppHandle<R>, keys: &[&str]) -> Result<u64, String> {
    let Some(store) = app.try_state::<ShellStateStore>() else {
        return Err(format!("{SHELL_STATE_WRITE_FAILED}: no shell-state store"));
    };
    store.patch(
        StateMap::new(),
        keys.iter().map(|key| key.to_string()).collect(),
        Some(RUST_WRITER_ID.to_string()),
        |changed, transition| emit_changed(app, changed, transition),
    )
}

/// Keeps the tray menu for the next start; the one already kept is not written again.
pub fn keep_tray_menu<R: Runtime>(
    app: &AppHandle<R>,
    menu: Map<String, Value>,
) -> Result<(), String> {
    update_from_rust(app, |state| {
        state.insert(TRAY_MENU_KEY.to_string(), Value::Object(menu));
        true
    })
    .map(|_| ())
}

/// Saves how long the picture is held back and nothing else of `lightingMode`.
pub fn keep_output_delay<R: Runtime>(app: &AppHandle<R>, delay_ms: u16) -> Result<(), String> {
    const DELAY: &str = "outputDelayMs";
    update_from_rust(app, |state| {
        let mode = state
            .entry("lightingMode")
            .or_insert_with(|| Value::Object(Map::new()));
        let Some(mode) = mode.as_object_mut() else {
            return false;
        };
        let was = mode.get("ambilight").and_then(|look| look.get(DELAY));
        if was.and_then(Value::as_u64).unwrap_or(0) == u64::from(delay_ms) {
            return false;
        }
        let Some(look) = mode
            .entry("ambilight")
            .or_insert_with(|| serde_json::json!(AmbilightPayload::full()))
            .as_object_mut()
        else {
            return false;
        };
        look.insert(DELAY.to_string(), Value::from(delay_ms));
        let look = Value::Object(look.clone());
        // The level a scene was left at counts only beside the look it was saved with.
        if let Some(level) = mode
            .get_mut(SCENE_LEVEL_KEY)
            .filter(|level| level.get("kind").and_then(Value::as_str) == Some("ambilight"))
            .and_then(Value::as_object_mut)
        {
            level.insert("look".to_string(), look);
        }
        true
    })
    .map(|_| ())
}

fn emit_changed<R: Runtime>(
    app: &AppHandle<R>,
    changed: &ShellStateChanged,
    transition: StateTransition<'_>,
) {
    crate::tray::note_saved(app, changed);
    if let Err(error) = app.emit(SHELL_STATE_CHANGED_EVENT, changed) {
        warn!(
            "[shell-state] could not announce revision {}: {error}",
            changed.revision
        );
    }
    let keys = || {
        let keys = changed.set.keys().chain(&changed.remove);
        keys.map(String::as_str)
    };
    crate::lights::follow_rows(app, keys(), transition.after);
    crate::lights::note_saved(app, keys());
    crate::app_light::note_saved(app, changed, transition.after);
}

#[tauri::command]
pub async fn get_shell_state(
    store: State<'_, ShellStateStore>,
) -> Result<ShellStateSnapshot, String> {
    Ok(store.snapshot())
}

/// A window's write, or one Rust makes for the user (`update_as_user`): announced, and handed to the
/// lighting runtime, which
/// re-applies the running mode when a setting it reads changed. `retuned` is
/// `corrections_retuned` from before the write.
fn window_wrote<R: Runtime>(
    app: &AppHandle<R>,
    changed: &ShellStateChanged,
    transition: StateTransition<'_>,
    retuned: u64,
) {
    emit_changed(app, changed, transition);
    // A strips write is named by what it changed on the primary strip, so a
    // layout-only save keeps the refresh's calibration fast path.
    let strip_keys = if changed.set.contains_key("ledStrips")
        || changed.remove.iter().any(|key| key == "ledStrips")
    {
        let mut keys = led_strips::primary_strip_changes(transition.before, transition.after);
        if led_strips::other_strips_changed(transition.before, transition.after) {
            keys.push(led_strips::OTHER_STRIPS_CHANGED);
        }
        super::lighting_mode::outputs::note_strips_saved(app);
        keys
    } else {
        Vec::new()
    };
    let keys = || {
        changed
            .set
            .keys()
            .map(String::as_str)
            .chain(changed.remove.iter().map(String::as_str))
            .chain(strip_keys.iter().copied())
    };
    if keys().any(|key| key == "colorCorrection") {
        super::lighting_mode::outputs::note_correction_saved(app, retuned);
    }
    super::lighting_mode::outputs::note_settings_saved(app, keys());
    super::hue::health::note_settings_saved(app, keys());
}

/// A window's write on a blocking thread: it syncs up to two files. Awaited, so
/// a window that sends its next write on the answer keeps its order.
async fn write_off_the_workers<R: Runtime, T: Send + 'static>(
    app: AppHandle<R>,
    write: impl FnOnce(&AppHandle<R>, &ShellStateStore) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || write(&app, &app.state::<ShellStateStore>()))
        .await
        .unwrap_or_else(|error| {
            Err(format!(
                "{SHELL_STATE_WRITE_FAILED}: the write died: {error}"
            ))
        })
}

#[tauri::command]
pub async fn patch_shell_state<R: Runtime>(
    app: AppHandle<R>,
    patch: ShellStatePatchRequest,
) -> Result<ShellStateWriteResult, String> {
    let revision =
        write_off_the_workers(app, move |app, store| patch_as_window(app, store, patch)).await?;
    Ok(ShellStateWriteResult {
        applied: true,
        revision,
    })
}

/// `patch_shell_state`'s write, reachable from tests.
pub(crate) fn patch_as_window<R: Runtime>(
    app: &AppHandle<R>,
    store: &ShellStateStore,
    mut patch: ShellStatePatchRequest,
) -> Result<u64, String> {
    let named = |key: &&str| patch.set.contains_key(*key) || patch.remove.iter().any(|k| k == key);
    if let Some(key) = KEYS_OF_RUST.iter().find(|key| named(key)) {
        return Err(format!("{SHELL_STATE_KEY_REFUSED}: no window writes {key}"));
    }
    super::lighting_mode::outputs::keep_response_for_the_run(app, &mut patch.set);
    let retuned = super::lighting_mode::outputs::corrections_retuned(app);
    store.patch(
        patch.set,
        patch.remove,
        patch.writer_id,
        |changed, transition| window_wrote(app, changed, transition, retuned),
    )
}

#[tauri::command]
pub async fn replace_shell_state<R: Runtime>(
    app: AppHandle<R>,
    request: ShellStateReplaceRequest,
) -> Result<ShellStateWriteResult, String> {
    write_off_the_workers(app, move |app, store| {
        let retuned = super::lighting_mode::outputs::corrections_retuned(app);
        store.replace(
            request.state,
            request.expected_revision,
            request.writer_id,
            |changed, transition| window_wrote(app, changed, transition, retuned),
        )
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Arc;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "lumasync-shell-state-{}-{}",
                std::process::id(),
                uuid::Uuid::new_v4()
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn file(&self) -> PathBuf {
            self.0.join(SHELL_STATE_FILE)
        }
        fn store(&self) -> ShellStateStore {
            ShellStateStore::new(self.file())
        }
        fn write_raw(&self, path: &Path, body: &str) {
            fs::write(path, body).unwrap();
        }
        fn disk(&self, path: &Path) -> Value {
            serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn map(value: Value) -> StateMap {
        match value {
            Value::Object(map) => map,
            other => panic!("expected an object, got {other}"),
        }
    }

    fn patch(store: &ShellStateStore, set: Value) -> u64 {
        store
            .patch(map(set), Vec::new(), None, |_, _| {})
            .expect("patch writes")
    }

    fn state(store: &ShellStateStore) -> Value {
        Value::Object(store.snapshot().state.unwrap_or_default())
    }

    // --- atomic write + format ---------------------------------------------

    #[test]
    fn a_write_lands_in_the_plugin_store_format_and_leaves_no_temp_file() {
        let dir = TempDir::new();
        let store = dir.store();
        patch(&store, json!({ "language": "tr", "windowCenterX": null }));

        let expected = serde_json::to_vec_pretty(&json!({
            "shell-state": { "language": "tr", "windowCenterX": null }
        }))
        .unwrap();
        assert_eq!(fs::read(dir.file()).unwrap(), expected);

        let leftovers: Vec<_> = fs::read_dir(&dir.0)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "temp files left behind: {leftovers:?}"
        );
    }

    /// Every write takes the whole state back to the disk, so it would have stayed for good.
    #[test]
    fn a_key_no_release_wrote_goes_with_the_first_read() {
        let dir = TempDir::new();
        let old = json!({ "shell-state": { "schemaVersion": 13, "language": "tr", "ledPreviewBar": {} } });
        dir.write_raw(&dir.file(), &old.to_string());
        let store = dir.store();
        assert_eq!(
            state(&store),
            json!({ "schemaVersion": 13, "language": "tr" })
        );
        patch(&store, json!({ "language": "en" }));
        let now = &dir.disk(&dir.file())["shell-state"];
        assert_eq!(*now, json!({ "schemaVersion": 13, "language": "en" }));
    }

    #[test]
    fn a_new_store_reads_back_what_the_last_one_wrote() {
        let dir = TempDir::new();
        patch(
            &dir.store(),
            json!({ "lastSection": "devices", "uiMode": "full" }),
        );

        let reopened = dir.store();
        assert_eq!(
            state(&reopened),
            json!({ "lastSection": "devices", "uiMode": "full" })
        );
    }

    #[test]
    fn other_top_level_keys_survive_a_write() {
        let dir = TempDir::new();
        dir.write_raw(
            &dir.file(),
            r#"{ "shell-state": { "language": "en" }, "unrelated": [1, 2] }"#,
        );
        patch(&dir.store(), json!({ "language": "tr" }));

        assert_eq!(
            dir.disk(&dir.file()),
            json!({ "shell-state": { "language": "tr" }, "unrelated": [1, 2] })
        );
    }

    #[test]
    fn update_announces_the_top_level_diff_and_keeps_what_it_did_not_touch() {
        let dir = TempDir::new();
        let store = dir.store();
        patch(
            &store,
            json!({ "language": "en", "ledStrips": [{ "id": "a", "future": 1 }], "gone": true }),
        );
        let before = store.snapshot().revision;
        let mut announced = None;

        let revision = store
            .update(
                Some("rust".into()),
                |state| {
                    state["ledStrips"][0]["enabled"] = json!(false);
                    state.remove("gone");
                    true
                },
                |changed, transition| {
                    assert_eq!(transition.before["gone"], json!(true));
                    assert!(!transition.after.contains_key("gone"));
                    announced = Some(changed.clone());
                },
            )
            .unwrap();

        assert_eq!(revision, Some(before + 1));
        let announced = announced.expect("the write was announced");
        assert_eq!(
            Value::Object(announced.set),
            json!({ "ledStrips": [{ "id": "a", "future": 1, "enabled": false }] })
        );
        assert_eq!(announced.remove, vec!["gone".to_string()]);
        assert_eq!(announced.writer_id.as_deref(), Some("rust"));
        assert_eq!(state(&store)["language"], json!("en"));
        assert_eq!(dir.disk(&dir.file())["shell-state"], state(&store));
    }

    #[test]
    fn an_update_that_declines_or_changes_nothing_writes_nothing() {
        let dir = TempDir::new();
        let store = dir.store();
        patch(&store, json!({ "language": "en" }));
        let before = store.snapshot().revision;

        let declined = store
            .update(
                None,
                |_| false,
                |_, _| panic!("a declined update must not announce"),
            )
            .unwrap();
        let unchanged = store
            .update(
                None,
                |state| {
                    state.insert("language".into(), json!("en"));
                    true
                },
                |_, _| panic!("an update that changes nothing must not announce"),
            )
            .unwrap();

        assert_eq!((declined, unchanged), (None, None));
        assert_eq!(store.snapshot().revision, before);
    }

    #[test]
    fn remove_deletes_keys_and_set_merges_the_rest() {
        let dir = TempDir::new();
        let store = dir.store();
        patch(
            &store,
            json!({ "hueAppKey": "secret", "hueClientKey": "k", "language": "en" }),
        );
        store
            .patch(
                map(json!({ "credentialStorageBackend": "keychain" })),
                vec!["hueAppKey".into(), "hueClientKey".into()],
                None,
                |_, _| {},
            )
            .unwrap();

        let expected = json!({ "language": "en", "credentialStorageBackend": "keychain" });
        assert_eq!(state(&store), expected);
        assert_eq!(dir.disk(&dir.file())["shell-state"], expected);
    }

    #[test]
    fn a_failed_write_changes_nothing_in_memory() {
        let dir = TempDir::new();
        // A regular file where the parent directory should be: every write fails.
        let blocker = dir.0.join("not-a-dir");
        fs::write(&blocker, "x").unwrap();
        let store = ShellStateStore::new(blocker.join(SHELL_STATE_FILE));

        let error = store
            .patch(
                map(json!({ "language": "tr" })),
                Vec::new(),
                None,
                |_, _| panic!("a failed write must not announce a change"),
            )
            .expect_err("the write cannot succeed");
        assert!(error.starts_with("SHELL_STATE_WRITE_FAILED: "), "{error}");
        let snapshot = store.snapshot();
        assert_eq!(snapshot.state, None);
        assert_eq!(snapshot.revision, 0);
    }

    // --- .bak ----------------------------------------------------------------

    #[test]
    fn the_backup_holds_the_previous_good_file() {
        let dir = TempDir::new();
        let store = dir.store();
        patch(&store, json!({ "language": "en" }));
        assert!(
            !backup_path(&dir.file()).exists(),
            "nothing existed to back up before the first write"
        );

        patch(&store, json!({ "language": "tr" }));
        assert_eq!(
            dir.disk(&backup_path(&dir.file())),
            json!({ "shell-state": { "language": "en" } })
        );
        assert_eq!(
            dir.disk(&dir.file()),
            json!({ "shell-state": { "language": "tr" } })
        );
    }

    #[test]
    fn a_corrupt_file_falls_back_to_the_backup_and_is_kept_aside() {
        let dir = TempDir::new();
        dir.write_raw(&dir.file(), r#"{ "shell-state": { "language": "t"#);
        dir.write_raw(
            &backup_path(&dir.file()),
            r#"{ "shell-state": { "language": "tr", "trayHintShown": true } }"#,
        );

        let store = dir.store();
        assert_eq!(
            state(&store),
            json!({ "language": "tr", "trayHintShown": true })
        );
        assert_eq!(
            fs::read_to_string(corrupt_path(&dir.file())).unwrap(),
            r#"{ "shell-state": { "language": "t"#
        );
    }

    #[test]
    fn a_corrupt_file_is_never_rotated_over_the_good_backup() {
        let dir = TempDir::new();
        dir.write_raw(&dir.file(), "garbage");
        let good = r#"{ "shell-state": { "language": "tr" } }"#;
        dir.write_raw(&backup_path(&dir.file()), good);

        let store = dir.store();
        patch(&store, json!({ "uiMode": "full" }));

        assert_eq!(
            fs::read_to_string(backup_path(&dir.file())).unwrap(),
            good,
            "the backup must still be the last good file"
        );
        assert_eq!(
            dir.disk(&dir.file()),
            json!({ "shell-state": { "language": "tr", "uiMode": "full" } })
        );

        // From here on the main file is ours and good, so it rotates normally.
        patch(&store, json!({ "uiMode": "compact" }));
        assert_eq!(
            dir.disk(&backup_path(&dir.file())),
            json!({ "shell-state": { "language": "tr", "uiMode": "full" } })
        );
    }

    #[test]
    fn a_corrupt_file_with_no_usable_backup_starts_empty_without_panicking() {
        for (main, backup) in [
            ("", None),
            ("[1, 2]", None),
            (r#"{ "shell-state": 7 }"#, None),
            ("{ nope", Some("{ also nope")),
        ] {
            let dir = TempDir::new();
            dir.write_raw(&dir.file(), main);
            if let Some(backup) = backup {
                dir.write_raw(&backup_path(&dir.file()), backup);
            }
            let snapshot = dir.store().snapshot();
            assert_eq!(snapshot.state, None, "main={main:?} backup={backup:?}");
            assert_eq!(snapshot.revision, 0);
        }
    }

    const FROM_1_5_4: &str =
        include_str!("../../../src/features/persistence/__tests__/fixtures/v1.5.4/full-room.json");

    /// The window's migration write-back, as `loadShellState` sends it.
    fn upgrade(store: &ShellStateStore, to: u64) {
        let snapshot = store.snapshot();
        let mut next = snapshot.state.expect("something is stored");
        next.insert("schemaVersion".into(), json!(to));
        next.remove("startupEnabled");
        assert!(
            store
                .replace(next, snapshot.revision, None, |_, _| {})
                .unwrap()
                .applied
        );
    }

    #[test]
    fn the_first_upgrade_keeps_the_file_as_it_was_without_the_hue_keys() {
        let dir = TempDir::new();
        dir.write_raw(&dir.file(), FROM_1_5_4);

        upgrade(&dir.store(), 12);

        let mut expected: Value = serde_json::from_str(FROM_1_5_4).unwrap();
        for key in ["hueAppKey", "hueClientKey"] {
            let state = expected[SHELL_STORE_KEY].as_object_mut().unwrap();
            assert!(state.remove(key).is_some(), "the fixture lost its {key}");
        }
        assert_eq!(dir.disk(&pre_upgrade_path(&dir.file())), expected);
        assert_eq!(dir.disk(&dir.file())[SHELL_STORE_KEY]["schemaVersion"], 12);
    }

    /// Up to 1.4 the file carried no version.
    #[test]
    fn a_file_with_no_version_is_kept_too() {
        let dir = TempDir::new();
        let old = r#"{ "shell-state": { "windowWidth": 900, "language": "tr" } }"#;
        dir.write_raw(&dir.file(), old);
        upgrade(&dir.store(), 12);
        assert_eq!(
            dir.disk(&pre_upgrade_path(&dir.file())),
            serde_json::from_str::<Value>(old).unwrap()
        );
    }

    /// Rust writes as soon as it runs, and the window that raises the version loads later.
    #[test]
    fn what_was_written_before_the_upgrade_is_not_in_the_copy() {
        let dir = TempDir::new();
        let old = r#"{ "shell-state": { "schemaVersion": 3, "selectedDisplayId": "TV:3024:0" } }"#;
        dir.write_raw(&dir.file(), old);
        let store = dir.store();
        patch(&store, json!({ "selectedDisplayId": "TV:1512:0" }));
        patch(&store, json!({ "language": "tr" }));

        upgrade(&store, 12);

        assert_eq!(
            dir.disk(&pre_upgrade_path(&dir.file())),
            serde_json::from_str::<Value>(old).unwrap()
        );
        let saved = &dir.disk(&dir.file())[SHELL_STORE_KEY];
        assert_eq!(saved["selectedDisplayId"], "TV:1512:0");
        assert_eq!(saved["language"], "tr");
    }

    #[test]
    fn a_later_upgrade_leaves_the_first_copy_alone() {
        let dir = TempDir::new();
        dir.write_raw(&dir.file(), FROM_1_5_4);
        upgrade(&dir.store(), 12);
        let first = fs::read(pre_upgrade_path(&dir.file())).unwrap();

        upgrade(&dir.store(), 13);

        assert_eq!(fs::read(pre_upgrade_path(&dir.file())).unwrap(), first);
    }

    #[test]
    fn a_write_that_does_not_raise_the_version_keeps_no_copy() {
        let dir = TempDir::new();
        dir.write_raw(&dir.file(), FROM_1_5_4);
        let store = dir.store();
        patch(&store, json!({ "language": "en" }));
        patch(&store, json!({ "schemaVersion": 2 }));
        assert!(!pre_upgrade_path(&dir.file()).exists());
    }

    /// A new install's first writes carry no version, so its first load migrates them. The one
    /// place for a copy is not spent on that.
    #[test]
    fn a_file_this_run_created_is_not_an_upgrade() {
        let dir = TempDir::new();
        let store = dir.store();
        patch(&store, json!({ "windowCenterX": 960 }));
        upgrade(&store, 12);
        assert!(!pre_upgrade_path(&dir.file()).exists());
    }

    /// The order a crash can stop at: the copy whole, the settings file still the old one.
    #[test]
    fn the_copy_is_on_disk_before_the_upgrade_is() {
        let dir = TempDir::new();
        dir.write_raw(&dir.file(), FROM_1_5_4);
        let store = dir.store();
        // The settings file cannot be renamed over a folder, so the upgrade's own write fails.
        store.snapshot();
        fs::remove_file(dir.file()).unwrap();
        fs::create_dir(dir.file()).unwrap();

        let next = map(json!({ "schemaVersion": 12 }));
        assert!(store.replace(next, 0, None, |_, _| {}).is_err());

        let copy = dir.disk(&pre_upgrade_path(&dir.file()));
        assert_eq!(copy[SHELL_STORE_KEY]["schemaVersion"], 3);
        assert_eq!(store.snapshot().state.unwrap()["schemaVersion"], 3);
    }

    #[test]
    fn a_copy_that_cannot_be_written_does_not_stop_the_upgrade() {
        let dir = TempDir::new();
        dir.write_raw(&dir.file(), FROM_1_5_4);
        let temp = sibling(
            &pre_upgrade_path(&dir.file()),
            &format!(".{}.tmp", std::process::id()),
        );
        fs::create_dir(&temp).unwrap();

        upgrade(&dir.store(), 12);

        assert!(!pre_upgrade_path(&dir.file()).exists());
        assert_eq!(dir.disk(&dir.file())[SHELL_STORE_KEY]["schemaVersion"], 12);
    }

    #[test]
    fn a_missing_file_starts_empty_even_with_a_backup_beside_it() {
        let dir = TempDir::new();
        dir.write_raw(
            &backup_path(&dir.file()),
            r#"{ "shell-state": { "language": "tr" } }"#,
        );
        assert_eq!(dir.store().snapshot().state, None);
    }

    // --- concurrency + compare-and-swap ---------------------------------------

    #[test]
    fn concurrent_patches_from_two_threads_lose_nothing() {
        let dir = TempDir::new();
        let store = Arc::new(dir.store());
        const PER_THREAD: usize = 40;

        let writers: Vec<_> = ["main", "popup"]
            .into_iter()
            .map(|window| {
                let store = Arc::clone(&store);
                std::thread::spawn(move || {
                    for i in 0..PER_THREAD {
                        patch(&store, json!({ format!("{window}-{i}"): i }));
                    }
                })
            })
            .collect();
        for writer in writers {
            writer.join().unwrap();
        }

        let in_memory = state(&store);
        let on_disk = state(&dir.store());
        assert_eq!(in_memory, on_disk);
        for window in ["main", "popup"] {
            for i in 0..PER_THREAD {
                assert_eq!(
                    in_memory[format!("{window}-{i}")],
                    json!(i),
                    "{window}-{i} was lost"
                );
            }
        }
        assert_eq!(store.snapshot().revision, 2 * PER_THREAD as u64);
    }

    #[test]
    fn replace_is_refused_once_another_write_has_landed() {
        let dir = TempDir::new();
        let store = dir.store();
        patch(&store, json!({ "schemaVersion": 5, "windowX": 10 }));
        let read_at = store.snapshot().revision;

        // Another window writes between the read and the migration write-back.
        patch(&store, json!({ "lastSection": "devices" }));

        let outcome = store
            .replace(map(json!({ "schemaVersion": 6 })), read_at, None, |_, _| {
                panic!("a refused replace must not announce a change")
            })
            .unwrap();
        assert!(!outcome.applied);
        assert_eq!(
            state(&store),
            json!({ "schemaVersion": 5, "windowX": 10, "lastSection": "devices" })
        );
    }

    #[test]
    fn replace_at_the_current_revision_swaps_the_object_and_reports_the_diff() {
        let dir = TempDir::new();
        let store = dir.store();
        patch(
            &store,
            json!({ "schemaVersion": 5, "windowX": 10, "language": "en" }),
        );
        let read_at = store.snapshot().revision;

        let mut announced = None;
        let outcome = store
            .replace(
                map(json!({ "schemaVersion": 6, "language": "en", "windowCenterX": 170 })),
                read_at,
                Some("writer-a".into()),
                |changed, _| announced = Some(changed.clone()),
            )
            .unwrap();

        assert!(outcome.applied);
        assert_eq!(outcome.revision, read_at + 1);
        assert_eq!(
            dir.disk(&dir.file())["shell-state"],
            json!({ "schemaVersion": 6, "language": "en", "windowCenterX": 170 })
        );
        let announced = announced.expect("an applied replace is announced");
        assert_eq!(
            Value::Object(announced.set),
            json!({ "schemaVersion": 6, "windowCenterX": 170 })
        );
        assert_eq!(announced.remove, vec!["windowX".to_string()]);
        assert_eq!(announced.writer_id.as_deref(), Some("writer-a"));
    }

    fn brand_lights() -> Value {
        json!({ "took": [], "rows": [{ "id": "7c1f", "brand": "govee", "later": 1 }], "later": 2 })
    }

    /// 1.5.4 reads the whole object and saves it back at schema 3 with `startupEnabled`; the window that
    /// upgrades it later sends back what it read.
    #[test]
    fn the_brand_lights_of_a_later_build_go_through_an_older_one_and_back() {
        let dir = TempDir::new();
        let older = json!({
            "schemaVersion": 3, "startupEnabled": false, "lastSuccessfulPort": "COM3",
            "lights": brand_lights(), "lightsUnread": "x"
        });
        dir.write_raw(&dir.file(), &json!({ "shell-state": older }).to_string());

        let store = dir.store();
        patch(&store, json!({ "language": "en" }));
        let read = store.snapshot();
        let mut upgraded = read.state.unwrap();
        upgraded.insert("schemaVersion".into(), json!(13));
        upgraded.remove("startupEnabled");
        let written = store.replace(upgraded, read.revision, None, |_, _| {});
        assert!(written.unwrap().applied);

        let state = &dir.disk(&dir.file())["shell-state"];
        assert_eq!(state["lights"], brand_lights());
        assert_eq!(state["lightsUnread"], "x");
        assert_eq!(state["lastSuccessfulPort"], "COM3");
        let kept = dir.disk(&pre_upgrade_path(&dir.file()));
        assert_eq!(kept["shell-state"]["lights"], brand_lights());
    }

    #[test]
    fn a_replace_leaves_the_brand_lights_as_they_are_stored() {
        let dir = TempDir::new();
        let store = dir.store();
        patch(
            &store,
            json!({ "language": "en", "lights": brand_lights() }),
        );
        for sent in [
            json!({ "language": "tr" }),
            json!({ "lights": { "rows": [] } }),
        ] {
            let read_at = store.snapshot().revision;
            let mut announced = None;
            store
                .replace(map(sent), read_at, None, |changed, _| {
                    announced = Some(changed.clone())
                })
                .unwrap();
            assert_eq!(state(&store)["lights"], brand_lights());
            let announced = announced.unwrap();
            assert!(!announced.set.contains_key("lights"));
            assert!(!announced.remove.contains(&"lights".to_string()));
        }

        let fresh = ShellStateStore::in_memory();
        let sent = json!({ "language": "tr", "lights": { "rows": [] }, "lightsUnread": 1 });
        fresh.replace(map(sent), 0, None, |_, _| {}).unwrap();
        assert_eq!(state(&fresh), json!({ "language": "tr" }));
    }

    // --- typed reads ------------------------------------------------------------

    fn calibration_fixture(total_leds: u16) -> String {
        format!(
            r#"{{
              "shell-state": {{
                "schemaVersion": 1,
                "ledCalibration": {{
                  "templateId": "monitor-34-ultrawide",
                  "counts": {{ "top": 30, "right": 14, "bottom": 0, "left": 15 }},
                  "bottomMissing": 0,
                  "cornerOwnership": "horizontal",
                  "visualPreset": "vivid",
                  "startAnchor": "left-end",
                  "direction": "cw",
                  "totalLeds": {total_leds}
                }}
              }}
            }}"#
        )
    }

    fn persisted(raw: &str) -> Option<PersistedShellState> {
        PersistedShellState::from_file_json(raw)
    }

    /// A file from a build that kept a brightness per mode reads as the last
    /// lit mode's, and one with none as full.
    #[test]
    fn the_shared_brightness_reads_as_the_last_lit_modes() {
        let read = |value: &str| {
            persisted(&format!(r#"{{"shell-state": {{ {value} }} }}"#))
                .unwrap()
                .lighting_brightness()
        };
        let modes = r#""lightingMode": {
            "kind": "off",
            "solid": { "r": 1, "g": 2, "b": 3, "brightness": 0.2 },
            "ambilight": { "brightness": 0.5 },
            "effect": { "id": "wave", "brightness": 0.8 }
        }"#;
        assert_eq!(read(&format!(r#"{modes}, "lastLitKind": "solid""#)), 0.2);
        assert_eq!(read(&format!(r#"{modes}, "lastLitKind": "effect""#)), 0.8);
        assert_eq!(read(modes), 0.5, "absent is Ambilight");
        assert_eq!(read(&format!(r#"{modes}, "lastLitKind": "disco""#)), 0.5);
        assert_eq!(read(r#""lastLitKind": "solid""#), 1.0);
    }

    /// No released build wrote `lastLitKind`, so an upgraded file's last lit
    /// mode is the one it was running.
    #[test]
    fn an_upgraded_file_reads_as_the_running_modes_brightness() {
        let read = |kind: &str| {
            persisted(&format!(
                r#"{{"shell-state": {{ "lightingMode": {{
                    "kind": "{kind}",
                    "solid": {{ "r": 1, "g": 2, "b": 3, "brightness": 0.2 }},
                    "ambilight": {{ "brightness": 0.5 }},
                    "effect": {{ "id": "wave", "brightness": 0.8 }}
                }} }} }}"#
            ))
            .unwrap()
            .lighting_brightness()
        };
        assert_eq!(read("solid"), 0.2);
        assert_eq!(read("effect"), 0.8);
        assert_eq!(read("ambilight"), 0.5);
        assert_eq!(read("off"), 0.5, "Off has none of its own");

        let solid_without_payload = persisted(
            r#"{"shell-state": { "lightingMode": {
                "kind": "solid", "ambilight": { "brightness": 0.5 }
            } } }"#,
        )
        .unwrap()
        .lighting_brightness();
        assert_eq!(solid_without_payload, 0.5);
    }

    /// Off switching the Hue lights off is the default for every install,
    /// existing ones included: absent reads as it, and so does a value this
    /// build does not know.
    #[test]
    fn hue_off_behavior_defaults_to_switching_the_lights_off() {
        use super::super::hue::light_restore::HueLightsAfterStop;
        let read = |value: &str| {
            persisted(&format!(r#"{{"shell-state": {{ {value} }} }}"#))
                .unwrap()
                .hue_off_behavior()
        };
        assert_eq!(read(r#""schemaVersion": 6"#), HueLightsAfterStop::TurnOff);
        assert_eq!(
            read(r#""hueOffBehavior": "turnOff""#),
            HueLightsAfterStop::TurnOff
        );
        assert_eq!(
            read(r#""hueOffBehavior": "restore""#),
            HueLightsAfterStop::Restore
        );
        assert_eq!(
            read(r#""hueOffBehavior": "dim""#),
            HueLightsAfterStop::TurnOff
        );
        assert_eq!(
            read(r#""hueOffBehavior": null"#),
            HueLightsAfterStop::TurnOff
        );
    }

    #[test]
    fn led_calibration_reads_the_canonical_shape() {
        let parsed = persisted(&calibration_fixture(59))
            .and_then(|s| s.led_calibration())
            .expect("canonical shell-state must yield calibration");
        assert_eq!(parsed.total_leds, 59);
        assert_eq!(parsed.counts.top, 30);
        assert_eq!(parsed.counts.right, 14);
        assert_eq!(parsed.counts.left, 15);
        assert_eq!(parsed.start_anchor, "left-end");
        assert_eq!(parsed.direction, "cw");

        let serialised = serde_json::to_string(&parsed).unwrap();
        assert!(serialised.contains("\"totalLeds\":59"), "{serialised}");
        assert!(
            serialised.contains("\"startAnchor\":\"left-end\""),
            "{serialised}"
        );
    }

    #[test]
    fn led_calibration_refuses_wrong_shapes() {
        // Keys inlined at the top level are not the store layout.
        assert!(persisted(r#"{ "ledCalibration": { "totalLeds": 59 } }"#)
            .and_then(|s| s.led_calibration())
            .is_none());
        assert!(
            persisted(r#"{ "shell-state": { "lastSection": "lights" } }"#)
                .and_then(|s| s.led_calibration())
                .is_none()
        );
        assert!(persisted("{ not json").is_none());
        assert!(persisted("").is_none());
        // `bottomMissing` has no serde default: a record without it is refused whole.
        let missing_field = r#"{
          "shell-state": {
            "ledCalibration": {
              "counts": { "top": 30, "right": 14, "bottom": 0, "left": 15 },
              "cornerOwnership": "horizontal",
              "visualPreset": "vivid",
              "startAnchor": "left-end",
              "direction": "cw",
              "totalLeds": 59
            }
          }
        }"#;
        assert!(persisted(missing_field)
            .and_then(|s| s.led_calibration())
            .is_none());
    }

    #[test]
    fn ambilight_reads_lighting_mode_ambilight() {
        use crate::commands::hue_intensity::LightingSmoothingPreset;
        let raw = r#"{
          "shell-state": {
            "lightingMode": {
              "kind": "ambilight",
              "ambilight": {
                "brightness": 0.42,
                "saturation": 1.7,
                "blackBorderDetection": true,
                "lightingSmoothingPreset": "intense"
              }
            }
          }
        }"#;
        let parsed = persisted(raw)
            .and_then(|s| s.ambilight())
            .expect("canonical shell-state must yield ambilight payload");
        assert!((parsed.brightness - 0.42).abs() < 1e-4);
        assert_eq!(parsed.saturation, Some(1.7));
        assert!(parsed.black_border_detection);
        assert_eq!(
            parsed.lighting_smoothing_preset,
            Some(LightingSmoothingPreset::Intense)
        );

        let solid = r#"{ "shell-state": { "lightingMode": { "kind": "solid",
            "solid": { "r": 255, "g": 0, "b": 0, "brightness": 1 } } } }"#;
        assert!(persisted(solid).and_then(|s| s.ambilight()).is_none());
        assert!(
            persisted(r#"{ "lightingMode": { "ambilight": { "brightness": 1 } } }"#)
                .and_then(|s| s.ambilight())
                .is_none()
        );
    }

    /// The synthetic-test commands build their mode config server-side, so the
    /// encoder settings can only come from here. Reading the wrong key drops an
    /// SK6812 strip onto the WS2812B encoder without any visible error.
    #[test]
    fn output_stamps_read_the_keys_the_frontend_actually_writes() {
        let state = persisted(
            r#"{
            "shell-state": {
                "colorCorrection": {
                    "gammaR": 2.6, "gammaG": 2.4, "gammaB": 2.2,
                    "kelvin": 4000, "saturation": 1.2
                },
                "firmwareProfile": "adalight",
                "selectedChipType": "sk6812-rgbw",
                "ledColorOrder": "bgr"
            }
        }"#,
        )
        .unwrap();
        assert_eq!(state.chip_type(), Some(LedChipType::Sk6812Rgbw));
        assert_eq!(state.firmware_profile(), Some(FirmwareProfile::Adalight));
        assert_eq!(state.color_correction().map(|c| c.kelvin), Some(4000));
        assert_eq!(state.color_order(), Some(LedColorOrder::Bgr));
    }

    /// `chipType` and `colorOrder` are IPC field names, not persisted keys.
    #[test]
    fn output_stamps_ignore_the_ipc_field_names() {
        let state =
            persisted(r#"{"shell-state":{"chipType":"sk6812-rgbw","colorOrder":"bgr"}}"#).unwrap();
        assert_eq!(state.chip_type(), None);
        assert_eq!(state.color_order(), None);
    }

    /// The decoded speed alone is not what a strip is sent at, so the rule over it is what is held
    /// to the frontend's.
    #[test]
    fn a_strips_speed_and_white_tone_read_as_the_frontend_reads_them() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../src/features/strips/model/__tests__/fixtures/stripHardware.parity.json"
        ))
        .expect("fixture parses");
        for case in fixture["cases"].as_array().expect("cases") {
            let stored = json!([{ "id": "a", "hardware": case["hardware"] }]);
            let strip = decode_strip(&led_strips::strips_from_stored(&stored)[0]);
            assert_eq!(
                super::super::led_output::wire::effective_serial_baud(
                    strip.firmware_profile,
                    strip.serial_baud
                ),
                case["serialBaud"].as_u64().unwrap() as u32,
                "case: {}",
                case["name"]
            );
            assert_eq!(
                serde_json::to_value(strip.white_tone.unwrap_or_default()).unwrap(),
                case["whiteTone"],
                "case: {}",
                case["name"]
            );
        }
    }

    #[test]
    fn a_saved_correction_reads_as_the_frontend_reads_it() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../src/shared/contracts/__tests__/fixtures/colorCorrection.parity.json"
        ))
        .expect("fixture parses");
        let expected = |value: &Value| {
            serde_json::from_value::<ColorCorrectionConfig>(value.clone()).expect("a correction")
        };
        assert_eq!(
            ColorCorrectionConfig::default(),
            expected(&fixture["defaults"])
        );
        for case in fixture["cases"].as_array().expect("cases") {
            let mut state = StateMap::new();
            state.insert("colorCorrection".into(), case["stored"].clone());
            assert_eq!(
                PersistedShellState(state).color_correction(),
                Some(expected(&case["resolved"])),
                "case: {}",
                case["name"]
            );
        }
    }

    #[test]
    fn a_display_record_reads_as_the_shared_cases_say() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../src/shared/contracts/__tests__/fixtures/savedDisplay.json"
        ))
        .expect("fixture parses");
        for case in fixture["cases"].as_array().expect("cases") {
            let state = PersistedShellState(case["state"].as_object().unwrap().clone());
            let read = state
                .capture_display()
                .map(|record| serde_json::to_value(record).unwrap());
            assert_eq!(
                read.unwrap_or(Value::Null),
                case["reads"],
                "case: {}",
                case["name"]
            );
        }
    }

    #[test]
    fn a_choice_and_a_patch_of_another_key_leave_the_display_record_as_it_is() {
        let record = json!({
            "key": "k", "legacyId": "display-1", "twin": true, "fromALaterBuild": { "deep": [1] }
        });
        let store = ShellStateStore::in_memory();
        patch(
            &store,
            json!({ "selectedDisplayId": "display-1", "captureDisplay": record }),
        );
        patch(&store, json!({ "uiZoom": 110 }));
        patch(&store, json!({ "selectedDisplayId": "display-2" }));

        let state = store.persisted().unwrap();
        assert_eq!(state.0["captureDisplay"], record);
        assert_eq!(state.selected_display_id().as_deref(), Some("display-2"));
        assert_eq!(state.capture_display(), None, "the older key wins");
    }

    #[test]
    fn shell_reads_cover_display_and_channel() {
        let state = persisted(
            r#"{ "shell-state": {
                "selectedDisplayId": "display-2",
                "updateChannel": "beta"
            } }"#,
        )
        .unwrap();
        assert_eq!(state.selected_display_id().as_deref(), Some("display-2"));
        assert_eq!(state.update_channel().as_deref(), Some("beta"));
        let wrong_type = persisted(r#"{ "shell-state": { "updateChannel": 3 } }"#).unwrap();
        assert_eq!(wrong_type.update_channel(), None);
    }

    /// The four Settings preferences Rust reads: absent, unknown and wrong-typed
    /// values all read as the default, as their TS resolvers do.
    #[test]
    fn settings_preferences_default_unless_set_to_a_known_value() {
        let read =
            |value: &str| persisted(&format!(r#"{{"shell-state": {{ {value} }} }}"#)).unwrap();
        let absent = read(r#""schemaVersion": 6"#);
        assert_eq!(absent.ui_zoom(), 1.0);
        assert!(!absent.close_quits());
        assert!(!absent.notifications_off());
        assert!(!absent.launch_lights_off());

        assert_eq!(read(r#""uiZoom": 125"#).ui_zoom(), 1.25);
        assert_eq!(read(r#""uiZoom": 90"#).ui_zoom(), 0.9);
        assert_eq!(read(r#""uiZoom": 150"#).ui_zoom(), 1.0);
        assert_eq!(read(r#""uiZoom": 1.1"#).ui_zoom(), 1.0);
        assert_eq!(read(r#""uiZoom": "110""#).ui_zoom(), 1.0);

        assert!(read(r#""closeAction": "quit""#).close_quits());
        assert!(!read(r#""closeAction": "tray""#).close_quits());
        assert!(!read(r#""closeAction": "exit""#).close_quits());

        assert!(read(r#""notifications": "off""#).notifications_off());
        assert!(!read(r#""notifications": "on""#).notifications_off());
        assert!(!read(r#""notifications": false"#).notifications_off());

        assert!(read(r#""launchLights": "off""#).launch_lights_off());
        assert!(!read(r#""launchLights": "resume""#).launch_lights_off());
        assert!(read(r#""awayLights": "keep""#).away_lights_kept());
        assert!(!read(r#""awayLights": "off""#).away_lights_kept());
        assert!(!read(r#""awayLights": true"#).away_lights_kept());
        assert!(!read("").away_lights_kept());
    }

    /// `scripts/perf/app-load.mjs` starts a measured build from this file: it has to light one WLED
    /// strip by itself, keep it lit with nobody there, know no bridge, and close for good.
    #[test]
    fn the_measured_apps_settings_light_one_strip_and_name_no_bridge() {
        let raw = include_str!("../../../scripts/perf/bench-state.json");
        let state = persisted(raw).expect("the settings read");
        let [strip] = &state.strips()[..] else {
            panic!("one strip: {:?}", state.strips());
        };
        assert!(strip.enabled && matches!(strip.transport, Some(StripTransport::Wled { .. })));
        assert!(state.wled_sink_to_bring_back().is_some());
        let layout = state.led_calibration().expect("the layout decodes");
        assert_eq!(layout.validate(), Ok(()));
        assert_eq!(state.last_output_targets(), Some(vec!["usb".to_string()]));

        let mode = state.lighting_mode().expect("the mode decodes");
        assert!(mode.ambilight.is_some() && mode.solid.is_some() && mode.effect.is_some());
        assert!(state.away_lights_kept() && state.close_quits() && state.notifications_off());
        assert!(!raw.contains("Hue") && !raw.contains("hue"));
    }

    /// What the lighting transaction reads to restore a mode and start Hue.
    #[test]
    fn the_lighting_transaction_reads_its_keys() {
        use crate::commands::hue_intensity::LightingSmoothingPreset;
        use crate::commands::lighting_mode::LightingModeKind;
        let state = persisted(
            r#"{ "shell-state": {
                "lightingMode": { "kind": "solid", "targets": ["usb", "hue"],
                    "solid": { "r": 1, "g": 2, "b": 3, "brightness": 0.5 } },
                "lastOutputTargets": ["hue"],
                "lightingIntensityPreset": "intense",
                "lastHueBridge": { "ip": "192.168.1.50", "id": "abc" },
                "lastHueAreaId": "area-1",
                "hueAppKey": "key",
                "credentialStorageBackend": "keychain",
                "roomMap": {
                    "dimensions": { "widthMeters": 4, "depthMeters": 5, "heightMeters": 2.5 },
                    "tvAnchor": { "x": 1, "y": 0, "width": 1.2, "height": 0.1 },
                    "hueChannels": [
                        { "channelIndex": 0, "channelId": 3, "x": 0.1, "y": 0.2, "z": 0 },
                        { "channelIndex": 1, "x": "not a number" }
                    ],
                    "zones": []
                }
            } }"#,
        )
        .unwrap();

        let mode = state.lighting_mode().expect("the saved mode reads");
        assert_eq!(mode.kind, LightingModeKind::Solid);
        assert_eq!(
            mode.targets,
            Some(vec!["usb".to_string(), "hue".to_string()])
        );
        assert_eq!(state.last_output_targets(), Some(vec!["hue".to_string()]));
        assert_eq!(
            state.lighting_intensity_preset(),
            Some(LightingSmoothingPreset::Intense)
        );
        let hue = state.hue_start_view();
        assert_eq!(hue.bridge_ip.as_deref(), Some("192.168.1.50"));
        assert_eq!(hue.area_id.as_deref(), Some("area-1"));
        assert_eq!(hue.app_key.as_deref(), Some("key"));
        assert_eq!(hue.client_key, None);
        assert_eq!(hue.credential_backend.as_deref(), Some("keychain"));
        let room = state.room_placement_view().expect("the room map reads");
        assert_eq!(
            room.hue_channels.len(),
            1,
            "an unreadable record is skipped alone"
        );
        assert!(room.tv_anchor.is_some());
        assert!(room.dimensions.is_some());
    }

    #[test]
    fn a_rust_write_is_announced_like_a_webview_patch() {
        let app = tauri::test::mock_app();
        app.manage(ShellStateStore::in_memory());
        let (tx, rx) = std::sync::mpsc::channel();
        tauri::Listener::listen(&app, SHELL_STATE_CHANGED_EVENT, move |event| {
            let _ = tx.send(event.payload().to_string());
        });

        let mut set = Map::new();
        set.insert("lastOutputTargets".to_string(), json!(["usb"]));
        patch_from_rust(app.handle(), set).unwrap();

        let announced: Value = serde_json::from_str(&rx.recv().unwrap()).unwrap();
        assert_eq!(announced["set"], json!({ "lastOutputTargets": ["usb"] }));
        assert_eq!(announced["writerId"], json!(RUST_WRITER_ID));
        assert_eq!(
            app.state::<ShellStateStore>().snapshot().state.unwrap()["lastOutputTargets"],
            json!(["usb"])
        );
    }

    #[test]
    fn typed_reads_come_from_memory_not_the_file() {
        let dir = TempDir::new();
        let store = dir.store();
        patch(&store, json!({ "selectedDisplayId": "display-1" }));
        dir.write_raw(
            &dir.file(),
            r#"{ "shell-state": { "selectedDisplayId": "edited-by-hand" } }"#,
        );
        assert_eq!(
            store
                .persisted()
                .and_then(|s| s.selected_display_id())
                .as_deref(),
            Some("display-1")
        );
    }

    /// The level a scene was left at counts only beside the look it was saved with, so that look follows.
    #[test]
    fn a_delay_kept_alone_changes_nothing_else_of_the_saved_light() {
        let app = tauri::test::mock_app();
        app.manage(ShellStateStore::in_memory());
        let store = app.state::<ShellStateStore>();
        let look = json!({ "brightness": 0.5, "saturation": 1.25 });
        patch(
            &store,
            json!({ "lightingMode": {
                "kind": "off", "ambilight": look, "solid": { "r": 1, "g": 2, "b": 3, "brightness": 0.5 },
                "sceneLevel": { "level": 0.25, "kind": "ambilight", "look": look },
            } }),
        );
        let revision = store.snapshot().revision;

        keep_output_delay(app.handle(), 0).unwrap();
        assert_eq!(store.snapshot().revision, revision, "none is none");
        keep_output_delay(app.handle(), 120).unwrap();

        let saved = store.persisted().unwrap();
        assert_eq!(
            saved.last_scene_level(),
            Some((LightingModeKind::Ambilight, 0.25))
        );
        let mode = saved.lighting_mode_object().unwrap();
        assert_eq!(mode["ambilight"]["outputDelayMs"], 120);
        assert_eq!(mode["ambilight"]["saturation"], 1.25);
        assert_eq!(mode["kind"], "off");
        assert_eq!(mode["solid"]["r"], 1);
    }
}
