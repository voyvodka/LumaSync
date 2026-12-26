//! LED wire-protocol encoding (LumaSync v1 / Adalight, WS2812B / SK6812) and
//! the serial-backed `LedSink` that writes the resulting packets over USB.
//!
//! This file is the façade; the code lives in the submodules below and the
//! paths the rest of the crate uses are re-exported here.
//!
//! - `wire` — framing profile, chip type, colour order, pixel layout, link budget
//! - `correction` — correction settings, the gamma/Kelvin/saturation stages
//!   and `EncoderPlan`
//! - `encode` — the packet encoders
//! - `output_stage` — from light to what one output takes
//! - `serial` — the coded error, the writer thread, the sender and the bridge
//! - `sink` — `SerialSink`
//! - `strip_wire` — what one strip needs of all of these, as one value

pub(crate) mod correction;
pub(crate) mod encode;
pub(crate) mod output_stage;
pub(crate) mod serial;
pub(crate) mod sink;
pub(crate) mod strip_wire;
pub(crate) mod wire;

pub(crate) use correction::white_led_light;
pub use correction::{
    apply_color_correction_rgb, kelvin_to_rgb_multipliers, scale_brightness, ColorCorrectionConfig,
    EncoderPlan,
};
pub use encode::{encode_lights, encode_packet_for_output, encode_uncounted};
pub use output_stage::white_of_uncounted;
pub use serial::LedOutputBridge;
pub use sink::SerialSink;
pub use strip_wire::StripWire;
pub use wire::{
    derive_base_interval_ms_for, frame_wire_bytes, frame_wire_time_ms, link_max_fps, link_pacing,
    FirmwareProfile, LedChipType, LedColorOrder, LedWhiteTone, WirePixelLayout,
    DEFAULT_SERIAL_BAUD, SERIAL_BAUD_RATES,
};

#[cfg(test)]
pub(crate) use correction::gamma_lut_builds_on_this_thread;
#[cfg(test)]
pub(crate) use serial::LedPacketSender;
pub(crate) use serial::{Late, LedOutputError, NotSent, PacketLeds, PortPacket, PortReach};
#[cfg(test)]
pub(crate) use wire::{wire_duration, LED_FRAME_HEADER_BYTES};

#[cfg(test)]
mod test_support;

#[cfg(test)]
mod correction_tests;

#[cfg(test)]
mod driver_frames_tests;

#[cfg(test)]
mod encode_tests;

#[cfg(test)]
mod serial_tests;

#[cfg(test)]
mod sink_tests;

#[cfg(test)]
mod wire_tests;

/// Review item 27 folded three saturation copies, three brightness copies and
/// a per-pixel Kelvin into `EncoderPlan`. These hold every strip-side output to
/// the code it replaced, copied here verbatim, byte for byte.
#[cfg(test)]
mod colour_pipeline_equivalence;
