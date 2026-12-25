//! One light's sending while it is lit, as a pure machine: it is told the time and what arrived, and
//! says what to send and when to ask again. The thread around it owns the socket and the clock; `now`
//! is the time since that thread began. docs/architecture/light-brands/README.md, "Sending".
use std::collections::VecDeque;

use crate::driver::{ms, secs, Driver, Duration, Frame, Heard, Held, Look, News, Out, Pace, REPLY};
use crate::light::{Profile, Row};
use crate::rounding::Rounding;

/// The last picture goes out this many times more: one lost datagram must not leave a wrong colour.
const REPEATS: u8 = 2;
/// Time, not misses: three lost answers are half a second for one brand and fifteen for another.
const SILENT_AFTER: Duration = secs(12);
/// What the answer to a datagram may take.
const ANSWER: Duration = secs(2);
const SILENT_GAP: Duration = secs(1);
/// A repeat that would leave from this long before a picture is due waits until that long after it.
const DUE_SLACK: Duration = ms(5);
const DUE_GRACE: Duration = ms(7);
/// A light that takes its word back each time is not asked faster than this.
const DOUBT_AGAIN: Duration = secs(1);
/// Longer than all tries of one question: what the opening scripts asked is answered by then.
const SETTLED_AFTER: Duration = ms(1500);

/// One picture for a light, corrected already.
#[derive(Clone, Copy, Debug)]
pub struct Picture<'a> {
    /// One for each zone, 0 to 1.
    pub light: &'a [[f32; 3]],
    pub level: f32,
    pub rounding: Rounding,
    /// It jumped: no fade.
    pub cut: bool,
    /// It is a new picture, and the worker sends it before its beat. A step of a glide never is.
    pub ahead: bool,
}

impl<'a> Picture<'a> {
    /// One that was drawn: it arrives as it is, on the beat.
    pub fn drawn(light: &'a [[f32; 3]]) -> Self {
        Self {
            light,
            level: 1.0,
            rounding: Rounding::Drawn,
            cut: false,
            ahead: false,
        }
    }
}

pub struct Lane<D: Driver> {
    session: D::Session,
    profile: Profile,
    pace: Pace,
    row: Row<D::Light>,
    level: f32,
    out: Out,
    began: Duration,
    now: Duration,
    /// A picture that has not been sent yet, and whether it jumped.
    fresh: bool,
    cut: bool,
    ahead: bool,
    repeats: u8,
    seq: u8,
    /// No frame leaves before this.
    free_at: Duration,
    /// When the next turn of the worker's beat is due, for a light that follows it: [`Pace::closest`].
    beat: Duration,
    /// And one that is ahead of the beat not before this, which is never later: [`Pace::closest`].
    early_at: Duration,
    sent_at: Option<Duration>,
    /// When the last pictures that differed came: the next is expected a gap later.
    posted: [Option<Duration>; 3],
    owed: VecDeque<(u8, Duration)>,
    check_at: Duration,
    /// The check is a [`Request`](crate::driver::Request), which may take [`REPLY`].
    requests: bool,
    /// The last sign of life in this session.
    heard_at: Option<Duration>,
    doubt: Option<Doubt>,
    /// When the last doubt was asked about.
    doubted_at: Option<Duration>,
}

/// One answer said that the light is no longer ours. A second one, to a question asked after it,
/// decides.
struct Doubt {
    news: News,
    asked: bool,
}

impl<D: Driver> Lane<D> {
    /// `seq` is where the last session's count stood: a late answer to it must not settle a frame of
    /// this one.
    pub fn new(look: Look<D::Session>, seq: u8, now: Duration) -> Self {
        Self {
            row: Row::new(look.shape.zones(), &look.profile),
            level: 1.0,
            session: look.session,
            profile: look.profile,
            pace: look.pace,
            out: Out::default(),
            began: now,
            now,
            fresh: false,
            cut: false,
            ahead: false,
            repeats: 0,
            seq,
            free_at: now,
            beat: now,
            early_at: now,
            sent_at: None,
            posted: [None; 3],
            owed: VecDeque::new(),
            check_at: now + look.pace.check.unwrap_or_default(),
            requests: false,
            heard_at: None,
            doubt: None,
            doubted_at: None,
        }
    }

