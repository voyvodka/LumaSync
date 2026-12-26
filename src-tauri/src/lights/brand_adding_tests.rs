//! A light of another brand is found, asked how it is, saved and lit, and forgotten again.

use super::*;
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::lights::adding::{add_light, find_light_at, start_light_search};
use crate::lights::commands::{forget_brand_row, forget_light};
use crate::lights::search::WledBrowseHandle;
use crate::lights::wire::{
    FoundLight, LightDeviceResult, LightPartKind, LightSettings, LightVariant,
};
use ::lights::driver::PartKind;

const LAMP: &str = "192.168.1.9";
const LAMP_SAYS: &[u8] =
    b"HTTP/1.1 200 OK\r\nLocation: yeelight://192.168.1.9:55443\r\nid: 0xAB\r\nmodel: color4\r\n\r\n";

fn zones(zones: u16) -> Option<LightSettings> {
    Some(LightSettings {
        zones: Some(zones),
        ..LightSettings::default()
    })
}

/// By its address, as the page asks for it.
fn find(app: &AppHandle<tauri::test::MockRuntime>, brand: &str) -> String {
    let air = Arc::clone(&app.state::<BrandsHandle>().air);
    air.light("yeelight", Place::Net(LAMP.parse().unwrap()), LAMP_SAYS);
    let found = block_on(find_light_at(
        app.clone(),
        LAMP.into(),
        Some(brand.into()),
        zones(60),
    ));
    found.found_id.expect("it is there")
}

pub(super) fn adds(
    rig: &Rig,
    id: &str,
    brand: Option<&str>,
    said: Option<LightSettings>,
) -> LightDeviceResult {
    let brand = brand.map(str::to_string);
    block_on(add_light(rig.handle(), id.into(), brand, said, None))
}

pub(super) fn code(result: &LightDeviceResult) -> String {
    let details = result.status.details.as_deref().unwrap_or_default();
    format!("{} {details}", result.status.code).trim().into()
}

pub(super) fn rows(rig: &Rig) -> Vec<Value> {
    let lights = rig.saved("lights").unwrap();
    lights["rows"].as_array().unwrap().clone()
}

/// What a lamp answers that has a state to go back to.
pub(super) fn lamp() -> Looked {
    Looked {
        met: Some(Met {
            identity: None,
            model: Some("color4".into()),
            name: Some("Bedside".into()),
        }),
        facts: Some(Arc::new(Facts {
            shape: Shape::Point,
            to_scale: false,
            pace: Pace::CAREFUL,
            order: [0, 1, 2],
        })),
        has_state: Some(true),
        ..Looked::default()
    }
}

fn is_plug_of(brand: &str) -> (Plug, (u16, u16)) {
    let id = hid_id(brand);
    let plug = Plug {
        vid: id.vid.unwrap(),
        pid: id.pid.unwrap(),
        serial: None,
        location: None,
    };
    (plug, id.usage.unwrap_or_default())
}

/// The first row names this installation too, and the thread is that name's from the beginning.
#[test]
fn an_added_light_is_saved_with_what_it_said_and_lit_by_what_runs() {
    for kind in [Solid, Off] {
        let (rig, fake) = rig(&["yeelight"], json!([]));
        rig.seed(json!({ "lights": null }));
        *fake.says.lock().unwrap() = Ok(lamp());
        choose(&rig, kind);
        let id = find(&rig.handle(), "yeelight");
        let added = adds(&rig, &id, None, None);
        assert_eq!(code(&added), "LIGHT_ADDED");

        let light = added.light_id.unwrap();
        let [row] = &rows(&rig)[..] else {
            panic!("one light is there")
        };
        let expected = json!({
            "id": light, "brand": "yeelight", "address": LAMP, "identity": "0xab", "on": true,
            "known": { "model": "color4", "name": "Bedside", "zones": 1, "shape": "point", "hasState": true },
        });
        assert_eq!(*row, expected);
        let (spec, thread) = fake.last(&light);
        let me = uuid::Uuid::from_bytes(spec.setup.me).simple().to_string();
        assert_eq!(rig.saved("lights").unwrap()["me"], json!(me));
        assert_eq!(fake.starts_of(&light), 1);
        let asked = fake.asked.lock().unwrap();
        assert_eq!(asked.len(), 1, "it is asked once, and with its own name");
        assert_eq!(asked[0].identity.as_deref(), Some("0xab"));

        let wished = thread.wished().expect("no thread is left without a word");
        let lit = kind == Solid;
        assert_eq!(wished.want == Want::Lit, lit, "{kind:?}: {wished:?}");
        assert_eq!(wished.pressed, lit);
        assert_eq!(thread.given().is_some(), lit, "its colour came with it");
        drop(asked);
        assert_eq!(code(&adds(&rig, &id, None, None)), "LIGHT_ALREADY_ADDED");
    }
}

