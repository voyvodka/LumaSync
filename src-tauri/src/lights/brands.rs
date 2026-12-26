//! The brands a light can be of: `lightBrands.json`, which the windows read too. Whether the app offers one
//! stands with its driver (`::lights::drivers`) and crosses as `offered`.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

const BRANDS_JSON: &str = include_str!("../../../src/shared/contracts/lightBrands.json");

static TABLE: LazyLock<BTreeMap<String, Entry>> = LazyLock::new(|| {
    serde_json::from_str(BRANDS_JSON).expect("lightBrands.json is checked by its tests")
});

#[derive(Deserialize)]
struct Entry {
    label: String,
}

/// `LightBrand`, by its name in the table. All but Hue have that name in the driver crate too.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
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

    /// Those a light can be added of. Hue has no driver in the crate and is always one.
    pub(super) fn offered() -> Vec<Self> {
        let of_the_crate = ::lights::drivers::BRANDS.iter();
        of_the_crate
            .filter(|brand| brand.enabled)
            .filter_map(|brand| Self::named(brand.card.brand))
            .chain([Self::HUE])
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use ::lights::driver::{Seek, Wire};
    use ::lights::drivers::BRANDS;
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

    #[test]
    fn a_brand_crosses_by_its_name_and_the_offered_ones_are_those_switched_on() {
        assert_eq!(json!(LightBrand::named("lg_monitor")), json!("lg_monitor"));
        assert_eq!(LightBrand::named("govee").unwrap().label(), "Govee");
        let offered = LightBrand::offered();
        assert!(offered.contains(&LightBrand::HUE));
        for brand in BRANDS {
            let named = LightBrand::named(brand.card.brand).unwrap();
            assert_eq!(offered.contains(&named), brand.enabled, "{named:?}");
        }
    }
}
