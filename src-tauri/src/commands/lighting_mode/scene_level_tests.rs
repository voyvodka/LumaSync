//! A scene plays at the user's brightness, or at a level of its own that is this run's alone: never
//! saved as the user's, back after a restart, a pause or an Off, and gone with the next mode or scene.

use std::time::Duration;

use serde_json::{json, Value};
use tauri::async_runtime::{block_on, spawn};

use super::gone_output_tests::wait_until;
use super::outputs::{
    apply_outputs_with, away_with, dim_from_tray, drop_local_output, note_hue_reachable,
    note_tray_press, play_from_tray, refresh_running_with, tray_request, ApplyOutputsRequest,
    ApplyOutputsResult, AwayEdge, Gone, LightingOrigin, TrayPlay,
};
use super::preview_scene::{start_scene_lighting, stop_scene_lighting, SceneLighting};
use super::snapshot::{HueLeftOutReason, LightingPhase, LightingRuntimeSnapshot, OutputTarget};
use super::test_support::{Rig, RigSetup, Watchdog};
use super::tuning::{retune_lighting, LightingTuning, ScenePlay};
use super::{
    AmbilightPayload, EffectPayload, LightingModeConfig, LightingModeKind, SolidColorPayload,
};
use crate::commands::hue_intensity::LightingSmoothingPreset;
use crate::commands::on_screen::SceneKind;

pub(super) const YOURS: f32 = 0.35;
pub(super) const NIGHT: f32 = 0.12;

pub(super) fn colour(brightness: f32) -> SolidColorPayload {
    SolidColorPayload {
        r: 255,
        g: 110,
        b: 20,
        brightness,
        kelvin: None,
        painted: None,
    }
}

fn solid(brightness: f32) -> LightingModeConfig {
    LightingModeConfig {
        kind: LightingModeKind::Solid,
        solid: Some(colour(brightness)),
        ..LightingModeConfig::default()
    }
}

fn film() -> LightingModeConfig {
    LightingModeConfig {
        kind: LightingModeKind::Ambilight,
        ambilight: Some(AmbilightPayload {
            brightness: 0.8,
            ..AmbilightPayload::default()
        }),
        ..LightingModeConfig::default()
    }
}

fn kind_only(kind: LightingModeKind) -> LightingModeConfig {
    LightingModeConfig {
        kind,
        ..LightingModeConfig::default()
    }
}

fn send(
    rig: &Rig,
    mode: Option<LightingModeConfig>,
    scene: Option<ScenePlay>,
) -> ApplyOutputsResult {
    let request = ApplyOutputsRequest {
        mode,
        targets: None,
        lights: None,
        origin: LightingOrigin::User,
        scene,
    };
    block_on(apply_outputs_with(&rig.handle(), request)).expect("apply_outputs resolves")
}

fn outputs(targets: &[&str]) -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        mode: None,
        targets: Some(targets.iter().map(|name| name.to_string()).collect()),
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    }
}

fn choose_outputs(rig: &Rig, targets: &[&str]) {
    let chosen = block_on(apply_outputs_with(&rig.handle(), outputs(targets))).unwrap();
    assert_eq!(chosen.status.code, "OUTPUTS_APPLIED");
}

fn at(level: f32) -> Option<ScenePlay> {
    Some(ScenePlay::at(Some(level)))
}

const AT_YOURS: Option<ScenePlay> = Some(ScenePlay {
    level: None,
    adjusts: false,
});

fn retune(rig: &Rig, brightness: f32, scene: Option<ScenePlay>) -> String {
    let tuning = LightingTuning {
        solid: Some(colour(brightness)),
        scene,
        ..LightingTuning::default()
    };
    block_on(retune_lighting(rig.handle(), tuning))
        .expect("retune resolves")
        .status
        .code
}

pub(super) fn snapshot(rig: &Rig) -> LightingRuntimeSnapshot {
    rig.state().snapshot.read()
}

/// (what runs, the run's own level, the user's brightness)
pub(super) fn levels(rig: &Rig) -> (Option<f32>, Option<f32>, f32) {
    let snapshot = snapshot(rig);
    (
        snapshot.mode.chosen_brightness(),
        snapshot.mode.level,
        snapshot.brightness,
    )
}

/// Ambilight at the user's 35 %, on the strip.
fn dimmed() -> Rig {
    let rig = Rig::new(RigSetup::default());
    let mut mode = film();
    mode.ambilight.as_mut().unwrap().brightness = YOURS;
    assert_eq!(send(&rig, Some(mode), None).status.code, "OUTPUTS_APPLIED");
    rig
}

/// The night light, played over that.
fn night() -> Rig {
    let rig = dimmed();
    send(&rig, Some(solid(NIGHT)), at(NIGHT));
    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
    rig
}

/// The next launch, on what this one left on disk. It takes the rig: two at once wait for each other.
fn relaunched(rig: Rig, change: impl FnOnce(&mut Value)) -> Rig {
    let mut mode = rig.saved("lightingMode").expect("a mode was saved");
    let last_lit = rig.saved("lastLitKind");
    drop(rig);
    change(&mut mode);
    let next = Rig::new(RigSetup {
        state: json!({
            "lightingMode": mode,
            "lastLitKind": last_lit,
        }),
        ..RigSetup::default()
    });
    let boot = ApplyOutputsRequest {
        mode: None,
        targets: None,
        lights: None,
        origin: LightingOrigin::Boot,
        scene: None,
    };
    block_on(apply_outputs_with(&next.handle(), boot)).expect("the launch resolves");
    next
}

