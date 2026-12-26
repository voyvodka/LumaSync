//! What a Hue start needs, read from the persisted state: the bridge, the area,
//! the pairing evidence and the user's channel placements. Whether a pairing
//! is on record is decided as `toHueStartConfig` (`src/features/hue/model/
//! hueStartConfig.ts`) decides it for the windows.

use serde::Deserialize;
use serde_json::Value;

use super::state_store::{
    HueChannelPlacementOverride, HueRuntimeTriggerSource, PlaceStanding, StartHueStreamRequest,
};
use crate::commands::shell_state::PersistedShellState;
use crate::models::room_map::{
    HueFixture, HueLookAt, RoomDimensions, RoomGeometry, RoomSampling, TvAnchorPlacement,
    ZoneRelativePosition,
};

/// `credentialStorageBackend` value that alone proves a pairing: the keys left
/// the state file for the keychain.
const KEYCHAIN_BACKEND: &str = "keychain";

/// The persisted fields a Hue start is built from, as `shell_state.rs` reads them.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct HueStartView {
    pub bridge_ip: Option<String>,
    pub app_key: Option<String>,
    pub client_key: Option<String>,
    pub credential_backend: Option<String>,
    pub area_id: Option<String>,
}

/// The part of `roomMap` placement and room geometry depend on. Everything
/// else in the document stays unread here.
#[derive(Clone, Debug, Default)]
pub struct RoomPlacementView {
    pub hue_channels: Vec<PlacementRecord>,
    /// Places of lights that had left their area, `roomMap.hueLightsAside`.
    pub lights_aside: Vec<PlacementRecord>,
    pub zones: Vec<ZoneFrame>,
    pub tv_anchor: Option<TvAnchorPlacement>,
    pub dimensions: Option<RoomDimensions>,
}

/// One `HueChannelPlacement`, reduced to what the projection reads.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlacementRecord {
    #[serde(default)]
    pub entertainment_area_id: Option<String>,
    /// Our own ordinal, which only orders two records of one light: see `to_channel_placements`.
    #[serde(default)]
    pub channel_index: Option<u32>,
    #[serde(default)]
    pub channel_id: Option<u8>,
    #[serde(default)]
    pub light_key: Option<String>,
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub z: Option<f64>,
    #[serde(default)]
    pub z_origin: Option<String>,
    #[serde(default)]
    pub zone_id: Option<String>,
    #[serde(default)]
    pub zone_relative_position: Option<ZoneRelativePosition>,
    // Read for whether the user gave them. Any value, so an odd one costs the light no place.
    #[serde(default)]
    pub label: Option<Value>,
    #[serde(default)]
    pub locked: Option<Value>,
    #[serde(default)]
    pub fixture: Option<Value>,
    #[serde(default)]
    pub facing: Option<Value>,
    #[serde(default)]
    pub look_at: Option<Value>,
}

impl PlacementRecord {
    fn look(&self) -> Option<HueLookAt> {
        self.look_at.as_ref().and_then(HueLookAt::read)
    }

    /// `given` in `asTheBridgeHasIt` (`hueLightNumbers.ts`).
    fn standing(&self) -> PlaceStanding {
        let text = |value: &Option<Value>| {
            value
                .as_ref()
                .and_then(Value::as_str)
                .is_some_and(|text| !text.is_empty())
        };
        let given = text(&self.label)
            || text(&self.fixture)
            || self.locked == Some(Value::Bool(true))
            || self.facing.is_some()
            || self.look().is_some()
            || non_empty(self.zone_id.as_deref()).is_some()
            || self.z_origin.as_deref() == Some("user");
        if given {
            PlaceStanding::Given
        } else {
            PlaceStanding::Plain
        }
    }
}

/// A `HueZone`'s frame: where its relative positions land in the area.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ZoneFrame {
    pub id: String,
    pub center_x: f64,
    pub center_y: f64,
    pub center_z: f64,
    pub scale_x: f64,
    pub scale_y: f64,
    pub scale_z: f64,
}

/// `clampUnit` in `hueChannelPosition.ts`: a non-finite value is 0.
fn clamp_unit(value: f64) -> f64 {
    if !value.is_finite() {
        return 0.0;
    }
    value.clamp(-1.0, 1.0)
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.filter(|v| !v.is_empty())
}

