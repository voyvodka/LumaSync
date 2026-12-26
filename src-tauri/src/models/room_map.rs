//! Room-map shapes that actually cross the IPC boundary: Hue channel
//! placements, the zones they belong to, and the `RoomGeometry` projection the
//! ambilight worker samples by. Rust mirror of the matching half of
//! `src/shared/contracts/roomMap.ts`; the two must move together.
//!
//! The room-map *document* is not mirrored here. It is persisted frontend-side
//! through the shellStore and no Rust command receives it, so a `RoomMapConfig`
//! struct here would be an unread copy free to drift — which is exactly what
//! happened to the one that shipped with the `save_room_map` stub.

use serde::{Deserialize, Deserializer, Serialize};

use super::light_places::LightPlace;
use crate::commands::hue::state_store::HueChannelPlacementOverride;

/// What a Hue light is, `HUE_FIXTURES` in `roomMap.ts`: by the user's word, else by the bridge's.
#[derive(Clone, Copy, Serialize, Deserialize, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum HueFixture {
    PlayBar,
    Lightstrip,
    FloorLamp,
    Signe,
    TableLamp,
    Pendant,
    Ceiling,
    Go,
    Iris,
    Bloom,
    Spot,
    Wall,
    Tube,
    Bulb,
    HexPanels,
    SquarePanels,
    TrianglePanels,
    LightLines,
    NeonRope,
    GlowColumn,
    CeilingPanel,
    WallWasher,
}

impl HueFixture {
    /// By the bridge's `metadata.archetype`, as `lampFamily.ts` reads it. The set is open, and a word
    /// not known is a bulb.
    pub fn of_archetype(archetype: &str) -> Self {
        match archetype {
            "hue_play" => Self::PlayBar,
            "hue_play_wallwasher" => Self::WallWasher,
            "hue_lightstrip" | "hue_lightstrip_tv" | "hue_lightstrip_pc" | "hue_omniglow"
            | "hue_omniglow_arc" | "hue_flux_arc" | "string_light" | "string_globe"
            | "string_permanent" | "string_icicle" | "string_grid" | "string_net"
            | "christmas_tree" => Self::Lightstrip,
            "hue_neon" | "flexible_tube" => Self::NeonRope,
            "floor_shade" | "floor_lantern" | "up_and_down" | "up_and_down_up"
            | "up_and_down_down" | "bollard" => Self::FloorLamp,
            "hue_signe" | "vertical_tube" => Self::Signe,
            "table_shade" | "table_wash" | "flexible_lamp" | "twilight" | "twilight_front"
            | "twilight_back" => Self::TableLamp,
            "pendant_round" | "pendant_long" | "pendant_spot" | "pendant_tube" => Self::Pendant,
            "ceiling_round"
            | "ceiling_horizontal"
            | "ceiling_tube"
            | "recessed_ceiling"
            | "recessed_ceiling_tube"
            | "hue_centris" => Self::Ceiling,
            "ceiling_square" => Self::CeilingPanel,
            "hue_go" | "hue_go_xxl" => Self::Go,
            "hue_iris" => Self::Iris,
            "hue_bloom" => Self::Bloom,
            "single_spot"
            | "double_spot"
            | "ground_spot"
            | "wall_spot"
            | "recessed_floor"
            | "hue_floodlight_camera" => Self::Spot,
            "wall_lantern" | "wall_shade" | "wall_washer" | "wall_rectangle" => Self::Wall,
            "panels" => Self::HexPanels,
            "hue_tube" | "rigid_tube" => Self::Tube,
            _ => Self::Bulb,
        }
    }
}

/// One this build does not know is none, and costs the light nothing else.
pub fn known_fixture<'de, D: Deserializer<'de>>(stored: D) -> Result<Option<HueFixture>, D::Error> {
    let value = serde_json::Value::deserialize(stored)?;
    Ok(HueFixture::deserialize(value).ok())
}

/// Where on the picture the user has a light look: a step from the point its place in the room gives it, as
/// shares of the picture's width and height, right and down, and how far round there as a share of its width.
#[derive(Clone, Copy, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HueLookAt {
    pub dx: f32,
    pub dy: f32,
    /// Absent: as far as a light of its kind looks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reach: Option<f32>,
}

impl HueLookAt {
    pub const NARROWEST: f32 = 0.1;
    pub const WIDEST: f32 = 1.0;

    /// `resolveHueLookAt` in `roomMap.ts`: no step that can be read is no look, one too far is held.
    pub fn read(stored: &serde_json::Value) -> Option<Self> {
        let number = |key: &str| stored.get(key)?.as_f64().filter(|value| value.is_finite());
        Some(Self {
            dx: number("dx")?.clamp(-1.0, 1.0) as f32,
            dy: number("dy")?.clamp(-1.0, 1.0) as f32,
            reach: number("reach").map(|reach| (reach as f32).clamp(Self::NARROWEST, Self::WIDEST)),
        })
    }
}

