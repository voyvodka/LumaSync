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

/// Nearest-neighbour subsample step that brings the longest edge under
/// [`MAX_CAPTURE_DIM`]. Clamps to 1, so a display already under the cap is
/// copied through unchanged.
///
/// Windows and Linux both receive a whole native frame and must reduce it
/// CPU-side; macOS asks ScreenCaptureKit for the smaller frame instead and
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

/// A native picture as it lies in memory: four bytes a pixel, red first, and each row `pitch` bytes
/// after the one before, which a driver may make longer than the row.
///
/// `xcap` delivers RGBA, and Windows capture is asked for it (`ColorFormat::Rgba8`).
#[cfg(any(target_os = "windows", target_os = "linux", test))]
#[derive(Clone, Copy)]
pub(super) struct NativePicture<'a> {
    pub(super) bytes: &'a [u8],
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) pitch: usize,
}

#[cfg(any(target_os = "windows", target_os = "linux", test))]
impl NativePicture<'_> {
    /// Whether every row is there, which is what makes `subsample_rgb` total.
    fn is_whole(&self) -> bool {
        let row = (self.width as usize).saturating_mul(4);
        let rows = self.height as usize;
        rows > 0
            && row > 0
            && self.pitch >= row
            && self.bytes.len() >= self.pitch.saturating_mul(rows - 1).saturating_add(row)
    }
}

/// Keeps every `stride`-th pixel on both axes, without its fourth byte.
#[cfg(any(target_os = "windows", target_os = "linux", test))]
fn subsample_rgb(picture: &NativePicture, stride: usize, pixels_rgb: &mut Vec<[u8; 3]>) {
    let row_bytes = picture.width as usize * 4;
    pixels_rgb.clear();
    for row in picture
        .bytes
        .chunks(picture.pitch)
        .take(picture.height as usize)
        .step_by(stride)
    {
        let pixels = row[..row_bytes].as_chunks::<4>().0;
        pixels_rgb.extend(pixels.iter().step_by(stride).map(|&[r, g, b, _]| [r, g, b]));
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

        for block in &mut self.blocks {
            if let Some(frame) = Arc::get_mut(block) {
                (frame.width, frame.height) = (out_w, out_h);
                subsample_rgb(picture, stride, &mut frame.pixels_rgb);
                frame.held = false;
                frame.restamp();
                frame.captured_at = captured_at;
                return Ok(Arc::clone(block));
            }
        }
        let mut pixels_rgb = Vec::with_capacity(out_w as usize * out_h as usize);
        subsample_rgb(picture, stride, &mut pixels_rgb);
        let mut frame = CapturedFrame::new(out_w, out_h, pixels_rgb);
        frame.captured_at = captured_at;
        let frame = Arc::new(frame);
        if self.blocks.len() < KEPT_BLOCKS {
            self.blocks.push(Arc::clone(&frame));
        }
        Ok(frame)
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
        }
    }

    fn subsampled(picture: &NativePicture, stride: usize) -> Vec<[u8; 3]> {
        let mut pixels = vec![[9; 3]; 2];
        subsample_rgb(picture, stride, &mut pixels);
        pixels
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
    fn downscaled_dimensions_round_up_on_non_square_frames() {
        assert_eq!(downscaled_dimensions(3840, 2160, 6), (640, 360));
        assert_eq!(downscaled_dimensions(2560, 1080, 4), (640, 270));
        // 2000 / 3 and 700 / 3 both have remainders — neither may truncate,
        // or the reported dimensions stop matching the emitted pixel count.
        assert_eq!(downscaled_dimensions(2000, 700, 3), (667, 234));
        assert_eq!(downscaled_dimensions(1024, 768, 1), (1024, 768));
    }

    #[test]
    fn subsample_at_stride_one_only_drops_the_alpha_byte() {
        let width = 5;
        let height = 3;
        let buffer = coordinate_buffer(width, height);

        let pixels = subsampled(&packed(&buffer, width, height), 1);

        assert_eq!(pixels.len(), width * height);
        assert_eq!(pixels[0], [0, 0, 200]);
        assert_eq!(pixels[width * height - 1], [4, 2, 200]);
    }

    #[test]
    fn subsample_keeps_every_stride_th_pixel_on_both_axes() {
        let width = 8;
        let height = 4;
        let buffer = coordinate_buffer(width, height);

        let pixels = subsampled(&packed(&buffer, width, height), 2);

        let (dst_w, dst_h) = downscaled_dimensions(width as u32, height as u32, 2);
        assert_eq!((dst_w, dst_h), (4, 2));
        assert_eq!(pixels.len(), (dst_w * dst_h) as usize);
        let sampled: Vec<[u8; 2]> = pixels.iter().map(|p| [p[0], p[1]]).collect();
        assert_eq!(
            sampled,
            vec![
                [0, 0],
                [2, 0],
                [4, 0],
                [6, 0],
                [0, 2],
                [2, 2],
                [4, 2],
                [6, 2],
            ]
        );
    }

    #[test]
    fn subsample_pixel_count_matches_the_reported_dimensions_when_rounding_up() {
        // 7 and 5 are both indivisible by 3, so a truncating dst_w/dst_h
        // would leave the frame narrower than the pixels it carries and
        // every downstream row index would slip.
        let width = 7;
        let height = 5;
        let stride = 3;
        let buffer = coordinate_buffer(width, height);

        let pixels = subsampled(&packed(&buffer, width, height), stride);
        let (dst_w, dst_h) = downscaled_dimensions(width as u32, height as u32, stride);

        assert_eq!((dst_w, dst_h), (3, 2));
        assert_eq!(pixels.len(), (dst_w * dst_h) as usize);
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
    fn a_buffer_shorter_than_its_frame_is_refused() {
        let refused = |bytes: &[u8], pitch| {
            let picture = NativePicture {
                bytes,
                width: 2,
                height: 2,
                pitch,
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
