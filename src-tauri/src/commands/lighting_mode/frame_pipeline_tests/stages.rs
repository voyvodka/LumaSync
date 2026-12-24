//! A stage for every light, whatever the light is: strips, a bulb, walls of panels, Hue.

use super::*;

/// A light of `across` by `down` zones spread over the whole screen, each with a window of its own.
fn panels(across: u16, down: u16) -> StageConfig {
    let at = |zone: u16, of: u16| f32::from(2 * zone + 1) / f32::from(of) - 1.0;
    let points: Vec<(f32, f32)> = (0..down)
        .flat_map(|y| (0..across).map(move |x| (at(x, across), at(y, down))))
        .collect();
    StageConfig {
        topology: LightTopology::Points(points.clone()),
        reads: Reads::Points {
            affinity: vec![1.0; points.len()],
            points,
            size: 0.1,
        },
        send_interval: Duration::from_millis(33),
    }
}

/// Four strips and six lights that have their places on the screen, 880 zones together.
fn ten_lights() -> Vec<StageConfig> {
    let strips = [
        strip_300(),
        strip_164(),
        calibration(40, 10, 40, 10),
        calibration(20, 10, 20, 10),
    ];
    let walls = [(16, 8), (8, 8), (6, 5), (5, 4), (5, 2), (4, 1)];
    let walls = walls.map(|(across, down)| panels(across, down));
    strips.iter().map(stage).chain(walls).collect()
}

fn zones(light: &StageConfig) -> usize {
    match &light.reads {
        Reads::Strip { sequence, .. } => sequence.len(),
        Reads::Points { points, .. } => points.len(),
    }
}

fn pipeline(
    stages: Vec<StageConfig>,
    hue_channels: Option<Vec<HueAreaChannel>>,
) -> AmbilightFramePipeline {
    AmbilightFramePipeline::new(FramePipelineConfig {
        stages,
        scene_enabled: true,
        hue_channels,
        room_geometry: RoomGeometryLive::new(None),
        black_border_detection: true,
        color_correction: color_correction(),
        painted: false,
        effect: None,
    })
}

fn settings(delay: Duration) -> FrameSettings {
    FrameSettings {
        black_border_detection: true,
        alpha_ceiling: 0.35,
        saturation: 1.1,
        output_delay: delay,
    }
}

/// Gives `pipeline` the pictures of a film and hands it to `look` after each.
fn play(
    pipeline: &mut AmbilightFramePipeline,
    delay: Duration,
    count: u32,
    mut look: impl FnMut(&AmbilightFramePipeline),
) {
    let start = Instant::now();
    for n in 0..count {
        let now = start + FRAME_GAP * n;
        let mut frame = scene_frame(FRAME_W, FRAME_H, n);
        (frame.seq, frame.captured_at) = (u64::from(n), now);
        pipeline.sample(&frame);
        pipeline.analyze(&frame, settings(delay), now);
        pipeline.advance(now);
        look(pipeline);
    }
}

#[test]
fn each_light_runs_as_it_would_alone() {
    let shown = |lights: Vec<StageConfig>| {
        let count = lights.len();
        let mut frames = Vec::new();
        play(&mut pipeline(lights, None), Duration::ZERO, 20, |run| {
            frames.push(
                (0..count)
                    .map(|i| run.strip(i).to_vec())
                    .collect::<Vec<_>>(),
            )
        });
        frames
    };
    let together = shown(ten_lights());
    for (i, light) in ten_lights().into_iter().enumerate() {
        let alone = shown(vec![light]);
        for (n, (together, alone)) in together.iter().zip(&alone).enumerate() {
            assert!(!alone[0].is_empty());
            assert_eq!(together[i], alone[0], "light {i}, picture {n}");
        }
    }
}

/// Hue has no path of its own: a light with Hue's places, windows and pace is given Hue's colours,
/// also when the screen shows the picture later.
#[test]
fn a_light_at_hue_s_places_shows_what_hue_shows() {
    for delay in [Duration::ZERO, Duration::from_millis(100)] {
        let mut hue = Vec::new();
        play(
            &mut pipeline(Vec::new(), Some(hue_channels())),
            delay,
            30,
            |run| hue.push(run.hue_colors().map(<[HueRgb]>::to_vec).unwrap_or_default()),
        );
        let lamps = StageConfig::from(hue_sample_table(&hue_channels(), None));
        let mut own = Vec::new();
        play(&mut pipeline(vec![lamps], None), delay, 30, |run| {
            assert_eq!(run.hue_colors(), None, "there is no stream");
            let colours = run.strip(0).iter();
            own.push(colours.map(|&c| run.correct(c)).collect::<Vec<_>>());
        });
        assert!(own
            .last()
            .is_some_and(|colours| colours.len() == hue_channels().len()));
        assert_eq!(own, hue, "{delay:?}");
    }
}

/// A Hue stage that stands without a stream is no light anybody asked for.
#[test]
fn hue_is_not_among_the_lights_that_were_asked_for() {
    let mut run = pipeline(vec![panels(2, 1)], Some(hue_channels()));
    play(&mut run, Duration::ZERO, 3, |_| {});
    assert_eq!(run.strip(0).len(), 2);
    assert!(run.strip(1).is_empty());
}

#[test]
fn ten_lights_allocate_nothing_a_picture() {
    let lights = ten_lights();
    assert_eq!((lights.len(), lights.iter().map(zones).sum()), (10, 880));
    for delay in [Duration::ZERO, Duration::from_millis(300)] {
        let mut run = pipeline(ten_lights(), Some(hue_channels()));
        let start = Instant::now();
        for n in 0..60 {
            let now = start + FRAME_GAP * n;
            let mut frame = scene_frame(FRAME_W, FRAME_H, n);
            (frame.seq, frame.captured_at) = (u64::from(n), now);
            let (allocs, _) = alloc_count::measure(|| {
                run.sample(&frame);
                run.analyze(&frame, settings(delay), now);
                run.advance(now);
            });
            if n > 30 {
                assert_eq!(allocs, 0, "picture {n}, {delay:?}");
            }
        }
    }
}

/// Four strips, six lights on the screen and Hue: what a picture and a step between two pictures cost.
pub(super) fn report_ten_lights() {
    let frames = scene_frames(FRAME_W, FRAME_H, 48);
    println!("\nten lights, 880 zones, + 2 Hue channels, {FRAME_W}x{FRAME_H}");
    let mut run = pipeline(ten_lights(), Some(hue_channels()));
    let mut now = Instant::now();
    let picture = time_calls(2000, |i| {
        now += FRAME_GAP;
        let frame = frames[i % frames.len()].as_ref();
        run.sample(frame);
        run.analyze(frame, settings(Duration::ZERO), now);
        run.advance(now);
    });
    print_timing("a picture (sample, analyse, advance)", &picture);
    let step = time_calls(2000, |_| {
        now += Duration::from_millis(16);
        run.advance(now);
    });
    print_timing("a step between two", &step);
    for (what, lights) in [
        ("the four strips alone", ten_lights().drain(..4).collect()),
        ("the six on the screen alone", ten_lights().split_off(4)),
        ("a wall of 128 alone", vec![panels(16, 8)]),
    ] {
        let mut run = pipeline(lights, None);
        let timing = time_calls(2000, |i| {
            now += FRAME_GAP;
            let frame = frames[i % frames.len()].as_ref();
            run.sample(frame);
            run.analyze(frame, settings(Duration::ZERO), now);
            run.advance(now);
        });
        print_timing(&format!("  {what}"), &timing);
    }
}
