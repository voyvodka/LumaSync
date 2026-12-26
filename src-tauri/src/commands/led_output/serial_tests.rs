//! The bridge, the packet sender, and the writer thread that keeps the caller
//! off the port.

use std::io::Write;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::serial::{LedOutputBridge, LedOutputError, LedPacketSender, PacketLeds, WriterPacing};
use super::test_support::{connected_state, FakePort, FakeSender};
use crate::test_wait::Gate;

// ---------------------------------------------------------------------------
// Bridge / sender
// ---------------------------------------------------------------------------

#[test]
fn bridge_uses_connected_port_and_returns_coded_write_error() {
    let success_sender = Arc::new(FakeSender::successful());
    let success_bridge = LedOutputBridge::from_sender(success_sender.clone());
    let state = connected_state("COM9");

    success_bridge
        .send_packet(&state, &[1, 2, 3])
        .expect("successful write should not error");
    assert_eq!(success_sender.writes().len(), 1);
    assert_eq!(success_sender.writes()[0].0, "COM9");

    let failing_sender = Arc::new(FakeSender::failing("LED_OUTPUT_WRITE_FAILED"));
    let failing_bridge = LedOutputBridge::from_sender(failing_sender);
    let error = failing_bridge
        .send_packet(&state, &[1, 2, 3])
        .expect_err("write failure should bubble up");
    assert_eq!(error.code, "LED_OUTPUT_WRITE_FAILED");
}

#[test]
fn serial_sender_reuses_open_port_for_repeated_hot_path_writes() {
    let open_count = Arc::new(AtomicUsize::new(0));
    let open_count_for_factory = Arc::clone(&open_count);
    let sender =
        super::serial::SerialLedPacketSender::with_port_factory_for_tests(move |_port_name| {
            open_count_for_factory.fetch_add(1, Ordering::SeqCst);
            Ok(Box::new(FakePort::default()))
        });

    sender.send("COM42", &[1, 2, 3]).expect("first write");
    sender
        .send("COM42", &[4, 5, 6])
        .expect("second write reuses session");
    assert_eq!(open_count.load(Ordering::SeqCst), 1);
}

// ---------------------------------------------------------------------------
// The writer thread: the caller never waits on the port
// ---------------------------------------------------------------------------

/// What a scripted port saw, shared with the test after the port has moved
/// onto the writer thread.
#[derive(Default)]
struct PortLog {
    writes: Mutex<Vec<(Instant, Vec<u8>)>>,
    writes_started: AtomicUsize,
    flushes: AtomicUsize,
    dropped: AtomicBool,
}

impl PortLog {
    fn packets(&self) -> Vec<Vec<u8>> {
        let writes = self.writes.lock().expect("writes lock");
        writes.iter().map(|(_, packet)| packet.clone()).collect()
    }
}

#[derive(Clone, Default)]
struct PortScript {
    /// What every write waits for, and closing the port (a USB driver tearing down).
    writes_behind: Option<Gate>,
    closes_behind: Option<Gate>,
    fail_writes: bool,
    fail_flushes: bool,
    /// The most bytes one write may have; 0 takes any.
    takes: usize,
    /// How many of the longer ones it refuses, over every open; 0 for all of them.
    refuses: usize,
    refused: Arc<AtomicUsize>,
}

struct ScriptedPort {
    log: Arc<PortLog>,
    script: PortScript,
}

impl Write for ScriptedPort {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let started = Instant::now();
        self.log.writes_started.fetch_add(1, Ordering::SeqCst);
        if let Some(gate) = &self.script.writes_behind {
            gate.pass();
        }
        if self.script.fail_writes {
            return Err(std::io::ErrorKind::BrokenPipe.into());
        }
        let PortScript { takes, refuses, .. } = self.script;
        if takes > 0 && buf.len() > takes {
            let before = self.script.refused.fetch_add(1, Ordering::SeqCst);
            if refuses == 0 || before < refuses {
                return Err(std::io::ErrorKind::TimedOut.into());
            }
        }
        self.log
            .writes
            .lock()
            .expect("writes lock")
            .push((started, buf.to_vec()));
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.log.flushes.fetch_add(1, Ordering::SeqCst);
        if self.script.fail_flushes {
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        Ok(())
    }
}

impl Drop for ScriptedPort {
    fn drop(&mut self) {
        if let Some(gate) = &self.script.closes_behind {
            gate.pass();
        }
        self.log.dropped.store(true, Ordering::SeqCst);
    }
}

/// A sender over scripted ports. Every open gets a fresh port with the same
/// script; the returned logs are per open, in order.
fn scripted_sender(
    script: PortScript,
    pacing: WriterPacing,
) -> (
    super::serial::SerialLedPacketSender,
    Arc<Mutex<Vec<Arc<PortLog>>>>,
) {
    let logs: Arc<Mutex<Vec<Arc<PortLog>>>> = Arc::default();
    let logs_for_factory = Arc::clone(&logs);
    let sender = super::serial::SerialLedPacketSender::with_pacing_for_tests(
        move |_port_name| {
            let log = Arc::new(PortLog::default());
            logs_for_factory
                .lock()
                .expect("logs lock")
                .push(Arc::clone(&log));
            let script = script.clone();
            Ok(Box::new(ScriptedPort { log, script }) as Box<dyn Write + Send>)
        },
        pacing,
    );
    (sender, logs)
}

