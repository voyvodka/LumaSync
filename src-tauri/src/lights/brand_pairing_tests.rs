//! A light that gives a key, from the press on its button to the end of the thread that needed the key last, and the
//! light that is given another device.

use super::adding::{adds, code, lamp, rows, searches};
use super::*;
use crate::commands::hue::credential_store::tests::InMemoryStore;
use crate::commands::secret_store::{CredentialBackend, NoopStore};
use crate::lights::adding::{find_light_at, replace_light};
use crate::lights::commands::forget_brand_row;
use crate::lights::host::KEYS_LOCKED;
use crate::lights::keys::KeysHandle;
use crate::lights::pairing::{pair_light, stop_pairing};
use crate::lights::search::is_noticed_as_over;
use crate::lights::wire::{FoundLight, LightNeeds, LightSettings};

const SHAPES: &str = "nanoleaf:192.168.1.61";
const LINES: &str = "nanoleaf:192.168.1.62";
const TOKEN: &str = "T0kenOfTheShapes";

/// Two Nanoleafs in the network, each with its own name.
fn home(rows: Value) -> (Rig, Arc<Fake>, Arc<InMemoryStore>) {
    let (rig, fake) = rig(&["nanoleaf", "govee"], rows);
    let air = Arc::clone(&rig.app.state::<BrandsHandle>().air);
    for (ip, id) in [("192.168.1.61", "AA:61"), ("192.168.1.62", "AA:62")] {
        let record = format!("Shapes\nid={id}\nmd=NL42\n");
        air.light(
            "nanoleaf",
            Place::Net(ip.parse().unwrap()),
            record.as_bytes(),
        );
    }
    *fake.says.lock().unwrap() = Ok(lamp());
    (rig, fake, Arc::default())
}

/// `home`, whose keychain is the one that comes back.
fn keyed(rows: Value) -> (Rig, Arc<Fake>, Arc<InMemoryStore>) {
    let (rig, fake, keys) = home(rows);
    rig.app
        .manage(KeysHandle(Arc::clone(&keys) as Arc<dyn SecretStore>));
    (rig, fake, keys)
}

fn found(rig: &Rig, id: &str) -> Option<FoundLight> {
    let found = snapshot(&rig.handle()).found;
    found.into_iter().find(|one| one.found_id == id)
}

fn looks(rig: &Rig) {
    searches(rig);
    wait_until("the lights are not found", || found(rig, LINES).is_some());
}

fn pairs(rig: &Rig, found_id: Option<&str>, id: Option<&str>) -> String {
    let own = |id: Option<&str>| id.map(str::to_string);
    let answer = block_on(pair_light(rig.handle(), own(found_id), own(id)));
    let details = answer.status.details.unwrap_or_default();
    format!("{} {details}", answer.status.code).trim().into()
}

fn old_keys(rig: &Rig) -> Value {
    rig.saved("lights").unwrap()["oldKeys"].clone()
}

fn kept(keys: &InMemoryStore, name: &str) -> Option<String> {
    keys.get(&format!("light:{name}")).unwrap()
}

fn panels(key: &str) -> Value {
    json!({ "id": "panels", "brand": "nanoleaf", "address": "192.168.1.61", "keyRef": key, "on": true, "name": "Wall" })
}

#[test]
fn a_found_light_gives_its_key_and_the_key_goes_into_the_keychain_alone() {
    let (rig, fake, keys) = keyed(json!([]));
    looks(&rig);
    let needs = || found(&rig, SHAPES).unwrap().needs;
    assert_eq!(needs(), Some(LightNeeds::Pairing));
    assert_eq!(pairs(&rig, Some(SHAPES), None), "LIGHT_NO_ANSWER Silent");
    *fake.gives.lock().unwrap() = Ok(Secret(TOKEN.into()));
    assert_eq!(pairs(&rig, Some(SHAPES), None), "LIGHT_PAIRED");
    assert_eq!(needs(), None);
    assert_eq!(found(&rig, LINES).unwrap().needs, Some(LightNeeds::Pairing));
    assert_eq!(
        pairs(&rig, Some("nanoleaf:192.168.1.9"), None),
        "LIGHT_GONE"
    );
    assert_eq!(pairs(&rig, None, None), "LIGHT_NOT_FOUND");

    let added = adds(&rig, SHAPES, None, None);
    assert_eq!(code(&added), "LIGHT_ADDED");
    let row = &rows(&rig)[0];
    assert_eq!(row["identity"], json!("aa:61"));
    let name = row["keyRef"].as_str().unwrap();
    assert_eq!(kept(&keys, name).as_deref(), Some(TOKEN));
    // Nowhere else: not in the file, not in what a window hears, not in what a log line can print.
    let spec = &fake.last(&added.light_id.unwrap()).0;
    for said in [
        rig.saved("lights").unwrap().to_string(),
        json!(snapshot(&rig.handle())).to_string(),
        format!("{spec:?} {:?}", fake.asked.lock().unwrap()),
    ] {
        assert!(!said.contains(TOKEN), "{said}");
    }
}