/// Dimmed to 35 %, the night light gave 12 % and the next scene 80 %: 35 → 12 → 35.
#[test]
fn a_scene_leaves_the_users_brightness_alone() {
    let rig = night();

    send(&rig, Some(film()), AT_YOURS);

    assert_eq!(levels(&rig), (Some(YOURS), None, YOURS));
}

#[test]
fn a_mode_pressed_after_a_scene_with_a_level_runs_at_the_users_brightness() {
    for request in [
        ApplyOutputsRequest {
            mode: Some(kind_only(LightingModeKind::Ambilight)),
            targets: None,
            lights: None,
            origin: LightingOrigin::User,
            scene: None,
        },
        tray_request(LightingModeKind::Ambilight),
    ] {
        let rig = night();
        block_on(apply_outputs_with(&rig.handle(), request)).unwrap();
        assert_eq!(levels(&rig), (Some(YOURS), None, YOURS));
    }
}

/// The power button, the button of the mode and the tray's line send the kind alone.
fn turn_on(rig: &Rig, origin: LightingOrigin) -> ApplyOutputsResult {
    let kind = rig.saved("lastLitKind").expect("a mode was lit");
    let request = ApplyOutputsRequest {
        mode: Some(kind_only(serde_json::from_value(kind).unwrap())),
        targets: None,
        lights: None,
        origin,
        scene: None,
    };
    block_on(apply_outputs_with(&rig.handle(), request)).unwrap()
}

fn turn_off(rig: &Rig) {
    send(rig, Some(kind_only(LightingModeKind::Off)), None);
    assert_eq!(levels(rig), (None, None, YOURS));
}

#[test]
fn a_scene_with_a_level_switched_off_and_on_again_comes_back_at_it() {
    for origin in [LightingOrigin::User, LightingOrigin::Tray] {
        let rig = night();
        for _ in 0..2 {
            turn_off(&rig);
            turn_on(&rig, origin);
            assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
            assert_eq!(snapshot(&rig).mode.solid, Some(colour(NIGHT)));
        }
        let saved = rig.saved("lightingMode").unwrap();
        assert_eq!(saved["sceneLevel"]["level"], json!(NIGHT), "{saved}");
        assert_eq!(saved["solid"]["brightness"], json!(YOURS), "{saved}");
    }
}

#[test]
fn a_scene_dimmed_before_it_was_switched_off_comes_back_dimmed() {
    let rig = night();
    retune(&rig, 0.2, None);

    turn_off(&rig);
    turn_on(&rig, LightingOrigin::User);

    assert_eq!(levels(&rig), (Some(0.2), Some(0.2), YOURS));
}

#[test]
fn a_scene_switched_off_comes_back_at_its_level_after_a_restart() {
    let rig = night();
    turn_off(&rig);

    let rig = relaunched(rig, |_| {});
    assert_eq!(levels(&rig), (None, None, YOURS));
    turn_on(&rig, LightingOrigin::Tray);

    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
}

/// "Lights on launch" is off, so the light that was left on is there to be turned on.
#[test]
fn a_scene_the_launch_leaves_off_comes_back_at_its_level() {
    let rig = night();
    let state = json!({
        "lightingMode": rig.saved("lightingMode"),
        "lastLitKind": "solid",
        "launchLights": "off",
    });
    drop(rig);
    let rig = Rig::new(RigSetup {
        state,
        ..RigSetup::default()
    });
    block_on(apply_outputs_with(&rig.handle(), boot())).unwrap();
    assert_eq!(levels(&rig), (None, None, YOURS));

    turn_on(&rig, LightingOrigin::User);

    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
}

/// The tray turns the lights on or off before the page has sent its launch restore.
#[test]
fn a_scene_comes_back_at_its_level_before_the_page_is_there() {
    for left_on in [true, false] {
        let rig = night();
        if !left_on {
            turn_off(&rig);
        }
        let saved = json!({
            "lightingMode": rig.saved("lightingMode"),
            "lastLitKind": "solid",
        });
        drop(rig);
        let rig = at_login(saved, &["usb"]);
        if left_on {
            block_on(apply_outputs_with(
                &rig.handle(),
                tray_request(LightingModeKind::Off),
            ))
            .unwrap();
            block_on(apply_outputs_with(&rig.handle(), boot())).unwrap();
        }

        turn_on(&rig, LightingOrigin::Tray);

        let after = (left_on, levels(&rig));
        assert_eq!(after, (left_on, (Some(NIGHT), Some(NIGHT), YOURS)));
    }
}

/// The level went with the scene when another light ran.
#[test]
fn another_light_in_between_ends_the_level_of_the_one_switched_off() {
    let rig = night();
    turn_off(&rig);
    send(&rig, Some(kind_only(LightingModeKind::Ambilight)), None);
    assert_eq!(levels(&rig), (Some(YOURS), None, YOURS));
    turn_off(&rig);
    assert_eq!(rig.saved("lightingMode").unwrap().get("sceneLevel"), None);

    send(&rig, Some(kind_only(LightingModeKind::Solid)), None);
    assert_eq!(levels(&rig), (Some(YOURS), None, YOURS));

    // A scene without a level, over the one that was switched off.
    send(&rig, Some(solid(NIGHT)), at(NIGHT));
    turn_off(&rig);
    send(&rig, Some(solid(0.55)), AT_YOURS);
    turn_off(&rig);
    turn_on(&rig, LightingOrigin::User);
    assert_eq!(levels(&rig), (Some(YOURS), None, YOURS));
}

