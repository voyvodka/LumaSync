use std::sync::Mutex;

use lights::driver::Pace;
use lights::shape::Cell;

use super::*;
use crate::commands::ambilight_capture::CapturedFrame;
use crate::commands::led_calibration::{led_to_screen_pos, LedSegmentCounts};
use crate::commands::led_output::{ColorCorrectionConfig, LedOutputBridge};
use crate::commands::lighting_mode::config::DEFAULT_EFFECT;
use crate::commands::lighting_mode::effects::EffectDraw;
use crate::commands::lighting_mode::live::ColorCorrectionLive;
use crate::commands::lighting_mode::live::{AmbilightLiveSettings, RoomGeometryLive};
use crate::commands::lighting_mode::runtime::LightingWorkerRuntime;
use crate::commands::lighting_mode::test_support::{worker_test_guard, PushSource};
use crate::commands::lighting_mode::worker::start_ambilight_worker;
use crate::commands::lighting_mode::AmbilightPayload;
use crate::commands::runtime_telemetry::SharedRuntimeTelemetry;
use crate::commands::test_pattern::{TestPatternKind, TestPatternLive, TestPatternSpeed};
use crate::test_wait::wait_until;

const fn ms(milliseconds: u64) -> Duration {
    Duration::from_millis(milliseconds)
}

fn facts(shape: Shape, gap: u64, closest: Option<u64>) -> Facts {
    Facts {
        shape,
        to_scale: true,
        pace: Pace {
            gap: ms(gap),
            closest: closest.map(ms),
            ..Pace::CAREFUL
        },
        order: [0, 1, 2],
    }
}

const WHOLE: [f32; 4] = [-1.0, -1.0, 1.0, 1.0];

#[test]
fn every_zone_reads_its_own_part_of_the_lights_place() {
    assert_eq!(
        points_of(&Shape::Point, [0.0, -1.0, 1.0, 0.0]),
        [(0.5, -0.5)]
    );
    let chain = Shape::Chain { zones: 2 };
    assert_eq!(points_of(&chain, WHOLE), [(-0.5, 0.0), (0.5, 0.0)]);
    let upright = [0.8, -1.0, 1.0, 1.0];
    let points = points_of(&chain, upright);
    assert_eq!(
        points.iter().map(|at| at.1).collect::<Vec<_>>(),
        [-0.5, 0.5]
    );

    // Two panels side by side and one above the first: its own shape, stretched over the place.
    let cell = |x, y| Cell { x, y, size: 0.2 };
    let cells = vec![cell(0.0, 0.0), cell(0.2, 0.0), cell(0.0, 0.2)];
    let near =
        |(x, y): (f32, f32), at: (f32, f32)| (x - at.0).abs() < 1e-5 && (y - at.1).abs() < 1e-5;
    let points = points_of(&Shape::Surface { cells }, WHOLE);
    for (point, at) in points
        .into_iter()
        .zip([(-0.5, -0.5), (0.5, -0.5), (-0.5, 0.5)])
    {
        assert!(near(point, at), "{point:?} is not {at:?}");
    }
}

#[test]
fn a_new_picture_goes_ahead_of_the_beat_only_where_the_light_says_how_soon() {
    let start = Instant::now();
    let mut wled = HostedPace::of(&facts(Shape::Point, 16, Some(8)));
    assert_eq!(wled.serve(start, false), Some(Served { ahead: false }));
    wled.is_fresh = true;
    assert_eq!(wled.serve(start + ms(5), false), None);
    assert_eq!(
        wled.serve(start + ms(9), false),
        Some(Served { ahead: true })
    );
    assert_eq!(
        wled.due(start),
        Some(start + ms(25)),
        "the beat starts again"
    );

    let mut bulb = HostedPace::of(&facts(Shape::Point, 100, None));
    assert!(bulb.serve(start, false).is_some());
    bulb.is_fresh = true;
    assert_eq!(bulb.serve(start + ms(60), false), None);
    assert_eq!(
        bulb.serve(start + ms(100), false),
        Some(Served { ahead: false })
    );
}

