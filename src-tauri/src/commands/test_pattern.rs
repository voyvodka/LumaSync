//! Synthetic test-pattern frame source for the LED tests.
//!
//! A test runs with **screen capture off**. Instead of grabbing real
//! screen pixels, [`SyntheticFrameSource`] renders a procedural SCREEN-SPACE
//! [`CapturedFrame`] (640 px long axis, display aspect) for each
//! `capture_frame()` call and hands it to
//! the *existing* ambilight worker. The worker then samples that synthetic
//! frame through the normal `sample_frame_within_insets` edge-mapping path, so a
//! test pattern lights real LEDs (and Hue channels) exactly like live capture
//! would — no capture-pipeline fork.
//!
//! Patterns advance on an ACCUMULATED phase (`phase += dt × rate`) rather than
//! elapsed wall-clock, so changing speed never teleports them. Pattern and speed
//! are re-read from a shared cell each frame, so a colour drag retunes the
//! running source instead of rebuilding the worker per commit. Brightness is
//! intentionally NOT baked into the rendered frame — it flows through the
//! worker's existing brightness path (LumaSync v1 header byte) so a synthetic run dims identically to live ambilight.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::{Deserialize, Serialize};

use super::ambilight_capture::{AmbilightCaptureError, AmbilightFrameSource, CapturedFrame};
use super::led_calibration::{
    build_led_sequence, led_to_screen_pos, LedCalibrationConfig, LedSegment, LedSegmentCounts,
    LedSequenceItem, StripShape,
};
use super::led_laps::Zigzag;
use crate::models::strip_tape::StripTape;

/// Long axis of the rendered synthetic frame. Mirrors the macOS/Windows
/// live-capture downscale target so the edge sampler sees a comparable grid;
/// the short axis follows the display's aspect (see `frame_size_for_aspect`).
const SYNTH_LONG_AXIS: u32 = 640;

/// Fallback LED count when no calibration is available — only affects the
/// comet's tail length, never the ability to render.
const FALLBACK_TOTAL_LEDS: u16 = 60;

/// Aspect used when the display could not be resolved. 16:9 is the overwhelming
/// desktop default and only shifts the perimeter weighting slightly if wrong.
pub const DEFAULT_DISPLAY_ASPECT: f32 = 16.0 / 9.0;

/// Comet tail: a floor in LEDs, and a perimeter fraction that takes over on
/// long strips. Its predecessor divided a 4 cm length by `total_leds / 60`
/// metres, which is algebraically `2.4 / total_leds` — the same 2.4 LEDs at
/// every strip length, which is a head and two dim neighbours.
const COMET_TAIL_LEDS: f32 = 5.0;
const COMET_TAIL_FRACTION: f32 = 0.03;

/// Never more than this much of the ring, or the chase stops reading as one.
const COMET_TAIL_MAX_FRACTION: f32 = 0.15;

/// Slowest realistic consumer of a synthetic frame — the Hue bridge's 20 Hz
/// floor and roughly the serial budget for a mid-length strip. The worker
/// renders faster than this, but coverage is decided by whoever CONSUMES the
/// frames: a tail shorter than one consumer interval skips LEDs outright.
const MIN_CONSUMER_INTERVAL_S: f32 = 0.04;

/// How far in from the border the perimeter patterns paint, as a fraction of
/// the frame. Must stay wider than the sampler's window so an edge LED never
/// averages the unlit interior.
const EDGE_THICKNESS: f32 = 0.10;

/// Resolve the synthetic frame size for a display aspect (width / height),
/// keeping the long axis at `SYNTH_LONG_AXIS`.
fn frame_size_for_aspect(aspect: f32) -> (u32, u32) {
    let aspect = if aspect.is_finite() && aspect > 0.05 && aspect < 20.0 {
        aspect
    } else {
        DEFAULT_DISPLAY_ASPECT
    };
    if aspect >= 1.0 {
        let h = (SYNTH_LONG_AXIS as f32 / aspect).round().max(64.0) as u32;
        (SYNTH_LONG_AXIS, h)
    } else {
        let w = (SYNTH_LONG_AXIS as f32 * aspect).round().max(64.0) as u32;
        (w, SYNTH_LONG_AXIS)
    }
}

