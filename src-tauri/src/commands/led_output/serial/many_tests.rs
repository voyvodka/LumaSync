//! Several ports at once, of which one is held in its write, in its open or fails.

use std::collections::HashMap;
use std::io::{self, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use super::super::{LedOutputError, LedPacketSender, PacketLeds, SerialLedPacketSender};
use super::{Late, NotSent, PortPacket, CONFIRM_SLACK};
use crate::commands::port_gate::PortHold;
use crate::test_wait::{wait_until, Gate};

const A: &str = "COM-A";
const B: &str = "COM-B";
const C: &str = "COM-C";

#[derive(Default)]
struct Script {
    open: Option<Gate>,
    write: Option<Gate>,
    /// Its first open gives a port whose writes fail.
    dead_once: bool,
}

#[derive(Default)]
struct Ports {
    scripts: HashMap<&'static str, Script>,
    opens: Mutex<Vec<String>>,
    /// Writes that have begun, held ones included.
    begun: Mutex<usize>,
    wrote: Mutex<Vec<(String, Vec<u8>)>>,
    closed: Mutex<Vec<String>>,
    /// Whoever waits for a port that hangs has waited long enough.
    time_is_over: AtomicBool,
}

impl Ports {
    fn on(&self, port: &str) -> Vec<Vec<u8>> {
        let wrote = self.wrote.lock().unwrap();
        let to_it = wrote.iter().filter(|(to, _)| to == port);
        to_it.map(|(_, packet)| packet.clone()).collect()
    }

    /// It stands at a gate of its script, and nobody waits for it any longer. The others are waited for.
    fn is_given_up_on(&self, port: &str) -> bool {
        let stands = |gate: &Gate| gate.came() > 0 && !gate.has_opened();
        let gates = self.scripts.get(port).into_iter();
        let mut gates = gates.flat_map(|script| script.open.iter().chain(&script.write));
        self.time_is_over.load(Ordering::SeqCst) && gates.any(stands)
    }

    fn end_the_wait(&self) {
        self.time_is_over.store(true, Ordering::SeqCst);
    }

    fn opens_of(&self, port: &str) -> usize {
        let opens = self.opens.lock().unwrap();
        opens.iter().filter(|one| *one == port).count()
    }
}

struct Port {
    ports: Arc<Ports>,
    name: String,
    dead: bool,
}

impl Write for Port {
    fn write(&mut self, packet: &[u8]) -> io::Result<usize> {
        if self.dead {
            return Err(io::ErrorKind::BrokenPipe.into());
        }
        *self.ports.begun.lock().unwrap() += 1;
        let script = self.ports.scripts.get(self.name.as_str());
        if let Some(gate) = script.and_then(|script| script.write.as_ref()) {
            gate.pass();
        }
        let wrote = (self.name.clone(), packet.to_vec());
        self.ports.wrote.lock().unwrap().push(wrote);
        Ok(packet.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Drop for Port {
    fn drop(&mut self) {
        self.ports.closed.lock().unwrap().push(self.name.clone());
    }
}

fn sender_over(
    scripts: impl IntoIterator<Item = (&'static str, Script)>,
) -> (Arc<Ports>, Arc<SerialLedPacketSender>) {
    let ports = Arc::new(Ports {
        scripts: scripts.into_iter().collect(),
        ..Ports::default()
    });
    let of = Arc::clone(&ports);
    let sender = SerialLedPacketSender::with_port_factory_for_tests(move |name| {
        of.opens.lock().unwrap().push(name.to_string());
        let script = of.scripts.get(name);
        if let Some(gate) = script.and_then(|script| script.open.as_ref()) {
            gate.pass();
        }
        let dead = script.is_some_and(|script| script.dead_once) && of.opens_of(name) == 1;
        Ok(Box::new(Port {
            ports: Arc::clone(&of),
            name: name.to_string(),
            dead,
        }))
    });
    let of = Arc::clone(&ports);
    let sender = sender.on_time_for_tests(Arc::new(move |port| of.is_given_up_on(port)));
    (ports, Arc::new(sender))
}

fn to(ports: &[&str], byte: u8) -> Vec<PortPacket> {
    let one = |port: &&str| PortPacket {
        port: port.to_string(),
        packet: vec![byte],
        leds: PacketLeds::default(),
    };
    ports.iter().map(one).collect()
}

fn how(sent: &[Result<(), NotSent>]) -> Vec<Option<Late>> {
    let late = |one: &Result<(), NotSent>| one.as_ref().err().map(|failure| failure.late);
    sent.iter().map(late).collect()
}

#[test]
fn ports_that_are_not_open_are_opened_beside_each_other() {
    let gates: [Gate; 3] = Default::default();
    let held = |gate: &Gate| Script {
        open: Some(gate.clone()),
        ..Script::default()
    };
    let scripts = [A, B, C].into_iter().zip(gates.iter().map(held));
    let (ports, sender) = sender_over(scripts);
    let sending = Arc::clone(&sender);
    let sent = std::thread::spawn(move || sending.send_all_and_wait(&to(&[A, B, C], 1)));
    // No open has ended, and all have begun.
    wait_until("an open waits for another", || {
        ports.opens.lock().unwrap().len() == 3
    });
    gates.iter().for_each(Gate::open);
    assert_eq!(how(&sent.join().unwrap()), [None; 3]);
    for port in [A, B, C] {
        assert_eq!(ports.on(port), [[1]], "{port}");
    }
}

#[test]
fn a_port_held_in_its_write_holds_back_no_other_and_is_waited_for_once() {
    let gate = Gate::default();
    let held = Script {
        write: Some(gate.clone()),
        ..Script::default()
    };
    let (ports, sender) = sender_over([(B, held)]);
    let sending = Arc::clone(&sender);
    let first = std::thread::spawn(move || sending.send_all_and_wait(&to(&[A, B, C], 1)));
    wait_until("the others wait for the one that hangs", || {
        ports.on(A).len() == 1 && ports.on(C).len() == 1
    });
    assert!(!first.is_finished(), "nobody waited for it");
    ports.end_the_wait();
    assert_eq!(how(&first.join().unwrap()), [None, Some(Late::Now), None]);

    // Every step of a drag, and then black.
    for step in 2..=4 {
        let sent = sender.send_all_and_wait(&to(&[A, B, C], step));
        assert_eq!(how(&sent), [None, Some(Late::Still), None]);
        assert_eq!(ports.on(C).last(), Some(&vec![step]));
    }
    assert!(ports.on(B).is_empty());

    // It wakes up: what was going out goes out, and then the newest alone.
    gate.open();
    wait_until("it never had the newest", || ports.on(B) == [[1], [4]]);
    assert_eq!(ports.opens_of(B), 1, "it was opened once more");
    let sent = sender.send_all_and_wait(&to(&[A, B], 5));
    assert_eq!(how(&sent), [None, None], "it is waited for again");
}

/// The others say themselves when the wait is over.
#[test]
fn a_port_that_hangs_is_given_up_on_by_the_clock() {
    let gate = Gate::default();
    let link = gate.clone();
    let sender = SerialLedPacketSender::with_port_factory_for_tests(move |_| {
        link.pass();
        Ok(Box::new(io::sink()))
    });
    let started = Instant::now();
    let sent = sender.send_all_and_wait(&to(&[A], 1));
    assert_eq!(how(&sent), [Some(Late::Now)]);
    assert!(started.elapsed() >= CONFIRM_SLACK, "nobody waited for it");
    gate.open();
}

#[test]
fn a_port_held_in_its_open_holds_back_no_other_and_never_shows_an_old_picture() {
    let gate = Gate::default();
    let held = Script {
        open: Some(gate.clone()),
        ..Script::default()
    };
    let (ports, sender) = sender_over([(B, held)]);
    let sending = Arc::clone(&sender);
    let first = std::thread::spawn(move || sending.send_all_and_wait(&to(&[A, B, C], 1)));
    wait_until("the others wait for the one that hangs", || {
        ports.on(A).len() == 1 && ports.on(C).len() == 1
    });
    ports.end_the_wait();
    assert_eq!(how(&first.join().unwrap()), [None, Some(Late::Now), None]);
    let sent = sender.send_all_and_wait(&to(&[A, B, C], 2));
    assert_eq!(how(&sent), [None, Some(Late::Still), None]);
    // Nor does the worker wait for it.
    let error = sender.send(B, &[3]).expect_err("it is not open");
    assert_eq!(error.code, "LED_OUTPUT_PORT_OPEN_FAILED");
    assert_eq!(ports.opens_of(B), 1);

    gate.open();
    wait_until("the open was thrown away", || {
        sender
            .repeat(B, &[4], PacketLeds::default())
            .is_ok_and(|sent| sent)
    });
    wait_until("nothing is written to it", || !ports.on(B).is_empty());
    assert_eq!(ports.on(B)[0], [4]);
}

/// A worker writes from the thread that starts it, so its ports are opened before it.
#[test]
fn ports_are_opened_together_and_one_that_hangs_is_waited_for_once() {
    let gate = Gate::default();
    let held = Script {
        open: Some(gate.clone()),
        ..Script::default()
    };
    let (ports, sender) = sender_over([(B, held)]);
    ports.end_the_wait();
    let answers = sender.open_all(&[A, B, C]);
    assert_eq!(how(&answers), [None, Some(Late::Now), None]);
    assert_eq!(how(&sender.open_all(&[B, A])), [Some(Late::Still), None]);
    assert!(ports.wrote.lock().unwrap().is_empty());
    assert_eq!([A, B, C].map(|port| ports.opens_of(port)), [1; 3]);
    gate.open();
}

/// What failed in the run before is known only to its writer. Taken for open, it would refuse the first frame
/// of a run that was just told it may begin.
#[test]
fn a_port_whose_writer_failed_before_is_opened_anew() {
    let dead = Script {
        dead_once: true,
        ..Script::default()
    };
    let (ports, sender) = sender_over([(A, dead)]);
    sender.send(A, &[1]).expect("queued");
    wait_until("its writer goes on", || {
        ports.closed.lock().unwrap().contains(&A.to_string())
    });

    assert_eq!(how(&sender.open_all(&[A, B])), [None, None]);
    assert_eq!((ports.opens_of(A), ports.opens_of(B)), (2, 1));
    assert_eq!(how(&sender.send_all_and_wait(&to(&[A, B], 2))), [None; 2]);
    assert_eq!(ports.on(A), [[2]]);
}

#[test]
fn a_port_that_fails_at_once_is_told_from_one_that_is_late() {
    let dead = Script {
        dead_once: true,
        ..Script::default()
    };
    let (ports, sender) = sender_over([(B, dead)]);
    let sent = sender.send_all_and_wait(&to(&[A, B], 1));
    assert_eq!(how(&sent), [None, Some(Late::No)]);
    // Its writer is gone, so the next send opens the port anew.
    assert_eq!(how(&sender.send_all_and_wait(&to(&[B], 2))), [None]);
    assert_eq!(ports.on(B), [[2]]);
    assert_eq!(ports.opens_of(B), 2);
}

#[test]
fn a_port_that_will_not_open_keeps_its_code() {
    let sender = SerialLedPacketSender::with_port_factory_for_tests(|_| {
        Err(LedOutputError::new("LED_OUTPUT_PORT_OPEN_FAILED", None))
    });
    let sent = sender.send_all_and_wait(&to(&[A], 1)).pop().unwrap();
    let failure = sent.expect_err("it will not open");
    assert_eq!(failure.error.code, "LED_OUTPUT_PORT_OPEN_FAILED");
    assert_eq!(failure.late, Late::No);
}

fn is_free(port: &str) -> bool {
    PortHold::for_a_kit(port).is_some()
}

/// Held from before the open until the handle is closed, whoever gave up on it meanwhile.
#[test]
fn a_port_is_held_as_long_as_it_can_be_open_and_no_longer() {
    const FAILS: &str = "COM-FAILS";
    const OPENS: &str = "COM-OPENS-LATE";
    const WRITES: &str = "COM-WRITES-LATE";
    let failing = SerialLedPacketSender::with_port_factory_for_tests(|port| {
        assert!(!is_free(port), "opened without its hold");
        Err(LedOutputError::new("LED_OUTPUT_PORT_OPEN_FAILED", None))
    });
    assert_eq!(how(&failing.open_all(&[FAILS])), [Some(Late::No)]);
    assert!(is_free(FAILS), "its open failed");
    assert_eq!(
        how(&failing.send_all_and_wait(&to(&[FAILS], 1))),
        [Some(Late::No)]
    );
    assert!(is_free(FAILS), "its open failed again");

    let (open, write) = (Gate::default(), Gate::default());
    let (ports, sender) = sender_over([
        (
            OPENS,
            Script {
                open: Some(open.clone()),
                ..Script::default()
            },
        ),
        (
            WRITES,
            Script {
                write: Some(write.clone()),
                ..Script::default()
            },
        ),
        (
            FAILS,
            Script {
                dead_once: true,
                ..Script::default()
            },
        ),
    ]);
    ports.end_the_wait();
    let sent = sender.send_all_and_wait(&to(&[OPENS, WRITES, FAILS], 1));
    let late = Some(Late::Now);
    assert_eq!(how(&sent), [late, late, Some(Late::No)]);
    assert!(is_free(FAILS), "its write failed");
    sender.disconnect_sessions(&[OPENS, WRITES]);
    assert!(!is_free(OPENS), "the driver is still in the open");
    assert!(!is_free(WRITES), "the driver is still in the write");
    open.open();
    write.open();
    wait_until("the late open keeps its port", || is_free(OPENS));
    wait_until("the late write keeps its port", || is_free(WRITES));
    assert!(ports.on(OPENS).is_empty(), "it was let go of by then");
}

#[test]
fn ports_are_let_go_of_together() {
    let gates: [Gate; 2] = Default::default();
    let held = |gate: &Gate| Script {
        write: Some(gate.clone()),
        ..Script::default()
    };
    let (ports, sender) = sender_over([(A, held(&gates[0])), (B, held(&gates[1]))]);
    sender.send(A, &[1]).unwrap();
    sender.send(B, &[1]).unwrap();
    sender.send(C, &[1]).unwrap();
    // A writer told to close before it takes its packet writes none, and hangs in nothing.
    wait_until("a packet was never taken", || {
        *ports.begun.lock().unwrap() == 3
    });
    let closing = Arc::clone(&sender);
    let closing = std::thread::spawn(move || closing.disconnect_sessions(&[A, B, C]));
    wait_until("the last waits for the ones that hang", || {
        *ports.closed.lock().unwrap() == [C]
    });
    assert!(
        !closing.is_finished(),
        "nobody waited for the ones that hang"
    );
    ports.end_the_wait();
    closing.join().unwrap();
    gates.iter().for_each(Gate::open);
    wait_until("one stays open", || ports.closed.lock().unwrap().len() == 3);
}