#[test]
fn a_light_at_rest_is_told_its_last_colours_once() {
    let start = Instant::now();
    let mut pace = HostedPace::of(&facts(Shape::Point, 16, None));
    assert!(pace.serve(start, false).is_some());
    assert!(pace.serve(start + ms(16), true).is_some());
    assert_eq!(pace.due(start), None, "nobody wakes for it");
    assert!(pace.serve(start + ms(200), true).is_none());
    assert!(
        pace.serve(start + ms(300), false).is_some(),
        "it moves again"
    );
    assert!(pace.serve(start + ms(316), true).is_some());
    pace.is_quiet = false;
    assert!(
        pace.serve(start + ms(500), true).is_some(),
        "a setting changed"
    );
}

fn frame(shade: [u8; 3]) -> CapturedFrame {
    CapturedFrame::new(32, 18, vec![shade; 32 * 18])
}

/// The worker with one light beside it and no other output.
fn worker(
    light: &Arc<Hosted>,
    source: PushSource,
    change: impl FnOnce(&mut WorkerPacing),
) -> LightingWorkerRuntime {
    let settings = AmbilightLiveSettings::for_payload(
        &AmbilightPayload {
            brightness: 0.5,
            ..AmbilightPayload::default()
        },
        ColorCorrectionLive::new(ColorCorrectionConfig::default()),
    );
    let mut pacing = WorkerPacing::live(ms(33));
    pacing.hosted.push(HostedSpec {
        light: Arc::clone(light),
        source: Hosted::SOURCE,
        area: Area::Screen {
            left: -1.0,
            bottom: -1.0,
            right: 1.0,
            top: 1.0,
        },
    });
    change(&mut pacing);
    start_ambilight_worker(
        LedOutputBridge::new(),
        Vec::new(),
        settings,
        Box::new(source),
        SharedRuntimeTelemetry::default(),
        None,
        None,
        None,
        RoomGeometryLive::new(None),
        pacing,
    )
    .expect("worker starts")
}

fn next_picture(light: &Hosted) -> Drawn {
    let mut given = None;
    wait_until("the light is given its colours", || {
        given = given.take().or_else(|| light.given());
        given.is_some()
    });
    given.unwrap()
}

#[test]
fn a_light_that_comes_over_a_still_screen_is_given_its_colours_without_a_restart() {
    let _guard = worker_test_guard();
    let light = Hosted::wanted_lit();
    let worker = worker(&light, PushSource::holding(frame([200, 0, 0])), |_| {});
    let looks = light.generation();
    light.comes(Some(facts(Shape::Chain { zones: 3 }, 16, None)));
    assert!(light.generation() > looks);
    let picture = next_picture(&light);
    assert_eq!(picture.light.len(), 3);
    assert_eq!(picture.level, 0.5);
    assert!(picture.light[0][0] > 0.0 && picture.light[0][2] < 0.05);

    // Away, and back as something else.
    light.comes(None);
    light.comes(Some(facts(Shape::Point, 100, None)));
    let mut picture = next_picture(&light);
    while picture.light.len() != 1 {
        picture = next_picture(&light);
    }
    worker.stop();
}

#[test]
fn an_effect_is_drawn_for_a_light_that_is_there_alone() {
    let _guard = worker_test_guard();
    let light = Hosted::wanted_lit();
    light.comes(Some(facts(Shape::Chain { zones: 5 }, 16, None)));
    let worker = worker(&light, PushSource::holding(frame([0; 3])), |pacing| {
        pacing.synthetic = true;
        pacing.effect = Some(EffectDraw {
            live: Arc::new(Mutex::new(DEFAULT_EFFECT)),
            clock: Arc::default(),
        });
    });
    let picture = next_picture(&light);
    assert_eq!(picture.light.len(), 5);
    assert!(picture.light.iter().flatten().any(|light| *light > 0.0));
    worker.stop();
}

