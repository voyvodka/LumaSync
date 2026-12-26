//! The light of an app, over everything it can start over, with everything that can happen while it runs
//! and every way it ends. Each case runs twice, once with the app and once as if its rule had never been:
//! the lights, the Hue stream, what is saved and what every window reads have to come out the same.

use serde_json::{json, Value};
use tauri::async_runtime::block_on;
use tauri::{Listener, Manager};

use super::gone_output_tests::{away_changes, light_a_test};
use super::led_test_pattern::stop_led_test_pattern;
use super::outputs::{
    apply_outputs_with, dim_from_tray, note_hue_reachable, output_connected, release_hue_with,
    run_tray_lighting, AppLighting, ApplyOutputsRequest, ConnectedBy, LightingOrigin,
};
use super::picture_life_tests::{last_packet, settled};
use super::picture_press_tests::{previewing, start, strip_is_dark};
use super::test_support::Rig;
use super::tuning::{retune_lighting, LightingTuning, ScenePlay};
use super::usb_output::UsbOutputPlan;
use super::{
    AmbilightPayload, LightingModeConfig, LightingModeKind, LightingRuntimeState,
    SolidColorPayload, TEST_PORT,
};
use crate::app_light::saved::AppLight;
use crate::app_light::watch::{AppLights, Lights, NotStarted};
use crate::away::AwayWatch;
use crate::commands::device_connection::follow_lost_ports;
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::hue::state_store::HueRuntimeTriggerSource;
use crate::commands::hue_intensity::LightingSmoothingPreset;
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::preview::scene::stop_preview_scene;
use crate::commands::preview::SceneKind;
use crate::commands::shell_state::{patch_as_window, ShellStatePatchRequest, ShellStateStore};
use crate::events::LIGHTING_RUNTIME_CHANGED_EVENT;

const STRIP: &[&str] = &["usb"];
const BOTH: &[&str] = &["usb", "hue"];
const HUE: &[&str] = &["hue"];