/// Its strip is not there at the first press.
#[test]
fn a_scene_that_could_not_be_turned_on_keeps_its_level_for_the_next_press() {
    let rig = night();
    turn_off(&rig);
    rig.set_serial_connected(false);
    let refused = turn_on(&rig, LightingOrigin::User);
    assert_eq!(refused.status.code, "OUTPUTS_REFUSED");

    rig.set_serial_connected(true);
    turn_on(&rig, LightingOrigin::User);

    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
}

/// The scene still ran when the lights were switched off: the mode chosen before that never came up.
#[test]
fn switched_off_behind_a_choice_still_on_its_way_it_is_the_scene_that_comes_back() {
    let _watchdog = Watchdog::arm(
        "switched_off_behind_a_choice_still_on_its_way_it_is_the_scene_that_comes_back",
        Duration::from_secs(20),
    );
    let rig = night();
    let gate = rig.hue.hold_starts();
    let handle = rig.handle();
    let ambilight = ApplyOutputsRequest {
        mode: Some(kind_only(LightingModeKind::Ambilight)),
        ..outputs(&["usb", "hue"])
    };
    let ambilight = spawn(async move { apply_outputs_with(&handle, ambilight).await });
    wait_until("the choice never asked Hue", || {
        rig.hue.starts_entered() > 0
    });
    let handle = rig.handle();
    let off =
        spawn(
            async move { apply_outputs_with(&handle, tray_request(LightingModeKind::Off)).await },
        );
    wait_until("the lights did not go out", || {
        rig.running().kind == LightingModeKind::Off
    });
    gate.add_permits(4);
    block_on(ambilight).unwrap().unwrap();
    block_on(off).unwrap().unwrap();

    turn_on(&rig, LightingOrigin::User);

    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
}

/// An older build changed the look the level was saved with while the lights were off.
#[test]
fn a_level_switched_off_counts_for_no_other_look() {
    let rig = night();
    turn_off(&rig);

    let rig = relaunched(rig, |mode| mode["solid"]["g"] = json!(200));
    turn_on(&rig, LightingOrigin::User);

    assert_eq!(levels(&rig), (Some(YOURS), None, YOURS));
}

/// A scene over the same kind is a retune, not a start.
#[test]
fn a_scene_of_the_running_kind_is_played_by_the_same_rules() {
    let rig = Rig::new(RigSetup::default());
    send(&rig, Some(solid(YOURS)), None);

    assert_eq!(retune(&rig, NIGHT, at(NIGHT)), "RETUNE_APPLIED");
    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));

    assert_eq!(retune(&rig, 0.55, AT_YOURS), "RETUNE_APPLIED");
    assert_eq!(levels(&rig), (Some(YOURS), None, YOURS));
}

#[test]
fn dimming_a_scene_with_a_level_is_that_runs_alone() {
    let rig = night();

    assert_eq!(retune(&rig, 0.2, None), "RETUNE_APPLIED");
    assert_eq!(levels(&rig), (Some(0.2), Some(0.2), YOURS));

    send(&rig, Some(film()), AT_YOURS);
    assert_eq!(levels(&rig), (Some(YOURS), None, YOURS));
}

/// Any other light is dimmed as before: the brightness is the user's.
#[test]
fn dimming_a_scene_without_a_level_moves_the_users_brightness() {
    let rig = dimmed();
    send(&rig, Some(solid(0.55)), AT_YOURS);

    assert_eq!(retune(&rig, 0.6, None), "RETUNE_APPLIED");

    assert_eq!(levels(&rig), (Some(0.6), None, 0.6));
}

/// The first thing a session does: nothing in memory says what the user's brightness is.
#[test]
fn the_first_scene_of_a_session_reads_the_users_brightness_from_the_file() {
    let rig = Rig::new(RigSetup {
        state: json!({ "lightingMode": { "kind": "off", "ambilight": { "brightness": YOURS } } }),
        ..RigSetup::default()
    });

    send(&rig, Some(solid(NIGHT)), at(NIGHT));

    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
    let saved = rig.saved("lightingMode").unwrap();
    assert_eq!(saved["solid"]["brightness"], json!(YOURS), "{saved}");
}

/// What is saved is the user's brightness in every payload, as a build without levels reads it, and
/// the level beside them.
#[test]
fn the_file_holds_the_users_brightness_and_the_level_apart() {
    let rig = night();

    let saved = rig.saved("lightingMode").unwrap();
    assert_eq!(saved["solid"]["brightness"], json!(YOURS), "{saved}");
    assert_eq!(saved["ambilight"]["brightness"], json!(YOURS), "{saved}");
    assert_eq!(
        saved["sceneLevel"],
        json!({ "level": NIGHT, "kind": "solid", "look": saved["solid"] })
    );
    assert_eq!(saved.get("level"), None, "{saved}");
}

#[test]
fn a_relaunch_comes_back_at_the_scenes_level_and_keeps_the_users_brightness() {
    let rig = relaunched(night(), |_| {});
    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));

    send(&rig, Some(kind_only(LightingModeKind::Ambilight)), None);
    assert_eq!(levels(&rig), (Some(YOURS), None, YOURS));
}

