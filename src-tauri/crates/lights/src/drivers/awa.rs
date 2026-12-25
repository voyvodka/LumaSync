use crate::driver::{ms, Card, Seek, Usb, Wire};
use crate::kit::{Hello, Kit, Said};
use crate::light::Rgbx8;

/// The HyperSerial firmwares. docs/architecture/light-brands/awa.md.
pub struct Awa;

/// A chip with USB of its own: its firmware reads nothing while DTR is low.
const fn native(vid: u16, pid: u16) -> Usb {
    Usb {
        dtr: true,
        ..Usb::id(vid, pid)
    }
}

impl Kit for Awa {
    const CARD: Card = Card {
        brand: "awa",
        seek: Seek::Serial(&[
            native(0x2E8A, 0x000A),
            native(0x2E8A, 0x0009),
            native(0x303A, 0x80C2),
            Usb::id(0x1A86, 0x7523),
            Usb::id(0x1A86, 0x55D4),
            Usb::id(0x10C4, 0xEA60),
        ]),
        wire: Wire::Serial { baud: 2_000_000 },
        answers: false,
        apart: ms(0),
    };
    /// The head of a frame with a check byte that cannot be right: the firmware takes it for a
    /// question.
    const HELLO: Option<Hello> = Some(Hello {
        ask: b"AwA\x2A\xA2\x15hyperhdr",
        read: |answer| {
            let is_ours = answer.windows(10).any(|text| text == b"Awa driver");
            is_ours.then(Said::default)
        },
    });

    /// It is built to take the next frame while it shows one.
    const DEAF: bool = false;

    /// Adalight's head with a `w`, and three sums over the colours. The firmware for strips with white
    /// LEDs works out the white by itself, from the same three bytes.
    fn pack(light: &[Rgbx8], _: f32, out: &mut Vec<u8>) {
        let [high, low] = (light.len().saturating_sub(1) as u16).to_be_bytes();
        out.extend([b'A', b'w', b'a', high, low, high ^ low ^ 0x55]);
        let (mut plain, mut twice, mut placed) = (0, 0, 0);
        for (place, byte) in light.iter().flat_map(Rgbx8::bytes).enumerate() {
            out.push(*byte);
            plain = (plain + u32::from(*byte)) % 255;
            twice = (twice + plain) % 255;
            placed = (placed + u32::from(*byte ^ place as u8)) % 255;
        }
        // An `A` here could be taken for the start of the next frame.
        let placed = if placed == u32::from(b'A') {
            0xAA
        } else {
            placed
        };
        out.extend([plain, twice, placed].map(|sum| sum as u8));
    }
}
