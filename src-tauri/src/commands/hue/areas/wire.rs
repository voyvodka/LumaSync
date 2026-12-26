//! What crosses to the window: `src/shared/contracts/hueAreas.ts`.

use serde::{Deserialize, Serialize};

use crate::commands::hue_onboarding::HueEntertainmentArea;
use crate::commands::status::CommandStatus;

/// `HUE_AREA_SPOT`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HueAreaSpot {
    FrontLeft,
    FrontMiddle,
    FrontRight,
    MiddleLeft,
    Middle,
    MiddleRight,
    BackLeft,
    BackMiddle,
    BackRight,
}

/// `HUE_AREA_PLACE_FROM`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HueAreaPlaceFrom {
    Bridge,
    Room,
    Name,
    Type,
    Spread,
}

/// `HUE_AREA_STREAMER`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HueAreaStreamer {
    None,
    Ours,
    OtherApp,
}

/// `HUE_AREA_PART`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HueAreaPart {
    Name,
    Lights,
    Places,
    Balance,
    Relay,
}

/// `HUE_AREA_UNDO_OF`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HueAreaUndoOf {
    Create,
    Edit,
    Delete,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HueAreaPoint {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HueAreaLight {
    pub service_id: String,
    pub light_id: Option<String>,
    pub name: Option<String>,
    pub archetype: Option<String>,
    pub room_id: Option<String>,
    pub room_name: Option<String>,
    pub in_area: bool,
    pub can_join: bool,
    pub points: Vec<HueAreaPoint>,
    pub spot: HueAreaSpot,
    pub place_from: HueAreaPlaceFrom,
    pub suggested: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HueAreaChannelPlace {
    pub channel_id: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub light_key: Option<String>,
    pub position_x: f32,
    pub position_y: f32,
    pub position_z: Option<f32>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HueAreaState {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub revision: String,
    pub streamer: HueAreaStreamer,
    pub may_change: bool,
    pub channels: Vec<HueAreaChannelPlace>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HueAreaRoom {
    pub room_id: Option<String>,
    pub name: Option<String>,
    pub area_name: Option<String>,
    pub service_ids: Vec<String>,
    pub light_count: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HueAreaReadResult {
    pub status: CommandStatus,
    pub area: Option<HueAreaState>,
    pub lights: Vec<HueAreaLight>,
    pub rooms: Vec<HueAreaRoom>,
    pub suggested_name: Option<String>,
    pub area_ids: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HueAreaUndo {
    pub id: u64,
    pub of: HueAreaUndoOf,
    pub area_id: String,
    pub area_name: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HueAreaChangeResult {
    pub status: CommandStatus,
    pub area: Option<HueAreaState>,
    pub areas: Option<Vec<HueEntertainmentArea>>,
    pub not_saved: Vec<HueAreaPart>,
    pub undo: Option<HueAreaUndo>,
    pub replaced_area_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HueAreaPlacedLight {
    pub service_id: String,
    pub points: Vec<HueAreaPoint>,
    #[serde(default)]
    pub spot: Option<HueAreaSpot>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HueAreaDraft {
    pub name: String,
    pub lights: Vec<HueAreaPlacedLight>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HueAreaMove {
    pub service_id: String,
    pub spot: HueAreaSpot,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HueAreaChange {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub moved: Vec<HueAreaMove>,
    #[serde(default)]
    pub added: Vec<HueAreaPlacedLight>,
    #[serde(default)]
    pub removed: Vec<String>,
}
