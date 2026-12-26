//! A mode over a capture the test scripts, through the production path between the two.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use tauri::async_runtime::block_on;
use tauri::test::MockRuntime;
use tauri::{AppHandle, Manager};

use super::gone_output_tests::{choose, light_a_test, unplug, wait_until};
use super::led_test_pattern::stop_led_test_pattern;
use super::live::{AmbilightLiveSettings, RoomGeometryLive};
use super::outputs::{
    apply_outputs_with, away_with, launch_is_answered, output_connected, ApplyOutputsRequest,
    ApplyOutputsResult, AwayEdge, ConnectedBy, LightingOrigin,
};
use super::runtime::{frame_sources_over, LightingWorkerRuntime};
use super::strip_set::StripSpec;
use super::test_support::{worker_test_guard, PushSource, Rig, RigSetup, StillFrame, Watchdog};
use super::tuning::{retune_lighting, LightingTuning};
use super::worker::{start_ambilight_worker, WorkerPacing, WorkerTime};
use super::{
    AmbilightPayload, LightingModeConfig, LightingModeKind, LightingRuntimeState, TEST_PORT,
};
use crate::away::{note, AwayWatch, Reason};
use crate::commands::ambilight_capture::scripted::{ManualTime, ScriptedCapture};
use crate::commands::ambilight_capture::target::NativeDisplay;
use crate::commands::ambilight_capture::{
    AmbilightCaptureError, AmbilightFrameSource, CaptureTarget, CapturedFrame, LatestFrame, Seen,
    SourceState,
};
use crate::commands::displays::{
    get_displays, keeps_looking, watch, CaptureDisplayState, ConnectedDisplay, DisplayIdentity,
    DisplayInfoPayload, DisplayState, TestDisplays,
};
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::led_output::{
    ColorCorrectionConfig, FirmwareProfile, LedChipType, LedOutputBridge, StripWire,
    LED_FRAME_HEADER_BYTES,
};
use crate::commands::local_outputs::UsbOutputPlan;
use crate::commands::preview::PreviewSessionState;
use crate::commands::runtime_telemetry::{
    read_runtime_health, read_runtime_telemetry, CaptureRecovery, RuntimeHealth,
    RuntimeTelemetryState, SharedRuntimeTelemetry,
};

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
        let before = rig.capture.asked().len();
        choose(&rig, LightingModeKind::Off, &["usb"]);
        choose(&rig, LightingModeKind::Ambilight, &["usb"]);
        let mut opened = rig.capture.asked().split_off(before);
        opened.pop().map(|open| open.0)
    };
    let chosen = |handle| CaptureTarget::Chosen {
        key: "port-2".into(),
        native: NativeDisplay::Monitor(handle),
    };
    assert_eq!(start(), Some(chosen(2)));

    connect(vec![
        monitor("DISPLAY1", "port-2", "b", 7),
        monitor("DISPLAY2", "port-1", "a", 8),
    ]);
    assert_eq!(start(), Some(chosen(7)));

    // Another monitor on its port. The mode is on, and no picture of another display is taken.
    rig.app
        .state::<DisplayState>()
        .wait_for_missing(Duration::ZERO);
    connect(vec![monitor("DISPLAY1", "port-2", "c", 9)]);
    assert_eq!(start(), None);
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
}

/// Chosen by an earlier version and never seen by this one: which display it was is not known, so the
/// main one stands in until it turns up.
#[test]
fn an_earlier_choice_that_was_never_matched_is_stood_in_for_and_taken_back() {
    let stage = Stage::set(
        |rig| rig.push_frames(|| picture(200)),
        serde_json::json!({ "selectedDisplayId": "DISPLAY2:0:0" }),
    );
    let main = || monitor("DISPLAY1", "port-1", "a", 1);
    let displays = TestDisplays::new(Vec::new());
    displays.answer_with(Ok(vec![main()]));
    stage.rig.app.manage(displays);
    stage
        .rig
        .app
        .state::<DisplayState>()
        .wait_for_missing(Duration::ZERO);
    let opened = || stage.screen.asked().pop().expect("an open").0;

    stage.light();
    assert_eq!(
        opened(),
        CaptureTarget::StandIn {
            missing: "DISPLAY2:0:0".into(),
            native: NativeDisplay::Monitor(1),
        }
    );

    let list = stage.rig.app.state::<TestDisplays>();
    list.answer_with(Ok(vec![main(), monitor("DISPLAY2", "port-2", "b", 2)]));
    let back = block_on(get_displays(stage.rig.handle())).expect("a list");
    assert_eq!(back.capture.state, CaptureDisplayState::Chosen);
    wait_until("the light did not go to the chosen display", || {
        stage.opens() == 2
            && opened()
                == CaptureTarget::Chosen {
                    key: "port-2".into(),
                    native: NativeDisplay::Monitor(2),
                }
    });
    stage.undisturbed();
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
    worker_told(Box::new(source), time, Default::default())
}

