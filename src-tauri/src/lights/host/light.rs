//! A light's own thread. `Life` says what to do next and `Lane` what to send; this does it, one step
//! at a time, and waits in between. docs/architecture/light-host.md, "The thread of a light".

use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::Duration;

use lights::driver::{
    probe, Driver, End, Heard, Hid, Link, Look, News, Outcome, Seek, Setup, Trouble, UserStep,
    Wire, REPLY,
};
use lights::lane::{Lane, Picture};
use lights::life::{Life, State, Step, Want};
use serde_json::Value;

use super::asked::Looked;
use super::journal::{Journal, Owed};
use super::script::{Script, NAME};
use super::slot::{Drawn, Found, Slot, Wish};
use super::time::HostTime;
use super::way::{by_the_firewall, Asked, Key, Not, Place, Plug, Secret, Way, Ways, SHUT_OUT};
use super::{limits, Event, Facts, Hosted, LightSpec, Report, Standing};
use crate::commands::thread_priority;

/// What of Windows keeps a light, and tells nobody when it no longer does, is looked at this often.
const SWITCH: Duration = Duration::from_secs(2);
const SWITCHED_ON: Trouble = Trouble::NeedsUser(UserStep::SwitchOffDynamicLighting);
/// What the last black picture and its repeats may take.
const BLACK: Duration = Duration::from_secs(2);
/// How often in a row a light is not found where it was before it is looked for elsewhere.
const MISSES: u32 = 3;
const SEARCH: Duration = Duration::from_secs(1);
/// How often a light that is silent while it is lit is looked for elsewhere: as often as one that does not
/// open.
const SEEK_AGAIN: Duration = Duration::from_secs(30);
/// How often the journal is told that a lit light is still ours. A light that cannot say so itself is
/// believed to be for an hour after a crash (`Life::owing`).
const STILL_OURS: Duration = Duration::from_secs(600);

pub(super) struct Light<D: Driver> {
    id: String,
    hosted: Arc<Hosted>,
    time: Arc<dyn HostTime>,
    ways: Arc<dyn Ways>,
    journal: Arc<Journal>,
    place: Place,
    identity: Option<String>,
    key: Key,
    /// Read from there once, and kept for as long as the thread lives.
    secret: Option<Secret>,
    /// Which USB device it is, from the list or from when it was first opened.
    plug: Option<Plug>,
    setup: Setup,
    life: Life,
    /// The wish that was followed last, and its number in the slot.
    wish: Option<Wish>,
    followed: u64,
    way: Option<Box<dyn Way>>,
    looked: Option<Look<D::Session>>,
    /// What it said of itself when it was last opened.
    facts: Option<Arc<Facts>>,
    lane: Option<Lane<D>>,
    session: Option<D::Session>,
    /// Frames go to this port instead of the card's.
    port: Option<u16>,
    /// Where the last session's count stood.
    seq: u8,
    /// The number of the last question.
    number: u8,
    owed: Option<Owed>,
    noted_at: Duration,
    /// When that switch was last looked at.
    switch_at: Duration,
    picture: Drawn,
    has_picture: bool,
    is_posted: bool,
    /// The question beside the stream, and when it is given up.
    question: Option<(u64, Duration)>,
    /// The number of the list of held parts the lane knows.
    held: Option<u64>,
    misses: u32,
    /// When it was last looked for in this silence.
    sought_at: Option<Duration>,
    /// Somebody else answered for it, the last time it was opened.
    stranger: bool,
    /// The firewall kept its answers, that time.
    is_shut_out: bool,
    /// What it said of itself last.
    last: Option<Looked>,
    /// How it was when somebody only asked, since it was last wanted differently.
    asked: Option<Outcome<()>>,
    /// It is tried once for who asked while it is wanted and not there.
    is_tried: bool,
}

/// Tells that the thread is gone, also when it ended on a panic.
struct Ends {
    hosted: Arc<Hosted>,
    #[cfg(test)]
    time: Arc<dyn HostTime>,
}

impl Drop for Ends {
    fn drop(&mut self) {
        self.hosted.ends(|report| Report {
            crashed: std::thread::panicking(),
            // Nobody does anything more about it, and what it is owed is in the journal.
            at_rest: true,
            owes: report.owes,
            has_state: report.has_state,
            met: report.met.take(),
            ..Report::default()
        });
        #[cfg(test)]
        self.time.counts(false);
    }
}

