//! Which part of the picture each Hue light takes its colour from, for the app's own drawings of it.
//! Contract: `src/shared/contracts/lightAreas.ts`.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime};

use super::ambilight_scene::AMBIENCE_LEAN_USUAL;
use super::displays::light_display_off_main;
use super::hue::frame::{channel_position_to_screen_region, HueAreaChannel};
use super::hue::hue_config::room_sampling_for;
use super::lighting_mode::light_area::{light_areas, AFFINITY_BY_HAND};
use super::shell_state;
use super::status::CommandStatus;
use crate::models::room_map::{known_fixture, HueFixture, HueLookAt, RoomSampling};

const LIGHT_AREAS_READ: &str = "LIGHT_AREAS_READ";
const LIGHT_AREAS_NO_ROOM: &str = "LIGHT_AREAS_NO_ROOM";

/// A screen nobody can measure is taken to be the usual one.
const USUAL_ASPECT: f32 = 16.0 / 9.0;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LightAreaAsk {
    channel_id: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    light_key: Option<String>,
    light_ids: Vec<String>,
    position_x: f32,
    position_y: f32,
    position_z: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bridge_position_x: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bridge_position_y: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[serde(deserialize_with = "known_fixture")]
    fixture: Option<HueFixture>,
}

impl From<LightAreaAsk> for HueAreaChannel {
    fn from(ask: LightAreaAsk) -> Self {
        Self {
            channel_id: ask.channel_id,
            light_key: ask.light_key,
            bridge_position: ask.bridge_position_x.zip(ask.bridge_position_y),
            light_ids: ask.light_ids,
            screen_region: channel_position_to_screen_region(ask.position_x, ask.position_y),
            position_x: ask.position_x,
            position_y: ask.position_y,
            position_z: ask.position_z,
            fixture: ask.fixture,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightLook {
    pub x: f32,
    pub y: f32,
    pub reach: f32,
    pub share: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightArea {
    pub channel_id: u8,
    pub now: LightLook,
    pub own: LightLook,
    pub look_at: Option<HueLookAt>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadLightAreasResult {
    pub areas: Vec<LightArea>,
    pub aspect: f32,
    pub share_by_hand: f32,
    pub status: CommandStatus,
}

/// How much of a light is its own part of the picture. The rest leans to the whole picture's, on a picture
/// with more in it a little less than on a plain one: drawn as on one in between.
fn share_of(affinity: f32) -> f32 {
    affinity * (1.0 - AMBIENCE_LEAN_USUAL)
}

pub(crate) fn areas_in(channels: &[HueAreaChannel], room: &RoomSampling) -> Option<Vec<LightArea>> {
    let areas = light_areas(channels, room.sampled_by())?;
    let look = |(x, y): (f32, f32), reach: f32, affinity: f32| LightLook {
        x: (x + 1.0) / 2.0,
        y: (1.0 - y) / 2.0,
        reach,
        share: share_of(affinity),
    };
    let drawn = channels.iter().zip(areas).map(|(channel, area)| LightArea {
        channel_id: channel.channel_id,
        now: look(area.point, area.reach, area.affinity),
        own: look(area.own, area.own_reach, area.own_affinity),
        look_at: area.look,
    });
    Some(drawn.collect())
}

/// Off the main thread: the displays may take a turn of it.
#[tauri::command]
pub async fn read_light_areas<R: Runtime>(
    app: AppHandle<R>,
    area_id: String,
    lights: Vec<LightAreaAsk>,
) -> ReadLightAreasResult {
    let channels: Vec<HueAreaChannel> = lights.into_iter().map(Into::into).collect();
    let room = shell_state::persisted(&app).and_then(|state| state.room_placement_view());
    let areas = areas_in(&channels, &room_sampling_for(room.as_ref(), &area_id));
    let aspect = match light_display_off_main(&app).await {
        Ok(Some(display)) if display.height > 0 => display.width as f32 / display.height as f32,
        _ => USUAL_ASPECT,
    };
    let status = match areas {
        Some(_) => CommandStatus::ok(LIGHT_AREAS_READ, "Where each light looks."),
        None => CommandStatus::ok(
            LIGHT_AREAS_NO_ROOM,
            "The saved room cannot be read, so the lights go by the bridge's places.",
        ),
    };
    ReadLightAreasResult {
        areas: areas.unwrap_or_default(),
        aspect,
        share_by_hand: share_of(AFFINITY_BY_HAND),
        status,
    }
}

#[cfg(test)]
#[path = "light_areas_tests.rs"]
mod tests;
