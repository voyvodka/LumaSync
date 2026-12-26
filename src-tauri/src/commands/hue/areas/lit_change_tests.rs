//! Lights that come to, or leave, the area while this app lights it: over everything Hue can be lit by,
//! with everything the bridge can do about it, and with whatever is pressed meanwhile. Whatever happens,
//! the lights, the stream, what is saved and what every window reads come out as if the change had never
//! been tried, or as if the area had been deleted here where somebody deleted it. Where it is an app's
//! light, so do the user's own once that app has closed.

use serde_json::{json, Value};
use tauri::async_runtime::{block_on, spawn, spawn_blocking, JoinHandle};
use tauri::test::MockRuntime;
use tauri::{AppHandle, Manager};

use super::super::super::lighting_mode::hue_driver::HueDriver;
use super::super::super::lighting_mode::outputs::{
    apply_outputs_with, dim_from_tray, release_hue_of_its_area, release_hue_with, restart_hue_with,
    AppLighting, ApplyOutputsRequest, LightingOrigin,
};
use super::super::super::lighting_mode::{
    app_closes, app_starts, away_changes, choose, colour, given_back, last_packet, light_a_test,
    open_hue_for_a_test, play, settled, start, stop_lighting_blocking, strip_is_dark, unplug,
    wait_until, with_preview, with_the_rule, LightingModeConfig,
    LightingModeKind::{self, Ambilight, Effect, Off, Solid},
    LightingRuntimeState, Rig, RigSetup, YOURS,
};
use super::super::super::local_outputs::LocalOutputRegistry;
use super::super::super::preview::scene::stop_preview_scene;
use super::super::super::preview::SceneKind;
use super::super::light_restore::HueLightsAfterStop;
use super::super::state_store::HueRuntimeTriggerSource;
use super::super::test_bridge::areas::Meets;
use super::change::Work;
use super::commands::{answer, say_delete, say_save, say_undo};
use super::tests::{salon, House};
use super::wire::{HueAreaChange, HueAreaChangeResult, HueAreaPart};
use crate::app_light::saved::AppLight;
use crate::app_light::watch::{AppLights, Lights};
use crate::test_wait::FAR_OFF;

const STRIP: &[&str] = &["usb"];
const BOTH: &[&str] = &["usb", "hue"];
const HUE: &[&str] = &["hue"];

/// What Hue is lit by.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Over {
    Mode(LightingModeKind, &'static [&'static str]),
    /// A test picture that opened the stream, over Off.
    Picture,
    /// One over a mode that has it.
    PictureOverMode,
    /// LED Setup's test, which opened the stream over a mode on the strip.
    Test,
    /// Hue dropped, and is being brought back.
    Reconnects,
    /// The light of an app: this scene, over the user's own mode on these, or over what they switched off.
    App(&'static str, LightingModeKind, &'static [&'static str]),
}

impl Over {
    fn is_an_apps(self) -> bool {
        matches!(self, Over::App(..))
    }

    /// Over lights that were off an app's are handed back, not switched off.
    fn hands_back(self) -> bool {
        matches!(self, Over::App(_, Off, _))
    }
}

const OVERS: &[Over] = &[
    Over::Mode(Solid, BOTH),
    Over::Mode(Solid, HUE),
    Over::Mode(Ambilight, BOTH),
    Over::Mode(Effect, HUE),
    Over::Picture,
    Over::PictureOverMode,
    Over::Test,
    Over::Reconnects,
    Over::App("campfire", Solid, BOTH),
    Over::App("film", Solid, BOTH),
    Over::App("campfire", Solid, HUE),
    Over::App("campfire", Off, BOTH),
    Over::App("film", Off, HUE),
];

/// What the bridge does with the change.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Bridge {
    Takes,
    Refuses,
    /// It says yes and does nothing.
    EmptyYes,
    /// One of the two lights that come is not there.
    InPart,
    /// No answer to the write, which was done.
    Silent,
    /// Nor to anything after it: nobody saw what came of the write.
    Deaf,
    /// It still reports a stream once ours has ended.
    HoldsOn,
    /// Our own stream does not say that it has ended.
    NoEnd,
    /// Somebody renamed it while Hue let go.
    Renamed,
}

const BRIDGES: &[(Bridge, &str)] = &[
    (Bridge::Takes, "HUE_AREA_SAVED"),
    (Bridge::Refuses, "HUE_AREA_REFUSED"),
    (Bridge::EmptyYes, "HUE_AREA_REFUSED"),
    (Bridge::InPart, "HUE_AREA_IN_PART"),
    (Bridge::Silent, "HUE_AREA_SAVED"),
    (Bridge::Deaf, "HUE_AREA_OUTCOME_UNKNOWN"),
    (Bridge::HoldsOn, "HUE_AREA_STILL_LIT"),
    (Bridge::NoEnd, "HUE_AREA_STILL_LIT"),
    (Bridge::Renamed, "HUE_AREA_CHANGED_ELSEWHERE"),
];

/// Where the change is when something is pressed.
#[derive(Clone, Copy, Debug, PartialEq)]
enum At {
    LetGo,
    Write,
    Start,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Press {
    Mode(LightingModeKind),
    /// Off and on again before the first of them had its turn.
    OffAndOn,
    /// The brightness of what runs.
    Dimmed,
    /// The strip and Hue, each by its own switch.
    Lights(&'static [&'static str]),
    HueReleased,
    HueRestarted,
    Unplugged,
    Locked,
    LockedAndBack,
    PictureStopped,
    PicturePlayed,
    /// The last window of the app whose light it is goes.
    AppCloses,
    /// A listed app has been in front for long enough.
    AppStarts,
    Quit,
}

const PRESSES: &[Press] = &[
    Press::Mode(Off),
    Press::Mode(Effect),
    Press::Mode(Solid),
    Press::OffAndOn,
    Press::Lights(STRIP),
    Press::Lights(HUE),
    Press::Lights(BOTH),
    Press::Lights(&[]),
    Press::HueReleased,
    Press::HueRestarted,
    Press::Unplugged,
    Press::Locked,
    Press::LockedAndBack,
    Press::PictureStopped,
    Press::PicturePlayed,
    Press::AppCloses,
    Press::AppStarts,
    Press::Quit,
];

fn set_up(over: Over) -> House {
    let house = without_the_app(over);
    if let Over::App(scene, ..) = over {
        app_starts(&house.rig, &AppLight::Scene(scene.to_string())).unwrap();
    }
    assert_eq!(
        house.rig.hue.live_area().as_deref(),
        Some("area-1"),
        "setup"
    );
    house
}