/// The user's own brightness, which no light of an app is to become.
pub(crate) const YOURS: f32 = 0.35;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Over {
    Off(&'static [&'static str]),
    Mode(LightingModeKind, &'static [&'static str]),
    /// The night light, at a level of its own.
    Night,
    /// The night light switched off, to come back at its level.
    NightOff,
    /// A launch on both lights whose bridge does not answer yet: the strip runs and Hue is to join it.
    HueToJoin,
    /// A launch on Hue alone, whose bridge does not answer yet: nothing runs.
    HueToCome,
    /// A launch whose strip is not listed yet: Hue runs and the strip is to join it.
    StripToJoin,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Plays {
    /// A colour at a level of its own.
    Campfire,
    /// Ambilight with a look and a response of its own, at the user's brightness.
    Film,
    /// An effect.
    Party,
    /// Ambilight as the user last set it.
    Ambilight,
    LightsOff,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Meanwhile {
    Nothing,
    /// Brightness, look and response are changed. For that run alone.
    Dimmed,
    /// The same while a picture has the lights, which ends it.
    DimmedOverPicture,
    /// A scene is opened to be edited, set to another look and taken back or left.
    Edited,
    Test,
    Picture,
    /// The app is given another light in the list.
    AnotherLight,
    /// Another app's light follows.
    AnotherApp,
    PageReloads,
    // From here on it is the user's own as well, so the run without the app has it too.
    /// The scene it plays is edited.
    SceneEdited,
    Outputs(&'static [&'static str]),
    HueReleased,
    HueReconnects,
    /// What was late at the launch is there.
    ComesLate,
    LockedAndBack,
    PulledAndBack,
    Unplugged,
    Corrected,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum End {
    /// Its last window is gone. Without the app nothing happens.
    Closes,
    HandMode(LightingModeKind),
    HandScene(LightingModeKind),
    TrayOff,
    ClosesWhileLocked,
    Quit,
}

const OVERS: &[Over] = &[
    Over::Off(STRIP),
    Over::Off(BOTH),
    Over::Off(HUE),
    Over::Mode(LightingModeKind::Solid, STRIP),
    Over::Mode(LightingModeKind::Solid, BOTH),
    Over::Mode(LightingModeKind::Solid, HUE),
    Over::Mode(LightingModeKind::Ambilight, BOTH),
    Over::Mode(LightingModeKind::Effect, STRIP),
    Over::Night,
    Over::NightOff,
    Over::HueToJoin,
    Over::HueToCome,
    Over::StripToJoin,
];

const PLAYS: &[Plays] = &[
    Plays::Campfire,
    Plays::Film,
    Plays::Party,
    Plays::Ambilight,
    Plays::LightsOff,
];

const MEANWHILE: &[Meanwhile] = &[
    Meanwhile::Dimmed,
    Meanwhile::DimmedOverPicture,
    Meanwhile::Edited,
    Meanwhile::Test,
    Meanwhile::Picture,
    Meanwhile::AnotherLight,
    Meanwhile::SceneEdited,
    Meanwhile::AnotherApp,
    Meanwhile::PageReloads,
    Meanwhile::Outputs(STRIP),
    Meanwhile::Outputs(HUE),
    Meanwhile::Outputs(BOTH),
    Meanwhile::Outputs(&[]),
    Meanwhile::HueReleased,
    Meanwhile::HueReconnects,
    Meanwhile::ComesLate,
    Meanwhile::LockedAndBack,
    Meanwhile::PulledAndBack,
    Meanwhile::Unplugged,
    Meanwhile::Corrected,
];

const ENDS: &[End] = &[
    End::Closes,
    End::HandMode(LightingModeKind::Off),
    End::HandMode(LightingModeKind::Solid),
    End::HandMode(LightingModeKind::Ambilight),
    End::HandScene(LightingModeKind::Solid),
    End::HandScene(LightingModeKind::Ambilight),
    End::TrayOff,
    End::ClosesWhileLocked,
    End::Quit,
];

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

fn light_of(plays: Plays) -> AppLight {
    let scene = |id: &str| AppLight::Scene(id.to_string());
    match plays {
        Plays::Campfire => scene("campfire"),
        Plays::Film => scene("film"),
        Plays::Party => scene("party"),
        Plays::Ambilight => AppLight::Kind(LightingModeKind::Ambilight),
        Plays::LightsOff => AppLight::Kind(LightingModeKind::Off),
    }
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

pub(super) fn boot(rig: &Rig) {
    send(rig, request(None, None, LightingOrigin::Boot, None));
}

/// The user lights `targets` at 35 % and then what `over` says.
fn set_up(over: Over) -> Rig {
    let rig = previewing();
    with_the_rule(&rig);
    let night = Some(ScenePlay::at(Some(0.12)));
    let lit_before = |kind, targets| {
        choose(&rig, solid(40, YOURS), Some(targets));
        choose(&rig, kind_only(kind), None);
    };
    let last_time = |kind: &str, targets: &[&str]| {
        rig.seed(json!({
            "lightingMode": { "kind": kind, "solid": solid(40, YOURS).solid,
                "ambilight": AmbilightPayload { brightness: YOURS, ..AmbilightPayload::default() } },
            "lastLitKind": kind,
            "lastOutputTargets": targets,
        }));
    };
    match over {
        Over::Off(targets) => lit_before(LightingModeKind::Off, targets),
        Over::Mode(kind, targets) => lit_before(kind, targets),
        Over::Night | Over::NightOff => {
            lit_before(LightingModeKind::Ambilight, STRIP);
            let scene = solid(255, 0.12);
            send(
                &rig,
                request(Some(scene), None, LightingOrigin::User, night),
            );
            if over == Over::NightOff {
                choose(&rig, kind_only(LightingModeKind::Off), None);
            }
        }
        Over::HueToJoin | Over::HueToCome => {
            let targets = if over == Over::HueToJoin { BOTH } else { HUE };
            last_time("solid", targets);
            // Silent until it is there, whoever asks.
            rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"; 12]);
            boot(&rig);
            note_hue_reachable(&rig.handle(), false);
        }
        Over::StripToJoin => {
            rig.set_serial_connected(false);
            rig.seed(json!({ "lastSuccessfulPort": TEST_PORT }));
            last_time("solid", BOTH);
            boot(&rig);
        }
    }
    rig
}

/// Whether anything can light for an app now.
fn has_an_output(over: Over, plays: Plays) -> bool {
    plays == Plays::LightsOff || over != Over::HueToCome
}

pub(super) fn strip_comes(rig: &Rig) {
    rig.set_serial_connected(true);
    let strip = UsbOutputPlan::Serial(TEST_PORT.to_string());
    output_connected(&rig.handle(), &strip, ConnectedBy::Itself);
}

pub(super) fn strip_goes(rig: &Rig) {
    rig.set_serial_connected(false);
    follow_lost_ports(&rig.handle(), &[TEST_PORT.to_string()], true);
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

/// Everything a slider of the stage can do to what runs.
fn dim(rig: &Rig) {
    let mut running = rig.state().snapshot.read().mode;
    if running.kind == LightingModeKind::Off {
        return;
    }
    running.stamp_brightness(0.9);
    if let Some(ambilight) = running.ambilight.as_mut() {
        ambilight.saturation = Some(1.9);
        ambilight.black_border_detection = !ambilight.black_border_detection;
    }
    let follows_the_screen = running.kind == LightingModeKind::Ambilight;
    retune(rig, running, None);
    if follows_the_screen {
        save(rig, json!({ "lightingIntensityPreset": "intense" }));
    }
}

/// `with` says whether the app is there. What only its light goes through is left out without it.
fn meanwhile(rig: &Rig, event: Meanwhile, with: bool) {
    let app = rig.handle();
    match event {
        Meanwhile::Nothing => {}
        Meanwhile::Dimmed if with => dim(rig),
        Meanwhile::DimmedOverPicture if with && rig.state().outputs.holds_app_light() => {
            block_on(start(rig, SceneKind::Spiral)).unwrap();
            block_on(dim_from_tray(&app, 0.9)).unwrap();
            assert!(!rig.state().scene_active());
        }
        Meanwhile::Edited if with && rig.state().outputs.holds_app_light() => {
            let step = |level| ScenePlay {
                level: Some(level),
                adjusts: true,
            };
            retune(rig, ambilight(1.8), Some(step(0.4)));
            let (another, origin) = (solid(9, 0.5), LightingOrigin::User);
            send(rig, request(Some(another), None, origin, Some(step(0.5))));
            retune(rig, solid(12, 0.7), Some(step(0.7)));
        }
        Meanwhile::AnotherLight | Meanwhile::AnotherApp if with => {
            starts(rig, &light_of(Plays::Party)).unwrap();
        }
        Meanwhile::Dimmed
        | Meanwhile::DimmedOverPicture
        | Meanwhile::Edited
        | Meanwhile::AnotherLight
        | Meanwhile::AnotherApp => {}
        Meanwhile::SceneEdited => {
            save(rig, json!({ "trayMenu": scenes(1.1) }));
            rig.wait_for_rest();
        }
        Meanwhile::Test => {
            light_a_test(rig);
            block_on(stop_led_test_pattern(app)).unwrap();
        }
        Meanwhile::Picture => {
            // With no output that can be lit it plays on the screen alone, which is refused.
            block_on(start(rig, SceneKind::Spiral)).unwrap();
            block_on(stop_preview_scene(app)).unwrap();
        }
        Meanwhile::PageReloads => boot(rig),
        Meanwhile::Outputs(targets) => {
            let origin = LightingOrigin::User;
            send(rig, request(None, Some(targets), origin, None));
        }
        Meanwhile::HueReleased => {
            let trigger = HueRuntimeTriggerSource::DeviceSurface;
            block_on(release_hue_with(&app, trigger)).unwrap();
        }
        Meanwhile::HueReconnects => {
            if rig.hue.streaming() {
                rig.hue.starts_to_reconnect();
            }
        }
        Meanwhile::ComesLate => {
            rig.hue.rescript_starts(&[]);
            note_hue_reachable(&app, true);
            if !rig
                .app
                .state::<crate::commands::local_outputs::LocalOutputRegistry>()
                .connected_outputs()
                .iter()
                .any(|output| matches!(output, UsbOutputPlan::Serial(_)))
            {
                strip_comes(rig);
            }
            settled(rig);
        }
        Meanwhile::LockedAndBack => {
            away_changes(rig, true);
            rig.wait_for_rest();
            away_changes(rig, false);
            settled(rig);
        }
        Meanwhile::PulledAndBack => {
            strip_goes(rig);
            settled(rig);
            strip_comes(rig);
            settled(rig);
        }
        Meanwhile::Unplugged => {
            strip_goes(rig);
            settled(rig);
        }
        Meanwhile::Corrected => {
            save(
                rig,
                json!({ "colorCorrection": { "saturation": 1.2, "gammaR": 2.2, "gammaG": 2.2,
                    "gammaB": 2.2, "kelvin": 5000 } }),
            );
        }
    }
}

fn end(rig: &Rig, last: End, with: bool) {
    let app = rig.handle();
    match last {
        End::Closes => {
            if with {
                closes(rig);
            }
        }
        End::HandMode(kind) => choose(rig, kind_only(kind), None),
        End::HandScene(kind) => {
            let (mode, scene) = match kind {
                LightingModeKind::Solid => (solid(9, 0.5), ScenePlay::at(Some(0.5))),
                _ => (ambilight(0.7), ScenePlay::at(None)),
            };
            // A window plays a scene of the kind that runs as a retune.
            if rig.state().snapshot.read().mode.kind == kind {
                retune(rig, mode, Some(scene));
            } else {
                let origin = LightingOrigin::User;
                send(rig, request(Some(mode), None, origin, Some(scene)));
            }
        }
        End::TrayOff => run_tray_lighting(&app, LightingModeKind::Off),
        End::ClosesWhileLocked => {
            away_changes(rig, true);
            settled(rig);
            away_changes(rig, false);
            settled(rig);
            if with {
                closes(rig);
            }
        }
        End::Quit => {
            crate::app_light::quit(&app);
            rig.state().mark_closing();
            super::stop_lighting_blocking(&app).unwrap();
        }
    }
}

fn is_a_choice(last: End) -> bool {
    matches!(last, End::HandMode(_) | End::HandScene(_) | End::TrayOff)
}

struct Outcome {
    facts: Value,
    strip: Option<Vec<u8>>,
    dark: bool,
    turned_off: usize,
}

fn run(case: (Over, Plays, Meanwhile, End), with: bool) -> Outcome {
    let (over, plays, event, last) = case;
    let rig = set_up(over);
    settled(&rig);
    let light = light_of(plays);
    if with {
        let started = starts(&rig, &light);
        assert_eq!(
            started.is_ok(),
            has_an_output(over, plays),
            "{case:?} {started:?}"
        );
    }
    let stops = rig.hue.stop_lights().len();
    let asks_for_a_light = matches!(event, Meanwhile::AnotherLight | Meanwhile::AnotherApp);
    if !asks_for_a_light || has_an_output(over, Plays::Party) {
        meanwhile(&rig, event, with);
    }
    end(&rig, last, with);
    let turned_off = rig.hue.stop_lights()[stops..]
        .iter()
        .filter(|lights| **lights == HueLightsAfterStop::TurnOff)
        .count();
    Outcome {
        facts: settled(&rig),
        strip: last_packet(&rig),
        dark: rig.log.packets().is_empty() || strip_is_dark(&rig),
        turned_off,
    }
}

/// What the two runs may differ in, and why.
fn may_differ(case: (Over, Plays, Meanwhile, End), name: &str, wanted: &mut Value, with: &Value) {
    let (over, _, event, _) = case;
    let off = matches!(over, Over::Off(_) | Over::NightOff);
    // The app's light went out with its strip, and the lights say so. Nothing did without it.
    let went_with_the_strip = matches!(event, Meanwhile::Unplugged) && off;
    if name == "shown" && went_with_the_strip {
        let reason = with["usbHeldOutReason"].clone();
        if reason == json!("unpluggedLightsOff") || reason == json!("unplugged") {
            wanted["usbHeldOutReason"] = reason;
        }
    }
}

/// Every place at `path` where the two are not the same.
fn tell_apart(path: &str, with: &Value, without: &Value, wrong: &mut Vec<String>) {
    match (with, without) {
        (Value::Object(a), Value::Object(b)) => {
            let keys: std::collections::BTreeSet<&String> = a.keys().chain(b.keys()).collect();
            for key in keys {
                let (a, b) = (&with[key], &without[key]);
                if a != b {
                    tell_apart(&format!("{path}.{key}"), a, b, wrong);
                }
            }
        }
        _ => wrong.push(format!("{path}: {with}, without the app {without}")),
    }
}

fn comes_out_as_without_the_app(case: (Over, Plays, Meanwhile, End)) -> Result<(), String> {
    let without = run(case, false);
    let with = run(case, true);
    let (_, _, event, last) = case;

    let mut wrong = Vec::new();
    for (name, wanted) in without.facts.as_object().unwrap() {
        // The quit stops Hue in a step of its own, and nothing is wanted any more.
        if last == End::Quit && ["hue", "wanted"].contains(&name.as_str()) {
            continue;
        }
        // A retune never reaches the running mode's own copy, and only the run without the app is one.
        if name == "running" && matches!(last, End::HandScene(_)) {
            continue;
        }
        let mut wanted = wanted.clone();
        may_differ(case, name, &mut wanted, &with.facts[name]);
        if with.facts[name] != wanted {
            tell_apart(name, &with.facts[name], &wanted, &mut wrong);
        }
    }
    let holds = !matches!(
        with.facts["running"]["kind"].as_str(),
        Some("ambilight" | "effect")
    );
    // A strip that was pulled out lost its frame with its power.
    let there = !matches!(event, Meanwhile::Unplugged | Meanwhile::PulledAndBack);
    if holds && there && !with.dark && with.strip != without.strip {
        wrong.push("the strip shows the app's light".to_string());
    }
    // Lamps are turned off by an Off of the user's, and where a lock would have done it to their own mode.
    if with.turned_off > without.turned_off && !is_a_choice(last) {
        wrong.push(format!(
            "the lamps were turned off {} times, and {} without the app",
            with.turned_off, without.turned_off
        ));
    }
    if wrong.is_empty() {
        Ok(())
    } else {
        Err(format!("{case:?}\n  {}", wrong.join("\n  ")))
    }
}

/// Over lights that are off the event itself is another one without the app: no stream is there to drop, and
/// Hue let go of is out of the selection, where a mode that ends with it leaves it in.
fn is_the_same_event(over: Over, event: Meanwhile, last: End) -> bool {
    let off = matches!(over, Over::Off(_) | Over::NightOff);
    match event {
        Meanwhile::HueReconnects => !off || last == End::Closes,
        Meanwhile::HueReleased => over != Over::Off(HUE),
        _ => true,
    }
}

fn hold(cases: impl Iterator<Item = (Over, Plays, Meanwhile, End)>) {
    let wrong: Vec<String> = cases
        .filter(|(over, _, event, last)| is_the_same_event(*over, *event, *last))
        .filter_map(|case| comes_out_as_without_the_app(case).err())
        .collect();
    assert!(
        wrong.is_empty(),
        "{} cases differ:\n{}",
        wrong.len(),
        wrong.join("\n")
    );
}

/// A saved setting is applied while a choice made over an app's light still has its turn to come. It runs on
/// that choice's ticket, and brought the light from before the app back in its place.
#[test]
fn a_settings_refresh_leaves_a_choice_over_an_apps_light_alone() {
    for refused in [false, true] {
        let rig = set_up(Over::Mode(LightingModeKind::Solid, STRIP));
        starts(&rig, &light_of(Plays::Film)).unwrap();
        rig.wait_for_rest();

        // The choice stops where it is told, after it is written down and before its turn.
        let (recorded, is_recorded) = std::sync::mpsc::channel();
        let (go_on, goes_on) = std::sync::mpsc::channel::<()>();
        let stop = std::sync::Mutex::new(Some((recorded, goes_on)));
        let app = rig.handle();
        rig.app.listen(LIGHTING_RUNTIME_CHANGED_EVENT, move |_| {
            let chosen = app.state::<LightingRuntimeState>().outputs.intent();
            if chosen.kind != LightingModeKind::Effect {
                return;
            }
            let stop = stop.lock().unwrap().take();
            if let Some((recorded, goes_on)) = stop {
                recorded.send(()).unwrap();
                let _ = goes_on.recv();
            }
        });
        let app = rig.handle();
        let effect = request(
            Some(kind_only(LightingModeKind::Effect)),
            None,
            LightingOrigin::User,
            None,
        );
        let chosen =
            std::thread::spawn(move || block_on(apply_outputs_with(&app, effect)).unwrap());
        is_recorded.recv().unwrap();
        if refused {
            rig.app.state::<LocalOutputRegistry>().poison_for_tests();
        }
        block_on(super::outputs::refresh_running_with(&rig.handle())).unwrap();
        let wanted = rig.state().outputs.intent().kind;
        go_on.send(()).unwrap();
        let answer = chosen.join().unwrap().status.code;
        assert_eq!(wanted, LightingModeKind::Effect, "refused: {refused}");
        if !refused {
            assert_eq!(answer, "OUTPUTS_APPLIED");
            assert_eq!(rig.running().kind, LightingModeKind::Effect);
        }
    }
}

#[test]
fn every_end_of_an_apps_light_leaves_what_was_there_before() {
    let all = OVERS.iter().flat_map(|&over| {
        ENDS.iter()
            .map(move |&last| (over, Plays::Campfire, Meanwhile::Nothing, last))
    });
    hold(all);
}

#[test]
fn every_light_an_app_can_have_goes_without_a_trace() {
    let overs = [
        Over::Off(BOTH),
        Over::Mode(LightingModeKind::Solid, STRIP),
        Over::Mode(LightingModeKind::Ambilight, BOTH),
        Over::NightOff,
        Over::HueToJoin,
        Over::HueToCome,
        Over::StripToJoin,
    ];
    let ends = [
        End::Closes,
        End::HandMode(LightingModeKind::Solid),
        End::HandScene(LightingModeKind::Ambilight),
    ];
    let all = overs.into_iter().flat_map(|over| {
        PLAYS
            .iter()
            .filter(|plays| **plays != Plays::Campfire)
            .flat_map(move |&plays| {
                ends.into_iter()
                    .map(move |last| (over, plays, Meanwhile::Nothing, last))
            })
    });
    hold(all);
}

#[test]
fn whatever_happens_while_an_apps_light_runs_happens_to_the_users_own() {
    // What a choice by hand is made over is told by few, and what is given back by all.
    let by_hand = |over| {
        matches!(
            over,
            Over::Off(BOTH) | Over::Mode(LightingModeKind::Solid, BOTH) | Over::StripToJoin
        )
    };
    let all = OVERS.iter().flat_map(|&over| {
        MEANWHILE.iter().flat_map(move |&event| {
            [End::Closes, End::HandMode(LightingModeKind::Ambilight)]
                .into_iter()
                .filter(move |last| *last == End::Closes || by_hand(over))
                .map(move |last| (over, Plays::Film, event, last))
        })
    });
    hold(all);
}