pub fn known_look<'de, D: Deserializer<'de>>(stored: D) -> Result<Option<HueLookAt>, D::Error> {
    Ok(HueLookAt::read(&serde_json::Value::deserialize(stored)?))
}

/// Physical room size in metres.
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RoomDimensions {
    pub width_meters: f64,
    pub depth_meters: f64,
    pub height_meters: f64,
}

/// The TV footprint in the room-metre frame: origin where the TV wall meets the
/// left wall, +x right, +y away from the TV wall, +z up. `x`/`y` are the
/// footprint's top-left corner, and `height` is its depth along y — not the
/// screen's height.
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TvAnchorPlacement {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// Where it faces, in the plan's degrees: clockwise about the footprint's middle, 180 into the
    /// room from the TV wall. Absent is 180 as well; `turned` reads it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[serde(deserialize_with = "finite_or_none")]
    pub rotation: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locked: Option<bool>,
    /// Absent ⇒ `DEFAULT_TV_MOUNT_HEIGHT_FRACTION` of the room height, resolved
    /// at runtime so it follows a room-height edit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mount_height_meters: Option<f64>,
}

/// What is no finite number is no angle. One field that does not parse drops the whole anchor, and
/// the lights would go by a screen that is made up.
fn finite_or_none<'de, D: Deserializer<'de>>(stored: D) -> Result<Option<f64>, D::Error> {
    let value = serde_json::Value::deserialize(stored)?;
    Ok(value.as_f64().filter(|degrees| degrees.is_finite()))
}

/// The turn from facing the room to where a screen faces.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ScreenTurn {
    pub sin: f64,
    pub cos: f64,
}

impl ScreenTurn {
    /// A way across the plan as someone before the screen has it: to their right, and toward them.
    pub fn seen(&self, dx: f64, dy: f64) -> (f64, f64) {
        (dx * self.cos + dy * self.sin, dy * self.cos - dx * self.sin)
    }
}

impl TvAnchorPlacement {
    /// None for one that faces the room, whichever number says so: it is read as it was before a
    /// screen had an angle, to the last bit.
    pub fn turned(&self) -> Option<ScreenTurn> {
        let faces = self.rotation?.rem_euclid(360.0);
        if !faces.is_finite() || (faces - 180.0).abs() < 1e-6 {
            return None;
        }
        let (sin, cos) = (faces - 180.0).to_radians().sin_cos();
        Some(ScreenTurn { sin, cos })
    }

    /// The point lights are measured from, in room metres: the middle of the screen's back edge. A
    /// turned one that hangs flat has it on the wall, where a rounded sum falls just past it.
    pub fn screen_point(&self, room: &RoomDimensions) -> (f64, f64) {
        let across = self.x + self.width / 2.0;
        let Some(turn) = self.turned() else {
            return (across, self.y);
        };
        let half = self.height / 2.0;
        (
            (across + turn.sin * half).clamp(0.0, room.width_meters),
            (self.y + half - turn.cos * half).clamp(0.0, room.depth_meters),
        )
    }
}

/// What the ambilight worker samples Hue channels by. A wire projection of the
/// room map, present only while a TV anchor exists — that presence is the
/// room-aware gate. `hue_placements` repeats the stream-start projection
/// because the stream's copy is fixed at start and a drag must reach the
/// running worker without restarting the stream.
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RoomGeometry {
    pub dimensions: RoomDimensions,
    pub tv: TvAnchorPlacement,
    #[serde(default)]
    pub hue_placements: Vec<HueChannelPlacementOverride>,
    /// Read from the file and never on the wire.
    #[serde(skip)]
    pub light_places: Vec<LightPlace>,
}

/// `DEFAULT_ROOM_DIMENSIONS` in `roomMap.ts`: the room of someone who has drawn none.
pub const DEFAULT_ROOM_WIDTH_METERS: f64 = 5.0;
pub const DEFAULT_ROOM_DEPTH_METERS: f64 = 4.0;
pub const DEFAULT_ROOM_HEIGHT_METERS: f64 = 2.5;
/// How wide the screen of a room without a TV is taken to be: a 55 inch one.
pub const ASSUMED_SCREEN_WIDTH_METERS: f64 = 1.22;

/// What the running worker places Hue channels by. Only a room with a TV goes on
/// the wire, as its `RoomGeometry`; a screen we made up stays in Rust.
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(untagged)]
pub enum RoomSampling {
    WithScreen(RoomGeometry),
    /// No TV is placed: `tv` is the screen the room is taken to have.
    #[serde(skip)]
    AssumedScreen(RoomGeometry),
}

