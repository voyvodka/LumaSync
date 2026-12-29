//! The rules as the settings hold them: `appRules` and `fullScreenRule` in `ShellState`. A window
//! writes them, Rust only reads. An entry this build cannot use stays in the file as it is.

use std::collections::HashSet;

use serde_json::{Map, Value};

use super::key::AppKey;
use crate::commands::lighting_mode::LightingModeKind;

/// `AppLight` in `src/shared/contracts/appLight.ts`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AppLight {
    /// The id of one of the user's scenes.
    Scene(String),
    /// A mode as it was last set, or `Off`.
    Kind(LightingModeKind),
}

/// `StoredAppRule` in the same contract, without the app's name: Rust has no use for it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppRule {
    pub id: String,
    pub key: AppKey,
    /// `None` until the user picks another: its scene is gone, or a newer build knows its kind.
    pub light: Option<AppLight>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AppRules {
    pub listed: Vec<AppRule>,
    /// The light of any other app in full screen.
    pub full_screen: Option<AppLight>,
}

impl AppRules {
    /// Nothing has to be listened to.
    pub fn is_empty(&self) -> bool {
        self.listed.is_empty() && self.full_screen.is_none()
    }

    pub fn read(state: &Map<String, Value>) -> Self {
        let entries = |key: &str| {
            state
                .get(key)
                .and_then(Value::as_array)
                .map_or(&[][..], Vec::as_slice)
        };
        let scenes: HashSet<&str> = entries("scenes")
            .iter()
            .filter_map(|scene| scene.get("id")?.as_str())
            .collect();

        let saved = entries("appRules");
        let mut ids = HashSet::new();
        let listed: Vec<AppRule> = saved
            .iter()
            .filter_map(|entry| read_rule(entry, &scenes))
            .filter(|rule| ids.insert(rule.id.clone()))
            .collect();
        if listed.len() < saved.len() {
            // How many, and nothing of what they say: an entry names an app.
            log::warn!(
                "[app-light] {} of the saved apps cannot be read",
                saved.len() - listed.len()
            );
        }
        Self {
            listed,
            full_screen: state
                .get("fullScreenRule")
                .and_then(|light| read_light(light, &scenes)),
        }
    }
}

fn read_rule(entry: &Value, scenes: &HashSet<&str>) -> Option<AppRule> {
    Some(AppRule {
        id: entry
            .get("id")?
            .as_str()
            .filter(|id| !id.is_empty())?
            .to_string(),
        key: AppKey::read(entry.get("match")?)?,
        light: read_light(entry, scenes),
    })
}

pub(crate) fn read_light(entry: &Value, scenes: &HashSet<&str>) -> Option<AppLight> {
    if let Some(id) = entry.get("sceneId").and_then(Value::as_str) {
        return scenes.contains(id).then(|| AppLight::Scene(id.to_string()));
    }
    // Not through serde: `LightingModeKind` reads a kind it does not know as Off, and here that would
    // put the lights out.
    let kind = match entry.get("kind")?.as_str()? {
        "off" => LightingModeKind::Off,
        "ambilight" => LightingModeKind::Ambilight,
        "solid" => LightingModeKind::Solid,
        "effect" => LightingModeKind::Effect,
        _ => return None,
    };
    Some(AppLight::Kind(kind))
}

#[cfg(test)]
mod tests;
