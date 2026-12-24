use crate::driver::{ms, Card, Duration, Seek, Usb, Wire};
use crate::kit::Kit;
use crate::light::Rgbx8;

/// Not offered until somebody has tried one. docs/architecture/light-brands/sp616e.md.
pub struct Sp616e;

const END: u8 = 0xFF;

impl Kit for Sp616e {
    const CARD: Card = Card {
        brand: "sp616e",
        seek: Seek::Serial(&[Usb::id(0x1A86, 0x7523)]),
        wire: Wire::Serial { baud: 115_200 },
        answers: false,
        apart: ms(0),
    };
    const REFRESH: Duration = ms(500);
    /// A colour byte must not look like the end of the frame.
    const TOP: u8 = END - 1;

    fn pack(light: &[Rgbx8], _: f32, out: &mut Vec<u8>) {
        out.extend(light.iter().flat_map(Rgbx8::bytes));
        out.push(END);
    }
}
