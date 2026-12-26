//! The serial send budget and the adaptive send gate, away from any worker.

use super::pacing::{AmbilightWorkerQualityState, SerialSendBudget};
use crate::commands::led_output::{
    link_pacing, FirmwareProfile, LedChipType, LedWhiteTone, StripWire, SERIAL_BAUD_RATES,
};
// -----------------------------------------------------------------------
// SerialSendBudget — the clamp to the link
// -----------------------------------------------------------------------

/// The worker's interval and the writer's wait are one number: a hair faster than
/// the writer, and every packet waits longer for it than the last.
#[test]
fn send_budget_never_sends_faster_than_the_writer_writes() {
    let v1 = [LedChipType::Ws2812bGrb, LedChipType::Sk6812Rgbw]
        .map(|chip| StripWire::of(FirmwareProfile::LumaSyncV1, chip));
    let adalight = SERIAL_BAUD_RATES.map(|baud| {
        StripWire::of(FirmwareProfile::Adalight, LedChipType::Ws2812bGrb)
            .with_saved(Some(baud), LedWhiteTone::default())
    });
    for leds in [1u16, 30, 60, 100, 200, 320, 1000, 4000] {
        for wire in v1.into_iter().chain(adalight) {
            let budget = SerialSendBudget::for_strip(leds, wire);
            let config = budget.into_quality_config();
            let controller = AmbilightWorkerQualityState::new(config.clone());
            let interval = controller.current_send_interval();
            let pace = link_pacing(budget.bytes_per_frame, wire.baud);
            assert!(
                interval >= pace,
                "leds={leds} {wire:?}: {interval:?} is below the writer's {pace:?}",
            );
            assert!(
                config.max_interval_ms >= config.min_interval_ms,
                "leds={leds} {wire:?}: max cap must never sit below the wire floor",
            );
        }
    }
}
