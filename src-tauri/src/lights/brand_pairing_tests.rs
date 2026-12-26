//! A light that gives a key, from the press on its button to the end of the thread that needed the key last, and the
//! light that is given another device.

use super::adding::{adds, code, lamp, rows, searches};
use super::*;
use crate::commands::hue::credential_store::tests::InMemoryStore;
use crate::lights::keys::KeysHandle;
use crate::lights::pairing::pair_light;
use crate::lights::wire::{FoundLight, LightNeeds};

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

fn kept(keys: &InMemoryStore, name: &str) -> Option<String> {
    keys.get(&format!("light:{name}")).unwrap()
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
