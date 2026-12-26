//! What every driver has to do, whatever its brand: run against its own fake in virtual time.
//! docs/architecture/light-brands/README.md, "The checks".
use std::collections::HashMap;

use serde_json::Value;

use crate::driver::{
    ms, probe, secs, Before, Driver, Duration, End, Heard, Met, News, Setup, Wire,
};
use crate::kit::wire_time;
use crate::lane::Lane;
use crate::life::{State, Want};
use crate::shape::{CountFrom, Shape};
use crate::sim::{self, close, open, open_at_pace, picture, Fake, Host, World};

/// A brand calls this with its own fake and writes none of the checks itself.
pub fn conform<D: Driver, F: Fake>(fresh: impl Fn() -> F, setup: &Setup) {
    is_recognised::<D, F>(&fresh);
    asks_everybody_only_for_a_light_that_is_silent::<D, F>(&fresh, setup);
    is_probed_without_a_trace::<D, F>(&fresh, setup);
    is_read_shown_and_put_back::<D, F>(&fresh, setup);
    goes_dark_and_back_over_a_bad_network::<D, F>(&fresh, setup);
    ends_in_the_middle_of_a_film::<D, F>(&fresh, setup);
    is_lit_again_after_an_end::<D, F>(&fresh, setup);
    survives_lost_packets::<D, F>(&fresh, setup);
    distrusts_late_answers::<D, F>(&fresh, setup);
    keeps_its_pace_and_rests::<D, F>(&fresh, setup);
    is_not_held_by_a_question::<D, F>(&fresh, setup);
    forgives_one_lost_answer::<D, F>(&fresh, setup);
    notices_a_refusal::<D, F>(&fresh, setup);
    comes_back_after_a_power_cut::<D, F>(&fresh, setup);
    outlives_a_pulled_cable::<D, F>(&fresh, setup);
    leaves_a_person_alone::<D, F>(&fresh, setup, false);
    leaves_a_person_alone::<D, F>(&fresh, setup, true);
    is_put_back_after_a_pause::<D, F>(&fresh, setup);
    is_put_back_after_a_crash::<D, F>(&fresh, setup);
    is_undone_half_way::<D, F>(&fresh, setup);
    takes_a_layout_of_another_length::<D, F>(&fresh, setup);
    takes_noise_for_nothing::<D, F>(&fresh, setup);
    ends_on_a_dead_light::<D, F>(&fresh, setup);
    ends_on_bent_answers::<D, F>(&fresh, setup);
}

fn zones<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) -> usize {
    let look = World::new(fresh()).script(|link| D::look(link, setup)?.checked());
    look.expect("look").shape.zones()
}

fn film(zones: usize) -> impl FnMut(Duration) -> Option<Vec<[f32; 3]>> {
    move |now| Some(sim::film(zones, now))
}

fn beats<F: Fake>(world: &World<F>) -> Vec<Duration> {
    let mut beats: Vec<Duration> = world.sent.iter().map(|(at, _)| *at).collect();
    beats.dedup();
    beats
}

/// Only a datagram gets lost.
fn loss<D: Driver>(percent: u32) -> u32 {
    match D::CARD.wire {
        Wire::Udp { .. } => percent,
        _ => 0,
    }
}

fn is_dark(shows: &[[u8; 3]]) -> bool {
    shows.iter().all(|rgb| *rgb == [0; 3])
}

fn is_recognised<D: Driver, F: Fake>(fresh: &impl Fn() -> F) {
    let sight = fresh().sight();
    if !sight.is_empty() {
        let met = D::met(&sight).expect("its own answer is not recognised");
        is_a_name(&met);
        assert!(
            met.identity.is_some() || D::CARD.wire.is_cable(),
            "a light that is searched for needs a name"
        );
    }
    let mut luck = World::new(fresh());
    for len in 0..400 {
        let noise: Vec<u8> = (0..len).map(|_| luck.luck(256) as u8).collect();
        assert_eq!(D::met(&noise), None, "noise was taken for a light");
        // Cut short or bent it may still be read, but never crash.
        if len < sight.len() {
            let _ = D::met(&sight[..len]);
        }
        let mut bent = sight.clone();
        luck.bend(&mut bent);
        let _ = D::met(&bent);
    }
}