fn worker_told(
    source: Box<dyn AmbilightFrameSource>,
    time: Arc<dyn WorkerTime>,
    telemetry: SharedRuntimeTelemetry,
) -> LightingWorkerRuntime {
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
        source,
        telemetry,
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

/// Every wait lasts as long as it may, in no time at all, up to an hour.
struct LeapingTime {
    now: Mutex<Instant>,
    ends: Instant,
    over: Sender<()>,
}

impl WorkerTime for LeapingTime {
    fn now(&self) -> Instant {
        *self.now.lock().unwrap()
    }

    fn wait_until(&self, until: Instant, _frames: Option<(&LatestFrame, Seen)>) -> bool {
        let mut now = self.now.lock().unwrap();
        *now = until.max(*now);
        if *now >= self.ends {
            let _ = self.over.send(());
            std::thread::yield_now();
        }
        false
    }
}

/// The display went after one picture, which has faded: a pushed capture's slot holds black, and one
/// that is fetched from has nothing to give.
struct Absent {
    slot: Option<Arc<LatestFrame>>,
    first: Option<Arc<CapturedFrame>>,
    time: Arc<LeapingTime>,
    reads: Arc<Mutex<Vec<Instant>>>,
}

impl AmbilightFrameSource for Absent {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        if let Some(first) = self.first.take() {
            return Ok(first);
        }
        self.reads.lock().unwrap().push(self.time.now());
        match &self.slot {
            Some(slot) => slot.latest(),
            None => Err(AmbilightCaptureError::InvalidFrame(GONE)),
        }
    }

    fn frame_signal(&self) -> Option<Arc<LatestFrame>> {
        self.slot.clone()
    }

    fn state(&self) -> SourceState {
        SourceState::WaitsForDisplay { dark: true }
    }
}