/// The light goes on sending in its own order, so the colour is turned round before that: what is lit is the place on
/// the wire that is asked about.
#[test]
fn a_probe_lights_one_place_of_the_wire_whatever_order_the_light_has() {
    let _guard = worker_test_guard();
    for (order, slot, expected) in [
        ([1, 0, 2], 0, [0.0, 255.0, 0.0]),
        ([1, 2, 0], 1, [0.0, 0.0, 255.0]),
        ([1, 2, 0], 2, [255.0, 0.0, 0.0]),
    ] {
        let light = Hosted::wanted_lit();
        light.comes(Some(Facts {
            order,
            ..facts(Shape::Chain { zones: 2 }, 16, None)
        }));
        let mut shown = [0; 3];
        shown[slot] = 255;
        let probe = TestPatternLive {
            kind: TestPatternKind::ChannelProbe { slot: slot as u8 },
            speed: TestPatternSpeed::default(),
        };
        let probe = Arc::new(Mutex::new(probe));
        let worker = worker(&light, PushSource::holding(frame(shown)), |pacing| {
            pacing.synthetic = true;
            pacing.pattern = Some(Arc::clone(&probe));
        });
        let given = next_picture(&light);
        assert_eq!(given.light.len(), 2);
        let sent = given.light[0].map(|light| if light > 0.5 { 255.0 } else { 0.0 });
        assert_eq!(sent, expected, "{order:?} {slot}");
        worker.stop();
    }
}

#[test]
fn the_scene_that_measures_the_delay_leaves_them_out() {
    let light = Hosted::wanted_lit();
    let mut pacing = WorkerPacing::live(ms(33));
    pacing.latency = Some(Arc::new(|_| {}));
    pacing.hosted.push(HostedSpec {
        light,
        source: Hosted::SOURCE,
        area: Area::Screen {
            left: -1.0,
            bottom: -1.0,
            right: 1.0,
            top: 1.0,
        },
    });
    let mut stages = Vec::new();
    assert!(beside(&mut stages, &mut pacing, None).is_empty());
    assert!(stages.is_empty());
}

#[test]
fn a_strip_round_the_screen_reads_the_edges_led_by_led() {
    let layout: LedCalibrationConfig =
        serde_json::from_value(crate::commands::lighting_mode::calibration_for_tests()).unwrap();
    let there = facts(Shape::Chain { zones: 59 }, 16, None);
    let stage = stage_of(&Area::Strip(layout.clone()), Some(&there), false);
    assert!(matches!(stage.reads, Reads::Strip { sequence, .. } if sequence.len() == 59));
    assert_eq!(stage.send_interval, ms(16));
    let gone = stage_of(&Area::Strip(layout), None, false);
    assert!(matches!(gone.reads, Reads::Points { points, .. } if points.is_empty()));
}

/// A bulb is served every 100 ms, and the picture jumps in between.
#[test]
fn a_jump_reaches_a_light_whose_turn_comes_later() {
    let _guard = worker_test_guard();
    let light = Hosted::wanted_lit();
    light.comes(Some(facts(Shape::Point, 100, None)));
    let screen = PushSource::holding(frame([200, 0, 0]));
    let slot = Arc::clone(&screen.slot);
    let worker = worker(&light, screen, |_| {});
    assert!(!next_picture(&light).cut, "the first is no jump");
    slot.publish(frame([0, 0, 200]));
    let mut picture = next_picture(&light);
    let mut looks = 0;
    while !picture.cut {
        looks += 1;
        assert!(looks < 50, "it was never told");
        picture = next_picture(&light);
    }
    worker.stop();
}

use LedSegment::{Bottom, Left, Right, Top};

const fn along(side: LedSegment) -> PlaceSide {
    PlaceSide {
        side,
        turned: false,
    }
}

const fn turned(side: LedSegment) -> PlaceSide {
    PlaceSide { side, turned: true }
}