impl<D: Driver> Light<D> {
    pub(super) fn new(
        spec: LightSpec,
        hosted: Arc<Hosted>,
        time: Arc<dyn HostTime>,
        ways: Arc<dyn Ways>,
        journal: Arc<Journal>,
    ) -> Self {
        let wire = D::CARD.wire;
        let mut life = Life::new(wire.is_cable(), matches!(wire, Wire::Serial { .. }));
        // What an earlier run left is this light's only where it is the same device.
        let is_its = |owed: &Owed| {
            let other = owed.identity.as_ref().zip(spec.identity.as_ref());
            owed.brand == D::CARD.brand && other.is_none_or(|(then, now)| then == now)
        };
        let owed = journal.owed(&spec.id).filter(is_its);
        let left_by = owed.as_ref().and_then(|owed| owed.identity.clone());
        if let Some(owed) = &owed {
            let age = Duration::from_secs(time.wall().saturating_sub(owed.at));
            let end = if owed.ends_dark {
                End::Dark
            } else {
                End::PutBack
            };
            life = life.owing(end, owed.before.is_some(), age, time.now());
            if owed.darkened {
                life = life.darkened();
            }
        }
        Self {
            id: spec.id,
            hosted,
            ways,
            journal,
            place: spec.place,
            identity: spec.identity.or(left_by),
            key: spec.key,
            secret: None,
            plug: spec.plug,
            setup: spec.setup,
            life,
            wish: None,
            followed: 0,
            way: None,
            looked: None,
            facts: None,
            lane: None,
            session: None,
            port: None,
            seq: 0,
            number: 0,
            owed,
            noted_at: time.now(),
            switch_at: time.now(),
            time,
            picture: Drawn::default(),
            has_picture: false,
            is_posted: false,
            question: None,
            held: None,
            misses: 0,
            sought_at: None,
            stranger: false,
            is_shut_out: false,
            last: None,
            asked: None,
            is_tried: false,
        }
    }

    pub(super) fn run(mut self) {
        thread_priority::raise();
        let _ends = Ends {
            hosted: Arc::clone(&self.hosted),
            #[cfg(test)]
            time: Arc::clone(&self.time),
        };
        // What an earlier run left is owed before anybody wants anything of it.
        self.tells();
        while self.turn() {}
        self.lets_go();
    }

    /// One step. `false`: the thread is over.
    pub(super) fn turn(&mut self) -> bool {
        let slot = Arc::clone(&self.hosted.slot);
        // Before anything a ring stands for is read, so one that comes after ends the wait.
        let rings = slot.rings();
        let closing = slot.closing();
        let now = self.time.now();
        self.followed = slot.wishes();
        let Some(wish) = slot.wanted() else {
            if closing.is_some() {
                return false;
            }
            if slot.is_asked() {
                self.answers_who_asks(now);
                self.lets_go();
            } else {
                self.asks_the_firewall(now);
                self.tells();
                let looks = self.is_shut_out.then(|| now + SWITCH);
                self.time.wait(&slot, rings, looks);
            }
            return true;
        };
        self.follows(wish, now);
        // A light that is dark for a pause is left to the next run: lit again it would shine into a
        // locked room.
        if closing.is_some_and(|until| now >= until || !self.life.owes() || self.is_paused()) {
            return false;
        }
        match slot.take_found() {
            Some(Found::At(place)) => self.moves_to(place, now),
            Some(Found::Again) => self.life.found(now),
            None => {}
        }
        // Neither of the two tells when it is put right.
        let is_switched_on = self.life.state() == State::Blocked(SWITCHED_ON);
        if is_switched_on && !self.ways.system_lights(&self.place) {
            self.life.found(now);
        }
        self.asks_the_firewall(now);
        if slot.take_picture(&mut self.picture) {
            (self.has_picture, self.is_posted) = (true, false);
        }
        let fits = self.looked.as_ref().map(|look| look.shape.zones());
        let has_picture = self.has_picture && fits.is_none_or(|zones| self.picture.fits(zones));
        let done = match self.life.next(now, has_picture) {
            Step::Open => self.opens(),
            Step::Enter => self.enters(),
            Step::Stream => {
                self.answers_who_asks(now);
                self.streams(rings)
            }
            Step::Leave(end) => self.leaves(end),
            Step::LastWord => self.says_goodbye(),
            Step::Close => {
                self.life.closed();
                Ok(())
            }
            // Its plug is out or it hangs, and there is nobody left to help. The next run knows of it.
            Step::Wait(None) if closing.is_some() => return false,
            Step::Wait(_) if slot.is_asked() => {
                self.answers_who_asks(now);
                Ok(())
            }
            Step::Wait(until) => {
                if slot.take_fault().is_some() {
                    // Opened again when it is wanted, and not before.
                    self.lets_go();
                }
                // A wish may have changed what it is without a step to take.
                self.tells();
                let looks = (is_switched_on || self.is_shut_out).then(|| now + SWITCH);
                let until = [until, closing, looks].into_iter().flatten().min();
                self.time.wait(&slot, rings, until);
                Ok(())
            }
        };
        if let Err(trouble) = done {
            log::debug!("[lights] {}: {trouble:?}", self.id);
            // Tried again as one that is only not heard: what Windows says may be less than the whole of it.
            self.is_shut_out = trouble == SHUT_OUT;
            let trouble = if self.is_shut_out {
                Trouble::Unheard
            } else {
                trouble
            };
            self.life.failed(trouble, self.time.now());
        }
        self.settles();
        self.tells();
        // Last: a cable may take its time.
        if !self.life.is_linked() {
            self.lets_go();
        }
        true
    }

