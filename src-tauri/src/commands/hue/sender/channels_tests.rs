//! Channel placement overrides, bridge position parsing, and the per-light
//! metadata parser — the read-only helpers `channels.rs` builds a stream
//! from.

use serde_json::json;

use super::super::super::hue_onboarding::AreaListError;
use super::super::super::shell_state::PersistedShellState;
use super::super::frame::HueAreaChannel;
use super::super::hue_config::to_channel_placements;
use super::super::state_store::HueChannelPlacementOverride;
use super::super::test_bridge::{Reply, TestBridge};
use super::super::transport::async_client_for_key;
use super::channels::{
    apply_channel_placements, fetch_area_channels, fetch_lights_for_channels, parse_light_metadata,
    resolve_to_light_ids, HueGamutType,
};
use super::test_support::bridge_channel;
/// Two channels, one member each; the bridge fails the first member's read.
fn bridge_failing_the_first_member() -> TestBridge {
    let channel = |id: u8, service: &str| {
        json!({
            "channel_id": id,
            "position": { "x": 0.0, "y": 0.8, "z": 0.0 },
            "members": [{ "service": { "rid": service, "rtype": "entertainment" }, "index": 0 }]
        })
    };
    let area = json!({ "data": [{ "channels": [channel(0, "ent-1"), channel(1, "ent-2")] }] });
    TestBridge::start(
        move |_, path, _| match path.trim_start_matches("/clip/v2/resource/") {
            "entertainment_configuration/area-1" => Reply::json(200, area.clone()),
            "entertainment/ent-2" => Reply::json(
                200,
                json!({ "data": [{ "owner": { "rid": "dev-2", "rtype": "device" } }] }),
            ),
            "device/dev-2" => Reply::json(
                200,
                json!({ "data": [{ "services": [{ "rid": "light-2", "rtype": "light" }] }] }),
            ),
            "device/plug" => Reply::json(200, json!({ "data": [{ "services": [] }] })),
            _ => Reply::json(500, json!({})),
        },
    )
}

#[tokio::test]
async fn a_member_that_cannot_be_read_costs_only_its_own_channel_its_lights() {
    let bridge = bridge_failing_the_first_member();

    let channels = fetch_area_channels(&bridge.authority, "app-key", "area-1")
        .await
        .unwrap();

    let lights: Vec<_> = channels
        .iter()
        .map(|channel| (channel.channel_id, channel.light_ids.clone()))
        .collect();
    assert_eq!(lights, [(0, vec![]), (1, vec!["light-2".to_string()])]);
}

#[test]
fn placements_are_matched_by_bridge_id_not_by_list_position() {
    // Gapped: bridge ids 0, 2, 5 at list positions 0, 1, 2. Placing id 5
    // must move the third entry, not the one sitting at index 5 — which
    // does not exist — and must leave the others alone.
    let mut channels = vec![bridge_channel(0), bridge_channel(2), bridge_channel(5)];
    let placements = vec![HueChannelPlacementOverride {
        channel_id: 5,
        light_key: None,
        fixture: None,
        look_at: None,
        standing: Default::default(),
        position_x: -0.9,
        position_y: 0.0,
        position_z: None,
    }];

    apply_channel_placements(&mut channels, &placements);

    assert_eq!(channels[2].position_x, -0.9);
    assert_eq!(channels[0].position_x, 0.0);
    assert_eq!(channels[1].position_x, 0.0);
}

