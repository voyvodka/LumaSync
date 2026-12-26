//! A light, its link and the app around it, in virtual time. What every driver has to do with its own
//! is in [`conform`].
use std::collections::VecDeque;

use serde_json::Value;

use crate::driver::{
    ms, secs, Before, Driver, Duration, End, Heard, Held, Link, Look, News, Outcome, Pace, Reach,
    Request, Setup, Trouble, Wire, LONGEST_ANSWER, REPLY, SCRIPT, SEEKS, SIGHT,
};
use crate::lane::{Lane, Picture};
use crate::life::{Life, Step, Want};
use crate::shape::{CountFrom, Shape};

pub use crate::checks::conform;

/// The light as a brand's author believes it to behave: strict about bytes, honest about what it
/// shows.
pub trait Fake {
    /// The answer to `CARD.seek`. Empty for one that cannot be found that way.
    fn sight(&self) -> Vec<u8> {
        vec![]
    }
    /// A datagram, report or message arrives; what it answers.
    fn hear(&mut self, now: Duration, bytes: &[u8]) -> Vec<Vec<u8>>;
    fn request(&mut self, _now: Duration, _request: &Request) -> (u16, Value) {
        (404, Value::Null)
    }
    fn feature(&mut self, _now: Duration, _id: u8, _len: usize) -> Option<Vec<u8>> {
        None
    }
    fn descriptor(&self) -> Vec<u8> {
        vec![]
    }
    /// What a person sees, as the bytes that made it, in red, green, blue.
    fn shows(&self) -> Vec<[u8; 3]>;
    /// Everything the user could have set, to compare before and after, also while it is off: the
    /// colour it will come on with. Empty for a light without a state of its own.
    fn memory(&self) -> String {
        String::new()
    }
    /// The user has set something: 0 a plain colour, 1 a scene, 2 off. Also while it streams, as from
    /// the brand's own app.
    fn user_sets(&mut self, _which: u8) {}
    /// What the light says while it streams tells that choice from a lost session, so it has to be left
    /// alone. Say it for each choice: a wrong `false` here hides a driver that fights the user.
    fn tells_a_person(&self, which: u8) -> bool;
    /// After that choice something of ours stays in it, because no order takes it out unseen: `was` is what
    /// the user had set before us. The brand's note says what. Else the light has to be as if we had never
    /// been there.
    fn keeps_ours(&self, _was: u8, _which: u8) -> bool {
        false
    }
    /// What the user had set does not outlive the dark of a pause, because the light cannot say what it was.
    /// The brand's note says so.
    fn loses_in_a_pause(&self, _was: u8) -> bool {
        false
    }
    /// How often somebody signed in to it, for one whose login ends the session of who was there before.
    fn logins(&self) -> u32 {
        0
    }
    /// From now on it refuses every order. `false`: this kind cannot refuse.
    fn refuse(&mut self) -> bool {
        false
    }
    /// It had no power for a while: what the stream set up is gone.
    fn restart(&mut self) {}
    /// What the system reports for each write from now on.
    fn fault(&self) -> Option<Trouble> {
        None
    }
}

