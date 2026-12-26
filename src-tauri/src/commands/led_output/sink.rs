//! `SerialSink`: the `LedSink` the ambilight worker drives for a serial strip.

use super::correction::oklab::Oklab;
use super::correction::{ColorCorrectionConfig, EncoderPlan};
use super::encode::PacketEncoder;
use super::output_stage::Rounding;
use super::serial::{LedOutputBridge, PacketLeds, PortReach};
use super::strip_wire::StripWire;
use super::wire::LedColorOrder;
use crate::models::strip_tape::{StripRun, StripTape};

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
    // Its plan is never built per frame. A running sink is handed a new correction as a plan
    // already built, and its colour order is patched in place.
    encoder: PacketEncoder,
    tape: StripTape,
    reach: PortReach,
}

impl SerialSink {
    /// Create a sink using the default LumaSync v1 profile, default corrections,
    /// and default chip type (WS2812B GRB).
    ///
    /// Used by tests only — `#[cfg(test)]` keeps it out of the production binary.
    /// Production code uses `on_wire` to pass explicit settings.
    #[cfg(test)]
    pub fn new(bridge: LedOutputBridge, port_name: Option<String>, brightness: f32) -> Self {
        Self::on_wire(
            bridge,
            port_name,
            brightness,
            StripWire::default(),
            &ColorCorrectionConfig::default(),
        )
    }

    pub fn on_wire(
        bridge: LedOutputBridge,
        port_name: Option<String>,
        brightness: f32,
        wire: StripWire,
        corrections: &ColorCorrectionConfig,
    ) -> Self {
        let reach = port_name.as_deref().map(|port| bridge.reach(port));
        Self {
            bridge,
            port_name,
            brightness,
            tape: wire.tape,
            reach: reach.unwrap_or_default(),
            encoder: PacketEncoder::new(
                wire.profile,
                wire.chip,
                EncoderPlan::new(corrections).with_white_tone(wire.white_tone),
            ),
        }
    }

    /// How `send_light` settles what a byte cannot say. `Shared` unless told otherwise.
    pub(crate) fn rounding(mut self, rounding: Rounding) -> Self {
        self.encoder.stage.set_rounding(rounding);
        self
    }

    /// `OutputStage::set_uncounted`.
    pub(crate) fn uncounted(mut self, leds: Option<usize>) -> Self {
        self.encoder.stage.set_uncounted(leds);
        self
    }

    /// It shows what was drawn for it: an effect, a test. See `EncoderPlan::for_drawn`.
    pub(crate) fn drawn(mut self, drawn: bool) -> Self {
        let plan = self.encoder.stage.plan_mut();
        *plan = plan.clone().for_drawn(drawn);
        self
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
        self.encoder.stage.plan_mut().set_color_order(order);
    }

    /// Corrects as `corrected` does from the next frame on.
    pub fn follow(&mut self, corrected: &EncoderPlan) {
        self.encoder.stage.plan_mut().follow(corrected);
    }

    /// One frame of a picture in strip order; `saturation` is the mode's.
    pub(crate) fn send_light(&mut self, colours: &[Oklab], saturation: f32) -> Result<(), String> {
        let leds = self.leds(colours.len());
        let packet = self
            .encoder
            .light(colours, saturation, self.brightness, leds.sent);
        Self::write(&self.bridge, self.port_name.as_deref(), packet, leds)
    }

    /// For a frame of so many colours.
    fn leds(&self, colours: usize) -> PacketLeds {
        let lit = self.encoder.stage.lights(colours);
        self.reach
            .packet_for(StripRun::of(lit, self.tape, 0).length)
    }

    fn write(
        bridge: &LedOutputBridge,
        port: Option<&str>,
        packet: &[u8],
        leds: PacketLeds,
    ) -> Result<(), String> {
        let Some(port) = port else {
            return Ok(());
        };
        bridge
            .send_packet_to_port(port, packet, leds)
            .map_err(|e| e.as_reason())
    }

    #[cfg(test)]
    pub(super) fn plan(&self) -> &EncoderPlan {
        self.encoder.stage.plan()
    }
}

impl crate::commands::led_sink::LedSink for SerialSink {
    fn start(&mut self) -> Result<(), String> {
        // Its port is told its speed and opened before the run (`usb_output::open_all`).
        Ok(())
    }

    fn send_frame(&mut self, colors: &[[u8; 3]]) -> Result<(), String> {
        let leds = self.leds(colors.len());
        let packet = self.encoder.drawn(colors, self.brightness, leds.sent);
        Self::write(&self.bridge, self.port_name.as_deref(), packet, leds)
    }

    fn stop(&mut self) -> Result<(), String> {
        // Do NOT call `disconnect_session` here — reopening the port toggles
        // DTR and resets the MCU. See docs/architecture/device-output.md (DTR reset).
        Ok(())
    }
}
