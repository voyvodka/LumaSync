//! The host over made-up lights: its real threads, on a clock that goes on when all of them wait.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use lights::driver::{ms, secs, End, Setup};
use lights::drivers::ddp::Ddp;
use lights::drivers::wled::Wled;
use lights::life::{State, Want};

use super::journal::Owed;
use super::slot::{Drawn, Found, Wish};
use super::*;
use crate::commands::lighting_mode::alloc_count;

mod asking;
mod clock;
mod driven;
mod fakes;
mod finding;
mod killed;
mod moving;
mod plugged;
mod told;
mod usb_brands;

use fakes::{at, picture, Board, Home, Kit, Lamp, Sought, Toy};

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

/// What the lamp beside is sent, and when, while the other one behaves as `neighbour` says.
fn beside(neighbour: impl FnOnce(&mut Lamp)) -> Vec<(Duration, Vec<u8>)> {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let other = home.net.lamp(at(8), Lamp::new("b", 9));
    let lights = [
        home.add::<Toy>("lamp", at(7), Setup::default()),
        home.add::<Toy>("other", at(8), Setup::default()),
    ];
    home.wishes(&["lamp", "other"], Want::Lit);
    for turn in 0..600_u32 {
        let lights = lights.each_ref().map(Arc::clone);
        home.clock.at(ms(500) + ms(16) * turn, move || {
            for light in &lights {
                light.slot.put(1, &mut picture((turn % 200) as u8, 2));
            }
        });
    }
    home.clock.run_until(secs(2));
    neighbour(&mut other.lock().unwrap());
    home.clock.run_until(secs(12));
    let got = lamp.lock().unwrap().got.clone();
    got
}

#[test]
fn a_light_that_hangs_moves_no_send_of_another() {
    let healthy = beside(|_| {});
    assert!(healthy.len() > 300);
    let hung = beside(|other| other.hangs = secs(5));
    assert_eq!(healthy, hung);
    let dead = beside(|other| other.has_power = false);
    assert_eq!(healthy, dead);
}

/// How long each of the 60 pictures a second waited until it was on its way.
fn waits(late: Duration) -> Vec<Duration> {
    let home = Home::new();
    home.clock.wakes_late_by(late);
    let sent = home.net.wled(at(7), 60);
    let light = home.add::<Wled>("strip", at(7), Setup::default());
    home.wishes(&["strip"], Want::Lit);
    let came: Vec<Duration> = (0..600_u32)
        .map(|index| secs(1) + Duration::from_micros(16_667) * index)
        .collect();
    for (index, at) in came.iter().enumerate() {
        let light = Arc::clone(&light);
        home.clock.at(*at, move || {
            let picture = &mut Drawn {
                ahead: true,
                ..picture(index as u8, 60)
            };
            light.slot.put(1, picture);
        });
    }
    home.clock.run_until(secs(12));
    let sent = sent.lock().unwrap();
    // Each shows by its colour which picture it is. One that was replaced waits for the next.
    came.iter()
        .enumerate()
        .skip(1)
        .take(590)
        .map(|(index, came)| {
            let next = index as u8;
            let is_it = |byte: u8| byte.wrapping_sub(next) < 100;
            let out = sent
                .iter()
                .find(|(at, bytes)| at >= came && is_it(bytes[10]))
                .expect("it went out");
            out.0 - *came
        })
        .collect()
}

#[test]
fn at_sixty_a_second_nearly_every_picture_is_out_within_ten_milliseconds() {
    for late in [ms(0), ms(3)] {
        let mut waits = waits(late);
        waits.sort_unstable();
        let at_95 = waits[waits.len() * 95 / 100];
        assert!(at_95 <= ms(10), "wakes up to {late:?} late: {at_95:?}");
    }
}

