use lights::driver::*;
use lights::life::{Life, State, Step, Want};

const OFF: Want = Want::Left(End::Dark);

fn network() -> Life {
    let mut life = Life::new(false, false);
    life.wants(Want::Lit, true, ms(0));
    life
}

fn cable() -> Life {
    let mut life = Life::new(true, true);
    life.wants(Want::Lit, true, ms(0));
    life
}

/// Opened and entered at `now`.
fn light(life: &mut Life, now: Duration) {
    assert_eq!(life.next(now, true), Step::Open);
    life.looked(Some(false), None);
    assert_eq!(life.next(now, true), Step::Enter);
    life.entering(false);
    life.entered(now);
    assert_eq!(life.next(now, true), Step::Stream);
}

/// When it is opened, while every opening ends in `trouble`.
fn openings(life: &mut Life, until: u64, trouble: Trouble) -> Vec<u64> {
    let mut tries = vec![];
    for now in 0..until {
        if life.next(ms(now), true) == Step::Open {
            tries.push(now / 1000);
            life.failed(trouble, ms(now));
        }
    }
    tries
}

#[test]
fn a_light_without_a_picture_is_read_and_not_touched() {
    let mut life = network();
    assert_eq!(life.next(ms(0), false), Step::Open);
    life.looked(Some(false), None);
    assert_eq!(life.next(ms(0), false), Step::Wait(None));
    assert_eq!(life.next(ms(1), true), Step::Enter);
}

#[test]
fn an_absent_light_is_tried_on_the_ladder_without_an_end() {
    let mut life = network();
    let tries = openings(&mut life, 110_000, Trouble::Silent);
    assert_eq!(tries, [0, 1, 3, 8, 18, 48, 78, 108]);
    assert_eq!(life.state(), State::Opening);
    assert_eq!(life.trouble(), Some(Trouble::Silent));
    life.found(ms(110_000));
    assert_eq!(life.next(ms(110_000), true), Step::Open, "it was seen");
}

#[test]
fn a_light_that_needs_the_user_is_not_asked_again_before_a_press() {
    let mut life = network();
    let locked = Trouble::NeedsUser(UserStep::AllowLocalControl);
    assert_eq!(openings(&mut life, 100_000, locked), [0]);
    assert_eq!(life.state(), State::Blocked(locked));
    life.found(secs(100));
    life.wants(Want::Lit, false, secs(100));
    assert_eq!(life.next(secs(100), true), Step::Wait(None));
    life.wants(Want::Lit, true, secs(100));
    assert_eq!(life.next(secs(100), true), Step::Open);
}

#[test]
fn a_refusal_while_it_streams_blocks_it_with_the_reason() {
    let mut life = network();
    light(&mut life, ms(0));
    life.heard(News::Trouble(Trouble::NeedsPairing), secs(9));
    assert_eq!(life.state(), State::Blocked(Trouble::NeedsPairing));
}

#[test]
fn a_light_a_person_took_is_left_alone_until_a_press() {
    let mut life = network();
    light(&mut life, ms(0));
    life.heard(News::TakenOver, secs(9));
    assert_eq!(life.state(), State::Taken);
    assert_eq!(life.next(secs(9), true), Step::LastWord);
    life.said(secs(9));
    assert_eq!(life.state(), State::Taken);
    assert!(!life.owes(), "nothing is put back on it");
    life.wants(OFF, false, secs(10));
    assert_eq!(life.next(secs(10), true), Step::Close);
    life.closed();
    life.wants(Want::Lit, false, secs(20));
    assert_eq!(life.next(secs(20), true), Step::Wait(None));
    life.wants(Want::Lit, true, secs(30));
    assert_eq!(life.next(secs(30), true), Step::Open);
}

