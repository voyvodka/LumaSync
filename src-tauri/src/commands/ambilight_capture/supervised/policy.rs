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

#[cfg(test)]
mod tests {
    use super::*;

    const fn code(code: &'static str) -> AmbilightCaptureError {
        AmbilightCaptureError::InvalidFrame(code)
    }

    fn secs(secs: f32) -> Duration {
        Duration::from_millis((secs * 1000.0).round() as u64)
    }

    /// The pauses before the next `tries` opens, each of which fails at once.
    fn pauses(policy: &mut Policy, start: Instant, tries: usize) -> Vec<f32> {
        let mut now = start;
        (0..tries)
            .map(|_| {
                let Next::Open(at) = policy.after(Cause::Passing, now, false) else {
                    panic!("a passing failure is always tried again");
                };
                let pause = at - now;
                now = at;
                pause.as_secs_f32()
            })
            .collect()
    }

    #[test]
    fn each_failure_says_what_can_be_done() {
        for (error, cause) in [
            (AmbilightCaptureError::FrameUnavailable, Cause::Passing),
            (code("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND"), Cause::Passing),
            (code("AMBILIGHT_CAPTURE_DEVICE_LOST"), Cause::Passing),
            (
                code("AMBILIGHT_CAPTURE_SESSION_START_FAILED"),
                Cause::StartRefused,
            ),
            (code("AMBILIGHT_CAPTURE_STREAM_STOPPED"), Cause::Passing),
            (code("AMBILIGHT_CAPTURE_D3D_INIT_FAILED"), Cause::Passing),
            (code("AMBILIGHT_CAPTURE_ACCESS_REFUSED"), Cause::Refused),
            (
                code("AMBILIGHT_CAPTURE_PERMISSION_DENIED"),
                Cause::Permission,
            ),
            (
                code("AMBILIGHT_CAPTURE_STOPPED_BY_USER"),
                Cause::StoppedByUser,
            ),
            (
                code("AMBILIGHT_CAPTURE_UNSUPPORTED_PLATFORM"),
                Cause::Unsupported,
            ),
        ] {
            assert_eq!(Cause::of(&error), cause, "{error:?}");
        }
    }

    #[test]
    fn the_pauses_grow_to_a_minute_and_never_end() {
        let mut policy = Policy::default();
        assert_eq!(
            pauses(&mut policy, Instant::now(), 11),
            [0.5, 1.0, 2.0, 4.0, 8.0, 15.0, 30.0, 60.0, 60.0, 60.0, 60.0]
        );
    }

    #[test]
    fn a_capture_that_dies_young_goes_on_up_the_ladder() {
        let start = Instant::now();
        let mut policy = Policy::default();
        pauses(&mut policy, start, 3);
        policy.showed(start);
        policy.stopped(start + secs(9.0));
        assert_eq!(pauses(&mut policy, start, 1), [4.0]);

        policy.showed(start);
        policy.stopped(start + secs(10.0));
        assert_eq!(pauses(&mut policy, start, 1), [0.5]);
    }

    #[test]
    fn five_short_captures_in_ten_minutes_slow_it_to_a_minute() {
        let start = Instant::now();
        let mut policy = Policy::default();
        for flap in 0..5_u8 {
            assert!(!policy.keeps_stopping(start), "after {flap}");
            let showed = start + secs(20.0 * f32::from(flap));
            policy.showed(showed);
            policy.stopped(showed + secs(15.0));
        }
        let fifth = start + secs(95.0);
        assert!(policy.keeps_stopping(fifth));
        assert_eq!(pauses(&mut policy, fifth, 3), [60.0; 3]);
        // The first of the five is ten minutes old.
        assert!(!policy.keeps_stopping(start + secs(615.0)));

        policy.press(fifth);
        assert!(!policy.keeps_stopping(fifth));
        assert_eq!(pauses(&mut policy, fifth, 1), [0.5]);
    }