/// `cargo test --lib report_waits_on_real_threads -- --ignored --nocapture`
#[test]
#[ignore = "real time, on a machine that has nothing else to do"]
fn report_waits_on_real_threads() {
    use std::net::{Ipv4Addr, UdpSocket};

    use crate::test_wait::wait_until;

    let lamp = UdpSocket::bind((Ipv4Addr::LOCALHOST, 4048)).expect("the port of DDP");
    let journal = Arc::new(Journal::in_memory());
    let cables = Cables::new(Arc::new(|_| false));
    let sockets = Sockets::on_this_computer(None);
    let net = Net::new(cables, Arc::clone(&journal), sockets);
    let (time, changed) = (Arc::new(RealTime::new()), Arc::new(|| ()));
    let host = Host::over(time, Arc::new(net), journal, changed);
    let setup = Setup {
        zones: Some(60),
        ..Setup::default()
    };
    let light = host
        .start::<Ddp>(LightSpec {
            id: "strip".to_string(),
            brand: "ddp".to_string(),
            place: Place::Net(Ipv4Addr::LOCALHOST),
            identity: None,
            plug: None,
            key: Key::none(),
            setup,
        })
        .unwrap();
    let wish = Wish {
        want: Want::Lit,
        turn: 1,
        source: 1,
        pressed: true,
    };
    host.wish(&[("strip", wish)]);
    wait_until("it is there", || light.facts().is_some());
    let mut waits = Vec::new();
    let mut datagram = [0; 2048];
    // DDP goes out thirty times a second, so every second of sixty pictures is taken here.
    for index in 1..=150_u8 {
        let came = std::time::Instant::now();
        light.slot.put(1, &mut picture(index, 60));
        while datagram[10] != index {
            lamp.recv(&mut datagram).unwrap();
        }
        waits.push(came.elapsed());
        std::thread::sleep(Duration::from_millis(34).saturating_sub(came.elapsed()));
    }
    host.quit(secs(2));
    waits.sort_unstable();
    let at = |share: usize| waits[(waits.len() * share / 100).min(waits.len() - 1)];
    println!(
        "a picture waited {:.2?} middle, {:.2?} 95th, {:.2?} at most",
        at(50),
        at(95),
        at(100)
    );
}

#[test]
fn two_lamps_that_swap_addresses_keep_their_pictures() {
    let home = Home::new();
    let lamps = [
        home.net.lamp(at(7), Lamp::new("a", 9)),
        home.net.lamp(at(8), Lamp::new("b", 8)),
    ];
    let lights = [
        home.add::<Toy>("one", at(7), Setup::default()),
        home.add::<Toy>("two", at(8), Setup::default()),
    ];
    home.wishes(&["one", "two"], Want::Lit);
    lights[0].slot.put(1, &mut picture(100, 2));
    lights[1].slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(5));
    assert_eq!(
        (shows(&lamps[0]), shows(&lamps[1])),
        (vec![100; 6], vec![200; 6])
    );

    // The router starts again, and with it both lamps.
    for lamp in &lamps {
        lamp.lock().unwrap().has_power = false;
    }
    home.clock.run_for(secs(20));
    home.net.swap();
    for lamp in &lamps {
        lamp.lock().unwrap().restarts();
    }
    home.clock.run_for(secs(60));
    assert_eq!(
        (shows(&lamps[0]), shows(&lamps[1])),
        (vec![100; 6], vec![200; 6])
    );
    assert_eq!(lights[0].report().moved_to, Some(at(8)));

    home.wishes(&["one", "two"], Want::Left(End::PutBack));
    home.clock.run_for(secs(2));
    assert_eq!(
        (shows(&lamps[0]), shows(&lamps[1])),
        (vec![9; 6], vec![8; 6])
    );
}

#[test]
fn a_stranger_at_a_lights_address_is_asked_who_it_is_and_nothing_more() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("stranger", 9));
    let spec = LightSpec {
        id: "lamp".to_string(),
        brand: "toy".to_string(),
        place: at(7),
        identity: Some("a".to_string()),
        plug: None,
        key: Key::none(),
        setup: Setup::default(),
    };
    let light = home.host.start::<Toy>(spec).unwrap();
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(100, 2));
    home.clock.run_for(secs(120));
    let lamp = lamp.lock().unwrap();
    assert_eq!(lamp.heard(b'?'), lamp.got.len());
    assert!(light.facts().is_none());
}

#[test]
fn an_off_ends_a_script_that_waits_for_a_dead_light() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    lamp.lock().unwrap().has_power = false;
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    home.clock.run_for(ms(100));
    let report = light.report();
    assert_eq!(
        (report.state, report.trouble),
        (State::Opening, None),
        "still in its first script"
    );
    home.wishes(&["lamp"], Want::Left(End::Dark));
    let asked = lamp.lock().unwrap().got.len();
    home.clock.run_for(secs(30));
    assert_eq!(lamp.lock().unwrap().got.len(), asked, "it went on asking");
}