/// What the user had, where `over` is the light of an app.
fn without_the_app(over: Over) -> House {
    let rig = with_preview(Rig::new(RigSetup {
        state: json!({ "hueChangeableAreas": ["area-1"] }),
        ..RigSetup::default()
    }));
    rig.save_strip_as(DESK);
    with_the_rule(&rig);
    match over {
        Over::Mode(kind, targets) => choose(&rig, kind, targets),
        Over::Picture => {
            choose(&rig, Solid, BOTH);
            choose(&rig, Off, BOTH);
            play(&rig, SceneKind::Spiral);
        }
        Over::PictureOverMode => {
            choose(&rig, Solid, BOTH);
            play(&rig, SceneKind::Spiral);
        }
        Over::Test => {
            choose(&rig, Ambilight, STRIP);
            open_hue_for_a_test(&rig);
            light_a_test(&rig);
        }
        Over::Reconnects => {
            choose(&rig, Ambilight, BOTH);
            rig.hue.stream_drops();
        }
        Over::App(_, kind, targets) => {
            let mut theirs = outputs(targets);
            theirs.mode = Some(colour(40, YOURS));
            block_on(apply_outputs_with(&rig.handle(), theirs)).unwrap();
            if kind != Solid {
                choose(&rig, kind, targets);
            }
        }
    }
    House::over(rig, vec![salon()])
}

/// The left Play goes, and the lamp and the strip in the study come.
fn swap() -> Value {
    json!({
        "removed": ["ent-left"],
        "added": [
            { "serviceId": "ent-floor", "points": [{ "x": 0, "y": 0.5, "z": 0 }] },
            { "serviceId": "ent-strip", "points": [{ "x": -0.5, "y": 0.9, "z": 0 }, { "x": 0.5, "y": 0.9, "z": 0 }] },
        ],
    })
}

fn saving(house: &House) -> JoinHandle<HueAreaChangeResult> {
    let app = house.rig.handle();
    let bridge = house.bridge();
    let revision = house.revision();
    let change: HueAreaChange = serde_json::from_value(swap()).unwrap();
    spawn(async move {
        let report = Work { app: &app, bridge }
            .save("area-1", &revision, &change)
            .await;
        answer(&app, report, say_save)
    })
}

fn undoing(house: &House, saved: &HueAreaChangeResult) -> JoinHandle<HueAreaChangeResult> {
    let app = house.rig.handle();
    let bridge = house.bridge();
    let id = saved.undo.as_ref().expect("an undo on offer").id;
    spawn(async move {
        let report = Work { app: &app, bridge }.undo(id).await;
        answer(&app, report, say_undo)
    })
}

fn deleting(house: &House) -> JoinHandle<HueAreaChangeResult> {
    let app = house.rig.handle();
    let bridge = house.bridge();
    let revision = house.revision();
    spawn(async move {
        let report = Work { app: &app, bridge }.delete("area-1", &revision).await;
        answer(&app, report, say_delete)
    })
}

fn script(house: &House, bridge: Bridge) {
    let hue = &house.hue;
    match bridge {
        Bridge::Takes => {}
        Bridge::Refuses => hue.next_writes(vec![Meets::No(400, "too many lights")]),
        Bridge::EmptyYes => hue.next_writes(vec![Meets::EmptyYes]),
        Bridge::InPart => hue.next_writes(vec![Meets::InPart(|area| {
            let lights = area["locations"]["service_locations"].as_array_mut();
            lights.unwrap().pop();
        })]),
        Bridge::Silent => hue.next_writes(vec![Meets::Silence { done: true }]),
        Bridge::Deaf => hue.goes_deaf_after_the_next_write(),
        // The area is ours for as long as we stream, whatever the bridge says of it.
        Bridge::HoldsOn => hue.behind_our_back(|areas| areas[0]["status"] = json!("active")),
        Bridge::NoEnd => house.rig.hue.script_let_go(&["HUE_STOP_TIMEOUT_PARTIAL"]),
        Bridge::Renamed => {}
    }
}

fn mode(kind: LightingModeKind) -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        mode: Some(LightingModeConfig {
            kind,
            ..LightingModeConfig::default()
        }),
        targets: None,
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    }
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

/// The strip as a light.
const DESK: &str = "desk";

fn lights(on: &[&str]) -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        targets: None,
        lights: Some(
            [(DESK, "usb"), ("hue", "hue")]
                .map(|(id, output)| (id.to_string(), on.contains(&output)))
                .into(),
        ),
        ..outputs(&[])
    }
}

/// Presses, and is back once what was pressed waits for its turn.
fn press(rig: &Rig, pressed: Press) -> Vec<JoinHandle<()>> {
    let app = rig.handle();
    let before = rig.state().waiting_for_the_turn();
    let sends = |app: AppHandle<MockRuntime>, request: ApplyOutputsRequest| {
        let ahead = rig.state().waiting_for_the_turn();
        let sent = spawn(async move {
            apply_outputs_with(&app, request).await.unwrap();
        });
        // Nothing holds the turn while an area is deleted, and what is pressed has it at once.
        wait_until("what was pressed never asked for its turn", || {
            rig.state().waiting_for_the_turn() > ahead || sent.inner().is_finished()
        });
        sent
    };
    let on_its_way = match pressed {
        Press::Mode(kind) => vec![sends(app, mode(kind))],
        Press::OffAndOn => {
            let off = sends(app.clone(), mode(Off));
            vec![off, sends(app, mode(Solid))]
        }
        Press::Dimmed => vec![spawn(async move {
            dim_from_tray(&app, 0.4).await.unwrap();
        })],
        Press::Lights(targets) => vec![sends(app, lights(targets))],
        Press::HueReleased => vec![spawn(async move {
            let trigger = HueRuntimeTriggerSource::DeviceSurface;
            release_hue_with(&app, trigger).await.unwrap();
        })],
        Press::HueRestarted => vec![spawn(async move {
            restart_hue_with(&app).await.unwrap();
        })],
        Press::Unplugged => {
            unplug(rig);
            Vec::new()
        }
        Press::Locked => {
            away_changes(rig, true);
            Vec::new()
        }
        Press::LockedAndBack => {
            away_changes(rig, true);
            wait_until("the lock never asked for its turn", || {
                let state = rig.state();
                state.waiting_for_the_turn() > before || !state.has_work_under_way()
            });
            away_changes(rig, false);
            Vec::new()
        }
        Press::PictureStopped => vec![spawn(async move {
            stop_preview_scene(app).await.unwrap();
        })],
        Press::PicturePlayed => {
            let played = start(rig, SceneKind::Sunset);
            vec![spawn(async move {
                played.await.unwrap();
            })]
        }
        Press::AppCloses => {
            let (lights, turn) = (AppLighting(app), rule(rig).turn_for_tests());
            vec![spawn_blocking(move || lights.give_back(&turn))]
        }
        Press::AppStarts => {
            let (lights, turn) = (AppLighting(app), rule(rig).turn_for_tests());
            let light = AppLight::Scene("party".to_string());
            vec![spawn_blocking(move || lights.start(&light, &turn).unwrap())]
        }
        Press::Quit => {
            rig.state().mark_closing();
            vec![spawn_blocking(move || {
                stop_lighting_blocking(&app).unwrap();
            })]
        }
    };
    // A dim goes past the turn, and a quit has said so already. Some have nothing to do over this light.
    if !matches!(pressed, Press::Dimmed | Press::Quit) {
        wait_until("what was pressed never asked for its turn", || {
            let state = rig.state();
            let is_over = on_its_way.iter().all(|sent| sent.inner().is_finished());
            state.waiting_for_the_turn() > before || (is_over && !state.has_work_under_way())
        });
    }
    on_its_way
}

