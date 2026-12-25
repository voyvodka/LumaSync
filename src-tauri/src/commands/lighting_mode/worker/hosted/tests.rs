use std::sync::Mutex;

use lights::driver::Pace;
use lights::shape::Cell;

use super::*;
use crate::commands::ambilight_capture::CapturedFrame;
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
