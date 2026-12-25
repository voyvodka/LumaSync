use super::lumasync::BOARDS;
use crate::driver::{ms, Card, Duration, Seek, Wire};
use crate::kit::Kit;
use crate::light::Rgbx8;

/// docs/architecture/light-brands/tpm2.md.
pub struct Tpm2;

impl Kit for Tpm2 {
    const CARD: Card = Card {
        brand: "tpm2",
        seek: Seek::Serial(BOARDS),
        wire: Wire::Serial { baud: 115_200 },
        answers: false,
        apart: ms(0),
    };
    const REFRESH: Duration = ms(500);

    fn pack(light: &[Rgbx8], _: f32, out: &mut Vec<u8>) {
        // WLED divides the two length bytes by three one by one. Unless three divides the high one it
        // counts an LED too few, and reads that LED's colours as commands: one of them changes the speed.
        // It may lose a black one.
        let spare = !(light.len() * 3 / 256).is_multiple_of(3);
        let len = 3 * (light.len() + usize::from(spare));
        out.extend([0xC9, 0xDA]);
        out.extend((len as u16).to_be_bytes());
        out.extend(light.iter().flat_map(Rgbx8::bytes));
        out.resize(4 + len, 0);
        out.push(0x36);
    }
}
