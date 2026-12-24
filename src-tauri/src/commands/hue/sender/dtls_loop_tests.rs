//! The DTLS send loop: newest-frame-on-hand, the send floor, and telling a
//! write failure that is just the stop in progress apart from a real fault.

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU32, Ordering as AtomicOrdering};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use tokio::sync::oneshot::error::TryRecvError;

use super::super::frame::{
    build_huestream_frame, HueAreaChannel, HueColorSender, HueColorUpdate, HueFrameRx, HueMotion,
};
use super::super::lights::HUE_IDENTIFY_SIGNAL_MS;
use super::super::pulse::PulseRequest;
use super::builder::SpawnedHueSender;
use super::dtls_loop::{
    dtls_write_failed_during_stop, DtlsLoopExit, DtlsSendLoop, SenderTime, HUE_DTLS_KEEPALIVE,
    HUE_SENDER_MIN_INTERVAL_MS,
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

/// Fails the loop's first write, noting whether its thread was raised.
struct NotesPriority(Arc<Mutex<Option<bool>>>);

impl std::io::Write for NotesPriority {
    fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
        *self.0.lock().unwrap() = Some(crate::commands::thread_priority::has_asked());
        Err(std::io::ErrorKind::ConnectionReset.into())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[test]
fn the_sender_runs_ahead_of_what_fills_the_processor() {
    let (sender, rx) = HueColorSender::with_mailbox(1);
    sender.try_send(1, 2, 3, 1.0);
    let noted: Arc<Mutex<Option<bool>>> = Arc::default();
    let mut stream = NotesPriority(Arc::clone(&noted));
    thread::spawn(move || {
        DtlsSendLoop {
            area_id: "area",
            channels: &[bridge_channel(0)],
            light_metadata: &HashMap::new(),
            packet_counter: &AtomicU32::new(0),
            deactivate_token: &DeactivateToken::new(),
            min_interval: Duration::from_millis(HUE_SENDER_MIN_INTERVAL_MS),
            keepalive: HUE_DTLS_KEEPALIVE,
            pulse_length: BLINK,
        }
        .run(&mut stream, &rx);
    })
    .join()
    .expect("the loop ends with the failed write");
    assert_eq!(*noted.lock().unwrap(), Some(true));
}

/// Item 16: the loop took a frame, slept out the send floor, then sent the
/// frame it took — up to one interval stale. Frames that arrive during the
/// sleep are newer, and the newest is the one that must go out.
#[test]
fn the_dtls_loop_sends_the_newest_frame_on_hand_at_send_time() {
    let ms = Duration::from_millis;
    // The second wakes the loop, which then sleeps out the rest of the interval.
    let targets = [(0, 0.1), (10, 0.2), (30, 0.3), (45, 0.4)]
        .map(|(at, level)| (ms(at), level, HueMotion::Snap));
    let out = sent(targets.into(), ms(60));
    let alone = |level| sent([(ms(0), level, HueMotion::Snap)].into(), ms(10)).packets;

    assert_eq!(out.packets.len(), 2);
    assert_eq!(out.packets[0], alone(0.1)[0]);
    assert_eq!(out.packets[1].0, ms(50));
    assert_eq!(
        out.packets[1].1,
        alone(0.4)[0].1,
        "a frame older than the newest went out"
    );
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
// The loop on a clock the test owns
// ---------------------------------------------------------------------------

/// The targets a run is given, by when each is put.
type Targets = VecDeque<(Duration, f32, HueMotion)>;

struct ScriptedTime {
    started: Instant,
    now: Cell<Duration>,
    targets: RefCell<Targets>,
    /// When a blink of the lamp is asked for.
    blink: RefCell<Option<(Duration, PulseRequest)>>,
    /// Dropped at the end, which ends the loop.
    sender: RefCell<Option<HueColorSender>>,
    ends: Duration,
    wakes: Cell<usize>,
}

impl ScriptedTime {
    /// Puts whatever is due by `at`.
    fn go_to(&self, at: Duration) {
        self.now.set(at.max(self.now.get()));
        let mut targets = self.targets.borrow_mut();
        while let Some((_, level, motion)) =
            targets.pop_front_if(|(due, ..)| *due <= self.now.get())
        {
            if let Some(sender) = &*self.sender.borrow() {
                sender.try_send_channels(vec![[level; 3]], 1.0, motion);
            }
        }
        let mut blink = self.blink.borrow_mut();
        if let Some((_, request)) = blink.take_if(|(due, _)| *due <= self.now.get()) {
            if let Some(sender) = &*self.sender.borrow() {
                assert!(sender.put_pulse(request));
            }
        }
        if self.now.get() >= self.ends {
            self.sender.take();
        }
    }
}

impl SenderTime for ScriptedTime {
    fn now(&self) -> Instant {
        self.started + self.now.get()
    }

    fn recv(&self, rx: &HueFrameRx, longest: Duration) -> Result<HueColorUpdate, RecvTimeoutError> {
        self.wakes.set(self.wakes.get() + 1);
        assert!(self.wakes.get() < 100_000, "the loop spins");
        if let Ok(update) = rx.recv_timeout(Duration::ZERO) {
            return Ok(update);
        }
        let until = self.now.get() + longest;
        let target = self.targets.borrow().front().map(|(due, ..)| *due);
        let blink = self.blink.borrow().as_ref().map(|(due, _)| *due);
        let next = [target, blink]
            .into_iter()
            .flatten()
            .fold(until, Duration::min);
        self.go_to(next.min(self.ends));
        rx.recv_timeout(Duration::ZERO)
    }

    fn sleep(&self, time: Duration) {
        self.go_to(self.now.get() + time);
    }
}

struct ScriptedSocket<'a> {
    time: &'a ScriptedTime,
    sent: Vec<(Duration, Vec<u8>)>,
}

impl std::io::Write for ScriptedSocket<'_> {
    fn write(&mut self, packet: &[u8]) -> std::io::Result<usize> {
        self.sent.push((self.time.now.get(), packet.to_vec()));
        Ok(packet.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

struct Sent {
    packets: Vec<(Duration, Vec<u8>)>,
    wakes: usize,
    left_at: Duration,
}

impl Sent {
    fn since(&self, from: Duration) -> usize {
        self.packets.iter().filter(|(at, _)| *at >= from).count()
    }
}

const BLINK: Duration = Duration::from_millis(HUE_IDENTIFY_SIGNAL_MS);

/// The production loop at its production numbers, over one lamp.
fn sent(targets: Targets, ends: Duration) -> Sent {
    sent_with(targets, None, ends)
}

fn sent_with(targets: Targets, blink: Option<(Duration, PulseRequest)>, ends: Duration) -> Sent {
    let channels = vec![bridge_channel(0)];
    let (sender, rx) = HueColorSender::with_mailbox(1);
    let time = ScriptedTime {
        started: Instant::now(),
        now: Cell::new(Duration::ZERO),
        targets: RefCell::new(targets),
        blink: RefCell::new(blink),
        sender: RefCell::new(Some(sender)),
        ends,
        wakes: Cell::new(0),
    };
    let mut socket = ScriptedSocket {
        time: &time,
        sent: Vec::new(),
    };
    let exit = DtlsSendLoop {
        area_id: "area",
        channels: &channels,
        light_metadata: &HashMap::new(),
        packet_counter: &AtomicU32::new(0),
        deactivate_token: &DeactivateToken::new(),
        min_interval: Duration::from_millis(HUE_SENDER_MIN_INTERVAL_MS),
        keepalive: HUE_DTLS_KEEPALIVE,
        pulse_length: BLINK,
    }
    .run_on(&time, &mut socket, &rx);
    assert_eq!(exit, DtlsLoopExit::Closed);
    Sent {
        packets: socket.sent,
        wakes: time.wakes.get(),
        left_at: time.now.get(),
    }
}

/// The same level every 25 ms, as the worker hands it over from a screen that does not change.
fn still_screen(ends: Duration) -> Targets {
    (0..)
        .map(|turn| Duration::from_millis(25) * turn)
        .take_while(|at| *at < ends)
        .map(|at| (at, 0.4, HueMotion::Ease))
        .collect()
}

const TEN_MINUTES: Duration = Duration::from_secs(600);

/// A second, over ten minutes of the same target.
const STILL_PACKETS: f64 = 0.51;

#[test]
fn a_still_screen_costs_the_bridge_so_many_packets() {
    let still = sent(still_screen(TEN_MINUTES), TEN_MINUTES);
    let packets = still.packets.len() as f64 / TEN_MINUTES.as_secs_f64();
    assert!(packets <= STILL_PACKETS, "{packets:.2} packets a second");
}

#[test]
fn a_sender_nobody_hands_a_target_only_keeps_its_session_alive() {
    let settled = Duration::from_secs(1);
    let quiet = sent([(Duration::ZERO, 0.4, HueMotion::Snap)].into(), TEN_MINUTES);
    let packets = quiet.since(settled) as f64 / (TEN_MINUTES - settled).as_secs_f64();
    let wakes = quiet.wakes as f64 / TEN_MINUTES.as_secs_f64();
    assert!((0.49..=0.51).contains(&packets), "{packets:.2} a second");
    assert!(wakes <= 0.6, "{wakes:.2} wakes a second");
}

/// Two of the last three packets may be lost, and the lamps still end on the right colour at once.
#[test]
fn the_colour_the_lamps_come_to_rest_on_is_sent_three_times() {
    let ms = Duration::from_millis;
    let cut: Targets = [
        (ms(0), 0.1, HueMotion::Snap),
        (ms(1_000), 0.8, HueMotion::Ease),
    ]
    .into();
    let packets = sent(cut, ms(8_000)).packets;
    let resting = &packets.last().expect("packets").1;
    let mut on_it = packets
        .iter()
        .filter(|(_, packet)| packet == resting)
        .map(|(at, _)| *at);
    let three = [(); 3].map(|()| on_it.next().expect("sent three times"));
    assert_eq!(three[1] - three[0], ms(50));
    assert_eq!(three[2] - three[1], ms(50));
    assert_eq!(on_it.next().expect("a keep-alive") - three[2], ms(2_000));
    assert!(three[0] < ms(2_000), "the glide took until {:?}", three[0]);
}

/// At rest the loop sleeps up to 2 s; a stream that is let go must not wait for that.
#[test]
fn a_sender_at_rest_leaves_as_soon_as_it_is_let_go() {
    let ends = Duration::from_millis(5_300);
    let quiet = sent([(Duration::ZERO, 0.4, HueMotion::Snap)].into(), ends);
    assert_eq!(quiet.left_at, ends);
}

#[test]
fn a_change_at_rest_goes_out_at_once() {
    let ms = Duration::from_millis;
    let mut targets = still_screen(ms(5_000));
    targets.push_back((ms(5_310), 0.9, HueMotion::Ease));
    let packets = sent(targets, ms(5_400)).packets;
    let before = &packets[2].1;
    let first = packets.iter().find(|(_, packet)| packet != before);
    assert_eq!(first.expect("the change went out").0, ms(5_310));
}

/// A lamp at rest has had the bytes of a blink's first packet already, and whoever asked waits for
/// that packet: it goes out all the same, and at once.
#[test]
fn a_blink_over_a_lamp_at_rest_starts_at_once_and_keeps_the_tick() {
    let ms = Duration::from_millis;
    let asked = ms(5_310);
    let ends = ms(20_000);
    for targets in [
        Targets::from([(ms(0), 0.4, HueMotion::Snap)]),
        still_screen(ends),
    ] {
        let handed_over = targets.len();
        let plain = sent(targets.clone(), ends);
        let (request, mut heard) = PulseRequest::new(vec![0]);
        let out = sent_with(targets, Some((asked, request)), ends);
        assert_eq!(heard.try_recv(), Ok(()));

        let still = &out.packets[0].1;
        let first = out
            .packets
            .iter()
            .position(|(at, _)| *at >= asked)
            .expect("the blink goes out");
        assert!(
            out.packets[first].0 < asked + ms(50),
            "{:?}",
            out.packets[first].0
        );
        assert_eq!(&out.packets[first].1, still, "it weighs nothing yet");

        // To its end a packet every tick, whichever of them repeat the one before.
        let blink: Vec<_> = out.packets[first..]
            .iter()
            .take_while(|(at, _)| *at < asked + BLINK)
            .collect();
        assert!(blink.windows(2).all(|two| two[1].0 - two[0].0 == ms(50)));
        assert!(blink.iter().any(|(_, packet)| packet != still));
        assert_eq!(&out.packets.last().expect("packets").1, still);

        // One wake a tick, one for the request, a few to come to rest again.
        let more = out.wakes.saturating_sub(plain.wakes);
        assert!(
            more <= blink.len() + 10,
            "{more} more wakes for {} packets, {handed_over} targets",
            blink.len()
        );
    }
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
