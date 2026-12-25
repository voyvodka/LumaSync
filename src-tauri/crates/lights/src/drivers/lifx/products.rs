//! What a product number stands for: every number of the vendor's registry of December 2026.
use crate::driver::{Outcome, Trouble};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Bulb,
    /// White LEDs only.
    White,
    /// `slow`: Neon, said to want few pictures.
    Strip {
        slow: bool,
    },
    /// Takes all its zones in one message only from firmware 2.77 on.
    OldStrip,
    Matrix(Face),
}

/// What a matrix does not say itself.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Face {
    /// Cells without an LED, in the order of the wire.
    pub unlit: &'static [usize],
    pub turns: Turns,
    /// From one cell to the next.
    pub millimetres: f32,
    /// Its first row is one lamp.
    pub tip: bool,
}

/// What its sense of gravity means. The others have none, or nobody knows how to read it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Turns {
    No,
    Tile,
    Luna,
}

impl Face {
    pub const PLAIN: Self = Self {
        unlit: &[],
        turns: Turns::No,
        millimetres: 20.0,
        tip: false,
    };
    const TILE: Self = Self {
        turns: Turns::Tile,
        millimetres: 25.0,
        ..Self::PLAIN
    };
    const CANDLE: Self = Self {
        unlit: &[1, 2, 3, 4],
        tip: true,
        ..Self::PLAIN
    };
    const TUBE: Self = Self {
        unlit: &[2, 3, 4],
        ..Self::PLAIN
    };
    /// Both are round at the corners. The last cell is the lamp that shines up.
    const CEILING: Self = Self {
        unlit: &[0, 1, 6, 7, 56, 57, 62],
        millimetres: 41.0,
        ..Self::PLAIN
    };
    const LONG_CEILING: Self = Self {
        unlit: &[0, 1, 14, 15, 112, 113, 126],
        ..Self::CEILING
    };
    const LUNA: Self = Self {
        unlit: &[0, 6, 28, 34],
        turns: Turns::Luna,
        ..Self::PLAIN
    };
    const MIRROR: Self = Self {
        unlit: &[1, 3],
        ..Self::PLAIN
    };
}

/// `None`: newer than this list.
pub fn kind(product: u32) -> Outcome<Option<Kind>> {
    Ok(Some(match product {
        1..=3 | 14 | 15 | 20..=30 | 33 | 36 | 37 | 40 | 43..=46 | 49 | 52 | 53 | 59 | 62..=65 => {
            Kind::Bulb
        }
        72 | 90..=94 | 97..=99 | 109..=112 | 121..=124 | 129 | 130 | 135 | 136 | 153..=156 => {
            Kind::Bulb
        }
        163..=170 | 175 | 178..=182 | 187 | 188 | 191 | 192 | 223..=225 | 259..=262 => Kind::Bulb,
        269..=274 | 280..=283 | 317 | 318 => Kind::Bulb,

        10..=13 | 18 | 19 | 39 | 50 | 51 | 54 | 60 | 61 | 66 | 67 | 81 | 82 | 85..=88 | 96 => {
            Kind::White
        }
        100..=102 | 113 | 114 | 125..=128 | 131..=134 => Kind::White,

        // The first strip takes a message for each run of one colour, too many for a moving picture.
        31 => return Err(Trouble::Unsupported),
        32 | 38 => Kind::OldStrip,
        141 | 142 | 151 | 152 | 161 | 162 | 205 | 206 => Kind::Strip { slow: true },
        56 | 117..=120 | 143 | 144 | 203 | 204 | 207 | 208 | 211 | 213 | 214 | 279 | 300 => {
            Kind::Strip { slow: false }
        }

        55 => Kind::Matrix(Face::TILE),
        57 | 68 | 137 | 138 | 185 | 186 | 215 | 216 => Kind::Matrix(Face::CANDLE),
        217 | 218 => Kind::Matrix(Face::TUBE),
        176 | 177 | 265 | 266 => Kind::Matrix(Face::CEILING),
        201 | 202 => Kind::Matrix(Face::LONG_CEILING),
        219 | 220 | 275 | 276 => Kind::Matrix(Face::LUNA),
        267 | 268 => Kind::Matrix(Face::MIRROR),
        171..=174 | 221 | 222 | 229 | 263 | 264 => Kind::Matrix(Face::PLAIN),

        // Wall switches.
        70 | 71 | 84 | 89 | 115 | 116 | 226 => return Err(Trouble::Unsupported),
        _ => return Ok(None),
    }))
}
