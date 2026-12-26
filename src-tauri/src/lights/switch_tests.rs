//! Every press over every pair of strips and every saved choice, against the rules said once more in other
//! words, and files as older builds left them.

use serde_json::{json, Map, Value};

use super::super::saved::{self, Device};
use super::{switch_lights, LightChoice};
use crate::models::led_strips::strips_on;

fn map(state: Value) -> Map<String, Value> {
    state.as_object().cloned().unwrap()
}

fn choice(of: Value) -> LightChoice {
    serde_json::from_value(of).unwrap()
}

const HUE: &str = "hue";

fn paired(mut state: Value) -> Value {
    state["lastHueBridge"] = json!({ "ip": "192.168.1.50" });
    state["lastHueAreaId"] = json!("area-1");
    state["hueAppKey"] = json!("key");
    state
}

/// The lights that are on, as the list says it.
fn on(state: &Map<String, Value>) -> Vec<String> {
    let lights = saved::read(state);
    let strips = lights.strips.iter().filter(|strip| strip.on);
    let hue = lights.hue.filter(|hue| hue.on).map(|_| HUE.to_string());
    strips.map(|strip| strip.id.clone()).chain(hue).collect()
}

// ---------------------------------------------------------------------------
// The choice by output, and older files
// ---------------------------------------------------------------------------

/// The six keys the released builds wrote: the strip and the lights that are on, for each choice they saved.
#[test]
fn a_file_of_an_older_build_opens_with_the_lights_it_had_and_takes_a_press() {
    let layout = json!({ "totalLeds": 60 });
    let usb = json!({ "lastSuccessfulPort": "COM3", "ledCalibration": layout });
    let device = json!({ "lastWledSink": { "ip": "10.0.0.9" }, "ledCalibration": layout });
    let no_device = json!({ "ledCalibration": layout });
    let nothing = json!({});
    // The file, whether Hue is paired, the saved outputs, and the lights that are on.
    let cases: &[(&Value, bool, Option<Value>, &[&str])] = &[
        (&usb, false, None, &["strip-1"]),
        (&usb, false, Some(json!(["usb"])), &["strip-1"]),
        (&usb, false, Some(json!([])), &["strip-1"]),
        (&usb, false, Some(json!(["hue"])), &["strip-1"]),
        (&usb, true, None, &["strip-1"]),
        (&usb, true, Some(json!(["usb"])), &["strip-1"]),
        (&usb, true, Some(json!([])), &["strip-1"]),
        (&usb, true, Some(json!(["hue"])), &["hue"]),
        (&usb, true, Some(json!(["usb", "hue"])), &["strip-1", "hue"]),
        (&device, false, Some(json!(["usb"])), &["strip-1"]),
        (&device, true, Some(json!(["hue"])), &["hue"]),
        (&no_device, false, Some(json!(["usb"])), &[]),
        (&no_device, true, Some(json!(["usb", "hue"])), &["hue"]),
        (&nothing, false, None, &[]),
        (&nothing, true, None, &[]),
        (&nothing, true, Some(json!(["hue"])), &["hue"]),
    ];
    for (file, hue, targets, expected) in cases {
        let mut state = (*file).clone();
        if *hue {
            state = paired(state);
        }
        if let Some(targets) = targets {
            state["lastOutputTargets"] = targets.clone();
        }
        let state = map(state);
        let case = Value::Object(state.clone()).to_string();
        assert_eq!(on(&state), *expected, "{case}");
        let connected: Vec<String> = strips_on(&state)
            .into_iter()
            .map(|strip| strip.id)
            .collect();
        let strips: Vec<&str> = expected.iter().copied().filter(|id| *id != HUE).collect();
        assert_eq!(connected, strips, "the launch connects what is on: {case}");

        // Each light it has, pressed the other way, is all that moves.
        let lights = saved::read(&state);
        let has_device = lights
            .strips
            .iter()
            .filter(|strip| strip.device != Device::None);
        let ids = has_device
            .map(|strip| strip.id.clone())
            .chain(lights.hue.as_ref().map(|_| HUE.to_string()));
        for id in ids {
            let was = on(&state).contains(&id);
            let mut pressed = state.clone();
            switch_lights(&mut pressed, &choice(json!({ &id: !was })), &[]).unwrap();
            assert_eq!(on(&pressed).contains(&id), !was, "{id}: {case}");
            let others = |state: &Map<String, Value>| -> Vec<String> {
                on(state).into_iter().filter(|other| *other != id).collect()
            };
            assert_eq!(others(&pressed), others(&state), "{id}: {case}");
        }
    }
}
