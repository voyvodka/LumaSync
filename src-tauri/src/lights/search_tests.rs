//! What is found and which light each of it is, and how a search begins, goes on and ends.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::async_runtime::block_on;
use tauri::test::mock_app;
use tauri::Manager;

use super::super::adding::{add_light, find_light_at, start_light_search, stop_light_search};
use super::super::host::{Air, Asked as To, Finder, Place, Sighting};
use super::super::list::{snapshot, LightsState};
use super::super::saved;
use super::super::tests::{listed, wled_at};
use super::super::wire::{FoundLight, LightBrand, LightSearchState, LightSettings};
use super::{
    asked, candidate, BrandsHandle, Candidate, Search, WledBrowseHandle, LASTS, MOST_FOUND,
    NOT_ASKED,
};
use crate::commands::device_connection::SerialPortDescriptor;
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::local_reconnect::WledAskHandle;
use crate::commands::status::CommandStatus;
use crate::commands::wled_discovery::{WledDeviceInfo, WledRound};
use crate::network::mdns::MdnsBrowserError;
use crate::network::own::Network;
use crate::test_wait::wait_until;

const SHELF: &str = "192.168.1.60";
const PANEL: &str = "192.168.1.61";

fn device(ip: &str) -> WledDeviceInfo {
    WledDeviceInfo {
        ip: ip.to_string(),
        mac: None,
        led_count: 94,
        name: Some("Shelf".to_string()),
    }
}

fn round(devices: &[&str]) -> WledRound {
    Ok(devices.iter().map(|ip| device(ip)).collect())
}

fn on_cable(id: &str, port: &str) -> Value {
    json!({ "id": id, "transport": { "kind": "serial", "portName": port } })
}

fn on_wled(id: &str, ip: &str) -> Value {
    json!({ "id": id, "transport": { "kind": "wled", "sink": { "ip": ip, "ledCount": 94 } } })
}

fn bare(id: &str) -> Value {
    json!({ "id": id, "transport": null })
}

/// `address light maybe` of everything found, with a dash for nobody.
fn found(strips: Value, ports: &[(&str, bool)], search: &Search, bound: bool) -> Vec<String> {
    let state = json!({ "ledStrips": strips });
    let registry = LocalOutputRegistry::default();
    let ports: Vec<_> = ports
        .iter()
        .map(|(port, supported)| listed(port, *supported, None))
        .collect();
    registry.ports_listed(&ports);
    if bound {
        registry.wled_bound(wled_at(SHELF, 94));
        let (ip, turn) = registry.wled_probe_target().unwrap();
        registry.wled_reachability(ip, turn, false);
    }
    let saved = saved::read(state.as_object().unwrap());
    let found = search.found(&saved, &registry.facts(), &LightBrand::offered());
    says(found)
}

fn says(found: Vec<FoundLight>) -> Vec<String> {
    let who = |id: Option<String>| id.unwrap_or_else(|| "-".to_string());
    found
        .into_iter()
        .map(|one| {
            let (is, may_be) = (who(one.light_id), who(one.maybe_light_id));
            format!("{} {is} {may_be}", one.address)
        })
        .collect()
}

fn heard(ips: &[&str]) -> Search {
    let mut search = Search::default();
    let turn = search.begin(Instant::now()).unwrap();
    assert!(search.heard(turn, round(ips)));
    search
}

#[test]
fn a_port_is_the_light_on_it_or_perhaps_the_one_that_is_missing() {
    let quiet = Search::default();
    let two = [("COM3", true), ("COM7", true), ("COM9", false)];
    for (strips, says) in [
        (json!([]), ["COM3 - -", "COM7 - -"]),
        (json!([on_cable("a", "COM3")]), ["COM3 a -", "COM7 - -"]),
        // Its cable is out, whether it is switched on or not.
        (
            json!([on_cable("a", "COM3"), on_cable("b", "COM5")]),
            ["COM3 a -", "COM7 - b"],
        ),
        (
            json!([on_cable("a", "COM3"), bare("b")]),
            ["COM3 a -", "COM7 - b"],
        ),
        // Of two it would be a guess.
        (
            json!([on_cable("a", "COM5"), bare("b")]),
            ["COM3 - -", "COM7 - -"],
        ),
        // A device on the network is no cable, and one that LumaSync does not open is there.
        (
            json!([on_wled("a", SHELF), on_cable("b", "COM9")]),
            ["COM3 - -", "COM7 - -"],
        ),
    ] {
        assert_eq!(found(strips.clone(), &two, &quiet, false), says, "{strips}");
    }
}

