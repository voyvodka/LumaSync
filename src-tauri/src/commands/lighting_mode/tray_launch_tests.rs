//! The tray's menu is there before the page. What is chosen in it before the page's launch restore
//! arrives is what the launch brings up, saves and answers for.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::async_runtime::{block_on, spawn};

use super::gone_output_tests::wait_until;
use super::hue_driver::HueAreaVerdict;
use super::outputs::{
    apply_outputs_with, away_with, drop_local_output, note_hue_reachable, output_connected,
    tray_request, ApplyOutputsResult, AwayEdge, ConnectedBy, Gone, LightingOrigin,
};
use super::scene_level_tests::{
    at_login, boot, colour, from_tray, levels, night_from_the_tray, overtaken_by_the_launch,
    saved_ambilight, snapshot, NIGHT, YOURS,
};
use super::snapshot::{HueLeftOutReason, LightingPhase, OutputTarget};
use super::test_support::{calibration, Rig, StillFrame, Watchdog, PORT};
use super::usb_output::UsbOutputPlan;
use super::LightingModeKind;
use crate::commands::ambilight_capture::CapturedFrame;

pub(super) const LATE: &str = "TRANSIENT_RETRY_SCHEDULED";
const KEY_REFUSED: &str = "AUTH_INVALID_CREDENTIALS";
pub(super) const GATE: &str = "CONFIG_NOT_READY_GATE_BLOCKED";
pub(super) const TAKEN: &str = "Missing prerequisites: ready; readiness: HUE_STREAM_NOT_READY, \
                     HUE_STREAM_NOT_READY_ACTIVE_STREAMER";
const NO_LIGHTS: &str = "Missing prerequisites: ready; readiness: HUE_STREAM_NOT_READY";

pub(super) fn send(
    rig: &Rig,
    request: super::outputs::ApplyOutputsRequest,
) -> super::outputs::ApplyOutputsResult {
    block_on(apply_outputs_with(&rig.handle(), request)).expect("apply_outputs resolves")
}

/// The strip is saved and laid out, and not listed yet.
pub(super) fn before_the_strip(mut saved: Value, targets: &[&str]) -> Rig {
    saved["ledStrips"] = json!([{
        "id": "strip-1",
        "enabled": true,
        "transport": { "kind": "serial", "portName": PORT },
        "hardware": {},
        "layout": calibration(),
    }]);
    let rig = at_login(saved, targets);
    rig.set_serial_connected(false);
    rig
}

pub(super) fn strip_connects(rig: &Rig) {
    rig.set_serial_connected(true);
    let strip = UsbOutputPlan::Serial(PORT.to_string());
    output_connected(&rig.handle(), &strip, ConnectedBy::Itself);
}

pub(super) fn bridge_answers(rig: &Rig) {
    note_hue_reachable(&rig.handle(), false);
    note_hue_reachable(&rig.handle(), true);
}

pub(super) fn saved_kind(rig: &Rig) -> Value {
    rig.saved("lightingMode").unwrap()["kind"].clone()
}

pub(super) fn the_scene_comes_up(rig: &Rig, targets: &[OutputTarget]) {
    wait_until("the scene never came up", || {
        let snapshot = snapshot(rig);
        snapshot.active_targets == targets && snapshot.phase == LightingPhase::Idle
    });
    assert_eq!(snapshot(rig).mode.kind, LightingModeKind::Solid);
    assert_eq!(levels(rig), (Some(NIGHT), Some(NIGHT), YOURS));
}