fn asks_everybody_only_for_a_light_that_is_silent<D: Driver, F: Fake>(
    fresh: &impl Fn() -> F,
    setup: &Setup,
) {
    let mut world = World::new(fresh());
    let answers = world.script(|link| D::look(link, setup)).expect("look");
    assert_eq!(world.asked_everybody, 0, "it answers when asked alone");
    let mut world = World::new(fresh());
    world.hears_groups_only = true;
    let found = world.script(|link| D::look(link, setup)).expect("look");
    assert_eq!(found.met, answers.met, "found through everybody");
}

fn is_probed_without_a_trace<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    for user in 0..3 {
        let mut world = World::new(fresh());
        world.fake.user_sets(user);
        let was = (world.fake.memory(), world.fake.shows(), world.fake.logins());
        world
            .script(|link| probe::<D>(link, setup))
            .map(|_| ())
            .expect("probe");
        let is = (world.fake.memory(), world.fake.shows(), world.fake.logins());
        assert_eq!(is, was, "a probe left a trace, user state {user}");
    }
    let mut world = World::new(fresh());
    world
        .script(|link| D::look(link, setup).map(|_| ()))
        .expect("look");
    let signs_in = world.fake.logins() > 0;
    assert_eq!(signs_in, D::SIGNS_IN, "it does not say so");
}

fn is_a_name(met: &Met) {
    if let Some(identity) = &met.identity {
        assert!(!identity.is_empty() && *identity == identity.to_lowercase());
    }
}

fn is_read_shown_and_put_back<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    for user in 0..3 {
        let mut world = World::new(fresh());
        world.fake.user_sets(user);
        let memory = world.fake.memory();
        let parts = world.script(|link| D::parts(link, setup)).expect("parts");
        assert!(!parts.is_empty());
        let look = world.script(|link| D::look(link, setup)).expect("look");
        assert_eq!(world.fake.memory(), memory, "look touched the light");
        assert!(look.shape.is_sound(), "{:?}", look.shape);
        assert_eq!(
            look.before.is_none(),
            memory.is_empty(),
            "a light with a state of its own has a Before, and only that"
        );
        assert_ne!(
            look.streaming,
            Some(true),
            "an Off still owed would darken the user's own light, user state {user}"
        );
        look.met.iter().for_each(is_a_name);
        says_whether_it_is_dark(look.dark, &world.fake);

        let mut opened = open::<D, F>(&mut world, setup).expect("open");
        let (light, bytes) = picture(look.shape.zones(), 0);
        world.stream(&mut opened.lane, ms(600), |_| Some(light.clone()));
        assert_eq!(world.fake.shows(), bytes, "user state {user}");
        let again = world.script(|link| D::look(link, setup));
        let again = again.expect("look while it streams");
        assert_ne!(
            again.streaming,
            Some(false),
            "it shows our picture and says it does not"
        );
        says_whether_it_is_dark(again.dark, &world.fake);

        // As after a crash: no session, and only what was on disk.
        let kept = opened
            .before
            .map(|before| Before(serde_json::from_str(&before.0.to_string()).expect("it is JSON")));
        world
            .script(|link| D::leave(link, kept.as_ref(), None, End::PutBack))
            .expect("leave");
        assert_eq!(
            world.fake.memory(),
            memory,
            "not put back, user state {user}"
        );
    }
}

fn says_whether_it_is_dark<F: Fake>(dark: Option<bool>, fake: &F) {
    let is_right = dark.is_none_or(|dark| dark == is_dark(&fake.shows()));
    assert!(is_right, "it says dark: {dark:?}");
}

