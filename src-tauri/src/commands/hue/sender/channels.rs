//! Resolving entertainment-area channels and per-light metadata from the
//! bridge: the CLIP v2 GETs that describe what a stream will drive, before
//! any frame goes out. Carved out of `sender.rs`.

use std::collections::HashMap;

use log::warn;
use serde_json::Value;

use super::super::super::hue_onboarding::AreaListError;
use super::super::frame::{channel_position_to_screen_region, HueAreaChannel};
use super::super::light_restore::{parse_light_state, HueLightSnapshot};
use super::super::state_store::{HueChannelPlacementOverride, PlaceStanding};
use super::super::transport::{async_client_for_key, clip_url, read_body, send_clip};
use crate::models::room_map::{HueFixture, HueLookAt};

// ---------------------------------------------------------------------------
// Channel resolution from the bridge
// ---------------------------------------------------------------------------

/// `AreaListError` rather than a bare `String`: `get_hue_area_channels` has to
/// collapse a 403 onto `AUTH_INVALID_RE_PAIR_REQUIRED` without matching on the
/// fault's `Display` text — the same rule the area-list path already follows.
pub(crate) async fn fetch_area_channels(
    bridge_ip: &str,
    username: &str,
    area_id: &str,
) -> Result<Vec<HueAreaChannel>, AreaListError> {
    let client = async_client_for_key(username).map_err(AreaListError::Other)?;
    let endpoint = clip_url(bridge_ip, "entertainment_configuration", area_id)
        .map_err(AreaListError::Other)?;
    let response = send_clip(client.get(endpoint), username).await?;
    let payload = read_body(response).await.map_err(AreaListError::Other)?;

    let parsed: Value =
        serde_json::from_str(&payload).map_err(|error| AreaListError::Other(error.to_string()))?;
    let raw_channels = parsed
        .get("data")
        .and_then(|value| value.as_array())
        .and_then(|items| items.first())
        .and_then(|item| item.get("channels"))
        .and_then(|value| value.as_array())
        .ok_or_else(|| {
            AreaListError::Other("Missing channels in entertainment area payload".to_string())
        })?;

    // Build one `HueAreaChannel` per entertainment channel, preserving position.
    let mut result: Vec<HueAreaChannel> = Vec::new();

    for (idx, raw_ch) in raw_channels.iter().enumerate() {
        // Extract the channel_id from the bridge payload.
        let channel_id = raw_ch
            .get("channel_id")
            .and_then(|v| v.as_u64())
            .unwrap_or(idx as u64) as u8;

        let (pos_x, pos_y, pos_z) = parse_channel_position(raw_ch);

        let screen_region = channel_position_to_screen_region(pos_x, pos_y);

        let mut light_ids: Vec<String> = Vec::new();

        let Some(members) = raw_ch.get("members").and_then(|value| value.as_array()) else {
            result.push(HueAreaChannel {
                channel_id,
                light_key: None,
                bridge_position: None,
                light_ids,
                screen_region,
                position_x: pos_x,
                position_y: pos_y,
                position_z: pos_z,
                fixture: None,
            });
            continue;
        };

        for member in members {
            let Some(service) = member.get("service") else {
                continue;
            };
            let Some(rtype) = service.get("rtype").and_then(|value| value.as_str()) else {
                continue;
            };
            let Some(rid) = service.get("rid").and_then(|value| value.as_str()) else {
                continue;
            };
            match resolve_to_light_ids(&client, bridge_ip, username, rtype, rid).await {
                Ok(resolved) => {
                    for light_id in resolved {
                        push_unique(&mut light_ids, &light_id);
                    }
                }
                // Without a light id: no gamut clip, no restore on stop, no
                // HTTP-fallback writes.
                Err(reason) => warn!(
                    "Hue channel {channel_id}: member {rtype}/{rid} resolved to no light: {reason}"
                ),
            }
        }

        result.push(HueAreaChannel {
            channel_id,
            light_key: light_key(members),
            bridge_position: None,
            light_ids,
            screen_region,
            position_x: pos_x,
            position_y: pos_y,
            position_z: pos_z,
            fixture: None,
        });
    }

    drop_shared_keys(&mut result);
    Ok(result)
}

/// The channel's light by what the bridge does not renumber: each member's
/// service and its segment of it, in an order of their own. `None` with a
/// member it cannot name, whose channel could be any other.
pub(crate) fn light_key(members: &[Value]) -> Option<String> {
    let mut parts = members
        .iter()
        .map(|member| {
            let rid = member.get("service")?.get("rid")?.as_str()?;
            let segment = member.get("index").and_then(Value::as_u64).unwrap_or(0);
            Some(format!("{rid}:{segment}"))
        })
        .collect::<Option<Vec<_>>>()?;
    parts.sort();
    (!parts.is_empty()).then(|| parts.join("+"))
}