fn bound_zone<'a>(channel: &PlacementRecord, zones: &'a [ZoneFrame]) -> Option<&'a ZoneFrame> {
    let zone_id = non_empty(channel.zone_id.as_deref())?;
    zones.iter().find(|zone| zone.id == zone_id)
}

/// `resolveHueChannelWorld`: only the zone-relative path is clamped; an
/// absolute position passes through as stored, for [`outside_room`] to judge
/// (the room map draws such a light in the middle, the stream leaves it out).
fn resolve_world(channel: &PlacementRecord, zones: &[ZoneFrame]) -> (f64, f64) {
    match (bound_zone(channel, zones), &channel.zone_relative_position) {
        (Some(zone), Some(rel)) => (
            clamp_unit(zone.center_x + zone.scale_x * rel.x),
            clamp_unit(zone.center_y + zone.scale_y * rel.y),
        ),
        _ => (channel.x, channel.y),
    }
}

/// `isOutsideRoom` in `hueChannelPosition.ts`: a position no editor can write is
/// no position. Room resizes up to 1.5.5-rc.6 left such ones behind.
fn outside_room((x, y): (f64, f64)) -> bool {
    x.abs() > 1.0 + 1e-6 || y.abs() > 1.0 + 1e-6
}

fn resolve_world_z(channel: &PlacementRecord, zones: &[ZoneFrame]) -> Option<f64> {
    match (bound_zone(channel, zones), &channel.zone_relative_position) {
        (Some(zone), Some(rel)) => Some(clamp_unit(zone.center_z + zone.scale_z * rel.z)),
        _ => channel.z,
    }
}

/// The area's placements in world space, keyed by the
/// bridge's channel id. A channel scoped to no area belongs to every area; one
/// with no `channelId` is dropped rather than addressed by our ordinal, and one
/// outside the room rather than clamped to a wall, so both keep the bridge's own
/// position; a height rides only when its origin is known. `None` when nothing is
/// left. A place set aside rides too, for a light added back that no window has
/// read yet; one with no key could be any light's, and one whose key is empty is
/// known to be none's (`NO_LIGHTS_KEY` in `hueLightKey.ts`).
pub fn to_channel_placements(
    room: Option<&RoomPlacementView>,
    area_id: &str,
) -> Option<Vec<HueChannelPlacementOverride>> {
    let room = room?;
    let area_of = |light: &PlacementRecord| {
        non_empty(light.entertainment_area_id.as_deref()).map(str::to_string)
    };
    let aside = room
        .lights_aside
        .iter()
        .filter(|light| non_empty(light.light_key.as_deref()).is_some())
        .map(|light| (light, PlaceStanding::Waiting));
    let mut in_room: Vec<_> = room
        .hue_channels
        .iter()
        .filter(|light| light.light_key.as_deref() != Some(""))
        .map(|light| (light, light.standing()))
        .collect();
    // As `inOrder` in `hueLightNumbers.ts`: the area's own copy of a light first, and of two with one
    // channel id the lower number, where an older build showed the light.
    in_room.sort_by_key(|(light, _)| (area_of(light).is_none(), light.channel_index));
    let placements: Vec<HueChannelPlacementOverride> = aside
        .chain(in_room)
        .filter(|(light, _)| area_of(light).is_none_or(|area| area == area_id))
        .filter_map(|(channel, standing)| {
            let channel_id = channel.channel_id?;
            let world @ (x, y) = resolve_world(channel, &room.zones);
            if outside_room(world) {
                return None;
            }
            let position_z = non_empty(channel.z_origin.as_deref())
                .and_then(|_| resolve_world_z(channel, &room.zones))
                .map(|z| z as f32);
            Some(HueChannelPlacementOverride {
                channel_id,
                position_x: x as f32,
                position_y: y as f32,
                position_z,
                light_key: non_empty(channel.light_key.as_deref()).map(str::to_string),
                fixture: channel
                    .fixture
                    .as_ref()
                    .and_then(|fixture| HueFixture::deserialize(fixture).ok()),
                look_at: channel.look(),
                standing,
            })
        })
        .collect();
    (!placements.is_empty()).then_some(placements)
}