// ---------------------------------------------------------------------------
// Wire types — mirror `src/shared/contracts/ledTest.ts`
// ---------------------------------------------------------------------------

/// Animation cadence for time-varying patterns. Mirrors the TS
/// `TestPatternSpeed` union (`"slow" | "med" | "fast"`).
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum TestPatternSpeed {
    Slow,
    #[default]
    Med,
    Fast,
}

impl TestPatternSpeed {
    /// Full perimeter / hue loops per second for the animated patterns.
    fn loops_per_sec(self) -> f32 {
        match self {
            TestPatternSpeed::Slow => 0.12,
            TestPatternSpeed::Med => 0.30,
            TestPatternSpeed::Fast => 0.60,
        }
    }
}

/// Discriminated union of synthetic test patterns (discriminator `kind`).
///
/// Mirrors the TS `LedTestPattern` union exactly: `solid` carries an
/// explicit RGB triple; `channelProbe` lights one wire slot (0..=2) across
/// the whole strip; `guide` is LED Setup's picture of the layout.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TestPatternKind {
    Solid {
        r: u8,
        g: u8,
        b: u8,
    },
    /// Full-frame pure red / green / blue by `slot`. `start_led_test_pattern`
    /// pins the identity colour order for it and rejects a slot above 2.
    ChannelProbe {
        slot: u8,
    },
    /// The LEDs `from` to before `to` on the wire in white, and no other: "Set up on the screen" asks where they are.
    Stretch {
        from: u16,
        to: u16,
    },
    /// LED Setup's guide: LED #1 green, each edge's end LEDs blue, the two
    /// beside the stand gap red, and a white light running in strip order —
    /// the start, the direction, the corners and the gap at a glance.
    Guide,
}

/// Resolved synthetic-pattern request carried from `start_led_test_pattern`
/// into the frame-source factory and stored on the lighting runtime, where a
/// refresh and a retune read whether a test is running.
#[derive(Clone, Debug, PartialEq)]
pub struct TestPatternConfig {
    pub kind: TestPatternKind,
    /// Master brightness scalar (0..1). Applied downstream by the worker,
    /// not baked into the rendered frame.
    pub brightness: f32,
    pub speed: TestPatternSpeed,
    /// Target display aspect (width / height). The synthetic frame adopts it so
    /// perimeter arc length is proportional to REAL edge length — without it a
    /// comet crosses the short edges far faster than the long ones.
    pub display_aspect: f32,
}

/// The two things a running test can change without rebuilding the worker. The
/// frame size and the LED layout are baked in at construction, so a change to
/// either still costs a restart.
#[derive(Clone, Debug, PartialEq)]
pub struct TestPatternLive {
    pub kind: TestPatternKind,
    pub speed: TestPatternSpeed,
}

/// Shared with the running source and re-read per frame — same role as
/// `pattern_phase`, which already survives a rebuild the same way.
pub type TestPatternLiveSlot = Arc<Mutex<TestPatternLive>>;

impl TestPatternLive {
    pub fn from_config(config: &TestPatternConfig) -> Self {
        Self {
            kind: config.kind.clone(),
            speed: config.speed,
        }
    }
}

// ---------------------------------------------------------------------------
// Synthetic frame source
// ---------------------------------------------------------------------------

/// Build a boxed [`AmbilightFrameSource`] that renders synthetic test frames.
///
/// `calibration` only sizes the comet's tail; all patterns render regardless of
/// whether a calibration is present.
pub fn create_synthetic_frame_source(
    config: TestPatternConfig,
    calibration: Option<LedCalibrationConfig>,
    tape: StripTape,
    phase_slot: Option<Arc<AtomicU32>>,
    live_slot: Option<TestPatternLiveSlot>,
) -> Box<dyn AmbilightFrameSource> {
    Box::new(SyntheticFrameSource::new(
        config,
        calibration,
        tape,
        phase_slot,
        live_slot,
    ))
}