/// The side each zone of a chain in `area` reads, and where on the screen it does.
fn zones_of(area: &Area, zones: u16) -> Vec<(LedSegment, (f32, f32))> {
    let there = facts(Shape::Chain { zones }, 16, None);
    let stage = stage_of(area, Some(&there), false);
    let Reads::Strip {
        sequence, shape, ..
    } = stage.reads
    else {
        panic!("{area:?} reads no side of the screen");
    };
    let place = |led| led_to_screen_pos(led, &shape);
    sequence
        .iter()
        .map(|led| (led.segment, place(led)))
        .collect()
}

/// How many zones in a row read each side.
fn runs_of(sides: &[LedSegment], zones: u16) -> Vec<(LedSegment, usize)> {
    let sides = sides.iter().map(|side| along(*side)).collect();
    let mut runs: Vec<(LedSegment, usize)> = Vec::new();
    for (side, _) in zones_of(&Area::Sides(sides), zones) {
        match runs.last_mut() {
            Some((last, count)) if *last == side => *count += 1,
            _ => runs.push((side, 1)),
        }
    }
    runs
}

/// The mains cable of the second bar comes in from above.
#[test]
fn two_bars_run_up_the_left_and_down_the_right_and_a_turned_one_the_other_way() {
    let plain = zones_of(&Area::Sides(vec![along(Right), along(Left)]), 40);
    let with_one_turned = zones_of(&Area::Sides(vec![turned(Right), along(Left)]), 40);

    for zones in [&plain, &with_one_turned] {
        let (left, right) = zones.split_at(20);
        assert!(left.iter().all(|(side, (x, _))| *side == Left && *x == 0.0));
        assert!(right
            .iter()
            .all(|(side, (x, _))| *side == Right && *x == 1.0));
        assert!(left.windows(2).all(|two| two[1].1 .1 < two[0].1 .1), "up");
    }
    let falls = |zones: &[(LedSegment, (f32, f32))]| {
        let right = &zones[20..];
        right.windows(2).all(|two| two[1].1 .1 > two[0].1 .1)
    };
    let rises = |zones: &[(LedSegment, (f32, f32))]| {
        let right = &zones[20..];
        right.windows(2).all(|two| two[1].1 .1 < two[0].1 .1)
    };
    assert!(falls(&plain) && rises(&with_one_turned));
}

#[test]
fn the_sides_are_taken_clockwise_from_the_widest_gap_and_share_the_zones_by_length() {
    for (sides, zones, runs) in [
        (vec![Left], 7, vec![(Left, 7)]),
        (vec![Top, Left], 10, vec![(Left, 4), (Top, 6)]),
        (vec![Left, Top], 3, vec![(Left, 1), (Top, 2)]),
        (vec![Left, Bottom], 25, vec![(Bottom, 16), (Left, 9)]),
        (vec![Bottom, Top], 7, vec![(Top, 4), (Bottom, 3)]),
        (
            vec![Right, Left, Bottom],
            34,
            vec![(Right, 9), (Bottom, 16), (Left, 9)],
        ),
        (
            vec![Top, Right, Bottom, Left],
            50,
            vec![(Left, 9), (Top, 16), (Right, 9), (Bottom, 16)],
        ),
        // One each, whatever their length asks for.
        (
            vec![Left, Top, Right, Bottom],
            5,
            vec![(Left, 1), (Top, 2), (Right, 1), (Bottom, 1)],
        ),
        (vec![Left, Top, Right], 2, vec![(Left, 1), (Top, 1)]),
        // Named twice it is one side all the same.
        (vec![Left, Left], 6, vec![(Left, 6)]),
    ] {
        assert_eq!(runs_of(&sides, zones), runs, "{sides:?} over {zones}");
    }
}

