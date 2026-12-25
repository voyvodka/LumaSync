use lights::driver::*;
use lights::lane::{Lane, Picture};
use lights::light::{Profile, Rgb8};
use lights::shape::{CountFrom, Shape};

/// A made-up device that owes an answer for every frame: its bytes are the frame's number, the first
/// channel and the jump, a question is one zero, and what it answers is told by the first byte. Its
/// session is how long it is busy with a question.
struct Echo;

const LOST: u8 = 254;
const TAKEN: u8 = 255;

impl Driver for Echo {
    const CARD: Card = Card {
        brand: "echo",
        seek: Seek::ByHand,
        wire: Wire::udp(1),
        answers: true,
        apart: Duration::ZERO,
    };
    type Light = Rgb8;
    type Session = Duration;

    fn look(_: &mut dyn Link, _: &Setup) -> Outcome<Look<Duration>> {
        Err(Trouble::Unsupported)
    }
    fn frame(_: &mut Duration, frame: &Frame<Rgb8>, out: &mut Out) {
        out.push([frame.seq, frame.light[0].bytes()[0], u8::from(frame.cut)]);
    }
    fn check(busy: &mut Duration, out: &mut Out) {
        out.push([0]);
        out.rest(*busy);
    }
    fn heard(_: &mut Duration, heard: &Heard) -> News {
        match heard {
            Heard::Message([1, seq]) => News::Acked(*seq),
            Heard::Message([LOST]) => News::SessionLost,
            Heard::Message([TAKEN]) => News::TakenOver,
            Heard::Message([_]) => News::Alive,
            _ => News::Noise,
        }
    }
}

fn pace(gap: Duration) -> Pace {
    Pace {
        gap,
        hard: false,
        closest: None,
        refresh: ms(500),
        check: None,
        in_flight: None,
    }
}

fn lane(pace: Pace, profile: Profile) -> Lane<Echo> {
    let look = Look {
        pace,
        profile,
        ..Look::new(Shape::Point, CountFrom::Device, ms(0))
    };
    Lane::new(look, 0, Duration::ZERO)
}

fn slow(change: impl FnOnce(&mut Pace)) -> Lane<Echo> {
    let mut pace = Pace {
        refresh: secs(1),
        ..pace(ms(50))
    };
    change(&mut pace);
    lane(pace, Profile::LINEAR)
}

fn grey(value: u8) -> [[f32; 3]; 1] {
    [[f32::from(value) / 255.0; 3]]
}

fn frames(lane: &mut Lane<Echo>, now: Duration) -> Vec<Vec<u8>> {
    let packets = lane.step(now).0.packets();
    packets.iter().filter(|p| p.len() == 3).cloned().collect()
}

#[test]
fn the_newest_picture_wins_and_a_skipped_jump_is_kept() {
    let mut lane = slow(|_| {});
    lane.post(&Picture::drawn(&grey(1)), ms(0));
    assert_eq!(frames(&mut lane, ms(0)), [[1, 1, 0]]);
    lane.post(
        &Picture {
            cut: true,
            ..Picture::drawn(&grey(2))
        },
        ms(5),
    );
    let (out, wake) = lane.step(ms(10));
    assert!(out.packets().is_empty());
    assert_eq!(wake, Some(ms(50)));
    lane.post(&Picture::drawn(&grey(3)), ms(12));
    assert_eq!(frames(&mut lane, ms(50)), [[2, 3, 1]]);
}

#[test]
fn a_changed_picture_goes_three_times_and_then_rests() {
    let mut lane = slow(|_| {});
    lane.post(&Picture::drawn(&grey(9)), ms(0));
    let sent: Vec<u64> = (0..3200)
        .filter(|now| !frames(&mut lane, ms(*now)).is_empty())
        .collect();
    assert_eq!(sent, [0, 50, 100, 1100, 2100, 3100]);
}

#[test]
fn a_newer_answer_settles_the_older_ones_and_the_waiting_picture_goes_at_once() {
    let mut lane = slow(|pace| pace.in_flight = Some((2, ms(400))));
    for (now, value) in [(0, 1), (50, 2)] {
        lane.post(&Picture::drawn(&grey(value)), ms(now));
        assert_eq!(frames(&mut lane, ms(now)).len(), 1);
    }
    lane.post(&Picture::drawn(&grey(3)), ms(100));
    let (out, wake) = lane.step(ms(100));
    assert!(out.packets().is_empty());
    assert_eq!(wake, Some(ms(400)), "until the older one stops counting");
    lane.heard(&Heard::Message(&[1, 2]), ms(100));
    assert_eq!(frames(&mut lane, ms(101)), [[3, 3, 0]]);
}

