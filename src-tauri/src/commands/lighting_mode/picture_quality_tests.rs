//! What the lights make of a picture. Made-up clips run through the real pipeline and the real
//! encoder on a clock the test owns, and each measure is read off the bytes of the wire, or off the
//! light the strip was given where one byte step would hide it. It copies nothing of the pipeline, so
//! it judges a change to one that a reference written beside it cannot.
//!
//! Every limit is a ratchet, a few percent past the reading: it is lowered by the change that earns
//! it and never raised. `cargo test picture_quality -- --nocapture`
//! prints the readings.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::frame_pipeline::{
    strip_topology_for, AmbilightFramePipeline, FramePipelineConfig, FrameSettings, Reads,
    StageConfig,
};
use super::live::RoomGeometryLive;
use super::sampling::{BlackBorderCache, SampleWindow, SYNTHETIC_SAMPLE_WINDOW};
use super::test_support::side_by_side;
use crate::commands::ambilight_capture::{reduce_native_frame, CapturedFrame};
use crate::commands::hue::frame::{HueAreaChannel, HueScreenRegion};
use crate::commands::led_calibration::{
    build_led_sequence, led_to_screen_pos, LedCalibrationConfig, LedSegmentCounts, StripShape,
};
use crate::commands::led_output::correction::DEFAULT_DARK_THRESHOLD;
use crate::commands::led_output::output_stage::Rounding;
use crate::commands::led_output::{
    ColorCorrectionConfig, FirmwareProfile, LedChipType, LedOutputBridge, LedOutputError,
    LedPacketSender, SerialSink, StripWire,
};
use crate::commands::room_affinity::DEFAULT_TV_MOUNT_HEIGHT_FRACTION;
use crate::models::room_map::{ASSUMED_SCREEN_WIDTH_METERS, DEFAULT_ROOM_WIDTH_METERS};

const W: usize = 640;
const H: usize = 360;
/// Between two captured frames: 30 a second.
const FRAME_MS: u64 = 33;
/// Moderate.
const CEILING: f32 = 0.35;

fn at_most(what: &str, measured: f32, limit: f32) {
    println!("{what}: {measured:.4} (limit {limit})");
    assert!(measured <= limit, "{what}: {measured} is over {limit}");
}

fn at_least(what: &str, measured: f32, limit: f32) {
    println!("{what}: {measured:.4} (at least {limit})");
    assert!(measured >= limit, "{what}: {measured} is under {limit}");
}

// ---------------------------------------------------------------------------
// Reading light
// ---------------------------------------------------------------------------

/// The light a screen makes of a code.
fn light_of(rgb: [f32; 3]) -> [f32; 3] {
    rgb.map(|c| (c / 255.0).powf(2.2))
}

fn luminance([r, g, b]: [f32; 3]) -> f32 {
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

/// CIE lightness, 0 to 100.
fn lightness(rgb: [f32; 3]) -> f32 {
    let y = luminance(rgb);
    if y > 0.008856 {
        116.0 * y.cbrt() - 16.0
    } else {
        903.3 * y
    }
}

fn oklab([r, g, b]: [f32; 3]) -> [f32; 3] {
    let l = (0.412_221_46 * r + 0.536_332_55 * g + 0.051_445_995 * b).cbrt();
    let m = (0.211_903_5 * r + 0.680_699_5 * g + 0.107_396_96 * b).cbrt();
    let s = (0.088_302_46 * r + 0.281_718_85 * g + 0.629_978_7 * b).cbrt();
    [
        0.210_454_26 * l + 0.793_617_8 * m - 0.004_072_047 * s,
        1.977_998_5 * l - 2.428_592_2 * m + 0.450_593_7 * s,
        0.025_904_037 * l + 0.782_771_77 * m - 0.808_675_77 * s,
    ]
}

fn chroma([_, a, b]: [f32; 3]) -> f32 {
    a.hypot(b)
}

/// Degrees between the hues of two Oklab colours.
fn hue_shift(x: [f32; 3], y: [f32; 3]) -> f32 {
    let between = (x[2].atan2(x[1]) - y[2].atan2(y[1])).to_degrees();
    ((between + 180.0).rem_euclid(360.0) - 180.0).abs()
}

fn mean_colour(colours: impl Iterator<Item = [f32; 3]>) -> [f32; 3] {
    let (mut sum, mut n) = ([0.0; 3], 0.0);
    for colour in colours {
        for c in 0..3 {
            sum[c] += colour[c];
        }
        n += 1.0;
    }
    sum.map(|v| v / n)
}

fn mean(values: &[f32]) -> f32 {
    values.iter().sum::<f32>() / values.len() as f32
}

fn rms(values: impl Iterator<Item = f32>) -> f32 {
    let (sum, n) = values.fold((0.0, 0.0), |(sum, n), v| (sum + v * v, n + 1.0));
    (sum / n).sqrt()
}

/// A code's light through the 8-bit wire: `n` linear steps.
fn wire_light(rgb: [u8; 3]) -> [f32; 3] {
    rgb.map(|v| f32::from(v) / 255.0)
}

/// The light on the wall where the eight LEDs from `first` mix.
fn wall_light(wire: &[[u8; 3]], first: usize) -> [f32; 3] {
    mean_colour(wire[first..first + 8].iter().map(|&rgb| wire_light(rgb)))
}

// ---------------------------------------------------------------------------
// Pictures
// ---------------------------------------------------------------------------

struct Random(u64);

impl Random {
    fn next(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 40) as f32 / (1u64 << 24) as f32
    }

    fn normal(&mut self, sigma: f32) -> f32 {
        ((0..12).map(|_| self.next()).sum::<f32>() - 6.0) * sigma
    }
}

fn picture(paint: impl Fn(usize, usize) -> [u8; 3]) -> CapturedFrame {
    let mut pixels = Vec::with_capacity(W * H);
    for y in 0..H {
        pixels.extend((0..W).map(|x| paint(x, y)));
    }
    CapturedFrame::new(W as u32, H as u32, pixels)
}

/// The same row all the way down.
fn columns(row: &[[u8; 3]]) -> CapturedFrame {
    CapturedFrame::new(W as u32, H as u32, row.repeat(H))
}

/// One colour everywhere, on a frame small enough to run thousands of.
fn plain(rgb: [u8; 3]) -> CapturedFrame {
    CapturedFrame::new(64, 36, vec![rgb; 64 * 36])
}

/// `codes` as every region's mean: a code between two whole ones is two of them side by side.
fn plain_between(codes: [f32; 3]) -> CapturedFrame {
    let pixels = (0..36)
        .flat_map(|y| (0..64).map(move |x| (x / 2 + y / 2) % 2 == 0))
        .map(|up| codes.map(|c| if up { c.ceil() as u8 } else { c.floor() as u8 }))
        .collect();
    CapturedFrame::new(64, 36, pixels)
}

/// Compression noise: 8-pixel blocks a little off the grey they stand for.
fn noisy(random: &mut Random, grey: f32, sigma: f32) -> CapturedFrame {
    let blocks: Vec<u8> = (0..(W / 8) * (H / 8))
        .map(|_| (grey + random.normal(sigma)).round().clamp(0.0, 255.0) as u8)
        .collect();
    let pixels = blocks
        .chunks(W / 8)
        .flat_map(|row| {
            let row: Vec<[u8; 3]> = row.iter().flat_map(|&v| [[v; 3]; 8]).collect();
            row.repeat(8)
        })
        .collect();
    CapturedFrame::new(W as u32, H as u32, pixels)
}

