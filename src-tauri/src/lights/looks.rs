//! What each light of another brand is, for what it takes of the picture: the user's word, then the device's, then what
//! its name or its maker's code means, as `src/features/looks/model` has it for the windows.
//! docs/architecture/light-looks.md

use std::collections::BTreeMap;
use std::sync::LazyLock;

use serde::Deserialize;
use serde_json::{Map, Value};

use super::brand_rows::{BrandRow, SavedBrand};
use super::saved;
use super::wire::LightPartKind;
use crate::models::room_map::HueFixture;

#[derive(Deserialize)]
struct Models {
    usb: BTreeMap<String, HueFixture>,
    codes: BTreeMap<String, BTreeMap<String, Vec<String>>>,
    words: Vec<(HueFixture, Vec<String>)>,
}

static MODELS: LazyLock<Models> = LazyLock::new(|| {
    let json = include_str!("../../../src/shared/contracts/deviceModels.json");
    serde_json::from_str(json).expect("deviceModels.json is checked by its test")
});

fn of_kind(kind: LightPartKind) -> HueFixture {
    match kind {
        LightPartKind::Keyboard => HueFixture::Keyboard,
        LightPartKind::Mouse => HueFixture::Mouse,
        LightPartKind::MousePad => HueFixture::MousePad,
        LightPartKind::Headset => HueFixture::Headset,
        LightPartKind::HeadsetStand => HueFixture::HeadsetStand,
        LightPartKind::Gamepad => HueFixture::Gamepad,
        LightPartKind::Speakers => HueFixture::Speakers,
        LightPartKind::Microphone => HueFixture::Microphone,
        LightPartKind::GraphicsCard
        | LightPartKind::Memory
        | LightPartKind::Motherboard
        | LightPartKind::Case => HueFixture::PcTower,
    }
}

/// The first of the plain words in its name.
fn of_word(name: &str) -> Option<HueFixture> {
    let name: String = name
        .chars()
        .map(|letter| {
            if letter.is_alphanumeric() {
                letter
            } else {
                ' '
            }
        })
        .collect();
    let words: Vec<String> = name.split_whitespace().map(str::to_lowercase).collect();
    let name = format!(" {} ", words.join(" "));
    let said = MODELS.words.iter().find(|(_, words)| {
        let mut words = words.iter();
        words.any(|word| name.contains(&format!(" {word} ")))
    });
    said.map(|(look, _)| *look)
}

fn of_code(brand: &str, model: &str) -> Option<HueFixture> {
    let model = model.to_lowercase();
    let codes = MODELS.codes.get(brand)?.iter();
    let codes = codes.flat_map(|(look, codes)| codes.iter().map(move |code| (look, code)));
    let is_its = |code: &str| match code.bytes().all(|byte| byte.is_ascii_digit()) {
        true => model == code,
        false => model.starts_with(&code.to_lowercase()),
    };
    let (look, _) = codes
        .filter(|(_, code)| is_its(code))
        .max_by_key(|(_, code)| code.len())?;
    serde_json::from_value(look.as_str().into()).ok()
}

/// `None` where only the brand says something: the look it was put into the room as stands then. A peripheral's model is
/// not looked up, since every device takes the same.
pub(super) fn look_of(row: &BrandRow) -> Option<HueFixture> {
    let SavedBrand::Known(brand) = &row.brand else {
        return row.look;
    };
    let known = &row.known;
    let by_plug = || {
        let plug = row.usb.as_ref()?;
        let id = format!("{:04x}:{:04x}", plug.vid, plug.pid);
        MODELS.usb.get(&id).copied()
    };
    let by_name = || match brand.name() {
        "lamp_array" | "openrgb" => {
            let word = known.name.as_deref().and_then(of_word);
            Some(word.unwrap_or(HueFixture::DeskDevice))
        }
        "asus" | "gigabyte" | "msi" => Some(HueFixture::PcTower),
        name => of_code(name, known.model.as_deref()?),
    };
    row.look
        .or_else(|| known.part_kind.map(of_kind))
        .or_else(by_plug)
        .or_else(by_name)
}

/// By the light's id.
pub(crate) fn looks_in(state: &Map<String, Value>) -> BTreeMap<String, HueFixture> {
    let rows = saved::read(state).brands;
    rows.iter()
        .filter_map(|row| Some((row.id.clone(), look_of(row)?)))
        .collect()
}
