//! Where the worker samples the screen: the black-border cache, the Hue
//! position windows and the per-channel sample table.

use std::ops::Range;
use std::time::{Duration, Instant};

use log::{info, warn};

use crate::commands::ambilight_capture::borders::{read_bars, scan_step, BarRead};
use crate::commands::ambilight_capture::{
    BlackBorderInsets, CapturedFrame, BLACK_BORDER_THRESHOLD,
};
use crate::commands::ambilight_scene::{hue_default_screen_affinity, luminance, LightTopology};
use crate::commands::led_calibration::{
    build_led_sequence, LedCalibrationConfig, LedSegment, LedSegmentCounts, LedSequenceItem,
    StripShape,
};
use crate::commands::led_output::correction::light_of_bytes;
use crate::commands::room_affinity::{room_aware_hue_samples, room_geometry_rejection};
use crate::models::room_map::RoomSampling;
use edges::Edges;
use text::{one_in, Region, TextGuard, BEHIND};

mod edges;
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

/// Reads along the longer edge of a frame for a lamp's window: every fourth pixel of 640.
const LAMP_READS: usize = 160;

/// What a frame shows at each light: the light of a part of the picture, meant as light and not as
/// codes, unrounded. A tenth of white in black is a tenth of the light, and its mean code says a
/// two-hundredth.
#[derive(Default)]
pub(super) struct FrameSampler {
    text: TextGuard,
    edges: Edges,
    scratch: Vec<f32>,
}

impl FrameSampler {
    /// Reads what the lights below ask for of the picture inside `content`: the edges `used` by strips,
    /// and where letters stand under the lamps. `painted` for the lights, there are no letters in it.
    pub(super) fn read(
        &mut self,
        frame: &CapturedFrame,
        content: &ContentBounds,
        painted: bool,
        lamps: bool,
        used: impl Fn(LedSegment) -> bool,
    ) {
        let strips = LedSegment::ORDER.into_iter().any(&used);
        let under_lamps = text::guarded_from(frame.height as usize);
        let from_row = if lamps {
            under_lamps
        } else {
            // A line's height above what the strip reads: the paper above it says that it is on paper.
            let deepest = edges::bottom_rows(&content.0).start;
            (deepest - deepest.min(frame.height as usize / 14)).max(under_lamps)
        };
        if painted || !(lamps || used(LedSegment::Bottom)) {
            self.text.clear();
        } else {
            self.text.read(frame, content, from_row);
        }
        if strips {
            self.edges.read(frame, content, &self.text, used);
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
    }

    /// The light of the picture round a place on it, `read` before. Lights at different
    /// places always sample different areas, even when they are close together.
    ///
    /// Coordinate system:
    ///   x: -1.0 (left edge) ... +1.0 (right edge)
    ///   y: -1.0 (bottom edge) ... +1.0 (top edge)
    ///
    /// The window is `size` of the content's width and height, centred on the position.
    ///
    /// `content` is [`BlackBorderInsets::content_bounds`] for this frame. The
    /// caller computes it once per frame and hands it to every light, rather
    /// than each light re-deriving the same rectangle from the insets.
    pub(super) fn lamp(
        &mut self,
        frame: &CapturedFrame,
        (pos_x, pos_y): (f32, f32),
        size: f32,
        content: &ContentBounds,
    ) -> [f32; 3] {
        let (w, h) = (frame.width as usize, frame.height as usize);
        if w == 0 || h == 0 || frame.pixels_rgb.len() < w * h {
            return [0.0; 3];
        }

        let step = ((w.max(h) + LAMP_READS / 2) / LAMP_READS).max(1);

        // Map the position [-1, +1] to the content area.
        // x: -1 → left edge, +1 → right edge
        // y: +1 → top edge (screen row 0), -1 → bottom edge
        let window = |range: &Range<usize>, at: f32| {
            let (start, end) = (range.start as f32, range.end as f32);
            let middle = start + at * range.len() as f32;
            let half = (range.len() as f32 * size / 2.0).max(1.0);
            (middle - half).max(start) as usize..(middle + half).min(end) as usize
        };
        let rows = window(&content.0, (1.0 - pos_y.clamp(-1.0, 1.0)) / 2.0);
        let cols = window(&content.1, (pos_x.clamp(-1.0, 1.0) + 1.0) / 2.0);

        let light_of = light_of_bytes();
        let letters = self.text.found();
        let mut region = Region::default();
        for row in rows.clone().step_by(step) {
            for col in cols.clone().step_by(step) {
                let light = frame.pixels_rgb[row * w + col].map(|code| light_of[code as usize]);
                let under = letters.then(|| self.text.at(row, col)).flatten();
                region.add(light, 1.0, under);
            }
        }
        region.light(|| {
            self.scratch.clear();
            for row in rows.step_by(step) {
                let pixels = cols.clone().step_by(step).map(|col| {
                    luminance(frame.pixels_rgb[row * w + col].map(|code| light_of[code as usize]))
                });
                self.scratch.extend(pixels);
            }
            one_in(BEHIND, &mut self.scratch)
        })
    }
}

/// What part of a frame one LED of a strip takes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum SampleWindow {
    /// The edge of the picture beside it (`edges.rs`): anything captured.
    Edge,
    /// A box round its place, this share of the picture each way, every pixel of it counting alike.
    Box(f32),
}