/// One light, the way to it, and the time.
pub struct World<F> {
    pub fake: F,
    pub now: Duration,
    /// Datagrams of a hundred that are lost, each way.
    pub loss: u32,
    pub dead: bool,
    /// Its cable is out.
    pub unplugged: bool,
    /// How long an answer is on its way.
    pub delay: Duration,
    /// Each answer comes a second time.
    pub double: bool,
    /// What the answer to a [`Request`] takes while the light streams.
    pub reply_time: Duration,
    /// Answers are cut, bent, or lack a field.
    pub garble: bool,
    /// Until then it does what it is told, and its answers get lost.
    pub mute_until: Duration,
    /// What the system needs to take one frame.
    pub write_time: Duration,
    /// See [`Card::apart`](crate::driver::Card::apart).
    pub apart: Duration,
    /// The light is wanted differently after this many more calls of a script.
    pub cancel_after: Option<u32>,
    /// The cable is pulled after this many more calls of a script.
    pub pull_after: Option<u32>,
    /// It answers a search only where everybody was asked.
    pub hears_groups_only: bool,
    /// How often everybody was asked for it.
    pub asked_everybody: u32,
    /// See [`Link::held`].
    pub held: Vec<Held>,
    /// When something went out, and how long it was.
    pub sent: Vec<(Duration, usize)>,
    inbox: VecDeque<(Duration, Vec<u8>)>,
    /// The question that is open: when it ends, and with what.
    reply: Option<(Duration, Option<(u16, Value)>)>,
    number: u8,
    luck: u32,
    /// When the running script's time is over, and what it has called so far.
    end: Duration,
    calls: u32,
    /// No write before this.
    free_at: Duration,
    /// When the lane wants to be asked again.
    wake: Option<Duration>,
}

const TICK: Duration = ms(1);
/// No honest script comes near it.
const MOST_CALLS: u32 = 5000;

impl<F: Fake> World<F> {
    pub fn new(fake: F) -> Self {
        Self {
            fake,
            now: secs(1),
            loss: 0,
            dead: false,
            unplugged: false,
            delay: ms(12),
            double: false,
            reply_time: ms(20),
            garble: false,
            mute_until: Duration::ZERO,
            write_time: Duration::ZERO,
            apart: Duration::ZERO,
            cancel_after: None,
            pull_after: None,
            hears_groups_only: false,
            asked_everybody: 0,
            held: vec![],
            sent: vec![],
            inbox: VecDeque::new(),
            reply: None,
            number: 0,
            luck: 7,
            end: Duration::MAX,
            calls: 0,
            free_at: Duration::ZERO,
            wake: None,
        }
    }

    /// Repeatable, so a failure can be looked at.
    pub fn luck(&mut self, below: u32) -> u32 {
        self.luck = self
            .luck
            .wrapping_mul(1_664_525)
            .wrapping_add(1_013_904_223);
        (self.luck >> 16) % below.max(1)
    }

    /// Runs a script as the app does: what has arrived answers something older, and there is
    /// [`SCRIPT`] to be done.
    pub fn script<T>(&mut self, run: impl FnOnce(&mut Self) -> Outcome<T>) -> Outcome<T> {
        while self.arrived().is_some() {}
        (self.end, self.calls) = (self.now + SCRIPT, 0);
        let done = run(self);
        self.end = Duration::MAX;
        done
    }

    /// Each call of a script comes through here.
    fn call(&mut self) -> Outcome<()> {
        self.calls += 1;
        assert!(self.calls < MOST_CALLS, "a script that does not end");
        if let Some(left) = &mut self.cancel_after {
            if *left == 0 {
                return Err(Trouble::Cancelled);
            }
            *left -= 1;
        }
        if self.now >= self.end {
            return Err(Trouble::TimedOut);
        }
        if let Some(left) = &mut self.pull_after {
            self.unplugged |= *left == 0;
            *left = left.saturating_sub(1);
        }
        if self.unplugged {
            return Err(Trouble::Gone);
        }
        Ok(())
    }

    fn wait(&mut self, time: Duration) -> Outcome<()> {
        if time >= self.end.saturating_sub(self.now) {
            self.now = self.end;
            return Err(Trouble::TimedOut);
        }
        self.now += time;
        Ok(())
    }

    fn is_mute(&self) -> bool {
        self.dead || self.now < self.mute_until
    }

    /// Runs a lane for `time`. `picture` is asked every 8 ms, as the app would deliver.
    pub fn stream<D: Driver>(
        &mut self,
        lane: &mut Lane<D>,
        time: Duration,
        mut picture: impl FnMut(Duration) -> Option<Vec<[f32; 3]>>,
    ) -> Vec<News> {
        let end = self.now + time;
        let mut news = vec![];
        self.wake = None;
        lane.held(&self.held);
        let mut due = self.now;
        while self.now < end {
            if self.now >= due {
                due = self.now + ms(8);
                if let Some(picture) = picture(self.now) {
                    lane.post(&Picture::drawn(&picture), self.now);
                    self.wake = None;
                }
            }
            news.extend(self.tick(lane));
        }
        news
    }

