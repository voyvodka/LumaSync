//! Lights that are somewhere else than the list has them.

use lights::driver::Driver;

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
