//! Looking for lights with no host around it.

use std::sync::{Arc, Mutex};

use lights::driver::{secs, Card, Outcome, Trouble, SIGHT};

use super::super::time::HostTime;
use super::super::way::Seeks;
use super::super::{Air, Asked, Finder, Place, Plug, Plugged, Searching, Sighting, Slot};
use super::clock::Clock;
use super::fakes::at;
use crate::test_wait::wait_until;

const LAMP: &[u8] =
    b"HTTP/1.1 200 OK\r\nLocation: yeelight://192.168.1.9:55443\r\nid: 0xAB\r\n\r\n";

fn string(name: &str) -> Vec<u8> {
    [b"\x09\x01\xa8\xc0OK", name.as_bytes(), b"\0"].concat()
}

/// What `finder` tells, as it comes.
type Heard = Arc<Mutex<Vec<Sighting>>>;

fn keeps() -> (Heard, impl Fn(Sighting) + Send + Sync + 'static) {
    let heard = Heard::default();
    let keeps = Arc::clone(&heard);
    (heard, move |sighting| keeps.lock().unwrap().push(sighting))
}

#[test]
fn a_search_asks_for_the_brands_it_was_given_and_for_no_other() {
    let air = Arc::<Air>::default();
    air.light("twinkly", at(9), &string("Desk"));
    air.light("yeelight", at(9), LAMP);
    let finder = Finder::over(&air);
    assert!(!air.is_heard());
    let (heard, tells) = keeps();
    // Neither a brand of a later build nor one that never answers is asked for.
    let brands = ["twinkly", "of a later build", "skydimo", "ddp"];
    let mut searching: Searching = finder.asks(&brands, Asked::Everybody, tells);
    assert_eq!(air.asked(), [("twinkly", Asked::Everybody)]);
    wait_until("it is heard", || heard.lock().unwrap().len() == 1);
    searching.again();
    assert_eq!(air.asked().len(), 2);
    wait_until("and once more", || heard.lock().unwrap().len() == 2);
    let first = heard.lock().unwrap()[0].clone();
    assert_eq!((first.brand, first.place), ("twinkly", at(9)));
    assert_eq!(first.met.identity.as_deref(), Some("desk"));

    drop(searching);
    assert!(!air.is_heard(), "its sockets are let go of at once");
    wait_until("its thread is over", || Arc::strong_count(&heard) == 1);
}

#[test]
fn an_answer_from_outside_the_network_is_none() {
    let air = Arc::<Air>::default();
    for ip in [[8, 8, 8, 8], [127, 0, 0, 1], [192, 168, 1, 9]] {
        air.light("twinkly", Place::Net(ip.into()), &string("Desk"));
    }
    let (heard, tells) = keeps();
    let _searching = Finder::over(&air).asks(&["twinkly"], Asked::Everybody, tells);
    // They are read in the order they came.
    wait_until("the last one is heard", || {
        heard.lock().unwrap().iter().any(|on| on.place == at(9))
    });
    assert_eq!(heard.lock().unwrap().len(), 1);
}

#[test]
fn a_name_of_64_kilobytes_is_heard_as_forty_characters() {
    let air = Arc::<Air>::default();
    air.light("twinkly", at(9), &string(&"n".repeat(64 * 1024 - 7)));
    let (heard, tells) = keeps();
    let _searching = Finder::over(&air).asks(&["twinkly"], Asked::Everybody, tells);
    wait_until("it is heard", || heard.lock().unwrap().len() == 1);
    let met = heard.lock().unwrap()[0].met.clone();
    assert_eq!(met.name, Some("n".repeat(40)));
    assert_eq!(met.identity, None);
}

/// Who is found at `at(9)`, how long that took, and whom it asked.
fn looks_at(air: &Arc<Air>, brands: &'static [&'static str]) -> (Option<Sighting>, bool) {
    looks_with(Clock::new(), Arc::clone(air) as Arc<dyn Seeks>, brands)
}

fn looks_with(
    clock: Arc<Clock>,
    seeks: Arc<dyn Seeks>,
    brands: &'static [&'static str],
) -> (Option<Sighting>, bool) {
    let finder = Finder {
        time: Arc::clone(&clock) as Arc<dyn HostTime>,
        seeks,
        ..Finder::over(&Arc::default())
    };
    let found = Arc::<Mutex<Option<Sighting>>>::default();
    let tells = Arc::clone(&found);
    clock.counts(true);
    let time = Arc::clone(&clock);
    let looks = std::thread::spawn(move || {
        *tells.lock().unwrap() = finder.at(brands, &at(9));
        let took = time.now();
        time.counts(false);
        took
    });
    clock.run_until(secs(10));
    let took = looks.join().unwrap();
    assert!(took <= 3 * SIGHT, "{took:?}");
    let found = found.lock().unwrap().take();
    (found, took >= 3 * SIGHT)
}

#[test]
fn an_address_is_asked_and_never_a_group_also_when_nobody_is_there() {
    let air = Arc::<Air>::default();
    air.light("twinkly", at(8), &string("Shelf"));
    let (found, waited) = looks_at(&air, &["twinkly", "yeelight"]);
    assert_eq!(found, None);
    assert!(waited, "a lost packet is asked for again");
    let asked = air.asked();
    assert_eq!(asked.len(), 6);
    assert!(asked.iter().all(|(_, to)| *to == Asked::Only(at(9))));
    assert!(!air.is_heard());
}