/// The scene's Hue start is held, the page asks behind it, and `meanwhile` happens while the launch's
/// own start is.
fn overtaken_while(rig: &Rig, meanwhile: impl FnOnce()) -> ApplyOutputsResult {
    let gate = rig.hue.hold_starts();
    let handle = rig.handle();
    let chosen = spawn(async move { apply_outputs_with(&handle, night_from_the_tray()).await });
    wait_until("the scene never asked Hue", || {
        rig.hue.starts_entered() == 1
    });
    let before = snapshot(rig).revision;
    let handle = rig.handle();
    let launch = spawn(async move { apply_outputs_with(&handle, boot()).await });
    wait_until("the launch never arrived", || {
        snapshot(rig).revision > before
    });
    gate.add_permits(1);
    wait_until("the launch never asked Hue", || {
        rig.hue.starts_entered() == 2
    });
    meanwhile();
    gate.add_permits(8);
    block_on(chosen).unwrap().unwrap();
    block_on(launch).unwrap().unwrap()
}

// ---------------------------------------------------------------------------
// Saved, whenever its wait is answered
// ---------------------------------------------------------------------------

/// Wi-Fi came up during the start that failed for want of it, so the wait is over as it is set.
#[test]
fn a_carried_scene_is_saved_when_the_bridge_answered_before_its_wait_was_set() {
    let _watchdog = Watchdog::arm(
        "a_carried_scene_is_saved_when_the_bridge_answered_before_its_wait_was_set",
        Duration::from_secs(20),
    );
    let rig = at_login(saved_ambilight(), &["hue"]);
    rig.hue.script_starts(&[LATE, LATE]);

    overtaken_while(&rig, || bridge_answers(&rig));

    the_scene_comes_up(&rig, &[OutputTarget::Hue]);
    assert_eq!(saved_kind(&rig), json!("solid"));
    assert_eq!(rig.saved("lastLitKind"), Some(json!("solid")));
}

#[test]
fn a_carried_scene_is_saved_when_the_strip_connected_before_its_wait_was_set() {
    let _watchdog = Watchdog::arm(
        "a_carried_scene_is_saved_when_the_strip_connected_before_its_wait_was_set",
        Duration::from_secs(20),
    );
    let rig = before_the_strip(saved_ambilight(), &["usb", "hue"]);
    rig.hue
        .script_starts(&[KEY_REFUSED, KEY_REFUSED, KEY_REFUSED]);

    overtaken_while(&rig, || strip_connects(&rig));

    the_scene_comes_up(&rig, &[OutputTarget::Usb]);
    assert_eq!(saved_kind(&rig), json!("solid"));
}

// ---------------------------------------------------------------------------
// Refused before the page was there
// ---------------------------------------------------------------------------

/// The strip takes two seconds to settle at a login, and the gate answers at once.
#[test]
fn a_scene_chosen_before_the_strip_was_there_comes_up_on_it() {
    for launch_lights in ["resume", "off"] {
        let mut saved = saved_ambilight();
        saved["launchLights"] = json!(launch_lights);
        let rig = before_the_strip(saved, &["usb"]);

        let refused = send(&rig, night_from_the_tray());
        assert_eq!(refused.status.code, "OUTPUTS_REFUSED");
        assert!(snapshot(&rig).last_outcome.is_none(), "it is only late");

        send(&rig, boot());
        assert!(snapshot(&rig).last_outcome.is_none(), "it waits");
        strip_connects(&rig);

        the_scene_comes_up(&rig, &[OutputTarget::Usb]);
        assert_eq!(saved_kind(&rig), json!("solid"));
    }
}

/// A window that hears a refusal in its reply is not to see the light come up all the same.
#[test]
fn a_windows_choice_before_its_launch_restore_is_refused_and_told_at_once() {
    let rig = before_the_strip(saved_ambilight(), &["usb"]);
    let chosen = super::outputs::ApplyOutputsRequest {
        lights: None,
        origin: LightingOrigin::User,
        ..tray_request(LightingModeKind::Solid)
    };

    let refused = send(&rig, chosen);

    assert_eq!(refused.status.code, "OUTPUTS_REFUSED");
    let told = snapshot(&rig).last_outcome.expect("it is answered");
    assert_eq!(told.request_id, refused.request_id);
    send(&rig, boot());
    strip_connects(&rig);
    wait_until("the light of last time never came up", || {
        snapshot(&rig).mode.kind == LightingModeKind::Ambilight
    });
    assert_eq!(saved_kind(&rig), json!("ambilight"));
}