/// A key two channels share names neither.
fn drop_shared_keys(channels: &mut [HueAreaChannel]) {
    let mut seen: HashMap<String, usize> = HashMap::new();
    for key in channels
        .iter()
        .filter_map(|channel| channel.light_key.clone())
    {
        *seen.entry(key).or_default() += 1;
    }
    for channel in channels {
        if channel.light_key.as_ref().is_some_and(|key| seen[key] > 1) {
            channel.light_key = None;
        }
    }
}

fn push_unique(target: &mut Vec<String>, id: &str) {
    if !target.iter().any(|existing| existing == id) {
        target.push(id.to_string());
    }
}

async fn fetch_resource(
    client: &reqwest::Client,
    bridge_ip: &str,
    username: &str,
    rtype: &str,
    rid: &str,
) -> Result<Value, String> {
    let endpoint = clip_url(bridge_ip, rtype, rid)?;
    let response = send_clip(client.get(endpoint), username)
        .await
        .map_err(|failure| failure.to_string())?;
    let payload = read_body(response).await?;
    serde_json::from_str::<Value>(&payload).map_err(|error| error.to_string())
}

/// The lights behind one channel member; never an empty `Ok`.
pub(super) async fn resolve_to_light_ids(
    client: &reqwest::Client,
    bridge_ip: &str,
    username: &str,
    seed_rtype: &str,
    seed_rid: &str,
) -> Result<Vec<String>, String> {
    if seed_rtype == "light" {
        return Ok(vec![seed_rid.to_string()]);
    }
    let mut current_rtype = seed_rtype.to_string();
    let mut current_rid = seed_rid.to_string();
    for _ in 0..4 {
        let resource = fetch_resource(client, bridge_ip, username, &current_rtype, &current_rid)
            .await
            .map_err(|reason| format!("{current_rtype}/{current_rid}: {reason}"))?;
        let Some(item) = resource
            .get("data")
            .and_then(|value| value.as_array())
            .and_then(|items| items.first())
        else {
            return Err(format!("{current_rtype}/{current_rid}: no data returned"));
        };
        let svc_array = item
            .get("light_services")
            .or_else(|| item.get("services"))
            .and_then(|value| value.as_array());
        if let Some(light_services) = svc_array {
            let mut resolved = Vec::new();
            for light in light_services {
                let rid = light.get("rid").and_then(|value| value.as_str());
                let rtype = light.get("rtype").and_then(|value| value.as_str());
                if matches!(rtype, Some("light")) {
                    if let Some(light_id) = rid {
                        push_unique(&mut resolved, light_id);
                    }
                }
            }
            if !resolved.is_empty() {
                return Ok(resolved);
            }
        }
        let owner = item.get("owner");
        let owner_field = |key: &str| owner.and_then(|o| o.get(key)).and_then(|v| v.as_str());
        let (Some(next_rtype), Some(next_rid)) = (owner_field("rtype"), owner_field("rid")) else {
            return Err(format!(
                "{current_rtype}/{current_rid}: neither a light service nor an owner"
            ));
        };
        if next_rtype == "light" {
            return Ok(vec![next_rid.to_string()]);
        }
        current_rtype = next_rtype.to_string();
        current_rid = next_rid.to_string();
    }
    Err(format!(
        "no light within four links; stopped at {current_rtype}/{current_rid}"
    ))
}

/// A bridge channel's `position` as `(x, y, z)`. A missing `x`/`y` reads as
/// 0.0, but a missing `z` stays `None`: the height is carried to the room map,
/// and a made-up 0 would be seeded there as if the bridge had measured it.
pub(crate) fn parse_channel_position(raw_channel: &serde_json::Value) -> (f32, f32, Option<f32>) {
    let pos = raw_channel.get("position");
    let axis = |key: &str| pos.and_then(|p| p.get(key)).and_then(|v| v.as_f64());
    let x = axis("x").unwrap_or(0.0) as f32;
    let y = axis("y").unwrap_or(0.0) as f32;
    let z = axis("z").map(|z| (z as f32).clamp(-1.0, 1.0));
    (x, y, z)
}

