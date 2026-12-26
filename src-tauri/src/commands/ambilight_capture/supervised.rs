//! The capture a worker holds for its whole life, above the platform captures behind it. One that
//! stops, or is to show another display, is opened again here, and the worker, its outputs and the
//! smoothing never learn more than that the picture held still or went dark.
//! docs/architecture/capture-source.md, "A capture comes back by itself".

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use log::{info, warn};

use super::slot::{LatestFrame, SessionWriter};
use super::target::{CaptureTarget, TargetCell};
use super::{AmbilightCaptureError, AmbilightFrameSource, CapturedFrame, SourceState};
use crate::commands::runtime_telemetry::CaptureRecovery;

mod policy;
mod watch;

use policy::{Cause, Next, Policy, FADE, FIRST_FRAME, HOLD};
pub use watch::{CaptureWatch, StoppedCapture};

/// What a worker asks of its capture, read again at every open.
#[derive(Clone, Debug)]
pub struct CapturePlan {
    pub target: Arc<TargetCell>,
    /// The shortest gap the system is asked to leave between two frames.
    pub interval: Duration,
}

/// Who asked for a capture.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum StartedBy {
    /// Someone who reads the answer: a start that fails fails at once. One whose open only takes long
    /// goes on in the dark.
    #[default]
    Press,
    /// The app's own start. A failure that may pass keeps the mode on, and one only the user can
    /// lift ends it.
    Launch,
    /// Nobody: a return, a setting, a strip that joined, or a try after a loss. Whatever goes wrong
    /// keeps the mode on, and the system's consent question is never raised.
    Unattended,
}

impl StartedBy {
    /// It may raise the system's own question for the screen.
    // Only macOS has one.
    #[allow(dead_code)]
    pub(super) fn may_ask(self) -> bool {
        self != Self::Unattended
    }
}

/// One open, as the platform is asked for it.
#[derive(Clone, Debug)]
pub struct OpenOrder {
    pub target: CaptureTarget,
    pub interval: Duration,
    // Read where an open can raise a question.
    #[allow(dead_code)]
    pub started_by: StartedBy,
}

/// The clock of the tries, the hold and the fade.
pub trait RecoveryTime: Send + Sync {
    fn now(&self) -> Instant;

    /// How long to sleep before looking at the clock again, with `left` to go.
    fn nap(&self, left: Duration) -> Duration {
        left
    }

    /// How long a start waits for its open before it goes on without one.
    fn start_waits(&self) -> Duration {
        START_WAITS
    }
}

struct RealTime;

impl RecoveryTime for RealTime {
    fn now(&self) -> Instant {
        Instant::now()
    }
}

/// Opens one capture on one display: the platform's own, or a test's script.
pub trait OpenCapture: Send + Sync {
    /// `frames` is this capture's alone: it publishes and fails there from its own thread.
    fn open(
        &self,
        order: &OpenOrder,
        frames: SessionWriter,
    ) -> Result<OpenedCapture, AmbilightCaptureError>;

    /// Its captures are fetched from. Asked where none is open yet and the worker has to know how it
    /// will be woken.
    fn is_pulled(&self) -> bool {
        false
    }

    /// The system lets this app capture, as far as that can be told without asking the user.
    fn has_consent(&self) -> bool {
        true
    }

    /// An open can raise the system's own question.
    fn can_ask(&self) -> bool {
        false
    }

    fn time(&self) -> Arc<dyn RecoveryTime> {
        Arc::new(RealTime)
    }

    /// For which start, and beside which others.
    fn run(&self) -> (StartedBy, Arc<CaptureWatch>) {
        Default::default()
    }
}

/// `platform`, for one start of a runtime.
pub struct ForRun {
    pub platform: Arc<dyn OpenCapture>,
    pub started_by: StartedBy,
    pub watch: Arc<CaptureWatch>,
}

impl OpenCapture for ForRun {
    fn open(
        &self,
        order: &OpenOrder,
        frames: SessionWriter,
    ) -> Result<OpenedCapture, AmbilightCaptureError> {
        self.platform.open(order, frames)
    }

    fn is_pulled(&self) -> bool {
        self.platform.is_pulled()
    }

    fn has_consent(&self) -> bool {
        self.platform.has_consent()
    }

    fn can_ask(&self) -> bool {
        self.platform.can_ask()
    }

    fn time(&self) -> Arc<dyn RecoveryTime> {
        self.platform.time()
    }

    fn run(&self) -> (StartedBy, Arc<CaptureWatch>) {
        (self.started_by, Arc::clone(&self.watch))
    }
}

