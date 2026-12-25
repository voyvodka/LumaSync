//! The CPU-side reduction Windows and Linux share: a whole native frame in,
//! the small one the worker reads out.

#[cfg(any(target_os = "windows", target_os = "linux", test))]
use std::sync::Arc;
#[cfg(any(target_os = "windows", target_os = "linux", test))]
use std::time::Instant;

#[cfg(any(target_os = "windows", target_os = "linux", test))]
use super::CapturedFrame;

/// Longest capture edge after downscale, shared by all three capture paths —
/// a per-path duplicate drifts silently. The `cfg` still names the platforms
/// that downscale, so an unsupported-platform build does not carry it.
/// See docs/architecture/capture-and-pipeline.md.
#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
pub(super) const MAX_CAPTURE_DIM: u32 = 640;

/// The edge of the cells that become one pixel each, which brings the longest edge under
/// [`MAX_CAPTURE_DIM`]. Clamps to 1, so a display already under the cap is
/// copied through unchanged.
///
/// Windows and Linux both receive a whole native frame. Linux reduces it here, and Windows does
/// where the graphics card cannot; macOS asks ScreenCaptureKit for the smaller frame instead and
/// never calls this.
#[cfg(any(target_os = "windows", target_os = "linux", test))]
fn downscale_stride(width: u32, height: u32) -> usize {
    (width.max(height) / MAX_CAPTURE_DIM).max(1) as usize
}

/// Dimensions a `width`×`height` frame collapses to under `stride`.
#[cfg(any(target_os = "windows", target_os = "linux", test))]
fn downscaled_dimensions(width: u32, height: u32, stride: usize) -> (u32, u32) {
    (
        (width as usize).div_ceil(stride) as u32,
        (height as usize).div_ceil(stride) as u32,
    )
}

/// Once per source size, not per frame.
#[cfg(any(target_os = "windows", target_os = "linux", test))]
fn downscale_log_due(
    last: &mut Option<(u32, u32)>,
    width: u32,
    height: u32,
    stride: usize,
) -> bool {
    let size = (stride > 1).then_some((width, height));
    let due = size.is_some() && size != *last;
    *last = size;
    due
}

/// Whether a failed grab says something else than the last one the log was told of. A monitor that is
/// gone fails every grab, up to thirty a second, and the worker counts those itself. A good grab in
/// between does not make the same words news, or one that fails every other time would flood it too.
#[cfg(any(target_os = "linux", test))]
pub(super) fn grab_failure_log_due(told: &mut Option<String>, error: &str) -> bool {
    let due = told.as_deref() != Some(error);
    if due {
        *told = Some(error.to_owned());
    }
    due
}

/// A native picture as it lies in memory: four bytes a pixel, and each row `pitch` bytes after the one
/// before, which a driver may make longer than the row.
#[cfg(any(target_os = "windows", target_os = "linux", test))]
#[derive(Clone, Copy)]
pub(super) struct NativePicture<'a> {
    pub(super) bytes: &'a [u8],
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) pitch: usize,
    /// Blue, green, red, as an X server has it. Else red first: `xcap` delivers that, and Windows
    /// capture is asked for it (`ColorFormat::Rgba8`).
    pub(super) blue_first: bool,
}

#[cfg(any(target_os = "windows", target_os = "linux", test))]
impl NativePicture<'_> {
    /// Whether every row is there, which is what makes `shrink_rgb` total.
    fn is_whole(&self) -> bool {
        let row = (self.width as usize).saturating_mul(4);
        let rows = self.height as usize;
        rows > 0
            && row > 0
            && self.pitch >= row
            && self.bytes.len() >= self.pitch.saturating_mul(rows - 1).saturating_add(row)
    }
}

/// The pixels read of a cell of `stride` by `stride`, on each axis: two, about half a cell apart. Their
/// distance is odd, or a pattern that alternates by the pixel would be met on one colour only.
#[cfg(any(target_os = "windows", target_os = "linux", test))]
fn taps(stride: usize) -> (usize, usize) {
    let apart = (stride / 2) | 1;
    let first = (stride - 1).saturating_sub(apart) / 2;
    (first, first + apart)
}

/// Codes to light and back. Light is counted so that four pixels add up to at most `LIGHT_SUM`.
#[cfg(any(target_os = "windows", target_os = "linux", test))]
struct LightTables {
    of_code: [u16; 256],
    code_of: [u8; LIGHT_LEVELS + 1],
}