fn rule(rig: &Rig) -> tauri::State<'_, AppLights> {
    rig.app.state::<AppLights>()
}

/// Presses with nothing changed. The turn is as busy as a change has it: a press that a newer one overtakes
/// has none.
fn press_alone(rig: &Rig, pressed: Press) {
    let lighting = rig.state();
    let turn = lighting.hold_transition_for_tests();
    let on_its_way = press(rig, pressed);
    drop(turn);
    for sent in on_its_way {
        block_on(sent).unwrap();
    }
}

/// One more than the `ahead` that did waits for the turn the change has.
fn waits_its_turn(rig: &Rig, ahead: usize) {
    wait_until("what was pressed never asked for its turn", || {
        rig.state().waiting_for_the_turn() > ahead
    });
}

/// `settled`, and what a light that stands still has sent last: to the lamps since they were last asked.
fn all_there_is(rig: &Rig) -> Value {
    let mut all = settled(rig);
    let lamps = rig.hue.newest_target().map(|colour| format!("{colour:?}"));
    if all["running"]["kind"] == "solid" {
        let lit = all["running"]["targets"].to_string();
        if lit.contains("usb") {
            all["the strip holds"] = json!(last_packet(rig));
        }
        if lit.contains("hue") {
            all["the lamps hold"] = json!(lamps);
        }
    }
    all
}

const HEARD: &str = "the rule heard";
const DARK: &str = "the strip is dark";

/// Those once nothing moves any more, with what the rule for apps heard, and for the light of an app those
/// from after its end too.
fn to_the_end(rig: &Rig, over: Over) -> Vec<Value> {
    let is_an_apps = over.is_an_apps() || rig.state().outputs.holds_app_light();
    let rests = || {
        let mut all = all_there_is(rig);
        all[HEARD] = json!(heard(rig));
        if is_an_apps && all["running"]["kind"] == "off" {
            all[DARK] = json!(rig.log.packets().is_empty() || strip_is_dark(rig));
        }
        all
    };
    let mut all = vec![rests()];
    if is_an_apps {
        if rig.state().scene_active() {
            // The end of an app waits for a picture.
            block_on(stop_preview_scene(rig.handle())).unwrap();
        }
        app_closes(rig);
        // Whoever locked the computer is back, and finds what is theirs.
        away_changes(rig, false);
        all.push(rests());
    }
    all
}

/// Without the holds: the end of a test crosses with what ended it.
fn heard(rig: &Rig) -> Vec<String> {
    let mut all = rule(rig).heard_for_tests();
    all.retain(|said| !said.starts_with("Hold(") && !said.starts_with("GoOn("));
    all
}

fn differ_to_the_end(case: &str, are: &[Value], wanted: &[Value]) -> Vec<String> {
    assert_eq!(are.len(), wanted.len(), "{case}");
    let closed = format!("{case}, once the app has closed");
    let steps = are.iter().zip(wanted).zip([case, &closed]);
    steps
        .flat_map(|((is, wanted), step)| differs(step, is, wanted))
        .collect()
}

fn differs(case: &str, is: &Value, wanted: &Value) -> Vec<String> {
    let names = wanted.as_object().unwrap().iter();
    names
        .filter(|(name, wanted)| is[name.as_str()] != **wanted)
        .map(|(name, wanted)| {
            format!(
                "{case}: {name}\n   with    {}\n   without {wanted}",
                is[name.as_str()]
            )
        })
        .collect()
}

fn hold(wrong: Vec<String>) {
    assert!(
        wrong.is_empty(),
        "{} facts differ:\n{}",
        wrong.len(),
        wrong.join("\n")
    );
}

/// The stream of `Over::Reconnects` is a new one by the end, and up.
fn never_tried(over: Over) -> House {
    match over {
        Over::Reconnects => set_up(Over::Mode(Ambilight, BOTH)),
        over => set_up(over),
    }
}

// ---------------------------------------------------------------------------
// The bridge
// ---------------------------------------------------------------------------

#[test]
fn whatever_the_bridge_makes_of_it_hue_comes_back_to_what_it_lit() {
    let mut wrong = Vec::new();
    for &over in OVERS {
        let without = to_the_end(&never_tried(over).rig, over);
        for &(bridge, code) in BRIDGES {
            let case = format!("over {over:?}, the bridge {bridge:?}");
            let house = set_up(over);
            script(&house, bridge);
            let saved = if bridge == Bridge::Renamed {
                let gate = house.rig.hue.hold_stops();
                let saved = saving(&house);
                wait_until("Hue lets go", || house.rig.hue.let_go_entered() == 1);
                house
                    .hue
                    .behind_our_back(|areas| areas[0]["metadata"]["name"] = json!("Phone"));
                gate.add_permits(64);
                saved
            } else {
                saving(&house)
            };
            let saved = block_on(saved).unwrap();
            assert_eq!(saved.status.code, code, "{case}: {:?}", saved.status);
            let is_there = house.hue.area("area-1")["locations"] != salon()["locations"];
            let landed = matches!(
                bridge,
                Bridge::Takes | Bridge::InPart | Bridge::Silent | Bridge::Deaf
            );
            assert_eq!(is_there, landed, "{case}");
            let with = to_the_end(&house.rig, over);
            wrong.extend(differ_to_the_end(&case, &with, &without));
        }
    }
    hold(wrong);
}

