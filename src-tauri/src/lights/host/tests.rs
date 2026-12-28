//! The host over made-up lights: its real threads, on a clock that goes on when all of them wait.

use lights::driver::{secs, End, Setup};
use lights::drivers::sp616e::Sp616e;
use lights::kit::Serial;
use lights::life::{State, Want};
use std::sync::Mutex;

use super::*;
mod asking;
mod clock;
mod fakes;
mod killed;
mod moving;

use fakes::{at, picture, Home, Lamp, Toy};

fn shows(lamp: &Mutex<Lamp>) -> Vec<u8> {
    lamp.lock().unwrap().shows.clone()
}

fn is_lit_by_us(lamp: &Mutex<Lamp>) -> bool {
    lamp.lock().unwrap().streams
}

#[test]
fn a_light_is_lit_by_its_first_picture_and_put_back_at_the_end() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.clock.run_for(secs(1));
    assert!(lamp.lock().unwrap().got.is_empty(), "nobody wants it yet");

    home.wishes(&["lamp"], Want::Lit);
    home.clock.run_for(secs(1));
    assert_eq!(lamp.lock().unwrap().heard(b'?'), 1);
    assert!(!is_lit_by_us(&lamp), "changed without a picture");
    let facts = light.facts().expect("it said what it is");
    assert_eq!(facts.shape.zones(), 2);

    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [200; 6]);
    assert_eq!(light.report().state, State::Lit);
    assert!(home.journal.owed("lamp").is_some());

    home.wishes(&["lamp"], Want::Left(End::PutBack));
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [9; 6]);
    assert_eq!(light.report().state, State::Off);
    assert!(light.facts().is_none(), "nobody draws for it any more");
    assert!(home.journal.owed("lamp").is_none());
}

#[test]
fn an_off_sends_black_before_it_leaves() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(1));
    home.wishes(&["lamp"], Want::Left(End::Dark));
    home.clock.run_for(secs(1));
    let lamp = lamp.lock().unwrap();
    let last: Vec<u8> = lamp
        .frames()
        .iter()
        .rev()
        .take(3)
        .map(|(_, byte)| *byte)
        .collect();
    assert_eq!(last, [0; 3], "a lost one must not leave it lit");
    assert_eq!(lamp.got.last().unwrap().1, [b'L', 0]);
    assert!(home.journal.owed("lamp").is_none());
}

#[test]
fn a_strip_that_holds_its_picture_is_dark_once_it_is_out_of_the_list() {
    let home = Home::new();
    let port = Place::Port("COM9".into());
    let strip = home.net.lamp(port.clone(), Lamp::new("a", 9));
    let setup = Setup {
        zones: Some(2),
        ..Setup::default()
    };
    let light = home.add::<Serial<Sp616e>>("strip", port, setup);
    home.wishes(&["strip"], Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(5));
    let shows = || strip.lock().unwrap().got.last().unwrap().1.clone();
    assert_ne!(shows()[..6], [0; 6]);
    home.host.remove("strip");
    home.clock.run_for(secs(5));
    assert_eq!(shows()[..6], [0; 6]);
    assert!(light.is_over());
}

#[test]
fn the_end_of_the_app_puts_every_light_back_and_waits_for_none_that_is_dead() {
    let mut home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let dead = home.net.lamp(at(8), Lamp::new("b", 8));
    let lights = [
        home.add::<Toy>("one", at(7), Setup::default()),
        home.add::<Toy>("two", at(8), Setup::default()),
    ];
    home.wishes(&["one", "two"], Want::Lit);
    for light in &lights {
        light.slot.put(1, &mut picture(100, 2));
    }
    home.clock.run_for(secs(1));
    dead.lock().unwrap().has_power = false;
    home.ends(&lights.each_ref());
    assert_eq!(shows(&lamp), [9; 6]);
    assert!(home.journal.owed("one").is_none());
    assert!(home.journal.owed("two").is_some(), "for the next run");

    dead.lock().unwrap().has_power = true;
    home.add::<Toy>("two", at(8), Setup::default());
    home.wishes(&["two"], Want::Left(End::PutBack));
    home.clock.run_for(secs(2));
    assert_eq!(shows(&dead), [8; 6]);
    assert!(home.journal.owed("two").is_none());
}