#[cfg(any(target_os = "windows", target_os = "linux", test))]
const LIGHT_LEVELS: usize = 4096;
#[cfg(any(target_os = "windows", target_os = "linux", test))]
const LIGHT_SUM: usize = LIGHT_LEVELS * 8;

#[cfg(any(target_os = "windows", target_os = "linux", test))]
static LIGHT: std::sync::LazyLock<LightTables> = std::sync::LazyLock::new(|| LightTables {
    of_code: std::array::from_fn(|code| {
        let code = code as f32 / 255.0;
        let light = if code <= 0.04045 {
            code / 12.92
        } else {
            ((code + 0.055) / 1.055).powf(2.4)
        };
        (light * (LIGHT_SUM / 4) as f32).round() as u16
    }),
    code_of: std::array::from_fn(|level| {
        let light = level as f32 / LIGHT_LEVELS as f32;
        let code = if light <= 0.003_130_8 {
            light * 12.92
        } else {
            1.055 * light.powf(1.0 / 2.4) - 0.055
        };
        (code * 255.0).round() as u8
    }),
});

/// One pixel for each cell of `stride` by `stride`: the light of four of its pixels, averaged. A
/// single pixel would flicker wherever fine detail moves under it.
#[cfg(any(target_os = "windows", target_os = "linux", test))]
fn shrink_rgb(picture: &NativePicture, stride: usize, pixels_rgb: &mut Vec<[u8; 3]>) {
    let row_bytes = picture.width as usize * 4;
    let rows = picture.height as usize;
    let row = |at: usize| {
        let start = at.min(rows - 1) * picture.pitch;
        picture.bytes[start..start + row_bytes].as_chunks::<4>().0
    };
    let order = if picture.blue_first {
        [2, 1, 0]
    } else {
        [0, 1, 2]
    };
    pixels_rgb.clear();
    if stride == 1 {
        for at in 0..rows {
            pixels_rgb.extend(
                row(at)
                    .iter()
                    .map(|pixel| order.map(|channel| pixel[channel])),
            );
        }
        return;
    }
    let LightTables { of_code, code_of } = &*LIGHT;
    let (first, second) = taps(stride);
    let last = picture.width as usize - 1;
    for top in (0..rows).step_by(stride) {
        let (upper, lower) = (row(top + first), row(top + second));
        pixels_rgb.extend((0..=last).step_by(stride).map(|left| {
            let (near, far) = ((left + first).min(last), (left + second).min(last));
            let four = [upper[near], upper[far], lower[near], lower[far]];
            order.map(|channel| {
                let light: usize = four
                    .iter()
                    .map(|pixel| usize::from(of_code[usize::from(pixel[channel])]))
                    .sum();
                code_of[(light + LIGHT_SUM / LIGHT_LEVELS / 2) * LIGHT_LEVELS / LIGHT_SUM]
            })
        }));
    }
}

/// As many as are ever out at once: the one in the slot, the one the worker analyses, the one it
/// held before that, and the one being filled.
#[cfg(any(target_os = "windows", target_os = "linux", test))]
const KEPT_BLOCKS: usize = 4;

/// Makes whole native pictures into the small frames the worker reads, one capture's after another.
#[cfg(any(target_os = "windows", target_os = "linux", test))]
#[derive(Default)]
pub(super) struct Reducer {
    /// The source size the reduction was last logged for.
    logged: Option<(u32, u32)>,
    /// The frames handed out. One that nobody else holds any more is filled again: a small frame is
    /// 0.7 MB.
    blocks: Vec<Arc<CapturedFrame>>,
}

#[cfg(any(target_os = "windows", target_os = "linux", test))]
impl Reducer {
    /// `captured_at` is when the screen looked like `picture`.
    pub(super) fn reduce(
        &mut self,
        picture: &NativePicture,
        captured_at: Instant,
    ) -> Result<Arc<CapturedFrame>, &'static str> {
        if !picture.is_whole() {
            return Err("AMBILIGHT_CAPTURE_PIXEL_BUFFER_INVALID");
        }
        let NativePicture { width, height, .. } = *picture;
        let stride = downscale_stride(width, height);
        let (out_w, out_h) = downscaled_dimensions(width, height, stride);
        if downscale_log_due(&mut self.logged, width, height, stride) {
            log::debug!(
                "[ambilight-capture/{}] downscale active: src={width}x{height} stride={stride} → ~{out_w}x{out_h}",
                std::env::consts::OS,
            );
        }