/// The stream the new one starts on is the area as it was left: written, and read again.
#[test]
fn hue_comes_back_after_the_area_was_written_and_the_strip_is_never_touched() {
    let house = set_up(Over::Mode(Ambilight, BOTH));
    let log = &house.rig.log;
    log.clear();
    let gate = house.rig.hue.hold_starts();
    let starts = house.rig.hue.starts_entered();

    let saved = saving(&house);

    wait_until("Hue starts again", || {
        house.rig.hue.starts_entered() > starts
    });
    let lights = house.hue.area("area-1")["locations"]["service_locations"].clone();
    assert_eq!(lights.as_array().unwrap().len(), 3, "written by then");
    assert!(!house.rig.hue.streaming());
    let before = log.packets().len();
    wait_until("the strip goes on", || log.packets().len() > before + 2);
    let shown = house.rig.state().snapshot.read();
    assert_eq!(
        json!(shown.phase),
        "startingHue",
        "every window says that Hue comes up"
    );
    gate.add_permits(1);
    let saved = block_on(saved).unwrap();
    assert_eq!(saved.status.code, "HUE_AREA_SAVED");
    assert_eq!(saved.area.unwrap().channels.len(), 5);
    // Another start of the mode would show here.
    assert_eq!(log.events(), ["hue:let-go", "hue:start"]);
    assert!(house.rig.hue.received_frame(FAR_OFF / 2));
}

/// Solid is sent once, so the new stream would stay black without it, and be too bright after a dim.
#[test]
fn a_solid_colour_is_on_the_stream_that_comes_back() {
    let colour_after = |dimmed: bool| {
        let house = set_up(Over::Mode(Solid, BOTH));
        let before = house.rig.hue.newest_target().expect("setup: a colour");
        if dimmed {
            save_and_press(&house, At::Write, Press::Dimmed);
        } else {
            block_on(saving(&house)).unwrap();
        }
        let after = house.rig.hue.newest_target().expect("no colour was sent");
        (format!("{before:?}"), format!("{after:?}"))
    };
    let (before, after) = colour_after(false);
    assert_eq!(after, before);
    let (before, after) = colour_after(true);
    assert_ne!(after, before, "the brightness from before the dim");
}

/// The lights and the places belong to one write, and what of it is there can be taken back.
#[test]
fn a_change_that_came_in_part_is_named_and_can_be_taken_back_while_lit() {
    let house = set_up(Over::Mode(Solid, BOTH));
    script(&house, Bridge::InPart);
    let saved = block_on(saving(&house)).unwrap();
    assert_eq!(saved.not_saved, [HueAreaPart::Lights]);
    let undone = house.undo_last(&saved);
    assert_eq!(undone.status.code, "HUE_AREA_UNDONE", "{:?}", undone.status);
    let now = house.hue.area("area-1");
    assert_eq!(now["locations"], salon()["locations"]);
    assert!(house.rig.hue.streaming());
}

// ---------------------------------------------------------------------------
// Hue does not come back
// ---------------------------------------------------------------------------

/// The bridge went silent, or another app took the area: as after Start again that failed.
#[test]
fn hue_that_does_not_come_back_leaves_what_a_failed_restart_leaves() {
    let refusals: [(&str, Option<&str>); 4] = [
        ("HUE_BRIDGE_UNREACHABLE", None),
        (
            "CONFIG_NOT_READY_GATE_BLOCKED",
            Some("gate; readiness: HUE_STREAM_NOT_READY, HUE_STREAM_NOT_READY_ACTIVE_STREAMER"),
        ),
        ("TRANSIENT_RETRY_SCHEDULED", None),
        ("AUTH_INVALID_CREDENTIALS", None),
    ];
    let mut wrong = Vec::new();
    for over in [
        Over::Mode(Solid, BOTH),
        Over::Mode(Ambilight, BOTH),
        Over::Mode(Solid, HUE),
        Over::App("campfire", Solid, BOTH),
        Over::App("film", Off, BOTH),
    ] {
        for refusal in refusals {
            let restarted = set_up(over);
            restarted.rig.hue.rescript_starts(&[refusal]);
            block_on(restart_hue_with(&restarted.rig.handle())).unwrap();
            let without = to_the_end(&restarted.rig, over);
            drop(restarted);

            let house = set_up(over);
            house.rig.hue.rescript_starts(&[refusal]);
            let saved = block_on(saving(&house)).unwrap();
            assert_eq!(saved.status.code, "HUE_AREA_SAVED");
            let with = to_the_end(&house.rig, over);
            let case = format!("over {over:?}, the start {}", refusal.0);
            wrong.extend(differ_to_the_end(&case, &with, &without));
        }
    }
    hold(wrong);
}

/// A mode of the user's runs on without its stream, for Start again. An app's light nobody can start again:
/// it is over, as with any last output that goes, and nothing comes back when the app closes.
#[test]
fn an_apps_light_on_hue_alone_ends_with_a_hue_that_does_not_come_back() {
    let mut wrong = Vec::new();
    for over in [
        Over::App("campfire", Solid, HUE),
        Over::App("film", Off, HUE),
    ] {
        let released = set_up(over);
        // It goes with its area, still switched on. A bridge that is forgotten leaves nothing selected.
        block_on(release_hue_of_its_area(&released.rig.handle())).unwrap();
        let without = to_the_end(&released.rig, over);
        assert_eq!(without[0]["shown"]["mode"]["kind"], "off", "setup");
        assert_eq!(
            without[0][HEARD].as_array().unwrap().last().unwrap(),
            "LightEnded"
        );
        drop(released);
        for refusal in ["HUE_BRIDGE_UNREACHABLE", "TRANSIENT_RETRY_SCHEDULED"] {
            let house = set_up(over);
            house.rig.hue.script_starts(&[refusal]);
            let saved = block_on(saving(&house)).unwrap();
            assert_eq!(saved.status.code, "HUE_AREA_SAVED");
            let with = to_the_end(&house.rig, over);
            let case = format!("over {over:?}, the start {refusal}");
            wrong.extend(differ_to_the_end(&case, &with, &without));
        }
    }
    hold(wrong);
}

/// The strip shows it on, and what it leaves of Hue goes back when it ends.
#[test]
fn a_picture_goes_on_without_a_hue_that_does_not_come_back() {
    for refusal in ["HUE_BRIDGE_UNREACHABLE", "TRANSIENT_RETRY_SCHEDULED"] {
        let house = set_up(Over::Picture);
        house.rig.hue.script_starts(&[refusal]);
        assert_eq!(
            block_on(saving(&house)).unwrap().status.code,
            "HUE_AREA_SAVED"
        );
        assert!(house.rig.state().scene_active() && !house.rig.hue.streaming());
        let packets = house.rig.log.packets().len();
        wait_until("the picture goes on", || {
            house.rig.log.packets().len() > packets
        });
        let stops = house.rig.hue.stop_lights().len();
        block_on(stop_preview_scene(house.rig.handle())).unwrap();
        wait_until("Hue is given back", || {
            given_back(&house.rig) && !house.rig.hue.runtime_active()
        });
        assert_eq!(
            house.rig.hue.stop_lights()[stops..],
            [HueLightsAfterStop::Restore]
        );
    }
}

// ---------------------------------------------------------------------------
// It is deleted
// ---------------------------------------------------------------------------

