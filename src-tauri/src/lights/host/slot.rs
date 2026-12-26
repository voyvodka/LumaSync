//! What a light's thread is told: its newest picture, what is wanted of it, and what came from it.
//! Whoever tells it something copies, rings and goes on; only the light's own thread waits here.
//! docs/architecture/light-host.md, "The slot".

use std::collections::VecDeque;
use std::net::Ipv4Addr;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Duration;

use lights::driver::{Outcome, Trouble};
use lights::life::Want;
use lights::rounding::Rounding;
use serde_json::Value;

use super::asked::Looked;
use super::way::Place;

/// Messages kept for a thread that is busy; the oldest go first. A light that never stops talking must
/// not fill the memory.
const MOST_HEARD: usize = 64;

/// One picture in a buffer that goes round between who draws, the slot and the light's thread.
#[derive(Debug)]
pub(crate) struct Drawn {
    /// Corrected light, one for each zone.
    pub light: Vec<[f32; 3]>,
    /// `light` is one colour for the whole light, however many zones it turns out to have.
    pub fills: bool,
    /// Of one that `fills`: it has colours of its own, laid out once its zones are counted.
    pub parts: Option<Parts>,
    pub level: f32,
    pub rounding: Rounding,
    /// It jumped: no fade.
    pub cut: bool,
    /// Sent before the worker's beat.
    pub ahead: bool,
}

/// The light of each zone, for as many as are asked for.
#[derive(Clone)]
pub(crate) struct Parts(pub Arc<dyn Fn(usize) -> Vec<[f32; 3]> + Send + Sync>);

impl std::fmt::Debug for Parts {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Parts")
    }
}

impl Drawn {
    /// It is for a light of this many zones.
    pub(super) fn fits(&self, zones: usize) -> bool {
        if self.fills {
            !self.light.is_empty()
        } else {
            self.light.len() == zones
        }
    }

    /// One colour, or its own, becomes a picture of `zones`.
    pub(super) fn spreads(&mut self, zones: usize) {
        if let (true, Some(Parts(parts))) = (self.fills, &self.parts) {
            self.light = parts(zones);
        } else if let (true, Some(&colour)) = (self.fills, self.light.first()) {
            self.light.clear();
            self.light.resize(zones, colour);
        }
    }
}

impl Default for Drawn {
    fn default() -> Self {
        Self {
            light: Vec::new(),
            fills: false,
            parts: None,
            level: 1.0,
            rounding: Rounding::Drawn,
            cut: false,
            ahead: false,
        }
    }
}

/// What is wanted of a light, and from where its pictures come.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Wish {
    pub want: Want,
    /// The request it belongs to. One that was overtaken has no say any more.
    pub turn: u64,
    /// The number of the source whose pictures are taken. Not the request's: switching one light on
    /// changes nothing for the others.
    pub source: u64,
    /// The user chose it: a light that somebody else took is taken back.
    pub pressed: bool,
}

/// Something seen of the light outside its own thread.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Found {
    /// A search saw it, its port was listed, or the computer woke.
    Again,
    /// It has another address by now.
    At(Place),
}

/// The status of an answer and its body, `None` for one that was too long to read.
pub(super) type Answer = Outcome<(u16, Option<Value>)>;

/// Bytes that came from an address: an answer to a search.
pub(super) type Sight = (Option<Ipv4Addr>, Vec<u8>);

/// Told how the light is, once.
pub(super) type TellsLook = Box<dyn FnOnce(Outcome<Looked>) + Send>;

#[derive(Default)]
struct State {
    rings: u64,
    wish: Option<Wish>,
    /// Goes up when something else is wanted than before.
    wishes: u64,
    pressed: bool,
    found: Option<Found>,
    /// The light's thread ends, and stops trying to leave its light at this time of the host.
    closing: Option<Duration>,
    picture: Drawn,
    fresh: bool,
    heard: VecDeque<Vec<u8>>,
    sights: VecDeque<Sight>,
    fault: Option<Trouble>,
    question: u64,
    answer: Option<Answer>,
    /// Who wants to know how the light is.
    looks: Vec<TellsLook>,
    /// The thread is gone, and nobody answers here any more.
    is_over: bool,
}

#[derive(Default)]
pub(crate) struct Slot {
    state: Mutex<State>,
    bell: Condvar,
}

