//! The brands a light can be of: `lightBrands.json`, which the windows read too. Whether the app offers one
//! stands with its driver (`::lights::drivers`) and crosses as `offered`.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use ::lights::driver::{Card, Seek, Wire};
use ::lights::drivers::BRANDS;
use serde::{Deserialize, Serialize};

use super::host::Place;
use super::saved::address;
use super::wire::{LightBrandOffer, LightSettings, LightVariant};
use crate::commands::local_outputs::ListedPort;

const BRANDS_JSON: &str = include_str!("../../../src/shared/contracts/lightBrands.json");

static TABLE: LazyLock<BTreeMap<String, Entry>> = LazyLock::new(|| {
    serde_json::from_str(BRANDS_JSON).expect("lightBrands.json is checked by its tests")
});

/// What the user has to do before a light of it can be added.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Way {
    Found,
    Setting,
    Button,
    Cable,
    Address,
}

#[derive(Deserialize)]
struct Entry {
    label: String,
    /// The firmwares people know it by, by what the user says of theirs.
    #[serde(default)]
    variants: BTreeMap<String, String>,
    way: Way,
    asks: Vec<String>,
    hardware: Vec<String>,
    /// One connection of it can have several lights.
    parts: bool,
}

/// `LightBrand`, by its name in the table. All but Hue have that name in the driver crate too.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(transparent)]
pub struct LightBrand(&'static str);

impl LightBrand {
    pub const LUMASYNC: Self = Self("lumasync");
    pub const ADALIGHT: Self = Self("adalight");
    pub const WLED: Self = Self("wled");
    pub const HUE: Self = Self("hue");

    pub fn named(name: &str) -> Option<Self> {
        let (name, _) = TABLE.get_key_value(name)?;
        Some(Self(name))
    }

    /// As its maker writes it, in every language.
    pub fn label(self) -> &'static str {
        TABLE.get(self.0).map_or(self.0, |entry| &entry.label)
    }

    /// The same, or the firmware the user said it runs.
    pub(super) fn maker(self, variant: Option<LightVariant>) -> &'static str {
        let named = TABLE.get(self.0).zip(variant);
        let named = named.and_then(|(entry, variant)| entry.variants.get(variant.name()));
        named.map_or(self.label(), |name| name)
    }

    pub fn name(self) -> &'static str {
        self.0
    }

    /// `None` for Hue, which has no driver in the crate.
    fn card(self) -> Option<&'static Card> {
        let brand = BRANDS.iter().find(|brand| brand.card.brand == self.0)?;
        Some(&brand.card)
    }

    /// The user has to say this of a light of the brand.
    pub(super) fn asks_for(self, setting: &str) -> bool {
        let entry = TABLE.get(self.0);
        entry.is_some_and(|entry| entry.asks.iter().any(|asks| asks == setting))
    }

    /// One question reaches every light of it, or the one at an address.
    pub(super) fn is_asked(self) -> bool {
        self.card()
            .is_some_and(|card| matches!(card.seek, Seek::Ask { .. }))
    }

    /// A search finds it by itself: by a question to everybody, by its name, or on this computer. WLED has a
    /// search of its own.
    pub(super) fn is_searched(self) -> bool {
        let seek = self.card().map(|card| card.seek);
        let finds = matches!(seek, Some(Seek::Ask { .. } | Seek::Mdns(_) | Seek::Here));
        finds && self != Self::WLED
    }

    /// A program on this computer: there is one of it, and it has no address.
    pub(super) fn is_here(self) -> bool {
        self.card()
            .is_some_and(|card| matches!(card.seek, Seek::Here))
    }

    /// Its address is the system's path to it, which says nothing to anybody.
    pub(super) fn is_hid(self) -> bool {
        self.card()
            .is_some_and(|card| matches!(card.seek, Seek::Hid(_)))
    }

    /// One connection can have several lights: headers, controllers.
    pub(super) fn has_parts(self) -> bool {
        TABLE.get(self.0).is_some_and(|entry| entry.parts)
    }

    /// Its lights take orders from whoever pressed a button on them, and give a key for it.
    pub(super) fn needs_a_key(self) -> bool {
        self != Self::HUE
            && TABLE
                .get(self.0)
                .is_some_and(|entry| entry.way == Way::Button)
    }

    /// What the user has to say before such a light can be reached, since it answers nothing.
    pub(super) fn lacks(self, said: LightSettings) -> Option<&'static str> {
        if self.card().is_none_or(|card| card.answers) {
            return None;
        }
        let settings = [("zones", said.zones), ("universe", said.universe)];
        let lacking = |(name, said): &(&str, Option<u16>)| self.asks_for(name) && said.is_none();
        settings.into_iter().find(lacking).map(|(name, _)| name)
    }

    /// It says when a picture has arrived.
    pub(super) fn answers(self) -> bool {
        self.card().is_some_and(|card| card.answers)
    }

    /// It can be told this of what is behind its controller.
    pub(super) fn takes_hardware(self, part: &str) -> bool {
        let entry = TABLE.get(self.0);
        entry.is_some_and(|entry| entry.hardware.iter().any(|takes| takes == part))
    }

    /// Every one there is, on this computer, in the order of the table.
    pub(super) fn all(offered: &[Self]) -> Vec<LightBrandOffer> {
        let offer = |(name, entry): (&'static String, &'static Entry)| LightBrandOffer {
            brand: Self(name),
            offered: offered.contains(&Self(name)),
            reachable: has_a_way_to(name, std::env::consts::OS),
            way: entry.way,
        };
        TABLE.iter().map(offer).collect()
    }

    /// It is on the network and says nothing to anybody, so it is taken as the user types it.
    pub(super) fn is_mute(self) -> bool {
        self.card()
            .is_some_and(|card| !card.answers && matches!(card.wire, Wire::Udp { .. }))
    }

    /// A board or a kit of this brand can be behind such a port.
    pub(super) fn can_be_on(self, port: &ListedPort) -> bool {
        let Some(Seek::Serial(ids)) = self.card().map(|card| card.seek) else {
            return false;
        };
        let Some(usb) = &port.usb else {
            return false;
        };
        ids.iter().any(|id| {
            let has_name = |name| port.product.as_deref() == Some(name);
            (id.vid, id.pid) == (usb.vid, usb.pid) && id.product.is_none_or(has_name)
        })
    }

    /// Where the host finds the light a row says is there. `None`: the row does not say it, or this build has no
    /// way to such a device.
    pub(super) fn place(self, saved: Option<&str>, has_usb: bool) -> Option<Place> {
        let ip = saved.and_then(address);
        match self.card()?.seek {
            Seek::Here => Some(Place::Here),
            // By its serial number a device is known under any name, so also without a name.
            Seek::Serial(_) if ip.is_none() && (saved.is_some() || has_usb) => {
                Some(Place::Port(saved.unwrap_or_default().to_string()))
            }
            Seek::Serial(_) => None,
            // Its address is the system's path to it, another one after each plug.
            Seek::Hid(_) => (ip.is_none() && (saved.is_some() || has_usb))
                .then(|| Place::Hid(saved.unwrap_or_default().to_string())),
            Seek::Ask { .. } | Seek::Mdns(_) | Seek::ByHand => ip.map(Place::Net),
        }
    }

    pub(super) fn is_on_a_cable(self) -> bool {
        self.card()
            .is_some_and(|card| matches!(card.wire, Wire::Serial { .. } | Wire::Hid { .. }))
    }

    /// Those a light can be added of, in the order of the crate, which is the order in which they are asked.
    /// Hue has no driver there and is always one.
    pub(super) fn offered() -> Vec<Self> {
        let of_the_crate = BRANDS.iter();
        of_the_crate
            .filter(|brand| brand.enabled && has_a_way_to(brand.card.brand, std::env::consts::OS))
            .filter_map(|brand| Self::named(brand.card.brand))
            .chain([Self::HUE])
            .collect()
    }
}