    /// Several lights of one cable at once, each with its own picture. What the device says is not heard.
    pub fn stream_all<D: Driver, const N: usize>(
        &mut self,
        mut lights: [&mut Opened<D>; N],
        time: Duration,
        mut picture: impl FnMut(usize, Duration) -> Vec<[f32; 3]>,
    ) {
        let end = self.now + time;
        let mut wakes = [None; N];
        let mut due = self.now;
        for light in &mut lights {
            light.lane.held(&self.held);
        }
        while self.now < end {
            let is_due = self.now >= due;
            due = if is_due { self.now + ms(8) } else { due };
            for (at, light) in lights.iter_mut().enumerate() {
                if is_due {
                    light
                        .lane
                        .post(&Picture::drawn(&picture(at, self.now)), self.now);
                    wakes[at] = None;
                }
                self.wake = wakes[at];
                self.turn(&mut light.lane);
                wakes[at] = self.wake;
            }
            self.now += TICK;
        }
    }

    fn tick<D: Driver>(&mut self, lane: &mut Lane<D>) -> Vec<News> {
        let news = self.turn(lane);
        self.now += TICK;
        news
    }

    fn turn<D: Driver>(&mut self, lane: &mut Lane<D>) -> Vec<News> {
        let mut news = vec![];
        while let Some(bytes) = self.arrived() {
            news.push(lane.heard(&Heard::Message(&bytes), self.now));
            self.wake = None;
        }
        if self.reply.as_ref().is_some_and(|(at, _)| *at <= self.now) {
            if let Some((_, Some((status, mut body)))) = self.reply.take() {
                if self.garble {
                    self.bend_json(&mut body);
                }
                news.push(lane.heard(&Heard::Reply(status, &body), self.now));
                self.wake = None;
            }
        }
        if self.wake.is_none_or(|wake| self.now >= wake) {
            let (out, wake) = lane.step(self.now);
            self.wake = wake.or(Some(Duration::MAX));
            let at = self.now;
            for packet in out.packets() {
                self.put(at, packet);
            }
            for request in out.requests() {
                // One question at a time.
                if self.reply.is_some() {
                    continue;
                }
                let hangs = self.is_mute();
                let answer = (!self.dead).then(|| self.fake.request(self.now, request));
                let takes = if hangs { REPLY } else { self.reply_time };
                self.reply = Some((self.now + takes, answer.filter(|_| !hangs)));
            }
            if !out.packets().is_empty() {
                self.now += self.write_time;
                self.free_at = self.free_at.max(self.now + out.rests());
                lane.wrote(self.now);
                let fault = self.unplugged.then_some(Trouble::Gone);
                news.extend(fault.or(self.fake.fault()).map(News::Trouble));
            }
        }
        news
    }

    /// The app holds this part from now on.
    fn hold(&mut self, part: u16, before: Option<&Before>) {
        self.let_go(part);
        let before = before.cloned();
        self.held.push(Held {
            part,
            lit: true,
            before,
        });
    }

    fn darken(&mut self, part: u16) {
        for held in self.held.iter_mut().filter(|held| held.part == part) {
            held.lit = false;
        }
    }

    fn let_go(&mut self, part: u16) {
        self.held.retain(|held| held.part != part);
    }

