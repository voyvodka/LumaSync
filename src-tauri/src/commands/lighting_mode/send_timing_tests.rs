//! The worker's own loop on a clock the test owns: how often each output is served, and how old a
//! frame is when it leaves. The rules alone would pass on a clock whose every wake is on time; what
//! a late wake does shows only with the loop, its waits and its clock reads together. No real time
//! is read, so a busy machine changes nothing here.

use std::collections::VecDeque;
use std::io::Write;
use std::net::{Ipv4Addr, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use super::live::{AmbilightLiveSettings, RoomGeometryLive};
use super::pacing::{capture_interval_for, SerialSendBudget, StripRate};
use super::preview::build_preview_emit_context;
use super::strip_set::StripSpec;
use super::test_support::{worker_test_guard, PushSource, Watchdog};
use super::usb_output::UsbOutputPlan;
use super::worker::{start_ambilight_worker, WorkerPacing, WorkerTime};
use super::AMBILIGHT_FRAME_ATTEMPTS;
use crate::commands::ambilight_capture::{
    AmbilightCaptureError, AmbilightFrameSource, CapturedFrame, LatestFrame,
};
use crate::commands::hue::frame::{
    HueAreaChannel, HueColorSender, HueColorUpdate, HueScreenRegion,
};
use crate::commands::hue::state_store::{HueActiveOutputContext, HueOutputLive};
use crate::commands::led_calibration::{LedCalibrationConfig, LedSegmentCounts};
use crate::commands::led_output::{
    link_pacing, FirmwareProfile, LedChipType, LedOutputBridge, LedOutputError, LedPacketSender,
};
use crate::commands::runtime_telemetry::SharedRuntimeTelemetry;
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};

/// How long each run lasts on its own clock.
const RUN: Duration = Duration::from_secs(60);

/// What one read of the clock costs, so time passes while the loop works.
const READ: Duration = Duration::from_micros(2);

const PORT: &str = "COM-TIMING";

fn ms(value: f64) -> Duration {
    Duration::from_secs_f64(value / 1000.0)
}

/// Repeatable noise.
struct Noise(u64);

impl Noise {
    /// Evenly from 0 up to 1.
    fn next(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as f64 / (1_u64 << 53) as f64
    }
}

/// When the screen brings frames.
#[derive(Clone, Copy, Debug)]
enum Picture {
    Still,
    Every(f64),
    /// 24 a second on a 60 Hz screen.
    Film,
    Jittery(f64),
}

impl Picture {
    fn arrivals(self) -> VecDeque<Duration> {
        let mut noise = Noise(0x9E37_79B9);
        let mut at = noise.next() * 50.0;
        let mut arrivals = VecDeque::new();
        while ms(at) < RUN {
            arrivals.push_back(ms(at));
            at += match self {
                Self::Still => break,
                Self::Every(gap) => gap,
                Self::Film => [50.0, 33.3][arrivals.len() % 2],
                Self::Jittery(gap) => gap + noise.next() * 10.0 - 5.0,
            };
        }
        arrivals
    }
}

/// Something that went out, and since when the oldest frame it is the first to carry had waited.
#[derive(Clone, Copy, Debug)]
struct Sent {
    at: Duration,
    waited_since: Option<Duration>,
}

struct Script {
    now: Duration,
    noise: Noise,
    late_up_to: Duration,
    arrivals: VecDeque<Duration>,
    unsent_since: Option<Duration>,
    attempts: usize,
    strip: Vec<Sent>,
    hue: Vec<Duration>,
    twin: Vec<Duration>,
    wakes: usize,
    finished: Option<Sender<()>>,
}

struct TestTime {
    started: Instant,
    slot: Arc<LatestFrame>,
    hue_updates: Mutex<Receiver<HueColorUpdate>>,
    script: Mutex<Script>,
}