/// An older build keeps the key it does not know while it saves another mode or brightness around it.
#[test]
fn a_level_left_behind_by_an_older_build_counts_for_nothing() {
    let dimmed_there = relaunched(night(), |mode| {
        for kind in ["solid", "ambilight"] {
            mode[kind]["brightness"] = json!(0.7);
        }
    });
    assert_eq!(levels(&dimmed_there), (Some(0.7), None, 0.7));
    drop(dimmed_there);

    let changed_there = relaunched(night(), |mode| mode["kind"] = json!("ambilight"));
    assert_eq!(levels(&changed_there), (Some(YOURS), None, YOURS));
    drop(changed_there);

    let recoloured_there = relaunched(night(), |mode| mode["solid"]["g"] = json!(200));
    assert_eq!(levels(&recoloured_there), (Some(YOURS), None, YOURS));
}

#[test]
fn a_level_dimmed_and_settled_is_what_a_relaunch_finds() {
    let rig = night();
    retune(&rig, 0.2, None);
    super::outputs::persist_running_choice(&rig.handle());

    let rig = relaunched(rig, |_| {});

    assert_eq!(levels(&rig), (Some(0.2), Some(0.2), YOURS));
}

#[test]
fn a_pause_a_refresh_and_an_output_change_keep_the_level() {
    let rig = night();

    block_on(away_with(&rig.handle(), AwayEdge::Leave)).unwrap();
    block_on(away_with(&rig.handle(), AwayEdge::Return)).unwrap();
    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));

    rig.state().tuning.mark_stale();
    block_on(refresh_running_with(&rig.handle())).unwrap();
    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));

    send(&rig, None, None);
    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
}

/// The running kind asked for once more is how a dead capture is started again.
#[test]
fn the_running_mode_started_again_keeps_the_level() {
    let rig = night();

    send(&rig, Some(kind_only(LightingModeKind::Solid)), None);

    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
}

/// A picture borrows the lights at the user's brightness, and gives them back at the level.
#[test]
fn a_preview_scene_takes_neither_the_level_nor_the_brightness() {
    let rig = night();

    let started = start_scene_lighting(&rig.handle(), SceneKind::Colour).unwrap();
    assert!(
        matches!(started, SceneLighting::Running { .. }),
        "it did not start"
    );
    let shown = rig
        .running()
        .ambilight
        .map(|ambilight| ambilight.brightness);
    assert_eq!(shown, Some(YOURS), "it ran at the scene's level");
    stop_scene_lighting(&rig.handle()).unwrap();

    assert_eq!(rig.running().chosen_brightness(), Some(NIGHT));
    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
}

/// A refused choice changes nothing that runs, so the level it would have ended still holds.
#[test]
fn a_refused_choice_leaves_the_level_of_what_runs() {
    let rig = night();
    retune(&rig, 0.2, None);
    rig.set_serial_connected(false);

    let refused = send(&rig, Some(kind_only(LightingModeKind::Ambilight)), None);

    assert_eq!(refused.status.code, "OUTPUTS_REFUSED");
    assert_eq!(levels(&rig), (Some(0.2), Some(0.2), YOURS));
    assert_eq!(rig.state().tuning.stored().level, Some(0.2));
}

fn strip_goes(rig: &Rig) {
    strip_is(rig, Gone::Unplugged);
}

fn strip_is(rig: &Rig, gone: Gone) {
    rig.set_serial_connected(false);
    block_on(drop_local_output(&rig.handle(), gone)).unwrap();
}

/// A strip pulled out puts the night light out without a choice, and it comes back as one switched off.
#[test]
fn a_scene_that_went_out_with_its_strip_comes_back_at_its_level() {
    // Dimmed since, and met by a re-apply before the port watcher had called the strip lost.
    for (dims, met_first) in [(false, false), (true, false), (false, true)] {
        let rig = night();
        let level = if dims { 0.2 } else { NIGHT };
        if dims {
            retune(&rig, level, None);
        }
        if met_first {
            rig.fail_usb_writes(usize::MAX);
            block_on(super::outputs::refresh_running_with(&rig.handle())).unwrap();
            rig.fail_usb_writes(0);
        }
        strip_goes(&rig);
        assert_eq!(levels(&rig), (None, None, YOURS));

        rig.set_serial_connected(true);
        turn_on(&rig, LightingOrigin::User);
        assert_eq!(levels(&rig), (Some(level), Some(level), YOURS));
    }
}

/// Not one without a level, nor another light than the one that went, nor for a strip the user let go of.
#[test]
fn only_the_scene_that_went_out_with_its_strip_comes_back_at_its_level() {
    let rig = night();
    strip_goes(&rig);
    rig.set_serial_connected(true);
    send(&rig, Some(kind_only(LightingModeKind::Ambilight)), None);
    assert_eq!(levels(&rig), (Some(YOURS), None, YOURS));

    strip_goes(&rig);
    rig.set_serial_connected(true);
    for kind in [LightingModeKind::Ambilight, LightingModeKind::Solid] {
        send(&rig, Some(kind_only(kind)), None);
        assert_eq!(levels(&rig), (Some(YOURS), None, YOURS), "{kind:?}");
    }
    drop(rig);

    let rig = night();
    strip_is(&rig, Gone::Released);
    rig.set_serial_connected(true);
    turn_on(&rig, LightingOrigin::User);
    assert_eq!(levels(&rig), (Some(YOURS), None, YOURS));
}

/// Unplugged while the user was away: the return waits for the strip, and then nobody does.
#[test]
fn a_scene_whose_strip_was_gone_at_the_return_comes_back_at_its_level() {
    use super::outputs::{away_with, lapse_strip_wait, AwayEdge};
    let rig = night();
    let away = |edge| block_on(away_with(&rig.handle(), edge)).unwrap();
    away(AwayEdge::Leave);
    rig.set_serial_connected(false);
    away(AwayEdge::Return);
    let since = rig.state().outputs.waits_for_a_strip_since().unwrap();
    lapse_strip_wait(&rig.handle(), since);

    rig.set_serial_connected(true);
    turn_on(&rig, LightingOrigin::User);

    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
}