#[test]
fn a_device_on_the_network_is_perhaps_the_one_that_does_not_answer() {
    let search = heard(&[PANEL]);
    let says = |strips: Value| found(strips, &[], &search, false);
    assert_eq!(says(json!([on_wled("a", PANEL)])), ["192.168.1.61 a -"]);
    // Everybody was asked, and it said nothing.
    assert_eq!(says(json!([on_wled("a", SHELF)])), ["192.168.1.61 - a"]);
    assert_eq!(says(json!([bare("a")])), ["192.168.1.61 - a"]);
    assert_eq!(says(json!([on_cable("a", "COM3")])), ["192.168.1.61 - -"]);

    // One typed address is no search: a light that is off was asked by nobody.
    let mut typed = Search::default();
    typed.answered(device(PANEL));
    let strips = || json!([on_wled("a", SHELF)]);
    assert_eq!(found(strips(), &[], &typed, false), ["192.168.1.61 - -"]);
    assert_eq!(found(strips(), &[], &typed, true), ["192.168.1.61 - a"]);
}

#[test]
fn a_search_goes_on_while_it_is_asked_for_and_ends_with_what_it_found() {
    let now = Instant::now();
    let mut search = Search::default();
    let turn = search.begin(now).unwrap();
    assert_eq!(search.state(), LightSearchState::Searching);
    assert!(search.heard(turn, round(&[SHELF])));
    // Asked again, it goes on as it is.
    assert_eq!(search.begin(now + Duration::from_secs(20)), None);
    assert_eq!(search.state(), LightSearchState::Listening);
    assert!(!search.is_over(now + LASTS));
    assert!(search.is_over(now + Duration::from_secs(20) + LASTS));
    // One that is not heard this time stays, another joins.
    assert!(search.heard(turn, round(&[PANEL])));
    assert_eq!(search.devices.len(), 2);

    search.end();
    assert_eq!(search.state(), LightSearchState::Idle);
    assert!(search.devices.is_empty());
    assert!(!search.heard(turn, round(&[SHELF])));
    assert!(
        search.devices.is_empty(),
        "a round of a search that is over"
    );
}

#[test]
fn a_computer_without_a_search_is_not_asked_again_and_a_failed_one_is() {
    let now = Instant::now();
    let mut search = Search::default();
    let turn = search.begin(now).unwrap();
    assert!(!search.heard(turn, Err(MdnsBrowserError::Unsupported)));
    assert_eq!(search.state(), LightSearchState::Unsupported);
    assert_eq!(search.begin(now), None);

    search.end();
    let turn = search.begin(now).unwrap();
    assert!(!search.heard(turn, Err(MdnsBrowserError::Poisoned)));
    assert_eq!(search.state(), LightSearchState::Failed);
    assert!(search.begin(now).is_some());
    assert_eq!(search.state(), LightSearchState::Searching);
}

#[test]
fn the_search_runs_behind_its_command_and_ends_when_the_page_is_left() {
    let app = mock_app();
    app.manage(LightsState::default());
    // Held until the test has seen that the command does not wait for the round.
    let gate = Arc::new(Mutex::new(()));
    let shut = gate.lock().unwrap();
    let passes = Arc::clone(&gate);
    app.manage(WledBrowseHandle(Arc::new(move || {
        drop(passes.lock());
        round(&[SHELF])
    })));
    let handle = app.handle().clone();
    let begun = block_on(start_light_search(handle.clone()));
    assert_eq!(begun.search, LightSearchState::Searching);
    drop(shut);
    wait_until("nothing was found", || {
        let now = snapshot(&handle);
        now.search == LightSearchState::Listening && now.found.len() == 1
    });

    let left = block_on(stop_light_search(handle.clone()));
    assert_eq!(left.search, LightSearchState::Idle);
    assert!(left.found.is_empty());
}

