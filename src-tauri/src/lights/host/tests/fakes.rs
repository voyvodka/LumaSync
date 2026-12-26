//! A network of made-up lights in virtual time, and the driver for one kind of them.

use std::collections::BTreeMap;
use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use lights::driver::{
    ask, ms, secs, txt, Before, Card, Driver, Duration, End, Frame, Heard, Link, Look, Met, News,
    Out, Outcome, Pace, Request, Seek, Setup, To, Trouble, UserStep, Wire,
};
use lights::life::Want;
use lights::light::{Profile, Rgb8};
use lights::shape::{CountFrom, Shape};
use serde_json::{json, Value};

use super::super::journal::Journal;
use super::super::slot::{Drawn, Slot, Wish};
use super::super::sockets::Sockets;
use super::super::time::HostTime;
use super::super::way::{Asked, Key, Parts, Place, Plug, Secret, Seeks, Turns, Way, Ways};
use super::super::{Changed, Host, Hosted, LightSpec, TAKEN};
use super::clock::Clock;

/// A lamp, of two zones where nothing else is said. `?` asks who it is and what it shows, `E` starts a stream, `F` is a frame, `C`
/// asks whether it still streams, `L` ends the stream on a colour.
pub(super) struct Lamp {
    pub(super) name: &'static str,
    pub(super) zones: u8,
    /// It answers a search only where everybody was asked.
    pub(super) hears_groups_only: bool,
    /// Its mDNS record still names this address too.
    pub(super) was_at: Option<Place>,
    /// It says no name over mDNS.
    pub(super) is_nameless: bool,
    /// It has no button, and only its record says so.
    pub(super) has_no_button: bool,
    pub(super) colour: u8,
    pub(super) streams: bool,
    /// Bytes of the picture it shows.
    pub(super) shows: Vec<u8>,
    pub(super) has_power: bool,
    pub(super) delay: Duration,
    /// Each write to it takes this long.
    pub(super) hangs: Duration,
    pub(super) got: Vec<(Duration, Vec<u8>)>,
    /// How often its plug was pulled. A way from before that leads nowhere.
    pub(super) pulled: u32,
    pub(super) is_out: bool,
    /// Somebody listens to its cable.
    pub(super) is_heard: bool,
    /// The login it gives while its button is pressed, and wants to see.
    pub(super) login: &'static str,
    pub(super) is_pressed: bool,
    /// When it was asked for a login.
    pub(super) pairs: Vec<Duration>,
}

impl Lamp {
    pub(super) fn new(name: &'static str, colour: u8) -> Self {
        Self {
            name,
            zones: 2,
            hears_groups_only: false,
            was_at: None,
            is_nameless: false,
            has_no_button: false,
            colour,
            streams: false,
            shows: vec![colour; 6],
            has_power: true,
            delay: ms(5),
            hangs: Duration::ZERO,
            got: vec![],
            pulled: 0,
            is_out: false,
            is_heard: false,
            login: "t0k3n",
            is_pressed: false,
            pairs: vec![],
        }
    }

    pub(super) fn hear(&mut self, now: Duration, bytes: &[u8]) -> Option<Vec<u8>> {
        self.got.push((now, bytes.to_vec()));
        if !self.has_power {
            return None;
        }
        match bytes.first()? {
            b'?' => {
                let state = [b'I', self.colour, 2 * self.zones + u8::from(self.streams)];
                Some([&state, self.name.as_bytes()].concat())
            }
            b'E' => {
                self.streams = true;
                Some(b"e".to_vec())
            }
            b'F' => {
                if self.streams {
                    self.shows = bytes[1..].to_vec();
                }
                None
            }
            b'C' => Some(vec![b'c', u8::from(self.streams)]),
            b'L' => {
                (self.streams, self.colour) = (false, bytes[1]);
                self.shows = vec![self.colour; 6];
                Some(b"l".to_vec())
            }
            _ => None,
        }
    }

    fn asked(&mut self, now: Duration, request: &Request, secret: Option<&Secret>) -> (u16, Value) {
        if request.path == NEW {
            self.pairs.push(now);
            if self.is_pressed {
                (200, json!(self.login))
            } else {
                (403, Value::Null)
            }
        } else if secret.is_some_and(|secret| secret.0 == self.login) {
            (200, Value::Null)
        } else {
            (401, Value::Null)
        }
    }

