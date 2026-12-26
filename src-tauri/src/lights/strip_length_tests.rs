//! A strip with more LEDs than its layout uses: what is past the end is black in whatever lights it, on
//! every strip. Over the real transaction with fake ports.
//! docs/architecture/device-output.md, "Every frame has the length of the strip".

use std::net::UdpSocket;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tauri::async_runtime::block_on;
use tauri::Manager;

use super::commands::{blink_light, update_light};
use super::run_tests::{choose, rig_with, strip, Ports, SECOND};
use super::tests::wled_at;
use crate::commands::led_output::{LedOutputBridge, LedOutputError};
use crate::commands::lighting_mode::outputs::{
    apply_outputs_with, ApplyOutputsRequest, ApplyOutputsResult, LightingOrigin,
};
use crate::commands::lighting_mode::tuning::retune_lighting;
use crate::commands::lighting_mode::{
    start_led_test_pattern, stop_led_test_pattern, LightingModeConfig, LightingModeKind, Rig,
    RigSetup, TEST_PORT,
};
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::shell_state::patch_shell_state;
use crate::test_wait::wait_until;

/// What the layout of `strip` uses.
const LIT: usize = 59;
/// On the strip of each port.
const LEDS: [(&str, usize); 2] = [(TEST_PORT, 180), (SECOND, 90)];

fn layout(leds: usize) -> Value {
    json!({
        "counts": { "top": leds, "right": 0, "bottom": 0, "left": 0 },
        "bottomMissing": 0,
        "cornerOwnership": "horizontal",
        "visualPreset": "subtle",
        "startAnchor": "top-start",
        "direction": "cw",
        "totalLeds": leds,
    })
}

fn with(mut row: Value, field: &str, value: Value) -> Value {
    row[field] = value;
    row
}

/// `desk` and `shelf`, both longer than their layout.
fn two_long_strips(hardware: Value) -> (Rig, Arc<Ports>) {
    let long = |id, (port, leds): (&str, usize)| {
        let row = with(strip(id, port), "tape", json!({ "leds": leds }));
        with(row, "hardware", hardware.clone())
    };
    rig_with(json!([long("desk", LEDS[0]), long("shelf", LEDS[1])]))
}

/// The LEDs of a packet of either framing, each with as many bytes as it has.
fn leds_of(packet: &[u8]) -> Vec<Vec<u8>> {
    let (count, pixels) = if packet.starts_with(b"Ada") {
        let count = usize::from(u16::from_be_bytes([packet[3], packet[4]])) + 1;
        (count, &packet[6..])
    } else {
        let count = usize::from(u16::from_le_bytes([packet[3], packet[4]]));
        (count, &packet[5..packet.len() - 1])
    };
    assert_eq!(pixels.len() % count, 0, "{count} LEDs were announced");
    let leds = pixels.chunks(pixels.len() / count);
    leds.map(<[u8]>::to_vec).collect()
}

/// (LEDs, how many of them from the first on are lit) of a packet.
fn shape(packet: &[u8]) -> (usize, usize) {
    let leds = leds_of(packet);
    let lit = leds
        .iter()
        .rposition(|led| led.iter().any(|byte| *byte > 0));
    (leds.len(), lit.map_or(0, |last| last + 1))
}

/// Every packet since the last look is as long as its strip and dark past the layout, and the newest of
/// each lights the first `lit`. An effect moves, and says nothing of that.
fn check(ports: &Ports, lit: Option<usize>, what: &str) {
    for (port, leds) in LEDS {
        let sent = ports.take(port);
        assert!(!sent.is_empty(), "{what}: nothing went to {port}");
        for packet in &sent {
            let (length, up_to) = shape(packet);
            assert_eq!(length, leds, "{what} on {port}");
            assert!(up_to <= LIT, "{what} on {port} lit LED {up_to}");
        }
        if let Some(lit) = lit {
            assert_eq!(shape(&sent[sent.len() - 1]).1, lit, "{what} on {port}");
        }
    }
}