fn goes_dark_and_back_over_a_bad_network<D: Driver, F: Fake>(
    fresh: &impl Fn() -> F,
    setup: &Setup,
) {
    for (user, percent) in [(0, 0), (1, 0), (2, 0), (0, 20), (1, 20), (2, 20)] {
        for end in [End::Dark, End::PutBack] {
            let mut world = World::new(fresh());
            world.fake.user_sets(user);
            let memory = world.fake.memory();
            let mut opened = open::<D, F>(&mut world, setup).expect("open");
            let light = picture(opened.shape.zones(), 1).0;
            world.stream(&mut opened.lane, ms(300), |_| Some(light.clone()));
            world.loss = loss::<D>(percent);
            close(&mut world, opened, end).expect("leave");
            if end == End::Dark {
                assert!(
                    is_dark(&world.fake.shows()),
                    "Off left light, user state {user}, loss {percent}"
                );
            } else {
                assert_eq!(
                    world.fake.memory(),
                    memory,
                    "said to be put back, user state {user}, loss {percent}"
                );
            }
        }
    }
}

/// The answers to the last frames are still on their way when it is left, and must not stand for the ones
/// `leave` waits for.
fn ends_in_the_middle_of_a_film<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    for (round, end) in (0..20).flat_map(|round| [(round, End::PutBack), (round, End::Dark)]) {
        let mut world = World::new(fresh());
        world.fake.user_sets(0);
        let memory = world.fake.memory();
        let mut opened = open::<D, F>(&mut world, setup).expect("open");
        let film = film(opened.shape.zones());
        for _ in 0..round {
            world.luck(2);
        }
        (world.delay, world.loss) = (ms(150), loss::<D>(20));
        world.stream(&mut opened.lane, ms(700 + 13 * round), film);
        if close(&mut world, opened, end).is_err() {
            continue;
        }
        if end == End::Dark {
            assert!(is_dark(&world.fake.shows()), "Off left light, {round}");
        } else {
            assert_eq!(world.fake.memory(), memory, "said to be put back, {round}");
        }
    }
}

/// The light keeps what a session leaves in it, the count of its last frame for one, and the next session
/// begins as if there had been none. Each is of another length.
fn is_lit_again_after_an_end<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    for end in [End::PutBack, End::Dark] {
        let mut world = World::new(fresh());
        for session in 0..6 {
            let mut opened = open::<D, F>(&mut world, setup).expect("open again");
            let (zones, gap) = (opened.shape.zones(), opened.pace.gap);
            let (light, bytes) = picture(zones, session as usize);
            world.stream(&mut opened.lane, 4 * gap + ms(50), |_| Some(light.clone()));
            assert_eq!(world.fake.shows(), bytes, "session {session} after {end:?}");
            world.stream(&mut opened.lane, session * 2 * gap, film(zones));
            close(&mut world, opened, end).expect("leave");
        }
    }
}

fn survives_lost_packets<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    let mut world = World::new(fresh());
    let mut opened = open::<D, F>(&mut world, setup).expect("open");
    let zones = opened.shape.zones();
    world.loss = loss::<D>(20);
    world.stream(&mut opened.lane, ms(1500), film(zones));
    let (light, bytes) = picture(zones, 2);
    world.stream(&mut opened.lane, ms(1500), |_| Some(light.clone()));
    assert_eq!(
        world.fake.shows(),
        bytes,
        "a lost packet left a wrong picture"
    );
}

/// Answers come late and twice, first to the scripts and then to the stream.
fn distrusts_late_answers<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    let mut world = World::new(fresh());
    (world.delay, world.double) = (ms(700), true);
    let mut opened = open::<D, F>(&mut world, setup).expect("open slowly");
    world.delay = ms(900);
    let film = film(opened.shape.zones());
    let news = world.stream(&mut opened.lane, secs(16), film);
    assert!(
        news.iter().all(|news| matches!(
            news,
            News::Alive | News::Present | News::Acked(_) | News::Noise
        )),
        "a late answer was believed: {news:?}"
    );
    assert!(!opened.lane.is_silent());
}

