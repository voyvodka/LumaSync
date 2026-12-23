/// Rust mirror of the `LedCalibrationConfig` TypeScript contract defined in
/// `src/shared/contracts/calibration.ts`.
///
/// Field names and types must stay in sync with the TS interface. The
/// `verify:shell-contracts` script will flag drift. All string-enum fields use
/// `String` (not Rust enums) so that unknown future values round-trip without
/// breaking deserialization — the encoder validates them at use-time.
use serde::{Deserialize, Serialize};

use crate::commands::ambilight_capture::BlackBorderInsets;

// ---------------------------------------------------------------------------
// LED segment counts
// ---------------------------------------------------------------------------

/// Per-edge LED count. Mirror of `LedSegmentCounts` in calibration.ts.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LedSegmentCounts {
    pub top: u16,
    pub right: u16,
    pub bottom: u16,
    pub left: u16,
}

// ---------------------------------------------------------------------------
// LED calibration config
// ---------------------------------------------------------------------------

/// Persisted LED calibration model. Mirror of `LedCalibrationConfig` in
/// `src/shared/contracts/calibration.ts`.
///
/// String-union fields:
///   - `corner_ownership`: `"horizontal"` | `"vertical"`
///   - `visual_preset`:    `"subtle"` | `"vivid"`
///   - `start_anchor`: `"top-start"` | `"top-end"` | `"right-start"` |
///     `"right-end"` | `"bottom-start"` | `"bottom-end"` |
///     `"bottom-gap-right"` | `"bottom-gap-left"` |
///     `"left-start"` | `"left-end"`
///   - `direction`: `"cw"` | `"ccw"`
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LedCalibrationConfig {
    #[serde(default)]
    pub template_id: Option<String>,
    pub counts: LedSegmentCounts,
    pub bottom_missing: u16,
    /// `"horizontal"` | `"vertical"`
    pub corner_ownership: String,
    /// `"subtle"` | `"vivid"`
    pub visual_preset: String,
    /// `"top-start"` | `"top-end"` | ... (10 variants)
    pub start_anchor: String,
    /// `"cw"` | `"ccw"`
    pub direction: String,
    pub total_leds: u16,
    /// LED #1 as an index along `start_anchor`'s edge, for a start between the
    /// edge's ends. Absent: the anchor alone names LED #1. Out of range is
    /// clamped to the edge's last LED, never refused.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_local_index: Option<u16>,
}

/// `LED_CALIBRATION_MAX_TOTAL_LEDS` in `src/shared/contracts/calibration.ts`.
/// Every frame allocates per LED, and four `u16` edge counts reach 262 140, so
/// the sum is capped well above any strip a screen can carry.
pub const MAX_TOTAL_LEDS: u32 = 4096;

const CORNER_OWNERSHIPS: &[&str] = &["horizontal", "vertical"];
const VISUAL_PRESETS: &[&str] = &["subtle", "vivid"];
const START_ANCHORS: &[&str] = &[
    "top-start",
    "top-end",
    "right-start",
    "right-end",
    "bottom-start",
    "bottom-end",
    "bottom-gap-right",
    "bottom-gap-left",
    "left-start",
    "left-end",
];
const DIRECTIONS: &[&str] = &["cw", "ccw"];

impl LedCalibrationConfig {
    /// The shape every consumer assumes. The frontend normalises what it saves
    /// to this; a config that fails it came from somewhere else — a hand-edited
    /// file, an old build, a caller that skipped the normaliser — and is refused
    /// with the reason rather than sized into a frame.
    pub fn validate(&self) -> Result<(), String> {
        let counts = &self.counts;
        let sum = u32::from(counts.top)
            + u32::from(counts.right)
            + u32::from(counts.bottom)
            + u32::from(counts.left);
        if sum != u32::from(self.total_leds) {
            return Err(format!(
                "totalLeds is {} but the edge counts add up to {sum}",
                self.total_leds
            ));
        }
        if sum > MAX_TOTAL_LEDS {
            return Err(format!(
                "{sum} LEDs is more than the {MAX_TOTAL_LEDS} a calibration may hold"
            ));
        }
        for (field, value, allowed) in [
            ("cornerOwnership", &self.corner_ownership, CORNER_OWNERSHIPS),
            ("visualPreset", &self.visual_preset, VISUAL_PRESETS),
            ("startAnchor", &self.start_anchor, START_ANCHORS),
            ("direction", &self.direction, DIRECTIONS),
        ] {
            if !allowed.contains(&value.as_str()) {
                return Err(format!("{field} {value:?} is not one of {allowed:?}"));
            }
        }
        Ok(())
    }
}

/// Canonical LED segment traversal order, matching the TypeScript constant
/// `SEGMENT_ORDER = ["top", "right", "bottom", "left"]` in indexMapping.ts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LedSegment {
    Top,
    Right,
    Bottom,
    Left,
}

impl LedSegment {
    pub const ORDER: [LedSegment; 4] = [
        LedSegment::Top,
        LedSegment::Right,
        LedSegment::Bottom,
        LedSegment::Left,
    ];

