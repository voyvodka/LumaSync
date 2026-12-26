//! The worker's own loop on a clock the test owns: how often each output is served, and how old a
//! frame is when it leaves. The rules alone would pass on a clock whose every wake is on time; what
//! a late wake does shows only with the loop, its waits and its clock reads together. No real time
//! is read, so a busy machine changes nothing here.

use std::collections::VecDeque;
use std::io::Write;
use std::net::{Ipv4Addr, UdpSocket};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use super::borrowed::Content;
use super::borrowed::{build_preview_emit_context, LampGate};
use super::config::AmbilightPayload;
use super::latency::{LatencyResult, LatencySink};
use super::live::{retune_ambilight_live, AmbilightLiveSettings, RoomGeometryLive};
use super::pacing::{capture_interval_for, SerialSendBudget, StripRate};
use super::runtime::LightingWorkerRuntime;
use super::strip_set::StripSpec;
use super::test_support::{worker_test_guard, PushSource, Watchdog};
use super::usb_output::UsbOutputPlan;
use super::worker::{start_ambilight_worker, WorkerPacing, WorkerTime};
use super::AMBILIGHT_FRAME_ATTEMPTS;
use crate::commands::ambilight_capture::{
    reasons, AmbilightCaptureError, AmbilightFrameSource, CapturedFrame, LatestFrame, Seen,
};
use crate::commands::hue::frame::{
    HueAreaChannel, HueColorSender, HueColorUpdate, HueScreenRegion,
};
use crate::commands::hue::state_store::{HueActiveOutputContext, HueOutputLive};
use crate::commands::hue_intensity::LightingSmoothingPreset;
use crate::commands::led_calibration::{LedCalibrationConfig, LedSegmentCounts};
use crate::commands::led_output::{
    link_pacing, wire_duration, ColorCorrectionConfig, FirmwareProfile, LedChipType, LedColorOrder,
    LedOutputBridge, LedOutputError, LedPacketSender, StripWire, DEFAULT_SERIAL_BAUD,
    LED_FRAME_HEADER_BYTES,
};
use crate::commands::on_screen::colours::LampColour;
use crate::commands::room_feed::{Cut, RoomFeed};
use crate::commands::runtime_telemetry::{
    read_runtime_health, read_runtime_telemetry, RuntimeHealth, RuntimeTelemetrySnapshot,
    SharedRuntimeTelemetry, TelemetryQueueHealth,
};
use crate::commands::thread_priority;
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};

mod rest;

/// How long each run lasts on its own clock.
const RUN: Duration = Duration::from_secs(60);

/// What one read of the clock costs, so time passes while the loop works.
const READ: Duration = Duration::from_micros(2);

const PORT: &str = "COM-TIMING";
const DDP_HEADER_BYTES: usize = 10;
const SECOND_PORT: &str = "COM-BESIDE";

/// The one wake of a run with a stall that comes this late, and when.
const STALL: Duration = Duration::from_millis(500);
const STALL_AT: Duration = Duration::from_secs(20);

const LOSS_AT: Duration = Duration::from_secs(20);

/// Longer than any smoothing here takes to a step of the wire.
const ARRIVES_IN: Duration = Duration::from_secs(3);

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
    /// One, and another so many milliseconds in.
    Twice(f64),
    Every(f64),
    /// Every so many milliseconds for half the run, and then no more. All dark but the last.
    Stops(f64),
    /// The same, and dark at the end of thirty frames that grow darker one after the other.
    FadesOut(f64),
    /// 24 a second on a 60 Hz screen.
    Film,
    Jittery(f64),
    /// So many milliseconds between frames, and dark and light in turn with a cut every four
    /// seconds.
    Cuts(f64),
}

/// Between two cuts of `Picture::Cuts`, in milliseconds.
const SHOT: f64 = 4_030.0;

impl Picture {
    fn arrivals(self) -> VecDeque<Duration> {
        let mut noise = Noise(0x9E37_79B9);
        let mut at = noise.next() * 50.0;
        let mut arrivals = VecDeque::new();
        let last = match self {
            Self::Stops(_) | Self::FadesOut(_) => RUN / 2,
            _ => RUN,
        };
        while ms(at) < last {
            arrivals.push_back(ms(at));
            at += match self {
                Self::Still => break,
                Self::Twice(second) if at < second => second - at,
                Self::Twice(_) => break,
                Self::Every(gap) | Self::Stops(gap) | Self::FadesOut(gap) | Self::Cuts(gap) => gap,
                Self::Film => [50.0, 33.3][arrivals.len() % 2],
                Self::Jittery(gap) => gap + noise.next() * 10.0 - 5.0,
            };
        }
        arrivals
    }

    /// The colour of the frame that comes at `at` with `index` more after it.
    fn shade(self, at: Duration, index: usize) -> [u8; 3] {
        match self {
            Self::Cuts(_) if ((at.as_secs_f64() * 1000.0 / SHOT) as usize).is_multiple_of(2) => {
                [30; 3]
            }
            Self::Cuts(_) => [220; 3],
            Self::Stops(_) if index > 0 => [30; 3],
            Self::Stops(_) => [220; 3],
            Self::FadesOut(_) => [(index.min(30) * 4) as u8; 3],
            _ => {
                let shade = (index * 37 % 200) as u8 + 20;
                [shade, 90, 255 - shade]
            }
        }
    }
}

/// What a user or a stream changes while the worker runs.
#[derive(Clone, Copy, Debug)]
enum Change {
    Brightness,
    Correction,
    Saturation,
    ColourOrder,
    HueStops,
    PreviewOpens,
}

