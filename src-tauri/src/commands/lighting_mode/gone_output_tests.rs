//! An output that goes away while a test pattern or a preview scene lights it. The mode the windows
//! see is not on it, so nothing about the mode says the lights have to let go.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::async_runtime::block_on;
use tauri::{Listener, Manager};

use super::led_test_pattern::{
    apply_and_broadcast, start_answer, start_led_test_pattern, stop_led_test_pattern,
    LedTestPatternResult, StartLedTestPatternPayload,
};
use super::outputs::{
    apply_outputs_with, drop_local_output, output_connected, refresh_running_with,
    ApplyOutputsRequest, ConnectedBy, Gone, LightingOrigin,
};
use super::preview_scene::{start_scene_queued, SceneLighting};
use super::snapshot::{
    OutputTarget::{Hue, Usb},
    UsbHeldOutReason, LIGHTING_RUNTIME_CHANGED_EVENT,
};
use super::strip_set::resolve_strips;
use super::test_support::{Rig, RigSetup};
use super::{AmbilightPayload, LightingModeConfig, LightingModeKind, TEST_PORT};
use crate::away::{note as note_away, AwayWatch, Reason as AwayReason};
use crate::commands::device_connection::follow_lost_ports;
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::hue::state_store::test_helpers::dummy_active_stream_context;
use crate::commands::hue::state_store::{HueActiveOutputContext, HueRuntimeStateStore};
use crate::commands::led_output::{LedOutputBridge, LedOutputError};
use crate::commands::local_outputs::{disconnect_serial_with, LocalOutputRegistry, UsbOutputPlan};
use crate::commands::preview::{PreviewSessionState, SceneKind};
use crate::commands::runtime_telemetry::{read_runtime_telemetry, RuntimeTelemetryState};
use crate::commands::test_pattern::{TestPatternConfig, TestPatternKind, TestPatternSpeed};
use crate::commands::wled_discovery::disconnect_wled_with;
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};

pub(crate) fn choose(rig: &Rig, kind: LightingModeKind, targets: &[&str]) {
    let request = ApplyOutputsRequest {
        mode: Some(LightingModeConfig {
            kind,
            ..LightingModeConfig::default()
        }),
        targets: Some(targets.iter().map(|name| name.to_string()).collect()),
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    };
    let result = block_on(apply_outputs_with(&rig.handle(), request)).unwrap();
    assert_eq!(result.status.code, "OUTPUTS_APPLIED", "setup: {result:?}");
}

/// The LED Setup guide, or a colour-order Identify, on the connected strip; the answer its window gets.
/// Over a running test it is a change to that one, and another aspect builds its source again.
pub(super) fn send_test(rig: &Rig, display_aspect: f32) -> LedTestPatternResult {
    let handle = rig.handle();
    let connected = handle.state::<LocalOutputRegistry>().connected_outputs();
    let result = apply_and_broadcast(
        &handle,
        LightingModeConfig {
            kind: LightingModeKind::Ambilight,
            ambilight: Some(AmbilightPayload::default()),
            targets: Some(vec!["usb".to_string()]),
            ..LightingModeConfig::default()
        },
        rig.state().inner(),
        &resolve_strips(&[], connected),
        handle.state::<HueRuntimeStateStore>().inner(),
        handle.state::<RuntimeTelemetryState>().inner(),
        handle.state::<PreviewSessionState>().inner(),
        Some(TestPatternConfig {
            kind: TestPatternKind::Guide,
            brightness: 0.5,
            speed: TestPatternSpeed::default(),
            display_aspect,
        }),
    )
    .unwrap();
    start_answer(rig.state().inner(), &result.status, false)
}

/// A fresh test over what runs, and its run.
pub(crate) fn light_a_test(rig: &Rig) -> u64 {
    let prior = rig.running();
    let answer = send_test(rig, 16.0 / 9.0);
    assert_eq!(answer.status.code, "LED_TEST_PATTERN_STARTED");
    rig.state().lock_owner_recovered().preview.test_prior = Some(prior);
    answer.run_id.expect("a test that started names its run")
}

/// A port as the system sees it: open for as long as somebody holds its writer.
struct OpenPort(Arc<AtomicUsize>);

