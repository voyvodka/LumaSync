//! One light from wanted to left, as a pure machine beside [`crate::lane`]: when to open it, when to
//! try again, when to leave it alone, and what is still owed to it.
//! docs/architecture/light-brands/README.md, "The life of a light".
use crate::driver::{ms, secs, Duration, End, News, Trouble, UserStep};

/// Then every [`LAST_RUNG`], without an end: the app runs for days.
const LADDER: [Duration; 4] = [secs(1), secs(2), secs(5), secs(10)];
const LAST_RUNG: Duration = secs(30);
/// A session that held this long starts the ladder again. Shorter, and a light that loses each one
/// would be opened every few seconds, which can be seen.
const HEALTHY: Duration = secs(60);
/// A driver is still settling when its port is first listed.
const PLUG_SETTLES: Duration = ms(500);
/// Each opening resets a board, so a serial port gets one more try, not before this, and then waits for the
/// plug.
const BOARD_RETRY: Duration = secs(2);
/// Leaving is tried again as it stands this long, for lost packets. After that the usual reason is a
/// wall switch, and whoever flips it wants light: see [`Life::looked`].
const LEAVE_AGAIN: Duration = secs(30);
const LEAVE_GIVEN_UP: Duration = secs(600);
/// A light with a state of its own that cannot say whether it still shows us is believed to for this long
/// after a crash.
const STILL_OURS: Duration = secs(3600);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Want {
    Lit,
    /// Dark for a while, without the user having switched it off: the screen is locked or off, the computer
    /// sleeps. What was saved of the light still counts afterwards. Changes nothing for a light that is
    /// not wanted.
    Paused,
    Left(End),
}

/// What the user is told.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Off,
    Opening,
    Lit,
    /// It answered and has stopped.
    Silent,
    /// A person or another app has it. Until a press.
    Taken,
    Unplugged,
    /// Nothing helps but the user.
    Blocked(Trouble),
}

/// What the thread does next, and what it reports then.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    /// Open the link and run `look`: [`Life::looked`] or [`Life::failed`].
    Open,
    /// Save what `look` read where [`Life::looked`] said so, say [`Life::entering`] and run `enter`: [`Life::entered`] or
    /// [`Life::failed`].
    Enter,
    /// Let the lane send: [`Life::heard`], [`Life::silent`], [`Life::failed`].
    Stream,
    /// Send black for [`End::Dark`], through the lane that ran or one made from the last `look`, then
    /// run `leave`: [`Life::left`] or [`Life::failed`]. What was saved is thrown away when
    /// [`Life::owes`] says no.
    Leave(End),
    /// Run `last_word`: [`Life::said`] or [`Life::failed`].
    LastWord,
    /// Let go of the link: [`Life::closed`].
    Close,
    /// Nothing before this time, or before something happens.
    Wait(Option<Duration>),
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Phase {
    Shut {
        again: Duration,
    },
    Looked,
    Entering,
    Lit,
    Silent,
    /// Somebody else has it, and may find something of ours in it.
    Parting {
        again: Duration,
        /// The user has pressed something here since.
        pressed: bool,
    },
    Taken,
    Unplugged,
    Blocked(Trouble),
    /// The last `leave` failed; the link is still there.
    Leaving {
        again: Duration,
    },
}

/// The light may have been given back to its user since: what is owed, and what was saved, counts only
/// when `look` finds it still ours.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Doubt {
    /// Leaving has failed for too long.
    Late,
    /// An earlier run ended without leaving, and whether a light that cannot tell is still ours then. Or
    /// the cable was out.
    Earlier { recent: bool },
}

pub struct Life {
    /// Found by its plug, not by a search.
    cable: bool,
    /// Opening a serial port resets the board: it stays open while its light is switched on, and is not
    /// opened again and again.
    keep_open: bool,
    want: Want,
    /// `want` was said since this life began. Before that it is how an earlier one meant to end.
    is_told: bool,
    phase: Phase,
    linked: bool,
    rung: usize,
    lit_at: Option<Duration>,
    /// `enter` has begun and `leave` has not got through: the light shows something of ours.
    owed: bool,
    /// The light keeps ours without its power.
    saved: bool,
    /// It is dark for a pause, and still owed what was saved.
    darkened: bool,
    /// When leaving first failed.
    owed_since: Option<Duration>,
    doubt: Option<Doubt>,
    trouble: Option<Trouble>,
}