    /// The newest picture. One it replaces unsent is gone; a jump that one carried is not. A picture
    /// of another length is not for this light.
    pub fn post(&mut self, picture: &Picture, now: Duration) {
        let Picture {
            light: linear,
            level,
            ..
        } = *picture;
        if linear.len() != self.row.values().len() {
            return;
        }
        let (mut inside, apart) = if self.profile.level_apart {
            (1.0, level)
        } else {
            (level, 1.0)
        };
        if let Some(supply) = self.profile.supply {
            let channels = (linear.len() * 3).max(1) as f32;
            let mean = linear.iter().flatten().sum::<f32>() * level / channels;
            if mean > supply {
                inside *= supply / mean;
            }
        }
        let mut changed = self.sent_at.is_none() || self.level != apart;
        self.level = apart;
        changed |= self
            .row
            .settle(linear, inside, &self.profile, picture.rounding);
        self.cut |= picture.cut;
        if changed {
            self.fresh = true;
            self.repeats = REPEATS;
            self.posted = [Some(now), self.posted[0], self.posted[1]];
        } else if self.pace.closest.is_some() && !self.fresh && self.repeats > 0 {
            // The worker's turn brought nothing new, so the repeat takes it and stands in no one's way.
            self.fresh = true;
            self.repeats -= 1;
            self.posted[0] = Some(now);
        }
        self.ahead |= picture.ahead && self.fresh;
    }

    /// The end: black, as long as the last picture was, whatever the layout says by now.
    pub fn dark(&mut self, now: Duration) {
        let black = vec![[0.0; 3]; self.row.values().len()];
        let black = Picture {
            cut: true,
            ..Picture::drawn(&black)
        };
        self.post(&black, now);
        self.fresh = true;
        self.repeats = REPEATS;
        // No picture comes that a repeat could give way to.
        self.posted = [None; 3];
    }

    /// The black picture and its repeats are out.
    pub fn is_done(&self) -> bool {
        !self.fresh && self.repeats == 0
    }

    /// The stream is over: what [`Driver::leave`] may still need, and where the count stood.
    pub fn end(self) -> (D::Session, u8) {
        (self.session, self.seq)
    }

    /// It answered in this session and has stopped. One that never did is sent to as if it had: some
    /// lights are mute while they stream.
    pub fn is_silent(&self) -> bool {
        (self.pace.check.is_some() || self.pace.in_flight.is_some())
            && self
                .heard_at
                .is_some_and(|at| self.now >= at + self.silent_after())
    }

    /// Long enough for one question to get lost and the next one to be answered.
    fn silent_after(&self) -> Duration {
        let answer = if self.requests { REPLY } else { ANSWER };
        let second = self.pace.check.map(|every| 2 * every + answer);
        SILENT_AFTER.max(second.unwrap_or_default())
    }

    /// It has said in this session that it is there.
    pub fn is_confirmed(&self) -> bool {
        self.heard_at.is_some()
    }

    /// What to send now, and when to come back if nothing happens before.
    pub fn step(&mut self, now: Duration) -> (&Out, Option<Duration>) {
        self.now = now;
        self.out.clear();
        let gap = if self.is_silent() {
            self.pace.gap.max(SILENT_GAP)
        } else {
            self.pace.gap
        };
        // First, or a light that answers later than its next frame is due would never be asked.
        if self.takes_one() && self.held_until(now).is_none() && self.question(now) {
            self.owed.push_back((self.seq, now));
        }
        let is_due = self.due(gap).is_some_and(|due| now >= due);
        if is_due && self.held_until(now).is_none() {
            self.send(now, gap);
        }
        if !self.takes_one() {
            self.question(now);
        }
        self.rest_from(now);
        let held = self.held_until(now);
        let check_at = self.pace.check.map(|_| self.check_at);
        let wake = [self.due(gap), check_at].into_iter().flatten();
        let wake = wake.map(|at| if at <= now { held.unwrap_or(at) } else { at });
        let wake = wake.min();
        (&self.out, wake)
    }

    /// The wire takes one message at a time.
    fn takes_one(&self) -> bool {
        matches!(self.pace.in_flight, Some((1, _)))
    }

    /// Whether it was time for one.
    fn question(&mut self, now: Duration) -> bool {
        let Some(every) = self.pace.check.filter(|_| now >= self.check_at) else {
            return false;
        };
        self.check_at = now + every;
        D::check(&mut self.session, &mut self.out);
        self.requests |= !self.out.requests().is_empty();
        if let Some(doubt) = &mut self.doubt {
            doubt.asked = true;
        }
        true
    }

    /// What the last step sent has left. A write that took two gaps is followed by a whole one: a
    /// device that hung is not flooded. A shorter one keeps the slot, because on a cable a write takes
    /// about its gap, and a little more would halve the pace.
    pub fn wrote(&mut self, now: Duration) {
        if now > self.free_at + self.pace.gap {
            self.free_at = now + self.pace.gap;
            self.early_at = self.free_at;
        }
        // What the device is busy with begins when it has all of it.
        self.rest_from(now);
    }

    fn rest_from(&mut self, now: Duration) {
        let rest = self.out.rests();
        if rest > Duration::ZERO {
            self.free_at = self.free_at.max(now + rest);
            self.early_at = self.early_at.max(now + rest);
        }
    }

    /// See [`Driver::held`].
    pub fn held(&mut self, held: &[Held]) {
        D::held(&mut self.session, held);
    }