/// Where the user has the light of an entertainment service: a point for each of
/// its segments, in their order, from the first of `area_ids` that places it. A
/// height nobody measured is `None`.
pub(crate) fn placed_points(
    room: &RoomPlacementView,
    service_id: &str,
    area_ids: &[&str],
) -> Vec<(f64, f64, Option<f64>)> {
    let segment_of = |record: &PlacementRecord| {
        let lamps = record.light_key.as_deref()?.split('+');
        let ours = lamps
            .filter_map(|lamp| lamp.rsplit_once(':'))
            .find(|(service, _)| *service == service_id)?;
        ours.1.parse::<u32>().ok()
    };
    let in_area = |area_id: &str| {
        let mut places: Vec<_> = room
            .hue_channels
            .iter()
            .filter(|record| record.entertainment_area_id.as_deref() == Some(area_id))
            .filter_map(|record| {
                let segment = segment_of(record)?;
                let world @ (x, y) = resolve_world(record, &room.zones);
                let z = non_empty(record.z_origin.as_deref())
                    .and_then(|_| resolve_world_z(record, &room.zones));
                (!outside_room(world)).then_some((segment, (x, y, z)))
            })
            .collect();
        places.sort_by_key(|(segment, _)| *segment);
        places
    };
    let found = area_ids.iter().map(|id| in_area(id));
    let first = found.into_iter().find(|places| !places.is_empty());
    let points = first.unwrap_or_default();
    points.into_iter().map(|(_, point)| point).collect()
}

/// The ambilight worker's room input: present only while a TV anchor exists, which is the gate
/// that keeps a screen we made up off the wire.
pub fn to_room_geometry(
    room: Option<&RoomPlacementView>,
    last_area_id: Option<&str>,
) -> Option<RoomGeometry> {
    let view = room?;
    let anchor = view.tv_anchor.as_ref()?;
    let dimensions = view.dimensions.clone()?;
    let hue_placements = non_empty(last_area_id.map(str::trim))
        .and_then(|area| to_channel_placements(Some(view), area))
        .unwrap_or_default();
    Some(RoomGeometry {
        dimensions,
        tv: TvAnchorPlacement {
            x: anchor.x,
            y: anchor.y,
            width: anchor.width,
            height: anchor.height,
            rotation: anchor.rotation,
            locked: None,
            mount_height_meters: anchor.mount_height_meters,
        },
        hue_placements,
    })
}

/// A key is on record: in the state file, or moved to the keychain.
pub fn has_pairing(app_key: Option<&str>, credential_backend: Option<&str>) -> bool {
    app_key.is_some_and(|key| !key.trim().is_empty())
        || credential_backend == Some(KEYCHAIN_BACKEND)
}

/// `toHueStartConfig` as a start request, or `None` unless a bridge, an area
/// and a pairing are all on record. Paired is the app key on disk *or* the
/// keychain backend: an empty key is the "resolve from the keychain" signal the
/// start path acts on, so it cannot also mean "never paired".
pub fn hue_start_request(
    state: &PersistedShellState,
    trigger: HueRuntimeTriggerSource,
) -> Option<StartHueStreamRequest> {
    let view = state.hue_start_view();
    let bridge_ip = non_empty(view.bridge_ip.as_deref().map(str::trim))?.to_string();
    let area_id = non_empty(view.area_id.as_deref().map(str::trim))?.to_string();
    let username = view.app_key.as_deref().map(str::trim).unwrap_or_default();
    let client_key = view
        .client_key
        .as_deref()
        .map(str::trim)
        .unwrap_or_default();
    if !has_pairing(view.app_key.as_deref(), view.credential_backend.as_deref()) {
        return None;
    }
    let room = state.room_placement_view();
    Some(StartHueStreamRequest {
        channel_placements: to_channel_placements(room.as_ref(), &area_id),
        bridge_ip,
        username: username.to_string(),
        client_key: client_key.to_string(),
        area_id,
        trigger_source: Some(trigger),
    })
}

