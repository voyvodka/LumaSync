//! When a capture that stopped is opened again, as a rule with no clock and no thread of its own.
//! docs/architecture/capture-source.md, "A capture comes back by itself".

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use super::super::{reasons, AmbilightCaptureError};

/// The lights keep the last picture this long after a capture went, then go dark over `FADE`.
pub(super) const HOLD: Duration = Duration::from_secs(10);
pub(super) const FADE: Duration = Duration::from_secs(2);

/// A capture that opened and brings no picture for this long has failed: a still screen sends its
/// first frame like any other.
pub(super) const FIRST_FRAME: Duration = Duration::from_secs(3);

/// The first pause also lets macOS finish a stream that just stopped.
const LADDER: [Duration; 8] = [
    Duration::from_millis(500),
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(4),
    Duration::from_secs(8),
    Duration::from_secs(15),
    Duration::from_secs(30),
    SLOWEST,
];

/// Never the end of it: installing a graphics driver takes minutes.
const SLOWEST: Duration = Duration::from_secs(60);

/// A capture that lasted this long starts the ladder over when it goes.
const STEADY: Duration = Duration::from_secs(10);

/// This many captures in `FLAP_WINDOW` that each showed something and stopped are asked for at the
/// slowest pace, so the lights cannot blink.
const FLAPS: usize = 5;
const FLAP_WINDOW: Duration = Duration::from_secs(600);

/// A refusal is asked about once more, in case it was a passing fault.
const REFUSED_AGAIN: Duration = Duration::from_secs(5);

/// A start that Windows refuses without a reason leaves graphics memory behind (`start_order.rs`), so
/// these are all of them without the user: long enough for a driver to come up, and then no more.
const START_REFUSED_AGAIN: [Duration; 5] = [
    LADDER[0],
    Duration::from_secs(2),
    Duration::from_secs(8),
    Duration::from_secs(30),
    Duration::from_secs(120),
];

/// How often a missing permission is looked at, without asking for it.
const CONSENT_AGAIN: Duration = Duration::from_secs(10);

/// Counted from the first failure, or from the change that was worth a try at once. Where an open can
/// raise the system's own question, there are no more than these after it without the user.
const WHERE_AN_OPEN_CAN_ASK: [Duration; 2] = [Duration::from_secs(2), Duration::from_secs(30)];

/// What a failure leaves to do about it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Cause {
    /// It may work the next time.
    Passing,
    /// The same, at a price.
    StartRefused,
    Refused,
    /// The macOS permission is missing.
    Permission,
    StoppedByUser,
    Unsupported,
}

impl Cause {
    pub(super) fn of(error: &AmbilightCaptureError) -> Self {
        let AmbilightCaptureError::InvalidFrame(code) = error else {
            return Self::Passing;
        };
        match *code {
            "AMBILIGHT_CAPTURE_SESSION_START_FAILED" => Self::StartRefused,
            reasons::ACCESS_REFUSED => Self::Refused,
            reasons::STOPPED_BY_USER => Self::StoppedByUser,
            "AMBILIGHT_CAPTURE_PERMISSION_DENIED" => Self::Permission,
            "AMBILIGHT_CAPTURE_UNSUPPORTED_PLATFORM" => Self::Unsupported,
            _ => Self::Passing,
        }
    }

    /// Trying again by itself is not what brings this one back.
    pub(super) fn needs_the_user(self) -> bool {
        !matches!(self, Self::Passing | Self::StartRefused)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Next {
    Open(Instant),
    /// Look whether the permission is there now, and open only then.
    LookForConsent(Instant),
    /// Nothing until the user acts, or something about the computer changes.
    Nothing,
}

#[derive(Debug, Default)]
pub(super) struct Policy {
    rung: usize,
    flaps: VecDeque<Instant>,
    /// When the newest capture showed its first picture.
    showed_at: Option<Instant>,
    refusals: usize,
    refused_starts: usize,
    /// Tries handed out of `WHERE_AN_OPEN_CAN_ASK`, and the moment they are counted from: an outage
    /// can be an hour old when something changes.
    could_ask: usize,
    asked_since: Option<Instant>,
}

impl Policy {
    pub(super) fn showed(&mut self, now: Instant) {
        self.showed_at = Some(now);
        self.refusals = 0;
        self.refused_starts = 0;
        self.could_ask = 0;
        self.asked_since = None;
    }

    /// A capture that showed something from `began` on, where nobody noted its first picture.
    pub(super) fn showed_since(&mut self, began: Instant) {
        if self.showed_at.is_none() {
            self.showed(began);
        }
    }

    /// A capture that showed something stopped by itself.
    pub(super) fn stopped(&mut self, now: Instant) {
        // An outage of its own: a press made while all was well is no start of it.
        self.asked_since = None;
        let Some(showed_at) = self.showed_at.take() else {
            return;
        };
        if now.saturating_duration_since(showed_at) >= STEADY {
            self.rung = 0;
        }
        self.flaps.push_back(now);
        while self.flaps.len() > FLAPS {
            self.flaps.pop_front();
        }
    }

    /// One that was closed on purpose says nothing about the next.
    pub(super) fn closed(&mut self) {
        self.showed_at = None;
    }

    pub(super) fn keeps_stopping(&self, now: Instant) -> bool {
        self.flaps.len() == FLAPS
            && self
                .flaps
                .front()
                .is_some_and(|&first| now.saturating_duration_since(first) < FLAP_WINDOW)
    }

    /// What follows a failure at `now`.
    pub(super) fn after(&mut self, cause: Cause, now: Instant, open_can_ask: bool) -> Next {
        match cause {
            Cause::StoppedByUser | Cause::Unsupported => Next::Nothing,
            Cause::Permission => Next::LookForConsent(now + CONSENT_AGAIN),
            Cause::Refused => {
                self.refusals += 1;
                if self.refusals > 1 {
                    Next::Nothing
                } else {
                    Next::Open(now + REFUSED_AGAIN)
                }
            }
            Cause::Passing | Cause::StartRefused if open_can_ask => {
                let pause = if self.keeps_stopping(now) {
                    SLOWEST
                } else {
                    LADDER[0]
                };
                let since = *self.asked_since.get_or_insert(now);
                let again = WHERE_AN_OPEN_CAN_ASK.get(self.could_ask);
                self.could_ask += 1;
                again.map_or(Next::Nothing, |&after| {
                    Next::Open((since + after).max(now + pause))
                })
            }
            Cause::StartRefused => {
                let again = START_REFUSED_AGAIN.get(self.refused_starts);
                self.refused_starts += 1;
                again.map_or(Next::Nothing, |&pause| Next::Open(now + pause))
            }
            Cause::Passing if self.keeps_stopping(now) => Next::Open(now + SLOWEST),
            Cause::Passing => {
                let pause = LADDER[self.rung.min(LADDER.len() - 1)];
                self.rung += 1;
                Next::Open(now + pause)
            }
        }
    }

    /// Something about the computer changed, so what failed before may work now. The open made for it
    /// at once is none of the pauses.
    pub(super) fn renew(&mut self, now: Instant) {
        self.rung = 0;
        self.refusals = 0;
        self.refused_starts = 0;
        self.could_ask = 0;
        self.asked_since = Some(now);
    }

    pub(super) fn press(&mut self, now: Instant) {
        self.renew(now);
        self.flaps.clear();
    }
}