/// Read before that, what is left of ours in it would be saved as the user's.
#[test]
fn a_press_waits_for_the_last_word() {
    let mut life = network();
    light(&mut life, ms(0));
    life.heard(News::TakenOver, secs(9));
    life.wants(OFF, false, secs(9));
    life.wants(Want::Lit, true, secs(9));
    assert!(life.owes(), "what was saved still stands");
    life.failed(Trouble::Cancelled, secs(9));
    assert_eq!(life.next(secs(9), true), Step::LastWord);
    life.said(secs(10));
    assert!(!life.owes());
    assert_eq!(life.next(secs(10), true), Step::Open);
}

#[test]
fn a_last_word_that_got_lost_is_said_again_for_half_a_minute() {
    let mut life = network();
    light(&mut life, ms(0));
    life.heard(News::TakenOver, secs(100));
    let mut said = vec![];
    for now in 100..200 {
        if life.next(secs(now), true) == Step::LastWord {
            said.push(now);
            life.failed(Trouble::Silent, secs(now));
        }
    }
    assert_eq!(said, [100, 101, 103, 108, 118, 148]);
    assert_eq!(life.state(), State::Taken);
    assert!(!life.owes());

    let mut life = network();
    light(&mut life, ms(0));
    life.heard(News::TakenOver, secs(100));
    life.wants(Want::Lit, true, secs(100));
    life.failed(Trouble::Silent, secs(100));
    assert_eq!(life.next(secs(100), true), Step::Open, "somebody waits");
}

#[test]
fn a_light_that_loses_each_session_climbs_the_ladder() {
    let mut life = network();
    let (mut now, mut waits) = (ms(0), vec![]);
    for _ in 0..6 {
        light(&mut life, now);
        now += secs(10);
        life.heard(News::SessionLost, now);
        let again = life.next_try().unwrap();
        waits.push((again - now).as_secs());
        now = again;
    }
    assert_eq!(waits, [1, 2, 5, 10, 30, 30]);
    light(&mut life, now);
    life.heard(News::SessionLost, now + secs(60));
    assert_eq!(life.next_try(), Some(now + secs(61)), "it had held");
}

#[test]
fn a_light_back_from_a_silence_is_opened_again_once() {
    let mut life = network();
    light(&mut life, ms(0));
    life.silent();
    assert_eq!(life.state(), State::Silent);
    assert_eq!(life.next(secs(20), true), Step::Stream, "slowly, but on");
    life.heard(News::Noise, secs(20));
    assert_eq!(life.state(), State::Silent);
    life.heard(News::TakenOver, secs(21));
    light(&mut life, secs(21));
}

#[test]
fn a_cable_waits_for_its_plug() {
    let mut life = cable();
    light(&mut life, ms(0));
    life.failed(Trouble::Gone, secs(5));
    assert_eq!(life.state(), State::Unplugged);
    assert!(!life.owes(), "without its cable it is dark by itself");
    assert_eq!(life.next(secs(3600), true), Step::Wait(None));
    life.found(secs(3600));
    assert_eq!(
        life.next(secs(3600), true),
        Step::Wait(Some(secs(3600) + ms(500)))
    );
    light(&mut life, secs(3600) + ms(500));
}

/// A strip that keeps its brightness without power still has ours when it is plugged in again.
#[test]
fn what_was_saved_outlives_a_pulled_cable() {
    for (want, step) in [
        (Want::Lit, Step::Enter),
        (Want::Left(End::PutBack), Step::Leave(End::PutBack)),
    ] {
        let mut life = cable();
        life.looked(None, None);
        life.entering(true);
        life.entered(ms(0));
        life.failed(Trouble::Gone, secs(5));
        life.wants(want, false, secs(6));
        assert_eq!(life.next(secs(3600), true), Step::Wait(None));
        assert!(life.owes());
        life.found(secs(3600));
        assert_eq!(life.next(secs(3601), true), Step::Open);
        assert!(life.looked(None, None), "what was saved still stands");
        assert_eq!(life.next(secs(3601), true), step);
    }
}

#[test]
fn a_cable_gets_two_tries_because_each_resets_the_board() {
    let mut life = cable();
    assert_eq!(openings(&mut life, 60_000, Trouble::Silent), [0, 2]);
    assert_eq!(life.state(), State::Blocked(Trouble::Silent));
    life.found(secs(60));
    assert_eq!(life.next(secs(61), true), Step::Open);
}