impl OpenPort {
    fn open(held: &Arc<AtomicUsize>) -> Self {
        held.fetch_add(1, Ordering::SeqCst);
        Self(Arc::clone(held))
    }
}

impl std::io::Write for OpenPort {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Drop for OpenPort {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// The real serial writer over a port that opens whenever it is asked, as one plugged back in does.
fn count_open_ports(rig: &Rig) -> Arc<AtomicUsize> {
    let held: Arc<AtomicUsize> = Arc::default();
    let opened = Arc::clone(&held);
    rig.state()
        .replace_output_bridge_for_tests(LedOutputBridge::with_serial_writer_for_tests(
            move |_port| Ok(Box::new(OpenPort::open(&opened))),
        ));
    held
}

pub(crate) fn unplug(rig: &Rig) {
    rig.set_serial_connected(false);
    follow_lost_ports(&rig.handle(), &[TEST_PORT.to_string()], true);
}

pub(crate) fn wait_until(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !done() {
        assert!(Instant::now() < deadline, "timed out: {what}");
        std::thread::sleep(Duration::from_millis(2));
    }
}

/// The test went on, opened the port again the moment it was back, and every reconnect was refused by
/// the app's own handle.
#[test]
fn a_test_over_off_ends_when_its_strip_is_unplugged() {
    let rig = Rig::new(RigSetup::default());
    let held = count_open_ports(&rig);
    light_a_test(&rig);
    wait_until("the test lit the strip", || {
        held.load(Ordering::SeqCst) == 1
    });

    unplug(&rig);

    wait_until("the test ended", || {
        !rig.worker_running() && !rig.state().test_pattern_active()
    });
    wait_until("the port is free for the reconnect", || {
        held.load(Ordering::SeqCst) == 0
    });
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

#[test]
fn a_scene_over_off_ends_when_its_strip_is_unplugged() {
    let rig = Rig::new(RigSetup::default());
    let held = count_open_ports(&rig);
    block_on(start_scene_queued(rig.handle(), SceneKind::Spiral)).unwrap();
    wait_until("the scene lit the strip", || {
        held.load(Ordering::SeqCst) == 1
    });

    unplug(&rig);

    wait_until("the scene ended", || {
        !rig.worker_running() && !rig.state().scene_active()
    });
    wait_until("the port is free for the reconnect", || {
        held.load(Ordering::SeqCst) == 0
    });
}

/// The strip is not among the outputs, and a test lights it all the same.
#[test]
fn a_test_beside_a_hue_mode_ends_and_gives_hue_its_mode_back() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, LightingModeKind::Ambilight, &["hue"]);
    // A test's restore reads Hue off the stream store, which the fake driver leaves empty.
    let handle = rig.handle();
    let store = handle.state::<HueRuntimeStateStore>();
    let stream = dummy_active_stream_context();
    store.output_live().publish(Some(HueActiveOutputContext {
        channels: stream.channels.clone(),
        color_sender: stream.color_sender.clone(),
    }));
    light_a_test(&rig);

    unplug(&rig);

    wait_until("the test ended", || !rig.state().test_pattern_active());
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
    assert_eq!(rig.running().targets, Some(vec!["hue".to_string()]));
    assert!(rig.worker_running());
}

/// Disconnect and Forget were refused for as long as Identify lit the strip.
#[test]
fn a_strip_a_test_lights_can_be_disconnected() {
    let rig = Rig::new(RigSetup::default());
    light_a_test(&rig);

    let result = block_on(disconnect_serial_with(&rig.handle(), TEST_PORT));

    assert_eq!(result.status.code, "SERIAL_DISCONNECT_OK", "{result:?}");
    assert!(!rig.worker_running());
    assert!(!rig.state().test_pattern_active());
    let (_, last) = rig.log.packets().pop().expect("the strip was written");
    assert!(
        last.iter().skip(5).take(3).all(|byte| *byte == 0),
        "the strip was left lit: {last:?}"
    );
    assert_eq!(
        rig.log.forgotten().last().map(String::as_str),
        Some(TEST_PORT)
    );
}

fn wled() -> WledSinkConfig {
    WledSinkConfig {
        ip: "127.0.0.1".parse().expect("loopback"),
        port: 9,
        led_count: 1,
        protocol: WledProtocol::Drgb,
    }
}

/// With another output left the lights are asked to move, and a test has nowhere to move to.
#[test]
fn a_strip_a_test_lights_can_be_disconnected_beside_a_wled_device() {
    let rig = Rig::new(RigSetup::default());
    light_a_test(&rig);
    rig.app.state::<LocalOutputRegistry>().wled_bound(wled());

    let result = block_on(disconnect_serial_with(&rig.handle(), TEST_PORT));

    assert_eq!(result.status.code, "SERIAL_DISCONNECT_OK", "{result:?}");
    assert!(!rig.state().test_pattern_active());
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

#[test]
fn a_wled_device_a_test_lights_can_be_let_go_of() {
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        ..RigSetup::default()
    });
    rig.app.state::<LocalOutputRegistry>().wled_bound(wled());
    light_a_test(&rig);