#[test]
fn what_keeps_a_light_from_being_added_is_said_and_nothing_is_saved() {
    use ::lights::driver::UserStep;
    let (rig, fake) = rig(&["yeelight", "ddp"], json!([]));
    let id = find(&rig.handle(), "yeelight");
    let stranger = Looked {
        stranger: true,
        ..lamp()
    };
    for (says, wanted, reason) in [
        (Err(Trouble::Silent), "LIGHT_NOT_OPENED Silent", "noAnswer"),
        (
            Err(Trouble::NeedsUser(UserStep::AllowLocalControl)),
            "LIGHT_NOT_OPENED NeedsUser(AllowLocalControl)",
            "allowLocalControl",
        ),
        (
            Err(Trouble::Refused(7)),
            "LIGHT_NOT_OPENED REFUSED(7)",
            "fault",
        ),
        (Ok(stranger), "LIGHT_NOT_OPENED", "otherDevice"),
    ] {
        *fake.says.lock().unwrap() = says;
        let answer = adds(&rig, &id, None, None);
        assert_eq!(code(&answer), wanted);
        assert_eq!(json!(answer.reason), json!(reason));
    }
    assert!(rows(&rig).is_empty() && fake.started.lock().unwrap().is_empty());
    assert_eq!(
        code(&adds(&rig, "yeelight:192.168.1.7", None, None)),
        "LIGHT_GONE"
    );

    // Its address was typed with the number of its zones, and that is said for it.
    *fake.says.lock().unwrap() = Ok(Looked::default());
    let typed = find(&rig.handle(), "ddp");
    assert_eq!(code(&adds(&rig, &typed, None, None)), "LIGHT_ADDED");
    assert_eq!(rows(&rig)[0]["settings"], json!({ "zones": 60 }));
    // It is asked by whom the file says we are, as its thread will be.
    let asked = fake.asked.lock().unwrap();
    let ours = uuid::Uuid::parse_str(ME).unwrap().into_bytes();
    assert!(asked.iter().all(|spec| spec.setup.me == ours));
}

/// Two windows, or an impatient hand: the second one waits, and finds the light in the list.
#[test]
fn of_two_adds_at_once_one_asks_the_light_and_both_name_it() {
    let (rig, fake) = rig(&["yeelight"], json!([]));
    *fake.says.lock().unwrap() = Ok(lamp());
    let id = find(&rig.handle(), "yeelight");
    let held = fake.holds.lock().unwrap();
    let adds: Vec<_> = (0..2)
        .map(|_| {
            let (app, id) = (rig.handle(), id.clone());
            std::thread::spawn(move || block_on(add_light(app, id, None, None, None)))
        })
        .collect();
    wait_until("nobody asks the light", || {
        !fake.asked.lock().unwrap().is_empty()
    });
    // The second one stands behind the first by now, or asks the light beside it.
    let waits = || {
        rig.app
            .state::<LightsState>()
            .waits_to_add
            .load(Ordering::SeqCst)
    };
    let asked = || fake.asked.lock().unwrap().len();
    wait_until("the second add is not there", || {
        waits() == 1 || asked() == 2
    });
    assert_eq!(asked(), 1);
    drop(held);
    let answers = adds.into_iter().map(|add| add.join().unwrap());
    let (mut codes, ids): (Vec<_>, Vec<_>) = answers
        .map(|answer| (code(&answer), answer.light_id))
        .unzip();
    codes.sort();
    assert_eq!(codes, ["LIGHT_ADDED", "LIGHT_ALREADY_ADDED"]);
    assert!(ids[0].is_some() && ids[0] == ids[1]);
    assert_eq!(fake.asked.lock().unwrap().len(), 1);
    assert_eq!(rows(&rig).len(), 1);
}