impl Life {
    pub fn new(cable: bool, keep_open: bool) -> Self {
        Self {
            cable,
            keep_open,
            want: Want::Left(End::PutBack),
            is_told: false,
            phase: Phase::Shut {
                again: Duration::ZERO,
            },
            linked: false,
            rung: 0,
            lit_at: None,
            owed: false,
            saved: false,
            darkened: false,
            owed_since: None,
            doubt: None,
            trouble: None,
        }
    }

    /// An earlier run was cut short and still owes this light its end. `age`: since the app last knew
    /// the light to be its own, so for an end that had been failing for half a minute, for ever.
    /// `has_state`: something was saved of it. Without, there is nothing a user can have set since, and some
    /// lights hold the last picture for good.
    pub fn owing(mut self, end: End, has_state: bool, age: Duration, now: Duration) -> Self {
        self.want = Want::Left(end);
        (self.owed, self.saved) = (true, true);
        self.owed_since = Some(now);
        self.doubt = Some(Doubt::Earlier {
            recent: !has_state || age < STILL_OURS,
        });
        self
    }

    /// The earlier run ended in a pause, see [`Life::is_darkened`].
    pub fn darkened(mut self) -> Self {
        self.darkened = true;
        self
    }

    /// `pressed`: the user chose it. That tries at once and takes a light back; nothing else does.
    pub fn wants(&mut self, want: Want, pressed: bool, now: Duration) {
        let is_first = !std::mem::replace(&mut self.is_told, true);
        // An Off that was never heard. The first word is only that nobody wants the light lit.
        if is_first && self.owed && self.ends_dark() && want != Want::Lit {
            return;
        }
        // A light that is on its way back or off stays so. One that has a new life while the screen is locked
        // is told so first of all.
        let can_pause = self.want == Want::Lit || (is_first && self.owed);
        if want == Want::Paused && !can_pause {
            return;
        }
        let was = std::mem::replace(&mut self.want, want);
        if self.darkened && want == Want::Left(End::Dark) {
            self.settled();
        }
        // It waits for the last word: read without that, what is left of ours would pass for the user's.
        if let Phase::Parting { pressed: since, .. } = &mut self.phase {
            *since |= pressed;
        }
        let waiting = matches!(self.phase, Phase::Shut { .. } | Phase::Leaving { .. });
        let stopped = matches!(
            self.phase,
            Phase::Taken | Phase::Unplugged | Phase::Blocked(_)
        );
        // Whatever it was blocked by may be over, and it still shows our picture.
        let owes_its_end = self.owed && was == Want::Lit && want != Want::Lit;
        let hung = self.phase == Phase::Blocked(Trouble::NeedsUser(UserStep::Replug));
        let is_undone = owes_its_end && !hung && matches!(self.phase, Phase::Blocked(_));
        if (waiting && was != want) || (pressed && (waiting || stopped)) || is_undone {
            self.phase = Phase::Shut { again: now };
            self.rung = 0;
        }
        if want == Want::Lit {
            self.owed_since = None;
            if self.doubt == Some(Doubt::Late) {
                self.doubt = None;
            }
        }
    }

    /// Its port was listed, a search saw it, or the computer woke.
    pub fn found(&mut self, now: Duration) {
        match self.phase {
            Phase::Shut { again } => {
                self.phase = Phase::Shut {
                    again: again.min(now),
                }
            }
            Phase::Unplugged | Phase::Blocked(_) if self.cable => {
                self.phase = Phase::Shut {
                    again: now + PLUG_SETTLES,
                };
                self.rung = 0;
            }
            _ => {}
        }
    }

    pub fn next(&self, now: Duration, has_picture: bool) -> Step {
        let open_at = |again: Duration| {
            if now >= again {
                Step::Open
            } else {
                Step::Wait(Some(again))
            }
        };
        let end = match self.want {
            Want::Lit => None,
            Want::Paused => Some(End::Dark),
            Want::Left(end) => Some(end),
        };
        let is_due = self.owed && !(self.darkened && self.want == Want::Paused);
        match (end, self.phase) {
            (_, Phase::Parting { again, .. }) if now < again => Step::Wait(Some(again)),
            (_, Phase::Parting { .. }) => Step::LastWord,
            (Some(end), phase) if is_due => match phase {
                Phase::Shut { again } => open_at(again),
                // `leave` switches no light on: whoever switched it off since meant that. We did this time.
                Phase::Looked if self.darkened => Step::Enter,
                Phase::Leaving { again } if now < again => Step::Wait(Some(again)),
                Phase::Leaving { .. } | Phase::Looked | Phase::Lit | Phase::Silent => {
                    Step::Leave(end)
                }
                _ => Step::Wait(None),
            },
            (Some(_), _) if self.linked && !self.keep_open => Step::Close,
            (Some(_), _) => Step::Wait(None),
            (None, Phase::Shut { again }) => open_at(again),
            // Nothing is changed on a light before there is a picture for it.
            (None, Phase::Looked) if has_picture => Step::Enter,
            (None, Phase::Lit | Phase::Silent) => Step::Stream,
            (None, _) => Step::Wait(None),
        }
    }