impl RoomSampling {
    /// A room without a TV: the screen counts as standing at the middle of the
    /// front wall, at the height a TV with no height of its own gets. A size that
    /// is no room's reads as the default room.
    pub fn without_tv(
        dimensions: Option<RoomDimensions>,
        hue_placements: Vec<HueChannelPlacementOverride>,
        light_places: Vec<LightPlace>,
    ) -> Self {
        let is_a_room = |d: &RoomDimensions| {
            [d.width_meters, d.depth_meters, d.height_meters]
                .iter()
                .all(|side| side.is_finite() && *side > 0.0)
        };
        let dimensions = dimensions.filter(is_a_room).unwrap_or(RoomDimensions {
            width_meters: DEFAULT_ROOM_WIDTH_METERS,
            depth_meters: DEFAULT_ROOM_DEPTH_METERS,
            height_meters: DEFAULT_ROOM_HEIGHT_METERS,
        });
        let tv = TvAnchorPlacement {
            x: (dimensions.width_meters - ASSUMED_SCREEN_WIDTH_METERS) / 2.0,
            y: 0.0,
            width: ASSUMED_SCREEN_WIDTH_METERS,
            height: 0.0,
            rotation: None,
            locked: None,
            mount_height_meters: None,
        };
        Self::AssumedScreen(RoomGeometry {
            dimensions,
            tv,
            hue_placements,
            light_places,
        })
    }

    /// The TV the user placed: `None` where the screen is assumed.
    pub fn geometry(&self) -> Option<&RoomGeometry> {
        match self {
            Self::WithScreen(geometry) => Some(geometry),
            Self::AssumedScreen(_) => None,
        }
    }

    /// The room and screen Hue lights read the picture by, placed or assumed.
    pub fn sampled_by(&self) -> &RoomGeometry {
        match self {
            Self::WithScreen(geometry) | Self::AssumedScreen(geometry) => geometry,
        }
    }

    pub fn sampled_by_mut(&mut self) -> &mut RoomGeometry {
        match self {
            Self::WithScreen(geometry) | Self::AssumedScreen(geometry) => geometry,
        }
    }

    /// Where the light of another brand is; `None` for one the room has not.
    pub fn place_of(&self, light_id: &str) -> Option<&LightPlace> {
        let places = &self.sampled_by().light_places;
        places.iter().find(|place| place.light_id == light_id)
    }

    pub fn hue_placements(&self) -> &[HueChannelPlacementOverride] {
        &self.sampled_by().hue_placements
    }
}

/// Where a light bound to a zone stands in it: `[-1, 1]` on each axis of the
/// zone's own frame. `hue_config` resolves it as `world = center + scale * relative`.
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ZoneRelativePosition {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

/// Where a placement's `z` came from. Absent means unknown: a legacy record
/// whose `0` may be a placeholder rather than a height anyone chose.
#[derive(Clone, Copy, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HueChannelHeightOrigin {
    Bridge,
    User,
}

/// One light to write back to the bridge: what `update_hue_channel_positions`
/// reads of the editor's record, already resolved to the entertainment area.
#[derive(Clone, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HueChannelPlacement {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    #[serde(default)]
    pub z_origin: Option<HueChannelHeightOrigin>,
    /// The bridge's own channel identity. The editor's `channelIndex` is our
    /// ordinal and is NOT interchangeable with it. Absent means never resolved,
    /// and the write-back must refuse rather than fall back to the ordinal —
    /// sending the ordinal as a `channel_id` is the defect this field exists to
    /// end.
    #[serde(default)]
    pub channel_id: Option<u8>,
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    /// The case file `lampFamily.ts` is held to as well.
    #[test]
    fn every_archetype_is_the_fixture_the_room_draws() {
        let listed: HashMap<HueFixture, Vec<String>> = serde_json::from_str(include_str!(
            "../commands/hue/fixtures/lamp_archetypes.json"
        ))
        .unwrap();
        assert_eq!(listed.len(), 18);
        for (fixture, archetypes) in listed {
            for archetype in archetypes {
                assert_eq!(HueFixture::of_archetype(&archetype), fixture, "{archetype}");
            }
        }
        assert_eq!(HueFixture::of_archetype("not yet made"), HueFixture::Bulb);
    }

    /// One the picker offers and this does not know would be dropped on the way to the worker.
    #[test]
    fn every_fixture_of_the_contract_is_known() {
        let contract = include_str!("../../../src/shared/contracts/roomMap.ts");
        let listed = contract
            .split_once("export const HUE_FIXTURES = {")
            .and_then(|(_, rest)| rest.split_once('}'))
            .expect("the list of the contract")
            .0;
        let words: Vec<&str> = listed.split('"').skip(1).step_by(2).collect();
        assert!(words.len() >= 22, "{words:?}");
        for word in words {
            let fixture = serde_json::from_value::<HueFixture>(word.into());
            assert!(fixture.is_ok(), "{word}");
        }
    }
}