/// A keychain that notes what the file says at the moment it takes a key.
struct Watched {
    app: AppHandle<tauri::test::MockRuntime>,
    keys: InMemoryStore,
    named: Mutex<Vec<bool>>,
}

impl SecretStore for Watched {
    fn set(&self, slot: &str, value: &str) -> Result<(), String> {
        let store = self.app.state::<ShellStateStore>();
        let old = store.with_state(|state| state.map(brand_rows::old_keys).unwrap_or_default());
        let named = old.iter().any(|name| slot == format!("light:{name}"));
        self.named.lock().unwrap().push(named);
        self.keys.set(slot, value)
    }

    fn get(&self, slot: &str) -> Result<Option<String>, String> {
        self.keys.get(slot)
    }

    fn delete(&self, slot: &str) -> Result<(), String> {
        self.keys.delete(slot)
    }

    fn backend(&self) -> CredentialBackend {
        self.keys.backend()
    }
}

/// The app can end between the keychain and the file.
#[test]
fn a_key_has_its_name_in_the_file_before_it_is_in_the_keychain() {
    let (rig, fake, _) = home(json!([panels("old")]));
    let keys = Arc::new(Watched {
        app: rig.handle(),
        keys: InMemoryStore::default(),
        named: Mutex::default(),
    });
    rig.app
        .manage(KeysHandle(Arc::clone(&keys) as Arc<dyn SecretStore>));
    looks(&rig);
    *fake.gives.lock().unwrap() = Ok(Secret(TOKEN.into()));
    assert_eq!(pairs(&rig, None, Some("panels")), "LIGHT_PAIRED");
    assert_eq!(old_keys(&rig), json!(["old"]), "a row has the new one");
    assert_eq!(pairs(&rig, Some(LINES), None), "LIGHT_PAIRED");
    assert_eq!(code(&adds(&rig, LINES, None, None)), "LIGHT_ADDED");
    assert_eq!(old_keys(&rig), json!(["old"]));
    assert_eq!(*keys.named.lock().unwrap(), [true, true]);
    // One that is refused leaves no name behind.
    keys.keys.fail_next_set();
    let refused = pairs(&rig, None, Some("panels"));
    assert_eq!(refused, "LIGHT_SECRET_NOT_SAVED forced failure for test");
    assert_eq!(old_keys(&rig), json!(["old"]));
}

/// A Linux without a keyring. The key may be in the one that comes back.
#[test]
fn without_a_keychain_a_light_is_not_paired_again_and_no_name_is_forgotten() {
    let (rig, fake, _) = home(json!([panels("own")]));
    rig.app.manage(KeysHandle(Arc::new(NoopStore)));
    let answer = crate::lights::keys::key(Arc::new(NoopStore), "own".into()).read();
    assert_eq!(answer, Err(Trouble::Refused(KEYS_LOCKED)));
    let light = fake.last("panels").1;
    let app = rig.handle();
    block_on(forget_brand_row(&app, "panels".into(), Duration::ZERO));
    light.is_gone();
    crate::lights::keys::throw_away_now(&app, &["own".into()]);
    assert_eq!(old_keys(&rig), json!(["own"]));
}

#[test]
fn a_keychain_that_refuses_leaves_no_light_and_a_write_that_fails_no_key() {
    let (rig, fake, keys) = keyed(json!([]));
    looks(&rig);
    *fake.gives.lock().unwrap() = Ok(Secret(TOKEN.into()));
    pairs(&rig, Some(SHAPES), None);
    keys.fail_next_set();
    let refused = adds(&rig, SHAPES, None, None);
    assert_eq!(refused.status.code, "LIGHT_SECRET_NOT_SAVED");
    assert!(rows(&rig).is_empty() && fake.started.lock().unwrap().is_empty());

    // The list fills up while the light is asked.
    let held = fake.holds.lock().unwrap();
    let app = rig.handle();
    let asked = fake.asked.lock().unwrap().len();
    let add = std::thread::spawn(move || {
        block_on(crate::lights::add_light(
            app,
            SHAPES.into(),
            None,
            None,
            None,
        ))
    });
    wait_until("nobody asks the light", || {
        fake.asked.lock().unwrap().len() > asked
    });
    let full: Vec<_> = (0..32)
        .map(|n| json!({ "id": format!("strip-{n}") }))
        .collect();
    rig.seed(json!({ "ledStrips": full }));
    drop(held);
    assert_eq!(code(&add.join().unwrap()), "LIGHT_LIMIT_REACHED");
    assert_eq!(keys.held(), 0);
}