fn picture_frame(value: usize, at: Instant) -> CapturedFrame {
    let shade = (value * 37 % 200) as u8 + 20;
    let mut frame = CapturedFrame::new(32, 18, vec![[shade, 90, 255 - shade]; 32 * 18]);
    frame.captured_at = at;
    frame
}

impl TestTime {
    fn lock(&self) -> MutexGuard<'_, Script> {
        self.script.lock().unwrap_or_else(|err| err.into_inner())
    }

    /// Books what the step before this wait sent.
    fn book(&self, script: &mut Script) {
        if script.now >= RUN {
            return;
        }
        let attempts = AMBILIGHT_FRAME_ATTEMPTS.load(Ordering::SeqCst);
        for _ in script.attempts..attempts {
            let waited_since = script.unsent_since.take();
            script.strip.push(Sent {
                at: script.now,
                waited_since,
            });
        }
        script.attempts = attempts;
        let updates = self.hue_updates.lock().unwrap().try_iter().count();
        let now = script.now;
        script.hue.extend(std::iter::repeat_n(now, updates));
    }
}

impl WorkerTime for TestTime {
    fn now(&self) -> Instant {
        let mut script = self.lock();
        script.now += READ;
        self.started + script.now
    }

    fn wait_until(&self, until: Instant, frames: Option<(&LatestFrame, u64)>) -> bool {
        let mut script = self.lock();
        self.book(&mut script);
        if script.now >= RUN {
            if let Some(finished) = script.finished.take() {
                let _ = finished.send(());
            }
            drop(script);
            // The run is over; until it is stopped the loop only turns.
            std::thread::yield_now();
            return false;
        }
        let mut wake = until.saturating_duration_since(self.started);
        if frames.is_some() {
            wake = script.arrivals.front().map_or(wake, |next| wake.min(*next));
        }
        if wake > script.now {
            script.now = wake + script.late_up_to.mul_f64(script.noise.next());
            script.wakes += 1;
        }
        let now = script.now;
        while let Some(arrival) = script.arrivals.pop_front_if(|at| *at <= now) {
            script.unsent_since.get_or_insert(arrival);
            self.slot
                .publish(picture_frame(script.arrivals.len(), self.started + arrival));
        }
        drop(script);
        frames.is_some_and(|(slot, seen)| slot.wait_newer(seen, Duration::ZERO))
    }
}

/// A screen the worker asks for frames, as on X11: every call brings a new one.
struct Pulled(Arc<TestTime>);

impl AmbilightFrameSource for Pulled {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        let mut script = self.0.lock();
        let now = script.now;
        script.unsent_since.get_or_insert(now);
        script.wakes += 1;
        let count = script.wakes;
        Ok(Arc::new(picture_frame(count, self.0.started + now)))
    }
}

struct NoPort;

impl LedPacketSender for NoPort {
    fn send(&self, _port_name: &str, _packet: &[u8]) -> Result<(), LedOutputError> {
        Ok(())
    }

    fn disconnect_session(&self, _port_name: &str) {}
}

fn strip_of(leds: u16) -> LedCalibrationConfig {
    let side = leds / 5;
    LedCalibrationConfig {
        template_id: None,
        counts: LedSegmentCounts {
            top: leds - 2 * side,
            right: side,
            bottom: 0,
            left: side,
        },
        bottom_missing: 0,
        corner_ownership: "horizontal".to_string(),
        visual_preset: "vivid".to_string(),
        start_anchor: "left-end".to_string(),
        direction: "cw".to_string(),
        total_leds: leds,
        start_local_index: None,
    }
}

fn lamp() -> HueAreaChannel {
    HueAreaChannel {
        channel_id: 0,
        light_ids: vec!["lamp".to_string()],
        screen_region: HueScreenRegion::Left,
        position_x: -0.8,
        position_y: 0.9,
        position_z: None,
    }
}

#[derive(Clone, Copy, Debug)]
enum Strip {
    None,
    Wled,
    Usb(u16),
}

