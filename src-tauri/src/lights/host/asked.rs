//! What is asked of a light that is in no list yet, or without a mode that runs: how it is, which parts it
//! has, and its login. One thread for each question, which opens the light, asks and lets go. Nothing is
//! lit, and nothing is written down. docs/architecture/light-host.md, "Asked by itself".

use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::time::Duration;

use lights::driver::{
    probe, Card, Driver, End, Link, Look, Met, Outcome, Part, PartKind, Probed, Seek, Trouble,
    UserStep, SCRIPT,
};
use lights::drivers::{self, Visit};
use lights::shape::CountFrom;

use super::script::{Script, NAME};
use super::slot::Slot;
use super::time::HostTime;
use super::way::{by_the_firewall, Asked, Plug, Secret, Way, Ways};
use super::{limits, Facts, Host, Hosted, LightSpec, Report, Running, Target};

/// How long somebody has to press the button on the light, and how often it is asked for meanwhile.
const PAIRING: Duration = Duration::from_secs(60);
const PRESSED_YET: Duration = Duration::from_secs(1);
/// The parts one device may have.
const PARTS: usize = 64;
/// Real time a caller waits for an answer whose own limits have failed: a write or a keychain that hangs.
const PATIENCE: Duration = Duration::from_secs(45);

/// What a light said of itself.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Looked {
    /// Another device than the expected one answered, and the rest is about that one.
    pub stranger: bool,
    pub met: Option<Met>,
    pub kind: Option<PartKind>,
    /// `None` for a brand that would have to sign somebody out for it (`Driver::SIGNS_IN`). They come with
    /// its first picture.
    pub facts: Option<Arc<Facts>>,
    pub hint: Option<UserStep>,
    pub counts: Vec<u16>,
    pub count_from: Option<CountFrom>,
    pub has_state: Option<bool>,
    /// The USB device it was reached through.
    pub plug: Option<Plug>,
}

pub(super) fn is_other(own: Option<&str>, met: Option<&Met>) -> bool {
    let said = met.and_then(|met| met.identity.as_deref());
    own.zip(said)
        .is_some_and(|(own, said)| !own.eq_ignore_ascii_case(said))
}

impl Looked {
    /// `look` is cut to what may be kept of it.
    pub(super) fn of<S>(look: &mut Look<S>, own: Option<&str>, plug: Option<&Plug>) -> Self {
        look.met = look.met.take().map(limits::met);
        look.counts.truncate(limits::COUNTS);
        Self {
            stranger: is_other(own, look.met.as_ref()),
            met: look.met.clone(),
            kind: look.kind,
            facts: Some(Arc::new(Facts {
                shape: look.shape.clone(),
                to_scale: look.to_scale,
                pace: look.pace,
                order: look.profile.order,
            })),
            hint: look.hint,
            counts: look.counts.clone(),
            count_from: Some(look.count_from),
            has_state: Some(look.before.is_some()),
            plug: plug.cloned(),
        }
    }

    pub(super) fn of_probe<S>(probed: Probed<S>, own: Option<&str>, plug: Option<&Plug>) -> Self {
        match probed {
            Probed::Looked(mut look) => Self::of(&mut look, own, plug),
            Probed::Seen(met) => {
                let met = Some(limits::met(met));
                Self {
                    stranger: is_other(own, met.as_ref()),
                    met,
                    plug: plug.cloned(),
                    ..Self::default()
                }
            }
        }
    }

    /// All but the facts, which are there while the light is open.
    pub(super) fn tells(&self, report: &mut Report) {
        report.met.clone_from(&self.met);
        report.plug.clone_from(&self.plug);
        if self.facts.is_some() {
            report.kind = self.kind;
            report.hint = self.hint;
            report.counts.clone_from(&self.counts);
            report.count_from = self.count_from;
            report.has_state = self.has_state;
        }
    }
}

/// A question under way. It ends by itself, whether somebody waits for it or not.
pub(crate) struct Errand<T> {
    answer: Receiver<Outcome<T>>,
    patience: Duration,
}

