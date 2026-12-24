//! A mode over a capture the test scripts, through the production path between the two.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use tauri::async_runtime::block_on;
use tauri::Manager;

use super::gone_output_tests::{choose, light_a_test, wait_until};
use super::live::{AmbilightLiveSettings, RoomGeometryLive};
use super::runtime::LightingWorkerRuntime;
use super::strip_set::StripSpec;
use super::test_support::{worker_test_guard, PushSource, Rig, RigSetup, Watchdog};
use super::tuning::{retune_lighting, LightingTuning};
use super::worker::{start_ambilight_worker, WorkerPacing, WorkerTime};
use super::{AmbilightPayload, LightingModeKind};
use crate::commands::ambilight_capture::target::NativeDisplay;
use crate::commands::ambilight_capture::{
    AmbilightCaptureError, CaptureTarget, CapturedFrame, LatestFrame, Seen,
};
use crate::commands::displays::{
    get_displays, ConnectedDisplay, DisplayIdentity, DisplayInfoPayload, TestDisplays,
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

fn monitor(name: &str, port: &str, unit: &str, handle: isize) -> ConnectedDisplay {
    ConnectedDisplay {
        old_id: format!("{name}:0:0"),
        identities: vec![DisplayIdentity {
            key: port.into(),
            model: Some("LMA1A2B".into()),
            unit: Some(unit.into()),
        }],
        native: Some(NativeDisplay::Monitor(handle)),
        info: DisplayInfoPayload {
            id: port.into(),
            label: "Luma 27".into(),
            built_in: false,
            width: 1920,
            height: 1080,
            x: 0,
            y: 0,
            scale_factor: 1.0,
            is_primary: name == "DISPLAY1",
        },
    }
}

/// Chosen by an earlier version as "DISPLAY2", which Windows calls "DISPLAY1" by the next start.
#[test]
fn a_start_opens_the_chosen_monitor_whatever_the_system_calls_it_now() {
    let rig = Rig::new(RigSetup {
        state: serde_json::json!({ "selectedDisplayId": "DISPLAY2:0:0" }),
        ..RigSetup::default()
    });
    let displays = TestDisplays::new(Vec::new());
    displays.answer_with(Ok(vec![
        monitor("DISPLAY1", "port-1", "a", 1),
        monitor("DISPLAY2", "port-2", "b", 2),
    ]));
    rig.app.manage(displays);
    let connect = |displays| {
        rig.app.state::<TestDisplays>().answer_with(Ok(displays));
        block_on(get_displays(rig.handle())).expect("a list");
    };
    let start = || {
        choose(&rig, LightingModeKind::Off, &["usb"]);
        choose(&rig, LightingModeKind::Ambilight, &["usb"]);
        rig.capture.asked().pop().expect("an open").0
    };
    let chosen = |handle| CaptureTarget::Chosen {
        key: "port-2".into(),
        native: NativeDisplay::Monitor(handle),
    };
    assert_eq!(start(), chosen(2));

    connect(vec![
        monitor("DISPLAY1", "port-2", "b", 7),
        monitor("DISPLAY2", "port-1", "a", 8),
    ]);
    assert_eq!(start(), chosen(7));

    // Another monitor on its port: the main display stands in, and is not opened as the chosen one.
    connect(vec![monitor("DISPLAY1", "port-2", "c", 9)]);
    assert_eq!(
        start(),
        CaptureTarget::StandIn {
            missing: "port-2".into(),
            native: NativeDisplay::Monitor(9),
        }
    );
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

/// A worker over `source` that lives on `time`, with no output to serve.
fn worker_on(source: PushSource, time: Arc<dyn WorkerTime>) -> LightingWorkerRuntime {
    start_ambilight_worker(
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
            time,
            ..WorkerPacing::live(Duration::from_millis(33))
        },
    )
    .expect("worker starts")
}

#[test]
fn a_change_between_the_loops_reading_and_its_wait_ends_that_wait() {
    let _watchdog = Watchdog::arm("a_change_between", Duration::from_secs(60));
    let _guard = worker_test_guard();
    let source = PushSource::holding(picture(200));
    let slot = Arc::clone(&source.slot);
    let (heard, waits) = channel();
    let worker = worker_on(source, Arc::new(RestlessTime { slot, heard }));
    let heard: Vec<bool> = waits.iter().take(50).collect();
    worker.stop();
    assert_eq!(heard, vec![true; 50]);
}

/// The screen brings a frame at every refresh, far sooner than the worker takes one, so it waits
/// for that frame's turn. Something changes during each such wait.
struct UnpacedTime {
    slot: Arc<LatestFrame>,
    heard: Sender<bool>,
}

impl WorkerTime for UnpacedTime {
    fn now(&self) -> Instant {
        Instant::now()
    }

    fn wait_until(&self, _until: Instant, frames: Option<(&LatestFrame, Seen)>) -> bool {
        self.slot.publish(picture(200));
        if frames.is_some_and(|(slot, seen)| slot.wait_beyond(seen, Duration::ZERO)) {
            return true;
        }
        self.slot.poke();
        let _ = self
            .heard
            .send(frames.is_some_and(|(slot, seen)| slot.pokes() != seen.pokes));
        std::thread::yield_now();
        false
    }
}

#[test]
fn a_change_while_a_frame_waits_for_its_turn_ends_that_wait() {
    let _watchdog = Watchdog::arm("a_change_while_a_frame_waits", Duration::from_secs(60));
    let _guard = worker_test_guard();
    let source = PushSource::holding(picture(200));
    let slot = Arc::clone(&source.slot);
    let (heard, waits) = channel();
    let worker = worker_on(source, Arc::new(UnpacedTime { slot, heard }));
    let heard: Vec<bool> = waits.iter().take(50).collect();
    worker.stop();
    assert_eq!(heard, vec![true; 50]);
}

/// A stop comes just as the loop notes the pokes so far.
struct StoppedTime {
    slot: Arc<LatestFrame>,
    cancel: OnceLock<Arc<AtomicBool>>,
    /// Whether a wait that began after the stop has the stop's own poke still to hear.
    heard: Sender<bool>,
}

impl WorkerTime for StoppedTime {
    fn now(&self) -> Instant {
        Instant::now()
    }

    fn listen(&self, slot: &LatestFrame) -> u64 {
        if let Some(cancel) = self.cancel.get() {
            cancel.store(true, Ordering::Relaxed);
            self.slot.poke();
        }
        slot.pokes()
    }

    fn wait_until(&self, _until: Instant, frames: Option<(&LatestFrame, Seen)>) -> bool {
        let stopped = self
            .cancel
            .get()
            .is_some_and(|cancel| cancel.load(Ordering::Relaxed));
        if stopped {
            let _ = self
                .heard
                .send(frames.is_some_and(|(slot, seen)| slot.pokes() != seen.pokes));
        }
        std::thread::yield_now();
        false
    }
}

#[test]
fn a_stop_while_the_loop_notes_the_pokes_is_never_slept_through() {
    let _watchdog = Watchdog::arm("a_stop_while_the_loop_notes", Duration::from_secs(60));
    let _guard = worker_test_guard();
    let source = PushSource::holding(picture(200));
    let slot = Arc::clone(&source.slot);
    let (heard, waits) = channel();
    let time = Arc::new(StoppedTime {
        slot,
        cancel: OnceLock::new(),
        heard,
    });
    let worker = worker_on(source, time.clone());
    time.cancel
        .set(Arc::clone(&worker.cancel))
        .expect("set once");
    worker.handle.join().expect("no panic");
    let deaf = waits.try_iter().filter(|heard| !heard).count();
    assert_eq!(deaf, 0, "it waits with nothing left to end the wait");
}