/// The cases `hueLightNumbers.test.ts` holds the rooms to: a light must not
/// stand elsewhere in the picture than it does in the room.
#[test]
fn every_light_stands_where_the_room_has_it() {
    let cases: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("../fixtures/light_places.json")).unwrap();
    assert!(cases.len() >= 20);
    let pair = |value: &serde_json::Value| {
        let at = |i: usize| value[i].as_f64().unwrap() as f32;
        (at(0), at(1))
    };
    for case in &cases {
        let raw = json!({ "shell-state": { "roomMap": case["roomMap"] } }).to_string();
        let room = PersistedShellState::from_file_json(&raw)
            .unwrap()
            .room_placement_view();
        let mut channels: Vec<HueAreaChannel> = case["channels"]
            .as_array()
            .unwrap()
            .iter()
            .map(|channel| HueAreaChannel {
                light_key: channel["lightKey"].as_str().map(str::to_string),
                position_x: channel["x"].as_f64().unwrap() as f32,
                position_y: channel["y"].as_f64().unwrap() as f32,
                bridge_position: channel.get("bridge").map(pair),
                ..bridge_channel(channel["channelId"].as_u64().unwrap() as u8)
            })
            .collect();
        let places = to_channel_placements(room.as_ref(), "area-1").unwrap_or_default();
        apply_channel_placements(&mut channels, &places);
        // Once more, as the worker lays the room over a stream's own list.
        for _ in 0..2 {
            let at: Vec<f64> = channels.iter().map(|ch| f64::from(ch.position_x)).collect();
            let want: Vec<f64> = case["expected"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_f64().unwrap())
                .collect();
            let near = at.iter().zip(&want).all(|(a, b)| (a - b).abs() < 1e-6);
            assert!(at.len() == want.len() && near, "{}: {at:?}", case["name"]);
            apply_channel_placements(&mut channels, &places);
        }
    }
}

/// A gradient strip, a bulb, a Signe, a tube in a zone and a lamp, before and
/// after each was moved in the room. `oneLamp.test.ts` moves them.
#[test]
fn every_segment_of_a_lamp_is_streamed_where_it_stands() {
    let cases: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("../fixtures/one_lamp.json")).unwrap();
    assert_eq!(cases.len(), 6);
    for case in &cases {
        let raw = json!({ "shell-state": { "roomMap": case["roomMap"] } }).to_string();
        let room = PersistedShellState::from_file_json(&raw)
            .unwrap()
            .room_placement_view();
        let mut channels: Vec<HueAreaChannel> = case["roomMap"]["hueChannels"]
            .as_array()
            .unwrap()
            .iter()
            .map(|channel| HueAreaChannel {
                light_key: channel["lightKey"].as_str().map(str::to_string),
                ..bridge_channel(channel["channelId"].as_u64().unwrap() as u8)
            })
            .collect();
        let places = to_channel_placements(room.as_ref(), "area-1").unwrap();
        assert_eq!(places.len(), 13, "{}", case["name"]);
        apply_channel_placements(&mut channels, &places);
        for (channel, sent) in channels.iter().zip(case["sent"].as_array().unwrap()) {
            let at = [
                channel.position_x,
                channel.position_y,
                channel.position_z.unwrap(),
            ];
            for (is, want) in at.iter().zip(sent.as_array().unwrap()) {
                let want = want.as_f64().unwrap();
                assert!(
                    (f64::from(*is) - want).abs() < 1e-5,
                    "{}, channel {}: {at:?}",
                    case["name"],
                    channel.channel_id
                );
            }
        }
    }
}

// -----------------------------------------------------------------------
// Per-light metadata parser
// -----------------------------------------------------------------------

#[test]
fn parse_light_metadata_extracts_the_gamut() {
    let item = json!({
        "id": "abc-123",
        "metadata": { "archetype": "sultan_bulb", "name": "Sofa back" },
        "color": { "gamut_type": "C" }
    });
    let meta = parse_light_metadata("abc-123", &item);
    assert_eq!(meta.light_id, "abc-123");
    assert_eq!(meta.gamut_type, HueGamutType::C);
}

/// An id is spliced into the path, where `..` would aim the keyed request at
/// another resource.
#[tokio::test]
async fn an_id_that_is_not_a_resource_id_is_never_sent_to_the_bridge() {
    let bridge = TestBridge::start(|_, _, _| Reply::ok());
    let ip = &bridge.authority;
    let client = async_client_for_key("app-key").unwrap();

    for bad in ["../light", "area-1?x=1", ""] {
        let area = fetch_area_channels(ip, "app-key", bad).await;
        assert!(matches!(area, Err(AreaListError::Other(_))), "{bad:?}");
        let member = resolve_to_light_ids(&client, ip, "app-key", "device", bad).await;
        assert!(member.is_err(), "{bad:?}");
        let mut channel = bridge_channel(1);
        channel.light_ids = vec![bad.to_string()];
        let lights = fetch_lights_for_channels(ip, "app-key", &[channel]).await;
        assert!(lights.metadata.is_empty(), "{bad:?}");
    }

    assert!(bridge.requests().is_empty(), "{:?}", bridge.requests());
}