/// Where the worker is when the change comes.
#[derive(Clone, Copy, Debug)]
enum Finds {
    Waiting,
    /// Between its look at what has changed and the wait that follows.
    OnItsWayToTheWait,
}

/// Every way into the running worker that a `Change` takes.
struct Levers {
    settings: Arc<AmbilightLiveSettings>,
    hue: Arc<HueOutputLive>,
    preview: Arc<LampGate>,
}

impl Levers {
    fn pull(&self, change: Change) {
        let smoothing = self.settings.read_smoothing_alpha();
        match change {
            Change::Brightness => self.settings.update(0.4, false, smoothing, 1.0, None),
            Change::Saturation => self.settings.update(1.0, false, smoothing, 2.0, None),
            Change::Correction => self.settings.correction().publish(ColorCorrectionConfig {
                gamma_r: 1.0,
                ..Default::default()
            }),
            Change::ColourOrder => self.settings.store_color_order(LedColorOrder::Grb),
            Change::HueStops => self.hue.publish(None),
            Change::PreviewOpens => self.preview.set(true),
        }
    }
}

/// Something that went out, and since when the oldest frame it is the first to carry had waited.
#[derive(Clone, Copy, Debug)]
struct Sent {
    at: Duration,
    waited_since: Option<Duration>,
    /// The first byte of its first LED.
    level: u8,
}

struct Script {
    now: Duration,
    noise: Noise,
    late_up_to: Duration,
    picture: Picture,
    arrivals: VecDeque<Duration>,
    last_level: u8,
    /// When the first strip's wire is free again, and when it is done with the newest packet.
    wire: (Duration, Duration),
    latency: Option<LatencyResult>,
    unsent_since: Option<Duration>,
    attempts: usize,
    strip: Vec<Sent>,
    hue: Vec<Duration>,
    lamps: Vec<Duration>,
    room: Vec<Duration>,
    beside: Vec<Duration>,
    wakes: Vec<Duration>,
    longest_wait: Duration,
    /// The thread the loop runs on asked to be put ahead.
    raised: bool,
    pulls: usize,
    stall_at: Option<Duration>,
    loss_at: Option<Duration>,
    change: Option<(Duration, Change, Finds)>,
    changed_at: Duration,
    /// The last sender handle to the Hue stream was let go of.
    hue_left_at: Option<Duration>,
    /// Since when nothing the lights show has changed; they arrive `ARRIVES_IN` later. `None` where
    /// they never do, and every output keeps its beat.
    still_since: Option<Duration>,
    /// The pipeline says when the lights have arrived.
    asks_pipeline: bool,
    ends: Duration,
    finished: Option<Sender<()>>,
}

struct TestTime {
    started: Instant,
    slot: Arc<LatestFrame>,
    hue_updates: Mutex<Receiver<HueColorUpdate>>,
    /// What the first strip is, where it is a WLED device: every send is one datagram.
    device: Option<UdpSocket>,
    levers: Levers,
    script: Mutex<Script>,
    /// A run held in its last wait goes on once this says so.
    released: Option<Mutex<Receiver<()>>>,
}

fn picture_frame(shade: [u8; 3], at: Instant) -> CapturedFrame {
    let mut frame = CapturedFrame::new(32, 18, vec![shade; 32 * 18]);
    frame.captured_at = at;
    frame
}

impl TestTime {
    fn lock(&self) -> MutexGuard<'_, Script> {
        self.script.lock().unwrap_or_else(|err| err.into_inner())
    }

    /// Books what the step before this wait sent.
    fn book(&self, script: &mut Script) {
        if script.now >= script.ends {
            return;
        }
        let attempts = AMBILIGHT_FRAME_ATTEMPTS.load(Ordering::SeqCst);
        for _ in script.attempts..attempts {
            if let Some(device) = &self.device {
                let mut datagram = [0; 512];
                device.recv(&mut datagram).expect("the datagram just sent");
                script.last_level = datagram[DDP_HEADER_BYTES];
            }
            let waited_since = script.unsent_since.take();
            script.strip.push(Sent {
                at: script.now,
                waited_since,
                level: script.last_level,
            });
        }
        script.attempts = attempts;
        let now = script.now;
        let targets = self.hue_updates.lock().unwrap();
        loop {
            match targets.try_recv() {
                Ok(_) => script.hue.push(now),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    script.hue_left_at.get_or_insert(now);
                    break;
                }
            }
        }
    }

    fn change_if_due(&self, script: &mut Script) {
        let now = script.now;
        if let Some((_, change, _)) = script.change.take_if(|(at, ..)| *at <= now) {
            script.changed_at = now;
            script.still_since = script.still_since.map(|_| now);
            self.levers.pull(change);
        }
    }
}

impl WorkerTime for TestTime {
    fn now(&self) -> Instant {
        let mut script = self.lock();
        script.now += READ;
        self.started + script.now
    }

    fn listen(&self, slot: &LatestFrame) -> u64 {
        let pokes = slot.pokes();
        let mut script = self.lock();
        if matches!(script.change, Some((.., Finds::OnItsWayToTheWait))) {
            self.change_if_due(&mut script);
        }
        pokes
    }

    fn lights_have_arrived(&self) -> Option<bool> {
        let script = self.lock();
        if script.asks_pipeline {
            return None;
        }
        let arrived = script
            .still_since
            .is_some_and(|since| script.now >= since + ARRIVES_IN);
        Some(arrived)
    }