#[test]
fn whatever_lights_a_strip_is_black_past_its_layout_on_every_strip() {
    for hardware in [
        json!({}),
        json!({ "chipType": "sk6812-rgbw" }),
        json!({ "firmwareProfile": "adalight", "serialBaud": 500_000 }),
    ] {
        let (rig, ports) = two_long_strips(hardware.clone());
        for kind in [
            LightingModeKind::Ambilight,
            LightingModeKind::Solid,
            LightingModeKind::Effect,
        ] {
            assert_eq!(choose(&rig, kind), "OUTPUTS_APPLIED");
            let lit = (kind != LightingModeKind::Effect).then_some(LIT);
            check(&ports, lit, &format!("{kind:?} {hardware}"));
        }

        choose(&rig, LightingModeKind::Solid);
        ports.take(TEST_PORT);
        ports.take(SECOND);
        let red = json!({ "solid": { "r": 255, "g": 0, "b": 0, "brightness": 1.0 } });
        let red = serde_json::from_value(red).unwrap();
        let retuned = block_on(retune_lighting(rig.handle(), red)).unwrap();
        assert_eq!(retuned.status.code, "RETUNE_APPLIED");
        check(&ports, Some(LIT), &format!("a retune {hardware}"));

        let test = json!({
            "pattern": { "kind": "solid", "r": 0, "g": 255, "b": 0 },
            "brightness": 1.0,
            "lights": ["desk", "shelf"],
        });
        let test = serde_json::from_value(test).unwrap();
        let started = block_on(start_led_test_pattern(rig.handle(), test)).unwrap();
        assert_eq!(started.status.code, "LED_TEST_PATTERN_STARTED");
        check(&ports, Some(LIT), &format!("a test {hardware}"));
        block_on(stop_led_test_pattern(rig.handle())).unwrap();

        choose(&rig, LightingModeKind::Off);
        check(&ports, Some(0), &format!("Off {hardware}"));
    }
}

/// Held dark under a blink of the other, and let go of.
#[test]
fn a_strip_a_run_leaves_is_painted_black_to_its_end() {
    let (rig, ports) = two_long_strips(json!({}));
    choose(&rig, LightingModeKind::Solid);
    ports.take(SECOND);
    block_on(blink_light(rig.handle(), "desk".to_string()));
    let sent = ports.take(SECOND);
    assert!(sent.iter().any(|packet| shape(packet) == (90, 0)));

    let off = ApplyOutputsRequest {
        mode: None,
        targets: None,
        lights: Some([("shelf".to_string(), false)].into()),
        origin: LightingOrigin::User,
        scene: None,
    };
    block_on(apply_outputs_with(&rig.handle(), off)).unwrap();
    let sent = ports.take(SECOND);
    assert_eq!(sent.last().map(|packet| shape(packet)), Some((90, 0)));
}

#[test]
fn a_damaged_tape_changes_nothing_of_what_is_sent() {
    for damaged in [
        json!({ "leds": -4 }),
        json!("180"),
        json!({ "leds": 0, "laps": 7 }),
    ] {
        let row = with(strip("desk", TEST_PORT), "tape", damaged);
        let (rig, ports) = rig_with(json!([row, strip("shelf", SECOND)]));
        for kind in [LightingModeKind::Ambilight, LightingModeKind::Solid] {
            assert_eq!(choose(&rig, kind), "OUTPUTS_APPLIED");
            for packet in ports.take(TEST_PORT) {
                assert_eq!(shape(&packet), (LIT, LIT));
            }
        }
    }
}

// ---------------------------------------------------------------------------
// A save of the tape alone
// ---------------------------------------------------------------------------

/// How often the mode was applied for what `save` does, once that has settled.
fn applies_for(rig: &Rig, save: impl FnOnce()) -> usize {
    rig.log.clear();
    save();
    rig.wait_for_the_settings();
    let events = rig.log.events();
    events.iter().filter(|e| e.starts_with("mode:")).count()
}

