use lights::driver::*;
use lights::life::{Life, State, Step, Want};

const OFF: Want = Want::Left(End::Dark);

fn network() -> Life {
    let mut life = Life::new(false, false);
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

#[test]
fn a_light_without_a_picture_is_read_and_not_touched() {
    let mut life = network();
    assert_eq!(life.next(ms(0), false), Step::Open);
    life.looked(Some(false), None);
    assert_eq!(life.next(ms(0), false), Step::Wait(None));
    assert_eq!(life.next(ms(1), true), Step::Enter);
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