    fn wait_until(&self, until: Instant, frames: Option<(&LatestFrame, Seen)>) -> bool {
        let mut script = self.lock();
        script.raised = thread_priority::has_asked();
        self.book(&mut script);
        if script.now >= script.ends {
            let finished = script.finished.take();
            drop(script);
            if let Some(finished) = finished {
                let _ = finished.send(());
                if let Some(released) = &self.released {
                    let _ = released.lock().unwrap().recv();
                    // The wait ends with whatever it was for due.
                    self.lock().now = until.saturating_duration_since(self.started);
                }
            }
            // The run is over; until it is stopped the loop only turns.
            std::thread::yield_now();
            return false;
        }
        // What came before the wait ends it at once.
        if let Some((slot, seen)) = frames {
            if slot.wait_beyond(seen, Duration::ZERO) {
                return true;
            }
            if slot.pokes() != seen.pokes {
                return false;
            }
        }
        let mut wake = until.saturating_duration_since(self.started);
        if let Some((at, _, Finds::Waiting)) = script.change {
            wake = wake.min(at);
        }
        if frames.is_some_and(|(_, seen)| seen.seq.is_some()) {
            wake = script.arrivals.front().map_or(wake, |next| wake.min(*next));
        }
        if wake > script.now {
            script.longest_wait = script.longest_wait.max(wake - script.now);
            script.now = wake + script.late_up_to.mul_f64(script.noise.next());
            let now = script.now;
            script.wakes.push(now);
            if script.stall_at.take_if(|at| *at <= wake).is_some() {
                script.now = wake + STALL;
            }
        }
        let now = script.now;
        while let Some(arrival) = script.arrivals.pop_front_if(|at| *at <= now) {
            script.unsent_since.get_or_insert(arrival);
            script.still_since = script.still_since.map(|_| now);
            let shade = script.picture.shade(arrival, script.arrivals.len());
            self.slot
                .publish(picture_frame(shade, self.started + arrival));
        }
        if script.loss_at.take_if(|at| *at <= now).is_some() {
            self.slot
                .fail(AmbilightCaptureError::InvalidFrame(reasons::DEVICE_LOST));
            assert!(self.slot.hold(picture_frame([0; 3], self.started + now)));
        }
        if matches!(script.change, Some((.., Finds::Waiting))) {
            self.change_if_due(&mut script);
        }
        drop(script);
        frames.is_some_and(|(slot, seen)| slot.wait_beyond(seen, Duration::ZERO))
    }
}

/// A source the worker asks for frames, as on X11 or a test pattern: every call brings a new one.
struct Pulled(Arc<TestTime>);

impl AmbilightFrameSource for Pulled {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        let mut script = self.0.lock();
        let now = script.now;
        script.unsent_since.get_or_insert(now);
        script.pulls += 1;
        let shade = script.picture.shade(now, script.pulls);
        Ok(Arc::new(picture_frame(shade, self.0.started + now)))
    }
}

struct TestPorts(Arc<TestTime>);

impl LedPacketSender for TestPorts {
    fn send(&self, port_name: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        let mut script = self.0.lock();
        if port_name == SECOND_PORT {
            let now = script.now;
            script.beside.push(now);
            // Not one of the first strip's, which `book` counts.
            script.attempts += 1;
        } else {
            script.last_level = packet[LED_FRAME_HEADER_BYTES];
            let starts = script.now.max(script.wire.0);
            script.wire = (
                starts + link_pacing(packet.len(), DEFAULT_SERIAL_BAUD),
                starts + wire_duration(packet.len(), DEFAULT_SERIAL_BAUD),
            );
        }
        Ok(())
    }

    fn last_byte_at(&self, _port_name: &str) -> Option<Instant> {
        Some(self.0.started + self.0.lock().wire.1)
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
        light_key: None,
        bridge_position: None,
        light_ids: vec!["lamp".to_string()],
        screen_region: HueScreenRegion::Left,
        position_x: -0.8,
        position_y: 0.9,
        position_z: None,
        fixture: None,
    }
}

#[derive(Clone, Copy, Debug)]
enum Strip {
    None,
    Wled,
    Usb(u16),
}

