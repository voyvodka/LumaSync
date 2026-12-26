//! Lights that are only asked something: how they are, their parts, a login. And what a light needs a
//! login for.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use lights::driver::{Driver, Outcome, Trouble, UserStep};

use super::super::asked::with;
use super::fakes::{Apart, Paired, SignsOut};
use super::*;
use crate::test_wait::{wait_until, FAR_OFF};

const SILENT: Trouble = Trouble::Silent;

/// How the light at `place` is, and what that costs in time.
fn probed<D: Driver>(home: &Home, place: Place) -> Outcome<Looked> {
    let spec = home.spec::<D>(place);
    let errand = home.host.probe_by(spec, with::<D, _>);
    home.clock.run_for(secs(20));
    errand.waits()
}

#[test]
fn a_probe_leaves_a_light_as_it_was() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let looked = probed::<Toy>(&home, at(7)).unwrap();
    assert!(!looked.stranger);
    let met = looked.met.unwrap();
    assert_eq!(met.identity.as_deref(), Some("a"));
    assert_eq!(met.name, Some("n".repeat(40)));
    assert_eq!(looked.facts.unwrap().shape.zones(), 2);
    assert_eq!((looked.counts.len(), looked.has_state), (64, Some(true)));
    let lamp = lamp.lock().unwrap();
    assert_eq!(lamp.got.len(), 1, "one question and nothing else");
    assert_eq!((lamp.colour, lamp.streams), (9, false));
    assert_eq!(home.clock.threads(), 0);
    assert!(home.host.light("not one yet").is_none());
}

#[test]
fn a_probe_says_when_another_device_is_there() {
    let home = Home::new();
    home.net.lamp(at(7), Lamp::new("b", 9));
    let spec = LightSpec {
        identity: Some("A".to_string()),
        ..home.spec::<Toy>(at(7))
    };
    let errand = home.host.probe_by(spec, with::<Toy, _>);
    home.clock.run_for(secs(1));
    let looked = errand.waits().unwrap();
    assert!(looked.stranger);
    assert_eq!(looked.met.unwrap().identity.as_deref(), Some("b"));
}

/// Only the firewall can say that it is the firewall: whoever else keeps the answers looks the same.
#[test]
fn a_light_that_is_kept_out_by_the_firewall_says_so_and_comes_once_it_is_let_in() {
    const LET_IN: Trouble = Trouble::NeedsUser(UserStep::AllowInFirewall);
    for (is_the_firewall, says) in [(true, LET_IN), (false, Trouble::Unheard)] {
        let home = Home::new();
        home.net.lamp(at(7), Lamp::new("a", 9));
        *home.net.kept.lock().unwrap() = Some(is_the_firewall);
        assert_eq!(probed::<Apart>(&home, at(7)), Err(says));

        let light = home.add::<Apart>("lamp", at(7), Setup::default());
        home.wishes(&["lamp"], Want::Lit);
        light.slot.put(1, &mut picture(200, 2));
        // Long enough that its next try is far off.
        home.clock.run_for(secs(600));
        assert_eq!(light.report().trouble, Some(says));
        *home.net.kept.lock().unwrap() = None;
        home.clock
            .run_for(secs(if is_the_firewall { 4 } else { 120 }));
        assert_eq!(light.report().state, State::Lit, "nobody pressed anything");
        assert_eq!(light.report().trouble, None);
    }

    // With nothing running it is only asked how it is, and what was wrong then goes as well.
    for wish in [None, Some(Want::Left(End::Dark))] {
        let home = Home::new();
        home.net.lamp(at(7), Lamp::new("a", 9));
        *home.net.kept.lock().unwrap() = Some(true);
        let light = home.add::<Apart>("lamp", at(7), Setup::default());
        if let Some(want) = wish {
            home.wishes(&["lamp"], want);
        }
        assert_eq!(probed::<Apart>(&home, at(7)), Err(LET_IN));
        assert_eq!(light.report().trouble, Some(LET_IN), "{wish:?}");
        *home.net.kept.lock().unwrap() = None;
        home.clock.run_for(secs(4));
        assert_eq!(light.report().trouble, None, "{wish:?}");
    }
}