#[test]
fn two_headers_opened_at_the_same_moment_do_not_undo_each_other() {
    let home = Home::new();
    let place = Place::Port("board".to_string());
    let board = home.net.board(place.clone(), &home.journal);
    let part = |part| Setup {
        part,
        ..Setup::default()
    };
    let lights = [
        home.add::<Board>("first", place.clone(), part(0)),
        home.add::<Board>("second", place, part(1)),
    ];
    home.wishes(&["first", "second"], Want::Lit);
    for light in &lights {
        light.slot.put(1, &mut picture(50, 1));
    }
    home.clock.run_for(secs(2));
    assert_eq!(board.lock().unwrap().register, [100, 101]);
    let last_frames = |header: u8| {
        let board = board.lock().unwrap();
        let frame = board.got.iter().rfind(|got| got[..2] == [b'F', header]);
        frame.expect("a frame").clone()
    };
    assert_eq!(
        last_frames(0),
        [b'F', 0, 2, 50],
        "it knows of the other one"
    );
    assert_eq!(home.journal.held("board").len(), 2);

    home.wishes(&["first"], Want::Left(End::PutBack));
    home.clock.run_for(secs(2));
    assert_eq!(board.lock().unwrap().register, [1, 101]);
    assert!(!board.lock().unwrap().got.contains(&b"B".to_vec()));
    assert_eq!(last_frames(1), [b'F', 1, 1, 50]);
    home.wishes(&["second"], Want::Left(End::PutBack));
    home.clock.run_for(secs(2));
    assert_eq!(board.lock().unwrap().register, [1, 2]);
    assert_eq!(board.lock().unwrap().got.last().unwrap(), b"B");
    assert!(home.journal.held("board").is_empty());
}

/// A lamp that is lit and shows 100, was 9 before, and whose thread is held up for five seconds in the
/// write that puts it back. Its entry is out of the list by then.
fn removed_and_held_up() -> (Home, Arc<Mutex<Lamp>>) {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(100, 2));
    home.clock.run_for(secs(1));
    lamp.lock().unwrap().hangs = secs(5);
    home.host.remove("lamp");
    home.clock.run_for(ms(1));
    lamp.lock().unwrap().hangs = ms(0);
    (home, lamp)
}

#[test]
fn a_lit_light_that_leaves_the_list_is_put_back_and_its_thread_ends() {
    let (home, lamp) = removed_and_held_up();
    assert_eq!(home.clock.threads(), 1);
    home.clock.run_for(secs(10));
    assert_eq!(shows(&lamp), [9; 6]);
    assert!(home.journal.owed("lamp").is_none());
    assert_eq!(home.clock.threads(), 0);
}

#[test]
fn a_light_that_is_added_again_waits_until_the_one_before_it_is_over() {
    // The second time it is in the list as another one.
    for id in ["lamp", "again"] {
        let (home, lamp) = removed_and_held_up();
        let light = home.add::<Toy>(id, at(7), Setup::default());
        home.wishes(&[id], Want::Lit);
        light.slot.put(1, &mut picture(200, 2));
        home.clock.run_for(secs(20));
        let kinds: Vec<u8> = {
            let lamp = lamp.lock().unwrap();
            lamp.got.iter().map(|(_, bytes)| bytes[0]).collect()
        };
        let left = kinds.iter().position(|kind| *kind == b'L').expect("an end");
        let opened = |kinds: &[u8]| kinds.iter().filter(|kind| **kind == b'?').count();
        assert_eq!(opened(&kinds[..left]), 1, "{id}: two threads at one lamp");
        assert_eq!(opened(&kinds[left..]), 1, "{id}: its session was lost");
        assert_eq!(shows(&lamp), [200; 6], "{id}");
        let owed = home.journal.owed(id).expect("it is lit");
        assert_eq!(owed.before, Some(serde_json::json!(9)), "{id}");
        assert_eq!(home.journal.owed("lamp").is_some(), id == "lamp");
    }
}

#[test]
fn a_light_whose_address_was_put_right_does_not_wait_for_the_dead_one() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(100, 2));
    home.clock.run_for(secs(1));
    home.net.moves(at(8));
    let light = home.add::<Toy>("lamp", at(8), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(5));
    assert_eq!(shows(&lamp), [200; 6]);
    // What the thread before owed came over with the journal.
    home.wishes(&["lamp"], Want::Left(End::PutBack));
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [9; 6]);
}

