//! Lights that come to, or leave, the area while this app lights it: over everything Hue can be lit by,
//! with everything the bridge can do about it, and with whatever is pressed meanwhile. Whatever happens,
//! the lights, the stream, what is saved and what every window reads come out as if the change had never
//! been tried, or as if the area had been deleted here where somebody deleted it.

use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::async_runtime::{block_on, spawn, spawn_blocking, JoinHandle};
use tauri::test::MockRuntime;
use tauri::{AppHandle, Manager};

use super::super::super::lighting_mode::hue_driver::HueDriver;
use super::super::super::lighting_mode::outputs::{
    apply_outputs_with, dim_from_tray, release_hue_with, restart_hue_with, ApplyOutputsRequest,
    LightingOrigin,
};
use super::super::super::lighting_mode::{
    away_changes, choose, facts, given_back, light_a_test, open_hue_for_a_test, play, start,
    stop_lighting_blocking, strip_is_dark, unplug, wait_for_rest, wait_until, with_preview,
    LightingModeConfig,
    LightingModeKind::{self, Ambilight, Effect, Off, Solid},
    Rig, RigSetup,
};
use super::super::super::preview::scene::stop_preview_scene;
use super::super::super::preview::SceneKind;
use super::super::light_restore::HueLightsAfterStop;
use super::super::state_store::HueRuntimeTriggerSource;
use super::super::test_bridge::areas::Meets;
use super::change::Work;
use super::commands::{answer, say_save};
use super::tests::{salon, House};
use super::wire::{HueAreaChange, HueAreaChangeResult, HueAreaPart};
use crate::away::AwayWatch;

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
    Outputs(&'static [&'static str]),
    HueReleased,
    HueRestarted,
    Unplugged,
    Locked,
    LockedAndBack,
    PictureStopped,
    PicturePlayed,
    Quit,
}

const PRESSES: &[Press] = &[
    Press::Mode(Off),
    Press::Mode(Effect),
    Press::OffAndOn,
    Press::Outputs(STRIP),
    Press::Outputs(HUE),
    Press::Outputs(BOTH),
    Press::Outputs(&[]),
    Press::HueReleased,
    Press::HueRestarted,
    Press::Unplugged,
    Press::Locked,
    Press::LockedAndBack,
    Press::PictureStopped,
    Press::PicturePlayed,
    Press::Quit,
];

fn set_up(over: Over) -> House {
    let rig = with_preview(Rig::new(RigSetup {
        state: json!({ "hueChangeableAreas": ["area-1"] }),
        ..RigSetup::default()
    }));
    rig.app.manage(AwayWatch::default());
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
    }
    assert_eq!(rig.hue.live_area().as_deref(), Some("area-1"), "setup");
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
        origin: LightingOrigin::User,
        scene: None,
    }
}

fn outputs(targets: &[&str]) -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        mode: None,
        targets: Some(targets.iter().map(|name| name.to_string()).collect()),
        origin: LightingOrigin::User,
        scene: None,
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
        waits_its_turn(rig, ahead);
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
        Press::Outputs(targets) => vec![sends(app, outputs(targets))],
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
            waits_its_turn(rig, before);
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

/// One more than the `ahead` that did waits for the turn the change has.
fn waits_its_turn(rig: &Rig, ahead: usize) {
    wait_until("what was pressed never asked for its turn", || {
        rig.state().waiting_for_the_turn() > ahead
    });
}

