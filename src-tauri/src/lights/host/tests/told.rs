//! What a light says of itself, and whom it is looked for through.

use std::sync::atomic::Ordering;
use std::sync::{Arc, OnceLock};

use lights::driver::Trouble;

use super::*;

#[test]
fn a_light_that_answers_at_its_address_is_looked_for_nowhere_else() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    // It would hear a question to everybody too.
    let neighbour = home.net.lamp(at(8), Lamp::new("b", 9));
    let light = home.add::<Sought>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(2));
    assert_eq!(shows(&lamp), [200; 6]);
    assert_eq!(*home.net.asked.lock().unwrap(), [Asked::Only(at(7))]);
    assert!(neighbour.lock().unwrap().got.is_empty());
}

#[test]
fn a_light_that_hears_the_group_alone_is_found_by_one_question_to_it() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    lamp.lock().unwrap().hears_groups_only = true;
    let light = home.add::<Sought>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(3));
    assert_eq!(shows(&lamp), [200; 6]);
    let alone = Asked::Only(at(7));
    let asked = home.net.asked.lock().unwrap().clone();
    assert_eq!(asked, [alone.clone(), alone, Asked::Everybody]);
}

#[test]
fn a_light_that_answers_from_outside_the_network_is_not_followed_there() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    home.clock.run_for(secs(1));
    home.wishes(&["lamp"], Want::Left(End::PutBack));
    home.clock.run_for(secs(1));
    let away = |ip: [u8; 4]| home.net.moves(Place::Net(ip.into()));
    away([8, 8, 8, 8]);
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(60));
    let asked = home.net.asked.lock().unwrap().len();
    assert!(asked > 0, "it was looked for");
    assert_eq!(light.report().moved_to, None);
    assert_eq!(light.report().state, State::Opening);
    away([192, 168, 1, 30]);
    home.clock.run_for(secs(60));
    assert_eq!(light.report().moved_to, Some(at(30)));
    assert_eq!(shows(&lamp), [200; 6]);
}

#[test]
fn a_colour_given_before_the_count_is_known_fills_every_zone() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    lamp.lock().unwrap().zones = 5;
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    let colour = &mut Drawn {
        fills: true,
        ..picture(200, 1)
    };
    light.slot.put(1, colour);
    assert!(light.facts().is_none());
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [200; 15]);

    // Its owner has made it longer. Nobody gives the colour again.
    lamp.lock().unwrap().zones = 7;
    lamp.lock().unwrap().restarts();
    home.clock.run_for(secs(20));
    assert_eq!(shows(&lamp), [200; 21]);
    // A picture is for one count alone.
    light.slot.put(1, &mut picture(100, 5));
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [200; 21]);
}

/// Colours of its own are laid out where its zones are counted, and anew when there are more of them.
#[test]
fn a_painting_given_before_the_count_is_known_is_laid_over_the_zones_there_are() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    lamp.lock().unwrap().zones = 4;
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    let parts = |zones: usize| {
        let light = |zone| [if zone < zones / 2 { 1.0 } else { 0.0 }; 3];
        (0..zones).map(light).collect()
    };
    let colour = &mut Drawn {
        fills: true,
        parts: Some(Parts(Arc::new(parts))),
        ..picture(200, 1)
    };
    light.slot.put(1, colour);
    assert!(colour.parts.is_none(), "the next picture is not painted");
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [[255; 6], [0; 6]].concat());

    lamp.lock().unwrap().zones = 6;
    lamp.lock().unwrap().restarts();
    home.clock.run_for(secs(20));
    assert_eq!(shows(&lamp), [[255; 9], [0; 9]].concat());
}

#[test]
fn what_a_light_says_of_itself_has_an_end() {
    let home = Home::new();
    home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.wishes(&["lamp"], Want::Lit);
    home.clock.run_for(secs(1));
    let report = light.report();
    let met = report.met.unwrap();
    assert_eq!(met.name, Some("n".repeat(40)));
    assert_eq!(met.identity.as_deref(), Some("a"));
    assert_eq!(report.counts, (1..=64).collect::<Vec<_>>());
}