    let result = block_on(disconnect_wled_with(&rig.handle(), "127.0.0.1"));

    assert_eq!(result.status.code, "WLED_DISCONNECT_OK", "{result:?}");
    assert!(!rig.worker_running());
    assert!(rig.log.events().contains(&"wled:off:127.0.0.1".to_string()));
}

/// A mode, or a test over Off, whose own turn to end waits behind a slow bridge. Its worker went on
/// writing, opened the port the moment it was back, and both attempts to reconnect met the app's own
/// handle: the strip stayed dark until the user pressed Try again.
#[test]
fn an_unplugged_port_stays_free_until_it_is_connected_again() {
    for over_off in [false, true] {
        let rig = Rig::new(RigSetup::default());
        let held = count_open_ports(&rig);
        if over_off {
            light_a_test(&rig);
        } else {
            choose(&rig, LightingModeKind::Ambilight, &["usb"]);
        }
        let open = || held.load(Ordering::SeqCst);
        wait_until("the strip is lit", || open() == 1);
        let state = rig.state();
        let turn = block_on(state.transitions.lock());
        let telemetry = rig.app.state::<RuntimeTelemetryState>().shared_snapshot();

        unplug(&rig);
        wait_until("the worker's writes are refused", || {
            assert_eq!(open(), 0, "the port is free, over_off={over_off}");
            read_runtime_telemetry(&telemetry)
                .unwrap()
                .last_output_error_code
                .as_deref()
                == Some("LED_OUTPUT_PORT_OPEN_FAILED")
        });
        assert!(rig.worker_running(), "over_off={over_off}");

        rig.set_serial_connected(true);
        output_connected(
            &rig.handle(),
            &UsbOutputPlan::Serial(TEST_PORT.to_string()),
            ConnectedBy::Itself,
        );
        wait_until("the strip is lit again", || open() == 1);
        // The unplug's turn is still queued; closing, it starts no worker behind the rig's own stop.
        state.mark_closing();
        drop(turn);
    }
}

/// The watcher's news of a lost port can come after the connect that brought it back.
#[test]
fn a_port_connected_again_by_the_time_it_is_called_lost_is_still_written() {
    let rig = Rig::new(RigSetup::default());
    let held = count_open_ports(&rig);
    choose(&rig, LightingModeKind::Ambilight, &["usb"]);

    follow_lost_ports(&rig.handle(), &[TEST_PORT.to_string()], false);

    wait_until("the strip is written again", || {
        held.load(Ordering::SeqCst) == 1
    });
}

// ---------------------------------------------------------------------------
// A test or a scene over Off, and nobody there
// ---------------------------------------------------------------------------

pub(crate) fn away_changes(rig: &Rig, locked: bool) {
    note_away(&rig.handle(), AwayReason::Locked, locked);
}

fn last_packet_is_black(rig: &Rig) -> bool {
    let packets = rig.log.packets();
    packets
        .last()
        .is_some_and(|(_, packet)| packet.iter().skip(5).take(3).all(|byte| *byte == 0))
}

