//! What a strip itself is, beside how its layout is laid out: how many LEDs are on it, and so how long a
//! frame for it has to be. docs/architecture/device-output.md ("Every frame has the length of the strip").

use serde::Serialize;
use serde_json::Value;

/// The ranges `StripTape` in `src/shared/contracts/strips.ts` gives.
const LEDS: (u16, u16) = (1, 4096);
const LEDS_PER_METER: (u16, u16) = (1, 300);
const SECOND_LAP: u16 = 2;

/// `StripTape` in `src/shared/contracts/strips.ts`. An absent field is one nobody has said.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StripTape {
    /// On the whole strip, lit or not.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub leds: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub leds_per_meter: Option<u16>,
    /// What the layout leaves over goes round again. Kept and compared; one lap is all that is lit yet.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub laps: Option<u16>,
}

fn whole_within(value: &Value, (min, max): (u16, u16)) -> Option<u16> {
    value
        .as_f64()
        .filter(|n| n.fract() == 0.0 && (f64::from(min)..=f64::from(max)).contains(n))
        .map(|n| n as u16)
}

impl StripTape {
    /// `part` of a tape as it is saved; `None` for a value it cannot have, or a part there is none of.
    fn read(part: &str, value: &Value) -> Option<u16> {
        match part {
            "leds" => whole_within(value, LEDS),
            "ledsPerMeter" => whole_within(value, LEDS_PER_METER),
            "laps" => whole_within(value, (SECOND_LAP, SECOND_LAP)),
            _ => None,
        }
    }

    pub fn takes(part: &str, value: &Value) -> bool {
        Self::read(part, value).is_some()
    }

    /// A field this build cannot read counts as absent, alone, and stays in the file.
    pub fn from_stored(stored: &Value) -> Self {
        let field = |part: &str| Self::read(part, stored.get(part)?);
        Self {
            leds: field("leds"),
            leds_per_meter: field("ledsPerMeter"),
            laps: field("laps"),
        }
    }

    /// What the light is made from. The density only says how much shorter a second lap is, so with one lap a
    /// change of it relights nothing.
    pub fn light_part(self) -> Self {
        Self {
            leds_per_meter: self.leds_per_meter.filter(|_| self.laps.is_some()),
            ..self
        }
    }
}

/// How far one strip's frames go, in LEDs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StripRun {
    /// What the user has on it: every sentence and notice goes by this, so that a layout which is too short
    /// is not hidden by the device's own count.
    pub said: usize,
    /// Of every frame: what no light falls on is black in it.
    pub length: usize,
}

impl StripRun {
    /// `lit`: the LEDs of its layout. `device`: what its controller counts, 0 where it says nothing.
    pub fn of(lit: usize, tape: StripTape, device: usize) -> Self {
        let said = lit.max(tape.leds.map_or(0, usize::from));
        Self {
            said,
            length: said.max(device),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_frame_is_as_long_as_the_longest_that_is_known_of_the_strip() {
        let tape = |leds| StripTape {
            leds,
            ..StripTape::default()
        };
        let run = |lit, leds, device| {
            let run = StripRun::of(lit, tape(leds), device);
            (run.said, run.length)
        };
        assert_eq!(run(104, None, 0), (104, 104));
        assert_eq!(run(104, Some(180), 0), (180, 180));
        // Fewer than are lit: the layout is right.
        assert_eq!(run(104, Some(60), 0), (104, 104));
        assert_eq!(run(104, None, 180), (104, 180));
        assert_eq!(run(104, Some(150), 180), (150, 180));
        assert_eq!(run(104, Some(180), 60), (180, 180));
    }

    #[test]
    fn a_damaged_field_of_a_saved_tape_is_ignored_alone() {
        let read = |stored: Value| {
            let tape = StripTape::from_stored(&stored);
            (tape.leds, tape.leds_per_meter, tape.laps)
        };
        let whole = json!({ "leds": 180, "ledsPerMeter": 60, "laps": 2, "later": true });
        assert_eq!(read(whole), (Some(180), Some(60), Some(2)));
        for leds in [json!(0), json!(-3), json!(4097), json!(1.5), json!("180")] {
            let stored = json!({ "leds": leds, "ledsPerMeter": 60 });
            assert_eq!(read(stored), (None, Some(60), None));
        }
        let odd = json!({ "leds": 4096, "ledsPerMeter": 301, "laps": 3 });
        assert_eq!(read(odd), (Some(4096), None, None));
        for damaged in [
            json!(null),
            json!([180]),
            json!(180),
            json!("180"),
            json!({}),
        ] {
            assert_eq!(read(damaged), (None, None, None));
        }
    }

    #[test]
    fn a_density_is_part_of_the_light_with_a_second_lap_alone() {
        let light = |stored: Value| StripTape::from_stored(&stored).light_part();
        assert_eq!(
            light(json!({ "leds": 180, "ledsPerMeter": 60 })),
            light(json!({ "leds": 180, "ledsPerMeter": 96 }))
        );
        assert_ne!(
            light(json!({ "leds": 180, "laps": 2, "ledsPerMeter": 60 })),
            light(json!({ "leds": 180, "laps": 2, "ledsPerMeter": 96 }))
        );
    }
}
