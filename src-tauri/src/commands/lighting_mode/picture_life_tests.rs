//! A picture's whole life, over everything it can interrupt and with everything that can end it. Each
//! case runs twice, once with a picture and once without: the lights, the Hue stream, what is saved and
//! what every window reads have to come out the same.

use serde_json::{json, Value};
use tauri::async_runtime::{block_on, spawn, JoinHandle};
use tauri::Manager;

use super::gone_output_tests::{away_changes, light_a_test, unplug, wait_until};
use super::hue_driver::HueDriver;
use super::outputs::{
    apply_outputs_with, release_hue_with, rerun_tray_lighting, run_tray_lighting,
    ApplyOutputsRequest, LightingOrigin,
};
use super::picture_press_tests::{
    choose_outputs, given_back, play, previewing, screen_goes, start, strip_is_dark,
};
use super::test_support::Rig;
use super::tuning::ScenePlay;
use super::{LightingModeConfig, LightingModeKind};
use crate::away::AwayWatch;
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::hue::state_store::HueRuntimeTriggerSource;
use crate::commands::preview::scene::stop_preview_scene;
use crate::commands::preview::session::{
    end_session, hold_preview, HoldPreviewPayload, PreviewSessionResult,
};
use crate::commands::preview::{PreviewSessionState, SceneKind};
use crate::commands::shell_state::ShellStateStore;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Over {
    Off(&'static [&'static str]),
    Mode(LightingModeKind, &'static [&'static str]),
    /// A scene of the app's own that plays at its own level.
    Level,
    /// A test pattern over Off, which the picture ends.
    Test,
    /// Another picture.
    Picture,
}

const STRIP: &[&str] = &["usb"];
const BOTH: &[&str] = &["usb", "hue"];
const HUE: &[&str] = &["hue"];

const OVERS: &[Over] = &[
    Over::Off(STRIP),
    Over::Off(BOTH),
    Over::Off(HUE),
    Over::Mode(LightingModeKind::Solid, STRIP),
    Over::Mode(LightingModeKind::Solid, BOTH),
    Over::Mode(LightingModeKind::Ambilight, BOTH),
    Over::Mode(LightingModeKind::Effect, STRIP),
    Over::Mode(LightingModeKind::Solid, HUE),
    Over::Level,
    Over::Test,
    Over::Picture,
];

/// How the bridge takes the picture.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Bridge {
    Answers,
    /// The start fails, or another app has the area.
    Refuses,
    /// The start failed and goes on trying by itself.
    Retries,
    /// The stream is up with no light in it.
    NoLights,
    /// The picture's end comes while the start is still asking.
    Slow,
    /// The stream goes while the picture plays, and the runtime is bringing it back.
    Reconnects,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum End {
    /// "Own screen", a click on the picture, Escape.
    Stop,
    SwitchOff,
    LedSetup,
    ScreenGone,
    /// The mode that is shown as running, pressed in the tray. Over Off its line is the on/off one.
    SameMode,
    Mode(LightingModeKind),
    Outputs(&'static [&'static str]),
    HueReleased,
    Unplugged,
    Locked,
    LockedAndBack,
    /// Back before the lock has had its turn: the lights never go out.
    LockedForAMoment,
    Quit,
}

const ENDS: &[End] = &[
    End::Stop,
    End::SwitchOff,
    End::LedSetup,
    End::ScreenGone,
    End::SameMode,
    End::Mode(LightingModeKind::Off),
    End::Mode(LightingModeKind::Effect),
    End::Outputs(STRIP),
    End::Outputs(HUE),
    End::Outputs(BOTH),
    End::Outputs(&[]),
    End::HueReleased,
    End::Unplugged,
    End::Locked,
    End::LockedAndBack,
    End::LockedForAMoment,
    End::Quit,
];

fn apply(rig: &Rig, kind: LightingModeKind, targets: Option<&[&str]>, scene: Option<ScenePlay>) {
    let request = ApplyOutputsRequest {
        mode: Some(LightingModeConfig {
            kind,
            ..LightingModeConfig::default()
        }),
        targets: targets.map(|names| names.iter().map(|name| name.to_string()).collect()),
        lights: None,
        origin: LightingOrigin::User,
        scene,
    };
    block_on(apply_outputs_with(&rig.handle(), request)).unwrap();
}

fn set_up(over: Over) -> Rig {
    let rig = previewing();
    rig.app.manage(AwayWatch::default());
    match over {
        Over::Off(targets) => {
            apply(&rig, LightingModeKind::Solid, Some(targets), None);
            apply(&rig, LightingModeKind::Off, None, None);
        }
        Over::Mode(kind, targets) => apply(&rig, kind, Some(targets), None),
        Over::Level => {
            let level = Some(ScenePlay::at(Some(0.35)));
            apply(&rig, LightingModeKind::Solid, Some(STRIP), level);
        }
        Over::Test | Over::Picture => apply(&rig, LightingModeKind::Off, Some(BOTH), None),
    }
    rig
}