fn keeps_its_pace_and_rests<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    let mut world = World::new(fresh());
    let mut opened =
        open_at_pace::<D, F>(&mut world, setup, |pace| pace.check = None).expect("open");
    let (zones, pace) = (opened.shape.zones(), opened.pace);
    world.sent.clear();
    world.stream(&mut opened.lane, secs(2), |now| {
        Some(picture(zones, (now.as_millis() / 8) as usize).0)
    });
    let sent = beats(&world);
    let least = if pace.hard {
        pace.gap
    } else {
        pace.gap * 3 / 4
    };
    assert!(
        sent.windows(2).all(|pair| pair[1] - pair[0] >= least),
        "faster than its gap"
    );
    let expected = ms(1900).as_secs_f64() / (pace.gap + ms(8)).as_secs_f64();
    assert!(
        sent.len() as f64 >= expected.floor(),
        "slower than its gap: {}",
        sent.len()
    );
    match D::CARD.wire {
        Wire::Udp { .. } => assert!(
            world.sent.iter().all(|(_, len)| *len <= 1472),
            "a datagram would be cut into fragments"
        ),
        Wire::Serial { baud } => {
            let longest = world.sent.iter().map(|(_, len)| *len).max().unwrap_or(0);
            let busy = wire_time(longest, setup.baud.unwrap_or(baud));
            assert!(
                pace.hard && pace.gap >= busy,
                "a cable is slower than its gap says"
            );
        }
        Wire::Hid { .. } => {
            let lengths: HashMap<usize, usize> =
                world.sent.iter().map(|(_, len)| (*len, 1)).collect();
            assert_eq!(lengths.len(), 1, "a report always has its whole length");
        }
        Wire::Tcp { .. } => {}
    }
    world.stream(&mut opened.lane, ms(500), |_| None);
    world.sent.clear();
    world.stream(&mut opened.lane, 10 * pace.refresh, |_| None);
    assert!(beats(&world).len() <= 11, "a still picture is not at rest");
}

/// An answer takes three seconds: it holds no frame, and slow is not silent.
fn is_not_held_by_a_question<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    let mut world = World::new(fresh());
    world.reply_time = secs(3);
    let mut opened = open::<D, F>(&mut world, setup).expect("open");
    world.sent.clear();
    let from = world.now + ms(500);
    let film = film(opened.shape.zones());
    world.stream(&mut opened.lane, secs(20), film);
    let sent = beats(&world);
    assert!(
        sent.windows(2)
            .filter(|pair| pair[0] > from)
            .all(|pair| pair[1] - pair[0] <= ms(200) + opened.pace.gap),
        "a question held the picture"
    );
    assert!(!opened.lane.is_silent(), "slow was taken for silent");
}

/// One question of the stream stays without an answer, however long the brand waits for the next one,
/// and the next answer is slow.
fn forgives_one_lost_answer<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    let mut world = World::new(fresh());
    let mut opened = open::<D, F>(&mut world, setup).expect("open");
    let every = opened.pace.check.unwrap_or(secs(5));
    let light = picture(opened.shape.zones(), 0).0;
    world.stream(&mut opened.lane, every + secs(1), |_| Some(light.clone()));
    (world.mute_until, world.reply_time) = (world.now + every, secs(3));
    let end = world.now + 4 * every;
    while world.now < end {
        let news = world.stream(&mut opened.lane, ms(200), |_| Some(light.clone()));
        assert!(
            !opened.lane.is_silent(),
            "one lost answer was taken for silence"
        );
        assert!(!news.contains(&News::SessionLost), "and for a lost session");
    }
}