/// The mode ends for this session, and Hue stays switched on: no light was switched off.
#[test]
fn an_area_deleted_under_a_mode_on_hue_alone_is_not_saved_as_an_off() {
    let house = set_up(Over::Mode(Solid, HUE));
    let kind = || house.rig.saved("lightingMode").unwrap()["kind"].clone();
    assert_eq!(house.delete().status.code, "HUE_AREA_DELETED");
    assert_eq!(house.rig.running().kind, Off);
    assert_eq!(kind(), json!("solid"));
    assert_eq!(house.rig.saved("lastOutputTargets"), Some(json!(["hue"])));

    // Switched off by its own switch it is one.
    press_alone(&house.rig, Press::Lights(&[]));
    assert_eq!(kind(), json!("off"));
}

/// Its switch says on all the while, and a mode turned on after the area was made again ran on the strip alone.
#[test]
fn a_hue_whose_area_was_deleted_and_made_again_lights_with_the_next_mode() {
    let house = set_up(Over::Mode(Solid, BOTH));
    let session = || {
        let shown = house.rig.state().snapshot.read();
        json!([shown.selected_targets, shown.missing_targets])
    };
    let deleted = house.delete();
    assert_eq!(deleted.status.code, "HUE_AREA_DELETED");
    assert_eq!(
        session(),
        json!([["usb"], ["hue"]]),
        "one press from joining"
    );
    assert_eq!(
        house.rig.saved("lastOutputTargets"),
        Some(json!(["usb", "hue"]))
    );

    press_alone(&house.rig, Press::Mode(Off));
    assert_eq!(house.undo_last(&deleted).status.code, "HUE_AREA_UNDONE");
    // The window tries the light again once it has an area.
    let tried = block_on(restart_hue_with(&house.rig.handle())).unwrap();
    assert_eq!(tried.status.code, "OUTPUTS_NOTHING_RUNNING");
    assert_eq!(session(), json!([["usb", "hue"], []]));
    press_alone(&house.rig, Press::Mode(Solid));
    assert!(house.rig.hue.streaming());
    assert_eq!(house.rig.running().targets.unwrap(), ["usb", "hue"]);
}

/// The end of the mode wrote the selection from before it over a light that was switched meanwhile: the next mode
/// lit a Hue that is switched off, and left a strip that is on dark.
#[test]
fn a_light_switched_while_its_area_is_deleted_ends_as_one_switched_after_it() {
    /// What there is after the delete, and once the area is back, the strip is on and a mode is chosen.
    fn both(house: &House, deleted: &HueAreaChangeResult, over: Over) -> Vec<Value> {
        let mut all = to_the_end(&house.rig, over);
        assert_eq!(house.undo_last(deleted).status.code, "HUE_AREA_UNDONE");
        let desk = ApplyOutputsRequest {
            targets: None,
            lights: Some([(DESK.to_string(), true)].into()),
            ..outputs(&[])
        };
        let outputs = house.rig.saved("lastOutputTargets").unwrap();
        if outputs.as_array().unwrap().contains(&json!("hue")) {
            // The window tries the light again once it has an area.
            block_on(restart_hue_with(&house.rig.handle())).unwrap();
        }
        block_on(apply_outputs_with(&house.rig.handle(), desk)).unwrap();
        wait_until("the strip is there", || {
            let registry = house.rig.app.state::<LocalOutputRegistry>();
            !registry.connected_serial_ports().is_empty()
        });
        block_on(apply_outputs_with(&house.rig.handle(), mode(Solid))).unwrap();
        all.push(all_there_is(&house.rig));
        all
    }
    let mut wrong = Vec::new();
    for over in [
        Over::Mode(Solid, HUE),
        Over::Mode(Solid, BOTH),
        Over::App("campfire", Solid, HUE),
        Over::App("campfire", Off, BOTH),
    ] {
        for on in [&[][..], STRIP, HUE, BOTH] {
            let pressed = Press::Lights(on);
            let without = {
                let house = set_up(over);
                let deleted = house.delete();
                assert_eq!(deleted.status.code, "HUE_AREA_DELETED");
                press_alone(&house.rig, pressed);
                both(&house, &deleted, over)
            };
            for at in [At::LetGo, At::Write] {
                let case = format!("over {over:?}, {pressed:?} at {at:?}");
                let house = set_up(over);
                let deleted = change_and_press(&house, at, pressed, deleting);
                let beside_a_strip = matches!(over, Over::Mode(_, BOTH) | Over::App(_, _, BOTH));
                if at == At::LetGo && beside_a_strip && on.contains(&"hue") {
                    // The mode goes on, and asks for Hue on the area it is letting go of.
                    assert_eq!(deleted.status.code, "HUE_AREA_STILL_LIT", "{case}");
                    assert!(house.rig.hue.streaming(), "{case}");
                    continue;
                }
                assert_eq!(deleted.status.code, "HUE_AREA_DELETED", "{case}");
                let with = both(&house, &deleted, over);
                assert_eq!(with.len(), without.len(), "{case}");
                for (step, (with, without)) in with.iter().zip(&without).enumerate() {
                    wrong.extend(differs(&format!("{case}, step {step}"), with, without));
                }
                let runs_on = house.rig.running().targets.unwrap_or_default();
                let are_on = if on.contains(&"hue") { BOTH } else { STRIP };
                if runs_on != are_on {
                    wrong.push(format!("{case}: the next mode runs on {runs_on:?}"));
                }
            }
        }
    }
    hold(wrong);
}

/// The delete looked for a stream alone, and took the area from a Hue whose start was still waiting for its turn.
#[test]
fn an_area_stays_for_a_hue_that_was_switched_on_again_and_has_not_started_yet() {
    for over in [
        Over::Mode(Solid, BOTH),
        Over::App("campfire", Solid, BOTH),
        Over::App("campfire", Off, BOTH),
    ] {
        for pressed in [Press::Lights(BOTH), Press::HueRestarted] {
            let case = format!("over {over:?}, {pressed:?}");
            let house = set_up(over);
            let rig = &house.rig;
            let gate = rig.hue.hold_stops();
            let stops = rig.hue.stops_entered();
            let deleted = deleting(&house);
            wait_until("Hue lets go", || rig.hue.stops_entered() > stops);
            // Between the release and the press, so that the delete goes on before the press has the lights.
            let app = rig.handle();
            let (go_on, told) = std::sync::mpsc::channel::<()>();
            let ahead = std::thread::spawn(move || {
                let state = app.state::<LightingRuntimeState>();
                let _turn = state.hold_transition_for_tests();
                let _ = told.recv_timeout(FAR_OFF / 2);
            });
            waits_its_turn(rig, 0);
            let on_its_way = press(rig, pressed);
            gate.add_permits(64);

            let deleted = block_on(deleted).unwrap();
            assert!(!rig.hue.streaming(), "{case}: it started before");
            go_on.send(()).unwrap();
            ahead.join().unwrap();
            for sent in on_its_way {
                block_on(sent).unwrap();
            }
            assert_eq!(deleted.status.code, "HUE_AREA_STILL_LIT", "{case}");
            assert!(rig.hue.streaming(), "{case}");
            assert_eq!(rig.hue.live_area().as_deref(), Some("area-1"), "{case}");
            let again = block_on(deleting(&house)).unwrap().status.code;
            assert_eq!(again, "HUE_AREA_DELETED", "{case}: the way on");
        }
    }
}