/// The stop of a Hue switched off can take seconds, and the sliders stay live meanwhile.
#[test]
fn a_dim_while_an_output_change_finishes_is_what_the_windows_are_told() {
    let _watchdog = Watchdog::arm(
        "a_dim_while_an_output_change_finishes_is_what_the_windows_are_told",
        Duration::from_secs(20),
    );
    let rig = dimmed();
    choose_outputs(&rig, &["usb", "hue"]);
    send(&rig, Some(solid(NIGHT)), at(NIGHT));
    let gate = rig.hue.hold_stops();
    let handle = rig.handle();
    let hue_off = spawn(async move { apply_outputs_with(&handle, outputs(&["usb"])).await });
    while rig.hue.stops_entered() == 0 {
        std::thread::sleep(Duration::from_millis(2));
    }

    let mut dimmed = colour(0.2);
    dimmed.g = 40;
    let tuning = LightingTuning {
        solid: Some(dimmed.clone()),
        ..LightingTuning::default()
    };
    let retuned = block_on(retune_lighting(rig.handle(), tuning)).unwrap();
    assert_eq!(retuned.status.code, "RETUNE_DEFERRED");
    gate.add_permits(1);
    let done = block_on(hue_off).unwrap().unwrap();

    assert_eq!(done.snapshot.active_targets, vec![OutputTarget::Usb]);
    assert_eq!(levels(&rig), (Some(0.2), Some(0.2), YOURS));
    assert_eq!(snapshot(&rig).mode.solid, Some(dimmed));

    // What a refusal puts back is what ran, the dim included.
    rig.set_serial_connected(false);
    let refused = send(&rig, Some(kind_only(LightingModeKind::Ambilight)), None);
    assert_eq!(refused.status.code, "OUTPUTS_REFUSED");
    assert_eq!(levels(&rig), (Some(0.2), Some(0.2), YOURS));
}

/// Ambilight still runs while the night light waits its turn. Asked for again by its kind, it answers
/// that choice rather than going on from it.
#[test]
fn the_running_mode_asked_for_over_a_scene_still_on_its_way_is_at_the_users_brightness() {
    let _watchdog = Watchdog::arm(
        "the_running_mode_asked_for_over_a_scene_still_on_its_way_is_at_the_users_brightness",
        Duration::from_secs(20),
    );
    let rig = dimmed();
    let gate = rig.hue.hold_starts();
    let handle = rig.handle();
    let night = ApplyOutputsRequest {
        mode: Some(solid(NIGHT)),
        scene: at(NIGHT),
        ..outputs(&["usb", "hue"])
    };
    let night = spawn(async move { apply_outputs_with(&handle, night).await });
    while rig.hue.starts_entered() == 0 {
        std::thread::sleep(Duration::from_millis(2));
    }
    let handle = rig.handle();
    let back = spawn(async move {
        let request = tray_request(LightingModeKind::Ambilight);
        apply_outputs_with(&handle, request).await
    });
    rig.wait_in_the_queue(1);
    gate.add_permits(4);
    block_on(night).unwrap().unwrap();
    block_on(back).unwrap().unwrap();

    assert_eq!(snapshot(&rig).mode.kind, LightingModeKind::Ambilight);
    assert_eq!(levels(&rig), (Some(YOURS), None, YOURS));
    assert_eq!(rig.saved("lightingMode").unwrap().get("sceneLevel"), None);
}

/// An effect's brightness runs through another cell than its look.
#[test]
fn an_effect_scene_plays_at_its_level() {
    let rig = dimmed();
    let sunrise = LightingModeConfig {
        kind: LightingModeKind::Effect,
        effect: Some(EffectPayload {
            id: super::config::EffectId::Sunrise,
            brightness: 1.0,
            ..super::config::DEFAULT_EFFECT
        }),
        ..LightingModeConfig::default()
    };

    send(&rig, Some(sunrise), at(1.0));

    assert_eq!(levels(&rig), (Some(1.0), Some(1.0), YOURS));
}

// ---------------------------------------------------------------------------
// The tray's brightness: the slider's own way, without a window
// ---------------------------------------------------------------------------

pub(super) fn from_tray(rig: &Rig, brightness: f32) -> Option<String> {
    block_on(dim_from_tray(&rig.handle(), brightness))
        .expect("the step resolves")
        .map(|status| status.code)
}

#[test]
fn a_brightness_from_the_tray_is_the_users_and_keeps_the_look() {
    let rig = dimmed();
    send(&rig, Some(solid(0.55)), AT_YOURS);

    assert_eq!(from_tray(&rig, 0.75).as_deref(), Some("RETUNE_APPLIED"));

    assert_eq!(levels(&rig), (Some(0.75), None, 0.75));
    let running = snapshot(&rig).mode.solid.unwrap();
    assert_eq!((running.r, running.g, running.b), (255, 110, 20));
    // Shown in the open windows, which follow the snapshot, and saved as their slider's is.
    assert_eq!(rig.published().last().unwrap()["brightness"], json!(0.75));
    wait_until("the brightness was not saved", || {
        rig.saved("lightingMode")
            .is_some_and(|saved| saved["ambilight"]["brightness"] == json!(0.75))
    });
}

