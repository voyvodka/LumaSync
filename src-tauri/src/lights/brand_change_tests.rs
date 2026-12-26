//! What is set on a light of another brand, the blink and the try that find it, and the report of it.

use super::adding::{lamp, searches};
use super::*;
use crate::commands::led_output::LedColorOrder;
use crate::lights::adding::add_light;
use crate::lights::change::{update_in, Refusal};
use crate::lights::commands::{blink_found, blink_light, retry_light, update_light};
use crate::lights::reporting::report_light;

fn offered(names: &[&str]) -> Vec<LightBrand> {
    let named = names.iter().map(|name| LightBrand::named(name).unwrap());
    named.collect()
}

#[test]
fn a_light_takes_what_its_brand_and_its_shape_can_have() {
    let left = json!([{ "side": "left" }]);
    let both = json!([{ "side": "left" }, { "side": "right", "turned": true }]);
    let layout = serde_json::to_value(calibration_for_tests()).unwrap();
    let bars = json!({ "id": "x", "brand": "govee", "known": { "zones": 12, "shape": "chain", "hasState": true }, "settings": { "later": 1 } });
    let bulb = json!({ "id": "x", "brand": "wiz", "known": { "zones": 1, "shape": "point" } });
    let kit = json!({ "id": "x", "brand": "awa", "settings": { "zones": 1 } });
    let ddp = json!({ "id": "x", "brand": "ddp" });
    let with = |row: &Value, fields: Value| {
        let mut row = row.clone();
        row.as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        row
    };
    // The change of the row, what it comes to, or the field that is refused.
    for (row, change, expected) in [
        (
            &bars,
            json!({ "sides": both }),
            Ok(with(&bars, json!({ "sides": both }))),
        ),
        (
            &bulb,
            json!({ "sides": left }),
            Ok(with(&bulb, json!({ "sides": left }))),
        ),
        (&bars, json!({ "sides": [] }), Ok(bars.clone())),
        (
            &bars,
            json!({ "afterOff": "restore" }),
            Ok(with(&bars, json!({ "afterOff": "restore" }))),
        ),
        (
            &bars,
            json!({ "settings": { "zones": 15, "blend": false } }),
            Ok(with(
                &bars,
                json!({ "settings": { "later": 1, "zones": 15, "blend": false } }),
            )),
        ),
        (
            &ddp,
            json!({ "hardware": { "colorOrder": "grb" }, "settings": { "variant": "drgb" } }),
            Ok(with(
                &ddp,
                json!({ "hardware": { "colorOrder": "grb" }, "settings": { "variant": "drgb" } }),
            )),
        ),
        (
            &kit,
            json!({ "layout": layout }),
            Ok(with(
                &kit,
                json!({ "layout": layout, "settings": { "zones": layout["totalLeds"] } }),
            )),
        ),
        (
            &kit,
            json!({ "layout": layout, "settings": { "zones": 7 } }),
            Ok(with(
                &kit,
                json!({ "layout": layout, "settings": { "zones": 7 } }),
            )),
        ),
        (&bulb, json!({ "sides": both }), Err("sides")),
        (&kit, json!({ "sides": both }), Err("sides")),
        (
            &bars,
            json!({ "sides": [{ "side": "left" }, { "side": "left" }] }),
            Err("sides"),
        ),
        (
            &bars,
            json!({ "sides": [{ "side": "front" }] }),
            Err("sides"),
        ),
        (&bulb, json!({ "layout": layout }), Err("layout")),
        (
            &bars,
            json!({ "layout": layout, "sides": left }),
            Err("sides"),
        ),
        (&bulb, json!({ "afterOff": "restore" }), Err("afterOff")),
        (
            &bars,
            json!({ "hardware": { "colorOrder": "grb" } }),
            Err("hardware.colorOrder"),
        ),
        (
            &bars,
            json!({ "settings": { "universe": 1 } }),
            Err("settings.universe"),
        ),
        (
            &bars,
            json!({ "settings": { "zones": 0 } }),
            Err("settings.zones"),
        ),
        (&bars, json!({ "brand": "wiz" }), Err("brand")),
        (&bars, json!({ "tape": { "leds": 3 } }), Err("tape")),
    ] {
        let mut state = json!({ "lights": { "took": [], "rows": [row] } });
        let state = state.as_object_mut().unwrap();
        let before = state.clone();
        let result = update_in(
            state,
            "x",
            &change,
            &offered(&["govee", "wiz", "awa", "ddp"]),
        );
        match expected {
            Ok(row) => {
                assert_eq!(result, Ok(()), "{change}");
                assert_eq!(state["lights"]["rows"][0], row, "{change}");
            }
            Err(field) => {
                assert_eq!(result, Err(Refusal::Invalid(field.into())), "{change}");
                assert_eq!(*state, before);
            }
        }
    }
}