/// The mode is Off, so the lock had nothing to put out, and LED Setup's guide or a scene went on
/// lighting the strip behind it, or through the sleep.
#[test]
fn a_lock_ends_a_test_or_a_scene_over_off_and_leaves_the_strip_dark() {
    for scene in [false, true] {
        let rig = Rig::new(RigSetup::default());
        rig.app.manage(AwayWatch::default());
        if scene {
            block_on(start_scene_queued(rig.handle(), SceneKind::Spiral)).unwrap();
        } else {
            light_a_test(&rig);
        }
        wait_until("the strip is lit", || !rig.log.packets().is_empty());

        away_changes(&rig, true);

        wait_until("the strip is dark", || {
            !rig.worker_running() && last_packet_is_black(&rig)
        });
        assert!(!rig.state().test_pattern_active() && !rig.state().scene_active());

        // It was no mode of the user's, so nothing comes back.
        away_changes(&rig, false);
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(rig.running().kind, LightingModeKind::Off);
    }
}

/// What LED Setup asks for before its test starts, on a setup with both outputs.
pub(crate) fn open_hue_for_a_test(rig: &Rig) {
    let lease = ApplyOutputsRequest {
        mode: None,
        targets: Some(vec!["usb".to_string(), "hue".to_string()]),
        lights: None,
        origin: LightingOrigin::LeaseHue,
        scene: None,
    };
    block_on(apply_outputs_with(&rig.handle(), lease)).unwrap();
    assert!(rig.hue.streaming());
}

/// LED Setup opened the stream for its test, and the window that would hand it back is behind the lock.
#[test]
fn a_lock_hands_back_the_hue_stream_a_test_opened() {
    let rig = Rig::new(RigSetup::default());
    rig.app.manage(AwayWatch::default());
    open_hue_for_a_test(&rig);
    light_a_test(&rig);

    away_changes(&rig, true);

    wait_until("the stream is handed back", || !rig.hue.streaming());
    assert_eq!(rig.hue.stop_lights(), [HueLightsAfterStop::Restore]);
    assert!(!rig.state().test_pattern_active());
}

/// The same with a mode on: its Off left the stream to the test, and the lamps to a stream nothing fed.
#[test]
fn a_lock_hands_back_the_hue_stream_a_test_opened_over_a_mode() {
    let rig = Rig::new(RigSetup::default());
    rig.app.manage(AwayWatch::default());
    choose(&rig, LightingModeKind::Ambilight, &["usb"]);
    open_hue_for_a_test(&rig);
    light_a_test(&rig);

    away_changes(&rig, true);

    wait_until("the stream is handed back", || !rig.hue.streaming());
    assert_eq!(rig.hue.stop_lights(), [HueLightsAfterStop::Restore]);
    wait_until("the mode is off", || {
        rig.running().kind == LightingModeKind::Off
    });

    away_changes(&rig, false);
    wait_until("the mode is back", || {
        rig.running().targets == Some(vec!["usb".to_string()])
    });
    // The next test borrows the stream afresh.
    open_hue_for_a_test(&rig);
}

#[test]
fn a_test_over_off_goes_on_when_the_lights_are_kept_on_while_away() {
    let rig = Rig::new(RigSetup {
        state: json!({ "awayLights": "keep" }),
        ..RigSetup::default()
    });
    rig.app.manage(AwayWatch::default());
    light_a_test(&rig);

    away_changes(&rig, true);

    std::thread::sleep(Duration::from_millis(100));
    assert!(rig.worker_running() && rig.state().test_pattern_active());
}

/// How far a start gets. The mock app has no displays to size the pattern with, so one that is let
/// through is stopped at the next check, by its brightness.
fn press_test(rig: &Rig) -> LedTestPatternResult {
    let payload = StartLedTestPatternPayload {
        pattern: TestPatternKind::Guide,
        brightness: 2.0,
        speed: None,
        targets: Some(vec!["usb".to_string()]),
        lights: None,
        led_calibration: None,
    };
    block_on(start_led_test_pattern(rig.handle(), payload)).unwrap()
}

/// One that cannot start takes nothing from the scene.
#[test]
fn a_test_that_is_refused_leaves_the_scene_playing() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, LightingModeKind::Solid, &["usb"]);
    block_on(start_scene_queued(rig.handle(), SceneKind::Spiral)).unwrap();

    assert_eq!(
        press_test(&rig).status.code,
        "LED_TEST_PATTERN_INVALID_PARAMS"
    );

    assert!(rig.state().scene_active());
}