    /// `streaming` as `look` read it. In doubt a light that is no longer in our stream had a power cut:
    /// what it shows is the user's, and nothing is owed to it. `dark` as `look` read it: after a pause a
    /// light that is no longer dark was switched on by somebody.
    ///
    /// Whether the saved `Before` still stands. `false`: what `look` has just read is saved instead.
    pub fn looked(&mut self, streaming: Option<bool>, dark: Option<bool>) -> bool {
        self.linked = true;
        self.phase = Phase::Looked;
        self.trouble = None;
        let ours = match self.doubt.take() {
            _ if self.darkened => dark.or(streaming).unwrap_or(true),
            None => true,
            Some(Doubt::Late) => streaming == Some(true),
            Some(Doubt::Earlier { recent }) => streaming.unwrap_or(recent),
        };
        if !ours {
            self.settled();
        }
        self.owed
    }

    /// From here on it may show something of ours, also when `enter` fails half way. `saved`: the light has
    /// a [`Before`](crate::driver::Before), or [`Driver::KEEPS_OURS`](crate::driver::Driver::KEEPS_OURS).
    pub fn entering(&mut self, saved: bool) {
        self.phase = Phase::Entering;
        (self.owed, self.saved) = (true, saved);
        self.darkened = false;
    }

    pub fn entered(&mut self, now: Duration) {
        self.phase = Phase::Lit;
        self.lit_at = Some(now);
    }

    /// `end` got through. A light that went dark and was not switched off stays owed what was saved, also
    /// when it is wanted again by now.
    pub fn left(&mut self, end: End) {
        self.settled();
        self.darkened = end == End::Dark && self.want != Want::Left(End::Dark);
        self.owed = self.darkened;
        self.phase = Phase::Shut {
            again: Duration::ZERO,
        };
        self.rung = 0;
    }

    /// The last word got through. The light is its new owner's.
    pub fn said(&mut self, now: Duration) {
        self.settled();
        self.rung = 0;
        self.phase = match self.phase {
            Phase::Parting { pressed: true, .. } => Phase::Shut { again: now },
            _ => Phase::Taken,
        };
    }

    pub fn closed(&mut self) {
        self.linked = false;
        if self.phase == Phase::Looked {
            self.phase = Phase::Shut {
                again: Duration::ZERO,
            };
        }
    }

    pub fn heard(&mut self, news: News, now: Duration) {
        match (self.phase, news) {
            (_, News::Noise) => {}
            // It was away, whatever it says: it may have restarted, and shows nothing until it is
            // opened again.
            (Phase::Silent, _) => self.phase = Phase::Shut { again: now },
            (Phase::Lit, News::SessionLost) => {
                self.rate_session(now);
                self.phase = Phase::Shut {
                    again: now + self.climb(),
                }
            }
            (Phase::Lit, News::TakenOver) => {
                self.phase = Phase::Parting {
                    again: now,
                    pressed: false,
                };
                (self.rung, self.owed_since) = (0, None);
            }
            (Phase::Lit, News::Trouble(trouble)) => self.failed(trouble, now),
            _ => {}
        }
    }

    /// The lane has heard nothing for too long. It goes on sending, slowly.
    pub fn silent(&mut self) {
        if self.phase == Phase::Lit {
            self.phase = Phase::Silent;
        }
    }

    /// A script or a write failed. The link is let go of, except between two tries of `leave` or of the
    /// last word.
    pub fn failed(&mut self, trouble: Trouble, now: Duration) {
        let hung = trouble == Trouble::NeedsUser(UserStep::Replug);
        if hung || (trouble == Trouble::Gone && self.cable) {
            // Without its cable a light is dark by itself, and one that hangs is not written to again. But
            // a brightness it has stored is still ours when it comes back.
            if self.owed && self.saved {
                self.doubt = Some(Doubt::Earlier { recent: true });
            } else {
                self.settled();
            }
            self.linked = false;
            self.phase = if hung {
                Phase::Blocked(trouble)
            } else {
                Phase::Unplugged
            };
            return;
        }
        if let Phase::Parting { pressed, .. } = self.phase {
            return self.last_word_failed(trouble, pressed, now);
        }
        if self.want != Want::Lit && self.owed {
            return self.leave_failed(trouble, now);
        }
        self.rate_session(now);
        self.linked = false;
        self.trouble = Some(trouble);
        self.phase = match trouble {
            Trouble::Cancelled => Phase::Shut { again: now },
            Trouble::NeedsPairing | Trouble::NeedsUser(_) | Trouble::Unsupported => {
                Phase::Blocked(trouble)
            }
            _ if self.keep_open && self.rung > 0 => Phase::Blocked(trouble),
            _ => Phase::Shut {
                again: now + self.climb(),
            },
        };
    }