#[test]
fn a_light_switched_off_and_on_before_its_thread_looked_still_gets_the_last_picture() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(100, 2));
    home.clock.run_for(secs(1));
    light.slot.put(1, &mut picture(200, 2));
    home.wishes(&["lamp"], Want::Left(End::Dark));
    home.wishes(&["lamp"], Want::Lit);
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [200; 6]);
}

/// A kit on a port, lit with 100.
fn a_lit_kit() -> (Home, Arc<Mutex<Lamp>>, Arc<Hosted>) {
    let home = Home::new();
    let place = Place::Port("kit".to_string());
    let lamp = home.net.lamp(place.clone(), Lamp::new("a", 9));
    let light = home.add::<Kit>("kit", place, Setup::default());
    home.wishes(&["kit"], Want::Lit);
    home.clock.run_for(secs(1));
    assert!(light.facts().is_some());
    assert!(!lamp.lock().unwrap().is_heard, "it waits for a picture");
    light.slot.put(1, &mut picture(100, 2));
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [100; 6]);
    (home, lamp, light)
}

#[test]
fn a_cable_is_listened_to_while_its_light_is_lit_and_not_after() {
    let (home, lamp, _) = a_lit_kit();
    assert!(lamp.lock().unwrap().is_heard);
    home.wishes(&["kit"], Want::Left(End::Dark));
    home.clock.run_for(secs(1));
    assert!(
        !lamp.lock().unwrap().is_heard,
        "for as long as the app runs"
    );
}

#[test]
fn a_kit_that_was_out_and_in_again_while_it_was_off_is_lit_by_the_next_on() {
    let (home, lamp, light) = a_lit_kit();
    home.wishes(&["kit"], Want::Left(End::Dark));
    home.clock.run_for(secs(1));
    lamp.lock().unwrap().pulled += 1;
    home.wishes(&["kit"], Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [200; 6]);
}

#[test]
fn a_kit_switched_off_before_its_first_picture_says_again_what_it_is() {
    let home = Home::new();
    let place = Place::Port("kit".to_string());
    let lamp = home.net.lamp(place.clone(), Lamp::new("a", 9));
    let light = home.add::<Kit>("kit", place, Setup::default());
    home.wishes(&["kit"], Want::Lit);
    home.clock.run_for(secs(1));
    home.wishes(&["kit"], Want::Left(End::Dark));
    home.clock.run_for(secs(1));
    assert!(light.facts().is_none());
    home.wishes(&["kit"], Want::Lit);
    home.clock.run_for(secs(1));
    assert!(light.facts().is_some(), "nobody would draw for it");
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [200; 6]);
}

#[test]
fn the_end_of_the_app_does_not_wait_for_a_kit_that_is_unplugged() {
    for is_off in [false, true] {
        let (home, lamp, light) = a_lit_kit();
        lamp.lock().unwrap().is_out = true;
        home.clock.run_for(secs(5));
        assert_eq!(light.report().state, State::Unplugged);
        if is_off {
            home.wishes(&["kit"], Want::Left(End::Dark));
            home.clock.run_for(secs(1));
        }
        light.slot.close(home.clock.now() + secs(3), false);
        home.clock.run_for(ms(10));
        assert_eq!(home.clock.threads(), 0, "off before: {is_off}");
        assert!(home.journal.owed("kit").is_some(), "for the next run");
    }
}

#[test]
fn a_header_that_is_dark_after_an_off_stays_in_the_list_of_the_board() {
    let mut home = Home::new();
    let place = Place::Port("board".to_string());
    home.net.board(place.clone(), &home.journal);
    let light = home.add::<Board>("first", place, Setup::default());
    home.wishes(&["first"], Want::Lit);
    light.slot.put(1, &mut picture(50, 1));
    home.clock.run_for(secs(2));
    home.wishes(&["first"], Want::Left(End::Dark));
    home.clock.run_for(secs(2));
    assert!(home.journal.owed("first").is_none(), "the Off got through");
    home.ends(&[&light]);
    let held = home.journal.held("board");
    assert_eq!((held.len(), held[0].lit), (1, false));
}

