//! Several ports at once, of which one is held in its write, in its open or fails.

use std::collections::HashMap;
use std::io::{self, Write};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use super::super::{LedOutputError, LedPacketSender, SerialLedPacketSender};
use super::{Late, NotSent, PortPacket};

const A: &str = "COM-A";
const B: &str = "COM-B";
const C: &str = "COM-C";

/// Shut until it is opened.
#[derive(Default)]
struct Gate(Mutex<bool>, Condvar);

impl Gate {
    fn open(&self) {
        *self.0.lock().unwrap() = true;
        self.1.notify_all();
    }

    fn pass(&self) {
        let mut open = self.0.lock().unwrap();
        while !*open {
            open = self.1.wait(open).unwrap();
        }
    }
}

#[derive(Default)]
struct Script {
    open: Option<Arc<Gate>>,
    write: Option<Arc<Gate>>,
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
}

impl Ports {
    fn on(&self, port: &str) -> Vec<Vec<u8>> {
        let wrote = self.wrote.lock().unwrap();
        let to_it = wrote.iter().filter(|(to, _)| to == port);
        to_it.map(|(_, packet)| packet.clone()).collect()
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
    (ports, Arc::new(sender))
}

fn to(ports: &[&str], byte: u8) -> Vec<PortPacket> {
    let one = |port: &&str| PortPacket {
        port: port.to_string(),
        packet: vec![byte],
    };
    ports.iter().map(one).collect()
}

fn how(sent: &[Result<(), NotSent>]) -> Vec<Option<Late>> {
    let late = |one: &Result<(), NotSent>| one.as_ref().err().map(|failure| failure.late);
    sent.iter().map(late).collect()
}

fn wait_until(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < deadline, "timed out: {what}");
        std::thread::sleep(Duration::from_millis(1));
    }
}

#[test]
fn ports_that_are_not_open_are_opened_beside_each_other() {
    let gates: [Arc<Gate>; 3] = Default::default();
    let held = |gate: &Arc<Gate>| Script {
        open: Some(Arc::clone(gate)),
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
    gates.iter().for_each(|gate| gate.open());
    assert_eq!(how(&sent.join().unwrap()), [None; 3]);
    for port in [A, B, C] {
        assert_eq!(ports.on(port), [[1]], "{port}");
    }
}

#[test]
fn a_port_held_in_its_write_holds_back_no_other_and_is_waited_for_once() {
    let gate = Arc::<Gate>::default();
    let held = Script {
        write: Some(Arc::clone(&gate)),
        ..Script::default()
    };
    let (ports, sender) = sender_over([(B, held)]);
    let sending = Arc::clone(&sender);
    let first = std::thread::spawn(move || sending.send_all_and_wait(&to(&[A, B, C], 1)));
    wait_until("the others wait for the one that hangs", || {
        ports.on(A).len() == 1 && ports.on(C).len() == 1
    });
    assert!(!first.is_finished(), "nobody waited for it");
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

#[test]
fn a_port_held_in_its_open_holds_back_no_other_and_never_shows_an_old_picture() {
    let gate = Arc::<Gate>::default();
    let held = Script {
        open: Some(Arc::clone(&gate)),
        ..Script::default()
    };
    let (ports, sender) = sender_over([(B, held)]);
    let sending = Arc::clone(&sender);
    let first = std::thread::spawn(move || sending.send_all_and_wait(&to(&[A, B, C], 1)));
    wait_until("the others wait for the one that hangs", || {
        ports.on(A).len() == 1 && ports.on(C).len() == 1
    });
    assert_eq!(how(&first.join().unwrap()), [None, Some(Late::Now), None]);
    let sent = sender.send_all_and_wait(&to(&[A, B, C], 2));
    assert_eq!(how(&sent), [None, Some(Late::Still), None]);
    // Nor does the worker wait for it.
    let error = sender.send(B, &[3]).expect_err("it is not open");
    assert_eq!(error.code, "LED_OUTPUT_PORT_OPEN_FAILED");
    assert_eq!(ports.opens_of(B), 1);

    gate.open();
    wait_until("the open was thrown away", || {
        sender.repeat(B, &[4]).is_ok_and(|sent| sent)
    });
    wait_until("nothing is written to it", || !ports.on(B).is_empty());
    assert_eq!(ports.on(B)[0], [4]);
}

/// A worker writes from the thread that starts it, so its ports are opened before it.
#[test]
fn ports_are_opened_together_and_one_that_hangs_is_waited_for_once() {
    let gate = Arc::<Gate>::default();
    let held = Script {
        open: Some(Arc::clone(&gate)),
        ..Script::default()
    };
    let (ports, sender) = sender_over([(B, held)]);
    let answers = sender.open_all(&[A, B, C]);
    assert_eq!(how(&answers), [None, Some(Late::Now), None]);
    assert_eq!(how(&sender.open_all(&[B, A])), [Some(Late::Still), None]);
    assert!(ports.wrote.lock().unwrap().is_empty());
    assert_eq!([A, B, C].map(|port| ports.opens_of(port)), [1; 3]);
    gate.open();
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

#[test]
fn ports_are_let_go_of_together() {
    let gates: [Arc<Gate>; 2] = Default::default();
    let held = |gate: &Arc<Gate>| Script {
        write: Some(Arc::clone(gate)),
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
    closing.join().unwrap();
    gates.iter().for_each(|gate| gate.open());
    wait_until("one stays open", || ports.closed.lock().unwrap().len() == 3);
}