/// The strip can be there before the page is, and the scene is still the launch's to bring up.
#[test]
fn a_scene_chosen_before_the_strip_was_there_comes_up_when_the_page_is_the_later_one() {
    let rig = before_the_strip(saved_ambilight(), &["usb"]);
    send(&rig, night_from_the_tray());
    strip_connects(&rig);

    send(&rig, boot());

    the_scene_comes_up(&rig, &[OutputTarget::Usb]);
    assert_eq!(saved_kind(&rig), json!("solid"));
}

/// A lock before the page is there takes the scene over, and the return brings it back.
#[test]
fn a_scene_that_waits_for_the_page_outlives_a_lock() {
    let rig = before_the_strip(saved_ambilight(), &["usb"]);
    send(&rig, night_from_the_tray());

    block_on(away_with(&rig.handle(), AwayEdge::Leave)).unwrap();
    send(&rig, boot());
    block_on(away_with(&rig.handle(), AwayEdge::Return)).unwrap();
    strip_connects(&rig);

    the_scene_comes_up(&rig, &[OutputTarget::Usb]);
    assert_eq!(saved_kind(&rig), json!("solid"));
}

/// Nothing brings that scene up, so the light of last time does, and the page hears of the refusal as
/// of something new: an answer older than its first snapshot is no news to it.
#[test]
fn a_scene_refused_for_good_before_the_page_was_there_is_told_to_it() {
    // No strip is saved, so none is only late.
    let rig = Rig::new(super::test_support::RigSetup {
        serial_connected: false,
        calibrated: false,
        hue_paired: false,
        state: {
            let mut saved = saved_ambilight();
            saved["lastOutputTargets"] = json!(["usb"]);
            saved
        },
    });
    let refused = send(&rig, night_from_the_tray());
    assert_eq!(refused.status.code, "OUTPUTS_REFUSED");

    rig.set_serial_connected(true);
    let launch = send(&rig, boot());

    let told = snapshot(&rig).last_outcome.unwrap();
    assert_eq!(told.request_id, launch.request_id);
    assert_eq!(told.origin, LightingOrigin::Tray);
    assert_eq!(told.status.code, "OUTPUTS_REFUSED");
    assert_eq!(snapshot(&rig).mode.kind, LightingModeKind::Ambilight);
    assert_eq!(saved_kind(&rig), json!("ambilight"));

    // A page that reloads has heard it.
    send(&rig, boot());
    assert_eq!(
        snapshot(&rig).last_outcome.unwrap().request_id,
        launch.request_id
    );
}

/// The launch opens only the strips that are on, so one that is off is not late: there is no light on.
#[test]
fn a_scene_no_strip_of_the_launch_is_there_for_is_told_at_once() {
    let rig = before_the_strip(saved_ambilight(), &["usb"]);
    let wire = |port: &str| json!({ "kind": "serial", "portName": port });
    let strip = |id: &str, enabled: bool, transport: Value| {
        json!({
            "id": id,
            "enabled": enabled,
            "transport": transport,
            "hardware": {},
            "layout": calibration(),
        })
    };
    rig.seed(json!({ "ledStrips": [
        strip("strip-1", true, Value::Null),
        strip("strip-2", false, wire(PORT)),
    ] }));

    let refused = send(&rig, night_from_the_tray());

    let told = snapshot(&rig).last_outcome.expect("it is answered");
    assert_eq!(told.request_id, refused.request_id);
    assert_eq!(told.status.code, "OUTPUTS_NO_LIGHTS");
    assert_eq!(saved_kind(&rig), json!("ambilight"));
}

// ---------------------------------------------------------------------------
// Refused in the launch's own turn
// ---------------------------------------------------------------------------

