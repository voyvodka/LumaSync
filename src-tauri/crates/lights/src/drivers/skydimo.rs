use crate::driver::{ms, Card, Duration, Seek, Usb, Wire};
use crate::kit::{Hello, Kit, Said};
use crate::light::Rgbx8;

/// docs/architecture/light-brands/skydimo.md.
pub struct Skydimo;

/// How many LEDs each model has, by the maker's program. SK0410 is cut to length and not in it.
#[rustfmt::skip]
const MODELS: [(&str, u16); 41] = [
    ("SK0121", 51), ("SK0124", 54), ("SK0127", 65), ("SK0132", 77), ("SK0134", 71), ("SK0149", 107),
    ("SK0201", 40), ("SK0202", 60), ("SK0204", 50), ("SK0402", 72), ("SK0403", 96), ("SK0404", 144),
    ("SK0801", 2), ("SK0802", 18), ("SK0803", 10), ("SK0901", 14), ("SK0E01", 16), ("SK0F01", 58),
    ("SK0F02", 50), ("SK0H01", 2), ("SK0H02", 4), ("SK0K01", 120), ("SK0K02", 15), ("SK0L21", 76),
    ("SK0L24", 80), ("SK0L27", 96), ("SK0L32", 114), ("SK0L34", 112), ("SK0M01", 24), ("SK0N01", 256),
    ("SK0N02", 1024), ("SK0N03", 253), ("SK0S01", 32), ("SKA124", 70), ("SKA127", 81), ("SKA132", 95),
    ("SKA134", 93), ("SKB124", 104), ("SKB127", 122), ("SKB132", 138), ("SKB134", 142),
];

impl Kit for Skydimo {
    const CARD: Card = Card {
        brand: "skydimo",
        seek: Seek::Serial(&[Usb::id(0x1A86, 0x7523)]),
        wire: Wire::Serial { baud: 115_200 },
        answers: false,
        apart: ms(0),
    };
    /// The vendor's own interval; the strip goes dark after about 4 s.
    const REFRESH: Duration = ms(250);
    const HELLO: Option<Hello> = Some(Hello {
        ask: b"Moni-A",
        read: |answer| {
            // Raw bytes follow the comma.
            let model = answer.split(|byte| *byte == b',').next()?;
            let model = std::str::from_utf8(model).ok()?;
            let model = Some(model).filter(|model| model.starts_with("SK") && model.len() <= 8)?;
            let known = MODELS.iter().find(|(name, _)| *name == model);
            Some(Said {
                model: Some(model.to_owned()),
                zones: known.map(|(_, zones)| *zones),
            })
        },
    });

    /// Adalight's shape with the count itself, not one less, and no checksum.
    fn pack(light: &[Rgbx8], _: f32, out: &mut Vec<u8>) {
        out.extend(b"Ada\0");
        out.extend((light.len() as u16).to_be_bytes());
        out.extend(light.iter().flat_map(Rgbx8::bytes));
    }
}