impl<T> Errand<T> {
    /// Blocks until it is answered.
    pub(crate) fn waits(self) -> Outcome<T> {
        match self.answer.recv_timeout(self.patience) {
            Ok(answer) => answer,
            Err(RecvTimeoutError::Timeout) => Err(Trouble::TimedOut),
            // Its thread ended on a panic.
            Err(RecvTimeoutError::Disconnected) => Err(Trouble::Garbled("driver")),
        }
    }
}

impl Host {
    /// How the light is, without a change to it. One that has a thread is asked through that: a kit keeps
    /// its port, and a lit one is not touched. Not one whose thread is another device's, or that brings a key which
    /// no thread has.
    pub(crate) fn probe(&self, spec: LightSpec) -> Errand<Looked> {
        self.probe_by(spec, by_brand)
    }

    pub(super) fn probe_by(&self, spec: LightSpec, runs: Runs<Probes>) -> Errand<Looked> {
        let target = Target::of(&spec);
        let own = spec.identity.as_deref();
        let is_it = |light: &&Running| {
            !light.thread.is_finished() && light.drives(&target) && light.may_be(own)
        };
        let through = {
            let lights = self.lock();
            let light = lights.values().find(is_it).filter(|_| !spec.key.is_new());
            light.map(|light| Arc::clone(&light.hosted))
        };
        if let Some(light) = through {
            let (tells, answer) = channel();
            light.slot.ask_look(Box::new(move |looked| {
                let _ = tells.send(looked);
            }));
            return Errand {
                answer,
                patience: PATIENCE,
            };
        }
        self.sends(spec, Arc::default(), PATIENCE, Probes, runs)
    }

    /// The lights behind one connection.
    pub(crate) fn parts(&self, spec: LightSpec) -> Errand<Vec<Part>> {
        self.parts_by(spec, by_brand)
    }

    pub(super) fn parts_by(&self, spec: LightSpec, runs: Runs<Counts>) -> Errand<Vec<Part>> {
        self.sends(spec, Arc::default(), PATIENCE, Counts, runs)
    }

    /// The pairing before ends. What comes back is this one's turn, for [`Self::pair`]: a stop that comes between
    /// the two counts as well.
    pub(crate) fn begins_pairing(&self) -> u64 {
        let mut pairing = self.pairing();
        pairing.turn += 1;
        if let Some(slot) = pairing.slot.take() {
            slot.close(Duration::ZERO, Some(End::PutBack));
        }
        pairing.turn
    }

    /// Asks the light for a login until somebody has pressed its button, for a minute.
    /// [`Trouble::Cancelled`]: it was stopped, or its turn is over.
    pub(crate) fn pair(&self, spec: LightSpec, turn: u64) -> Errand<Secret> {
        self.pair_by(spec, turn, by_brand)
    }

    pub(super) fn pair_by(&self, spec: LightSpec, turn: u64, runs: Runs<Pairs>) -> Errand<Secret> {
        let slot = Arc::<Slot>::default();
        {
            let mut pairing = self.pairing();
            if pairing.turn != turn {
                let (tells, answer) = channel();
                let _ = tells.send(Err(Trouble::Cancelled));
                return Errand {
                    answer,
                    patience: PATIENCE,
                };
            }
            pairing.slot = Some(Arc::clone(&slot));
        }
        self.sends(spec, slot, PAIRING + PATIENCE, Pairs, runs)
    }

    pub(crate) fn stop_pairing(&self) {
        self.begins_pairing();
    }

    fn sends<A: Ask>(
        &self,
        spec: LightSpec,
        slot: Arc<Slot>,
        patience: Duration,
        ask: A,
        runs: Runs<A>,
    ) -> Errand<A::Answer> {
        let (tells, answer) = channel();
        let target = Target::of(&spec);
        let leaving = self.leaving();
        let before = leaving.iter().filter(|(_, light)| light.drives(&target));
        let before: Vec<_> = before.map(|(_, light)| Arc::clone(&light.hosted)).collect();
        drop(leaving);
        let alone = Alone {
            time: Arc::clone(&self.time),
            ways: Arc::clone(&self.ways),
            slot,
            before,
            number: 0,
            secret: None,
            spec,
        };
        #[cfg(test)]
        self.time.counts(true);
        let sent = std::thread::Builder::new()
            .name("lumasync-lights-asked".into())
            .spawn(move || {
                let _ = tells.send(runs(alone, ask));
            });
        if let Err(error) = sent {
            log::warn!("[lights] no thread for a question: {error}");
        }
        Errand { answer, patience }
    }
}