// Each platform opens one of the two, and holds a pushed one only to drop it.
#[allow(dead_code)]
pub enum OpenedCapture {
    /// The system brings frames, through the writer the open was given.
    Pushed(Box<dyn CaptureSession>),
    /// Every read grabs one, on the reader's thread.
    Pulled(Box<dyn AmbilightFrameSource>),
}

/// A running capture that pushes its frames. Dropping it ends it, and never waits for the end.
pub trait CaptureSession: Send {
    /// Asked once a second: why it is over, where it ended without a word. A still screen brings no
    /// frames either, so silence alone is no answer.
    fn ended(&mut self) -> Option<AmbilightCaptureError> {
        None
    }

    /// Asked once a second: its display was changed so that it is to be captured in another way.
    fn is_outdated(&mut self) -> bool {
        false
    }

    /// It is closed next because it brought no picture in the time it had, and for no other reason: a
    /// monitor that was still waking, another display or an Off says nothing about the capture.
    fn gave_nothing(&mut self) {}

    /// The size of the display it shows, where a change of it can leave the capture without its next
    /// frame.
    fn display_size(&self) -> Option<(u32, u32)> {
        None
    }
}

/// A start holds the runtime's lock, and with it an Off, for no longer than this: a wedged system can
/// take half a minute to answer. An open that needs longer lights the lights when it is done.
const START_WAITS: Duration = Duration::from_secs(1);

/// A first loss is told only after this long: most are over by then.
const TELL_AFTER: Duration = Duration::from_secs(2);

/// A mode change repaints the screen, so a capture still silent this long after one is over, or
/// missed that frame.
const REPAINTED_WITHIN: Duration = Duration::from_secs(2);

/// Grabs that fail for this long without a break are a capture that stopped.
const GRABS_FAIL_FOR: Duration = Duration::from_secs(1);

/// How long after a new target the news of it can come. A later one is of something else.
const NEWS_COMES_WITHIN: Duration = Duration::from_secs(1);

/// While the first frame of an opened capture is awaited.
const LOOK_EVERY: Duration = Duration::from_millis(50);
const FADE_STEPS: u32 = 20;

/// The longest sleep of a recovery that waits for something to change.
const UNTIL_RUNG: Duration = Duration::from_secs(3600);

const NOT_FOUND: AmbilightCaptureError =
    AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND");
const PERMISSION_DENIED: AmbilightCaptureError =
    AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_PERMISSION_DENIED");
const STOPPED_BY_USER: AmbilightCaptureError =
    AmbilightCaptureError::InvalidFrame(super::reasons::STOPPED_BY_USER);

/// Black, for a start that has no picture to hold.
fn black() -> CapturedFrame {
    const WIDTH: u32 = 64;
    const HEIGHT: u32 = 36;
    CapturedFrame::new(WIDTH, HEIGHT, vec![[0; 3]; (WIDTH * HEIGHT) as usize])
}

/// `picture` with `step` of the fade behind it.
fn faded(picture: &CapturedFrame, step: u32) -> CapturedFrame {
    let left = FADE_STEPS.saturating_sub(step);
    let dim = |channel: u8| (u32::from(channel) * left / FADE_STEPS) as u8;
    CapturedFrame::new(
        picture.width,
        picture.height,
        picture
            .pixels_rgb
            .iter()
            .map(|pixel| pixel.map(dim))
            .collect(),
    )
}

/// The capture that is open.
struct Session {
    writer: SessionWriter,
    began: Instant,
    /// The newest frame there was before it began.
    before: u64,
    showed: bool,
    size: Option<(u32, u32)>,
    /// Its display changed size at this moment, with this as the newest frame.
    resized: Option<(Instant, u64)>,
}

/// From the moment the picture stopped until a new one is there.
struct Outage {
    since: Instant,
    /// What went wrong is told from here on: when its display was gone, from that one's return.
    counts_from: Instant,
    /// `None` while nothing went wrong: another display is opened, or the first frame is awaited.
    reason: Option<AmbilightCaptureError>,
    next: Next,
    /// The next open is asked for by the user.
    pressed: bool,
    /// Told to open nothing: the display is not there.
    waits_for_display: bool,
    /// What the fade starts from; `None` once there is none, or it is over.
    picture: Option<Arc<CapturedFrame>>,
    /// Steps of the fade shown.
    step: u32,
    tries: u32,
}

impl Outage {
    fn cause(&self) -> Option<Cause> {
        self.reason.as_ref().map(Cause::of)
    }

    /// Nothing will be opened until the user acts.
    fn needs_the_user(&self) -> bool {
        !self.waits_for_display
            && !self.pressed
            && self.reason.is_some()
            && (self.next == Next::Nothing || self.cause().is_some_and(Cause::needs_the_user))
    }
}

/// What an open came to.
enum Answer {
    Opened(OpenedCapture),
    Failed(AmbilightCaptureError),
    /// Only the user asks for one again.
    Panicked,
}