#[test]
fn a_save_of_the_tape_alone_applies_the_running_mode_once() {
    let tape = |id: &str, change: Value| (id.to_string(), json!({ "tape": change }));
    for kind in [LightingModeKind::Ambilight, LightingModeKind::Solid] {
        let (rig, ports) = rig_with(json!([strip("desk", TEST_PORT), strip("shelf", SECOND)]));
        choose(&rig, kind);
        for ((id, change), applied) in [
            (tape("desk", json!({ "leds": 180 })), 1),
            (tape("shelf", json!({ "leds": 90 })), 1),
            (tape("desk", json!({ "ledsPerMeter": 60 })), 0),
            (tape("shelf", json!({ "ledsPerMeter": 60 })), 0),
            (tape("desk", json!({ "leds": 180 })), 0),
            (tape("desk", json!({ "laps": 2 })), 1),
            (tape("shelf", json!({ "laps": 2 })), 1),
            // It says how much shorter the second lap is.
            (tape("desk", json!({ "ledsPerMeter": 96 })), 1),
        ] {
            let what = format!("{kind:?}: {id} {change}");
            let applies = applies_for(&rig, || {
                let saved = block_on(update_light(rig.handle(), id, change));
                assert_eq!(saved.status.code, "LIGHT_UPDATED");
            });
            assert_eq!(applies, applied, "{what}");
        }
        for (port, leds) in LEDS {
            assert_eq!(ports.take(port).last().map(|p| shape(p)), Some((leds, LIT)));
        }
    }
}

/// As LED Setup writes it: the whole list, by a window.
#[test]
fn a_window_that_saves_the_tape_with_the_list_applies_the_mode_once() {
    let (rig, ports) = rig_with(json!([strip("desk", TEST_PORT), strip("shelf", SECOND)]));
    choose(&rig, LightingModeKind::Ambilight);
    let save = |tape: Value| {
        let row = with(strip("desk", TEST_PORT), "tape", tape);
        let list = json!({ "ledStrips": [row, strip("shelf", SECOND)] });
        let request = serde_json::from_value(json!({ "set": list, "writerId": "main" })).unwrap();
        block_on(patch_shell_state(rig.handle(), request)).unwrap();
    };
    assert_eq!(applies_for(&rig, || save(json!({ "leds": 180 }))), 1);
    ports.take(TEST_PORT);
    wait_until("the longer strip was not sent", || {
        ports.take(TEST_PORT).last().map(|p| shape(p)) == Some((180, LIT))
    });
    assert_eq!(
        applies_for(&rig, || save(json!({ "leds": 180, "later": 1 }))),
        0
    );
}

// ---------------------------------------------------------------------------
// WLED
// ---------------------------------------------------------------------------

/// A device of `leds` in place of the ports, lit in `kind`: the frames it was sent, and the answer.
fn on_a_device(
    leds: u16,
    tape: Value,
    kind: LightingModeKind,
) -> (Vec<(usize, usize)>, ApplyOutputsResult) {
    let device = UdpSocket::bind("127.0.0.1:0").unwrap();
    let port = device.local_addr().unwrap().port();
    let panel = json!({
        "id": "panel",
        "enabled": true,
        "hardware": {},
        "layout": layout(104),
        "tape": tape,
        "transport": { "kind": "wled", "sink": { "ip": "127.0.0.1", "ledCount": leds } },
    });
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        state: json!({ "ledStrips": [panel], "lastOutputTargets": ["usb"] }),
        ..RigSetup::default()
    });
    let mut config = wled_at("127.0.0.1", leds);
    config.port = port;
    rig.app.state::<LocalOutputRegistry>().wled_bound(config);
    let request = ApplyOutputsRequest {
        mode: Some(LightingModeConfig {
            kind,
            ..LightingModeConfig::default()
        }),
        targets: None,
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    };
    let answer = block_on(apply_outputs_with(&rig.handle(), request)).unwrap();
    choose(&rig, LightingModeKind::Off);
    drop(rig);
    // A last datagram, which no light sends.
    UdpSocket::bind("127.0.0.1:0")
        .and_then(|end| end.send_to(&[], ("127.0.0.1", port)))
        .unwrap();
    let mut frames = Vec::new();
    let mut datagram = [0; 2048];
    loop {
        let length = device.recv(&mut datagram).unwrap();
        if length == 0 {
            return (frames, answer);
        }
        // One DDP datagram holds 480 LEDs.
        let leds: Vec<_> = datagram[10..length].chunks(3).collect();
        let lit = leds.iter().rposition(|led| *led != [0; 3]);
        frames.push((leds.len(), lit.map_or(0, |last| last + 1)));
    }
}