#[test]
fn a_brightness_from_the_tray_dims_a_scene_with_a_level_for_this_run_alone() {
    let rig = night();

    assert_eq!(from_tray(&rig, 0.25).as_deref(), Some("RETUNE_APPLIED"));

    assert_eq!(levels(&rig), (Some(0.25), Some(0.25), YOURS));
    wait_until("the level was not saved", || {
        rig.saved("lightingMode")
            .is_some_and(|saved| saved["sceneLevel"]["level"] == json!(0.25))
    });
    let saved = rig.saved("lightingMode").unwrap();
    assert_eq!(saved["solid"]["brightness"], json!(YOURS), "{saved}");
}

#[test]
fn a_brightness_from_the_tray_does_nothing_while_the_lights_are_off() {
    let rig = dimmed();
    send(&rig, Some(kind_only(LightingModeKind::Off)), None);

    assert_eq!(from_tray(&rig, 1.0), None);

    assert_eq!(levels(&rig), (None, None, YOURS));
}

/// A press while the lights are still coming up: the start it waits for lands at it.
#[test]
fn a_brightness_from_the_tray_during_a_start_lands_with_it() {
    let _watchdog = Watchdog::arm(
        "a_brightness_from_the_tray_during_a_start_lands_with_it",
        Duration::from_secs(20),
    );
    let rig = dimmed();
    let gate = rig.hue.hold_starts();
    let handle = rig.handle();
    let start = ApplyOutputsRequest {
        mode: Some(kind_only(LightingModeKind::Solid)),
        ..outputs(&["usb", "hue"])
    };
    let start = spawn(async move { apply_outputs_with(&handle, start).await });
    while rig.hue.starts_entered() == 0 {
        std::thread::sleep(Duration::from_millis(2));
    }
    let code = from_tray(&rig, 0.5);
    gate.add_permits(4);
    block_on(start).unwrap().unwrap();

    assert_eq!(snapshot(&rig).mode.kind, LightingModeKind::Solid);
    assert_eq!(levels(&rig), (Some(0.5), None, 0.5), "{code:?}");
}

// ---------------------------------------------------------------------------
// A scene from the tray: the request a window would send, made in Rust
// ---------------------------------------------------------------------------

fn play(
    rig: &Rig,
    mode: LightingModeConfig,
    level: Option<f32>,
    smoothing: Option<LightingSmoothingPreset>,
) -> Option<String> {
    let press = note_tray_press(&rig.handle());
    let play = TrayPlay {
        mode,
        level,
        smoothing,
    };
    block_on(play_from_tray(&rig.handle(), press, play))
        .expect("the scene resolves")
        .map(|status| status.code)
}

#[test]
fn a_scene_from_the_tray_plays_at_the_users_brightness_and_is_saved_as_the_windows_is() {
    let windowed = {
        let rig = dimmed();
        send(&rig, Some(solid(0.55)), AT_YOURS);
        rig.saved("lightingMode")
    };
    let rig = dimmed();

    let played = play(&rig, solid(0.55), None, None);

    assert_eq!(played.as_deref(), Some("OUTPUTS_APPLIED"));
    assert_eq!(
        snapshot(&rig).last_outcome.unwrap().origin,
        LightingOrigin::Tray
    );
    assert_eq!(levels(&rig), (Some(YOURS), None, YOURS));
    assert_eq!(rig.saved("lightingMode"), windowed);
    assert_eq!(rig.saved("lastLitKind"), Some(json!("solid")));
}

#[test]
fn a_scene_with_a_level_from_the_tray_leaves_the_users_brightness_alone() {
    let rig = dimmed();

    play(&rig, solid(NIGHT), Some(NIGHT), None);

    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
    let saved = rig.saved("lightingMode").unwrap();
    assert_eq!(saved["solid"]["brightness"], json!(YOURS), "{saved}");
}

/// The mode reads its smoothing from the settings, so the scene's has to be there first. Over the same
/// kind the light changes its look and goes on: no capture is opened again.
#[test]
fn an_ambilight_scene_from_the_tray_runs_at_its_smoothing_without_a_new_capture() {
    let rig = dimmed();
    let opened = rig.capture.asked().len();
    let mut film = film();
    film.ambilight.as_mut().unwrap().saturation = Some(1.1);

    play(&rig, film, None, Some(LightingSmoothingPreset::Subtle));

    let running = snapshot(&rig).mode.ambilight.unwrap();
    assert_eq!(running.saturation, Some(1.1));
    assert_eq!(
        running.lighting_smoothing_preset,
        Some(LightingSmoothingPreset::Subtle)
    );
    assert_eq!(rig.saved("lightingIntensityPreset"), Some(json!("subtle")));
    assert_eq!(rig.capture.asked().len(), opened);
}

/// The smoothing's write takes a moment. Whatever was chosen meanwhile is the newer choice.
#[test]
fn a_scene_from_the_tray_gives_way_to_what_was_chosen_while_it_was_getting_ready() {
    for newer in ["window", "tray"] {
        let rig = dimmed();
        let press = note_tray_press(&rig.handle());
        if newer == "window" {
            send(&rig, Some(kind_only(LightingModeKind::Off)), None);
        } else {
            note_tray_press(&rig.handle());
        }
        let before = snapshot(&rig).mode.kind;
        let scene = TrayPlay {
            mode: solid(NIGHT),
            level: Some(NIGHT),
            smoothing: None,
        };

        let played = block_on(play_from_tray(&rig.handle(), press, scene)).unwrap();

        assert!(played.is_none(), "{newer}");
        assert_eq!(snapshot(&rig).mode.kind, before);
    }
}