#[test]
fn a_carried_scene_that_nothing_waits_for_is_answered_as_the_trays() {
    let _watchdog = Watchdog::arm(
        "a_carried_scene_that_nothing_waits_for_is_answered_as_the_trays",
        Duration::from_secs(20),
    );
    for (code, details, reason) in [
        (KEY_REFUSED, None, HueLeftOutReason::Auth),
        (GATE, Some(NO_LIGHTS), HueLeftOutReason::NoLights),
    ] {
        let rig = at_login(saved_ambilight(), &["hue"]);
        rig.hue.rescript_starts(&[(code, details); 4]);

        overtaken_by_the_launch(&rig, night_from_the_tray());

        let told = snapshot(&rig).last_outcome.expect("somebody has to say it");
        assert_eq!(told.origin, LightingOrigin::Tray);
        assert_eq!(told.kind, LightingModeKind::Solid);
        assert_eq!(told.status.code, "OUTPUTS_REFUSED");
        assert_eq!(told.outcome.hue_not_started, Some(reason));
        assert_eq!(saved_kind(&rig), json!("ambilight"));
    }
}

#[test]
fn a_carried_scene_that_waits_is_not_called_refused() {
    let _watchdog = Watchdog::arm(
        "a_carried_scene_that_waits_is_not_called_refused",
        Duration::from_secs(20),
    );
    let rig = at_login(saved_ambilight(), &["hue"]);
    rig.hue.script_starts(&[LATE, LATE]);

    let launch = overtaken_while(&rig, || {});

    assert!(snapshot(&rig).last_outcome.is_none());
    assert_eq!(launch.outcome.hue_not_started, None);
}

/// The strip it waits for joins the light that goes on, so the refused choice is over: told, not saved.
#[test]
fn a_carried_choice_refused_over_a_light_that_goes_on_is_told_and_not_saved() {
    let _watchdog = Watchdog::arm(
        "a_carried_choice_refused_over_a_light_that_goes_on_is_told_and_not_saved",
        Duration::from_secs(20),
    );
    let rig = before_the_strip(saved_ambilight(), &["usb", "hue"]);
    send(&rig, night_from_the_tray());
    assert_eq!(snapshot(&rig).active_targets, vec![OutputTarget::Hue]);
    rig.hue.stream_drops();
    rig.hue.script_starts(&[KEY_REFUSED, KEY_REFUSED]);
    let gate = rig.hue.hold_starts();
    let entered = rig.hue.starts_entered();
    let [chosen, launch] = [tray_request(LightingModeKind::Effect), boot()].map(|request| {
        let before = snapshot(&rig).revision;
        let handle = rig.handle();
        let turn = spawn(async move { apply_outputs_with(&handle, request).await });
        wait_until("the request never arrived", || {
            snapshot(&rig).revision > before && rig.hue.starts_entered() > entered
        });
        turn
    });
    gate.add_permits(4);
    block_on(chosen).unwrap().unwrap();
    block_on(launch).unwrap().unwrap();

    assert_eq!(snapshot(&rig).mode.kind, LightingModeKind::Solid);
    assert_eq!(saved_kind(&rig), json!("solid"));
    let told = snapshot(&rig).last_outcome.unwrap();
    assert_eq!(told.kind, LightingModeKind::Effect);
    assert_eq!(told.status.code, "OUTPUTS_REFUSED");
    assert_eq!(told.outcome.hue_not_started, Some(HueLeftOutReason::Auth));
}

/// The saved port was refused and no Hue is paired: the launch has nothing to bring the scene up on.
#[test]
fn a_kept_scene_whose_port_is_refused_before_the_page_is_there_is_told() {
    let mut saved = saved_ambilight();
    saved["lastHueAreaId"] = Value::Null;
    let rig = before_the_strip(saved, &["usb"]);
    send(&rig, night_from_the_tray());
    block_on(drop_local_output(&rig.handle(), Gone::Refused)).unwrap();

    send(&rig, boot());

    let told = snapshot(&rig).last_outcome.expect("somebody has to say it");
    assert_eq!(told.origin, LightingOrigin::Tray);
    assert_eq!(told.status.code, "OUTPUTS_START_FAILED");
    assert_eq!(saved_kind(&rig), json!("ambilight"));
}