#[test]
fn a_device_is_sent_black_to_its_end_and_a_layout_that_is_too_short_is_still_told() {
    let said = |answer: &ApplyOutputsResult| {
        let advisory = answer.outcome.wled_advisory.as_ref();
        advisory.map(|told| (told.frame_led_count, told.sink_led_count))
    };
    for kind in [
        LightingModeKind::Ambilight,
        LightingModeKind::Solid,
        LightingModeKind::Effect,
    ] {
        for (tape, told) in [
            (Value::Null, Some((104, 180))),
            // Taken off the layout by the user, who knows of the rest.
            (json!({ "leds": 180 }), None),
            (json!({ "leds": 150 }), Some((150, 180))),
        ] {
            let (frames, answer) = on_a_device(180, tape.clone(), kind);
            assert_eq!(said(&answer), told, "{kind:?} {tape}");
            // An effect can begin in the dark.
            let lights = kind == LightingModeKind::Effect || frames.contains(&(180, 104));
            assert!(lights, "{kind:?} {tape}: {frames:?}");
            assert_eq!(frames.last(), Some(&(180, 0)), "Off after {kind:?} {tape}");
            let whole = frames.iter().all(|(leds, lit)| *leds == 180 && *lit <= 104);
            assert!(whole, "{kind:?} {tape}: {frames:?}");
        }
    }
}

// ---------------------------------------------------------------------------
// A draft that is not saved
// ---------------------------------------------------------------------------

fn test(rig: &Rig, more: Value) -> String {
    let mut payload = json!({
        "pattern": { "kind": "solid", "r": 0, "g": 255, "b": 0 },
        "brightness": 1.0,
    });
    for (key, value) in more.as_object().unwrap() {
        payload[key] = value.clone();
    }
    let payload = serde_json::from_value(payload).unwrap();
    let answer = block_on(start_led_test_pattern(rig.handle(), payload)).unwrap();
    answer.status.code
}

#[test]
fn a_test_of_an_unsaved_draft_goes_to_the_end_of_the_drafts_strip() {
    let rig = Rig::new(RigSetup {
        calibrated: false,
        ..RigSetup::default()
    });
    let draft = json!({ "ledCalibration": layout(104), "tape": { "leds": 180 } });
    assert_eq!(test(&rig, draft), "LED_TEST_PATTERN_STARTED");
    let packets = rig.log.packets();
    assert!(!packets.is_empty());
    for (_, packet) in packets {
        assert_eq!(shape(&packet), (180, 104));
    }
}