    /// Whether it is let in by now. One that is wanted is tried at once, and of one that is not nothing is wrong any more.
    fn asks_the_firewall(&mut self, now: Duration) {
        let port = D::CARD.wire.answers_on().filter(|_| self.is_shut_out);
        let Some(port) = port else { return };
        if self.ways.shuts_out(port) {
            return;
        }
        self.is_shut_out = false;
        if self.wish.is_some_and(|wish| wish.want == Want::Lit) {
            self.life.found(now);
        } else {
            self.asked = Some(Ok(()));
        }
    }

    fn follows(&mut self, wish: Wish, now: Duration) {
        let is_other = self.wish.is_none_or(|was| was.want != wish.want);
        if wish.want != Want::Lit {
            self.has_picture = false;
        }
        self.wish = Some(wish);
        if wish.pressed {
            self.hosted.notes(now, Event::Pressed);
        }
        if is_other || wish.pressed {
            self.life.wants(wish.want, wish.pressed, now);
            self.settles();
            self.notes_the_end();
            (self.stranger, self.asked) = (false, None);
            // Its first script may take eight seconds.
            self.tells();
        }
    }

    /// For the next run, before anything is tried: the app may end before the light hears it.
    fn notes_the_end(&mut self) {
        let ends_dark = self.life.ends_dark();
        if let Some(owed) = self
            .owed
            .as_mut()
            .filter(|owed| owed.ends_dark != ends_dark)
        {
            owed.ends_dark = ends_dark;
            self.journal.owes(&self.id, owed);
        }
    }

    /// What was saved is thrown away once nothing is owed.
    fn settles(&mut self) {
        if !self.life.owes() && self.owed.take().is_some() {
            self.journal.settled(&self.id);
        }
    }

    fn moves_to(&mut self, place: Place, now: Duration) {
        if place != self.place {
            log::info!("[lights] {} is somewhere else now", self.id);
            self.hosted.notes(now, Event::Moved);
            (self.place, self.stranger) = (place, false);
            self.lets_go();
        }
        self.life.found(now);
    }

    /// Closes the way to the light. What was written has left before that.
    fn lets_go(&mut self) {
        let Some(mut way) = self.way.take() else {
            return;
        };
        way.drains();
        // Lit parts whose stream ends here get no more pictures.
        if self.lane.is_some() {
            way.parts().darken(self.setup.part);
        }
        self.question = None;
    }

