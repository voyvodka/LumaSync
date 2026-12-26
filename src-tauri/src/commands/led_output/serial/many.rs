//! One packet for each of several ports, at once. docs/architecture/device-output.md, "One send to
//! several strips".

use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::super::wire::wire_duration;
use super::{
    still_opening, Deadline, LedOutputError, PacketLeds, PortWriters, Queued, WriterSession,
    CONFIRM_SLACK,
};

/// A packet and the port it is for.
#[derive(Clone, Debug)]
pub struct PortPacket {
    pub port: String,
    pub packet: Vec<u8>,
    pub leds: PacketLeds,
}

/// Why a port did not take its packet.
#[derive(Clone, Debug, PartialEq)]
pub struct NotSent {
    pub error: LedOutputError,
    pub late: Late,
}

/// A packet that is only late can still go out, so nothing opens its port anew for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Late {
    /// It was refused, or failed at once.
    No,
    /// It was waited for.
    Now,
    /// The one before it was late too, so this one was not waited for.
    Still,
}

impl NotSent {
    pub(super) fn failed(error: LedOutputError) -> Self {
        Self {
            error,
            late: Late::No,
        }
    }

    pub(super) fn late(code: &'static str, known: bool) -> Self {
        let error = LedOutputError::new(code, Some("The port did not take it in time.".into()));
        let late = if known { Late::Still } else { Late::Now };
        Self { error, late }
    }

    pub fn is_late(&self) -> bool {
        self.late != Late::No
    }
}

/// What a port made of a packet for now.
enum Given {
    /// To be waited for until it is out.
    Queued(Queued),
    NotOpen,
    Refused(NotSent),
}

/// The open of the port at this place among the sends is over.
type Opened = (usize, Result<(), LedOutputError>);

/// Ports that are being opened beside each other, each by its place among the sends.
struct Opening {
    left: Vec<usize>,
    opened: Receiver<Opened>,
}

impl Opening {
    /// The next open that is over; `None` once none is left, or at the deadline `until` gives for those
    /// that are.
    fn next(
        &mut self,
        until: impl FnOnce(&[usize]) -> Deadline,
    ) -> Option<(usize, Result<(), NotSent>)> {
        if self.left.is_empty() {
            return None;
        }
        let deadline = until(&self.left);
        let (at, result) = loop {
            let left = deadline.left();
            match self.opened.recv_timeout(left.unwrap_or_default()) {
                Ok(opened) => break opened,
                Err(RecvTimeoutError::Timeout) if left.is_some() => {}
                Err(_) => return None,
            }
        };
        self.left.retain(|one| *one != at);
        Some((at, result.map_err(NotSent::failed)))
    }
}

impl PortWriters {
    /// Every port that is open has its packet first, which waits for nobody. The others are opened beside
    /// each other, and each has its packet from here once it is there, so one that hangs in its open never
    /// shows an old picture. Then one wait for all.
    pub(super) fn send_all_and_wait(
        self: &Arc<Self>,
        sends: &[PortPacket],
    ) -> Vec<Result<(), NotSent>> {
        let begun = Instant::now();
        let mut given = self.give_to_open_ports(sends);
        let longest = self.longest_wire_time(sends) + CONFIRM_SLACK;
        let mut deadline = begun + longest;
        let settled = |given: &Given, until: Instant| match given {
            Given::Queued(queued) => until.max(queued.shared.ready_at + longest),
            Given::NotOpen | Given::Refused(_) => until,
        };

        deadline = given
            .iter()
            .fold(deadline, |until, one| settled(one, until));
        let closed = sends.iter().map(|send| send.port.as_str()).enumerate();
        let closed = closed.filter(|(at, _)| matches!(given[*at], Given::NotOpen));
        let (mut opening, hanging) = self.begin_opening(closed);
        for (at, refused) in hanging {
            given[at] = Given::Refused(refused);
        }
        if !opening.left.is_empty() {
            deadline = deadline.max(begun + self.settle + longest);
        }
        let until = |left: &[usize], at| {
            let ports: Vec<&str> = left.iter().map(|one| sends[*one].port.as_str()).collect();
            self.until(&ports, at)
        };
        while let Some((at, result)) = opening.next(|left| until(left, deadline)) {
            given[at] = match result {
                Ok(()) => self.give(&sends[at]),
                Err(refused) => Given::Refused(refused),
            };
            deadline = settled(&given[at], deadline);
        }
        for at in opening.left {
            given[at] = Given::Refused(self.give_up_opening(&sends[at].port));
        }

        sends
            .iter()
            .zip(given)
            .map(|(send, given)| match given {
                Given::Queued(queued) => self.wait_for(&send.port, &queued, deadline),
                Given::NotOpen => Err(NotSent::failed(LedOutputError::new(
                    "LED_OUTPUT_PORT_UNAVAILABLE",
                    Some("The port was let go of while it was being opened.".to_string()),
                ))),
                Given::Refused(refused) => Err(refused),
            })
            .collect()
    }