#[test]
fn a_brand_that_is_known_by_its_name_is_not_asked_for_at_one_address() {
    let air = Arc::<Air>::default();
    let record = b"name=Shapes\nid=AA:BB\nmd=NL42";
    air.light("nanoleaf", at(9), record);
    assert_eq!(looks_at(&air, &["nanoleaf"]).0, None);
    assert!(air.asked().is_empty());
    let (heard, tells) = keeps();
    let _searching = Finder::over(&air).asks(&["nanoleaf"], Asked::Everybody, tells);
    wait_until("it is heard", || heard.lock().unwrap().len() == 1);
    assert_eq!(heard.lock().unwrap()[0].place, at(9));
}

#[test]
fn of_two_brands_at_one_address_the_first_of_the_list_has_it() {
    let air = Arc::<Air>::default();
    air.light("twinkly", at(9), &string("Desk"));
    let (found, waited) = looks_at(&air, &["yeelight", "twinkly"]);
    assert_eq!(found.unwrap().brand, "twinkly", "the only one there is");
    assert!(!waited);
    air.light("yeelight", at(9), LAMP);
    let (found, _) = looks_at(&air, &["yeelight", "twinkly"]);
    assert_eq!(found.unwrap().brand, "yeelight");
}

#[test]
fn an_answer_further_down_the_list_waits_for_a_better_one() {
    struct Late(Arc<Clock>);
    impl Seeks for Late {
        fn search(
            &self,
            card: &'static Card,
            _: &Asked,
            slot: &Arc<Slot>,
        ) -> Outcome<Box<dyn Send>> {
            let slot = Arc::clone(slot);
            match card.brand {
                "twinkly" => slot.see((at(9).ip(), string("Desk"))),
                _ => (self.0).at(SIGHT / 2, move || slot.see((at(9).ip(), LAMP.to_vec()))),
            }
            Ok(Box::new(()))
        }

        fn reaches(&self, _: &Place) -> bool {
            true
        }
    }
    let clock = Clock::new();
    let late = Arc::new(Late(Arc::clone(&clock)));
    let (found, waited) = looks_with(clock, late, &["yeelight", "twinkly"]);
    assert_eq!(found.unwrap().brand, "yeelight");
    assert!(!waited);
}

/// The socket is everybody's: what another question brought is heard here too.
#[test]
fn an_address_is_answered_for_by_nobody_else() {
    struct Crossed;
    impl Seeks for Crossed {
        fn search(&self, _: &'static Card, _: &Asked, slot: &Arc<Slot>) -> Outcome<Box<dyn Send>> {
            slot.see((at(8).ip(), string("Shelf")));
            slot.see((at(9).ip(), string("Desk")));
            Ok(Box::new(()))
        }

        fn reaches(&self, _: &Place) -> bool {
            true
        }
    }
    let finder = Finder {
        time: Clock::new(),
        seeks: Arc::new(Crossed),
        ..Finder::over(&Arc::default())
    };
    let (heard, tells) = keeps();
    let _searching = finder.asks(&["twinkly"], Asked::Only(at(9)), tells);
    wait_until("it is heard", || {
        heard.lock().unwrap().iter().any(|on| on.place == at(9))
    });
    assert_eq!(heard.lock().unwrap().len(), 1);
}

#[test]
fn a_device_on_usb_is_found_in_the_systems_list_with_its_name_and_its_number() {
    let air = Arc::<Air>::default();
    let plug = Plug {
        vid: 0x37FA,
        pid: 0x8202,
        serial: Some("N23101".to_string()),
        location: None,
    };
    air.plugs("strip", plug.clone(), (0xFF00, 1), Some("Screen Mirror"));
    let keyboard = Plug {
        vid: 0x046D,
        ..plug.clone()
    };
    air.plugs("keyboard", keyboard, (1, 6), None);
    let finder = Finder::over(&air);
    let plugged = || finder.plugged("nanoleaf_usb").unwrap();
    let strip = Plugged {
        brand: "nanoleaf_usb",
        place: Place::Hid("strip".to_string()),
        plug,
        name: Some("Screen Mirror".to_string()),
    };
    assert_eq!(plugged(), [strip]);
    assert_eq!(
        finder.plugged("asus"),
        Ok(vec![]),
        "a brand nobody asked for"
    );
    assert_eq!(finder.plugged("twinkly"), Err(Trouble::Unsupported));
    air.unplugs("strip");
    assert_eq!(plugged(), []);
    assert!(air.asked().is_empty(), "nothing went out");
}

#[test]
fn a_board_with_a_driver_of_its_own_is_not_found_a_second_time_as_a_lamp_array() {
    let air = Arc::<Air>::default();
    let plug = |vid, pid| Plug {
        vid,
        pid,
        serial: None,
        location: None,
    };
    let lamp_array = (0x59, 1);
    air.plugs("gigabyte", plug(0x048D, 0x5711), lamp_array, None);
    air.plugs("keyboard", plug(0x0B05, 0x1B00), lamp_array, None);
    let finder = Finder::over(&air);
    let plugged = ["gigabyte", "lamp_array"].map(|brand| finder.plugged(brand).unwrap());
    let plugged = plugged.concat();
    let found: Vec<_> = plugged.iter().map(|on| (on.brand, &on.place)).collect();
    let keyboard = Place::Hid("keyboard".to_string());
    assert_eq!(found, [("lamp_array", &keyboard)]);
}
