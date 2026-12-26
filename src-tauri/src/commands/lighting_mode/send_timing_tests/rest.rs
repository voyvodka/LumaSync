//! A screen that stands still: what it costs, and that nothing is late or lost for it. When the lights
//! have arrived the script says, so that a run says when; the last test leaves it to the pipeline.

use super::*;

/// What ten still minutes cost a second: how often the worker wakes, what a strip is sent, and what
/// Hue's sender is handed. That sender puts none of it on the wire (`dtls_loop_tests.rs`).
#[derive(Debug)]
struct StillCost {
    wakes: f64,
    strip: f64,
    hue: f64,
}

const TEN_MINUTES: Duration = Duration::from_secs(600);

/// The one picture of such a run has come and gone by then.
const STILL_FROM: Duration = Duration::from_secs(5);

const ANY_STRIP: StillCost = StillCost {
    wakes: 2.0,
    strip: 2.0,
    hue: 0.0,
};

const HUE_ALONE: StillCost = StillCost {
    strip: 0.0,
    hue: 2.0,
    ..ANY_STRIP
};

const HUE_BESIDE_A_STRIP: StillCost = StillCost {
    hue: 2.0,
    ..ANY_STRIP
};

fn resting(strip: Strip) -> Case {
    Case {
        rests: true,
        ..Case::new(strip, Picture::Still, 1.0)
    }
}

#[test]
fn a_still_screen_costs_no_more_than_its_budget() {
    for (case, budget) in [
        (resting(Strip::Wled), ANY_STRIP),
        (resting(Strip::Usb(164)), ANY_STRIP),
        (
            Case {
                beside: Some(60),
                ..resting(Strip::Usb(164))
            },
            ANY_STRIP,
        ),
        (resting(Strip::None).with_hue(), HUE_ALONE),
        (
            resting(Strip::Wled).with_hue().with_preview(),
            HUE_BESIDE_A_STRIP,
        ),
    ] {
        let ran = run_for(case, TEN_MINUTES);
        let sent: Vec<Duration> = ran.strip.iter().map(|sent| sent.at).collect();
        let a_second = |times: &[Duration]| {
            let still = &times[times.partition_point(|at| *at < STILL_FROM)..];
            match still {
                [first, .., last] => (still.len() - 1) as f64 / (*last - *first).as_secs_f64(),
                _ => 0.0,
            }
        };
        let cost = StillCost {
            wakes: a_second(&ran.wakes),
            strip: a_second(&sent),
            hue: a_second(&ran.hue),
        };
        assert!(
            cost.wakes <= budget.wakes && cost.strip <= budget.strip && cost.hue <= budget.hue,
            "{case:?}: {cost:?} against {budget:?}"
        );
        assert!(
            case.strip.is_none() || cost.strip >= 1.9,
            "{case:?}: WLED and an Adalight sketch fall back without packets, {cost:?}"
        );
    }
}

/// Two of the last three may be lost, and the strip still ends on the right colour at once.
#[test]
fn the_colours_a_strip_comes_to_rest_on_are_sent_three_times_and_then_twice_a_second() {
    for (strip, beat) in [(Strip::Wled, 16.0), (Strip::Usb(164), 45.0)] {
        let sent = run(resting(strip)).strip;
        let gaps: Vec<f64> = gaps(&sent).collect();
        let quiet = gaps
            .iter()
            .position(|gap| *gap > 400.0)
            .expect("it comes to rest");
        assert!(
            gaps[quiet..]
                .iter()
                .all(|gap| (498.0..=502.0).contains(gap)),
            "{strip:?}: {:?}",
            &gaps[quiet..]
        );
        // The third of them ends `gaps[quiet - 1]`.
        assert!(sent[quiet - 2].at >= ARRIVES_IN);
        assert!(sent[quiet].at <= ARRIVES_IN + ms(beat * 3.0 + 60.0));
        for pair in sent[quiet - 2..].windows(2) {
            assert_eq!(pair[0].level, pair[1].level, "{strip:?}");
        }
        assert!(gaps[quiet - 2..quiet].iter().all(|gap| *gap <= beat + 1.0));
    }
}

/// From a change of what a strip is sent to the packet that shows it, whatever the worker was doing
/// when it came.
#[test]
fn a_change_on_a_still_screen_shows_within_one_beat() {
    for (strip, beat) in [(Strip::Wled, 16.0), (Strip::Usb(164), 45.0)] {
        for change in [
            Change::Brightness,
            Change::Correction,
            Change::Saturation,
            Change::ColourOrder,
        ] {
            if matches!((strip, change), (Strip::Wled, Change::ColourOrder)) {
                // The device orders its own colours.
                continue;
            }
            for finds in [Finds::Waiting, Finds::OnItsWayToTheWait] {
                let ran = run(Case {
                    // The colour the saturation asks for is there on the next step.
                    smoothing: None,
                    change: Some((ms(20_123.0), change, finds)),
                    ..resting(strip)
                });
                let before = ran
                    .strip
                    .iter()
                    .rfind(|sent| sent.at < ran.changed_at)
                    .expect("sends");
                let shown = ran
                    .strip
                    .iter()
                    .find(|sent| sent.at >= ran.changed_at && sent.level != before.level)
                    .unwrap_or_else(|| panic!("{strip:?}, {change:?}, {finds:?}: never shown"));
                let took = shown.at - ran.changed_at;
                assert!(
                    took <= ms(beat + 1.0),
                    "{strip:?}, {change:?}, {finds:?}: shown after {took:?}"
                );
                let again = ran
                    .strip
                    .iter()
                    .filter(|sent| sent.at >= shown.at && sent.at <= shown.at + ms(beat * 4.0))
                    .count();
                assert!(again >= 3, "{strip:?}, {change:?}: sent {again} times");
            }
        }
    }
}

