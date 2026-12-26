use crate::driver::{ms, Card, Duration, Seek, Usb, Wire};
use crate::kit::Kit;
use crate::light::Rgbx8;

/// The USB chips LumaSync's own firmware and Adalight sketches run behind, and all a serial port of the
/// app may be (`SUPPORTED_USB_DEVICE_ALLOWLIST`): this is the one list.
pub const BOARDS: &[Usb] = &[
    Usb::id(0x1A86, 0x7523),     // CH340 (WinChipHead)
    Usb::id(0x0403, 0x6001),     // FTDI FT232R
    Usb::id(0x10C4, 0xEA60),     // CP2102 (Silicon Labs)
    Usb::id(0x2341, 0x0043),     // Arduino Uno R3+
    Usb::id(0x2341, 0x0001),     // Arduino Uno (earlier USB ID)
    Usb::id(0x067B, 0x2303),     // PL2303 (Prolific Technology)
    Usb::id(0x1A86, 0x5523),     // CH341 (WinChipHead)
    Usb::id(0x10C4, 0xEA70),     // CP2105 (Silicon Labs)
    Usb::id(0x0403, 0x6014),     // FT232H (FTDI Hi-Speed Single-Channel)
    Usb::native(0x303A, 0x1001), // ESP32-S3, C3 and later, over their own USB
    Usb::id(0x1A86, 0x55D4),     // CH9102 (WinChipHead)
    Usb::native(0x2E8A, 0x000A), // Raspberry Pi Pico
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