#[test]
fn a_driver_that_breaks_ends_its_own_light_alone() {
    let home = Home::new();
    home.net.lamp(at(7), Lamp::new("a", 9));
    let healthy = home.net.lamp(at(8), Lamp::new("b", 9));
    let broken = Setup {
        model: Some("broken".to_string()),
        ..Setup::default()
    };
    let one = home.add::<Toy>("one", at(7), broken);
    let two = home.add::<Toy>("two", at(8), Setup::default());
    home.wishes(&["one", "two"], Want::Lit);
    two.slot.put(1, &mut picture(70, 2));
    home.clock.run_for(secs(2));
    assert!(one.report().crashed);
    assert_eq!(shows(&healthy), [70; 6]);
    // It can be started again.
    let one = home.add::<Toy>("one", at(7), Setup::default());
    home.wishes(&["one"], Want::Lit);
    home.clock.run_for(secs(2));
    assert!(one.facts().is_some());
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

#[test]
fn an_app_that_ends_in_a_pause_leaves_the_light_dark_and_puts_it_back_after_the_next_run() {
    let mut home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(100, 2));
    home.clock.run_for(secs(1));
    home.wishes(&["lamp"], Want::Paused);
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [0; 6]);
    light.slot.close(home.clock.now() + secs(3), false);
    home.clock.run_for(ms(10));
    assert_eq!(home.clock.threads(), 0, "the end waits for nothing");
    home.ends(&[&light]);
    assert_eq!(shows(&lamp), [0; 6], "lit in a locked room");
    assert!(home.journal.owed("lamp").is_some_and(|owed| owed.darkened));

    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(100, 2));
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [100; 6]);
    home.wishes(&["lamp"], Want::Left(End::PutBack));
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [9; 6], "as it was before the first run");
}

/// Its row changed while the screen is locked: it has a new thread, which is given the word it had.
#[test]
fn a_new_thread_for_a_light_in_a_pause_leaves_it_dark() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(100, 2));
    home.clock.run_for(secs(1));
    home.wishes(&["lamp"], Want::Paused);
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [0; 6]);

    let told = lamp.lock().unwrap().got.len();
    let again = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Paused);
    home.clock.run_for(secs(10));
    assert_eq!(shows(&lamp), [0; 6], "it is lit in a locked room");
    assert_eq!(lamp.lock().unwrap().got.len(), told, "nothing was to do");
    assert!(again.report().at_rest && again.report().owes);

    home.wishes(&["lamp"], Want::Lit);
    again.slot.put(1, &mut picture(100, 2));
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [100; 6]);
    home.wishes(&["lamp"], Want::Left(End::PutBack));
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [9; 6], "as it was before all that");
}

/// Lit, then switched off while it does not answer, and the app ends. What the next run says first.
fn after_an_off_nobody_heard(first: Want) -> (Vec<u8>, bool) {
    let mut home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(100, 2));
    home.clock.run_for(secs(1));
    lamp.lock().unwrap().has_power = false;
    home.wishes(&["lamp"], Want::Left(End::Dark));
    home.clock.run_for(secs(1));
    home.ends(&[&light]);
    assert!(home.journal.owed("lamp").is_some());

    // It only did not hear: it still shows our picture.
    lamp.lock().unwrap().has_power = true;
    assert_eq!(shows(&lamp), [100; 6]);
    home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], first);
    home.clock.run_for(secs(2));
    let is_settled = home.journal.owed("lamp").is_none();
    let shown = shows(&lamp);
    (shown, is_settled)
}

#[test]
fn an_off_that_was_not_heard_outlives_the_app() {
    for first in [Want::Left(End::PutBack), Want::Paused] {
        let left = after_an_off_nobody_heard(first);
        assert_eq!(left, (vec![0; 6], true), "{first:?}");
    }
}

#[test]
fn a_light_that_was_lit_again_after_an_off_is_put_back_by_the_next_run() {
    let mut home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(100, 2));
    home.clock.run_for(secs(1));
    lamp.lock().unwrap().has_power = false;
    home.wishes(&["lamp"], Want::Left(End::Dark));
    home.clock.run_for(secs(1));
    assert!(home.journal.owed("lamp").unwrap().ends_dark);
    home.wishes(&["lamp"], Want::Lit);
    home.clock.run_for(ms(1));
    assert!(!home.journal.owed("lamp").unwrap().ends_dark);
    home.ends(&[&light]);

    lamp.lock().unwrap().has_power = true;
    home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Left(End::PutBack));
    home.clock.run_for(secs(2));
    assert_eq!(shows(&lamp), [9; 6]);
}