impl Slot {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|err| err.into_inner())
    }

    fn change<T>(&self, change: impl FnOnce(&mut State) -> T) -> T {
        let mut state = self.lock();
        let done = change(&mut state);
        state.rings += 1;
        drop(state);
        self.bell.notify_all();
        done
    }

    pub(super) fn ring(&self) {
        self.change(|_| ());
    }

    /// Read before anything a ring stands for, so that one which comes after ends the wait.
    pub(super) fn rings(&self) -> u64 {
        self.lock().rings
    }

    /// Until it was rung since `seen`, or for `at_most`.
    pub(super) fn wait(&self, seen: u64, at_most: Option<Duration>) {
        let state = self.lock();
        let quiet = |state: &mut State| state.rings == seen;
        match at_most {
            Some(time) => drop(self.bell.wait_timeout_while(state, time, quiet)),
            None => drop(self.bell.wait_while(state, quiet)),
        }
    }

    // --- From the app ---

    /// `false`: a newer request has spoken already, or the light is being let go of for good. A request
    /// that is still under way when the app ends must not light what was just put back.
    pub(crate) fn wish(&self, wish: Wish) -> bool {
        self.change(|state| {
            let is_late = state.wish.is_some_and(|was| was.turn > wish.turn);
            if is_late || state.closing.is_some() {
                return false;
            }
            let is_other = state.wish.is_none_or(|was| was.want != wish.want);
            state.wishes += u64::from(is_other || wish.pressed);
            state.pressed |= wish.pressed;
            state.wish = Some(wish);
            true
        })
    }

    /// Takes the picture over and gives another buffer back. `false`: the light is wanted dark, or
    /// follows another source by now.
    pub(crate) fn put(&self, source: u64, picture: &mut Drawn) -> bool {
        let wanted = |wish: Wish| matches!(wish.want, Want::Lit) && wish.source == source;
        let mut state = self.lock();
        if !state.wish.is_some_and(wanted) {
            return false;
        }
        if state.fresh {
            // One that was never sent is gone. A jump it carried is not, and neither is its hurry.
            picture.cut |= state.picture.cut;
            picture.ahead |= state.picture.ahead;
        }
        std::mem::swap(&mut state.picture, picture);
        // Who gets this buffer back draws its own into it, and may not know of the other kind.
        picture.fills = false;
        picture.parts = None;
        state.fresh = true;
        state.rings += 1;
        drop(state);
        self.bell.notify_all();
        true
    }

    pub(crate) fn found(&self, found: Found) {
        self.change(|state| {
            // An address is news; being seen again takes none of it away.
            if !matches!((&state.found, &found), (Some(Found::At(_)), Found::Again)) {
                state.found = Some(found);
            }
        });
    }

    /// How the light is, from its own thread, which has its port. [`Trouble::Cancelled`]: it was wanted
    /// differently in between, or its thread ends.
    pub(super) fn ask_look(&self, tells: TellsLook) {
        let refused = self.change(|state| {
            if state.is_over || state.closing.is_some() {
                return Some(tells);
            }
            state.looks.push(tells);
            None
        });
        if let Some(tells) = refused {
            tells(Err(Trouble::Cancelled));
        }
    }

    /// A lit light goes back to what it was, one that is dark for a pause stays dark for the next run
    /// to put back. `forgotten`: there is no next run.
    pub(super) fn close(&self, until: Duration, forgotten: bool) {
        self.change(|state| {
            state.closing = Some(state.closing.map_or(until, |at| at.min(until)));
            state.wishes += 1;
            if let Some(wish) = &mut state.wish {
                if wish.want == Want::Lit || (forgotten && wish.want == Want::Paused) {
                    wish.want = Want::Left(lights::driver::End::PutBack);
                }
            }
            state.fresh = false;
        });
    }

    // --- To the light's thread ---

    /// The wish, and whether it was pressed since it was last read here. A dark that is read here drops
    /// the picture, which belongs to what was shown before. One that was over before the thread looked
    /// drops none: who gave it has nothing new to give, and nobody would tell them that it is gone.
    pub(super) fn wanted(&self) -> Option<Wish> {
        let mut state = self.lock();
        let pressed = std::mem::take(&mut state.pressed);
        state.fresh &= state.wish.is_some_and(|wish| wish.want == Want::Lit);
        state.wish.map(|wish| Wish { pressed, ..wish })
    }

    /// Read before [`Slot::wanted`]: which wish that one answers, or an older one.
    pub(super) fn wishes(&self) -> u64 {
        self.lock().wishes
    }

    pub(super) fn wants(&self) -> Option<Want> {
        self.lock().wish.map(|wish| wish.want)
    }

    #[cfg(test)]
    pub(super) fn wished(&self) -> Option<Wish> {
        self.lock().wish
    }

    pub(super) fn closing(&self) -> Option<Duration> {
        self.lock().closing
    }

    pub(super) fn is_asked(&self) -> bool {
        !self.lock().looks.is_empty()
    }

    pub(super) fn take_looks(&self) -> Vec<TellsLook> {
        std::mem::take(&mut self.lock().looks)
    }

    /// The last thing the thread does here.
    pub(super) fn ends(&self) {
        let left = self.change(|state| {
            state.is_over = true;
            std::mem::take(&mut state.looks)
        });
        left.into_iter()
            .for_each(|tells| tells(Err(Trouble::Cancelled)));
    }

    pub(super) fn take_found(&self) -> Option<Found> {
        self.lock().found.take()
    }

    pub(super) fn take_picture(&self, picture: &mut Drawn) -> bool {
        let mut state = self.lock();
        if !state.wish.is_some_and(|wish| wish.want == Want::Lit) {
            return false;
        }
        let fresh = std::mem::take(&mut state.fresh);
        if fresh {
            std::mem::swap(&mut state.picture, picture);
        }
        fresh
    }

    // --- From the light, by whoever reads its connection ---

    pub(super) fn hear(&self, message: Vec<u8>) {
        self.change(|state| {
            if state.heard.len() == MOST_HEARD {
                state.heard.pop_front();
            }
            state.heard.push_back(message);
        });
    }

    pub(super) fn see(&self, sight: Sight) {
        self.change(|state| {
            if state.sights.len() == MOST_HEARD {
                state.sights.pop_front();
            }
            state.sights.push_back(sight);
        });
    }

    /// The connection is over. The first reason stays.
    pub(super) fn broke(&self, trouble: Trouble) {
        self.change(|state| {
            state.fault.get_or_insert(trouble);
        });
    }

    pub(super) fn take_heard(&self) -> Option<Vec<u8>> {
        self.lock().heard.pop_front()
    }

    pub(super) fn take_sight(&self) -> Option<Sight> {
        self.lock().sights.pop_front()
    }

    pub(super) fn take_fault(&self) -> Option<Trouble> {
        self.lock().fault.take()
    }

    /// A script begins: what came before it answers something older.
    pub(super) fn forget_heard(&self) {
        let mut state = self.lock();
        state.heard.clear();
        state.sights.clear();
    }

    /// A search begins beside a stream: only what was seen before it is gone.
    pub(super) fn forget_sights(&self) {
        self.lock().sights.clear();
    }

    /// Another connection: what the last one left is not this one's.
    pub(super) fn forget_connection(&self) {
        let mut state = self.lock();
        state.heard.clear();
        state.sights.clear();
        state.fault = None;
    }

    /// The number of a question about to be asked. An answer to an older one is not taken any more.
    pub(super) fn asks(&self) -> u64 {
        let mut state = self.lock();
        state.question += 1;
        state.answer = None;
        state.question
    }

    pub(super) fn answers(&self, question: u64, answer: Answer) {
        self.change(|state| {
            if state.question == question {
                state.answer = Some(answer);
            }
        });
    }

    pub(super) fn take_answer(&self) -> Option<Answer> {
        self.lock().answer.take()
    }
}