#[test]
fn a_probe_of_nobody_is_silent_and_one_of_a_later_brand_unsupported() {
    let home = Home::new();
    assert_eq!(probed::<Toy>(&home, at(7)), Err(SILENT));
    let errand = home.host.probe(home.spec::<Toy>(at(7)));
    home.clock.run_for(secs(1));
    assert_eq!(errand.waits(), Err(Trouble::Unsupported));
    let errand: Errand<Secret> =
        (home.host).pair(home.spec::<Toy>(at(7)), home.host.begins_pairing());
    home.clock.run_for(secs(1));
    assert_eq!(errand.waits(), Err(Trouble::Unsupported));
}

#[test]
fn nobody_is_signed_out_to_see_whether_a_light_is_there() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let looked = probed::<SignsOut>(&home, at(7)).unwrap();
    assert_eq!(looked.met.unwrap().identity.as_deref(), Some("a"));
    assert!(looked.facts.is_none(), "that comes with its first picture");

    // Nor when it is in the list and off.
    let light = home.add::<SignsOut>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Left(End::PutBack));
    home.clock.run_for(secs(1));
    assert!(probed::<SignsOut>(&home, at(7)).is_ok());
    assert_eq!(light.report().met.unwrap().identity.as_deref(), Some("a"));
    assert_eq!(lamp.lock().unwrap().heard(b's'), 0);
}

#[test]
fn a_driver_that_breaks_answers_whoever_asked() {
    let home = Home::new();
    home.net.lamp(at(7), Lamp::new("a", 9));
    let broken = || Setup {
        model: Some("broken".to_string()),
        ..Setup::default()
    };
    let spec = LightSpec {
        setup: broken(),
        ..home.spec::<Toy>(at(7))
    };
    let errand = home.host.probe_by(spec.clone(), with::<Toy, _>);
    home.clock.run_for(secs(1));
    assert_eq!(errand.waits(), Err(Trouble::Garbled("driver")));

    let light = home.add::<Toy>("lamp", at(7), broken());
    home.wishes(&["lamp"], Want::Left(End::PutBack));
    let errand = home.host.probe_by(spec, with::<Toy, _>);
    home.clock.run_for(secs(1));
    assert_eq!(errand.waits(), Err(Trouble::Garbled("driver")));
    assert!(light.report().crashed && light.is_over());
    let (tells, told) = std::sync::mpsc::channel();
    let late = move |looked| tells.send(looked).unwrap();
    light.slot.ask_look(Box::new(late));
    let told = told.recv_timeout(FAR_OFF);
    assert_eq!(told, Ok(Err(Trouble::Cancelled)));
}

#[test]
fn try_again_on_a_kit_after_an_off_answers_from_its_own_thread() {
    let (home, lamp, light) = a_lit_kit();
    let place = || Place::Port("kit".to_string());
    let opened = || home.net.opened.lock().unwrap().len();
    // While it is lit nothing is asked of it.
    let got = lamp.lock().unwrap().heard(b'?');
    assert_eq!(probed::<Kit>(&home, place()).unwrap().counts.len(), 64);
    assert_eq!(lamp.lock().unwrap().heard(b'?'), got);

    home.wishes(&["kit"], Want::Left(End::Dark));
    home.clock.run_for(secs(1));
    let before = opened();
    assert!(probed::<Kit>(&home, place()).is_ok(), "its port is in use");
    assert_eq!(lamp.lock().unwrap().heard(b'?'), got + 1);
    assert_eq!(opened(), before, "another open resets the board");

    // Out and in again meanwhile, and then out for good.
    lamp.lock().unwrap().pulled += 1;
    assert!(probed::<Kit>(&home, place()).is_ok());
    lamp.lock().unwrap().is_out = true;
    lamp.lock().unwrap().pulled += 1;
    assert_eq!(probed::<Kit>(&home, place()), Err(Trouble::Gone));
    assert_eq!(light.report().trouble, Some(Trouble::Gone));
    lamp.lock().unwrap().is_out = false;
    home.wishes(&["kit"], Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [200; 6]);
}

