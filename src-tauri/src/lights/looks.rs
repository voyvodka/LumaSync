//! What each light of another brand is, for what it takes of the picture: the user's word, then the device's, then what
//! its name or its maker's code means, as `src/features/looks/model` has it for the windows.
//! See docs/architecture/light-looks.md.

use std::collections::{BTreeMap, HashMap};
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
    codes: BTreeMap<String, HashMap<HueFixture, Vec<String>>>,
    devices: BTreeMap<String, HashMap<HueFixture, Vec<String>>>,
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

/// The models a device's one word covers: they say it closer, and never something else.
fn closer(said: HueFixture, model: HueFixture) -> bool {
    use HueFixture::{
        Gamepad, Keyboard, KeyboardCompact, Keypad, Laptop, PcShowcase, PcTower, Wheel,
    };
    matches!(
        (said, model),
        (Keyboard, KeyboardCompact | Keypad | Laptop)
            | (PcTower, PcShowcase | Laptop)
            | (Gamepad, Wheel)
    )
}

/// In lower case between single spaces, so that a word is found whole.
fn plain(text: &str) -> String {
    let letters = text.chars();
    let letters = letters.map(|letter| {
        if letter.is_alphanumeric() {
            letter
        } else {
            ' '
        }
    });
    let words: String = letters.collect();
    let words: Vec<String> = words.split_whitespace().map(str::to_lowercase).collect();
    format!(" {} ", words.join(" "))
}

/// What holds or charges a thing is not that thing.
fn fits(name: &str, look: HueFixture) -> bool {
    const HOLDERS: &[&str] = &[
        " dock ",
        " docking ",
        " stand ",
        " station ",
        " charger ",
        " charging ",
        " bungee ",
        " cradle ",
    ];
    look == HueFixture::HeadsetStand || !HOLDERS.iter().any(|word| name.contains(word))
}

/// The model of a peripheral in its name, the longest first. Two kinds of one name say nothing.
fn of_model(name: &str) -> Option<HueFixture> {
    let mut best: (usize, Option<HueFixture>) = (0, None);
    for (maker, looks) in &MODELS.devices {
        let has_maker = name.contains(&plain(maker));
        for (look, models) in looks.iter().filter(|(look, _)| fits(name, **look)) {
            for model in models {
                let mut own = plain(model);
                if model.ends_with('*') {
                    own.truncate(own.trim_end().len());
                }
                // Without a number, or long, it is anybody's.
                let is_own =
                    own.contains(|letter: char| letter.is_ascii_digit()) || own.trim().len() >= 9;
                if own.len() < best.0 || !name.contains(&own) || !(is_own || has_maker) {
                    continue;
                }
                let is_split = own.len() == best.0 && best.1 != Some(*look);
                best = (own.len(), (!is_split).then_some(*look));
            }
        }
    }
    best.1
}

/// The first of the plain words in its name. Those for peripherals count only where the device says its name itself.
fn of_word(name: &str, is_of_desk: bool) -> Option<HueFixture> {
    let says = |word: &String| name.contains(&plain(word));
    let mut words = MODELS.words.iter();
    let said = words.find(|(look, words)| {
        (is_of_desk || !look.is_device()) && fits(name, *look) && words.iter().any(says)
    });
    said.map(|(look, _)| *look)
}

fn of_code(brand: &str, model: Option<&str>, name: Option<&str>) -> Option<HueFixture> {
    let model = model.unwrap_or_default().to_lowercase();
    let name = plain(name.unwrap_or_default());
    let codes = MODELS.codes.get(brand)?.iter();
    let codes = codes.flat_map(|(look, codes)| codes.iter().map(move |code| (look, code)));
    let is_its = |code: &str| {
        let has = |what: fn(&char) -> bool| code.chars().any(|letter| what(&letter));
        if !has(|letter| !letter.is_ascii_digit()) {
            return model == code;
        }
        let is_a_name = has(char::is_ascii_digit) && has(char::is_ascii_alphabetic);
        model.starts_with(&code.to_lowercase()) || (is_a_name && name.contains(&plain(code)))
    };
    let mut its = codes.filter(|(_, code)| is_its(code));
    let first = its.next()?;
    let longest = |best: (_, &'static String), next: (_, &'static String)| match next.1.len()
        > best.1.len()
    {
        true => next,
        false => best,
    };
    Some(*its.fold(first, longest).0)
}

/// What a light is, and whether nothing but its brand says so.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Look {
    pub is: HueFixture,
    pub is_guess: bool,
}

/// `None` where only the brand says something and that is no device: the look it was put into the room as stands then.
pub(super) fn look_of(row: &BrandRow) -> Option<Look> {
    let sure = |is| Look {
        is,
        is_guess: false,
    };
    let SavedBrand::Known(brand) = &row.brand else {
        return row.look.map(sure);
    };
    let known = &row.known;
    let is_of_desk = matches!(brand.name(), "lamp_array" | "openrgb");
    let by_plug = || {
        let plug = row.usb.as_ref()?;
        let id = format!("{:04x}:{:04x}", plug.vid, plug.pid);
        MODELS.usb.get(&id).copied()
    };
    let texts = [known.model.as_deref(), known.name.as_deref()];
    let texts: Vec<String> = texts.into_iter().flatten().map(plain).collect();
    let by_model = || {
        texts
            .iter()
            .filter(|_| is_of_desk)
            .find_map(|text| of_model(text))
    };
    let by_word = || texts.iter().find_map(|text| of_word(text, is_of_desk));
    let model = || {
        by_plug()
            .or_else(|| of_code(brand.name(), known.model.as_deref(), known.name.as_deref()))
            .or_else(by_model)
            .or_else(by_word)
    };
    if let Some(look) = row.look {
        return Some(sure(look));
    }
    if let Some(said) = known.part_kind.map(of_kind) {
        return Some(sure(
            model().filter(|model| closer(said, *model)).unwrap_or(said),
        ));
    }
    model().map(sure).or(is_of_desk.then_some(Look {
        is: HueFixture::DeskDevice,
        is_guess: true,
    }))
}

/// By the light's id.
pub(crate) fn looks_in(state: &Map<String, Value>) -> BTreeMap<String, Look> {
    let rows = saved::read(state).brands;
    rows.iter()
        .filter_map(|row| Some((row.id.clone(), look_of(row)?)))
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// The page reads the same list. Where only the brand says something Rust says nothing.
    #[test]
    fn a_light_is_here_what_it_is_for_the_page() {
        let cases =
            include_str!("../../../src/shared/contracts/__tests__/fixtures/lightLooks.json");
        let cases: Vec<Value> = serde_json::from_str(cases).unwrap();
        let mut said = 0;
        for case in &cases {
            let known = json!({ "name": case["name"], "model": case["model"], "partKind": case["partKind"] });
            let row = json!({ "id": "a", "brand": case["brand"], "on": true, "known": known });
            let state = json!({ "lights": { "rows": [row] } });
            let look = looks_in(state.as_object().unwrap()).remove("a");
            let expected: HueFixture = serde_json::from_value(case["look"].clone()).unwrap();
            if let Some(look) = look {
                said += 1;
                assert_eq!(
                    json!([look.is, look.is_guess]),
                    json!([expected, case["isGuess"]]),
                    "{case}"
                );
            } else {
                assert!(!expected.is_device(), "{case}");
            }
        }
        assert!(said > cases.len() / 2);
    }
}