    fn tells(&self) {
        let now = self.time.now();
        let state = self.life.state();
        let is_open = matches!(state, State::Opening | State::Lit | State::Silent);
        let is_open = is_open && self.life.is_linked();
        let is_left = self.wish.is_some_and(|wish| wish.want != Want::Lit);
        // Between two tries of an end it would be `Wait(Some(_))`.
        let is_done = matches!(self.life.next(now, false), Step::Wait(None) | Step::Close);
        let standing = Standing {
            state,
            trouble: match self.asked {
                Some(asked) => asked.err(),
                None if self.is_shut_out => Some(SHUT_OUT),
                None => self.life.trouble(),
            },
            facts: self.facts.as_ref().filter(|_| is_open),
            stranger: self.stranger && (state == State::Opening || self.asked.is_some()),
            at_rest: is_left && is_done,
            owes: self.life.owes(),
        };
        self.hosted.stands(now, self.followed, &standing);
    }

    fn script<T>(&mut self, script: impl FnOnce(&mut dyn Link) -> Outcome<T>) -> Outcome<T> {
        let way = self.way.as_deref_mut().ok_or(Trouble::Gone)?;
        Script {
            card: &D::CARD,
            ways: &*self.ways,
            way,
            time: &*self.time,
            slot: &self.hosted.slot,
            place: &self.place,
            secret: self.secret.as_ref(),
            want: self.wish.map(|wish| wish.want),
            number: &mut self.number,
            end: Duration::MAX,
        }
        .run(script)
    }

    // --- Opening ---

    fn opens(&mut self) -> Outcome<()> {
        let was_stranger = std::mem::take(&mut self.stranger);
        self.is_shut_out = false;
        let mut looked = self.looks();
        match looked {
            // At this address may be another one of its kind, which does not know our key.
            Err(Trouble::NeedsPairing) if self.secret.is_some() => {
                if self.looks_elsewhere() {
                    looked = Err(Trouble::Silent);
                }
            }
            // It was stopped before anybody could answer.
            Err(Trouble::Cancelled) => self.stranger |= was_stranger,
            Ok(()) => (self.misses, self.stranger) = (0, false),
            Err(Trouble::Silent | Trouble::TimedOut) => {
                self.misses += 1;
                if self.misses >= MISSES {
                    self.looks_elsewhere();
                }
            }
            Err(_) => {}
        }
        looked
    }

    fn looks(&mut self) -> Outcome<()> {
        self.ends_lane();
        (self.looked, self.session) = (None, None);
        self.setup.before = self.owed.as_ref().and_then(Owed::before);
        let mut look = self.reads(|link, setup| D::look(link, setup)?.checked())?;
        let looked = Looked::of(&mut look, self.identity.as_deref(), self.plug.as_ref());
        self.is_expected(&looked)?;
        if !self.life.looked(look.streaming, look.dark) && self.owed.take().is_some() {
            self.journal.settled(&self.id);
            self.changes_parts(None);
        }
        self.setup.known_zones = u16::try_from(look.shape.zones()).ok();
        self.port = look.port;
        if self.facts != looked.facts {
            self.facts.clone_from(&looked.facts);
        }
        let (zones, gap) = (look.shape.zones(), look.pace.gap);
        self.hosted
            .notes(self.time.now(), Event::Opened { zones, gap });
        self.hosted.tells(|report| looked.tells(report));
        self.last = Some(looked);
        self.looked = Some(look);
        Ok(())
    }

    /// Asks the light, over a way that is there or a new one.
    fn reads<T>(&mut self, read: impl Fn(&mut dyn Link, &Setup) -> Outcome<T>) -> Outcome<T> {
        let was_open = self.way.is_some();
        self.connects()?;
        let setup = self.setup.clone();
        let read = match self.script(|link| read(link, &setup)) {
            // Nobody listens to a cable that was kept open, so it may have been out and in again.
            Err(Trouble::Gone) if was_open && D::CARD.wire.is_cable() => {
                self.lets_go();
                self.connects()?;
                self.script(|link| read(link, &setup))
            }
            read => read,
        };
        read.map_err(|trouble| by_the_firewall(trouble, &D::CARD, &*self.ways))
    }

    /// Before anything else, and each time until there is one: a keychain opens long after the app has
    /// started with the computer.
    fn reads_key(&mut self) -> Outcome<()> {
        if self.secret.is_none() {
            self.secret = self.key.read()?;
        }
        Ok(())
    }

