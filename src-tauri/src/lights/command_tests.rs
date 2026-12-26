//! The commands of one light, over the real store and the real transaction with fake ports.

use super::change::{update_in, Refusal};
use crate::commands::lighting_mode::calibration_for_tests;
use serde_json::{json, Map, Value};
// ---------------------------------------------------------------------------
// A change to the row
// ---------------------------------------------------------------------------

fn changed(state: &Value, id: &str, change: Value) -> Result<Value, Refusal> {
    let mut state: Map<String, Value> = state.as_object().cloned().unwrap();
    update_in(&mut state, id, &change, &[])?;
    Ok(Value::Object(state))
}

fn one_strip() -> Value {
    json!({
        "ledStrips": [
            { "id": "other", "enabled": false, "transport": null, "future": [1] },
            {
                "id": "desk",
                "name": "Desk",
                "enabled": true,
                "transport": { "kind": "serial", "portName": "COM3", "later": true },
                "hardware": { "chipType": "sk6812-rgbw", "colorOrder": "grb", "dimmer": 3 },
                "layout": calibration_for_tests(),
                "tape": { "leds": 200, "laps": 2, "reel": 7 },
                "future": { "kept": true },
            },
        ],
        "roomMap": { "strips": [] },
    })
}

#[test]
fn a_change_touches_what_it_names_and_keeps_what_this_build_does_not_know() {
    let before = one_strip();
    let mut layout = calibration_for_tests();
    layout["startLocalIndex"] = json!(4);
    layout["drawnWith"] = json!("a newer editor");
    let after = changed(
        &before,
        "desk",
        json!({
            "layout": layout,
            "brand": "adalight",
            "hardware": { "colorOrder": null, "serialBaud": 500_000, "whiteTone": "warm" },
            "tape": { "leds": 180, "laps": null, "ledsPerMeter": 60 },
        }),
    );
    let mut expected = before.clone();
    expected["ledStrips"][1]["layout"] = layout;
    expected["ledStrips"][1]["hardware"] = json!({
        "chipType": "sk6812-rgbw",
        "dimmer": 3,
        "firmwareProfile": "adalight",
        "serialBaud": 500_000,
        "whiteTone": "warm",
    });
    expected["ledStrips"][1]["tape"] = json!({ "leds": 180, "ledsPerMeter": 60, "reel": 7 });
    assert_eq!(after, Ok(expected));

    let back = changed(&before, "desk", json!({ "brand": "lumasync" })).unwrap();
    assert_eq!(
        back["ledStrips"][1]["hardware"]["firmwareProfile"],
        "lumasync-v1"
    );
    let cleared = changed(&before, "desk", json!({ "layout": null, "name": null })).unwrap();
    assert!(cleared["ledStrips"][1].get("layout").is_none());
    assert!(cleared["ledStrips"][1].get("name").is_none());
    assert_eq!(changed(&before, "desk", json!({})), Ok(before));
}