    /// Opens those that are not open beside each other, with one wait for all, and writes nothing. One whose
    /// writer has failed since is not open: it is closed first, or its error would be the first frame's.
    pub(super) fn open_all(self: &Arc<Self>, ports: &[&str]) -> Vec<Result<(), NotSent>> {
        let mut answers = vec![Ok(()); ports.len()];
        let mut dead = Vec::new();
        let closed: Vec<(usize, &str)> = match self.lock_sessions() {
            Ok(mut sessions) => {
                let mut is_closed = |port: &str| {
                    if sessions.live.get(port).is_some_and(WriterSession::is_dead) {
                        dead.extend(sessions.live.remove(port));
                    }
                    !sessions.live.contains_key(port)
                };
                let all = ports.iter().copied().enumerate();
                all.filter(|(_, port)| is_closed(port)).collect()
            }
            Err(error) => return vec![Err(NotSent::failed(error)); ports.len()],
        };
        super::close_all(dead);
        let deadline = Instant::now() + self.settle + CONFIRM_SLACK;
        let (mut opening, hanging) = self.begin_opening(closed.into_iter());
        for (at, refused) in hanging {
            answers[at] = Err(refused);
        }
        let until = |left: &[usize]| {
            let ports: Vec<&str> = left.iter().map(|one| ports[*one]).collect();
            self.until(&ports, deadline)
        };
        while let Some((at, answer)) = opening.next(until) {
            answers[at] = answer;
        }
        for at in opening.left {
            answers[at] = Err(self.give_up_opening(ports[at]));
        }
        answers
    }

    /// Those that hang from before, or cannot be tried, are answered at once.
    fn begin_opening<'a>(
        self: &Arc<Self>,
        ports: impl Iterator<Item = (usize, &'a str)>,
    ) -> (Opening, Vec<(usize, NotSent)>) {
        let (over, opened) = channel();
        let (mut left, mut hanging) = (Vec::new(), Vec::new());
        for (at, port) in ports {
            match self.open_beside(at, port, over.clone()) {
                Ok(()) => left.push(at),
                Err(refused) => hanging.push((at, refused)),
            }
        }
        (Opening { left, opened }, hanging)
    }

    /// The writers that failed before are taken out and closed once every other port has its packet.
    fn give_to_open_ports(&self, sends: &[PortPacket]) -> Vec<Given> {
        let mut dead = Vec::new();
        let given = sends
            .iter()
            .map(|send| self.give_or_take_out(send, &mut dead))
            .collect();
        super::close_all(dead);
        given
    }

    fn give(&self, send: &PortPacket) -> Given {
        let mut dead = Vec::new();
        let given = self.give_or_take_out(send, &mut dead);
        super::close_all(dead);
        given
    }

    fn give_or_take_out(&self, send: &PortPacket, dead: &mut Vec<WriterSession>) -> Given {
        let mut sessions = match self.lock_sessions() {
            Ok(sessions) => sessions,
            Err(error) => return Given::Refused(NotSent::failed(error)),
        };
        let Some(session) = sessions.live.get(&send.port) else {
            return Given::NotOpen;
        };
        let was_late = session.shared.lock().late;
        match session.queue(&send.packet, send.leds, true) {
            // It has the newest picture, for when it wakes up.
            Ok(_) if was_late => Given::Refused(NotSent::late("LED_OUTPUT_WRITE_FAILED", true)),
            Ok(seq) => Given::Queued(Queued {
                shared: Arc::clone(&session.shared),
                seq,
            }),
            Err(error) => {
                dead.extend(sessions.live.remove(&send.port));
                Given::Refused(NotSent::failed(error))
            }
        }
    }

    fn longest_wire_time(&self, sends: &[PortPacket]) -> Duration {
        let Ok(sessions) = self.lock_sessions() else {
            return Duration::ZERO;
        };
        let wire =
            |send: &PortPacket| wire_duration(send.packet.len(), sessions.speed_of(&send.port));
        sends.iter().map(wire).max().unwrap_or_default()
    }

    /// Opens `port` on a thread of its own, which writes nothing.
    fn open_beside(
        self: &Arc<Self>,
        at: usize,
        port: &str,
        over: Sender<Opened>,
    ) -> Result<(), NotSent> {
        let hangs = self
            .lock_sessions()
            .is_ok_and(|sessions| sessions.late_opens.contains(port));
        if hangs {
            return Err(NotSent {
                error: still_opening(),
                late: Late::Still,
            });
        }
        let (writers, port) = (Arc::clone(self), port.to_string());
        std::thread::Builder::new()
            .name("lumasync-serial-open".into())
            .spawn(move || {
                let opened = writers.ensure_open(&port).map(|_| ());
                // Nobody may be waiting any more.
                let _ = over.send((at, opened));
            })
            .map(|_| ())
            .map_err(|error| {
                NotSent::failed(LedOutputError::new(
                    "LED_OUTPUT_PORT_UNAVAILABLE",
                    Some(error.to_string()),
                ))
            })
    }

    /// Nobody waits for this open any more, whoever else began it included.
    fn give_up_opening(&self, port: &str) -> NotSent {
        if let Ok(mut sessions) = self.lock_sessions() {
            if sessions.opening.contains(port) {
                sessions.late_opens.insert(port.to_string());
            }
        }
        self.opened.notify_all();
        NotSent {
            error: still_opening(),
            late: Late::Now,
        }
    }

    fn wait_for(&self, port: &str, queued: &Queued, deadline: Instant) -> Result<(), NotSent> {
        let deadline = self.until(&[port], deadline);
        let result = queued.shared.wait_written_until(queued.seq, &deadline);
        if result.as_ref().is_err_and(|failure| !failure.is_late()) {
            self.remove_if_current(port, &queued.shared);
        }
        result
    }
}

#[cfg(test)]
#[path = "many_tests.rs"]
mod tests;