// ---------------------------------------------------------------------------
// Somebody else deletes it
// ---------------------------------------------------------------------------

#[test]
fn an_area_somebody_deletes_meanwhile_ends_as_one_deleted_here() {
    let mut wrong = Vec::new();
    for &over in OVERS {
        let deleted = set_up(over);
        assert_eq!(deleted.delete().status.code, "HUE_AREA_DELETED");
        let without = to_the_end(&deleted.rig, over);
        drop(deleted);
        for at in [At::LetGo, At::Write] {
            let case = format!("over {over:?}, deleted at {at:?}");
            let house = set_up(over);
            let gate = house.rig.hue.hold_stops();
            if at == At::Write {
                let gone = Meets::Then(Box::new(|areas| areas.clear()));
                house.hue.next_writes(vec![gone]);
            }
            let saved = saving(&house);
            wait_until("Hue lets go", || house.rig.hue.let_go_entered() == 1);
            if at == At::LetGo {
                house.hue.behind_our_back(|areas| areas.clear());
            }
            gate.add_permits(64);
            let saved = block_on(saved).unwrap();
            assert_eq!(saved.status.code, "HUE_AREA_GONE", "{case}");
            assert!(saved.undo.is_none(), "{case}");
            let with = to_the_end(&house.rig, over);
            wrong.extend(differ_to_the_end(&case, &with, &without));
        }
    }
    hold(wrong);
}

// ---------------------------------------------------------------------------
// Something is pressed
// ---------------------------------------------------------------------------

fn save_and_press(house: &House, at: At, pressed: Press) -> HueAreaChangeResult {
    change_and_press(house, at, pressed, saving)
}

/// Presses `pressed` where the change is `at`, and lets it go on.
fn change_and_press(
    house: &House,
    at: At,
    pressed: Press,
    changing: impl Fn(&House) -> JoinHandle<HueAreaChangeResult>,
) -> HueAreaChangeResult {
    let rig = &house.rig;
    let on_its_way;
    let saved;
    match at {
        At::LetGo => {
            let gate = rig.hue.hold_stops();
            let ends = || rig.hue.let_go_entered() + rig.hue.stops_entered();
            let before = ends();
            saved = changing(house);
            wait_until("Hue lets go", || ends() > before);
            on_its_way = press(rig, pressed);
            gate.add_permits(64);
        }
        At::Write => {
            let (arrived, writes) = std::sync::mpsc::channel();
            let (go_on, told) = std::sync::mpsc::channel::<()>();
            house.hue.next_writes(vec![Meets::Then(Box::new(move |_| {
                arrived.send(()).unwrap();
                let _ = told.recv_timeout(FAR_OFF / 2);
            }))]);
            saved = changing(house);
            writes
                .recv_timeout(FAR_OFF / 2)
                .expect("the area is written");
            on_its_way = press(rig, pressed);
            go_on.send(()).unwrap();
        }
        At::Start => {
            let gate = rig.hue.hold_starts();
            let starts = rig.hue.starts_entered();
            saved = changing(house);
            wait_until("Hue starts", || rig.hue.starts_entered() > starts);
            on_its_way = press(rig, pressed);
            gate.add_permits(64);
        }
    }
    let saved = block_on(saved).unwrap();
    for sent in on_its_way {
        block_on(sent).unwrap();
    }
    saved
}

#[test]
fn whatever_is_pressed_meanwhile_ends_as_without_the_change() {
    let mut wrong = Vec::new();
    let overs = OVERS
        .iter()
        .filter(|over| !matches!(over, Over::Mode(Effect, _) | Over::Reconnects));
    for &over in overs {
        for &pressed in PRESSES {
            let on_hue_alone = matches!(over, Over::Mode(_, HUE) | Over::App(_, _, HUE));
            if pressed == Press::Unplugged && on_hue_alone {
                continue;
            }
            let plays = matches!(over, Over::Picture | Over::PictureOverMode);
            if pressed == Press::PictureStopped && !plays {
                continue;
            }
            // A picture or a test has the lights first, and an app waits for it.
            let may_start = matches!(over, Over::Mode(..) | Over::App(..));
            if pressed == Press::AppCloses && !over.is_an_apps()
                || pressed == Press::AppStarts && !may_start
            {
                continue;
            }
            let without = {
                let rig = never_tried(over).rig;
                press_alone(&rig, pressed);
                to_the_end(&rig, over)
            };
            for at in [At::LetGo, At::Write, At::Start] {
                let case = format!("over {over:?}, {pressed:?} pressed at {at:?}");
                let house = set_up(over);
                let stops = house.rig.hue.stop_lights().len();
                let saved = save_and_press(&house, at, pressed);
                assert_eq!(
                    saved.status.code, "HUE_AREA_SAVED",
                    "{case}: {:?}",
                    saved.status
                );
                let mut with = to_the_end(&house.rig, over);
                if pressed == Press::Quit {
                    for (with, without) in with.iter_mut().zip(&without) {
                        with["hue"] = without["hue"].clone();
                    }
                }
                wrong.extend(differ_to_the_end(&case, &with, &without));
                // Off turns the lamps off, the ones Hue had just let go of too.
                let is_off = matches!(pressed, Press::Mode(Off) | Press::Locked);
                let had_a_mode = !matches!(over, Over::Picture | Over::Test);
                let is_handed_back = over.hands_back() && pressed != Press::Mode(Off);
                let is_off = is_off && !is_handed_back;
                let put_out = house.rig.hue.stop_lights()[stops..].to_vec();
                if is_off && had_a_mode && put_out.last() != Some(&HueLightsAfterStop::TurnOff) {
                    wrong.push(format!("{case}: the lamps stay on ({put_out:?})"));
                }
                let goes_dark = matches!(pressed, Press::OffAndOn | Press::LockedAndBack);
                if !is_off
                    && (!goes_dark || is_handed_back && pressed == Press::LockedAndBack)
                    && put_out.contains(&HueLightsAfterStop::TurnOff)
                {
                    wrong.push(format!("{case}: the lamps were turned off"));
                }
            }
        }
    }
    hold(wrong);
}

/// What matters while an app has the lights.
const PRESSES_OVER_AN_APP: &[Option<Press>] = &[
    None,
    Some(Press::Mode(Off)),
    Some(Press::Mode(Effect)),
    Some(Press::AppCloses),
    Some(Press::Unplugged),
    Some(Press::LockedAndBack),
];