#[test]
fn a_newer_answer_settles_older_ones_when_the_number_goes_round() {
    let look = Look {
        pace: Pace {
            in_flight: Some((2, secs(60))),
            ..pace(ms(50))
        },
        profile: Profile::LINEAR,
        ..Look::new(Shape::Point, CountFrom::Device, ms(0))
    };
    let mut lane: Lane<Echo> = Lane::new(look, 253, ms(0));
    let mut now = ms(0);
    let mut send = |lane: &mut Lane<Echo>, value: u8| {
        now += ms(50);
        lane.post(&Picture::drawn(&grey(value)), now);
        frames(lane, now).first().map(|packet| packet[0])
    };
    assert_eq!(send(&mut lane, 1), Some(254));
    assert_eq!(send(&mut lane, 2), Some(255));
    lane.heard(&Heard::Message(&[1, 254]), ms(0));
    assert_eq!(send(&mut lane, 3), Some(0));
    assert_eq!(send(&mut lane, 4), None, "two are open");
    lane.heard(&Heard::Message(&[1, 0]), ms(0));
    assert_eq!(send(&mut lane, 5), Some(1));
    assert_eq!(send(&mut lane, 6), Some(2), "255 was settled by 0");
}

#[test]
fn a_silent_light_gets_one_picture_a_second_until_it_answers() {
    let mut lane = slow(|pace| pace.check = Some(secs(1)));
    lane.heard(&Heard::Message(&[1]), ms(0));
    let mut sent = 0;
    for now in 0..23_000 {
        lane.post(&Picture::drawn(&grey((now / 50) as u8)), ms(now));
        let frames = frames(&mut lane, ms(now)).len();
        match now {
            11_000 => assert!(!lane.is_silent(), "three misses are no silence"),
            13_000 => assert!(lane.is_silent()),
            13_001.. => sent += frames,
            _ => {}
        }
    }
    assert!((9..=11).contains(&sent), "{sent}");
    lane.heard(&Heard::Message(&[1]), secs(23));
    assert!(!lane.is_silent());
}

#[test]
fn a_light_that_never_answered_is_not_silent() {
    let mut lane = slow(|pace| pace.check = Some(secs(1)));
    lane.post(&Picture::drawn(&grey(1)), ms(0));
    lane.step(secs(60));
    assert!(!lane.is_silent() && !lane.is_confirmed());
}

#[test]
fn a_picture_of_another_length_is_not_for_this_light() {
    let mut lane = slow(|_| {});
    lane.post(&Picture::drawn(&[[1.0; 3]; 2]), ms(0));
    assert!(frames(&mut lane, ms(0)).is_empty());
}

#[test]
fn a_write_that_hung_is_followed_by_a_whole_gap() {
    let mut lane = slow(|_| {});
    lane.post(&Picture::drawn(&grey(1)), ms(0));
    assert_eq!(frames(&mut lane, ms(0)).len(), 1);
    lane.wrote(ms(1500));
    lane.post(&Picture::drawn(&grey(2)), ms(1500));
    assert!(frames(&mut lane, ms(1549)).is_empty());
    assert_eq!(frames(&mut lane, ms(1550)).len(), 1);
}

/// A cable's write takes about its wire time. One that takes 5 % more is no hang, and the next picture
/// keeps its slot.
#[test]
fn a_write_a_little_longer_than_the_wire_keeps_the_pace() {
    let mut lane = slow(|pace| (pace.gap, pace.hard) = (ms(44), true));
    let (mut now, mut sent) = (ms(0), 0);
    while now < secs(10) {
        lane.post(&Picture::drawn(&grey((now.as_millis() % 251) as u8)), now);
        if frames(&mut lane, now).is_empty() {
            now += ms(1);
        } else {
            sent += 1;
            now += ms(46);
            lane.wrote(now);
        }
    }
    assert!((210..=218).contains(&sent), "{sent} in 10 s");
}