/// Overlay the user's own placements onto a channel list fetched from the bridge,
/// or onto a stream's, which has some already: a drag moves them again.
///
/// A place with no match is skipped and the start still succeeds — it means the
/// light is gone, not that we failed.
pub(crate) fn apply_channel_placements(
    channels: &mut [HueAreaChannel],
    placements: &[HueChannelPlacementOverride],
) {
    let places = placed_by(channels, placements);
    for (channel, place) in channels.iter_mut().zip(places) {
        let Some(placement) = place else {
            continue;
        };
        channel
            .bridge_position
            .get_or_insert((channel.position_x, channel.position_y));
        channel.position_x = placement.position_x.clamp(-1.0, 1.0);
        channel.position_y = placement.position_y.clamp(-1.0, 1.0);
        if let Some(z) = placement.position_z {
            channel.position_z = Some(z.clamp(-1.0, 1.0));
        }
        channel.fixture = placement.fixture.or(channel.fixture);
        // Always re-derived, never carried on the wire — that is what keeps the
        // region a label rather than a second writable source.
        channel.screen_region =
            channel_position_to_screen_region(channel.position_x, channel.position_y);
    }
}

/// Where the user has each channel look, by the place that is the channel's.
pub(crate) fn looks_of(
    channels: &[HueAreaChannel],
    placements: &[HueChannelPlacementOverride],
) -> Vec<Option<HueLookAt>> {
    let places = placed_by(channels, placements).into_iter();
    places.map(|place| place?.look_at).collect()
}

/// Which of `placements` is each channel's own.
pub(crate) fn place_indices(
    channels: &[HueAreaChannel],
    placements: &[HueChannelPlacementOverride],
) -> Vec<Option<usize>> {
    let at = |place: &HueChannelPlacementOverride| {
        placements.iter().position(|one| std::ptr::eq(one, place))
    };
    let places = placed_by(channels, placements).into_iter();
    places.map(|place| at(place?)).collect()
}

/// Each channel's own place, by the rule `renumber` in `hueLightNumbers.ts`
/// gives the room its lights by; `fixtures/light_places.json` holds both to it.
///
/// The bridge numbers its channels anew the moment a light leaves the area, and
/// a room no window has read since still has the old numbers. So every light by
/// its key first, in the room and then set aside, then a channel that lost a
/// lamp or took one in by the lamps it kept, and only then what has no key by
/// `channel_id`, the first of two with one id. Never on position in the list.
fn placed_by<'p>(
    channels: &[HueAreaChannel],
    places: &'p [HueChannelPlacementOverride],
) -> Vec<Option<&'p HueChannelPlacementOverride>> {
    let mut found = vec![None; channels.len()];
    let mut free: Vec<&HueChannelPlacementOverride> = places
        .iter()
        .filter(|place| place.standing != PlaceStanding::Waiting)
        .collect();

    for (channel, place) in channels.iter().zip(&mut found) {
        if let Some(key) = &channel.light_key {
            *place = take(&mut free, |own| own.light_key.as_ref() == Some(key));
        }
    }
    for (channel, place) in unplaced(channels, &mut found) {
        let Some(waiting) = places.iter().find(|place| {
            place.standing == PlaceStanding::Waiting
                && channel.light_key.is_some()
                && place.light_key == channel.light_key
        }) else {
            continue;
        };
        // An older build seeds a light it finds again and knows nothing of the
        // place that waits; one placed there since is the newer word.
        let seeded = take(&mut free, |own| {
            own.light_key.is_none() && own.channel_id == channel.channel_id
        });
        *place = seeded
            .filter(|own| !as_the_bridge_has_it(own, channel))
            .or(Some(waiting));
    }
    for (channel, place) in unplaced(channels, &mut found) {
        if let Some(key) = &channel.light_key {
            let sharing = |own: &HueChannelPlacementOverride| {
                let lamps = own.light_key.as_deref().into_iter();
                lamps
                    .flat_map(|own| own.split('+'))
                    .any(|lamp| key.split('+').any(|other| other == lamp))
            };
            // Several, and it is nobody's.
            if free.iter().filter(|own| sharing(own)).count() == 1 {
                *place = take(&mut free, sharing);
            }
        }
    }
    let listed = |key: &String| channels.iter().any(|ch| ch.light_key.as_ref() == Some(key));
    for (channel, place) in unplaced(channels, &mut found) {
        *place = take(&mut free, |own| {
            let open = |key| channel.light_key.is_none() && !listed(key);
            own.channel_id == channel.channel_id && own.light_key.as_ref().is_none_or(open)
        });
    }
    found
}

fn unplaced<'c, 'f, 'p>(
    channels: &'c [HueAreaChannel],
    found: &'f mut [Option<&'p HueChannelPlacementOverride>],
) -> impl Iterator<
    Item = (
        &'c HueAreaChannel,
        &'f mut Option<&'p HueChannelPlacementOverride>,
    ),
> {
    channels
        .iter()
        .zip(found)
        .filter(|(_, place)| place.is_none())
}