    /// When each picture came, and its first byte.
    pub(super) fn frames(&self) -> Vec<(Duration, u8)> {
        let frames = self.got.iter().filter(|(_, bytes)| bytes[0] == b'F');
        frames.map(|(at, bytes)| (*at, bytes[1])).collect()
    }

    pub(super) fn heard(&self, kind: u8) -> usize {
        let of_kind = |(_, bytes): &&(Duration, Vec<u8>)| bytes[0] == kind;
        self.got.iter().filter(of_kind).count()
    }
}

/// The driver of [`Lamp`].
pub(super) struct Toy;

impl Driver for Toy {
    const CARD: Card = Card {
        brand: "toy",
        seek: Seek::Ask {
            to: &[To::Broadcast],
            port: 9,
            bytes: b"?",
        },
        wire: Wire::udp(9),
        answers: true,
        apart: ms(0),
    };
    type Light = Rgb8;
    type Session = ();

    fn met(answer: &[u8]) -> Option<Met> {
        let name = answer.strip_prefix(b"I")?.get(2..)?;
        Some(Met {
            identity: Some(String::from_utf8(name.to_vec()).ok()?),
            model: None,
            name: Some("n".repeat(64 * 1024)),
        })
    }

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<()>> {
        let answer = ask(link, b"?", |heard| {
            heard.starts_with(b"I").then(|| heard.to_vec())
        })?;
        let (colour, streams, zones) = (answer[1], answer[2] % 2 == 1, u16::from(answer[2] / 2));
        assert!(setup.model.is_none(), "this one breaks its driver");
        Ok(Look {
            met: Self::met(&answer),
            profile: Profile::LINEAR,
            pace: Pace {
                gap: ms(20),
                check: Some(secs(2)),
                ..Pace::CAREFUL
            },
            before: Some(Before(json!(colour))),
            streaming: Some(streams),
            dark: Some(colour == 0),
            counts: (1..=500).collect(),
            ..Look::new(Shape::Chain { zones }, CountFrom::Device, ())
        })
    }

    fn enter(link: &mut dyn Link, _: Option<&Before>, (): &mut ()) -> Outcome<()> {
        ask(link, b"E", |heard| (heard == b"e").then_some(()))
    }

    fn frame((): &mut (), frame: &Frame<Rgb8>, out: &mut Out) {
        let packet = out.packet();
        packet.push(b'F');
        packet.extend(frame.light.iter().flat_map(|light| light.bytes()));
    }

    fn check((): &mut (), out: &mut Out) {
        out.push(b"C");
    }

    fn heard((): &mut (), heard: &Heard) -> News {
        match heard {
            Heard::Message([b'c', 1]) => News::Alive,
            Heard::Message([b'c', _]) => News::SessionLost,
            _ => News::Noise,
        }
    }

    fn leave(
        link: &mut dyn Link,
        before: Option<&Before>,
        _: Option<&mut ()>,
        end: End,
    ) -> Outcome<()> {
        let colour = before.and_then(|before| before.0.as_u64()).unwrap_or(0);
        let colour = if end == End::Dark { 0 } else { colour as u8 };
        ask(link, &[b'L', colour], |heard| (heard == b"l").then_some(()))
    }
}

const NEW: &str = "/new";
const STATE: &str = "/{token}/state";

/// [`Lamp`] that wants a login before it says anything. Its name is in its mDNS record alone.
pub(super) struct Paired;

impl Driver for Paired {
    const CARD: Card = Card {
        brand: "paired",
        seek: Seek::Mdns("_paired._tcp.local."),
        ..Toy::CARD
    };
    type Light = Rgb8;
    type Session = ();

    fn met(answer: &[u8]) -> Option<Met> {
        Some(Met {
            identity: Some(txt(answer, "id")?.to_string()),
            ..Met::default()
        })
    }

    fn check((): &mut (), out: &mut Out) {
        out.ask(Request::get(80, STATE));
    }

    fn heard((): &mut (), heard: &Heard) -> News {
        match heard {
            Heard::Reply(200, _) => News::Alive,
            Heard::Reply(401, _) => News::Trouble(Trouble::NeedsPairing),
            _ => News::Noise,
        }
    }