fn notices_a_refusal<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    let mut fake = fresh();
    if !fake.refuse() {
        return;
    }
    let mut world = World::new(fake);
    let Ok(mut opened) = open::<D, F>(&mut world, setup) else {
        return;
    };
    let light = picture(opened.shape.zones(), 0).0;
    let news = world.stream(&mut opened.lane, secs(11), |_| Some(light.clone()));
    assert!(
        news.iter()
            .any(|news| matches!(news, News::Trouble(_) | News::TakenOver)),
        "it refused and nobody noticed"
    );
}

/// Its whole life: nothing is changed before there is a picture, a while without power, too short to
/// be noticed or long, and the end.
fn comes_back_after_a_power_cut<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    let (light, bytes) = picture(zones::<D, F>(fresh, setup), 1);
    for away in [5, 30] {
        let mut host = Host::<D, F>::new(fresh(), setup);
        let memory = host.world.fake.memory();
        host.wants(Want::Lit);
        host.run(secs(3), None);
        assert_eq!(host.entered, 0, "changed before there was a picture");
        assert_eq!(host.world.fake.memory(), memory);

        host.run(secs(10), Some(&light));
        assert_eq!(host.world.fake.shows(), bytes);
        assert_eq!(host.life.state(), State::Lit);
        assert_eq!(host.entered, 1, "entered again without a reason");

        host.world.dead = true;
        host.run(secs(away), Some(&light));
        host.world.dead = false;
        host.world.fake.restart();
        let look = host.world.script(|link| D::look(link, setup));
        assert_ne!(
            look.expect("look").streaming,
            Some(true),
            "it had no power, and an Off still owed would take the light from who switched it on"
        );
        host.run(secs(30), Some(&light));
        assert_eq!(
            host.world.fake.shows(),
            bytes,
            "dark after {away} s without power: {:?}",
            host.life.state()
        );
        assert!(host.entered <= 2, "entered {} times", host.entered);

        host.wants(Want::Left(End::PutBack));
        host.run(secs(15), None);
        assert!(!host.life.owes());
        assert_eq!(host.world.fake.memory(), memory, "not put back at the end");
    }
}

/// It is dark without its cable, and may keep what we have set.
fn outlives_a_pulled_cable<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    if !D::CARD.wire.is_cable() {
        return;
    }
    let (light, bytes) = picture(zones::<D, F>(fresh, setup), 1);
    for again in [true, false] {
        let mut host = Host::<D, F>::new(fresh(), setup);
        host.world.fake.user_sets(0);
        let memory = host.world.fake.memory();
        host.wants(Want::Lit);
        host.run(secs(3), Some(&light));
        host.world.unplugged = true;
        host.run(secs(5), Some(&light));
        assert_eq!(host.life.state(), State::Unplugged);
        if !again {
            host.wants(Want::Left(End::PutBack));
        }
        host.world.unplugged = false;
        host.world.fake.restart();
        host.life.found(host.world.now);
        host.run(secs(5), Some(&light));
        if again {
            assert_eq!(host.world.fake.shows(), bytes, "plugged in again");
            host.wants(Want::Left(End::PutBack));
            host.run(secs(5), None);
        }
        assert!(!host.life.owes());
        assert_eq!(host.world.fake.memory(), memory, "lit again: {again}");
    }
}