/// A strip is added beside it, by a way that waits for nothing here.
#[test]
fn a_list_that_fills_up_while_a_light_is_asked_takes_it_no_more() {
    let (rig, fake) = rig(&["yeelight"], json!([]));
    *fake.says.lock().unwrap() = Ok(lamp());
    let id = find(&rig.handle(), "yeelight");
    let held = fake.holds.lock().unwrap();
    let app = rig.handle();
    let add = std::thread::spawn(move || block_on(add_light(app, id, None, None, None)));
    wait_until("nobody asks the light", || {
        !fake.asked.lock().unwrap().is_empty()
    });
    let full: Vec<_> = (0..32)
        .map(|n| json!({ "id": format!("strip-{n}") }))
        .collect();
    rig.seed(json!({ "ledStrips": full }));
    drop(held);
    assert_eq!(code(&add.join().unwrap()), "LIGHT_LIMIT_REACHED");
    assert!(rows(&rig).is_empty() && fake.started.lock().unwrap().is_empty());
}

#[test]
fn a_write_that_fails_leaves_no_row_and_no_thread() {
    let app = tauri::test::mock_app();
    // A file where the folder of the settings should be.
    let no_folder = std::env::current_exe().unwrap().join("shell-state.json");
    app.manage(ShellStateStore::new(no_folder));
    app.manage(LocalOutputRegistry::default());
    app.manage(LightsState::default());
    app.manage(LightingRuntimeState::default());
    app.manage(BrandsHandle {
        offered: vec!["yeelight"],
        air: Arc::default(),
        networks: Vec::new(),
    });
    let fake = Arc::<Fake>::default();
    begin(
        app.handle(),
        Box::new(Arc::clone(&fake)),
        &Journal::at(nowhere("journal")),
    );
    let id = find(app.handle(), "yeelight");
    let added = block_on(add_light(app.handle().clone(), id, None, None, None));
    assert_eq!(added.status.code, "LIGHT_NOT_SAVED");
    assert!(added.snapshot.lights.is_empty() && added.light_id.is_none());
    assert!(fake.started.lock().unwrap().is_empty());
}

/// A label printer has these ids too: only the user can say what is there.
#[test]
fn a_kit_is_named_with_what_it_cannot_say_before_anything_is_asked() {
    let (rig, fake) = rig(&["awa", "sp616e"], json!([]));
    let mut port = crate::lights::listed_for_tests("COM77");
    let usb = port.usb.as_mut().unwrap();
    let mut ids = ::lights::drivers::BRANDS.iter();
    let ids = ids.find_map(|brand| match brand.card.seek {
        Seek::Serial([id, ..]) if brand.card.brand == "sp616e" => Some(id),
        _ => None,
    });
    let id = ids.unwrap();
    (usb.vid, usb.pid) = (id.vid, id.pid);
    usb.product = id.product.map(str::to_string);
    port.is_supported = false;
    let registry = rig.app.state::<LocalOutputRegistry>();
    registry.ports_listed(&[port]);
    let add = |brand, said| code(&adds(&rig, "usb:COM77", brand, said));
    assert_eq!(add(None, zones(40)), "LIGHT_NEEDS_SETTING brand");
    assert_eq!(add(Some("lumasync"), None), "LIGHT_NEEDS_SETTING brand");
    assert_eq!(add(Some("awa"), None), "LIGHT_NEEDS_SETTING zones");
    assert!(fake.asked.lock().unwrap().is_empty());
    assert_eq!(add(Some("awa"), zones(40)), "LIGHT_ADDED");
    let row = &rows(&rig)[0];
    assert_eq!(row["settings"], json!({ "zones": 40 }));
    assert_eq!(
        (&row["address"], &row["usb"]["vid"]),
        (&json!("COM77"), &json!(id.vid))
    );
}