/// Opening a HID device resets nothing, and a header on a mainboard has no plug to pull: after a start of the
/// computer the maker's own program may still have it.
#[test]
fn a_hid_device_is_tried_on_the_ladder_without_an_end() {
    let hid = || {
        let mut life = Life::new(true, false);
        life.wants(Want::Lit, true, ms(0));
        life
    };
    let tries = openings(&mut hid(), 60_000, Trouble::Silent);
    assert_eq!(tries, [0, 1, 3, 8, 18, 48]);

    let mut life = hid();
    light(&mut life, ms(0));
    life.failed(Trouble::Gone, secs(5));
    assert_eq!(life.state(), State::Unplugged);
    assert_eq!(life.next(secs(3600), true), Step::Wait(None));
}

/// The port was held by another program for a moment, and then the computer is locked or the app quits. The
/// strip still shows our last picture.
#[test]
fn a_blocked_light_is_tried_again_for_the_end_it_is_owed() {
    let blocked = |trouble| {
        let mut life = cable();
        light(&mut life, ms(0));
        life.entering(true);
        life.entered(ms(0));
        life.failed(trouble, secs(5));
        if life.state() == State::Opening {
            assert_eq!(life.next(secs(7), true), Step::Open);
            life.failed(trouble, secs(7));
        }
        assert_eq!(life.state(), State::Blocked(trouble));
        life
    };
    for want in [Want::Paused, Want::Left(End::PutBack), OFF] {
        let mut life = blocked(Trouble::Silent);
        life.wants(want, false, secs(60));
        assert_eq!(life.next(secs(60), true), Step::Open, "{want:?}");
        life.looked(None, None);
        assert!(matches!(life.next(secs(60), true), Step::Leave(_)));

        let mut hung = blocked(Trouble::NeedsUser(UserStep::Replug));
        hung.wants(want, false, secs(60));
        assert!(hung.owes());
        assert_eq!(hung.next(secs(60), true), Step::Wait(None), "no writes");
    }
    // Nothing of ours is in it.
    let mut life = network();
    life.failed(Trouble::NeedsPairing, ms(0));
    life.wants(Want::Paused, false, secs(60));
    assert_eq!(life.next(secs(60), true), Step::Wait(None));
}

/// Each try resets the board, for as long as ten minutes.
#[test]
fn an_end_that_a_board_does_not_take_is_tried_ever_more_rarely() {
    let mut life = cable();
    light(&mut life, ms(0));
    life.wants(OFF, true, ms(0));
    let mut opened = vec![];
    for now in 0..200 {
        match life.next(secs(now), false) {
            Step::Open => opened.push(now),
            Step::Leave(_) => {}
            _ => continue,
        }
        life.failed(Trouble::Silent, secs(now));
    }
    assert!(opened.len() <= 6, "{opened:?}");
}

#[test]
fn a_hung_device_and_a_pulled_cable_are_told_apart() {
    let hung = Trouble::NeedsUser(UserStep::Replug);
    let mut life = cable();
    light(&mut life, ms(0));
    life.failed(hung, secs(5));
    assert_eq!(life.state(), State::Blocked(hung));
    life.found(secs(9));
    assert_eq!(life.next(secs(10), true), Step::Open, "it was replugged");

    let mut life = cable();
    light(&mut life, ms(0));
    life.wants(OFF, true, secs(5));
    life.failed(hung, secs(5));
    assert_eq!(
        life.next(secs(60), true),
        Step::Wait(None),
        "no more writes"
    );
}

#[test]
fn a_connection_that_closed_is_no_cable() {
    let mut life = network();
    light(&mut life, ms(0));
    life.failed(Trouble::Gone, secs(5));
    assert_eq!(life.state(), State::Opening);
    assert_eq!(life.next_try(), Some(secs(6)));
}