/// Procedural frame source.
///
/// Phase is ACCUMULATED (`phase += dt × rate`), never derived from elapsed
/// wall-clock: a speed change must alter how fast the animation moves without
/// teleporting it. `phase_slot` carries that phase across the worker rebuild
/// that every parameter change forces, so a colour tweak does not restart the
/// animation from zero either.
pub struct SyntheticFrameSource {
    kind: TestPatternKind,
    speed: TestPatternSpeed,
    total_leds: u16,
    /// Strip layout, so the comet can paint one exact block per LED.
    sequence: Vec<LedSequenceItem>,
    shape: StripShape,
    /// The strip lies to and fro across the screen instead.
    zigzag: Option<Zigzag>,
    width: u32,
    height: u32,
    phase: f32,
    /// Seconds since the previous frame, floored into the comet's tail so a
    /// stalled worker widens the trail rather than tearing it.
    last_dt: f32,
    last_tick: Instant,
    phase_slot: Option<Arc<AtomicU32>>,
    /// Pattern and speed re-read every frame, so a colour drag retunes the
    /// running worker instead of tearing it down per commit.
    live_slot: Option<TestPatternLiveSlot>,
}

impl SyntheticFrameSource {
    fn new(
        config: TestPatternConfig,
        calibration: Option<LedCalibrationConfig>,
        tape: StripTape,
        phase_slot: Option<Arc<AtomicU32>>,
        live_slot: Option<TestPatternLiveSlot>,
    ) -> Self {
        let total_leds = calibration
            .as_ref()
            .map(|c| c.total_leds)
            .filter(|n| *n > 0)
            .unwrap_or(FALLBACK_TOTAL_LEDS);
        let (sequence, shape) = match calibration.as_ref() {
            Some(cal) => (build_led_sequence(cal), StripShape::of(cal)),
            None => (
                Vec::new(),
                StripShape {
                    counts: LedSegmentCounts {
                        top: 0,
                        right: 0,
                        bottom: 0,
                        left: 0,
                    },
                    bottom_missing: 0,
                },
            ),
        };
        let (width, height) = frame_size_for_aspect(config.display_aspect);
        let phase = phase_slot
            .as_ref()
            .map(|slot| f32::from_bits(slot.load(Ordering::Relaxed)))
            .filter(|p| p.is_finite())
            .unwrap_or(0.0)
            .rem_euclid(1.0);
        Self {
            kind: config.kind,
            speed: config.speed,
            total_leds,
            zigzag: calibration.as_ref().and_then(|cal| Zigzag::of(cal, tape)),
            sequence,
            shape,
            width,
            height,
            phase,
            last_dt: 0.0,
            last_tick: Instant::now(),
            phase_slot,
            live_slot,
        }
    }

    /// Pull the retunable half of the config off the shared cell. A poisoned
    /// lock is recovered rather than skipped: dropping the read would freeze the
    /// pattern on whatever it was showing when the panic happened.
    fn refresh_live(&mut self) {
        let Some(slot) = self.live_slot.as_ref() else {
            return;
        };
        let live = slot.lock().unwrap_or_else(|err| err.into_inner());
        self.kind = live.kind.clone();
        self.speed = live.speed;
    }

    /// Tail length as a fraction of the perimeter.
    ///
    /// The motion-blur floor is a hard requirement, not a preference: a tail
    /// shorter than one frame's travel leaves unlit gaps no matter how the
    /// colour is computed.
    fn tail_fraction(&self) -> f32 {
        let total = (self.total_leds as f32).max(1.0);
        let visual = (COMET_TAIL_LEDS / total).clamp(COMET_TAIL_FRACTION, COMET_TAIL_MAX_FRACTION);
        let interval = self.last_dt.max(MIN_CONSUMER_INTERVAL_S);
        let coverage = self.speed.loops_per_sec() * interval * 1.15;
        visual.max(coverage)
    }

