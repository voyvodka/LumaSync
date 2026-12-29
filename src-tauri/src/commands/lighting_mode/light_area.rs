//! Which part of the picture a Hue light, or a light of another brand that has a place in the room, takes its colour from: where, how far round there, and how much
//! of its light that part is. The worker reads by it and the page draws it.
//! docs/architecture/picture-quality.md, "A light judges its side as a whole"

use lights::shape::Shape;

use super::sampling::reaches;
use super::sampling::soft::{reach_of, BULB, SEGMENT};
use crate::commands::hue::frame::HueAreaChannel;
use crate::commands::hue::sender::{apply_channel_placements, looks_of};
use crate::commands::room_affinity::{room_aware_hue_samples, room_aware_samples, HueRoomSample};
use crate::models::light_places::Stands;
use crate::models::room_map::{HueLookAt, RoomGeometry};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct LightArea {
    /// In the sampler's `[-1, 1]`, `+y` up.
    pub point: (f32, f32),
    /// The point its place in the room gives, before a step by hand.
    pub own: (f32, f32),
    pub reach: f32,
    /// By kind, before a width by hand.
    pub own_reach: f32,
    pub affinity: f32,
    /// By distance.
    pub own_affinity: f32,
    /// The step by hand, as it is stored.
    pub look: Option<HueLookAt>,
}

pub(crate) const AFFINITY_BY_HAND: f32 = 1.0;

/// An area set by hand is what the light shows, however far off it stands: the rest of its light would be
/// the whole picture's, up to three quarters of it.
fn affinity_of(by_distance: f32, look: Option<HueLookAt>) -> f32 {
    if look.is_some() {
        AFFINITY_BY_HAND
    } else {
        by_distance
    }
}

/// On the picture whatever the step, which is kept as it is: a light carried away and back is as it was.
fn stepped((x, y): (f32, f32), look: HueLookAt) -> (f32, f32) {
    let step = |at: f32, by: f32| (at + 2.0 * by).clamp(-1.0, 1.0);
    (step(x, look.dx), step(y, -look.dy))
}

/// Of `channels`, placed as `geometry` has them, in their order. `None` for a room that cannot be read.
pub(crate) fn light_areas(
    channels: &[HueAreaChannel],
    geometry: &RoomGeometry,
) -> Option<Vec<LightArea>> {
    let looks = looks_of(channels, &geometry.hue_placements);
    let mut placed = channels.to_vec();
    apply_channel_placements(&mut placed, &geometry.hue_placements);
    let samples = room_aware_hue_samples(geometry, &placed)?;
    let own = samples.iter().zip(reaches(&placed)).zip(looks);
    Some(
        own.map(|((sample, own_reach), look)| area_of(sample, own_reach, look))
            .collect(),
    )
}

fn area_of(sample: &HueRoomSample, own_reach: f32, look: Option<HueLookAt>) -> LightArea {
    let own = (sample.sample_x, sample.sample_y);
    LightArea {
        point: look.map_or(own, |look| stepped(own, look)),
        own,
        reach: look.and_then(|look| look.reach).unwrap_or(own_reach),
        own_reach,
        affinity: affinity_of(sample.affinity, look),
        own_affinity: sample.affinity,
        look,
    }
}

/// Of each zone of a light of `shape`, as a Hue lamp's at the same place. `None` for a room that cannot be read.
pub(crate) fn placed_areas(
    stands: &Stands,
    shape: &Shape,
    geometry: &RoomGeometry,
) -> Option<Vec<LightArea>> {
    let room = &geometry.dimensions;
    let spots = stands.zones(shape, room.width_meters, room.depth_meters);
    let samples = room_aware_samples(geometry, &spots)?;
    let (fixture, look) = match stands {
        Stands::Lamp { fixture, look, .. } => (*fixture, *look),
        Stands::Run(_) => (None, None),
    };
    // A device takes the whole picture, all its zones alike, until it is told on the screen where to look.
    if let Some(device) = fixture.filter(|fixture| fixture.is_device()) {
        let whole = HueRoomSample {
            sample_x: 0.0,
            sample_y: 0.0,
            affinity: 0.0,
        };
        return Some(vec![area_of(&whole, reach_of(device), look); spots.len()]);
    }
    let own_reach = if spots.len() > 1 {
        SEGMENT
    } else {
        fixture.map_or(BULB, reach_of)
    };
    let areas = samples
        .iter()
        .map(|sample| area_of(sample, own_reach, look));
    Some(areas.collect())
}

