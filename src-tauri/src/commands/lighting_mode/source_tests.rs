//! A mode over a capture the test scripts, through the production path between the two.

use std::sync::mpsc::{channel, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::async_runtime::block_on;
use tauri::Manager;

use super::gone_output_tests::{choose, light_a_test, wait_until};
use super::live::{AmbilightLiveSettings, RoomGeometryLive};
use super::strip_set::StripSpec;
use super::test_support::{worker_test_guard, PushSource, Rig, RigSetup, Watchdog};
use super::tuning::{retune_lighting, LightingTuning};
use super::worker::{start_ambilight_worker, WorkerPacing, WorkerTime};
use super::{AmbilightPayload, LightingModeKind};
use crate::commands::ambilight_capture::{
    AmbilightCaptureError, CaptureTarget, CapturedFrame, LatestFrame, Seen,
};
use crate::commands::led_output::{
    ColorCorrectionConfig, FirmwareProfile, LedChipType, LedOutputBridge, StripWire,
    LED_FRAME_HEADER_BYTES,
};
use crate::commands::preview::PreviewSessionState;
use crate::commands::runtime_telemetry::{read_runtime_telemetry, RuntimeTelemetryState};

const GONE: &str = "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND";

fn picture(level: u8) -> CapturedFrame {
    CapturedFrame::new(2, 2, vec![[level; 3]; 4])
}

/// The slot the running worker reads.
fn slot(rig: &Rig) -> Arc<LatestFrame> {
    let state = rig.state();
    let owner = state.lock_owner_recovered();
    let worker = owner.worker.as_ref().expect("a worker runs");
    Arc::clone(worker.frame_signal.as_ref().expect("a pushed capture"))
}

fn first_byte_on_the_strip(rig: &Rig) -> Option<u8> {
    let (_, packet) = rig.log.packets().pop()?;
    packet.get(LED_FRAME_HEADER_BYTES).copied()
}

#[test]
fn the_capture_is_opened_for_the_display_the_mode_names() {
    let rig = Rig::new(RigSetup {
        state: serde_json::json!({ "selectedDisplayId": "DISPLAY2:1920:0" }),
        ..RigSetup::default()
    });
    choose(&rig, LightingModeKind::Ambilight, &["usb"]);
    let asked = rig.capture.asked();
    assert_eq!(asked.len(), 1);
    assert_eq!(
        asked[0].0,
        CaptureTarget::Saved(Some("DISPLAY2:1920:0".to_string()))
    );
    // 59 LEDs take less time on the wire than the 33 ms a strip is fed at.
    assert_eq!(asked[0].1, Duration::from_millis(33));
}

#[test]
fn an_effect_and_a_test_pattern_open_no_capture() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, LightingModeKind::Effect, &["usb"]);
    light_a_test(&rig);
    assert!(rig.worker_running());
    assert!(rig.capture.asked().is_empty(), "{:?}", rig.capture.asked());
}

#[test]
fn a_held_frame_reaches_the_strip_while_the_capture_still_reads_as_failed() {
    let rig = Rig::new(RigSetup::default());
    let screen = rig.push_frames(|| picture(200));
    choose(&rig, LightingModeKind::Ambilight, &["usb"]);
    wait_until("the picture did not reach the strip", || {
        first_byte_on_the_strip(&rig).is_some_and(|level| level > 100)
    });

    screen
        .newest_session()
        .fail(AmbilightCaptureError::InvalidFrame(GONE));
    assert!(slot(&rig).hold(picture(0)));

    wait_until("the held black did not reach the strip", || {
        first_byte_on_the_strip(&rig).is_some_and(|level| level < 20)
    });
    assert!(slot(&rig).failed() && rig.state().worker_dead());

    // Back: the first real frame ends both.
    screen.newest_session().publish(picture(200));
    assert!(slot(&rig).failed(), "that session is over");
    slot(&rig).begin_session().publish(picture(200));
    wait_until("the picture did not come back", || {
        first_byte_on_the_strip(&rig).is_some_and(|level| level > 100)
    });
    assert!(!rig.state().worker_dead());
}