#[test]
fn a_probe_that_fails_while_the_light_is_off_does_not_keep_it_off() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    lamp.lock().unwrap().login = "another";
    let secret = Secret("t0k3n".to_string());
    let spec = LightSpec {
        id: "lamp".to_string(),
        key: Key::held(secret),
        ..home.spec::<Paired>(at(7))
    };
    let light = home.host.start::<Paired>(spec).unwrap();
    home.wishes(&["lamp"], Want::Left(End::PutBack));
    home.clock.run_for(secs(1));
    let refused = Trouble::NeedsPairing;
    assert_eq!(probed::<Paired>(&home, at(7)), Err(refused));
    let report = light.report();
    assert_eq!((report.state, report.trouble), (State::Off, Some(refused)));
    lamp.lock().unwrap().login = "t0k3n";
    // Nobody presses anything: a scene, or the next launch.
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [200; 6]);
    assert_eq!(light.report().trouble, None);
}

#[test]
fn a_light_that_owes_its_end_is_not_touched_for_a_question() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(1));
    home.wishes(&["lamp"], Want::Paused);
    home.clock.run_for(secs(1));
    let got = lamp.lock().unwrap().got.len();
    assert!(probed::<Toy>(&home, at(7)).is_ok(), "as it was last");
    assert_eq!(lamp.lock().unwrap().got.len(), got);
    lamp.lock().unwrap().has_power = false;
    home.wishes(&["lamp"], Want::Left(End::PutBack));
    home.clock.run_for(secs(1));
    assert_eq!(probed::<Toy>(&home, at(7)), Err(SILENT));
    assert!(light.report().owes);
}

#[test]
fn a_wanted_light_that_is_missing_is_tried_at_once_for_who_asks() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    lamp.lock().unwrap().has_power = false;
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    // By now it is tried every thirty seconds.
    home.clock.run_for(secs(100));
    while lamp.lock().unwrap().got.last().unwrap().0 + secs(5) > home.clock.now() {
        home.clock.run_for(secs(1));
    }
    lamp.lock().unwrap().has_power = true;
    let errand = home.host.probe_by(home.spec::<Toy>(at(7)), with::<Toy, _>);
    home.clock.run_for(ms(200));
    assert!(errand.waits().is_ok());
    assert_eq!(shows(&lamp), [200; 6]);
}

/// A light that is out of the list and still being put back has its port, and shows our picture.
#[test]
fn a_probe_waits_for_the_end_of_who_was_there() {
    let (home, lamp) = removed_and_held_up();
    let errand = home.host.probe_by(home.spec::<Toy>(at(7)), with::<Toy, _>);
    home.clock.run_for(secs(10));
    assert!(!errand.waits().unwrap().stranger);
    let kinds: Vec<u8> = {
        let lamp = lamp.lock().unwrap();
        lamp.got.iter().map(|(_, bytes)| bytes[0]).collect()
    };
    assert_eq!(kinds[kinds.len() - 2..], [b'L', b'?']);
}

#[test]
fn the_parts_of_a_board_are_named_and_nothing_is_written_to_it() {
    let home = Home::new();
    let place = Place::Port("board".to_string());
    let board = home.net.board(place.clone(), &home.journal);
    let spec = home.spec::<Board>(place);
    let errand = home.host.parts_by(spec, with::<Board, _>);
    home.clock.run_for(secs(1));
    let parts = errand.waits().unwrap();
    assert_eq!(
        parts.iter().map(|part| part.part).collect::<Vec<_>>(),
        [0, 1]
    );
    assert_eq!(parts[1].name, Some("h".repeat(40)));
    assert_eq!(board.lock().unwrap().got, [b"R".to_vec()]);
    let none = home.host.parts(home.spec::<Board>(at(9)));
    home.clock.run_for(secs(1));
    assert_eq!(none.waits(), Err(Trouble::Unsupported));
}

