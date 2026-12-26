//! Where the worker samples the screen: the black-border cache, the Hue
//! position windows and the per-channel sample table.

use std::ops::Range;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use log::warn;

use super::light_area::light_areas;
use crate::commands::ambilight_capture::borders::{read_bars, scan_step, BarRead};
use crate::commands::ambilight_capture::{
    BlackBorderInsets, CapturedFrame, BLACK_BORDER_THRESHOLD,
};
use crate::commands::ambilight_scene::hue_default_screen_affinity;
use crate::commands::led_calibration::{
    build_led_sequence, LedCalibrationConfig, LedSegment, LedSegmentCounts, LedSequenceItem,
    StripShape,
};
use crate::commands::led_output::correction::light_of_bytes;
use crate::commands::room_affinity::room_geometry_rejection;
use crate::models::room_map::RoomSampling;
use edges::Edges;
pub(super) use soft::reaches;
use soft::Grid;
use text::TextGuard;

mod edges;
pub(super) mod soft;
mod text;

#[cfg(test)]
thread_local! {
    static BORDER_DETECTIONS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Detection passes run on this thread: one per frame however many strips sample it.
#[cfg(test)]
pub(super) fn border_detections_on_this_thread() -> usize {
    BORDER_DETECTIONS.with(|n| n.get())
}

/// The black-border insets the worker samples inside, kept steady.
///
/// Detection runs at most every `UPDATE_INTERVAL`. A frame with nothing to
/// measure (black, a fade) changes nothing, and a new answer moves an axis —
/// the letterbox rows or the pillarbox columns, each on its own — only once
/// `STABLE_READS` reads in a row agree on it to within a scan step, so a
/// logo or one dark shot does not move the crop. The first answer after
/// detection is switched on is taken at once. When disabled all insets stay
/// zero (full-frame sampling).
///
/// A settled letterbox outlasts whatever is written over its bottom bar, however
/// long it stays (see `absorb`): bars come in pairs, and the top one still stands.
pub(super) struct BlackBorderCache {
    insets: BlackBorderInsets,
    rows: AxisCandidate,
    cols: AxisCandidate,
    settled: bool,
    changed: bool,
    /// The capture time of the last frame read; `None` reads the next one.
    last_read: Option<Instant>,
    /// Of the frames read so far.
    size: (u32, u32),
    enabled: bool,
}

/// A depth one axis has read but not yet taken, and how many reads agreed.
#[derive(Default)]
struct AxisCandidate(Option<(f32, u8)>);

impl AxisCandidate {
    /// Whether `read` has now held long enough to replace `current`.
    fn holds(&mut self, current: f32, read: f32, tolerance: f32) -> bool {
        if (read - current).abs() <= tolerance {
            self.0 = None;
            return false;
        }
        let reads = match self.0 {
            Some((candidate, reads)) if (read - candidate).abs() <= tolerance => reads + 1,
            _ => 1,
        };
        if reads >= BlackBorderCache::STABLE_READS {
            self.0 = None;
            true
        } else {
            self.0 = Some((read, reads));
            false
        }
    }
}

impl BlackBorderCache {
    const UPDATE_INTERVAL: Duration = Duration::from_millis(500);
    const STABLE_READS: u8 = 3;

    pub(super) fn new(enabled: bool) -> Self {
        Self {
            insets: BlackBorderInsets::default(),
            rows: AxisCandidate::default(),
            cols: AxisCandidate::default(),
            settled: false,
            changed: false,
            last_read: None,
            size: (0, 0),
            enabled,
        }
    }

    pub(super) fn set_enabled(&mut self, enabled: bool) {
        if self.enabled == enabled {
            return;
        }
        self.enabled = enabled;
        self.start_over();
        if !enabled && self.insets != BlackBorderInsets::default() {
            self.insets = BlackBorderInsets::default();
            self.changed = true;
        }
    }

    /// The next frame is read, however soon, and its answer taken at once.
    fn start_over(&mut self) {
        self.rows = AxisCandidate::default();
        self.cols = AxisCandidate::default();
        self.settled = false;
        self.last_read = None;
    }

    pub(super) fn update_if_due(&mut self, frame: &CapturedFrame) {
        // Another display, or this one at another resolution: bars found before are not its own.
        if self.size != (frame.width, frame.height) {
            self.size = (frame.width, frame.height);
            self.start_over();
        }
        let too_soon = |at| frame.captured_at.saturating_duration_since(at) < Self::UPDATE_INTERVAL;
        if !self.enabled || self.last_read.is_some_and(too_soon) {
            return;
        }
        self.last_read = Some(frame.captured_at);
        #[cfg(test)]
        BORDER_DETECTIONS.with(|n| n.set(n.get() + 1));
        // One scan step of the detector, as a fraction of each axis.
        let step = |len: u32| scan_step(len as usize) as f32 / len.max(1) as f32;
        self.absorb(
            read_bars(frame, BLACK_BORDER_THRESHOLD),
            (step(frame.height), step(frame.width)),
        );
    }

    /// The shallower crop a frame asks for is not taken while the top bar still stands and nothing
    /// over the bottom one reaches the sides: that is writing on the bar, one line, two, or one
    /// across its edge. Content at the sides, or a top bar that is gone, ends it.
    fn absorb(&mut self, read: Option<BarRead>, (row_step, col_step): (f32, f32)) {
        let Some(BarRead {
            insets: read,
            top,
            bottom_free,
        }) = read
        else {
            return;
        };
        let mut next = self.insets.clone();
        if !self.settled {
            self.settled = true;
            next = read;
        } else {
            let bars_stand = self.insets.top > 0.0
                && top + row_step >= self.insets.top
                && bottom_free + row_step >= self.insets.bottom;
            let asked = if bars_stand {
                read.top.max(self.insets.top)
            } else {
                read.top
            };
            if self.rows.holds(self.insets.top, asked, row_step) {
                (next.top, next.bottom) = (read.top, read.bottom);
            }
            if self.cols.holds(self.insets.left, read.left, col_step) {
                (next.left, next.right) = (read.left, read.right);
            }
        }
        if next != self.insets {
            self.insets = next;
            self.changed = true;
        }
    }

    pub(super) fn insets(&self) -> &BlackBorderInsets {
        &self.insets
    }

    /// Whether the insets moved since the last call: the scene stage then
    /// measures this frame's change against a different rectangle and must
    /// not read the move as a cut.
    pub(super) fn take_changed(&mut self) -> bool {
        std::mem::take(&mut self.changed)
    }
}

/// The picture inside the black-border bars as half-open `(rows, cols)` pixel
/// ranges — what [`BlackBorderInsets::content_bounds`] returns.
pub(crate) type ContentBounds = (Range<usize>, Range<usize>);

/// What a frame shows at each light: the light of a part of the picture, meant as light and not as
/// codes, unrounded. A tenth of white in black is a tenth of the light, and its mean code says a
/// two-hundredth.
#[derive(Default)]
pub(super) struct FrameSampler {
    text: TextGuard,
    edges: Edges,
    grid: Grid,
    /// The strips take a part of their light from further in.
    is_deep: bool,
    /// Where the picture lies in a frame that is painted for the lights.
    painted: Option<ContentBounds>,
}

impl FrameSampler {
    /// Reads what the lights below ask for of the picture inside `content`: the edges `used` by strips,
    /// the whole of it small, and where letters stand. `painted` for the lights, there are no letters in
    /// it, an LED has its edge alone and a lamp the box round its place.
    pub(super) fn read(
        &mut self,
        frame: &CapturedFrame,
        content: &ContentBounds,
        painted: bool,
        lamps: bool,
        used: impl Fn(LedSegment) -> bool,
    ) {
        let strips = LedSegment::ORDER.into_iter().any(&used);
        let low = LedSegment::ORDER
            .into_iter()
            .any(|edge| edge != LedSegment::Top && used(edge));
        if painted || !(lamps || low) {
            self.text.clear();
        } else {
            self.text.read(frame, content);
        }
        if strips {
            self.edges.read(frame, content, &self.text, used);
        }
        self.painted = painted.then(|| content.clone());
        self.is_deep = strips && !painted;
        if !painted && (lamps || strips) {
            self.grid.read(frame, content, &self.text);
        }
    }

    /// The light of every LED of a strip, `read` before, into `out`.
    pub(super) fn strip(
        &mut self,
        sequence: &[LedSequenceItem],
        shape: &StripShape,
        out: &mut Vec<[f32; 3]>,
    ) {
        self.edges.strip(sequence, shape, out);
        if self.is_deep {
            self.grid.deepen(sequence, shape, out);
        }
    }

    /// What a lamp sees that looks `reach` of the picture's width far round a place on it, `read` before.
    /// The light that runs through a painted test has to pass a lamp and not dawn on it: `frame` is read
    /// in a box for that.
    pub(super) fn lamp(&self, frame: &CapturedFrame, place: (f32, f32), reach: f32) -> [f32; 3] {
        match &self.painted {
            Some(content) => painted_box(frame, content, place),
            None => self.grid.lamp(place, reach),
        }
    }
}

/// How much of a painted picture a lamp takes, each way.
const PAINTED_WINDOW: f32 = 0.30;
/// Reads along the longer edge of one for that: every fourth pixel of 640.
const PAINTED_READS: usize = 160;

fn painted_box(
    frame: &CapturedFrame,
    content: &ContentBounds,
    (pos_x, pos_y): (f32, f32),
) -> [f32; 3] {
    let (w, h) = (frame.width as usize, frame.height as usize);
    if w == 0 || h == 0 || frame.pixels_rgb.len() < w * h {
        return [0.0; 3];
    }
    let step = ((w.max(h) + PAINTED_READS / 2) / PAINTED_READS).max(1);
    let window = |range: &Range<usize>, at: f32| {
        let (start, end) = (range.start as f32, range.end as f32);
        let middle = start + at * range.len() as f32;
        let half = (range.len() as f32 * PAINTED_WINDOW / 2.0).max(1.0);
        (middle - half).max(start) as usize..(middle + half).min(end) as usize
    };
    let rows = window(&content.0, (1.0 - pos_y.clamp(-1.0, 1.0)) / 2.0);
    let cols = window(&content.1, (pos_x.clamp(-1.0, 1.0) + 1.0) / 2.0);
    let light_of = light_of_bytes();
    let (mut sum, mut reads) = ([0.0; 3], 0.0f32);
    for row in rows.step_by(step) {
        for px in frame.pixels_rgb[row * w..][cols.clone()]
            .iter()
            .step_by(step)
        {
            for c in 0..3 {
                sum[c] += light_of[px[c] as usize];
            }
            reads += 1.0;
        }
    }
    sum.map(|v| v / reads.max(1.0))
}

/// What part of a frame one LED of a strip takes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum SampleWindow {
    /// The edge of the picture beside it (`edges.rs`): anything captured.
    Edge,
    /// A box round its place, this share of the picture each way, every pixel of it counting alike.
    Box(f32),
}

