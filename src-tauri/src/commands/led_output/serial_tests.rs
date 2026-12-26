//! The bridge, the packet sender, and the writer thread that keeps the caller
//! off the port.

use std::io::Write;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::serial::{
    LedOutputBridge, LedOutputError, LedPacketSender, PacketLeds, PortPacket, PortReach,
    WriterPacing,
};
use super::test_support::{connected_state, FakePort, FakeSender};
use crate::test_wait::{wait_until, Gate, FAR_OFF};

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

#[test]
fn disconnect_session_removes_cached_handle_and_forces_reopen() {
    let open_count = Arc::new(AtomicUsize::new(0));
    let open_count_for_factory = Arc::clone(&open_count);
    let sender =
        super::serial::SerialLedPacketSender::with_port_factory_for_tests(move |_port_name| {
            open_count_for_factory.fetch_add(1, Ordering::SeqCst);
            Ok(Box::new(FakePort::default()))
        });

    sender.send("COM42", &[1, 2, 3]).expect("first write");
    assert_eq!(
        open_count.load(Ordering::SeqCst),
        1,
        "one open after first send"
    );

    sender.disconnect_session("COM42");

    sender
        .send("COM42", &[4, 5, 6])
        .expect("send after disconnect reopens");
    assert_eq!(
        open_count.load(Ordering::SeqCst),
        2,
        "port must be reopened after disconnect_session"
    );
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

    fn write_times(&self) -> Vec<Instant> {
        let writes = self.writes.lock().expect("writes lock");
        writes.iter().map(|(at, _)| *at).collect()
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

/// A sender whose writers hold each new port's first byte back for `settle`.
/// Each open gets a fresh port; the logs are per open, in order.
fn settling_sender(
    settle: Duration,
) -> (
    super::serial::SerialLedPacketSender,
    Arc<Mutex<Vec<Arc<PortLog>>>>,
) {
    let logs: Arc<Mutex<Vec<Arc<PortLog>>>> = Arc::default();
    let logs_for_factory = Arc::clone(&logs);
    let sender = super::serial::SerialLedPacketSender::with_settle_for_tests(
        move |_port_name| {
            let log = Arc::new(PortLog::default());
            logs_for_factory
                .lock()
                .expect("logs lock")
                .push(Arc::clone(&log));
            Ok(Box::new(ScriptedPort {
                log,
                script: PortScript::default(),
            }) as Box<dyn Write + Send>)
        },
        settle,
    );
    (sender, logs)
}

fn log_of(logs: &Mutex<Vec<Arc<PortLog>>>, open: usize) -> Arc<PortLog> {
    Arc::clone(&logs.lock().expect("logs lock")[open])
}

const SETTLE: Duration = Duration::from_millis(100);

/// A port opened at `opened_at` over `settling_sender(FAR_OFF)` has not settled yet, so nothing that
/// happened since has waited for it.
fn still_settling(opened_at: Instant) -> bool {
    opened_at.elapsed() < FAR_OFF
}

// Connect opens, settles, verifies and drops its handle, so this open is a
// second DTR assert. Without the settle frame 1 lands in the bootloader.
#[test]
fn the_first_frame_waits_out_the_settle_but_the_caller_does_not() {
    let (sender, logs) = settling_sender(SETTLE);
    let opened_at = Instant::now();

    sender.send("COM42", &[1, 2, 3]).expect("first write");
    sender.wait_idle("COM42");
    let first_write = log_of(&logs, 0).write_times()[0];
    assert!(first_write.duration_since(opened_at) >= SETTLE);

    let (sender, _logs) = settling_sender(FAR_OFF);
    let opened_at = Instant::now();
    sender.send("COM42", &[1, 2, 3]).expect("queued");
    assert!(still_settling(opened_at), "the caller waited it out");
}

// The 2 s cost is only acceptable once. Paying it per frame would put the
// capture-to-output path 40x over its budget.
#[test]
fn the_settle_is_per_session_not_per_frame() {
    let (sender, logs) = settling_sender(SETTLE);
    sender.send("COM42", &[1]).expect("first write");
    sender.wait_idle("COM42");

    let held_back = sender.writer_held_back("COM42");
    sender.send("COM42", &[2]).expect("second write");
    sender.wait_idle("COM42");
    assert_eq!(
        sender.writer_held_back("COM42"),
        held_back,
        "a later frame waited again"
    );

    // A reopen is a fresh DTR assert, so it settles again.
    sender.disconnect_session("COM42");
    let reopened_at = Instant::now();
    sender.send("COM42", &[3]).expect("write after reopen");
    sender.wait_idle("COM42");
    assert!(log_of(&logs, 1).write_times()[0].duration_since(reopened_at) >= SETTLE);
}

#[test]
fn a_port_that_will_not_open_fails_at_once_with_its_code() {
    let sender = super::serial::SerialLedPacketSender::with_settle_for_tests(
        |_port_name| Err(LedOutputError::new("LED_OUTPUT_PORT_OPEN_FAILED", None)),
        FAR_OFF,
    );
    let started = Instant::now();

    let error = sender.send("COM42", &[1, 2, 3]).expect_err("open fails");

    assert_eq!(error.code, "LED_OUTPUT_PORT_OPEN_FAILED");
    assert!(still_settling(started));
}

// The sessions lock used to be held across the settle, so opening strip B
// froze strip A for two seconds.
#[test]
fn opening_one_port_does_not_hold_back_another() {
    let (mut sender, logs) = settling_sender(Duration::ZERO);
    sender.send("COM-A", &[1]).expect("A opens");
    sender.wait_idle("COM-A");
    sender.settle_for_tests(FAR_OFF);

    let b_opened_at = Instant::now();
    sender.send("COM-B", &[2]).expect("B opens");
    sender.send("COM-A", &[3]).expect("A keeps sending");
    sender.wait_idle("COM-A");

    assert_eq!(log_of(&logs, 0).packets(), [[1], [3]]);
    assert!(still_settling(b_opened_at), "A waited behind B's settle");
    assert!(log_of(&logs, 1).packets().is_empty(), "B is still settling");
}

// An unplug or a port switch during the settle must let the port go at once,
// or a reopen finds it still held for up to two seconds.
#[test]
fn a_session_dropped_while_settling_lets_go_without_writing() {
    let (sender, logs) = settling_sender(FAR_OFF);
    let opened_at = Instant::now();
    sender.send("COM42", &[1, 2, 3]).expect("opens");
    wait_until("the writer waits with it", || {
        sender.writer_held_back("COM42") > 0
    });

    sender.disconnect_session("COM42");

    let log = log_of(&logs, 0);
    wait_until("the port is let go", || log.dropped.load(Ordering::SeqCst));
    assert!(still_settling(opened_at), "the drop waited for the settle");
    assert_eq!(log.writes_started.load(Ordering::SeqCst), 0);
}

// Solid's one-shot write confirms its own outcome; its time budget starts
// once the port has settled, not when it was queued.
#[test]
fn a_one_shot_write_on_a_fresh_port_waits_out_the_settle() {
    let (sender, logs) = settling_sender(SETTLE);

    sender
        .send_and_wait("COM42", &[9])
        .expect("confirmed after the settle");

    assert_eq!(log_of(&logs, 0).packets(), vec![vec![9]]);
}

fn first_log(logs: &Mutex<Vec<Arc<PortLog>>>) -> Arc<PortLog> {
    Arc::clone(&logs.lock().expect("logs lock")[0])
}

const PACING_100MS: WriterPacing = WriterPacing {
    after_start: |_, _| Duration::from_millis(100),
    ..WriterPacing::NONE
};

const PACING_FAR_OFF: WriterPacing = WriterPacing {
    after_start: |_, _| FAR_OFF,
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
fn a_slow_link_never_blocks_the_sender() {
    // The worker used to wait out every write and then a flush on top.
    let link = Gate::default();
    let (sender, logs) = scripted_sender(ports_behind(&link), WriterPacing::NONE);

    for byte in 1..6_u8 {
        sender.send("COM1", &[byte]).expect("send");
        assert!(
            first_log(&logs).packets().is_empty(),
            "send {byte} waited on the port"
        );
    }
    link.open();
    sender.wait_idle("COM1");
    assert_eq!(
        first_log(&logs).packets().last(),
        Some(&vec![5]),
        "the newest packet is the one that ends up on the wire"
    );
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
fn the_next_packet_waits_out_the_previous_one_on_the_wire() {
    let (sender, logs) = scripted_sender(PortScript::default(), PACING_100MS);

    // Before the first of them: the port notes a write some time after the writer began it.
    let before = Instant::now();
    sender.send("COM1", &[1]).expect("send");
    sender.wait_idle("COM1");
    sender.send("COM1", &[2]).expect("send");
    sender.wait_idle("COM1");

    let times = first_log(&logs).write_times();
    assert_eq!(times.len(), 2);
    assert!(
        times[1].duration_since(before) >= Duration::from_millis(100),
        "packet 2 started {:?} after packet 1, inside its wire time",
        times[1].duration_since(before)
    );
}

#[test]
fn link_pacing_is_the_wire_time_plus_its_margin() {
    // 498 bytes is a 164-LED RGB frame: 43.23 ms at 11 520 bytes/s.
    let paced = super::wire::link_pacing(498, 115_200);
    assert!(
        paced > Duration::from_micros(44_000) && paced < Duration::from_micros(44_200),
        "got {paced:?}"
    );
    assert!(paced > super::wire::wire_duration(498, 115_200));
}

/// The number a user sees as the delay of a strip ends here, so it is told for the packet that
/// really went and not for the moment it was handed over.
#[test]
fn a_packet_is_out_its_wire_time_after_the_writer_starts_it() {
    use super::wire::wire_duration;
    let frame = [0u8; 498];
    let wire = wire_duration(frame.len(), 115_200);
    assert!((43.2..43.3).contains(&(wire.as_secs_f64() * 1000.0)));
    let (sender, _logs) = scripted_sender(PortScript::default(), WriterPacing::LINK);
    assert_eq!(sender.last_byte_at("COM8"), None, "nothing was sent");

    let before = Instant::now();
    sender.send("COM8", &frame).expect("first");
    sender.wait_idle("COM8");
    let first = sender.last_byte_at("COM8").expect("the writer knows");
    assert!((before + wire..=Instant::now() + wire).contains(&first));

    // The wire is taken: this one waits for it, and that is told before it starts.
    sender.send("COM8", &frame).expect("second");
    let expected = sender.last_byte_at("COM8").expect("the writer knows");
    sender.wait_idle("COM8");
    let second = sender.last_byte_at("COM8").expect("the writer knows");
    for told in [expected, second] {
        assert!(told >= first + wire, "{:?} after", told - first);
    }
}

/// What each open of a port was given, with what was written to it.
type Opens = Arc<Mutex<Vec<(String, u32, Arc<PortLog>)>>>;

fn sender_that_notes_speeds() -> (super::serial::SerialLedPacketSender, Opens) {
    let opens = Opens::default();
    let noted = Arc::clone(&opens);
    let sender =
        super::serial::SerialLedPacketSender::with_speeds_for_tests(move |port_name, baud| {
            let log = Arc::new(PortLog::default());
            noted
                .lock()
                .unwrap()
                .push((port_name.to_string(), baud, Arc::clone(&log)));
            Ok(Box::new(ScriptedPort {
                log,
                script: PortScript::default(),
            }))
        });
    (sender, opens)
}

fn speeds(opens: &Opens) -> Vec<(String, u32)> {
    let opens = opens.lock().unwrap();
    opens
        .iter()
        .map(|(port, baud, _)| (port.clone(), *baud))
        .collect()
}

#[test]
fn a_port_is_opened_again_when_its_speed_changes_and_only_then() {
    let (sender, opens) = sender_that_notes_speeds();
    sender.send("COM1", &[1]).expect("sent");
    sender.set_speed("COM1", 115_200);
    sender.send("COM1", &[2]).expect("sent");
    assert_eq!(speeds(&opens), [("COM1".to_string(), 115_200)]);

    sender.set_speed("COM1", 500_000);
    assert!(
        opens.lock().unwrap()[0].2.dropped.load(Ordering::SeqCst),
        "the port is let go before it is opened at the new speed"
    );
    sender.set_speed("COM1", 500_000);
    sender.send("COM1", &[3]).expect("sent");
    sender.send("COM2", &[4]).expect("sent");
    sender.set_speed("COM1", 115_200);
    sender.send("COM1", &[5]).expect("sent");
    assert_eq!(
        speeds(&opens),
        [
            ("COM1", 115_200),
            ("COM1", 500_000),
            ("COM2", 115_200),
            ("COM1", 115_200)
        ]
        .map(|(port, baud)| (port.to_string(), baud))
    );
}

/// An unplugged strip comes back at the speed it had.
#[test]
fn a_reopened_port_keeps_its_speed() {
    let (sender, opens) = sender_that_notes_speeds();
    sender.set_speed("COM1", 921_600);
    sender.send("COM1", &[1]).expect("sent");
    sender.port_lost("COM1");
    sender.port_back("COM1");
    sender.send("COM1", &[2]).expect("sent");
    assert_eq!(speeds(&opens), vec![("COM1".to_string(), 921_600); 2]);
}

/// The writer's real pace over a port that is told its speed.
#[test]
fn packets_keep_the_distance_of_their_speed() {
    let frame = [0u8; 498];
    for baud in super::wire::SERIAL_BAUD_RATES {
        let (sender, opens) = sender_that_notes_speeds();
        sender.set_speed("COM1", baud);
        // Before the first of them: the port notes a write some time after the writer began it.
        let before = Instant::now();
        for _ in 0..5 {
            sender.send("COM1", &frame).expect("queued");
            sender.wait_idle("COM1");
        }
        let told = sender.last_byte_at("COM1").expect("the writer knows");
        let started = opens.lock().unwrap()[0].2.write_times();
        assert_eq!(started.len(), 5);
        let pace = super::wire::link_pacing(frame.len(), baud);
        assert!(
            started[4] - before >= pace * 4,
            "{baud}: {:?} for a pace of {pace:?}",
            (started[4] - before) / 4
        );
        let wire = super::wire::wire_duration(frame.len(), baud);
        assert!(
            told <= started[4] + wire,
            "{baud}: the last byte is told late"
        );
    }
}

/// Solid is sent once and not repeated, so the last packet of a drag must find the board listening.
#[test]
fn a_packet_after_a_drained_one_waits_until_the_board_has_shown_it() {
    let frame = [0u8; 498];
    for baud in super::wire::SERIAL_BAUD_RATES {
        let (sender, opens) = sender_that_notes_speeds();
        sender.set_speed("COM1", baud);
        for _ in 0..2 {
            sender.send_and_wait("COM1", &frame).expect("written");
        }
        let started = opens.lock().unwrap()[0].2.write_times();
        let shows = super::wire::deaf_for(frame.len(), baud);
        assert_eq!(shows.is_zero(), baud == 115_200);
        assert!(
            started[1] - started[0] >= shows,
            "{baud}: {:?} for a board that shows for {shows:?}",
            started[1] - started[0]
        );
    }
}

#[test]
fn the_writer_runs_ahead_of_what_fills_the_processor_and_its_caller_does_not() {
    use crate::commands::thread_priority::has_asked;

    struct NotesPriority(Arc<AtomicBool>);
    impl Write for NotesPriority {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.store(has_asked(), Ordering::SeqCst);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    std::thread::spawn(|| {
        let raised = Arc::new(AtomicBool::new(false));
        let noted = Arc::clone(&raised);
        let sender =
            super::serial::SerialLedPacketSender::with_port_factory_for_tests(move |_port_name| {
                Ok(Box::new(NotesPriority(Arc::clone(&noted))))
            });
        sender.send_and_wait("COM1", &[1]).expect("written");
        assert!(raised.load(Ordering::SeqCst));
        assert!(!has_asked(), "a command that sends stays where it was");
    })
    .join()
    .expect("the writer is raised, its caller not");
}

/// One wait for a packet and one for the wire is all that wakes the writer; the third is room for a
/// wake nobody asked for.
#[test]
fn the_writer_wakes_for_its_packets_alone() {
    const PACKETS: usize = 50;
    let (sender, logs) = scripted_sender(PortScript::default(), WriterPacing::NONE);
    for n in 0..PACKETS {
        sender.send("COM7", &[n as u8]).expect("queued");
        sender.wait_idle("COM7");
    }
    assert_eq!(first_log(&logs).packets().len(), PACKETS);
    let waits = sender.writer_waits("COM7");
    assert!(waits <= PACKETS * 3, "{waits} waits for {PACKETS} packets");
}

#[test]
fn streaming_never_drains_the_port() {
    let (sender, logs) = scripted_sender(PortScript::default(), WriterPacing::NONE);
    for byte in 0..5_u8 {
        sender.send("COM1", &[byte]).expect("send");
        sender.wait_idle("COM1");
    }
    assert_eq!(first_log(&logs).flushes.load(Ordering::SeqCst), 0);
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

#[test]
fn send_and_wait_reports_its_own_outcome() {
    let (sender, logs) = scripted_sender(PortScript::default(), PACING_100MS);
    sender
        .send_and_wait("COM1", &[7])
        .expect("written and drained");
    let log = first_log(&logs);
    assert_eq!(log.packets(), vec![vec![7]]);
    assert_eq!(log.flushes.load(Ordering::SeqCst), 1);

    let failing = PortScript {
        fail_writes: true,
        ..PortScript::default()
    };
    let (sender, _) = scripted_sender(failing, WriterPacing::NONE);
    let error = sender.send_and_wait("COM1", &[7]).expect_err("write fails");
    assert_eq!(error.code, "LED_OUTPUT_WRITE_FAILED");

    let failing_drain = PortScript {
        fail_flushes: true,
        ..PortScript::default()
    };
    let (sender, logs) = scripted_sender(failing_drain, WriterPacing::NONE);
    let error = sender.send_and_wait("COM1", &[7]).expect_err("drain fails");
    assert_eq!(error.code, "LED_OUTPUT_FLUSH_FAILED");
    sender
        .send("COM1", &[8])
        .expect("the failed session was removed");
    assert_eq!(logs.lock().unwrap().len(), 2);
}

#[test]
fn disconnect_interrupts_a_pacing_wait_and_closes_the_port() {
    let (sender, logs) = scripted_sender(PortScript::default(), PACING_FAR_OFF);
    let started = Instant::now();
    sender.send("COM1", &[1]).expect("send");
    sender.wait_idle("COM1");
    sender
        .send("COM1", &[2])
        .expect("queued behind a wire that is not free for long");
    wait_until("the writer waits with it", || {
        sender.writer_held_back("COM1") > 0
    });

    sender.disconnect_session("COM1");
    let log = first_log(&logs);
    wait_until("the port is closed", || log.dropped.load(Ordering::SeqCst));
    assert!(started.elapsed() < FAR_OFF, "it waited for the wire");
    assert_eq!(
        log.packets(),
        vec![vec![1]],
        "nothing is written after close"
    );
}

#[test]
fn a_wedged_write_is_detached_instead_of_stalling_disconnect() {
    let wedged = Gate::default();
    let (sender, logs) = scripted_sender(ports_behind(&wedged), WriterPacing::NONE);
    sender.send("COM1", &[1]).expect("send");
    wedged.wait_for_one();

    let started = Instant::now();
    sender.disconnect_session("COM1");
    assert!(started.elapsed() >= super::serial::WRITER_EXIT_TIMEOUT);
    let log = first_log(&logs);
    assert!(
        log.packets().is_empty() && !log.dropped.load(Ordering::SeqCst),
        "disconnect waited for the write"
    );
    wedged.open();
}

#[test]
fn bridge_disconnect_session_delegates_to_sender() {
    let sender = Arc::new(FakeSender::successful());
    let bridge = LedOutputBridge::from_sender(sender.clone());

    bridge.disconnect_session("COM5");

    assert_eq!(sender.disconnected_ports(), vec!["COM5".to_string()]);
}

#[test]
fn a_failed_write_is_reported_even_to_a_waiter_woken_while_the_port_closes() {
    // The write fails, and closing the port takes a while; a second send lands
    // in that window and wakes the first caller, which is still waiting.
    let closing = Gate::default();
    let script = PortScript {
        fail_writes: true,
        closes_behind: Some(closing.clone()),
        ..PortScript::default()
    };
    let (sender, _logs) = scripted_sender(script, WriterPacing::NONE);
    let sender = Arc::new(sender);
    let waiter = {
        let sender = Arc::clone(&sender);
        std::thread::spawn(move || sender.send_and_wait("COM1", &[1]))
    };
    closing.wait_for_one();
    let second = std::thread::spawn(move || sender.send("COM1", &[2]));
    let result = waiter.join().expect("waiter thread");
    closing.open();
    let _ = second.join().expect("second sender's thread");
    assert!(
        result.is_err(),
        "a failed write must not read as done: {result:?}"
    );
}

/// A port slow to open (CH340, FTDI) holds back only its own frames.
#[test]
fn a_slow_port_open_does_not_hold_back_another_ports_frames() {
    let slow_port = Gate::default();
    let b_is_open = Arc::new(AtomicBool::new(false));
    let (gate, opened) = (slow_port.clone(), Arc::clone(&b_is_open));
    let sender = Arc::new(
        super::serial::SerialLedPacketSender::with_port_factory_for_tests(move |port_name| {
            if port_name == "COM-B" {
                gate.pass();
                opened.store(true, Ordering::SeqCst);
            }
            Ok(Box::new(FakePort::default()) as Box<dyn Write + Send>)
        }),
    );
    sender.send("COM-A", &[1]).expect("A opens");

    let slow = Arc::clone(&sender);
    let opening = std::thread::spawn(move || slow.send("COM-B", &[2]).expect("B opens"));
    slow_port.wait_for_one();

    for _ in 0..5 {
        sender.send("COM-A", &[3]).expect("A sends");
        sender.wait_idle("COM-A");
    }
    let waited = b_is_open.load(Ordering::SeqCst);
    assert!(!waited, "A waited behind B's open");
    slow_port.open();
    opening.join().expect("B's thread");
}

/// Two callers for a port no one has opened yet open it once between them.
#[test]
fn callers_racing_for_one_port_open_it_once() {
    let opens = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&opens);
    let sender = Arc::new(
        super::serial::SerialLedPacketSender::with_port_factory_for_tests(move |_| {
            counted.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(100));
            Ok(Box::new(FakePort::default()) as Box<dyn Write + Send>)
        }),
    );
    let threads: Vec<_> = (0..2)
        .map(|i| {
            let sender = Arc::clone(&sender);
            std::thread::spawn(move || sender.send("COM42", &[i]).expect("send"))
        })
        .collect();
    for thread in threads {
        thread.join().expect("sender thread");
    }
    assert_eq!(opens.load(Ordering::SeqCst), 1);
}

/// A disconnect that lands while the port is still opening closes what that open returns.
#[test]
fn a_port_disconnected_while_opening_is_not_kept() {
    let opens = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&opens);
    let slow_port = Gate::default();
    let gate = slow_port.clone();
    let sender = Arc::new(
        super::serial::SerialLedPacketSender::with_port_factory_for_tests(move |_| {
            counted.fetch_add(1, Ordering::SeqCst);
            gate.pass();
            Ok(Box::new(FakePort::default()) as Box<dyn Write + Send>)
        }),
    );
    let slow = Arc::clone(&sender);
    let opening = std::thread::spawn(move || slow.send("COM42", &[1]));
    slow_port.wait_for_one();
    sender.disconnect_session("COM42");
    slow_port.open();
    let first = opening.join().expect("opening thread");
    assert_eq!(
        first.map_err(|e| e.code),
        Err("LED_OUTPUT_PORT_UNAVAILABLE")
    );
    sender
        .send("COM42", &[2])
        .expect("the next send opens afresh");
    assert_eq!(opens.load(Ordering::SeqCst), 2);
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

/// Every open resets the board, so what only repeats a frame never makes one.
#[test]
fn a_repeat_goes_out_over_an_open_port_and_opens_none() {
    let (sender, logs) = scripted_sender(PortScript::default(), WriterPacing::NONE);
    let again = |sender: &dyn LedPacketSender| sender.repeat("COM8", &[1], PacketLeds::default());
    assert_eq!(again(&sender), Ok(false));
    assert!(logs.lock().unwrap().is_empty());

    sender.send_and_wait("COM8", &[1]).expect("written");
    assert_eq!(again(&sender), Ok(true));
    sender.wait_idle("COM8");
    assert_eq!(first_log(&logs).write_times().len(), 2);

    sender.port_lost("COM8");
    assert_eq!(again(&sender), Ok(false));
    assert_eq!(logs.lock().unwrap().len(), 1);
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

/// The start queues its first frame and goes on, and a frame that is replaced while the port settles does no
/// harm, on a port that was opened anew.
#[test]
fn every_frame_goes_to_the_old_end_until_three_are_written() {
    let (mut sender, logs) = scripted_sender(PortScript::default(), WriterPacing::NONE);
    show(&sender, 180).unwrap();
    sender.wait_idle("COM1");
    sender.disconnect_session("COM1");

    let settle = Duration::from_millis(300);
    sender.settle_for_tests(settle);
    let opened_at = Instant::now();
    for _ in 0..5 {
        show(&sender, 104).unwrap();
    }
    let gave_five = opened_at.elapsed();
    assert!(log_of(&logs, 1).packets().is_empty() || gave_five >= settle);
    sender.wait_idle("COM1");
    for _ in 0..3 {
        show(&sender, 104).unwrap();
        sender.wait_idle("COM1");
    }
    assert_eq!(
        lit_and_long(&log_of(&logs, 1)),
        [(104, 180), (104, 180), (104, 180), (104, 104)]
    );
}

/// An Off that comes before the frame it follows was written: that one is on its way, and may light it all.
#[test]
fn a_frame_that_is_on_its_way_counts_as_shown() {
    let link = Gate::default();
    let (sender, logs) = scripted_sender(ports_behind(&link), WriterPacing::NONE);
    show(&sender, 180).unwrap();
    link.wait_for_one();
    show(&sender, 104).unwrap();
    link.open();
    sender.wait_idle("COM1");
    assert_eq!(lit_and_long(&first_log(&logs)), [(180, 180), (104, 180)]);
}

/// The short one that is written says nothing of a longer one that waits behind it.
#[test]
fn a_longer_frame_that_waits_keeps_the_reach() {
    let link = Gate::default();
    let (sender, _logs) = scripted_sender(ports_behind(&link), WriterPacing::NONE);
    show(&sender, 104).unwrap();
    link.wait_for_one();
    show(&sender, 180).unwrap();
    assert_eq!(sender.reach("COM1").packet_for(60).sent, 180);
    link.open();
    sender.wait_idle("COM1");
    assert_eq!(sender.reach("COM1").packet_for(60).sent, 180);
}

/// A frame that is as long as its strip says nothing of a shorter one.
#[test]
fn a_whole_frame_that_fails_fails_as_before_and_leaves_the_reach() {
    let script = PortScript {
        fail_writes: true,
        ..PortScript::default()
    };
    let (sender, _logs) = scripted_sender(script, WriterPacing::NONE);
    show(&sender, 180).unwrap();
    sender.wait_idle("COM1");
    let failure = show(&sender, 104).unwrap_err();
    assert_eq!(failure.code, "LED_OUTPUT_WRITE_FAILED");
    assert_eq!(sender.reach("COM1").packet_for(104).sent, 180);
}

/// Shows `strip` until the port takes one, over the failures it reports, and says how many frames that took.
fn show_until_taken(
    sender: &super::serial::SerialLedPacketSender,
    logs: &Arc<Mutex<Vec<Arc<PortLog>>>>,
    strip: usize,
) -> usize {
    let written = || {
        let logs = logs.lock().unwrap();
        logs.iter().map(|log| log.packets().len()).sum::<usize>()
    };
    let before = written();
    for n in 1..=8 {
        let _ = show(sender, strip);
        sender.wait_idle("COM1");
        if written() > before {
            return n;
        }
    }
    panic!("no frame of {strip} was taken");
}

/// 4096 typed by mistake: the port never takes that much in time, and the frames of the corrected strip went on
/// being as long.
#[test]
fn a_strip_is_lit_again_after_a_length_its_port_never_took() {
    let script = PortScript {
        takes: 200,
        ..PortScript::default()
    };
    let (sender, logs) = scripted_sender(script, WriterPacing::NONE);
    show(&sender, 104).unwrap();
    sender.wait_idle("COM1");
    show(&sender, 4096).unwrap();
    sender.wait_idle("COM1");
    // The failure of the long one, the corrected one as long and its failure: then it is lit.
    assert!(show_until_taken(&sender, &logs, 104) <= 4);
    let logs = logs.lock().unwrap();
    assert_eq!(lit_and_long(logs.last().unwrap()), [(104, 104)]);
}

/// The one after a padded frame that failed goes out, as long as the strip, and so do those behind it.
#[test]
fn a_padded_frame_that_fails_once_is_followed_by_a_short_one() {
    let script = PortScript {
        takes: 104,
        refuses: 1,
        ..PortScript::default()
    };
    let (sender, logs) = scripted_sender(script, WriterPacing::NONE);
    sender.reach("COM1").given(PacketLeds {
        strip: 180,
        sent: 180,
    });
    show(&sender, 104).unwrap();
    sender.wait_idle("COM1");
    assert_eq!(
        show(&sender, 104).unwrap_err().code,
        "LED_OUTPUT_WRITE_FAILED"
    );
    for _ in 0..2 {
        show(&sender, 104).unwrap();
        sender.wait_idle("COM1");
    }
    let last = logs.lock().unwrap().last().unwrap().clone();
    assert_eq!(lit_and_long(&last), [(104, 104), (104, 104)]);
}

/// A one-shot write is one written frame like any other; and each port has its own reach.
#[test]
fn a_write_that_is_waited_for_counts_as_one() {
    let (sender, _logs) = scripted_sender(PortScript::default(), WriterPacing::NONE);
    show(&sender, 180).unwrap();
    for left in [180, 180, 104] {
        let (packet, leds) = frame(&sender, 104);
        assert_eq!(leds.sent, 180);
        let port = "COM1".to_string();
        let sent = sender.send_all_and_wait(&[PortPacket { port, packet, leds }]);
        assert_eq!(sent, [Ok(())]);
        assert_eq!(sender.reach("COM1").packet_for(104).sent, left);
    }
    assert_eq!(sender.reach("COM2").packet_for(104).sent, 104);
}

/// What a written frame says of the strip is what it covered, and what waits behind it is not out yet.
#[test]
fn the_reach_falls_no_further_than_what_was_covered_and_what_waits() {
    let reach = PortReach::default();
    let shown = |strip, sent, waiting| {
        let leds = PacketLeds { strip, sent };
        reach.given(leds);
        reach.written(leds, waiting);
        reach.packet_for(1).sent
    };
    assert_eq!(shown(180, 180, 0), 180);
    // Encoded before the longer one was given.
    for _ in 0..3 {
        assert_eq!(shown(104, 104, 0), 180);
    }
    assert_eq!(shown(104, 180, 0), 180);
    // Lit to its end once more: the count begins again.
    assert_eq!(shown(180, 180, 0), 180);
    assert_eq!(shown(104, 180, 0), 180);
    assert_eq!(shown(104, 180, 0), 180);
    // A frame for 150 waits.
    assert_eq!(shown(104, 180, 150), 150);
    for left in [150, 150, 104] {
        assert_eq!(shown(104, 150, 0), left);
    }
    // Shorter still while it is covered: what the longer ones lit was covered by none of them.
    assert_eq!(shown(60, 104, 0), 104);
    assert_eq!(shown(60, 104, 0), 104);
    for left in [104, 104, 30] {
        assert_eq!(shown(30, 104, 0), left);
    }
}

#[test]
fn a_frame_that_waits_behind_a_written_one_keeps_the_reach_it_needs() {
    let link = Gate::default();
    let (sender, _logs) = scripted_sender(ports_behind(&link), PACING_FAR_OFF);
    let whole = PacketLeds {
        strip: 180,
        sent: 180,
    };
    sender.reach("COM1").given(whole);
    for _ in 0..2 {
        sender.reach("COM1").written(
            PacketLeds {
                strip: 104,
                ..whole
            },
            0,
        );
    }
    show(&sender, 104).unwrap();
    link.wait_for_one();
    show(&sender, 150).unwrap();
    link.open();
    let reach = || sender.reach("COM1").packet_for(1).sent;
    wait_until("the first one was not written", || reach() < 180);
    assert_eq!(reach(), 150);
}
