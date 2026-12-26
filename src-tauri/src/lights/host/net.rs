//! The network: the UDP sockets (`sockets.rs`), a TCP connection for each program or device that several
//! lights share, and the questions beside them. Only addresses in the local network are ever written to.
//! docs/architecture/light-host.md, "The network".

use std::collections::HashMap;
use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, Shutdown, SocketAddrV4, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError, Weak};
use std::time::Duration;

use lights::driver::{
    Card, Framing, Method, Outcome, Request, Setup, Trouble, Wire, LONGEST_ANSWER, REPLY,
};
use lights::framing::Messages;
use serde_json::Value;

use super::cable::Cables;
use super::journal::Journal;
use super::slot::{Answer, Slot};
use super::sockets::{Ear, Ears, Sockets, Udp};
use super::way::{Asked, Parts, Place, Plug, Secret, Seeks, Turns, Way, Ways};
use crate::commands::wled_discovery::wled_http_client;

const CONNECT: Duration = Duration::from_secs(2);
/// One write to a TCP connection. A program that hangs may hold its own lights this long, and nobody
/// else.
const WRITE: Duration = Duration::from_millis(500);

fn lock<T>(shared: &Mutex<T>) -> MutexGuard<'_, T> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(super) struct Net {
    sockets: Sockets,
    lines: Mutex<HashMap<SocketAddrV4, Arc<Mutex<LineAt>>>>,
    /// By brand, which is what a UDP protocol's limit counts for.
    turns: Mutex<HashMap<&'static str, Arc<Turns>>>,
    client: Arc<OnceLock<Option<reqwest::blocking::Client>>>,
    cables: Cables,
    journal: Arc<Journal>,
    /// Each new connection is held up here.
    #[cfg(test)]
    connects: crate::test_wait::Gate,
}

/// The connection to one address, or the one being made.
#[derive(Default)]
struct LineAt {
    line: Weak<TcpLine>,
    making: Option<Arc<Making>>,
}

/// A connection being made on a thread of its own, for every light that wants one meanwhile.
#[derive(Default)]
struct Making(Mutex<Made>);

#[derive(Default)]
struct Made {
    line: Option<Outcome<Arc<TcpLine>>>,
    /// Rung when it is there, or failed.
    waiting: Vec<Arc<Slot>>,
}

impl Making {
    fn is_over(&self, line: Outcome<Arc<TcpLine>>) {
        let mut made = lock(&self.0);
        made.line = Some(line);
        let waiting = std::mem::take(&mut made.waiting);
        drop(made);
        waiting.iter().for_each(|slot| slot.ring());
    }

    /// `Cancelled` when the light is wanted differently before that.
    fn waits(&self, slot: &Arc<Slot>) -> Outcome<Arc<TcpLine>> {
        let told = || (slot.wants(), slot.closing());
        let was = told();
        lock(&self.0).waiting.push(Arc::clone(slot));
        loop {
            let rings = slot.rings();
            if let Some(line) = &lock(&self.0).line {
                return line.clone();
            }
            if told() != was {
                return Err(Trouble::Cancelled);
            }
            slot.wait(rings, None);
        }
    }
}

impl Net {
    pub(super) fn new(cables: Cables, journal: Arc<Journal>, sockets: Sockets) -> Self {
        Self {
            sockets,
            lines: Mutex::default(),
            turns: Mutex::default(),
            client: Arc::default(),
            cables,
            journal,
            #[cfg(test)]
            connects: {
                let gate = crate::test_wait::Gate::default();
                gate.open();
                gate
            },
        }
    }

    fn turns(&self, card: &Card) -> Arc<Turns> {
        let mut turns = lock(&self.turns);
        let brand = turns.entry(card.brand);
        Arc::clone(brand.or_insert_with(|| Turns::new(card.apart, false)))
    }

    fn asker(&self, ip: Ipv4Addr) -> Asker {
        Asker {
            ip,
            client: Arc::clone(&self.client),
        }
    }

    /// Two lights of one program that open at the same moment get one connection, or the one failure.
    fn line(
        &self,
        at: SocketAddrV4,
        card: &Card,
        framing: Framing,
        slot: &Arc<Slot>,
    ) -> Outcome<Arc<TcpLine>> {
        let place = Arc::clone(lock(&self.lines).entry(at).or_default());
        let making = {
            let mut line_at = lock(&place);
            if let Some(line) = line_at.line.upgrade().filter(|line| !line.is_over()) {
                return Ok(line);
            }
            match &line_at.making {
                Some(making) => Arc::clone(making),
                None => {
                    let making = self.makes(at, card, framing, &place)?;
                    line_at.making = Some(Arc::clone(&making));
                    making
                }
            }
        };
        making.waits(slot)
    }