    /// `at`: when the frame it belongs to left.
    fn put(&mut self, at: Duration, bytes: &[u8]) {
        self.now = self.now.max(self.free_at);
        self.free_at = self.now + self.apart;
        self.sent.push((at, bytes.len()));
        if self.dead || self.unplugged || self.luck(100) < self.loss {
            return;
        }
        for mut answer in self.fake.hear(self.now, bytes) {
            if self.is_mute() || self.luck(100) < self.loss {
                continue;
            }
            if self.garble {
                self.bend(&mut answer);
            }
            let at = self.now + self.delay;
            if self.double {
                self.inbox.push_back((at + ms(40), answer.clone()));
            }
            self.inbox.push_back((at, answer));
            self.inbox.make_contiguous().sort_by_key(|(at, _)| *at);
        }
    }

    /// The light says something nobody asked for.
    pub fn arrives(&mut self, bytes: Vec<u8>) {
        self.inbox.push_front((self.now, bytes));
    }

    fn arrived(&mut self) -> Option<Vec<u8>> {
        let (at, _) = self.inbox.front()?;
        if *at > self.now {
            return None;
        }
        self.inbox.pop_front().map(|(_, bytes)| bytes)
    }

    /// From now on answers arrive bent, each time in another way.
    pub(crate) fn garble_from(&mut self, luck: u32) {
        (self.garble, self.luck) = (true, luck);
    }

    pub(crate) fn bend(&mut self, answer: &mut Vec<u8>) {
        let len = answer.len() as u32;
        let at = self.luck(len) as usize;
        match self.luck(3) {
            0 => answer.truncate(at),
            1 if len > 0 => answer[at] = self.luck(256) as u8,
            _ => {}
        }
    }

    pub(crate) fn bend_json(&mut self, value: &mut Value) {
        let keys = match value {
            Value::Object(fields) => fields.len(),
            Value::Array(items) => items.len(),
            _ => 0,
        };
        let deeper = keys > 0 && self.luck(8) > 0;
        if !deeper {
            let bent = [
                Value::Null,
                Value::from(-1),
                Value::from("?"),
                Value::from(u64::MAX),
            ];
            *value = bent[self.luck(4) as usize].clone();
            return;
        }
        let at = self.luck(keys as u32) as usize;
        match value {
            Value::Object(fields) => {
                if let Some(field) = fields.values_mut().nth(at) {
                    self.bend_json(field);
                }
            }
            Value::Array(items) => self.bend_json(&mut items[at]),
            _ => {}
        }
    }
}

impl<F: Fake> Link for World<F> {
    fn send(&mut self, bytes: &[u8]) -> Outcome<()> {
        self.call()?;
        self.put(self.now, bytes);
        self.fake.fault().map_or(Ok(()), Err)
    }

    fn hear(&mut self, within: Duration) -> Outcome<Vec<u8>> {
        self.call()?;
        let until = (self.now + within).min(self.end);
        loop {
            if let Some(bytes) = self.arrived() {
                return Ok(bytes);
            }
            if self.now >= until {
                return Err(if until == self.end {
                    Trouble::TimedOut
                } else {
                    Trouble::Silent
                });
            }
            self.now += TICK;
        }
    }

    fn request(&mut self, request: Request) -> Outcome<(u16, Value)> {
        self.call()?;
        if self.is_mute() {
            // The connection hangs: nobody is there to refuse it.
            self.wait(REPLY)?;
            return Err(Trouble::Silent);
        }
        self.wait(ms(20))?;
        let (status, mut body) = self.fake.request(self.now, &request);
        if body.to_string().len() > LONGEST_ANSWER {
            return Err(Trouble::Garbled("too long"));
        }
        if self.garble {
            self.bend_json(&mut body);
        }
        Ok((status, body))
    }

    fn seek(&mut self) -> Outcome<Vec<u8>> {
        self.call()?;
        for reach in SEEKS {
            let mut answer = self.fake.sight();
            if answer.is_empty() {
                return Err(Trouble::Unsupported);
            }
            self.asked_everybody += u32::from(reach == Reach::Everybody);
            let is_deaf = self.hears_groups_only && reach == Reach::Alone;
            if is_deaf || self.is_mute() || self.luck(100) < self.loss {
                self.wait(SIGHT)?;
                continue;
            }
            self.wait(self.delay)?;
            if self.garble {
                self.bend(&mut answer);
            }
            return Ok(answer);
        }
        Err(Trouble::Silent)
    }