    pub fn count(&self, counts: &LedSegmentCounts) -> u16 {
        match self {
            LedSegment::Top => counts.top,
            LedSegment::Right => counts.right,
            LedSegment::Bottom => counts.bottom,
            LedSegment::Left => counts.left,
        }
    }
}

// ---------------------------------------------------------------------------
// Sequence item — mirrors `LedSequenceItem` in indexMapping.ts
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LedSequenceItem {
    pub index: usize,
    pub segment: LedSegment,
    pub local_index: u16,
}

// ---------------------------------------------------------------------------
// buildLedSequence — Rust port of indexMapping.ts::buildLedSequence
// ---------------------------------------------------------------------------
// Algorithm is intentionally a line-for-line mirror so that the same
// calibration config produces identical LED ordering on both sides.

/// Resolve the canonical (top→right→bottom→left) flat sequence, then rotate
/// it to `start_anchor`, then reverse the tail when `direction == "ccw"`.
///
/// Returns a `Vec<LedSequenceItem>` in strip order (index 0 = first physical LED).
/// The caller maps each item's (segment, local_index) to a screen region and
/// averages the pixels there to get the LED colour.
pub fn build_led_sequence(config: &LedCalibrationConfig) -> Vec<LedSequenceItem> {
    let canonical = build_canonical_sequence(config);
    let anchor_index = resolve_anchor_index(&canonical, config);
    let rotated = rotate_sequence(canonical, anchor_index);

    if config.direction == "cw" {
        return rotated;
    }

    // ccw: keep item[0], reverse items[1..]
    if rotated.len() <= 1 {
        return rotated;
    }

    let mut result = Vec::with_capacity(rotated.len());
    result.push(rotated[0].clone());
    for item in rotated[1..].iter().rev() {
        result.push(item.clone());
    }
    // Re-index after rotation+reversal
    for (i, item) in result.iter_mut().enumerate() {
        item.index = i;
    }
    result
}

/// Build the flat sequence top → right → bottom → left, local_index ascending.
fn build_canonical_sequence(config: &LedCalibrationConfig) -> Vec<LedSequenceItem> {
    let mut items = Vec::new();
    for segment in LedSegment::ORDER {
        let count = segment.count(&config.counts);
        for local in 0..count {
            items.push(LedSequenceItem {
                index: items.len(),
                segment,
                local_index: local,
            });
        }
    }
    items
}

/// Resolve the flat index of the anchor LED inside the canonical sequence.
///
/// Mirrors `resolveAnchorIndex` in indexMapping.ts.
fn resolve_anchor_index(sequence: &[LedSequenceItem], config: &LedCalibrationConfig) -> usize {
    let start_anchor = config.start_anchor.as_str();

    let (anchor_segment, mode) = match start_anchor {
        "top-start" => (LedSegment::Top, AnchorMode::Start),
        "top-end" => (LedSegment::Top, AnchorMode::End),
        "right-start" => (LedSegment::Right, AnchorMode::Start),
        "right-end" => (LedSegment::Right, AnchorMode::End),
        "bottom-start" => (LedSegment::Bottom, AnchorMode::Start),
        "bottom-end" => (LedSegment::Bottom, AnchorMode::End),
        "bottom-gap-right" => (LedSegment::Bottom, AnchorMode::GapRight),
        "bottom-gap-left" => (LedSegment::Bottom, AnchorMode::GapLeft),
        "left-start" => (LedSegment::Left, AnchorMode::Start),
        "left-end" => (LedSegment::Left, AnchorMode::End),
        _ => return 0, // unknown anchor → default to 0
    };

    if let Some(local) = config.start_local_index {
        let count = anchor_segment.count(&config.counts);
        if count > 0 {
            let target = local.min(count - 1);
            return sequence
                .iter()
                .position(|item| item.segment == anchor_segment && item.local_index == target)
                .unwrap_or(0);
        }
    }

    let target_local: u16 = match mode {
        AnchorMode::Start => 0,
        AnchorMode::End => {
            // last item in the segment
            return sequence
                .iter()
                .rposition(|item| item.segment == anchor_segment)
                .unwrap_or(0);
        }
        AnchorMode::GapRight => {
            resolve_bottom_gap_local(config.counts.bottom, config.bottom_missing, GapSide::Right)
        }
        AnchorMode::GapLeft => {
            resolve_bottom_gap_local(config.counts.bottom, config.bottom_missing, GapSide::Left)
        }
    };

    sequence
        .iter()
        .position(|item| item.segment == anchor_segment && item.local_index == target_local)
        .unwrap_or(0)
}

enum AnchorMode {
    Start,
    End,
    GapRight,
    GapLeft,
}

enum GapSide {
    Right,
    Left,
}

/// Mirror of `resolveBottomGapAnchorLocalIndex` in indexMapping.ts.
fn resolve_bottom_gap_local(bottom_count: u16, bottom_missing: u16, side: GapSide) -> u16 {
    if bottom_count <= 1 {
        return 0;
    }

    if bottom_missing > 0 {
        let right_side_count = bottom_count / 2;
        return match side {
            GapSide::Right => right_side_count.saturating_sub(1),
            GapSide::Left => bottom_count.min(right_side_count),
        };
    }

    let center_right = (bottom_count.saturating_sub(1)) / 2;
    let center_left = bottom_count.saturating_sub(1).div_ceil(2);
    match side {
        GapSide::Right => center_right,
        GapSide::Left => center_left,
    }
}