#[test]
fn off_leaves_at_once_and_lets_the_link_go() {
    let mut life = network();
    light(&mut life, ms(0));
    life.wants(OFF, true, secs(1));
    assert_eq!(life.next(secs(1), true), Step::Leave(End::Dark));
    life.left(End::Dark);
    assert_eq!(life.next(secs(1), true), Step::Close);
    life.closed();
    assert_eq!(life.next(secs(1), true), Step::Wait(None));
    assert_eq!(life.state(), State::Off);
}

#[test]
fn a_serial_port_stays_open_after_an_off() {
    let mut life = cable();
    light(&mut life, ms(0));
    life.wants(OFF, true, secs(1));
    life.left(End::Dark);
    assert_eq!(life.next(secs(1), true), Step::Wait(None));
}

/// Lit, then dark because the screen is locked.
fn paused() -> Life {
    let mut life = network();
    light(&mut life, ms(0));
    life.wants(Want::Paused, false, secs(1));
    assert_eq!(life.next(secs(1), true), Step::Leave(End::Dark));
    life.left(End::Dark);
    assert_eq!(life.next(secs(1), true), Step::Close);
    life.closed();
    assert_eq!(life.next(secs(9), true), Step::Wait(None));
    assert!(life.owes() && life.is_darkened());
    life
}

#[test]
fn a_pause_keeps_what_was_saved_as_long_as_the_light_is_dark() {
    for (dark, stands) in [(Some(true), true), (Some(false), false), (None, true)] {
        let mut life = paused();
        life.wants(Want::Lit, false, secs(9));
        assert_eq!(life.next(secs(9), true), Step::Open);
        assert_eq!(life.looked(None, dark), stands, "{dark:?}");
        assert_eq!(life.next(secs(9), true), Step::Enter);

        let mut life = paused();
        life.wants(Want::Left(End::PutBack), false, secs(9));
        assert_eq!(life.next(secs(9), true), Step::Open);
        life.looked(Some(false), dark);
        if dark != Some(true) {
            assert!(!life.owes(), "{dark:?}");
            continue;
        }
        assert_eq!(
            life.next(secs(9), false),
            Step::Enter,
            "`leave` lights none"
        );
        life.entering(true);
        life.entered(secs(9));
        assert_eq!(life.next(secs(9), false), Step::Leave(End::PutBack));
    }
}

/// The app has ended in a pause, or was ended, and the light is dark for as long as that takes.
#[test]
fn a_pause_outlives_the_app() {
    for (dark, stands) in [(Some(true), true), (Some(false), false), (None, true)] {
        let life = Life::new(false, false).owing(End::PutBack, true, secs(90_000), ms(0));
        let mut life = life.darkened();
        life.wants(Want::Lit, false, ms(0));
        assert_eq!(life.looked(None, dark), stands, "{dark:?}");
    }
}

#[test]
fn an_off_ends_a_pause_and_a_pause_wakes_no_light_that_is_off() {
    let mut life = paused();
    life.wants(OFF, true, secs(9));
    assert!(!life.owes(), "it is dark, as it was asked to be");
    assert_eq!(life.next(secs(9), true), Step::Wait(None));
    life.wants(Want::Paused, false, secs(10));
    life.wants(Want::Left(End::PutBack), false, secs(11));
    assert_eq!(life.next(secs(11), true), Step::Wait(None));
}

/// A light whose row changed, or that an app is killed over, has a new life, and the first word it is given
/// is the one it had.
#[test]
fn a_pause_is_the_first_word_of_a_new_life_too() {
    let owing = |end| Life::new(false, false).owing(end, true, secs(1), ms(0));
    let mut life = owing(End::PutBack).darkened();
    life.wants(Want::Paused, false, secs(1));
    assert_eq!(life.next(secs(1), true), Step::Wait(None), "it stays dark");
    assert!(life.owes() && life.is_darkened());
    life.wants(Want::Left(End::PutBack), false, secs(9));
    assert_eq!(life.next(secs(9), true), Step::Open);

    // One that was lit at the time goes dark, and what was saved of it stands.
    let mut life = owing(End::PutBack);
    life.wants(Want::Paused, false, secs(1));
    life.looked(Some(true), None);
    assert_eq!(life.next(secs(1), true), Step::Leave(End::Dark));
    life.left(End::Dark);
    assert!(life.owes() && life.is_darkened());

    // Not once it was told how it ends, or that end would not come.
    for end in [End::PutBack, End::Dark] {
        let mut life = owing(End::PutBack);
        life.wants(Want::Left(end), false, secs(1));
        life.wants(Want::Paused, false, secs(2));
        life.looked(Some(true), None);
        assert_eq!(life.next(secs(2), true), Step::Leave(end));
    }

    let mut life = network();
    life.wants(Want::Paused, false, secs(1));
    assert_eq!(
        life.next(secs(1), true),
        Step::Wait(None),
        "nothing is owed"
    );
}