#[cfg(test)]
mod tests {
    use lights::driver::End;

    use super::*;

    fn wish(want: Want, turn: u64, source: u64) -> Wish {
        Wish {
            want,
            turn,
            source,
            pressed: false,
        }
    }

    fn grey(level: f32) -> Drawn {
        Drawn {
            light: vec![[level; 3]; 2],
            ..Drawn::default()
        }
    }

    fn taken(slot: &Slot) -> Option<Drawn> {
        let mut picture = Drawn::default();
        slot.take_picture(&mut picture).then_some(picture)
    }

    #[test]
    fn only_the_source_it_follows_gives_a_lit_light_its_picture() {
        let slot = Slot::default();
        assert!(!slot.put(1, &mut grey(0.1)), "nobody wants it lit");
        assert!(slot.wish(wish(Want::Lit, 1, 1)));
        assert!(slot.put(1, &mut grey(0.2)));
        assert!(!slot.put(2, &mut grey(0.3)));
        assert_eq!(taken(&slot).unwrap().light, vec![[0.2; 3]; 2]);
        assert!(taken(&slot).is_none(), "each picture is taken once");
    }

    #[test]
    fn no_colour_follows_an_off() {
        let slot = Slot::default();
        for dark in [
            Want::Paused,
            Want::Left(End::Dark),
            Want::Left(End::PutBack),
        ] {
            slot.wish(wish(Want::Lit, 1, 1));
            assert!(slot.put(1, &mut grey(0.2)));
            slot.wish(wish(dark, 1, 1));
            assert!(!slot.put(1, &mut grey(0.3)), "{dark:?}");
            assert!(taken(&slot).is_none(), "one from before it, {dark:?}");
            assert_eq!(slot.wanted().unwrap().want, dark);
            slot.wish(wish(Want::Lit, 1, 1));
            assert!(taken(&slot).is_none(), "nor when it is lit again");
        }
    }