/// A picture of another length than the light has zones is never sent, and it would stay dark.
#[test]
fn every_count_is_cut_to_exactly_as_many_zones() {
    let every = [Left, Top, Right, Bottom];
    let layout: LedCalibrationConfig =
        serde_json::from_value(crate::commands::lighting_mode::calibration_for_tests()).unwrap();
    for picked in 1..16u8 {
        let sides = (0..4).filter(|n| picked & (1 << n) != 0);
        let area = Area::Sides(sides.map(|n| along(every[n])).collect());
        for zones in (1..=80).chain([255, 1000, 4096]) {
            assert_eq!(zones_of(&area, zones).len(), usize::from(zones));
        }
    }
    let of = |[left, top, right, bottom]: [u16; 4]| LedCalibrationConfig {
        total_leds: left + top + right + bottom,
        counts: LedSegmentCounts {
            top,
            right,
            bottom,
            left,
        },
        ..layout.clone()
    };
    for layout in [layout.clone(), of([0; 4]), of([1, 100, 1, 1])] {
        let area = Area::Strip(layout);
        for zones in (1..=80).chain([255, 1000, 4096]) {
            assert_eq!(zones_of(&area, zones).len(), usize::from(zones));
        }
    }
}

/// The user laid out 59 and the light says 118: the first LED and the way round are still theirs.
#[test]
fn a_layout_of_another_length_keeps_its_first_corner_and_its_way_round() {
    let layout: LedCalibrationConfig =
        serde_json::from_value(crate::commands::lighting_mode::calibration_for_tests()).unwrap();
    for (anchor, direction) in [
        ("left-end", "cw"),
        ("top-end", "ccw"),
        ("right-start", "cw"),
    ] {
        let area = Area::Strip(LedCalibrationConfig {
            start_anchor: anchor.to_string(),
            direction: direction.to_string(),
            ..layout.clone()
        });
        let (own, twice) = (zones_of(&area, 59), zones_of(&area, 118));
        assert_eq!(twice.len(), 118);
        assert_eq!(twice[0], own[0], "{anchor}");
        assert_eq!(twice[117].0, own[58].0, "{anchor} {direction}");
        for side in [Left, Top, Right, Bottom] {
            let on = |zones: &[(LedSegment, (f32, f32))]| {
                zones.iter().filter(|(of, _)| *of == side).count()
            };
            assert_eq!(on(&twice), 2 * on(&own), "{side:?}");
        }
    }
}

#[test]
fn a_run_all_round_is_closed_and_one_with_a_side_turned_is_not() {
    let closed = |sides: Vec<PlaceSide>| {
        let there = facts(Shape::Chain { zones: 50 }, 16, None);
        let stage = stage_of(&Area::Sides(sides), Some(&there), false);
        matches!(stage.topology, LightTopology::Chain { closed: true })
    };
    let round = [Left, Top, Right, Bottom].map(along);
    assert!(closed(round.to_vec()));
    assert!(!closed(round[..3].to_vec()));
    assert!(!closed(vec![round[0], round[1], round[2], turned(Bottom)]));
}

/// The worker, its capture and the light's thread stay as they are.
#[test]
fn a_light_that_says_another_count_is_cut_anew_under_the_running_worker() {
    let _guard = worker_test_guard();
    let layout: LedCalibrationConfig =
        serde_json::from_value(crate::commands::lighting_mode::calibration_for_tests()).unwrap();
    for area in [
        Area::Sides(vec![along(Left), turned(Right)]),
        Area::Strip(layout),
    ] {
        let light = Hosted::wanted_lit();
        light.comes(Some(facts(Shape::Chain { zones: 40 }, 16, None)));
        let screen = PushSource::holding(frame([200, 0, 0]));
        let worker = worker(&light, screen, |pacing| pacing.hosted[0].area = area);
        assert_eq!(next_picture(&light).light.len(), 40);

        light.comes(Some(facts(Shape::Chain { zones: 50 }, 16, None)));
        let mut picture = next_picture(&light);
        while picture.light.len() != 50 {
            assert_eq!(picture.light.len(), 40);
            picture = next_picture(&light);
        }
        assert!(picture.light.iter().all(|zone| zone[0] > 0.0));
        worker.stop();
    }
}

/// What the running worker was built with is compared with what an apply would build it with.
#[test]
fn two_places_are_the_same_when_they_say_the_same() {
    let sides = |turned| Area::Sides(vec![PlaceSide { side: Left, turned }]);
    assert_eq!(sides(false), sides(false));
    assert_ne!(sides(false), sides(true));
}
