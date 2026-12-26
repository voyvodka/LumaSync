use serde_json::json;

use super::*;
use crate::commands::hue::hue_config::RoomPlacementView;
use crate::commands::shell_state::PersistedShellState;

fn lights() -> Vec<HueAreaChannel> {
    let ask = |id: u8, x: f32, fixture: &str| {
        serde_json::from_value::<LightAreaAsk>(json!({
            "channelId": id, "lightKey": format!("lamp-{id}:0"), "lightIds": [format!("lamp-{id}")],
            "positionX": x, "positionY": 1.0, "positionZ": null, "fixture": fixture
        }))
        .expect("the ask reads")
        .into()
    };
    vec![ask(0, -1.0, "floorLamp"), ask(1, 0.0, "pendant")]
}

fn room(map: serde_json::Value) -> Option<RoomPlacementView> {
    let raw = json!({ "shell-state": { "roomMap": map } }).to_string();
    PersistedShellState::from_file_json(&raw)?.room_placement_view()
}

#[test]
fn a_light_nobody_placed_looks_from_where_the_bridge_has_it() {
    let areas = areas_in(&lights(), &room_sampling_for(None, "area-1")).unwrap();
    assert_eq!((areas[0].now.x, areas[0].now.reach), (0.0, 0.5));
    assert_eq!((areas[1].now.x, areas[1].now.reach), (0.5, 0.8));
    assert!(areas
        .iter()
        .all(|area| area.now == area.own && area.look_at.is_none()));
}

#[test]
fn a_look_by_hand_is_told_beside_the_lights_own() {
    let map = json!({ "zones": [], "hueChannels": [
        { "channelIndex": 0, "channelId": 0, "lightKey": "lamp-0:0", "entertainmentAreaId": "area-1",
          "x": -1, "y": -1, "z": 0, "lookAt": { "dx": 0.25, "dy": -0.75, "reach": 0.3 } }
    ]});
    let of = |area: &str| {
        areas_in(
            &lights(),
            &room_sampling_for(room(map.clone()).as_ref(), area),
        )
        .unwrap()[0]
    };
    let area = of("area-1");
    // As it is stored: it goes further up than the picture does.
    let step = area.look_at.expect("set by hand");
    assert_eq!((step.dx, step.dy, step.reach), (0.25, -0.75, Some(0.3)));
    assert_eq!((area.now.x, area.now.y, area.now.reach), (0.25, 0.0, 0.3));
    assert_eq!((area.own.x, area.own.y, area.own.reach), (0.0, 0.5, 0.5));
    assert_eq!(area.now.share, share_of(AFFINITY_BY_HAND));
    // Far off, by itself it takes most of its light from the whole picture.
    assert!(area.own.share < 0.4, "{area:?}");
    assert!(of("area-2").look_at.is_none());
}