#[derive(Clone, Copy, Debug)]
struct Case {
    strip: Strip,
    hue: bool,
    preview: bool,
    picture: Picture,
    pulled: bool,
    late_up_to: f64,
}

impl Case {
    fn new(strip: Strip, picture: Picture, late_up_to: f64) -> Self {
        Self {
            strip,
            hue: false,
            preview: false,
            picture,
            pulled: false,
            late_up_to,
        }
    }

    fn with_hue(self) -> Self {
        Self { hue: true, ..self }
    }

    fn with_preview(self) -> Self {
        Self {
            preview: true,
            ..self
        }
    }
}

struct Ran {
    strip: Vec<Sent>,
    hue: Vec<Duration>,
    twin: Vec<Duration>,
    wakes: usize,
}

fn budget_of(leds: u16) -> SerialSendBudget {
    SerialSendBudget::for_strip(leds, FirmwareProfile::Adalight, LedChipType::Ws2812bGrb)
}

/// The strip as the worker is given it, and the rate it asks capture for.
fn driving(strip: Strip, device: &UdpSocket) -> (StripSpec, Vec<StripRate>) {
    let (plan, leds, rates) = match strip {
        Strip::None => (None, None, vec![]),
        Strip::Wled => (
            Some(UsbOutputPlan::Wled(WledSinkConfig {
                ip: Ipv4Addr::LOCALHOST,
                port: device.local_addr().expect("address").port(),
                led_count: 100,
                protocol: WledProtocol::Ddp,
            })),
            Some(100),
            vec![StripRate::Unpaced],
        ),
        Strip::Usb(leds) => (
            Some(UsbOutputPlan::Serial(PORT.to_string())),
            Some(leds),
            vec![StripRate::Wire {
                wire_ms: budget_of(leds).wire_ms,
            }],
        ),
    };
    let spec = StripSpec {
        plan,
        layout: leds.map(strip_of),
        profile: FirmwareProfile::Adalight,
        chip: LedChipType::Ws2812bGrb,
        correction: Default::default(),
        color_order: None,
    };
    (spec, rates)
}

fn run(case: Case) -> Ran {
    let _watchdog = Watchdog::arm("send_timing", Duration::from_secs(300));
    let _guard = worker_test_guard();
    let source = PushSource::holding(picture_frame(0, Instant::now()));
    let (color_sender, hue_updates) = HueColorSender::recording(1);
    let (finished, ended) = channel();
    let time = Arc::new(TestTime {
        started: Instant::now(),
        slot: Arc::clone(&source.slot),
        hue_updates: Mutex::new(hue_updates),
        script: Mutex::new(Script {
            now: Duration::ZERO,
            noise: Noise(0x2545_F491),
            late_up_to: ms(case.late_up_to),
            arrivals: if case.pulled {
                VecDeque::new()
            } else {
                case.picture.arrivals()
            },
            unsent_since: None,
            attempts: AMBILIGHT_FRAME_ATTEMPTS.load(Ordering::SeqCst),
            strip: Vec::new(),
            hue: Vec::new(),
            twin: Vec::new(),
            wakes: 0,
            finished: Some(finished),
        }),
    });
    // Bound and never read: a datagram for nobody is refused on some systems.
    let device = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).expect("loopback socket");
    let (spec, rates) = driving(case.strip, &device);
    let twin = Arc::clone(&time);
    let clock = Arc::clone(&time);
    let runtime = start_ambilight_worker(
        LedOutputBridge::from_sender(Arc::new(NoPort)),
        vec![spec],
        AmbilightLiveSettings::new(1.0, false, 0.35, 1.0),
        if case.pulled {
            Box::new(Pulled(Arc::clone(&time)))
        } else {
            Box::new(source)
        },
        SharedRuntimeTelemetry::default(),
        case.hue.then(|| {
            HueOutputLive::holding(HueActiveOutputContext {
                channels: vec![lamp()],
                color_sender,
            })
        }),
        case.preview.then(|| {
            Arc::new(move |_: &[[u8; 3]], _: &[[u8; 3]]| {
                let mut script = twin.lock();
                let now = script.now;
                if now < RUN {
                    script.twin.push(now);
                }
            }) as super::preview::TwinFrameSink
        }),
        build_preview_emit_context(case.preview.then(|| Arc::new(AtomicBool::new(true)))),
        RoomGeometryLive::new(None),
        WorkerPacing {
            clock: Arc::new(move || clock.now()),
            time: time.clone(),
            ..WorkerPacing::live(capture_interval_for(&rates))
        },
    )
    .expect("worker starts");
    ended.recv().expect("the run ends");
    runtime.stop();

    let mut script = time.lock();
    Ran {
        strip: std::mem::take(&mut script.strip),
        hue: std::mem::take(&mut script.hue),
        twin: std::mem::take(&mut script.twin),
        wakes: script.wakes,
    }
}

