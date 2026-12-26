//! What a painting is read as, what each part of a light gets of it, and how it goes from a request to what runs,
//! what is shown and what is saved.

use serde_json::{json, Value};
use tauri::async_runtime::block_on;

use super::super::app_light_life_tests::{choose, closes, kind_only, solid, starts, with_the_rule};
use super::super::outputs::{note_tray_press, play_from_tray, TrayPlay};
use super::super::test_support::{Rig, RigSetup};
use super::super::tuning::{retune_lighting, LightingTuning, ScenePlay};
use super::super::{LightingModeConfig, LightingModeKind};
use super::*;
use crate::app_light::saved::AppLight;
use crate::commands::hue::frame::{HueAreaChannel, HueColorSender, HueScreenRegion, HueSolidColor};
use crate::commands::hue::state_store::{HueActiveOutputContext, HueOutputLive};
use crate::commands::led_output::ColorCorrectionConfig;

fn fixture() -> Value {
    serde_json::from_str(include_str!(
        "../../../../src/shared/contracts/__tests__/fixtures/painting.parity.json"
    ))
    .expect("fixture parses")
}

fn cases(of: &str) -> Vec<Value> {
    let fixture = fixture();
    let cases = fixture[of].as_array().expect("cases");
    assert!(!cases.is_empty(), "{of}");
    cases.clone()
}

fn painted_with(painted: &Value) -> SolidColorPayload {
    let mut payload = json!({ "r": 1, "g": 2, "b": 3, "brightness": 0.5 });
    if !painted.is_null() {
        payload["painted"] = painted.clone();
    }
    serde_json::from_value(payload).expect("a painting never fails the colour")
}

#[test]
fn a_painting_is_read_as_the_page_reads_it() {
    for case in cases("read") {
        let name = &case["name"];
        let payload = painted_with(&case["painted"]);
        assert_eq!(json!(payload.painted), case["kept"], "{name}");
        // Read again it is what it was, and nothing painted is not said.
        let saved = serde_json::to_value(&payload).unwrap();
        let is_painted = case["kept"]
            .as_object()
            .is_some_and(|kept| !kept.is_empty());
        assert_eq!(saved.get("painted").is_some(), is_painted, "{name}");
        if is_painted {
            assert_eq!(painted_with(&saved["painted"]), payload, "{name}");
        }
    }
    // Whoever paints nothing has the file they had.
    let plain = painted_with(&Value::Null).said_in_full();
    assert_eq!(
        serde_json::to_string(&plain).unwrap(),
        r#"{"r":1,"g":2,"b":3,"brightness":0.5}"#
    );
}

#[test]
fn each_part_of_a_light_has_the_stretch_its_middle_is_in() {
    for case in cases("parts") {
        let parts = case["parts"].as_u64().unwrap() as usize;
        let payload = painted_with(&case["painted"]);
        let colours = payload.colours(case["key"].as_str().unwrap(), parts);
        let asked: Vec<usize> = match case.get("at") {
            Some(at) => serde_json::from_value(at.clone()).unwrap(),
            None => (0..parts).collect(),
        };
        let looks = case["looks"].as_array().unwrap();
        assert_eq!(looks.len(), asked.len());
        for (at, look) in asked.into_iter().zip(looks) {
            let wanted = match look {
                Value::Null => json!({ "r": 1, "g": 2, "b": 3, "share": 100 }),
                look => look.clone(),
            };
            let PartColour {
                rgb: [r, g, b],
                share,
            } = colours
                .as_ref()
                .map_or(payload.of_all(), |colours| colours[at]);
            let own = json!({ "r": r, "g": g, "b": b, "share": share });
            assert_eq!(own, wanted, "{}, part {at}", case["name"]);
        }
    }
}

#[test]
fn a_hue_lamp_is_painted_under_its_own_name() {
    for case in cases("hueKeys") {
        let key = hue_paint_key(case["lightKey"].as_str()).map(|(lamp, _)| lamp);
        assert_eq!(json!(key), case["key"], "{case}");
    }
}