fn found(rig: &Rig) -> Vec<FoundLight> {
    let mut found = snapshot(&rig.handle()).found;
    found.retain(|one| one.found_id.starts_with("asus") || one.found_id.starts_with("nano"));
    found
}

pub(super) fn searches(rig: &Rig) {
    rig.app
        .manage(WledBrowseHandle(Arc::new(|| Ok(Vec::new()))));
    block_on(start_light_search(rig.handle()));
}

#[test]
fn a_board_with_headers_is_found_by_the_search_and_each_header_is_a_light() {
    let (rig, fake) = rig(&["asus"], json!([]));
    let (plug, usage) = is_plug_of("asus");
    let air = Arc::clone(&rig.app.state::<BrandsHandle>().air);
    air.plugs("hid-1", plug, usage, Some("AURA"));
    assert!(found(&rig).is_empty(), "nobody looks yet");
    searches(&rig);
    wait_until("the board is not found", || found(&rig).len() == 1);
    let [board] = &found(&rig)[..] else {
        panic!("one board")
    };
    assert_eq!((board.address.as_str(), board.part), ("", None));

    let header = |part, name: &str| Part {
        part,
        name: Some(name.into()),
        ..Part::default()
    };
    *fake.parts.lock().unwrap() = vec![header(0, "Header 1"), header(1, "Header 2")];
    *fake.says.lock().unwrap() = Ok(lamp());
    assert_eq!(
        code(&adds(&rig, &board.found_id, None, None)),
        "LIGHT_HAS_PARTS"
    );
    assert!(rows(&rig).is_empty());
    let parts = found(&rig);
    let named: Vec<_> = parts
        .iter()
        .map(|one| (one.part, one.device_name.as_deref()))
        .collect();
    assert_eq!(
        named,
        [(Some(0), Some("Header 1")), (Some(1), Some("Header 2"))]
    );

    let added = adds(&rig, &parts[1].found_id, None, None);
    let id = added.light_id.clone().expect("the second is a light");
    assert_eq!(fake.last(&id).0.setup.part, 1);
    let is_a_light: Vec<_> = found(&rig).into_iter().map(|one| one.light_id).collect();
    assert_eq!(is_a_light, [None, Some(id.clone())]);
    assert_eq!(
        code(&adds(&rig, &parts[1].found_id, None, None)),
        "LIGHT_ALREADY_ADDED"
    );
    assert_eq!(
        code(&adds(&rig, &parts[0].found_id, None, None)),
        "LIGHT_ADDED"
    );

    // What the whole board is called is not what its header is.
    let row = |id: &str| {
        let rows = snapshot(&rig.handle()).lights;
        rows.into_iter().find(|row| row.id == id).unwrap()
    };
    fake.last(&id).1.says(|report| report.met = lamp().met);
    locked(&rig.app.state::<Roster>().pace).last = None;
    learn(&rig.handle());
    assert_eq!(row(&id).device_name.as_deref(), Some("Header 2"));
    assert_eq!(rows(&rig)[0]["known"]["name"], json!("Header 2"));
    assert_eq!(row(&id).address, None);
}

