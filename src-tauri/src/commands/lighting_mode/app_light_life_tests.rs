//! The light of an app, over everything it can start over, with everything that can happen while it runs
//! and every way it ends. Each case runs twice, once with the app and once as if its rule had never been:
//! the lights, the Hue stream, what is saved and what every window reads have to come out the same.

use serde_json::{json, Value};
use tauri::async_runtime::block_on;
use tauri::Manager;

use super::outputs::{apply_outputs_with, AppLighting, ApplyOutputsRequest, LightingOrigin};
use super::test_support::Rig;
use super::tuning::{retune_lighting, LightingTuning, ScenePlay};
use super::{AmbilightPayload, LightingModeConfig, LightingModeKind, SolidColorPayload};
use crate::app_light::saved::AppLight;
use crate::app_light::watch::{AppLights, Lights, NotStarted};
use crate::away::AwayWatch;
use crate::commands::hue_intensity::LightingSmoothingPreset;
use crate::commands::shell_state::{patch_as_window, ShellStatePatchRequest, ShellStateStore};
/// The user's own brightness, which no light of an app is to become.
pub(crate) const YOURS: f32 = 0.35;

pub(crate) fn solid(r: u8, brightness: f32) -> LightingModeConfig {
    LightingModeConfig {
        kind: LightingModeKind::Solid,
        solid: Some(SolidColorPayload {
            r,
            g: 90,
            b: 30,
            brightness,
            kelvin: None,
            painted: None,
        }),
        ..LightingModeConfig::default()
    }
}

pub(super) fn ambilight(saturation: f32) -> LightingModeConfig {
    LightingModeConfig {
        kind: LightingModeKind::Ambilight,
        ambilight: Some(AmbilightPayload {
            brightness: 0.8,
            saturation: Some(saturation),
            lighting_smoothing_preset: Some(LightingSmoothingPreset::Moderate),
            ..AmbilightPayload::default()
        }),
        ..LightingModeConfig::default()
    }
}

pub(super) fn kind_only(kind: LightingModeKind) -> LightingModeConfig {
    LightingModeConfig {
        kind,
        ..LightingModeConfig::default()
    }
}

/// The scenes as the page hands them to the tray.
pub(super) fn scenes(film_saturation: f32) -> Value {
    json!({ "scenes": [
        { "id": "campfire", "name": "Campfire", "mode": solid(250, 0.6), "level": 0.6, "smoothing": null },
        { "id": "film", "name": "Film", "mode": ambilight(film_saturation), "level": null,
          "smoothing": "subtle" },
        { "id": "party", "name": "Party", "mode": { "kind": "effect", "effect": {
            "id": "plasma", "speed": 0.75, "brightness": 1.0 } }, "level": null, "smoothing": null },
    ] })
}

pub(crate) fn with_the_rule(rig: &Rig) {
    rig.app.manage(AwayWatch::default());
    let lights = std::sync::Arc::new(AppLighting(rig.handle()));
    rig.app.manage(AppLights::new(
        lights,
        Box::new(|| panic!("no rule is set")),
        Box::new(|_| {}),
    ));
    rig.seed(json!({ "trayMenu": scenes(1.4) }));
}

pub(super) fn apps(rig: &Rig) -> tauri::State<'_, AppLights> {
    rig.app.state::<AppLights>()
}

/// The app was in front long enough.
pub(crate) fn starts(rig: &Rig, light: &AppLight) -> Result<(), NotStarted> {
    AppLighting(rig.handle()).start(light, &apps(rig).turn_for_tests())
}

/// Its last window is gone.
pub(crate) fn closes(rig: &Rig) {
    AppLighting(rig.handle()).give_back(&apps(rig).turn_for_tests());
}

pub(super) fn request(
    mode: Option<LightingModeConfig>,
    targets: Option<&[&str]>,
    origin: LightingOrigin,
    scene: Option<ScenePlay>,
) -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        mode,
        targets: targets.map(|names| names.iter().map(|name| name.to_string()).collect()),
        lights: None,
        origin,
        scene,
    }
}

pub(super) fn send(rig: &Rig, request: ApplyOutputsRequest) {
    block_on(apply_outputs_with(&rig.handle(), request)).unwrap();
}

pub(super) fn choose(rig: &Rig, mode: LightingModeConfig, targets: Option<&[&str]>) {
    send(
        rig,
        request(Some(mode), targets, LightingOrigin::User, None),
    );
}

/// A window saves `set`, and what runs has been given it.
pub(super) fn save(rig: &Rig, set: Value) {
    save_only(rig, set);
    rig.wait_for_the_settings();
}

/// The same, with the edit still to settle.
pub(super) fn save_only(rig: &Rig, set: Value) {
    let patch = ShellStatePatchRequest {
        set: set.as_object().unwrap().clone(),
        remove: Vec::new(),
        writer_id: Some("window".to_string()),
    };
    let store = rig.app.state::<ShellStateStore>();
    patch_as_window(&rig.handle(), &store, patch).unwrap();
}

pub(super) fn retune(rig: &Rig, mode: LightingModeConfig, scene: Option<ScenePlay>) {
    let tuning = LightingTuning {
        solid: mode.solid,
        ambilight: mode.ambilight,
        effect: mode.effect,
        scene,
        ..LightingTuning::default()
    };
    block_on(retune_lighting(rig.handle(), tuning)).unwrap();
}
