//! The menu's words. The page owns the languages and hands them over; the last ones are kept, so a
//! start that shows no window speaks the user's language before the page is there.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// What a first start says before any page has spoken: `trayTexts` in English, which
/// `trayTexts.test.ts` holds it to.
const FALLBACK_JSON: &str = include_str!("../../../src/shared/contracts/trayTextsFallback.json");

/// `TrayTexts` in `src/shared/contracts/shell.ts`.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayTexts {
    pub open_settings: String,
    pub open_update: String,
    pub turn_off: String,
    pub turn_on: String,
    pub ambilight: String,
    pub solid_color: String,
    pub effect: String,
    pub named: String,
    pub scenes: String,
    pub brightness: String,
    pub percent: String,
    pub show_led_preview: String,
    pub close_overlays: String,
    pub quit: String,
    pub tooltip: String,
    pub tooltip_for_app: String,
    pub tooltip_off: String,
    pub tooltip_picture: String,
    /// The line that says what is wrong, and where a press on it leads.
    pub trouble_line: String,
    pub light_trouble: String,
    pub leds_needed: String,
    pub capture_stopped: String,
    pub several_troubles: String,
    pub screen_awaited: String,
    pub no_light: String,
    pub to_device: String,
    pub to_lights: String,
    pub to_setup: String,
    pub choose_screen: String,
    pub add_light: String,
    pub tooltip_trouble: String,
    pub dark_title: String,
    pub dark_body: String,
    pub strip: String,
    pub wled: String,
    pub hue: String,
    pub light_words: BTreeMap<String, String>,
    pub white: String,
    pub colours: BTreeMap<String, String>,
    pub effects: BTreeMap<String, String>,
}

impl Default for TrayTexts {
    fn default() -> Self {
        serde_json::from_str(FALLBACK_JSON).expect("trayTextsFallback.json is checked by its tests")
    }
}

impl TrayTexts {
    /// As an earlier run kept them. A word this build has and that one had not is in English until
    /// the page speaks.
    pub(crate) fn from_kept(kept: &Map<String, Value>) -> Option<Self> {
        let mut texts: Map<String, Value> = serde_json::from_str(FALLBACK_JSON).ok()?;
        texts.extend(kept.clone());
        serde_json::from_value(Value::Object(texts)).ok()
    }
}

/// Longer than the names the app takes (`SCENE_LIMITS.nameMaxCodePoints`) only by hand.
const NAME_MAX: usize = 40;

/// `template` with its `{{key}}` filled. A value is put in as it is, whatever it looks like.
pub(super) fn fill(template: &str, key: &str, value: &str) -> String {
    template.replace(&format!("{{{{{key}}}}}"), value)
}

/// `text` as one line of a native menu: `&` would underline the next letter, a tab start the shortcut
/// column, a line break or a change of direction run into the lines around it.
pub(super) fn menu_line(text: &str) -> String {
    let mut line = String::with_capacity(text.len());
    for word in text
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|word| !word.is_empty())
    {
        if !line.is_empty() {
            line.push(' ');
        }
        for c in word.chars() {
            match c {
                '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' => {}
                '&' => line.push_str("&&"),
                c => line.push(c),
            }
        }
    }
    line
}

/// A name the user gave, cut where it would widen the whole menu.
pub(super) fn short_name(name: &str) -> String {
    let mut chars = name.trim().chars();
    let kept: String = chars.by_ref().take(NAME_MAX).collect();
    match chars.next() {
        Some(_) => format!("{}…", kept.trim_end()),
        None => kept,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_kept_language_speaks_and_only_a_new_word_falls_back() {
        let kept = json!({ "turnOff": "Işıkları Kapat", "colours": { "orange": "Turuncu" } });
        let texts = TrayTexts::from_kept(kept.as_object().unwrap()).expect("reads");
        assert_eq!(texts.turn_off, "Işıkları Kapat");
        assert_eq!(texts.colours["orange"], "Turuncu");
        assert_eq!(texts.turn_on, TrayTexts::default().turn_on);

        let broken = json!({ "turnOff": 3 });
        assert_eq!(TrayTexts::from_kept(broken.as_object().unwrap()), None);
    }

    #[test]
    fn whatever_the_text_holds_it_stays_one_line_with_its_own_letters() {
        assert_eq!(menu_line("Film & Dizi"), "Film && Dizi");
        assert_eq!(menu_line("a\tCtrl+Q\r\nb\u{0}c"), "a Ctrl+Q b c");
        assert_eq!(menu_line("  \u{202e}gece\u{202c}  "), "gece");
        assert_eq!(menu_line("Çalışma 🎬"), "Çalışma 🎬");
    }

    #[test]
    fn a_long_name_is_cut_between_letters() {
        assert_eq!(short_name(" Film "), "Film");
        let long = "ş".repeat(NAME_MAX);
        assert_eq!(short_name(&long), long);
        assert_eq!(short_name(&format!("{long}ş")), format!("{long}…"));
    }

    #[test]
    fn a_value_that_looks_like_a_place_to_fill_is_only_text() {
        let named = fill("{{mode}} ({{name}})", "mode", "Efekt");
        assert_eq!(fill(&named, "name", "{{mode}}"), "Efekt ({{mode}})");
    }
}