fn take<'p>(
    free: &mut Vec<&'p HueChannelPlacementOverride>,
    fits: impl Fn(&HueChannelPlacementOverride) -> bool,
) -> Option<&'p HueChannelPlacementOverride> {
    let at = free.iter().position(|place| fits(place))?;
    Some(free.remove(at))
}

/// Nobody has touched it since it was seeded from the bridge.
fn as_the_bridge_has_it(place: &HueChannelPlacementOverride, channel: &HueAreaChannel) -> bool {
    let (x, y) = channel
        .bridge_position
        .unwrap_or((channel.position_x, channel.position_y));
    place.standing == PlaceStanding::Plain
        && (place.position_x - x).abs() < 1e-6
        && (place.position_y - y).abs() < 1e-6
}

// ---------------------------------------------------------------------------
// Per-light gamut metadata
// ---------------------------------------------------------------------------
//
// CLIP v2 `/resource/light/{id}` exposes a `color.gamut_type` field
// (`"A"`, `"B"`, `"C"`, or `"other"`) that we need before applying the
// per-bulb gamut triangle clip.
//
// The fetch helper is `async` (uses the same `reqwest::Client` pool as
// `fetch_area_channels`) and must run **outside** the streaming hot
// path: callers should populate the cache once at runtime activation
// and then read it under the runtime lock during frame build. The cache
// itself is a plain `HashMap<lightId, HueLightMetadata>` so it can be
// embedded inside `HueActiveStreamContext` without extra synchronisation
// (the lock that protects the active stream context already covers it).

/// Hue per-bulb gamut type as advertised by the bridge under
/// `color.gamut_type` in the `/resource/light/{id}` payload. The four
/// canonical Hue gamuts are A (early bulbs), B (Hue v1 bulbs from
/// 2012-2016), C (modern Hue Color White & Ambiance), and `Other`
/// (unknown / fallback).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HueGamutType {
    A,
    B,
    C,
    Other,
}

impl HueGamutType {
    pub fn from_clip_str(value: &str) -> Self {
        match value.trim() {
            "A" | "a" => HueGamutType::A,
            "B" | "b" => HueGamutType::B,
            "C" | "c" => HueGamutType::C,
            _ => HueGamutType::Other,
        }
    }
}

/// Per-bulb metadata fetched from `/clip/v2/resource/light/{id}`. The
/// runtime keeps a `light_id → HueLightMetadata` cache so the streaming
/// hot path never hits the bridge to look up gamut info.
#[derive(Clone, Debug)]
pub struct HueLightMetadata {
    pub light_id: String,
    /// Gamut triangle this bulb supports — read by the frame builder hot
    /// path for per-bulb CIE xy clipping.
    pub gamut_type: HueGamutType,
    /// `None` when the bridge names no archetype.
    pub fixture: Option<HueFixture>,
}

/// Every channel is what the bridge says its lamps are, whatever stood there: the first that is no bare
/// bulb, as `channelLampFamily` in `lampFamily.ts`. The user's own word is laid over the stream's
/// channels again with each room (`apply_channel_placements`), and one kept here could not be taken back.
pub(crate) fn name_fixtures(
    channels: &mut [HueAreaChannel],
    lights: &HashMap<String, HueLightMetadata>,
) {
    for channel in channels {
        let of_lamps = channel
            .light_ids
            .iter()
            .filter_map(|id| lights.get(id)?.fixture);
        channel.fixture = of_lamps.reduce(|first, next| match first {
            HueFixture::Bulb => next,
            _ => first,
        });
    }
}

/// The gamut and the kind of one CLIP v2 light item (`data[0]` of `/resource/light/{id}`).
pub(super) fn parse_light_metadata(light_id: &str, item: &Value) -> HueLightMetadata {
    let gamut_type = item
        .get("color")
        .and_then(|c| c.get("gamut_type"))
        .and_then(|g| g.as_str())
        .map(HueGamutType::from_clip_str)
        .unwrap_or(HueGamutType::Other);
    HueLightMetadata {
        light_id: light_id.to_string(),
        gamut_type,
        fixture: item
            .pointer("/metadata/archetype")
            .and_then(Value::as_str)
            .map(HueFixture::of_archetype),
    }
}

