//! Every press over every pair of strips and every saved choice, against the rules said once more in other
//! words, and files as older builds left them.

use serde_json::{json, Map, Value};

use super::super::saved::{self, Device};
use super::{choose_outputs, forget_strip, put_back, switch_lights, LightChoice, Switched};
use crate::models::led_strips::{strips_chosen, strips_on};

fn map(state: Value) -> Map<String, Value> {
    state.as_object().cloned().unwrap()
}

fn choice(of: Value) -> LightChoice {
    serde_json::from_value(of).unwrap()
}

fn cable(port: &str) -> Value {
    json!({ "kind": "serial", "portName": port })
}

fn wled(ip: &str) -> Value {
    json!({ "kind": "wled", "sink": { "ip": ip, "ledCount": 60 } })
}

/// Of a build that is not out yet.
fn newer() -> Value {
    json!({ "kind": "matter", "node": 7 })
}

fn row(id: &str, enabled: bool, transport: &Value) -> Value {
    json!({ "id": id, "name": id, "enabled": enabled, "transport": transport, "hardware": {}, "later": [id] })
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

fn kind(transport: &Value) -> Option<&str> {
    transport.get("kind").and_then(Value::as_str)
}

fn is_switchable(transport: &Value) -> bool {
    matches!(kind(transport), Some("serial" | "wled"))
}

/// What the rules say light `id` is after the press, told by the lights it stands beside.
fn wanted(id: &str, was: bool, strips: &[(&str, &Value)], pressed: &LightChoice) -> bool {
    let transport = strips.iter().find(|(name, _)| *name == id).unwrap().1;
    if !is_switchable(transport) {
        return was;
    }
    let is_device = |transport: &Value| kind(transport) == Some("wled");
    let mut asked = strips
        .iter()
        .filter(|(name, transport)| pressed.get(*name) == Some(&true) && is_device(transport));
    // Every light is as it was asked for, but for a second device.
    let other_device = is_device(transport) && asked.next().is_some_and(|(first, _)| *first != id);
    pressed.get(id).copied().unwrap_or(was) && !other_device
}

#[test]
fn what_was_asked_is_what_the_list_says_for_every_pair_of_strips_and_every_press() {
    let transports_a = [cable("COM3"), wled("10.0.0.8"), Value::Null, newer()];
    let transports_b = [cable("COM4"), wled("10.0.0.9"), Value::Null, newer()];
    let targets = [
        None,
        Some(json!([])),
        Some(json!(["usb"])),
        Some(json!(["hue"])),
        Some(json!(["usb", "hue"])),
    ];
    let words = [None, Some(true), Some(false)];
    let mut presses = 0;
    for a in &transports_a {
        for b in &transports_b {
            for enabled in 0..4 {
                for targets in &targets {
                    for press in 0..27 {
                        let mut pressed = LightChoice::new();
                        for (at, id) in ["a", "b", HUE].into_iter().enumerate() {
                            if let Some(word) = words[press / 3_usize.pow(at as u32) % 3] {
                                pressed.insert(id.to_string(), word);
                            }
                        }
                        let mut state = paired(json!({
                            "ledStrips": [row("a", enabled & 1 != 0, a), row("b", enabled & 2 != 0, b)],
                            "roomMap": { "untouched": true },
                        }));
                        if let Some(targets) = targets {
                            state["lastOutputTargets"] = targets.clone();
                        }
                        let before = map(state);
                        let mut after = before.clone();
                        let switched = switch_lights(&mut after, &pressed, &[]);
                        presses += 1;
                        // Like an id no light has: this build drives neither.
                        let mut strange =
                            [("a", a), ("b", b)].into_iter().filter(|(id, device)| {
                                pressed.contains_key(*id) && kind(device) == Some("matter")
                            });
                        if let Some((id, _)) = strange.next() {
                            assert_eq!(switched, Err(id.to_string()));
                            assert_eq!(after, before);
                            continue;
                        }
                        let switched = switched.unwrap();

                        let case = format!("{} pressed {pressed:?}", Value::Object(before.clone()));
                        let was = |id: &str| on(&before).contains(&id.to_string());
                        let is = |id: &str| on(&after).contains(&id.to_string());
                        let strips = [("a", a), ("b", b)];
                        for (id, _) in strips {
                            assert_eq!(
                                is(id),
                                wanted(id, was(id), &strips, &pressed),
                                "{id}: {case}"
                            );
                        }
                        let hue = pressed.get(HUE).copied().unwrap_or(was(HUE));
                        assert_eq!(is(HUE), hue, "{case}");

                        // The two keys say the same, so nobody has to guess at them later.
                        let names_strips = after["lastOutputTargets"]
                            .as_array()
                            .unwrap()
                            .contains(&json!("usb"));
                        assert_eq!(names_strips, is("a") || is("b"), "{case}");
                        assert_eq!(strips_chosen(&after), names_strips, "{case}");
                        for (at, (id, transport)) in strips.into_iter().enumerate() {
                            if !transport.is_null() {
                                assert_eq!(
                                    after["ledStrips"][at]["enabled"],
                                    json!(is(id)),
                                    "{case}"
                                );
                            }
                        }

                        // Nothing else moved.
                        let mut rest = after.clone();
                        rest["ledStrips"][0]["enabled"] = before["ledStrips"][0]["enabled"].clone();
                        rest["ledStrips"][1]["enabled"] = before["ledStrips"][1]["enabled"].clone();
                        match before.get("lastOutputTargets") {
                            Some(targets) => rest["lastOutputTargets"] = targets.clone(),
                            None => drop(rest.remove("lastOutputTargets")),
                        }
                        assert_eq!(rest, before, "{case}");

                        // Who is to be connected, and who let go of.
                        let told = |devices: &[Device], ids: &dyn Fn(&str) -> bool| {
                            let named = strips
                                .iter()
                                .filter(|(id, transport)| ids(id) && is_switchable(transport));
                            assert_eq!(devices.len(), named.count(), "{switched:?}: {case}");
                        };
                        let moved = |id: &str| was(id) != is(id) || pressed.contains_key(id);
                        told(&switched.on, &|id| moved(id) && is(id));
                        told(&switched.off, &|id| moved(id) && !is(id));

                        // The same press once more changes nothing.
                        let mut again = after.clone();
                        switch_lights(&mut again, &pressed, &[]).unwrap();
                        assert_eq!(again, after, "{case}");
                    }
                }
            }
        }
    }
    assert_eq!(presses, 4 * 4 * 4 * 5 * 27);
}

#[test]
fn a_choice_that_names_a_light_without_a_driver_changes_nothing() {
    let before = map(json!({
        "ledStrips": [row("a", true, &cable("COM3")), row("matter", true, &newer())],
        "lights": { "took": [], "rows": [{ "id": "bars", "brand": "govee" }, { "id": "wall", "brand": "hologram" }] },
    }));
    // Hue is a light once it is paired.
    for stranger in ["attic", HUE, "matter", "bars", "wall"] {
        let mut state = before.clone();
        let refused = switch_lights(
            &mut state,
            &choice(json!({ "a": false, stranger: true })),
            &[],
        );
        assert_eq!(refused, Err(stranger.to_string()));
        assert_eq!(state, before);
    }
}

#[test]
fn a_wled_device_comes_on_beside_three_cables_and_another_one_in_its_place() {
    let ports = ["COM3", "COM4", "COM5"];
    let mut rows: Vec<Value> = ports.map(|port| row(port, true, &cable(port))).to_vec();
    for (leds, row) in rows.iter_mut().enumerate() {
        row["layout"] = json!({ "totalLeds": leds + 40 });
    }
    rows.push(row("panel", false, &wled("10.0.0.9")));
    rows.push(row("door", false, &wled("10.0.0.8")));
    let mut state = map(json!({ "ledStrips": rows, "lastOutputTargets": ["usb"] }));
    let kept = |state: &Map<String, Value>| {
        let mut rows = state["ledStrips"].clone();
        for row in rows.as_array_mut().unwrap() {
            row.as_object_mut().unwrap().remove("enabled");
        }
        rows
    };
    let before = kept(&state);

    let device = |ip: &str| Device::Wled {
        ip: ip.into(),
        zones: Some(60),
    };
    let first = switch_lights(&mut state, &choice(json!({ "panel": true })), &[]).unwrap();
    assert_eq!(on(&state), ["COM3", "COM4", "COM5", "panel"]);
    assert_eq!((first.on, first.off), (vec![device("10.0.0.9")], vec![]));

    let second = switch_lights(&mut state, &choice(json!({ "door": true })), &[]).unwrap();
    assert_eq!(on(&state), ["COM3", "COM4", "COM5", "door"]);
    assert_eq!(second.off, [device("10.0.0.9")]);

    // A cable takes nobody's place.
    switch_lights(&mut state, &choice(json!({ "COM4": false })), &[]).unwrap();
    switch_lights(&mut state, &choice(json!({ "COM4": true })), &[]).unwrap();
    assert_eq!(on(&state), ["COM3", "COM4", "COM5", "door"]);
    assert_eq!(kept(&state), before);
}

/// Two rows of a file edited by hand.
#[test]
fn a_port_another_light_is_on_too_is_not_let_go_of() {
    let twins = json!([
        row("a", true, &cable("COM3")),
        row("b", true, &cable("COM3"))
    ]);
    let mut state = map(json!({ "ledStrips": twins }));
    let one = switch_lights(&mut state, &choice(json!({ "a": false })), &[]).unwrap();
    assert_eq!(one, Switched::default());
    let both = switch_lights(&mut state, &choice(json!({ "b": false })), &[]).unwrap();
    assert_eq!(both.off, [Device::Serial("COM3".into())]);
}

// ---------------------------------------------------------------------------
// The choice by output, and older files
// ---------------------------------------------------------------------------

fn names(of: &[&str]) -> Vec<String> {
    of.iter().map(|name| name.to_string()).collect()
}

/// What a window sent and saved until now stays what it saves, byte for byte.
#[test]
fn a_choice_of_outputs_is_saved_as_it_was() {
    let strips = json!([
        row("a", true, &cable("COM3")),
        row("b", false, &cable("COM4"))
    ]);
    for from in [&["usb"][..], &["usb", "hue"], &["hue"], &[]] {
        for to in [&["usb"][..], &["usb", "hue"], &["hue"], &[]] {
            let before = map(paired(
                json!({ "ledStrips": strips, "lastOutputTargets": from }),
            ));
            let mut state = before.clone();
            let switched = choose_outputs(&mut state, &names(to));
            let mut expected = before.clone();
            expected.insert("lastOutputTargets".into(), json!(to));
            assert_eq!(state, expected, "{from:?} to {to:?}");
            let lit = |of: &[&str]| of.contains(&"usb");
            let a = vec![Device::Serial("COM3".into())];
            let expected = Switched {
                on: if lit(to) && !lit(from) {
                    a.clone()
                } else {
                    Vec::new()
                },
                off: if lit(from) && !lit(to) { a } else { Vec::new() },
            };
            assert_eq!(switched, expected, "{from:?} to {to:?}");
        }
    }
}

/// Every strip was switched off one by one, and the window turns on the output.
#[test]
fn the_output_of_the_strips_brings_one_back_where_none_was_left_on() {
    let bare = row("bare", true, &Value::Null);
    let strips = json!([
        bare,
        row("a", false, &cable("COM3")),
        row("b", false, &cable("COM4"))
    ]);
    let mut state = map(json!({ "ledStrips": strips, "lastOutputTargets": [] }));
    let switched = choose_outputs(&mut state, &names(&["usb"]));
    assert_eq!(on(&state), ["a"]);
    assert_eq!(switched.on, [Device::Serial("COM3".into())]);
}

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

/// Without a list of strips `[]` is what a refused port left behind, so a window that turns its strip off
/// has to leave more than that.
#[test]
fn a_strip_turned_off_by_its_output_stays_off_in_a_file_that_had_no_strips_yet() {
    let mut state = map(json!({ "lastSuccessfulPort": "COM3", "lastOutputTargets": ["usb"] }));
    let switched = choose_outputs(&mut state, &[]);
    assert!(on(&state).is_empty());
    assert_eq!(switched.off, [Device::Serial("COM3".into())]);

    // Where the file says it already, nothing is added to it.
    let mut state = map(paired(
        json!({ "lastSuccessfulPort": "COM3", "lastOutputTargets": ["usb"] }),
    ));
    choose_outputs(&mut state, &names(&["hue"]));
    assert_eq!(on(&state), [HUE]);
    assert!(state.get("ledStrips").is_none());
}

#[test]
fn a_hue_only_file_gets_no_strips_from_a_press() {
    let mut state = map(paired(json!({ "lastOutputTargets": ["hue"] })));
    switch_lights(&mut state, &choice(json!({ "hue": false })), &[]).unwrap();
    assert!(on(&state).is_empty() && state.get("ledStrips").is_none());
}

// ---------------------------------------------------------------------------
// Forget
// ---------------------------------------------------------------------------

#[test]
fn a_forgotten_strip_switches_no_other_on() {
    for (on_too, targets, left) in [
        (false, json!(["usb", "hue"]), json!(["hue"])),
        (true, json!(["usb", "hue"]), json!(["usb", "hue"])),
        (false, json!(["hue"]), json!(["hue"])),
    ] {
        let strips = json!([
            row("a", true, &cable("COM3")),
            row("b", on_too, &cable("COM4"))
        ]);
        let before = map(json!({ "ledStrips": strips, "lastOutputTargets": targets }));
        let mut state = before.clone();
        let forgotten = forget_strip(&mut state, "a").unwrap();
        assert_eq!(state["ledStrips"], json!([strips[1]]));
        assert_eq!(state["lastOutputTargets"], left);

        assert!(put_back(&mut state, forgotten));
        assert_eq!(state, before);
    }
}
