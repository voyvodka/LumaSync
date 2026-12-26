//! How a strip is laid behind the screen: round it by its layout, with `StripTape::laps` what is left over once
//! more, a tape's width further in, or with `StripTape::rows` to and fro across it. Mirror of
//! `src/features/strips/model/stripLaps.ts`; one fixture holds both.
//! docs/architecture/device-output.md, "How a strip is laid".

use super::led_calibration::{
    build_led_sequence, LedCalibrationConfig, LedSegment, LedSegmentCounts, LedSequenceItem,
    StripShape,
};
use crate::models::strip_tape::StripTape;

/// How much shorter an edge of the second lap is, in metres: 12 mm further in at both of its ends.
const SHORTER_BY: f32 = 0.024;

/// One time round, in the order the light runs along it.
#[derive(Clone, Debug, PartialEq)]
pub struct Lap {
    pub sequence: Vec<LedSequenceItem>,
    pub shape: StripShape,
    /// The LEDs of all of it. The strip can end before.
    whole: usize,
    /// It comes back the way the first lap went.
    back: bool,
}

impl Lap {
    /// A lap as long as `sequence`, the first or the only one.
    pub fn of(sequence: Vec<LedSequenceItem>, shape: StripShape) -> Self {
        Self {
            whole: sequence.len(),
            sequence,
            shape,
            back: false,
        }
    }

    /// Where along the lap its LED `at` is, 0 to 1 the way the first lap goes: both show the same of what
    /// travels round.
    pub fn along(&self, at: usize) -> f32 {
        let last = self.whole.saturating_sub(1);
        let at = if self.back {
            last.saturating_sub(at)
        } else {
            at
        };
        at as f32 / last.max(1) as f32
    }
}

fn shorter(count: u16, by: u16) -> u16 {
    if count == 0 {
        0
    } else {
        count.saturating_sub(by).max(1)
    }
}

/// The edges of a whole second lap, and how many of its LEDs the strip has; `None` where it goes round once.
fn second(layout: &LedCalibrationConfig, tape: StripTape) -> Option<(LedSegmentCounts, usize)> {
    tape.laps?;
    let sum = |counts: &LedSegmentCounts| {
        let edges = LedSegment::ORDER.iter();
        edges.map(|edge| usize::from(edge.count(counts))).sum()
    };
    let first: usize = sum(&layout.counts);
    let over = usize::from(tape.leds?).saturating_sub(first);
    let density = f32::from(tape.leds_per_meter.unwrap_or(0));
    let by = ((SHORTER_BY * density).round() as u16).max(1);
    let counts = LedSegmentCounts {
        top: shorter(layout.counts.top, by),
        right: shorter(layout.counts.right, by),
        bottom: shorter(layout.counts.bottom, by),
        left: shorter(layout.counts.left, by),
    };
    let leds = sum(&counts).min(over);
    (leds > 0).then_some((counts, leds))
}

/// How many LEDs of the strip get light.
pub fn lit_leds(layout: &LedCalibrationConfig, tape: StripTape) -> usize {
    let first = usize::from(layout.total_leds);
    if tape.rows.is_some() {
        return first.max(tape.leds.map_or(0, usize::from));
    }
    first + second(layout, tape).map_or(0, |(_, leds)| leds)
}

/// A strip laid to and fro across the back of the screen, all of it lit. It begins at the corner its first LED is
/// nearest to and runs the way it leaves that along the layout: across, or up and down.
#[derive(Clone, Debug, PartialEq)]
pub struct Zigzag {
    pub leds: usize,
    pub per_line: usize,
    pub lines: usize,
    pub is_across: bool,
    from_right: bool,
    from_bottom: bool,
}

impl Zigzag {
    pub fn of(layout: &LedCalibrationConfig, tape: StripTape) -> Option<Self> {
        let rows = usize::from(tape.rows?).max(1);
        let leds = lit_leds(layout, tape);
        let sequence = build_led_sequence(layout);
        let first = sequence.first()?;
        let shape = StripShape::of(layout);
        let is_past_middle = 2 * shape.pitch_of(first) + 1 > shape.pitches(first.segment);
        let (from_right, from_bottom) = match first.segment {
            LedSegment::Top => (is_past_middle, false),
            LedSegment::Right => (true, is_past_middle),
            LedSegment::Bottom => (!is_past_middle, true),
            LedSegment::Left => (false, !is_past_middle),
        };
        let per_line = leds.div_ceil(rows).max(1);
        Some(Self {
            leds,
            per_line,
            lines: leds.div_ceil(per_line),
            is_across: (from_right == from_bottom) == (layout.direction == "cw"),
            from_right,
            from_bottom,
        })
    }

    /// Where its LED `at` is, from 0 at the left and at the top to 1.
    pub fn place(&self, at: usize) -> (f32, f32) {
        let (line, on_it) = (at / self.per_line, at % self.per_line);
        let along = (on_it as f32 + 0.5) / self.per_line as f32;
        let along = if line % 2 == 0 { along } else { 1.0 - along };
        let down = (line as f32 + 0.5) / self.lines as f32;
        let (x, y) = if self.is_across {
            (along, down)
        } else {
            (down, along)
        };
        (
            if self.from_right { 1.0 - x } else { x },
            if self.from_bottom { 1.0 - y } else { y },
        )
    }
}