fn a_second(count: usize) -> f64 {
    count as f64 / RUN.as_secs_f64()
}

/// The median, the 95th percentile and the mean, in milliseconds.
fn spread(waits: impl Iterator<Item = Duration>) -> [f64; 3] {
    let mut waits: Vec<f64> = waits.map(|wait| wait.as_secs_f64() * 1000.0).collect();
    assert!(!waits.is_empty(), "no frame went out");
    waits.sort_by(f64::total_cmp);
    let at = |share: f64| waits[(waits.len() as f64 * share) as usize];
    [
        at(0.5),
        at(0.95),
        waits.iter().sum::<f64>() / waits.len() as f64,
    ]
}

fn frame_waits(sent: &[Sent]) -> [f64; 3] {
    spread(
        sent.iter()
            .filter_map(|sent| Some(sent.at - sent.waited_since?)),
    )
}

/// What the serial writer makes of the packets queued for it: one waits until the one before it has
/// left, and is replaced by any that is queued meanwhile. The writer itself is held to
/// this by `the_next_packet_waits_out_the_previous_one_on_the_wire`.
fn on_the_wire(queued: &[Sent], pace: Duration) -> Vec<Sent> {
    let mut started = Vec::new();
    let mut free = Duration::ZERO;
    let mut waited_since = None;
    for (index, packet) in queued.iter().enumerate() {
        waited_since = waited_since.or(packet.waited_since);
        let at = packet.at.max(free);
        if queued.get(index + 1).is_some_and(|next| next.at < at) {
            continue;
        }
        started.push(Sent {
            at,
            waited_since: waited_since.take(),
        });
        free = at + pace;
    }
    started
}

fn gaps(sent: &[Sent]) -> impl Iterator<Item = f64> + '_ {
    sent.windows(2)
        .map(|pair| (pair[1].at - pair[0].at).as_secs_f64() * 1000.0)
}

fn shortest_gap(sent: &[Sent]) -> f64 {
    gaps(sent).fold(f64::INFINITY, f64::min)
}

fn wire_pace(leds: u16) -> Duration {
    link_pacing(budget_of(leds).bytes_per_frame)
}

/// How late a wake may be: evenly from 0 up to this many milliseconds.
const LATE: [f64; 3] = [0.2, 1.0, 3.0];

/// 95 % of a send every 16 ms, and of a target every 25.
const WLED_LEAST: f64 = 59.4;
const PREVIEW_LEAST: f64 = 59.4;
const HUE_LEAST: f64 = 38.0;

#[test]
#[should_panic(expected = "WLED was sent")]
fn a_wled_strip_gets_its_sends_however_late_each_wake_is() {
    for late in LATE {
        for picture in [Picture::Still, Picture::Every(33.3), Picture::Every(36.4)] {
            let sends = a_second(run(Case::new(Strip::Wled, picture, late)).strip.len());
            assert!(
                sends >= WLED_LEAST,
                "WLED was sent {sends:.1} frames a second, {picture:?}, wakes up to {late} ms late"
            );
        }
    }
}