/// When a light that is asked this often, and answered at 0, counts as silent.
fn silent_at(every: Duration) -> u64 {
    let mut lane = slow(|pace| pace.check = Some(every));
    lane.heard(&Heard::Message(&[1]), ms(0));
    let silent = |now: &u64| {
        lane.step(secs(*now));
        lane.is_silent()
    };
    (0..120).find(silent).unwrap()
}

#[test]
fn one_lost_answer_is_no_silence_however_rarely_it_is_asked() {
    assert_eq!(silent_at(secs(1)), 12);
    assert_eq!(silent_at(secs(5)), 12);
    // Asked at 10 and at 20: the answer to the second has to have its time.
    assert_eq!(silent_at(secs(10)), 22);
}

/// What a lane with a five-second check says to these answers, given as time and first byte.
fn told(answers: &[(u64, u8)]) -> Vec<News> {
    let mut lane = slow(|pace| pace.check = Some(secs(5)));
    let mut news = vec![];
    for now in 0..12_000 {
        for (_, answer) in answers.iter().filter(|(at, _)| *at == now) {
            news.push(lane.heard(&Heard::Message(&[*answer]), ms(now)));
        }
        lane.step(ms(now));
    }
    news
}

#[test]
fn the_end_of_a_session_is_believed_when_a_second_question_says_the_same() {
    for (word, news) in [(LOST, News::SessionLost), (TAKEN, News::TakenOver)] {
        assert_eq!(told(&[(5000, word), (5020, word)]), [News::Alive, news]);
        assert_eq!(
            told(&[(5000, word), (5020, 7), (5030, word)]),
            [News::Alive; 3],
            "a yes in between takes the doubt away"
        );
        assert_eq!(
            told(&[(5000, word), (5000, word)]),
            [News::Alive; 2],
            "the same answer twice is one answer"
        );
    }
    assert_eq!(told(&[(5000, LOST), (5020, TAKEN)]), [News::Alive; 2]);
}

/// A bulb that was switched off in its app still says yes to every frame.
#[test]
fn a_yes_to_a_frame_does_not_say_whose_the_light_is() {
    let mut lane = slow(|pace| pace.check = Some(secs(5)));
    let mut news = vec![];
    for (now, answer) in [
        (5000, &[TAKEN][..]),
        (5005, &[1, 1]),
        (5020, &[TAKEN]),
        (5025, &[1, 2]),
    ] {
        news.push(lane.heard(&Heard::Message(answer), ms(now)));
        lane.step(ms(now));
    }
    assert_eq!(news[2], News::TakenOver);
}

/// It says that somebody has it and then that all is well, to every question and at once.
#[test]
fn a_light_that_contradicts_itself_is_not_asked_without_a_pause() {
    let mut lane = slow(|pace| pace.check = Some(secs(5)));
    let mut questions = 0;
    for now in 2000..12_000 {
        let packets = lane.step(ms(now)).0.packets();
        if packets.iter().any(|packet| packet.len() == 1) {
            questions += 1;
            lane.heard(&Heard::Message(&[TAKEN]), ms(now));
            lane.heard(&Heard::Message(&[7]), ms(now));
        }
    }
    assert!((8..=11).contains(&questions), "{questions} in 10 s");
}

#[test]
fn an_answer_to_the_opening_questions_is_no_news() {
    let early = [(100, TAKEN), (500, TAKEN), (900, TAKEN), (1300, TAKEN)];
    assert_eq!(told(&early), [News::Alive; 4]);
}

#[test]
fn a_doubt_is_asked_about_at_once() {
    let mut lane = slow(|pace| pace.check = Some(secs(5)));
    lane.step(ms(4000));
    lane.heard(&Heard::Message(&[LOST]), ms(4100));
    assert_eq!(lane.step(ms(4101)).0.packets(), [[0]]);
}