/// Only one from end to end: which end of the others is where, nobody has said.
#[test]
fn a_light_with_no_parts_takes_a_whole_colour_alone() {
    let whole = |painted: Value| painted_with(&json!({ "desk": painted })).whole("desk");
    let red = json!({ "from": 0, "to": 10000, "r": 255, "g": 0, "b": 0, "share": 30 });
    let colour = PartColour {
        rgb: [255, 0, 0],
        share: 30,
    };
    assert_eq!(whole(json!([red])), Some(colour));
    let half = json!({ "from": 0, "to": 5000, "r": 255, "g": 0, "b": 0 });
    assert_eq!(whole(json!([half])), None);
    assert_eq!(whole(json!([red, half])), None);
    assert_eq!(painted_with(&Value::Null).whole("desk"), None);
}

/// Whatever is painted over what, no place has two colours, and each has the last one it was given.
#[test]
fn a_random_painting_never_overlaps() {
    let mut seed = 0x2545_f491_4f6c_dd1d_u64;
    let mut dice = |sides: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % sides
    };
    for _ in 0..300 {
        let mut by_place = vec![None; 40];
        let mut list = Vec::new();
        for _ in 0..=dice(12) {
            let from = dice(40) as usize;
            let to = from + 1 + dice(40 - from as u64) as usize;
            let red = dice(3) as u8;
            by_place[from..to].fill(Some(red));
            list.push(json!({ "from": from * 250, "to": to * 250, "r": red, "g": 0, "b": 0 }));
        }
        let payload = painted_with(&json!({ "desk": list }));
        let kept = payload.stretches("desk").unwrap();
        for pair in kept.windows(2) {
            assert!(pair[0].to <= pair[1].from, "{kept:?}");
            let is_one = pair[0].to == pair[1].from && pair[0].is_same_look(&pair[1]);
            assert!(!is_one, "{kept:?}");
        }
        let colours = payload.colours("desk", 40).unwrap();
        let own: Vec<Option<u8>> = colours
            .iter()
            .map(|colour| (*colour != payload.of_all()).then_some(colour.rgb[0]))
            .collect();
        assert_eq!(own, by_place, "{list:?}");
    }
}