#[test]
fn a_typed_address_is_asked_and_only_in_the_local_network() {
    let app = mock_app();
    app.manage(LightsState::default());
    let asked = Arc::<Mutex<Vec<String>>>::default();
    let of = Arc::clone(&asked);
    let answers = BTreeMap::from([
        (PANEL, "WLED_DISCOVERY_TIMEOUT"),
        ("192.168.1.2", "WLED_PROTOCOL_MISMATCH"),
    ]);
    app.manage(WledAskHandle(Arc::new(move |ip| {
        of.lock().unwrap().push(ip.to_string());
        match answers.get(ip) {
            Some(code) => Err(CommandStatus::new(code, "test", None)),
            None => Ok(device(ip)),
        }
    })));
    let ask = |address: &str| {
        let brand = Some("wled".to_string());
        block_on(find_light_at(
            app.handle().clone(),
            address.to_string(),
            brand,
            None,
        ))
    };
    for refused in ["", "shelf.local", "8.8.8.8", "127.0.0.1", "192.168.1"] {
        assert_eq!(
            ask(refused).status.code,
            "LIGHT_ADDRESS_INVALID",
            "{refused}"
        );
    }
    assert!(asked.lock().unwrap().is_empty());

    assert_eq!(ask(PANEL).status.code, "LIGHT_NO_ANSWER");
    assert_eq!(ask("192.168.1.2").status.code, "LIGHT_OTHER_DEVICE");
    let found = ask(" 192.168.1.60 ");
    assert_eq!(found.status.code, "LIGHT_FOUND");
    assert_eq!(found.found_id.as_deref(), Some("wled:192.168.1.60"));
    assert_eq!(found.snapshot.found.len(), 1);
    assert_eq!(found.snapshot.found[0].device_zones, Some(94));
    assert_eq!(found.snapshot.search, LightSearchState::Idle);
}

// ---------------------------------------------------------------------------
// The other brands
// ---------------------------------------------------------------------------

const LAMP: &[u8] =
    b"HTTP/1.1 200 OK\r\nLocation: yeelight://192.168.1.9:55443\r\nid: 0xAB\r\nmodel: color4\r\n\r\n";

fn at(ip: &str) -> Place {
    Place::Net(ip.parse().unwrap())
}

/// What a string of Twinkly lights with this name answers.
fn string(name: &str) -> Vec<u8> {
    [b"\x09\x01\xa8\xc0OK", name.as_bytes(), b"\0"].concat()
}

struct Home {
    app: tauri::App<tauri::test::MockRuntime>,
    air: Arc<Air>,
    /// Addresses WLED was asked for at.
    wled: Arc<Mutex<Vec<String>>>,
}