/// Rotate the canonical sequence so that `start_index` becomes item[0].
///
/// Mirror of `rotateSequence` in indexMapping.ts.
fn rotate_sequence(mut sequence: Vec<LedSequenceItem>, start_index: usize) -> Vec<LedSequenceItem> {
    if sequence.is_empty() || start_index == 0 {
        return sequence;
    }
    sequence.rotate_left(start_index);
    // Re-index after rotation
    for (i, item) in sequence.iter_mut().enumerate() {
        item.index = i;
    }
    sequence
}

// ---------------------------------------------------------------------------
// Edge-position mapping — (segment, local_index) → normalised screen coords
// ---------------------------------------------------------------------------

/// Where the strip lies around the screen: the edge counts, and the stand gap
/// the bottom LEDs sit either side of. Mirror of `StripShape` in
/// src/features/calibration/model/startPoint.ts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StripShape {
    pub counts: LedSegmentCounts,
    /// LED pitches with no LED in them, mid-bottom (`bottom_missing`).
    pub bottom_missing: u16,
}

impl StripShape {
    pub fn of(config: &LedCalibrationConfig) -> Self {
        Self {
            counts: config.counts.clone(),
            bottom_missing: config.bottom_missing,
        }
    }

    /// The stand gap the bottom really leaves: it needs an LED on each side.
    fn gap(&self) -> u16 {
        if self.counts.bottom >= 2 {
            self.bottom_missing
        } else {
            0
        }
    }

    /// LED pitches along `segment`: its LEDs, and on the bottom the gap too.
    pub fn pitches(&self, segment: LedSegment) -> u16 {
        let count = segment.count(&self.counts);
        match segment {
            LedSegment::Bottom => count + self.gap(),
            _ => count,
        }
    }

    /// The pitch an LED sits at along its edge. The bottom runs right to left,
    /// and those past the right-hand run (`resolve_bottom_gap_local`'s split)
    /// sit beyond the gap.
    pub fn pitch_of(&self, item: &LedSequenceItem) -> u16 {
        let past_gap = item.segment == LedSegment::Bottom
            && self.gap() > 0
            && item.local_index >= self.counts.bottom / 2;
        if past_gap {
            item.local_index + self.gap()
        } else {
            item.local_index
        }
    }

    /// Fractional position along the LED's edge, [0, 1]. A lone LED stands for its whole edge, so
    /// it sits at the middle, where LED Setup draws it — its start corner is another edge's colour.
    pub fn fraction_of(&self, item: &LedSequenceItem) -> f32 {
        let pitches = self.pitches(item.segment);
        let pitch = self.pitch_of(item);
        if pitches <= 1 {
            0.5
        } else if pitch == 0 {
            0.0
        } else {
            pitch as f32 / (pitches - 1) as f32
        }
    }
}

/// Map a `LedSequenceItem` to a normalised screen position `(norm_x, norm_y)`
/// where `(0.0, 0.0)` is top-left and `(1.0, 1.0)` is bottom-right: the edge's
/// pitches spread end to end, so the bottom LEDs sit either side of the stand
/// gap where LED Setup draws them.
///
/// Used by `sample_frame_for_sequence` and the synthetic test-pattern source
/// to derive the pixel-averaging window centre for each LED.
pub fn led_to_screen_pos(item: &LedSequenceItem, shape: &StripShape) -> (f32, f32) {
    let frac = shape.fraction_of(item);

    match item.segment {
        // Top edge: left → right  (y fixed near top)
        LedSegment::Top => (frac, 0.0),
        // Right edge: top → bottom (x fixed near right)
        LedSegment::Right => (1.0, frac),
        // Bottom edge: right → left (y fixed near bottom)
        LedSegment::Bottom => (1.0 - frac, 1.0),
        // Left edge: bottom → top  (x fixed near left)
        LedSegment::Left => (0.0, 1.0 - frac),
    }
}

// ---------------------------------------------------------------------------
// baud-budget helper
// ---------------------------------------------------------------------------

/// 115 200 baud, 8N1 → 11 520 bytes/s on the wire.
pub const SERIAL_LINK_BYTES_PER_SEC: usize = 11_520;

/// Fixed framing overhead of a LumaSync v1 packet, in bytes: 2-byte magic,
/// 1 brightness, 2-byte count LE, 1-byte XOR checksum. Adalight's 6-byte
/// header carries no trailing checksum, so its total matches exactly.
pub const LED_FRAME_HEADER_BYTES: usize = 6;

/// Total on-wire size of one LED frame.
///
/// `bytes_per_pixel` is 3 for WS2812B GRB and 4 for SK6812 RGBW — the chip
/// type changes the budget by a third, so it must never be assumed.
pub fn frame_wire_bytes(total_leds: u16, bytes_per_pixel: usize) -> usize {
    (total_leds as usize) * bytes_per_pixel.max(1) + LED_FRAME_HEADER_BYTES
}

