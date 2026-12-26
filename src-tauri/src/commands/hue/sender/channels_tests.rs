//! Channel placement overrides, bridge position parsing, and the per-light
//! metadata parser — the read-only helpers `channels.rs` builds a stream
//! from.

use std::collections::HashMap;

use serde_json::json;

use super::super::super::hue_onboarding::AreaListError;
use super::super::super::shell_state::PersistedShellState;
use super::super::frame::{HueAreaChannel, HueScreenRegion};
use super::super::hue_config::to_channel_placements;
use super::super::state_store::HueChannelPlacementOverride;
use super::super::test_bridge::{light_json, Reply, TestBridge};
use super::super::transport::async_client_for_key;
use super::channels::{
    apply_channel_placements, fetch_area_channels, fetch_lights_for_channels, name_fixtures,
    parse_channel_position, parse_light_metadata, resolve_to_light_ids, unique_light_ids,
    HueGamutType,
};
use super::test_support::bridge_channel;
use crate::models::room_map::HueFixture;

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
async fn a_member_that_resolves_to_no_light_says_which_read_failed_and_why() {
    let bridge = bridge_failing_the_first_member();
    let client = async_client_for_key("app-key").unwrap();
    let resolve = async |rtype: &str, rid: &str| {
        resolve_to_light_ids(&client, &bridge.authority, "app-key", rtype, rid).await
    };

    let failed = resolve("entertainment", "ent-1").await.unwrap_err();
    assert!(failed.contains("entertainment/ent-1"), "{failed}");
    assert!(failed.contains("HUE_SERVER_ERROR: HTTP 500"), "{failed}");

    let lightless = resolve("device", "plug").await.unwrap_err();
    assert!(lightless.contains("device/plug"), "{lightless}");

    assert_eq!(
        resolve("entertainment", "ent-2").await.unwrap(),
        ["light-2"]
    );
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

/// The channel of `light`, numbered `id`.
fn channel_of(light: &str, id: u8) -> HueAreaChannel {
    HueAreaChannel {
        light_key: Some(format!("{light}:0")),
        ..bridge_channel(id)
    }
}

fn place_of(light: Option<&str>, id: u8, x: f32) -> HueChannelPlacementOverride {
    HueChannelPlacementOverride {
        channel_id: id,
        light_key: light.map(|light| format!("{light}:0")),
        fixture: None,
        look_at: None,
        standing: Default::default(),
        position_x: x,
        position_y: 0.0,
        position_z: None,
    }
}

fn placed_at(
    mut channels: Vec<HueAreaChannel>,
    places: &[HueChannelPlacementOverride],
) -> Vec<f32> {
    apply_channel_placements(&mut channels, places);
    channels.iter().map(|channel| channel.position_x).collect()
}

/// The first of three was removed on the phone and no window has read the area
/// since: by number each light would stand where the one before it stood.
#[test]
fn a_place_goes_to_its_light_whatever_number_the_bridge_gave_it() {
    let rooms = [
        place_of(Some("left"), 0, -0.8),
        place_of(Some("right"), 1, 0.8),
        place_of(Some("lamp"), 2, 0.1),
    ];
    let now = vec![channel_of("right", 0), channel_of("lamp", 1)];
    assert_eq!(placed_at(now, &rooms), [0.8, 0.1]);
    let again = vec![
        channel_of("right", 0),
        channel_of("lamp", 1),
        channel_of("left", 2),
    ];
    assert_eq!(placed_at(again, &rooms), [0.8, 0.1, -0.8]);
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

#[test]
fn a_placed_channel_still_says_where_the_bridge_has_it() {
    let mut channels = vec![bridge_channel(0), bridge_channel(1)];
    apply_channel_placements(&mut channels, &[place_of(None, 0, -0.8)]);
    apply_channel_placements(&mut channels, &[place_of(None, 0, 0.4)]);
    let info = super::super::frame::channels_to_info(&channels);
    assert_eq!(info[0].position_x, 0.4);
    assert_eq!(
        (info[0].bridge_position_x, info[0].bridge_position_y),
        (Some(0.0), Some(0.0))
    );
    let untouched = serde_json::to_string(&info[1]).unwrap();
    assert!(!untouched.contains("bridgePosition"), "{untouched}");
}

#[test]
fn a_place_without_a_key_goes_by_number_but_never_over_one_with() {
    let now = || vec![channel_of("right", 0), channel_of("lamp", 1)];
    assert_eq!(
        placed_at(now(), &[place_of(None, 0, 0.3), place_of(None, 1, 0.4)]),
        [0.3, 0.4]
    );
    assert_eq!(
        placed_at(
            now(),
            &[place_of(Some("right"), 1, 0.8), place_of(None, 0, 0.3)]
        ),
        [0.8, 0.0]
    );
    // A bridge that names no light: the numbers are all there is.
    let unnamed = vec![bridge_channel(0), bridge_channel(1)];
    assert_eq!(
        placed_at(unnamed, &[place_of(Some("right"), 0, 0.8)]),
        [0.8, 0.0]
    );
}

#[tokio::test]
async fn a_channel_is_named_by_its_members_services_and_segments() {
    let member = |service: &str, index: u8| json!({ "service": { "rid": service, "rtype": "entertainment" }, "index": index });
    let channel = |id: u8, members: serde_json::Value| json!({ "channel_id": id, "position": { "x": 0.0, "y": 0.0, "z": 0.0 }, "members": members });
    let area = json!({ "data": [{ "channels": [
        channel(0, json!([member("ent-1", 0)])),
        channel(1, json!([member("strip", 1)])),
        channel(2, json!([member("ent-9", 0), member("ent-2", 0)])),
        channel(3, json!([])),
        channel(4, json!([member("twice", 0)])),
        channel(5, json!([member("twice", 0)])),
        channel(6, json!([member("ent-3", 0), { "index": 0 }])),
    ] }] });
    let bridge = TestBridge::start(move |_, path, _| {
        if path.contains("entertainment_configuration") {
            Reply::json(200, area.clone())
        } else {
            Reply::json(500, json!({}))
        }
    });

    let channels = fetch_area_channels(&bridge.authority, "app-key", "area-1")
        .await
        .unwrap();

    let keys: Vec<_> = channels.iter().map(|c| c.light_key.as_deref()).collect();
    assert_eq!(
        keys,
        [
            Some("ent-1:0"),
            Some("strip:1"),
            Some("ent-2:0+ent-9:0"),
            None,
            None,
            None,
            None
        ]
    );
    let info = super::super::frame::channels_to_info(&channels);
    assert_eq!(info[0].light_key.as_deref(), Some("ent-1:0"));
    assert!(!serde_json::to_string(&info[3])
        .unwrap()
        .contains("lightKey"));
}

#[test]
fn the_region_is_re_derived_from_the_placed_position() {
    // The region is never carried on the wire; carrying it is what gave the
    // old override path a second writable source for one runtime fact.
    let mut channels = vec![bridge_channel(0)];
    apply_channel_placements(
        &mut channels,
        &[HueChannelPlacementOverride {
            channel_id: 0,
            light_key: None,
            fixture: None,
            look_at: None,
            standing: Default::default(),
            position_x: -0.9,
            position_y: 0.0,
            position_z: None,
        }],
    );
    assert_eq!(channels[0].screen_region, HueScreenRegion::Left);
}

#[test]
fn an_unknown_channel_id_is_skipped_rather_than_failing_the_start() {
    // The light left the entertainment area since the placement was saved.
    let mut channels = vec![bridge_channel(0)];
    apply_channel_placements(
        &mut channels,
        &[HueChannelPlacementOverride {
            channel_id: 9,
            light_key: None,
            fixture: None,
            look_at: None,
            standing: Default::default(),
            position_x: 1.0,
            position_y: 1.0,
            position_z: None,
        }],
    );
    assert_eq!(channels[0].position_x, 0.0);
    assert_eq!(channels[0].position_y, 0.0);
}

#[test]
fn a_position_outside_the_cube_is_clamped() {
    let mut channels = vec![bridge_channel(0)];
    apply_channel_placements(
        &mut channels,
        &[HueChannelPlacementOverride {
            channel_id: 0,
            light_key: None,
            fixture: None,
            look_at: None,
            standing: Default::default(),
            position_x: 4.0,
            position_y: -7.5,
            position_z: None,
        }],
    );
    assert_eq!(channels[0].position_x, 1.0);
    assert_eq!(channels[0].position_y, -1.0);
}

#[test]
fn a_placed_height_changes_nothing_but_the_height() {
    let place = |position_z: Option<f32>| {
        let mut channel = bridge_channel(0);
        channel.position_z = Some(0.3);
        let mut channels = vec![channel];
        apply_channel_placements(
            &mut channels,
            &[HueChannelPlacementOverride {
                channel_id: 0,
                light_key: None,
                fixture: None,
                look_at: None,
                standing: Default::default(),
                position_x: 0.7,
                position_y: -0.5,
                position_z,
            }],
        );
        channels.remove(0)
    };

    let without = place(None);
    let with = place(Some(0.9));
    let clamped = place(Some(4.0));

    for placed in [&with, &clamped] {
        assert_eq!(placed.position_x, without.position_x);
        assert_eq!(placed.position_y, without.position_y);
        assert_eq!(placed.screen_region, without.screen_region);
    }
    assert_eq!(
        without.position_z,
        Some(0.3),
        "no local height keeps the bridge's"
    );
    assert_eq!(with.position_z, Some(0.9));
    assert_eq!(clamped.position_z, Some(1.0));
}

#[test]
fn an_override_written_before_height_existed_still_deserializes() {
    let old: HueChannelPlacementOverride =
        serde_json::from_str(r#"{"channelId":2,"positionX":0.5,"positionY":-0.25}"#).unwrap();
    assert_eq!(old.channel_id, 2);
    assert_eq!(old.position_z, None);
    // And an absent height stays absent on the way back out.
    assert!(!serde_json::to_string(&old).unwrap().contains("positionZ"));
}

#[test]
fn a_bridge_channel_without_z_has_no_height_rather_than_zero() {
    let parse = |raw: serde_json::Value| parse_channel_position(&raw);

    assert_eq!(
        parse(serde_json::json!({ "position": { "x": 0.5, "y": -0.5 } })),
        (0.5, -0.5, None)
    );
    assert_eq!(
        parse(serde_json::json!({ "position": { "x": 0.0, "y": 0.0, "z": 0.4 } })),
        (0.0, 0.0, Some(0.4))
    );
    assert_eq!(
        parse(serde_json::json!({ "position": { "x": 0.0, "y": 0.0, "z": -3.0 } })).2,
        Some(-1.0)
    );
    assert_eq!(parse(serde_json::json!({})), (0.0, 0.0, None));
}

// -----------------------------------------------------------------------
// Per-light metadata parser
// -----------------------------------------------------------------------

#[test]
fn from_clip_str_maps_canonical_gamut_letters() {
    assert_eq!(HueGamutType::from_clip_str("A"), HueGamutType::A);
    assert_eq!(HueGamutType::from_clip_str("B"), HueGamutType::B);
    assert_eq!(HueGamutType::from_clip_str("C"), HueGamutType::C);
    assert_eq!(HueGamutType::from_clip_str("other"), HueGamutType::Other);
    assert_eq!(HueGamutType::from_clip_str(""), HueGamutType::Other);
    assert_eq!(HueGamutType::from_clip_str("Z"), HueGamutType::Other);
}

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

#[test]
fn parse_light_metadata_falls_back_to_other_when_gamut_missing() {
    let item = json!({ "id": "abc-123", "metadata": { "archetype": "hue_go" } });
    let meta = parse_light_metadata("abc-123", &item);
    assert_eq!(meta.gamut_type, HueGamutType::Other);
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

/// A light the bridge answers for with no item is left out; the others keep
/// their gamut and their state.
#[tokio::test]
async fn a_light_the_bridge_returns_nothing_for_is_left_out_alone() {
    let lit = light_json(true, 40.0, None, (0.3, 0.3));
    let bridge = TestBridge::start(move |_, path, _| {
        let data = if path.ends_with("/light-1") {
            json!([])
        } else {
            json!([lit])
        };
        Reply::json(200, json!({ "errors": [], "data": data }))
    });
    let channels = [bridge_channel(1), bridge_channel(2)];

    let fetched = fetch_lights_for_channels(&bridge.authority, "app-key", &channels).await;

    assert_eq!(fetched.metadata.len(), 1);
    assert_eq!(fetched.metadata["light-2"].gamut_type, HueGamutType::C);
    let restorable: Vec<_> = fetched.states.iter().map(|s| s.light_id.as_str()).collect();
    assert_eq!(restorable, ["light-2"]);
}

#[test]
fn unique_light_ids_dedupes_across_channels() {
    let channels = vec![
        HueAreaChannel {
            channel_id: 0,
            light_key: None,
            bridge_position: None,
            light_ids: vec!["a".to_string(), "b".to_string()],
            screen_region: HueScreenRegion::Center,
            position_x: 0.0,
            position_y: 0.0,
            position_z: None,
            fixture: None,
        },
        HueAreaChannel {
            channel_id: 1,
            light_key: None,
            bridge_position: None,
            light_ids: vec!["b".to_string(), "c".to_string()],
            screen_region: HueScreenRegion::Center,
            position_x: 0.0,
            position_y: 0.0,
            position_z: None,
            fixture: None,
        },
    ];
    let ids = unique_light_ids(&channels);
    assert_eq!(ids, vec!["a".to_string(), "b".to_string(), "c".to_string()]);
}

/// What a channel is comes from its lamps, and the user's word over it can be taken back.
#[tokio::test]
async fn a_channel_is_what_the_bridge_or_the_user_says_its_lamps_are() {
    let bridge = TestBridge::start(|_, path, _| {
        let archetype = match path.rsplit('/').next() {
            Some("light-1") => "classic_bulb",
            Some("light-2") => "hue_iris",
            _ => "ceiling_round",
        };
        let light = json!({ "metadata": { "archetype": archetype } });
        Reply::json(200, json!({ "errors": [], "data": [light] }))
    });
    let mut channels = [bridge_channel(1), bridge_channel(2), bridge_channel(3)];
    channels[0].light_ids.push("light-2".to_string());
    channels[1].fixture = Some(HueFixture::Bloom);
    let read = fetch_lights_for_channels(&bridge.authority, "app-key", &channels).await;

    name_fixtures(&mut channels, &read.metadata);
    let are = |channels: &[HueAreaChannel]| channels.iter().map(|c| c.fixture).collect::<Vec<_>>();
    let (iris, ceiling) = (Some(HueFixture::Iris), Some(HueFixture::Ceiling));
    assert_eq!(are(&channels), [iris, iris, ceiling]);

    let mut placed = channels.to_vec();
    let place = HueChannelPlacementOverride {
        fixture: Some(HueFixture::Bulb),
        look_at: None,
        ..place_of(None, 3, 0.2)
    };
    apply_channel_placements(&mut placed, &[place, place_of(None, 1, 0.1)]);
    assert_eq!(are(&placed), [iris, iris, Some(HueFixture::Bulb)]);

    name_fixtures(&mut channels, &HashMap::new());
    assert_eq!(are(&channels), [None; 3]);
}