/// Test pressed, and the computer locked while the start was still on its way: the lock found nothing
/// lit to end, and the start lit the strip behind it.
#[test]
fn a_test_or_a_scene_does_not_start_behind_a_lock() {
    for mode_on in [false, true] {
        let rig = Rig::new(RigSetup::default());
        rig.app.manage(AwayWatch::default());
        if mode_on {
            choose(&rig, LightingModeKind::Solid, &["usb"]);
        }
        away_changes(&rig, true);
        wait_until("the lights are off", || {
            rig.running().kind == LightingModeKind::Off
        });

        let scene = block_on(start_scene_queued(rig.handle(), SceneKind::Spiral)).unwrap();
        assert!(matches!(scene, SceneLighting::NobodyThere));
        assert!(!rig.worker_running() && !rig.state().scene_active());
        let test = press_test(&rig);
        assert!(!test.active);
        assert_eq!(test.status.code, "LED_TEST_PATTERN_RUNTIME_ERROR");

        away_changes(&rig, false);
        if mode_on {
            wait_until("the mode is back", || {
                rig.running().kind == LightingModeKind::Solid
            });
        }
        assert_eq!(
            press_test(&rig).status.code,
            "LED_TEST_PATTERN_INVALID_PARAMS"
        );
        block_on(start_scene_queued(rig.handle(), SceneKind::Spiral)).unwrap();
        assert!(rig.state().scene_active());
    }
}

#[test]
fn a_test_or_a_scene_starts_behind_a_lock_when_the_lights_are_kept_on_while_away() {
    let rig = Rig::new(RigSetup {
        state: json!({ "awayLights": "keep" }),
        ..RigSetup::default()
    });
    rig.app.manage(AwayWatch::default());
    away_changes(&rig, true);

    assert_eq!(
        press_test(&rig).status.code,
        "LED_TEST_PATTERN_INVALID_PARAMS"
    );
    block_on(start_scene_queued(rig.handle(), SceneKind::Spiral)).unwrap();
    assert!(rig.state().scene_active());
}

/// The lock came between the stream opening and the test that asked for it.
#[test]
fn a_lock_hands_back_the_hue_stream_of_a_test_that_has_not_started() {
    let rig = Rig::new(RigSetup::default());
    rig.app.manage(AwayWatch::default());
    open_hue_for_a_test(&rig);

    away_changes(&rig, true);

    wait_until("the stream is handed back", || !rig.hue.streaming());
    assert_eq!(rig.hue.stop_lights(), [HueLightsAfterStop::Restore]);
}

/// The strip holds the last frame it was sent, and with the mode Off nothing sends another.
#[test]
fn a_test_that_ends_over_off_leaves_the_strip_dark() {
    let rig = Rig::new(RigSetup::default());
    light_a_test(&rig);
    wait_until("the strip is lit", || !rig.log.packets().is_empty());

    block_on(stop_led_test_pattern(rig.handle())).unwrap();

    assert!(last_packet_is_black(&rig));
}

/// The mode that comes back is not on the strip, so nothing paints over the test there either.
#[test]
fn a_test_that_ends_over_a_mode_on_hue_alone_leaves_the_strip_dark() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, LightingModeKind::Solid, &["hue"]);
    light_a_test(&rig);
    wait_until("the strip is lit", || {
        !rig.log.packets().is_empty() && !last_packet_is_black(&rig)
    });

    block_on(stop_led_test_pattern(rig.handle())).unwrap();

    assert_eq!(rig.running().kind, LightingModeKind::Solid);
    assert!(last_packet_is_black(&rig));
}

// ---------------------------------------------------------------------------
// A re-apply that meets a dead port, before the watcher has missed it twice
// ---------------------------------------------------------------------------

