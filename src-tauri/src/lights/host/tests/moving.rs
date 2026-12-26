//! Lights that are somewhere else than the list has them.

use lights::driver::{Driver, Trouble};

use super::super::asked::with;
use super::fakes::Paired;
use super::*;

/// A light with a key of its own, of a brand that says its name over mDNS alone.
fn panels(home: &Home, id: &str, last: u8, identity: Option<&str>) -> Arc<Hosted> {
    let spec = LightSpec {
        id: id.to_string(),
        identity: identity.map(str::to_string),
        key: Key::held(Secret(format!("of-{id}"))),
        ..home.spec::<Paired>(at(last))
    };
    home.host.start::<Paired>(spec).unwrap()
}

fn lamp(home: &Home, name: &'static str, login: &'static str, last: u8) -> Arc<Mutex<Lamp>> {
    let lamp = home.net.lamp(at(last), Lamp::new(name, last));
    lamp.lock().unwrap().login = login;
    lamp
}

fn searches(home: &Home) -> usize {
    home.net.asked.lock().unwrap().len()
}

/// Two of a kind, lit with 100 and 200.
fn two_lit(home: &Home) -> ([Arc<Mutex<Lamp>>; 2], [Arc<Hosted>; 2]) {
    let lamps = [lamp(home, "a", "of-one", 7), lamp(home, "b", "of-two", 8)];
    let lights = [
        panels(home, "one", 7, Some("A")),
        panels(home, "two", 8, Some("B")),
    ];
    home.wishes(&["one", "two"], Want::Lit);
    lights[0].slot.put(1, &mut picture(100, 2));
    lights[1].slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(3));
    assert_eq!(
        lamps.each_ref().map(|lamp| shows(lamp)),
        [vec![100; 6], vec![200; 6]]
    );
    assert_eq!(searches(home), 0, "each was where the list has it");
    (lamps, lights)
}

#[test]
fn two_panels_that_swap_addresses_find_their_own_keys() {
    // While they are lit, and after the router has cut their power.
    for has_cut in [false, true] {
        let home = Home::new();
        let (lamps, lights) = two_lit(&home);
        if has_cut {
            for lamp in &lamps {
                lamp.lock().unwrap().has_power = false;
            }
            home.clock.run_for(secs(20));
        }
        home.net.swap();
        for lamp in lamps.iter().filter(|_| has_cut) {
            lamp.lock().unwrap().restarts();
        }
        let mut states = Vec::new();
        for _ in 0..60 {
            home.clock.run_for(secs(1));
            states.extend(lights.each_ref().map(|light| light.report().state));
        }
        let refused = State::Blocked(Trouble::NeedsPairing);
        assert!(!states.contains(&refused), "a person would pair again");
        assert_eq!(lights[0].report().moved_to, Some(at(8)));
        lights[0].slot.put(1, &mut picture(110, 2));
        lights[1].slot.put(1, &mut picture(210, 2));
        home.wishes(&["one"], Want::Left(End::PutBack));
        home.clock.run_for(secs(2));
        assert_eq!(shows(&lamps[0]), [7; 6], "cut: {has_cut}");
        assert_eq!(shows(&lamps[1]), [210; 6], "cut: {has_cut}");
    }
}

/// A light is lit, and the router gives it another address without a word.
fn moves_while_it_is_lit<D: Driver>(start: impl FnOnce(&Home) -> Arc<Hosted>) {
    let home = Home::new();
    let lamp = lamp(&home, "a", "of-one", 7);
    let light = start(&home);
    home.wishes(&["one"], Want::Lit);
    light.slot.put(1, &mut picture(100, 2));
    home.clock.run_for(secs(3));
    assert_eq!(shows(&lamp), [100; 6]);
    lamp.lock().unwrap().was_at = Some(at(7));
    home.net.moves(at(30));
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(60));
    assert_eq!(light.report().moved_to, Some(at(30)), "{}", D::CARD.brand);
    assert_eq!(shows(&lamp), [200; 6], "without an Off and on");
    assert_eq!(light.report().state, State::Lit);
}