/// The device it had can still be put back with the key it had.
#[test]
fn a_light_in_the_list_gets_a_new_key_and_the_old_one_goes_with_its_thread() {
    let (rig, fake, keys) = keyed(json!([panels("old")]));
    keys.set("light:old", "0ld").unwrap();
    choose(&rig, Solid);
    let before = fake.last("panels").1;
    assert_eq!(pairs(&rig, None, Some("panels")), "LIGHT_NO_ANSWER Silent");
    assert_eq!(row(&rig, 0)["keyRef"], json!("old"));

    *fake.gives.lock().unwrap() = Ok(Secret(TOKEN.into()));
    assert_eq!(pairs(&rig, None, Some("panels")), "LIGHT_PAIRED");
    let now = row(&rig, 0);
    let name = now["keyRef"].as_str().unwrap();
    assert_ne!(name, "old");
    assert_eq!(now["name"], json!("Wall"));
    assert_eq!(kept(&keys, name).as_deref(), Some(TOKEN));
    assert_eq!(fake.starts_of("panels"), 2);
    assert_eq!(want(&rig, "panels"), Some(Want::Lit));
    assert_eq!(
        (old_keys(&rig), kept(&keys, "old")),
        (json!(["old"]), Some("0ld".into()))
    );
    before.is_gone();
    wait_until("the old key is still there", || old_keys(&rig) == json!([]));
    assert_eq!(kept(&keys, "old"), None);
    assert!(kept(&keys, name).is_some());

    assert_eq!(pairs(&rig, None, Some("desk")), "LIGHT_UNSUPPORTED");
    assert_eq!(pairs(&rig, None, Some("nobody")), "LIGHT_NOT_FOUND");
}

#[test]
fn a_forgotten_lights_key_is_deleted_once_the_light_is_put_back() {
    let (rig, fake, keys) = keyed(json!([panels("own")]));
    keys.set("light:own", "0wn").unwrap();
    let light = fake.last("panels").1;
    light.says(|report| report.owes = true);
    let forgotten = block_on(forget_brand_row(
        &rig.handle(),
        "panels".into(),
        Duration::ZERO,
    ));
    assert_eq!(forgotten.code, "LIGHT_FORGET_PARTIAL");
    assert!(kept(&keys, "own").is_some(), "it is put back with it");
    light.is_gone();
    wait_until("the key is still there", || old_keys(&rig) == json!([]));
    assert_eq!(kept(&keys, "own"), None);
}

/// The app ended before a light that was forgotten was put back.
#[test]
fn old_keys_of_an_earlier_run_go_at_the_start_and_none_a_light_still_has() {
    let (rig, _ports) = two_strips();
    rig.app.manage(LightsState::default());
    rig.app.manage(BrandsHandle {
        offered: vec!["nanoleaf"],
        air: Arc::default(),
        networks: Vec::new(),
    });
    let keys = Arc::<InMemoryStore>::default();
    for name in ["gone", "own"] {
        keys.set(&format!("light:{name}"), "key").unwrap();
    }
    rig.app
        .manage(KeysHandle(Arc::clone(&keys) as Arc<dyn SecretStore>));
    rig.seed(json!({ "lights": { "rows": [panels("own")], "oldKeys": ["gone", "own", 7] } }));
    let fake = Box::new(Arc::<Fake>::default());
    begin(&rig.handle(), fake, &Journal::at(nowhere("journal")));
    wait_until("the old key is still there", || {
        old_keys(&rig) == json!(["own", 7])
    });
    assert_eq!(
        (kept(&keys, "gone"), kept(&keys, "own").is_some()),
        (None, true)
    );
}

/// It never answers, so what the user counted on it is all there is to go by.
#[test]
fn a_device_that_says_nothing_has_the_count_that_was_typed_for_it() {
    let strip = json!({
        "id": "strip", "brand": "ddp", "address": "192.168.1.60", "on": true,
        "settings": { "zones": 60, "variant": "drgb" },
    });
    let (rig, fake) = rig(&["ddp"], json!([strip]));
    *fake.says.lock().unwrap() = Ok(Looked::default());
    let said = LightSettings {
        zones: Some(144),
        universe: Some(3),
        ..LightSettings::default()
    };
    let found = find_light_at(
        rig.handle(),
        "192.168.1.61".into(),
        Some("ddp".into()),
        Some(said),
    );
    let found = block_on(found).found_id.expect("it is taken as typed");
    let answer = replace_light(rig.handle(), "strip".into(), found, None, None);
    assert_eq!(code(&block_on(answer)), "LIGHT_REPLACED");
    let now = row(&rig, 0);
    assert_eq!(now["address"], json!("192.168.1.61"));
    assert_eq!(now["settings"], json!({ "zones": 144, "variant": "drgb" }));
    assert_eq!(
        fake.asked.lock().unwrap().last().unwrap().setup.zones,
        Some(144)
    );
    assert_eq!(fake.last("strip").0.setup.zones, Some(144));
}