/// The first word of a run to a light nobody wants lit is that it is as it was.
#[test]
fn an_off_that_was_not_heard_is_still_one_in_the_next_life() {
    for word in [Want::Left(End::PutBack), Want::Paused, OFF] {
        let mut life = Life::new(false, false).owing(End::Dark, true, secs(1), ms(0));
        life.wants(word, false, ms(0));
        assert!(life.ends_dark());
        life.looked(Some(true), None);
        assert_eq!(life.next(ms(0), true), Step::Leave(End::Dark), "{word:?}");
        life.left(End::Dark);
        assert!(!life.owes(), "{word:?}");
    }

    let mut life = Life::new(false, false).owing(End::Dark, true, secs(1), ms(0));
    life.wants(Want::Lit, false, ms(0));
    life.looked(Some(true), None);
    life.wants(Want::Left(End::PutBack), false, secs(1));
    assert_eq!(life.next(secs(1), true), Step::Leave(End::PutBack));
}

/// The screen is unlocked while the last answer of `leave` is on its way.
#[test]
fn a_pause_that_ends_while_the_light_goes_dark_loses_nothing() {
    let mut life = network();
    light(&mut life, ms(0));
    life.wants(Want::Paused, false, secs(1));
    life.wants(Want::Lit, false, secs(1));
    life.left(End::Dark);
    assert_eq!(life.next(secs(1), true), Step::Open);
    assert!(life.looked(Some(false), Some(true)));
}

#[test]
fn an_off_during_the_opening_is_still_carried_out() {
    let mut life = network();
    life.looked(Some(false), None);
    life.entering(false);
    life.wants(OFF, true, secs(1));
    life.failed(Trouble::Cancelled, secs(1));
    assert_eq!(life.next(secs(1), true), Step::Open, "for a black picture");
    assert!(
        life.looked(Some(false), None),
        "what was saved before still stands"
    );
    assert_eq!(
        life.next(secs(1), true),
        Step::Leave(End::Dark),
        "`enter` had changed it half way"
    );
}

/// A question may take as long as the whole script, so this is what a light without power looks like.
#[test]
fn a_script_whose_time_is_over_is_tried_like_a_silent_light() {
    let mut life = network();
    let tries = openings(&mut life, 110_000, Trouble::TimedOut);
    assert_eq!(tries, [0, 1, 3, 8, 18, 48, 78, 108]);
    let mut life = cable();
    assert_eq!(openings(&mut life, 60_000, Trouble::TimedOut), [0, 2]);

    let mut life = network();
    light(&mut life, ms(0));
    life.wants(OFF, true, secs(1));
    life.failed(Trouble::TimedOut, secs(1));
    assert_eq!(life.next_try(), Some(secs(2)));
}

/// Off, and every `leave` fails for as long as the light is `away`.
fn owed(away: u64) -> Life {
    let mut life = network();
    light(&mut life, ms(0));
    life.wants(OFF, true, ms(0));
    for now in 0..away {
        match life.next(ms(now), false) {
            Step::Leave(_) | Step::Open => life.failed(Trouble::Silent, ms(now)),
            _ => {}
        }
    }
    life
}

