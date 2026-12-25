//! The frames Windows hands over, made small and published.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use windows::core::Interface;
use windows::Win32::Graphics::Direct3D11::{
    ID3D11Device, ID3D11DeviceContext, ID3D11Multithread, ID3D11Texture2D, D3D11_TEXTURE2D_DESC,
};
use windows::Win32::Graphics::Dxgi::Common::DXGI_SAMPLE_DESC;
use windows_capture::frame::Frame;

use super::slot::SessionWriter;
use super::start_order::Settled;
use super::AmbilightCaptureError;
use card::{Card, WIDE};

mod card;
#[cfg(test)]
mod tests;
mod tone;

/// How long after its turn a frame on the card waits for a newer one: longer than a screen of 60 Hz
/// takes to bring it, so that this only ever reads the last frame before the picture stopped.
const LAST_FRAME_WAIT: Duration = Duration::from_millis(20);

/// Takes the frames of one capture, on its thread, and publishes the small ones.
///
/// Windows before 11 24H2 brings a frame at every refresh, whatever gap it was asked for. Of those
/// only one in each gap is copied to memory. The others stay on the card, one over the other, and
/// the last of them is read by a thread of this capture once no newer one comes: it may be what the
/// screen shows for the next hour.
pub(super) struct FrameReducer {
    /// The gap asked for between two frames.
    interval: Duration,
    /// Frames come in floating point, from a display in HDR.
    is_wide: bool,
    shared: Arc<Shared>,
    last_frame_reader: Option<thread::JoinHandle<()>>,
}

struct Shared {
    frames: SessionWriter,
    settled: &'static Settled,
    /// A frame in floating point came and was read.
    showed_wide: AtomicBool,
    state: Mutex<State>,
    /// Rung for a reader that is idle: a frame waits on the card, or the capture is over.
    bell: Condvar,
}

struct State {
    card: Option<Card>,
    /// The light of an ordinary white, in the unit of a frame in floating point.
    white: f32,
    /// When the frame read last was taken.
    last_read: Option<Instant>,
    /// When the frame that waits on the card was taken.
    waiting: Option<Instant>,
    reader_is_idle: bool,
    is_over: bool,
}

/// What a capture's owner may ask of its reducer, which lives on the capture's thread.
pub(super) struct ReducerHandle(Arc<Shared>);

impl ReducerHandle {
    /// For a capture in floating point: the user moved the slider for the brightness of ordinary
    /// content. The last frame is read once more, since a still screen may bring no other.
    pub(super) fn set_white(&self, white: f32) {
        let mut state = self.0.lock();
        state.white = white;
        let Some(card) = state.card.as_mut() else {
            return;
        };
        card.white = white;
        if state.last_read.is_some() && state.waiting.is_none() {
            state.waiting = Some(Instant::now());
            self.0.bell.notify_all();
        }
    }

    pub(super) fn showed_wide(&self) -> bool {
        self.0.showed_wide.load(Ordering::Relaxed)
    }
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|err| err.into_inner())
    }

    fn card_on(&self, device: &ID3D11Device, context: &ID3D11DeviceContext, white: f32) -> Card {
        let mut card = Card::new(device, context, self.settled);
        card.white = white;
        card
    }

    /// Until the capture is over: reads the frame left on the card, `wait` after the one before it.
    fn read_last_frames(&self, wait: Duration) {
        let mut state = self.lock();
        while !state.is_over {
            let Some(taken) = state.waiting else {
                state.reader_is_idle = true;
                state = self.bell.wait(state).unwrap_or_else(|err| err.into_inner());
                state.reader_is_idle = false;
                continue;
            };
            let due = state.last_read.unwrap_or(taken) + wait;
            let left = due.saturating_duration_since(Instant::now());
            if !left.is_zero() {
                state = self
                    .bell
                    .wait_timeout(state, left)
                    .unwrap_or_else(|err| err.into_inner())
                    .0;
                continue;
            }
            state.waiting = None;
            state.last_read = Some(taken);
            match state.card.as_mut().map(|card| card.read_kept(taken)) {
                Some(Ok(frame)) => self.frames.publish(frame),
                Some(Err(code)) => self.frames.fail(AmbilightCaptureError::InvalidFrame(code)),
                None => {}
            }
        }
    }
}

impl FrameReducer {
    /// `white` for frames in floating point: the light of an ordinary white in them. A card that
    /// cannot use those is told to `settled`.
    pub(super) fn new(
        frames: SessionWriter,
        interval: Duration,
        white: Option<f32>,
        settled: &'static Settled,
    ) -> Self {
        Self {
            interval,
            is_wide: white.is_some(),
            shared: Arc::new(Shared {
                frames,
                settled,
                showed_wide: AtomicBool::new(false),
                state: Mutex::new(State {
                    card: None,
                    white: white.unwrap_or(1.0),
                    last_read: None,
                    waiting: None,
                    reader_is_idle: false,
                    is_over: false,
                }),
                bell: Condvar::new(),
            }),
            last_frame_reader: None,
        }
    }

    pub(super) fn handle(&self) -> ReducerHandle {
        ReducerHandle(Arc::clone(&self.shared))
    }