    fn pair(link: &mut dyn Link) -> Outcome<String> {
        match link.request(Request::get(80, NEW))? {
            (200, login) => Ok(login.as_str().unwrap_or_default().to_string()),
            _ => Err(Trouble::NeedsUser(match link.seek() {
                Ok(sight) if txt(&sight, "button") == Some("no") => UserStep::AllowLocalControl,
                _ => UserStep::PressButton,
            })),
        }
    }

    fn look(link: &mut dyn Link, setup: &Setup) -> Outcome<Look<()>> {
        match link.request(Request::get(80, STATE))? {
            (200, _) => {
                let mut look = Toy::look(link, setup)?;
                look.met = look.met.map(|met| Met {
                    identity: None,
                    ..met
                });
                Ok(look)
            }
            _ => Err(Trouble::NeedsPairing),
        }
    }

    fn enter(link: &mut dyn Link, now: Option<&Before>, session: &mut ()) -> Outcome<()> {
        Toy::enter(link, now, session)
    }

    fn frame(session: &mut (), frame: &Frame<Rgb8>, out: &mut Out) {
        Toy::frame(session, frame, out);
    }

    fn leave(
        link: &mut dyn Link,
        before: Option<&Before>,
        session: Option<&mut ()>,
        end: End,
    ) -> Outcome<()> {
        // As a real one: it is not put back without its login.
        match link.request(Request::get(80, STATE))? {
            (200, _) => Toy::leave(link, before, session, end),
            _ => Err(Trouble::NeedsPairing),
        }
    }
}

type Shared<T> = Arc<Mutex<T>>;

#[derive(Default)]
struct Heads {
    devices: Vec<(Place, Shared<Lamp>)>,
    ears: BTreeMap<u64, (Option<Place>, Arc<Slot>)>,
    number: u64,
    /// Ports that somebody has open.
    ports: Vec<Place>,
}

#[derive(Clone)]
pub(super) struct FakeNet {
    clock: Arc<Clock>,
    heads: Shared<Heads>,
    /// Every question of a search.
    pub(super) asked: Shared<Vec<Asked>>,
    /// Every way that was opened.
    pub(super) opened: Shared<Vec<Place>>,
    /// Nothing but the answers to a search arrives. `true`: the firewall is known to keep the rest.
    pub(super) kept: Shared<Option<bool>>,
}

pub(super) fn at(last: u8) -> Place {
    Place::Net(Ipv4Addr::new(192, 168, 1, last))
}

struct FakeEar(Shared<Heads>, u64);

impl Drop for FakeEar {
    fn drop(&mut self) {
        self.0.lock().unwrap().ears.remove(&self.1);
    }
}

impl FakeNet {
    pub(super) fn new(clock: &Arc<Clock>) -> Self {
        Self {
            clock: Arc::clone(clock),
            heads: Shared::default(),
            asked: Shared::default(),
            opened: Shared::default(),
            kept: Shared::default(),
        }
    }

    pub(super) fn lamp(&self, place: Place, lamp: Lamp) -> Shared<Lamp> {
        let lamp = Arc::new(Mutex::new(lamp));
        let devices = &mut self.heads.lock().unwrap().devices;
        devices.push((place, Arc::clone(&lamp)));
        lamp
    }

    /// The first device has another address now.
    pub(super) fn moves(&self, to: Place) {
        self.heads.lock().unwrap().devices[0].0 = to;
    }

    /// Every lamp says its name over mDNS a moment later.
    fn names(&self, slot: &Arc<Slot>) -> Box<dyn Send> {
        self.asked.lock().unwrap().push(Asked::Everybody);
        let at = self.clock.now() + ms(50);
        for (place, lamp) in &self.heads.lock().unwrap().devices {
            let lamp = lamp.lock().unwrap();
            if !lamp.has_power || lamp.is_nameless {
                continue;
            }
            let button = if lamp.has_no_button { "no" } else { "yes" };
            let record = format!("name=Lamp\nid={}\nbutton={button}\n", lamp.name);
            let record = record.into_bytes();
            for place in lamp.was_at.iter().chain([place]) {
                let (slot, record, from) = (Arc::clone(slot), record.clone(), place.ip());
                self.clock.at(at, move || slot.see((from, record)));
            }
        }
        Box::new(())
    }

    fn pulled(&self, place: &Place) -> Option<u32> {
        match self.device(place) {
            Some(lamp) => {
                let lamp = lamp.lock().unwrap();
                (!lamp.is_out).then_some(lamp.pulled)
            }
            _ => Some(0),
        }
    }