// ---------------------------------------------------------------------------
// The outputs and the look it goes on with
// ---------------------------------------------------------------------------

/// The choice goes on without a Hue that did not start, while the launch that will ask it again is
/// already behind.
#[test]
fn a_launch_behind_a_choice_that_lost_hue_asks_hue_again() {
    let _watchdog = Watchdog::arm(
        "a_launch_behind_a_choice_that_lost_hue_asks_hue_again",
        Duration::from_secs(20),
    );
    let saved = json!({ "lightingMode": { "kind": "solid", "solid": colour(YOURS) } });
    let rig = at_login(saved, &["usb", "hue"]);
    rig.hue.script_starts(&[LATE]);
    let (opened, go_on) = (
        Arc::new(AtomicUsize::new(0)),
        Arc::new(AtomicBool::new(false)),
    );
    let (seen, let_go) = (Arc::clone(&opened), Arc::clone(&go_on));
    rig.capture_from(move || {
        seen.fetch_add(1, Ordering::SeqCst);
        while !let_go.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(2));
        }
        Box::new(StillFrame::new(CapturedFrame::new(
            1,
            1,
            vec![[90, 90, 90]],
        )))
    });
    let handle = rig.handle();
    let chosen = spawn(async move {
        apply_outputs_with(&handle, tray_request(LightingModeKind::Ambilight)).await
    });
    wait_until("the screen was never opened", || {
        opened.load(Ordering::SeqCst) == 1
    });
    let before = snapshot(&rig).revision;
    let handle = rig.handle();
    let launch = spawn(async move { apply_outputs_with(&handle, boot()).await });
    wait_until("the launch never arrived", || {
        snapshot(&rig).revision > before
    });
    go_on.store(true, Ordering::SeqCst);
    block_on(chosen).unwrap().unwrap();
    assert!(
        rig.published().iter().all(|snapshot| {
            snapshot["lastOutcome"]["status"]["code"] != json!("OUTPUTS_APPLIED_PARTIAL")
        }),
        "the launch asks Hue again, so nothing is left out yet"
    );
    block_on(launch).unwrap().unwrap();

    assert_eq!(snapshot(&rig).mode.kind, LightingModeKind::Ambilight);
    assert_eq!(
        snapshot(&rig).active_targets,
        vec![OutputTarget::Usb, OutputTarget::Hue]
    );
}

/// A dim is written 300 ms after it rests, so the file is older than the light.
#[test]
fn a_dim_just_before_the_page_asks_stays() {
    let rig = at_login(saved_ambilight(), &["usb"]);
    send(&rig, tray_request(LightingModeKind::Solid));
    assert_eq!(from_tray(&rig, 0.75).as_deref(), Some("RETUNE_APPLIED"));

    send(&rig, boot());

    assert_eq!(levels(&rig), (Some(0.75), None, 0.75));
    wait_until("the brightness was not saved", || {
        rig.saved("lightingMode")
            .is_some_and(|saved| saved["solid"]["brightness"] == json!(0.75))
    });
}

