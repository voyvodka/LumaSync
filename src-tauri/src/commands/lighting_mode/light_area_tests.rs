use super::*;
use crate::commands::ambilight_capture::CapturedFrame;
use crate::commands::hue::frame::HueScreenRegion;
use crate::commands::hue::state_store::HueChannelPlacementOverride;
use crate::commands::lighting_mode::sampling::{hue_sample_table, FrameSampler};
use crate::models::room_map::{HueFixture, RoomDimensions, RoomSampling, TvAnchorPlacement};

fn lamp(channel_id: u8, light: &str) -> HueAreaChannel {
    HueAreaChannel {
        channel_id,
        light_key: Some(format!("{light}:{channel_id}")),
        bridge_position: None,
        light_ids: vec![light.to_string()],
        screen_region: HueScreenRegion::Center,
        position_x: 0.0,
        position_y: 1.0,
        position_z: None,
        fixture: Some(HueFixture::FloorLamp),
    }
}

/// The TV stands from 1.4 m to 2.6 m in a room 4 m wide, so its edges are at Hue x -0.3 and 0.3.
fn room(placements: Vec<HueChannelPlacementOverride>) -> RoomSampling {
    RoomSampling::WithScreen(RoomGeometry {
        dimensions: RoomDimensions {
            width_meters: 4.0,
            depth_meters: 5.0,
            height_meters: 2.5,
        },
        tv: TvAnchorPlacement {
            x: 1.4,
            y: 0.0,
            width: 1.2,
            height: 0.1,
            rotation: None,
            locked: None,
            mount_height_meters: None,
        },
        hue_placements: placements,
    })
}

fn placed(
    channel_id: u8,
    (x, y): (f32, f32),
    look_at: Option<HueLookAt>,
) -> HueChannelPlacementOverride {
    HueChannelPlacementOverride {
        channel_id,
        light_key: None,
        fixture: None,
        look_at,
        standing: Default::default(),
        position_x: x,
        position_y: y,
        position_z: None,
    }
}

fn look(dx: f32, dy: f32) -> Option<HueLookAt> {
    Some(HueLookAt {
        dx,
        dy,
        reach: None,
    })
}

fn area_at(place: (f32, f32), look_at: Option<HueLookAt>) -> LightArea {
    let room = room(vec![placed(0, place, look_at)]);
    light_areas(&[lamp(0, "one")], room.sampled_by()).expect("the room reads")[0]
}

#[test]
fn a_lamp_nobody_set_reads_as_its_place_says() {
    let area = area_at((0.15, -0.6), None);
    let geometry = room(vec![placed(0, (0.15, -0.6), None)]);
    let mut standing = [lamp(0, "one")];
    apply_channel_placements(&mut standing, &geometry.sampled_by().hue_placements);
    let samples = room_aware_hue_samples(geometry.sampled_by(), &standing).unwrap();
    assert_eq!(area.point, (samples[0].sample_x, samples[0].sample_y));
    assert_eq!(area.affinity, samples[0].affinity);
    assert_eq!(area.reach, reaches(&standing)[0]);
}

#[test]
fn a_lamp_moved_in_the_room_takes_its_step_along() {
    let step = |x: f32| {
        let area = area_at((x, 1.0), look(0.25, -0.1));
        (area.point.0 - area.own.0, area.point.1 - area.own.1)
    };
    for x in [-0.25, 0.0, 0.1] {
        let (across, up) = step(x);
        assert!(
            (across - 0.5).abs() < 1e-5 && (up - 0.2).abs() < 1e-5,
            "{x}: {across} {up}"
        );
    }
}

#[test]
fn the_point_stays_on_the_picture() {
    let far = area_at((0.3, 1.0), look(1.0, 1.0));
    assert_eq!(far.point, (1.0, -1.0));
    // Beside the screen, a step back in starts from its edge.
    let beside = area_at((-1.0, 1.0), look(0.5, 0.0));
    assert!(beside.point.0.abs() < 1e-5, "{beside:?}");
}

/// Across the room it would take most of its light from the whole picture.
#[test]
fn a_lamp_set_by_hand_shows_the_part_it_was_set_to() {
    assert!(area_at((0.0, -1.0), None).affinity < 0.4);
    assert_eq!(area_at((0.0, -1.0), look(0.0, -0.3)).affinity, 1.0);
    assert_eq!(area_at((0.0, -1.0), look(0.0, 0.0)).affinity, 1.0);
}

#[test]
fn a_width_by_hand_goes_over_that_of_its_kind() {
    let by_kind = area_at((0.0, 1.0), look(0.1, 0.0));
    assert_eq!(by_kind.reach, by_kind.own_reach);
    let wide = Some(HueLookAt {
        dx: 0.0,
        dy: 0.0,
        reach: Some(0.9),
    });
    assert_eq!(area_at((0.0, 1.0), wide).reach, 0.9);
}

/// The bridge numbers its channels anew when a light leaves: a look is the light's, not the number's.
#[test]
fn a_look_is_the_lights_whatever_its_number() {
    let own = HueChannelPlacementOverride {
        light_key: Some("two:1".into()),
        ..placed(0, (0.0, 1.0), look(0.0, -0.4))
    };
    let areas = light_areas(
        &[lamp(0, "one"), lamp(1, "two")],
        room(vec![own]).sampled_by(),
    )
    .unwrap();
    assert_eq!(areas[0].point, areas[0].own);
    assert_ne!(areas[1].point, areas[1].own);
}

#[test]
fn a_step_up_reads_the_sky() {
    let (width, height) = (640_u32, 360_u32);
    let sky_over_grass = (0..height)
        .flat_map(|y| {
            (0..width).map(move |_| {
                if y < height / 2 {
                    [40, 90, 250]
                } else {
                    [30, 120, 20]
                }
            })
        })
        .collect();
    let frame = CapturedFrame::new(width, height, sky_over_grass);
    let read = |look_at: Option<HueLookAt>| {
        let room = room(vec![placed(0, (0.0, 1.0), look_at)]);
        let table = hue_sample_table(&[lamp(0, "one")], Some(&room));
        let mut sampler = FrameSampler::default();
        sampler.read(&frame, &(0..360, 0..640), false, true, |_| false);
        sampler.lamp(&frame, table.sample_points[0], table.reach[0])
    };
    let (own, up) = (read(None), read(look(0.0, -0.5)));
    assert!(
        up[2] > 1.5 * own[2] && up[2] > 5.0 * up[1],
        "{own:?} {up:?}"
    );
}