/// Sampling box for synthetic test frames. Must stay NARROWER than one LED's
/// pitch or neighbouring LEDs blend into each other and no LED can reach the
/// intensity the pattern asked for.
pub const SYNTHETIC_SAMPLE_WINDOW: f32 = 0.0125;
/// Sampling box for a strip with no layout on record — the legacy single-zone device, which shows
/// one colour for the whole strip. The half-window is `content * window / 2`, so at 2.0 it is at
/// least the whole content rectangle from any position: the lone LED takes the picture's mean
/// (inside any black bars) instead of the corner a one-LED segment maps to.
pub const WHOLE_FRAME_SAMPLE_WINDOW: f32 = 2.0;

/// The strip the worker samples: the layout on record; without one, a single LED (backward-compat
/// with v1.3 firmware) — but only when a strip output reads it. With neither a layout nor a strip
/// output (Hue alone) there is no strip: a fallback LED there was sampled every frame for nothing,
/// and stood in an effect's bounds as a light that does not exist.
pub(super) fn strip_for_worker(
    led_calibration: Option<&LedCalibrationConfig>,
    strip_output: bool,
) -> (Vec<LedSequenceItem>, StripShape, u16) {
    if let Some(cal) = led_calibration {
        return (build_led_sequence(cal), StripShape::of(cal), cal.total_leds);
    }
    let leds = u16::from(strip_output);
    let fallback = LedCalibrationConfig {
        template_id: None,
        counts: LedSegmentCounts {
            top: leds,
            right: 0,
            bottom: 0,
            left: 0,
        },
        bottom_missing: 0,
        corner_ownership: "horizontal".to_string(),
        visual_preset: "subtle".to_string(),
        start_anchor: "top-start".to_string(),
        start_local_index: None,
        direction: "cw".to_string(),
        total_leds: leds,
    };
    (
        build_led_sequence(&fallback),
        StripShape::of(&fallback),
        leds,
    )
}