#[test]
fn a_tests_strip_is_the_drafts_where_it_says_one_and_the_saved_one_else() {
    let (rig, ports) = two_long_strips(json!({}));
    let desk = json!(["desk"]);
    for (draft, length) in [
        (
            json!({ "lights": desk, "ledCalibration": layout(104) }),
            180,
        ),
        (
            json!({ "lights": desk, "ledCalibration": layout(104), "tape": { "leds": 150 } }),
            150,
        ),
        // It has none any more.
        (
            json!({ "lights": desk, "ledCalibration": layout(104), "tape": {} }),
            104,
        ),
        // One this build cannot read says as little, and stops no test.
        (
            json!({ "lights": desk, "ledCalibration": layout(104), "tape": { "leds": "many" } }),
            104,
        ),
    ] {
        ports.take(TEST_PORT);
        assert_eq!(test(&rig, draft.clone()), "LED_TEST_PATTERN_STARTED");
        wait_until("the test was not drawn", || {
            ports.take(TEST_PORT).last().map(|p| shape(p)) == Some((length, 104))
        });
        block_on(stop_led_test_pattern(rig.handle())).unwrap();
    }
    // It is for the first strip that is named, and never lent to another: not beside that one, nor in its
    // place while it is away.
    let named = json!({
        "lights": ["desk", "shelf"],
        "ledCalibration": layout(104),
        "tape": { "leds": 150 },
    });
    for away in [false, true] {
        if away {
            let registry = rig.app.state::<LocalOutputRegistry>();
            registry.serial_disconnected(TEST_PORT);
        }
        ports.take(SECOND);
        assert_eq!(test(&rig, named.clone()), "LED_TEST_PATTERN_STARTED");
        let last = ports.take(SECOND).last().map(|packet| shape(packet));
        assert_eq!(last, Some((90, LIT)), "away: {away}");
        block_on(stop_led_test_pattern(rig.handle())).unwrap();
    }
}

// ---------------------------------------------------------------------------
// A total that is simply lowered
// ---------------------------------------------------------------------------

/// The packets by port, in the order they were written.
type Sent = Arc<Mutex<Vec<(String, Vec<u8>)>>>;

struct Writes(String, Sent);

impl std::io::Write for Writes {
    fn write(&mut self, packet: &[u8]) -> std::io::Result<usize> {
        let sent = (self.0.clone(), packet.to_vec());
        self.1.lock().unwrap().push(sent);
        Ok(packet.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// The shapes `port` was sent, over the production writer.
fn over_the_writer(rig: &Rig) -> impl Fn(&str) -> Vec<(usize, usize)> {
    let sent = Sent::default();
    let to = Arc::clone(&sent);
    let ports = move |port: &str| -> Result<Box<dyn std::io::Write + Send>, LedOutputError> {
        Ok(Box::new(Writes(port.to_string(), Arc::clone(&to))))
    };
    let bridge = LedOutputBridge::with_serial_writer_for_tests(ports);
    rig.state().replace_output_bridge_for_tests(bridge);
    move |port| {
        let sent = sent.lock().unwrap();
        let to_it = sent.iter().filter(|(to, _)| to == port);
        to_it.map(|(_, packet)| shape(packet)).collect()
    }
}

#[test]
fn a_layout_that_gets_shorter_leaves_no_old_light_at_its_end() {
    for kind in [LightingModeKind::Ambilight, LightingModeKind::Solid] {
        let (rig, _) = rig_with(json!([strip("desk", TEST_PORT), strip("shelf", SECOND)]));
        let sent = over_the_writer(&rig);
        choose(&rig, kind);
        for (id, port) in [("desk", TEST_PORT), ("shelf", SECOND)] {
            wait_until("it was not lit", || sent(port).contains(&(LIT, LIT)));
            let shorter = json!({ "layout": layout(30) });
            block_on(update_light(rig.handle(), id.to_string(), shorter));
            rig.wait_for_the_settings();
            wait_until("its frames did not get shorter", || {
                sent(port).last() == Some(&(30, 30))
            });
            let sent = sent(port);
            let first_short = sent.iter().position(|one| *one == (30, 30)).unwrap();
            assert_eq!(sent[first_short - 1], (LIT, 30), "{kind:?} {id}");
        }
        choose(&rig, LightingModeKind::Off);
        assert_eq!(sent(TEST_PORT).last(), Some(&(30, 0)));
    }
}