#[test]
fn a_stranger_is_told_from_a_light_that_is_silent() {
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
    let is = |light: &Hosted| {
        let report = light.report();
        (report.state, report.trouble, report.stranger)
    };
    home.wishes(&["lamp"], Want::Lit);
    home.clock.run_for(secs(5));
    let silent = Some(Trouble::Silent);
    assert_eq!(is(&light), (State::Opening, silent, true));
    lamp.lock().unwrap().has_power = false;
    home.clock.run_for(secs(40));
    assert_eq!(is(&light), (State::Opening, silent, false));
    lamp.lock().unwrap().has_power = true;
    home.clock.run_for(secs(40));
    assert_eq!(is(&light), (State::Opening, silent, true));
    home.wishes(&["lamp"], Want::Left(End::Dark));
    home.clock.run_for(ms(1));
    assert!(!light.report().stranger);
}

#[test]
fn a_light_is_at_rest_once_it_is_as_dark_as_it_was_wanted() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    let is = || (light.report().at_rest, light.report().owes);
    assert_eq!(is(), (false, false), "nothing was wanted of it");
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(1));
    assert_eq!(is(), (false, true));
    assert_eq!(light.report().has_state, Some(true));

    home.wishes(&["lamp"], Want::Paused);
    assert!(!light.report().at_rest, "its thread has not even looked");
    home.clock.run_for(secs(1));
    assert_eq!(is(), (true, true), "what was saved is still to come back");
    // The same again is nothing new to do.
    home.wishes(&["lamp"], Want::Paused);
    assert!(light.report().at_rest);
    home.wishes(&["lamp"], Want::Lit);
    assert!(!light.report().at_rest, "it is about to be lit");
    home.wishes(&["lamp"], Want::Paused);
    home.clock.run_for(secs(1));
    assert!(light.report().at_rest);
    home.wishes(&["lamp"], Want::Left(End::PutBack));
    home.clock.run_for(secs(1));
    assert_eq!((is(), shows(&lamp)), ((true, false), vec![9; 6]));

    // One that does not answer is not dark for all anybody knows.
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(1));
    lamp.lock().unwrap().has_power = false;
    home.wishes(&["lamp"], Want::Left(End::Dark));
    home.clock.run_for(secs(20));
    assert_eq!(is(), (false, true));
    lamp.lock().unwrap().restarts();
    home.clock.run_for(secs(60));
    assert_eq!(is(), (true, false));
}

#[test]
fn nobody_waits_for_a_light_without_its_plug_or_its_thread() {
    let (home, lamp, light) = a_lit_kit();
    lamp.lock().unwrap().is_out = true;
    home.clock.run_for(secs(5));
    assert!(!light.report().at_rest, "it is wanted lit");
    home.wishes(&["kit"], Want::Paused);
    home.clock.run_for(ms(10));
    assert!(light.report().at_rest);
    light.slot.close(home.clock.now(), false);
    home.clock.run_for(ms(10));
    assert_eq!(home.clock.threads(), 0);
    assert!(light.report().at_rest && light.report().owes);
}

#[test]
fn what_an_earlier_run_left_is_owed_before_anything_is_wanted() {
    let home = Home::new();
    home.net.lamp(at(7), Lamp::new("a", 9));
    let owed = Owed {
        brand: "toy".to_string(),
        identity: None,
        before: Some(serde_json::json!(77)),
        darkened: false,
        ends_dark: false,
        at: 1_000_000,
    };
    home.journal.owes("lamp", &owed);
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.clock.run_for(ms(1));
    assert!(light.report().owes && !light.report().at_rest);
}

#[test]
fn a_light_without_a_state_of_its_own_says_so() {
    let home = Home::new();
    home.net.wled(at(7), 60);
    let light = home.add::<Wled>("strip", at(7), Setup::default());
    assert_eq!(light.report().has_state, None);
    home.wishes(&["strip"], Want::Lit);
    home.clock.run_for(secs(1));
    assert_eq!(light.report().has_state, Some(false));
}