/// Two messages under way at once cost answers on some cables.
#[test]
fn a_wire_for_one_message_at_a_time_gets_no_two() {
    let one = |pace: &mut Pace| {
        (pace.gap, pace.check, pace.in_flight) = (ms(30), Some(secs(1)), Some((1, ms(250))));
    };
    let mut lane = slow(one);
    lane.post(&Picture::drawn(&grey(1)), ms(990));
    assert_eq!(lane.step(ms(990)).0.packets(), [[1, 1, 0]]);
    let (out, wake) = lane.step(ms(1000));
    assert!(out.packets().is_empty(), "a question beside a frame");
    assert_eq!(wake, Some(ms(1020)), "for the frame's repeat");
    let (out, wake) = lane.step(ms(1020));
    assert!(out.packets().is_empty());
    assert_eq!(wake, Some(ms(1240)), "until the frame stops counting");
    lane.heard(&Heard::Message(&[1, 1]), ms(1030));
    assert_eq!(lane.step(ms(1030)).0.packets(), [[0]]);
    lane.post(&Picture::drawn(&grey(2)), ms(1050));
    let (out, wake) = lane.step(ms(1050));
    assert!(out.packets().is_empty(), "a frame beside a question");
    assert_eq!(wake, Some(ms(1280)));
    lane.heard(&Heard::Message(&[7]), ms(1060));
    assert_eq!(lane.step(ms(1060)).0.packets(), [[2, 2, 0]]);

    // It answers later than its next frame is due, and is asked all the same.
    let mut lane = slow(one);
    let (mut under_way, mut asked) = (None, 0);
    for now in 0..10_000 {
        lane.post(&Picture::drawn(&grey((now % 251) as u8)), ms(now));
        if let Some((_, answer)) = under_way.take_if(|(at, _): &mut (u64, Vec<u8>)| *at == now) {
            lane.heard(&Heard::Message(&answer), ms(now));
        }
        for packet in lane.step(ms(now)).0.packets() {
            assert!(under_way.is_none(), "two at {now}");
            asked += u32::from(packet.len() == 1);
            let answer = if packet.len() == 1 {
                vec![7]
            } else {
                vec![1, packet[0]]
            };
            under_way = Some((now + 40, answer));
        }
    }
    assert!(asked >= 9, "{asked} questions in 10 s");
}

/// The picture that leaves after it is the newest one, not the one from before.
#[test]
fn no_picture_leaves_while_the_device_is_busy_with_a_question() {
    let look = Look {
        pace: Pace {
            check: Some(ms(200)),
            ..pace(ms(20))
        },
        profile: Profile::LINEAR,
        ..Look::new(Shape::Point, CountFrom::Device, ms(50))
    };
    let mut lane: Lane<Echo> = Lane::new(look, 0, ms(0));
    let (mut asked, mut sent) = (vec![], vec![]);
    let mut wake = Some(ms(0));
    for now in 0..350 {
        if now % 10 == 0 {
            lane.post(&Picture::drawn(&grey((now / 10) as u8)), ms(now));
        }
        if now % 10 > 0 && wake.is_none_or(|wake| ms(now) < wake) {
            continue;
        }
        let (out, next) = lane.step(ms(now));
        for packet in out.packets() {
            match packet[..] {
                [0] => asked.push(now),
                _ => sent.push((now, packet[1])),
            }
        }
        wake = next;
    }
    assert_eq!(asked, [200]);
    let after = sent.iter().find(|(now, _)| *now > 200);
    assert_eq!(after, Some(&(250, 25)));
}

#[test]
fn a_supply_dims_the_whole_picture_and_nothing_below_it() {
    let profile = Profile {
        supply: Some(0.5),
        ..Profile::LINEAR
    };
    let sent = |value: u8, level: f32| {
        let mut lane = lane(pace(ms(50)), profile);
        lane.post(
            &Picture {
                level,
                ..Picture::drawn(&grey(value))
            },
            ms(0),
        );
        frames(&mut lane, ms(0))[0][1]
    };
    assert_eq!(sent(255, 1.0), 128);
    assert_eq!(sent(200, 1.0), 128);
    assert_eq!(sent(100, 1.0), 100);
    assert_eq!(sent(255, 0.4), 102, "brightness counts too");
}

/// Mean and 95th percentile from a picture coming to its leaving, with pictures that jitter by 4 ms.
fn wait_of_a_new_picture(gap: u64, every: u64) -> (f64, u64) {
    let mut lane = lane(pace(ms(gap)), Profile::LINEAR);
    let (mut waits, mut posted, mut n, mut last, mut next) = (vec![], 0, 0, 0, 0);
    for now in 0..30_000 {
        if now == next {
            n += 1;
            next = n * every + n * 7 % 5;
            posted = now;
            lane.post(&Picture::drawn(&grey((n % 250) as u8 + 1)), ms(now));
        }
        if let Some(packet) = frames(&mut lane, ms(now)).first() {
            if packet[1] != last {
                last = packet[1];
                waits.push(now - posted);
            }
        }
    }
    waits.sort();
    let mean = waits.iter().sum::<u64>() as f64 / waits.len() as f64;
    (mean, waits[waits.len() * 95 / 100])
}

