//! When the light of an app starts and ends. Nothing here looks at the system or at the lights: it
//! hears what happened and when, and answers what is to be done. docs/architecture/app-light.md

use std::time::{Duration, Instant};

use super::desktop::{Seen, WindowId};
use super::saved::{AppLight, AppRules};

/// How long an app has to be in front, so a splash screen or a pass through Alt+Tab starts nothing.
pub const IN_FRONT_FOR: Duration = Duration::from_secs(2);
/// How long an app has to be without a window to count as closed: a game that changes its display mode
/// makes its window anew, and some start themselves again.
pub const GONE_FOR: Duration = Duration::from_secs(1);
/// How long after the user came back the rule looks again: the lights from before are on their way.
pub const SETTLES_IN: Duration = Duration::from_secs(2);

/// What a light is on for.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Subject {
    /// A listed app, by the id of its entry, whatever window of it is there.
    Listed(String),
    /// Any other app, until this window is closed or a normal one again.
    FullScreen(WindowId),
}

/// While one of these goes on no light starts or ends.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hold {
    LedTest,
    OnScreen,
    LedSetup,
    SceneEdit,
}

impl Hold {
    fn bit(self) -> u8 {
        match self {
            Self::LedTest => 1,
            Self::OnScreen => 2,
            Self::LedSetup => 4,
            Self::SceneEdit => 8,
        }
    }
}

#[derive(Clone, Debug)]
pub enum Event {
    /// The launch is through with its own light.
    Ready,
    Rules(AppRules),
    /// The window in front now. `None` for LumaSync's own, the desktop and the lock screen.
    Front(Option<Seen>),
    Look(Look),
    /// The user chose a light, with every window that was open then.
    HandChoice(Vec<Seen>),
    /// Locked, asleep or with the display off, and back from the last of these.
    Away,
    Back,
    Hold(Hold),
    GoOn(Hold),
    /// The light that was just asked for did not start, and what ran before runs on.
    NotStarted,
    /// The light ended by itself, as when its strip is unplugged.
    LightEnded,
    Quit,
}

/// Everything that counts, looked at together and decided on once. Due when [`Machine::next`] says.
#[derive(Clone, Debug)]
pub struct Look {
    /// As in [`Event::Front`].
    pub front: Option<Seen>,
    /// Those of [`Machine::watched`] without a window, or whose window left full screen for a normal one.
    /// The others have one.
    pub gone: Vec<Subject>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[must_use]
pub enum Answer {
    Nothing,
    /// Over whatever runs. What ran before the first of these is kept until `GiveBack`, or until the
    /// user chooses.
    Start(AppLight),
    /// What was there before the first `Start` comes back.
    GiveBack,
}

struct Front {
    seen: Seen,
    subject: Option<Subject>,
    since: Instant,
    /// Its light was asked for and did not start. Not asked for again until it comes to the front anew.
    refused: bool,
}

/// What has the light.
struct Holder {
    subject: Subject,
    /// What was asked for last, whether or not it started: a change in the list is told by it.
    asked: AppLight,
    gone_since: Option<Instant>,
}

/// An app the user chose another light over.
struct Quiet {
    subject: Subject,
    gone_since: Option<Instant>,
}

/// What the last `Start` was for, until it is known to have started.
#[derive(Clone, Copy)]
enum Asked {
    New {
        /// A light from before was kept already.
        kept: bool,
    },
    Changed,
}

#[derive(Default)]
pub struct Machine {
    rules: AppRules,
    front: Option<Front>,
    holder: Option<Holder>,
    /// The lighting keeps what was there before.
    kept: bool,
    asked: Option<Asked>,
    quiet: Vec<Quiet>,
    ready: bool,
    away: bool,
    holds: u8,
    settled_at: Option<Instant>,
    over: bool,
}

impl Machine {
    /// For one that takes over from another. Its first decision is made on `Ready`.
    pub fn taking_over(kept: bool) -> Self {
        Self {
            kept,
            ..Self::default()
        }
    }

    pub fn on(&mut self, now: Instant, event: Event) -> Answer {
        if self.over {
            return Answer::Nothing;
        }
        let asked = self.asked.take();
        self.settled_at = self.settled_at.filter(|settled| now < *settled);
        let looked = matches!(event, Event::Look(_));
        match event {
            Event::Ready => {
                self.ready = true;
                self.ask_again();
            }
            Event::Rules(rules) => self.take_rules(now, rules),
            Event::Front(seen) => self.take_front(now, seen),
            Event::Look(look) => self.take_look(now, look),
            Event::HandChoice(open) => self.hand_over(&open),
            Event::Away => self.away = true,
            Event::Back => {
                self.away = false;
                self.settled_at = Some(now + SETTLES_IN);
                self.ask_again();
            }
            Event::Hold(hold) => self.holds |= hold.bit(),
            Event::GoOn(hold) => {
                self.holds &= !hold.bit();
                self.ask_again();
            }
            Event::NotStarted => self.note_refusal(asked),
            Event::LightEnded => {
                if let Some(holder) = self.holder.take() {
                    self.silence(holder.subject);
                    self.kept = false;
                }
            }
            Event::Quit => {
                self.over = true;
                return Answer::Nothing;
            }
        }
        // Only a look knows that there is still no window: a new one may have come since the last.
        if looked {
            self.quiet.retain(|quiet| !is_gone(quiet.gone_since, now));
        }
        self.decide(now, looked)
    }

