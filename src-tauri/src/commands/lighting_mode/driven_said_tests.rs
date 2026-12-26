use super::*;
use crate::lights::host::Report;

const DARK: Want = Want::Left(End::Dark);
const BACK: Want = Want::Left(End::PutBack);
/// The request everything here comes with.
const BY: u64 = 5;

fn driven() -> Driven {
    let driven = Driven::default();
    driven.put_for_tests("lamp", true);
    driven
}

fn light(driven: &Driven) -> DrivenLight {
    driven.lock().rows[0].light.clone()
}

fn wish(driven: &Driven) -> Wish {
    light(driven).light.wished().expect("a thread has a wish")
}

fn want(driven: &Driven) -> Want {
    wish(driven).want
}

/// Its thread has done what it was told.
fn hears(driven: &Driven) {
    light(driven)
        .light
        .says(|report: &mut Report| report.at_rest = true);
}

fn run(source: u64) -> Run {
    Run {
        source,
        shown: Shown::All,
        borrowed: false,
        still: None,
    }
}

fn borrowed(source: u64) -> Run {
    Run {
        borrowed: true,
        ..run(source)
    }
}

fn restoring(driven: &Driven) {
    driven.put(DrivenLight {
        restores: true,
        ..light(driven)
    });
}

/// How a light got its last word, and that word.
type Before = (&'static str, fn(&Driven), Want);

const LIT: Before = ("lit", |driven| driven.runs(Some(run(1))), Want::Lit);
const LIT_OVER_A_PAUSE: Before = (
    "lit by a test over a pause",
    |driven| {
        driven.runs(Some(run(1)));
        driven.ends(Said::Paused, BY);
        driven.runs(Some(borrowed(2)));
    },
    Want::Lit,
);
const PAUSED: Before = (
    "paused",
    |driven| {
        driven.runs(Some(run(1)));
        driven.ends(Said::Paused, BY);
    },
    Want::Paused,
);
const PUT_BACK: Before = (
    "put back",
    |driven| {
        driven.runs(Some(run(1)));
        driven.runs(None);
        driven.turn_is_over(false, false);
    },
    BACK,
);
const SWITCHED_OFF: Before = (
    "switched off",
    |driven| {
        driven.runs(Some(run(1)));
        driven.ends(Said::Off, BY);
    },
    DARK,
);

/// Nothing runs any more, and the turn is over with nobody behind it. `pausing` is what paused it still.
fn says(driven: &Driven, said: Option<Said>, pausing: bool) {
    driven.runs(None);
    if let Some(said) = said {
        driven.ends(said, BY);
    }
    driven.turn_is_over(false, pausing);
}

/// The whole table: what a light was told last, down, and what is said, across, while the user is away.
#[test]
fn a_light_is_left_by_what_it_was_told_last_and_what_was_said() {
    use Said::{Ended, Off, Paused};
    let table = [
        (LIT, [Want::Paused, DARK, Want::Paused, BACK]),
        (
            LIT_OVER_A_PAUSE,
            [Want::Paused, DARK, Want::Paused, Want::Paused],
        ),
        (PAUSED, [Want::Paused, DARK, Want::Paused, BACK]),
        (PUT_BACK, [BACK; 4]),
        (SWITCHED_OFF, [DARK; 4]),
    ];
    for ((name, before, is), row) in table {
        for (said, then) in [None, Some(Off), Some(Paused), Some(Ended)]
            .into_iter()
            .zip(row)
        {
            let driven = driven();
            before(&driven);
            assert_eq!(want(&driven), is, "{name}");
            says(&driven, said, true);
            assert_eq!(want(&driven), then, "{name}, then {said:?}");
        }
        // Switched off alone, it goes the way an Off goes.
        let driven = driven();
        before(&driven);
        driven.put(DrivenLight {
            on: false,
            ..light(&driven)
        });
        driven.turn_is_over(false, true);
        assert_eq!(want(&driven), row[1], "{name}, then its own switch");
        // And one with `restore` goes back at an Off.
        let driven = self::driven();
        restoring(&driven);
        before(&driven);
        says(&driven, Some(Off), true);
        assert_eq!(want(&driven), BACK, "{name}, with `restore`");
    }
}

/// With nothing to pause them they go back to what they were.
#[test]
fn a_light_that_nothing_pauses_is_put_back_when_nothing_runs() {
    for (name, before, is) in [LIT, LIT_OVER_A_PAUSE, PAUSED, PUT_BACK, SWITCHED_OFF] {
        for said in [None, Some(Said::Ended)] {
            let driven = driven();
            before(&driven);
            says(&driven, said, false);
            let then = if is == DARK { DARK } else { BACK };
            assert_eq!(want(&driven), then, "{name}, {said:?}");
        }
    }
}

/// What becomes of what an earlier run of the app left on it is the first turn's to say, not the start's: put
/// back in a pause it could come on over a lock screen, and right before it is lit it would blink.
#[test]
fn a_light_that_is_new_here_has_no_word_before_the_end_of_a_turn() {
    let word = |driven: &Driven| light(driven).light.wished().map(|wish| wish.want);
    let driven = driven();
    assert_eq!(word(&driven), None);
    driven.turn_is_over(true, false);
    assert_eq!(word(&driven), None, "another turn waits");
    driven.turn_is_over(false, true);
    assert_eq!(word(&driven), Some(Want::Paused), "the room is locked");
    driven.turn_is_over(false, false);
    assert_eq!(word(&driven), Some(BACK));

    // Its thread is another one by then.
    let driven = self::driven();
    driven.put(DrivenLight {
        light: Arc::default(),
        ..light(&driven)
    });
    assert_eq!(word(&driven), None);
    driven.runs(Some(run(1)));
    assert_eq!(word(&driven), Some(Want::Lit));

    for (says, then) in [
        ((|driven| driven.ends(Said::Off, BY)) as fn(&Driven), DARK),
        (|driven| driven.put_for_tests("lamp", false), DARK),
        (
            |driven| {
                driven.runs(Some(Run {
                    shown: Shown::Only(Vec::new()),
                    ..borrowed(1)
                }));
            },
            Want::Paused,
        ),
        (|driven| driven.ends(Said::Paused, BY), BACK),
        (|driven| driven.ends(Said::Ended, BY), BACK),
    ] {
        let driven = self::driven();
        says(&driven);
        driven.turn_is_over(false, false);
        assert_eq!(word(&driven), Some(then));
    }
}

/// What a light was left with is its last word, until something runs again.
#[test]
fn nothing_that_comes_after_an_off_puts_the_light_back() {
    let after: [fn(&Driven); 6] = [
        |driven| driven.ends(Said::Paused, BY),
        |driven| driven.ends(Said::Ended, BY),
        |driven| driven.runs(None),
        |driven| driven.turn_is_over(false, false),
        |driven| driven.turn_is_over(true, true),
        |driven| driven.ends(Said::Off, BY),
    ];
    for first in after {
        for second in after {
            let driven = driven();
            SWITCHED_OFF.1(&driven);
            first(&driven);
            second(&driven);
            assert_eq!(want(&driven), DARK);
            assert_eq!(driven.log().len(), 2, "it was told no more");
        }
    }
}

/// A light of the mode that a test does not name is dark for it, and no more than that.
#[test]
fn a_light_a_test_leaves_out_is_paused_and_comes_back_with_the_mode() {
    let driven = driven();
    driven.runs(Some(run(1)));
    let without = Run {
        shown: Shown::Only(vec!["other".into()]),
        ..borrowed(2)
    };
    driven.runs(Some(without.clone()));
    assert_eq!(want(&driven), Want::Paused);
    driven.runs(Some(run(3)));
    assert_eq!((want(&driven), wish(&driven).source), (Want::Lit, 3));

    // The mode does not come back, and nothing pauses the lights.
    driven.runs(Some(without.clone()));
    driven.runs(None);
    driven.turn_is_over(false, false);
    assert_eq!(want(&driven), BACK);

    // Off already, it is nothing to the test.
    driven.runs(Some(run(4)));
    driven.ends(Said::Off, BY);
    driven.runs(Some(without));
    assert_eq!(want(&driven), DARK);
}

/// What the lamp was before is saved from before that Off: put back, it comes on in a room whose lights
/// were switched off.
#[test]
fn an_off_a_light_has_not_heard_is_what_a_borrowed_run_over_it_goes_back_to() {
    for heard in [false, true] {
        for end in [None, Some(Said::Ended), Some(Said::Paused)] {
            let driven = driven();
            SWITCHED_OFF.1(&driven);
            if heard {
                hears(&driven);
            }
            driven.runs(Some(borrowed(2)));
            driven.runs(Some(borrowed(3)));
            assert_eq!(want(&driven), Want::Lit);
            says(&driven, end, end == Some(Said::Paused));
            let then = match (heard, end) {
                (false, _) => DARK,
                (true, Some(Said::Paused)) => Want::Paused,
                (true, _) => BACK,
            };
            assert_eq!(want(&driven), then, "heard: {heard}, {end:?}");
        }
    }

    // Out of its plug it is as dark as can be, and rests. What it showed is still ours to end.
    let driven = driven();
    SWITCHED_OFF.1(&driven);
    light(&driven).light.says(|report| {
        (report.at_rest, report.owes) = (true, true);
    });
    driven.runs(Some(borrowed(2)));
    says(&driven, None, false);
    assert_eq!(want(&driven), DARK);

    // A test that leaves it out ends what the last one showed on it.
    let driven = self::driven();
    SWITCHED_OFF.1(&driven);
    driven.runs(Some(borrowed(2)));
    driven.runs(Some(Run {
        shown: Shown::Only(Vec::new()),
        ..borrowed(3)
    }));
    assert_eq!(want(&driven), DARK);

    // A mode the user chose is another wish than that Off.
    let driven = self::driven();
    SWITCHED_OFF.1(&driven);
    driven.runs(Some(borrowed(2)));
    driven.runs(Some(run(3)));
    says(&driven, None, false);
    assert_eq!(want(&driven), BACK);
}

#[test]
fn a_pause_that_is_over_with_nothing_after_it_puts_the_light_back() {
    for (name, before, _) in [PAUSED, LIT_OVER_A_PAUSE] {
        let driven = driven();
        before(&driven);
        driven.runs(None);
        driven.turn_is_over(false, false);
        assert_eq!(want(&driven), BACK, "{name}");
    }
    // One that was only just said is not over, whatever the end of the turn knows.
    let driven = driven();
    PAUSED.1(&driven);
    driven.lock().said = Some(Said::Paused);
    driven.turn_is_over(false, false);
    assert_eq!(want(&driven), Want::Paused);
}

/// The turn behind it is an Off, or a mode: put back now, the lamp would come on before it goes dark.
#[test]
fn a_turn_that_was_overtaken_leaves_a_light_as_it_is() {
    let driven = driven();
    driven.runs(Some(run(1)));
    driven.runs(None);
    driven.turn_is_over(true, false);
    assert_eq!(want(&driven), Want::Lit);
    driven.ends(Said::Off, BY);
    assert_eq!(want(&driven), DARK);
}

#[test]
fn an_off_is_taken_back_by_the_next_run_alone() {
    let driven = driven();
    driven.runs(Some(run(1)));
    {
        // As a turn says it that breaks off before the lights were told.
        let mut told = driven.lock();
        (told.run, told.said) = (None, Some(Said::Off));
    }
    driven.runs(None);
    driven.ends(Said::Paused, BY);
    assert_eq!(want(&driven), DARK);
}

#[test]
fn a_press_takes_a_light_back_once_and_an_off_forgets_it() {
    let driven = driven();
    driven.put_for_tests("other", true);
    let pressed = |driven: &Driven, id: &str| {
        let log = driven.log();
        let last = log.iter().rfind(|word| word.id == id).unwrap();
        last.wish.pressed
    };
    driven.press(Press::All, BY);
    driven.runs(Some(run(1)));
    assert!(pressed(&driven, "lamp") && pressed(&driven, "other"));
    let told = driven.log().len();
    driven.turn_is_over(false, false);
    assert_eq!(driven.log().len(), told, "nothing was said anew");

    // Nothing about the light changed but that it was chosen.
    driven.press(Press::One("lamp".into()), BY);
    driven.turn_is_over(false, false);
    assert_eq!(driven.log().len(), told + 1);
    assert!(pressed(&driven, "lamp"));

    driven.press(Press::All, BY);
    driven.ends(Said::Off, BY);
    driven.runs(Some(run(2)));
    assert!(!pressed(&driven, "lamp"));

    // Refused: whatever lights hours later is no press.
    driven.runs(None);
    driven.press(Press::All, BY);
    driven.turn_is_over(true, false);
    driven.turn_is_over(false, false);
    driven.runs(Some(run(3)));
    assert!(!pressed(&driven, "lamp"));

    // A mode is chosen while the light is off, and it comes on by itself hours later.
    driven.put_for_tests("lamp", false);
    driven.press(Press::All, BY);
    driven.runs(Some(run(4)));
    driven.turn_is_over(false, false);
    driven.put_for_tests("lamp", true);
    driven.turn_is_over(false, false);
    assert!(!pressed(&driven, "lamp"));

    // The Off is still ending the run when the user has chosen another mode.
    driven.press(Press::All, BY + 1);
    driven.ends(Said::Off, BY);
    driven.turn_is_over(true, false);
    driven.runs(Some(run(5)));
    assert!(pressed(&driven, "lamp"));
}

/// Without a wish it would wait for ever, and the list would call it ready.
#[test]
fn a_new_thread_is_given_the_word_its_light_had() {
    let fresh = |driven: &Driven| {
        driven.put(DrivenLight {
            light: Arc::default(),
            ..light(driven)
        });
    };
    for (name, before, is) in [LIT, LIT_OVER_A_PAUSE, PAUSED, PUT_BACK, SWITCHED_OFF] {
        let driven = driven();
        before(&driven);
        let was = wish(&driven);
        fresh(&driven);
        let now = wish(&driven);
        assert_eq!(now.want, is, "{name}");
        assert_eq!(now.source, was.source);
        assert!(now.turn > was.turn);
        // What it is owed is not forgotten with the thread.
        says(&driven, None, true);
        let then = if is == Want::Lit { Want::Paused } else { is };
        assert_eq!(want(&driven), then, "{name}");
    }
}

/// A turn that is still under way would light what the host has just put back.
#[test]
fn nobody_is_told_anything_once_the_app_quits() {
    let driven = driven();
    driven.runs(Some(run(1)));
    driven.close();
    let told = driven.log();
    driven.press(Press::All, BY);
    driven.runs(Some(run(2)));
    driven.ends(Said::Off, BY);
    driven.turn_is_over(false, false);
    driven.put_for_tests("other", true);
    assert_eq!(driven.log(), told);
    assert!(!driven.has("other"));
}

/// A blink lights it over whatever its last word was, and leaves it that word.
#[test]
fn a_blink_leaves_a_light_the_word_it_had() {
    for (name, before, is) in [LIT, LIT_OVER_A_PAUSE, PAUSED, PUT_BACK, SWITCHED_OFF] {
        for heard in [false, true] {
            let driven = Arc::new(self::driven());
            before(&driven);
            let was = wish(&driven);
            if heard {
                hears(&driven);
            }
            let blink = driven.blink("lamp").unwrap();
            let lit = wish(&driven);
            assert_eq!((lit.want, lit.pressed), (Want::Lit, true), "{name}");
            assert_ne!(lit.source, was.source);
            assert!(blink.shows(false));
            // The end of a turn is nothing to it, but for one that is paused: with no pause it is put back.
            if is != Want::Paused {
                driven.turn_is_over(false, false);
            }
            assert!(blink.shows(true));
            drop(blink);
            let now = wish(&driven);
            // What it read as it began was dark already.
            let then = if is == DARK && heard { BACK } else { is };
            assert_eq!(
                (now.want, now.source),
                (then, was.source),
                "{name}, {heard}"
            );
            assert!(now.turn > lit.turn);
        }
    }
}

/// Its word stays, and it would shine on into the locked room.
#[test]
fn a_room_that_is_to_be_dark_ends_a_blink_over_a_light_that_was_dark_already() {
    type Says = fn(&Driven);
    let ends: [(&str, Says); 3] = [
        ("a lock", |driven| driven.turn_is_over(false, true)),
        ("a pause", |driven| driven.ends(Said::Paused, BY)),
        ("an Off", |driven| driven.ends(Said::Off, BY)),
    ];
    for (name, before, _) in [PAUSED, PUT_BACK, SWITCHED_OFF] {
        for (what, ends) in ends {
            let driven = Arc::new(self::driven());
            before(&driven);
            let blink = driven.blink("lamp").unwrap();
            ends(&driven);
            assert!(!blink.shows(true), "{name}, {what}");
            assert_ne!(want(&driven), Want::Lit, "{name}, {what}");
            let told = wish(&driven);
            drop(blink);
            assert_eq!(wish(&driven), told);
        }
    }
}

#[test]
fn a_blink_is_over_with_the_next_word_and_not_with_a_run_that_starts_anew() {
    let driven = Arc::new(self::driven());
    driven.runs(Some(run(1)));
    let blink = driven.blink("lamp").unwrap();
    assert_eq!(driven.blink("lamp").err(), Some(NoBlink::Blinks));
    driven.runs(Some(run(2)));
    assert!(blink.shows(true), "a setting was saved");
    drop(blink);
    assert_eq!((want(&driven), wish(&driven).source), (Want::Lit, 2));

    let blink = driven.blink("lamp").unwrap();
    driven.ends(Said::Off, BY);
    assert_eq!(want(&driven), DARK);
    assert!(!blink.shows(true));
    let told = wish(&driven);
    drop(blink);
    assert_eq!(wish(&driven), told);

    // One that begins to run is seen at once.
    let blink = driven.blink("lamp").unwrap();
    driven.runs(Some(run(3)));
    assert!(!blink.shows(true));
    assert_eq!(wish(&driven).source, 3);

    // Its thread is another one.
    let blink = driven.blink("lamp").unwrap();
    let row = light(&driven);
    let new = Arc::<Hosted>::default();
    driven.put(DrivenLight {
        light: Arc::clone(&new),
        ..row
    });
    assert!(!blink.shows(true));
    assert_eq!(new.wished().unwrap().source, 3);
    drop(blink);
    driven.take_out("lamp");
    assert_eq!(driven.blink("lamp").err(), Some(NoBlink::NotThere));
}

/// The host puts back what is lit at the end. Lit over an Off, that would light the room.
#[test]
fn a_light_that_is_lit_over_an_off_or_a_pause_is_dark_when_the_app_quits() {
    for (name, before, is) in [PAUSED, SWITCHED_OFF, PUT_BACK] {
        let blinks = Arc::new(self::driven());
        before(&blinks);
        let blink = blinks.blink("lamp").unwrap();
        blinks.close();
        assert_eq!(want(&blinks), is, "{name}");
        assert!(!blink.shows(true));
        drop(blink);
        assert_eq!(want(&blinks), is, "{name}");
        assert_eq!(blinks.blink("lamp").err(), Some(NoBlink::NotThere));
    }
    for (_, before, is) in [PAUSED, SWITCHED_OFF] {
        let driven = driven();
        before(&driven);
        driven.runs(Some(borrowed(7)));
        assert_eq!(want(&driven), Want::Lit);
        driven.close();
        assert_eq!(want(&driven), is);
    }
    let driven = driven();
    driven.runs(Some(run(1)));
    driven.close();
    assert_eq!(want(&driven), Want::Lit, "the host puts it back");
}

/// By its row's id, for as many zones as it turns out to have. A light nobody painted is given what it always was.
#[test]
fn a_painted_light_is_given_its_own_colours() {
    let payload = |painted: serde_json::Value| -> SolidColorPayload {
        serde_json::from_value(serde_json::json!({
            "r": 0, "g": 255, "b": 0, "brightness": 0.5, "painted": painted }))
        .unwrap()
    };
    let given = |painted| {
        let driven = driven();
        let still = Still::new(payload(painted), &ColorCorrectionConfig::default());
        driven.runs(Some(Run {
            still: Some(still),
            ..run(1)
        }));
        light(&driven).light.given().unwrap()
    };
    let half =
        serde_json::json!([{ "from": 0, "to": 5000, "r": 255, "g": 0, "b": 0, "share": 40 }]);
    let own = given(serde_json::json!({ "lamp": half }));
    let parts = own.parts.unwrap().0;
    let (red, green) = ([0.4, 0.0, 0.0], own.light[0]);
    assert_eq!(parts(4), [red, red, green, green]);
    assert_eq!(parts(1), [green]);
    assert!(own.fills && own.level == 0.5);
    for others in [serde_json::json!({}), serde_json::json!({ "shelf": half })] {
        assert!(given(others).parts.is_none());
    }
}

/// Solid has no worker, so what a light shows is given with the word that lights it, and only then.
#[test]
fn a_run_without_a_worker_gives_its_colour_to_whoever_is_lit() {
    let still = |level: u8| {
        let payload = SolidColorPayload {
            r: level,
            g: level,
            b: level,
            brightness: 1.0,
            kelvin: None,
            painted: None,
        };
        Still::new(payload, &ColorCorrectionConfig::default())
    };
    let given = |driven: &Driven| {
        let given = light(driven).light.given();
        given.map(|given| {
            (
                (given.light[0][0].powf(1.0 / 2.2) * 255.0).round(),
                given.fills,
            )
        })
    };
    let driven = driven();
    driven.runs(Some(Run {
        still: Some(still(10)),
        ..run(1)
    }));
    assert_eq!(given(&driven), Some((10.0, true)));
    driven.turn_is_over(false, false);
    assert_eq!(given(&driven), None, "it has it");
    driven.fill(2, still(20));
    assert_eq!(given(&driven), None, "that is another run's");
    driven.fill(1, still(30));
    assert_eq!(given(&driven), Some((30.0, true)));

    let driven = Arc::new(driven);
    let blink = driven.blink("lamp").unwrap();
    assert_eq!(given(&driven), Some((255.0, true)));
    driven.fill(1, still(40));
    assert_eq!(given(&driven), None);
    drop(blink);
    assert_eq!(given(&driven), Some((40.0, true)), "the newest one");

    driven.ends(Said::Paused, BY);
    driven.fill(1, still(50));
    assert_eq!(given(&driven), None);
}

/// Before the computer sleeps. One that is to stay lit would be waited for in vain.
#[test]
fn a_light_that_is_wanted_dark_is_waited_for_and_one_that_is_lit_is_not() {
    let driven = driven();
    let is_dark = |driven: &Driven| driven.is_dark_by(Instant::now());
    assert!(is_dark(&driven), "nobody told it anything");
    driven.runs(Some(run(1)));
    assert!(is_dark(&driven));
    driven.ends(Said::Paused, BY);
    assert!(!is_dark(&driven));
    hears(&driven);
    assert!(is_dark(&driven));
}

#[test]
fn only_a_light_that_is_on_counts() {
    let driven = Driven::default();
    assert!(!driven.any_on());
    driven.put_for_tests("lamp", false);
    assert!(driven.has("lamp") && !driven.any_on());
    driven.runs(Some(run(1)));
    assert_eq!(want(&driven), DARK);
    driven.put_for_tests("lamp", true);
    assert!(driven.any_on() && driven.any_on_of(&["lamp".into()]));
    driven.take_out("lamp");
    assert!(!driven.any_on() && !driven.has("lamp") && driven.is_empty());
}