    fn connects(&mut self) -> Outcome<()> {
        let slot = Arc::clone(&self.hosted.slot);
        if slot.take_fault().is_some() {
            self.lets_go();
        }
        if self.way.is_some() {
            return Ok(());
        }
        self.reads_key()?;
        slot.forget_connection();
        let plug = self.plug.as_ref();
        let way = (self.ways).open(&D::CARD, &self.place, plug, &self.setup, &slot)?;
        if let Some((place, plug)) = way.plug() {
            self.setup.usb = Some(plug.device());
            self.setup.system_lights_it = self.ways.system_lights(&place);
            self.is_at(place, plug);
        }
        let settles = way.settles();
        self.way = Some(way);
        self.held = None;
        if settles.is_zero() {
            return Ok(());
        }
        // In here nobody else can be on it.
        self.script(|link| link.pause(settles))
    }

    /// Its port has another name by now, and it is the same device.
    fn is_at(&mut self, place: Place, plug: Plug) {
        if place != self.place {
            log::info!("[lights] {} is at another port now", self.id);
            self.hosted.notes(self.time.now(), Event::Moved);
            self.hosted
                .tells(|report| report.moved_to = Some(place.clone()));
            self.place = place;
        }
        if self.plug.as_ref() != Some(&plug) {
            self.plug = Some(plug);
        }
    }

    /// Somebody else at a light's address gets nothing.
    fn is_expected(&mut self, looked: &Looked) -> Outcome<()> {
        if looked.stranger {
            log::warn!("[lights] another light answers for {}", self.id);
            // It is not coming back here, so nobody waits for that.
            (self.misses, self.stranger) = (MISSES, true);
            return Err(Trouble::Silent);
        }
        if self.identity.is_none() {
            self.identity = looked.met.as_ref().and_then(|met| met.identity.clone());
        }
        Ok(())
    }

    // --- Asked and not opened ---

    /// Whoever wants to know how it is. A light that is lit, or owed its end, is not touched for that.
    fn answers_who_asks(&mut self, now: Duration) {
        let slot = Arc::clone(&self.hosted.slot);
        if !slot.is_asked() {
            return;
        }
        let is_left = self.wish.is_none_or(|wish| wish.want != Want::Lit);
        let is_missing = self.life.state() == State::Opening && self.looked.is_none();
        if !is_left && is_missing && !D::CARD.wire.is_cable() && !self.is_tried {
            // Its next try is brought forward, and this comes back after it.
            self.is_tried = true;
            return self.life.found(now);
        }
        self.is_tried = false;
        let asked = slot.take_looks();
        let answer = if is_left && !self.life.owes() {
            self.glances()
        } else {
            self.as_known()
        };
        asked.into_iter().for_each(|tells| tells(answer.clone()));
    }

    /// Reads it and tells `Life` nothing: a light that nobody wants is not blocked by what it said.
    fn glances(&mut self) -> Outcome<Looked> {
        self.setup.before = None;
        let looked = self
            .reads(probe::<D>)
            .map(|probed| Looked::of_probe(probed, self.identity.as_deref(), self.plug.as_ref()));
        self.asked = Some(looked.as_ref().map(|_| ()).map_err(|trouble| *trouble));
        self.is_shut_out = matches!(looked, Err(SHUT_OUT));
        match &looked {
            Ok(looked) => {
                self.stranger = looked.stranger;
                if self.is_expected(looked).is_ok() {
                    self.hosted.tells(|report| looked.tells(report));
                    self.last = Some(looked.clone());
                }
            }
            Err(_) => {
                self.stranger = false;
                self.lets_go();
            }
        }
        self.tells();
        looked
    }

    /// Dark, and nothing more is wanted of it.
    fn is_paused(&self) -> bool {
        let is_wanted_so = self.wish.is_some_and(|wish| wish.want == Want::Paused);
        is_wanted_so && self.life.is_darkened()
    }