fn apps_lights() -> impl Iterator<Item = Over> {
    OVERS.iter().copied().filter(|over| over.is_an_apps())
}

/// The lights go out of the area again while the app's light is on it: one more pause.
#[test]
fn an_undo_under_an_apps_light_ends_as_without_it() {
    let mut wrong = Vec::new();
    for over in apps_lights() {
        for &pressed in PRESSES_OVER_AN_APP {
            if pressed == Some(Press::Unplugged) && matches!(over, Over::App(_, _, HUE)) {
                continue;
            }
            let without = {
                let rig = set_up(over).rig;
                if let Some(pressed) = pressed {
                    press_alone(&rig, pressed);
                }
                to_the_end(&rig, over)
            };
            for at in [At::LetGo, At::Write, At::Start] {
                let case = format!("over {over:?}, {pressed:?} pressed at {at:?} of the undo");
                let house = set_up(over);
                let saved = block_on(saving(&house)).unwrap();
                let undone = match pressed {
                    Some(pressed) => {
                        change_and_press(&house, at, pressed, |house| undoing(house, &saved))
                    }
                    None => block_on(undoing(&house, &saved)).unwrap(),
                };
                assert_eq!(
                    undone.status.code, "HUE_AREA_UNDONE",
                    "{case}: {:?}",
                    undone.status
                );
                let now = house.hue.area("area-1");
                assert_eq!(now["locations"], salon()["locations"], "{case}");
                let with = to_the_end(&house.rig, over);
                wrong.extend(differ_to_the_end(&case, &with, &without));
                if pressed.is_none() {
                    break;
                }
            }
        }
    }
    hold(wrong);
}

/// Hue leaves the mode with its area, the app's and the user's under it. Beside a strip both go on there, and
/// on Hue alone both are over.
#[test]
fn a_delete_under_an_apps_light_leaves_what_it_leaves_of_the_users_own() {
    let mut wrong = Vec::new();
    for over in apps_lights() {
        for &pressed in PRESSES_OVER_AN_APP {
            let on_hue_alone = matches!(over, Over::App(_, _, HUE));
            if pressed == Some(Press::Unplugged) && on_hue_alone {
                continue;
            }
            // The app has closed by the end, and what is left is the user's: as if a light of their own had
            // lit the area, and gone out with the app where they had none on.
            let without = {
                let Over::App(_, kind, targets) = over else {
                    unreachable!("an app's light")
                };
                let house = without_the_app(Over::App("", Solid, targets));
                assert_eq!(house.delete().status.code, "HUE_AREA_DELETED");
                let pressed = pressed.filter(|pressed| *pressed != Press::AppCloses);
                // A mode by hand is chosen over what the user had. All else happens to what is lit.
                let by_hand = matches!(pressed, Some(Press::Mode(_)));
                let off = (kind == Off).then_some(Press::Mode(Off));
                let steps = if by_hand {
                    [off, pressed]
                } else {
                    [pressed, off]
                };
                for step in steps.into_iter().flatten() {
                    press_alone(&house.rig, step);
                    house.rig.wait_for_rest();
                }
                all_there_is(&house.rig)
            };
            for at in [At::LetGo, At::Write] {
                let lights_again = pressed.is_some_and(|pressed| LIGHTS_AGAIN.contains(&pressed));
                if at == At::LetGo && on_hue_alone && lights_again {
                    // Kept: the next test.
                    continue;
                }
                let case = format!("over {over:?}, {pressed:?} pressed at {at:?} of the delete");
                let house = set_up(over);
                let deleted = match pressed {
                    Some(pressed) => change_and_press(&house, at, pressed, deleting),
                    None => block_on(deleting(&house)).unwrap(),
                };
                assert_eq!(
                    deleted.status.code, "HUE_AREA_DELETED",
                    "{case}: {:?}",
                    deleted.status
                );
                if pressed.is_none() {
                    let shown = all_there_is(&house.rig)["shown"].clone();
                    assert_eq!(shown["forApp"], !on_hue_alone, "{case}: {shown}");
                    assert_eq!(
                        shown["mode"]["kind"] == "off",
                        on_hue_alone,
                        "{case}: {shown}"
                    );
                }
                app_closes(&house.rig);
                let mut with = all_there_is(&house.rig);
                if pressed == Some(Press::Unplugged) && over.hands_back() {
                    // The app's light went with the strip, and the page says so. An Off by hand says nothing.
                    let reason = &mut with["shown"]["usbHeldOutReason"];
                    assert_eq!(reason.take(), "unpluggedLightsOff", "{case}");
                }
                wrong.extend(differs(&case, &with, &without));
                assert!(!house.rig.hue.runtime_active(), "{case}");
                // No frame reaches a strip that is unplugged.
                let is_there = !on_hue_alone && pressed != Some(Press::Unplugged);
                if with["running"]["kind"] == "off" && is_there {
                    assert!(strip_is_dark(&house.rig), "{case}: the strip stays on");
                }
                if pressed.is_none() {
                    break;
                }
            }
        }
    }
    hold(wrong);
}

/// These start Hue on the area it is letting go of, where Hue is all there is.
const LIGHTS_AGAIN: &[Press] = &[Press::Mode(Effect), Press::LockedAndBack];

#[test]
fn an_area_lit_again_as_hue_lets_go_of_it_is_kept_and_the_light_runs() {
    let mut wrong = Vec::new();
    for over in apps_lights().filter(|over| matches!(over, Over::App(_, _, HUE))) {
        for &pressed in LIGHTS_AGAIN {
            let without = {
                let rig = set_up(over).rig;
                press_alone(&rig, pressed);
                to_the_end(&rig, over)
            };
            let case = format!("over {over:?}, {pressed:?}");
            let house = set_up(over);
            let hue = &house.rig.hue;
            let (gate, starts, stops) =
                (hue.hold_stops(), hue.starts_entered(), hue.stops_entered());
            let kept = deleting(&house);
            wait_until("Hue lets go", || hue.stops_entered() > stops);
            // The delete reads the area once more, and that is over only once Hue is on it again.
            let reads = house.hue.hold_reads();
            let on_its_way = press(&house.rig, pressed);
            gate.add_permits(64);
            wait_until("Hue is not lit again", || {
                hue.starts_entered() > starts && hue.streaming()
            });
            reads.open();
            let kept = block_on(kept).unwrap();
            for sent in on_its_way {
                block_on(sent).unwrap();
            }
            assert_eq!(
                kept.status.code, "HUE_AREA_STILL_LIT",
                "{case}: {:?}",
                kept.status
            );
            assert_eq!(house.hue.area("area-1")["locations"], salon()["locations"]);
            let with = to_the_end(&house.rig, over);
            wrong.extend(differ_to_the_end(&case, &with, &without));
        }
    }
    hold(wrong);
}