    /// Called with `place` locked, so that its thread finds itself there when it is done.
    fn makes(
        &self,
        at: SocketAddrV4,
        card: &Card,
        framing: Framing,
        place: &Arc<Mutex<LineAt>>,
    ) -> Outcome<Arc<Making>> {
        let device = format!("tcp:{at}");
        let held = self.journal.held(&device);
        let parts = Parts::of(Some(device), held);
        let turns = Turns::new(card.apart, false);
        let making = Arc::<Making>::default();
        let (makes, place) = (Arc::clone(&making), Arc::clone(place));
        #[cfg(test)]
        let gate = self.connects.clone();
        std::thread::Builder::new()
            .name("lumasync-lights-connect".into())
            .spawn(move || {
                #[cfg(test)]
                gate.pass();
                let line = TcpLine::connect(at, framing, turns, parts);
                {
                    let mut line_at = lock(&place);
                    line_at.making = None;
                    line_at.line = line.as_ref().map_or_else(|_| Weak::new(), Arc::downgrade);
                }
                makes.is_over(line);
            })
            .map_err(|error| {
                log::warn!("[lights] no thread for a connection: {error}");
                Trouble::Silent
            })?;
        Ok(making)
    }
}

impl Ways for Net {
    fn open(
        &self,
        card: &'static Card,
        place: &Place,
        plug: Option<&Plug>,
        setup: &Setup,
        slot: &Arc<Slot>,
    ) -> Outcome<Box<dyn Way>> {
        match card.wire {
            Wire::Udp { port, answers_on } => {
                let ip = self.sockets.address(place)?;
                #[cfg(test)]
                let port = self.sockets.every_port.unwrap_or(port);
                let udp = self.sockets.get(answers_on)?;
                let parts = Parts::of(None, vec![]);
                parts.joins(slot);
                Ok(Box::new(UdpWay {
                    _ear: udp.ears.joins(Some(ip), slot),
                    udp,
                    ip,
                    port,
                    turns: self.turns(card),
                    parts,
                    asker: self.asker(ip),
                    slot: Arc::clone(slot),
                    lost: 0,
                }))
            }
            Wire::Tcp { port, framing } => {
                let ip = self.sockets.address(place)?;
                #[cfg(test)]
                let port = self.sockets.every_port.unwrap_or(port);
                let line = self.line(SocketAddrV4::new(ip, port), card, framing, slot)?;
                line.parts.joins(slot);
                Ok(Box::new(TcpWay {
                    _ear: line.ears.joins(None, slot),
                    line,
                    asker: self.asker(ip),
                    slot: Arc::clone(slot),
                }))
            }
            Wire::Serial { baud } => {
                let Place::Port(port) = place else {
                    return Err(Trouble::Unsupported);
                };
                let baud = setup.baud.unwrap_or(baud);
                self.cables.open(card, port, plug, baud, slot)
            }
            // The app has no way to one yet.
            Wire::Hid { .. } => Err(Trouble::Unsupported),
        }
    }
}

impl Seeks for Net {
    fn search(&self, card: &'static Card, to: &Asked, slot: &Arc<Slot>) -> Outcome<Box<dyn Send>> {
        self.sockets.search(card, to, slot)
    }

    fn reaches(&self, place: &Place) -> bool {
        self.sockets.reaches(place)
    }
}

struct UdpWay {
    udp: Arc<Udp>,
    _ear: Ear,
    ip: Ipv4Addr,
    port: u16,
    turns: Arc<Turns>,
    parts: Arc<Parts>,
    asker: Asker,
    slot: Arc<Slot>,
    /// Datagrams the system did not take.
    lost: u32,
}

impl Way for UdpWay {
    fn turns(&self) -> &Arc<Turns> {
        &self.turns
    }

    fn parts(&self) -> &Arc<Parts> {
        &self.parts
    }

    /// One the system refuses is as good as lost on its way, and the next question finds that out: a
    /// port nobody listens to, or a network that is gone for a moment.
    fn send(&mut self, bytes: &[u8], port: Option<u16>) -> Outcome<()> {
        let port = port.unwrap_or(self.port);
        if let Err(error) = self.udp.send_to(bytes, self.ip, port) {
            self.lost += 1;
            if self.lost <= 3 || self.lost.is_multiple_of(500) {
                log::debug!("[lights] datagram #{} did not leave: {error}", self.lost);
            }
        }
        Ok(())
    }

