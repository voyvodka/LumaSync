//! The zones of a light along the sides of the screen, cut from the count the light said last.
//! docs/architecture/lighting-transaction.md, "A light along the sides of the screen".

use super::PlaceSide;
use crate::commands::ambilight_scene::LightTopology;
use crate::commands::led_calibration::{
    LedCalibrationConfig, LedSegment, LedSegmentCounts, LedSequenceItem, StripShape, MAX_TOTAL_LEDS,
};

/// Clockwise as seen from the front, which is the way each side's own LEDs are counted: up the left,
/// along the top, down the right and back along the bottom.
const ROUND: [LedSegment; 4] = [
    LedSegment::Left,
    LedSegment::Top,
    LedSegment::Right,
    LedSegment::Bottom,
];

/// A side's part of a 16 to 9 screen.
fn length(side: LedSegment) -> u16 {
    match side {
        LedSegment::Top | LedSegment::Bottom => 16,
        LedSegment::Left | LedSegment::Right => 9,
    }
}

/// `zones` shared out by weight, in the order of `ROUND` and to the last one. A side with a weight gets
/// one at least, as long as there are enough. Without any weight they go all round.
fn shared(zones: u16, mut weights: [u16; 4]) -> [u16; 4] {
    if weights == [0; 4] {
        weights = ROUND.map(length);
    }
    let all: u32 = weights.iter().map(|weight| u32::from(*weight)).sum();
    let part = |weight: u16| u32::from(zones) * u32::from(weight);
    let mut given = weights.map(|weight| (part(weight) / all) as u16);
    let mut by_rest: Vec<usize> = (0..4).filter(|&at| weights[at] > 0).collect();
    if usize::from(zones) >= by_rest.len() {
        by_rest.retain(|&at| {
            let is_short = given[at] == 0;
            given[at] = given[at].max(1);
            !is_short
        });
    }
    let sum = |given: &[u16; 4]| given.iter().sum::<u16>();
    by_rest.sort_by_key(|&at| std::cmp::Reverse(part(weights[at]) % all));
    for at in by_rest
        .into_iter()
        .take(zones.saturating_sub(sum(&given)).into())
    {
        given[at] += 1;
    }
    // Those that were given one they had no right to are paid for by the longest.
    while sum(&given) > zones {
        *given.iter_mut().max().expect("four sides") -= 1;
    }
    given
}

fn counts_of([left, top, right, bottom]: [u16; 4]) -> LedSegmentCounts {
    LedSegmentCounts {
        top,
        right,
        bottom,
        left,
    }
}

/// A run along `sides`, whatever order they are named in: clockwise from behind the widest gap, so that
/// one along the left and the top begins at the foot of the left.
pub(super) fn cut(
    sides: &[PlaceSide],
    zones: u16,
) -> (Vec<LedSequenceItem>, StripShape, LightTopology) {
    let on = ROUND.map(|side| sides.iter().find(|place| place.side == side));
    let weights = [0, 1, 2, 3].map(|at: usize| on[at].map_or(0, |_| length(ROUND[at])));
    let given = shared(zones, weights);

    let gap_before = |at: usize| {
        let before = (1..4).map(|back| (at + 4 - back) % 4);
        before.take_while(|&at| weights[at] == 0).count()
    };
    let taken = (0..4).filter(|&at| weights[at] > 0);
    // Of two gaps alike the last maximum counts, so they are looked at backwards.
    let first = taken.rev().max_by_key(|&at| gap_before(at)).unwrap_or(0);

    let mut sequence = Vec::with_capacity(usize::from(zones));
    for at in (0..4).map(|on| (first + on) % 4) {
        let is_turned = on[at].is_some_and(|place| place.turned);
        for zone in 0..given[at] {
            sequence.push(LedSequenceItem {
                index: sequence.len(),
                segment: ROUND[at],
                local_index: if is_turned {
                    given[at] - 1 - zone
                } else {
                    zone
                },
            });
        }
    }
    let is_turned = on.iter().flatten().any(|place| place.turned);
    let shape = StripShape {
        counts: counts_of(given),
        bottom_missing: 0,
    };
    let topology = LightTopology::Chain {
        closed: !is_turned && given.iter().all(|zones| *zones > 0),
    };
    (sequence, shape, topology)
}

/// The same LEDs as a layout. Which way a side runs is not in it: a picture drawn for it has the same light at
/// the same place of the screen.
pub(super) fn laid_out(sides: &[PlaceSide], zones: u16) -> LedCalibrationConfig {
    let (_, StripShape { counts, .. }, _) = cut(sides, zones);
    LedCalibrationConfig {
        template_id: None,
        counts,
        bottom_missing: 0,
        corner_ownership: "horizontal".to_string(),
        visual_preset: "subtle".to_string(),
        start_anchor: "top-start".to_string(),
        direction: "cw".to_string(),
        total_leds: zones,
        start_local_index: None,
    }
}

/// `layout` over as many zones as the light has. The light says how many those are, and a picture of
/// another length is never sent, so it would wait in the dark without a word. The first corner and the way
/// round stay the user's.
pub(super) fn fitted(layout: &LedCalibrationConfig, zones: u16) -> LedCalibrationConfig {
    if layout.total_leds == zones {
        return layout.clone();
    }
    let laid_out = f32::from(layout.total_leds.max(1));
    let scaled = |leds: u16| {
        let scaled = f32::from(leds) * f32::from(zones) / laid_out;
        scaled.round().min(MAX_TOTAL_LEDS as f32) as u16
    };
    LedCalibrationConfig {
        counts: counts_of(shared(zones, ROUND.map(|side| side.count(&layout.counts)))),
        bottom_missing: scaled(layout.bottom_missing),
        start_local_index: layout.start_local_index.map(scaled),
        total_leds: zones,
        ..layout.clone()
    }
}