/// Somebody uses the brand's own app while we stream. Where the light says so it is left alone; else
/// it shows our picture. It never says "lit" and shows something else. `film`: over a moving picture too,
/// with answers that take longer than the next frame.
fn leaves_a_person_alone<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup, film: bool) {
    if fresh().memory().is_empty() {
        return;
    }
    let look = World::new(fresh()).script(|link| D::look(link, setup));
    let look = look.expect("look");
    let gap = look.pace.gap;
    let (light, bytes) = picture(look.shape.zones(), 2);
    for (user, which) in (0..3).flat_map(|user| (0..3).map(move |which| (user, which))) {
        let mut host = Host::<D, F>::new(fresh(), setup);
        host.world.fake.user_sets(user);
        host.wants(Want::Lit);
        host.run(secs(8), Some(&light));
        assert_eq!(host.world.fake.shows(), bytes);
        if film {
            (host.film, host.world.delay) = (true, gap + ms(50));
            host.run(secs(2), Some(&light));
        }
        // What it showed before us is what a power cut brings back, too.
        let told = host.world.fake.tells_a_person(which) && (user != which || which == 2);
        host.world.fake.user_sets(which);
        let seen = host.world.fake.shows();
        let chosen = if host.world.fake.keeps_ours(user, which) {
            host.world.fake.memory()
        } else {
            let mut never_ours = fresh();
            never_ours.user_sets(user);
            never_ours.user_sets(which);
            never_ours.memory()
        };
        host.run(secs(30), Some(&light));
        host.film = false;
        host.run(secs(3), Some(&light));
        if told {
            assert_eq!(host.life.state(), State::Taken, "choice {which}");
            host.wants(Want::Left(End::PutBack));
            host.run(secs(10), None);
            if film && host.world.fake.keeps_ours(user, which) {
                // What stays is the film's last picture, not the one it had at that moment.
                assert_eq!(host.world.fake.shows(), seen, "choice {which} was undone");
                continue;
            }
            assert_eq!(
                host.world.fake.memory(),
                chosen,
                "choice {which} after user state {user} was undone, or something of ours stays"
            );
        } else if host.life.state() != State::Taken {
            assert_eq!(host.life.state(), State::Lit, "choice {which}");
            assert_eq!(
                host.world.fake.shows(),
                bytes,
                "lit, and shows choice {which}"
            );
            assert!(host.entered <= 2, "it fights the user over choice {which}");
        }
    }
}

/// The screen is locked: the light goes dark and comes back, and at the end it is as it was before the first
/// picture. Somebody who has used it in between is not overruled.
fn is_put_back_after_a_pause<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    let (light, bytes) = picture(zones::<D, F>(fresh, setup), 1);
    let cases = (0..3).flat_map(|user| {
        [(false, false), (false, true), (true, false), (true, true)].map(|case| (user, case))
    });
    for (user, (crashed, again)) in cases {
        let mut host = Host::<D, F>::new(fresh(), setup);
        host.world.fake.user_sets(user);
        let memory = host.world.fake.memory();
        host.wants(Want::Lit);
        host.run(secs(3), Some(&light));
        for _ in 0..1 + usize::from(again) {
            host.wants(Want::Paused);
            host.run(secs(10), Some(&light));
            assert!(is_dark(&host.world.fake.shows()), "lit in a pause");
            if crashed {
                host.crash(secs(7200));
            }
            if again {
                host.wants(Want::Lit);
                host.run(secs(5), Some(&light));
                assert_eq!(host.world.fake.shows(), bytes, "dark after a pause");
            }
        }
        host.wants(Want::Left(End::PutBack));
        host.run(secs(15), None);
        assert!(!host.life.owes());
        if host.world.fake.loses_in_a_pause(user) {
            continue;
        }
        assert_eq!(
            host.world.fake.memory(),
            memory,
            "after a pause, user state {user}, crashed: {crashed}, lit again: {again}"
        );
    }
    if fresh().memory().is_empty() {
        return;
    }
    for which in 0..2 {
        let mut host = Host::<D, F>::new(fresh(), setup);
        host.world.fake.user_sets(1 - which);
        host.wants(Want::Lit);
        host.run(secs(3), Some(&light));
        host.wants(Want::Paused);
        host.run(secs(10), None);
        host.world.fake.user_sets(which);
        let (seen, chosen) = (host.world.fake.shows(), host.world.fake.memory());
        if is_dark(&seen) || host.world.fake.loses_in_a_pause(which) {
            continue;
        }
        let mut never_ours = fresh();
        never_ours.user_sets(1 - which);
        never_ours.user_sets(which);
        host.wants(Want::Lit);
        host.run(secs(3), Some(&light));
        host.wants(Want::Left(End::PutBack));
        host.run(secs(15), None);
        let left = host.world.fake.memory();
        assert!(
            left == chosen || left == never_ours.memory(),
            "choice {which} in a pause was undone: {left}, not {chosen}"
        );
    }
}