    fn pause(&mut self, time: Duration) -> Outcome<()> {
        self.call()?;
        self.wait(time)
    }

    fn fresh(&mut self) -> u8 {
        self.number = self.number.wrapping_add(1);
        self.number
    }

    fn feature(&mut self, id: u8, len: usize) -> Outcome<Vec<u8>> {
        self.pause(TICK)?;
        if self.is_mute() {
            return Err(Trouble::Silent);
        }
        let mut report = self
            .fake
            .feature(self.now, id, len)
            .ok_or(Trouble::Silent)?;
        if self.garble {
            self.bend(&mut report);
        }
        Ok(report)
    }

    fn descriptor(&mut self) -> Outcome<Vec<u8>> {
        self.call()?;
        let mut descriptor = self.fake.descriptor();
        if self.garble {
            self.bend(&mut descriptor);
        }
        Ok(descriptor)
    }

    fn held(&mut self) -> Vec<Held> {
        self.held.clone()
    }
}

/// A light that has been opened.
pub struct Opened<D: Driver> {
    pub part: u16,
    pub lane: Lane<D>,
    pub before: Option<Before>,
    pub shape: Shape,
    pub count_from: CountFrom,
    pub pace: Pace,
}

/// Reads the light, then enters with what was just read.
pub fn open<D: Driver, F: Fake>(world: &mut World<F>, setup: &Setup) -> Outcome<Opened<D>> {
    open_at_pace(world, setup, |_| {})
}

pub(crate) fn open_at_pace<D: Driver, F: Fake>(
    world: &mut World<F>,
    setup: &Setup,
    change: impl FnOnce(&mut Pace),
) -> Outcome<Opened<D>> {
    world.apart = D::CARD.apart;
    let mut look = world.script(|link| D::look(link, setup)?.checked())?;
    world.hold(setup.part, look.before.as_ref());
    world.script(|link| D::enter(link, look.before.as_ref(), &mut look.session))?;
    change(&mut look.pace);
    Ok(Opened {
        part: setup.part,
        before: look.before.clone(),
        shape: look.shape.clone(),
        count_from: look.count_from,
        pace: look.pace,
        lane: Lane::new(look, 0, world.now),
    })
}

/// Leaves it: black first for [`End::Dark`], then the script, again until it got through.
pub fn close<D: Driver, F: Fake>(world: &mut World<F>, light: Opened<D>, end: End) -> Outcome<()> {
    let (mut lane, before) = (light.lane, light.before.as_ref());
    if end == End::Dark {
        black_out(world, &mut lane);
    }
    let (mut session, _) = lane.end();
    let mut last = Ok(());
    for _ in 0..6 {
        last = world.script(|link| D::leave(link, before, Some(&mut session), end));
        if last.is_ok() {
            match end {
                End::PutBack => world.let_go(light.part),
                End::Dark => world.darken(light.part),
            }
            break;
        }
    }
    last
}

fn black_out<D: Driver, F: Fake>(world: &mut World<F>, lane: &mut Lane<D>) {
    lane.dark(world.now);
    let limit = world.now + secs(2);
    while !lane.is_done() && world.now < limit {
        world.stream(lane, ms(8), |_| None);
    }
}

/// What the first frame after `look` sends for these colours, to compare with bytes from outside.
pub fn first_frame<D: Driver, F: Fake>(
    fake: F,
    setup: &Setup,
    colours: &[[u8; 3]],
    level: f32,
) -> Vec<Vec<u8>> {
    let look = D::look(&mut World::new(fake), setup).expect("look");
    let light: Vec<[f32; 3]> = colours
        .iter()
        .map(|rgb| rgb.map(|v| f32::from(v) / 255.0))
        .collect();
    let mut lane = Lane::<D>::new(look, 0, Duration::ZERO);
    lane.post(
        &Picture {
            level,
            ..Picture::drawn(&light)
        },
        Duration::ZERO,
    );
    lane.step(Duration::ZERO).0.packets().to_vec()
}