    pub fn state(&self) -> State {
        match (self.want, self.phase) {
            (Want::Left(_) | Want::Paused, _) => State::Off,
            (_, Phase::Shut { .. } | Phase::Looked | Phase::Entering | Phase::Leaving { .. }) => {
                State::Opening
            }
            (_, Phase::Lit) => State::Lit,
            (_, Phase::Silent) => State::Silent,
            (_, Phase::Parting { .. } | Phase::Taken) => State::Taken,
            (_, Phase::Unplugged) => State::Unplugged,
            (_, Phase::Blocked(trouble)) => State::Blocked(trouble),
        }
    }

    /// Why the last opening failed, while it is tried again.
    pub fn trouble(&self) -> Option<Trouble> {
        self.trouble
    }

    pub fn next_try(&self) -> Option<Duration> {
        match self.phase {
            Phase::Shut { again } | Phase::Leaving { again } => Some(again),
            _ => None,
        }
    }

    /// The light still shows something of ours, or is dark because of us. What was saved of it is kept on
    /// disk for as long.
    pub fn owes(&self) -> bool {
        self.owed
    }

    /// The link is to be kept: the light is open, or its end is tried again over it. `false`: whoever holds
    /// it lets go.
    pub fn is_linked(&self) -> bool {
        self.linked
    }

    /// It is dark for a pause. Saved beside what was saved of it, for [`Life::darkened`].
    pub fn is_darkened(&self) -> bool {
        self.darkened
    }

    /// The last word is Off, for an app that ends before the light has heard it: [`Life::owing`].
    pub fn ends_dark(&self) -> bool {
        self.want == Want::Left(End::Dark)
    }

    fn settled(&mut self) {
        (self.owed, self.darkened) = (false, false);
        self.owed_since = None;
        self.doubt = None;
    }

    /// Tried again for lost packets, unless somebody waits for the light.
    fn last_word_failed(&mut self, trouble: Trouble, pressed: bool, now: Duration) {
        let since = *self.owed_since.get_or_insert(now);
        let again = match trouble {
            Trouble::Cancelled => now,
            Trouble::Silent | Trouble::TimedOut if !pressed && now < since + LEAVE_AGAIN => {
                now + self.climb()
            }
            _ => return self.said(now),
        };
        self.phase = Phase::Parting { again, pressed };
    }

    /// Only a `leave` that failed is repeated as it is. After an opening that failed there is no link,
    /// and nothing to send black with: the light is opened again first.
    fn leave_failed(&mut self, trouble: Trouble, now: Duration) {
        if self.owed_since.is_none() {
            self.rung = 0;
        }
        let owed_for = now.saturating_sub(*self.owed_since.get_or_insert(now));
        if owed_for >= LEAVE_GIVEN_UP {
            self.settled();
            return;
        }
        if owed_for >= LEAVE_AGAIN {
            self.doubt.get_or_insert(Doubt::Late);
        }
        let again = if trouble == Trouble::Cancelled {
            now
        } else {
            now + self.climb()
        };
        let opened = !matches!(self.phase, Phase::Shut { .. } | Phase::Entering);
        self.phase = if opened && self.doubt.is_none() && trouble != Trouble::Gone {
            Phase::Leaving { again }
        } else {
            self.linked = false;
            Phase::Shut { again }
        };
    }

    fn rate_session(&mut self, now: Duration) {
        let held = self.lit_at.take().map(|at| now.saturating_sub(at));
        if held.is_some_and(|held| held >= HEALTHY) {
            self.rung = 0;
        }
    }

    fn climb(&mut self) -> Duration {
        let wait = *LADDER.get(self.rung).unwrap_or(&LAST_RUNG);
        self.rung += 1;
        if self.keep_open {
            wait.max(BOARD_RETRY)
        } else {
            wait
        }
    }
}