/// A mode the user has never lit has no look saved. The tray sends its kind alone, before this session
/// or the file says what it runs at.
#[test]
fn a_mode_first_lit_from_the_tray_runs_and_is_saved_at_the_users_brightness() {
    for kind in [LightingModeKind::Solid, LightingModeKind::Effect] {
        let rig = at_login(saved_ambilight(), &["usb"]);
        send(&rig, tray_request(kind));
        assert_eq!(levels(&rig), (Some(YOURS), None, YOURS), "{kind:?}");

        send(&rig, boot());
        assert_eq!(levels(&rig), (Some(YOURS), None, YOURS), "{kind:?}");

        let saved = json!({
            "lightingMode": rig.saved("lightingMode").unwrap(),
            "lastLitKind": rig.saved("lastLitKind").unwrap(),
        });
        drop(rig);
        let next = at_login(saved, &["usb"]);
        send(&next, boot());
        assert_eq!(snapshot(&next).mode.kind, kind);
        assert_eq!(levels(&next), (Some(YOURS), None, YOURS), "{kind:?}");
    }
}

#[test]
fn a_page_that_reloads_while_a_carried_scene_waits_leaves_it_its_wait() {
    let _watchdog = Watchdog::arm(
        "a_page_that_reloads_while_a_carried_scene_waits_leaves_it_its_wait",
        Duration::from_secs(20),
    );
    let mut saved = saved_ambilight();
    saved["launchLights"] = json!("off");
    let rig = at_login(saved, &["hue"]);
    rig.hue.script_starts(&[LATE, LATE, LATE]);
    overtaken_by_the_launch(&rig, night_from_the_tray());

    send(&rig, boot());
    assert!(rig.state().outputs.waits_for_the_bridge());
    bridge_answers(&rig);

    the_scene_comes_up(&rig, &[OutputTarget::Hue]);
}

/// The wait is over and its start still asks the bridge: nothing runs, and nothing waits.
#[test]
fn a_page_that_reloads_while_a_carried_scene_starts_leaves_it_on_its_way() {
    let _watchdog = Watchdog::arm(
        "a_page_that_reloads_while_a_carried_scene_starts_leaves_it_on_its_way",
        Duration::from_secs(20),
    );
    let mut saved = saved_ambilight();
    saved["launchLights"] = json!("off");
    let rig = at_login(saved, &["hue"]);
    rig.hue.script_starts(&[LATE, LATE]);
    overtaken_by_the_launch(&rig, night_from_the_tray());
    let entered = rig.hue.starts_entered();
    let gate = rig.hue.hold_starts();
    bridge_answers(&rig);
    wait_until("the wait was never answered", || {
        rig.hue.starts_entered() > entered
    });
    let before = snapshot(&rig).revision;
    let handle = rig.handle();
    let reload = spawn(async move { apply_outputs_with(&handle, boot()).await });
    wait_until("the reload never arrived", || {
        snapshot(&rig).revision > before
    });
    gate.add_permits(4);
    block_on(reload).unwrap().unwrap();

    the_scene_comes_up(&rig, &[OutputTarget::Hue]);
}

/// Off is offered while a start still waits for the bridge.
#[test]
fn an_off_before_the_page_was_there_stays_off_and_is_saved() {
    let _watchdog = Watchdog::arm(
        "an_off_before_the_page_was_there_stays_off_and_is_saved",
        Duration::from_secs(20),
    );
    let rig = at_login(saved_ambilight(), &["usb", "hue"]);
    let gate = rig.hue.hold_starts();
    let requests = [
        night_from_the_tray(),
        tray_request(LightingModeKind::Off),
        boot(),
    ];
    let turns = requests.map(|request| {
        let before = snapshot(&rig).revision;
        let handle = rig.handle();
        let turn = spawn(async move { apply_outputs_with(&handle, request).await });
        wait_until("the request never arrived", || {
            snapshot(&rig).revision > before && rig.hue.starts_entered() > 0
        });
        turn
    });
    gate.add_permits(4);
    for turn in turns {
        block_on(turn).unwrap().unwrap();
    }

    assert_eq!(snapshot(&rig).mode.kind, LightingModeKind::Off);
    assert_eq!(saved_kind(&rig), json!("off"));
}