/// The app around one light, in virtual time: [`Life`] says what to do, and it is done.
pub struct Host<D: Driver, F> {
    pub world: World<F>,
    pub life: Life,
    /// What the light was before us, as it would be read from disk.
    pub journal: Option<Before>,
    pub entered: u32,
    /// The next `enter` is stopped after this many calls, because this is wanted by then.
    pub interrupt: Option<(u32, Want)>,
    /// It really was stopped, and had not ended by then.
    pub interrupted: bool,
    /// A film runs in place of the still picture given to [`Host::run`].
    pub film: bool,
    setup: Setup,
    post_at: Duration,
    looked: Option<Look<D::Session>>,
    lane: Option<Lane<D>>,
    session: Option<D::Session>,
}

impl<D: Driver, F: Fake> Host<D, F> {
    pub fn new(fake: F, setup: &Setup) -> Self {
        let mut world = World::new(fake);
        world.apart = D::CARD.apart;
        Self {
            world,
            life: Self::life(),
            journal: None,
            entered: 0,
            interrupt: None,
            interrupted: false,
            film: false,
            setup: setup.clone(),
            post_at: Duration::ZERO,
            looked: None,
            lane: None,
            session: None,
        }
    }

    fn life() -> Life {
        let wire = D::CARD.wire;
        Life::new(wire.is_cable(), matches!(wire, Wire::Serial { .. }))
    }

    /// The app is gone without a word and starts again after `away`. Only what was on disk is left, and
    /// it is owed first of all.
    pub fn crash(&mut self, away: Duration) {
        (self.looked, self.lane, self.session) = (None, None, None);
        self.world.darken(self.setup.part);
        (self.world.reply, self.world.now) = (None, self.world.now + away);
        self.world.inbox.clear();
        let text = self.journal.take().map(|before| before.0.to_string());
        self.journal = text.map(|text| Before(serde_json::from_str(&text).expect("it is JSON")));
        let was = std::mem::replace(&mut self.life, Self::life());
        if was.owes() {
            let has_state = self.journal.is_some();
            let end = if was.ends_dark() {
                End::Dark
            } else {
                End::PutBack
            };
            let life = Self::life().owing(end, has_state, away, self.world.now);
            self.life = if was.is_darkened() {
                life.darkened()
            } else {
                life
            };
        }
    }

    pub fn wants(&mut self, want: Want) {
        self.life.wants(want, true, self.world.now);
        self.forget();
    }

    /// What was saved is thrown away once nothing is owed.
    fn forget(&mut self) {
        if !self.life.owes() {
            self.journal = None;
        }
    }

    /// Lives for `time` with one still picture, or none.
    pub fn run(&mut self, time: Duration, picture: Option<&[[f32; 3]]>) {
        let end = self.world.now + time;
        while self.world.now < end {
            let step = self.life.next(self.world.now, picture.is_some());
            let done = match step {
                Step::Open => self.look(),
                Step::Enter => self.enter(),
                Step::Stream => {
                    self.stream(picture);
                    Ok(())
                }
                Step::Leave(end) => self.leave(end),
                Step::LastWord => self.last_word(),
                Step::Close => {
                    self.life.closed();
                    Ok(())
                }
                Step::Wait(_) => {
                    self.world.now += TICK;
                    Ok(())
                }
            };
            if let Err(trouble) = done {
                self.life.failed(trouble, self.world.now);
            }
        }
    }

    fn look(&mut self) -> Outcome<()> {
        (self.lane, self.session) = (None, None);
        self.setup.before = self.journal.clone();
        let look = self
            .world
            .script(|link| D::look(link, &self.setup)?.checked())?;
        if !self.life.looked(look.streaming, look.dark) && self.journal.take().is_some() {
            self.world.let_go(self.setup.part);
        }
        self.looked = Some(look);
        Ok(())
    }