#[test]
fn a_changed_brightness_reaches_hue_on_a_still_screen_too() {
    for finds in [Finds::Waiting, Finds::OnItsWayToTheWait] {
        let ran = run(Case {
            change: Some((ms(20_123.0), Change::Brightness, finds)),
            ..resting(Strip::None).with_hue()
        });
        let next = ran.hue.iter().find(|at| **at >= ran.changed_at);
        let took = *next.expect("a target") - ran.changed_at;
        assert!(took <= ms(26.0), "{finds:?}: after {took:?}");
    }
}

/// The old sender cannot end its stream before the worker lets go of its handle.
#[test]
fn a_hue_stop_on_a_still_screen_lets_the_sender_go_at_once() {
    for strip in [Strip::None, Strip::Wled] {
        for finds in [Finds::Waiting, Finds::OnItsWayToTheWait] {
            let ran = run(Case {
                change: Some((ms(20_123.0), Change::HueStops, finds)),
                ..resting(strip).with_hue()
            });
            let took = ran.hue_left_at.expect("it left") - ran.changed_at;
            assert!(took <= ms(50.0), "{strip:?}, {finds:?}: after {took:?}");
        }
    }
}

#[test]
fn a_preview_opened_over_a_still_screen_gets_its_frame_at_once() {
    let ran = run(Case {
        change: Some((ms(20_123.0), Change::PreviewOpens, Finds::Waiting)),
        ..resting(Strip::Wled)
    });
    let took = *ran.lamps.first().expect("a frame") - ran.changed_at;
    assert!(took <= ms(17.0), "after {took:?}");
}

/// It looks after a capture that comes back by itself, which a still screen needs as much.
#[test]
fn the_source_is_looked_at_once_a_second_all_the_same() {
    let ran = run(resting(Strip::Wled));
    assert!((55..=60).contains(&ran.looks), "{}", ran.looks);
}

/// The screen moves again after minutes: the strip takes it up as it does any new picture.
#[test]
fn a_new_picture_ends_the_rest() {
    for (strip, beat) in [(Strip::Wled, 16.0), (Strip::Usb(164), 45.0)] {
        let ran = run(Case {
            picture: Picture::Twice(20_123.0),
            ..resting(strip)
        });
        let first = ran
            .strip
            .iter()
            .position(|sent| sent.at >= ms(20_123.0))
            .expect("sends");
        assert!(ran.strip[first].at <= ms(20_123.0 + beat + 1.0));
        let moving = gaps(&ran.strip[first..]).take(20);
        assert!(moving.max_by(f64::total_cmp).unwrap() <= beat + 1.0);
        assert_ne!(ran.strip[first - 1].level, ran.strip.last().unwrap().level);
    }
}

/// The same with nobody to say it but the pipeline: its lights end on their targets, and its looks at a
/// picture that stands still end too, or no strip would ever rest.
#[test]
fn the_pipelines_own_lights_come_to_rest() {
    let strips = [Strip::Wled, Strip::Usb(164), Strip::None];
    let smoothings = [
        LightingSmoothingPreset::Subtle,
        LightingSmoothingPreset::Moderate,
        LightingSmoothingPreset::Intense,
    ];
    for (strip, smoothing) in strips.into_iter().zip(smoothings) {
        for (picture, held_back) in [
            (Picture::Still, 0),
            (Picture::Stops(33.0), 0),
            (Picture::FadesOut(33.0), 0),
            (Picture::FadesOut(33.0), 200),
        ] {
            let ran = run(Case {
                arrival_of: Some(held_back),
                smoothing: Some(smoothing),
                picture,
                ..resting(strip).with_hue().with_preview()
            });
            let what = format!("{strip:?}, {smoothing:?}, {picture:?}, {held_back} ms");
            let last = *picture.arrivals().back().unwrap();
            let wakes: Vec<Duration> = ran.wakes.iter().copied().filter(|at| *at > last).collect();
            let quiet = wakes
                .windows(2)
                .position(|pair| pair[1] - pair[0] > ms(400.0))
                .unwrap_or_else(|| panic!("{what}: never at rest"));
            let since = wakes[quiet];
            let took = since - last;
            println!("{what}: at rest after {took:?}");
            // A light near its target goes there at the preset's slowest: Subtle takes 7.2 s from the
            // end of a fade. Held back, the last frame and the last look at it come later.
            let most = ms(7_500.0 + 2.0 * f64::from(held_back));
            assert!(took <= most, "{what}: at rest after {took:?}");

            // And it stays there: nothing but the refresh until the run ends.
            let refreshes = ((RUN - since).as_secs_f64() * 2.0) as usize + 1;
            let sent = ran.strip.iter().filter(|sent| sent.at > since);
            for (of, count) in [
                ("wakes", wakes.len() - quiet - 1),
                ("packets", sent.clone().count()),
                ("targets", ran.hue.iter().filter(|at| **at > since).count()),
            ] {
                assert!(count <= refreshes, "{what}: {count} {of}, {refreshes} due");
            }
            if !strip.is_none() {
                assert!(sent.clone().count() + 2 >= refreshes, "{what}: gone silent");
            }
            let rests_on = ran.strip.iter().rfind(|sent| sent.at <= since);
            for packet in sent {
                assert_eq!(packet.level, rests_on.unwrap().level, "{what}");
            }
        }
    }
}