/// Linux drives a `lamp_array` itself, and gives no program its lamps. No Mac has a board of these makers.
fn has_a_way_to(brand: &str, system: &str) -> bool {
    !matches!(
        (brand, system),
        ("lamp_array", "linux") | ("asus" | "gigabyte" | "msi", "macos")
    )
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use serde_json::{json, Value};

    use super::*;

    fn table() -> Value {
        serde_json::from_str(BRANDS_JSON).unwrap()
    }

    #[test]
    fn the_table_has_the_brands_of_the_driver_crate_and_hue() {
        let table = table();
        let named: BTreeSet<&str> = table.as_object().unwrap().keys().map(|k| &**k).collect();
        let mut known: BTreeSet<&str> = BRANDS.iter().map(|brand| brand.card.brand).collect();
        assert!(known.insert("hue"), "Hue has a driver by now");
        assert_eq!(named, known);
        for brand in [
            LightBrand::LUMASYNC,
            LightBrand::ADALIGHT,
            LightBrand::WLED,
            LightBrand::HUE,
        ] {
            assert_eq!(LightBrand::named(brand.0), Some(brand));
        }
        assert_eq!(LightBrand::named("hologram"), None);
    }

    /// Found by a cable, over the network or inside the computer: the driver knows the first two.
    #[test]
    fn how_a_brand_is_reached_is_what_its_driver_does() {
        let table = table();
        for brand in BRANDS {
            let (card, entry) = (&brand.card, &table[brand.card.brand]);
            let by = entry["by"].as_str().unwrap();
            let fits = match (card.seek, card.wire) {
                (Seek::Here, _) => by == "computer",
                (_, Wire::Serial { .. }) => by == "usb",
                (_, Wire::Hid { .. }) => by == "usb" || by == "computer",
                _ => by == "network",
            };
            assert!(fits, "{}: {by}", card.brand);
            assert_eq!(entry["byAddress"], json!(by == "network"), "{}", card.brand);
            let typed = matches!(card.seek, Seek::ByHand);
            assert!(!typed || entry["way"] == "address", "{}", card.brand);
        }
    }

    /// What a brand can be told is what its driver reads of its setup, in the file of that name.
    #[test]
    fn a_brand_asks_for_what_its_driver_reads_and_for_nothing_else() {
        // Read, and not asked for: LED Setup counts these, a device says it, or the speed is the maker's.
        const NOT_ASKED: &[(&str, &str)] = &[
            ("lumasync", "zones"),
            ("lumasync", "serialBaud"),
            ("adalight", "zones"),
            ("wled", "zones"),
            ("wled", "variant"),
            ("skydimo", "serialBaud"),
            ("sp616e", "serialBaud"),
            ("beelight", "serialBaud"),
            ("robobloq_serial", "serialBaud"),
        ];
        let source = |name: &str| {
            let drivers = concat!(env!("CARGO_MANIFEST_DIR"), "/crates/lights/src/");
            std::fs::read_to_string(format!("{drivers}{name}.rs")).unwrap()
        };
        let kit = source("kit");
        let table = table();
        for brand in BRANDS {
            let name = brand.card.brand;
            let mut code = source(&format!("drivers/{name}"));
            let is_a_kit = code.contains("impl Kit for ");
            let carries_white = !is_a_kit || code.contains("const WHITE: bool = true;");
            if is_a_kit {
                code.push_str(&kit);
            }
            let white = code.contains("setup.white") && carries_white;
            let entry = &table[name];
            let has_parts = code.contains("    fn parts(");
            assert_eq!(entry["parts"], json!(has_parts), "{name}");
            let pairs = code.contains("    fn pair(");
            assert_eq!(entry["way"] == "button", pairs, "{name}");
            for (word, list, reads) in [
                ("zones", "asks", code.contains("setup.zones_by_hand()")),
                ("universe", "asks", code.contains("setup.universe")),
                ("variant", "asks", code.contains("setup.variant")),
                ("blend", "asks", code.contains("setup.blend")),
                ("colorOrder", "hardware", code.contains("setup.order")),
                ("serialBaud", "hardware", code.contains("setup.baud")),
                ("chipType", "hardware", white),
                ("whiteTone", "hardware", white),
            ] {
                let asks = entry[list].as_array().unwrap().contains(&json!(word));
                let expected = reads && !NOT_ASKED.contains(&(name, word));
                assert_eq!(asks, expected, "{name}: {word}");
            }
        }
    }

    #[test]
    fn a_brand_crosses_by_its_name_and_the_offered_ones_are_those_switched_on() {
        assert_eq!(json!(LightBrand::named("lg_monitor")), json!("lg_monitor"));
        assert_eq!(LightBrand::named("govee").unwrap().label(), "Govee");
        let offered = LightBrand::offered();
        assert!(offered.contains(&LightBrand::HUE));
        for brand in BRANDS {
            let named = LightBrand::named(brand.card.brand).unwrap();
            let is_offered = brand.enabled && has_a_way_to(brand.card.brand, std::env::consts::OS);
            assert_eq!(offered.contains(&named), is_offered, "{named:?}");
        }
        assert!(!has_a_way_to("lamp_array", "linux") && has_a_way_to("lamp_array", "windows"));
        assert!(has_a_way_to("nanoleaf_usb", "linux") && has_a_way_to("openrgb", "macos"));
        assert!(!has_a_way_to("asus", "macos") && has_a_way_to("asus", "linux"));
        let all = LightBrand::all(&offered);
        assert_eq!(all.len(), BRANDS.len() + 1);
        let ways = |way| {
            all.iter()
                .filter(move |one| one.way == way)
                .map(|one| one.brand.0)
        };
        assert_eq!(ways(Way::Button).collect::<Vec<_>>(), ["hue", "nanoleaf"]);
        assert_eq!(
            ways(Way::Address).collect::<Vec<_>>(),
            ["artnet", "ddp", "sacn"]
        );
        assert!(all.iter().all(|one| one.reachable || !one.offered));
    }
}