/// Laid over the channels that are there when it is sent, by the lamp and by the order of its zones: whichever
/// numbers they have, after a reconnect and in an area made anew.
#[test]
fn each_hue_lamp_has_its_own_colours_in_whichever_area_it_is() {
    let live = HueOutputLive::new();
    let stream = |keys: &[Option<&str>]| {
        let channels = keys.iter().enumerate().map(|(at, key)| HueAreaChannel {
            channel_id: at as u8,
            light_key: key.map(str::to_string),
            bridge_position: None,
            light_ids: Vec::new(),
            screen_region: HueScreenRegion::Center,
            position_x: 0.0,
            position_y: 0.0,
            position_z: None,
            fixture: None,
        });
        let (color_sender, frames) = HueColorSender::recording(keys.len());
        live.publish(Some(HueActiveOutputContext {
            channels: channels.collect(),
            color_sender,
        }));
        frames
    };
    let painted = painted_with(&json!({
        "hue:signe": [
            { "from": 0, "to": 2000, "r": 255, "g": 0, "b": 0 },
            { "from": 8000, "to": 10000, "r": 0, "g": 0, "b": 255, "share": 50 },
        ],
        "hue:bulb": [{ "from": 0, "to": 10000, "r": 0, "g": 255, "b": 0, "share": 20 }],
        "hue:gone": [{ "from": 0, "to": 10000, "r": 9, "g": 9, "b": 9 }],
    }));
    let plain = SolidColorPayload {
        painted: None,
        ..painted.clone()
    };
    let linear = ColorCorrectionConfig::default();
    let big = {
        let frames = stream(&[None]);
        live.hold_solid(HueSolidColor::of(&plain, &linear)).unwrap();
        frames.try_recv().unwrap().channel_colors[0]
    };
    let (red, blue, green) = ([1.0, 0.0, 0.0], [0.0, 0.0, 0.5], [0.0, 0.2, 0.0]);
    live.hold_solid(HueSolidColor::of(&painted, &linear))
        .unwrap();
    let first = [
        Some("signe:0"),
        Some("signe:1"),
        Some("signe:2"),
        Some("signe:3"),
        Some("signe:4"),
        Some("bulb:0"),
        Some("other:0"),
        None,
        Some("bulb:0+signe:9"),
    ];
    let sent = stream(&first).try_recv().unwrap();
    let wanted = [red, big, big, big, blue, green, big, big, big];
    let is_near = |a: &[[f32; 3]], b: &[[f32; 3]]| {
        let pairs = a.iter().flatten().zip(b.iter().flatten());
        a.len() == b.len() && pairs.into_iter().all(|(a, b)| (a - b).abs() < 1e-3)
    };
    assert!(is_near(&sent.channel_colors, &wanted), "{sent:?}");
    assert_eq!(sent.shares, [1.0, 1.0, 1.0, 1.0, 0.5, 0.2, 1.0, 1.0, 1.0]);
    assert_eq!(sent.brightness, 0.5);

    // Numbered anew, and the tenth zone after the second.
    let anew = [
        Some("bulb:0"),
        Some("signe:10"),
        Some("signe:2"),
        Some("signe:0"),
    ];
    let sent = stream(&anew).try_recv().unwrap();
    assert!(
        is_near(&sent.channel_colors, &[green, blue, big, red]),
        "{sent:?}"
    );

    // Where no lamp of the area is painted, it is the frame it always was.
    let others = stream(&[Some("other:0"), None]);
    let sent = others.try_recv().unwrap();
    assert!(sent.shares.is_empty() && sent.channel_colors == [big, big]);
}

// ---------------------------------------------------------------------------
// From a request to what runs, is shown and is saved
// ---------------------------------------------------------------------------

fn painting() -> Value {
    json!({ "desk": [
        { "from": 0, "to": 5000, "r": 255, "g": 0, "b": 0, "share": 30 },
        { "from": 5000, "to": 10000, "r": 1, "g": 1, "b": 1, "kelvin": 2000 },
    ] })
}

/// `solid` with a painting, `Null` for one that names none.
fn with(mut mode: LightingModeConfig, painted: &Value) -> LightingModeConfig {
    let solid = mode.solid.as_mut().unwrap();
    solid.painted = painted_with(painted).painted;
    mode
}

fn retune(rig: &Rig, mode: LightingModeConfig, scene: Option<ScenePlay>) {
    let tuning = LightingTuning {
        solid: mode.solid,
        scene,
        ..LightingTuning::default()
    };
    block_on(retune_lighting(rig.handle(), tuning)).unwrap();
}

/// What the windows and the next launch are told is painted; the two have to agree. A white is saved as it was
/// asked for and shown as it is.
fn said(rig: &Rig) -> Value {
    rig.wait_for_rest();
    let shown = json!(rig.state().snapshot.read().mode.solid);
    let saved = rig.saved("lightingMode").unwrap()["solid"].clone();
    let by_temperature = |solid: &Value| {
        let mut painted = solid.get("painted")?.clone();
        for stretch in painted["desk"].as_array_mut().unwrap() {
            if stretch.get("kelvin").is_some() {
                stretch["b"].take();
                stretch["g"].take();
                stretch["r"].take();
            }
        }
        Some(painted)
    };
    assert_eq!(by_temperature(&shown), by_temperature(&saved));
    shown.get("painted").cloned().unwrap_or(json!({}))
}