// --- A login ---

#[test]
fn a_light_is_asked_for_a_login_every_second_until_its_button_is_pressed() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let errand = home.host.pair_by(
        home.spec::<Paired>(at(7)),
        home.host.begins_pairing(),
        with::<Paired, _>,
    );
    home.clock.run_for(ms(9_500));
    lamp.lock().unwrap().is_pressed = true;
    home.clock.run_for(secs(1));
    assert_eq!(errand.waits(), Ok(Secret("t0k3n".to_string())));
    let asked = lamp.lock().unwrap().pairs.clone();
    assert_eq!(asked.len(), 11);
    assert!(asked.windows(2).all(|two| two[1] - two[0] == secs(1)));
}

#[test]
fn a_button_nobody_presses_is_waited_for_a_minute() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let pairs = || {
        home.host.pair_by(
            home.spec::<Paired>(at(7)),
            home.host.begins_pairing(),
            with::<Paired, _>,
        )
    };
    let errand = pairs();
    home.clock.run_until(secs(59));
    assert_eq!(home.clock.threads(), 1);
    // It goes off in the last second, and what it said before that counts.
    lamp.lock().unwrap().has_power = false;
    home.clock.run_until(secs(60) + ms(1));
    assert_eq!(home.clock.threads(), 0);
    let step = Trouble::NeedsUser(UserStep::PressButton);
    assert_eq!(errand.waits(), Err(step));
    // One that never said anything is not asked to be pressed.
    let errand = pairs();
    home.clock.run_for(secs(61));
    assert!(matches!(
        errand.waits(),
        Err(Trouble::Silent | Trouble::TimedOut)
    ));
}

/// Which step it is stands in the light's mDNS record and nowhere else.
#[test]
fn a_light_without_a_button_asks_for_its_own_step() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    lamp.lock().unwrap().has_no_button = true;
    let errand = home.host.pair_by(
        home.spec::<Paired>(at(7)),
        home.host.begins_pairing(),
        with::<Paired, _>,
    );
    home.clock.run_for(secs(61));
    let step = Trouble::NeedsUser(UserStep::AllowLocalControl);
    assert_eq!(errand.waits(), Err(step));
}

#[test]
fn a_pairing_stops_within_fifty_milliseconds() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let pairs = || {
        home.host.pair_by(
            home.spec::<Paired>(at(7)),
            home.host.begins_pairing(),
            with::<Paired, _>,
        )
    };
    // Between two questions, and in the middle of one that hangs.
    for has_power in [true, false] {
        lamp.lock().unwrap().has_power = has_power;
        let errand = pairs();
        home.clock.run_for(ms(3_300));
        assert_eq!(home.clock.threads(), 1);
        home.host.stop_pairing();
        home.clock.run_for(ms(50));
        assert_eq!(home.clock.threads(), 0, "power: {has_power}");
        assert_eq!(errand.waits(), Err(Trouble::Cancelled));
    }
    lamp.lock().unwrap().has_power = true;
    let (first, second) = (pairs(), pairs());
    home.clock.run_for(ms(50));
    assert_eq!(home.clock.threads(), 1, "one at a time");
    assert_eq!(first.waits(), Err(Trouble::Cancelled));
    lamp.lock().unwrap().is_pressed = true;
    home.clock.run_for(secs(2));
    assert!(second.waits().is_ok());
}

