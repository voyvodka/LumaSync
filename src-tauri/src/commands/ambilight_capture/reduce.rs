//! The CPU-side reduction Windows and Linux share: a whole native frame in,
//! the small one the worker reads out.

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

/// Drop the fourth byte of every source pixel, keeping every `stride`-th
/// pixel on both axes.
///
/// `src` must be exactly `width * height * 4` bytes; callers slice it to that
/// length after their own buffer-length guard, which is what makes the
/// indexing below total.
///
/// Bytes 0..3 are taken as R, G, B: `xcap` delivers RGBA, and Windows capture
/// is asked for it (`ColorFormat::Rgba8`).
#[cfg(any(target_os = "windows", target_os = "linux", test))]
fn subsample_rgb(src: &[u8], width: usize, height: usize, stride: usize) -> Vec<[u8; 3]> {
    debug_assert_eq!(src.len(), width.saturating_mul(height).saturating_mul(4));

    let (dst_w, dst_h) = downscaled_dimensions(width as u32, height as u32, stride);
    let mut pixels_rgb = Vec::with_capacity((dst_w as usize).saturating_mul(dst_h as usize));

    // Stride 1 keeps the original tight loop; the strided walk skips rows and
    // columns so a 3840×2160 frame collapses to ~640×360 on the host CPU.
    if stride == 1 {
        for pixel in src.as_chunks::<4>().0 {
            pixels_rgb.push([pixel[0], pixel[1], pixel[2]]);
        }
    } else {
        let row_bytes = width.saturating_mul(4);
        for y in (0..height).step_by(stride) {
            let row_start = y.saturating_mul(row_bytes);
            for x in (0..width).step_by(stride) {
                let offset = row_start + x.saturating_mul(4);
                pixels_rgb.push([src[offset], src[offset + 1], src[offset + 2]]);
            }
        }
    }

    pixels_rgb
}

/// A whole native RGBA frame, tightly packed, as the reduced frame the worker
/// reads. `logged` is the source size the reduction was last logged for.
#[cfg(any(target_os = "windows", target_os = "linux", test))]
pub(super) fn frame_from_rgba(
    raw: &[u8],
    width: u32,
    height: u32,
    logged: &mut Option<(u32, u32)>,
) -> Result<CapturedFrame, &'static str> {
    let expected_len = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    let raw = raw
        .get(..expected_len)
        .ok_or("AMBILIGHT_CAPTURE_PIXEL_BUFFER_INVALID")?;

    let stride = downscale_stride(width, height);
    let (out_w, out_h) = downscaled_dimensions(width, height, stride);
    if downscale_log_due(logged, width, height, stride) {
        log::debug!(
            "[ambilight-capture/{}] downscale active: src={width}x{height} stride={stride} → ~{out_w}x{out_h}",
            std::env::consts::OS,
        );
    }

    let pixels_rgb = subsample_rgb(raw, width as usize, height as usize, stride);
    Ok(CapturedFrame::new(out_w, out_h, pixels_rgb))
}

#[cfg(test)]
mod tests {
    use super::{
        downscale_log_due, downscale_stride, downscaled_dimensions, frame_from_rgba, subsample_rgb,
        MAX_CAPTURE_DIM,
    };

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

        let pixels = subsample_rgb(&buffer, width, height, 1);

        assert_eq!(pixels.len(), width * height);
        assert_eq!(pixels[0], [0, 0, 200]);
        assert_eq!(pixels[width * height - 1], [4, 2, 200]);
    }

    #[test]
    fn subsample_keeps_every_stride_th_pixel_on_both_axes() {
        let width = 8;
        let height = 4;
        let buffer = coordinate_buffer(width, height);

        let pixels = subsample_rgb(&buffer, width, height, 2);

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

        let pixels = subsample_rgb(&buffer, width, height, stride);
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
        let mut logged = None;
        let mut raw = [10, 20, 30, 255].repeat(1280 * 720);
        // Rows a driver appends past the picture are not part of it.
        raw.extend_from_slice(&[99; 64]);

        let frame = frame_from_rgba(&raw, 1280, 720, &mut logged).expect("frame");

        assert_eq!((frame.width, frame.height), (640, 360));
        assert_eq!(frame.pixels_rgb, vec![[10, 20, 30]; 640 * 360]);
        assert_eq!(logged, Some((1280, 720)));
    }

    #[test]
    fn a_buffer_shorter_than_its_frame_is_refused() {
        assert_eq!(
            frame_from_rgba(&[0; 15], 2, 2, &mut None),
            Err("AMBILIGHT_CAPTURE_PIXEL_BUFFER_INVALID")
        );
    }
}