        Ok(self.filled((out_w, out_h), captured_at, |pixels_rgb| {
            shrink_rgb(picture, stride, pixels_rgb);
        }))
    }

    /// A small frame of `size` with what `fill` writes, in a block that is free again.
    pub(super) fn filled(
        &mut self,
        size: (u32, u32),
        captured_at: Instant,
        fill: impl FnOnce(&mut Vec<[u8; 3]>),
    ) -> Arc<CapturedFrame> {
        for block in &mut self.blocks {
            if let Some(frame) = Arc::get_mut(block) {
                (frame.width, frame.height) = size;
                fill(&mut frame.pixels_rgb);
                frame.held = false;
                frame.restamp();
                frame.captured_at = captured_at;
                return Arc::clone(block);
            }
        }
        let mut pixels_rgb = Vec::with_capacity(size.0 as usize * size.1 as usize);
        fill(&mut pixels_rgb);
        let mut frame = CapturedFrame::new(size.0, size.1, pixels_rgb);
        frame.captured_at = captured_at;
        let frame = Arc::new(frame);
        if self.blocks.len() < KEPT_BLOCKS {
            self.blocks.push(Arc::clone(&frame));
        }
        frame
    }
}

#[cfg(test)]
mod tests {
    use super::super::LatestFrame;
    use super::*;

    // ------------------------------------------------------------------
    // CPU-side downscale shared by the Windows and Linux capture paths
    // ------------------------------------------------------------------

    /// Synthetic tightly-packed 4-byte-per-pixel buffer where every pixel
    /// encodes its own `(x, y)` so a subsample can be checked positionally.
    fn coordinate_buffer(width: usize, height: usize) -> Vec<u8> {
        let mut buffer = Vec::with_capacity(width * height * 4);
        for y in 0..height {
            for x in 0..width {
                buffer.extend_from_slice(&[x as u8, y as u8, 200, 255]);
            }
        }
        buffer
    }