    /// When a [`Look`] is due, if nothing happens before.
    pub fn next(&self) -> Option<Instant> {
        if self.over || self.away {
            return None;
        }
        if self.settled_at.is_some() {
            return self.settled_at;
        }
        // What a hold keeps from being decided is not due, or its time would come again and again.
        let decides = self.ready && self.holds == 0;
        let ends = self.holder.iter().filter(|_| decides);
        let starts = self
            .front
            .iter()
            .filter(|front| {
                decides && self.holder.is_none() && self.light_in_front(front).is_some()
            })
            .map(|front| front.since + IN_FRONT_FOR);
        ends.map(|holder| holder.gone_since)
            .chain(self.quiet.iter().map(|quiet| quiet.gone_since))
            .flatten()
            .map(|since| since + GONE_FOR)
            .chain(starts)
            .min()
    }

    /// Whose windows have to be looked at, since closing one is told by nobody.
    pub fn watched(&self) -> Vec<Subject> {
        if self.over || self.away {
            return Vec::new();
        }
        self.holder
            .iter()
            .map(|holder| &holder.subject)
            .chain(self.quiet.iter().map(|quiet| &quiet.subject))
            .cloned()
            .collect()
    }

    /// The window in front has to be looked at again and again: going into full screen is no change of
    /// the app in front.
    pub fn watches_full_screen(&self) -> bool {
        !self.over && !self.away && self.rules.full_screen.is_some()
    }

    /// Nobody is looked at until the user is back.
    pub fn is_away(&self) -> bool {
        self.away
    }

    /// The lighting keeps what was there before, to be given back.
    pub fn keeps(&self) -> bool {
        self.kept
    }

    /// What has the light, or was just asked for.
    pub fn holds(&self) -> Option<Subject> {
        self.holder.as_ref().map(|holder| holder.subject.clone())
    }

    /// Nothing is listed and nothing is to be given back.
    pub fn is_idle(&self) -> bool {
        self.over || (self.rules.is_empty() && self.holder.is_none() && !self.kept)
    }

    #[cfg(test)]
    pub fn is_holding(&self) -> bool {
        self.holder.is_some()
    }

    pub fn subject_of(&self, seen: &Seen) -> Option<Subject> {
        let listed = seen
            .key
            .as_ref()
            .and_then(|key| self.rules.listed.iter().find(|rule| rule.key == *key));
        match listed {
            Some(rule) => Some(Subject::Listed(rule.id.clone())),
            None if seen.full_screen && self.rules.full_screen.is_some() => {
                Some(Subject::FullScreen(seen.window))
            }
            None => None,
        }
    }

    fn light_of(&self, subject: &Subject) -> Option<&AppLight> {
        match subject {
            Subject::Listed(id) => self
                .rules
                .listed
                .iter()
                .find(|rule| rule.id == *id)?
                .light
                .as_ref(),
            Subject::FullScreen(_) => self.rules.full_screen.as_ref(),
        }
    }

    /// The light the app in front may have, whatever the time.
    fn light_in_front(&self, front: &Front) -> Option<&AppLight> {
        let subject = front.subject.as_ref()?;
        if front.refused || self.quiet.iter().any(|quiet| quiet.subject == *subject) {
            return None;
        }
        self.light_of(subject)
    }

    fn decide(&mut self, now: Instant, looked: bool) -> Answer {
        if !self.ready || self.away || self.holds != 0 || self.settled_at.is_some() {
            return Answer::Nothing;
        }
        if let Some(holder) = &self.holder {
            let light = self.light_of(&holder.subject).cloned();
            match light.filter(|_| !looked || !is_gone(holder.gone_since, now)) {
                Some(light) if light == holder.asked => return Answer::Nothing,
                Some(light) => {
                    self.asked = Some(Asked::Changed);
                    if let Some(holder) = &mut self.holder {
                        holder.asked = light.clone();
                    }
                    return Answer::Start(light);
                }
                None => self.holder = None,
            }
        }
        let next = self.front.as_ref().and_then(|front| {
            // Right after another app's light, its own follows without the light from before between.
            let long_enough = self.kept || now >= front.since + IN_FRONT_FOR;
            let light = self.light_in_front(front).filter(|_| long_enough)?;
            Some((front.subject.clone()?, light.clone()))
        });
        match next {
            Some((subject, light)) => {
                self.asked = Some(Asked::New { kept: self.kept });
                self.kept = true;
                self.holder = Some(Holder {
                    subject,
                    asked: light.clone(),
                    gone_since: None,
                });
                Answer::Start(light)
            }
            None if self.kept => {
                self.kept = false;
                Answer::GiveBack
            }
            None => Answer::Nothing,
        }
    }

