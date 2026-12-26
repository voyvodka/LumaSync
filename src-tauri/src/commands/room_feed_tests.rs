//! What the room is told of a run, over the real transaction, and every way its feed ends.

use std::sync::atomic::AtomicUsize;

use serde_json::{json, Value};
use tauri::async_runtime::block_on;
use tauri::ipc::InvokeResponseBody;
use tauri::Listener;

use super::*;
use crate::commands::hue::frame::HueAreaChannel;
use crate::commands::hue::state_store::test_helpers::dummy_active_stream_context;
use crate::commands::hue::state_store::HueActiveOutputContext;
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
use crate::test_wait::wait_until;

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
        painted: None,
    }
}

fn look(rig: &Rig, page: &Page) -> u32 {
    look_for_tests(&rig.handle(), page.channel())
}

fn layout(rig: &Rig) -> RoomLightsLayout {
    layout_for_tests(&rig.handle()).expect("somebody looks")
}

fn named(rig: &Rig) -> Vec<(Option<String>, usize)> {
    let strips = layout(rig).strips.into_iter();
    strips.map(|strip| (strip.id, strip.leds)).collect()
}

fn light(id: &str) -> (Option<String>, usize) {
    (Some(id.to_string()), LEDS)
}

/// Every strip by its id in the order its colours come, whatever the mode. An Off tells of none: that
/// came ahead of the mode, and the strips were dark at once.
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
    assert_eq!(named(&rig), [light("desk"), light("shelf")]);

    choose(
        &rig,
        LightingModeConfig {
            solid: Some(red(200)),
            ..mode(LightingModeKind::Solid)
        },
    );
    assert_eq!(named(&rig), [light("desk"), light("shelf")]);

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
        .repeat(2 * LEDS)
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

/// Each light as it is sent, a step of a drag too: the LEDs by the strip's id, the lamps by their own names, and a
/// strip nobody laid out in the one colour it has.
#[test]
fn a_painted_light_is_drawn_in_its_own_colours() {
    let painted = |r: u8| {
        let half = json!([{ "from": 0, "to": 5000, "r": 0, "g": 0, "b": 255, "share": 50 }]);
        let most = json!([{ "from": 0, "to": 9000, "r": 0, "g": 0, "b": 255 }]);
        let white = json!([{ "from": 0, "to": 10000, "r": 1, "g": 1, "b": 1, "kelvin": 6500 }]);
        let solid = json!({ "r": r, "g": 0, "b": 0, "brightness": 0.5, "painted": {
            "desk": half, "bare": most, "hue:a": half, "shelf": white } });
        LightingModeConfig {
            solid: serde_json::from_value(solid).unwrap(),
            ..mode(LightingModeKind::Solid)
        }
    };
    let shown = |r: u8, g: u8, b: u8, brightness: f32| {
        static_frame(&LightingModeConfig {
            solid: Some(SolidColorPayload {
                g,
                b,
                brightness,
                ..red(r)
            }),
            ..mode(LightingModeKind::Solid)
        })
    };
    let blue = shown(0, 0, 255, 0.25);
    let white = shown(255, 255, 255, 0.5);
    let rig = two_strips();
    let page = Page::default();
    choose(&rig, painted(200));
    look(&rig, &page);
    let holds = |r: u8| {
        let frame = page.last().expect("a frame")[16..].to_vec();
        let leds = frame.as_chunks::<3>().0;
        assert_eq!(leds.len(), 2 * LEDS);
        let (desk, shelf) = leds.split_at(LEDS);
        let (own, of_all) = desk.split_at(LEDS / 2);
        assert!(own.iter().all(|led| *led == blue), "{own:?}");
        assert!(of_all.iter().all(|led| *led == shown(r, 0, 0, 0.5)));
        assert!(shelf.iter().all(|led| *led == white), "{shelf:?}");
    };
    holds(200);
    let tuning = LightingTuning {
        solid: painted(90).solid,
        ..LightingTuning::default()
    };
    block_on(retune_lighting(rig.handle(), tuning)).expect("it resolves");
    holds(90);

    let lamps = [Some("a:1"), None, Some("a:0")];
    let (leds, lamps) = painted_frame(&painted(200), &[(Some("bare"), 1)], &lamps).unwrap();
    let big = shown(200, 0, 0, 0.5);
    assert_eq!((leds, lamps), (vec![big], vec![big, big, blue]));
    let plain = LightingModeConfig {
        solid: Some(red(200)),
        ..mode(LightingModeKind::Solid)
    };
    assert!(painted_frame(&plain, &[], &[]).is_none());
}

/// With no strip the lamps are all there is, and a stream that drops and comes back brings its own: nothing
/// but the worker's next frame tells of that.
#[test]
fn a_run_on_hue_alone_shows_its_lamps_while_somebody_looks() {
    let rig = Rig::new(RigSetup {
        state: json!({ "lastOutputTargets": ["hue"] }),
        ..RigSetup::default()
    });
    choose(&rig, mode(LightingModeKind::Ambilight));
    assert_eq!(rig.running().targets, Some(vec!["hue".to_string()]));
    assert_eq!(rig.state().room.every(), None, "nobody looks");

    let page = Page::default();
    let subscription = look(&rig, &page);
    let handle = rig.handle();
    let live = handle.state::<HueRuntimeStateStore>().output_live();
    let shows = |lamps: usize| {
        wait_until("a frame of the lamps and nothing else", || {
            let now = layout(&rig);
            let of_now = |frame: Vec<u8>| {
                revision(&frame) == now.layout_revision && frame.len() == 16 + lamps * 3
            };
            now.strips.is_empty() && now.lamps.len() == lamps && page.last().is_some_and(of_now)
        });
    };
    shows(1);
    live.publish(None);
    shows(0);
    assert!(rig.state().room.every().is_some(), "or no stream is seen");
    let stream = dummy_active_stream_context();
    let channel = stream.channels[0].clone();
    let second = HueAreaChannel {
        channel_id: channel.channel_id + 1,
        ..channel.clone()
    };
    let lamps = 2;
    live.publish(Some(HueActiveOutputContext {
        channels: vec![channel, second],
        color_sender: stream.color_sender.clone(),
    }));
    shows(lamps);

    let solid = LightingModeConfig {
        solid: Some(red(200)),
        ..mode(LightingModeKind::Solid)
    };
    choose(&rig, solid.clone());
    assert_eq!(rig.state().room.every(), None, "no worker makes them");
    let shown = page.last().expect("the one frame of a still colour");
    assert_eq!(shown[8..16], [0, 0, 0, 0, lamps as u8, 0, 0, 0]);
    assert_eq!(shown[16..], static_frame(&solid).repeat(lamps));

    choose(&rig, mode(LightingModeKind::Ambilight));
    assert!(rig.state().room.every().is_some());
    assert!(rig.state().room.unsubscribe(subscription));
    assert_eq!(rig.state().room.every(), None, "the room is closed");
}

/// Neither a strip nor Hue: a light of another brand has no colours in the frame.
#[test]
fn a_run_with_nothing_the_room_draws_makes_no_frame() {
    let room = fed(&Page::default(), &Arc::default());
    let nothing = Cut {
        strips: Vec::new(),
        hue: None,
    };
    room.set_layout(nothing, Vec::new(), Vec::new(), true);
    assert_eq!(room.every(), None);
    assert!(room.is_watched(), "it goes on once one is lit");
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