/// Nothing says before that it has no other, and then it is the light itself.
#[test]
fn a_board_with_one_header_is_the_light_once_it_was_added() {
    let (rig, fake) = rig(&["asus"], json!([]));
    let (plug, usage) = is_plug_of("asus");
    let air = Arc::clone(&rig.app.state::<BrandsHandle>().air);
    air.plugs("hid-1", plug, usage, Some("AURA"));
    searches(&rig);
    wait_until("the board is not found", || found(&rig).len() == 1);
    let id = found(&rig)[0].found_id.clone();
    *fake.parts.lock().unwrap() = vec![Part::default()];
    *fake.says.lock().unwrap() = Ok(lamp());
    let light = adds(&rig, &id, None, None).light_id;
    assert!(light.is_some());
    let [board] = &found(&rig)[..] else {
        panic!("one board")
    };
    assert_eq!((&board.found_id, &board.light_id), (&id, &light));
    assert_eq!(rows(&rig)[0]["known"]["name"], json!("AURA"));
    assert_eq!(
        (board.part, board.device_name.as_deref()),
        (None, Some("AURA"))
    );

    // Another search knows nothing of its parts, and the light is asked no second time.
    let looks = fake.asked.lock().unwrap().len();
    crate::lights::search::stop(&rig.handle());
    block_on(start_light_search(rig.handle()));
    wait_until("the board is not found", || found(&rig).len() == 1);
    let again = adds(&rig, &id, None, None);
    assert_eq!(
        (code(&again), again.light_id),
        ("LIGHT_ALREADY_ADDED".into(), light)
    );
    assert_eq!(
        fake.asked.lock().unwrap().len(),
        looks + 1,
        "for its parts alone"
    );
}

/// OpenRGB found one controller, and later a second.
#[test]
fn a_controller_that_appears_after_the_add_can_be_added_in_the_same_search() {
    let (rig, fake) = rig(&["openrgb"], json!([]));
    let air = Arc::clone(&rig.app.state::<BrandsHandle>().air);
    air.light("openrgb", Place::Here, b"");
    let found = || {
        let mut found = snapshot(&rig.handle()).found;
        found.retain(|one| one.found_id.starts_with("openrgb"));
        found
    };
    searches(&rig);
    wait_until("OpenRGB is not found", || found().len() == 1);
    let id = found()[0].found_id.clone();
    let controller = |part, name: &str| Part {
        part,
        identity: Some(name.to_lowercase()),
        name: Some(name.into()),
        kind: (name == "Mouse").then_some(PartKind::Mouse),
    };
    *fake.parts.lock().unwrap() = vec![controller(0, "Keyboard")];
    *fake.says.lock().unwrap() = Ok(lamp());
    let keyboard = adds(&rig, &id, None, None).light_id;
    assert!(keyboard.is_some());
    assert_eq!(code(&adds(&rig, &id, None, None)), "LIGHT_ALREADY_ADDED");

    // It takes the first place in the list.
    *fake.parts.lock().unwrap() = vec![controller(0, "Mouse"), controller(1, "Keyboard")];
    assert_eq!(code(&adds(&rig, &id, None, None)), "LIGHT_HAS_PARTS");
    let parts = found();
    let lights: Vec<_> = parts.iter().map(|one| one.light_id.clone()).collect();
    assert_eq!(lights, [None, keyboard]);
    assert_eq!(
        code(&adds(&rig, &parts[0].found_id, None, None)),
        "LIGHT_ADDED"
    );
    assert_eq!(rows(&rig).len(), 2);
    let kinds: Vec<_> = parts.iter().map(|one| one.part_kind).collect();
    let mouse = Some(LightPartKind::Mouse);
    assert_eq!(kinds, [mouse, None]);
    let lights = snapshot(&rig.handle()).lights;
    let devices = lights.into_iter().filter_map(|light| light.device);
    let said: Vec<_> = devices.map(|on| (on.called, on.part_kind)).collect();
    assert_eq!(said, [("Keyboard".into(), None), ("Mouse".into(), mouse)]);
}