/// The app ends without a word and comes back, and does or does not light it again. A light without a state
/// of its own ends the same, however long that took: nobody can have set it since.
fn is_put_back_after_a_crash<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    let (light, bytes) = picture(zones::<D, F>(fresh, setup), 0);
    let mut soon = None;
    for (away, again) in [(60, false), (60, true), (7200, false), (7200, true)] {
        let mut host = Host::<D, F>::new(fresh(), setup);
        host.world.fake.user_sets(1);
        let memory = host.world.fake.memory();
        host.wants(Want::Lit);
        host.run(secs(5), Some(&light));
        host.crash(secs(away));
        let known = Setup {
            before: host.journal.clone(),
            ..setup.clone()
        };
        let look = host.world.script(|link| D::look(link, &known));
        let ours = look.expect("look").streaming == Some(true);
        if again {
            host.wants(Want::Lit);
            host.run(secs(5), Some(&light));
            assert_eq!(host.world.fake.shows(), bytes);
            host.wants(Want::Left(End::PutBack));
        }
        host.run(secs(15), None);
        assert!(!host.life.owes());
        if away < 3600 || ours {
            assert_eq!(
                host.world.fake.memory(),
                memory,
                "after a crash, {away} s, lit again: {again}"
            );
        }
        if !again && memory.is_empty() {
            let shows = host.world.fake.shows();
            let soon = soon.get_or_insert_with(|| shows.clone());
            assert_eq!(shows, *soon, "{away} s after a crash");
        }
    }
}

/// `enter` is stopped after each of its steps in turn, because the light is no longer wanted.
fn is_undone_half_way<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    let light = picture(zones::<D, F>(fresh, setup), 0).0;
    let mut whole = false;
    for calls in 0.. {
        if whole {
            break;
        }
        for end in [End::PutBack, End::Dark] {
            let mut host = Host::<D, F>::new(fresh(), setup);
            host.world.fake.user_sets(1);
            let memory = host.world.fake.memory();
            host.interrupt = Some((calls, Want::Left(end)));
            host.wants(Want::Lit);
            host.run(secs(12), Some(&light));
            whole = !host.interrupted;
            assert!(!host.life.owes());
            if end == End::Dark {
                assert!(
                    is_dark(&host.world.fake.shows()),
                    "Off after {calls} steps left light"
                );
            } else {
                assert_eq!(host.world.fake.memory(), memory, "after {calls} steps");
            }
        }
    }
}

/// A chain round the screen is as long as its layout. The driver drops what the light does not have,
/// and leaves nothing alight that the layout does not reach.
fn takes_a_layout_of_another_length<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    let look = World::new(fresh()).script(|link| D::look(link, setup));
    let look = look.expect("look");
    let Shape::Chain { zones } = look.shape else {
        return;
    };
    if let Some(by_hand) = setup.zones {
        assert_eq!(zones, by_hand, "a count set by hand wins");
    }
    if look.count_from != CountFrom::Device {
        return;
    }
    for wanted in [zones + 7, (zones / 2).max(1)] {
        let setup = Setup {
            zones: Some(wanted),
            ..setup.clone()
        };
        let mut world = World::new(fresh());
        let mut opened = open::<D, F>(&mut world, &setup).expect("open");
        assert_eq!(opened.count_from, CountFrom::User);
        let (light, mut bytes) = picture(opened.shape.zones(), 0);
        assert_eq!(light.len(), usize::from(wanted));
        world.stream(&mut opened.lane, ms(600), |_| Some(light.clone()));
        bytes.resize(usize::from(zones), [0; 3]);
        assert_eq!(world.fake.shows(), bytes, "{wanted} of {zones} zones");
        close(&mut world, opened, End::Dark).expect("leave");
        assert!(is_dark(&world.fake.shows()), "Off, {wanted} of {zones}");
    }
}