/// It can be the whole night: nothing is told or logged for it, and a source that is fetched from is not
/// asked thirty times a second.
#[test]
fn a_wait_for_a_display_is_quiet() {
    let _watchdog = Watchdog::arm("a_wait_for_a_display_is_quiet", Duration::from_secs(120));
    let _guard = worker_test_guard();
    for pushed in [true, false] {
        let slot = pushed.then(|| {
            let slot = LatestFrame::new();
            slot.publish(picture(200));
            slot.fail(AmbilightCaptureError::InvalidFrame(GONE));
            assert!(slot.hold(picture(0)));
            slot
        });
        let began = Instant::now();
        let (over, waits) = channel();
        let time = Arc::new(LeapingTime {
            now: Mutex::new(began),
            ends: began + Duration::from_secs(3600),
            over,
        });
        let reads: Arc<Mutex<Vec<Instant>>> = Arc::default();
        let source = Absent {
            slot,
            first: Some(Arc::new(picture(200))),
            time: Arc::clone(&time),
            reads: Arc::clone(&reads),
        };
        let telemetry = SharedRuntimeTelemetry::default();
        let worker = worker_told(Box::new(source), time, telemetry.clone());
        waits.recv().expect("an hour passes");
        worker.stop();

        let told = read_runtime_telemetry(&telemetry).unwrap();
        assert_eq!(told.last_capture_error_code, None, "pushed: {pushed}");
        let reads = reads.lock().unwrap();
        assert!(reads.len() > 1000, "it is not asked any more");
        let shortest = reads.windows(2).map(|two| two[1] - two[0]).min();
        assert!(
            shortest >= Some(Duration::from_millis(500)),
            "pushed: {pushed}, {shortest:?}"
        );
    }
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

// ---------------------------------------------------------------------------
// A capture that stops, and comes back, under a worker that goes on
// ---------------------------------------------------------------------------

const LOST: &str = "AMBILIGHT_CAPTURE_DEVICE_LOST";
const REFUSED: &str = "AMBILIGHT_CAPTURE_ACCESS_REFUSED";

/// Ambilight on the strip and Hue, over a screen whose recovery runs on a clock of the test's own.
struct Stage {
    rig: Rig,
    screen: Arc<ScriptedCapture>,
    time: Arc<ManualTime>,
}

impl Stage {
    fn set(screen: fn(&Rig) -> Arc<ScriptedCapture>, state: serde_json::Value) -> Self {
        let rig = Rig::new(RigSetup {
            state,
            ..RigSetup::default()
        });
        let screen = screen(&rig);
        let time = screen.on_manual_time();
        Self { rig, screen, time }
    }

    fn pushing() -> Self {
        Self::set(
            |rig| rig.push_frames(|| picture(200)),
            serde_json::json!({}),
        )
    }

    fn light(&self) {
        choose(&self.rig, LightingModeKind::Ambilight, &["usb", "hue"]);
        self.lit("the picture did not reach the strip");
        self.rig.log.clear();
    }

    fn lit(&self, what: &str) {
        wait_until(what, || {
            first_byte_on_the_strip(&self.rig).is_some_and(|level| level > 100)
        });
    }

    fn dark(&self, what: &str) {
        wait_until(what, || {
            first_byte_on_the_strip(&self.rig).is_some_and(|level| level < 20)
        });
    }

    fn opens(&self) -> usize {
        self.screen.asked().len()
    }

    /// Moves the clock under a capture that stays gone, and lets the recovery act on it.
    fn later(&self, by: Duration) {
        self.time.advance(by);
        let looked = self.time.looks();
        wait_until("nobody looks at the clock", || {
            self.time.looks() > looked + 3
        });
    }

    fn connect(&self, displays: Vec<ConnectedDisplay>) -> CaptureDisplayState {
        let list = self.rig.app.state::<TestDisplays>();
        list.answer_with(Ok(displays));
        let seen = block_on(get_displays(self.rig.handle())).expect("a list");
        seen.capture.state
    }

    fn source_state(&self) -> SourceState {
        let state = self.rig.state();
        let owner = state.lock_owner_recovered();
        let source = Arc::clone(&owner.worker.as_ref().expect("a worker runs").frame_source);
        drop(owner);
        let state = source.lock().unwrap().state();
        state
    }

    fn dies(&self, reason: &'static str) {
        let slot = slot(&self.rig);
        self.screen
            .newest_session()
            .fail(AmbilightCaptureError::InvalidFrame(reason));
        wait_until("the worker did not hear of it", || {
            slot.failed() && self.source_state() != SourceState::Live && self.screen.running() == 0
        });
    }

    fn health(&self) -> RuntimeHealth {
        let handle = self.rig.handle();
        let telemetry = handle.state::<RuntimeTelemetryState>().shared_snapshot();
        read_runtime_health(&telemetry).expect("the health is there")
    }

    /// Nothing around the capture was touched: no mode was applied and Hue never stopped.
    fn undisturbed(&self) {
        assert!(
            self.rig.log.events().is_empty(),
            "{:?}",
            self.rig.log.events()
        );
        assert_eq!(self.rig.running().kind, LightingModeKind::Ambilight);
        assert!(self.rig.hue.streaming());
    }
}

#[test]
fn a_loss_of_five_seconds_sends_no_black_and_closes_nothing() {
    let stage = Stage::pushing();
    stage.light();
    stage.screen.refuse(Some(LOST));
    stage.dies(LOST);
    stage.later(Duration::from_secs(5));
    stage.screen.refuse(None);
    stage.time.advance(Duration::from_secs(4));
    wait_until("the capture did not come back", || {
        !slot(&stage.rig).failed()
    });

    let levels: Vec<u8> = stage
        .rig
        .log
        .packets()
        .iter()
        .filter_map(|(_, packet)| packet.get(LED_FRAME_HEADER_BYTES).copied())
        .collect();
    assert!(levels.iter().all(|level| *level > 100), "{levels:?}");
    stage.undisturbed();
}

#[test]
fn a_loss_of_thirteen_seconds_ends_dark_while_the_failure_stays_told() {
    let stage = Stage::pushing();
    stage.light();
    stage.screen.refuse(Some(LOST));
    stage.dies(LOST);
    stage.later(Duration::from_secs(13));
    stage.dark("the lights did not go dark");
    wait_until("the loss was not told", || {
        stage.health().capture_recovery == Some(CaptureRecovery::Retrying)
    });
    assert_eq!(stage.health().capture_failure_code.as_deref(), Some(LOST));
    assert!(!stage.health().picture_black);

    stage.screen.refuse(None);
    stage.time.advance(Duration::from_secs(60));
    stage.lit("the light did not come back");
    wait_until("the loss is told for ever", || {
        stage.health().capture_failure_code.is_none()
    });
    assert_eq!(stage.health().capture_recovery, None);
    stage.undisturbed();
}

/// `DISPLAY2` is chosen, and goes and comes while the lights run. The main display is `DISPLAY1`.
fn unplugged_while_it_runs(screen: fn(&Rig) -> Arc<ScriptedCapture>) {
    let stage = Stage::set(
        screen,
        serde_json::json!({ "selectedDisplayId": "DISPLAY2:0:0" }),
    );
    let main = || monitor("DISPLAY1", "port-1", "a", 1);
    let tv = || monitor("DISPLAY2", "port-2", "b", 2);
    let displays = TestDisplays::new(Vec::new());
    displays.answer_with(Ok(vec![main(), tv()]));
    stage.rig.app.manage(displays);
    let connect = |displays| {
        let list = stage.rig.app.state::<TestDisplays>();
        list.answer_with(Ok(displays));
        block_on(get_displays(stage.rig.handle())).expect("a list")
    };
    let opened = || stage.screen.asked().pop().expect("an open").0;
    let on_tv = CaptureTarget::Chosen {
        key: "port-2".into(),
        native: NativeDisplay::Monitor(2),
    };
    stage.light();
    assert_eq!(opened(), on_tv);

    // Gone: nothing is opened for as long as it is waited for.
    let waits = connect(vec![main()]);
    assert_eq!(waits.capture.state, CaptureDisplayState::Waiting);
    // Its time has been read by then, so the clock may move.
    wait_until("the capture was kept", || {
        stage.source_state() != SourceState::Live
    });
    stage.later(Duration::from_secs(5));
    assert_eq!(stage.opens(), 1);
    assert_eq!(stage.health().capture_failure_code, None, "nothing to tell");

    // Missing: said, and no other display is opened. The picture stands for ten seconds in all, and
    // fades over two.
    stage
        .rig
        .app
        .state::<DisplayState>()
        .wait_for_missing(Duration::ZERO);
    let missing = connect(vec![main()]);
    assert_eq!(missing.capture.state, CaptureDisplayState::Missing);
    stage.later(Duration::from_secs(4));
    stage.lit("the picture went before its time");
    stage.later(Duration::from_secs(3));
    stage.dark("the lights did not go dark");
    stage.later(Duration::from_secs(6 * 3600));
    assert_eq!(stage.opens(), 1);
    assert_eq!(stage.health().capture_failure_code, None, "nothing to tell");
    assert_eq!(stage.rig.running().kind, LightingModeKind::Ambilight);
    assert!(stage.rig.hue.streaming());

    // Back: one open, and nothing else.
    let back = connect(vec![main(), tv()]);
    assert_eq!(back.capture.state, CaptureDisplayState::Chosen);
    wait_until("the light did not go back", || {
        stage.opens() == 2 && opened() == on_tv
    });
    stage.rig.log.clear();
    stage.lit("no light from the chosen display");
    stage.undisturbed();
}

#[test]
fn a_display_unplugged_while_it_runs_is_waited_for_in_the_dark_and_taken_back() {
    unplugged_while_it_runs(|rig| rig.push_frames(|| picture(200)));
}

#[test]
fn the_same_where_the_capture_is_fetched_from() {
    unplugged_while_it_runs(|rig| {
        let screen = ScriptedCapture::pulling(|| Box::new(StillFrame::new(picture(200))));
        rig.state().lock_owner_recovered().frame_source_factory =
            frame_sources_over(screen.clone());
        screen
    });
}

/// The only monitor went and came back as it was, or a driver was installed: the list is the one from
/// before, and the system said all the same that something changed.
#[test]
fn a_change_that_ends_in_the_same_list_is_worth_another_try() {
    let stage = Stage::pushing();
    let displays = TestDisplays::new(Vec::new());
    displays.answer_with(Ok(vec![monitor("DISPLAY1", "port-1", "a", 1)]));
    stage.rig.app.manage(displays);
    stage.light();
    let handle = stage.rig.handle();
    watch::start(&handle);
    stage.screen.refuse(Some(REFUSED));
    stage.dies(REFUSED);
    stage.later(Duration::from_secs(5));
    wait_until("no second try", || stage.opens() == 2);
    stage.later(Duration::from_secs(3600));
    stage.dark("the lights did not go dark");
    assert_eq!(stage.opens(), 2, "nothing was tried for no reason");

    stage.screen.refuse(None);
    watch::changed(&handle);
    stage.lit("the report was not heard");
    assert_eq!(stage.opens(), 3);
    stage.undisturbed();
}

#[test]
fn an_effect_goes_on_when_the_main_display_changes() {
    let rig = Rig::new(RigSetup::default());
    let displays = TestDisplays::new(Vec::new());
    displays.answer_with(Ok(vec![monitor("DISPLAY1", "port-1", "a", 1)]));
    rig.app.manage(displays);
    choose(&rig, LightingModeKind::Effect, &["usb"]);
    rig.log.clear();
    let list = rig.app.state::<TestDisplays>();
    list.answer_with(Ok(vec![monitor("DISPLAY1", "port-9", "z", 9)]));
    block_on(get_displays(rig.handle())).expect("a list");
    assert!(rig.capture.asked().is_empty());
    assert!(rig.log.events().is_empty(), "{:?}", rig.log.events());
    assert!(rig.worker_running());
}

/// The start of a retry hangs, the display changes, and then the user turns the lights off.
#[test]
fn off_does_not_wait_for_a_capture_that_hangs() {
    let _watchdog = Watchdog::arm("off_does_not_wait", Duration::from_secs(60));
    let stage = Stage::pushing();
    stage.light();
    let opens = stage.screen.hold_opens();
    stage.dies(LOST);
    stage.time.advance(Duration::from_secs(1));
    opens
        .entered
        .recv_timeout(Duration::from_secs(20))
        .expect("an open is under way");
    stage
        .rig
        .state()
        .capture_target
        .set(CaptureTarget::FollowMain(NativeDisplay::Monitor(5)));
    stage.rig.state().capture_watch.changed();

    choose(&stage.rig, LightingModeKind::Off, &["usb", "hue"]);

    assert_eq!(stage.rig.running().kind, LightingModeKind::Off);
    assert!(!stage.rig.worker_running());
    opens.go_on.send(()).expect("it still hangs");
    wait_until("what it opened stays open", || stage.screen.running() == 0);
}

/// The first open of a start hangs, as one can right after a wake, and then the user turns the lights
/// off.
fn off_after_a_start_that_hangs(start: impl FnOnce(&AppHandle<MockRuntime>) + Send + 'static) {
    let _watchdog = Watchdog::arm("off_after_a_start_that_hangs", Duration::from_secs(120));
    let stage = Stage::pushing();
    stage.light();
    block_on(away_with(&stage.rig.handle(), AwayEdge::Leave)).expect("leaves");
    let opens = stage.screen.hold_opens();
    let handle = stage.rig.handle();
    let (done, started) = channel();
    let starting = std::thread::spawn(move || {
        start(&handle);
        let _ = done.send(());
    });
    opens
        .entered
        .recv_timeout(Duration::from_secs(20))
        .expect("an open is under way");
    stage.time.advance(Duration::from_secs(1));
    let answered = started.recv_timeout(Duration::from_secs(20)).is_ok();
    if !answered {
        let _ = opens.go_on.send(());
    }
    assert!(answered, "the start waits for the open");
    starting.join().expect("no panic");
    assert_eq!(stage.rig.running().kind, LightingModeKind::Ambilight);
    stage.dark("the lights did not wait in the dark");
    stage.time.advance(Duration::from_secs(1));
    wait_until("nobody was told", || {
        stage.health().capture_recovery == Some(CaptureRecovery::Retrying)
    });

    choose(&stage.rig, LightingModeKind::Off, &["usb", "hue"]);

    assert_eq!(stage.rig.running().kind, LightingModeKind::Off);
    assert!(!stage.rig.worker_running());
    assert_eq!(stage.opens(), 2, "one open at a time");
    opens.go_on.send(()).expect("it still hangs");
    wait_until("what it opened stays open", || stage.screen.running() == 0);
}

#[test]
fn off_does_not_wait_for_a_return_that_hangs() {
    off_after_a_start_that_hangs(|handle| {
        block_on(away_with(handle, AwayEdge::Return)).expect("returns");
    });
}

#[test]
fn off_does_not_wait_for_a_press_that_hangs() {
    off_after_a_start_that_hangs(|handle| {
        let request = ApplyOutputsRequest {
            mode: Some(LightingModeConfig {
                kind: LightingModeKind::Ambilight,
                ..LightingModeConfig::default()
            }),
            targets: None,
            lights: None,
            origin: LightingOrigin::User,
            scene: None,
        };
        block_on(apply_outputs_with(handle, request)).expect("the press resolves");
    });
}

/// The user wakes the computer; the screen cannot be captured yet.
#[test]
fn a_return_lights_once_its_capture_can_start() {
    let stage = Stage::pushing();
    stage.light();
    block_on(away_with(&stage.rig.handle(), AwayEdge::Leave)).expect("leaves");
    stage.screen.refuse(Some(LOST));
    stage.rig.log.clear();

    block_on(away_with(&stage.rig.handle(), AwayEdge::Return)).expect("returns");
    assert_eq!(stage.rig.running().kind, LightingModeKind::Ambilight);
    stage.later(Duration::from_millis(500));
    wait_until("no second try", || stage.opens() == 3);
    stage.screen.refuse(None);
    stage.time.advance(Duration::from_secs(60));

    stage.lit("the third try did not light");
    let events = stage.rig.log.events();
    assert!(
        !events.iter().any(|event| event.starts_with("hue:stop")),
        "{events:?}"
    );
}

/// The start gives a capture a second for its first frame; this one needs longer.
#[test]
fn a_return_whose_first_frame_comes_late_lights() {
    let stage = Stage::pushing();
    stage.light();
    block_on(away_with(&stage.rig.handle(), AwayEdge::Leave)).expect("leaves");
    stage.screen.stay_silent(true);

    block_on(away_with(&stage.rig.handle(), AwayEdge::Return)).expect("returns");
    assert_eq!(stage.rig.running().kind, LightingModeKind::Ambilight);
    stage.dark("the lights did not wait in the dark");
    stage.screen.newest_session().publish(picture(200));
    stage.lit("the late frame did not light");
}

fn launch(rig: &Rig) -> ApplyOutputsResult {
    let request = ApplyOutputsRequest {
        mode: None,
        targets: None,
        lights: None,
        origin: LightingOrigin::Boot,
        scene: None,
    };
    block_on(apply_outputs_with(&rig.handle(), request)).expect("the restore resolves")
}

fn saved_ambilight() -> serde_json::Value {
    serde_json::json!({
        "lightingMode": { "kind": "ambilight" },
        "lastOutputTargets": ["usb", "hue"]
    })
}

fn ends_without_a_picture(rig: &Rig, reason: &str) {
    wait_until("the launch was not ended", || {
        rig.running().kind == LightingModeKind::Off && !rig.hue.streaming()
    });
    wait_until("nobody was told why", || {
        let outcome = rig.state().snapshot.read().last_outcome;
        outcome.is_some_and(|outcome| {
            outcome.origin == LightingOrigin::Boot
                && outcome.status.code == "OUTPUTS_START_FAILED"
                && outcome.status.details.as_deref() == Some(reason)
        })
    });
}

/// Locked and unlocked before its time was over: the return is a turn of its own.
#[test]
fn a_launch_without_a_picture_ends_after_a_lock_and_an_unlock_too() {
    let stage = Stage::set(|rig| rig.push_frames(|| picture(200)), saved_ambilight());
    stage.screen.refuse(Some(LOST));
    assert_eq!(launch(&stage.rig).status.code, "OUTPUTS_APPLIED");
    block_on(away_with(&stage.rig.handle(), AwayEdge::Leave)).expect("leaves");
    assert_eq!(stage.rig.running().kind, LightingModeKind::Off);
    let outputs = &stage.rig.state().outputs;
    outputs.set_launch_picture_wait(Duration::from_millis(100));

    let back = block_on(away_with(&stage.rig.handle(), AwayEdge::Return)).expect("returns");
    assert_eq!(back.expect("a turn").status.code, "OUTPUTS_APPLIED");
    ends_without_a_picture(&stage.rig, LOST);
}

#[test]
fn a_launch_that_never_sees_the_screen_ends_and_lets_the_hue_area_go() {
    let stage = Stage::set(|rig| rig.push_frames(|| picture(200)), saved_ambilight());
    stage.screen.stay_silent(true);
    stage
        .rig
        .state()
        .outputs
        .set_launch_picture_wait(Duration::from_millis(100));

    assert_eq!(launch(&stage.rig).status.code, "OUTPUTS_APPLIED");
    ends_without_a_picture(&stage.rig, "AMBILIGHT_CAPTURE_FRAME_UNAVAILABLE");
    let saved = stage.rig.saved("lightingMode").expect("still saved");
    assert_eq!(saved["kind"], serde_json::json!("ambilight"));
}

/// The LED test needs no screen, and the mode it gives back can still end by the same rule.
#[test]
fn a_launch_without_a_picture_ends_no_test_that_runs_over_it() {
    let stage = Stage::set(
        |rig| rig.push_frames(|| picture(200)),
        serde_json::json!({ "lightingMode": { "kind": "ambilight" }, "lastOutputTargets": ["usb"] }),
    );
    stage.screen.refuse(Some(LOST));
    let rig = &stage.rig;
    let handle = rig.handle();
    let launched = launch(rig);
    assert_eq!(launched.status.code, "OUTPUTS_APPLIED");
    let aimed = rig.state().capture_target.revision();
    let time_is_up = || block_on(launch_is_answered(&handle, launched.request_id, aimed));
    let tests = || {
        let state = rig.state();
        let owner = state.lock_owner_recovered();
        owner.preview.active_test_pattern.is_some()
    };

    light_a_test(rig);
    assert!(!time_is_up(), "it waits again");
    assert!(tests(), "the test was ended");
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);

    block_on(stop_led_test_pattern(rig.handle())).expect("the test ends");
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
    assert!(!tests() && time_is_up());
    ends_without_a_picture(rig, LOST);
}