    fn enter(&mut self) -> Outcome<()> {
        let mut look = self.looked.take().expect("a look comes first");
        if self.journal.is_none() {
            self.journal = look.before.clone();
        }
        self.life.entering(self.journal.is_some() || D::KEEPS_OURS);
        self.world.hold(self.setup.part, self.journal.as_ref());
        self.entered += 1;
        let interrupt = self.interrupt.take();
        self.world.cancel_after = interrupt.map(|(calls, _)| calls);
        let entered = self
            .world
            .script(|link| D::enter(link, look.before.as_ref(), &mut look.session));
        self.world.cancel_after = None;
        self.interrupted = matches!(entered, Err(Trouble::Cancelled));
        if let Some((_, want)) = interrupt {
            self.life.wants(want, true, self.world.now);
        }
        entered?;
        let mut lane = Lane::new(look, 0, self.world.now);
        lane.held(&self.world.held);
        self.lane = Some(lane);
        self.post_at = self.world.now;
        self.life.entered(self.world.now);
        Ok(())
    }

    fn stream(&mut self, picture: Option<&[[f32; 3]]>) {
        let lane = self.lane.as_mut().expect("entered");
        if let Some(picture) = picture.filter(|_| self.world.now >= self.post_at) {
            if self.film {
                let picture = film(picture.len(), self.world.now);
                lane.post(&Picture::drawn(&picture), self.world.now);
            } else {
                lane.post(&Picture::drawn(picture), self.world.now);
            }
            self.post_at = self.world.now + ms(8);
        }
        let news = self.world.tick(lane);
        for news in news {
            self.life.heard(news, self.world.now);
        }
        if lane.is_silent() {
            self.life.silent();
        }
    }

    fn last_word(&mut self) -> Outcome<()> {
        if let Some(lane) = self.lane.take() {
            self.session = Some(lane.end().0);
        }
        let session = self.session.as_mut().expect("it was lit");
        let before = self.journal.as_ref();
        self.world
            .script(|link| D::last_word(link, before, session))?;
        self.life.said(self.world.now);
        self.world.let_go(self.setup.part);
        self.journal = None;
        Ok(())
    }

    fn leave(&mut self, end: End) -> Outcome<()> {
        let looked = self.looked.take();
        let lane = self
            .lane
            .take()
            .or_else(|| looked.map(|look| Lane::new(look, 0, self.world.now)));
        if let Some(mut lane) = lane {
            if end == End::Dark {
                black_out(&mut self.world, &mut lane);
            }
            self.session = Some(lane.end().0);
        }
        let (before, session) = (self.journal.as_ref(), self.session.as_mut());
        self.world
            .script(|link| D::leave(link, before, session, end))?;
        self.life.left(end);
        match end {
            End::PutBack => self.world.let_go(self.setup.part),
            End::Dark => self.world.darken(self.setup.part),
        }
        self.forget();
        Ok(())
    }
}

/// A picture that changes every 160 ms.
pub fn film(zones: usize, now: Duration) -> Vec<[f32; 3]> {
    picture(zones, (now.as_millis() / 160) as usize).0
}

/// Neighbours that differ, at full level so that no curve matters: the light, and its bytes.
pub fn picture(zones: usize, shift: usize) -> (Vec<[f32; 3]>, Vec<[u8; 3]>) {
    let bytes = (0..zones).map(|zone| match (zone + shift) % 3 {
        0 => [255, 0, 0],
        1 => [0, 255, 0],
        _ => [0, 0, 255],
    });
    let bytes: Vec<[u8; 3]> = bytes.collect();
    let light = bytes.iter().map(|rgb| rgb.map(|v| f32::from(v) / 255.0));
    (light.collect(), bytes)
}