/// `facts` once nothing moves any more, or as `wanted` has them.
fn settled(rig: &Rig, wanted: Option<&Value>) -> Value {
    let deadline = Instant::now() + Duration::from_secs(4);
    let mut before = Value::Null;
    loop {
        wait_for_rest(rig);
        std::thread::sleep(Duration::from_millis(25));
        let now = facts(rig);
        let rests = now == before && now["shown"]["phase"] == "idle";
        let done = wanted.map_or(rests, |wanted| rests && *wanted == now);
        if done || Instant::now() > deadline {
            return now;
        }
        before = now;
    }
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
        let without = settled(&never_tried(over).rig, None);
        for &(bridge, code) in BRIDGES {
            // The silent ones take a real timeout each.
            let is_long = matches!(bridge, Bridge::Silent | Bridge::Deaf);
            if is_long && !matches!(over, Over::Mode(Solid, _) | Over::Picture) {
                continue;
            }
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
            let with = settled(&house.rig, Some(&without));
            wrong.extend(differs(&case, &with, &without));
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
    assert!(house.rig.hue.received_frame(Duration::from_secs(2)));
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
    ] {
        for refusal in refusals {
            let restarted = set_up(over);
            restarted.rig.hue.rescript_starts(&[refusal]);
            block_on(restart_hue_with(&restarted.rig.handle())).unwrap();
            let without = settled(&restarted.rig, None);
            drop(restarted);

            let house = set_up(over);
            house.rig.hue.rescript_starts(&[refusal]);
            let saved = block_on(saving(&house)).unwrap();
            assert_eq!(saved.status.code, "HUE_AREA_SAVED");
            let with = settled(&house.rig, Some(&without));
            let case = format!("over {over:?}, the start {}", refusal.0);
            wrong.extend(differs(&case, &with, &without));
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
// Somebody else deletes it
// ---------------------------------------------------------------------------

#[test]
fn an_area_somebody_deletes_meanwhile_ends_as_one_deleted_here() {
    let mut wrong = Vec::new();
    for &over in OVERS {
        let deleted = set_up(over);
        assert_eq!(deleted.delete().status.code, "HUE_AREA_DELETED");
        let without = settled(&deleted.rig, None);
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
            let with = settled(&house.rig, Some(&without));
            wrong.extend(differs(&case, &with, &without));
        }
    }
    hold(wrong);
}

// ---------------------------------------------------------------------------
// Something is pressed
// ---------------------------------------------------------------------------

/// Presses `pressed` where the change is `at`, and lets it go on.
fn save_and_press(house: &House, at: At, pressed: Press) -> HueAreaChangeResult {
    let rig = &house.rig;
    let on_its_way;
    let saved;
    match at {
        At::LetGo => {
            let gate = rig.hue.hold_stops();
            saved = saving(house);
            wait_until("Hue lets go", || rig.hue.let_go_entered() == 1);
            on_its_way = press(rig, pressed);
            gate.add_permits(64);
        }
        At::Write => {
            let (arrived, writes) = std::sync::mpsc::channel();
            let (go_on, told) = std::sync::mpsc::channel::<()>();
            house.hue.next_writes(vec![Meets::Then(Box::new(move |_| {
                arrived.send(()).unwrap();
                let _ = told.recv_timeout(Duration::from_secs(20));
            }))]);
            saved = saving(house);
            writes
                .recv_timeout(Duration::from_secs(20))
                .expect("the area is written");
            on_its_way = press(rig, pressed);
            go_on.send(()).unwrap();
        }
        At::Start => {
            let gate = rig.hue.hold_starts();
            let starts = rig.hue.starts_entered();
            saved = saving(house);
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
            let on_hue_alone = matches!(over, Over::Mode(_, HUE));
            if pressed == Press::Unplugged && on_hue_alone {
                continue;
            }
            let plays = matches!(over, Over::Picture | Over::PictureOverMode);
            if pressed == Press::PictureStopped && !plays {
                continue;
            }
            // The turn is as busy there as it is here: a press that a newer one overtakes has none.
            let without = {
                let rig = never_tried(over).rig;
                let lighting = rig.state();
                let turn = lighting.hold_transition_for_tests();
                let on_its_way = press(&rig, pressed);
                drop(turn);
                for sent in on_its_way {
                    block_on(sent).unwrap();
                }
                settled(&rig, None)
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
                let mut with = settled(&house.rig, Some(&without));
                if pressed == Press::Quit {
                    // The quit's own stop of Hue is not the lighting's, and no part of this.
                    with["hue"] = without["hue"].clone();
                }
                wrong.extend(differs(&case, &with, &without));
                // Off turns the lamps off, the ones Hue had just let go of too.
                let is_off = matches!(pressed, Press::Mode(Off) | Press::Locked);
                let had_a_mode = !matches!(over, Over::Picture | Over::Test);
                let put_out = house.rig.hue.stop_lights()[stops..].to_vec();
                if is_off && had_a_mode && put_out.last() != Some(&HueLightsAfterStop::TurnOff) {
                    wrong.push(format!("{case}: the lamps stay on ({put_out:?})"));
                }
                if !is_off
                    && !matches!(pressed, Press::OffAndOn | Press::LockedAndBack)
                    && put_out.contains(&HueLightsAfterStop::TurnOff)
                {
                    wrong.push(format!("{case}: the lamps were turned off"));
                }
            }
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
            let shown = settled(&house.rig, None);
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
        house.hue.bridge.requests().len() >= 5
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
        Press::Outputs(STRIP),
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