/// Ambilight on the strip and Hue, saved with the monitor on "port-2" chosen, over `connected`.
fn launch_for_the_second_monitor(connected: Vec<ConnectedDisplay>) -> Stage {
    let mut state = saved_ambilight();
    state["selectedDisplayId"] = "DISPLAY2:0:0".into();
    state["captureDisplay"] = serde_json::json!({
        "key": "port-2", "model": "LMA1A2B", "unit": "b", "legacyId": "DISPLAY2:0:0"
    });
    let stage = Stage::set(|rig| rig.push_frames(|| picture(200)), state);
    let displays = TestDisplays::new(Vec::new());
    displays.answer_with(Ok(connected));
    stage.rig.app.manage(displays);
    stage
}

/// Waits until the open that was refused has landed whole: its next try is counted from there, so the
/// clock may move.
fn refused(stage: &Stage, reason: &str) {
    let watch = &stage.rig.state().capture_watch;
    wait_until("the refusal was not heard", || {
        watch.launch_without_a_picture().as_deref() == Some(reason)
    });
    // Takes the lock the refusal lands under.
    let _ = watch.stopped();
}

/// The computer starts with the TV off. Nothing is wrong with its other monitor, so this is no launch
/// that can never work: it is dark until the TV is on, however long that takes.
#[test]
fn a_launch_waits_for_a_chosen_display_that_is_missing_beside_another() {
    let main = || monitor("DISPLAY1", "port-1", "a", 1);
    let stage = launch_for_the_second_monitor(vec![main()]);
    let rig = &stage.rig;
    let handle = rig.handle();
    let connect = |displays| {
        rig.app.state::<TestDisplays>().answer_with(Ok(displays));
        block_on(get_displays(rig.handle())).expect("a list")
    };
    let launched = launch(rig);
    assert_eq!(launched.status.code, "OUTPUTS_APPLIED");
    let aimed = || rig.state().capture_target.revision();
    let ends = |since| block_on(launch_is_answered(&handle, launched.request_id, since));

    // While it is only waited for, and once the windows say that it is missing.
    let first = aimed();
    assert!(!ends(first));
    rig.app
        .state::<DisplayState>()
        .wait_for_missing(Duration::ZERO);
    let missing = connect(vec![main()]);
    assert_eq!(missing.capture.state, CaptureDisplayState::Missing);
    for _ in 0..3 {
        assert!(!ends(aimed()), "it gives up");
    }
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
    assert!(rig.hue.streaming());
    assert_eq!(stage.opens(), 0, "no other display is captured");
    stage.dark("it is not dark");

    // On at the last moment, and not to be captured yet: it has a whole minute from then on.
    stage.screen.refuse(Some(LOST));
    connect(vec![main(), monitor("DISPLAY2", "port-2", "b", 2)]);
    wait_until("the chosen display was not opened", || stage.opens() == 1);
    refused(&stage, LOST);
    assert!(!ends(first), "its time began before it was there");
    stage.screen.refuse(None);
    stage.time.advance(Duration::from_millis(500));
    stage.lit("the chosen display did not light the strip");
    assert!(ends(aimed()));
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
}