    fn render(&self) -> CapturedFrame {
        let w = self.width as usize;
        let h = self.height as usize;
        let mut pixels_rgb: Vec<[u8; 3]> = Vec::with_capacity(w * h);

        match self.kind {
            TestPatternKind::Solid { r, g, b } => {
                pixels_rgb.resize(w * h, [r, g, b]);
            }
            TestPatternKind::Guide => {
                if let Some(zigzag) = &self.zigzag {
                    pixels_rgb.resize(w * h, [0; 3]);
                    let tail = self.tail_fraction();
                    guide_across(&mut pixels_rgb, w, h, zigzag, self.phase, tail);
                    return CapturedFrame::new(self.width, self.height, pixels_rgb);
                }
                render_guide(
                    &mut pixels_rgb,
                    w,
                    h,
                    &self.sequence,
                    &self.shape,
                    self.phase,
                    self.tail_fraction(),
                );
            }
            TestPatternKind::Stretch { from, to } => {
                pixels_rgb.resize(w * h, [0; 3]);
                let lit = self.sequence.iter().take(usize::from(to));
                for item in lit.skip(usize::from(from)) {
                    paint_led(&mut pixels_rgb, w, h, item, &self.shape, GUIDE_LIGHT);
                }
            }
            TestPatternKind::ChannelProbe { slot } => {
                pixels_rgb.resize(w * h, channel_probe_color(slot));
            }
        }

        CapturedFrame::new(self.width, self.height, pixels_rgb)
    }
}

impl AmbilightFrameSource for SyntheticFrameSource {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        self.refresh_live();
        let now = Instant::now();
        // Clamped so a stalled worker (or a debugger pause) cannot teleport the
        // comet a full lap on the next tick.
        let dt = now.duration_since(self.last_tick).as_secs_f32().min(0.5);
        self.last_tick = now;
        self.last_dt = dt;
        self.phase = (self.phase + dt * self.speed.loops_per_sec()).rem_euclid(1.0);
        if let Some(slot) = self.phase_slot.as_ref() {
            slot.store(self.phase.to_bits(), Ordering::Relaxed);
        }
        Ok(Arc::new(self.render()))
    }
}

// ---------------------------------------------------------------------------
// Perimeter arc — weighted by TRUE edge length
// ---------------------------------------------------------------------------

/// Arc position of an LED, derived from its segment rather than its pixel so a
/// corner LED cannot be attributed to the neighbouring edge by a distance tie.
fn led_arc(item: &LedSequenceItem, shape: &StripShape, w: f32, h: f32) -> f32 {
    let frac = shape.fraction_of(item);
    let total = 2.0 * (w + h);
    match item.segment {
        LedSegment::Top => frac * w / total,
        LedSegment::Right => (w + frac * h) / total,
        LedSegment::Bottom => (w + h + frac * w) / total,
        LedSegment::Left => (2.0 * w + h + frac * h) / total,
    }
}

/// A comet travelling the border in strip order: a full-intensity head at
/// `phase` with a trail fading to black over `tail` of the perimeter.
///
/// Painted PER LED rather than per pixel. A pixel-space comet is area-averaged
/// by `sample_frame_within_insets`, and since the sampling box spans a comparable
/// distance to the comet itself, the head arrived at a fraction of its intended
/// value — the trail's own falloff diluted it, then gamma squared the loss. Here
/// each LED's cell is filled with exactly the intensity that LED should show, so
/// whatever the sampler averages inside that cell is that value.
#[allow(clippy::too_many_arguments)]
fn render_comet(
    pixels: &mut Vec<[u8; 3]>,
    w: usize,
    h: usize,
    sequence: &[LedSequenceItem],
    shape: &StripShape,
    phase: f32,
    tail: f32,
    rgb: [u8; 3],
) {
    pixels.clear();
    pixels.resize(w * h, [0, 0, 0]);
    if sequence.is_empty() || w < 2 || h < 2 {
        return;
    }
    let tail = tail.clamp(0.001, 0.5);

    for item in sequence {
        let behind = (phase - led_arc(item, shape, w as f32, h as f32)).rem_euclid(1.0);
        if behind >= tail {
            continue;
        }
        // Linear falloff: the sink's gamma already steepens it into a comet
        // profile, and squaring here on top left only the head visible.
        let intensity = 1.0 - behind / tail;
        let color = [
            (rgb[0] as f32 * intensity).round() as u8,
            (rgb[1] as f32 * intensity).round() as u8,
            (rgb[2] as f32 * intensity).round() as u8,
        ];

        paint_led(pixels, w, h, item, shape, color);
    }
}