#[test]
fn what_another_device_was_is_not_put_on_this_one() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let owed = Owed {
        brand: "toy".to_string(),
        identity: Some("another".to_string()),
        before: Some(serde_json::json!(77)),
        darkened: false,
        ends_dark: false,
        at: 1_000_000,
    };
    home.journal.owes("lamp", &owed);
    let spec = LightSpec {
        id: "lamp".to_string(),
        brand: "toy".to_string(),
        place: at(7),
        identity: Some("a".to_string()),
        plug: None,
        key: Key::none(),
        setup: Setup::default(),
    };
    home.host.start::<Toy>(spec).unwrap();
    home.wishes(&["lamp"], Want::Left(End::PutBack));
    home.clock.run_for(secs(5));
    assert_eq!(shows(&lamp), [9; 6]);
}

#[test]
fn a_lit_light_is_noted_as_ours_again_while_it_is_lit() {
    let home = Home::new();
    home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(100, 2));
    home.clock.run_for(secs(1));
    let noted = home.journal.owed("lamp").unwrap().at;
    home.clock.run_for(secs(1_300));
    assert!(home.journal.owed("lamp").unwrap().at >= noted + 1_200);
}

/// Counts what is sent and keeps nothing.
#[test]
fn a_steady_picture_costs_no_allocation() {
    let home = Home::new();
    let setup = Setup {
        zones: Some(600),
        ..Setup::default()
    };
    let spec = LightSpec {
        id: "strip".to_string(),
        brand: "ddp".to_string(),
        place: at(7),
        identity: None,
        plug: None,
        key: Key::none(),
        setup,
    };
    // On this thread, which the clock then waits for.
    home.clock.counts(true);
    let hosted = Arc::<Hosted>::default();
    hosted.slot.wish(Wish {
        want: Want::Lit,
        turn: 1,
        source: 1,
        pressed: false,
    });
    let quiet = Arc::new(Quiet::default());
    let mut light = Light::<Ddp>::new(
        spec,
        Arc::clone(&hosted),
        Arc::clone(&quiet) as Arc<dyn HostTime>,
        Arc::new(home.net.clone()),
        Arc::clone(&home.journal),
    );
    let mut drawn = [picture(1, 600), picture(2, 600), picture(3, 600)];
    let mut one_each = |light: &mut Light<Ddp>, index: usize| {
        hosted.slot.put(1, &mut drawn[index % 3]);
        quiet.goes_on(ms(40));
        for _ in 0..3 {
            assert!(light.turn());
        }
    };
    (0..12).for_each(|index| one_each(&mut light, index));
    let (allocations, _) = alloc_count::measure(|| {
        (12..36).for_each(|index| one_each(&mut light, index));
    });
    assert_eq!(allocations, 0);
    assert_eq!(hosted.report().state, State::Lit);
}

/// A clock that never waits.
#[derive(Default)]
struct Quiet(Mutex<Duration>);

impl Quiet {
    fn goes_on(&self, time: Duration) {
        *self.0.lock().unwrap() += time;
    }
}

impl HostTime for Quiet {
    fn now(&self) -> Duration {
        *self.0.lock().unwrap()
    }

    fn wait(&self, _: &Slot, _: u64, _: Option<Duration>) {}

    fn wall(&self) -> u64 {
        0
    }
}

#[test]
fn a_light_of_the_list_comes_by_its_brand_and_goes_by_its_id() {
    use crate::test_wait::wait_until;

    // At an address nobody is at, and never wanted: not one byte is sent.
    let spec = |id: &str, brand: &str| LightSpec {
        id: id.to_string(),
        brand: brand.to_string(),
        place: Place::Net([192, 0, 2, 1].into()),
        identity: None,
        plug: None,
        key: Key::none(),
        setup: Setup::default(),
    };
    let host = Host::new(
        Cables::new(Arc::new(|_| false)),
        Arc::new(Journal::in_memory()),
        &Sockets::default(),
        Arc::new(|| ()),
    );
    assert!(host.add(spec("lamp", "a brand of a later build")).is_none());
    let first = host.add(spec("lamp", "wled")).expect("a thread");
    let again = host
        .add(spec("lamp", "wled"))
        .expect("another one in its place");
    assert!(!Arc::ptr_eq(&first, &again));
    assert!(Arc::ptr_eq(&host.light("lamp").unwrap(), &again));
    again.slot.found(Found::Again);
    host.remove("lamp");
    assert!(host.light("lamp").is_none());
    wait_until("its thread is over", || {
        let leaving = host.leaving.lock().unwrap();
        leaving.iter().all(|(_, light)| light.thread.is_finished())
    });
}
