//! The DTLS send loop: newest-frame-on-hand, the send floor, and telling a
//! write failure that is just the stop in progress apart from a real fault.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use tokio::sync::oneshot::error::TryRecvError;

use super::super::frame::{build_huestream_frame, HueAreaChannel, HueColorSender, HueFrameRx};
use super::super::pulse::PulseRequest;
use super::builder::SpawnedHueSender;
use super::dtls_loop::{
    dtls_write_failed_during_stop, DtlsLoopExit, DtlsSendLoop, HUE_SENDER_MIN_INTERVAL_MS,
};
use super::entertainment::DeactivateToken;
use super::test_support::bridge_channel;

struct RecordingSocket(Arc<Mutex<Vec<Vec<u8>>>>);

impl std::io::Write for RecordingSocket {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().push(buf.to_vec());
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Item 16: the loop took a frame, slept out the send floor, then sent the
/// frame it took — up to one interval stale. Frames that arrive during the
/// sleep are newer, and the newest is the one that must go out. The floor
/// is widened here only so the frames land inside the sleep on any runner.
#[test]
fn the_dtls_loop_sends_the_newest_frame_on_hand_at_send_time() {
    let channels = vec![bridge_channel(0)];
    let metadata = HashMap::new();
    let counter = AtomicU32::new(0);
    let token = DeactivateToken::new();
    let written: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
    let frames_written = || written.lock().unwrap().len();
    let wait_for_frames = |n: usize| {
        let deadline = Instant::now() + Duration::from_secs(10);
        while frames_written() < n {
            assert!(Instant::now() < deadline, "frame {n} was never written");
            thread::sleep(Duration::from_millis(5));
        }
    };
    let expected =
        |red: u8| build_huestream_frame("area", &channels, &[(red, 0, 0)], 1.0, &metadata);
    let (sender, rx) = HueColorSender::with_mailbox(1);

    thread::scope(|scope| {
        let socket = Arc::clone(&written);
        let (channels, metadata, counter, token, rx) =
            (&channels, &metadata, &counter, &token, &rx);
        scope.spawn(move || {
            DtlsSendLoop {
                area_id: "area",
                channels,
                light_metadata: metadata,
                packet_counter: counter,
                deactivate_token: token,
                min_interval: Duration::from_secs(1),
                keepalive: Duration::from_secs(60),
                pulse_length: Duration::from_secs(4),
            }
            .run(&mut RecordingSocket(socket), rx);
        });

        sender.try_send(1, 0, 0, 1.0);
        wait_for_frames(1);
        // Wakes the loop, which then sleeps out the rest of the interval.
        sender.try_send(2, 0, 0, 1.0);
        thread::sleep(Duration::from_millis(50));
        sender.try_send(3, 0, 0, 1.0);
        sender.try_send(4, 0, 0, 1.0);
        wait_for_frames(2);
        drop(sender);
    });

    let written = written.lock().unwrap();
    assert_eq!(written.len(), 2);
    assert_eq!(written[0], expected(1));
    assert_eq!(
        written[1],
        expected(4),
        "a frame older than the newest went out"
    );
    assert_eq!(counter.load(AtomicOrdering::Relaxed), 2);
}

/// The loop must not send faster than the floor however fast frames come.
#[test]
fn the_dtls_loop_holds_the_send_floor() {
    let channels = vec![bridge_channel(0)];
    let metadata = HashMap::new();
    let counter = AtomicU32::new(0);
    let token = DeactivateToken::new();
    let written: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
    let (sender, rx) = HueColorSender::with_mailbox(1);
    let min_interval = Duration::from_millis(HUE_SENDER_MIN_INTERVAL_MS);
    let started = Instant::now();

    thread::scope(|scope| {
        let socket = Arc::clone(&written);
        let (channels, metadata, counter, token, rx) =
            (&channels, &metadata, &counter, &token, &rx);
        scope.spawn(move || {
            DtlsSendLoop {
                area_id: "area",
                channels,
                light_metadata: metadata,
                packet_counter: counter,
                deactivate_token: token,
                min_interval,
                keepalive: Duration::from_secs(60),
                pulse_length: Duration::from_secs(4),
            }
            .run(&mut RecordingSocket(socket), rx);
        });
        let mut tick = 0u8;
        while started.elapsed() < Duration::from_millis(500) {
            tick = tick.wrapping_add(1);
            sender.try_send(tick, 0, 0, 1.0);
            thread::sleep(Duration::from_millis(2));
        }
        drop(sender);
    });

    let sent = counter.load(AtomicOrdering::Relaxed) as u128;
    let ceiling = started.elapsed().as_millis() / min_interval.as_millis() + 1;
    assert!(sent >= 2, "only {sent} frames went out");
    assert!(sent <= ceiling, "{sent} frames in {:?}", started.elapsed());
}

/// A write failing under a live session is a fault and must stay ERROR.
#[test]
fn a_write_failure_on_a_live_session_is_not_a_stop() {
    let token = DeactivateToken::new();
    let (_tx, rx) = HueColorSender::with_mailbox(1);
    assert!(!dtls_write_failed_during_stop(&token, &rx));
}

/// The Off race: the foreground stop won the token and its PUT ended the
/// bridge session while a frame was in flight.
#[test]
fn a_write_failure_after_the_stop_took_the_token_is_the_stop() {
    let token = DeactivateToken::new();
    let (_tx, rx) = HueColorSender::with_mailbox(1);
    assert!(token.try_acquire());
    assert!(dtls_write_failed_during_stop(&token, &rx));
}

#[test]
fn a_write_failure_after_every_sender_handle_dropped_is_the_stop() {
    let token = DeactivateToken::new();
    let (tx, rx) = HueColorSender::with_mailbox(1);
    drop(tx);
    assert!(dtls_write_failed_during_stop(&token, &rx));
}

struct FailingSocket;

impl std::io::Write for FailingSocket {
    fn write(&mut self, _buf: &[u8]) -> std::io::Result<usize> {
        Err(std::io::ErrorKind::BrokenPipe.into())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Runs the loop over `socket` with one frame waiting, and says how it ended.
/// `closed`: every sender handle is gone before it starts.
fn exit_of<W: std::io::Write>(
    socket: &mut W,
    token: &DeactivateToken,
    closed: bool,
) -> DtlsLoopExit {
    let channels = vec![bridge_channel(0)];
    let metadata = HashMap::new();
    let counter = AtomicU32::new(0);
    let (sender, rx) = HueColorSender::with_mailbox(1);
    sender.try_send(1, 0, 0, 1.0);
    // A live stream's handle stays until the loop has ended.
    let _held = (!closed).then_some(sender);
    DtlsSendLoop {
        area_id: "area",
        channels: &channels,
        light_metadata: &metadata,
        packet_counter: &counter,
        deactivate_token: token,
        min_interval: Duration::ZERO,
        keepalive: Duration::from_millis(10),
        pulse_length: Duration::from_secs(4),
    }
    .run(socket, &rx)
}

#[test]
fn the_loop_says_how_it_ended() {
    let live = DeactivateToken::new();
    assert_eq!(
        exit_of(&mut FailingSocket, &live, false),
        DtlsLoopExit::WriteFailed
    );

    let stopping = DeactivateToken::new();
    assert!(stopping.try_acquire());
    assert_eq!(
        exit_of(&mut FailingSocket, &stopping, false),
        DtlsLoopExit::WriteFailedDuringStop
    );

    let written: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
    assert_eq!(
        exit_of(&mut RecordingSocket(written), &DeactivateToken::new(), true),
        DtlsLoopExit::Closed
    );
}

// ---------------------------------------------------------------------------
// A blink over the stream
// ---------------------------------------------------------------------------

/// Every packet with the moment it was written.
type Packets = Arc<Mutex<Vec<(Instant, Vec<u8>)>>>;

struct TimedSocket(Packets);

impl std::io::Write for TimedSocket {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().push((Instant::now(), buf.to_vec()));
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

const FLOOR: Duration = Duration::from_millis(HUE_SENDER_MIN_INTERVAL_MS);

fn run_loop<W: std::io::Write>(
    socket: &mut W,
    rx: &HueFrameRx,
    channels: &[HueAreaChannel],
    keepalive: Duration,
    pulse_length: Duration,
) -> DtlsLoopExit {
    DtlsSendLoop {
        area_id: "area",
        channels,
        light_metadata: &HashMap::new(),
        packet_counter: &AtomicU32::new(0),
        deactivate_token: &DeactivateToken::new(),
        min_interval: FLOOR,
        keepalive,
        pulse_length,
    }
    .run(socket, rx)
}

fn eventually(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < deadline, "never happened: {what}");
        thread::sleep(Duration::from_millis(2));
    }
}

/// A still colour sends once and then keeps alive. A blink over it has to run
/// at the tick, and the packet the lamp is left with until the next keep-alive
/// has to be the colour itself.
#[test]
fn a_blink_over_a_still_colour_ends_on_that_colour_and_keeps_the_floor() {
    let channels = [bridge_channel(0), bridge_channel(1)];
    let keepalive = Duration::from_secs(1);
    let packets: Packets = Arc::default();
    let (sender, rx) = HueColorSender::with_mailbox(2);
    let still = build_huestream_frame("area", &channels, &[(200, 90, 10); 2], 0.6, &HashMap::new());

    thread::scope(|scope| {
        let mut socket = TimedSocket(Arc::clone(&packets));
        let (channels, rx) = (&channels, &rx);
        scope.spawn(move || run_loop(&mut socket, rx, channels, keepalive, FLOOR * 12));

        sender.try_send(200, 90, 10, 0.6);
        eventually("the first packet", || packets.lock().unwrap().len() == 1);
        let (request, _heard) = PulseRequest::new(vec![1]);
        assert!(sender.put_pulse(request));
        // The first wait of a whole keep-alive after a tinted packet.
        eventually("the keep-alive after the blink", || {
            let packets = packets.lock().unwrap();
            packets.iter().any(|(_, packet)| *packet != still)
                && packets[packets.len() - 1].0 - packets[packets.len() - 2].0 >= keepalive
        });
        drop(sender);
    });

    let packets = packets.lock().unwrap();
    // The header and channel 0, which does not blink: byte for byte the still picture.
    let other_light = still.len() - 7;
    assert!(
        packets
            .iter()
            .all(|(_, p)| p[..other_light] == still[..other_light]),
        "the blink changed a light that was not asked for"
    );
    let tinted = packets.iter().filter(|(_, p)| *p != still).count();
    assert!(tinted >= 3, "only {tinted} packets carried the blink");
    let gaps: Vec<Duration> = packets.windows(2).map(|p| p[1].0 - p[0].0).collect();
    assert!(gaps.iter().all(|gap| *gap >= FLOOR), "{gaps:?}");
    let resting = packets.len() - 2;
    assert!(
        packets[resting].1 == still,
        "the light was left on a tinted packet until the keep-alive"
    );
}

/// Ambilight hands frames over faster than the loop sends. A request read only
/// when no frame waits would never start.
#[test]
fn a_blink_starts_while_frames_keep_coming() {
    let channels = [bridge_channel(0)];
    let packets: Packets = Arc::default();
    let (sender, rx) = HueColorSender::with_mailbox(1);

    thread::scope(|scope| {
        let mut socket = TimedSocket(Arc::clone(&packets));
        let (channels, rx) = (&channels, &rx);
        scope.spawn(move || {
            run_loop(
                &mut socket,
                rx,
                channels,
                Duration::from_secs(60),
                FLOOR * 60,
            )
        });

        sender.try_send(100, 0, 0, 1.0);
        eventually("the first packet", || !packets.lock().unwrap().is_empty());
        let (request, mut heard) = PulseRequest::new(vec![0]);
        assert!(sender.put_pulse(request));
        let asked = Instant::now();
        let mut red = 0u8;
        let started = loop {
            red = red.wrapping_add(1);
            // Always one on hand when the loop looks.
            sender.try_send(red, 0, 0, 1.0);
            match heard.try_recv() {
                Ok(()) => break true,
                Err(TryRecvError::Empty) if asked.elapsed() < Duration::from_secs(5) => {}
                Err(_) => break false,
            }
            thread::sleep(Duration::from_millis(2));
        };
        drop(sender);
        assert!(
            started,
            "the blink never started under a steady run of frames"
        );
    });
}

/// A blink holds no sender handle, so a stop ends the loop at once, and
/// whoever still waits for a blink hears it will not come.
#[test]
fn closing_the_mailbox_ends_a_blink_and_answers_a_waiting_one() {
    let channels = [bridge_channel(0)];
    let packets: Packets = Arc::default();
    let (sender, rx) = HueColorSender::with_mailbox(1);
    let (ended, exit) = std::sync::mpsc::channel();

    let socket_packets = Arc::clone(&packets);
    thread::spawn(move || {
        let exit = run_loop(
            &mut TimedSocket(socket_packets),
            &rx,
            &channels,
            Duration::from_secs(60),
            Duration::from_secs(300),
        );
        let _ = ended.send((exit, rx));
    });
    sender.try_send(100, 0, 0, 1.0);
    let (running, mut heard) = PulseRequest::new(vec![0]);
    assert!(sender.put_pulse(running));
    eventually("the blink", || heard.try_recv().is_ok());
    let (waiting, mut unheard) = PulseRequest::new(vec![0]);
    assert!(sender.put_pulse(waiting));

    let sent = packets.lock().unwrap().len();
    drop(sender);
    let (exit, _rx) = exit
        .recv_timeout(Duration::from_secs(5))
        .expect("the loop outlived the last sender handle");

    assert_eq!(exit, DtlsLoopExit::Closed);
    let after = packets.lock().unwrap().len() - sent;
    assert!(after <= 2, "{after} packets after the close");
    assert!(matches!(unheard.try_recv(), Err(TryRecvError::Closed)));
}

/// Blocks every write until the test lets it through.
struct GatedSocket {
    reached: std::sync::mpsc::Sender<()>,
    gate: std::sync::mpsc::Receiver<()>,
}

impl std::io::Write for GatedSocket {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let _ = self.reached.send(());
        self.gate
            .recv()
            .map_err(|_| std::io::Error::from(std::io::ErrorKind::BrokenPipe))?;
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// "The light blinks" is said once a packet carrying the blink went out: not
/// while it is being written, and not at all if the write fails.
#[test]
fn a_blink_is_reported_only_after_its_packet_is_written() {
    for goes_through in [true, false] {
        let channels = [bridge_channel(0)];
        let (sender, rx) = HueColorSender::with_mailbox(1);
        let (reached, at_the_socket) = std::sync::mpsc::channel();
        let (let_through, gate) = std::sync::mpsc::channel();
        let (request, mut heard) = PulseRequest::new(vec![0]);
        assert!(sender.put_pulse(request));

        thread::spawn(move || {
            run_loop(
                &mut GatedSocket { reached, gate },
                &rx,
                &channels,
                Duration::from_secs(60),
                Duration::from_secs(4),
            )
        });
        at_the_socket
            .recv_timeout(Duration::from_secs(5))
            .expect("a packet reaches the socket");
        assert!(matches!(heard.try_recv(), Err(TryRecvError::Empty)));

        if goes_through {
            let_through.send(()).expect("the loop is at the gate");
            eventually("the answer", || heard.try_recv().is_ok());
        } else {
            drop(let_through);
            eventually("the refusal", || {
                matches!(heard.try_recv(), Err(TryRecvError::Closed))
            });
        }
    }
}

/// The thread deactivates the area after its loop, up to five seconds during
/// which the runtime still holds the stream: a blink asked for then has to be
/// refused, not waited for. A sender that never ran has no reader either.
#[test]
fn a_blink_asked_of_a_sender_that_stopped_reading_is_refused() {
    let (sender, rx) = HueColorSender::with_mailbox(1);
    sender.try_send(1, 0, 0, 1.0);
    let exit = run_loop(
        &mut FailingSocket,
        &rx,
        &[bridge_channel(0)],
        Duration::from_secs(60),
        Duration::from_secs(4),
    );
    assert_eq!(exit, DtlsLoopExit::WriteFailed);
    // `rx` is still held, as the thread holds it through its cleanup.
    assert!(!sender.put_pulse(PulseRequest::new(vec![0]).0));
    drop(rx);

    let inert = SpawnedHueSender::inert();
    assert!(!inert.color_sender.put_pulse(PulseRequest::new(vec![0]).0));
}