#[test]
fn a_repeat_gives_way_to_a_picture_that_is_due() {
    for (gap, every) in [(44, 50), (16, 33), (33, 50), (20, 33)] {
        let (mean, high) = wait_of_a_new_picture(gap, every);
        assert!(
            mean <= 3.0 && high <= 10,
            "gap {gap}, every {every}: mean {mean:.1} ms, 95th {high} ms"
        );
    }
}

/// A picture every `every` ms and a thread that wakes up to 3 ms late: how many of a hundred leave,
/// and how long the 95th waits.
fn with_late_wakes(gap: u64, every: f64) -> (f64, u64) {
    let mut lane = lane(pace(ms(gap)), Profile::LINEAR);
    let mut seed = 7_u32;
    let mut late = || {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        ms(u64::from(seed >> 16) % 4)
    };
    let (mut waits, mut posted, mut n, mut last) = (vec![], 0, 0, 0);
    let mut wake = ms(0);
    for now in 0..60_000 {
        if now >= (f64::from(n) * every) as u64 {
            n += 1;
            posted = now;
            lane.post(&Picture::drawn(&grey((n % 250) as u8 + 1)), ms(now));
            wake = wake.min(ms(now) + late());
        }
        if ms(now) >= wake {
            let (out, next) = lane.step(ms(now));
            if let Some(packet) = out.packets().first() {
                if packet[1] != last {
                    last = packet[1];
                    waits.push(now - posted);
                }
            }
            wake = next.map_or(Duration::MAX, |next| next + late());
        }
    }
    waits.sort();
    let share = waits.len() as f64 * 100.0 / f64::from(n);
    (share, waits[waits.len() * 95 / 100])
}

#[test]
fn a_rate_keeps_its_slots_when_wakes_are_late() {
    for (gap, every) in [(16, 1000.0 / 60.0), (33, 1000.0 / 30.0)] {
        let (share, high) = with_late_wakes(gap, every);
        assert!(
            share >= 95.0 && high <= 10,
            "gap {gap}: {share:.1} % leave, 95th {high} ms"
        );
    }
}

/// Wakes up to `most` ms late.
fn up_to(most: u64) -> impl FnMut() -> u64 {
    let mut seed = 7_u32;
    move || {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        u64::from(seed >> 16) % (most + 1)
    }
}

/// Exact wakes, and one among them this late.
fn once(by: u64) -> impl FnMut() -> u64 {
    let mut wakes = 0;
    move || {
        wakes += 1;
        if wakes == 30 {
            by
        } else {
            0
        }
    }
}

/// The app's worker for a WLED strip of 300 LEDs: a beat of 16 ms, a turn 8 ms after a late one at the
/// soonest, and a new picture 9 ms after the last send. `late` is how late it wakes, and `own_late` the
/// lane when it wakes by itself.
/// When each picture left the worker, and the light, and how long new ones waited.
struct Beside {
    posted: Vec<u64>,
    sent: Vec<u64>,
    waits: Vec<u64>,
}

