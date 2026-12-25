//! The bridge, the packet sender, and the writer thread that keeps the caller
//! off the port.

use std::io::Write;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::serial::{LedOutputBridge, LedOutputError, LedPacketSender, WriterPacing};
use super::test_support::{connected_state, FakePort, FakeSender};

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

#[derive(Clone, Copy, Default)]
struct PortScript {
    write_takes: Duration,
    fail_writes: bool,
    fail_flushes: bool,
    /// How long closing the port takes (a USB driver tearing down).
    close_takes: Duration,
}

struct ScriptedPort {
    log: Arc<PortLog>,
    script: PortScript,
}

impl Write for ScriptedPort {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let started = Instant::now();
        self.log.writes_started.fetch_add(1, Ordering::SeqCst);
        std::thread::sleep(self.script.write_takes);
        if self.script.fail_writes {
            return Err(std::io::ErrorKind::BrokenPipe.into());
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
        std::thread::sleep(self.script.close_takes);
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

const SETTLE: Duration = Duration::from_millis(300);

// Connect opens, settles, verifies and drops its handle, so this open is a
// second DTR assert. Without the settle frame 1 lands in the bootloader.
#[test]
fn the_first_frame_waits_out_the_settle_but_the_caller_does_not() {
    let (sender, logs) = settling_sender(SETTLE);
    let opened_at = Instant::now();

    sender.send("COM42", &[1, 2, 3]).expect("first write");
    let returned_after = opened_at.elapsed();
    sender.wait_idle("COM42");

    assert!(
        returned_after < SETTLE / 3,
        "send blocked for {returned_after:?}"
    );
    let first_write = log_of(&logs, 0).write_times()[0];
    assert!(first_write.duration_since(opened_at) >= SETTLE);
}

// The 2 s cost is only acceptable once. Paying it per frame would put the
// capture-to-output path 40x over its budget.
#[test]
fn the_settle_is_per_session_not_per_frame() {
    let (sender, logs) = settling_sender(SETTLE);
    sender.send("COM42", &[1]).expect("first write");
    sender.wait_idle("COM42");

    let settled = Instant::now();
    sender.send("COM42", &[2]).expect("second write");
    sender.wait_idle("COM42");
    assert!(settled.elapsed() < SETTLE / 3, "a later frame waited again");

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
        SETTLE,
    );
    let started = Instant::now();

    let error = sender.send("COM42", &[1, 2, 3]).expect_err("open fails");

    assert_eq!(error.code, "LED_OUTPUT_PORT_OPEN_FAILED");
    assert!(started.elapsed() < SETTLE / 3);
}

// The sessions lock used to be held across the settle, so opening strip B
// froze strip A for two seconds.
#[test]
fn opening_one_port_does_not_hold_back_another() {
    let (sender, logs) = settling_sender(SETTLE);
    sender.send("COM-A", &[1]).expect("A opens");
    sender.wait_idle("COM-A");

    let b_opened_at = Instant::now();
    sender.send("COM-B", &[2]).expect("B opens");
    sender.send("COM-A", &[3]).expect("A keeps sending");
    sender.wait_idle("COM-A");

    let a_second_write = log_of(&logs, 0).write_times()[1];
    assert!(
        a_second_write.duration_since(b_opened_at) < SETTLE / 3,
        "A waited {:?} behind B's settle",
        a_second_write.duration_since(b_opened_at)
    );
    assert!(log_of(&logs, 1).packets().is_empty(), "B is still settling");
}

// An unplug or a port switch during the settle must let the port go at once,
// or a reopen finds it still held for up to two seconds.
#[test]
fn a_session_dropped_while_settling_lets_go_without_writing() {
    let (sender, logs) = settling_sender(Duration::from_secs(5));
    sender.send("COM42", &[1, 2, 3]).expect("opens");

    let started = Instant::now();
    sender.disconnect_session("COM42");

    assert!(
        started.elapsed() < Duration::from_secs(1),
        "the drop waited for the settle"
    );
    let log = log_of(&logs, 0);
    assert!(log.dropped.load(Ordering::SeqCst), "the port is still held");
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

const PACING_1S: WriterPacing = WriterPacing {
    after_start: |_, _| Duration::from_secs(1),
    ..WriterPacing::NONE
};

const PACING_10S: WriterPacing = WriterPacing {
    after_start: |_, _| Duration::from_secs(10),
    ..WriterPacing::NONE
};

#[test]
fn a_slow_link_never_blocks_the_sender() {
    // 150 ms per write is a link far slower than any frame interval. The
    // worker used to wait out every write and then a flush on top.
    let script = PortScript {
        write_takes: Duration::from_millis(150),
        ..PortScript::default()
    };
    let (sender, logs) = scripted_sender(script, WriterPacing::NONE);

    sender
        .send("COM1", &[1])
        .expect("first send opens the port");
    for byte in 2..6_u8 {
        let started = Instant::now();
        sender.send("COM1", &[byte]).expect("send");
        assert!(
            started.elapsed() < Duration::from_millis(50),
            "send {byte} waited {:?} on the port",
            started.elapsed()
        );
    }
    sender.wait_idle("COM1");
    assert_eq!(
        first_log(&logs).packets().last(),
        Some(&vec![5]),
        "the newest packet is the one that ends up on the wire"
    );
}

#[test]
fn packets_queued_while_the_link_is_busy_collapse_to_the_newest() {
    // A second of wire time, so a stalled CI runner cannot let packet 2 out
    // on its own between the sends below.
    let (sender, logs) = scripted_sender(PortScript::default(), PACING_1S);

    sender.send("COM1", &[1]).expect("send");
    // Wait for the writer to take packet 1, so 2..=5 all land inside its wire time.
    let deadline = Instant::now() + Duration::from_secs(5);
    while first_log(&logs).packets().is_empty() {
        assert!(Instant::now() < deadline, "packet 1 never reached the port");
        std::thread::sleep(Duration::from_millis(1));
    }
    for byte in 2..=5_u8 {
        sender.send("COM1", &[byte]).expect("send");
    }
    sender.wait_idle("COM1");

    assert_eq!(first_log(&logs).packets(), vec![vec![1], vec![5]]);
}

#[test]
fn the_next_packet_waits_out_the_previous_one_on_the_wire() {
    let (sender, logs) = scripted_sender(PortScript::default(), PACING_100MS);

    sender.send("COM1", &[1]).expect("send");
    sender.wait_idle("COM1");
    sender.send("COM1", &[2]).expect("send");
    sender.wait_idle("COM1");

    let times = first_log(&logs).write_times();
    assert_eq!(times.len(), 2);
    assert!(
        times[1].duration_since(times[0]) >= Duration::from_millis(100),
        "packet 2 started {:?} after packet 1, inside its wire time",
        times[1].duration_since(times[0])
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
    let (sender, logs) = scripted_sender(PortScript::default(), PACING_10S);
    sender.send("COM1", &[1]).expect("send");
    sender.wait_idle("COM1");
    sender
        .send("COM1", &[2])
        .expect("queued behind a 10 s wire time");

    let started = Instant::now();
    sender.disconnect_session("COM1");
    assert!(
        started.elapsed() < Duration::from_millis(200),
        "disconnect took {:?}",
        started.elapsed()
    );
    let log = first_log(&logs);
    assert!(
        log.dropped.load(Ordering::SeqCst),
        "the port is closed on return"
    );
    assert_eq!(
        log.packets(),
        vec![vec![1]],
        "nothing is written after close"
    );
}

#[test]
fn a_wedged_write_is_detached_instead_of_stalling_disconnect() {
    let script = PortScript {
        write_takes: Duration::from_secs(3),
        ..PortScript::default()
    };
    let (sender, logs) = scripted_sender(script, WriterPacing::NONE);
    sender.send("COM1", &[1]).expect("send");
    let deadline = Instant::now() + Duration::from_secs(5);
    while first_log(&logs).writes_started.load(Ordering::SeqCst) == 0 {
        assert!(
            Instant::now() < deadline,
            "the writer never started packet 1"
        );
        std::thread::sleep(Duration::from_millis(1));
    }

    let started = Instant::now();
    sender.disconnect_session("COM1");
    let took = started.elapsed();
    assert!(
        took >= super::serial::WRITER_EXIT_TIMEOUT && took < Duration::from_millis(1_500),
        "disconnect took {took:?}"
    );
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
    let script = PortScript {
        fail_writes: true,
        close_takes: Duration::from_millis(300),
        ..PortScript::default()
    };
    let (sender, _logs) = scripted_sender(script, WriterPacing::NONE);
    let sender = Arc::new(sender);
    let waiter = {
        let sender = Arc::clone(&sender);
        std::thread::spawn(move || sender.send_and_wait("COM1", &[1]))
    };
    std::thread::sleep(Duration::from_millis(100));
    let _ = sender.send("COM1", &[2]);
    let result = waiter.join().expect("waiter thread");
    assert!(
        result.is_err(),
        "a failed write must not read as done: {result:?}"
    );
}

/// A port slow to open (CH340, FTDI) holds back only its own frames.
#[test]
fn a_slow_port_open_does_not_hold_back_another_ports_frames() {
    let sender = Arc::new(
        super::serial::SerialLedPacketSender::with_port_factory_for_tests(|port_name| {
            if port_name == "COM-B" {
                std::thread::sleep(Duration::from_millis(300));
            }
            Ok(Box::new(FakePort::default()) as Box<dyn Write + Send>)
        }),
    );
    sender.send("COM-A", &[1]).expect("A opens");

    let slow = Arc::clone(&sender);
    let opening = std::thread::spawn(move || slow.send("COM-B", &[2]).expect("B opens"));
    std::thread::sleep(Duration::from_millis(30));

    let mut worst = Duration::ZERO;
    for _ in 0..5 {
        let started = Instant::now();
        sender.send("COM-A", &[3]).expect("A sends");
        worst = worst.max(started.elapsed());
        std::thread::sleep(Duration::from_millis(20));
    }
    opening.join().expect("B's thread");
    assert!(
        worst < Duration::from_millis(50),
        "A waited {worst:?} behind B's open"
    );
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
    let (entered, opening_began) = std::sync::mpsc::channel();
    let (let_open, may_open) = std::sync::mpsc::channel::<()>();
    // Only the first open is held; the later ones find the channel closed.
    let may_open = std::sync::Mutex::new(may_open);
    let sender = Arc::new(
        super::serial::SerialLedPacketSender::with_port_factory_for_tests(move |_| {
            counted.fetch_add(1, Ordering::SeqCst);
            let _ = entered.send(());
            let _ = may_open.lock().unwrap().recv();
            Ok(Box::new(FakePort::default()) as Box<dyn Write + Send>)
        }),
    );
    let slow = Arc::clone(&sender);
    let opening = std::thread::spawn(move || slow.send("COM42", &[1]));
    opening_began
        .recv_timeout(Duration::from_secs(5))
        .expect("the port is opening");
    sender.disconnect_session("COM42");
    drop(let_open);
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
    assert_eq!(sender.repeat("COM8", &[1]), Ok(false));
    assert!(logs.lock().unwrap().is_empty());

    sender.send_and_wait("COM8", &[1]).expect("written");
    assert_eq!(sender.repeat("COM8", &[1]), Ok(true));
    sender.wait_idle("COM8");
    assert_eq!(first_log(&logs).write_times().len(), 2);

    sender.port_lost("COM8");
    assert_eq!(sender.repeat("COM8", &[1]), Ok(false));
    assert_eq!(logs.lock().unwrap().len(), 1);
}
