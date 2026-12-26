//! The packet encoders: LumaSync v1, Adalight and SK6812 RGBW framing over
//! pixels an `OutputStage` has already corrected and rounded.

use super::correction::oklab::Oklab;
use super::correction::EncoderPlan;
use super::output_stage::{OutputStage, Rounding};
use super::wire::{FirmwareProfile, LedChipType, LedColorOrder, WirePixelLayout};

/// One strip's framing and its last colour stage, with the packet they write into.
pub(super) struct PacketEncoder {
    profile: FirmwareProfile,
    layout: WirePixelLayout,
    pub(super) stage: OutputStage,
    packet: Vec<u8>,
}

impl PacketEncoder {
    pub(super) fn new(profile: FirmwareProfile, chip_type: LedChipType, plan: EncoderPlan) -> Self {
        let layout = WirePixelLayout::for_output(profile, chip_type);
        let white_led = layout == WirePixelLayout::Rgbw;
        Self {
            profile,
            layout,
            stage: OutputStage::new(plan, Rounding::Shared, white_led),
            packet: Vec::new(),
        }
    }

    /// The packet that shows `colours`, and black on every LED after them up to `length`.
    pub(super) fn light(
        &mut self,
        colours: &[Oklab],
        saturation: f32,
        brightness: f32,
        length: usize,
    ) -> &[u8] {
        let (brightness, in_pixels) = self.brightness_of(brightness);
        let order = self.stage.plan().color_order();
        let pixels = self.stage.render(colours, saturation, in_pixels);
        write_packet(
            &mut self.packet,
            self.profile,
            self.layout,
            order,
            brightness,
            pixels,
            length,
        );
        &self.packet
    }

    /// `light` of a picture given in codes, exactly as drawn.
    pub(super) fn drawn(&mut self, codes: &[[u8; 3]], brightness: f32, length: usize) -> &[u8] {
        let (brightness, in_pixels) = self.brightness_of(brightness);
        let order = self.stage.plan().color_order();
        let pixels = self.stage.render_drawn(codes, in_pixels);
        write_packet(
            &mut self.packet,
            self.profile,
            self.layout,
            order,
            brightness,
            pixels,
            length,
        );
        &self.packet
    }

    /// `drawn` of light that is worked out already. `uneven`: some of it is dimmer than the rest by a share of
    /// the brightness, and what a v1 firmware dims once more would be rounded twice, so the pixels take it all.
    fn lights(
        &mut self,
        lights: &[[f32; 3]],
        uneven: bool,
        brightness: f32,
        length: usize,
    ) -> &[u8] {
        let (brightness, in_pixels) = match uneven {
            true => (1.0, brightness.clamp(0.0, 1.0)),
            false => self.brightness_of(brightness),
        };
        let order = self.stage.plan().color_order();
        let pixels = self.stage.render_lights(lights, in_pixels);
        write_packet(
            &mut self.packet,
            self.profile,
            self.layout,
            order,
            brightness,
            pixels,
            length,
        );
        &self.packet
    }

    /// What the frame says, and what the pixels themselves are dimmed by. A LumaSync v1 frame carries its
    /// brightness and the firmware applies it; Adalight has no field for it, and the slider did nothing
    /// there until the host dimmed the pixels. The few steps an uncounted strip is sent are dimmed here
    /// too: the firmware would round most of them away.
    fn brightness_of(&self, brightness: f32) -> (f32, f32) {
        match self.profile {
            FirmwareProfile::LumaSyncV1 if self.stage.is_uncounted() => {
                (1.0, brightness.clamp(0.0, 1.0))
            }
            FirmwareProfile::LumaSyncV1 => (brightness, 1.0),
            FirmwareProfile::Adalight => (brightness, brightness.clamp(0.0, 1.0)),
        }
    }
}