impl Answer {
    fn failure(&self) -> Option<AmbilightCaptureError> {
        match self {
            Self::Opened(_) => None,
            Self::Failed(error) => Some(error.clone()),
            Self::Panicked => Some(AmbilightCaptureError::InvalidFrame(
                "AMBILIGHT_CAPTURE_SESSION_START_FAILED",
            )),
        }
    }
}

/// The first open of a source, which its start waits for.
enum FirstOpen {
    Awaited,
    Answered(Answer),
    /// The start has gone on, with the answer or without.
    Over,
}

struct Care {
    /// The source is dropped: whatever still opens is let go of.
    closed: bool,
    policy: Policy,
    /// The revision of the target that was followed last.
    followed: Option<u64>,
    /// The revision there was when a change was told last.
    told: Option<u64>,
    /// A target followed before the news of it, and when: the tries it began are the news' own.
    ahead: Option<(u64, Instant)>,
    session: Option<Session>,
    /// An open is under way on a thread of its own. One source never opens twice at a time.
    opening: bool,
    first: FirstOpen,
    outage: Option<Outage>,
    /// The recovery thread runs.
    tended: bool,
    /// The newest frame of a capture that is fetched from, which the slot does not see.
    grabbed: Option<Arc<CapturedFrame>>,
}

/// What the source, its recovery thread and an open under way hold together.
pub(super) struct Shared {
    opener: Arc<dyn OpenCapture>,
    plan: CapturePlan,
    started_by: StartedBy,
    watch: Arc<CaptureWatch>,
    time: Arc<dyn RecoveryTime>,
    frames: Arc<LatestFrame>,
    /// Apart from `care`, since a grab holds it. Taken while `care` is held, never the other way
    /// round.
    capture: Mutex<Option<OpenedCapture>>,
    care: Mutex<Care>,
    bell: Condvar,
}

/// What a turn of the recovery came to.
enum Turn {
    Done,
    /// Until then, or until the bell.
    Sleep(Instant),
}