    fn as_known(&self) -> Outcome<Looked> {
        let last = || self.last.clone().ok_or(Trouble::Silent);
        match self.life.state() {
            State::Lit | State::Taken => last(),
            State::Silent => Err(Trouble::Silent),
            State::Unplugged => Err(Trouble::Gone),
            State::Blocked(trouble) => Err(trouble),
            State::Opening if self.looked.is_some() => last(),
            State::Opening => Err(self.life.trouble().unwrap_or(Trouble::Silent)),
            State::Off if self.is_paused() => last(),
            // It has not heard its end yet.
            State::Off => Err(Trouble::Silent),
        }
    }

    /// Taken for the light when it is the only one that says so. Whether it is somewhere else.
    fn looks_elsewhere(&mut self) -> bool {
        let Some(own) = self.identity.clone() else {
            return false;
        };
        let is_named = matches!(D::CARD.seek, Seek::Mdns(_));
        let lasts = if is_named { NAME } else { SEARCH };
        let (slot, until) = (&self.hosted.slot, self.time.now() + lasts);
        let wanted = self.wish.map(|wish| wish.want);
        slot.forget_sights();
        let Ok(_searching) = self.ways.search(&D::CARD, &Asked::Everybody, slot) else {
            return false;
        };
        let mut found = BTreeSet::new();
        while self.time.now() < until && slot.wants() == wanted && slot.closing().is_none() {
            let rings = slot.rings();
            while let Some((from, sight)) = slot.take_sight() {
                let place = from.map(Place::Net);
                let place = place.filter(|place| self.ways.reaches(place));
                let met = D::met(&sight).and_then(|met| limits::met(met).identity);
                if met.is_some_and(|said| own.eq_ignore_ascii_case(&said)) {
                    found.extend(place.and_then(|place| place.ip()));
                }
            }
            // A record is remembered for a while, and may still have the address it had.
            if is_named {
                found.retain(|ip| Some(*ip) != self.place.ip());
                if !found.is_empty() {
                    break;
                }
            }
            self.time.wait(slot, rings, Some(until));
        }
        let mut found = found.into_iter().map(Place::Net);
        let (Some(place), None) = (found.next(), found.next()) else {
            return false;
        };
        if place == self.place {
            return false;
        }
        self.hosted
            .tells(|report| report.moved_to = Some(place.clone()));
        slot.found(Found::At(place));
        true
    }

    fn enters(&mut self) -> Outcome<()> {
        let mut look = self.looked.take().ok_or(Trouble::Gone)?;
        let before = self.owed.as_ref().and_then(Owed::before);
        let before = before.or_else(|| look.before.clone());
        self.life.entering(before.is_some() || D::KEEPS_OURS);
        // On disk before anything changes on the light.
        let owed = Owed {
            brand: D::CARD.brand.to_string(),
            identity: self.identity.clone(),
            before: before.as_ref().map(|before| before.0.clone()),
            darkened: false,
            ends_dark: self.life.ends_dark(),
            at: self.time.wall(),
        };
        self.journal.owes(&self.id, &owed);
        self.owed = Some(owed);
        self.noted_at = self.time.now();
        self.changes_parts(Some(true));
        self.script(|link| D::enter(link, look.before.as_ref(), &mut look.session))?;
        self.begins_lane(look);
        self.life.entered(self.time.now());
        Ok(())
    }

    // --- The parts of a shared device ---

    /// Lit, dark, or no longer ours.
    fn changes_parts(&self, lit: Option<bool>) {
        let Some(way) = &self.way else {
            return;
        };
        let (parts, part) = (way.parts(), self.setup.part);
        let held = match lit {
            Some(true) => {
                let before = self.owed.as_ref().and_then(Owed::before);
                parts.hold(part, before.as_ref())
            }
            Some(false) => parts.darken(part),
            None => parts.let_go(part),
        };
        if let Some(device) = &parts.device {
            self.journal.holds(device, &held);
        }
    }

    // --- The stream ---

    fn begins_lane(&mut self, look: Look<D::Session>) {
        self.lane = Some(Lane::new(look, self.seq, self.time.now()));
        (self.is_posted, self.question, self.held) = (false, None, None);
        self.sought_at = None;
        // Between scripts a cable is listened to only by a light that says something.
        let pace = self.facts.as_ref().map(|facts| facts.pace);
        let talks = pace.is_some_and(|pace| pace.check.is_some() || pace.in_flight.is_some());
        if let Some(way) = &mut self.way {
            way.listens(talks);
        }
    }