fn behind_the_worker(
    closest: Option<Duration>,
    every: f64,
    mut late: impl FnMut() -> u64,
    mut own_late: impl FnMut() -> u64,
) -> Beside {
    let mut lane = lane(
        Pace {
            closest,
            ..pace(ms(16))
        },
        Profile::LINEAR,
    );
    let mut beside = Beside {
        posted: vec![],
        sent: vec![],
        waits: vec![],
    };
    // The worker's: when its beat comes, its last send, the new picture it has not sent anything of.
    let (mut beat, mut last, mut fresh) = (0, 0, None);
    let (mut wake, mut lane_wake) = (0, u64::MAX);
    // The new picture on its way through the lane.
    let mut under_way = None;
    let mut pictures = 0;
    for now in 0..60_000 {
        let due =
            |beat: u64, last: u64, fresh: Option<u64>| fresh.map_or(beat, |_| beat.min(last + 9));
        if now >= (f64::from(pictures) * every) as u64 {
            pictures += 1;
            fresh = Some(now);
            wake = wake.min(now + late());
        }
        if now >= wake && now >= due(beat, last, fresh) {
            let ahead = now < beat;
            beat = if ahead {
                now + 16
            } else {
                (beat + 16).max(now + 8)
            };
            last = now;
            beside.posted.push(now);
            // The colours glide, so each send is another one.
            let light = grey((beside.posted.len() % 250) as u8 + 1);
            under_way = under_way.or(fresh.take());
            let picture = Picture {
                ahead,
                ..Picture::drawn(&light)
            };
            lane.post(&picture, ms(now));
            lane_wake = now;
        }
        if now >= wake {
            wake = due(beat, last, fresh).max(now + 1) + late();
        }
        if now >= lane_wake {
            let (out, next) = lane.step(ms(now));
            if !out.packets().is_empty() {
                beside.sent.push(now);
                beside.waits.extend(under_way.take().map(|came| now - came));
            }
            lane_wake = next.map_or(u64::MAX, |next| next.as_millis() as u64 + own_late());
        }
    }
    beside.waits.sort();
    beside
}

/// The lane is no second beat behind the worker's: what the worker sends leaves then and there.
#[test]
fn a_picture_ahead_of_the_beat_is_not_held_back() {
    for every in [1000.0 / 30.0, 1000.0 / 60.0, 10.0] {
        let today = behind_the_worker(Some(ms(9)), every, up_to(3), up_to(3));
        let pairs = today.sent.iter().zip(&today.posted);
        let apart = pairs.clone().find(|(sent, posted)| sent != posted);
        assert_eq!(apart, None, "sent and posted, every {every:.0} ms");
        let high = |beside: &Beside| beside.waits[beside.waits.len() * 95 / 100];
        assert!(high(&today) <= 10, "95th {} ms", high(&today));
        let held_back = high(&behind_the_worker(None, every, up_to(3), up_to(3)));
        assert!(held_back >= 20, "what the rule is for: {held_back} ms");
    }
}

/// An effect: a picture for every turn and none ahead of it.
const DRAWN: f64 = 1e9;

/// A worker that wakes late brings its next turn closer, and one late wake must not leave the lane behind it
/// for good.
#[test]
fn a_late_worker_is_not_held_back() {
    for every in [DRAWN, 1000.0 / 30.0, 1000.0 / 60.0, 10.0] {
        let held_back = |beside: Beside| {
            let pairs = beside.sent.into_iter().zip(beside.posted);
            pairs.filter(|(sent, posted)| sent != posted).count()
        };
        for most in [3, 6, 8, 10, 17] {
            let at_random = behind_the_worker(Some(ms(9)), every, up_to(most), || 0);
            assert_eq!(held_back(at_random), 0, "up to {most} late, {every:.0}");
            let one = behind_the_worker(Some(ms(9)), every, once(most), || 0);
            assert_eq!(held_back(one), 0, "one {most} late, {every:.0}");
        }
    }
}

/// A repeat leaves in a stall of the worker, and the picture after it waits for the strip. The ones after that
/// are on the worker's beat again.
#[test]
fn a_stall_of_the_worker_leaves_no_lag() {
    let waits = |beside: &Beside| {
        let wait = |posted: &u64| beside.sent.iter().find(|sent| *sent >= posted).unwrap() - posted;
        // The very last one may still wait when the minute is over.
        let posted = beside.posted.split_last().unwrap().1;
        posted.iter().map(wait).collect::<Vec<_>>()
    };
    for by in 24..80 {
        let beside = behind_the_worker(Some(ms(9)), DRAWN, once(by), || 0);
        assert!(beside.sent.len() > beside.posted.len(), "no repeat, {by}");
        let waits = waits(&beside);
        assert!(waits.iter().all(|wait| *wait <= 8), "{by} late");
        let held = waits.iter().filter(|wait| **wait > 0).count();
        assert!(held <= 2, "{held} were held, {by} late");
        let too_close = beside.sent.windows(2).find(|pair| pair[1] - pair[0] < 8);
        assert_eq!(too_close, None, "{by} late");
    }
    for every in [DRAWN, 1000.0 / 30.0] {
        let beside = behind_the_worker(Some(ms(9)), every, up_to(60), || 0);
        assert!(waits(&beside).iter().all(|wait| *wait <= 9), "{every:.0}");
    }
}

