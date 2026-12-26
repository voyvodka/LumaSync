//! An output that goes away while a test pattern or a preview scene lights it. The mode the windows
//! see is not on it, so nothing about the mode says the lights have to let go.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tauri::async_runtime::block_on;
use tauri::Manager;

use super::led_test_pattern::{
    apply_and_broadcast, start_answer, stop_led_test_pattern, LedTestPatternResult,
};
use super::outputs::{apply_outputs_with, ApplyOutputsRequest, LightingOrigin};
use super::strip_set::resolve_strips;
use super::test_support::{Rig, RigSetup};
use super::{AmbilightPayload, LightingModeConfig, LightingModeKind, TEST_PORT};
use crate::commands::device_connection::follow_lost_ports;
use crate::commands::hue::state_store::HueRuntimeStateStore;
use crate::commands::led_output::LedOutputBridge;
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::on_screen::OnScreenState;
use crate::commands::runtime_telemetry::RuntimeTelemetryState;
use crate::commands::test_pattern::{TestPatternConfig, TestPatternKind, TestPatternSpeed};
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
        handle.state::<OnScreenState>().inner(),
        Some(TestPatternConfig {
            kind: TestPatternKind::Guide,
            brightness: 0.5,
            speed: TestPatternSpeed::default(),
            display_aspect,
        }),
        None,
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

pub(crate) use crate::test_wait::wait_until;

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

// ---------------------------------------------------------------------------
// A test or a scene over Off, and nobody there
// ---------------------------------------------------------------------------

fn last_packet_is_black(rig: &Rig) -> bool {
    let packets = rig.log.packets();
    packets
        .last()
        .is_some_and(|(_, packet)| packet.iter().skip(5).take(3).all(|byte| *byte == 0))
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
