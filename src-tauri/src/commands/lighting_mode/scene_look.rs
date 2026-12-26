//! Which scene the running light is, by its look: the windows judge it the same way (`activeScene` in
//! `src/features/scenes/model/sceneLibrary.ts`), and `activeScene.parity.json` holds the two together.
//! The tray asks here, since a menu has to tick the right line with no page to ask.

use super::config::{EffectPayload, SolidColorPayload};
use super::effects::catalogue::{hex_bytes, spec, tag, CATALOGUE};
use super::{AmbilightPayload, LightingModeConfig, LightingModeKind};
use crate::commands::hue_intensity::LightingSmoothingPreset;

/// Slider values land on whole percents; a float that took a round trip is still the same value.
fn near(a: f32, b: f32) -> bool {
    (a - b).abs() < 0.005
}

fn solid_alike(scene: &SolidColorPayload, running: &SolidColorPayload) -> bool {
    // White is its temperature: the r/g/b beside it are only what is derived from it.
    let is_same_colour = match scene.kelvin {
        Some(kelvin) => running.kelvin == Some(kelvin),
        None => {
            running.kelvin.is_none()
                && (scene.r, scene.g, scene.b) == (running.r, running.g, running.b)
        }
    };
    is_same_colour && scene.is_painted_like(running)
}

fn ambilight_alike(
    scene: &AmbilightPayload,
    running: &AmbilightPayload,
    smoothing: LightingSmoothingPreset,
) -> bool {
    near(
        scene.saturation.unwrap_or(1.0),
        running.saturation.unwrap_or(1.0),
    ) && scene.black_border_detection == running.black_border_detection
        && scene.lighting_smoothing_preset.unwrap_or_default() == smoothing
}

/// Compared on what the effect uses: a setting it does not declare cannot tell two runs apart.
fn effect_alike(scene: &EffectPayload, running: &EffectPayload) -> bool {
    if scene.id != running.id {
        return false;
    }
    let spec = spec(scene.id);
    let defaults = &CATALOGUE.defaults;
    let same_param = |param: &String| match param.as_str() {
        "speed" => near(scene.speed, running.speed),
        "size" => near(
            scene.size.unwrap_or(defaults.size),
            running.size.unwrap_or(defaults.size),
        ),
        "intensity" => near(
            scene.intensity.unwrap_or(defaults.intensity),
            running.intensity.unwrap_or(defaults.intensity),
        ),
        "direction" => scene.direction.unwrap_or_default() == running.direction.unwrap_or_default(),
        "durationMinutes" => {
            scene.duration_minutes.unwrap_or(defaults.duration_minutes)
                == running
                    .duration_minutes
                    .unwrap_or(defaults.duration_minutes)
        }
        _ => true,
    };
    if !spec.params.iter().all(same_param) {
        return false;
    }
    if spec.color_source == "none" {
        return true;
    }
    let palette = |effect: &EffectPayload| {
        effect
            .palette
            .map_or_else(|| spec.default_palette.clone(), tag)
    };
    let own = palette(scene);
    own == palette(running) && (own != "custom" || colours(scene) == colours(running))
}

/// The custom colours an effect would play: its own, else the effect's defaults.
fn colours(effect: &EffectPayload) -> Vec<[u8; 3]> {
    match effect.colors.as_deref() {
        Some(colours) if !colours.is_empty() => colours.iter().map(|c| [c.r, c.g, c.b]).collect(),
        _ => {
            let own = &spec(effect.id).default_colors;
            let defaults = if own.is_empty() {
                &spec(super::config::EffectId::Breathe).default_colors
            } else {
                own
            };
            defaults.iter().filter_map(|hex| hex_bytes(hex)).collect()
        }
    }
}

/// `running` is the scene that plays `mode` at `level`, or at the user's brightness where it has none.
fn plays(
    mode: &LightingModeConfig,
    level: Option<f32>,
    running: &LightingModeConfig,
    smoothing: LightingSmoothingPreset,
) -> bool {
    let alike = mode.kind == running.kind
        && match mode.kind {
            LightingModeKind::Solid => mode
                .solid
                .as_ref()
                .zip(running.solid.as_ref())
                .is_some_and(|(scene, running)| solid_alike(scene, running)),
            LightingModeKind::Ambilight => mode
                .ambilight
                .as_ref()
                .zip(running.ambilight.as_ref())
                .is_some_and(|(scene, running)| ambilight_alike(scene, running, smoothing)),
            LightingModeKind::Effect => mode
                .effect
                .as_ref()
                .zip(running.effect.as_ref())
                .is_some_and(|(scene, running)| effect_alike(scene, running)),
            LightingModeKind::Off => false,
        };
    alike
        && level.is_none_or(|level| {
            running
                .chosen_brightness()
                .is_some_and(|brightness| near(level, brightness))
        })
}

/// The place among `scenes`, each its mode and its level, of the one that runs. Two can share a look and
/// stand at the same brightness, one at the user's and one at its own level: the run says which it was.
pub(crate) fn active_scene<'a>(
    scenes: impl IntoIterator<Item = Option<(&'a LightingModeConfig, Option<f32>)>>,
    running: &LightingModeConfig,
    smoothing: LightingSmoothingPreset,
) -> Option<usize> {
    let mut first = None;
    for (at, scene) in scenes.into_iter().enumerate() {
        let Some((mode, level)) = scene else {
            continue;
        };
        if !plays(mode, level, running, smoothing) {
            continue;
        }
        if level.is_some() == running.level.is_some() {
            return Some(at);
        }
        first.get_or_insert(at);
    }
    first
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tray::TrayScene;

    #[test]
    fn the_scene_that_runs_is_the_one_the_windows_mark() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../src/features/tray/__tests__/fixtures/activeScene.parity.json"
        ))
        .expect("fixture parses");
        let cases = fixture["cases"].as_array().expect("cases");
        assert!(cases.len() > 10);
        for case in cases {
            let read = |key: &str| case[key].clone();
            let scenes: Vec<TrayScene> = serde_json::from_value(read("tray")).expect("scenes");
            let running: LightingModeConfig =
                serde_json::from_value(read("running")).expect("a mode");
            let smoothing = serde_json::from_value(read("smoothing")).expect("a preset");
            let looks = scenes
                .iter()
                .map(|scene| scene.mode.as_ref().map(|mode| (mode, scene.level)));
            let active = active_scene(looks, &running, smoothing).map(|at| scenes[at].id.as_str());
            assert_eq!(active, case["active"].as_str(), "{}", case["name"]);
        }
    }
}