/// A colour correction saved right after the cable came out: the refresh rebuilt the worker over the
/// dead port, and its failure put out Hue with it and said nothing.
#[test]
fn a_refresh_that_meets_a_dead_port_goes_on_with_hue() {
    for kind in [LightingModeKind::Ambilight, LightingModeKind::Solid] {
        let rig = Rig::new(RigSetup::default());
        choose(&rig, kind, &["usb", "hue"]);
        rig.log.clear();
        rig.state().tuning.mark_stale();
        // A setting the worker is built with, so the refresh starts another.
        rig.seed(json!({ "firmwareProfile": "adalight" }));
        rig.fail_usb_writes(usize::MAX);

        block_on(refresh_running_with(&rig.handle())).unwrap();

        assert_eq!(rig.running().kind, kind);
        assert_eq!(rig.running().targets, Some(vec!["hue".to_string()]));
        assert!(rig.hue.streaming());
        assert!(rig.hue.stop_lights().is_empty(), "{:?}", rig.log.events());

        // The watcher's second miss, a moment later: nothing is left to do but to say so.
        rig.set_serial_connected(false);
        block_on(drop_local_output(&rig.handle(), Gone::Unplugged)).unwrap();
        let shown = rig.state().snapshot.read();
        assert_eq!(shown.usb_held_out_reason, Some(UsbHeldOutReason::Unplugged));
        assert_eq!(shown.selected_targets, [Hue]);

        // And the strip joins again once it is back.
        rig.fail_usb_writes(0);
        rig.set_serial_connected(true);
        output_connected(
            &rig.handle(),
            &UsbOutputPlan::Serial(TEST_PORT.to_string()),
            ConnectedBy::Itself,
        );
        wait_until("the strip joined again", || {
            rig.running().targets == Some(vec!["usb".to_string(), "hue".to_string()])
        });
    }
}

/// The cable was loose for less than an unplug takes to be called one: the port never left the
/// registry, so no connect follows, and the strip stayed dark beside Hue for the whole session.
#[test]
fn a_strip_a_refresh_went_on_without_is_asked_once_more() {
    let rig = Rig::new(RigSetup::default());
    rig.state()
        .outputs
        .set_output_retry_wait(Duration::from_millis(50));
    choose(&rig, LightingModeKind::Ambilight, &["usb", "hue"]);
    rig.state().tuning.mark_stale();
    rig.seed(json!({ "firmwareProfile": "adalight" }));
    rig.log.clear();
    rig.fail_usb_writes_until("mode:ambilight:hue");

    block_on(refresh_running_with(&rig.handle())).unwrap();

    wait_until("the strip joined again", || {
        rig.running().targets == Some(vec!["usb".to_string(), "hue".to_string()])
    });
    wait_until("the outputs say so", || {
        rig.state().snapshot.read().selected_targets == [Usb, Hue]
    });
    // What runs is set before the log is told of it.
    wait_until("the log has the second try", || {
        rig.log.seq_of("mode:ambilight:usb,hue").is_some()
    });
    // From the log: on a slow machine the second try is over before the refresh's result can be read.
    let hue_alone = rig.log.seq_of("mode:ambilight:hue");
    assert!(hue_alone.is_some(), "{:?}", rig.log.events());
    assert!(hue_alone < rig.log.seq_of("mode:ambilight:usb,hue"));
    assert!(rig.hue.stop_lights().is_empty(), "{:?}", rig.log.events());
}

/// Each try restarts what runs on the other lights, so an output that keeps failing is left alone
/// after the second.
#[test]
fn a_strip_that_fails_again_is_left_until_it_connects() {
    let rig = Rig::new(RigSetup::default());
    rig.state()
        .outputs
        .set_output_retry_wait(Duration::from_millis(50));
    choose(&rig, LightingModeKind::Ambilight, &["usb", "hue"]);
    rig.state().tuning.mark_stale();
    rig.seed(json!({ "firmwareProfile": "adalight" }));
    rig.fail_usb_writes(usize::MAX);
    rig.log.clear();
    let applied = || {
        let events = rig.log.events();
        events.iter().filter(|e| *e == "mode:ambilight:hue").count()
    };

    block_on(refresh_running_with(&rig.handle())).unwrap();
    wait_until("the second try", || applied() == 2);

    wait_until("that turn ended", || {
        rig.running().targets == Some(vec!["hue".to_string()])
    });
    assert!(!rig.state().outputs.output_retry_pending());
    assert_eq!(rig.state().snapshot.read().selected_targets, [Hue]);
}

const OTHER_PORT: &str = "COM-OTHER";