/// What each LED of the strip samples. A synthetic test paints exact per-LED blocks; a strip with no
/// layout takes the whole picture; anything else the picture's edge. Without a strip output (Hue
/// only) the strip sample is thrown away, so it keeps to the edge rather than averaging the frame for
/// nothing.
pub(super) fn sample_window_for(
    synthetic: bool,
    has_layout: bool,
    has_strip: bool,
) -> SampleWindow {
    if synthetic {
        SampleWindow::Box(SYNTHETIC_SAMPLE_WINDOW)
    } else if !has_layout && has_strip {
        SampleWindow::Box(WHOLE_FRAME_SAMPLE_WINDOW)
    } else {
        SampleWindow::Edge
    }
}

/// Per-channel Hue inputs the worker holds between frames: where each channel
/// looks at the screen, how far round there, and how much of the whole picture's ambience it takes.
/// Rebuilt only when the room geometry generation moves, never per frame.
#[derive(Default)]
pub(super) struct HueSampleTable {
    pub(super) affinity: Vec<f32>,
    pub(super) sample_points: Vec<(f32, f32)>,
    pub(super) reach: Vec<f32>,
}

/// The room map's placements are overlaid onto the stream's channels by
/// `channel_id` first, because the stream's copy is fixed at stream start and the
/// room map's is the one a drag moves. With no TV placed, and with no room at
/// all, the lights stand round an assumed screen (`RoomSampling::without_tv`).
/// Only geometry that fails validation is still the legacy table.
pub(super) fn hue_sample_table(
    channels: &[crate::commands::hue::frame::HueAreaChannel],
    room: Option<&RoomSampling>,
) -> HueSampleTable {
    let nothing_drawn;
    let room = match room {
        Some(room) => room,
        None => {
            nothing_drawn = RoomSampling::without_tv(None, Vec::new());
            &nothing_drawn
        }
    };
    let geometry = room.sampled_by();
    if let Some(areas) = light_areas(channels, geometry) {
        let applied = (
            areas.len(),
            geometry.hue_placements.len(),
            room.geometry().is_some(),
        );
        // A light dragged on the screen sets the table up to 60 times a second.
        static SAID: Mutex<Option<(usize, usize, bool)>> = Mutex::new(None);
        let said = SAID
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .replace(applied);
        let level = if said == Some(applied) {
            log::Level::Debug
        } else {
            log::Level::Info
        };
        let (channels, placements, has_tv) = applied;
        log::log!(
            level,
            "[room-geometry] applied — channels={channels} placements={placements} screen={}",
            if has_tv { "placed" } else { "assumed" }
        );
        return HueSampleTable {
            reach: areas.iter().map(|area| area.reach).collect(),
            affinity: areas.iter().map(|area| area.affinity).collect(),
            sample_points: areas.iter().map(|area| area.point).collect(),
        };
    }
    warn!(
        "[room-geometry] rejected — {}; sampling by the bridge positions instead",
        room_geometry_rejection(geometry).unwrap_or("invalid geometry")
    );
    legacy_sample_table(channels)
}