#[test]
fn a_report_is_told_when_it_is_another_one_and_not_for_every_picture() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    let told = || home.told.swap(0, Ordering::SeqCst);
    home.wishes(&["lamp"], Want::Lit);
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(1));
    assert_eq!(light.report().state, State::Lit);
    assert!(told() > 0);
    for shift in 0..100 {
        light.slot.put(1, &mut picture(shift, 2));
        home.clock.run_for(ms(40));
    }
    assert_eq!(told(), 0);
    lamp.lock().unwrap().has_power = false;
    home.clock.run_for(secs(30));
    assert!(told() > 0);
    assert_eq!(light.report().state, State::Silent);
    lamp.lock().unwrap().restarts();
    home.clock.run_for(secs(5));
    told();
    // It rested before, and rests again by a wish whose answer somebody waits for.
    home.wishes(&["lamp"], Want::Paused);
    home.clock.run_for(secs(1));
    assert!(told() > 0);
    home.wishes(&["lamp"], Want::Lit);
    home.wishes(&["lamp"], Want::Paused);
    assert!(!light.report().at_rest);
    home.clock.run_for(ms(1));
    assert!(light.report().at_rest && told() > 0);
}

#[test]
fn whoever_is_told_may_ask_for_the_report_and_the_facts() {
    let home = Home::new();
    home.net.lamp(at(7), Lamp::new("a", 9));
    let light = Arc::<OnceLock<Arc<Hosted>>>::default();
    let states = Arc::<Mutex<Vec<State>>>::default();
    let (of, seen) = (Arc::clone(&light), Arc::clone(&states));
    let host = Host::over(
        Arc::clone(&home.clock) as Arc<dyn HostTime>,
        Arc::new(home.net.clone()),
        Arc::clone(&home.journal),
        Arc::new(move || {
            if let Some(light) = of.get() {
                let _ = (light.facts(), light.lines());
                seen.lock().unwrap().push(light.report().state);
            }
        }),
    );
    let spec = LightSpec {
        id: "lamp".to_string(),
        brand: "toy".to_string(),
        place: at(7),
        identity: None,
        plug: None,
        key: Key::none(),
        setup: Setup::default(),
    };
    let hosted = light.get_or_init(|| host.start::<Toy>(spec).unwrap());
    let wish = Wish {
        want: Want::Lit,
        turn: 1,
        source: 1,
        pressed: false,
    };
    host.wish(&[("lamp", wish)]);
    hosted.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(1));
    assert_eq!(states.lock().unwrap().last(), Some(&State::Lit));
}

#[test]
fn a_light_keeps_its_last_forty_lines() {
    let home = Home::new();
    home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    home.clock.run_for(secs(3));
    let wish = Wish {
        want: Want::Lit,
        turn: 1,
        source: 1,
        pressed: true,
    };
    home.host.wish(&[("lamp", wish)]);
    light.slot.put(1, &mut picture(200, 2));
    home.clock.run_for(secs(1));
    let line = |what| Line { at: 3, what };
    let opened = Event::Opened {
        zones: 2,
        gap: ms(20),
    };
    let expected = [
        line(Event::Pressed),
        line(Event::State(State::Opening)),
        line(opened),
        line(Event::State(State::Lit)),
    ];
    assert_eq!(light.lines(), expected);

    let paused = Wish {
        want: Want::Paused,
        ..wish
    };
    home.host.wish(&[("lamp", paused)]);
    home.clock.run_for(secs(1));
    home.net.moves(at(30));
    home.host.wish(&[("lamp", wish)]);
    home.clock.run_for(secs(60));
    let lines = light.lines();
    let said = |what| lines.iter().any(|line| line.what == what);
    assert!(said(Event::Moved));
    assert!(said(Event::Trouble(Trouble::Silent)));

    for _ in 0..30 {
        home.host.wish(&[("lamp", paused)]);
        home.clock.run_for(secs(1));
        home.host.wish(&[("lamp", wish)]);
        light.slot.put(1, &mut picture(200, 2));
        home.clock.run_for(secs(1));
    }
    let lines = light.lines();
    assert_eq!(lines.len(), 40);
    assert!(lines.is_sorted_by_key(|line| line.at), "the oldest go");
    assert_eq!(lines[39].what, Event::State(State::Lit));
}

/// For the tests of whoever tells lights what to do: a light without a thread.
#[test]
fn a_light_without_a_thread_says_what_a_test_has_it_say() {
    let light = Hosted::wanted_lit();
    assert_eq!(light.wished().unwrap().want, Want::Lit);
    let rests = |report: &mut Report| report.at_rest = true;
    light.says(rests);
    assert!(light.report().at_rest);
    light.slot.wish(Wish {
        want: Want::Paused,
        ..light.wished().unwrap()
    });
    assert!(!light.report().at_rest, "said of the wish before");
    light.says(rests);
    assert!(light.report().at_rest);
}
