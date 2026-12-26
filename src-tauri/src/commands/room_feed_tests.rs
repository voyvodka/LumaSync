//! What the room is told of a run, over the real transaction, and every way its feed ends.

use std::sync::atomic::AtomicUsize;
use std::time::Instant;

use serde_json::{json, Value};
use tauri::async_runtime::block_on;
use tauri::ipc::InvokeResponseBody;
use tauri::Listener;

use super::*;
use crate::commands::lighting_mode::outputs::{
    apply_outputs_with, ApplyOutputsRequest, LightingOrigin,
};
use crate::commands::lighting_mode::tuning::{retune_lighting, LightingTuning};
use crate::commands::lighting_mode::{
    calibration_for_tests, LightingModeConfig, LightingModeKind, Rig, RigSetup, SolidColorPayload,
    TEST_PORT,
};
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::window_visibility;

const SECOND: &str = "COM-B";
/// Of `calibration_for_tests`.
const LEDS: usize = 59;

#[derive(Clone, Default)]
struct Page(Arc<Mutex<Vec<Vec<u8>>>>);

impl Page {
    fn channel(&self) -> Channel {
        let frames = Arc::clone(&self.0);
        Channel::new(move |body| {
            if let InvokeResponseBody::Raw(bytes) = body {
                frames.lock().unwrap().push(bytes);
            }
            Ok(())
        })
    }

    fn frames(&self) -> Vec<Vec<u8>> {
        self.0.lock().unwrap().clone()
    }

    fn last(&self) -> Option<Vec<u8>> {
        self.0.lock().unwrap().last().cloned()
    }
}

fn revision(frame: &[u8]) -> u32 {
    u32::from_le_bytes(frame[4..8].try_into().unwrap())
}

fn wait_until(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !done() {
        assert!(Instant::now() < deadline, "timed out: {what}");
        std::thread::sleep(Duration::from_millis(2));
    }
}

fn strip(id: &str, port: &str) -> Value {
    json!({
        "id": id,
        "enabled": true,
        "transport": { "kind": "serial", "portName": port },
        "hardware": {},
        "layout": calibration_for_tests(),
    })
}

/// Two strips saved and connected, `desk` the mode's own.
fn two_strips() -> Rig {
    let rig = Rig::new(RigSetup {
        state: json!({
            "ledStrips": [strip("desk", TEST_PORT), strip("shelf", SECOND)],
            "lastOutputTargets": ["usb"],
        }),
        ..RigSetup::default()
    });
    rig.app
        .state::<LocalOutputRegistry>()
        .set_serial_for_tests(SECOND, true, 0);
    rig
}

fn choose(rig: &Rig, mode: LightingModeConfig) {
    let request = ApplyOutputsRequest {
        mode: Some(mode),
        targets: None,
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    };
    let result = block_on(apply_outputs_with(&rig.handle(), request)).expect("it resolves");
    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
}

fn mode(kind: LightingModeKind) -> LightingModeConfig {
    LightingModeConfig {
        kind,
        ..LightingModeConfig::default()
    }
}

fn red(r: u8) -> SolidColorPayload {
    SolidColorPayload {
        r,
        g: 0,
        b: 0,
        brightness: 1.0,
        kelvin: None,
    }
}

/// What the command does, without a window.
fn look(rig: &Rig, page: &Page) -> u32 {
    let app = rig.handle();
    let relayout = {
        let app = app.clone();
        Arc::new(move || {
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || refresh(&app));
        })
    };
    let subscription = rig.state().room.subscribe(page.channel(), false, relayout);
    refresh(&app);
    subscription
}

fn layout(rig: &Rig) -> RoomLightsLayout {
    let state = rig.state();
    let inner = state.room.lock();
    inner.layout.as_ref().expect("somebody looks").1.clone()
}

fn named(rig: &Rig) -> Vec<(Option<String>, usize)> {
    let strips = layout(rig).strips.into_iter();
    strips.map(|strip| (strip.id, strip.leds)).collect()
}

fn light(id: &str) -> (Option<String>, usize) {
    (Some(id.to_string()), LEDS)
}

