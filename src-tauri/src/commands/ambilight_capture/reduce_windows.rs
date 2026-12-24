//! The picture of a frame Windows hands over, reduced.

use std::time::Duration;

use windows_capture::frame::Frame;

use super::reduce::frame_from_rgba;
use super::slot::SessionWriter;
use super::CapturedFrame;

/// Takes the frames of one capture, on its thread, and publishes the small ones.
pub(super) struct FrameReducer {
    frames: SessionWriter,
    /// The gap asked for between two frames. Windows before 11 24H2 cannot keep it and brings one at
    /// every refresh.
    // Every frame is read back as it comes, so far.
    #[allow(dead_code)]
    interval: Duration,
    /// `frame_from_rgba`'s `logged`.
    logged_downscale: Option<(u32, u32)>,
}

impl FrameReducer {
    pub(super) fn new(frames: SessionWriter, interval: Duration) -> Self {
        Self {
            frames,
            interval,
            logged_downscale: None,
        }
    }

    pub(super) fn take(&mut self, frame: &mut Frame) -> Result<(), &'static str> {
        let reduced = self.reduced(frame)?;
        self.frames.publish(reduced);
        Ok(())
    }

    fn reduced(&mut self, frame: &mut Frame) -> Result<CapturedFrame, &'static str> {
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
        frame_from_rgba(raw_pixels, width, height, &mut self.logged_downscale)
    }
}