fn end(rig: &Rig, end: End) {
    let app = rig.handle();
    match end {
        End::Stop => {
            block_on(stop_preview_scene(app)).unwrap();
        }
        End::SwitchOff => {
            end_session(&app).unwrap();
        }
        End::LedSetup => {
            let session = rig.app.state::<PreviewSessionState>();
            hold_preview(app, session, HoldPreviewPayload { held: true }).unwrap();
        }
        End::ScreenGone => screen_goes(rig),
        End::SameMode => match rig.state().snapshot.read().mode.kind {
            LightingModeKind::Off => run_tray_lighting(&app, LightingModeKind::Off),
            kind => rerun_tray_lighting(&app, kind),
        },
        End::Mode(kind) => apply(rig, kind, None, None),
        End::Outputs(targets) => choose_outputs(rig, targets),
        End::HueReleased => {
            let trigger = HueRuntimeTriggerSource::DeviceSurface;
            block_on(release_hue_with(&app, trigger)).unwrap();
        }
        End::Unplugged => {
            unplug(rig);
        }
        End::Locked => away_changes(rig, true),
        End::LockedAndBack => {
            away_changes(rig, true);
            rig.wait_for_rest();
            away_changes(rig, false);
        }
        End::LockedForAMoment => {
            let state = rig.state();
            let turn = state.hold_transition_for_tests();
            away_changes(rig, true);
            rig.wait_in_the_queue(1);
            away_changes(rig, false);
            rig.wait_in_the_queue(2);
            drop(turn);
        }
        End::Quit => {
            rig.state().mark_closing();
            super::stop_lighting_blocking(&app).unwrap();
        }
    }
}

fn script(rig: &Rig, bridge: Bridge) {
    match bridge {
        Bridge::Answers | Bridge::Slow | Bridge::Reconnects => {}
        Bridge::Refuses => rig.hue.script_start_with_details(
            "CONFIG_NOT_READY_GATE_BLOCKED",
            "gate; readiness: HUE_STREAM_NOT_READY, active_streamer_exists",
        ),
        Bridge::Retries => rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]),
        Bridge::NoLights => rig.hue.script_starts(&["HUE_STREAM_RUNNING_NO_LIGHTS"]),
    }
}

/// Plays a picture over what `over` left, up to where it ends. The press that still waits for the bridge.
fn picture(
    rig: &Rig,
    over: Over,
    bridge: Bridge,
) -> Option<JoinHandle<Result<PreviewSessionResult, String>>> {
    if over == Over::Test {
        light_a_test(rig);
    }
    if bridge == Bridge::Slow {
        let gate = rig.hue.hold_starts();
        let entered = rig.hue.starts_entered();
        let pressed = spawn(start(rig, SceneKind::Spiral));
        wait_until("the bridge was not asked", || {
            rig.hue.starts_entered() > entered
        });
        gate.add_permits(64);
        // The gate is open from here on, for the picture and whatever follows.
        return Some(pressed);
    }
    script(rig, bridge);
    if over == Over::Picture {
        play(rig, SceneKind::Sunset);
    }
    let played = block_on(start(rig, SceneKind::Spiral)).unwrap();
    let hue_alone = matches!(over, Over::Off(HUE) | Over::Mode(_, HUE));
    let nothing_to_light = hue_alone && !matches!(bridge, Bridge::Answers | Bridge::Reconnects);
    let expected = if nothing_to_light {
        "PREVIEW_SCENE_NO_OUTPUT"
    } else {
        "PREVIEW_SCENE_STARTED"
    };
    assert_eq!(played.status.code, expected, "{over:?} {bridge:?}");
    None
}

/// All there is to tell a picture by once it is over.
pub(crate) fn facts(rig: &Rig) -> Value {
    let mut snapshot = json!(rig.state().snapshot.read());
    for counted in ["revision", "requestId", "lastOutcome", "endedTestRun"] {
        snapshot.as_object_mut().unwrap().remove(counted);
    }
    let running = rig.running();
    let state = rig.state();
    let intent = state.outputs.intent();
    let mut saved = rig.app.state::<ShellStateStore>().snapshot().state;
    saved.as_mut().map(|state| state.remove("ledPreviewBar"));
    json!({
        "running": running,
        "worker": rig.worker_running(),
        "shown": snapshot,
        "wanted": format!("{:?} {:?} {:?}", intent.kind, intent.targets, intent.missing),
        "retuned at": state.tuning.accepting_brightness(),
        "saved": saved,
        "hue": {
            "streams": rig.hue.streaming(),
            "active": rig.hue.runtime_active(),
            "is": state.outputs.hue_belongs_to(),
        },
        "picture": !given_back(rig),
    })
}