/// From `x`/`y` alone: depth stands in for screen vertical and a channel's height is not read.
pub(super) fn legacy_sample_table(
    channels: &[crate::commands::hue::frame::HueAreaChannel],
) -> HueSampleTable {
    HueSampleTable {
        affinity: channels
            .iter()
            .map(|ch| hue_default_screen_affinity(ch.position_y))
            .collect(),
        sample_points: channels
            .iter()
            .map(|ch| (ch.position_x, ch.position_y))
            .collect(),
        reach: reaches(channels),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One scan step of a 640x360 frame.
    const STEP: (f32, f32) = (5.0 / 360.0, 8.0 / 640.0);

    impl BlackBorderCache {
        fn absorb_read(&mut self, read: Option<BlackBorderInsets>) {
            let read = read.map(|insets| BarRead {
                top: insets.top,
                bottom_free: insets.bottom,
                insets,
            });
            self.absorb(read, STEP);
        }
    }

    fn bars(rows: f32) -> BlackBorderInsets {
        BlackBorderInsets {
            top: rows,
            bottom: rows,
            ..Default::default()
        }
    }

    /// The light that runs through a test, and the scene that measures the delay: beside a lamp's box it
    /// lights the lamp not at all, and in the middle of it in full.
    #[test]
    fn a_painted_light_passes_a_lamp() {
        let (w, h) = (640u32, 360u32);
        let block = |from: u32| {
            let lit = move |i: u32| (from..from + 96).contains(&(i % w));
            let pixels = (0..w * h).map(|i| if lit(i) { [255; 3] } else { [0; 3] });
            CapturedFrame::new(w, h, pixels.collect())
        };
        let lamp = |from: u32, painted: bool| {
            let (frame, mut sampler) = (block(from), FrameSampler::default());
            sampler.read(&frame, &(0..360, 0..640), painted, true, |_| false);
            sampler.lamp(&frame, (0.0, 0.0), soft::BULB)[1]
        };
        assert_eq!(lamp(120, true), 0.0);
        assert_eq!(lamp(424, true), 0.0);
        assert!((lamp(272, true) - 0.5).abs() < 0.01);
        assert!(lamp(120, false) > 0.02 && lamp(272, false) < 0.35);
    }

    #[test]
    fn the_first_answer_is_taken_at_once() {
        let mut cache = BlackBorderCache::new(true);
        cache.absorb_read(Some(bars(0.13)));
        assert_eq!(cache.insets(), &bars(0.13));
        assert!(cache.take_changed());
        assert!(!cache.take_changed());
    }

    // A fade or a cut through black must not drop the crop until the picture is back.
    #[test]
    fn a_frame_with_nothing_to_measure_keeps_the_crop() {
        let mut cache = BlackBorderCache::new(true);
        cache.absorb_read(Some(bars(0.13)));
        cache.take_changed();
        cache.absorb_read(None);
        assert_eq!(cache.insets(), &bars(0.13));
        assert!(!cache.take_changed());
    }

    // A subtitle or one dark shot lasts a read or two; the crop waits for an answer that holds.
    #[test]
    fn a_new_crop_waits_until_reads_agree_on_it() {
        let mut cache = BlackBorderCache::new(true);
        cache.absorb_read(Some(bars(0.13)));
        cache.absorb_read(Some(bars(0.05)));
        cache.absorb_read(Some(bars(0.05)));
        assert_eq!(cache.insets(), &bars(0.13));
        cache.absorb_read(Some(bars(0.13)));
        cache.absorb_read(Some(bars(0.05)));
        cache.absorb_read(Some(bars(0.05)));
        assert_eq!(
            cache.insets(),
            &bars(0.13),
            "an agreeing read starts the count again"
        );
        cache.absorb_read(Some(bars(0.05)));
        assert_eq!(cache.insets(), &bars(0.05));
    }

    #[test]
    fn switching_detection_off_drops_the_crop_and_on_again_reads_at_once() {
        let mut cache = BlackBorderCache::new(true);
        cache.absorb_read(Some(bars(0.13)));
        cache.take_changed();
        cache.set_enabled(false);
        assert_eq!(cache.insets(), &BlackBorderInsets::default());
        assert!(cache.take_changed());
        cache.set_enabled(true);
        assert_eq!(
            cache.last_read, None,
            "the next frame is read, however soon"
        );
        cache.absorb_read(Some(bars(0.13)));
        assert_eq!(cache.insets(), &bars(0.13));
    }

    /// Another display was chosen while a film ran, under the same worker.
    #[test]
    fn a_picture_of_another_size_is_read_at_once() {
        let shows = |(w, h): (u32, u32), bar: u32| {
            let pixels = (0..h).flat_map(|y| {
                let lit = (bar..h - bar).contains(&y);
                (0..w).map(move |x| {
                    if lit {
                        [80 + (x % 90) as u8; 3]
                    } else {
                        [0; 3]
                    }
                })
            });
            CapturedFrame::new(w, h, pixels.collect())
        };
        let mut cache = BlackBorderCache::new(true);
        cache.update_if_due(&shows((640, 360), 46));
        assert!(cache.insets().top > 0.1);
        cache.update_if_due(&shows((480, 270), 0));
        assert_eq!(cache.insets(), &BlackBorderInsets::default());
    }

    // Detection quantises to a scan step; a read one step off is the same crop.
    #[test]
    fn reads_within_a_scan_step_agree() {
        let mut cache = BlackBorderCache::new(true);
        cache.absorb_read(Some(bars(0.0)));
        cache.absorb_read(Some(bars(0.13)));
        cache.absorb_read(Some(bars(0.135)));
        cache.absorb_read(Some(bars(0.13)));
        assert_eq!(cache.insets(), &bars(0.13));
        cache.take_changed();
        cache.absorb_read(Some(bars(0.135)));
        assert_eq!(
            cache.insets(),
            &bars(0.13),
            "a step's wobble does not move the crop"
        );
        assert!(!cache.take_changed());
    }

    /// What a frame says when something is written over the bottom bar down to `text`.
    fn written_over(text: f32, bottom_free: f32) -> Option<BarRead> {
        Some(BarRead {
            insets: bars(text),
            top: 0.13,
            bottom_free,
        })
    }

    #[test]
    fn a_settled_crop_outlasts_what_is_written_over_its_bottom_bar() {
        let mut cache = BlackBorderCache::new(true);
        cache.absorb_read(Some(bars(0.13)));
        for _ in 0..100 {
            cache.absorb(written_over(0.04, 0.13), STEP);
        }
        assert_eq!(cache.insets(), &bars(0.13));
        // Content out to the sides is picture, and is believed after the usual three reads.
        for _ in 0..3 {
            assert_eq!(cache.insets(), &bars(0.13));
            cache.absorb(written_over(0.04, 0.04), STEP);
        }
        assert_eq!(cache.insets(), &bars(0.04));
    }

    #[test]
    fn a_top_bar_that_is_gone_ends_the_crop() {
        let mut cache = BlackBorderCache::new(true);
        cache.absorb_read(Some(bars(0.13)));
        for _ in 0..3 {
            cache.absorb(
                Some(BarRead {
                    insets: bars(0.0),
                    top: 0.0,
                    bottom_free: 0.13,
                }),
                STEP,
            );
        }
        assert_eq!(cache.insets(), &bars(0.0));
    }

    // A letterbox settling must not wait on, or be reset by, the pillarbox columns.
    #[test]
    fn each_axis_settles_on_its_own() {
        let mut cache = BlackBorderCache::new(true);
        cache.absorb_read(Some(BlackBorderInsets::default()));
        for left in [0.1, 0.0, 0.1] {
            cache.absorb_read(Some(BlackBorderInsets {
                left,
                right: left,
                ..bars(0.13)
            }));
        }
        assert_eq!(cache.insets().top, 0.13);
        assert_eq!(cache.insets().left, 0.0);
    }
}