impl Strip {
    fn is_none(self) -> bool {
        matches!(self, Self::None)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Source {
    /// The system brings frames.
    Pushed,
    /// The worker fetches them at the capture rate.
    Pulled,
    /// The app draws them itself.
    Drawn,
}

#[derive(Clone, Copy, Debug)]
struct Case {
    strip: Strip,
    hue: bool,
    preview: bool,
    picture: Picture,
    source: Source,
    late_up_to: f64,
    /// The smoothing the user picked, `None` for none at all.
    smoothing: Option<LightingSmoothingPreset>,
    /// A USB strip of so many LEDs driven beside the first.
    beside: Option<u16>,
    stalls: bool,
    /// The capture stops at `LOSS_AT`, with one dark frame held in its place from then on.
    loses_capture: bool,
    /// The lights arrive at what a still screen shows, and the outputs then rest.
    rests: bool,
    /// When they have is the pipeline's to say, with the lights held back by this many milliseconds.
    /// `None` leaves it to the script.
    arrival_of: Option<u16>,
    change: Option<(Duration, Change, Finds)>,
    /// The app's page has a room; `None` for a worker that knows of none.
    room: Option<Room>,
}

#[derive(Clone, Copy, Debug)]
enum Room {
    Unwatched,
    Watched,
    /// By a computer that draws it slowly.
    WatchedSlowly,
}

impl Case {
    fn new(strip: Strip, picture: Picture, late_up_to: f64) -> Self {
        Self {
            strip,
            hue: false,
            preview: false,
            picture,
            source: Source::Pushed,
            late_up_to,
            smoothing: Some(LightingSmoothingPreset::Moderate),
            beside: None,
            stalls: false,
            loses_capture: false,
            rests: false,
            arrival_of: None,
            change: None,
            room: None,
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
    lamps: Vec<Duration>,
    room: Vec<Duration>,
    beside: Vec<Duration>,
    wakes: Vec<Duration>,
    pulls: usize,
    /// The worker's looks at a pushed source.
    looks: usize,
    latency: Option<LatencyResult>,
    telemetry: RuntimeTelemetrySnapshot,
    health: RuntimeHealth,
    changed_at: Duration,
    hue_left_at: Option<Duration>,
}

fn budget_of(leds: u16) -> SerialSendBudget {
    SerialSendBudget::for_strip(
        leds,
        StripWire::of(FirmwareProfile::Adalight, LedChipType::Ws2812bGrb),
    )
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
        wire: StripWire::of(FirmwareProfile::Adalight, LedChipType::Ws2812bGrb),
        correction: Default::default(),
        color_order: None,
    };
    (spec, rates)
}

struct Running {
    worker: LightingWorkerRuntime,
    time: Arc<TestTime>,
    ended: Receiver<()>,
    release: Sender<()>,
    looks: Arc<AtomicUsize>,
    telemetry: SharedRuntimeTelemetry,
    _guard: MutexGuard<'static, ()>,
    _watchdog: Watchdog,
}

/// Runs until `ends` on its own clock; `held` keeps it in the wait it is in then.
fn start(case: Case, ends: Duration, held: bool) -> Running {
    let watchdog = Watchdog::arm("send_timing", Duration::from_secs(300));
    let guard = worker_test_guard();
    let source = PushSource::holding(picture_frame([30; 3], Instant::now()));
    let looks = Arc::clone(&source.ticks);
    let (color_sender, hue_updates) = HueColorSender::recording(1);
    let (finished, ended) = channel();
    let (release, released) = channel();
    let telemetry = SharedRuntimeTelemetry::default();
    let device = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).expect("loopback socket");
    device
        .set_read_timeout(Some(Duration::from_secs(60)))
        .expect("timeout");
    let (spec, mut rates) = driving(case.strip, &device);
    let beside = case.beside.map(|leds| {
        let (mut second, rate) = driving(Strip::Usb(leds), &device);
        second.plan = Some(UsbOutputPlan::Serial(SECOND_PORT.to_string()));
        rates.extend(rate);
        second
    });
    let strips: Vec<StripSpec> = [spec].into_iter().chain(beside).collect();
    let settings = AmbilightLiveSettings::new(
        1.0,
        false,
        case.smoothing.map_or(1.0, |preset| preset.coefficient()),
        1.0,
    );
    if case.arrival_of.is_some() {
        let held_back = AmbilightPayload {
            brightness: 1.0,
            output_delay_ms: case.arrival_of,
            lighting_smoothing_preset: case.smoothing,
            ..Default::default()
        };
        retune_ambilight_live(&settings, &held_back);
    }
    let hue = HueOutputLive::holding(HueActiveOutputContext {
        channels: vec![lamp()],
        color_sender,
    });
    let preview = Arc::new(LampGate::default());
    preview.set(case.preview);
    let time = Arc::new(TestTime {
        levers: Levers {
            settings: Arc::clone(&settings),
            hue: Arc::clone(&hue),
            preview: Arc::clone(&preview),
        },
        started: Instant::now(),
        slot: Arc::clone(&source.slot),
        hue_updates: Mutex::new(hue_updates),
        device: matches!(case.strip, Strip::Wled).then_some(device),
        script: Mutex::new(Script {
            now: Duration::ZERO,
            noise: Noise(0x2545_F491),
            late_up_to: ms(case.late_up_to),
            picture: case.picture,
            last_level: 0,
            wire: (Duration::ZERO, Duration::ZERO),
            latency: None,
            arrivals: if case.source == Source::Pushed {
                case.picture.arrivals()
            } else {
                VecDeque::new()
            },
            unsent_since: None,
            attempts: AMBILIGHT_FRAME_ATTEMPTS.load(Ordering::SeqCst),
            strip: Vec::new(),
            hue: Vec::new(),
            lamps: Vec::new(),
            room: Vec::new(),
            beside: Vec::new(),
            wakes: Vec::new(),
            longest_wait: Duration::ZERO,
            raised: false,
            pulls: 0,
            stall_at: case.stalls.then_some(STALL_AT),
            loss_at: case.loses_capture.then_some(LOSS_AT),
            change: case.change,
            changed_at: Duration::ZERO,
            hue_left_at: None,
            still_since: case.rests.then_some(Duration::ZERO),
            asks_pipeline: case.arrival_of.is_some(),
            ends,
            finished: Some(finished),
        }),
        released: held.then(|| Mutex::new(released)),
    });
    let lamps = Arc::clone(&time);
    let clock = Arc::clone(&time);
    let popup = Arc::clone(&time);
    let page = Arc::clone(&time);
    let cut = Cut {
        strips: strips
            .iter()
            .filter_map(|strip| {
                Some((
                    strip.plan.clone()?,
                    strip.layout.as_ref()?.total_leds.into(),
                ))
            })
            .collect(),
        hue: case.hue.then(|| hue.generation()),
    };
    let room = case.room.map(|room| match room {
        Room::Unwatched => Arc::default(),
        Room::Watched | Room::WatchedSlowly => {
            RoomFeed::looked_at(cut, matches!(room, Room::WatchedSlowly), move |_| {
                let mut script = page.lock();
                let now = script.now;
                if now < script.ends {
                    script.room.push(now);
                }
            })
        }
    });
    let looks_at = build_preview_emit_context(Some(preview)).map(|ctx| match room {
        Some(room) => ctx.with_room(room),
        None => ctx,
    });
    let worker = start_ambilight_worker(
        LedOutputBridge::from_sender(Arc::new(TestPorts(Arc::clone(&time)))),
        strips,
        settings,
        if case.source == Source::Pushed {
            Box::new(source)
        } else {
            Box::new(Pulled(Arc::clone(&time)))
        },
        Arc::clone(&telemetry),
        case.hue.then_some(hue),
        Some({
            Arc::new(move |_: &[LampColour], _: Content| {
                let mut script = lamps.lock();
                let now = script.now;
                if now < script.ends {
                    script.lamps.push(now);
                }
            }) as super::borrowed::LampSink
        }),
        looks_at,
        RoomGeometryLive::new(None),
        WorkerPacing {
            clock: Arc::new(move || clock.now()),
            time: time.clone(),
            synthetic: case.source == Source::Drawn,
            // The latency scene is what runs with no smoothing.
            latency: case.smoothing.is_none().then(|| {
                Arc::new(move |result: &LatencyResult| {
                    popup.lock().latency = Some(result.clone());
                }) as LatencySink
            }),
            ..WorkerPacing::live(capture_interval_for(&rates))
        },
    )
    .expect("worker starts");
    Running {
        worker,
        time,
        ended,
        release,
        looks,
        telemetry,
        _guard: guard,
        _watchdog: watchdog,
    }
}

fn run(case: Case) -> Ran {
    run_for(case, RUN)
}

fn run_for(case: Case, lasts: Duration) -> Ran {
    let running = start(case, lasts, false);
    running.ended.recv().expect("the run ends");
    let telemetry = read_runtime_telemetry(&running.telemetry).expect("telemetry");
    let health = read_runtime_health(&running.telemetry).expect("health");
    running.worker.stop();

    let mut script = running.time.lock();
    assert!(
        script.longest_wait <= Duration::from_millis(if case.rests { 500 } else { 50 }),
        "a wait of {:?}: a stop is seen only after it",
        script.longest_wait
    );
    assert!(script.raised, "a busy processor makes the worker wait");
    Ran {
        strip: std::mem::take(&mut script.strip),
        hue: std::mem::take(&mut script.hue),
        lamps: std::mem::take(&mut script.lamps),
        room: std::mem::take(&mut script.room),
        beside: std::mem::take(&mut script.beside),
        wakes: std::mem::take(&mut script.wakes),
        pulls: script.pulls,
        latency: script.latency.take(),
        looks: running.looks.load(Ordering::SeqCst),
        telemetry,
        health,
        changed_at: script.changed_at,
        hue_left_at: script.hue_left_at,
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
            level: packet.level,
        });
        free = at + pace;
    }
    started
}