/// The router gave the address to a new light of the same brand.
#[test]
fn a_new_device_at_the_address_of_one_in_the_list_is_asked_itself() {
    let home = Home::new();
    home.net.lamp(at(7), Lamp::new("b", 9));
    let called = |identity: &str| LightSpec {
        identity: Some(identity.to_string()),
        ..home.spec::<Toy>(at(7))
    };
    let old = LightSpec {
        id: "lamp".to_string(),
        ..called("a")
    };
    home.host.start::<Toy>(old).unwrap();
    home.wishes(&["lamp"], Want::Left(End::PutBack));
    home.clock.run_for(secs(1));
    let asks = |spec| {
        let errand = home.host.probe_by(spec, with::<Toy, _>);
        home.clock.run_for(secs(2));
        errand.waits().unwrap().stranger
    };
    assert!(!asks(called("B")), "it is the one that was found");
    assert!(asks(called("A")), "the one in the list is not there");
}

/// The one in the list has no key any more, and the thread would answer with that.
#[test]
fn a_key_nobody_has_yet_is_tried_by_itself() {
    let home = Home::new();
    home.net.lamp(at(7), Lamp::new("a", 9));
    let light = paired(&home, Key::none());
    home.clock.run_for(secs(5));
    let blocked = State::Blocked(Trouble::NeedsPairing);
    assert_eq!(light.report().state, blocked);
    let asks = |key| {
        let spec = LightSpec {
            key,
            ..home.spec::<Paired>(at(7))
        };
        let errand = home.host.probe_by(spec, with::<Paired, _>);
        home.clock.run_for(secs(5));
        errand.waits().map(|_| ())
    };
    assert_eq!(asks(Key::none()), Err(Trouble::NeedsPairing));
    assert_eq!(asks(Key::held(Secret("t0k3n".to_string()))), Ok(()));
}

/// The page can be left before the light is asked for the first time.
#[test]
fn a_stop_that_comes_before_the_light_is_asked_counts_too() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    lamp.lock().unwrap().is_pressed = true;
    let pairs = |turn| (home.host).pair_by(home.spec::<Paired>(at(7)), turn, with::<Paired, _>);
    let turn = home.host.begins_pairing();
    home.host.stop_pairing();
    let stopped = pairs(turn);
    assert_eq!(home.clock.threads(), 0);
    assert_eq!(stopped.waits(), Err(Trouble::Cancelled));
    assert!(lamp.lock().unwrap().pairs.is_empty());
    // Nor does one that comes late end the one after it.
    let (late, next) = (home.host.begins_pairing(), home.host.begins_pairing());
    let next = pairs(next);
    assert_eq!(pairs(late).waits(), Err(Trouble::Cancelled));
    home.clock.run_for(secs(2));
    assert!(next.waits().is_ok());
}

/// A light whose key is kept where `reads` says.
fn paired(home: &Home, key: Key) -> Arc<Hosted> {
    let spec = LightSpec {
        id: "lamp".to_string(),
        key,
        ..home.spec::<Paired>(at(7))
    };
    let light = home.host.start::<Paired>(spec).unwrap();
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    light
}

#[test]
fn a_keychain_that_is_locked_for_a_minute_is_waited_for_and_nobody_pairs_again() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let time = Arc::clone(&home.clock);
    let light = paired(
        &home,
        Key::kept(move || {
            if time.now() < secs(60) {
                return Err("locked".to_string());
            }
            Ok(Some(Secret("t0k3n".to_string())))
        }),
    );
    for _ in 0..59 {
        home.clock.run_for(secs(1));
        let report = light.report();
        assert_eq!(
            (report.state, report.trouble),
            (State::Opening, Some(Trouble::Refused(KEYS_LOCKED)))
        );
    }
    assert!(lamp.lock().unwrap().got.is_empty());
    home.clock.run_until(secs(100));
    assert_eq!(shows(&lamp), [200; 6]);
}