fn write_packet(
    packet: &mut Vec<u8>,
    profile: FirmwareProfile,
    layout: WirePixelLayout,
    order: LedColorOrder,
    brightness: f32,
    pixels: &[[u8; 4]],
    length: usize,
) {
    let leds = pixels.len().max(length);
    let bytes_per_pixel = layout.bytes_per_pixel();
    packet.clear();
    packet.reserve(6 + leds * bytes_per_pixel);
    match profile {
        // `[0xAA 0x55] [brightness_u8] [led_count_u16_le] [pixels ...] [xor_checksum]`. The count is
        // of LEDs, not bytes, whatever a pixel takes.
        FirmwareProfile::LumaSyncV1 => {
            let count = u16::try_from(leds).unwrap_or(u16::MAX);
            packet.extend_from_slice(&[0xAA, 0x55]);
            packet.push((brightness.clamp(0.0, 1.0) * 255.0).floor() as u8);
            packet.extend_from_slice(&count.to_le_bytes());
        }
        // `"Ada" [HIGH(count-1)] [LOW(count-1)] [HIGH^LOW^0x55] [R G B ...]`
        FirmwareProfile::Adalight => {
            let count = u16::try_from(leds.saturating_sub(1)).unwrap_or(u16::MAX);
            let [high, low] = count.to_be_bytes();
            packet.extend_from_slice(&[0x41, 0x64, 0x61, high, low, high ^ low ^ 0x55]);
        }
    }
    for &[r, g, b, w] in pixels {
        packet.extend_from_slice(&order.permute([r, g, b]));
        if layout == WirePixelLayout::Rgbw {
            packet.push(w);
        }
    }
    let past_the_picture = (leds - pixels.len()) * bytes_per_pixel;
    packet.resize(packet.len() + past_the_picture, 0);
    if profile == FirmwareProfile::LumaSyncV1 {
        let checksum = packet.iter().fold(0_u8, |acc, byte| acc ^ byte);
        packet.push(checksum);
    }
}

/// One picture, given in codes, as one strip's packet: every byte the nearest to what was drawn.
/// Solid is written through here, and the worker's strips through the same encoder kept from frame to
/// frame. Black up to `length`.
pub fn encode_packet_for_output(
    profile: FirmwareProfile,
    chip_type: LedChipType,
    brightness: f32,
    rgb_triplets: &[[u8; 3]],
    plan: &EncoderPlan,
    length: usize,
) -> Vec<u8> {
    let mut encoder = PacketEncoder::new(profile, chip_type, plan.clone());
    encoder.drawn(rgb_triplets, brightness, length);
    encoder.packet
}

/// `encode_packet_for_output` for a strip in colours of its own: `lights` is each LED's corrected light, and
/// `uneven` says that some of it is dimmed already (`PacketEncoder::lights`).
pub fn encode_lights(
    profile: FirmwareProfile,
    chip_type: LedChipType,
    brightness: f32,
    (lights, uneven): (&[[f32; 3]], bool),
    plan: &EncoderPlan,
    length: usize,
) -> Vec<u8> {
    let mut encoder = PacketEncoder::new(profile, chip_type, plan.clone());
    encoder.lights(lights, uneven, brightness, length);
    encoder.packet
}

/// `encode_packet_for_output` for a strip nobody has counted: one colour for `leds` of them, black up to
/// `length`.
pub fn encode_uncounted(
    profile: FirmwareProfile,
    chip_type: LedChipType,
    brightness: f32,
    colour: [u8; 3],
    leds: usize,
    plan: &EncoderPlan,
    length: usize,
) -> Vec<u8> {
    let mut encoder = PacketEncoder::new(profile, chip_type, plan.clone());
    encoder.stage.set_uncounted(Some(leds));
    encoder.drawn(&[colour], brightness, length);
    encoder.packet
}

/// `encode_packet_for_output` by framing, for the tests that read one.
#[cfg(test)]
pub(super) mod by_name {
    use super::*;

    /// LumaSync v1 at default corrections.
    pub fn encode_led_packet(brightness: f32, codes: &[[u8; 3]]) -> Vec<u8> {
        encode_lumasync_v1_packet(brightness, codes, &EncoderPlan::default())
    }

    pub fn encode_lumasync_v1_packet(b: f32, codes: &[[u8; 3]], plan: &EncoderPlan) -> Vec<u8> {
        let (profile, chip) = (FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb);
        encode_packet_for_output(profile, chip, b, codes, plan, codes.len())
    }

    pub fn encode_adalight_packet(b: f32, codes: &[[u8; 3]], plan: &EncoderPlan) -> Vec<u8> {
        let (profile, chip) = (FirmwareProfile::Adalight, LedChipType::Ws2812bGrb);
        encode_packet_for_output(profile, chip, b, codes, plan, codes.len())
    }

    pub fn encode_sk6812_packet(b: f32, codes: &[[u8; 3]], plan: &EncoderPlan) -> Vec<u8> {
        let (profile, chip) = (FirmwareProfile::LumaSyncV1, LedChipType::Sk6812Rgbw);
        encode_packet_for_output(profile, chip, b, codes, plan, codes.len())
    }
}