/// The worker says the same three times when the screen comes to rest. Its turn is the repeat's place: a repeat
/// between two turns could stand in the way of the next picture.
#[test]
fn a_turn_with_nothing_new_carries_the_repeat() {
    let sent = |turns: &[u64], closest| {
        let mut lane = lane(
            Pace {
                closest,
                ..pace(ms(16))
            },
            Profile::LINEAR,
        );
        let sends = |now: &u64| {
            if turns.contains(now) {
                lane.post(&Picture::drawn(&grey(9)), ms(*now));
            }
            !frames(&mut lane, ms(*now)).is_empty()
        };
        (0..400).filter(sends).collect::<Vec<_>>()
    };
    assert_eq!(sent(&[0, 16, 32, 48], Some(ms(9))), [0, 16, 32]);
    assert_eq!(sent(&[0, 21, 32, 48], Some(ms(9))), [0, 21, 32]);
    assert_eq!(sent(&[0], Some(ms(9))), [0, 39, 55], "nobody comes");
    assert_eq!(sent(&[0, 5, 10], None), [0, 16, 32], "a lane by itself");
}

#[test]
fn the_end_waits_for_no_picture() {
    let mut lane = lane(
        Pace {
            closest: Some(ms(9)),
            ..pace(ms(16))
        },
        Profile::LINEAR,
    );
    for turn in 0..5 {
        lane.post(&Picture::drawn(&grey(turn as u8 + 1)), ms(turn * 16));
        lane.step(ms(turn * 16));
    }
    lane.dark(ms(80));
    let sent = (80..200).filter(|now| !frames(&mut lane, ms(*now)).is_empty());
    assert_eq!(sent.collect::<Vec<_>>(), [80, 96, 112]);
}

#[test]
fn an_early_picture_starts_the_beat_again() {
    let after = |closest, ahead| {
        let mut lane = lane(
            Pace {
                closest,
                ..pace(ms(16))
            },
            Profile::LINEAR,
        );
        let mut sent = vec![];
        for now in 0..60 {
            let light = grey(now as u8 + 1);
            // A new picture at 3, and a glide after it.
            let picture = Picture {
                ahead: ahead && now == 3,
                ..Picture::drawn(&light)
            };
            if now != 1 && now != 2 {
                lane.post(&picture, ms(now));
            }
            if !frames(&mut lane, ms(now)).is_empty() {
                sent.push(now);
            }
        }
        sent
    };
    assert_eq!(after(Some(ms(9)), true), [0, 9, 25, 41, 57]);
    assert_eq!(after(Some(ms(9)), false), [0, 16, 32, 48]);
    assert_eq!(after(None, true), [0, 16, 32, 48]);
    assert_eq!(after(Some(ms(40)), true), [0, 16, 32, 48], "never later");
}

/// What holds every picture holds an early one: a write that hung, a device that is busy, a silent light.
#[test]
fn an_early_picture_waits_for_the_device_as_any_other() {
    let with = |change: &dyn Fn(&mut Pace)| {
        let mut pace = Pace {
            closest: Some(ms(9)),
            ..pace(ms(16))
        };
        change(&mut pace);
        lane(pace, Profile::LINEAR)
    };
    let early = |lane: &mut Lane<Echo>, value: u8, now: u64| {
        let light = grey(value);
        let picture = Picture {
            ahead: true,
            ..Picture::drawn(&light)
        };
        lane.post(&picture, ms(now));
        (now..).find(|now| !frames(lane, ms(*now)).is_empty())
    };
    let mut lane = with(&|_| {});
    assert_eq!(early(&mut lane, 1, 0), Some(0));
    lane.wrote(ms(100));
    assert_eq!(
        early(&mut lane, 2, 100),
        Some(116),
        "after a write that hung"
    );

    let mut lane = with(&|pace| pace.check = Some(secs(1)));
    lane.heard(&Heard::Message(&[1]), ms(0));
    lane.step(ms(20_000));
    assert_eq!(early(&mut lane, 1, 20_000), Some(20_000));
    assert_eq!(early(&mut lane, 2, 20_001), Some(21_000), "a silent light");
}
