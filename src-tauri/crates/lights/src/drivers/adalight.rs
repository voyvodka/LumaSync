use super::lumasync::BOARDS;
use crate::driver::{ms, Card, Duration, Seek, Wire};
use crate::kit::Kit;
use crate::light::Rgbx8;

/// docs/architecture/light-brands/adalight.md.
pub struct Adalight;

impl Kit for Adalight {
    const CARD: Card = Card {
        brand: "adalight",
        seek: Seek::Serial(BOARDS),
        wire: Wire::Serial { baud: 115_200 },
        answers: false,
        apart: ms(0),
    };
    const REFRESH: Duration = ms(500);

    fn pack(light: &[Rgbx8], _: f32, out: &mut Vec<u8>) {
        let [high, low] = (light.len().saturating_sub(1) as u16).to_be_bytes();
        out.extend([b'A', b'd', b'a', high, low, high ^ low ^ 0x55]);
        out.extend(light.iter().flat_map(Rgbx8::bytes));
    }
}