/// From the frame that brings a cut to when the strip shows half and nine tenths of it, in
/// milliseconds, on average over the cuts of a run. The strip shows a packet once all of it is in.
fn cut_lag(case: Case, wire: &[Sent], transfer: Duration) -> [f64; 2] {
    let shot = |at: Duration| (at.as_secs_f64() * 1000.0 / SHOT) as usize;
    let mut cuts: Vec<Duration> = Vec::new();
    for pair in case.picture.arrivals().make_contiguous().windows(2) {
        if shot(pair[0]) != shot(pair[1]) {
            cuts.push(pair[1]);
        }
    }
    let mut lags = [0.0; 2];
    let shots = cuts.windows(2).count();
    for ends in cuts.windows(2) {
        let within = |sent: &&Sent| sent.at >= ends[0] && sent.at < ends[1];
        let from = wire.iter().rfind(|sent| sent.at < ends[0]).unwrap().level as f64;
        let to = wire.iter().rfind(|sent| within(sent)).unwrap().level as f64;
        for (lag, share) in lags.iter_mut().zip([0.5, 0.9]) {
            let shown = wire
                .iter()
                .filter(within)
                .find(|sent| (sent.level as f64 - from) / (to - from) >= share)
                .unwrap();
            *lag += (shown.at + transfer - ends[0]).as_secs_f64() * 1000.0 / shots as f64;
        }
    }
    lags
}

const SMOOTHINGS: [Option<LightingSmoothingPreset>; 4] = [
    Some(LightingSmoothingPreset::Subtle),
    Some(LightingSmoothingPreset::Moderate),
    Some(LightingSmoothingPreset::Intense),
    None,
];

/// What a capture that comes back by itself does for itself, on a still screen as on a moving one.
#[test]
fn the_source_is_looked_at_once_a_second() {
    for picture in [Picture::Still, Picture::Every(33.0)] {
        let ran = run(Case::new(Strip::Wled, picture, 3.0));
        assert!((55..=60).contains(&ran.looks), "{picture:?}: {}", ran.looks);
    }
}

/// `cargo test --lib cut_lag_report -- --ignored --nocapture`
#[test]
#[ignore = "prints a table"]
fn cut_lag_report() {
    println!("packets a second | ms to 50 % / 90 % of a cut: subtle, moderate, intense, off");
    for leds in [122, 124, 126, 164, 250] {
        for gap in [6.06, 33.3, 44.4, 50.0, 55.6, 60.0, 80.0] {
            let mut line = format!("{leds} leds, frames every {gap} ms:");
            for smoothing in SMOOTHINGS {
                let case = Case {
                    smoothing,
                    ..Case::new(Strip::Usb(leds), Picture::Cuts(gap), 1.0)
                };
                let wire = on_the_wire(&run(case).strip, wire_pace(leds));
                let transfer = wire_duration(budget_of(leds).bytes_per_frame, DEFAULT_SERIAL_BAUD);
                let [half, most] = cut_lag(case, &wire, transfer);
                if smoothing == SMOOTHINGS[0] {
                    line += &format!(" {:.1}/s", a_second(wire.len()));
                }
                line += &format!(" | {half:.0} / {most:.0}");
            }
            println!("{line}");
        }
    }
    for gap in [6.06, 33.3, 36.4, 41.7, 50.0] {
        let mut line = format!("wled, frames every {gap} ms:");
        for smoothing in SMOOTHINGS {
            let case = Case {
                smoothing,
                ..Case::new(Strip::Wled, Picture::Cuts(gap), 1.0)
            };
            let sent = run(case).strip;
            let [half, most] = cut_lag(case, &sent, Duration::ZERO);
            if smoothing == SMOOTHINGS[0] {
                line += &format!(" {:.1}/s", a_second(sent.len()));
            }
            line += &format!(" | {half:.1} / {most:.1}");
        }
        println!("{line}");
    }
}