/// The mode runs on the rig's strip, with another connected, and then the first one's port stops
/// opening. `back` opens it again the moment the other is written.
fn running_strip_dies_beside_another(kind: LightingModeKind, back: bool) -> Rig {
    let rig = Rig::new(RigSetup::default());
    rig.app
        .state::<LocalOutputRegistry>()
        .set_serial_for_tests(OTHER_PORT, true, 1);
    choose(&rig, kind, &["usb"]);
    assert!(rig.state().drives_serial(TEST_PORT));
    let dead = AtomicBool::new(true);
    rig.state()
        .replace_output_bridge_for_tests(LedOutputBridge::with_serial_writer_for_tests(
            move |port| {
                if port == OTHER_PORT {
                    dead.fetch_and(!back, Ordering::SeqCst);
                } else if dead.load(Ordering::SeqCst) {
                    return Err(LedOutputError {
                        code: "LED_OUTPUT_PORT_OPEN_FAILED",
                        details: Some("no such port".to_string()),
                    });
                }
                Ok(Box::new(std::io::sink()))
            },
        ));
    rig.state().tuning.mark_stale();
    rig.seed(json!({ "firmwareProfile": "adalight" }));
    rig
}

/// Two strips and no Hue: a setting saved in the seconds before the unplug is noticed ended the mode on
/// the dead port, and the unplug then found nothing on it to move to the strip that is left.
#[test]
fn a_mode_whose_strip_died_goes_on_with_the_other_strip() {
    for kind in [LightingModeKind::Ambilight, LightingModeKind::Solid] {
        for by_choice in [false, true] {
            let rig = running_strip_dies_beside_another(kind, false);

            if by_choice {
                choose(&rig, kind, &["usb"]);
            } else {
                block_on(refresh_running_with(&rig.handle())).unwrap();
            }

            assert_eq!(rig.running().kind, kind);
            assert!(rig.state().drives_serial(OTHER_PORT));
            let shown = rig.state().snapshot.read();
            assert_eq!(shown.active_targets, [Usb]);
            assert_eq!(shown.selected_targets, [Usb]);

            // The watcher's second miss, a moment later.
            unplug(&rig);
            drop(block_on(rig.state().transitions.lock()));
            assert_eq!(rig.running().kind, kind);
            assert!(rig.state().drives_serial(OTHER_PORT));
        }
    }
}

/// The cable was loose for a second: the port never left the registry, so no connect takes the mode back.
#[test]
fn a_mode_that_moved_to_the_other_strip_asks_its_own_once_more() {
    let rig = running_strip_dies_beside_another(LightingModeKind::Ambilight, true);
    rig.state()
        .outputs
        .set_output_retry_wait(Duration::from_millis(50));

    block_on(refresh_running_with(&rig.handle())).unwrap();

    wait_until("the mode is back on its own strip", || {
        rig.state().drives_serial(TEST_PORT)
    });
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
}

/// A setting saved, or another strip joining, as the unplug is recorded: that turn comes first, on the
/// same ticket. It found the strip gone and no longer selected, stopped the mode as if the user had
/// turned the strip off, and put out Hue with it.
#[test]
fn a_refresh_that_runs_ahead_of_an_unplug_leaves_the_mode_to_it() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, LightingModeKind::Ambilight, &["usb", "hue"]);
    let handle = rig.handle();
    let refreshed = Arc::new(std::sync::Once::new());
    // The unplug says why the strip is out before it queues for its turn.
    rig.app
        .listen(LIGHTING_RUNTIME_CHANGED_EVENT, move |event| {
            if !event
                .payload()
                .contains("\"usbHeldOutReason\":\"unplugged\"")
            {
                return;
            }
            let handle = handle.clone();
            refreshed.call_once(|| {
                std::thread::spawn(move || block_on(refresh_running_with(&handle)))
                    .join()
                    .unwrap()
                    .unwrap();
            });
        });

    rig.set_serial_connected(false);
    block_on(drop_local_output(&rig.handle(), Gone::Unplugged)).unwrap();

    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
    assert_eq!(rig.running().targets, Some(vec!["hue".to_string()]));
    assert!(rig.hue.streaming());
    assert!(rig.hue.stop_lights().is_empty(), "{:?}", rig.log.events());
}
