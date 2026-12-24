//! `SerialSink`: the `LedSink` the ambilight worker drives for a serial strip.

#[cfg(test)]
use super::correction::GammaLuts;
use super::correction::{ColorCorrectionConfig, EncoderPlan};
use super::encode::encode_packet_for_output;
use super::serial::LedOutputBridge;
use super::strip_wire::StripWire;
use super::wire::LedColorOrder;

// ---------------------------------------------------------------------------
// SerialSink — `LedSink` implementation backed by `LedOutputBridge`
//
// Wire format is preserved exactly unless the user explicitly changes the
// Firmware Profile setting. Never change the wire format silently.
// ---------------------------------------------------------------------------

/// A `LedSink` implementation that encodes frames and writes them to a serial
/// port via `LedOutputBridge`. Supports both LumaSync v1 and Adalight profiles,
/// and WS2812B (3-byte) or SK6812 RGBW (4-byte) chip encodings.
///
/// Used as the production USB output sink in the ambilight worker (v1.4+).
/// The ambilight worker holds a concrete `SerialSink` and calls `set_brightness`
/// each iteration so the live-brightness atomic stays in sync without circular
/// module dependencies.
pub struct SerialSink {
    bridge: LedOutputBridge,
    port_name: Option<String>,
    brightness: f32,
    wire: StripWire,
    // Never built per frame. A running sink is handed a new correction as a plan
    // already built, and its colour order is patched in place.
    plan: EncoderPlan,
}

impl SerialSink {
    /// Create a sink using the default LumaSync v1 profile, default corrections,
    /// and default chip type (WS2812B GRB).
    ///
    /// Used by tests only — `#[cfg(test)]` keeps it out of the production binary.
    /// Production code uses `on_wire` to pass explicit settings.
    #[cfg(test)]
    pub fn new(bridge: LedOutputBridge, port_name: Option<String>, brightness: f32) -> Self {
        Self {
            bridge,
            port_name,
            brightness,
            wire: StripWire::default(),
            plan: EncoderPlan::default(),
        }
    }

    pub fn on_wire(
        bridge: LedOutputBridge,
        port_name: Option<String>,
        brightness: f32,
        wire: StripWire,
        corrections: &ColorCorrectionConfig,
    ) -> Self {
        Self {
            bridge,
            port_name,
            brightness,
            wire,
            plan: EncoderPlan::new(corrections),
        }
    }

    /// Update brightness without stopping the sink.
    ///
    /// Called by the ambilight worker each iteration to keep the sink in sync
    /// with the live `AmbilightLiveSettings` atomic.
    pub fn set_brightness(&mut self, brightness: f32) {
        self.brightness = brightness.clamp(0.0, 1.0);
    }

    /// When the last byte of the newest packet is out, once the writer knows.
    pub fn last_byte_at(&self) -> Option<std::time::Instant> {
        self.bridge.last_byte_at(self.port_name.as_deref()?)
    }

    /// Retune the colour order in place, next to `set_brightness`.
    pub fn set_color_order(&mut self, order: LedColorOrder) {
        self.plan.set_color_order(order);
    }

    /// Corrects as `corrected` does from the next frame on.
    pub fn follow(&mut self, corrected: &EncoderPlan) {
        self.plan.follow(corrected);
    }

    #[cfg(test)]
    pub(super) fn plan_luts_ptr(&self) -> *const GammaLuts {
        self.plan.luts_ptr()
    }
}

impl crate::commands::led_sink::LedSink for SerialSink {
    fn start(&mut self) -> Result<(), String> {
        if let Some(port) = self.port_name.as_deref() {
            self.bridge.set_speed(port, self.wire.baud);
        }
        Ok(())
    }

    fn send_frame(&mut self, colors: &[[u8; 3]]) -> Result<(), String> {
        let Some(port) = self.port_name.as_deref() else {
            return Ok(());
        };

        let packet = encode_packet_for_output(
            self.wire.profile,
            self.wire.chip,
            self.brightness,
            colors,
            &self.plan,
        );

        self.bridge
            .send_packet_to_port(port, &packet)
            .map_err(|e| e.as_reason())
    }

    fn stop(&mut self) -> Result<(), String> {
        // Do NOT call `disconnect_session` here — reopening the port toggles
        // DTR and resets the MCU. See docs/architecture/device-output.md (DTR reset).
        Ok(())
    }
}