fn gaps(sent: &[Sent]) -> impl Iterator<Item = f64> + '_ {
    sent.windows(2)
        .map(|pair| (pair[1].at - pair[0].at).as_secs_f64() * 1000.0)
}

fn shortest_gap(sent: &[Sent]) -> f64 {
    gaps(sent).fold(f64::INFINITY, f64::min)
}

fn wire_pace(leds: u16) -> Duration {
    link_pacing(budget_of(leds).bytes_per_frame, DEFAULT_SERIAL_BAUD)
}

/// How late a wake may be: evenly from 0 up to this many milliseconds.
const LATE: [f64; 3] = [0.2, 1.0, 3.0];

/// 95 % of a send every 16 ms, and of a target every 25.
const WLED_LEAST: f64 = 59.4;
const PREVIEW_LEAST: f64 = 59.4;
const HUE_LEAST: f64 = 38.0;

#[test]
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
fn the_preview_gets_its_frames_whatever_it_runs_beside() {
    for late in LATE {
        for strip in [Strip::None, Strip::Wled, Strip::Usb(164)] {
            let frames = a_second(
                run(Case::new(strip, Picture::Still, late)
                    .with_hue()
                    .with_preview())
                .lamps
                .len(),
            );
            assert!(
                frames >= PREVIEW_LEAST,
                "the overlay got {frames:.1} frames a second beside {strip:?}, wakes up to {late} ms late"
            );
        }
    }
}

/// To the microsecond: not a wake, not a look at the clock and not a send more or at another moment.
#[test]
fn a_room_nobody_looks_at_costs_the_worker_nothing() {
    for (strip, picture, rests) in [
        (Strip::Usb(164), Picture::Every(33.3), false),
        (Strip::Wled, Picture::Every(33.3), false),
        (Strip::Usb(60), Picture::Still, true),
        (Strip::None, Picture::Every(33.3), false),
    ] {
        let case = Case {
            rests,
            ..Case::new(strip, picture, 1.0).with_hue()
        };
        let knows_of_none = run(case);
        let unwatched = run(Case {
            room: Some(Room::Unwatched),
            ..case
        });
        assert_eq!(unwatched.wakes, knows_of_none.wakes, "{strip:?}");
        assert_eq!(sent_at(&unwatched), sent_at(&knows_of_none), "{strip:?}");
        assert_eq!(unwatched.hue, knows_of_none.hue, "{strip:?}");
        assert!(unwatched.room.is_empty());
    }
}

fn sent_at(ran: &Ran) -> Vec<Duration> {
    ran.strip.iter().map(|sent| sent.at).collect()
}

/// It is served by the steps the lights have anyway.
#[test]
fn a_room_that_is_looked_at_gets_its_frames_and_wakes_nobody_for_them() {
    for strip in [Strip::Usb(164), Strip::Usb(300), Strip::Wled, Strip::None] {
        let case = Case::new(strip, Picture::Every(33.3), 1.0).with_hue();
        let alone = run(case);
        for (room, most) in [(Room::Watched, 15.2), (Room::WatchedSlowly, 5.05)] {
            let ran = run(Case {
                room: Some(room),
                ..case
            });
            let frames = a_second(ran.room.len());
            assert!(
                (most * 0.95..=most).contains(&frames),
                "{room:?} beside {strip:?}: {frames:.1} frames a second"
            );
            assert_eq!(ran.wakes, alone.wakes, "{room:?} beside {strip:?}");
            assert_eq!(sent_at(&ran), sent_at(&alone), "{room:?} beside {strip:?}");
            assert_eq!(ran.hue, alone.hue, "{room:?} beside {strip:?}");
        }
    }
}

/// A picture that changes at once and stays comes between two of the room's turns. It is not kept for
/// the next refresh of the lights, half a second on, and after it the room hears nothing more.
#[test]
fn a_room_hears_where_the_lights_come_to_rest_and_then_nothing() {
    let case = Case {
        rests: true,
        arrival_of: Some(0),
        smoothing: None,
        ..Case::new(Strip::Wled, Picture::Twice(20.0), 0.0)
    };
    let alone = run(case);
    let ran = run(Case {
        room: Some(Room::Watched),
        ..case
    });
    // At rest it does look at the clock, which takes time here.
    assert_eq!(ran.strip.len(), alone.strip.len());
    for (sent, alone) in ran.strip.iter().zip(&alone.strip) {
        assert!(sent.at.abs_diff(alone.at) < ms(0.05), "{sent:?} {alone:?}");
    }
    let [first, last] = ran.room[..] else {
        panic!("the room was given {:?}", ran.room)
    };
    let waited = last - first;
    assert!(waited.abs_diff(ms(66.0)) < ms(1.0), "it waited {waited:?}");
}