impl Shared {
    fn care(&self) -> MutexGuard<'_, Care> {
        self.care.lock().unwrap_or_else(|err| err.into_inner())
    }

    fn capture(&self) -> MutexGuard<'_, Option<OpenedCapture>> {
        self.capture.lock().unwrap_or_else(|err| err.into_inner())
    }

    fn newest_seq(&self) -> u64 {
        self.frames.picture().map_or(0, |frame| frame.seq)
    }

    /// The capture has shown something. A held frame is none of its own.
    fn has_shown(&self, session: &Session) -> bool {
        session.showed
            || self
                .frames
                .picture()
                .is_some_and(|frame| !frame.held && frame.seq > session.before)
    }

    /// Why nothing may be opened for `started_by`, whatever else changed. A press lifts the first.
    fn barred(&self, started_by: StartedBy) -> Option<AmbilightCaptureError> {
        if self.watch.is_stopped_by_user() {
            Some(STOPPED_BY_USER)
        } else if started_by == StartedBy::Unattended && !self.opener.has_consent() {
            Some(PERMISSION_DENIED)
        } else {
            None
        }
    }

    /// Lets go of what is open. The platforms never wait for the end of a capture they drop.
    fn close_capture(&self, care: &mut Care) {
        care.session = None;
        let gone = self.capture().take();
        drop(gone);
    }

    fn install(&self, care: &mut Care, capture: OpenedCapture, writer: SessionWriter, before: u64) {
        let size = match &capture {
            OpenedCapture::Pushed(session) => session.display_size(),
            OpenedCapture::Pulled(_) => None,
        };
        care.session = Some(Session {
            writer,
            began: self.time.now(),
            before,
            showed: false,
            size,
            resized: None,
        });
        *self.capture() = Some(capture);
    }

    /// Begins the time without a picture, with what was shown last kept on the lights.
    fn begin_outage(&self, care: &mut Care, since: Instant, reason: Option<AmbilightCaptureError>) {
        let last = care.grabbed.take();
        if let Some(last) = &last {
            // The slot never saw it, and may have an older one.
            self.frames.hold(CapturedFrame::clone(last));
        }
        let picture = last.or_else(|| self.frames.picture());
        care.outage = Some(Outage {
            since,
            counts_from: since,
            reason,
            next: Next::Nothing,
            pressed: false,
            waits_for_display: false,
            picture,
            step: 0,
            tries: 0,
        });
    }

    /// The open capture is over by its own doing.
    fn lost(self: &Arc<Self>, care: &mut Care, error: AmbilightCaptureError) {
        let now = self.time.now();
        if let Some(session) = &care.session {
            if care.outage.is_none() && self.has_shown(session) {
                care.policy.showed_since(session.began);
            }
            // The first reason is kept, so one the capture gave itself stands.
            session.writer.fail(error.clone());
        }
        let error = self.frames.failure().unwrap_or(error);
        warn!(
            "[capture-recovery] the capture stopped: {}",
            error.as_reason()
        );
        self.close_capture(care);
        if care.outage.is_none() {
            care.policy.stopped(now);
            self.begin_outage(care, now, None);
            if self.started_by != StartedBy::Press && self.frames.picture().is_none() {
                self.frames.hold(black());
            }
        }
        self.failed(care, error, now);
        self.tend(care);
    }

    /// An open failed, or what it opened did.
    fn failed(&self, care: &mut Care, error: AmbilightCaptureError, now: Instant) {
        self.watch.note(&error);
        let Some(outage) = care.outage.as_mut() else {
            return;
        };
        outage.next = if outage.pressed {
            // It came while this one was under way, and still gets its own.
            Next::Open(now)
        } else {
            care.policy
                .after(Cause::of(&error), now, self.opener.can_ask())
        };
        outage.reason = Some(error);
    }

    /// The slot reads as failed: the capture said so itself, on its own thread.
    fn hear_a_failure(self: &Arc<Self>) {
        let mut care = self.care();
        if care.closed || care.outage.is_some() {
            return;
        }
        if let Some(error) = self.frames.failure() {
            self.lost(&mut care, error);
        }
    }

    /// Makes sure the recovery thread runs.
    fn tend(self: &Arc<Self>, care: &mut Care) {
        self.bell.notify_all();
        if care.tended || care.closed {
            return;
        }
        let tending = Arc::clone(self);
        let spawned = thread::Builder::new()
            .name("capture-recovery".into())
            .spawn(move || tending.recover());
        match spawned {
            Ok(_) => care.tended = true,
            // The next look, a second away, asks again.
            Err(error) => warn!("[capture-recovery] no thread: {error}"),
        }
    }

    /// The recovery thread. It is there only while something is wrong.
    fn recover(self: Arc<Self>) {
        let mut care = self.care();
        loop {
            let until = match self.turn(&mut care) {
                Turn::Done => {
                    care.tended = false;
                    return;
                }
                Turn::Sleep(until) => until,
            };
            let left = until.saturating_duration_since(self.time.now());
            if left.is_zero() {
                continue;
            }
            care = self
                .bell
                .wait_timeout(care, self.time.nap(left))
                .unwrap_or_else(|err| err.into_inner())
                .0;
        }
    }

    fn turn(self: &Arc<Self>, care: &mut Care) -> Turn {
        if care.closed {
            return Turn::Done;
        }
        let now = self.time.now();
        self.follow_target(care, now);
        self.look_at_session(care, now);
        self.fade(care, now);
        self.open_when_due(care, now);

        let Some(outage) = &care.outage else {
            return Turn::Done;
        };
        let mut until = now + UNTIL_RUNG;
        if care.session.is_some() {
            until = until.min(now + LOOK_EVERY);
        } else if !care.opening && !self.watch.is_away() {
            match outage.next {
                Next::Open(at) | Next::LookForConsent(at) => until = until.min(at),
                Next::Nothing => {}
            }
        }
        if outage.picture.is_some() {
            let step = FADE / FADE_STEPS;
            until = until.min(outage.since + HOLD + step * outage.step);
        }
        Turn::Sleep(until)
    }

    /// The capture is told of another display, or that there is none.
    fn follow_target(&self, care: &mut Care, now: Instant) {
        // An open under way is let finish; its display is compared with the target after it.
        if care.opening || care.followed == Some(self.plan.target.revision()) {
            return;
        }
        let (revision, target) = self.plan.target.read();
        if self.watch.is_away() && target != CaptureTarget::Waiting {
            return;
        }
        care.followed = Some(revision);
        care.ahead = (care.told != Some(revision)).then_some((revision, now));
        care.policy.closed();
        care.policy.renew(now);
        self.close_capture(care);
        // From here on whatever the capture before it still sends counts for nothing.
        let writer = self.frames.begin_session();
        let waits = target == CaptureTarget::Waiting;
        if waits {
            info!("[capture-recovery] no display to capture; waiting for one");
            writer.fail(NOT_FOUND);
        }
        if care.outage.is_none() {
            self.begin_outage(care, now, None);
        }
        let Some(outage) = care.outage.as_mut() else {
            return;
        };
        let waited = std::mem::replace(&mut outage.waits_for_display, waits);
        if waits {
            outage.reason = Some(NOT_FOUND);
            outage.next = Next::Nothing;
            if outage.step == 0 {
                // The capture stopped a moment before the display list said why. The windows are told of
                // a missing display this long after the list, and the lights go dark with it.
                outage.since = now;
            }
        } else {
            outage.next = Next::Open(now);
            if waited {
                // Nothing is wrong with the display that is there now.
                outage.reason = None;
                outage.counts_from = now;
            }
        }
    }

    /// Whether the capture that is open has shown something by now.
    fn look_at_session(self: &Arc<Self>, care: &mut Care, now: Instant) {
        let Some(session) = &care.session else {
            return;
        };
        if self.has_shown(session) {
            if let Some(session) = care.session.as_mut() {
                session.showed = true;
            }
            care.policy.showed(now);
            if let Some(outage) = care.outage.take() {
                info!(
                    "[capture-recovery] the picture is back after {:.1} s and {} tries",
                    now.saturating_duration_since(outage.since).as_secs_f32(),
                    outage.tries
                );
            }
        } else if now.saturating_duration_since(session.began) >= FIRST_FRAME {
            self.tell_of_its_silence();
            self.lost(care, AmbilightCaptureError::FrameUnavailable);
        }
    }

    /// The open capture is given up for want of a first picture, unless it said itself what is wrong.
    fn tell_of_its_silence(&self) {
        if self.frames.newest_session_failed() {
            return;
        }
        if let Some(OpenedCapture::Pushed(session)) = self.capture().as_mut() {
            session.gave_nothing();
        }
    }

    /// Ten seconds of the last picture, then dark over two: a scene that stands for minutes claims a
    /// picture we do not have.
    fn fade(&self, care: &mut Care, now: Instant) {
        let Some(outage) = care.outage.as_mut() else {
            return;
        };
        let Some(picture) = &outage.picture else {
            return;
        };
        let dimming = now.saturating_duration_since(outage.since + HOLD);
        if now < outage.since + HOLD {
            return;
        }
        let step = (dimming.as_millis() / (FADE / FADE_STEPS).as_millis()) as u32 + 1;
        let step = step.min(FADE_STEPS);
        if step <= outage.step {
            return;
        }
        // Refused once the capture has a picture of its own.
        self.frames.hold(faded(picture, step));
        outage.step = step;
        if step == FADE_STEPS {
            outage.picture = None;
        }
    }

    fn open_when_due(self: &Arc<Self>, care: &mut Care, now: Instant) {
        if care.opening || care.session.is_some() || self.watch.is_away() {
            return;
        }
        let Some(outage) = &care.outage else {
            return;
        };
        let look_first = match outage.next {
            Next::Open(at) if now >= at => false,
            Next::LookForConsent(at) if now >= at => true,
            _ => return,
        };
        if look_first && !outage.pressed && !self.opener.has_consent() {
            self.failed(care, PERMISSION_DENIED, now);
            return;
        }
        self.open(care, now);
    }

    fn open(self: &Arc<Self>, care: &mut Care, now: Instant) {
        let (revision, target) = self.plan.target.read();
        care.followed = Some(revision);
        let Some(outage) = care.outage.as_mut() else {
            return;
        };
        if target == CaptureTarget::Waiting {
            // Written since `follow_target` looked. The next turn follows it.
            care.followed = None;
            return;
        }
        outage.tries += 1;
        let started_by = if std::mem::take(&mut outage.pressed) {
            StartedBy::Press
        } else {
            StartedBy::Unattended
        };
        let before = self.newest_seq();
        let writer = self.frames.begin_session();
        if let Some(error) = self.barred(started_by) {
            writer.fail(error.clone());
            self.failed(care, error, now);
            return;
        }
        let order = OpenOrder {
            target,
            interval: self.plan.interval,
            started_by,
        };
        if let Err(failure) = self.open_beside(care, order, writer.clone(), before) {
            writer.fail(failure.clone());
            self.failed(care, failure, now);
        }
    }

    /// Opens on a thread of its own, so one that hangs holds up neither the fade nor an Off.
    fn open_beside(
        self: &Arc<Self>,
        care: &mut Care,
        order: OpenOrder,
        frames: SessionWriter,
        before: u64,
    ) -> Result<(), AmbilightCaptureError> {
        let opening = Arc::clone(self);
        thread::Builder::new()
            .name("capture-open".into())
            .spawn(move || {
                let opened = catch_unwind(AssertUnwindSafe(|| {
                    opening.opener.open(&order, frames.clone())
                }));
                let answer = match opened {
                    Ok(Ok(capture)) => Answer::Opened(capture),
                    Ok(Err(error)) => Answer::Failed(error),
                    Err(_) => Answer::Panicked,
                };
                opening.opened(answer, frames, before);
            })
            .map_err(|error| {
                warn!("[capture-recovery] no thread to open on: {error}");
                AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_THREAD_START_FAILED")
            })?;
        care.opening = true;
        Ok(())
    }

    fn opened(self: &Arc<Self>, answer: Answer, writer: SessionWriter, before: u64) {
        let mut care = self.care();
        care.opening = false;
        if care.closed {
            drop(care);
            // Off came meanwhile. Dropped here: never on the worker's thread, and nobody waits.
            drop(answer);
            return;
        }
        if matches!(care.first, FirstOpen::Awaited) {
            care.first = FirstOpen::Answered(answer);
            self.bell.notify_all();
            return;
        }
        self.land(&mut care, answer, writer, before);
        self.tend(&mut care);
    }

    fn land(&self, care: &mut Care, answer: Answer, writer: SessionWriter, before: u64) {
        let failure = answer.failure();
        let panicked = matches!(answer, Answer::Panicked);
        if let Answer::Opened(capture) = answer {
            self.install(care, capture, writer.clone(), before);
        }
        if let Some(error) = failure {
            writer.fail(error.clone());
            self.failed(care, error, self.time.now());
        }
        if let Some(outage) = care.outage.as_mut().filter(|_| panicked) {
            outage.next = Next::Nothing;
        }
    }

    /// The first open's answer; `None` once the start has waited long enough and goes on without a
    /// picture. The open goes on too, and what it comes to lands like a later one's.
    fn first_answer(self: &Arc<Self>, order: OpenOrder, writer: &SessionWriter) -> Option<Answer> {
        let began = self.time.now();
        let until = began + self.time.start_waits();
        let mut care = self.care();
        if let Err(error) = self.open_beside(&mut care, order, writer.clone(), 0) {
            return Some(Answer::Failed(error));
        }
        care.first = FirstOpen::Awaited;
        loop {
            let left = until.saturating_duration_since(self.time.now());
            match std::mem::replace(&mut care.first, FirstOpen::Over) {
                FirstOpen::Answered(answer) => return Some(answer),
                _ if left.is_zero() => {
                    // Under the same lock: an answer from here on finds an outage to end.
                    let error = AmbilightCaptureError::FrameUnavailable;
                    self.start_without_a_picture(&mut care, began, error);
                    return None;
                }
                awaited => care.first = awaited,
            }
            care = self
                .bell
                .wait_timeout(care, self.time.nap(left))
                .unwrap_or_else(|err| err.into_inner())
                .0;
        }
    }

    /// The start goes on in the dark: `error` is why there is no picture, or that the open has not
    /// answered.
    fn start_without_a_picture(
        self: &Arc<Self>,
        care: &mut Care,
        since: Instant,
        error: AmbilightCaptureError,
    ) {
        info!(
            "[capture-recovery] started without a picture: {}",
            error.as_reason()
        );
        self.frames.hold(black());
        self.begin_outage(care, since, Some(error));
        if let Some(outage) = care.outage.as_mut() {
            // Black already.
            outage.picture = None;
            // After an open that is still under way; whatever it comes to says better.
            outage.next = Next::Open(since);
        }
        self.tend(care);
    }

    /// The displays changed, or the user is back: what failed before may work now.
    pub(super) fn something_changed(self: &Arc<Self>) {
        let now = self.time.now();
        let mut care = self.care();
        if care.closed {
            return;
        }
        let revision = self.plan.target.revision();
        care.told = Some(revision);
        // The target is written a moment before this, and the loop can wake in between. Opened once more, a
        // system that asks the user would ask twice.
        let followed_already = care.ahead.take().is_some_and(|(ahead, at)| {
            ahead == revision && now.saturating_duration_since(at) < NEWS_COMES_WITHIN
        });
        if followed_already {
            return;
        }
        let renewed = match care.outage.as_mut() {
            Some(outage) if !outage.waits_for_display => match outage.cause() {
                Some(Cause::Passing | Cause::StartRefused | Cause::Refused) => {
                    outage.next = Next::Open(now);
                    true
                }
                Some(Cause::Permission) => {
                    outage.next = Next::LookForConsent(now);
                    true
                }
                _ => false,
            },
            _ => false,
        };
        if renewed {
            care.policy.renew(now);
        }
        if renewed || care.followed != Some(revision) {
            self.tend(&mut care);
        }
    }

    pub(super) fn failure(&self) -> Option<AmbilightCaptureError> {
        self.frames.failure()
    }

    pub(super) fn waits_for_display(&self) -> bool {
        let care = self.care();
        !care.closed
            && care
                .outage
                .as_ref()
                .is_some_and(|outage| outage.waits_for_display)
    }

    pub(super) fn stopped(&self) -> Option<StoppedCapture> {
        let care = self.care();
        let outage = care.outage.as_ref()?;
        let reason = outage.reason.as_ref()?;
        if outage.waits_for_display {
            return None;
        }
        let now = self.time.now();
        let recovery = if outage.needs_the_user() {
            CaptureRecovery::NeedsUser
        } else if care.policy.keeps_stopping(now) {
            CaptureRecovery::KeepsStopping
        } else if now.saturating_duration_since(outage.counts_from) >= TELL_AFTER {
            CaptureRecovery::Retrying
        } else {
            return None;
        };
        Some(StoppedCapture {
            reason: reason.as_reason(),
            recovery,
        })
    }

    fn state(&self) -> SourceState {
        let care = self.care();
        match &care.outage {
            Some(outage) if outage.waits_for_display => SourceState::WaitsForDisplay {
                dark: outage.picture.is_none(),
            },
            Some(outage) if outage.needs_the_user() => SourceState::NeedsUser,
            Some(outage) if outage.reason.is_some() => SourceState::Retrying,
            Some(_) => SourceState::Live,
            None if self.frames.failed() => SourceState::Retrying,
            None => SourceState::Live,
        }
    }

    fn press(self: &Arc<Self>) {
        self.hear_a_failure();
        self.watch.pressed();
        let mut care = self.care();
        let now = self.time.now();
        care.policy.press(now);
        if let Some(outage) = care.outage.as_mut() {
            if !outage.waits_for_display {
                outage.pressed = true;
                outage.next = Next::Open(now);
            }
            self.tend(&mut care);
        }
    }

    /// Once a second, for what no callback tells.
    fn look(self: &Arc<Self>) {
        let (ended, size, outdated) = match self.capture().as_mut() {
            Some(OpenedCapture::Pushed(session)) => (
                session.ended(),
                session.display_size(),
                session.is_outdated(),
            ),
            _ => (None, None, false),
        };
        let mut care = self.care();
        if care.closed {
            return;
        }
        let now = self.time.now();
        if care.outage.is_some() {
            // Its thread may not have started.
            self.tend(&mut care);
            return;
        }
        if let Some(error) = ended.or_else(|| self.frames.failure()) {
            self.lost(&mut care, error);
            return;
        }
        // The way another display is taken: the picture is held, and nothing went wrong.
        if outdated && care.followed.take().is_some() {
            info!(
                "[capture-recovery] the display changed the way it is captured; opening it again"
            );
        }
        if care.followed != Some(self.plan.target.revision()) {
            if !self.watch.is_away() {
                self.tend(&mut care);
            }
            return;
        }
        let newest = self.newest_seq();
        let Some(session) = care.session.as_mut() else {
            return;
        };
        if !self.has_shown(session) {
            if self.started_by == StartedBy::Press {
                // The one look of a start that waited for its first frame in vain, and fails now.
                self.tell_of_its_silence();
                return;
            }
            // A start nobody pressed does not fail for being slow. The worker warms up on black.
            let since = session.began;
            self.begin_outage(&mut care, since, None);
            self.frames.hold(black());
            self.tend(&mut care);
            return;
        }
        if let Some(size) = size {
            if session.size.replace(size).is_some_and(|was| was != size) {
                session.resized = Some((now, newest));
            }
        }
        match session.resized {
            Some((_, before)) if before != newest => session.resized = None,
            Some((at, _)) if now.saturating_duration_since(at) >= REPAINTED_WITHIN => {
                info!("[capture-recovery] no frame since the display changed; opening it again");
                care.followed = None;
                self.tend(&mut care);
            }
            _ => {}
        }
    }
}