/// Fetch `/clip/v2/resource/light/{light_id}` and return its `data[0]` item,
/// reusing a caller-supplied `reqwest::Client` so an entire batch of light
/// fetches (the pre-stream metadata pass) shares one client — and its pooled connection.
///
/// Errors propagate as a string so the caller can decide whether to fall back
/// to `HueGamutType::Other` (loud) or skip the clipping step (silent).
async fn fetch_light_item_with_client(
    client: &reqwest::Client,
    bridge_ip: &str,
    username: &str,
    light_id: &str,
) -> Result<Value, String> {
    let endpoint = clip_url(bridge_ip, "light", light_id)?;
    let response = send_clip(client.get(endpoint), username)
        .await
        .map_err(|failure| failure.to_string())?;
    let body = read_body(response).await?;
    let mut value: Value = serde_json::from_str(&body).map_err(|error| error.to_string())?;
    value
        .get_mut("data")
        .and_then(|v| v.as_array_mut())
        .filter(|items| !items.is_empty())
        .map(|items| items.swap_remove(0))
        .ok_or_else(|| {
            format!("Bridge response for light `{light_id}` did not include a data array")
        })
}

/// Convenience: drain a slice of resolved channels into a flat list of
/// unique light ids. Used by the runtime to populate the metadata cache
/// in a single batch (one `fetch_light_item_with_client` call per light id).
pub fn unique_light_ids(channels: &[HueAreaChannel]) -> Vec<String> {
    let mut out = Vec::new();
    for ch in channels {
        for id in &ch.light_ids {
            push_unique(&mut out, id);
        }
    }
    out
}

/// Both things one `GET /clip/v2/resource/light/{id}` per light yields: the
/// gamut metadata the frame builder clips with, and the state a stop restores.
#[derive(Default)]
pub(crate) struct HueLightFetch {
    pub(crate) metadata: HashMap<String, HueLightMetadata>,
    pub(crate) states: Vec<HueLightSnapshot>,
}

/// Pre-fetch per-light metadata for every unique light id referenced by the
/// provided channels and return it as a ready-to-share `Arc<HashMap>`.
///
/// Metadata-only on purpose: the reconnect path uses this, and a reconnect must
/// never re-read the state a stop restores — by then the lights show our
/// stream, or the bridge's "colour restored, left on" state after one.
pub async fn fetch_light_metadata_for_channels(
    bridge_ip: &str,
    username: &str,
    channels: &[HueAreaChannel],
) -> HashMap<String, HueLightMetadata> {
    fetch_lights_for_channels(bridge_ip, username, channels)
        .await
        .metadata
}

/// Metadata and pre-stream state for every unique light in `channels`, from
/// one GET per light. The start path calls this right before the sender
/// activates the area, which makes it the snapshot point for the restore.
///
/// Failure mode is **graceful**: any single fetch error is swallowed (the
/// bridge response shape can vary across firmware versions and we never want
/// a metadata fetch to abort entertainment-area activation). The returned map
/// omits the failing light ids; the frame builder treats absent entries as
/// `HueGamutType::Other` and skips the per-bulb gamut clip — i.e. the bulb
/// keeps the v1.4 behaviour while the rest of the area benefits from the
/// per-bulb projection. A light missing from `states` is not restored.
///
/// Bridge fan-out is sequential: a typical Hue entertainment area has
/// 1-10 lights and CLIP v2 light fetches each return in <50 ms on a LAN,
/// well below the activation budget. If a future area type pushes that
/// envelope this helper can be parallelised with `futures::future::join_all`
/// without changing the public signature.
pub(crate) async fn fetch_lights_for_channels(
    bridge_ip: &str,
    username: &str,
    channels: &[HueAreaChannel],
) -> HueLightFetch {
    let mut out = HueLightFetch::default();
    // One client across every light fetch, mirroring how `fetch_area_channels`
    // threads a single client through its fan-out. If the client cannot be
    // built we cannot fetch any metadata — return the empty cache so the frame
    // builder treats every light as `HueGamutType::Other` (the graceful default).
    let client = match async_client_for_key(username) {
        Ok(client) => client,
        Err(err) => {
            warn!("light metadata HTTP client build failed: {err}; falling back to HueGamutType::Other for all lights");
            return out;
        }
    };
    for light_id in unique_light_ids(channels) {
        // Per-light graceful failure isolation: a single failed fetch logs and
        // is omitted from the cache; the others must still succeed. No `?` here.
        match fetch_light_item_with_client(&client, bridge_ip, username, &light_id).await {
            Ok(item) => {
                if let Some(state) = parse_light_state(&item) {
                    out.states.push(HueLightSnapshot {
                        light_id: light_id.clone(),
                        state,
                    });
                }
                let meta = parse_light_metadata(&light_id, &item);
                out.metadata.insert(meta.light_id.clone(), meta);
            }
            Err(err) => {
                warn!("light metadata fetch failed for `{light_id}`: {err}; falling back to HueGamutType::Other");
            }
        }
    }
    out
}
