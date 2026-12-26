//! What a strip itself is, beside how its layout is laid out: how many LEDs are on it, and so how long a
//! frame for it has to be. docs/architecture/device-output.md ("Every frame has the length of the strip").

use serde::Serialize;
use serde_json::Value;

/// The ranges `StripTape` in `src/shared/contracts/strips.ts` gives.
const LEDS: (u16, u16) = (1, 4096);
const LEDS_PER_METER: (u16, u16) = (1, 300);
const SECOND_LAP: u16 = 2;
const ROWS: (u16, u16) = (2, 40);

/// `StripTape` in `src/shared/contracts/strips.ts`. An absent field is one nobody has said.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StripTape {
    /// On the whole strip, lit or not.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub leds: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub leds_per_meter: Option<u16>,
    /// What the layout leaves over goes round again (`commands/led_laps.rs`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub laps: Option<u16>,
    /// All of it lies to and fro across the back of the screen, in so many rows, and `laps` says nothing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows: Option<u16>,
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
            "rows" => whole_within(value, ROWS),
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
            rows: field("rows"),
        }
    }

    /// What the light is made from. The density only says how much shorter a second lap is, so with one lap a
    /// change of it relights nothing.
    pub fn light_part(self) -> Self {
        let laps = self.laps.filter(|_| self.rows.is_none());
        Self {
            leds_per_meter: self.leds_per_meter.filter(|_| laps.is_some()),
            laps,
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