/// How a question finds the driver.
pub(super) type Runs<A> = fn(Alone, A) -> Outcome<<A as Ask>::Answer>;

fn by_brand<A: Ask>(alone: Alone, ask: A) -> Outcome<A::Answer> {
    struct By<A>(Alone, A);

    impl<A: Ask> Visit for By<A> {
        type Output = Outcome<A::Answer>;

        fn visit<D: Driver>(self) -> Self::Output {
            with::<D, A>(self.0, self.1)
        }
    }

    let brand = alone.spec.brand.clone();
    drivers::visit(&brand, By(alone, ask)).unwrap_or(Err(Trouble::Unsupported))
}

pub(super) fn with<D: Driver, A: Ask>(mut alone: Alone, ask: A) -> Outcome<A::Answer> {
    alone.waits_for_who_was_here();
    ask.run::<D>(&mut alone)
}

pub(super) trait Ask: Send + 'static {
    type Answer: Send + 'static;
    fn run<D: Driver>(self, alone: &mut Alone) -> Outcome<Self::Answer>;
}

pub(super) struct Probes;
pub(super) struct Counts;
pub(super) struct Pairs;

impl Ask for Probes {
    type Answer = Looked;

    fn run<D: Driver>(self, alone: &mut Alone) -> Outcome<Looked> {
        let mut way = alone.opens(&D::CARD)?;
        let setup = alone.spec.setup.clone();
        let probed = alone.asks(&D::CARD, &mut *way, |link| probe::<D>(link, &setup));
        way.drains();
        let plug = way.plug().map(|(_, plug)| plug);
        let own = alone.spec.identity.clone();
        let mut looked = Looked::of_probe(probed?, own.as_deref(), plug.as_ref());
        if let (Seek::Mdns(_), Some(met)) = (D::CARD.seek, &mut looked.met) {
            if met.identity.is_none() {
                met.identity = own.or_else(|| alone.name_of::<D>());
            }
        }
        Ok(looked)
    }
}

impl Ask for Counts {
    type Answer = Vec<Part>;

    fn run<D: Driver>(self, alone: &mut Alone) -> Outcome<Vec<Part>> {
        let mut way = alone.opens(&D::CARD)?;
        let setup = alone.spec.setup.clone();
        let parts = alone.asks(&D::CARD, &mut *way, |link| D::parts(link, &setup));
        way.drains();
        let parts = parts?.into_iter().take(PARTS);
        Ok(parts.map(limits::part).collect())
    }
}

impl Ask for Pairs {
    type Answer = Secret;

    fn run<D: Driver>(self, alone: &mut Alone) -> Outcome<Secret> {
        let last = alone.time.now() + PAIRING;
        // It ends the script that runs then. Whoever stops the pairing names an earlier time.
        alone.slot.close(last, Some(End::PutBack));
        let mut way = None;
        // What the light said, for when the minute is over in the middle of a question.
        let mut said = None;
        loop {
            let next = alone.time.now() + PRESSED_YET;
            let tried = alone.pairs_once::<D>(&mut way);
            if alone.slot.closing().is_some_and(|end| end < last) {
                return Err(Trouble::Cancelled);
            }
            let trouble = match tried {
                Ok(secret) => return Ok(secret),
                Err(trouble) => trouble,
            };
            match trouble {
                Trouble::NeedsUser(UserStep::PressButton | UserStep::AllowLocalControl) => {
                    said = Some(trouble);
                }
                Trouble::Silent | Trouble::TimedOut | Trouble::Unheard | Trouble::Gone => {
                    way = None;
                }
                other => return Err(other),
            }
            alone.waits(next.min(last), |alone| {
                alone.slot.closing().is_some_and(|end| end < last)
            });
            if alone.time.now() >= last {
                return Err(said.unwrap_or(trouble));
            }
        }
    }
}