#[test]
fn of_two_places_the_one_that_is_said_stays() {
    let top = json!([{ "side": "top" }]);
    let row = json!({ "id": "x", "brand": "govee", "layout": calibration_for_tests() });
    let mut state = json!({ "lights": { "took": [], "rows": [row] } });
    let state = state.as_object_mut().unwrap();
    let change = json!({ "sides": top, "layout": null });
    assert_eq!(update_in(state, "x", &change, &offered(&["govee"])), Ok(()));
    let row = &state["lights"]["rows"][0];
    assert_eq!(*row, json!({ "id": "x", "brand": "govee", "sides": top }));
    // Off again in a build that does not drive it, its name is all there is to set.
    let refused = update_in(state, "x", &json!({ "sides": null }), &[]);
    assert_eq!(refused, Err(Refusal::Invalid("sides".into())));
}

/// Until the user sets one it is the light's own, which its page has to show.
#[test]
fn a_light_says_in_which_order_it_takes_its_colours() {
    let strip = json!({ "id": "strip", "brand": "ddp", "address": "192.168.1.61", "settings": { "zones": 4 }, "known": { "colorOrder": "bgr" } });
    let (rig, fake) = rig(&["ddp", "govee"], json!([strip, bars()]));
    let last = snapshot(&rig.handle()).lights;
    let last = last.into_iter().find(|light| light.id == "strip").unwrap();
    let said = last.device.unwrap().color_order;
    assert_eq!(said, Some(LedColorOrder::Bgr), "as it was when it was open");
    let says = |id: &str| {
        let facts = Facts {
            order: [1, 0, 2],
            ..chain(4)
        };
        fake.last(id).1.comes(Some(facts));
        let lights = snapshot(&rig.handle()).lights;
        let light = lights.into_iter().find(|light| light.id == id);
        light.unwrap().device.unwrap().color_order
    };
    assert_eq!(says("strip"), Some(LedColorOrder::Grb));
    assert_eq!(says("bars"), None, "a Govee has none to set");
    let brg = json!({ "hardware": { "colorOrder": "brg" } });
    block_on(update_light(rig.handle(), "strip".into(), brg));
    assert_eq!(says("strip"), None);
}

fn code(status: &crate::commands::status::CommandStatus) -> String {
    let details = status.details.as_deref().unwrap_or_default();
    format!("{} {details}", status.code).trim().into()
}

/// The way through the command: the light is placed anew in what runs, and a name asks nothing of it.
#[test]
fn a_place_reaches_the_light_that_is_lit() {
    let (rig, fake) = rig(&["govee"], json!([bars()]));
    choose(&rig, Solid);
    let update = |change| {
        let answer = block_on(update_light(rig.handle(), "bars".into(), change));
        code(&answer.status)
    };
    let asked = || rig.state().outputs.refreshes_asked_for();
    let before = asked();
    assert_eq!(update(json!({ "name": "Shelf" })), "LIGHT_UPDATED");
    assert_eq!(asked(), before);
    assert_eq!(
        update(json!({ "sides": [{ "side": "left" }] })),
        "LIGHT_UPDATED"
    );
    assert_eq!(asked(), before + 1);
    let area = told(&rig, "bars").unwrap().area;
    assert!(matches!(area, Area::Sides(ref sides) if sides.len() == 1));
    assert_eq!(fake.starts_of("bars"), 1, "its thread goes on");
    assert_eq!(
        update(json!({ "hardware": { "chipType": "x" } })),
        "LIGHT_INVALID hardware.chipType"
    );
}

#[test]
fn a_blink_finds_the_light_with_a_thread_and_says_when_it_is_not_reached() {
    let (rig, fake) = rig(
        &["govee"],
        json!([bars(), { "id": "far", "brand": "wiz", "on": true }]),
    );
    let blink = |id: &str| code(&block_on(blink_light(rig.handle(), id.into())).status);
    assert_eq!(blink("far"), "LIGHT_NOT_REACHED");
    assert_eq!(blink("bars"), "LIGHT_NOT_REACHED Off", "it never opened");
    fake.last("bars").1.says(|report| report.state = State::Lit);
    assert_eq!(blink("bars"), "LIGHT_BLINKED");
}

