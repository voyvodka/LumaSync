//! What the lighting tells a light, over its real thread: what an earlier run of the app left on it, and a
//! thread that changes meanwhile.

use super::*;
use crate::commands::lighting_mode::driven::{Driven, Run, Said, Shown};

const BY: u64 = 1;

/// The list has `light` as "lamp" from here on.
fn puts(driven: &Driven, light: &Arc<Hosted>) {
    if !driven.has("lamp") {
        driven.put_for_tests("lamp", true);
    }
    let mut row = driven.light_for_tests("lamp").unwrap();
    row.light = Arc::clone(light);
    driven.put(row);
}

fn runs(driven: &Driven, light: &Hosted, source: u64) {
    driven.runs(Some(Run {
        source,
        shown: Shown::All,
        borrowed: false,
        still: None,
    }));
    light.slot.put(source, &mut picture(100, 2));
}

/// A lamp that showed `9`, was lit, and was told `says` before the app ended. `hears`: it has power then.
fn left_by_an_earlier_run(says: Said, hears: bool) -> (Home, Arc<Mutex<Lamp>>) {
    let mut home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    let driven = Driven::default();
    puts(&driven, &light);
    runs(&driven, &light, 1);
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [100; 6]);
    lamp.lock().unwrap().has_power = hears;
    driven.ends(says, BY);
    driven.turn_is_over(false, says == Said::Paused);
    home.clock.run_for(secs(1));
    driven.close();
    home.ends(&[&light]);
    lamp.lock().unwrap().has_power = true;
    (home, lamp)
}

/// The app starts again behind the lock that the last run ended in. Put back, the lamp would light the room.
#[test]
fn a_lamp_that_is_dark_from_a_pause_stays_dark_until_somebody_is_back() {
    for a_mode_runs in [false, true] {
        let (home, lamp) = left_by_an_earlier_run(Said::Paused, true);
        assert_eq!(shows(&lamp), [0; 6]);
        let light = home.add::<Toy>("lamp", at(7), Setup::default());
        let driven = Driven::default();
        puts(&driven, &light);
        home.clock.run_for(secs(2));
        assert_eq!(shows(&lamp), [0; 6], "it is in the list and no more");

        driven.turn_is_over(false, true);
        home.clock.run_for(secs(10));
        assert_eq!(shows(&lamp), [0; 6], "a turn is over behind the lock");

        if a_mode_runs {
            runs(&driven, &light, 1);
        }
        driven.turn_is_over(false, false);
        home.clock.run_for(secs(2));
        let shown = if a_mode_runs { 100 } else { 9 };
        assert_eq!(shows(&lamp), [shown; 6]);
    }
}

/// Its last picture is on it still, and the user had switched it off.
#[test]
fn an_off_the_last_run_could_not_send_is_sent_behind_a_lock_and_stays() {
    let (home, lamp) = left_by_an_earlier_run(Said::Off, false);
    assert_eq!(shows(&lamp), [100; 6]);
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    let driven = Driven::default();
    puts(&driven, &light);
    driven.turn_is_over(false, true);
    home.clock.run_for(secs(2));
    assert_eq!(shows(&lamp), [0; 6]);
    driven.turn_is_over(false, false);
    home.clock.run_for(secs(2));
    assert_eq!(shows(&lamp), [0; 6], "nobody wanted it lit again");
}

/// Its row was changed while the room is locked.
#[test]
fn a_new_thread_in_a_pause_keeps_the_lamp_dark() {
    let home = Home::new();
    let lamp = home.net.lamp(at(7), Lamp::new("a", 9));
    let light = home.add::<Toy>("lamp", at(7), Setup::default());
    let driven = Driven::default();
    puts(&driven, &light);
    runs(&driven, &light, 1);
    home.clock.run_for(secs(1));
    driven.ends(Said::Paused, BY);
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [0; 6]);

    let again = home.add::<Toy>("lamp", at(7), Setup::default());
    puts(&driven, &again);
    driven.turn_is_over(false, true);
    home.clock.run_for(secs(10));
    assert_eq!(shows(&lamp), [0; 6]);

    runs(&driven, &again, 2);
    home.clock.run_for(secs(1));
    assert_eq!(shows(&lamp), [100; 6]);
}