fn first_log(logs: &Mutex<Vec<Arc<PortLog>>>) -> Arc<PortLog> {
    Arc::clone(&logs.lock().expect("logs lock")[0])
}

const PACING_100MS: WriterPacing = WriterPacing {
    after_start: |_, _| Duration::from_millis(100),
    ..WriterPacing::NONE
};

/// Ports whose writes wait until the gate opens.
fn ports_behind(gate: &Gate) -> PortScript {
    PortScript {
        writes_behind: Some(gate.clone()),
        ..PortScript::default()
    }
}

#[test]
fn packets_queued_while_the_link_is_busy_collapse_to_the_newest() {
    let link = Gate::default();
    let (sender, logs) = scripted_sender(ports_behind(&link), PACING_100MS);

    sender.send("COM1", &[1]).expect("send");
    // The writer has taken packet 1, so 2..=5 all land while it is on its way.
    link.wait_for_one();
    for byte in 2..=5_u8 {
        sender.send("COM1", &[byte]).expect("send");
    }
    link.open();
    sender.wait_idle("COM1");

    assert_eq!(first_log(&logs).packets(), vec![vec![1], vec![5]]);
}

#[test]
fn a_failed_write_reaches_the_next_send_and_the_one_after_reopens() {
    let script = PortScript {
        fail_writes: true,
        ..PortScript::default()
    };
    let (sender, logs) = scripted_sender(script, WriterPacing::NONE);

    sender
        .send("COM1", &[1])
        .expect("the write has not happened yet");
    sender.wait_idle("COM1");
    let error = sender.send("COM1", &[2]).expect_err("the failure surfaces");
    assert_eq!(error.code, "LED_OUTPUT_WRITE_FAILED");

    sender.send("COM1", &[3]).expect("a fresh session");
    assert_eq!(
        logs.lock().unwrap().len(),
        2,
        "the dead handle was reopened"
    );
    assert!(first_log(&logs).dropped.load(Ordering::SeqCst));
}

/// A run that has not ended yet writes to the port on every frame. Opened that way, exclusively, the
/// port was refused to the connect that brings the strip back.
#[test]
fn a_lost_port_is_not_opened_until_it_is_back() {
    let opens = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&opens);
    let sender = super::serial::SerialLedPacketSender::with_port_factory_for_tests(move |_| {
        counted.fetch_add(1, Ordering::SeqCst);
        Ok(Box::new(FakePort::default()) as Box<dyn Write + Send>)
    });
    sender.send("COM42", &[1]).expect("send");

    sender.port_lost("COM42");
    for _ in 0..2 {
        let refused = sender.send("COM42", &[2]).map_err(|e| e.code);
        assert_eq!(refused, Err("LED_OUTPUT_PORT_OPEN_FAILED"));
    }
    sender
        .send("COM43", &[1])
        .expect("another port is not held back");
    assert_eq!(opens.load(Ordering::SeqCst), 2);

    sender.port_back("COM42");
    sender.send("COM42", &[3]).expect("open again");
    assert_eq!(opens.load(Ordering::SeqCst), 3);
}

// ---------------------------------------------------------------------------
// How far a strip may still be lit
// ---------------------------------------------------------------------------

/// Sends a frame for a strip of `strip` LEDs as a run does: one byte an LED, black past the strip.
fn show(sender: &dyn LedPacketSender, strip: usize) -> Result<(), LedOutputError> {
    let (packet, leds) = frame(sender, strip);
    sender.send_frame("COM1", &packet, leds)
}

fn frame(sender: &dyn LedPacketSender, strip: usize) -> (Vec<u8>, PacketLeds) {
    let leds = sender.reach("COM1").packet_for(strip);
    let mut packet = vec![1; strip];
    packet.resize(leds.sent, 0);
    (packet, leds)
}

fn lit_and_long(log: &PortLog) -> Vec<(usize, usize)> {
    let lit = |packet: &Vec<u8>| packet.iter().filter(|led| **led == 1).count();
    let packets = log.packets();
    packets.iter().map(|one| (lit(one), one.len())).collect()
}

#[test]
fn a_strip_that_got_shorter_is_sent_three_frames_to_its_old_end() {
    let (sender, logs) = scripted_sender(PortScript::default(), WriterPacing::NONE);
    for strip in [180, 180, 104, 104, 104, 104, 120, 120] {
        show(&sender, strip).unwrap();
        sender.wait_idle("COM1");
    }
    assert_eq!(
        lit_and_long(&first_log(&logs)),
        [
            (180, 180),
            (180, 180),
            (104, 180),
            (104, 180),
            (104, 180),
            (104, 104),
            (120, 120),
            (120, 120)
        ]
    );
}