/// How much of the picture a Hue channel takes, each way.
pub(super) const HUE_SAMPLE_WINDOW: f32 = 0.30;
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
/// samples the screen, and what the scene stage relates it by. Rebuilt only when
/// the room geometry generation moves, never per frame.
pub(super) struct HueSampleTable {
    pub(super) topology: LightTopology,
    pub(super) affinity: Vec<f32>,
    pub(super) sample_points: Vec<(f32, f32)>,
}

impl HueSampleTable {
    pub(super) fn empty() -> Self {
        Self {
            topology: LightTopology::Points(Vec::new()),
            affinity: Vec::new(),
            sample_points: Vec::new(),
        }
    }
}

/// No room, or geometry that fails validation, is exactly the legacy table.
/// With a room, the room map's placements are overlaid onto the
/// stream's channels by `channel_id` first, because the stream's copy is fixed
/// at stream start and the room map's is the one a drag moves. A room with no
/// TV has nothing to be aware of: it is the legacy table over the overlaid
/// channels.
pub(super) fn hue_sample_table(
    channels: &[crate::commands::hue::frame::HueAreaChannel],
    room: Option<&RoomSampling>,
) -> HueSampleTable {
    if let Some(room) = room {
        let mut placed = channels.to_vec();
        crate::commands::hue::sender::apply_channel_placements(&mut placed, room.hue_placements());
        let Some(geometry) = room.geometry() else {
            info!(
                "[room-geometry] no TV — channels={} placements={}",
                placed.len(),
                room.hue_placements().len()
            );
            return legacy_sample_table(&placed);
        };
        if let Some(samples) = room_aware_hue_samples(geometry, &placed) {
            info!(
                "[room-geometry] applied — channels={} placements={}",
                placed.len(),
                geometry.hue_placements.len()
            );
            let (topology, _) = hue_topology_and_affinity(&placed);
            return HueSampleTable {
                topology,
                affinity: samples.iter().map(|s| s.affinity).collect(),
                sample_points: samples.iter().map(|s| (s.sample_x, s.sample_y)).collect(),
            };
        }
        warn!(
            "[room-geometry] rejected — {}; sampling by the bridge positions instead",
            room_geometry_rejection(geometry).unwrap_or("invalid geometry")
        );
    }
    legacy_sample_table(channels)
}

fn legacy_sample_table(channels: &[crate::commands::hue::frame::HueAreaChannel]) -> HueSampleTable {
    let (topology, affinity) = hue_topology_and_affinity(channels);
    HueSampleTable {
        topology,
        affinity,
        sample_points: channels
            .iter()
            .map(|ch| (ch.position_x, ch.position_y))
            .collect(),
    }
}

/// Legacy scene-stage inputs for the Hue set, from `x`/`y` alone: depth stands
/// in for screen vertical and a channel's height is not read. The room-aware
/// path (`hue_sample_table` with geometry) is the only reader of height.
pub(super) fn hue_topology_and_affinity(
    channels: &[crate::commands::hue::frame::HueAreaChannel],
) -> (LightTopology, Vec<f32>) {
    (
        LightTopology::Points(
            channels
                .iter()
                .map(|ch| (ch.position_x, ch.position_y))
                .collect(),
        ),
        channels
            .iter()
            .map(|ch| hue_default_screen_affinity(ch.position_y))
            .collect(),
    )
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

    /// The chosen display went while a film ran and the main one stands in, under the same worker.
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
