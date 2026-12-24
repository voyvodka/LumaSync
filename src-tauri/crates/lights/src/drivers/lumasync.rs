use crate::driver::{ms, Card, Duration, Seek, Usb, Wire};
use crate::kit::Kit;
use crate::light::Rgbx8;

/// The USB chips LumaSync's own firmware and Adalight sketches run behind.
pub(super) const BOARDS: &[Usb] = &[
    Usb::id(0x1A86, 0x7523),
    Usb::id(0x0403, 0x6001),
    Usb::id(0x10C4, 0xEA60),
    Usb::id(0x2341, 0x0043),
    Usb::id(0x2341, 0x0001),
    Usb::id(0x067B, 0x2303),
    Usb::id(0x1A86, 0x5523),
    Usb::id(0x10C4, 0xEA70),
    Usb::id(0x0403, 0x6014),
];

/// docs/architecture/serial-protocol.md.
pub struct LumaSync;

impl Kit for LumaSync {
    const CARD: Card = Card {
        brand: "lumasync",
        seek: Seek::Serial(BOARDS),
        wire: Wire::Serial { baud: 115_200 },
        answers: false,
        apart: ms(0),
    };
    const REFRESH: Duration = ms(500);
    const LEVEL_APART: bool = true;
    const WHITE: bool = true;

    fn pack(light: &[Rgbx8], level: f32, out: &mut Vec<u8>) {
        out.extend([0xAA, 0x55, (level.clamp(0.0, 1.0) * 255.0).floor() as u8]);
        out.extend((light.len() as u16).to_le_bytes());
        out.extend(light.iter().flat_map(Rgbx8::bytes));
        out.push(out.iter().fold(0, |sum, byte| sum ^ byte));
    }
}