#[test]
fn an_off_that_did_not_arrive_is_tried_again() {
    let mut life = owed(10_000);
    assert_eq!(life.next(secs(20), false), Step::Leave(End::Dark));
    life.left(End::Dark);
    assert!(!life.owes());
}

#[test]
fn after_half_a_minute_it_is_owed_only_to_a_light_that_is_still_ours() {
    let mut life = owed(60_000);
    assert_eq!(life.next(secs(120), false), Step::Open);
    life.looked(Some(true), None);
    assert_eq!(life.next(secs(120), false), Step::Leave(End::Dark));

    let mut life = owed(60_000);
    life.looked(Some(false), None);
    assert!(
        !life.owes(),
        "whoever flips a wall switch wants light, not our old Off"
    );
    assert_eq!(life.next(secs(120), false), Step::Close);
}

/// The session was lost, Off is pressed, and the light cannot be opened. `leave` without a link and
/// without a black picture would settle nothing.
#[test]
fn an_off_is_not_carried_out_over_an_opening_that_failed() {
    let mut life = network();
    light(&mut life, ms(0));
    life.heard(News::SessionLost, secs(1));
    life.wants(OFF, true, secs(1));
    assert_eq!(life.next(secs(1), false), Step::Open);
    life.failed(Trouble::Silent, secs(1));
    assert_eq!(life.next(secs(2), false), Step::Open);
    assert!(life.owes());
}

#[test]
fn a_debt_ends_after_ten_minutes() {
    let life = owed(650_000);
    assert!(!life.owes());
    assert_eq!(life.next(secs(700), false), Step::Wait(None));
}

#[test]
fn an_end_owed_from_an_earlier_run_asks_first() {
    let mut life = Life::new(false, false).owing(End::PutBack, true, secs(60), ms(0));
    assert_eq!(life.next(ms(0), false), Step::Open);
    life.looked(Some(true), None);
    assert_eq!(life.next(ms(0), false), Step::Leave(End::PutBack));

    let mut life = Life::new(false, false).owing(End::PutBack, true, secs(60), ms(0));
    life.looked(Some(false), None);
    assert!(!life.owes());
}

/// Whether what an earlier run saved still counts, for a light found `streaming` after `age`.
fn stands(age: Duration, streaming: Option<bool>, want: Want) -> bool {
    let mut life = Life::new(false, false).owing(End::PutBack, true, age, ms(0));
    life.wants(want, false, ms(0));
    let stands = life.looked(streaming, None);
    assert_eq!(life.owes(), stands);
    if want != Want::Lit {
        let left = life.next(ms(0), true) == Step::Leave(End::PutBack);
        assert_eq!(left, stands);
    }
    stands
}

#[test]
fn a_light_that_cannot_say_is_ours_for_an_hour_after_a_crash() {
    for want in [Want::Left(End::PutBack), Want::Lit] {
        assert!(stands(secs(3599), None, want));
        assert!(!stands(secs(3600), None, want));
        assert!(!stands(Duration::MAX, None, want));
        assert!(stands(Duration::MAX, Some(true), want));
        assert!(!stands(secs(1), Some(false), want));
    }
}

/// Nobody can have set it since, and it may hold our last picture for good.
#[test]
fn a_light_without_a_state_of_its_own_is_owed_its_end_for_ever() {
    for (streaming, owes) in [(None, true), (Some(true), true), (Some(false), false)] {
        let mut life = Life::new(false, false).owing(End::Dark, false, secs(90_000), ms(0));
        life.looked(streaming, None);
        assert_eq!(life.owes(), owes, "{streaming:?}");
    }
}

#[test]
fn within_one_run_our_own_picture_is_never_saved_as_the_users() {
    let mut life = network();
    light(&mut life, ms(0));
    life.silent();
    life.heard(News::Alive, secs(30));
    assert!(
        life.looked(Some(false), None),
        "it had no power for a while"
    );
    life.entering(false);
    life.entered(secs(30));
    life.heard(News::TakenOver, secs(99));
    life.said(secs(99));
    life.wants(Want::Lit, true, secs(100));
    assert!(!life.looked(Some(false), None), "a person has set it since");
}