    #[test]
    fn five_short_captures_slow_it_where_an_open_can_ask_and_two_opens_stay_the_most() {
        let mut now = Instant::now();
        let mut policy = Policy::default();
        for _ in 0..FLAPS {
            policy.showed(now);
            policy.stopped(now);
        }
        for pause in [60.0, 60.0] {
            let next = policy.after(Cause::Passing, now, true);
            assert_eq!(next, Next::Open(now + secs(pause)));
            now += secs(pause);
        }
        let next = policy.after(Cause::Passing, now, true);
        assert_eq!(next, Next::Nothing);
    }

    /// Installing a graphics driver resets the device many times over.
    #[test]
    fn twenty_resets_in_a_row_still_end_in_another_try() {
        let mut now = Instant::now();
        let mut policy = Policy::default();
        for _ in 0..20 {
            policy.showed(now);
            now += secs(3.0);
            policy.stopped(now);
            assert!(matches!(
                policy.after(Cause::Passing, now, false),
                Next::Open(_)
            ));
        }
    }

    #[test]
    fn a_capture_closed_on_purpose_counts_as_no_stop() {
        let now = Instant::now();
        let mut policy = Policy::default();
        for _ in 0..FLAPS + 1 {
            policy.showed(now);
            policy.closed();
            policy.stopped(now);
        }
        assert!(!policy.keeps_stopping(now));
    }

    #[test]
    fn a_refusal_is_asked_about_once_more_and_again_when_something_changes() {
        let now = Instant::now();
        let mut policy = Policy::default();
        let after = |policy: &mut Policy| policy.after(Cause::Refused, now, false);
        assert_eq!(after(&mut policy), Next::Open(now + secs(5.0)));
        assert_eq!(after(&mut policy), Next::Nothing);
        policy.renew(now);
        assert_eq!(after(&mut policy), Next::Open(now + secs(5.0)));
    }

    #[test]
    fn a_start_refused_without_a_reason_is_tried_five_times_more() {
        let now = Instant::now();
        let mut policy = Policy::default();
        let after = |policy: &mut Policy| policy.after(Cause::StartRefused, now, false);
        for _ in 0..2 {
            for pause in [0.5, 2.0, 8.0, 30.0, 120.0] {
                assert_eq!(after(&mut policy), Next::Open(now + secs(pause)));
            }
            assert_eq!(after(&mut policy), Next::Nothing);
            policy.renew(now);
        }
        assert!(!Cause::StartRefused.needs_the_user());
    }

    #[test]
    fn where_an_open_can_ask_there_are_two_without_the_user() {
        let since = Instant::now();
        let mut policy = Policy::default();
        let after = |policy: &mut Policy, now| policy.after(Cause::Passing, now, true);
        assert_eq!(after(&mut policy, since), Next::Open(since + secs(2.0)));
        assert_eq!(
            after(&mut policy, since + secs(2.5)),
            Next::Open(since + secs(30.0))
        );
        assert_eq!(after(&mut policy, since + secs(31.0)), Next::Nothing);

        policy.showed(since + secs(40.0));
        let lost = since + secs(50.0);
        assert_eq!(after(&mut policy, lost), Next::Open(lost + secs(2.0)));

        // An hour into that outage the user is back, and the open made for it fails after a while.
        let back = lost + secs(3600.0);
        policy.renew(back);
        assert_eq!(
            after(&mut policy, back + secs(1.0)),
            Next::Open(back + secs(2.0))
        );
        assert_eq!(
            after(&mut policy, back + secs(3.0)),
            Next::Open(back + secs(30.0))
        );
        assert_eq!(after(&mut policy, back + secs(31.0)), Next::Nothing);
    }

    #[test]
    fn a_missing_permission_is_looked_at_and_a_stop_by_the_user_left_alone() {
        let now = Instant::now();
        let mut policy = Policy::default();
        for _ in 0..3 {
            assert_eq!(
                policy.after(Cause::Permission, now, true),
                Next::LookForConsent(now + secs(10.0))
            );
        }
        assert_eq!(policy.after(Cause::StoppedByUser, now, true), Next::Nothing);
        assert_eq!(policy.after(Cause::Unsupported, now, false), Next::Nothing);
    }
}