/// Fills one LED's cell — half a pitch either side of where it samples, as
/// deep as the edge band — with `color`, so whatever the sampler averages
/// there is exactly that.
fn paint_led(
    pixels: &mut [[u8; 3]],
    w: usize,
    h: usize,
    item: &LedSequenceItem,
    shape: &StripShape,
    color: [u8; 3],
) {
    let (wf, hf) = ((w - 1) as f32, (h - 1) as f32);
    let depth = ((EDGE_THICKNESS * h.min(w) as f32) as usize).max(2);
    let (nx, ny) = led_to_screen_pos(item, shape);
    let cx = (nx * wf).round() as usize;
    let cy = (ny * hf).round() as usize;
    let count = shape.pitches(item.segment).max(2) as f32;
    let horizontal = matches!(item.segment, LedSegment::Top | LedSegment::Bottom);
    // Half a pitch either side — the LED owns its own cell and no more.
    let half = if horizontal {
        (wf / (count - 1.0) / 2.0).max(1.0) as usize
    } else {
        (hf / (count - 1.0) / 2.0).max(1.0) as usize
    };

    let (x0, x1, y0, y1) = if horizontal {
        let y0 = if ny < 0.5 { 0 } else { h.saturating_sub(depth) };
        (
            cx.saturating_sub(half),
            (cx + half + 1).min(w),
            y0,
            (y0 + depth).min(h),
        )
    } else {
        let x0 = if nx < 0.5 { 0 } else { w.saturating_sub(depth) };
        (
            x0,
            (x0 + depth).min(w),
            cy.saturating_sub(half),
            (cy + half + 1).min(h),
        )
    };

    for row in y0..y1 {
        let base = row * w;
        for col in x0..x1 {
            pixels[base + col] = color;
        }
    }
}

const GUIDE_START: [u8; 3] = [0, 255, 0];
const GUIDE_EDGE_END: [u8; 3] = [0, 80, 255];
const GUIDE_GAP: [u8; 3] = [255, 0, 0];
const GUIDE_LIGHT: [u8; 3] = [255, 255, 255];

/// What the guide marks an LED with, if anything: LED #1 first, then the
/// LEDs beside the stand gap, then each edge's two ends.
fn guide_mark(strip_index: usize, item: &LedSequenceItem, shape: &StripShape) -> Option<[u8; 3]> {
    if strip_index == 0 {
        return Some(GUIDE_START);
    }
    let count = item.segment.count(&shape.counts);
    let gap = item.segment == LedSegment::Bottom && count >= 2 && shape.bottom_missing > 0;
    let right_run = count / 2;
    if gap && (item.local_index + 1 == right_run || item.local_index == right_run) {
        return Some(GUIDE_GAP);
    }
    if item.local_index == 0 || item.local_index + 1 == count {
        return Some(GUIDE_EDGE_END);
    }
    None
}

/// The layout at a glance: the running light shows the direction, the marks
/// stay put over it.
fn render_guide(
    pixels: &mut Vec<[u8; 3]>,
    w: usize,
    h: usize,
    sequence: &[LedSequenceItem],
    shape: &StripShape,
    phase: f32,
    tail: f32,
) {
    render_comet(pixels, w, h, sequence, shape, phase, tail, GUIDE_LIGHT);
    if sequence.is_empty() || w < 2 || h < 2 {
        return;
    }
    for (strip_index, item) in sequence.iter().enumerate() {
        if let Some(mark) = guide_mark(strip_index, item, shape) {
            paint_led(pixels, w, h, item, shape, mark);
        }
    }
}