/// It is there again, and cannot be captured: then the launch ends as any other.
#[test]
fn a_launch_whose_chosen_display_came_and_cannot_be_captured_ends() {
    let main = || monitor("DISPLAY1", "port-1", "a", 1);
    let stage = launch_for_the_second_monitor(vec![main()]);
    stage.screen.refuse(Some(LOST));
    let launched = launch(&stage.rig);
    let list = stage.rig.app.state::<TestDisplays>();
    list.answer_with(Ok(vec![main(), monitor("DISPLAY2", "port-2", "b", 2)]));
    block_on(get_displays(stage.rig.handle())).expect("a list");
    wait_until("the chosen display was not opened", || stage.opens() == 1);
    refused(&stage, LOST);

    let aimed = stage.rig.state().capture_target.revision();
    let handle = stage.rig.handle();
    let ended = launch_is_answered(&handle, launched.request_id, aimed);
    assert!(block_on(ended));
    ends_without_a_picture(&stage.rig, LOST);
}

#[test]
fn a_launch_with_no_display_at_all_still_ends() {
    let stage = launch_for_the_second_monitor(Vec::new());
    let outputs = &stage.rig.state().outputs;
    outputs.set_launch_picture_wait(Duration::from_millis(100));
    assert_eq!(launch(&stage.rig).status.code, "OUTPUTS_APPLIED");
    ends_without_a_picture(&stage.rig, GONE);
}