    /// Before the first frame of a capture in floating point, of a display of `size`: whether this
    /// card can use such frames. Fails the start where it cannot, while another can still be made.
    pub(super) fn prepare(
        &mut self,
        device: &ID3D11Device,
        context: &ID3D11DeviceContext,
        size: (u32, u32),
    ) -> Result<(), &'static str> {
        if !self.is_wide {
            return Ok(());
        }
        let shared = Arc::clone(&self.shared);
        let mut state = shared.lock();
        let state = &mut *state;
        state
            .card
            .insert(shared.card_on(device, context, state.white))
            .make_room(&D3D11_TEXTURE2D_DESC {
                Width: size.0,
                Height: size.1,
                MipLevels: 1,
                ArraySize: 1,
                Format: WIDE,
                SampleDesc: DXGI_SAMPLE_DESC {
                    Count: 1,
                    Quality: 0,
                },
                ..Default::default()
            })
    }

    pub(super) fn take(&mut self, frame: &mut Frame) -> Result<(), &'static str> {
        // Before the readback, which waits for the card and belongs to the frame's age.
        let taken = captured_at(frame.timestamp().map_or(0, |stamp| stamp.Duration));
        self.take_texture(
            frame.device(),
            frame.device_context(),
            frame.as_raw_texture(),
            frame.desc(),
            taken,
        )
    }

    fn take_texture(
        &mut self,
        device: &ID3D11Device,
        context: &ID3D11DeviceContext,
        texture: &ID3D11Texture2D,
        desc: &D3D11_TEXTURE2D_DESC,
        taken: Instant,
    ) -> Result<(), &'static str> {
        let shared = Arc::clone(&self.shared);
        let mut state = shared.lock();
        let is_early = state
            .last_read
            .is_some_and(|at| taken < at + self.interval - self.interval / 8);
        let state = &mut *state;
        let card = state
            .card
            .get_or_insert_with(|| shared.card_on(device, context, state.white));
        if self.is_wide {
            // For the slider, which can ask for the last frame at any time.
            self.reads_last_frames(card);
        }
        if is_early && self.reads_last_frames(card) && card.keep(texture, desc).is_ok() {
            state.waiting = Some(taken);
            if state.reader_is_idle {
                shared.bell.notify_all();
            }
            return Ok(());
        }
        state.waiting = None;
        state.last_read = Some(taken);
        shared.frames.publish(card.read(texture, desc, taken)?);
        if self.is_wide {
            shared.showed_wide.store(true, Ordering::Relaxed);
        }
        Ok(())
    }

    /// Whether somebody reads the frame that is left on the card. The thread for it starts with the
    /// first one, so a capture that Windows paces has none.
    fn reads_last_frames(&mut self, card: &Card) -> bool {
        if self.last_frame_reader.is_some() {
            return true;
        }
        // The capture library and Windows may use the context while the thread does.
        let Ok(context) = card.context().cast::<ID3D11Multithread>() else {
            return false;
        };
        // SAFETY: a call without conditions, on a context that is alive.
        let _ = unsafe { context.SetMultithreadProtected(true) };
        let shared = Arc::clone(&self.shared);
        let wait = self.interval + LAST_FRAME_WAIT;
        self.last_frame_reader = thread::Builder::new()
            .name("last-frame".into())
            .spawn(move || shared.read_last_frames(wait))
            .ok();
        self.last_frame_reader.is_some()
    }
}

impl Drop for FrameReducer {
    fn drop(&mut self) {
        self.shared.lock().is_over = true;
        self.shared.bell.notify_all();
    }
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn QueryPerformanceCounter(count: *mut i64) -> i32;
    fn QueryPerformanceFrequency(frequency: *mut i64) -> i32;
}

/// The clock a frame is stamped with, in its unit of 100 ns.
fn system_relative_now() -> i64 {
    static FREQUENCY: OnceLock<i64> = OnceLock::new();
    // SAFETY: both fill the integer they are given, and cannot fail since Windows XP.
    let count = unsafe {
        let mut count = 0;
        QueryPerformanceCounter(&mut count);
        count
    };
    let frequency = *FREQUENCY.get_or_init(|| {
        let mut frequency = 0;
        // SAFETY: as above.
        unsafe { QueryPerformanceFrequency(&mut frequency) };
        frequency.max(1)
    });
    (i128::from(count) * 10_000_000 / i128::from(frequency)) as i64
}

/// When Windows composed the frame it stamped with `stamp` (`SystemRelativeTime`), on our clock.
fn captured_at(stamp: i64) -> Instant {
    let age = age_of(stamp, system_relative_now());
    let arrived = Instant::now();
    age.and_then(|age| arrived.checked_sub(age))
        .unwrap_or(arrived)
}

/// `None` for a stamp that is not in the past, or too far back to be this frame's.
fn age_of(stamp: i64, now: i64) -> Option<Duration> {
    let age = Duration::from_nanos(u64::try_from(now - stamp).ok()?.saturating_mul(100));
    (age < Duration::from_millis(500)).then_some(age)
}