#[test]
#[should_panic(expected = "Hue got")]
fn hue_gets_a_target_every_half_tick_whatever_it_runs_beside() {
    for late in LATE {
        for strip in [Strip::None, Strip::Wled, Strip::Usb(164)] {
            let targets = a_second(
                run(Case::new(strip, Picture::Still, late).with_hue())
                    .hue
                    .len(),
            );
            assert!(
                targets >= HUE_LEAST,
                "Hue got {targets:.1} targets a second beside {strip:?}, wakes up to {late} ms late"
            );
        }
    }
}

#[test]
#[should_panic(expected = "the preview got")]
fn the_preview_gets_its_frames_whatever_it_runs_beside() {
    for late in LATE {
        for strip in [Strip::None, Strip::Wled, Strip::Usb(164)] {
            let frames = a_second(
                run(Case::new(strip, Picture::Still, late)
                    .with_hue()
                    .with_preview())
                .twin
                .len(),
            );
            assert!(
                frames >= PREVIEW_LEAST,
                "the preview got {frames:.1} frames a second beside {strip:?}, wakes up to {late} ms late"
            );
        }
    }
}

/// 48.5 ms is what 45 becomes on a 165 Hz screen, 50 on a 60 Hz one.
#[test]
#[should_panic(expected = "a frame waited")]
fn a_moving_picture_finds_the_wire_of_a_usb_strip_free() {
    for late in [1.0, 3.0] {
        for gap in [48.5, 50.0] {
            let ran = run(Case::new(Strip::Usb(164), Picture::Every(gap), late));
            let [median, most, mean] = frame_waits(&on_the_wire(&ran.strip, wire_pace(164)));
            assert!(
                median <= 3.0 && most <= 10.0,
                "a frame waited {median:.1} ms, {most:.1} at the 95th percentile and {mean:.1} on \
                 average for the wire; frames every {gap} ms, wakes up to {late} ms late"
            );
        }
    }
}

// -----------------------------------------------------------------------
// The report behind the numbers in docs/architecture/capture-and-pipeline.md
// -----------------------------------------------------------------------

/// `cargo test --lib send_timing_report -- --ignored --nocapture`
#[test]
#[ignore = "prints a table; the limits are in the tests below"]
fn send_timing_report() {
    println!("sends a second; frame to send p50/p95/mean ms; shortest gap ms");
    for (name, strip) in [("wled", Strip::Wled), ("hue alone", Strip::None)] {
        for picture in [Picture::Still, Picture::Every(33.3), Picture::Every(36.4)] {
            for late in [0.2, 1.0, 3.0] {
                let ran = run(Case::new(strip, picture, late).with_hue().with_preview());
                let waits = if matches!(picture, Picture::Still) || ran.strip.is_empty() {
                    [0.0; 3]
                } else {
                    frame_waits(&ran.strip)
                };
                println!(
                    "{name:9} {picture:?} late 0-{late}: strip {:.1} hue {:.1} preview {:.1} wakes {:.1} | {:.1}/{:.1}/{:.1} | {:.1}",
                    a_second(ran.strip.len()),
                    a_second(ran.hue.len()),
                    a_second(ran.twin.len()),
                    a_second(ran.wakes),
                    waits[0],
                    waits[1],
                    waits[2],
                    shortest_gap(&ran.strip),
                );
            }
        }
    }
    println!("usb: packets started a second; frame to first byte p50/p95/mean ms; longest pause");
    for leds in [60, 126, 164, 200, 300] {
        for (picture, pulled) in [
            (Picture::Still, false),
            (Picture::Every(33.3), false),
            (Picture::Every(45.5), false),
            (Picture::Every(48.5), false),
            (Picture::Every(50.0), false),
            (Picture::Film, false),
            (Picture::Jittery(48.5), false),
            (Picture::Still, true),
        ] {
            for late in [1.0, 3.0] {
                let ran = run(Case {
                    pulled,
                    ..Case::new(Strip::Usb(leds), picture, late)
                });
                let wire = on_the_wire(&ran.strip, wire_pace(leds));
                let waits = if matches!(picture, Picture::Still) && !pulled {
                    [0.0; 3]
                } else {
                    frame_waits(&wire)
                };
                println!(
                    "{leds:3} leds {picture:?} pulled={pulled} late 0-{late}: {:.1} | {:.1}/{:.1}/{:.1} | {:.1}",
                    a_second(wire.len()),
                    waits[0],
                    waits[1],
                    waits[2],
                    gaps(&wire).fold(0.0, f64::max),
                );
            }
        }
    }
}