/// Locked and unlocked while it waits: the return waits anew, and the wait before it is over.
#[test]
fn a_launch_that_waits_for_its_display_is_asked_about_by_one_turn_alone() {
    let stage = launch_for_the_second_monitor(vec![monitor("DISPLAY1", "port-1", "a", 1)]);
    let handle = stage.rig.handle();
    let launched = launch(&stage.rig);
    block_on(away_with(&handle, AwayEdge::Leave)).expect("leaves");
    let back = block_on(away_with(&handle, AwayEdge::Return)).expect("returns");
    let back = back.expect("a turn");
    let aimed = stage.rig.state().capture_target.revision();
    let ends = |ticket| block_on(launch_is_answered(&handle, ticket, aimed));
    assert!(ends(launched.request_id));
    assert!(!ends(back.request_id));
    assert_eq!(stage.rig.running().kind, LightingModeKind::Ambilight);
}

/// Each turn that carries the launch on begins its time anew, a night's worth of them too.
#[test]
fn a_launch_that_is_carried_on_is_asked_about_by_one_task() {
    let stage = launch_for_the_second_monitor(vec![monitor("DISPLAY1", "port-1", "a", 1)]);
    let rig = &stage.rig;
    launch(rig);
    let first = rig.state().outputs.launch_ticket();
    for targets in [&["hue"][..], &["usb"], &["usb", "hue"]] {
        let request = ApplyOutputsRequest {
            mode: None,
            targets: Some(targets.iter().map(|name| name.to_string()).collect()),
            lights: None,
            origin: LightingOrigin::User,
            scene: None,
        };
        let turn = block_on(apply_outputs_with(&rig.handle(), request)).expect("a turn");
        assert_eq!(turn.status.code, "OUTPUTS_APPLIED");
        assert_eq!(rig.state().outputs.launch_waits(), 1);
    }
    assert!(
        rig.state().outputs.launch_ticket() > first,
        "it asks for a turn that is over"
    );
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
}