    pub fn heard(&mut self, heard: &Heard, now: Duration) -> News {
        let news = D::heard(&mut self.session, heard);
        if news == News::Noise {
            return news;
        }
        self.heard_at = Some(now);
        if self.takes_one() {
            self.owed.clear();
        }
        match news {
            News::Alive => self.doubt = None,
            // Some say yes to a frame and stay as a person left them.
            News::Acked(seq) => {
                // A newer answer settles the older ones.
                self.owed.retain(|(sent, _)| seq.wrapping_sub(*sent) > 127);
            }
            News::SessionLost | News::TakenOver => return self.weigh(news, now),
            News::Trouble(_) | News::Present | News::Noise => {}
        }
        news
    }

    fn weigh(&mut self, news: News, now: Duration) -> News {
        let settled_at = self.began + SETTLED_AFTER;
        if now < settled_at {
            self.check_at = self.check_at.min(settled_at);
            return News::Alive;
        }
        match &self.doubt {
            Some(doubt) if doubt.news == news && doubt.asked => news,
            Some(doubt) if doubt.news == news => News::Alive,
            _ => {
                self.doubt = Some(Doubt { news, asked: false });
                let ask_at = self.doubted_at.map_or(now, |at| now.max(at + DOUBT_AGAIN));
                self.doubted_at = Some(ask_at);
                self.check_at = self.check_at.min(ask_at);
                News::Alive
            }
        }
    }

    fn send(&mut self, now: Duration, gap: Duration) {
        self.seq = self.seq.wrapping_add(1);
        let frame = Frame {
            light: self.row.values(),
            level: self.level,
            seq: self.seq,
            cut: self.cut,
        };
        D::frame(&mut self.session, &frame, &mut self.out);
        let closest = self.closest(gap);
        if closest.is_some() {
            // The worker has kept the gap already. Its next turn is counted from when it brought this
            // picture, not from when it left here: one that waited would put this beat behind for good. The
            // half is the worker's own, for a turn that was late (`RuntimeQualityConfig::closest_ms`).
            let came = self.posted[0].unwrap_or(now);
            self.beat = (self.beat + gap).clamp(came + gap / 2, came + gap);
            self.free_at = self.beat.max(now + gap / 2);
        } else {
            // A rate keeps its slots when a wake is late; a floor counts from the send.
            let slot = if !self.pace.hard && now <= self.free_at + gap / 4 {
                self.free_at
            } else {
                now
            };
            self.free_at = slot + gap;
        }
        if !self.fresh {
            self.repeats = self.repeats.saturating_sub(1);
        }
        self.fresh = false;
        self.cut = false;
        self.ahead = false;
        self.sent_at = Some(now);
        self.early_at = closest.map_or(self.free_at, |closest| self.free_at.min(now + closest));
        if self.pace.in_flight.is_some() {
            self.owed.push_back((self.seq, now));
        }
    }

    /// [`Pace::closest`] at this gap: a silent light gets its picture a second, new or not.
    fn closest(&self, gap: Duration) -> Option<Duration> {
        self.pace.closest.filter(|_| gap == self.pace.gap)
    }

    fn due(&self, gap: Duration) -> Option<Duration> {
        if self.fresh && self.ahead {
            return Some(self.early_at);
        }
        let due = if self.fresh {
            self.free_at
        } else if self.repeats > 0 {
            self.repeat_at(self.sent_at? + gap, gap)
        } else {
            self.sent_at? + self.pace.refresh.max(gap)
        };
        Some(due.max(self.free_at))
    }

    /// The light owes as many answers as it may: when the oldest stops counting.
    fn held_until(&mut self, now: Duration) -> Option<Duration> {
        let (most, lost_after) = self.pace.in_flight?;
        self.owed.retain(|(_, sent)| now < *sent + lost_after);
        let (_, oldest) = self.owed.front()?;
        (self.owed.len() >= usize::from(most)).then(|| *oldest + lost_after)
    }

    /// A repeat gives way to a picture that is due; it would make that one a whole gap late.
    fn repeat_at(&self, plain: Duration, gap: Duration) -> Duration {
        // The worker's next turn comes a gap after the last, or up to one more late on a busy processor. It
        // carries the repeat itself, unless no turn comes.
        let on_the_beat = self.posted[0].filter(|_| self.closest(gap).is_some());
        let plain = on_the_beat.map_or(plain, |last| plain.max(last + 2 * gap + DUE_GRACE));
        match self.expected() {
            Some(due) if plain <= due + DUE_GRACE && plain + gap > due + DUE_SLACK => {
                due + DUE_GRACE
            }
            _ => plain,
        }
    }

    /// When the next picture should come, while they come steadily.
    fn expected(&self) -> Option<Duration> {
        let [last, before, first] = self.posted;
        let (last, before, first) = (last?, before?, first?);
        let step = last
            .saturating_sub(before)
            .min(before.saturating_sub(first));
        Some(last + step)
    }
}