/// Capitals of five by seven, one bit a cell, rows from the top.
const LETTERS: [[u8; 7]; 8] = [
    [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
    [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
    [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
    [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
    [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
    [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
    [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
    [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
];

/// How much of the pixel a line of letters `rows` high covers from row `top` down, 40 of them where
/// they are 13 high, soft at the edges as a player draws them.
fn letters_cover(x: usize, y: usize, top: usize, rows: usize) -> f32 {
    letters_cover_wide(x, y, top, rows, 1.0)
}

/// The same of a pixel that is `wide` of these each way, in a smaller picture.
fn letters_cover_wide(x: usize, y: usize, top: usize, rows: usize, wide: f32) -> f32 {
    let cell = rows as f32 / 7.0;
    let letters = 40 * 13 / rows;
    let left = (W as f32 - letters as f32 * 6.0 * cell) / 2.0;
    let inside = |sx: f32, sy: f32| {
        let (col, row) = ((sx - left) / cell, (sy - top as f32) / cell);
        if col < 0.0 || row < 0.0 || row >= 7.0 {
            return false;
        }
        let (letter, col) = (col as usize / 6, col as usize % 6);
        letter < letters
            && letter % 7 != 6
            && col < 5
            && LETTERS[(letter * 5) % 8][row as usize] >> (4 - col) & 1 == 1
    };
    let hits = (0..16)
        .filter(|i| {
            inside(
                (x as f32 + (i % 4) as f32 / 4.0 + 0.125) * wide,
                (y as f32 + (i / 4) as f32 / 4.0 + 0.125) * wide,
            )
        })
        .count();
    hits as f32 / 16.0
}

/// `under` with lines of white letters over it, mixed in light as a player does.
fn subtitled(under: impl Fn(usize, usize) -> [u8; 3], tops: &[usize]) -> CapturedFrame {
    written(under, tops, 13, [235; 3], 1.0)
}

/// `under` with lines of letters `rows` high in the colour `ink`, this much of the way faded in.
fn written(
    under: impl Fn(usize, usize) -> [u8; 3],
    tops: &[usize],
    rows: usize,
    ink: [u8; 3],
    faded_in: f32,
) -> CapturedFrame {
    let ink = light_of(ink.map(f32::from));
    let written_row = |y: usize| tops.iter().any(|&top| (top..top + rows).contains(&y));
    picture(|x, y| {
        if !written_row(y) {
            return under(x, y);
        }
        let cover = tops
            .iter()
            .filter(|&&top| (top..top + rows).contains(&y))
            .map(|&top| letters_cover(x, y, top, rows))
            .sum::<f32>()
            * faded_in;
        if cover == 0.0 {
            return under(x, y);
        }
        let below = light_of(under(x, y).map(f32::from));
        std::array::from_fn(|c| {
            ((below[c] + cover * (ink[c] - below[c])).powf(1.0 / 2.2) * 255.0).round() as u8
        })
    })
}

// ---------------------------------------------------------------------------
// The rig
// ---------------------------------------------------------------------------

#[derive(Default)]
struct Wire(Mutex<Vec<u8>>);

impl LedPacketSender for Wire {
    fn send(&self, _port_name: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        let mut last = self.0.lock().expect("wire lock");
        last.clear();
        last.extend_from_slice(packet);
        Ok(())
    }

    fn disconnect_session(&self, _port_name: &str) {}
}

fn layout(top: u16, right: u16, bottom: u16, left: u16) -> LedCalibrationConfig {
    LedCalibrationConfig {
        template_id: None,
        counts: LedSegmentCounts {
            top,
            right,
            bottom,
            left,
        },
        bottom_missing: 0,
        corner_ownership: "horizontal".to_string(),
        visual_preset: "subtle".to_string(),
        start_anchor: "top-start".to_string(),
        start_local_index: None,
        direction: "cw".to_string(),
        total_leds: top + right + bottom + left,
    }
}

struct Setup {
    layout: LedCalibrationConfig,
    brightness: f32,
    /// Off, a region's colour is its lights' own: nothing of its neighbours or of the room.
    scene: bool,
    /// Off, it is on the wire at once.
    smoothing: bool,
    saturation: f32,
    /// Percent of the signal below which light fades to off.
    dark: f32,
    /// The frames are painted for the lights, not captured: a test pattern.
    painted: bool,
    /// The beat its strip is served at, which it is given its light ahead by.
    send_interval: Duration,
    /// Where one Hue lamp samples.
    lamp: Option<(f32, f32)>,
}

impl Default for Setup {
    fn default() -> Self {
        Self {
            layout: layout(50, 32, 50, 32),
            brightness: 1.0,
            scene: true,
            smoothing: true,
            saturation: 1.0,
            dark: DEFAULT_DARK_THRESHOLD,
            painted: false,
            send_interval: Duration::ZERO,
            lamp: None,
        }
    }
}

/// What the room shows after one output step.
struct Shown {
    /// The bytes of each LED, brightness in them.
    wire: Vec<[u8; 3]>,
    /// The light the strip was given, before the wire's steps.
    light: Vec<[f32; 3]>,
    lamp: [f32; 3],
}

/// A lamp in the default room that reads the picture at `(x, y)`, the lower the
/// further back it stands.
fn lamp_reading((x, y): (f32, f32)) -> HueAreaChannel {
    let (screen_width, room_width) = (ASSUMED_SCREEN_WIDTH_METERS, DEFAULT_ROOM_WIDTH_METERS);
    let screen_height = DEFAULT_TV_MOUNT_HEIGHT_FRACTION as f32;
    let height = if y < 0.0 {
        screen_height * (1.0 + y)
    } else {
        screen_height + (1.0 - screen_height) * y
    };
    HueAreaChannel {
        channel_id: 0,
        light_key: None,
        bridge_position: None,
        light_ids: vec!["lamp".to_string()],
        screen_region: HueScreenRegion::Center,
        position_x: x * (screen_width / room_width) as f32,
        position_y: y,
        position_z: Some(height * 2.0 - 1.0),
        fixture: None,
    }
}

struct Rig {
    pipeline: AmbilightFramePipeline,
    sink: SerialSink,
    sent: Arc<Wire>,
    settings: FrameSettings,
    now: Instant,
}

impl Rig {
    fn new(setup: Setup) -> Self {
        let sent = Arc::new(Wire::default());
        let correction = ColorCorrectionConfig {
            dark_threshold: setup.dark,
            ..ColorCorrectionConfig::default()
        };
        // Adalight has no brightness of its own: its bytes are the light the strip makes.
        let sink = SerialSink::on_wire(
            LedOutputBridge::from_sender(sent.clone()),
            Some("clip".to_string()),
            setup.brightness,
            StripWire::of(FirmwareProfile::Adalight, LedChipType::Ws2812bGrb),
            &correction,
        )
        .rounding(if setup.painted {
            Rounding::Drawn
        } else {
            Rounding::Shared
        });
        let pipeline = AmbilightFramePipeline::new(FramePipelineConfig {
            stages: vec![StageConfig {
                reads: Reads::Strip {
                    sequence: build_led_sequence(&setup.layout),
                    shape: StripShape::of(&setup.layout),
                    window: if setup.painted {
                        SampleWindow::Box(SYNTHETIC_SAMPLE_WINDOW)
                    } else {
                        SampleWindow::Edge
                    },
                },
                topology: strip_topology_for(Some(&setup.layout)),
                send_interval: setup.send_interval,
            }],
            scene_enabled: setup.scene,
            hue_channels: setup.lamp.map(|place| vec![lamp_reading(place)]),
            room_geometry: RoomGeometryLive::new(None),
            black_border_detection: false,
            color_correction: correction,
            painted: setup.painted,
            effect: None,
        });
        Self {
            pipeline,
            sink,
            sent,
            settings: FrameSettings {
                black_border_detection: false,
                alpha_ceiling: if setup.smoothing { CEILING } else { 1.0 },
                saturation: setup.saturation,
                output_delay: Duration::ZERO,
            },
            now: Instant::now(),
        }
    }

    fn see(&mut self, frame: &CapturedFrame) {
        self.pipeline.sample(frame);
        self.pipeline.analyze(frame, self.settings, self.now);
    }

    fn step(&mut self) -> Shown {
        self.pipeline.advance(self.now);
        self.sink
            .send_light(self.pipeline.strip(0), self.pipeline.saturation())
            .expect("send");
        let packet = self.sent.0.lock().expect("wire lock");
        Shown {
            wire: packet[6..].as_chunks::<3>().0.to_vec(),
            light: self.pipeline.strip(0).iter().map(|c| c.light()).collect(),
            lamp: self
                .pipeline
                .hue_colors()
                .and_then(|lamps| lamps.first().copied())
                .unwrap_or_default(),
        }
    }

    /// One frame, shown at once.
    fn shows(&mut self, frame: &CapturedFrame) -> Shown {
        self.now += Duration::from_millis(FRAME_MS);
        self.see(frame);
        self.step()
    }

    /// `frames` at 30 a second with an output step every `every_ms`, in time order.
    fn plays(
        &mut self,
        frames: impl IntoIterator<Item = CapturedFrame>,
        every_ms: u64,
    ) -> Vec<Shown> {
        let start = self.now;
        let mut shown = Vec::new();
        let mut at = 0;
        for frame in frames {
            let end = at + FRAME_MS;
            self.now = start + Duration::from_millis(at);
            self.see(&frame);
            for ms in (at..end).filter(|ms| ms % every_ms == 0) {
                self.now = start + Duration::from_millis(ms);
                shown.push(self.step());
            }
            at = end;
        }
        self.now = start + Duration::from_millis(at);
        shown
    }
}

/// How long after the cut the eight LEDs from `first_led` have made nine tenths of the way, in ms.
fn time_to_90(shown: &[Shown], cut_ms: u64, every_ms: u64, first_led: usize) -> f32 {
    let level: Vec<f32> = shown
        .iter()
        .map(|s| {
            lightness(mean_colour(
                s.light[first_led..first_led + 8].iter().copied(),
            ))
        })
        .collect();
    let cut = cut_ms.div_ceil(every_ms) as usize;
    let (from, to) = (level[cut - 1], *level.last().expect("a clip"));
    let there = level[cut..]
        .iter()
        .position(|&l| (l - from) / (to - from) >= 0.9)
        .expect("the wall gets there");
    ((cut + there + 1) as u64 * every_ms - cut_ms) as f32
}

/// Ten frames of one colour, then sixty of another.
fn cut_time(from: [u8; 3], to: [u8; 3]) -> f32 {
    let frames = (0..70).map(|n| plain(if n < 10 { from } else { to }));
    let shown = Rig::new(Setup::default()).plays(frames, 5);
    time_to_90(&shown, 10 * FRAME_MS, 5, 24)
}

// ---------------------------------------------------------------------------
// Dark tones on the wire
// ---------------------------------------------------------------------------

#[test]
fn a_grey_fade_climbs_in_small_steps() {
    // Every code for a sixth of a second, the last until the lights are there.
    let codes = (0..=40u8).flat_map(|code| [code; 5]).chain([40; 60]);
    let frames = codes.map(|code| plain([code; 3]));
    let shown = Rig::new(Setup::default()).plays(frames, 16);
    let mut levels: Vec<u32> = shown
        .iter()
        .map(|s| s.wire[..8].iter().map(|rgb| u32::from(rgb[1])).sum())
        .collect();
    levels.sort_unstable();
    levels.dedup();
    let largest = levels
        .windows(2)
        .map(|w| {
            let [a, b] = [w[0], w[1]].map(|v| lightness([v as f32 / 8.0 / 255.0; 3]));
            b - a
        })
        .fold(0.0, f32::max);
    at_least("grey fade 0 to 40, levels", levels.len() as f32, 30.0);
    at_most("grey fade 0 to 40, largest step in L*", largest, 0.5);
}

/// (single LEDs with some of their channels dark, groups of eight, mean error in lightness, mean
/// error in chroma), over near-neutral colours of codes 8 to 42.
fn near_neutral(brightness: f32, dark: f32) -> (f32, f32, f32, f32) {
    let mut rig = Rig::new(Setup {
        layout: layout(8, 0, 0, 0),
        brightness,
        dark,
        scene: false,
        smoothing: false,
        ..Setup::default()
    });
    let part_dark = |rgb: [f32; 3]| (1..3).contains(&rgb.iter().filter(|&&v| v > 0.0).count());
    let (mut leds, mut groups, mut n) = (0usize, 0usize, 0usize);
    let (mut off_l, mut off_c) = (Vec::new(), Vec::new());
    for base in 16..=80 {
        for tint in 0..81 {
            let codes = [tint / 9, 4, tint % 9].map(|t| (base + t - 4) as f32 / 2.0);
            let shown = rig.shows(&plain_between(codes));
            let wall = wall_light(&shown.wire, 0);
            n += 1;
            groups += usize::from(part_dark(wall));
            leds += shown.wire[..8]
                .iter()
                .filter(|&&rgb| part_dark(wire_light(rgb)))
                .count();
            let truth = light_of(codes);
            if truth.iter().any(|&v| v * brightness * 255.0 > 0.3) {
                let (is, should) = (oklab(wall.map(|v| v / brightness)), oklab(truth));
                off_l.push((is[0] - should[0]).abs());
                off_c.push((is[1] - should[1]).hypot(is[2] - should[2]));
            }
        }
    }
    (
        leds as f32 / (8 * n) as f32,
        groups as f32 / n as f32,
        mean(&off_l),
        mean(&off_c),
    )
}

#[test]
fn near_neutral_dark_colours_stay_neutral() {
    let (leds, groups, _, chroma) = near_neutral(1.0, 0.0);
    at_most("near-neutral, single LEDs part dark", leds, 0.002);
    at_most("near-neutral, groups of eight part dark", groups, 0.0);
    at_most("near-neutral, chroma error", chroma, 0.003);
    let (leds, groups, ..) = near_neutral(1.0, 4.0);
    at_most(
        "near-neutral, dark areas 4 %, single LEDs part dark",
        leds,
        0.002,
    );
    at_most(
        "near-neutral, dark areas 4 %, groups part dark",
        groups,
        0.0006,
    );
}

#[test]
fn a_dimmed_dark_colour_keeps_its_lightness() {
    let (_, groups, lightness, _) = near_neutral(0.3, 0.0);
    at_most("near-neutral at 30 %, lightness error", lightness, 0.006);
    at_most("near-neutral at 30 %, groups part dark", groups, 0.0003);
}

/// (least share of its light a dark saturated colour keeps, mean hue shift).
fn dark_saturated(dark: f32) -> (f32, f32) {
    let mut rig = Rig::new(Setup {
        layout: layout(8, 0, 0, 0),
        scene: false,
        smoothing: false,
        dark,
        ..Setup::default()
    });
    let (mut kept, mut shifted) = (Vec::new(), Vec::new());
    for base in [
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 0.0],
        [0.75, 0.0, 1.0],
        [0.0, 0.3, 1.0],
        [1.0, 0.4, 0.1],
    ] {
        for code in (20..=60).step_by(2) {
            let codes = base.map(|b: f32| (b * code as f32 * 2.0).round() / 2.0);
            let shown = rig.shows(&plain_between(codes));
            let (is, should) = (wall_light(&shown.wire, 0), light_of(codes));
            kept.push(is.iter().sum::<f32>() / should.iter().sum::<f32>());
            shifted.push(hue_shift(oklab(is), oklab(should)));
        }
    }
    let least = kept.iter().copied().fold(f32::MAX, f32::min);
    (least, mean(&shifted))
}

/// With no dark areas, and with them at the 4 % they are made for.
#[test]
fn dark_saturated_colours_keep_their_light_and_hue() {
    for dark in [0.0, 4.0] {
        let (least, shifted) = dark_saturated(dark);
        at_least(
            &format!("dark saturated colours, dark areas {dark} %, least light kept"),
            least,
            0.9,
        );
        at_most(
            &format!("dark saturated colours, dark areas {dark} %, mean hue shift"),
            shifted,
            0.8,
        );
    }
}

/// A region between two codes is between them all the way to the output, through the scene stage and
/// the smoothers, on the strip and on Hue alike.
#[test]
fn nothing_is_rounded_before_the_output() {
    let mut rig = Rig::new(Setup {
        lamp: Some((0.0, 0.0)),
        ..Setup::default()
    });
    let shown = rig.shows(&plain_between([20.5, 11.5, 40.5]));
    let truth = light_of([20.5, 11.5, 40.5]);
    for light in shown.light.iter().chain([&shown.lamp]) {
        for (is, was) in light.iter().zip(truth) {
            // The room's colour in it is a mean of light, a little over the mean of codes; a rounded
            // 11.5 would be a tenth off.
            assert!((is / was - 1.0).abs() < 0.04, "{light:?} for {truth:?}");
        }
    }
}

#[test]
fn compression_noise_in_black_lights_nothing() {
    let mut random = Random(11);
    let frames: Vec<_> = (0..60).map(|_| noisy(&mut random, 3.0, 2.0)).collect();
    let play = |dark: f32| {
        Rig::new(Setup {
            dark,
            lamp: Some((0.0, 0.0)),
            ..Setup::default()
        })
        .plays(frames.iter().cloned(), 16)
    };
    let shown = play(0.0);
    let lit = shown
        .iter()
        .flat_map(|s| s.wire.iter().flatten())
        .filter(|&&v| v > 0)
        .count();
    at_most("noisy black, lit bytes", lit as f32, 0.0);
    // Hue shows what no byte of a strip can: a black scene glows, until dark areas turn it off.
    assert!(shown.iter().any(|s| s.lamp[1] > 0.0));
    let glow = play(4.0).iter().map(|s| s.lamp[1]).fold(0.0, f32::max);
    at_most("noisy black, dark areas 4 %, light of the lamp", glow, 0.0);
}

/// LEDs that are not where they end up, two seconds after a cut from a scene to one plain colour.
fn left_behind(scene: bool, brightness: f32, from: [u8; 3], to: [u8; 3]) -> f32 {
    let setup = || Setup {
        brightness,
        scene,
        ..Setup::default()
    };
    let arrived = Rig::new(setup()).shows(&plain(to)).wire;
    let frames = (0..71).map(|n| plain(if n < 10 { from } else { to }));
    let last = Rig::new(setup()).plays(frames, 16).pop().expect("a clip");
    let short = last.wire.iter().zip(&arrived).filter(|(a, b)| a != b);
    short.count() as f32
}

#[test]
fn black_ends_at_nothing_and_white_at_full() {
    for brightness in [1.0f32, 0.3, 0.1] {
        for (from, to) in [([200, 160, 90], [0; 3]), ([12, 10, 14], [255; 3])] {
            for scene in [false, true] {
                at_most(
                    &format!("LEDs short of {to:?} at {brightness}, scene stage {scene}"),
                    left_behind(scene, brightness, from, to),
                    0.0,
                );
            }
        }
    }
}

/// A slow fade that ends on a screen that stands still, which sends no more frames: what is left of the
/// scene before it goes from every light, those behind the viewer too.
#[test]
fn a_fade_to_black_ends_in_black_on_a_still_screen() {
    // Over a second, and at once.
    for frames in [30, 1] {
        let mut rig = Rig::new(Setup {
            // On the wall behind the viewer, where a lamp shows the colour of the whole picture.
            lamp: Some((0.0, -1.0)),
            ..Setup::default()
        });
        rig.plays((0..30).map(|_| plain([128; 3])), 16);
        let fade = (1..=frames).map(|n| plain([(128 - 128 * n / frames) as u8; 3]));
        rig.plays(fade, 16);
        let mut last = f32::MAX;
        for _ in 0..125 {
            rig.now += Duration::from_millis(16);
            let level = lightness(rig.step().lamp);
            assert!(level <= last + 1e-3, "{last} to {level}: not steadily");
            last = level;
        }
        let shown = rig.step();
        // Hue has 65,535 steps.
        let lamp = shown.lamp.iter().fold(0.0f32, |most, &v| most.max(v)) * 65_535.0;
        let what = format!("two seconds after a fade to black of {frames} frames");
        at_most(&format!("{what}, lamp, Hue's steps"), lamp, 0.1);
        let lit = shown.wire.iter().flatten().filter(|&&byte| byte > 0);
        at_most(&format!("{what}, lit bytes"), lit.count() as f32, 0.0);
    }
}

/// A picture painted for the lights arrives as painted: every LED the byte of its own code, however
/// far apart the LEDs are.
#[test]
fn a_painted_pattern_arrives_byte_for_byte() {
    let ten = layout(10, 10, 10, 10);
    let (leds, shape) = (build_led_sequence(&ten), StripShape::of(&ten));
    let code = |led: usize| [6 * led as u8, 255 - 5 * led as u8, 40 + led as u8];
    let mut pixels = vec![[0u8; 3]; W * H];
    for (n, led) in leds.iter().enumerate() {
        let (x, y) = led_to_screen_pos(led, &shape);
        let (x, y) = ((x * (W - 1) as f32) as usize, (y * (H - 1) as f32) as usize);
        for row in y.saturating_sub(10)..(y + 10).min(H) {
            pixels[row * W + x.saturating_sub(10)..row * W + (x + 10).min(W)].fill(code(n));
        }
    }
    let shown = Rig::new(Setup {
        layout: ten,
        scene: false,
        smoothing: false,
        painted: true,
        ..Setup::default()
    })
    .shows(&CapturedFrame::new(W as u32, H as u32, pixels));
    for (n, led) in leds.iter().enumerate() {
        // Two LEDs share each corner of the picture.
        if (1..9).contains(&led.local_index) {
            let byte = |c: u8| ((f32::from(c) / 255.0).powf(2.2) * 255.0).round() as u8;
            assert_eq!(shown.wire[n], code(n).map(byte), "{led:?}");
        }
    }
}

// ---------------------------------------------------------------------------
// Movement
// ---------------------------------------------------------------------------

#[test]
fn a_cut_reaches_the_lights() {
    for (from, to, limit) in [
        ([16; 3], [50; 3], 295.0),
        ([70; 3], [120; 3], 180.0),
        ([200; 3], [250; 3], 180.0),
        ([10, 12, 30], [45, 25, 12], 300.0),
        ([120; 3], [16; 3], 150.0),
        ([16; 3], [200; 3], 175.0),
    ] {
        at_most(
            &format!("cut {from:?} to {to:?}, ms to nine tenths"),
            cut_time(from, to),
            limit,
        );
    }
}

/// A bright patch at the left edge, `share` of the screen, over a dark one.
fn flash_time(share: f32) -> f32 {
    let wide = (W as f32 * share * 2.0) as usize;
    let dark = columns(&[[30; 3]; W]);
    let flash = picture(|x, y| {
        if x < wide && (H / 4..3 * H / 4).contains(&y) {
            [255, 180, 90]
        } else {
            [30; 3]
        }
    });
    let frames = (0..70).map(|n| if n < 10 { dark.clone() } else { flash.clone() });
    let shown = Rig::new(Setup::default()).plays(frames, 5);
    time_to_90(&shown, 10 * FRAME_MS, 5, 144)
}

#[test]
fn a_flash_on_a_corner_of_the_screen_reaches_the_lights_beside_it() {
    at_most("flash on 2 % of the screen, ms", flash_time(0.02), 255.0);
    at_most("flash on 7.5 % of the screen, ms", flash_time(0.075), 235.0);
}

/// How far the wall trails a picture that moves sideways, in ms.
fn pan_lag(pixels_per_second: f32) -> f32 {
    const EVERY: u64 = 11;
    let frames = || {
        (0..100).map(move |n| {
            let shift = n as f32 * pixels_per_second * FRAME_MS as f32 / 1000.0;
            let row: Vec<[u8; 3]> = (0..W)
                .map(|x| {
                    let v =
                        90.0 + 60.0 * (std::f32::consts::TAU * (x as f32 + shift) / W as f32).sin();
                    [1.1 * v, v, 0.8 * v].map(|c| c as u8)
                })
                .collect();
            columns(&row)
        })
    };
    let levels = |scene: bool| -> Vec<Vec<f32>> {
        let shown = Rig::new(Setup {
            scene,
            smoothing: scene,
            ..Setup::default()
        })
        .plays(frames(), EVERY);
        // Past the start, each LED round its own mean.
        let shown = &shown[45..];
        let mut leds: Vec<Vec<f32>> = (0..164)
            .map(|led| shown.iter().map(|s| lightness(s.light[led])).collect())
            .collect();
        for led in &mut leds {
            let middle = mean(led);
            led.iter_mut().for_each(|v| *v -= middle);
        }
        leds
    };
    let (picture, shown) = (levels(false), levels(true));
    let alike = |late: usize| {
        let (mut ab, mut aa, mut bb) = (0.0, 0.0, 0.0);
        for (p, s) in picture.iter().zip(&shown) {
            for (a, b) in p.iter().zip(&s[late..]) {
                ab += a * b;
                aa += a * a;
                bb += b * b;
            }
        }
        ab / (aa * bb).sqrt()
    };
    let best = (0..60)
        .max_by(|&a, &b| alike(a).total_cmp(&alike(b)))
        .expect("a delay");
    (best as u64 * EVERY) as f32
}

#[test]
fn a_pan_is_followed() {
    at_most("pan at 200 px/s, ms behind", pan_lag(200.0), 220.0);
    at_most("pan at 800 px/s, ms behind", pan_lag(800.0), 88.0);
}

/// Rms step in L* from frame to frame over these LEDs, once the clip has run for a second.
fn restlessness(
    frames: impl IntoIterator<Item = CapturedFrame>,
    leds: std::ops::Range<usize>,
) -> f32 {
    let shown = Rig::new(Setup::default()).plays(frames, FRAME_MS);
    let steps = shown[30..].windows(2).flat_map(|w| {
        let lights = w[0].light[leds.clone()]
            .iter()
            .zip(&w[1].light[leds.clone()]);
        lights.map(|(a, b)| lightness(*b) - lightness(*a))
    });
    rms(steps)
}

/// The lights are livelier where the picture moves and calm where it only trembles: an exposure that
/// flickers, as a phone's does, stays a small part of what the screen shows, and a fire is a fire.
#[test]
fn a_picture_that_trembles_is_calmed_and_a_fire_flickers() {
    let flicker = |low: u8, high: u8| {
        let frames = (0..90).map(|n| plain([if n % 2 == 0 { high } else { low }; 3]));
        restlessness(frames, 0..164)
    };
    // The screen itself steps by 3.21 and by 1.20.
    at_most(
        "flicker of 124 and 132, rms step in L*",
        flicker(124, 132),
        0.115,
    );
    at_most(
        "flicker of 126 and 129, rms step in L*",
        flicker(126, 129),
        0.04,
    );
    let fire = (0..120).map(|n| {
        let at = n as f32;
        let glow = 0.5 + 0.5 * (at * 0.9).sin() * (at * 0.37 + 1.0).sin();
        let flame = [80.0 + 170.0 * glow, 40.0 + 90.0 * glow, 20.0].map(|c| c as u8);
        picture(|x, y| {
            if (H * 5 / 9..H).contains(&y) && (W / 3..W * 2 / 3).contains(&x) {
                flame
            } else {
                [24; 3]
            }
        })
    });
    let fire = restlessness(fire, 95..120);
    at_least("fire under the middle, rms step in L*", fire, 3.0);
    at_most("fire under the middle, rms step in L*", fire, 3.6);
}

/// (rms step in L* from frame to frame, byte changes per LED and second at 60 sends a second), of a
/// still grey under compression noise.
fn unrest(grey: f32) -> (f32, f32) {
    let mut random = Random(7);
    let frames: Vec<_> = (0..120).map(|_| noisy(&mut random, grey, 3.0)).collect();
    let shown = Rig::new(Setup::default()).plays(frames, 16);
    let tail = &shown[shown.len() - 125..];
    let steps = tail
        .windows(3)
        .step_by(2)
        .flat_map(|w| w[0].light.iter().zip(&w[2].light))
        .map(|(a, b)| lightness(*b) - lightness(*a));
    let changes: usize = tail
        .windows(2)
        .map(|w| {
            let bytes = |s: &Shown| s.wire.iter().flatten().copied().collect::<Vec<_>>();
            bytes(&w[0])
                .iter()
                .zip(&bytes(&w[1]))
                .filter(|(a, b)| a != b)
                .count()
        })
        .sum();
    (rms(steps), changes as f32 / 3.0 / 164.0 / 2.0)
}

/// (rms step in L* from packet to packet, byte changes per LED and second) of a 164-LED strip that is
/// sent a packet every 45 ms, given its light this far ahead.
fn unrest_on_the_wire(
    ahead_ms: u64,
    frames: impl IntoIterator<Item = CapturedFrame>,
) -> (f32, f32) {
    const EVERY: u64 = 45;
    let setup = Setup {
        send_interval: Duration::from_millis(ahead_ms),
        ..Setup::default()
    };
    let shown = Rig::new(setup).plays(frames, EVERY);
    let tail = &shown[shown.len() / 3..];
    let pairs = || tail.windows(2);
    let steps = pairs().flat_map(|w| w[0].light.iter().zip(&w[1].light));
    let step = rms(steps.map(|(a, b)| lightness(*b) - lightness(*a)));
    let changed = pairs().flat_map(|w| w[0].wire.iter().flatten().zip(w[1].wire.iter().flatten()));
    let changes = changed.filter(|(a, b)| a != b).count();
    let seconds = (tail.len() - 1) as f32 * EVERY as f32 / 1000.0;
    (step, changes as f32 / 3.0 / 164.0 / seconds)
}

/// The packet after a frame carries a part of it at once, noise as well: an eighth on a picture at rest.
/// It has to stay as calm as a strip that gets its light late.
#[test]
fn a_strip_ahead_of_its_light_is_as_still() {
    let noise = |grey: f32| {
        let mut random = Random(7);
        (0..180)
            .map(|_| noisy(&mut random, grey, 3.0))
            .collect::<Vec<_>>()
    };
    // Given its light late, and ahead.
    let both = |clip: &[CapturedFrame]| {
        let of = side_by_side(&[0, 45], |&ahead| {
            unrest_on_the_wire(ahead, clip.iter().cloned())
        });
        (of[0], of[1])
    };
    let limits = [(60.0, 0.0425, 0.036), (25.0, 0.0425, 0.002)];
    let of_noise = side_by_side(&limits, |(grey, ..)| both(&noise(*grey)));
    for ((grey, step_limit, change_limit), of) in limits.into_iter().zip(of_noise) {
        let ((late, late_changes), (step, changes)) = of;
        println!("still noisy grey {grey}, given late: {late:.4} L*, {late_changes:.4} changes");
        at_most(
            &format!("still noisy grey {grey}, ahead, rms step in L*"),
            step,
            step_limit,
        );
        at_most(
            &format!("still noisy grey {grey}, ahead, byte changes"),
            changes,
            change_limit,
        );
    }
    let pan = (0..120).map(|n| {
        let shift = n as f32 * 60.0 * FRAME_MS as f32 / 1000.0;
        let row: Vec<[u8; 3]> = (0..W)
            .map(|x| {
                let at = std::f32::consts::TAU * (x as f32 + shift) / W as f32;
                [(90.0 + 60.0 * at.sin()) as u8; 3]
            })
            .collect();
        columns(&row)
    });
    let ((late, late_changes), (step, changes)) = both(&pan.collect::<Vec<_>>());
    println!("slow pan, given late: {late:.4} L*, {late_changes:.4} changes");
    at_most("slow pan, ahead, rms step in L*", step, late * 1.02);
    at_most(
        "slow pan, ahead, byte changes",
        changes,
        late_changes * 1.02,
    );
}

/// Two strips on one wall: WLED, served every 16 ms, and 164 LEDs on USB, whose packet takes 43 ms on
/// the cable and stands for 45. Given their light as it is when each packet leaves, the slow one trails
/// the other by more than 50 ms of a moving picture.
#[test]
fn strips_of_different_beats_agree_on_the_wall() {
    let pan = || {
        (0..100).map(|n| {
            let shift = n as f32 * 300.0 * FRAME_MS as f32 / 1000.0;
            let row: Vec<[u8; 3]> = (0..W)
                .map(|x| {
                    let at = std::f32::consts::TAU * (x as f32 + shift) / W as f32;
                    [(110.0 + 80.0 * at.sin()) as u8; 3]
                })
                .collect();
            columns(&row)
        })
    };
    // What a strip shows at every millisecond.
    let held = |every: u64, transfer: u64, lead: bool| -> Vec<Vec<f32>> {
        let setup = Setup {
            send_interval: Duration::from_millis(if lead { every } else { 0 }),
            ..Setup::default()
        };
        let shown = Rig::new(setup).plays(pan(), every);
        (900..3200u64)
            .map(|ms| {
                let at = &shown[((ms - transfer) / every) as usize];
                at.light.iter().map(|&rgb| lightness(rgb)).collect()
            })
            .collect()
    };
    let apart = |lead: bool| {
        let (fast, slow) = (held(16, 2, lead), held(45, 43, lead));
        rms(fast
            .iter()
            .flatten()
            .zip(slow.iter().flatten())
            .map(|(a, b)| a - b))
    };
    let late = apart(false);
    println!("WLED and USB, given late: {late:.3} L* apart");
    at_most("WLED and USB, ahead, L* apart", apart(true), late * 0.65);
}

#[test]
fn a_still_picture_is_still() {
    let (step, changes) = unrest(60.0);
    at_most("still noisy grey 60, rms step in L*", step, 0.0165);
    at_most("still noisy grey 60, byte changes", changes, 0.004);
    let (_, changes) = unrest(25.0);
    at_most("still noisy grey 25, byte changes", changes, 0.002);
}

/// A page of small light letters on dark, on a 1440p screen, moving up by three pixels a frame: as
/// native pictures, red first, four bytes a pixel.
fn scrolling_page() -> impl Iterator<Item = Vec<u8>> {
    const ROW: usize = NATIVE_W * 4;
    let mut random = Random(3);
    let mut page = Vec::with_capacity(ROW * NATIVE_H);
    for line in 0..NATIVE_H / 2 {
        // Letters are strokes two pixels wide; 24 rows of them, then 12 with none.
        let written = (line * 2 / 12) % 3 != 0;
        let row: Vec<u8> = (0..NATIVE_W / 2)
            .flat_map(|_| {
                let code = if random.next() < 0.18 && written {
                    240
                } else {
                    25
                };
                [code; 8]
            })
            .collect();
        page.extend_from_slice(&row);
        page.extend_from_slice(&row);
    }
    (0..40).map(move |n| {
        let mut moved = page.clone();
        moved.rotate_left(ROW * 3 * n);
        moved
    })
}

const NATIVE_W: usize = 2560;
const NATIVE_H: usize = 1440;

/// Fine detail that moves is averaged where the picture is made small. With one pixel read of each
/// cell the LEDs beside it flickered with whichever part of a letter that pixel fell on. Along the bottom
/// the letters count for nothing.
#[test]
fn a_scrolling_page_does_not_flicker() {
    let unrest = |small: &dyn Fn(&[u8]) -> CapturedFrame| {
        // What the sampler makes of it alone: smoothing would hide a part.
        let mut rig = Rig::new(Setup {
            scene: false,
            smoothing: false,
            ..Setup::default()
        });
        let shown: Vec<Shown> = scrolling_page()
            .map(|native| rig.shows(&small(&native)))
            .collect();
        [0..50, 82..132].map(|leds| {
            rms(shown
                .windows(2)
                .flat_map(|w| {
                    w[0].light[leds.clone()]
                        .iter()
                        .zip(&w[1].light[leds.clone()])
                })
                .map(|(a, b)| lightness(*b) - lightness(*a)))
        })
    };
    let averaged = unrest(&|native| reduce_native_frame(native, NATIVE_W as u32, NATIVE_H as u32));
    let one_of_each = unrest(&|native| {
        picture(|x, y| {
            let at = (y * NATIVE_W + x) * 4 * 4;
            [native[at], native[at + 1], native[at + 2]]
        })
    });
    println!("scrolling page, one pixel of each cell: {one_of_each:.4?}");
    let [top, bottom] = averaged;
    at_most("scrolling page, at the top, rms step in L*", top, 2.55);
    at_most("scrolling page, at the bottom", bottom, 6.7);
}

// ---------------------------------------------------------------------------
// Contrast
// ---------------------------------------------------------------------------

/// Share of a hard edge's contrast that is left one LED either side of it.
fn edge_kept(dark: u8, bright: u8) -> f32 {
    let half = [[[dark; 3]; W / 2], [[bright; 3]; W / 2]].concat();
    let frames = (0..12).map(|_| columns(&half));
    let shown = Rig::new(Setup::default()).plays(frames, FRAME_MS);
    let light = &shown.last().expect("a clip").light;
    let code = |c: u8| lightness(light_of([f32::from(c); 3]));
    (lightness(light[26]) - lightness(light[23])) / (code(bright) - code(dark))
}

#[test]
fn an_edge_in_the_picture_is_an_edge_on_the_wall() {
    at_least("edge 20 | 60, contrast kept", edge_kept(20, 60), 0.6);
    at_least("edge 60 | 120, contrast kept", edge_kept(60, 120), 0.65);
    let bright = edge_kept(180, 240);
    at_least("edge 180 | 240, contrast kept", bright, 0.62);
    at_most("edge 180 | 240, contrast kept", bright, 0.8);
}

#[test]
fn a_region_part_white_is_as_bright_as_its_white() {
    let mut worst: f32 = 0.0;
    for share in [0.02f32, 0.05, 0.1, 0.25, 0.5, 0.75] {
        // Dots of two by two, spread as evenly as their number allows.
        let white = |x: usize, y: usize| {
            let at = (x / 2) as f32 * 0.754_877_7 + (y / 2) as f32 * 0.569_840_3;
            at.fract() < share
        };
        let shown = Rig::new(Setup {
            scene: false,
            smoothing: false,
            ..Setup::default()
        })
        .shows(&picture(|x, y| [if white(x, y) { 255 } else { 0 }; 3]));
        // At the bottom white dots are letters until they cover more than letters do: bold ones that
        // fill the strip's depth are white on half of it.
        let bottom = &shown.light[if share < 0.75 { 82..82 } else { 82..132 }];
        let sides = shown.light[..82].iter().chain(&shown.light[132..]);
        worst = worst.max((mean_colour(sides.chain(bottom).copied())[1] - share).abs());
    }
    at_most("share of white, light off by", worst, 0.0025);
}

/// A small bright thing moving down a side lights the wall as much between two LEDs as at one.
#[test]
fn a_thing_moving_along_a_side_with_few_leds_does_not_blink() {
    let few = layout(16, 10, 16, 10);
    let mut rig = Rig::new(Setup {
        layout: few,
        scene: false,
        smoothing: false,
        ..Setup::default()
    });
    let totals: Vec<f32> = (20..340)
        .step_by(4)
        .map(|top| {
            let shown = rig.shows(&picture(|x, y| {
                [if x < 40 && (top..top + 12).contains(&y) {
                    255
                } else {
                    20
                }; 3]
            }));
            shown.light[42..].iter().map(|&rgb| luminance(rgb)).sum()
        })
        .collect();
    let middle = mean(&totals);
    at_most(
        "thing along a side of 10 LEDs, variation",
        rms(totals.iter().map(|t| t - middle)) / middle,
        0.08,
    );
}

// ---------------------------------------------------------------------------
// Saturation
// ---------------------------------------------------------------------------

#[test]
fn saturation_changes_saturation_alone() {
    let mut random = Random(3);
    let (mut off, mut shifted) = (Vec::new(), Vec::new());
    for saturation in [0.5f32, 1.5, 2.0] {
        let mut rig = Rig::new(Setup {
            scene: false,
            smoothing: false,
            saturation,
            lamp: Some((0.0, 0.0)),
            layout: layout(1, 0, 0, 0),
            ..Setup::default()
        });
        for _ in 0..400 {
            let rgb = [0; 3].map(|_: u8| (random.next() * 256.0) as u8);
            let truth = oklab(light_of(rgb.map(f32::from)));
            let is = oklab(rig.shows(&plain(rgb)).lamp);
            off.push((is[0] - truth[0]).abs());
            if chroma(truth) > 0.04 {
                shifted.push(hue_shift(is, truth));
            }
        }
    }
    at_most("saturation, lightness off by", mean(&off), 0.0002);
    at_most("saturation, mean hue shift", mean(&shifted), 0.01);
}

// ---------------------------------------------------------------------------
// Films
// ---------------------------------------------------------------------------

const BAR: usize = 46;

/// A 2.39:1 film.
fn film(x: usize, y: usize) -> [u8; 3] {
    if (BAR..H - BAR).contains(&y) {
        [90 + (x % 40) as u8, 70, 50 + (y % 30) as u8]
    } else {
        [0; 3]
    }
}

/// The rows cropped at the top and at the bottom after `frames`, half a second apart.
fn cropped<'a>(frames: impl IntoIterator<Item = &'a CapturedFrame>) -> (usize, usize) {
    let mut cache = BlackBorderCache::new(true);
    let start = Instant::now();
    for (n, frame) in frames.into_iter().enumerate() {
        let mut frame = frame.clone();
        frame.captured_at = start + Duration::from_millis(500) * n as u32;
        cache.update_if_due(&frame);
    }
    let (rows, _) = cache.insets().content_bounds(W, H);
    (rows.start, H - rows.end)
}

#[test]
fn subtitles_do_not_move_the_crop() {
    let clean = picture(film);
    let bars = cropped([&clean]);
    assert!((BAR..BAR + 8).contains(&bars.0) && bars.0 == bars.1);
    // The lines stay for four seconds of a film already running.
    let moved = |tops: &[usize]| {
        let written = subtitled(film, tops);
        let (top, bottom) = cropped([&[&clean][..], &[&written; 8]].concat());
        assert_eq!(top, bottom);
        bars.0.abs_diff(top)
    };
    let worst = |lines: &[usize]| {
        (292..=336 - lines[lines.len() - 1])
            .step_by(4)
            .map(|top| moved(&lines.iter().map(|line| top + line).collect::<Vec<_>>()))
            .max()
            .expect("a place") as f32
    };
    at_most(
        "one line anywhere low, rows the crop moves",
        worst(&[0]),
        0.0,
    );
    at_most("two lines anywhere low", worst(&[0, 20]), 0.0);

    // A film found with its subtitles on: the lines are read as such while bar shows above them.
    assert_eq!(cropped([&subtitled(film, &[318, 336])]), bars);
}

#[test]
fn a_subtitle_does_not_light_the_lamp_below_it() {
    let lamp = |frame: &CapturedFrame| {
        let mut rig = Rig::new(Setup {
            scene: false,
            smoothing: false,
            lamp: Some((0.0, -1.0)),
            layout: layout(1, 0, 0, 0),
            ..Setup::default()
        });
        lightness(rig.shows(frame).lamp)
    };
    for under in [[12; 3], [40; 3], [60, 30, 15]] {
        let clean = lamp(&picture(|_, _| under));
        for tops in [&[322][..], &[310, 332][..]] {
            at_most(
                &format!("{} line(s) over {under:?}, lift in L*", tops.len()),
                lamp(&subtitled(|_, _| under, tops)) - clean,
                0.01,
            );
        }
    }
}

/// The graphics card makes a 1080p or 4K screen 480 by 270, where the letters are a quarter thinner.
#[test]
fn a_subtitle_lights_nothing_in_the_cards_smaller_picture_either() {
    const SMALL: (usize, usize) = (480, 270);
    let wide = W as f32 / SMALL.0 as f32;
    let shown = |under: [u8; 3], tops: &[usize], ink: [u8; 3], faded_in: f32| {
        let (below, ink) = (light_of(under.map(f32::from)), light_of(ink.map(f32::from)));
        let mut pixels = Vec::with_capacity(SMALL.0 * SMALL.1);
        for (y, x) in (0..SMALL.1).flat_map(|y| (0..SMALL.0).map(move |x| (y, x))) {
            let row = y as f32 * wide;
            let cover = tops
                .iter()
                .filter(|&&top| (top as f32 - wide..top as f32 + 13.0).contains(&row))
                .map(|&top| letters_cover_wide(x, y, top, 13, wide))
                .sum::<f32>()
                * faded_in;
            let light: [f32; 3] = std::array::from_fn(|c| below[c] + cover * (ink[c] - below[c]));
            pixels.push(light.map(|v| (v.powf(1.0 / 2.2) * 255.0).round() as u8));
        }
        let mut rig = Rig::new(Setup {
            scene: false,
            smoothing: false,
            lamp: Some((0.0, -1.0)),
            ..Setup::default()
        });
        let shown = rig.shows(&CapturedFrame::new(SMALL.0 as u32, SMALL.1 as u32, pixels));
        let bottom = shown.light[82..132].iter().map(|&rgb| lightness(rgb));
        (lightness(shown.lamp), bottom.fold(0.0, f32::max))
    };
    let lift = |under, tops, ink, faded_in| {
        let (clean, written) = (
            shown(under, &[], ink, 1.0),
            shown(under, tops, ink, faded_in),
        );
        (written.0 - clean.0, written.1 - clean.1)
    };
    for under in [[12; 3], [40; 3], [60, 30, 15]] {
        for tops in [&[310, 332][..], &[342]] {
            let (lamp, led) = lift(under, tops, [235; 3], 1.0);
            let what = format!("small picture, letters at {tops:?} over {under:?}, lift in L*");
            at_most(&what, lamp.max(led), 0.01);
        }
    }
    // Grey letters that fade in are found last.
    for (tops, limits) in [(&[310, 332][..], [0.58, 0.46]), (&[342], [0.19, 1.42])] {
        let fade = (1..=10).map(|n| lift([40; 3], tops, [150; 3], n as f32 / 10.0));
        let most = fade.fold((0.0f32, 0.0f32), |most, (lamp, led)| {
            (most.0.max(lamp), most.1.max(led))
        });
        let what = format!("small picture, letters at {tops:?} fading in, lift in L*");
        at_most(&format!("{what}, lamp"), most.0, limits[0]);
        at_most(&format!("{what}, strip"), most.1, limits[1]);
    }
}

/// A line that stands in the strip's own part of the picture, at the very bottom.
#[test]
fn a_subtitle_does_not_light_the_leds_below_it() {
    let bottom = |frame: &CapturedFrame| {
        let mut rig = Rig::new(Setup {
            scene: false,
            smoothing: false,
            ..Setup::default()
        });
        let shown = rig.shows(frame);
        shown.light[82..132]
            .iter()
            .map(|&rgb| lightness(rgb))
            .fold(0.0, f32::max)
    };
    for under in [[12; 3], [40; 3], [60, 30, 15]] {
        let clean = bottom(&picture(|_, _| under));
        for top in [336, 342, 346] {
            at_most(
                &format!("line at row {top} over {under:?}, most lit LED, lift in L*"),
                bottom(&subtitled(|_, _| under, &[top])) - clean,
                0.01,
            );
        }
    }
}

/// White that is no text low in the picture keeps its light: a page, a panel, a lamp in the scene.
#[test]
fn a_white_area_low_in_the_picture_is_light() {
    let lamp = |frame: &CapturedFrame| {
        let mut rig = Rig::new(Setup {
            scene: false,
            smoothing: false,
            lamp: Some((0.0, -1.0)),
            ..Setup::default()
        });
        let shown = rig.shows(frame);
        let bottom = mean_colour(shown.light[92..122].iter().copied());
        (lightness(shown.lamp), lightness(bottom))
    };
    let panel = |rows: usize| picture(move |_, y| [if y >= H - rows { 250 } else { 30 }; 3]);
    let (page, strip) = lamp(&panel(54));
    at_least("white panel, the lowest 15 %, lamp", page, 63.0);
    at_least("white panel, the lowest 15 %, strip", strip, 96.5);
    let warm = lamp(&picture(|x, y| {
        if (320..347).contains(&y) && (267..347).contains(&x) {
            [255, 190, 90]
        } else {
            [30; 3]
        }
    }));
    at_least("warm light low in the picture, lamp", warm.0, 19.7);
    // A tenth of the lamp's part, as white as letters.
    let (thin, strip) = lamp(&panel(18));
    at_least("white panel, the lowest 5 %, lamp", thin, 41.5);
    at_least("white panel, the lowest 5 %, strip", strip, 88.0);
}

/// L* of every LED under the picture, and of a lamp there, no scene stage and no smoothing.
fn under_the_picture(frame: &CapturedFrame) -> (Vec<f32>, f32) {
    let shown = beside(Some((0.0, -1.0)), frame);
    let strip = shown.light[82..132].iter().map(|&rgb| lightness(rgb));
    (strip.collect(), lightness(shown.lamp))
}

/// What a strip and a lamp at `lamp` show of one frame, no scene stage and no smoothing.
fn beside(lamp: Option<(f32, f32)>, frame: &CapturedFrame) -> Shown {
    let mut rig = Rig::new(Setup {
        scene: false,
        smoothing: false,
        lamp,
        ..Setup::default()
    });
    rig.shows(frame)
}

fn on_its_head(frame: &CapturedFrame) -> CapturedFrame {
    let rows: Vec<&[[u8; 3]]> = frame
        .pixels_rgb
        .chunks(frame.width as usize)
        .rev()
        .collect();
    CapturedFrame::new(frame.width, frame.height, rows.concat())
}

/// The same LEDs, from the same picture stood on its head: at the top there are no letters.
fn with_no_letters(frame: &CapturedFrame) -> Vec<f32> {
    let mut rig = Rig::new(Setup {
        scene: false,
        smoothing: false,
        ..Setup::default()
    });
    let shown = rig.shows(&on_its_head(frame));
    let strip = shown.light[..50].iter().rev();
    strip.map(|&rgb| lightness(rgb)).collect()
}

fn most_apart(a: &[f32], b: &[f32]) -> f32 {
    let apart = a.iter().zip(b).map(|(a, b)| (a - b).abs());
    apart.fold(0.0, f32::max)
}

/// Snow, gravel, concrete: grain is neutral and as fine as letters, and it is the picture.
#[test]
fn grain_along_the_bottom_is_no_text() {
    let mut random = Random(5);
    for (grey, sigma, limit) in [
        (172.0, 8.0, 0.4),
        (200.0, 12.0, 0.35),
        (150.0, 12.0, 0.35),
        (120.0, 15.0, 0.58),
        // So coarse that much of it stands out as letters do.
        (90.0, 20.0, 2.2),
    ] {
        let mut worst: f32 = 0.0;
        for _ in 0..4 {
            let pixels = (0..W * H)
                .map(|_| [(grey + random.normal(sigma)).round().clamp(0.0, 255.0) as u8; 3])
                .collect();
            let frame = CapturedFrame::new(W as u32, H as u32, pixels);
            let (strip, lamp) = under_the_picture(&frame);
            let truth = with_no_letters(&frame);
            worst = worst
                .max(most_apart(&strip, &truth))
                .max((lamp - mean(&truth)).abs());
        }
        at_most(
            &format!("grey {grey} with a grain of {sigma}, light off by, L*"),
            worst,
            limit,
        );
    }
}

/// A line that fills all the depth the strip reads leaves nothing beside it to go by.
#[test]
fn large_subtitles_over_a_bright_scene_put_no_led_out() {
    for under in [[120; 3], [170; 3], [200, 150, 90], [200, 20, 20], [40; 3]] {
        let (clean, clean_lamp) = under_the_picture(&picture(|_, _| under));
        let (mut lift, mut drop): (f32, f32) = (0.0, 0.0);
        for (top, rows) in [(338, 21), (334, 26), (330, 30)] {
            let (strip, lamp) =
                under_the_picture(&written(|_, _| under, &[top], rows, [235; 3], 1.0));
            for (is, was) in strip.iter().zip(&clean).chain([(&lamp, &clean_lamp)]) {
                lift = lift.max(is - was);
                drop = drop.max(was - is);
            }
        }
        at_most(
            &format!("letters to the edge over {under:?}, lift"),
            lift,
            0.01,
        );
        at_most(
            &format!("letters to the edge over {under:?}, drop"),
            drop,
            0.01,
        );
    }
}

/// White paper with black letters, a news ticker along the bottom: the white is an area, and it stays
/// one while the letters run through it.
#[test]
fn a_white_band_with_dark_letters_is_light() {
    let mut worst: f32 = 0.0;
    for (top, band) in [(341, 28), (344, 22), (345, 18)] {
        for shift in (0..40).step_by(5) {
            let letters = |x: usize, y: usize| letters_cover((x + shift) % W, y, top, 13);
            let ticker = picture(|x, y| {
                if y < H - band {
                    return [30; 3];
                }
                let paper = 1.0 - letters(x, y);
                [(235.0 * paper.powf(1.0 / 2.2)).round() as u8; 3]
            });
            let (strip, _) = under_the_picture(&ticker);
            worst = worst.max(most_apart(&strip, &with_no_letters(&ticker)));
        }
    }
    at_most(
        "white ticker with black letters, light off by, L*",
        worst,
        9.4,
    );
}

/// Letters are no light while they fade in and out either, nor grey ones: no level at which they begin
/// to count.
#[test]
fn a_subtitle_that_fades_lights_nothing_on_the_way() {
    side_by_side(&[[12; 3], [40; 3], [60, 30, 15]], |&under| {
        let (clean, clean_lamp) = under_the_picture(&picture(|_, _| under));
        for tops in [&[322][..], &[310, 332][..], &[342][..]] {
            for ink in [[235; 3], [150; 3], [235, 225, 60]] {
                let (mut strip_lift, mut lamp_lift): (f32, f32) = (0.0, 0.0);
                for step in 0..=20 {
                    let faded_in = (step as f32 / 20.0).powf(2.2);
                    let frame = written(|_, _| under, tops, 13, ink, faded_in);
                    let (strip, lamp) = under_the_picture(&frame);
                    strip_lift = strip_lift.max(most_apart(&strip, &clean));
                    lamp_lift = lamp_lift.max(lamp - clean_lamp);
                }
                let what = format!("{} line(s) of {ink:?} fading over {under:?}", tops.len());
                at_most(&format!("{what}, lamp, lift in L*"), lamp_lift, 2.15);
                at_most(&format!("{what} at {}, strip", tops[0]), strip_lift, 3.1);
            }
        }
    });
}

/// A white lamp or a moon low in the picture, a fiftieth of what the lamp in the room looks at, that comes
/// up from nothing: it is thicker than any letter, and never gives less light for being brighter.
#[test]
fn a_small_white_light_low_in_the_picture_is_light() {
    let (mut last, mut fell) = (0.0f32, 0.0f32);
    for code in (12..=252).step_by(8) {
        let frame = picture(|x, y| {
            if (316..348).contains(&y) && (304..336).contains(&x) {
                [code; 3]
            } else {
                [12; 3]
            }
        });
        let (_, lamp) = under_the_picture(&frame);
        fell = fell.max(last - lamp);
        last = lamp;
    }
    at_most(
        "small white light coming up, L* lost on the way",
        fell,
        0.01,
    );
    at_least("small white light low in the picture, lamp", last, 15.2);
}

/// How much further one of the lights under the picture, the strip's or a lamp, moves from a frame to
/// the next than it would if nothing were taken for a letter: the same picture on its head.
fn restlessness_of_the_guard(clip: impl IntoIterator<Item = CapturedFrame>) -> f32 {
    restlessness_beside(true, clip)
}

/// Without `a_lamp` for the strip alone.
fn restlessness_beside(a_lamp: bool, clip: impl IntoIterator<Item = CapturedFrame>) -> f32 {
    let rig = |lamp_y| {
        Rig::new(Setup {
            scene: false,
            smoothing: false,
            lamp: a_lamp.then_some((0.0, lamp_y)),
            ..Setup::default()
        })
    };
    let (mut guarded, mut free) = (rig(-1.0), rig(1.0));
    let shown: Vec<Vec<(f32, f32)>> = clip
        .into_iter()
        .map(|frame| {
            let (below, above) = (guarded.shows(&frame), free.shows(&on_its_head(&frame)));
            let below = below.light[82..132].iter().rev().chain([&below.lamp]);
            let above = above.light[..50].iter().chain([&above.lamp]);
            below
                .zip(above)
                .map(|(a, b)| (lightness(*a), lightness(*b)))
                .collect()
        })
        .collect();
    let steps = shown
        .windows(2)
        .flat_map(|pair| pair[0].iter().zip(&pair[1]));
    steps
        .map(|(was, is)| (is.0 - was.0).abs() - (is.1 - was.1).abs())
        .fold(0.0, f32::max)
}

/// White from `left` to `right` and `top` to `bottom` on code 12, in pixels of a frame 640 wide,
/// soft where an edge of it runs through a pixel.
fn white_thing(size: (usize, usize), x: (f32, f32), y: (f32, f32)) -> CapturedFrame {
    let wide = W as f32 / size.0 as f32;
    let covers = |at: usize, (from, to): (f32, f32)| {
        let start = at as f32 * wide;
        ((to.min(start + wide) - from.max(start)) / wide).clamp(0.0, 1.0)
    };
    let columns: Vec<f32> = (0..size.0).map(|col| covers(col, x)).collect();
    let painted = |down: f32| -> Vec<[u8; 3]> {
        let code = |across: &f32| (12.0 + 223.0 * down * across).round() as u8;
        columns.iter().map(|across| [code(across); 3]).collect()
    };
    let mut pixels = Vec::with_capacity(size.0 * size.1);
    // Most rows are the one above again.
    let mut last = (f32::NAN, Vec::new());
    for row in 0..size.1 {
        let down = covers(row, y);
        if down != last.0 {
            last = (down, painted(down));
        }
        pixels.extend_from_slice(&last.1);
    }
    CapturedFrame::new(size.0 as u32, size.1 as u32, pixels)
}

/// What a frame of 640 is made from, and what the graphics card makes of a 1080p screen.
const SIZES: [(usize, usize); 2] = [(W, H), (480, 270)];

/// A ball, a headlight, a marker in a game: as thick as no letter is or nearly so, it is lit alike
/// wherever it is on its way.
#[test]
fn a_small_white_thing_moving_along_the_bottom_does_not_blink() {
    // From frame to frame a pixel of 640, and a pixel of the screen.
    for (size, by, limit) in [(SIZES[0], 1.0, 1.1), (SIZES[1], 0.334, 0.86)] {
        let widths: Vec<i32> = (6..=18).collect();
        let restless = side_by_side(&widths, |&wide| {
            let clip = (0..60).map(|n| {
                let left = 290.0 + n as f32 * by;
                white_thing(size, (left, left + wide as f32), (340.0, 360.0))
            });
            restlessness_of_the_guard(clip)
        });
        let worst = restless.into_iter().fold(0.0, f32::max);
        let what = format!("white thing moving in {size:?}, step beyond the picture's own in L*");
        at_most(&what, worst, limit);
    }
}

/// A white disc round `middle`, soft where its rim runs through a pixel, as `white_thing` draws.
fn white_disc(size: (usize, usize), middle: (f32, f32), across: f32) -> CapturedFrame {
    const PARTS: usize = 8;
    let wide = W as f32 / size.0 as f32;
    let inside = |x: f32, y: f32| (x - middle.0).hypot(y - middle.1) < across / 2.0;
    let mut pixels = vec![[12; 3]; size.0 * size.1];
    let near = |at: f32| {
        let from = ((at - across / 2.0) / wide).floor() as usize;
        from..from + (across / wide).ceil() as usize + 1
    };
    let part = |at: usize, n: usize| (at as f32 + (n as f32 + 0.5) / PARTS as f32) * wide;
    for (row, col) in near(middle.1).flat_map(|row| near(middle.0).map(move |col| (row, col))) {
        let parts = (0..PARTS * PARTS)
            .filter(|n| inside(part(col, n % PARTS), part(row, n / PARTS)))
            .count();
        let cover = parts as f32 / (PARTS * PARTS) as f32;
        if row < size.1 {
            pixels[row * size.0 + col] = [(12.0 + 223.0 * cover).round() as u8; 3];
        }
    }
    CapturedFrame::new(size.0 as u32, size.1 as u32, pixels)
}

/// The same for one that stands free of the edge, no taller than it is wide: a ball, a die, a moon. By
/// squares of white alone it was as wide as the way it fell on the cells of the guard, both ways at once.
#[test]
fn a_small_white_thing_free_of_the_edge_does_not_blink() {
    // A lamp reads every fourth pixel, on its head other ones of a thing this small.
    for (size, by, limit) in [(SIZES[0], 1.0, 1.3), (SIZES[1], 0.334, 0.12)] {
        let widths: Vec<f32> = (8..=26).map(|wide| wide as f32).collect();
        let restless = side_by_side(&widths, |&wide| {
            let (mut squares, mut discs): (f32, f32) = (0.0, 0.0);
            // Sideways over an even and an odd row, and on the way up.
            for (below, up) in [(2.0, 0.0), (3.0, 0.0), (1.0, by)] {
                let places = (0..9).map(|n| {
                    let n = n as f32;
                    (300.0 + n * by, 360.0 - below - wide - n * up)
                });
                let square = places
                    .clone()
                    .map(|(left, top)| white_thing(size, (left, left + wide), (top, top + wide)));
                squares = squares.max(restlessness_beside(false, square));
                let half = wide / 2.0;
                let disc = places.map(|(x, y)| white_disc(size, (x + half, y + half), wide));
                discs = discs.max(restlessness_beside(false, disc));
            }
            (squares, discs)
        });
        let squares = restless.iter().map(|worst| worst.0).fold(0.0, f32::max);
        let discs = restless.iter().map(|worst| worst.1).fold(0.0, f32::max);
        for (what, worst) in [("square", squares), ("disc", discs)] {
            let what =
                format!("small white {what} in {size:?}, step beyond the picture's own in L*");
            at_most(&what, worst, limit);
        }
    }
}

/// It comes nearer, or up from behind the edge, or in from the side, or down to where letters are looked
/// for: a yes or no on the way switched a light on by up to 68 L*. A broad one that comes up is there
/// within two rows, as at the top.
#[test]
fn a_white_thing_that_grows_low_in_the_picture_lights_up_evenly() {
    for (size, limits) in [
        (SIZES[0], [14.5, 34.0, 5.6, 0.01]),
        (SIZES[1], [15.5, 5.9, 0.42, 6.0]),
    ] {
        let grows = (12..=60).map(|n| {
            let half = n as f32 / 4.0;
            white_thing(size, (320.0 - half, 320.0 + half), (340.0, 360.0))
        });
        let rises = (0..=60).map(|n| {
            let top = 360.0 - n as f32 / 2.0;
            white_thing(size, (300.0, 340.0), (top, 360.0))
        });
        let enters = (20..130).map(|n| {
            let left = n as f32;
            white_thing(size, (left, left + 8.0), (340.0, 360.0))
        });
        let sinks = (0..160).map(|n| {
            let top = 250.0 + n as f32 / 2.0;
            white_thing(size, (300.0, 340.0), (top, top + 8.0))
        });
        let clips = [
            ("grows", grows.collect::<Vec<_>>()),
            ("rises", rises.collect()),
            ("enters", enters.collect()),
            ("sinks", sinks.collect()),
        ];
        let restless = side_by_side(&clips, |(_, clip)| {
            restlessness_of_the_guard(clip.iter().cloned())
        });
        for (((what, _), restless), limit) in clips.iter().zip(restless).zip(limits) {
            let what =
                format!("white thing that {what} in {size:?}, step beyond the picture's own in L*");
            at_most(&what, restless, limit);
        }
    }
}

/// Dark letters on a white page, `cell` screen pixels a stroke, on a 1440p screen, moving up by five
/// pixels a frame, made small as the capture does it.
fn scrolling_paper(cell: usize) -> impl Iterator<Item = CapturedFrame> {
    const FRAMES: usize = 48;
    const BY: usize = 5;
    let line = cell * 12;
    let row = |at: usize, text: usize| {
        (0..NATIVE_W).flat_map(move |x| {
            let (letter, col) = (x / (cell * 6), x / cell % 6);
            let dark = at < 7
                && col < 5
                && (letter + text) % 7 != 6
                && LETTERS[(letter * 5 + text * 3) % 8][at] >> (4 - col) & 1 == 1;
            [if dark { 20 } else { 250 }; 4]
        })
    };
    // The whole page once, a row of cells at a time: every frame is a part of it.
    let rows = NATIVE_H + FRAMES * BY;
    let mut page = Vec::with_capacity(NATIVE_W * 4 * (rows + cell));
    for cells in 0..rows.div_ceil(cell) {
        let painted: Vec<u8> = row(cells % 12, cells * cell / line).collect();
        (0..cell).for_each(|_| page.extend_from_slice(&painted));
    }
    (0..FRAMES).map(move |n| {
        let shown = &page[NATIVE_W * 4 * n * BY..][..NATIVE_W * 4 * NATIVE_H];
        reduce_native_frame(shown, NATIVE_W as u32, NATIVE_H as u32)
    })
}

/// The white between dark letters is paper, and stays paper when their line is cut by the edge. With no
/// lamp to look at, less of the picture is read.
#[test]
fn a_white_page_scrolling_past_the_bottom_does_not_flicker() {
    side_by_side(&[(3, 1.2), (6, 2.35), (12, 2.8)], |&(cell, limit)| {
        let clip: Vec<CapturedFrame> = scrolling_paper(cell).collect();
        let above: Vec<Vec<f32>> = clip.iter().map(with_no_letters).collect();
        for lamp in [None, Some((0.0, -1.0))] {
            let mut below = Vec::new();
            for frame in &clip {
                let strip = beside(lamp, frame).light;
                below.push(
                    strip[82..132]
                        .iter()
                        .map(|&rgb| lightness(rgb))
                        .collect::<Vec<_>>(),
                );
            }
            let steps = |shown: &[Vec<f32>]| {
                let steps = shown.windows(2).flat_map(|w| w[0].iter().zip(&w[1]));
                let steps: Vec<f32> = steps.map(|(a, b)| (b - a).abs()).collect();
                (
                    rms(steps.iter().copied()),
                    steps.iter().copied().fold(0.0, f32::max),
                )
            };
            let ((is, worst), free) = (steps(&below), steps(&above));
            println!("  worst step {worst:.2}, where no letters are looked for {free:.2?}");
            let what = format!(
                "white page, strokes of {cell}, lamp {}, rms step in L*",
                lamp.is_some()
            );
            at_most(&what, is, limit);
        }
    });
}

// ---------------------------------------------------------------------------
// A side as a whole
// ---------------------------------------------------------------------------

/// What a lamp left and one right of the screen ask of the smoothers for each frame.
fn asked_of_two_lamps(clip: impl IntoIterator<Item = CapturedFrame>) -> Vec<[[f32; 3]; 2]> {
    let mut rig = Rig::new(Setup {
        smoothing: false,
        ..Setup::default()
    });
    let lamp = |(id, x): (u8, f32)| HueAreaChannel {
        channel_id: id,
        light_ids: vec![format!("lamp-{id}")],
        position_y: 1.0,
        ..lamp_reading((x, 0.0))
    };
    let lamps = [(0, -1.65), (1, 1.65)].map(lamp);
    rig.pipeline.set_hue_channels(Some(lamps.to_vec()));
    let show = |frame| {
        rig.shows(&frame);
        let lamps = rig.pipeline.hue_colors().expect("two lamps");
        [lamps[0], lamps[1]]
    };
    clip.into_iter().map(show).collect()
}

/// How different two lights look, black beside white being a hundred.
fn apart(a: [f32; 3], b: [f32; 3]) -> f32 {
    let (a, b) = (oklab(a), oklab(b));
    100.0 * ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

/// A small bright ball that crosses the screen warms the lamps it passes, and neither jumps to its colour.
#[test]
fn a_small_bright_thing_warms_a_lamp_and_does_not_take_it() {
    let clip = (0..90).map(|n| {
        let at = -30.0 + 700.0 * n as f32 / 90.0;
        picture(|x, y| {
            let far = (x as f32 - at).hypot(y as f32 - 180.0);
            if far < 19.0 {
                [255, 214, 90]
            } else {
                [20, 27, 58]
            }
        })
    });
    let shown = asked_of_two_lamps(clip);
    let step = shown
        .windows(2)
        .flat_map(|w| [0, 1].map(|lamp| apart(w[0][lamp], w[1][lamp])));
    at_most(
        "ball past a lamp, largest step",
        step.skip(4).fold(0.0, f32::max),
        1.2,
    );
    let rest = shown[0][1];
    let most = shown
        .iter()
        .map(|lamps| apart(lamps[1], rest))
        .fold(0.0, f32::max);
    at_most("ball past a lamp, from the scene's own colour", most, 7.4);
    at_least("ball past a lamp, seen all the same", most, 3.0);
}

/// What the two sides show stays two colours, though both lamps look far into the picture.
#[test]
fn two_sides_of_the_picture_stay_two_colours() {
    let half = picture(|x, _| {
        if x < W / 2 {
            [190, 70, 40]
        } else {
            [30, 110, 140]
        }
    });
    let shown = asked_of_two_lamps((0..12).map(|_| half.clone()));
    let [left, right] = *shown.last().expect("a clip");
    let whole = apart(
        light_of([190.0, 70.0, 40.0]),
        light_of([30.0, 110.0, 140.0]),
    );
    at_least(
        "two halves, lamps apart, share",
        apart(left, right) / whole,
        0.77,
    );
}

/// Letters are looked for further up for a light that sees much of the picture: a thin white thing that
/// sinks all the way goes out little by little.
#[test]
fn a_thin_white_thing_that_sinks_through_the_picture_goes_out_slowly() {
    let sinks =
        (0..340).map(|top| white_thing((W, H), (300.0, 340.0), (top as f32, top as f32 + 8.0)));
    at_most(
        "thin white thing that sinks all the way, step beyond the picture's own in L*",
        restlessness_of_the_guard(sinks),
        0.52,
    );
}

/// Two lines that both stand above the lowest quarter, over a scene with a little grain, are letters too: how
/// much of one covers a pixel goes by the brightest of them, wherever that is.
#[test]
fn lines_above_the_lowest_quarter_light_no_lamp() {
    let mut random = Random(5);
    let grain: Vec<u8> = (0..W * H)
        .map(|_| (60.0 + random.normal(6.0)).round().clamp(0.0, 255.0) as u8)
        .collect();
    let under = |x: usize, y: usize| [grain[y * W + x]; 3];
    let written = subtitled(under, &[232, 252]);
    for place in [(0.0, -0.1), (0.0, -1.0)] {
        let lamp = |frame: &CapturedFrame| lightness(beside(Some(place), frame).lamp);
        at_most(
            &format!("lines at rows 232 and 252, lamp at {place:?}, lift in L*"),
            lamp(&written) - lamp(&picture(under)),
            0.15,
        );
    }
}

/// A strip has its picture's edge, and a third of what stands further in: a scene with a black rim leaves it
/// lit, and its four sides stay four colours.
#[test]
fn a_strip_sees_past_a_dark_rim_and_keeps_its_four_sides() {
    let rimmed = picture(|x, y| {
        let far = x.min(W - 1 - x).min(y).min(H - 1 - y);
        [if far > 24 { 200 } else { 0 }; 3]
    });
    let strip = beside(None, &rimmed).light;
    let least = strip
        .iter()
        .map(|&led| lightness(led))
        .fold(f32::MAX, f32::min);
    at_least("scene in a dark rim, darkest LED, L*", least, 21.5);

    let sides = [[200, 60, 50], [60, 160, 70], [60, 80, 200], [190, 170, 60]];
    let four = picture(|x, y| {
        let far = [y, W - 1 - x, H - 1 - y, x];
        let nearest = (0..4).min_by_key(|&side| far[side]).expect("four");
        sides[nearest]
    });
    let strip = beside(None, &four).light;
    let middles = [25, 66, 107, 148];
    let off = middles
        .iter()
        .zip(sides)
        .map(|(&led, side)| apart(strip[led], light_of(side.map(f32::from))));
    at_most(
        "middle of each side, off its own colour",
        off.fold(0.0, f32::max),
        1.0,
    );
}