#[test]
fn a_lit_light_with_a_new_address_is_found_without_an_off_and_on() {
    moves_while_it_is_lit::<Toy>(|home| home.add::<Toy>("one", at(7), Setup::default()));
    moves_while_it_is_lit::<Paired>(|home| panels(home, "one", 7, Some("a")));
}

#[test]
fn a_silent_light_is_looked_for_twice_a_minute_and_no_more() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(100, 2));
    // It has answered: one that never did may only be mute.
    home.clock.run_for(secs(3));
    lamp.lock().unwrap().has_power = false;
    home.clock.run_for(secs(20));
    assert_eq!(light.report().state, State::Silent);
    assert_eq!(searches(&home), 1);
    home.clock.run_for(secs(100));
    assert_eq!(searches(&home), 4);
    // Off, nobody looks for it.
    lamp.lock().unwrap().restarts();
    home.clock.run_for(secs(5));
    assert_eq!(shows(&lamp), [100; 6], "back where it was");
    home.clock.run_for(secs(100));
    assert_eq!(searches(&home), 4);
}

#[test]
fn a_key_that_is_refused_and_a_light_that_is_nowhere_else_has_to_be_paired_again() {
    let home = Home::new();
    let _lamp = lamp(&home, "a", "a new one", 7);
    for (id, identity, asked) in [("one", Some("a"), 1), ("two", None, 1)] {
        let light = panels(&home, id, 7, identity);
        home.wishes(&[id], Want::Lit);
        light.slot.put(1, &mut picture(100, 2));
        home.clock.run_for(secs(10));
        let blocked = State::Blocked(Trouble::NeedsPairing);
        assert_eq!(light.report().state, blocked);
        assert_eq!(
            searches(&home),
            asked,
            "without a name nobody is looked for"
        );
    }
}

#[test]
fn a_light_that_says_its_name_over_mdns_alone_has_it_when_it_is_added() {
    let home = Home::new();
    let probes = |last: u8, identity: Option<&str>| {
        let spec = LightSpec {
            identity: identity.map(str::to_string),
            key: Key::held(Secret("of-one".to_string())),
            ..home.spec::<Paired>(at(last))
        };
        let errand = home.host.probe_by(spec, with::<Paired, _>);
        home.clock.run_for(secs(5));
        errand.waits().unwrap().met.unwrap()
    };
    let one = lamp(&home, "a", "of-one", 7);
    lamp(&home, "b", "of-two", 8);
    assert_eq!(probes(7, None).identity.as_deref(), Some("a"));
    assert_eq!(
        probes(7, None).name,
        Some("n".repeat(40)),
        "as it says itself"
    );
    let searched = searches(&home);
    assert_eq!(probes(7, Some("a")).identity.as_deref(), Some("a"));
    assert_eq!(searches(&home), searched, "it was found by its name");
    // Its record names another address: the neighbour's is not taken for it.
    one.lock().unwrap().was_at = None;
    home.net.moves(at(9));
    let hidden = lamp(&home, "c", "of-one", 7);
    hidden.lock().unwrap().is_nameless = true;
    assert_eq!(probes(7, None).identity, None);
}

#[test]
fn the_end_of_the_app_does_not_wait_for_a_search() {
    let home = Home::new();
    let _lamp = lamp(&home, "a", "a new one", 7);
    let light = panels(&home, "one", 7, Some("a"));
    home.wishes(&["one"], Want::Lit);
    light.slot.put(1, &mut picture(100, 2));
    home.clock.run_for(ms(500));
    assert_eq!(searches(&home), 1);
    light.slot.close(home.clock.now() + secs(3), false);
    home.clock.run_for(ms(10));
    assert_eq!(home.clock.threads(), 0);
}
