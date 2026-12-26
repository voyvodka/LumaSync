//! What a driver's script talks through: [`Link`] over the way to one light. Every wait in here ends
//! when the light is wanted differently.

use std::sync::Arc;
use std::time::Duration;

use lights::driver::{
    Card, Held, Link, Outcome, Reach, Request, Seek, Trouble, REPLY, SCRIPT, SEEKS, SIGHT,
};
use lights::life::Want;
use serde_json::Value;

use super::slot::Slot;
use super::time::HostTime;
use super::way::{Asked, Not, Place, Secret, Turns, Way, Ways};

/// What an mDNS record may take: who has it waits a little before saying it, and its address is asked for
/// after its name.
pub(super) const NAME: Duration = Duration::from_secs(2);

pub(super) struct Script<'a> {
    pub(super) card: &'static Card,
    pub(super) ways: &'a dyn Ways,
    pub(super) way: &'a mut dyn Way,
    pub(super) time: &'a dyn HostTime,
    pub(super) slot: &'a Arc<Slot>,
    pub(super) place: &'a Place,
    pub(super) secret: Option<&'a Secret>,
    /// What the light was wanted to be when this began. `None`: nobody has said.
    pub(super) want: Option<Want>,
    pub(super) number: &'a mut u8,
    /// When its time is over.
    pub(super) end: Duration,
}

/// Given back when the script ends, on a panic too: the other lights of the cable go on.
struct ScriptTurn {
    turns: Arc<Turns>,
    slot: Arc<Slot>,
}

impl Drop for ScriptTurn {
    fn drop(&mut self) {
        self.turns.ends_script(&self.slot);
    }
}

impl Script<'_> {
    /// Runs `script` with nothing in its way that came before it.
    pub(super) fn run<T>(mut self, script: impl FnOnce(&mut dyn Link) -> Outcome<T>) -> Outcome<T> {
        self.takes_turn()?;
        let _turn = ScriptTurn {
            turns: Arc::clone(self.way.turns()),
            slot: Arc::clone(self.slot),
        };
        self.slot.forget_heard();
        self.end = self.time.now() + SCRIPT;
        self.way.listens(true);
        let done = script(&mut self);
        // The stream asks for it again where its light talks.
        self.way.listens(false);
        done
    }

    /// Before its time begins: another light's script may take all of its own.
    fn takes_turn(&self) -> Outcome<()> {
        loop {
            let rings = self.slot.rings();
            self.is_wanted()?;
            match self.way.turns().begins_script(self.slot) {
                Ok(()) => return Ok(()),
                Err(Not::Before(at)) => self.waits(rings, Some(at)),
                Err(Not::UntilRung) => self.waits(rings, None),
            }
        }
    }

    /// `TimedOut` once the light's thread is to be over, also in the middle of putting it back.
    fn is_wanted(&self) -> Outcome<()> {
        if self.slot.wants() != self.want {
            return Err(Trouble::Cancelled);
        }
        match self.slot.closing() {
            Some(end) if self.time.now() >= end => Err(Trouble::TimedOut),
            _ => Ok(()),
        }
    }

    fn waits(&self, rings: u64, until: Option<Duration>) {
        let until = [until, self.slot.closing()].into_iter().flatten().min();
        self.time.wait(self.slot, rings, until);
    }

    /// Each call comes through here. The time that is left for it.
    fn call(&self, at_most: Duration) -> Outcome<Duration> {
        self.is_wanted()?;
        let now = self.time.now();
        if now >= self.end {
            return Err(Trouble::TimedOut);
        }
        Ok(self.end.min(now + at_most))
    }

    /// What `ready` finds before `until`; then the end of the script, or `Silent`.
    fn until<T>(&self, until: Duration, mut ready: impl FnMut() -> Option<T>) -> Outcome<T> {
        loop {
            let rings = self.slot.rings();
            self.is_wanted()?;
            if let Some(found) = ready() {
                return Ok(found);
            }
            if self.time.now() >= until {
                return Err(if until == self.end {
                    Trouble::TimedOut
                } else {
                    Trouble::Silent
                });
            }
            self.waits(rings, Some(until));
        }
    }

    /// Its connection broke, and nothing more comes.
    fn heard(&self) -> Option<Outcome<Vec<u8>>> {
        let heard = self.slot.take_heard().map(Ok);
        heard.or_else(|| self.slot.take_fault().map(Err))
    }
}

impl Link for Script<'_> {
    fn send(&mut self, bytes: &[u8]) -> Outcome<()> {
        let end = self.call(Duration::MAX / 2)?;
        loop {
            let rings = self.slot.rings();
            self.is_wanted()?;
            let now = self.time.now();
            if now >= end {
                return Err(Trouble::TimedOut);
            }
            match self.way.turns().begins_write(self.slot, now) {
                Ok(()) => break,
                Err(Not::Before(at)) => self.waits(rings, Some(at.min(end))),
                Err(Not::UntilRung) => self.waits(rings, Some(end)),
            }
        }
        let sent = self.way.send(bytes, None);
        let now = self.time.now();
        self.way.turns().ends_write(now, Duration::ZERO);
        sent
    }

    fn hear(&mut self, within: Duration) -> Outcome<Vec<u8>> {
        let until = self.call(within)?;
        self.until(until, || self.heard())?
    }

    fn request(&mut self, request: Request) -> Outcome<(u16, Value)> {
        let until = self.call(REPLY)?;
        let question = self.slot.asks();
        self.way.ask(&request, self.secret, question);
        let (status, body) = self.until(until, || self.slot.take_answer())??;
        Ok((status, body.ok_or(Trouble::Garbled("too long"))?))
    }

    fn seek(&mut self) -> Outcome<Vec<u8>> {
        let is_named = matches!(self.card.seek, Seek::Mdns(_));
        for reach in SEEKS {
            // A name is asked of everybody or of nobody, and takes its time.
            if is_named && reach == Reach::Alone {
                continue;
            }
            let until = self.call(if is_named { NAME } else { SIGHT })?;
            let to = match reach {
                Reach::Alone => Asked::Only(self.place.clone()),
                Reach::Everybody => Asked::Everybody,
            };
            let _searching = self.ways.search(self.card, &to, self.slot)?;
            let mine = || {
                while let Some((from, sight)) = self.slot.take_sight() {
                    if from.is_some() && from == self.place.ip() {
                        return Some(sight);
                    }
                }
                None
            };
            match self.until(until, mine) {
                Err(Trouble::Silent) => {}
                other => return other,
            }
        }
        Err(Trouble::Silent)
    }

    fn pause(&mut self, time: Duration) -> Outcome<()> {
        let until = self.call(time)?;
        match self.until(until, || None::<()>) {
            Err(Trouble::Silent) => Ok(()),
            Err(other) => Err(other),
            Ok(()) => Ok(()),
        }
    }

    fn fresh(&mut self) -> u8 {
        *self.number = self.number.wrapping_add(1);
        *self.number
    }

    fn feature(&mut self, id: u8, len: usize) -> Outcome<Vec<u8>> {
        self.call(Duration::ZERO)?;
        self.way.feature(id, len)
    }

    fn descriptor(&mut self) -> Outcome<Vec<u8>> {
        self.call(Duration::ZERO)?;
        self.way.descriptor()
    }

    fn held(&mut self) -> Vec<Held> {
        self.way.parts().held().1
    }
}