/// A light by itself: no `Life`, no journal, no picture.
pub(super) struct Alone {
    time: Arc<dyn HostTime>,
    ways: Arc<dyn Ways>,
    slot: Arc<Slot>,
    /// Threads that still put this light back.
    before: Vec<Arc<Hosted>>,
    number: u8,
    secret: Option<Secret>,
    spec: LightSpec,
}

#[cfg(test)]
impl Drop for Alone {
    fn drop(&mut self) {
        self.time.counts(false);
    }
}

impl Alone {
    /// Until `is_over`, or `until`.
    fn waits(&self, until: Duration, is_over: impl Fn(&Self) -> bool) {
        loop {
            let rings = self.slot.rings();
            if is_over(self) || self.time.now() >= until {
                return;
            }
            self.time.wait(&self.slot, rings, Some(until));
        }
    }

    /// A light that has just left the list is asked once its end is through, or its port is not free.
    fn waits_for_who_was_here(&self) {
        for light in &self.before {
            let slot = Arc::clone(&self.slot);
            light.when_over(move || slot.ring());
        }
        self.waits(self.time.now() + SCRIPT, |alone| {
            alone.slot.closing().is_some() || alone.before.iter().all(|light| light.is_over())
        });
    }

    fn opens(&mut self, card: &'static Card) -> Outcome<Box<dyn Way>> {
        self.secret = self.spec.key.read()?;
        let spec = &self.spec;
        let mut way = self.ways.open(
            card,
            &spec.place,
            spec.plug.as_ref(),
            &spec.setup,
            &self.slot,
        )?;
        if let Some((place, plug)) = way.plug() {
            self.spec.setup.usb = Some(plug.device());
            self.spec.setup.system_lights_it = self.ways.system_lights(&place);
        }
        let settles = way.settles();
        if !settles.is_zero() {
            self.asks(card, &mut *way, |link| link.pause(settles))?;
        }
        Ok(way)
    }

    fn asks<T>(
        &mut self,
        card: &'static Card,
        way: &mut dyn Way,
        script: impl FnOnce(&mut dyn Link) -> Outcome<T>,
    ) -> Outcome<T> {
        Script {
            card,
            ways: &*self.ways,
            way,
            time: &*self.time,
            slot: &self.slot,
            place: &self.spec.place,
            secret: self.secret.as_ref(),
            want: None,
            number: &mut self.number,
            end: Duration::MAX,
        }
        .run(script)
        .map_err(|trouble| by_the_firewall(trouble, card, &*self.ways))
    }

    /// The name in the mDNS record of whoever is at this address, for a brand whose lights say it nowhere
    /// else. Without it a light is lost as soon as the router gives it another address.
    fn name_of<D: Driver>(&self) -> Option<String> {
        let _searching = (self.ways)
            .search(&D::CARD, &Asked::Everybody, &self.slot)
            .ok()?;
        let mut name = None;
        let until = self.time.now() + NAME;
        while name.is_none() && self.time.now() < until && self.slot.closing().is_none() {
            let rings = self.slot.rings();
            while let Some((from, sight)) = self.slot.take_sight() {
                if from.is_some() && from == self.spec.place.ip() {
                    name = D::met(&sight).and_then(|met| limits::met(met).identity);
                }
            }
            if name.is_none() {
                self.time.wait(&self.slot, rings, Some(until));
            }
        }
        name
    }

    fn pairs_once<D: Driver>(&mut self, way: &mut Option<Box<dyn Way>>) -> Outcome<Secret> {
        if way.is_none() {
            *way = Some(self.opens(&D::CARD)?);
        }
        let Some(way) = way else {
            return Err(Trouble::Gone);
        };
        let secret = self.asks(&D::CARD, &mut **way, D::pair)?;
        if secret.is_empty() {
            return Err(Trouble::Garbled("login"));
        }
        Ok(Secret(secret))
    }
}