#[cfg(test)]
mod tests {
    use lights::shape::Cell;

    use super::*;
    use crate::commands::hue::frame::HueScreenRegion;
    use crate::models::room_map::{HueFixture, RoomSampling};

    #[test]
    fn a_device_takes_the_whole_picture_wherever_it_stands_until_it_is_told_where_to_look() {
        let room = RoomSampling::without_tv(None, Vec::new(), Vec::new());
        let lamp = |at, look| Stands::Lamp {
            at,
            facing: Some(0.0),
            lies: false,
            fixture: Some(HueFixture::Keyboard),
            look,
        };
        let areas = |at, look| {
            placed_areas(
                &lamp(at, look),
                &Shape::Chain { zones: 3 },
                room.sampled_by(),
            )
            .unwrap()
        };
        let whole = areas([0.2, 0.3, 0.75], None);
        assert_eq!(whole, areas([4.8, 3.9, 0.0], None));
        assert!(whole
            .iter()
            .all(|area| area.point == (0.0, 0.0) && area.affinity == 0.0 && area.reach == 1.0));
        let look = HueLookAt {
            dx: 0.25,
            dy: 0.0,
            reach: Some(0.4),
        };
        let told = areas([0.2, 0.3, 0.75], Some(look))[0];
        assert!(told.point.0 > 0.0 && told.reach == 0.4 && told.affinity == AFFINITY_BY_HAND);
    }

    #[test]
    fn a_light_of_another_brand_takes_what_a_hue_lamp_at_its_place_takes_and_each_of_its_zones_its_own(
    ) {
        let room = RoomSampling::without_tv(None, Vec::new(), Vec::new());
        let geometry = room.sampled_by();
        let look = HueLookAt {
            dx: 0.1,
            dy: -0.1,
            reach: None,
        };
        let lamp = |look| Stands::Lamp {
            at: [3.0, 1.0, 1.5],
            facing: Some(0.0),
            lies: false,
            fixture: Some(HueFixture::Ceiling),
            look,
        };
        let hue = HueAreaChannel {
            channel_id: 0,
            light_key: None,
            bridge_position: None,
            light_ids: vec!["lamp".to_string()],
            screen_region: HueScreenRegion::Center,
            position_x: 0.2,
            position_y: 0.5,
            position_z: Some(0.2),
            fixture: Some(HueFixture::Ceiling),
        };
        let theirs = light_areas(&[hue], geometry).unwrap()[0];
        let ours = placed_areas(&lamp(None), &Shape::Point, geometry).unwrap()[0];
        let near = |a: f32, b: f32| (a - b).abs() < 1e-5;
        assert!(near(ours.point.0, theirs.point.0) && near(ours.point.1, theirs.point.1));
        assert!(near(ours.affinity, theirs.affinity) && ours.reach == theirs.reach);

        let set = placed_areas(&lamp(Some(look)), &Shape::Point, geometry).unwrap()[0];
        assert_eq!(set.own, ours.point);
        assert!(set.point.1 > ours.point.1 && set.affinity == AFFINITY_BY_HAND);

        let cell = |x| Cell {
            x,
            y: 0.0,
            size: 0.1,
        };
        let shape = Shape::Surface {
            cells: vec![cell(-0.3), cell(0.0)],
        };
        let zones = placed_areas(&lamp(None), &shape, geometry).unwrap();
        assert!(zones[0].point.0 < zones[1].point.0 && zones[0].reach == SEGMENT);
    }
}