    fn device(&self, place: &Place) -> Option<Shared<Lamp>> {
        let heads = self.heads.lock().unwrap();
        let found = heads.devices.iter().find(|(at, _)| at == place);
        found.map(|(_, device)| device.clone())
    }

    fn ear(&self, place: Option<Place>, slot: &Arc<Slot>) -> FakeEar {
        let mut heads = self.heads.lock().unwrap();
        heads.number += 1;
        let number = heads.number;
        heads.ears.insert(number, (place, Arc::clone(slot)));
        FakeEar(Arc::clone(&self.heads), number)
    }

    fn sends(&self, to: &Place, bytes: &[u8]) {
        let now = self.clock.now();
        let (answer, delay) = match self.device(to) {
            Some(lamp) => {
                let (hangs, delay) = {
                    let lamp = lamp.lock().unwrap();
                    (lamp.hangs, lamp.delay)
                };
                if !hangs.is_zero() {
                    self.clock.sleep(hangs);
                }
                (lamp.lock().unwrap().hear(now, bytes), delay)
            }
            None => (None, ms(0)),
        };
        let Some(answer) = answer else {
            return;
        };
        let (heads, from) = (Arc::clone(&self.heads), to.clone());
        let is_kept = self.kept.lock().unwrap().is_some();
        self.clock.at(now + delay, move || {
            let ears: Vec<_> = heads.lock().unwrap().ears.values().cloned().collect();
            for (place, slot) in ears {
                match place {
                    None => slot.see((from.ip(), answer.clone())),
                    Some(place) if place == from && !is_kept => slot.hear(answer.clone()),
                    Some(_) => {}
                }
            }
        });
    }
}

struct FakeWay {
    net: FakeNet,
    place: Place,
    turns: Arc<Turns>,
    parts: Arc<Parts>,
    slot: Arc<Slot>,
    pulled: u32,
    _ear: FakeEar,
}

impl Drop for FakeWay {
    fn drop(&mut self) {
        let ports = &mut self.net.heads.lock().unwrap().ports;
        ports.retain(|port| *port != self.place);
    }
}

impl Way for FakeWay {
    fn turns(&self) -> &Arc<Turns> {
        &self.turns
    }

    fn parts(&self) -> &Arc<Parts> {
        &self.parts
    }

    fn listens(&mut self, on: bool) {
        if let Some(lamp) = self.net.device(&self.place) {
            lamp.lock().unwrap().is_heard = on;
        }
    }

    fn send(&mut self, bytes: &[u8], _: Option<u16>) -> Outcome<()> {
        if self.net.pulled(&self.place) != Some(self.pulled) {
            return Err(Trouble::Gone);
        }
        self.net.sends(&self.place, bytes);
        Ok(())
    }

    fn ask(&mut self, request: &Request, secret: Option<&Secret>, question: u64) {
        if let Some(lamp) = self.net.device(&self.place) {
            let (slot, now) = (Arc::clone(&self.slot), self.net.clock.now());
            let mut lamp = lamp.lock().unwrap();
            // One without power lets the question hang.
            if lamp.has_power {
                let (status, body) = lamp.asked(now, request, secret);
                self.net.clock.at(now + ms(5), move || {
                    slot.answers(question, Ok((status, Some(body))));
                });
            }
        }
    }
}

impl Ways for FakeNet {
    fn open(
        &self,
        card: &'static Card,
        place: &Place,
        _: Option<&Plug>,
        _: &Setup,
        slot: &Arc<Slot>,
    ) -> Outcome<Box<dyn Way>> {
        self.opened.lock().unwrap().push(place.clone());
        if matches!((card.wire, place), (Wire::Serial { .. }, Place::Port(_))) {
            let ports = &mut self.heads.lock().unwrap().ports;
            if ports.contains(place) {
                return Err(Trouble::Refused(TAKEN));
            }
        }
        let (turns, parts) = (Turns::new(card.apart, false), Parts::of(None, vec![]));
        let pulled = self.pulled(place).ok_or(Trouble::Gone)?;
        parts.joins(slot);
        if matches!(place, Place::Port(_)) {
            self.heads.lock().unwrap().ports.push(place.clone());
        }
        Ok(Box::new(FakeWay {
            net: self.clone(),
            place: place.clone(),
            turns,
            parts,
            slot: Arc::clone(slot),
            pulled,
            _ear: self.ear(Some(place.clone()), slot),
        }))
    }