/// How the LEDs that are lit lie behind the screen, in the order of the wire.
#[derive(Clone, Debug)]
pub enum Laid {
    Round(Vec<Lap>),
    Across(Zigzag),
}

impl Laid {
    pub fn of(layout: &LedCalibrationConfig, tape: StripTape) -> Self {
        match Zigzag::of(layout, tape) {
            Some(zigzag) => Self::Across(zigzag),
            None => Self::Round(laps_of(layout, tape)),
        }
    }
}

fn anchor_of(edge: LedSegment) -> &'static str {
    match edge {
        LedSegment::Top => "top-start",
        LedSegment::Right => "right-start",
        LedSegment::Bottom => "bottom-start",
        LedSegment::Left => "left-start",
    }
}

/// The LED of the second lap beside `led` of the first. An edge is shorter by as much at both ends, and one with
/// the stand's gap on both sides of it by as much at its corners.
fn beside(led: &LedSequenceItem, first: &LedSegmentCounts, second: &LedSegmentCounts) -> u16 {
    let (was, is) = (led.segment.count(first), led.segment.count(second));
    let moved = led.local_index.saturating_sub(was / 2 - is / 2);
    moved.min(is.saturating_sub(1))
}

/// Every time the strip goes round, in the order its LEDs are in.
///
/// With all four edges lit and no gap it goes on the same way from the same place. Where something is in between
/// a tape in one piece cannot go on, so it turns and comes back.
pub fn laps_of(layout: &LedCalibrationConfig, tape: StripTape) -> Vec<Lap> {
    let first = Lap::of(build_led_sequence(layout), StripShape::of(layout));
    let next = second(layout, tape).and_then(|(counts, leds)| {
        let back = !first.shape.is_closed();
        let from = if back {
            first.sequence.last()?
        } else {
            first.sequence.first()?
        };
        let clockwise = (layout.direction == "cw") != back;
        let inner = LedCalibrationConfig {
            start_anchor: anchor_of(from.segment).to_string(),
            start_local_index: Some(beside(from, &layout.counts, &counts)),
            direction: if clockwise { "cw" } else { "ccw" }.to_string(),
            total_leds: LedSegment::ORDER
                .iter()
                .map(|edge| edge.count(&counts))
                .sum(),
            counts,
            ..layout.clone()
        };
        let mut sequence = build_led_sequence(&inner);
        let whole = sequence.len();
        sequence.truncate(leds);
        Some(Lap {
            sequence,
            shape: StripShape::of(&inner),
            whole,
            back,
        })
    });
    std::iter::once(first).chain(next).collect()
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::*;

    const FIXTURE: &str =
        include_str!("../../../src/features/strips/model/__tests__/stripLaps.parity.json");

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Case {
        name: String,
        layout: serde_json::Value,
        tape: serde_json::Value,
        lit: usize,
        /// Runs of LEDs on one edge: the edge, the first and the last there.
        round: Option<Vec<(String, u16, u16)>>,
        /// Some of the LEDs with their place on the screen, in thousandths.
        places: Option<Vec<(usize, i32, i32)>>,
    }

    fn name_of(edge: LedSegment) -> &'static str {
        match edge {
            LedSegment::Top => "top",
            LedSegment::Right => "right",
            LedSegment::Bottom => "bottom",
            LedSegment::Left => "left",
        }
    }

    #[test]
    fn every_way_of_laying_a_strip_has_the_leds_in_the_order_the_page_draws() {
        let cases: Vec<Case> = serde_json::from_str(FIXTURE).expect("the fixture parses");
        for case in cases {
            let name = &case.name;
            let layout: LedCalibrationConfig = serde_json::from_value(case.layout).unwrap();
            let tape = StripTape::from_stored(&case.tape);
            assert_eq!(lit_leds(&layout, tape), case.lit, "{name}");
            match Laid::of(&layout, tape) {
                Laid::Round(laps) => {
                    let mut runs: Vec<(String, u16, u16)> = Vec::new();
                    for lap in &laps {
                        let mut is_new = true;
                        for led in &lap.sequence {
                            let edge = name_of(led.segment);
                            match runs.last_mut() {
                                Some(run)
                                    if !is_new
                                        && run.0 == edge
                                        && run.2.abs_diff(led.local_index) == 1 =>
                                {
                                    run.2 = led.local_index;
                                }
                                _ => runs.push((edge.into(), led.local_index, led.local_index)),
                            }
                            is_new = false;
                        }
                    }
                    assert_eq!(Some(runs), case.round, "{name}");
                }
                Laid::Across(zigzag) => {
                    for (at, x, y) in case.places.expect("it is a zigzag") {
                        let place = zigzag.place(at);
                        let shown = [place.0, place.1].map(|v| (v * 1000.0).round() as i32);
                        assert_eq!(shown, [x, y], "{name}, LED {at}");
                    }
                }
            }
        }
    }
}