    /// Whatever was running is over; its session is kept for `leave`.
    fn ends_lane(&mut self) {
        if let Some(lane) = self.lane.take() {
            let (session, seq) = lane.end();
            (self.session, self.seq) = (Some(session), seq);
        }
        self.question = None;
    }

    fn streams(&mut self, rings: u64) -> Outcome<()> {
        let now = self.time.now();
        for news in self.hears(now) {
            self.life.heard(self.as_doubted(news), now);
        }
        if self.life.next(now, true) != Step::Stream {
            return Ok(());
        }
        // Two writers would fight for the lamps. A device with ids of its own has a driver that knows how to
        // take them from Windows.
        let is_any = |ids: &[Hid]| ids.iter().any(|id| id.vid.is_none());
        let is_due = now >= self.switch_at + SWITCH;
        if is_due && matches!(D::CARD.seek, Seek::Hid(ids) if is_any(ids)) {
            self.switch_at = now;
            if self.ways.system_lights(&self.place) {
                return Err(SWITCHED_ON);
            }
        }
        if now >= self.noted_at + STILL_OURS {
            self.noted_at = now;
            if let Some(owed) = &mut self.owed {
                owed.at = self.time.wall();
                self.journal.owes(&self.id, owed);
            }
        }
        let lane = self.lane.as_mut().ok_or(Trouble::Gone)?;
        if !self.is_posted && self.has_picture {
            self.is_posted = true;
            if let Some(facts) = &self.facts {
                self.picture.spreads(facts.shape.zones());
            }
            let picture = &self.picture;
            lane.post(
                &Picture {
                    light: &picture.light,
                    level: picture.level,
                    rounding: picture.rounding,
                    cut: picture.cut,
                    ahead: picture.ahead,
                },
                now,
            );
        }
        let wake = match self.sends(now, None) {
            Ok(wake) => wake,
            Err(Trouble::Cancelled) => return Ok(()),
            Err(trouble) => {
                self.life.heard(News::Trouble(trouble), self.time.now());
                return Ok(());
            }
        };
        if self.lane.as_ref().is_some_and(Lane::is_silent) {
            self.life.silent();
            // It may have another address by now, and the old one stays silent for good.
            let is_due = self.sought_at.is_none_or(|at| now >= at + SEEK_AGAIN);
            if is_due && !D::CARD.wire.is_cable() {
                self.sought_at = Some(now);
                self.looks_elsewhere();
            }
        }
        let asked = self.question.map(|(_, until)| until);
        let closing = self.hosted.slot.closing();
        let until = [wake, asked, closing].into_iter().flatten().min();
        self.time.wait(&self.hosted.slot, rings, until);
        Ok(())
    }

    /// A key that was good a moment ago and is refused now was sent to another light, at an address that
    /// changed hands. It is opened again, which finds out.
    fn as_doubted(&self, news: News) -> News {
        let knows_it = self.secret.is_some() && self.identity.is_some();
        match news {
            News::Trouble(Trouble::NeedsPairing) if knows_it => News::SessionLost,
            news => news,
        }
    }

    /// Everything that came since the last look, as the lane reads it.
    fn hears(&mut self, now: Duration) -> Vec<News> {
        let slot = Arc::clone(&self.hosted.slot);
        let mut news = Vec::new();
        let (Some(lane), Some(way)) = (&mut self.lane, &self.way) else {
            return news;
        };
        if self.held != Some(way.parts().changes()) {
            let (changes, held) = way.parts().held();
            self.held = Some(changes);
            lane.held(&held);
        }
        while let Some(message) = slot.take_heard() {
            news.push(lane.heard(&Heard::Message(&message), now));
        }
        if let Some((_, until)) = self.question {
            if let Some(answer) = slot.take_answer() {
                self.question = None;
                if let Ok((status, body)) = answer {
                    let body = body.unwrap_or(Value::Null);
                    news.push(lane.heard(&Heard::Reply(status, &body), now));
                }
            } else if now >= until {
                self.question = None;
            }
        }
        news.extend(slot.take_fault().map(News::Trouble));
        news
    }