    fn take_rules(&mut self, now: Instant, rules: AppRules) {
        // Any setting that is saved may bring the same list again.
        if rules == self.rules {
            return;
        }
        self.rules = rules;
        let kept: Vec<Quiet> = std::mem::take(&mut self.quiet)
            .into_iter()
            .filter(|quiet| self.is_ruled(&quiet.subject))
            .collect();
        self.quiet = kept;
        if let Some(front) = self.front.take() {
            self.take_front(now, Some(front.seen.clone()));
            // The same app is not in front anew because the list changed.
            if let Some(again) = &mut self.front {
                if again.subject == front.subject {
                    again.since = front.since;
                }
            }
        }
    }

    fn is_ruled(&self, subject: &Subject) -> bool {
        match subject {
            Subject::Listed(id) => self.rules.listed.iter().any(|rule| rule.id == *id),
            Subject::FullScreen(_) => self.rules.full_screen.is_some(),
        }
    }

    fn take_front(&mut self, now: Instant, seen: Option<Seen>) {
        let Some(seen) = seen else {
            self.front = None;
            return;
        };
        let subject = self.subject_of(&seen);
        if let Some(subject) = &subject {
            self.note_open(subject);
        }
        match &mut self.front {
            // Another window of the same app.
            Some(front) if front.subject == subject => front.seen = seen,
            _ => {
                self.front = Some(Front {
                    seen,
                    subject,
                    since: now,
                    refused: false,
                });
            }
        }
    }

    fn note_open(&mut self, subject: &Subject) {
        for gone_since in self.gone_marks(subject) {
            *gone_since = None;
        }
    }

    fn take_look(&mut self, now: Instant, look: Look) {
        self.take_front(now, look.front);
        for subject in self.watched() {
            if look.gone.contains(&subject) {
                for gone_since in self.gone_marks(&subject) {
                    gone_since.get_or_insert(now);
                }
            } else {
                self.note_open(&subject);
            }
        }
        // It went between the two halves of the look.
        self.front.take_if(|front| {
            let subject = front.subject.as_ref();
            subject.is_some_and(|subject| look.gone.contains(subject))
        });
    }

    fn gone_marks<'a>(
        &'a mut self,
        subject: &'a Subject,
    ) -> impl Iterator<Item = &'a mut Option<Instant>> {
        let holder = self
            .holder
            .iter_mut()
            .filter(move |holder| holder.subject == *subject)
            .map(|holder| &mut holder.gone_since);
        let quiet = self
            .quiet
            .iter_mut()
            .filter(move |quiet| quiet.subject == *subject)
            .map(|quiet| &mut quiet.gone_since);
        holder.chain(quiet)
    }

    fn hand_over(&mut self, open: &[Seen]) {
        let front = self.front.iter().filter_map(|front| front.subject.clone());
        let holder = self.holder.iter().map(|holder| holder.subject.clone());
        let open = open.iter().filter_map(|seen| self.subject_of(seen));
        let subjects: Vec<Subject> = open.chain(front).chain(holder).collect();
        for subject in subjects {
            self.silence(subject);
        }
        self.holder = None;
        self.kept = false;
    }

    fn silence(&mut self, subject: Subject) {
        self.note_open(&subject);
        if !self.quiet.iter().any(|quiet| quiet.subject == subject) {
            self.quiet.push(Quiet {
                subject,
                gone_since: None,
            });
        }
    }

    fn note_refusal(&mut self, asked: Option<Asked>) {
        // Its other light runs on where only the change of it was refused.
        if let Some(Asked::New { kept }) = asked {
            self.kept = kept;
            self.holder = None;
            if let Some(front) = &mut self.front {
                front.refused = true;
            }
        }
    }

    fn ask_again(&mut self) {
        if let Some(front) = &mut self.front {
            front.refused = false;
        }
    }
}

fn is_gone(gone_since: Option<Instant>, now: Instant) -> bool {
    gone_since.is_some_and(|since| now >= since + GONE_FOR)
}

#[cfg(test)]
mod tests;