/// The warm-up counts as the one capture there was.
#[test]
fn a_held_frame_is_not_counted_as_a_capture() {
    let rig = Rig::new(RigSetup::default());
    rig.push_frames(|| picture(200));
    choose(&rig, LightingModeKind::Ambilight, &["usb"]);
    let slot = slot(&rig);
    let telemetry = rig
        .handle()
        .state::<RuntimeTelemetryState>()
        .shared_snapshot();
    let capture_fps = || read_runtime_telemetry(&telemetry).unwrap().capture_fps;
    // The first window has the warm-up and the first analysis in it.
    wait_until("the first window did not close", || capture_fps() > 0.0);

    slot.fail(AmbilightCaptureError::InvalidFrame(GONE));
    for _ in 0..2 {
        assert!(slot.hold(picture(100)));
    }
    wait_until("a window without a real frame counted one", || {
        slot.hold(picture(100));
        capture_fps() == 0.0
    });
}

/// On a still screen a poke is all that says that something the worker reads has changed.
#[test]
fn whatever_the_worker_reads_besides_frames_pokes_it_when_it_changes() {
    let rig = Rig::new(RigSetup::default());
    rig.push_frames(|| picture(200));
    choose(&rig, LightingModeKind::Ambilight, &["usb", "hue"]);
    let slot = slot(&rig);
    let pokes = |what: &str, change: &dyn Fn()| {
        let before = slot.pokes();
        change();
        assert!(
            slot.pokes() > before,
            "{what} is heard only at the next wake"
        );
    };

    pokes("a retune", &|| {
        let tuning = LightingTuning {
            ambilight: Some(AmbilightPayload::default()),
            ..LightingTuning::default()
        };
        block_on(retune_lighting(rig.handle(), tuning)).expect("retunes");
    });
    pokes("a colour correction", &|| {
        let tuning = LightingTuning {
            color_correction: Some(ColorCorrectionConfig {
                kelvin: 3200,
                ..ColorCorrectionConfig::default()
            }),
            ..LightingTuning::default()
        };
        block_on(retune_lighting(rig.handle(), tuning)).expect("retunes");
    });
    pokes("a moved room map", &|| {
        let state = rig.state();
        let owner = state.lock_owner_recovered();
        owner.room_geometry_live.as_ref().unwrap().publish(None);
    });
    pokes("a Hue stream that goes", &|| rig.hue.stream_drops());
    pokes("a Hue stream that comes", &|| rig.hue.stream_up());
    let twin = rig.handle().state::<PreviewSessionState>().twin_open();
    pokes("a preview that opens", &|| twin.set(true));
    pokes("a preview that asks", &|| twin.ask_for_frame());
    pokes("a stop", &|| {
        let worker = rig.state().lock_owner_recovered().worker.take();
        worker.expect("a worker runs").stop();
    });
}

/// Something changes every time the loop looks at the clock, so also after it has read its settings
/// and before it waits.
struct RestlessTime {
    slot: Arc<LatestFrame>,
    heard: Sender<bool>,
}

impl WorkerTime for RestlessTime {
    fn now(&self) -> Instant {
        self.slot.poke();
        Instant::now()
    }

    fn wait_until(&self, _until: Instant, frames: Option<(&LatestFrame, Seen)>) -> bool {
        if let Some((slot, seen)) = frames {
            let _ = self.heard.send(slot.pokes() != seen.pokes);
        }
        std::thread::yield_now();
        false
    }
}

#[test]
fn a_change_between_the_loops_reading_and_its_wait_ends_that_wait() {
    let _watchdog = Watchdog::arm("a_change_between", Duration::from_secs(60));
    let _guard = worker_test_guard();
    let source = PushSource::holding(picture(200));
    let slot = Arc::clone(&source.slot);
    let (heard, waits) = channel();
    let worker = start_ambilight_worker(
        LedOutputBridge::default(),
        vec![StripSpec {
            plan: None,
            layout: None,
            wire: StripWire::of(FirmwareProfile::default(), LedChipType::default()),
            correction: Default::default(),
            color_order: None,
        }],
        AmbilightLiveSettings::new(1.0, false, 0.35, 1.0),
        Box::new(source),
        Default::default(),
        None,
        None,
        None,
        RoomGeometryLive::new(None),
        WorkerPacing {
            time: Arc::new(RestlessTime { slot, heard }),
            ..WorkerPacing::live(Duration::from_millis(33))
        },
    )
    .expect("worker starts");
    let heard: Vec<bool> = waits.iter().take(50).collect();
    worker.stop();
    assert_eq!(heard, vec![true; 50]);
}