    fn shuts_out(&self, port: u16) -> bool {
        port == 4002 && *self.kept.lock().unwrap() == Some(true)
    }
}

impl Seeks for FakeNet {
    fn search(&self, card: &'static Card, to: &Asked, slot: &Arc<Slot>) -> Outcome<Box<dyn Send>> {
        let bytes = match card.seek {
            Seek::Ask { bytes, .. } => bytes,
            Seek::Mdns(_) if *to == Asked::Everybody => return Ok(self.names(slot)),
            _ => return Err(Trouble::Unsupported),
        };
        self.asked.lock().unwrap().push(to.clone());
        let ear = self.ear(None, slot);
        let hears = |lamp: &Shared<Lamp>| {
            !matches!(to, Asked::Only(_)) || !lamp.lock().unwrap().hears_groups_only
        };
        let places: Vec<Place> = {
            let heads = self.heads.lock().unwrap();
            let devices = heads.devices.iter();
            let asked = devices.filter(|(at, device)| {
                hears(device) && !matches!(to, Asked::Only(place) if place != at)
            });
            asked.map(|(at, _)| at.clone()).collect()
        };
        for place in &places {
            self.sends(place, bytes);
        }
        Ok(Box::new(ear))
    }

    fn reaches(&self, place: &Place) -> bool {
        Sockets::default().reaches(place)
    }
}

/// A host over the made-up network, with time of its own.
pub(super) struct Home {
    pub(super) clock: Arc<Clock>,
    pub(super) net: FakeNet,
    pub(super) journal: Arc<Journal>,
    pub(super) host: Host,
    /// How often a report became another one.
    pub(super) told: Arc<AtomicUsize>,
}

impl Home {
    pub(super) fn new() -> Self {
        Self::with(Arc::new(Journal::in_memory()))
    }

    pub(super) fn with(journal: Arc<Journal>) -> Self {
        let clock = Clock::new();
        let net = FakeNet::new(&clock);
        let told = Arc::<AtomicUsize>::default();
        Self {
            host: Host::over(
                Arc::clone(&clock) as Arc<dyn HostTime>,
                Arc::new(net.clone()),
                Arc::clone(&journal),
                Self::counts(&told),
            ),
            told,
            clock,
            net,
            journal,
        }
    }

    fn counts(told: &Arc<AtomicUsize>) -> Changed {
        let told = Arc::clone(told);
        Arc::new(move || {
            told.fetch_add(1, Ordering::SeqCst);
        })
    }

    /// The app ends, as `Host::quit` ends it, and starts again over the same lights and the same disk.
    pub(super) fn ends(&mut self, lights: &[&Arc<Hosted>]) {
        let until = self.clock.now() + secs(3);
        for light in lights {
            light.slot.close(until, false);
        }
        self.clock.run_until(until + ms(1));
        self.host = Host::over(
            Arc::clone(&self.clock) as Arc<dyn HostTime>,
            Arc::new(self.net.clone()),
            Arc::clone(&self.journal),
            Self::counts(&self.told),
        );
    }

    pub(super) fn add<D: Driver>(&self, id: &str, place: Place, setup: Setup) -> Arc<Hosted> {
        let spec = LightSpec {
            id: id.to_string(),
            brand: D::CARD.brand.to_string(),
            place,
            identity: None,
            plug: None,
            key: Key::none(),
            setup,
        };
        self.host.start::<D>(spec).expect("a thread")
    }

    /// A light in no list.
    pub(super) fn spec<D: Driver>(&self, place: Place) -> LightSpec {
        LightSpec {
            id: "not one yet".to_string(),
            brand: D::CARD.brand.to_string(),
            place,
            identity: None,
            plug: None,
            key: Key::none(),
            setup: Setup::default(),
        }
    }

    pub(super) fn wishes(&self, ids: &[&str], want: Want) {
        let wish = Wish {
            want,
            turn: 1,
            source: 1,
            pressed: false,
        };
        let wishes: Vec<_> = ids.iter().map(|id| (*id, wish)).collect();
        self.host.wish(&wishes);
    }
}

/// `zones` alike, as the byte they become.
pub(super) fn picture(byte: u8, zones: usize) -> Drawn {
    Drawn {
        light: vec![[f32::from(byte) / 255.0; 3]; zones],
        ..Drawn::default()
    }
}