/// With these brands offered. There is no WLED device.
fn home(offered: &[&'static str]) -> Home {
    let app = mock_app();
    let (air, wled) = (Arc::<Air>::default(), Arc::<Mutex<Vec<String>>>::default());
    app.manage(LightsState::default());
    app.manage(BrandsHandle {
        offered: offered.to_vec(),
        air: Arc::clone(&air),
        networks: vec![Network {
            at: "192.168.1.20".parse().unwrap(),
            mask: "255.255.255.0".parse().unwrap(),
        }],
    });
    app.manage(WledBrowseHandle(Arc::new(|| round(&[]))));
    let asked = Arc::clone(&wled);
    app.manage(WledAskHandle(Arc::new(move |ip| {
        asked.lock().unwrap().push(ip.to_string());
        Err(CommandStatus::new("WLED_DISCOVERY_TIMEOUT", "test", None))
    })));
    Home { app, air, wled }
}

impl Home {
    fn finds(&self, ip: &str, brand: Option<&str>, settings: LightSettings) -> String {
        let (app, brand) = (self.app.handle().clone(), brand.map(str::to_string));
        let result = block_on(find_light_at(app, ip.to_string(), brand, Some(settings)));
        let details = result.found_id.or(result.status.details);
        format!("{} {}", result.status.code, details.unwrap_or_default())
    }

    fn found(&self) -> Vec<FoundLight> {
        snapshot(self.app.handle()).found
    }

    fn found_ids(&self) -> Vec<String> {
        self.found().into_iter().map(|one| one.found_id).collect()
    }

    fn turn(&self) -> u64 {
        self.app.state::<LightsState>().search.lock().unwrap().turn
    }
}

const NOTHING_SAID: LightSettings = LightSettings {
    zones: None,
    universe: None,
    variant: None,
};

/// With what the crate offers by now, whatever that is: a light of any other brand is asked by nobody.
#[test]
fn no_packet_leaves_for_a_brand_that_is_off() {
    let offered = LightBrand::offered();
    let names: Vec<&'static str> = offered.iter().map(|brand| brand.name()).collect();
    let home = home(&names);
    block_on(start_light_search(home.app.handle().clone()));
    let every_brand = ::lights::drivers::BRANDS.iter();
    let every_brand = every_brand.map(|brand| brand.card.brand);
    for brand in every_brand.clone() {
        home.finds("192.168.1.9", Some(brand), NOTHING_SAID);
    }
    home.finds("192.168.1.9", None, NOTHING_SAID);
    wait_until("the first round is over", || {
        snapshot(home.app.handle()).search == LightSearchState::Listening
    });
    let expected = asked(&offered);
    wait_until("the offered ones are asked", || {
        let asked = home.air.asked();
        expected
            .iter()
            .all(|brand| asked.contains(&(brand, To::Everybody)))
    });
    let asked = home.air.asked();
    for brand in every_brand.filter(|brand| !expected.contains(brand)) {
        assert!(
            asked.iter().all(|(of, _)| *of != brand),
            "{brand} was asked"
        );
    }
    assert_eq!(asked.is_empty(), expected.is_empty());
}

#[test]
fn a_search_asks_from_its_beginning_to_its_end_and_never_before_or_after() {
    let home = home(&["wled", "twinkly", "yeelight", "ddp", "tpm2"]);
    home.air
        .light("twinkly", at("192.168.1.8"), &string("Tree"));
    home.air.light("yeelight", at("192.168.1.9"), LAMP);
    assert!(home.found().is_empty());
    assert!(home.air.asked().is_empty() && !home.air.is_heard());

    let app = || home.app.handle().clone();
    block_on(start_light_search(app()));
    let turn = home.turn();
    // Asked in the order of the offered ones, and once more a moment later.
    let everybody = |brand| (brand, To::Everybody);
    let round = [everybody("twinkly"), everybody("yeelight")];
    wait_until("the second round never came", || {
        home.air.asked().len() >= 4
    });
    assert_eq!(home.air.asked()[..4], [round.clone(), round].concat());
    wait_until("both were found", || home.found().len() == 2);
    let found = home.found();
    assert_eq!(found[0].found_id, "twinkly:192.168.1.8");
    assert_eq!(found[1].found_id, "yeelight:192.168.1.9");
    assert_eq!(found[1].model.as_deref(), Some("color4"));
    assert_eq!(found[1].brands, [LightBrand::named("yeelight").unwrap()]);

    block_on(stop_light_search(app()));
    assert!(!home.air.is_heard(), "a socket is still there");
    let asked = home.air.asked().len();
    let state = home.app.state::<LightsState>();
    assert!(!state.search.lock().unwrap().asks_again(turn));
    assert_eq!(home.air.asked().len(), asked);
    assert!(home.found().is_empty());
}

/// Thirty seconds after it was asked for last: `is_over`, and then this.
#[test]
fn an_end_lets_go_of_the_sockets_and_of_what_comes_late() {
    let air = Arc::<Air>::default();
    let asks = || Finder::over(&air).asks(&["twinkly"], To::Everybody, |_| {});
    let mut search = Search::default();
    let turn = search.begin(Instant::now()).unwrap();
    assert!(search.asks(turn, asks()));
    assert!(air.is_heard() && search.asks_again(turn));
    search.end();
    assert!(!air.is_heard());
    // The one that was just being begun, and an answer that was on its way.
    assert!(!search.asks(turn, asks()));
    assert!(!air.is_heard());
    assert!(!search.sighted(turn, sighting("twinkly", "192.168.1.9", None)));
    assert!(search.others.is_empty());
}

#[test]
fn an_answer_from_outside_the_network_is_not_found() {
    let home = home(&["twinkly"]);
    for ip in ["8.8.8.8", "127.0.0.1", "100.64.0.3", "192.168.1.9"] {
        home.air.light("twinkly", at(ip), &string("Tree"));
    }
    block_on(start_light_search(home.app.handle().clone()));
    // They are heard in this order.
    wait_until("the last one is there", || !home.found().is_empty());
    assert_eq!(home.found_ids(), ["twinkly:192.168.1.9"]);
    let name = "8.8.8.8";
    assert_eq!(
        home.finds(name, None, NOTHING_SAID),
        "LIGHT_ADDRESS_INVALID "
    );
}

#[test]
fn a_typed_address_is_all_that_is_asked_also_by_the_add_that_follows() {
    let home = home(&["wled", "twinkly", "yeelight"]);
    let (ip, other) = ("192.168.1.9", "192.168.1.10");
    home.air.light("yeelight", at(ip), LAMP);
    home.air
        .light("twinkly", at("192.168.1.8"), &string("Tree"));
    let only = |brand, ip| (brand, To::Only(at(ip)));

    let found = home.finds(ip, None, NOTHING_SAID);
    assert_eq!(found, "LIGHT_FOUND yeelight:192.168.1.9");
    assert_eq!(
        home.air.asked(),
        [only("twinkly", ip), only("yeelight", ip)]
    );
    assert_eq!(home.found_ids(), ["yeelight:192.168.1.9"]);
    let id = "yeelight:192.168.1.9".to_string();
    let added = block_on(add_light(home.app.handle().clone(), id, None, None, None));
    assert_eq!(added.status.code, "LIGHT_NOT_OPENED");
    assert!(home
        .air
        .asked()
        .iter()
        .all(|(_, to)| *to == To::Only(at(ip))));
    assert_eq!(*home.wled.lock().unwrap(), [ip]);

    // Of two the first of the list has it; a named one is asked alone.
    home.air.light("twinkly", at(ip), &string("Desk"));
    assert_eq!(
        home.finds(ip, None, NOTHING_SAID),
        "LIGHT_FOUND twinkly:192.168.1.9"
    );
    let before = home.air.asked().len();
    let named = home.finds(ip, Some("yeelight"), NOTHING_SAID);
    assert_eq!(named, "LIGHT_FOUND yeelight:192.168.1.9");
    assert!(home.air.asked()[before..]
        .iter()
        .all(|(brand, _)| *brand == "yeelight"));
    assert_eq!(home.wled.lock().unwrap().len(), 2);

    let nobody = home.finds(other, None, NOTHING_SAID);
    assert_eq!(nobody, "LIGHT_NO_ANSWER WLED_DISCOVERY_TIMEOUT");
    assert_eq!(
        home.finds(other, Some("twinkly"), NOTHING_SAID),
        "LIGHT_NO_ANSWER "
    );
    for off in ["wiz", "hue", "of a later build"] {
        let answer = home.finds(ip, Some(off), NOTHING_SAID);
        assert_eq!(answer, format!("LIGHT_NO_ANSWER {NOT_ASKED}"), "{off}");
    }
    assert!(!home.air.is_heard());
}

#[test]
fn a_light_that_never_answers_is_named_with_what_it_cannot_say_and_gets_no_packet() {
    let home = home(&["wled", "ddp", "sacn", "yeelight"]);
    let ip = "192.168.1.60";
    let with = |zones, universe| LightSettings {
        zones,
        universe,
        ..NOTHING_SAID
    };
    for (brand, settings, says) in [
        ("ddp", with(None, None), "LIGHT_NEEDS_SETTING zones"),
        ("ddp", with(Some(0), None), "LIGHT_NEEDS_SETTING zones"),
        ("sacn", with(Some(60), None), "LIGHT_NEEDS_SETTING universe"),
        ("ddp", with(Some(60), None), "LIGHT_FOUND ddp:192.168.1.60"),
        (
            "sacn",
            with(Some(90), Some(2)),
            "LIGHT_FOUND sacn:192.168.1.60",
        ),
    ] {
        assert_eq!(home.finds(ip, Some(brand), settings), says);
    }
    assert_eq!(
        home.finds("8.8.8.8", Some("ddp"), with(Some(60), None)),
        "LIGHT_ADDRESS_INVALID "
    );
    let zones: Vec<_> = home.found().iter().map(|one| one.device_zones).collect();
    assert_eq!(zones, [Some(60), Some(90)]);
    assert!(home.air.asked().is_empty() && home.wled.lock().unwrap().is_empty());
}

/// Everybody there would answer it, or act on it.
#[test]
fn an_address_that_is_no_devices_is_refused_before_anything_is_asked() {
    let home = home(&["wled", "yeelight", "ddp"]);
    let said = LightSettings {
        zones: Some(60),
        ..NOTHING_SAID
    };
    for ip in ["192.168.1.255", "192.168.1.0", "255.255.255.255", "0.0.0.0"] {
        for brand in [None, Some("wled"), Some("yeelight"), Some("ddp")] {
            let answer = home.finds(ip, brand, said);
            assert_eq!(answer, "LIGHT_ADDRESS_INVALID ", "{ip} {brand:?}");
        }
    }
    assert!(home.found().is_empty());
    assert!(home.air.asked().is_empty() && home.wled.lock().unwrap().is_empty());
    let near = home.finds("192.168.1.254", Some("ddp"), said);
    assert_eq!(near, "LIGHT_FOUND ddp:192.168.1.254");
}

#[test]
fn what_was_said_with_an_address_is_there_for_the_add() {
    let home = home(&["sacn", "yeelight"]);
    let ip = "192.168.1.9";
    let said = |zones, universe| LightSettings {
        zones,
        universe,
        ..NOTHING_SAID
    };
    let kept = |id: &str| {
        let found = candidate(home.app.handle(), &Default::default(), id, false);
        match found.expect("it is there").0 {
            Candidate::Other(found) => found.said,
            other => panic!("{other:?}"),
        }
    };
    let sacn = "sacn:192.168.1.9";
    home.finds(ip, Some("sacn"), said(Some(90), Some(2)));
    assert_eq!(kept(sacn), said(Some(90), Some(2)));
    home.finds(ip, Some("sacn"), said(Some(60), Some(3)));
    assert_eq!(kept(sacn), said(Some(60), Some(3)));

    // One that answers says it anew in every round.
    home.air.light("yeelight", at(ip), LAMP);
    home.finds(ip, Some("yeelight"), said(Some(30), None));
    let lamp = "yeelight:192.168.1.9";
    assert_eq!(kept(lamp), said(Some(30), None));
    home.finds(ip, Some("yeelight"), NOTHING_SAID);
    assert_eq!(kept(lamp), said(Some(30), None));
    let state = home.app.state::<LightsState>();
    let mut search = state.search.lock().unwrap();
    let turn = search.turn;
    assert!(search.sighted(turn, sighting("yeelight", ip, Some("cd"))));
    assert!(!search.sighted(turn, sighting("yeelight", ip, Some("cd"))));
    drop(search);
    assert_eq!(kept(lamp), said(Some(30), None));
}

fn sighting(brand: &'static str, ip: &str, identity: Option<&str>) -> Sighting {
    Sighting {
        brand,
        place: at(ip),
        met: ::lights::driver::Met {
            identity: identity.map(str::to_string),
            ..Default::default()
        },
    }
}

#[test]
fn sixty_four_of_the_others_are_kept_the_first_that_came_and_each_is_news_once() {
    let mut search = Search::default();
    let turn = search.begin(Instant::now()).unwrap();
    let of = |n: usize| sighting("yeelight", &format!("10.0.0.{n}"), None);
    let news = (1..=70).filter(|n| search.sighted(turn, of(*n))).count();
    assert_eq!(news, MOST_FOUND);
    assert!((1..=70).all(|n| !search.sighted(turn, of(n))));
    // It is another kind of light at one address, and news about one that is there.
    assert!(!search.sighted(turn, sighting("wiz", "10.0.0.1", None)));
    assert!(search.sighted(turn, sighting("yeelight", "10.0.0.1", Some("ab"))));
    // What the user typed joins all the same.
    let typed = ("10.0.0.99".parse().unwrap(), LightBrand::WLED);
    assert!(search.joins(typed, Default::default()));
    assert_eq!(search.others.len(), MOST_FOUND + 1);
}

/// There was no end to them before other brands were looked for.
#[test]
fn every_wled_device_is_found_however_many_there_are() {
    let mut search = Search::default();
    let turn = search.begin(Instant::now()).unwrap();
    let lamps = (1..=70).map(|n| sighting("yeelight", &format!("10.0.0.{n}"), None));
    let kept = lamps.filter(|lamp| search.sighted(turn, lamp.clone()));
    assert_eq!(kept.count(), MOST_FOUND);
    let ips: Vec<String> = (1..=100).map(|n| format!("192.168.1.{n}")).collect();
    let ips: Vec<&str> = ips.iter().map(String::as_str).collect();
    assert!(search.heard(turn, round(&ips)));
    assert_eq!(search.devices.len(), 100);
    // And they take no place from the others.
    let mut search = heard(&ips);
    let turn = search.turn;
    assert!(search.sighted(turn, sighting("yeelight", "10.0.0.1", None)));
}

fn offers(names: &[&str]) -> Vec<LightBrand> {
    let named = names.iter().map(|name| LightBrand::named(name).unwrap());
    named.collect()
}

#[test]
fn what_is_found_is_the_light_with_its_name_or_at_its_address() {
    let row = |id: &str, ip: &str, identity: Option<&str>| json!({ "id": id, "brand": "yeelight", "address": ip, "identity": identity });
    let (here, there) = ("192.168.1.9", "192.168.1.7");
    let known = |ip| json!([row("a", ip, Some("0xAB"))]);
    let named = Some("0xab");
    let on = offers(&["wled", "yeelight", "ddp"]);
    for (rows, identity, offered, says) in [
        (known(here), named, &on, "192.168.1.9 a -"),
        // It moved, and another one has its address.
        (known(there), named, &on, "192.168.1.9 a -"),
        (known(here), Some("0xcd"), &on, "192.168.1.9 - -"),
        // It is known by its name, and what has its address now answered for another brand.
        (
            json!([{ "id": "a", "brand": "wiz", "address": here, "identity": "a8bb50" }]),
            named,
            &offers(&["wled", "yeelight", "wiz"]),
            "192.168.1.9 - -",
        ),
        (
            json!([{ "id": "a", "brand": "wiz", "address": here, "identity": "a8bb50" }]),
            None,
            &offers(&["wled", "yeelight", "wiz"]),
            "192.168.1.9 - -",
        ),
        (json!([row("a", here, None)]), named, &on, "192.168.1.9 a -"),
        // Everybody was asked, and nothing is at its address.
        (
            json!([row("a", there, None)]),
            named,
            &on,
            "192.168.1.9 - a",
        ),
        (
            json!([row("a", there, None), row("b", "192.168.1.6", None)]),
            named,
            &on,
            "192.168.1.9 - -",
        ),
        // It is a light of this build's only once its brand is offered.
        (known(here), named, &offers(&["wled"]), "192.168.1.9 - -"),
        (
            json!([{ "id": "a", "brand": "ddp", "address": here }]),
            named,
            &on,
            "192.168.1.9 a -",
        ),
        (
            json!([{ "id": "a", "brand": "ddp", "address": there }]),
            named,
            &on,
            "192.168.1.9 - -",
        ),
    ] {
        let state = json!({ "lights": { "rows": rows } });
        let mut search = Search::default();
        let turn = search.begin(Instant::now()).unwrap();
        search.sighted(turn, sighting("yeelight", here, identity));
        search.heard(turn, round(&[]));
        let saved = saved::read(state.as_object().unwrap());
        let found = search.found(&saved, &Default::default(), offered);
        assert_eq!(self::says(found), [says], "{rows}");
    }
    // The other way round as well: a strip has what answers for another brand, and a row what WLED found.
    let state = json!({
        "ledStrips": [on_wled("panel", here)],
        "lights": { "rows": [{ "id": "a", "brand": "ddp", "address": SHELF }] },
    });
    let mut search = heard(&[SHELF]);
    let turn = search.turn;
    search.sighted(turn, sighting("yeelight", here, None));
    let saved = saved::read(state.as_object().unwrap());
    let found = search.found(&saved, &Default::default(), &on);
    assert_eq!(
        self::says(found),
        ["192.168.1.60 a -", "192.168.1.9 panel -"]
    );
}

fn port(
    name: &str,
    ids: (u16, u16),
    product: Option<&str>,
    serial: Option<&str>,
) -> SerialPortDescriptor {
    let mut port = listed(name, ids == (0x1A86, 0x7523), product);
    if let Some(usb) = &mut port.usb {
        (usb.vid, usb.pid) = ids;
        usb.serial_number = serial.map(str::to_string);
    }
    port
}

#[test]
fn a_port_has_every_brand_that_can_be_behind_its_ids_and_the_strips_first() {
    let ports = [
        port("COM3", (0x1A86, 0x7523), None, None),
        port("COM4", (0x2E8A, 0x000A), None, None),
        port("COM5", (0x1A86, 0xFE0C), Some("KVM"), None),
        port("COM6", (0x1A86, 0xFE0C), Some("WSB Serial"), None),
    ];
    let registry = LocalOutputRegistry::default();
    registry.ports_listed(&ports);
    let found = |offered: &[&str]| -> Vec<String> {
        let saved = saved::read(&Default::default());
        let found = Search::default().found(&saved, &registry.facts(), &offers(offered));
        let brands = |one: &FoundLight| {
            let brands: Vec<_> = one.brands.iter().map(|brand| brand.name()).collect();
            format!("{} {}", one.address, brands.join(" "))
        };
        found.iter().map(brands).collect()
    };
    let today = ["COM3 lumasync adalight"];
    assert_eq!(found(&["lumasync", "adalight", "wled", "hue"]), today);
    assert_eq!(
        found(&[
            "lumasync",
            "adalight",
            "wled",
            "skydimo",
            "awa",
            "sp616e",
            "robobloq_serial"
        ]),
        [
            "COM3 lumasync adalight skydimo awa sp616e",
            "COM4 awa",
            "COM6 robobloq_serial"
        ]
    );
}

/// Under the name it had there can be another of its kind by now.
#[test]
fn a_controller_without_a_serial_number_is_known_only_in_the_socket_it_was_in() {
    let own = Some("5A7B2210");
    for (serial, was_in, is_in, says) in [
        (None, Some("1-4"), Some("1-4"), "COM4 a -"),
        (None, Some("1-4"), Some("1-2"), "COM4 - a"),
        // Where the system does not say it, the name has to do.
        (None, None, Some("1-2"), "COM4 a -"),
        (None, Some("1-4"), None, "COM4 a -"),
        (None, None, None, "COM4 a -"),
        (Some("0001"), Some("1-4"), Some("1-2"), "COM4 - a"),
        (own, Some("1-4"), Some("1-2"), "COM4 a -"),
    ] {
        let mut plugged = port("COM4", (0x2E8A, 0x000A), None, serial);
        if let Some(usb) = &mut plugged.usb {
            usb.location = is_in.map(str::to_string);
        }
        let usb = json!({ "vid": 0x2E8A, "pid": 0x000A, "serial": serial, "location": was_in });
        let row = json!({ "id": "a", "brand": "awa", "address": "COM4", "usb": usb });
        let state = json!({ "lights": { "rows": [row] } });
        let registry = LocalOutputRegistry::default();
        registry.ports_listed(&[plugged]);
        let saved = saved::read(state.as_object().unwrap());
        let found = Search::default().found(&saved, &registry.facts(), &offers(&["awa"]));
        assert_eq!(self::says(found), [says], "{state}");
    }
}

/// Some makers give every board the same one.
#[test]
fn of_two_boards_with_one_number_only_the_one_at_its_place_is_the_light() {
    let board = |name: &str, socket: Option<&str>| {
        let mut board = port(name, (0x2E8A, 0x000A), None, Some("5A7B2210"));
        if let Some(usb) = &mut board.usb {
            usb.location = socket.map(str::to_string);
        }
        board
    };
    let (own, twin) = (|| board("COM4", Some("1-4")), || board("COM5", Some("1-2")));
    let moved = || board("COM6", Some("1-3"));
    for (plugged, says) in [
        (vec![own(), twin()], vec!["COM4 a -", "COM5 - -"]),
        (vec![twin(), moved()], vec!["COM5 - -", "COM6 - -"]),
        (vec![moved()], vec!["COM6 a -"]),
        (
            vec![board("COM4", None), board("COM5", None)],
            vec!["COM4 a -", "COM5 - -"],
        ),
    ] {
        let usb = json!({ "vid": 0x2E8A, "pid": 0x000A, "serial": "5A7B2210", "location": "1-4" });
        let row = json!({ "id": "a", "brand": "awa", "address": "COM4", "usb": usb });
        let state = json!({ "lights": { "rows": [row] } });
        let registry = LocalOutputRegistry::default();
        registry.ports_listed(&plugged);
        let saved = saved::read(state.as_object().unwrap());
        let found = Search::default().found(&saved, &registry.facts(), &offers(&["awa"]));
        assert_eq!(self::says(found), says);
    }
}

#[test]
fn a_serial_number_tells_a_controller_whatever_its_port_is_called() {
    let own = Some("5A7B2210");
    let kit = |name: &str, serial: Option<&str>| port(name, (0x2E8A, 0x000A), None, serial);
    let row = |port: &str, serial: Option<&str>| json!([{ "id": "a", "brand": "awa", "address": port, "usb": { "vid": 0x2E8A, "pid": 0x000A, "serial": serial } }]);
    for (rows, plugged, says) in [
        (row("COM9", own), kit("COM4", own), "COM4 a -"),
        (row("COM4", own), kit("COM4", Some("5A7B9999")), "COM4 - -"),
        (row("COM4", own), kit("COM4", None), "COM4 - -"),
        (row("COM9", own), kit("COM4", None), "COM4 - -"),
        // Another chip, and one that no row says its chip of.
        (
            row("COM9", None),
            port("COM4", (0x303A, 0x80C2), None, None),
            "COM4 - -",
        ),
        (
            json!([{ "id": "a", "brand": "awa", "address": "COM9" }]),
            kit("COM4", None),
            "COM4 - a",
        ),
        // The one that had none is not one that says its number.
        (row("COM4", None), kit("COM4", own), "COM4 - a"),
        (row("COM4", None), kit("COM4", None), "COM4 a -"),
        // Every board of that maker says this.
        (
            row("COM9", Some("0001")),
            kit("COM4", Some("0001")),
            "COM4 - a",
        ),
        (
            row("COM4", Some("0000000")),
            kit("COM4", Some("0000000")),
            "COM4 a -",
        ),
        (
            row("COM4", None),
            port("COM4", (0x303A, 0x80C2), None, None),
            "COM4 - -",
        ),
    ] {
        let state = json!({ "lights": { "rows": rows } });
        let registry = LocalOutputRegistry::default();
        registry.ports_listed(&[plugged]);
        let saved = saved::read(state.as_object().unwrap());
        let search = Search::default();
        let found = search.found(&saved, &registry.facts(), &offers(&["awa"]));
        assert_eq!(self::says(found), [says], "{rows}");
    }
}
