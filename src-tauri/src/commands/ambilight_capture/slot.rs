//! The slot a worker reads its frames from, and the wait on it. One slot lasts as long as the
//! worker does; the captures behind it come and go, each writing through a `SessionWriter`.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, Weak};
use std::time::{Duration, Instant};

use super::{AmbilightCaptureError, CapturedFrame};

/// The newest frame, why the capture behind it stopped, and the wake-up for the worker waiting on
/// it.
#[derive(Debug, Default)]
pub struct LatestFrame {
    slot: Mutex<Slot>,
    ready: Condvar,
    /// Beside `ready`, so a wait that no frame ends sleeps through every frame.
    poked: Condvar,
    /// Raised by `poke` and `wake`, under the slot's lock.
    pokes: AtomicU64,
    /// Those that change what every output is sent.
    changes: AtomicU64,
}

/// The failure and the frame are two facts: a held frame is handed out while the failure stays set.
#[derive(Debug, Default)]
struct Slot {
    frame: Option<Arc<CapturedFrame>>,
    /// Why the current session failed, or the one before it until this one delivers.
    failure: Option<AmbilightCaptureError>,
    /// The session whose writer counts; an older one's is ignored.
    session: u64,
    state: SessionState,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum SessionState {
    /// No frame yet.
    #[default]
    Opening,
    Live,
    /// Final: a frame still in flight when the session failed must not clear the failure.
    Failed,
}

impl Slot {
    fn shown(&self) -> Option<&Arc<CapturedFrame>> {
        self.frame
            .as_ref()
            .filter(|frame| frame.held || self.failure.is_none())
    }

    fn takes(&self, session: u64) -> bool {
        self.session == session && self.state != SessionState::Failed
    }
}

/// What a reader has already dealt with, for a wait that ends at anything newer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Seen {
    /// `CapturedFrame::seq` of the frame on hand; `None` where no frame is news, as while the one in
    /// the slot waits for its turn: then only a poke ends the wait.
    pub seq: Option<u64>,
    /// `LatestFrame::pokes`, read before the settings were.
    pub pokes: u64,
}

impl LatestFrame {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn lock(&self) -> MutexGuard<'_, Slot> {
        self.slot.lock().unwrap_or_else(|err| err.into_inner())
    }

    /// A new capture behind this slot. The writer of the one before it is ignored from here on, and
    /// its failure stands until this one's first frame.
    pub fn begin_session(self: &Arc<Self>) -> SessionWriter {
        let mut slot = self.lock();
        slot.session += 1;
        slot.state = SessionState::Opening;
        SessionWriter {
            slot: Arc::clone(self),
            session: slot.session,
        }
    }

    fn publish_from(&self, session: u64, frame: Arc<CapturedFrame>) {
        let mut slot = self.lock();
        if !slot.takes(session) {
            return;
        }
        slot.state = SessionState::Live;
        slot.failure = None;
        let replaced = slot.frame.replace(frame);
        drop(slot);
        self.ready.notify_all();
        drop(replaced);
    }

    fn fail_from(&self, session: u64, error: AmbilightCaptureError) {
        let mut slot = self.lock();
        if !slot.takes(session) {
            return;
        }
        slot.state = SessionState::Failed;
        slot.failure = Some(error);
        drop(slot);
        // No frame ends the wait for it, and a worker at rest waits long.
        self.poke();
    }

    pub fn failed(&self) -> bool {
        self.lock().failure.is_some()
    }

    pub fn latest(&self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        let slot = self.slot.lock().map_err(|_| {
            AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_FRAME_LOCK_FAILED")
        })?;
        match (slot.shown(), &slot.failure) {
            (Some(frame), _) => Ok(Arc::clone(frame)),
            (None, Some(error)) => Err(error.clone()),
            (None, None) => Err(AmbilightCaptureError::FrameUnavailable),
        }
    }

    /// Ends the wait of the worker on this slot, or the next one it makes if it is not waiting yet:
    /// something it reads besides frames has changed.
    pub fn poke(&self) {
        // Before the poke, so whoever has heard that one finds it.
        self.changes.fetch_add(1, Ordering::Release);
        self.wake();
    }

    /// `poke` for something that changes nothing for the outputs there are.
    pub fn wake(&self) {
        let slot = self.lock();
        self.pokes.fetch_add(1, Ordering::Release);
        drop(slot);
        self.ready.notify_all();
        self.poked.notify_all();
    }

    /// How often it was poked. Read it before the settings a poke stands for: a change made after
    /// that then ends the wait, where a bare notify would have gone by unheard.
    pub fn pokes(&self) -> u64 {
        self.pokes.load(Ordering::Acquire)
    }

    /// How many of the pokes stand for a change of what every output is sent. Read it after `pokes`.
    pub fn changes(&self) -> u64 {
        self.changes.load(Ordering::Acquire)
    }

    /// Waits at most `timeout` for a frame newer than `seen` or a poke after it. `true` for the
    /// frame, which the caller reads with `capture_frame`. A failed capture has none, so a caller
    /// looping on this keeps waiting instead of spinning on a frame `latest` no longer hands out.
    pub fn wait_beyond(&self, seen: Seen, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        let bell = match seen.seq {
            Some(_) => &self.ready,
            None => &self.poked,
        };
        let mut slot = self.lock();
        loop {
            if let (Some(seq), Some(frame)) = (seen.seq, slot.shown()) {
                if frame.seq != seq {
                    return true;
                }
            }
            let now = Instant::now();
            if self.pokes() != seen.pokes || now >= deadline {
                return false;
            }
            slot = bell
                .wait_timeout(slot, deadline - now)
                .unwrap_or_else(|err| err.into_inner())
                .0;
        }
    }
}