/// Time in ms the serial link needs to physically shift one frame, rounded up.
///
/// This is a hard floor: sending faster than this queues frames against the
/// 500 ms write timeout in `led_output.rs` rather than making the strip
/// brighter or smoother.
pub fn frame_wire_time_ms(total_leds: u16, bytes_per_pixel: usize) -> u64 {
    let bytes = frame_wire_bytes(total_leds, bytes_per_pixel) as u64;
    bytes
        .saturating_mul(1000)
        .div_ceil(SERIAL_LINK_BYTES_PER_SEC as u64)
        .max(1)
}

/// Time the link needs to shift `bytes`, unrounded — what the serial writer
/// paces by. `frame_wire_time_ms` is the same arithmetic rounded up for the
/// worker's millisecond interval.
pub fn wire_duration(bytes: usize) -> std::time::Duration {
    std::time::Duration::from_nanos(
        (bytes as u64).saturating_mul(1_000_000_000) / SERIAL_LINK_BYTES_PER_SEC as u64,
    )
}

/// Frames per second the link can physically carry for this strip.
pub fn link_max_fps(total_leds: u16, bytes_per_pixel: usize) -> f32 {
    SERIAL_LINK_BYTES_PER_SEC as f32 / frame_wire_bytes(total_leds, bytes_per_pixel) as f32
}

/// Derive a frame interval (ms) that fits within the 115 200-baud serial budget.
///
/// Target FPS is clamped to [10, 60]; minimum interval is 16 ms. The 10 fps
/// floor means the result alone does NOT guarantee the budget is met on very
/// long strips — callers must also clamp against `frame_wire_time_ms`.
pub fn derive_base_interval_ms_for(total_leds: u16, bytes_per_pixel: usize) -> u32 {
    let bytes_per_frame = frame_wire_bytes(total_leds, bytes_per_pixel);
    let max_fps = SERIAL_LINK_BYTES_PER_SEC / bytes_per_frame.max(1);
    let target_fps = max_fps.clamp(10, 60);
    let interval = 1000 / target_fps as u32;
    interval.max(16)
}

// ---------------------------------------------------------------------------
// Full pixel-averaging sequencer
// ---------------------------------------------------------------------------

/// Compute the RGB colour for every LED in the sequence by averaging a small
/// pixel window from `frame` at the LED's normalised screen position.
///
/// `window_frac` — fraction of frame dimension used as the half-window; 0.05
/// (5%) is a reasonable default that covers ~32 px on a 640-wide frame.
///
/// The function applies the gamma LUT from `led_output.rs` **externally** —
/// callers should pass the already-gamma-corrected values, or pass raw values
/// and let `encode_led_packet` handle gamma. Here we return raw averaged RGB;
/// gamma is applied at the packet-encode stage.
pub fn sample_frame_for_sequence(
    frame: &crate::commands::ambilight_capture::CapturedFrame,
    sequence: &[LedSequenceItem],
    shape: &StripShape,
    window_frac: f32,
) -> Vec<[u8; 3]> {
    sample_frame_within_insets(
        frame,
        sequence,
        shape,
        window_frac,
        &BlackBorderInsets::default(),
    )
}