/// Of two memory sticks of one name each can be told before either is a light.
#[test]
fn a_found_part_blinks_and_is_put_back_before_it_is_a_light() {
    let (rig, fake) = rig(&["asus", "openrgb"], json!([]));
    let air = Arc::clone(&rig.app.state::<BrandsHandle>().air);
    air.light("openrgb", Place::Here, b"");
    searches(&rig);
    let found = || {
        let mut found = snapshot(&rig.handle()).found;
        found.retain(|one| one.found_id.starts_with("openrgb"));
        found
    };
    wait_until("OpenRGB is not found", || found().len() == 1);
    let whole = found()[0].found_id.clone();
    let blink = |id: &str| code(&block_on(blink_found(rig.handle(), id.into())).status);
    assert_eq!(blink(&whole), "LIGHT_UNSUPPORTED", "nobody opened it yet");
    assert_eq!(blink("openrgb:gone"), "LIGHT_NOT_FOUND");

    let stick = |part: u16| Part {
        part,
        identity: Some(format!("stick {part}")),
        name: Some("Memory".into()),
        ..Part::default()
    };
    *fake.parts.lock().unwrap() = vec![stick(0), stick(1)];
    *fake.says.lock().unwrap() = Ok(lamp());
    let add =
        |id: &str| code(&block_on(add_light(rig.handle(), id.into(), None, None, None)).status);
    assert_eq!(add(&whole), "LIGHT_HAS_PARTS");
    let [first, second] = &found()[..] else {
        panic!("both sticks are there")
    };
    assert_eq!(add(&first.found_id), "LIGHT_ADDED");
    assert_eq!(blink(&first.found_id), "LIGHT_UNSUPPORTED", "it is a light");

    // By its own name: its number is another one once the server lists its controllers anew.
    let id = "blink:openrgb:stick 1".to_string();
    let ended = || fake.ended.lock().unwrap().contains(&id);
    let driver = {
        let (fake, id) = (Arc::clone(&fake), id.clone());
        std::thread::spawn(move || {
            wait_until("no thread was started for it", || fake.starts_of(&id) == 1);
            let (spec, light) = fake.last(&id);
            light.says(|report| report.state = State::Lit);
            wait_until("it is not put back", || {
                fake.ended.lock().unwrap().contains(&id)
            });
            let wished = light.wished().unwrap();
            light.is_gone();
            (spec, wished)
        })
    };
    assert_eq!(blink(&second.found_id), "LIGHT_BLINKED");
    let (spec, wished) = driver.join().unwrap();
    assert!(ended());
    assert_eq!((spec.brand.as_str(), spec.setup.part), ("openrgb", 1));
    assert_eq!((wished.want, wished.pressed), (Want::Lit, true));
    let rows = rig.saved("lights").unwrap()["rows"].clone();
    assert_eq!(rows.as_array().unwrap().len(), 1, "nothing is written down");
}

#[test]
fn a_try_presses_a_light_that_should_be_lit_and_asks_one_that_should_not() {
    let (rig, fake) = rig(&["govee"], json!([bars()]));
    let light = fake.last("bars").1;
    let retry = || code(&block_on(retry_light(rig.handle(), "bars".into())).status);
    *fake.says.lock().unwrap() = Ok(lamp());
    assert_eq!(retry(), "LIGHT_RETRYING");
    wait_until("the light is not asked", || {
        fake.asked.lock().unwrap().len() == 1
    });
    assert_ne!(want(&rig, "bars"), Some(Want::Lit));

    choose(&rig, Solid);
    let before = light.wished().unwrap().turn;
    assert_eq!(retry(), "LIGHT_RETRYING");
    wait_until("the light is not pressed", || {
        light
            .wished()
            .is_some_and(|wish| wish.turn > before && wish.pressed)
    });
    assert_eq!(fake.asked.lock().unwrap().len(), 1);
    switches(&rig, "bars", false);
    assert_eq!(retry(), "LIGHT_SWITCHED_OFF");
}

/// Whatever is said of one home, person or device is marked, and none of it comes out.
#[test]
fn a_report_says_what_the_light_is_and_nothing_of_whose_it_is() {
    let bars = json!({
        "id": "ID-MARK", "brand": "govee", "address": "10.77.77.77", "identity": "identity-mark", "name": "Name-Mark",
        "on": true, "keyRef": "key-mark", "usb": { "vid": 1, "pid": 2, "serial": "serial-mark" },
        "known": { "zones": 12, "model": "H6056\u{1f600}<b>", "name": "device-mark", "shape": "chain" },
    });
    let (rig, fake) = rig(&["govee"], json!([bars, { "id": "far", "brand": "wiz" }]));
    let light = fake.last("ID-MARK").1;
    light.says(|report| {
        report.state = State::Opening;
        report.trouble = Some(Trouble::Refused(403));
        report.met = Some(Met {
            identity: Some("identity-mark".into()),
            model: None,
            name: Some("met-mark".into()),
        });
    });
    for at in 0..900 {
        light.notes_for_tests(at);
    }
    let report =
        |id: &str, seen: &str| block_on(report_light(rig.handle(), id.into(), seen.into()));
    let answer = report("ID-MARK", "colours");
    assert_eq!(answer.status.code, "LIGHT_REPORTED");
    let text = answer.text.unwrap();
    for said in [
        "Seen: its colours are wrong",
        "Brand: Govee",
        "Model: H6056b",
        "Shape: chain, zones: 12",
        "State: blocked, reason: fault",
        "Code: REFUSED(403), last trouble: Refused(403)",
        "899 chosen by the user",
    ] {
        assert!(text.contains(said), "{said}: {text}");
    }
    let lower = text.to_lowercase();
    assert!(
        !lower.contains("mark") && !lower.contains("10.77"),
        "{text}"
    );
    assert!(
        text.len() <= 6_000 && text.lines().count() == 8 + 40,
        "{text}"
    );
    let me = rig.saved("lights").unwrap()["me"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(!text.contains(&me));
    assert!(report("ID-MARK", "?")
        .text
        .unwrap()
        .contains("something else"));
    for other in ["desk", "far", "nobody"] {
        let answer = report(other, "dark");
        assert_eq!(
            (answer.status.code.as_str(), answer.text),
            ("LIGHT_NOT_FOUND", None)
        );
    }
}