    /// What the lane has to send now, and when it wants to be asked again. `until`: the light is not
    /// waited for any longer; `None` waits for as long as it is wanted.
    fn sends(&mut self, now: Duration, until: Option<Duration>) -> Outcome<Option<Duration>> {
        let (Some(lane), Some(way), Some(wish)) = (&mut self.lane, &mut self.way, self.wish) else {
            return Err(Trouble::Gone);
        };
        let (slot, time) = (&self.hosted.slot, &*self.time);
        let (out, wake) = lane.step(now);
        let last = out.packets().len().checked_sub(1);
        for (index, packet) in out.packets().iter().enumerate() {
            waits_for_its_turn(&**way, slot, time, |now| match until {
                Some(until) => now >= until,
                None => slot.wants() != Some(wish.want),
            })?;
            let sent = way.send(packet, self.port);
            let is_last = Some(index) == last;
            let rests = if is_last { out.rests() } else { Duration::ZERO };
            way.turns().ends_write(time.now(), rests);
            sent?;
        }
        for request in out.requests() {
            // One at a time: while it is open the next one is left out.
            if self.question.is_none() {
                let question = slot.asks();
                self.question = Some((question, now + REPLY));
                way.ask(request, self.secret.as_ref(), question);
            }
        }
        if last.is_some() {
            lane.wrote(time.now());
        }
        Ok(wake)
    }

    // --- The end ---

    fn leaves(&mut self, end: End) -> Outcome<()> {
        if let Some(look) = self.looked.take() {
            self.begins_lane(look);
        }
        if end == End::Dark && self.lane.is_some() {
            self.goes_black()?;
        }
        self.ends_lane();
        let before = self.owed.as_ref().and_then(Owed::before);
        let mut session = self.session.take();
        let left = self.script(|link| D::leave(link, before.as_ref(), session.as_mut(), end));
        self.session = session;
        left?;
        self.life.left(end);
        self.changes_parts((end == End::Dark).then_some(false));
        if let Some(owed) = self.owed.as_mut().filter(|_| self.life.is_darkened()) {
            (owed.darkened, owed.at) = (true, self.time.wall());
            self.journal.owes(&self.id, owed);
        }
        Ok(())
    }

    /// Black, as long as the last picture was, and its repeats.
    fn goes_black(&mut self) -> Outcome<()> {
        let until = self.time.now() + BLACK;
        if let Some(lane) = &mut self.lane {
            lane.dark(self.time.now());
        }
        loop {
            let rings = self.hosted.slot.rings();
            let now = self.time.now();
            for news in self.hears(now) {
                if let News::Trouble(trouble) = news {
                    return Err(trouble);
                }
            }
            if now >= until || self.lane.as_ref().is_none_or(Lane::is_done) {
                return Ok(());
            }
            let wake = match self.sends(now, Some(until)) {
                // Its turn did not come. `leave` finds out what is wrong.
                Err(Trouble::Cancelled) => return Ok(()),
                sent => sent?,
            };
            if self.lane.as_ref().is_none_or(Lane::is_done) {
                return Ok(());
            }
            let wake = wake.map_or(until, |wake| wake.min(until));
            self.time.wait(&self.hosted.slot, rings, Some(wake));
        }
    }

    fn says_goodbye(&mut self) -> Outcome<()> {
        self.ends_lane();
        let before = self.owed.as_ref().and_then(Owed::before);
        let mut session = self.session.take().ok_or(Trouble::Unsupported)?;
        let said = self.script(|link| D::last_word(link, before.as_ref(), &mut session));
        self.session = Some(session);
        said?;
        self.life.said(self.time.now());
        self.changes_parts(None);
        Ok(())
    }
}

/// `Cancelled` when `is_over` says so before the turn comes.
fn waits_for_its_turn(
    way: &dyn Way,
    slot: &Arc<Slot>,
    time: &dyn HostTime,
    is_over: impl Fn(Duration) -> bool,
) -> Outcome<()> {
    loop {
        let (rings, now) = (slot.rings(), time.now());
        match way.turns().begins_write(slot, now) {
            Ok(()) => return Ok(()),
            Err(_) if is_over(now) => return Err(Trouble::Cancelled),
            Err(Not::Before(at)) => time.wait(slot, rings, Some(at)),
            Err(Not::UntilRung) => time.wait(slot, rings, None),
        }
    }
}
