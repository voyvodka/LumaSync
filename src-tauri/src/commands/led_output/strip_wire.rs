//! How one strip's frames go out, as one value from the saved strip to its port.

use super::wire::{
    effective_serial_baud, FirmwareProfile, LedChipType, LedWhiteTone, DEFAULT_SERIAL_BAUD,
};
use crate::models::strip_tape::StripTape;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StripWire {
    pub profile: FirmwareProfile,
    pub chip: LedChipType,
    /// The speed to send at (`effective_serial_baud`), not the saved one.
    pub baud: u32,
    /// Of the white LED, where one goes out on this wire.
    pub white_tone: LedWhiteTone,
    /// The LEDs on the strip, which every frame goes to the end of (`StripRun`).
    pub tape: StripTape,
}

impl StripWire {
    /// At the default speed, with a neutral white.
    pub fn of(profile: FirmwareProfile, chip: LedChipType) -> Self {
        Self {
            profile,
            chip,
            baud: DEFAULT_SERIAL_BAUD,
            white_tone: LedWhiteTone::default(),
            tape: StripTape::default(),
        }
    }

    /// `saved_baud` counts only for a profile that has a choice of speed.
    pub fn with_saved(self, saved_baud: Option<u32>, white_tone: LedWhiteTone) -> Self {
        Self {
            baud: effective_serial_baud(Some(self.profile), saved_baud),
            white_tone,
            ..self
        }
    }

    pub fn on_tape(self, tape: StripTape) -> Self {
        Self { tape, ..self }
    }
}

impl Default for StripWire {
    fn default() -> Self {
        Self::of(FirmwareProfile::default(), LedChipType::default())
    }
}