/// No choice, so it has no turn to wait for: it is on the lights, and in the settings, all the same.
#[test]
fn a_dim_meanwhile_is_not_lost() {
    for over in [Over::Mode(Solid, HUE), Over::Mode(Ambilight, BOTH)] {
        for at in [At::LetGo, At::Write, At::Start] {
            let house = set_up(over);
            save_and_press(&house, at, Press::Dimmed);
            let case = format!("over {over:?}, at {at:?}");
            let shown = all_there_is(&house.rig);
            let brightness = shown["shown"]["brightness"].as_f64().unwrap();
            assert!((brightness - 0.4).abs() < 0.001, "{case}: {brightness}");
            assert!(house.rig.hue.streaming(), "{case}");
            wait_until("the dim is saved", || {
                let saved = house.rig.saved("lightingMode").unwrap_or_default();
                let kind = saved["kind"].as_str().unwrap_or_default().to_string();
                let brightness = saved[kind]["brightness"].as_f64();
                brightness.is_some_and(|brightness| (brightness - 0.4).abs() < 0.001)
            });
        }
    }
}

/// Without the brightness the mode was started at: a dim that comes before the mode reads it is in the
/// start, a later one is a retune over it. What is shown, and what the strip and the lamps hold, is the same.
fn as_lit(all: &[Value]) -> Vec<Value> {
    let mut all = all.to_vec();
    for facts in &mut all {
        let running = facts["running"].as_object_mut().expect("a mode");
        running.remove("level");
        for look in running.values_mut().filter_map(Value::as_object_mut) {
            look.remove("brightness");
        }
    }
    all
}

/// It is that run's alone, and gone with it.
#[test]
fn a_dim_of_an_apps_light_meanwhile_is_not_the_users() {
    let mut wrong = Vec::new();
    for over in apps_lights() {
        let undimmed = to_the_end(&set_up(over).rig, over);
        let without = {
            let rig = set_up(over).rig;
            press_alone(&rig, Press::Dimmed);
            to_the_end(&rig, over)
        };
        assert_ne!(without[0]["shown"], undimmed[0]["shown"], "{over:?}: setup");
        assert_eq!(without[1], undimmed[1], "{over:?}");
        for at in [At::LetGo, At::Write, At::Start] {
            let house = set_up(over);
            save_and_press(&house, at, Press::Dimmed);
            let with = to_the_end(&house.rig, over);
            let case = format!("over {over:?}, at {at:?}");
            let brightness = |all: &[Value]| all[0]["shown"]["brightness"].clone();
            assert_eq!(brightness(&with), brightness(&without), "{case}");
            let (with, without) = (as_lit(&with), as_lit(&without));
            wrong.extend(differ_to_the_end(&case, &with, &without));
        }
    }
    hold(wrong);
}

/// The bridge has not answered yet, and a strip that plays on after Off reads as an Off that failed.
#[test]
fn an_off_darkens_the_strip_while_the_bridge_is_still_asked() {
    for (pressed, over) in [
        (Press::Mode(Off), Over::Mode(Ambilight, BOTH)),
        (Press::Locked, Over::Mode(Ambilight, BOTH)),
        (Press::Mode(Off), Over::Mode(Solid, BOTH)),
    ] {
        let house = set_up(over);
        let gate = house.rig.hue.hold_stops();
        let saved = saving(&house);
        wait_until("Hue lets go", || house.rig.hue.let_go_entered() == 1);
        let on_its_way = press(&house.rig, pressed);
        wait_until("the strip is dark", || {
            strip_is_dark(&house.rig) && !house.rig.worker_running()
        });
        assert!(house.rig.hue.streaming(), "Hue has not let go yet");
        gate.add_permits(64);
        block_on(saved).unwrap();
        for sent in on_its_way {
            block_on(sent).unwrap();
        }
        wait_until("Hue is off", || !house.rig.hue.runtime_active());
    }
}

/// Pressed while the change waited for its own turn, so it is behind it and older all the same.
#[test]
fn an_off_from_before_the_change_had_its_turn_darkens_the_strip_too() {
    let house = set_up(Over::Mode(Ambilight, BOTH));
    let lighting = house.rig.state();
    let turn = lighting.hold_transition_for_tests();
    let gate = house.rig.hue.hold_stops();
    let saved = saving(&house);
    // It has read the area, and waits for the turn.
    wait_until("the bridge was read", || {
        !house.hue.bridge.requests().is_empty()
    });
    waits_its_turn(&house.rig, 0);
    let off = press(&house.rig, Press::Mode(Off));
    drop(turn);
    wait_until("Hue lets go", || house.rig.hue.let_go_entered() == 1);
    wait_until("the strip is dark", || strip_is_dark(&house.rig));
    assert!(house.rig.hue.streaming(), "Hue has not let go yet");
    gate.add_permits(64);
    block_on(saved).unwrap();
    for sent in off {
        block_on(sent).unwrap();
    }
    wait_until("Hue is off", || !house.rig.hue.runtime_active());
}

/// What nobody wants any more is not opened, only to be stopped again.
#[test]
fn hue_is_not_started_again_for_an_off_or_a_release() {
    for pressed in [
        Press::Mode(Off),
        Press::Locked,
        Press::HueReleased,
        Press::Lights(STRIP),
    ] {
        let house = set_up(Over::Mode(Solid, BOTH));
        house.rig.log.clear();
        save_and_press(&house, At::Write, pressed);
        wait_until("Hue is off", || !house.rig.hue.runtime_active());
        let events = house.rig.log.events();
        assert!(
            !events.contains(&"hue:start".to_string()),
            "{pressed:?}: {events:?}"
        );
    }
}

/// The change waited for its turn, and by then Hue was off: the area is written, and nothing is lit.
#[test]
fn a_change_that_waited_behind_an_off_is_written_with_hue_off() {
    let house = set_up(Over::Mode(Solid, BOTH));
    let gate = house.rig.hue.hold_stops();
    let stops = house.rig.hue.stops_entered();
    let app = house.rig.handle();
    let off = spawn(async move { apply_outputs_with(&app, mode(Off)).await });
    wait_until("Hue stops", || house.rig.hue.stops_entered() > stops);
    let saved = saving(&house);
    waits_its_turn(&house.rig, 0);
    gate.add_permits(64);
    block_on(off).unwrap().unwrap();
    assert_eq!(block_on(saved).unwrap().status.code, "HUE_AREA_SAVED");
    assert_eq!(house.rig.hue.let_go_entered(), 0);
    assert!(!house.rig.hue.runtime_active());
    assert_eq!(house.rig.running().kind, Off);
}