pub(crate) fn last_packet(rig: &Rig) -> Option<Vec<u8>> {
    rig.log.packets().pop().map(|(_, packet)| packet)
}

/// The facts once nothing can change them any more.
pub(crate) fn settled(rig: &Rig) -> Value {
    rig.wait_for_rest();
    // A setting saved a moment ago is still applied anew, and that turn is not read halfway.
    let state = rig.state();
    let _turn = state.hold_transition_for_tests();
    facts(rig)
}

fn comes_out_as_without_a_picture(over: Over, bridge: Bridge, last: End) -> Result<(), String> {
    let case = format!("over {over:?}, the bridge {bridge:?}, ended by {last:?}");
    let (without, strip_without) = {
        let rig = set_up(over);
        if bridge == Bridge::Reconnects {
            rig.hue.starts_to_reconnect();
        }
        end(&rig, last);
        (settled(&rig), last_packet(&rig))
    };
    let rig = set_up(over);
    let stops = rig.hue.stop_lights().len();
    let pressed = picture(&rig, over, bridge);
    if bridge == Bridge::Reconnects {
        rig.hue.starts_to_reconnect();
    }
    end(&rig, last);
    if let Some(pressed) = pressed {
        block_on(pressed).unwrap().unwrap();
    }
    let with = settled(&rig);

    let mut wrong = Vec::new();
    for (name, wanted) in without.as_object().unwrap() {
        if with[name] != *wanted {
            wrong.push(format!(
                "{name}\n   with    {}\n   without {wanted}",
                with[name]
            ));
        }
    }
    // A worker's frames come and go; anything else the strip holds is dark, or what it would have shown.
    let holds = !matches!(
        with["running"]["kind"].as_str(),
        Some("ambilight" | "effect")
    );
    let there = last != End::Unplugged && !rig.log.packets().is_empty();
    if holds && there && !strip_is_dark(&rig) && last_packet(&rig) != strip_without {
        wrong.push("the strip shows the picture".to_string());
    }
    // Only an Off, pressed or for a user who left, turns Hue off.
    let puts_out = matches!(
        last,
        End::Mode(LightingModeKind::Off) | End::SameMode | End::Locked | End::LockedAndBack
    );
    let put_out = rig.hue.stop_lights()[stops..].contains(&HueLightsAfterStop::TurnOff);
    if put_out && !puts_out {
        wrong.push("the lamps were turned off".to_string());
    }
    if wrong.is_empty() {
        Ok(())
    } else {
        Err(format!("{case}\n  {}", wrong.join("\n  ")))
    }
}

fn hold(cases: impl Iterator<Item = (Over, Bridge, End)>) {
    let wrong: Vec<String> = cases
        .filter(|(over, _, last)| match last {
            // A picture on Hue alone goes on without the strip, as a mode does.
            End::Unplugged => !matches!(over, Over::Off(HUE) | Over::Mode(_, HUE)),
            // Nothing puts a picture over Off out, so it plays on.
            End::LockedForAMoment => matches!(over, Over::Mode(..) | Over::Level),
            _ => true,
        })
        .filter_map(|(over, bridge, last)| comes_out_as_without_a_picture(over, bridge, last).err())
        .collect();
    assert!(
        wrong.is_empty(),
        "{} cases differ:\n{}",
        wrong.len(),
        wrong.join("\n")
    );
}

#[test]
fn every_end_of_a_picture_leaves_what_it_interrupted() {
    let all = OVERS
        .iter()
        .flat_map(|&over| ENDS.iter().map(move |&last| (over, Bridge::Answers, last)));
    hold(all);
}

/// The interrupted mode ran on Hue, and would have gone on through the reconnect.
#[test]
fn a_stream_that_drops_under_a_picture_takes_no_mode_with_it() {
    let all = OVERS
        .iter()
        .filter(|over| matches!(over, Over::Mode(_, BOTH | HUE)))
        .flat_map(|&over| {
            ENDS.iter()
                .map(move |&last| (over, Bridge::Reconnects, last))
        });
    hold(all);
}

/// Where a picture has to open the stream itself.
#[test]
fn a_bridge_that_will_not_play_along_leaves_nothing_behind_a_picture() {
    let all = [Over::Off(BOTH), Over::Off(HUE)]
        .into_iter()
        .flat_map(|over| {
            [
                Bridge::Refuses,
                Bridge::Retries,
                Bridge::NoLights,
                Bridge::Slow,
            ]
            .into_iter()
            .flat_map(move |bridge| ENDS.iter().map(move |&last| (over, bridge, last)))
        });
    hold(all);
}