/// A new picture goes ahead of the beat, but never sooner than the strip can take it.
#[test]
fn a_new_picture_reaches_a_wled_strip_within_ten_milliseconds() {
    for late in LATE {
        for gap in [33.3, 36.4, 41.7] {
            let ran = run(Case::new(Strip::Wled, Picture::Every(gap), late));
            let [_, most, _] = frame_waits(&ran.strip);
            assert!(
                most <= 10.0,
                "frames every {gap} ms waited {most:.1} ms, wakes up to {late} ms late"
            );
            let least = shortest_gap(&ran.strip);
            assert!(least >= 8.0 - 0.01, "two sends {least:.2} ms apart");
        }
    }
}

/// The gaps are those of 30, 20, 17 and 12.5 frames a second. A repeat kept back for the frame to
/// come once cut the last three to one packet a frame.
#[test]
fn a_moving_picture_leaves_a_usb_strip_its_whole_link() {
    for leds in [126, 164, 250] {
        for gap in [33.3, 50.0, 60.0, 80.0] {
            let ran = run(Case::new(Strip::Usb(leds), Picture::Every(gap), 1.0));
            let sends = a_second(on_the_wire(&ran.strip, wire_pace(leds)).len());
            let link = 1.0 / wire_pace(leds).as_secs_f64();
            assert!(
                sends >= link * 0.95,
                "{leds} LEDs, frames every {gap} ms: {sends:.1} packets a second of {link:.1}"
            );
        }
    }
}

/// A strip sent faster than its writer writes would build up a wait there; one sent slower would
/// leave the wire idle.
#[test]
fn a_still_usb_strip_is_sent_at_its_writers_pace() {
    for late in LATE {
        for leds in [60, 164, 300] {
            let ran = run(Case::new(Strip::Usb(leds), Picture::Still, late));
            let wire = on_the_wire(&ran.strip, wire_pace(leds));
            assert_eq!(wire.len(), ran.strip.len(), "a packet was replaced unsent");
            let [_, most, _] = spread(
                wire.iter()
                    .zip(&ran.strip)
                    .map(|(started, queued)| started.at - queued.at),
            );
            assert!(
                most <= 3.0,
                "{leds} LEDs: a packet waited {most:.1} ms for the writer"
            );
            let (sends, link) = (a_second(wire.len()), 1.0 / wire_pace(leds).as_secs_f64());
            assert!(
                sends >= link * 0.95,
                "{leds} LEDs: {sends:.1} packets a second of {link:.1}, wakes up to {late} ms late"
            );
        }
    }
}

/// Before Windows 11 24H2 a frame comes with every refresh, here of a 165 Hz screen.
#[test]
fn an_unpaced_capture_is_read_at_the_rate_that_was_asked_for() {
    for (strip, asked) in [
        (Strip::None, 20.0),
        (Strip::Wled, 30.3),
        (Strip::Usb(164), 22.7),
    ] {
        let ran = run(Case::new(strip, Picture::Every(6.06), 1.0).with_hue());
        let read = f64::from(ran.telemetry.capture_fps);
        assert!(
            (read - asked).abs() <= 1.5,
            "beside {strip:?}: {read} frames analysed a second, {asked} asked for"
        );
        assert_eq!(
            ran.telemetry.queue_health,
            TelemetryQueueHealth::Healthy,
            "beside {strip:?}"
        );
    }
}

/// The frame before a still screen may be one that came too soon; it is the picture that stays.
#[test]
fn the_last_frame_of_an_unpaced_burst_is_shown() {
    let ran = run(Case::new(Strip::Usb(164), Picture::Stops(6.06), 1.0));
    let shown = ran.strip.last().expect("sends").level;
    assert!(
        shown > 100,
        "the strip stayed at {shown}, on a frame before the last"
    );
}

#[test]
fn two_strips_are_each_sent_at_their_own_rate() {
    for (first, beside) in [
        (Strip::Usb(60), 164),
        (Strip::Usb(164), 60),
        (Strip::Wled, 250),
    ] {
        for picture in [Picture::Still, Picture::Every(33.3)] {
            let ran = run(Case {
                beside: Some(beside),
                ..Case::new(first, picture, 1.0)
            });
            let alone = match first {
                Strip::Usb(leds) => 1.0 / wire_pace(leds).as_secs_f64(),
                _ => 62.5,
            };
            let link = 1.0 / wire_pace(beside).as_secs_f64();
            let sends = (a_second(ran.strip.len()), a_second(ran.beside.len()));
            // A new picture goes to WLED ahead of the beat.
            let most = match (first, picture) {
                (Strip::Wled, Picture::Every(_)) => 75.0,
                _ => alone + 0.05,
            };
            assert!(
                sends.0 >= alone * 0.95 && sends.0 <= most,
                "{first:?} beside {beside} LEDs, {picture:?}: {:.1} a second of {alone:.1}",
                sends.0
            );
            assert!(
                sends.1 >= link * 0.95 && sends.1 <= link,
                "{beside} LEDs beside {first:?}, {picture:?}: {:.1} a second of {link:.1}",
                sends.1
            );
        }
    }
}

/// The computer stands still for half a second. Everything goes on at its beat, and nothing is sent
/// for the turns it missed.
#[test]
fn a_stall_is_not_made_up_for() {
    for strip in [Strip::Wled, Strip::Usb(164)] {
        let ran = run(Case {
            stalls: true,
            ..Case::new(strip, Picture::Every(33.3), 1.0).with_hue()
        });
        let interval = match strip {
            Strip::Wled => 16.0,
            _ => 45.0,
        };
        let sends: Vec<Duration> = ran.strip.iter().map(|sent| sent.at).collect();
        for (what, times, interval) in [("strip", &sends, interval), ("Hue", &ran.hue, 25.0)] {
            let stalled = times
                .windows(2)
                .position(|pair| pair[1] - pair[0] > ms(400.0))
                .expect("the stall");
            let after = times[stalled + 1];
            let soon = times[stalled + 1..]
                .iter()
                .filter(|at| **at < after + ms(interval * 10.0))
                .count();
            // One turn may come early, and Hue and WLED get new frames besides their turns.
            let frames = match (what, strip) {
                ("Hue", _) => 8,
                (_, Strip::Wled) => 5,
                _ => 0,
            };
            assert!(
                (10..=11 + frames).contains(&soon),
                "{what} beside {strip:?}: {soon} sends in the ten beats after a stall"
            );
        }
    }
}