/// What a capture that comes back by itself needs of the slot.
impl LatestFrame {
    /// Shows `frame` in place of a capture that has nothing to show, with its failure still set.
    /// `false`, and nothing changes, once the current session has a picture of its own: a held one
    /// put over that would stay for as long as the screen is still.
    pub fn hold(&self, mut frame: CapturedFrame) -> bool {
        frame.restamp();
        frame.held = true;
        let mut slot = self.lock();
        if slot.state == SessionState::Live {
            return false;
        }
        let replaced = slot.frame.replace(Arc::new(frame));
        drop(slot);
        self.ready.notify_all();
        drop(replaced);
        true
    }

    /// The last frame put here, also when a failure keeps `latest` from handing it out.
    pub fn picture(&self) -> Option<Arc<CapturedFrame>> {
        self.lock().frame.clone()
    }

    pub fn failure(&self) -> Option<AmbilightCaptureError> {
        self.lock().failure.clone()
    }

    /// The newest session gave a failure of its own. `failure` can be that of the one before it.
    pub(super) fn newest_session_failed(&self) -> bool {
        self.lock().state == SessionState::Failed
    }
}

#[cfg(test)]
impl LatestFrame {
    /// Written as the current session.
    pub fn publish(&self, frame: CapturedFrame) {
        let session = self.lock().session;
        self.publish_from(session, Arc::new(frame));
    }

    pub fn fail(&self, error: AmbilightCaptureError) {
        let session = self.lock().session;
        self.fail_from(session, error);
    }
}

/// One capture's way into the slot. A callback may hold it past the capture's end: once another
/// session has begun, or this one has failed, it writes nothing.
#[derive(Clone, Debug)]
pub struct SessionWriter {
    slot: Arc<LatestFrame>,
    session: u64,
}

// Linux capture is fetched by the worker, so nothing writes there yet.
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
impl SessionWriter {
    /// The session's first frame clears the failure of the one before.
    pub fn publish(&self, frame: impl Into<Arc<CapturedFrame>>) {
        self.slot.publish_from(self.session, frame.into());
    }

    /// This capture stopped for good; the first reason is kept.
    pub fn fail(&self, error: AmbilightCaptureError) {
        self.slot.fail_from(self.session, error);
    }
}

/// The way from a setting to the worker that reads it, for what is made before the worker's slot or
/// outlives it.
#[derive(Debug, Default)]
pub struct WorkerWake(Mutex<Weak<LatestFrame>>);

impl WorkerWake {
    /// The worker starting now waits on `slot`; one that fetches its frames has none, and looks at
    /// its settings before every fetch.
    pub fn attach(&self, slot: Option<&Arc<LatestFrame>>) {
        *self.0.lock().unwrap_or_else(|err| err.into_inner()) =
            slot.map_or_else(Weak::new, Arc::downgrade);
    }

    pub fn poke(&self) {
        if let Some(slot) = self.slot() {
            slot.poke();
        }
    }

    /// `LatestFrame::wake`.
    pub fn wake(&self) {
        if let Some(slot) = self.slot() {
            slot.wake();
        }
    }

    fn slot(&self) -> Option<Arc<LatestFrame>> {
        let slot = self.0.lock().unwrap_or_else(|err| err.into_inner());
        slot.upgrade()
    }
}