pub(super) struct SupervisedSource {
    shared: Arc<Shared>,
    /// The worker waits on the slot; else it fetches at its own pace.
    waits_on_slot: bool,
    showed: bool,
    /// Since when every grab has failed.
    grabs_fail_since: Option<Instant>,
    /// The held frame handed out last to a worker that fetches.
    handed: u64,
}

impl SupervisedSource {
    pub(super) fn open(
        opener: &Arc<dyn OpenCapture>,
        plan: &CapturePlan,
    ) -> Result<Self, AmbilightCaptureError> {
        let (started_by, watch) = opener.run();
        watch.begins(started_by);
        let (revision, target) = plan.target.read();
        let time = opener.time();
        let shared = Arc::new(Shared {
            opener: Arc::clone(opener),
            plan: plan.clone(),
            started_by,
            watch,
            frames: LatestFrame::new(),
            capture: Mutex::default(),
            care: Mutex::new(Care {
                closed: false,
                policy: Policy::default(),
                followed: Some(revision),
                told: None,
                ahead: None,
                session: None,
                opening: false,
                first: FirstOpen::Over,
                outage: None,
                tended: false,
                grabbed: None,
            }),
            bell: Condvar::new(),
            time,
        });
        let waits = target == CaptureTarget::Waiting;
        let refused = if waits {
            Some(NOT_FOUND)
        } else {
            shared.barred(started_by)
        };
        let writer = shared.frames.begin_session();
        let began = shared.time.now();
        let answer = match refused {
            Some(error) => Some(Answer::Failed(error)),
            None => {
                let order = OpenOrder {
                    target,
                    interval: plan.interval,
                    started_by,
                };
                shared.first_answer(order, &writer)
            }
        };
        let pushed = match &answer {
            Some(Answer::Opened(OpenedCapture::Pushed(_))) => true,
            Some(Answer::Opened(OpenedCapture::Pulled(_))) => false,
            _ => !opener.is_pulled(),
        };
        let mut care = shared.care();
        match answer {
            Some(Answer::Opened(capture)) => shared.install(&mut care, capture, writer, 0),
            None => {}
            Some(answer) => {
                let error = answer
                    .failure()
                    .unwrap_or(AmbilightCaptureError::FrameUnavailable);
                let stays = waits
                    || match started_by {
                        StartedBy::Press => false,
                        StartedBy::Launch => !Cause::of(&error).needs_the_user(),
                        StartedBy::Unattended => true,
                    };
                if !stays {
                    return Err(error);
                }
                shared.start_without_a_picture(&mut care, began, error.clone());
                if waits {
                    writer.fail(error);
                    if let Some(outage) = care.outage.as_mut() {
                        outage.waits_for_display = true;
                        outage.next = Next::Nothing;
                    }
                } else {
                    shared.land(&mut care, answer, writer, 0);
                }
            }
        }
        drop(care);
        shared.watch.watches(&shared);
        Ok(Self {
            shared,
            waits_on_slot: pushed,
            showed: false,
            grabs_fail_since: None,
            handed: 0,
        })
    }