fn takes_noise_for_nothing<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    let mut world = World::new(fresh());
    let mut opened = open::<D, F>(&mut world, setup).expect("open");
    world.now += secs(60);
    for len in 0..400 {
        let noise: Vec<u8> = (0..len).map(|_| world.luck(256) as u8).collect();
        for _ in 0..2 {
            let news = opened.lane.heard(&Heard::Message(&noise), world.now);
            assert_eq!(news, News::Noise, "noise was taken for news");
        }
    }
}

/// Every script, begun on a light that then says nothing more. That each ends is the world's to check.
fn ends_on_a_dead_light<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    let healthy = || {
        let mut world = World::new(fresh());
        let look = world.script(|link| D::look(link, setup)).expect("look");
        world.dead = true;
        (world, look)
    };
    let (mut world, mut look) = healthy();
    let _ = world.script(|link| D::pair(link));
    let _ = world.script(|link| D::parts(link, setup));
    let read = world.script(|link| D::look(link, setup));
    assert!(read.is_err() || !D::CARD.answers, "it read a dead light");
    let _ = world.script(|link| D::enter(link, look.before.as_ref(), &mut look.session));
    for end in [End::PutBack, End::Dark] {
        for crashed in [false, true] {
            let (mut world, mut look) = healthy();
            let session = (!crashed).then_some(&mut look.session);
            let left = world.script(|link| D::leave(link, look.before.as_ref(), session, end));
            assert!(
                left.is_err() || look.before.is_none(),
                "a light that did not answer is still owed its end, {end:?}"
            );
        }
    }
}

/// Every script and the stream on answers that are cut, bent or lack a field, and every end with a
/// damaged `Before`.
fn ends_on_bent_answers<D: Driver, F: Fake>(fresh: &impl Fn() -> F, setup: &Setup) {
    let mut luck = 7;
    for round in 0..300 {
        let mut world = World::new(fresh());
        let look = world.script(|link| D::look(link, setup)).expect("look");
        let (mut before, mut session) = (look.before, look.session);
        world.garble_from(luck);
        let _ = world.script(|link| D::pair(link));
        let _ = world.script(|link| D::parts(link, setup));
        if let Ok(look) = world.script(|link| D::look(link, setup)?.checked()) {
            let light = picture(look.shape.zones(), 0).0;
            let mut lane = Lane::<D>::new(look, 0, world.now);
            world.stream(&mut lane, ms(300), |_| Some(light.clone()));
        }
        let _ = world.script(|link| D::enter(link, before.as_ref(), &mut session));
        if let Some(Before(before)) = &mut before {
            if round % 2 > 0 {
                world.bend_json(before);
            }
        }
        for end in [End::PutBack, End::Dark] {
            let _ = world.script(|link| D::leave(link, before.as_ref(), Some(&mut session), end));
            let _ = world.script(|link| D::leave(link, before.as_ref(), None, end));
        }
        luck = world.luck(u32::MAX);
    }

    let mut world = World::new(fresh());
    let mut opened = open_at_pace::<D, F>(&mut world, setup, |pace| {
        pace.check = pace.check.map(|_| ms(50));
    })
    .expect("open");
    world.garble_from(luck);
    let film = film(opened.shape.zones());
    world.stream(&mut opened.lane, secs(60), film);
    let bodies = [Value::Null, Value::from(-1), Value::from("?")];
    for (status, body) in [0, 200, 401, 503]
        .iter()
        .flat_map(|status| bodies.iter().map(move |body| (*status, body)))
    {
        let _ = opened.lane.heard(&Heard::Reply(status, body), world.now);
    }
}