/// What the worker places Hue channels by, from the persisted room map and area:
/// the room geometry, in a room with no TV round a screen taken to stand at its
/// front wall. `None` without a room map or an area. `stream_area` is
/// the live stream's: with no area saved any more it runs on, and its lights
/// stand where the room has them, not where they did as it started.
pub fn room_sampling_from_state(
    state: &PersistedShellState,
    stream_area: Option<&str>,
) -> Option<RoomSampling> {
    let saved = state.hue_start_view().area_id;
    let area = non_empty(saved.as_deref().map(str::trim)).or(stream_area);
    let view = state.room_placement_view()?;
    if let Some(geometry) = to_room_geometry(Some(&view), area) {
        return Some(RoomSampling::WithScreen(geometry));
    }
    Some(room_sampling_for(Some(&view), area?))
}

/// The same for one area, whichever is chosen; round a made-up screen without a room map as the worker does.
pub(crate) fn room_sampling_for(room: Option<&RoomPlacementView>, area_id: &str) -> RoomSampling {
    if let Some(geometry) = to_room_geometry(room, Some(area_id)) {
        return RoomSampling::WithScreen(geometry);
    }
    let placements = to_channel_placements(room, area_id).unwrap_or_default();
    RoomSampling::without_tv(room.and_then(|room| room.dimensions.clone()), placements)
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;
    use serde_json::Value;

    use super::*;
    use crate::commands::shell_state::PersistedShellState;

    const PLACEMENT_CASES: &str = include_str!("fixtures/channel_placements.json");

    #[derive(Deserialize)]
    struct Fixture {
        placements: Vec<PlacementCase>,
        #[serde(rename = "roomGeometry")]
        room_geometry: Vec<GeometryCase>,
    }

    #[derive(Deserialize)]
    struct PlacementCase {
        name: String,
        #[serde(rename = "roomMap")]
        room_map: Option<Value>,
        #[serde(rename = "areaId")]
        area_id: String,
        expected: Option<Vec<Value>>,
    }

    #[derive(Deserialize)]
    struct GeometryCase {
        name: String,
        state: Value,
        expected: Option<Value>,
    }

    fn view_of(room_map: &Value) -> Option<RoomPlacementView> {
        let raw = serde_json::json!({ "shell-state": { "roomMap": room_map } }).to_string();
        PersistedShellState::from_file_json(&raw)?.room_placement_view()
    }

    fn close(actual: f64, expected: &Value, what: &str) {
        let expected = expected
            .as_f64()
            .unwrap_or_else(|| panic!("{what}: not a number"));
        assert!(
            (actual - expected).abs() < 1e-6,
            "{what}: expected {expected}, got {actual}"
        );
    }

    fn assert_placements(name: &str, actual: &[HueChannelPlacementOverride], expected: &[Value]) {
        assert_eq!(actual.len(), expected.len(), "{name}: placement count");
        for (index, (got, want)) in actual.iter().zip(expected).enumerate() {
            let what = format!("{name}[{index}]");
            assert_eq!(
                Some(u64::from(got.channel_id)),
                want["channelId"].as_u64(),
                "{what}.channelId"
            );
            close(
                f64::from(got.position_x),
                &want["positionX"],
                &format!("{what}.positionX"),
            );
            close(
                f64::from(got.position_y),
                &want["positionY"],
                &format!("{what}.positionY"),
            );
            match (got.position_z, want.get("positionZ")) {
                (None, None) => {}
                (Some(z), Some(want_z)) => {
                    close(f64::from(z), want_z, &format!("{what}.positionZ"))
                }
                (got_z, want_z) => panic!("{what}.positionZ: got {got_z:?}, expected {want_z:?}"),
            }
            assert_eq!(
                got.fixture.map(|fixture| serde_json::json!(fixture)),
                want.get("fixture").cloned(),
                "{what}.fixture"
            );
            match (got.look_at, want.get("lookAt")) {
                (None, None) => {}
                (Some(look), Some(want)) => {
                    assert_json_close(&serde_json::json!(look), want, &format!("{what}.lookAt"))
                }
                (got, want) => panic!("{what}.lookAt: got {got:?}, expected {want:?}"),
            }
        }
    }

    /// Same keys, numbers equal as numbers: `1` from the fixture and `1.0`
    /// from an `f64` are different `Value`s but the same value.
    fn assert_json_close(got: &Value, want: &Value, name: &str) {
        match (got, want) {
            (Value::Object(got), Value::Object(want)) => {
                let mut got_keys: Vec<_> = got.keys().collect();
                let mut want_keys: Vec<_> = want.keys().collect();
                got_keys.sort();
                want_keys.sort();
                assert_eq!(got_keys, want_keys, "{name}: keys");
                for (key, value) in want {
                    assert_json_close(&got[key], value, &format!("{name}.{key}"));
                }
            }
            (Value::Number(_), Value::Number(_)) => close(got.as_f64().unwrap(), want, name),
            _ => assert_eq!(got, want, "{name}"),
        }
    }

    fn fixture() -> Fixture {
        serde_json::from_str(PLACEMENT_CASES).expect("the fixture parses")
    }

    #[test]
    fn channel_placements_match_the_fixture() {
        let fixture = fixture();
        assert!(fixture.placements.len() >= 8, "the fixture lost its cases");
        for case in fixture.placements {
            let view = case.room_map.as_ref().and_then(view_of);
            let actual = to_channel_placements(view.as_ref(), &case.area_id);
            match (&actual, &case.expected) {
                (None, None) => {}
                (Some(actual), Some(expected)) => assert_placements(&case.name, actual, expected),
                _ => panic!(
                    "{}: got {actual:?}, expected {:?}",
                    case.name, case.expected
                ),
            }
        }
    }

    #[test]
    fn room_geometry_matches_the_fixture() {
        for case in fixture().room_geometry {
            let raw = serde_json::json!({ "shell-state": case.state }).to_string();
            let state = PersistedShellState::from_file_json(&raw).expect("state parses");
            let area = state.hue_start_view().area_id;
            let actual = to_room_geometry(state.room_placement_view().as_ref(), area.as_deref());
            match (&actual, &case.expected) {
                (None, None) => {}
                (Some(actual), Some(expected)) => {
                    let got = serde_json::to_value(actual).unwrap();
                    assert_json_close(&got["dimensions"], &expected["dimensions"], &case.name);
                    assert_json_close(&got["tv"], &expected["tv"], &case.name);
                    let want: Vec<Value> = expected["huePlacements"]
                        .as_array()
                        .cloned()
                        .unwrap_or_default();
                    assert_placements(&case.name, &actual.hue_placements, &want);
                }
                _ => panic!(
                    "{}: got {actual:?}, expected {:?}",
                    case.name, case.expected
                ),
            }
        }
    }

    #[test]
    fn a_room_without_a_tv_still_carries_its_placements() {
        let state = |room: Value, area: &str| {
            start_state(serde_json::json!({ "lastHueAreaId": area, "roomMap": room }))
        };
        let mut room = serde_json::json!({
            "dimensions": { "widthMeters": 4, "depthMeters": 5, "heightMeters": 2.5 },
            "hueChannels": [{
                "channelIndex": 0, "channelId": 4, "entertainmentAreaId": "area-1",
                "x": 0.5, "y": 1, "z": 0.3, "zOrigin": "user"
            }],
            "zones": []
        });

        let bare = room_sampling_from_state(&state(room.clone(), "area-1"), None).expect("placed");
        assert!(bare.geometry().is_none(), "no TV is placed");
        assert_eq!(bare.sampled_by().dimensions.width_meters, 4.0);
        assert_eq!(bare.hue_placements().len(), 1);
        assert_eq!(bare.hue_placements()[0].channel_id, 4);
        assert_eq!(bare.hue_placements()[0].position_x, 0.5);
        let unplaced = room_sampling_from_state(&state(room.clone(), "area-2"), None)
            .expect("the room's size still counts");
        assert!(unplaced.hue_placements().is_empty());
        assert_eq!(
            unplaced.sampled_by().dimensions,
            bare.sampled_by().dimensions
        );
        // No area saved any more: the running stream's, and never over a saved one.
        let on_the_stream =
            |area: &str| room_sampling_from_state(&state(room.clone(), area), Some("area-1"));
        assert_eq!(on_the_stream(""), Some(bare.clone()));
        assert_eq!(on_the_stream("area-2"), Some(unplaced));
        assert_eq!(
            room_sampling_from_state(&state(room.clone(), ""), None),
            None,
            "no area, so no Hue light to place"
        );

        room["tvAnchor"] = serde_json::json!({ "x": 1, "y": 0, "width": 1.2, "height": 0.1 });
        let seen = room_sampling_from_state(&state(room, "area-1"), None).expect("room-aware");
        assert!(seen.geometry().is_some());
        assert_eq!(seen.hue_placements(), bare.hue_placements());
    }

    #[test]
    fn a_place_set_aside_waits_for_its_light_under_its_key_alone() {
        let light = |key: Option<&str>, id: u8, x: f64| serde_json::json!({ "channelIndex": id, "channelId": id, "lightKey": key, "entertainmentAreaId": "area-1", "x": x, "y": 0, "z": 0 });
        let view = view_of(&serde_json::json!({
            "hueChannels": [light(Some("right:0"), 0, 0.8), light(None, 1, 0.1)],
            "hueLightsAside": [light(Some("left:0"), 0, -0.8), light(None, 1, 0.5)],
            "zones": []
        }));
        let placements = to_channel_placements(view.as_ref(), "area-1").unwrap();
        let named: Vec<_> = placements
            .iter()
            .map(|p| (p.light_key.as_deref(), p.channel_id, p.position_x))
            .collect();
        assert_eq!(
            named,
            [
                (Some("left:0"), 0, -0.8),
                (Some("right:0"), 0, 0.8),
                (None, 1, 0.1)
            ]
        );
        assert!(to_channel_placements(view.as_ref(), "area-2").is_none());
    }

    fn start_state(json: Value) -> PersistedShellState {
        PersistedShellState::from_file_json(&serde_json::json!({ "shell-state": json }).to_string())
            .expect("state parses")
    }

    #[test]
    fn a_start_request_needs_a_bridge_an_area_and_a_pairing() {
        let trigger = HueRuntimeTriggerSource::ModeControl;
        let full = serde_json::json!({
            "lastHueBridge": { "ip": " 192.168.1.50 ", "id": "abc" },
            "lastHueAreaId": "area-1",
            "credentialStorageBackend": "keychain"
        });
        let request = hue_start_request(&start_state(full.clone()), trigger.clone())
            .expect("keychain-paired config builds");
        assert_eq!(request.bridge_ip, "192.168.1.50");
        assert_eq!(request.area_id, "area-1");
        assert_eq!(
            request.username, "",
            "an empty key tells the start to read the keychain"
        );
        assert_eq!(request.channel_placements, None);

        let mut legacy = full.clone();
        legacy["credentialStorageBackend"] = Value::String("plaintext-legacy".into());
        assert!(hue_start_request(&start_state(legacy.clone()), trigger.clone()).is_none());
        legacy["hueAppKey"] = Value::String("app-key".into());
        legacy["hueClientKey"] = Value::String("client".into());
        let request = hue_start_request(&start_state(legacy), trigger.clone()).unwrap();
        assert_eq!(
            (request.username.as_str(), request.client_key.as_str()),
            ("app-key", "client")
        );

        for missing in ["lastHueBridge", "lastHueAreaId"] {
            let mut partial = full.clone();
            partial.as_object_mut().unwrap().remove(missing);
            assert!(
                hue_start_request(&start_state(partial), trigger.clone()).is_none(),
                "{missing}"
            );
        }
    }

    #[test]
    fn a_start_request_carries_the_areas_placements() {
        let state = start_state(serde_json::json!({
            "lastHueBridge": { "ip": "192.168.1.50" },
            "lastHueAreaId": "area-1",
            "hueAppKey": "k",
            "roomMap": {
                "hueChannels": [
                    { "channelIndex": 0, "channelId": 4, "entertainmentAreaId": "area-1", "x": 0.5, "y": -0.25, "z": 0 },
                    { "channelIndex": 0, "channelId": 9, "entertainmentAreaId": "area-2", "x": 0.1, "y": 0.1, "z": 0 }
                ],
                "zones": []
            }
        }));
        let placements = hue_start_request(&state, HueRuntimeTriggerSource::System)
            .unwrap()
            .channel_placements
            .unwrap();
        assert_eq!(placements.len(), 1);
        assert_eq!(placements[0].channel_id, 4);
    }
}