/// Every strip by its id in the order its colours come; a mode that lights the first alone names it
/// alone. An Off tells of none: that came ahead of the mode, and the strips were dark at once.
#[test]
fn the_layout_names_the_strips_the_run_drives() {
    let rig = two_strips();
    let page = Page::default();
    look(&rig, &page);
    assert!(rig.state().room.lock().layout.is_none(), "nothing runs");

    choose(&rig, mode(LightingModeKind::Ambilight));
    assert_eq!(named(&rig), [light("desk"), light("shelf")]);
    let now = layout(&rig).layout_revision;
    wait_until("a frame of both strips", || {
        page.last()
            .is_some_and(|frame| revision(&frame) == now && frame.len() == 16 + 2 * LEDS * 3)
    });

    choose(&rig, mode(LightingModeKind::Effect));
    assert_eq!(named(&rig), [light("desk")]);

    choose(
        &rig,
        LightingModeConfig {
            solid: Some(red(200)),
            ..mode(LightingModeKind::Solid)
        },
    );
    assert_eq!(named(&rig), [light("desk")]);

    let told = layout(&rig);
    choose(&rig, mode(LightingModeKind::Off));
    assert_eq!(layout(&rig), told);
    assert_eq!(rig.state().room.every(), None, "no strip is lit");
}

/// Solid has no worker: each colour of a drag is sent as it is chosen, corrected as the strip has it.
#[test]
fn a_solid_colour_and_its_drag_reach_the_room() {
    let rig = two_strips();
    let page = Page::default();
    choose(
        &rig,
        LightingModeConfig {
            solid: Some(red(200)),
            ..mode(LightingModeKind::Solid)
        },
    );
    look(&rig, &page);
    let shown = |r| {
        static_frame(&LightingModeConfig {
            solid: Some(red(r)),
            ..mode(LightingModeKind::Solid)
        })
        .repeat(LEDS)
    };
    let last = || page.last().expect("a frame")[16..].to_vec();
    assert_eq!(last(), shown(200));
    assert_eq!(rig.state().room.every(), None, "no worker makes them");

    let tuning = LightingTuning {
        solid: Some(red(90)),
        ..LightingTuning::default()
    };
    let retuned = block_on(retune_lighting(rig.handle(), tuning)).expect("it resolves");
    assert_eq!(retuned.status.code, "RETUNE_APPLIED");
    assert_eq!(last(), shown(90));
}

/// The page hears of a new layout and of no other: a refresh that finds the same one is silent.
#[test]
fn only_another_layout_is_announced() {
    let rig = two_strips();
    let heard: Arc<Mutex<Vec<Value>>> = Arc::default();
    let sink = Arc::clone(&heard);
    let main =
        tauri::WebviewWindowBuilder::new(&rig.app, crate::MAIN_WINDOW_LABEL, Default::default())
            .build()
            .expect("the window");
    main.listen(ROOM_LIGHTS_LAYOUT_EVENT, move |event| {
        let layout = serde_json::from_str(event.payload()).unwrap();
        sink.lock().unwrap().push(layout);
    });
    choose(&rig, mode(LightingModeKind::Ambilight));
    look(&rig, &Page::default());
    refresh(&rig.handle());
    refresh(&rig.handle());
    let revision = layout(&rig).layout_revision;
    let strips = json!([{ "id": "desk", "leds": LEDS }, { "id": "shelf", "leds": LEDS }]);
    assert_eq!(
        *heard.lock().unwrap(),
        [json!({ "layoutRevision": revision, "strips": strips, "lamps": [] })]
    );
}

fn cut(port: &str) -> Cut {
    Cut {
        strips: vec![(UsbOutputPlan::Serial(port.to_string()), 1)],
        hue: None,
    }
}

fn fed(page: &Page, relayouts: &Arc<AtomicUsize>) -> RoomFeed {
    let room = RoomFeed::default();
    let asked = Arc::clone(relayouts);
    room.subscribe(
        page.channel(),
        false,
        Arc::new(move || {
            asked.fetch_add(1, Ordering::SeqCst);
        }),
    );
    room.set_layout(cut("COM1"), vec![None], Vec::new(), true)
        .expect("somebody looks");
    room
}

/// The worker of the next mode is quicker than its layout: its colours are of another strip.
#[test]
fn a_frame_of_other_lights_goes_nowhere_and_asks_for_their_layout_once() {
    let (page, relayouts) = (Page::default(), Arc::default());
    let room = fed(&page, &relayouts);
    room.send(&cut("COM2"), &[[1; 3]], &[]);
    room.send(&cut("COM2"), &[[2; 3]], &[]);
    let stream = Cut {
        hue: Some(4),
        ..cut("COM1")
    };
    room.send(&stream, &[[3; 3]], &[]);
    assert!(page.frames().is_empty());
    assert_eq!(relayouts.load(Ordering::SeqCst), 1);

    room.set_layout(cut("COM2"), vec![None], Vec::new(), true);
    room.send(&cut("COM2"), &[[4; 3]], &[]);
    assert_eq!(page.frames().len(), 1);
}