    fn ask(&mut self, request: &Request, secret: Option<&Secret>, question: u64) {
        self.asker.ask(request, secret, question, &self.slot);
    }
}

/// One connection, and everybody on it.
struct TcpLine {
    stream: Mutex<TcpStream>,
    /// The same one, to end the reader's wait without that lock.
    own: TcpStream,
    ears: Arc<Ears>,
    over: Arc<AtomicBool>,
    turns: Arc<Turns>,
    parts: Arc<Parts>,
}

impl TcpLine {
    fn connect(
        at: SocketAddrV4,
        framing: Framing,
        turns: Arc<Turns>,
        parts: Arc<Parts>,
    ) -> Outcome<Arc<Self>> {
        let connected = || -> std::io::Result<Arc<Self>> {
            let stream = TcpStream::connect_timeout(&at.into(), CONNECT)?;
            stream.set_nodelay(true)?;
            stream.set_write_timeout(Some(WRITE))?;
            let (own, reader) = (stream.try_clone()?, stream.try_clone()?);
            let line = Arc::new(Self {
                stream: Mutex::new(stream),
                own,
                ears: Arc::default(),
                over: Arc::default(),
                turns,
                parts,
            });
            let (ears, over) = (Arc::clone(&line.ears), Arc::clone(&line.over));
            std::thread::Builder::new()
                .name("lumasync-lights-tcp".into())
                .spawn(move || read_messages(reader, framing, &ears, &over))?;
            Ok(line)
        };
        connected().map_err(|error| {
            log::debug!("[lights] no connection to {at}: {error}");
            Trouble::Silent
        })
    }

    fn is_over(&self) -> bool {
        self.over.load(Ordering::Acquire)
    }
}

impl Drop for TcpLine {
    fn drop(&mut self) {
        let _ = self.own.shutdown(Shutdown::Both);
    }
}

fn read_messages(mut stream: TcpStream, framing: Framing, ears: &Ears, over: &AtomicBool) {
    let mut messages = Messages::new(framing);
    let mut bytes = [0; 4096];
    let ended = 'reads: loop {
        match stream.read(&mut bytes) {
            Ok(0) => break Trouble::Gone,
            Ok(length) => messages.feed(&bytes[..length]),
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(_) => break Trouble::Gone,
        }
        loop {
            match messages.cut() {
                Ok(Some(message)) => ears.each(|_, slot| slot.hear(message.clone())),
                Ok(None) => break,
                Err(trouble) => break 'reads trouble,
            }
        }
    };
    // First, so that nobody told here opens this one again.
    over.store(true, Ordering::Release);
    let _ = stream.shutdown(Shutdown::Both);
    ears.each(|_, slot| slot.broke(ended));
}

struct TcpWay {
    line: Arc<TcpLine>,
    _ear: Ear,
    asker: Asker,
    slot: Arc<Slot>,
}

impl Way for TcpWay {
    fn turns(&self) -> &Arc<Turns> {
        &self.line.turns
    }

    fn parts(&self) -> &Arc<Parts> {
        &self.line.parts
    }

    fn send(&mut self, bytes: &[u8], _: Option<u16>) -> Outcome<()> {
        if self.line.is_over() {
            return Err(Trouble::Gone);
        }
        lock(&self.line.stream).write_all(bytes).map_err(|error| {
            // Half a message may be out, and nothing after it could be read.
            log::debug!("[lights] a write to a connection failed: {error}");
            let _ = self.line.own.shutdown(Shutdown::Both);
            Trouble::Gone
        })
    }

    fn ask(&mut self, request: &Request, secret: Option<&Secret>, question: u64) {
        self.asker.ask(request, secret, question, &self.slot);
    }
}

/// Questions to a light's other ports. Each has a thread of its own for as long as it takes: one that
/// hangs holds neither the light's next question nor another light's.
struct Asker {
    ip: Ipv4Addr,
    client: Arc<OnceLock<Option<reqwest::blocking::Client>>>,
}