/// Ambilight on both lights, dark for the monitor on "port-2", which was there when it began.
fn waiting_in_the_dark(state: serde_json::Value) -> Stage {
    let mut saved = serde_json::json!({ "selectedDisplayId": "DISPLAY2:0:0" });
    let set = saved.as_object_mut().unwrap();
    set.extend(state.as_object().unwrap().clone());
    let stage = Stage::set(|rig| rig.push_frames(|| picture(200)), saved);
    let displays = TestDisplays::new(Vec::new());
    displays.answer_with(Ok(both_monitors()));
    stage.rig.app.manage(displays);
    stage
        .rig
        .app
        .state::<DisplayState>()
        .wait_for_missing(Duration::ZERO);
    stage.light();
    let missing = stage.connect(vec![both_monitors().remove(0)]);
    assert_eq!(missing, CaptureDisplayState::Missing);
    wait_until("the capture was kept", || {
        stage.source_state() != SourceState::Live
    });
    stage.later(Duration::from_secs(12));
    stage.dark("the lights did not go dark");
    stage.rig.log.clear();
    stage
}

fn both_monitors() -> Vec<ConnectedDisplay> {
    vec![
        monitor("DISPLAY1", "port-1", "a", 1),
        monitor("DISPLAY2", "port-2", "b", 2),
    ]
}

/// The lamps are the user's again, as they were before the mode: a dark stream is still a stream.
#[test]
fn off_during_the_wait_gives_the_lamps_back() {
    let stage = waiting_in_the_dark(serde_json::json!({ "hueOffBehavior": "restore" }));
    choose(&stage.rig, LightingModeKind::Off, &["usb", "hue"]);
    assert!(!stage.rig.hue.streaming() && !stage.rig.worker_running());
    assert_eq!(stage.rig.hue.stop_lights(), [HueLightsAfterStop::Restore]);
    stage.connect(both_monitors());
    assert_eq!(stage.opens(), 1, "nothing is captured for an Off");
}

#[test]
fn a_mode_that_needs_no_screen_takes_over_during_the_wait() {
    let stage = waiting_in_the_dark(serde_json::json!({}));
    choose(&stage.rig, LightingModeKind::Solid, &["usb", "hue"]);
    assert!(stage.rig.hue.streaming());
    assert!(stage.rig.hue.stop_lights().is_empty());
    stage.lit("the colour did not light the strip");

    choose(&stage.rig, LightingModeKind::Effect, &["usb"]);
    assert_eq!(stage.rig.hue.stop_lights(), [HueLightsAfterStop::Restore]);
    stage.connect(both_monitors());
    assert_eq!(stage.opens(), 1, "no screen is captured for an effect");
}

#[test]
fn a_strip_that_joins_during_the_wait_is_dark_and_lights_with_the_display() {
    let stage = waiting_in_the_dark(serde_json::json!({}));
    let rig = &stage.rig;
    let targets = |names: &[&str]| {
        let names = names.iter().map(|name| name.to_string()).collect();
        wait_until("the outputs did not follow", || {
            rig.running().targets.as_ref() == Some(&names)
        });
    };
    unplug(rig);
    targets(&["hue"]);
    rig.set_serial_connected(true);
    output_connected(
        &rig.handle(),
        &UsbOutputPlan::Serial(TEST_PORT.to_string()),
        ConnectedBy::Itself,
    );
    targets(&["usb", "hue"]);
    stage.dark("the strip did not join in the dark");
    assert_eq!(stage.opens(), 1, "no other display is captured");
    assert!(rig.hue.streaming() && rig.hue.stop_lights().is_empty());

    stage.connect(both_monitors());
    stage.lit("the strip did not light");
}