/// A still picture costs the page nothing; a layout that changed is drawn even over the same colours.
#[test]
fn a_frame_that_repeats_the_last_one_is_sent_once() {
    let page = Page::default();
    let room = fed(&page, &Arc::default());
    for _ in 0..3 {
        room.send(&cut("COM1"), &[[9; 3]], &[]);
    }
    assert_eq!(page.frames().len(), 1);

    let id = vec![Some("desk".to_string())];
    let (_, changed) = room
        .set_layout(cut("COM1"), id.clone(), Vec::new(), true)
        .unwrap();
    assert!(changed);
    room.send(&cut("COM1"), &[[9; 3]], &[]);
    assert_eq!(page.frames().len(), 2);
    assert!(revision(&page.frames()[1]) > revision(&page.frames()[0]));

    let (_, changed) = room.set_layout(cut("COM1"), id, Vec::new(), true).unwrap();
    assert!(!changed);
}

/// The window hidden or minimised, and the page loaded anew: the page may say nothing of either.
#[test]
fn a_feed_ends_when_the_page_goes_whatever_the_page_says() {
    let rig = two_strips();
    let app = rig.handle();
    choose(&rig, mode(LightingModeKind::Ambilight));
    let ends_by = |leaves: &dyn Fn()| {
        look(&rig, &Page::default());
        assert!(rig.state().room.every().is_some());
        leaves();
        assert_eq!(rig.state().room.every(), None);
        refresh(&app);
        assert_eq!(rig.state().room.every(), None, "a refresh opens nothing");
    };
    ends_by(&|| assert!(!window_visibility::note(&app, false).visible));
    ends_by(&|| crate::main_page_loads_anew(&app));

    look(&rig, &Page::default());
    window_visibility::note(&app, true);
    assert!(rig.state().room.every().is_some(), "somebody sees it");
}

#[test]
fn a_channel_that_is_gone_ends_the_feed() {
    let room = RoomFeed::default();
    let gone = Channel::new(|_| Err(tauri::Error::WebviewNotFound));
    room.subscribe(gone, false, Arc::new(|| {}));
    room.set_layout(cut("COM1"), vec![None], Vec::new(), true);
    assert!(room.every().is_some());
    room.send(&cut("COM1"), &[[1; 3]], &[]);
    assert_eq!(room.every(), None);
    assert!(!room.is_watched());
}

/// Its page let go of the first feed and asked again; the first goodbye comes last.
#[test]
fn a_late_goodbye_ends_its_own_feed_alone() {
    let rig = two_strips();
    choose(&rig, mode(LightingModeKind::Ambilight));
    let first = look(&rig, &Page::default());
    let second = look(&rig, &Page::default());
    assert!(!rig.state().room.unsubscribe(first));
    assert!(rig.state().room.every().is_some());
    assert!(rig.state().room.unsubscribe(second));
    assert_eq!(rig.state().room.every(), None);
}

/// A run without a strip has colours the room does not draw yet, so its worker makes none.
#[test]
fn a_run_on_hue_alone_makes_no_frame() {
    let page = Page::default();
    let room = fed(&page, &Arc::default());
    room.set_layout(
        Cut {
            strips: Vec::new(),
            hue: Some(1),
        },
        Vec::new(),
        vec![0, 1],
        true,
    );
    assert_eq!(room.every(), None);
    assert!(room.is_watched(), "it goes on once a strip is lit");
}

#[test]
fn the_wire_matches_the_shared_golden_fixture() {
    #[derive(serde::Deserialize)]
    struct Golden {
        layout: Value,
        seq: u32,
        leds: Vec<[u8; 3]>,
        lamps: Vec<[u8; 3]>,
        hex: String,
    }
    let golden: Golden = serde_json::from_str(include_str!(
        "../../../src/features/room-view/__tests__/roomLightsFrame.golden.json"
    ))
    .expect("the golden file parses");
    let sent = RoomLightsLayout {
        layout_revision: 3,
        strips: vec![
            RoomLightsStrip {
                id: Some("desk".into()),
                leds: 2,
            },
            RoomLightsStrip { id: None, leds: 1 },
        ],
        lamps: vec![4],
    };
    assert_eq!(serde_json::to_value(sent).unwrap(), golden.layout);

    let page = Page::default();
    let mut stream = FrameStream::new(page.channel());
    assert_eq!(
        stream.send(3, false, &golden.leds, &golden.lamps),
        Sent::Frame(golden.seq)
    );
    let hex: String = page.frames()[0]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    assert_eq!(hex, golden.hex);
}