    fn packed(bytes: &[u8], width: usize, height: usize) -> NativePicture<'_> {
        NativePicture {
            bytes,
            width: width as u32,
            height: height as u32,
            pitch: width * 4,
            blue_first: false,
        }
    }

    fn shrunk(picture: &NativePicture, stride: usize) -> Vec<[u8; 3]> {
        let mut pixels = vec![[9; 3]; 2];
        shrink_rgb(picture, stride, &mut pixels);
        pixels
    }

    /// Every pixel of a `cell`-sized square alike, and saying which square it is.
    fn cell_buffer(width: usize, height: usize, cell: usize) -> Vec<u8> {
        let mut buffer = Vec::with_capacity(width * height * 4);
        for y in 0..height {
            for x in 0..width {
                buffer.extend_from_slice(&[(x / cell) as u8, (y / cell) as u8, 200, 255]);
            }
        }
        buffer
    }

    #[test]
    fn downscale_stride_clamps_to_one_for_displays_under_the_cap() {
        assert_eq!(downscale_stride(640, 480), 1);
        assert_eq!(downscale_stride(500, 400), 1);
        assert_eq!(downscale_stride(1024, 768), 1);
    }

    #[test]
    fn downscale_stride_scales_with_the_longest_edge() {
        assert_eq!(downscale_stride(3840, 2160), 6);
        assert_eq!(downscale_stride(2560, 1080), 4);
        // Portrait: the longest edge drives the stride regardless of axis.
        assert_eq!(downscale_stride(1080, 3840), 6);
    }

    #[test]
    fn downscale_log_is_due_once_per_source_size() {
        let mut last = None;
        let mut due = |w, h| downscale_log_due(&mut last, w, h, downscale_stride(w, h));
        assert!(due(1920, 1080));
        assert!(
            !due(1920, 1080),
            "a second frame of the same size logs nothing"
        );
        assert!(due(3840, 2160), "a resolution change logs again");
        assert!(!due(640, 480), "a frame under the cap is not downscaled");
        assert!(due(3840, 2160), "coming back over the cap logs again");
    }

    #[test]
    fn a_grab_that_goes_on_failing_is_told_once_and_for_another_reason_again() {
        let mut told = None;
        let logged = (0..3_000)
            .filter(|_| grab_failure_log_due(&mut told, "the monitor is gone"))
            .count();
        assert_eq!(logged, 1);
        assert!(grab_failure_log_due(&mut told, "the connection is closed"));
        assert!(!grab_failure_log_due(&mut told, "the connection is closed"));
    }

    #[test]
    fn downscaled_dimensions_round_up_on_non_square_frames() {
        assert_eq!(downscaled_dimensions(3840, 2160, 6), (640, 360));
        assert_eq!(downscaled_dimensions(2560, 1080, 4), (640, 270));
        // 2000 / 3 and 700 / 3 both have remainders — neither may truncate,
        // or the reported dimensions stop matching the emitted pixel count.
        assert_eq!(downscaled_dimensions(2000, 700, 3), (667, 234));
        assert_eq!(downscaled_dimensions(1024, 768, 1), (1024, 768));
    }

    #[test]
    fn a_picture_that_is_not_shrunk_only_loses_its_fourth_byte() {
        let width = 5;
        let height = 3;
        let buffer = coordinate_buffer(width, height);

        let pixels = shrunk(&packed(&buffer, width, height), 1);

        assert_eq!(pixels.len(), width * height);
        assert_eq!(pixels[0], [0, 0, 200]);
        assert_eq!(pixels[width * height - 1], [4, 2, 200]);
    }

    /// Sizes that do not divide are in it: a truncated edge would leave the frame narrower than the
    /// pixels it carries, and every row after the first would slip.
    #[test]
    fn a_small_pixel_is_read_from_its_own_cell_at_every_stride_and_edge() {
        for stride in 2..=12 {
            for (width, height) in [(stride * 5, stride * 3), (stride * 5 + 1, stride * 3 - 1)] {
                let buffer = cell_buffer(width, height, stride);
                let pixels = shrunk(&packed(&buffer, width, height), stride);
                let (out_w, out_h) = downscaled_dimensions(width as u32, height as u32, stride);
                let expected: Vec<[u8; 3]> = (0..out_h)
                    .flat_map(|y| (0..out_w).map(move |x| [x as u8, y as u8, 200]))
                    .collect();
                assert_eq!(pixels, expected, "{width}x{height} by {stride}");
            }
        }
    }

    #[test]
    fn a_flat_picture_keeps_its_code_through_light_and_back() {
        for code in 0..=255 {
            let buffer = [code, 255 - code, code, 255].repeat(6 * 6);
            assert_eq!(
                shrunk(&packed(&buffer, 6, 6), 3),
                vec![[code, 255 - code, code]; 4]
            );
        }
    }

    /// Half of the light of white is code 188. An average of the codes gives 128, and one pixel of
    /// each cell gives black or white.
    #[test]
    fn a_checkerboard_reads_as_half_its_light_at_every_stride() {
        for stride in 2..=12 {
            let (width, height) = (stride * 8, stride * 4);
            for odd in 0..2 {
                let buffer: Vec<u8> = (0..width * height)
                    .flat_map(|at| [((at / width + at % width + odd) % 2) as u8 * 255; 4])
                    .collect();
                for [r, g, b] in shrunk(&packed(&buffer, width, height), stride) {
                    assert!(
                        (186..=188).contains(&r) && r == g && g == b,
                        "stride {stride}: {r}"
                    );
                }
            }
        }
    }

    #[test]
    fn a_4k_frame_collapses_below_the_capture_cap() {
        let (dst_w, dst_h) = downscaled_dimensions(3840, 2160, downscale_stride(3840, 2160));
        assert!(dst_w.max(dst_h) <= MAX_CAPTURE_DIM);
    }

    #[test]
    fn a_native_rgba_frame_comes_out_reduced_with_its_channels_in_order() {
        let mut reducer = Reducer::default();
        let mut raw = [10, 20, 30, 255].repeat(1280 * 720);
        // Rows a driver appends past the picture are not part of it.
        raw.extend_from_slice(&[99; 64]);

        let frame = reducer
            .reduce(&packed(&raw, 1280, 720), Instant::now())
            .expect("frame");

        assert_eq!((frame.width, frame.height), (640, 360));
        assert_eq!(frame.pixels_rgb, vec![[10, 20, 30]; 640 * 360]);
        assert_eq!(reducer.logged, Some((1280, 720)));
    }

    #[test]
    fn a_picture_with_blue_first_comes_out_with_red_first() {
        for side in [2, 1280] {
            let raw = [30, 20, 10, 0].repeat(side * side);
            let picture = NativePicture {
                blue_first: true,
                ..packed(&raw, side, side)
            };
            let frame = Reducer::default().reduce(&picture, Instant::now());
            assert_eq!(frame.expect("frame").pixels_rgb[0], [10, 20, 30]);
        }
    }

    #[test]
    fn a_buffer_shorter_than_its_frame_is_refused() {
        let refused = |bytes: &[u8], pitch| {
            let picture = NativePicture {
                bytes,
                width: 2,
                height: 2,
                pitch,
                blue_first: false,
            };
            Reducer::default().reduce(&picture, Instant::now()).err()
        };
        let code = Some("AMBILIGHT_CAPTURE_PIXEL_BUFFER_INVALID");
        assert_eq!(refused(&[0; 15], 8), code);
        assert_eq!(refused(&[0; 16], 8), None);
        // The last row may end where its pixels do.
        assert_eq!(refused(&[0; 24], 16), None);
        assert_eq!(refused(&[0; 23], 16), code);
        assert_eq!(refused(&[0; 16], 4), code, "rows shorter than their pixels");
    }

    /// An ultrawide screen's rows are padded, and once were copied together first.
    #[test]
    fn padded_rows_give_the_picture_packed_ones_give() {
        for (width, height) in [(3440, 1440), (1366, 768), (500, 30)] {
            let buffer = coordinate_buffer(width, height);
            let expected = Reducer::default()
                .reduce(&packed(&buffer, width, height), Instant::now())
                .expect("packed");
            let pitch = (width * 4).next_multiple_of(256) + 256;
            let mut padded = Vec::new();
            for row in buffer.chunks(width * 4) {
                padded.extend_from_slice(row);
                padded.resize(padded.len().next_multiple_of(pitch), 77);
            }
            let frame = Reducer::default()
                .reduce(
                    &NativePicture {
                        pitch,
                        ..packed(&padded, width, height)
                    },
                    Instant::now(),
                )
                .expect("padded");
            assert!(frame.pixels_rgb == expected.pixels_rgb, "{width}x{height}");
            assert_eq!(
                (frame.width, frame.height),
                (expected.width, expected.height)
            );
        }
    }

    /// The worker's side of it is the real slot: it reads the newest frame and holds the one it
    /// analysed until the next.
    #[test]
    fn steady_frames_are_filled_into_the_blocks_of_old_ones() {
        let (width, height) = (1280, 720);
        let mut reducer = Reducer::default();
        let slot = LatestFrame::new();
        let session = slot.begin_session();
        let mut worker_holds = None;
        let mut blocks = Vec::new();
        for shade in 0..50 {
            let raw = [shade, 1, 2, 255].repeat(width * height);
            let frame = reducer
                .reduce(&packed(&raw, width, height), Instant::now())
                .expect("frame");
            blocks.push(frame.pixels_rgb.as_ptr());
            session.publish(frame);
            // Every third frame is replaced before it is read.
            if shade % 3 != 0 {
                let read = slot.latest().expect("a frame");
                assert_eq!(read.pixels_rgb[0], [shade, 1, 2]);
                worker_holds = Some(read);
            }
        }
        assert!(worker_holds.is_some());
        blocks.sort_unstable();
        blocks.dedup();
        assert!(blocks.len() <= KEPT_BLOCKS, "{} blocks", blocks.len());
    }

    #[test]
    fn a_frame_says_when_its_picture_was_taken_in_a_new_block_and_a_used_one() {
        let mut reducer = Reducer::default();
        let start = Instant::now();
        for n in 0..3 {
            let taken = start + std::time::Duration::from_millis(n);
            let frame = reducer.reduce(&packed(&[0; 4], 1, 1), taken);
            assert_eq!(frame.expect("frame").captured_at, taken);
        }
        assert_eq!(reducer.blocks.len(), 1);
    }

    #[test]
    fn a_frame_somebody_holds_is_never_written_to() {
        let mut reducer = Reducer::default();
        let mut reduce = |shade: u8| {
            let raw = [shade; 4 * 4 * 4];
            reducer
                .reduce(&packed(&raw, 4, 4), Instant::now())
                .expect("frame")
        };
        let held: Vec<_> = (0..10).map(&mut reduce).collect();
        for (shade, frame) in held.iter().enumerate() {
            assert_eq!(frame.pixels_rgb, vec![[shade as u8; 3]; 16]);
        }
        let mut seqs: Vec<u64> = held.iter().map(|frame| frame.seq).collect();
        drop(held);
        let mut again = reduce(77);
        assert!(
            !seqs.contains(&again.seq),
            "a refilled block is a new frame"
        );
        seqs.push(again.seq);
        assert!(Arc::get_mut(&mut again).is_none(), "the block is kept");
        assert!(!again.held);
    }
}