/// `sample_frame_for_sequence` over the picture inside the black-border
/// `insets`: LED positions map onto the content rectangle, and no window
/// reaches into the bars, so on letterboxed content the top and bottom LEDs
/// take the picture's edge rather than going dark. Zero insets give exactly
/// the full-frame answer.
pub fn sample_frame_within_insets(
    frame: &crate::commands::ambilight_capture::CapturedFrame,
    sequence: &[LedSequenceItem],
    shape: &StripShape,
    window_frac: f32,
    insets: &BlackBorderInsets,
) -> Vec<[u8; 3]> {
    let w = frame.width as usize;
    let h = frame.height as usize;
    if w == 0 || h == 0 || frame.pixels_rgb.is_empty() {
        return vec![[0, 0, 0]; sequence.len()];
    }
    let (rows, cols) = insets.content_bounds(w, h);
    let (content_w, content_h) = (cols.len(), rows.len());

    let half_w = ((content_w as f32 * window_frac) / 2.0).max(1.0) as usize;
    let half_h = ((content_h as f32 * window_frac) / 2.0).max(1.0) as usize;
    // Stride 4 left ~24 samples per LED at 640×360 (half the window is off-frame
    // on an edge LED); that noise floor read as "sharp". Stride 2 is ~100.
    const STEP: usize = 2;

    sequence
        .iter()
        .map(|item| {
            let (nx, ny) = led_to_screen_pos(item, shape);
            let cx = cols.start + (nx * (content_w as f32 - 1.0)).round() as usize;
            let cy = rows.start + (ny * (content_h as f32 - 1.0)).round() as usize;

            let row_start = cy.saturating_sub(half_h).max(rows.start);
            let row_end = (cy + half_h + 1).min(rows.end);
            let col_start = cx.saturating_sub(half_w).max(cols.start);
            let col_end = (cx + half_w + 1).min(cols.end);

            let mut sum_r = 0u32;
            let mut sum_g = 0u32;
            let mut sum_b = 0u32;
            let mut count = 0u32;

            let mut row = row_start;
            while row < row_end {
                let mut col = col_start;
                while col < col_end {
                    if let Some(px) = frame.pixels_rgb.get(row * w + col) {
                        sum_r += px[0] as u32;
                        sum_g += px[1] as u32;
                        sum_b += px[2] as u32;
                        count += 1;
                    }
                    col += STEP;
                }
                row += STEP;
            }

            std::num::NonZeroU32::new(count).map_or([0, 0, 0], |nz| {
                let n = nz.get();
                [(sum_r / n) as u8, (sum_g / n) as u8, (sum_b / n) as u8]
            })
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::ambilight_capture::CapturedFrame;

    fn simple_config(top: u16, right: u16, bottom: u16, left: u16) -> LedCalibrationConfig {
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

    // Test 1: deterministic output — fixed config → fixed ordering
    #[test]
    fn build_led_sequence_is_deterministic() {
        let config = simple_config(4, 3, 4, 3);
        let seq1 = build_led_sequence(&config);
        let seq2 = build_led_sequence(&config);
        assert_eq!(seq1, seq2);
        assert_eq!(seq1.len(), 14);
    }

    // Test 2: top-start cw vs top-end ccw → first LED and segment ordering correct
    #[test]
    fn cw_top_start_first_led_is_top_segment() {
        let config = simple_config(4, 3, 4, 3);
        let seq = build_led_sequence(&config);
        assert_eq!(seq[0].segment, LedSegment::Top);
        assert_eq!(seq[0].local_index, 0);
    }

    #[test]
    fn ccw_top_start_reverses_tail() {
        let mut config = simple_config(4, 3, 4, 3);
        config.direction = "ccw".to_string();
        let seq = build_led_sequence(&config);
        // item[0] same anchor; item[1] should be last of left (since ccw reverses after anchor)
        assert_eq!(seq[0].segment, LedSegment::Top);
        assert_eq!(seq[0].local_index, 0);
        // After reversal item[1] comes from left edge (the element before anchor in canonical)
        assert_eq!(seq[1].segment, LedSegment::Left);
    }

    // Test 3: bottomMissing with gap anchors
    /// The user's layout: 16 bottom LEDs either side of a 3-pitch stand. The
    /// two LEDs beside the stand are the gap's width apart, and the bottom's
    /// ends stay at the corners, as LED Setup draws them.
    #[test]
    fn bottom_leds_sit_either_side_of_the_stand_gap() {
        let shape = StripShape {
            counts: LedSegmentCounts {
                top: 16,
                right: 14,
                bottom: 16,
                left: 14,
            },
            bottom_missing: 3,
        };
        let at = |local_index| {
            led_to_screen_pos(
                &LedSequenceItem {
                    index: 0,
                    segment: LedSegment::Bottom,
                    local_index,
                },
                &shape,
            )
            .0
        };
        let pitch = 1.0 / 18.0;
        assert!(
            (at(0) - 1.0).abs() < 1e-6,
            "the right end stays at the corner"
        );
        assert!(at(15).abs() < 1e-6, "the left end stays at the corner");
        assert!((at(6) - at(7) - pitch).abs() < 1e-6);
        assert!(
            (at(7) - at(8) - 4.0 * pitch).abs() < 1e-6,
            "the stand's three pitches lie between the right run and the left"
        );
    }

    #[test]
    fn bottom_missing_gap_anchor_skips_center() {
        // 80 bottom LEDs, 20 bottomMissing
        // right_side_count = 80 / 2 = 40
        // gap-right local_index = 40 - 1 = 39
        let config = LedCalibrationConfig {
            template_id: None,
            counts: LedSegmentCounts {
                top: 0,
                right: 0,
                bottom: 80,
                left: 0,
            },
            bottom_missing: 20,
            corner_ownership: "horizontal".to_string(),
            visual_preset: "subtle".to_string(),
            start_anchor: "bottom-gap-right".to_string(),
            start_local_index: None,
            direction: "cw".to_string(),
            total_leds: 80,
        };
        let seq = build_led_sequence(&config);
        assert_eq!(seq[0].segment, LedSegment::Bottom);
        assert_eq!(seq[0].local_index, 39);
    }

    #[test]
    fn bottom_gap_left_anchor_starts_after_center() {
        // 80 bottom LEDs, 20 bottomMissing
        // right_side_count = 40; gap-left = 80.min(40) = 40
        let config = LedCalibrationConfig {
            template_id: None,
            counts: LedSegmentCounts {
                top: 0,
                right: 0,
                bottom: 80,
                left: 0,
            },
            bottom_missing: 20,
            corner_ownership: "horizontal".to_string(),
            visual_preset: "subtle".to_string(),
            start_anchor: "bottom-gap-left".to_string(),
            start_local_index: None,
            direction: "cw".to_string(),
            total_leds: 80,
        };
        let seq = build_led_sequence(&config);
        assert_eq!(seq[0].segment, LedSegment::Bottom);
        assert_eq!(seq[0].local_index, 40);
    }

    // Test 4: derive_base_interval_ms
    #[test]
    fn derive_base_interval_ms_60_leds() {
        // 60 × 3 + 6 = 186 bytes; max_fps = 11520 / 186 = 61 → clamp 60 → 16ms
        assert_eq!(derive_base_interval_ms_for(60, 3), 16);
    }

    #[test]
    fn derive_base_interval_ms_100_leds() {
        // 100 × 3 + 6 = 306; max_fps = 11520 / 306 = 37; 1000/37 = 27ms
        assert_eq!(derive_base_interval_ms_for(100, 3), 27);
    }

    #[test]
    fn derive_base_interval_ms_200_leds() {
        // 200 × 3 + 6 = 606; max_fps = 11520 / 606 = 19; 1000/19 = 52ms
        assert_eq!(derive_base_interval_ms_for(200, 3), 52);
    }

    #[test]
    fn derive_base_interval_ms_clamps_slow_strips() {
        // very many LEDs → would be < 10 fps → min 10 fps → 100ms
        let interval = derive_base_interval_ms_for(4000, 3);
        assert_eq!(interval, 100); // 1000 / 10 = 100
    }

    // Test 4b: baud-budget wire arithmetic
    #[test]
    fn frame_wire_bytes_counts_header_for_both_chip_widths() {
        // LumaSync v1: 2 magic + 1 brightness + 2 count LE + payload + 1 XOR.
        assert_eq!(frame_wire_bytes(60, 3), 186);
        assert_eq!(frame_wire_bytes(60, 4), 246);
        assert_eq!(frame_wire_bytes(0, 3), LED_FRAME_HEADER_BYTES);
    }

    #[test]
    fn frame_wire_time_rounds_up_never_under_reporting_the_link() {
        // 186 bytes / 11520 B/s = 16.15 ms → 17 ms. Rounding DOWN to 16 would
        // reintroduce the exact overrun this helper exists to prevent.
        assert_eq!(frame_wire_time_ms(60, 3), 17);
        // 606 / 11520 = 52.6 ms → 53 ms
        assert_eq!(frame_wire_time_ms(200, 3), 53);
        // A zero-LED strip still costs the header; never returns 0.
        assert_eq!(frame_wire_time_ms(0, 3), 1);
    }

    /// A 164-LED strip runs at 23 fps and that is the wire, not the software.
    ///
    /// This number has been read as a pipeline shortfall more than once, and
    /// the proposed fixes — moving the sink write off the capture thread,
    /// splitting the frame across two channels — were aimed at a bottleneck
    /// that is not there. `164 * 3 + 6 = 498` bytes against 11 520 B/s is
    /// 23.1 fps exactly. The link is full. Nothing above it is slow.
    ///
    /// Raising it means raising the baud rate, which is a firmware contract
    /// and not a constant to edit: every device on the allowlist would have to
    /// agree, and the Adalight profile is pinned at 115 200 by its own
    /// convention. If this assertion ever fails, that negotiation happened —
    /// update the number, do not delete the test.
    #[test]
    fn a_164_led_strip_is_capped_by_the_link_at_23_fps() {
        assert_eq!(frame_wire_bytes(164, 3), 498);
        let ceiling = link_max_fps(164, 3);
        assert!(
            (23.0..24.0).contains(&ceiling),
            "expected the 115 200-baud ceiling near 23 fps, got {ceiling}"
        );
    }

    #[test]
    fn rgbw_costs_a_third_more_wire_time_than_grb() {
        let grb = frame_wire_time_ms(100, 3);
        let rgbw = frame_wire_time_ms(100, 4);
        assert_eq!(grb, 27); // 306 / 11520 = 26.6 → 27
        assert_eq!(rgbw, 36); // 406 / 11520 = 35.2 → 36
        assert!(rgbw > grb, "RGBW must never be budgeted as if it were GRB");
    }

    #[test]
    fn derive_base_interval_is_chip_aware() {
        // SK6812 RGBW at the same LED count must ask for a slower rate.
        assert!(derive_base_interval_ms_for(100, 4) > derive_base_interval_ms_for(100, 3));
    }

    #[test]
    fn derive_base_interval_alone_understates_long_strips() {
        // Documents WHY the worker clamps against frame_wire_time_ms: the
        // 10 fps floor caps the derived interval at 100 ms while a 4000-LED
        // strip physically needs ~1.04 s per frame.
        assert_eq!(derive_base_interval_ms_for(4000, 3), 100);
        assert_eq!(frame_wire_time_ms(4000, 3), 1043);
    }

    #[test]
    fn link_max_fps_matches_the_wire_budget() {
        // 11520 / 186 = 61.9 fps for a 60-LED GRB strip.
        let fps = link_max_fps(60, 3);
        assert!((fps - 61.94).abs() < 0.05, "unexpected fps ceiling: {fps}");
        // RGBW at the same count drops the ceiling below 50 fps.
        assert!(link_max_fps(60, 4) < 50.0);
    }

    // Test 5: sample_frame_for_sequence — deterministic pixel averaging
    #[test]
    fn sample_frame_for_sequence_deterministic() {
        // 4×4 frame: top-left quadrant red, top-right green, bottom-left blue, bottom-right white
        let mut pixels = Vec::with_capacity(16);
        for row in 0..4usize {
            for col in 0..4usize {
                let px = match (row < 2, col < 2) {
                    (true, true) => [200_u8, 0, 0],    // red
                    (true, false) => [0, 200, 0],      // green
                    (false, true) => [0, 0, 200],      // blue
                    (false, false) => [200, 200, 200], // white
                };
                pixels.push(px);
            }
        }
        let frame = CapturedFrame::new(4, 4, pixels);

        // 1 top LED + 1 right LED
        let config = LedCalibrationConfig {
            template_id: None,
            counts: LedSegmentCounts {
                top: 1,
                right: 1,
                bottom: 0,
                left: 0,
            },
            bottom_missing: 0,
            corner_ownership: "horizontal".to_string(),
            visual_preset: "subtle".to_string(),
            start_anchor: "top-start".to_string(),
            start_local_index: None,
            direction: "cw".to_string(),
            total_leds: 2,
        };
        let seq = build_led_sequence(&config);
        let colors1 = sample_frame_for_sequence(&frame, &seq, &StripShape::of(&config), 0.3);
        let colors2 = sample_frame_for_sequence(&frame, &seq, &StripShape::of(&config), 0.3);
        assert_eq!(colors1, colors2, "sampling must be deterministic");
        assert_eq!(colors1.len(), 2);
    }

    // Test 6: LED index ordering is contiguous 0..N
    #[test]
    fn sequence_indices_are_contiguous() {
        let config = simple_config(10, 6, 10, 6);
        let seq = build_led_sequence(&config);
        for (i, item) in seq.iter().enumerate() {
            assert_eq!(item.index, i, "index must be contiguous");
        }
    }

    // ---------------------------------------------------------------------
    // Shared geometry fixture — also read by the twin overlay's vitest suite
    // (src/features/preview/__tests__/ledScreenGeometry.test.ts), so strip
    // order and sampling position cannot drift between Rust and TS.
    // ---------------------------------------------------------------------

    const GOLDEN_GEOMETRY_PATH: &str =
        "../src/features/preview/__tests__/ledScreenGeometry.golden.json";
    const GOLDEN_GEOMETRY: &str =
        include_str!("../../../src/features/preview/__tests__/ledScreenGeometry.golden.json");

    #[derive(Deserialize)]
    struct GoldenGeometry {
        cases: Vec<GoldenCase>,
    }

    #[derive(Deserialize)]
    struct GoldenCase {
        name: String,
        config: LedCalibrationConfig,
        leds: Vec<(String, u16, f32, f32)>,
    }

    fn segment_key(segment: LedSegment) -> &'static str {
        match segment {
            LedSegment::Top => "top",
            LedSegment::Right => "right",
            LedSegment::Bottom => "bottom",
            LedSegment::Left => "left",
        }
    }

    const ANCHORS: [&str; 10] = [
        "top-start",
        "top-end",
        "right-start",
        "right-end",
        "bottom-start",
        "bottom-end",
        "bottom-gap-right",
        "bottom-gap-left",
        "left-start",
        "left-end",
    ];

    fn golden_config(
        (top, right, bottom, left): (u16, u16, u16, u16),
        bottom_missing: u16,
        start_anchor: &str,
        direction: &str,
    ) -> LedCalibrationConfig {
        LedCalibrationConfig {
            template_id: None,
            counts: LedSegmentCounts {
                top,
                right,
                bottom,
                left,
            },
            bottom_missing,
            corner_ownership: "horizontal".to_string(),
            visual_preset: "subtle".to_string(),
            start_anchor: start_anchor.to_string(),
            start_local_index: None,
            direction: direction.to_string(),
            total_leds: top + right + bottom + left,
        }
    }

    /// Every anchor both ways on an uneven strip with a bottom gap, the
    /// non-gap anchors on an uneven strip without one, then the degenerate
    /// shapes: one-LED edges, an empty edge, an odd bottom around a gap, and
    /// the worker's one-LED fallback.
    fn golden_configs() -> Vec<(String, LedCalibrationConfig)> {
        let mut configs = Vec::new();
        for direction in ["cw", "ccw"] {
            for anchor in ANCHORS {
                configs.push((
                    format!("gap 9/5/8-3/4 {anchor} {direction}"),
                    golden_config((9, 5, 8, 4), 3, anchor, direction),
                ));
            }
            for anchor in ANCHORS.iter().filter(|anchor| !anchor.contains("gap")) {
                configs.push((
                    format!("uneven 7/3/6/5 {anchor} {direction}"),
                    golden_config((7, 3, 6, 5), 0, anchor, direction),
                ));
            }
        }
        configs.extend([
            (
                "one-LED sides 4/1/3/1 top-start cw".to_string(),
                golden_config((4, 1, 3, 1), 0, "top-start", "cw"),
            ),
            (
                "no left edge 5/3/5/0 right-end ccw".to_string(),
                golden_config((5, 3, 5, 0), 0, "right-end", "ccw"),
            ),
            (
                "odd bottom gap 6/4/7-2/4 bottom-gap-left ccw".to_string(),
                golden_config((6, 4, 7, 4), 2, "bottom-gap-left", "ccw"),
            ),
            (
                "worker fallback 1/0/0/0 top-start cw".to_string(),
                golden_config((1, 0, 0, 0), 0, "top-start", "cw"),
            ),
            (
                "gap wider than the bottom 6/4/4-10/4 bottom-gap-left cw".to_string(),
                golden_config((6, 4, 4, 4), 10, "bottom-gap-left", "cw"),
            ),
        ]);
        for direction in ["cw", "ccw"] {
            for (anchor, local) in [
                ("top-start", 3),
                ("right-start", 2),
                ("bottom-start", 3),
                ("left-end", 2),
            ] {
                configs.push((
                    format!("mid-edge 7/5/8-2/5 {anchor}@{local} {direction}"),
                    with_start_local(golden_config((7, 5, 8, 5), 2, anchor, direction), local),
                ));
            }
        }
        configs.extend([
            (
                "local index past the edge 7/3/6/5 top-start@40 cw".to_string(),
                with_start_local(golden_config((7, 3, 6, 5), 0, "top-start", "cw"), 40),
            ),
            (
                "local index wins over a gap anchor 9/5/8-3/4 bottom-gap-right@1 ccw".to_string(),
                with_start_local(golden_config((9, 5, 8, 4), 3, "bottom-gap-right", "ccw"), 1),
            ),
        ]);
        configs
    }

    fn with_start_local(config: LedCalibrationConfig, local: u16) -> LedCalibrationConfig {
        LedCalibrationConfig {
            start_local_index: Some(local),
            ..config
        }
    }

    fn rust_geometry(config: &LedCalibrationConfig) -> Vec<(&'static str, u16, f32, f32)> {
        build_led_sequence(config)
            .iter()
            .map(|item| {
                let (x, y) = led_to_screen_pos(item, &StripShape::of(config));
                (segment_key(item.segment), item.local_index, x, y)
            })
            .collect()
    }

    #[test]
    fn led_screen_geometry_matches_the_shared_golden_fixture() {
        let golden: GoldenGeometry =
            serde_json::from_str(GOLDEN_GEOMETRY).expect("golden geometry parses");
        let names: Vec<String> = golden.cases.iter().map(|case| case.name.clone()).collect();
        let expected: Vec<String> = golden_configs().into_iter().map(|(name, _)| name).collect();
        assert_eq!(
            names, expected,
            "the fixture's cases drifted from golden_configs(); regenerate it"
        );
        for case in &golden.cases {
            let actual = rust_geometry(&case.config);
            assert_eq!(actual.len(), case.leds.len(), "{}: LED count", case.name);
            for (index, (got, want)) in actual.iter().zip(&case.leds).enumerate() {
                let (segment, local, x, y) = want;
                assert!(
                    got.0 == segment
                        && got.1 == *local
                        && (got.2 - x).abs() < 1e-5
                        && (got.3 - y).abs() < 1e-5,
                    "{}: strip LED #{index} is {got:?}, the fixture says {want:?}",
                    case.name
                );
            }
        }
    }

    /// Regenerates the fixture from the Rust geometry. Run only when the
    /// geometry changes on purpose, then bring the TS side along:
    /// `cargo test --lib write_led_screen_geometry_golden -- --ignored`
    #[test]
    #[ignore = "writes the shared golden fixture"]
    fn write_led_screen_geometry_golden() {
        let round = |v: f32| ((f64::from(v) * 1e6).round() / 1e6).to_string();
        let mut out = String::from(concat!(
            "{\n  \"description\": \"Strip order and sampling position of every LED, from ",
            "build_led_sequence + led_to_screen_pos. Generated by write_led_screen_geometry_golden ",
            "in src-tauri/src/commands/led_calibration.rs; read by that file's tests and by ",
            "ledScreenGeometry.test.ts. Each LED is [segment, localIndex, x, y], normalized ",
            "with (0, 0) at the top-left.\",\n  \"cases\": [\n",
        ));
        let configs = golden_configs();
        for (n, (name, config)) in configs.iter().enumerate() {
            out.push_str(&format!(
                "    {{\n      \"name\": {},\n      \"config\": {},\n      \"leds\": [\n",
                serde_json::to_string(name).expect("name"),
                serde_json::to_string(config).expect("config"),
            ));
            let leds = rust_geometry(config);
            for (i, (segment, local, x, y)) in leds.iter().enumerate() {
                let comma = if i + 1 < leds.len() { "," } else { "" };
                out.push_str(&format!(
                    "        [\"{segment}\", {local}, {}, {}]{comma}\n",
                    round(*x),
                    round(*y),
                ));
            }
            let comma = if n + 1 < configs.len() { "," } else { "" };
            out.push_str(&format!("      ]\n    }}{comma}\n"));
        }
        out.push_str("  ]\n}\n");
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(GOLDEN_GEOMETRY_PATH);
        std::fs::write(path, out).expect("write golden geometry");
    }
}