// ---------------------------------------------------------------------------
// Every way the two lights can be at a login
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq)]
enum Strip {
    There,
    Settling,
    Absent,
    Refused,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Hue {
    Live,
    Late,
    Key,
    Taken,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Page {
    /// While the scene's own turn asks the bridge.
    During,
    After,
}

/// Runs one login to its end: the scene is pressed, the page asks, and whatever was late comes.
fn login(strip: Strip, hue: Hue, launch_lights: &str, page: Page) -> Rig {
    let mut saved = saved_ambilight();
    saved["launchLights"] = json!(launch_lights);
    let rig = before_the_strip(saved, &["usb", "hue"]);
    match strip {
        Strip::There => rig.set_serial_connected(true),
        Strip::Refused => {
            block_on(drop_local_output(&rig.handle(), Gone::Refused)).unwrap();
        }
        Strip::Settling | Strip::Absent => {}
    }
    let probes = rig.hue.hold_probes();
    match hue {
        Hue::Live => {}
        Hue::Late => rig.hue.rescript_starts(&[(LATE, None); 8]),
        Hue::Key => rig.hue.rescript_starts(&[(KEY_REFUSED, None); 8]),
        Hue::Taken => rig.hue.rescript_starts(&[(GATE, Some(TAKEN)); 8]),
    }

    match page {
        Page::During => overtaken_by_the_launch(&rig, night_from_the_tray()),
        Page::After => {
            send(&rig, night_from_the_tray());
            send(&rig, boot());
        }
    }

    if strip == Strip::Settling {
        strip_connects(&rig);
        wait_until("the strip was not taken", || {
            snapshot(&rig).active_targets.contains(&OutputTarget::Usb)
        });
    }
    if matches!(hue, Hue::Late | Hue::Taken) {
        rig.hue.rescript_starts(&[]);
        rig.hue.script_probes(&[HueAreaVerdict::Free]);
        probes.add_permits(4);
        bridge_answers(&rig);
    }
    rig
}

#[test]
fn a_scene_before_the_page_is_what_a_login_ends_with() {
    let _watchdog = Watchdog::arm(
        "a_scene_before_the_page_is_what_a_login_ends_with",
        Duration::from_secs(110),
    );
    for strip in [Strip::There, Strip::Settling, Strip::Absent, Strip::Refused] {
        for hue in [Hue::Live, Hue::Late, Hue::Key, Hue::Taken] {
            for launch_lights in ["resume", "off"] {
                for page in [Page::During, Page::After] {
                    let row = format!("{strip:?} {hue:?} {launch_lights} {page:?}");
                    let rig = login(strip, hue, launch_lights, page);

                    let mut lit = Vec::new();
                    if matches!(strip, Strip::There | Strip::Settling) {
                        lit.push(OutputTarget::Usb);
                    }
                    if hue != Hue::Key {
                        lit.push(OutputTarget::Hue);
                    }
                    wait_until(&row, || {
                        let snapshot = snapshot(&rig);
                        snapshot.active_targets == lit && snapshot.phase == LightingPhase::Idle
                    });
                    let refused = snapshot(&rig)
                        .last_outcome
                        .filter(|told| !told.status.code.starts_with("OUTPUTS_APPLIED"));
                    if !lit.is_empty() {
                        assert_eq!(snapshot(&rig).mode.kind, LightingModeKind::Solid, "{row}");
                        assert_eq!(levels(&rig), (Some(NIGHT), Some(NIGHT), YOURS), "{row}");
                        assert!(refused.is_none(), "{row}: {refused:?}");
                    } else if strip == Strip::Absent {
                        // It waits for the strip, as a launch does.
                        assert!(rig.state().outputs.waits_for_a_strip(), "{row}");
                    } else {
                        assert_eq!(refused.expect(&row).origin, LightingOrigin::Tray, "{row}");
                    }
                    let for_good = lit.is_empty() && strip != Strip::Absent;
                    let kept = if for_good { "ambilight" } else { "solid" };
                    assert_eq!(saved_kind(&rig), json!(kept), "{row}");
                }
            }
        }
    }
}