/// Logs when each packet starts.
struct TimedPort(Arc<Mutex<Vec<Instant>>>);

impl Write for TimedPort {
    fn write(&mut self, packet: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().push(Instant::now());
        Ok(packet.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// The same loop on this machine's own clock, against a WLED device that counts its datagrams and
/// the real serial writer. What it prints depends on what else the machine does.
/// `cargo test --lib real_clock_send_report -- --ignored --nocapture`
#[test]
#[ignore = "ten seconds of real time an output, and a number no limit can hold on a busy machine"]
fn real_clock_send_report() {
    const LASTS: Duration = Duration::from_secs(10);
    let _guard = worker_test_guard();
    for strip in [Strip::Wled, Strip::Usb(164)] {
        for gap in [None, Some(36.4), Some(48.5)] {
            let device = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).expect("loopback socket");
            device
                .set_read_timeout(Some(Duration::from_millis(100)))
                .expect("timeout");
            let written: Arc<Mutex<Vec<Instant>>> = Arc::default();
            let log = Arc::clone(&written);
            let source = PushSource::holding(picture_frame(0, Instant::now()));
            let slot = Arc::clone(&source.slot);
            let (spec, rates) = driving(strip, &device);
            let runtime = start_ambilight_worker(
                LedOutputBridge::with_paced_serial_writer_for_tests(move |_| {
                    Ok(Box::new(TimedPort(Arc::clone(&log))) as Box<dyn Write + Send>)
                }),
                vec![spec],
                AmbilightLiveSettings::new(1.0, false, 0.35, 1.0),
                Box::new(source),
                SharedRuntimeTelemetry::default(),
                None,
                None,
                None,
                RoomGeometryLive::new(None),
                WorkerPacing::live(capture_interval_for(&rates)),
            )
            .expect("worker starts");

            let until = Instant::now() + LASTS;
            let screen = std::thread::spawn(move || {
                let Some(gap) = gap else { return };
                for index in 1.. {
                    let now = Instant::now();
                    if now >= until {
                        return;
                    }
                    slot.publish(picture_frame(index, now));
                    std::thread::sleep(ms(gap));
                }
            });
            let mut arrived = Vec::new();
            let mut datagram = [0u8; 2048];
            while Instant::now() < until {
                if device.recv(&mut datagram).is_ok() {
                    arrived.push(Instant::now());
                }
            }
            runtime.stop();
            screen.join().expect("the screen");
            if matches!(strip, Strip::Usb(_)) {
                arrived = std::mem::take(&mut *written.lock().unwrap());
            }
            let gaps: Vec<f64> = arrived
                .windows(2)
                .map(|pair| (pair[1] - pair[0]).as_secs_f64() * 1000.0)
                .collect();
            println!(
                "{strip:?} frames every {gap:?} ms: {:.1} packets a second, {:.2} ms apart at least, {:.1} at most",
                arrived.len() as f64 / LASTS.as_secs_f64(),
                gaps.iter().copied().fold(f64::INFINITY, f64::min),
                gaps.iter().copied().fold(0.0, f64::max),
            );
        }
    }
}