pub(super) fn boot() -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        mode: None,
        targets: None,
        lights: None,
        origin: LightingOrigin::Boot,
        scene: None,
    }
}

/// A login with the user's saved light on `targets`, before the page has asked for anything.
pub(super) fn at_login(mut saved: Value, targets: &[&str]) -> Rig {
    saved["lastOutputTargets"] = json!(targets);
    Rig::new(RigSetup {
        state: saved,
        ..RigSetup::default()
    })
}

pub(super) fn saved_ambilight() -> Value {
    json!({ "lightingMode": { "kind": "ambilight", "ambilight": { "brightness": YOURS } } })
}

/// Autostart before Wi-Fi is up: Film runs on the strip and Hue is to join it. Another scene of the same
/// kind changes the look, in a window and here, and says nothing about Hue.
#[test]
fn a_scene_of_the_running_kind_from_the_tray_leaves_hue_its_wait_for_the_bridge() {
    let rig = at_login(saved_ambilight(), &["usb", "hue"]);
    rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);
    block_on(apply_outputs_with(&rig.handle(), boot())).unwrap();
    assert_eq!(snapshot(&rig).active_targets, vec![OutputTarget::Usb]);
    let mut game = film();
    game.ambilight.as_mut().unwrap().saturation = Some(1.3);

    play(&rig, game, None, None);

    assert_eq!(
        snapshot(&rig).hue_held_out_reason,
        Some(HueLeftOutReason::Unreachable)
    );
    note_hue_reachable(&rig.handle(), false);
    note_hue_reachable(&rig.handle(), true);
    wait_until("Hue never joined", || {
        let snapshot = snapshot(&rig);
        snapshot.active_targets == vec![OutputTarget::Usb, OutputTarget::Hue]
            && snapshot.phase == LightingPhase::Idle
    });
    let running = snapshot(&rig).mode.ambilight.unwrap();
    assert_eq!(running.saturation, Some(1.3));
}

/// Dimmed by hand after twenty minutes and pressed again, it goes on at its own level.
#[test]
fn a_sunrise_scene_from_the_tray_goes_on_from_the_one_that_runs() {
    let wake_up = |started_at_ms| LightingModeConfig {
        kind: LightingModeKind::Effect,
        effect: Some(EffectPayload {
            id: super::config::EffectId::Sunrise,
            brightness: 1.0,
            started_at_ms,
            ..super::config::DEFAULT_EFFECT
        }),
        ..LightingModeConfig::default()
    };
    let rig = dimmed();
    let twenty_minutes_ago = super::config::unix_ms_now() - 1_200_000;
    send(&rig, Some(wake_up(None)), at(1.0));
    let mut running = wake_up(Some(twenty_minutes_ago)).effect;
    block_on(retune_lighting(
        rig.handle(),
        LightingTuning {
            effect: running.take(),
            scene: at(1.0),
            ..LightingTuning::default()
        },
    ))
    .unwrap();
    from_tray(&rig, 0.5);
    assert_eq!(levels(&rig), (Some(0.5), Some(0.5), YOURS));

    play(&rig, wake_up(None), Some(1.0), None);

    assert_eq!(levels(&rig), (Some(1.0), Some(1.0), YOURS));
    let started = snapshot(&rig).mode.effect.unwrap().started_at_ms;
    assert_eq!(started, Some(twenty_minutes_ago));
}

/// A picture runs Ambilight itself, and a scene is the user's choice, which ends it.
#[test]
fn a_scene_of_the_running_kind_from_the_tray_ends_a_preview() {
    let rig = dimmed();
    start_scene_lighting(&rig.handle(), SceneKind::Colour).unwrap();
    assert!(rig.state().scene_active());

    play(&rig, film(), Some(NIGHT), None);

    assert!(!rig.state().scene_active());
    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
}

// ---------------------------------------------------------------------------
// The menu is there before the page, whose launch restore comes after the press
// ---------------------------------------------------------------------------

/// `chosen` is still starting Hue when the page asks for the light of last time.
pub(super) fn overtaken_by_the_launch(rig: &Rig, chosen: ApplyOutputsRequest) {
    let gate = rig.hue.hold_starts();
    let handle = rig.handle();
    let chosen = spawn(async move { apply_outputs_with(&handle, chosen).await });
    wait_until("the choice never asked Hue", || {
        rig.hue.starts_entered() > 0
    });
    let before = snapshot(rig).revision;
    let handle = rig.handle();
    let launch = spawn(async move { apply_outputs_with(&handle, boot()).await });
    wait_until("the launch never arrived", || {
        snapshot(rig).revision > before
    });
    gate.add_permits(4);
    block_on(chosen).unwrap().unwrap();
    block_on(launch).unwrap().unwrap();
}

pub(super) fn night_from_the_tray() -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        mode: Some(solid(NIGHT)),
        scene: at(NIGHT),
        ..tray_request(LightingModeKind::Solid)
    }
}

#[test]
fn a_scene_chosen_before_the_page_was_there_outlives_its_launch_restore() {
    let _watchdog = Watchdog::arm(
        "a_scene_chosen_before_the_page_was_there_outlives_its_launch_restore",
        Duration::from_secs(20),
    );
    for launch_lights in ["resume", "off"] {
        let mut saved = saved_ambilight();
        saved["launchLights"] = json!(launch_lights);
        let rig = at_login(saved, &["usb", "hue"]);

        overtaken_by_the_launch(&rig, night_from_the_tray());

        assert_eq!(snapshot(&rig).mode.kind, LightingModeKind::Solid);
        assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
        assert_eq!(snapshot(&rig).mode.solid.unwrap().g, 110);
        let saved = rig.saved("lightingMode").unwrap();
        assert_eq!(saved["kind"], json!("solid"), "{saved}");
        assert_eq!(saved["sceneLevel"]["level"], json!(NIGHT), "{saved}");
        assert_eq!(saved["ambilight"]["brightness"], json!(YOURS), "{saved}");
    }
}