    fn note_picture(&mut self) {
        if !self.showed {
            self.showed = true;
            self.shared.watch.showed();
        }
    }

    fn grabbed(&mut self, frame: &Arc<CapturedFrame>) {
        self.grabs_fail_since = None;
        self.note_picture();
        let mut care = self.shared.care();
        care.grabbed = Some(Arc::clone(frame));
        if let Some(session) = care.session.as_mut().filter(|session| !session.showed) {
            session.showed = true;
            // Clears the failure of the capture before it.
            session.writer.publish(Arc::clone(frame));
            self.shared.bell.notify_all();
        }
    }

    fn grab_failed(
        &mut self,
        error: AmbilightCaptureError,
    ) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        let now = self.shared.time.now();
        let since = *self.grabs_fail_since.get_or_insert(now);
        let mut care = self.shared.care();
        let starting =
            care.outage.is_some() || (self.shared.started_by != StartedBy::Press && !self.showed);
        if !starting && now.saturating_duration_since(since) < GRABS_FAIL_FOR {
            return Err(error);
        }
        self.grabs_fail_since = None;
        self.shared.lost(&mut care, error);
        drop(care);
        self.read_slot()
    }

    /// What the slot shows. A worker that waits on it hears of each frame once; one that fetches
    /// would be handed the same one for ever, so it is told of the failure behind it instead.
    fn read_slot(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        let mut shown = self.shared.frames.latest();
        if shown.is_err() && self.shared.frames.failed() {
            self.shared.hear_a_failure();
            shown = self.shared.frames.latest();
        }
        let frame = shown?;
        if !frame.held {
            self.note_picture();
        } else if !self.waits_on_slot {
            if self.handed == frame.seq {
                if let Some(failure) = self.shared.frames.failure() {
                    return Err(failure);
                }
            }
            self.handed = frame.seq;
        }
        Ok(frame)
    }
}

impl AmbilightFrameSource for SupervisedSource {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        if self.waits_on_slot {
            return self.read_slot();
        }
        let grab = match self.shared.capture().as_mut() {
            Some(OpenedCapture::Pulled(source)) => Some(source.capture_frame()),
            _ => None,
        };
        match grab {
            Some(Ok(frame)) => {
                self.grabbed(&frame);
                Ok(frame)
            }
            Some(Err(error)) => self.grab_failed(error),
            None => self.read_slot(),
        }
    }

    fn frame_signal(&self) -> Option<Arc<LatestFrame>> {
        self.waits_on_slot.then(|| Arc::clone(&self.shared.frames))
    }

    fn state(&self) -> SourceState {
        self.shared.state()
    }

    fn retry_now(&self) -> bool {
        self.shared.press();
        true
    }

    fn tick(&mut self) {
        self.shared.look();
    }
}

impl Drop for SupervisedSource {
    /// Never waits: an open under way is let go of, and closes what it opened when it is done.
    fn drop(&mut self) {
        let mut care = self.shared.care();
        care.closed = true;
        self.shared.bell.notify_all();
        self.shared.close_capture(&mut care);
    }
}