/// The guide on a strip laid to and fro: the light runs along it, LED #1 and each line's two ends are marked.
fn guide_across(
    pixels: &mut [[u8; 3]],
    w: usize,
    h: usize,
    zigzag: &Zigzag,
    phase: f32,
    tail: f32,
) {
    let (across, down) = if zigzag.is_across {
        (zigzag.per_line, zigzag.lines)
    } else {
        (zigzag.lines, zigzag.per_line)
    };
    let cell = |at: f32, cells: usize, size: usize| {
        let half = size as f32 / cells as f32 / 2.0;
        let from = (at * size as f32 - half).round().max(0.0) as usize;
        from..((at * size as f32 + half).round() as usize).clamp(from + 1, size.max(from + 1))
    };
    for at in 0..zigzag.leds {
        let on_it = at % zigzag.per_line;
        let is_end = on_it == 0 || on_it + 1 == zigzag.per_line || at + 1 == zigzag.leds;
        let behind = (phase - at as f32 / zigzag.leds as f32).rem_euclid(1.0);
        let colour = if at == 0 {
            GUIDE_START
        } else if is_end {
            GUIDE_EDGE_END
        } else if behind < tail {
            GUIDE_LIGHT.map(|v| (f32::from(v) * (1.0 - behind / tail)).round() as u8)
        } else {
            continue;
        };
        let (x, y) = zigzag.place(at);
        for row in cell(y, down, h).filter(|&row| row < h) {
            for col in cell(x, across, w).filter(|&col| col < w) {
                pixels[row * w + col] = colour;
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Pattern renderers
// ---------------------------------------------------------------------------

/// Out-of-range slots never reach here (the command rejects them); blue is
/// only the total-function fallback.
fn channel_probe_color(slot: u8) -> [u8; 3] {
    match slot {
        0 => [255, 0, 0],
        1 => [0, 255, 0],
        _ => [0, 0, 255],
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::led_calibration::{LedCalibrationConfig, LedSegmentCounts};

    const WIDE: f32 = 16.0 / 9.0;

    fn cfg(kind: TestPatternKind, speed: TestPatternSpeed) -> TestPatternConfig {
        TestPatternConfig {
            kind,
            brightness: 1.0,
            speed,
            display_aspect: WIDE,
        }
    }

    /// Calibration with deliberately lopsided edge counts: the long edges carry
    /// nearly 3x the LEDs of the short ones, which is what exposed the flat
    /// quarter-per-edge arc.
    fn lopsided_calibration() -> LedCalibrationConfig {
        LedCalibrationConfig {
            counts: LedSegmentCounts {
                top: 60,
                right: 22,
                bottom: 60,
                left: 22,
            },
            bottom_missing: 0,
            total_leds: 164,
            template_id: None,
            corner_ownership: "horizontal".to_string(),
            visual_preset: "vivid".to_string(),
            start_anchor: "top-start".to_string(),
            start_local_index: None,
            direction: "cw".to_string(),
        }
    }

    fn source(kind: TestPatternKind, speed: TestPatternSpeed) -> Box<dyn AmbilightFrameSource> {
        create_synthetic_frame_source(
            cfg(kind, speed),
            Some(lopsided_calibration()),
            StripTape::default(),
            None,
            None,
        )
    }

    #[test]
    fn solid_fills_every_pixel_with_requested_color() {
        let mut src = source(
            TestPatternKind::Solid {
                r: 10,
                g: 20,
                b: 30,
            },
            TestPatternSpeed::Med,
        );
        let frame = src.capture_frame().expect("synthetic frame");
        let (w, h) = frame_size_for_aspect(WIDE);
        assert_eq!(frame.width, w);
        assert_eq!(frame.height, h);
        assert_eq!(frame.pixels_rgb.len(), (w * h) as usize);
        assert!(frame.pixels_rgb.iter().all(|p| *p == [10, 20, 30]));
    }

    #[test]
    fn channel_probe_fills_the_whole_frame_with_one_primary_per_slot() {
        for (slot, expected) in [(0, [255, 0, 0]), (1, [0, 255, 0]), (2, [0, 0, 255])] {
            let mut src = source(
                TestPatternKind::ChannelProbe { slot },
                TestPatternSpeed::Med,
            );
            let frame = src.capture_frame().expect("frame");
            assert!(
                frame.pixels_rgb.iter().all(|p| *p == expected),
                "slot {slot} must paint every pixel {expected:?}"
            );
        }
    }
}
