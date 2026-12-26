//! Which part of the picture a Hue light takes its colour from: where, how far round there, and how much
//! of its light that part is. The worker reads by it and the page draws it.
//! docs/architecture/picture-quality.md, "A light judges its side as a whole"

use super::sampling::reaches;
use crate::commands::hue::frame::HueAreaChannel;
use crate::commands::hue::sender::{apply_channel_placements, looks_of};
use crate::commands::room_affinity::room_aware_hue_samples;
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
        own.map(|((sample, own_reach), look)| {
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
        })
        .collect(),
    )
}

#[cfg(test)]
#[path = "light_area_tests.rs"]
mod tests;
