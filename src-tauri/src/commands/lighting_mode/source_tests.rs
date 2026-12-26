//! A mode over a capture the test scripts, through the production path between the two.

use std::sync::Arc;
use std::time::Duration;

use tauri::async_runtime::block_on;
use tauri::Manager;

use super::gone_output_tests::{choose, wait_until};
use super::outputs::{away_with, AwayEdge};
use super::test_support::{Rig, RigSetup};
use super::LightingModeKind;
use crate::commands::ambilight_capture::scripted::{ManualTime, ScriptedCapture};
use crate::commands::ambilight_capture::target::NativeDisplay;
use crate::commands::ambilight_capture::{CaptureTarget, CapturedFrame, SourceState};
use crate::commands::displays::{
    get_displays, CaptureDisplayState, ConnectedDisplay, DisplayIdentity, DisplayInfoPayload,
    DisplayState, TestDisplays,
};
use crate::commands::led_output::LED_FRAME_HEADER_BYTES;
use crate::commands::runtime_telemetry::{
    read_runtime_health, RuntimeHealth, RuntimeTelemetryState,
};

fn picture(level: u8) -> CapturedFrame {
    CapturedFrame::new(2, 2, vec![[level; 3]; 4])
}

fn first_byte_on_the_strip(rig: &Rig) -> Option<u8> {
    let (_, packet) = rig.log.packets().pop()?;
    packet.get(LED_FRAME_HEADER_BYTES).copied()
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

// ---------------------------------------------------------------------------
// A capture that stops, and comes back, under a worker that goes on
// ---------------------------------------------------------------------------

const LOST: &str = "AMBILIGHT_CAPTURE_DEVICE_LOST";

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

    fn source_state(&self) -> SourceState {
        let state = self.rig.state();
        let owner = state.lock_owner_recovered();
        let source = Arc::clone(&owner.worker.as_ref().expect("a worker runs").frame_source);
        drop(owner);
        let state = source.lock().unwrap().state();
        state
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