/// Nobody is there to press it once the page is left.
#[test]
fn a_pairing_ends_with_the_page_and_at_a_word() {
    let (rig, fake, _) = keyed(json!([]));
    looks(&rig);
    let stops = || fake.stops.load(Ordering::SeqCst);
    assert_eq!(stops(), 0);
    block_on(stop_pairing(rig.handle()));
    assert_eq!(stops(), 1);
    crate::lights::search::stop(&rig.handle());
    assert_eq!(stops(), 2);
}

/// The page was left and is back: the one that watched the search before must not end what is under way now.
#[test]
fn the_end_of_an_earlier_search_stops_no_pairing() {
    let (rig, fake, _) = keyed(json!([]));
    let stops = || fake.stops.load(Ordering::SeqCst);
    is_noticed_as_over(&rig.handle(), false);
    assert_eq!(stops(), 0);
    is_noticed_as_over(&rig.handle(), true);
    wait_until("the pairing goes on", || stops() == 1);
}

/// Somebody presses the button of the light that is not in the row any more.
#[test]
fn a_key_that_comes_late_is_not_given_to_another_device() {
    let (rig, fake, keys) = keyed(json!([panels("old")]));
    *fake.gives.lock().unwrap() = Ok(Secret(TOKEN.into()));
    let press = fake.press.lock().unwrap();
    let app = rig.handle();
    let pairing =
        std::thread::spawn(move || block_on(pair_light(app, None, Some("panels".into()))));
    wait_until("nobody asks the light", || {
        !fake.asked.lock().unwrap().is_empty()
    });
    change(&rig, |row| {
        row["address"] = json!("192.168.1.62");
        row["keyRef"] = json!("new");
    });
    drop(press);
    assert_eq!(pairing.join().unwrap().status.code, "LIGHT_PAIR_STOPPED");
    assert_eq!(row(&rig, 0)["keyRef"], json!("new"));
    assert_eq!((old_keys(&rig), keys.held()), (json!([]), 0));
}

#[test]
fn a_light_takes_another_device_of_its_brand_and_keeps_what_the_user_set() {
    let mut wall = panels("old");
    wall["sides"] = json!([{ "side": "left" }]);
    wall["known"] = json!({ "zones": 9 });
    let (rig, fake, keys) = keyed(json!([
        wall,
        { "id": "bars", "brand": "govee", "address": "192.168.1.60", "on": false },
    ]));
    looks(&rig);
    choose(&rig, Solid);
    let replace = |id: &str, found_id: &str| {
        let answer = replace_light(rig.handle(), id.into(), found_id.into(), None, None);
        code(&block_on(answer))
    };
    assert_eq!(replace("bars", LINES), "LIGHT_UNSUPPORTED");
    assert_eq!(replace("desk", LINES), "LIGHT_UNSUPPORTED");
    assert_eq!(replace("panels", SHAPES), "LIGHT_ALREADY_ADDED");
    assert_eq!(replace("panels", "nanoleaf:192.168.1.9"), "LIGHT_GONE");

    *fake.gives.lock().unwrap() = Ok(Secret(TOKEN.into()));
    assert_eq!(pairs(&rig, Some(LINES), None), "LIGHT_PAIRED");
    assert_eq!(replace("panels", LINES), "LIGHT_REPLACED");
    let now = row(&rig, 0);
    assert_eq!(
        (&now["name"], &now["sides"]),
        (&json!("Wall"), &wall["sides"])
    );
    assert_eq!(
        (&now["address"], &now["identity"]),
        (&json!("192.168.1.62"), &json!("aa:62"))
    );
    assert_eq!(now["known"]["zones"], json!(1));
    assert_eq!(
        kept(&keys, now["keyRef"].as_str().unwrap()).as_deref(),
        Some(TOKEN)
    );
    assert_eq!(old_keys(&rig), json!(["old"]));
    assert_eq!((fake.starts_of("panels"), rows(&rig).len()), (2, 2));
    assert_eq!(want(&rig, "panels"), Some(Want::Lit));
}