impl Asker {
    fn ask(&self, request: &Request, secret: Option<&Secret>, question: u64, slot: &Arc<Slot>) {
        let (ip, client) = (self.ip, Arc::clone(&self.client));
        let (request, secret, asks) = (request.clone(), secret.cloned(), Arc::clone(slot));
        let asked = std::thread::Builder::new()
            .name("lumasync-lights-ask".into())
            .spawn(move || {
                let answer = if request.method == Method::Line {
                    ask_line(ip, &request)
                } else {
                    ask_http(&client, ip, &request, secret.as_ref())
                };
                log::debug!(
                    "[lights] {:?} {ip}:{}{} answered {:?}",
                    request.method,
                    request.port,
                    request.path,
                    answer.as_ref().map(|(status, _)| status)
                );
                asks.answers(question, answer);
            });
        if asked.is_err() {
            slot.answers(question, Err(Trouble::Silent));
        }
    }
}

/// `path` with the saved login in it.
fn filled_in(path: &str, secret: Option<&Secret>) -> Outcome<String> {
    const TOKEN: &str = "{token}";
    if !path.contains(TOKEN) {
        return Ok(path.to_string());
    }
    let is_plain = |c: char| c.is_ascii_alphanumeric() || "-._~".contains(c);
    secret
        // It must not lead out of its place in the path.
        .filter(|secret| !secret.0.is_empty() && secret.0.chars().all(is_plain))
        .map(|secret| path.replace(TOKEN, &secret.0))
        .ok_or(Trouble::NeedsPairing)
}

/// `None`: more than anybody reads.
fn read_up_to_the_most(from: impl Read) -> std::io::Result<Option<Vec<u8>>> {
    let mut body = Vec::new();
    from.take(LONGEST_ANSWER as u64 + 1)
        .read_to_end(&mut body)?;
    Ok((body.len() <= LONGEST_ANSWER).then_some(body))
}

fn as_json(body: Option<Vec<u8>>) -> Option<Value> {
    body.map(|body| serde_json::from_slice(&body).unwrap_or(Value::Null))
}

fn ask_http(
    client: &OnceLock<Option<reqwest::blocking::Client>>,
    ip: Ipv4Addr,
    request: &Request,
    secret: Option<&Secret>,
) -> Answer {
    let path = filled_in(request.path, secret)?;
    let client = client.get_or_init(|| {
        wled_http_client()
            .inspect_err(|status| log::warn!("[lights] no HTTP client: {:?}", status.details))
            .ok()
    });
    let client = client.as_ref().ok_or(Trouble::Silent)?;
    let url = format!("http://{ip}:{}{path}", request.port);
    let asked = match request.method {
        Method::Put => client.put(url),
        Method::Post => client.post(url),
        Method::Get | Method::Line => client.get(url),
    };
    let asked = match &request.header {
        Some((name, value)) => asked.header(*name, value),
        None => asked,
    };
    let asked = match &request.body {
        Some(body) => asked.json(body),
        None => asked,
    };
    // An error says the address and with it the login, so none is logged.
    let answer = asked.timeout(REPLY).send().map_err(|_| Trouble::Silent)?;
    let status = answer.status().as_u16();
    let body = read_up_to_the_most(answer).map_err(|_| Trouble::Silent)?;
    Ok((status, as_json(body)))
}

/// One line of JSON each way.
fn ask_line(ip: Ipv4Addr, request: &Request) -> Answer {
    let asked = || -> std::io::Result<Option<Vec<u8>>> {
        let at = SocketAddrV4::new(ip, request.port);
        let mut stream = TcpStream::connect_timeout(&at.into(), CONNECT)?;
        stream.set_write_timeout(Some(CONNECT))?;
        let line = request.body.as_ref().unwrap_or(&Value::Null);
        stream.write_all(format!("{line}\r\n").as_bytes())?;
        let asked_at = std::time::Instant::now();
        let mut answer = Vec::new();
        let mut bytes = [0; 1024];
        while !answer.contains(&b'\n') {
            let left = REPLY.saturating_sub(asked_at.elapsed());
            if left.is_zero() {
                return Err(ErrorKind::TimedOut.into());
            }
            stream.set_read_timeout(Some(left))?;
            match stream.read(&mut bytes)? {
                0 => return Err(ErrorKind::UnexpectedEof.into()),
                length => answer.extend_from_slice(&bytes[..length]),
            }
            if answer.len() > LONGEST_ANSWER {
                return Ok(None);
            }
        }
        let end = answer.iter().position(|byte| *byte == b'\n');
        answer.truncate(end.unwrap_or_default());
        Ok(Some(answer))
    };
    asked()
        .map(|line| (200, as_json(line)))
        .map_err(|_| Trouble::Silent)
}

#[cfg(test)]
mod tests;
