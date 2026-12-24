//! The picture of a frame Windows hands over, reduced.

use windows_capture::frame::Frame;

use super::reduce::frame_from_rgba;
use super::CapturedFrame;

/// `logged_downscale` is `frame_from_rgba`'s `logged`.
pub(super) fn reduced_frame(
    frame: &mut Frame,
    logged_downscale: &mut Option<(u32, u32)>,
) -> Result<CapturedFrame, &'static str> {
    let width = frame.width();
    let height = frame.height();
    let frame_buffer = frame
        .buffer()
        .map_err(|_| "AMBILIGHT_CAPTURE_FRAME_BUFFER_FAILED")?;
    // windows-capture 2.0: `as_nopadding_buffer` now takes a scratch
    // `&mut Vec<u8>` the crate may resize+copy into when the source
    // frame has row padding (and returns the inner slice unchanged
    // when it does not). The previous 1.5 API returned
    // `Result<&[u8], _>`; we adopt the new shape with a stack-local
    // scratch buffer because the no-padding hot path is the common
    // case and the allocation only happens on padded frames.
    let mut nopad_scratch: Vec<u8> = Vec::new();
    let raw_pixels = frame_buffer.as_nopadding_buffer(&mut nopad_scratch);
    frame_from_rgba(raw_pixels, width, height, logged_downscale)
}