fn is_painted(rig: &Rig) -> bool {
    let said = said(rig);
    if said == json!({}) {
        return false;
    }
    assert_eq!(said["desk"][0], painting()["desk"][0]);
    assert_eq!(said["desk"][1]["kelvin"], json!(2000));
    true
}

#[test]
fn a_colour_that_names_no_painting_keeps_it_and_an_empty_one_takes_it_back() {
    let rig = Rig::new(RigSetup::default());
    let none = Value::Null;
    choose(&rig, with(solid(10, 0.8), &painting()), Some(&["usb"]));
    assert!(is_painted(&rig));
    // A white shows its temperature, whatever stands beside it.
    assert_ne!(said(&rig)["desk"][1]["b"], json!(1));

    // The brightness of all, as a step of a drag and as a choice.
    retune(&rig, with(solid(10, 0.4), &none), None);
    assert!(is_painted(&rig));
    choose(&rig, with(solid(10, 0.6), &none), None);
    assert!(is_painted(&rig));
    // The mode by its name alone, over another mode and over Off.
    for over in [LightingModeKind::Off, LightingModeKind::Effect] {
        choose(&rig, kind_only(over), None);
        choose(&rig, kind_only(LightingModeKind::Solid), None);
        assert!(is_painted(&rig), "{over:?}");
    }

    // The wheel.
    retune(&rig, with(solid(90, 0.6), &json!({})), None);
    assert!(!is_painted(&rig));
    retune(&rig, with(solid(90, 0.6), &painting()), None);
    assert!(is_painted(&rig));
    choose(&rig, with(solid(90, 0.6), &json!({})), None);
    assert!(!is_painted(&rig));
}

/// The first thing this session says about Solid: what is stored is the file.
#[test]
fn the_first_colour_after_a_launch_keeps_the_saved_painting() {
    let saved = json!({ "lightingMode": { "kind": "off", "solid": {
        "r": 10, "g": 90, "b": 30, "brightness": 0.8, "painted": painting() } } });
    for by_retune in [false, true] {
        let rig = Rig::new(RigSetup::default());
        rig.seed(saved.clone());
        if by_retune {
            retune(&rig, with(solid(10, 0.4), &Value::Null), None);
        }
        let mode = with(solid(10, 0.4), &Value::Null);
        choose(&rig, mode, Some(&["usb"]));
        assert!(is_painted(&rig), "by a retune first: {by_retune}");
    }
}

/// A scene holds all there is to it: one that was saved without a painting has none.
#[test]
fn a_scene_brings_its_own_painting_or_none() {
    let play = |rig: &Rig, painted: &Value| {
        let app = rig.handle();
        let play = TrayPlay {
            mode: with(solid(40, 0.5), painted),
            level: None,
            smoothing: None,
        };
        let press = note_tray_press(&app);
        block_on(play_from_tray(&app, press, play)).unwrap();
    };
    let rig = Rig::new(RigSetup::default());
    choose(&rig, with(solid(10, 0.8), &Value::Null), Some(&["usb"]));
    for over in [LightingModeKind::Solid, LightingModeKind::Effect] {
        for (painted, has_one) in [(painting(), true), (Value::Null, false)] {
            choose(&rig, kind_only(over), None);
            play(&rig, &painted);
            assert_eq!(is_painted(&rig), has_one, "over {over:?}");
        }
    }
}

/// An app's light is a scene too, and what was painted before it is back after it.
#[test]
fn an_apps_light_paints_nothing_of_the_users() {
    let rig = Rig::new(RigSetup::default());
    with_the_rule(&rig);
    choose(&rig, with(solid(10, 0.8), &painting()), Some(&["usb"]));
    starts(&rig, &AppLight::Scene("campfire".into())).unwrap();
    let runs = rig.running().solid.unwrap();
    assert_eq!((runs.r, json!(runs.painted)), (250, json!({})));
    closes(&rig);
    assert!(is_painted(&rig));
}