    #[test]
    fn a_dark_that_is_over_before_the_thread_looked_costs_no_picture() {
        let slot = Slot::default();
        slot.wish(wish(Want::Lit, 1, 1));
        assert!(slot.put(1, &mut grey(0.2)));
        slot.wish(wish(Want::Left(End::Dark), 2, 1));
        slot.wish(wish(Want::Lit, 3, 1));
        assert_eq!(slot.wanted().unwrap().want, Want::Lit);
        assert_eq!(taken(&slot).unwrap().light, vec![[0.2; 3]; 2]);
    }

    #[test]
    fn an_overtaken_request_has_no_say() {
        let slot = Slot::default();
        assert!(slot.wish(wish(Want::Left(End::Dark), 5, 1)));
        assert!(!slot.wish(wish(Want::Lit, 4, 2)));
        assert_eq!(slot.wants(), Some(Want::Left(End::Dark)));
        assert!(slot.wish(wish(Want::Lit, 5, 2)), "the same one may go on");
    }

    #[test]
    fn a_light_that_is_let_go_of_takes_no_wish_any_more() {
        let slot = Slot::default();
        slot.wish(wish(Want::Paused, 1, 1));
        slot.close(Duration::ZERO, false);
        assert!(!slot.wish(wish(Want::Lit, 2, 1)));
        assert_eq!(slot.wants(), Some(Want::Paused));
        assert!(!slot.put(1, &mut grey(0.2)));

        let never_wanted = Slot::default();
        never_wanted.close(Duration::ZERO, false);
        assert!(!never_wanted.wish(wish(Want::Lit, 1, 1)));
        assert_eq!(never_wanted.wants(), None);
    }

    #[test]
    fn a_buffer_comes_back_from_a_plain_colour_as_one_for_a_picture() {
        let slot = Slot::default();
        slot.wish(wish(Want::Lit, 1, 1));
        let mut buffer = Drawn {
            fills: true,
            ..grey(0.2)
        };
        slot.put(1, &mut buffer);
        slot.put(1, &mut buffer);
        assert!(!buffer.fills, "the worker would have its picture spread");
    }

    #[test]
    fn a_light_that_stays_wanted_keeps_its_picture_until_the_new_source_has_one() {
        let slot = Slot::default();
        slot.wish(wish(Want::Lit, 1, 1));
        slot.put(1, &mut grey(0.2));
        slot.wish(wish(Want::Lit, 2, 2));
        assert_eq!(taken(&slot).unwrap().light[0], [0.2; 3]);
    }

    #[test]
    fn a_picture_that_was_replaced_unsent_leaves_its_jump_behind() {
        let slot = Slot::default();
        slot.wish(wish(Want::Lit, 1, 1));
        let jumped = |cut, ahead, level| Drawn {
            cut,
            ahead,
            ..grey(level)
        };
        slot.put(1, &mut jumped(true, true, 0.2));
        slot.put(1, &mut jumped(false, false, 0.3));
        let picture = taken(&slot).unwrap();
        assert!(picture.cut && picture.ahead);
        assert_eq!(picture.light[0], [0.3; 3]);
        slot.put(1, &mut jumped(false, false, 0.4));
        let picture = taken(&slot).unwrap();
        assert!(!picture.cut && !picture.ahead, "it was told once");
    }

    #[test]
    fn three_buffers_go_round_and_none_is_made() {
        let slot = Slot::default();
        slot.wish(wish(Want::Lit, 1, 1));
        let (mut worker, mut thread) = (grey(0.0), grey(0.0));
        slot.put(1, &mut grey(0.0));
        let mut seen = std::collections::BTreeSet::new();
        for _ in 0..9 {
            seen.insert(worker.light.as_ptr() as usize);
            slot.put(1, &mut worker);
            slot.take_picture(&mut thread);
        }
        assert_eq!(seen.len(), 3);
    }

    #[test]
    fn a_press_is_told_once_and_not_lost_under_a_later_wish() {
        let slot = Slot::default();
        slot.wish(Wish {
            pressed: true,
            ..wish(Want::Lit, 1, 1)
        });
        slot.wish(wish(Want::Lit, 2, 2));
        assert!(slot.wanted().unwrap().pressed);
        assert!(!slot.wanted().unwrap().pressed);
    }

    #[test]
    fn an_answer_to_an_older_question_is_not_taken() {
        let slot = Slot::default();
        let (older, newer) = (slot.asks(), slot.asks());
        slot.answers(older, Ok((200, None)));
        assert!(slot.take_answer().is_none());
        slot.answers(newer, Ok((204, None)));
        assert_eq!(slot.take_answer(), Some(Ok((204, None))));
    }

    #[test]
    fn a_light_that_never_stops_talking_does_not_fill_the_memory() {
        let slot = Slot::default();
        for number in 0..200_u8 {
            slot.hear(vec![number]);
        }
        assert_eq!(slot.take_heard(), Some(vec![200 - MOST_HEARD as u8]));
        assert_eq!(slot.lock().heard.len(), MOST_HEARD - 1);
    }
}