/// One picture stands in for the rest of the run: reading it is no sign that the capture is back.
#[test]
fn a_lost_capture_is_told_for_as_long_as_a_held_frame_stands_in_for_it() {
    let ran = run(Case {
        loses_capture: true,
        ..Case::new(Strip::Wled, Picture::Every(33.3), 1.0)
    });
    assert_eq!(
        ran.health.capture_failure_code.as_deref(),
        Some(reasons::DEVICE_LOST)
    );
}

/// From a flip of the screen to the last byte that carries it. The cable of a USB strip is most of
/// it, and once was left out.
#[test]
fn the_delay_a_strip_reports_ends_with_its_last_byte() {
    for (strip, wire, interval) in [
        (Strip::Usb(164), 43.2, 45.0),
        (Strip::Usb(60), 16.1, 17.0),
        (Strip::Wled, 0.0, 16.0),
    ] {
        let ran = run(Case {
            smoothing: None,
            ..Case::new(strip, Picture::Cuts(50.0), 1.0)
        });
        let latency = ran.latency.expect("flips were measured");
        assert!(
            latency.samples_ms.len() >= 13 && latency.dropped == 0,
            "{latency:?}"
        );
        for delay in latency.samples_ms.iter().copied().map(f64::from) {
            // Frames this far apart are read as they come; a flip then waits for the strip's turn, and
            // a wake may be a millisecond late.
            assert!(
                (wire..wire + interval + 1.5).contains(&delay),
                "{strip:?}: a flip took {delay:.1} ms"
            );
        }
    }
}

/// Off comes while the worker waits: it goes without another send, whatever is due.
#[test]
fn a_stop_during_a_wait_sends_nothing_more() {
    for strip in [Strip::Wled, Strip::Usb(300)] {
        let held = start(
            Case::new(strip, Picture::Every(6.06), 1.0).with_hue(),
            Duration::from_secs(5),
            true,
        );
        held.ended.recv().expect("the run is held");
        let sent = AMBILIGHT_FRAME_ATTEMPTS.load(Ordering::SeqCst);
        let targets = || held.time.hue_updates.lock().unwrap().try_iter().count();
        targets();
        held.worker.cancel.store(true, Ordering::Relaxed);
        held.release.send(()).expect("the wait goes on");
        while !held.worker.handle.is_finished() {
            std::thread::yield_now();
        }
        assert_eq!(targets(), 0, "Hue got a target after the stop");
        held.worker.stop();
        assert_eq!(
            AMBILIGHT_FRAME_ATTEMPTS.load(Ordering::SeqCst),
            sent,
            "{strip:?} was sent a frame after the stop"
        );
    }
}

/// A test pattern or an effect is drawn for the send that takes it, whatever else is served in
/// between.
#[test]
fn a_drawn_frame_is_made_when_a_strip_is_due() {
    for strip in [Strip::Wled, Strip::Usb(164)] {
        let ran = run(Case {
            source: Source::Drawn,
            ..Case::new(strip, Picture::Still, 1.0)
                .with_hue()
                .with_preview()
        });
        let [_, most, _] = frame_waits(&ran.strip);
        assert!(
            most <= 0.5,
            "beside {strip:?} a drawn frame waited {most:.2} ms"
        );
        // The warm-up frame, and the one drawn before the strip was due again.
        assert!(
            ran.pulls <= ran.strip.len() + 2,
            "{} frames drawn for {} sends",
            ran.pulls,
            ran.strip.len()
        );
    }
}

// -----------------------------------------------------------------------
// The report behind the numbers in docs/architecture/capture-and-pipeline.md
// -----------------------------------------------------------------------

/// `cargo test --lib send_timing_report -- --ignored --nocapture`
#[test]
#[ignore = "prints a table; the limits are in the tests above"]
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
                    a_second(ran.lamps.len()),
                    a_second(ran.wakes.len()),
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
        for (picture, source) in [
            (Picture::Still, Source::Pushed),
            (Picture::Every(33.3), Source::Pushed),
            (Picture::Every(46.0), Source::Pushed),
            (Picture::Every(48.5), Source::Pushed),
            (Picture::Every(50.0), Source::Pushed),
            (Picture::Film, Source::Pushed),
            (Picture::Jittery(48.5), Source::Pushed),
            (Picture::Still, Source::Pulled),
        ] {
            for late in [1.0, 3.0] {
                let ran = run(Case {
                    source,
                    ..Case::new(Strip::Usb(leds), picture, late)
                });
                let wire = on_the_wire(&ran.strip, wire_pace(leds));
                let waits = if matches!(picture, Picture::Still) && source == Source::Pushed {
                    [0.0; 3]
                } else {
                    frame_waits(&wire)
                };
                println!(
                    "{leds:3} leds {picture:?} {source:?} late 0-{late}: {:.1} | {:.1}/{:.1}/{:.1} | {:.1}",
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
            let source = PushSource::holding(picture_frame([30; 3], Instant::now()));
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
                    slot.publish(picture_frame([(index % 200) as u8; 3], now));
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