#[test]
fn a_hue_stream_that_reconnects_during_the_wait_lights_with_the_display() {
    let stage = waiting_in_the_dark(serde_json::json!({}));
    let hue = &stage.rig.hue;
    let brightest = || {
        let sent = hue.newest_target()?;
        sent.rgb8()
            .into_iter()
            .map(|(r, g, b)| r.max(g).max(b))
            .max()
    };
    hue.stream_drops();
    hue.stream_up();
    wait_until("the new stream is handed nothing", || {
        brightest() == Some(0)
    });
    assert!(hue.stop_lights().is_empty());

    stage.connect(both_monitors());
    wait_until("the lamps did not light", || {
        brightest().is_some_and(|level| level > 100)
    });
    assert_eq!(stage.opens(), 2);
}

/// The TV is on again, and neither the system nor a window said so.
#[test]
fn a_press_during_the_wait_finds_a_display_nobody_reported() {
    for off_first in [true, false] {
        let stage = waiting_in_the_dark(serde_json::json!({}));
        let list = stage.rig.app.state::<TestDisplays>();
        list.answer_with(Ok(both_monitors()));
        if off_first {
            choose(&stage.rig, LightingModeKind::Off, &["usb", "hue"]);
        }
        choose(&stage.rig, LightingModeKind::Ambilight, &["usb", "hue"]);
        stage.lit("the press did not light the strip");
        assert_eq!(stage.opens(), 2);
    }
}

/// The looks go on for a mode that is dark, and for nobody else.
#[test]
fn the_displays_are_looked_at_again_only_for_a_mode_that_waits() {
    let stage = waiting_in_the_dark(serde_json::json!({}));
    let rig = &stage.rig;
    rig.app.manage(AwayWatch::default());
    let looks = || keeps_looking(&rig.handle());
    assert!(looks());
    choose(rig, LightingModeKind::Solid, &["usb", "hue"]);
    assert!(!looks(), "a colour needs no display");
    choose(rig, LightingModeKind::Ambilight, &["usb", "hue"]);
    assert!(looks(), "a mode that starts in the dark waits too");

    note(&rig.handle(), Reason::Locked, true);
    assert!(!looks(), "nobody is there");
    wait_until("the lights stay on", || {
        rig.running().kind == LightingModeKind::Off
    });
    note(&rig.handle(), Reason::Locked, false);
    wait_until("the mode did not come back", || {
        rig.running().kind == LightingModeKind::Ambilight
    });
    assert!(looks());

    stage.connect(both_monitors());
    assert!(!looks(), "it is there");
}

#[test]
fn a_launch_that_shows_a_picture_in_time_stays() {
    let stage = Stage::set(|rig| rig.push_frames(|| picture(200)), saved_ambilight());
    stage.screen.refuse(Some(LOST));
    let handle = stage.rig.handle();
    assert_eq!(launch(&stage.rig).status.code, "OUTPUTS_APPLIED");
    stage.screen.refuse(None);
    stage.time.advance(Duration::from_millis(500));
    stage.lit("no picture");
    assert_eq!(
        handle
            .state::<LightingRuntimeState>()
            .capture_watch
            .launch_without_a_picture(),
        None
    );
}

/// The monitor sleeps before the user leaves, and wakes after they are back.
#[test]
fn a_monitor_that_wakes_after_its_user_is_never_said_to_be_missing() {
    let stage = Stage::set(
        |rig| rig.push_frames(|| picture(200)),
        serde_json::json!({ "selectedDisplayId": "DISPLAY2:0:0" }),
    );
    let rig = &stage.rig;
    let main = || monitor("DISPLAY1", "port-1", "a", 1);
    let displays = TestDisplays::new(Vec::new());
    displays.answer_with(Ok(vec![main(), monitor("DISPLAY2", "port-2", "b", 2)]));
    rig.app.manage(displays);
    rig.app.manage(AwayWatch::default());
    stage.light();
    let look = |displays| {
        let list = rig.app.state::<TestDisplays>();
        list.answer_with(Ok(displays));
        block_on(get_displays(rig.handle()))
            .expect("a list")
            .capture
    };
    let waits = rig.app.state::<DisplayState>();

    note(&rig.handle(), Reason::Locked, true);
    // Its whole time passes while nobody is there.
    waits.wait_for_missing(Duration::ZERO);
    assert_eq!(look(vec![main()]).state, CaptureDisplayState::Waiting);
    waits.wait_for_missing(Duration::from_secs(3600));

    note(&rig.handle(), Reason::Locked, false);
    wait_until("the lights did not come back on", || {
        rig.running().kind == LightingModeKind::Ambilight
    });
    assert_eq!(look(vec![main()]).state, CaptureDisplayState::Waiting);
    assert_eq!(stage.health().capture_failure_code, None);

    let back = look(vec![main(), monitor("DISPLAY2", "port-2", "b", 3)]);
    assert_eq!(back.state, CaptureDisplayState::Chosen);
    rig.log.clear();
    stage.lit("the monitor did not light the strip");
}