/// Of one that is typed nobody else says what it runs, and the user knows it by that.
#[test]
fn a_controller_is_sent_and_called_what_the_user_said_it_runs() {
    let (rig, fake) = rig(&["ddp"], json!([]));
    let facts = Facts {
        order: [1, 0, 2],
        ..chain(60)
    };
    *fake.says.lock().unwrap() = Ok(Looked {
        facts: Some(Arc::new(facts)),
        ..Looked::default()
    });
    let typed = [
        ("192.168.1.61", Some(LightVariant::Drgb)),
        ("192.168.1.62", Some(LightVariant::Tasmota)),
        ("192.168.1.63", None),
    ];
    for (address, variant) in typed {
        let said = LightSettings {
            variant,
            ..zones(60).unwrap()
        };
        let found = find_light_at(rig.handle(), address.into(), Some("ddp".into()), Some(said));
        let id = block_on(found).found_id.expect("it is taken as typed");
        assert_eq!(code(&adds(&rig, &id, None, None)), "LIGHT_ADDED");
        let sent = fake.asked.lock().unwrap().last().unwrap().setup.variant;
        let older = (variant == Some(LightVariant::Drgb)).then_some(Variant::Drgb);
        assert_eq!(sent, older, "{variant:?}");
    }
    let lights = snapshot(&rig.handle()).lights;
    let called = lights
        .into_iter()
        .filter_map(|light| Some(light.device?.called));
    let called: Vec<_> = called.collect();
    assert_eq!(called, ["ESPHome", "Tasmota", "DDP"]);
    assert_eq!(rows(&rig)[0]["known"]["colorOrder"], json!("grb"));
}

/// Its path is another one after each plug, and it is the same light.
#[test]
fn a_hid_light_that_was_added_is_known_again_where_it_is_plugged_in_next() {
    let (rig, fake) = rig(&["nanoleaf_usb"], json!([]));
    let (plug, usage) = is_plug_of("nanoleaf_usb");
    let air = Arc::clone(&rig.app.state::<BrandsHandle>().air);
    air.plugs("hid-1", plug.clone(), usage, None);
    searches(&rig);
    wait_until("the strip is not found", || found(&rig).len() == 1);
    *fake.says.lock().unwrap() = Ok(lamp());
    let id = adds(&rig, &found(&rig)[0].found_id, None, None).light_id;
    assert!(id.is_some());
    air.unplugs("hid-1");
    air.plugs("hid-2", plug, usage, None);
    crate::lights::search::stop(&rig.handle());
    assert!(found(&rig).is_empty());
    block_on(start_light_search(rig.handle()));
    wait_until("the strip is not found", || found(&rig).len() == 1);
    let again = &found(&rig)[0];
    assert!(again.found_id.ends_with("hid-2"));
    assert_eq!(again.light_id, id);
}

#[test]
fn the_mode_ends_with_the_last_light_that_is_forgotten() {
    let (rig, fake) = rig(&["govee"], json!([bars()]));
    for strip in ["desk", "shelf"] {
        switches(&rig, strip, false);
    }
    choose(&rig, Solid);
    assert_eq!(want(&rig, "bars"), Some(Want::Lit));
    let light = fake.last("bars").1;
    let forgotten = block_on(forget_brand_row(
        &rig.handle(),
        "bars".into(),
        Duration::ZERO,
    ));
    assert_eq!(
        forgotten.code, "LIGHT_FORGOTTEN",
        "it shows nothing of ours"
    );
    assert_eq!(*fake.ended.lock().unwrap(), ["bars"]);
    assert_eq!(rig.state().snapshot.read().mode.kind, Off);
    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], json!("off"));
    // How it is left is the host's to say from here on.
    assert_eq!(light.wished().map(|wish| wish.want), Some(Want::Lit));
}

#[test]
fn a_light_that_is_still_being_put_back_is_out_of_the_list_and_said_to_be() {
    let (rig, fake) = rig(&["govee"], json!([bars()]));
    choose(&rig, Solid);
    fake.last("bars").1.says(|report| report.owes = true);
    let id = || "bars".to_string();
    let partial = block_on(forget_brand_row(&rig.handle(), id(), Duration::ZERO));
    assert_eq!(partial.code, "LIGHT_FORGET_PARTIAL");
    assert_eq!(partial.details.as_deref(), Some("light"));
    assert!(rows(&rig).is_empty() && told(&rig, "bars").is_none());
    assert_eq!(
        rig.state().snapshot.read().mode.kind,
        Solid,
        "the strips go on"
    );
    let again = block_on(forget_light(rig.handle(), id()));
    assert_eq!(again.status.code, "LIGHT_NOT_FOUND");
}