/// The lights were off last time, so the restore would have put them out again.
#[test]
fn lights_turned_on_before_the_page_was_there_stay_on() {
    let _watchdog = Watchdog::arm(
        "lights_turned_on_before_the_page_was_there_stay_on",
        Duration::from_secs(20),
    );
    let saved = json!({
        "lightingMode": { "kind": "off", "solid": colour(YOURS) },
        "lastLitKind": "solid",
    });
    let rig = at_login(saved, &["usb", "hue"]);

    overtaken_by_the_launch(&rig, tray_request(LightingModeKind::Solid));

    let running = snapshot(&rig).mode;
    assert_eq!(running.kind, LightingModeKind::Solid);
    assert_eq!(running.solid, Some(colour(YOURS)));
    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], json!("solid"));
}

/// The bridge is not on the network yet, which the launch waits for. What it brings back then is the
/// user's scene, and it is saved though the wait's own turn saves nothing.
#[test]
fn a_scene_chosen_before_the_page_was_there_waits_for_the_bridge_with_the_launch() {
    let _watchdog = Watchdog::arm(
        "a_scene_chosen_before_the_page_was_there_waits_for_the_bridge_with_the_launch",
        Duration::from_secs(20),
    );
    let rig = at_login(saved_ambilight(), &["hue"]);
    rig.hue
        .script_starts(&["TRANSIENT_RETRY_SCHEDULED", "TRANSIENT_RETRY_SCHEDULED"]);
    overtaken_by_the_launch(&rig, night_from_the_tray());
    assert_eq!(snapshot(&rig).mode.kind, LightingModeKind::Off);

    note_hue_reachable(&rig.handle(), false);
    note_hue_reachable(&rig.handle(), true);

    wait_until("the scene never came up", || {
        let snapshot = snapshot(&rig);
        snapshot.mode.kind == LightingModeKind::Solid && snapshot.phase == LightingPhase::Idle
    });
    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], json!("solid"));
}

/// The page asks while the scene's smoothing is written. It chose nothing, so it is no newer choice.
#[test]
fn a_launch_restore_does_not_overtake_a_scene_that_is_getting_ready() {
    let rig = at_login(saved_ambilight(), &["usb"]);
    let press = note_tray_press(&rig.handle());
    block_on(apply_outputs_with(&rig.handle(), boot())).unwrap();
    let scene = TrayPlay {
        mode: solid(NIGHT),
        level: Some(NIGHT),
        smoothing: None,
    };

    let played = block_on(play_from_tray(&rig.handle(), press, scene)).unwrap();

    assert!(played.is_some());
    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
}

/// The page asks behind an older choice that still starts Hue, and carries that one on. It is no newer
/// choice than the scene that is getting ready.
#[test]
fn a_launch_that_carries_a_choice_does_not_overtake_a_newer_scene_that_is_getting_ready() {
    let _watchdog = Watchdog::arm(
        "a_launch_that_carries_a_choice_does_not_overtake_a_newer_scene_that_is_getting_ready",
        Duration::from_secs(20),
    );
    let rig = at_login(saved_ambilight(), &["usb", "hue"]);
    let gate = rig.hue.hold_starts();
    let handle = rig.handle();
    let older = tray_request(LightingModeKind::Effect);
    let older = spawn(async move { apply_outputs_with(&handle, older).await });
    wait_until("the older choice never asked Hue", || {
        rig.hue.starts_entered() == 1
    });
    let press = note_tray_press(&rig.handle());
    let before = snapshot(&rig).revision;
    let handle = rig.handle();
    let launch = spawn(async move { apply_outputs_with(&handle, boot()).await });
    wait_until("the launch never arrived", || {
        snapshot(&rig).revision > before
    });
    let scene = TrayPlay {
        mode: solid(NIGHT),
        level: Some(NIGHT),
        smoothing: None,
    };
    let handle = rig.handle();
    let newer = spawn(async move { play_from_tray(&handle, press, scene).await });
    gate.add_permits(8);
    block_on(older).unwrap().unwrap();
    block_on(launch).unwrap().unwrap();
    let played = block_on(newer).unwrap().unwrap();

    assert!(played.is_some(), "the scene was dropped");
    assert_eq!(snapshot(&rig).mode.kind, LightingModeKind::Solid);
    assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS));
}

/// The page that asks after it takes nothing back from a choice that was newer than the scene.
#[test]
fn a_launch_behind_a_newer_choice_leaves_it_newer_than_a_scene_that_is_getting_ready() {
    let rig = at_login(saved_ambilight(), &["usb"]);
    let press = note_tray_press(&rig.handle());
    send(&rig, Some(kind_only(LightingModeKind::Effect)), None);
    block_on(apply_outputs_with(&rig.handle(), boot())).unwrap();
    let scene = TrayPlay {
        mode: solid(NIGHT),
        level: Some(NIGHT),
        smoothing: None,
    };

    let played = block_on(play_from_tray(&rig.handle(), press, scene)).unwrap();

    assert!(played.is_none());
    assert_eq!(snapshot(&rig).mode.kind, LightingModeKind::Effect);
}