#[test]
fn a_keychain_that_locks_again_keeps_no_lamp_from_being_put_back() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let is_locked = Arc::<AtomicBool>::default();
    let locked = Arc::clone(&is_locked);
    paired(
        &home,
        Key::kept(move || match locked.load(Ordering::SeqCst) {
            true => Err("locked".to_string()),
            false => Ok(Some(Secret("t0k3n".to_string()))),
        }),
    );
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [200; 6]);
    // Its connection is closed for the pause.
    home.wishes(&["lamp"], Want::Paused);
    home.clock.run_for(secs(1));
    is_locked.store(true, Ordering::SeqCst);
    home.wishes(&["lamp"], Want::Left(End::PutBack));
    home.clock.run_for(secs(2));
    assert_eq!(shows(&lamp), [9; 6]);
}

#[test]
fn a_light_whose_key_is_gone_or_refused_has_to_be_paired_again() {
    let wrong = Secret("of another".to_string());
    for key in [Key::none(), Key::kept(|| Ok(None)), Key::held(wrong)] {
        let home = Home::new();
        home.net.lamp(at(7), Lamp::new("a", 9));
        let light = paired(&home, key);
        home.clock.run_for(secs(5));
        let state = light.report().state;
        assert_eq!(state, State::Blocked(Trouble::NeedsPairing));
    }
}

#[test]
fn a_key_shows_in_no_log() {
    let held = Key::held(Secret("t0k3n".to_string()));
    assert_eq!(format!("{held:?}"), "Key");
}

// --- The end of a light ---

/// The key is needed until then.
#[test]
fn the_end_of_a_light_is_told_once_nothing_is_done_with_it_any_more() {
    let (home, lamp) = removed_and_held_up();
    let leaving = home.host.leaving.lock().unwrap()[0].1.hosted.clone();
    let over = Arc::<AtomicBool>::default();
    let (tells, shown) = (Arc::clone(&over), Arc::clone(&lamp));
    leaving.when_over(move || {
        assert_eq!(shows(&shown), [9; 6], "it was not put back yet");
        tells.store(true, Ordering::SeqCst);
    });
    home.clock.run_for(secs(2));
    assert!(!over.load(Ordering::SeqCst) && !leaving.is_over());
    home.clock.run_for(secs(10));
    assert!(over.load(Ordering::SeqCst) && leaving.is_over());
    // Whoever asks later is told at once.
    over.store(false, Ordering::SeqCst);
    let tells = Arc::clone(&over);
    leaving.when_over(move || tells.store(true, Ordering::SeqCst));
    assert!(over.load(Ordering::SeqCst));
}

#[test]
fn a_light_that_never_answers_is_over_after_half_a_minute() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(1));
    lamp.lock().unwrap().has_power = false;
    home.host.remove("lamp");
    let over = Arc::<AtomicBool>::default();
    let tells = Arc::clone(&over);
    light.when_over(|| panic!("whoever is told breaks"));
    light.when_over(move || tells.store(true, Ordering::SeqCst));
    home.clock.run_for(secs(29));
    assert!(!light.is_over());
    home.clock.run_for(secs(1) + ms(10));
    assert!(
        over.load(Ordering::SeqCst),
        "one that breaks stops no other"
    );
    assert_eq!(home.clock.threads(), 0);
}

#[test]
fn a_sleep_can_wait_until_a_light_is_dark() {
    let light = Hosted::wanted_lit();
    assert!(!light.rests_by(Instant::now()), "it is lit");
    light.slot.wish(Wish {
        want: Want::Paused,
        ..light.wished().unwrap()
    });
    let waits = Arc::clone(&light);
    let waiting = std::thread::spawn(move || waits.rests_by(Instant::now() + FAR_OFF));
    let waits = |times| wait_until("it waits", || light.waits.load(Ordering::SeqCst) >= times);
    waits(1);
    light.says(|report| report.trouble = Some(SILENT));
    waits(2);
    light.says(|report| report.at_rest = true);
    wait_until("the wait is over", || waiting.is_finished());
    assert!(waiting.join().unwrap());
}
