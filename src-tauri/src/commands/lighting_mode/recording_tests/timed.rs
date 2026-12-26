//! What the worker hands over to each output, and when: its own loop, waits and sends, on a clock that
//! the script moves. Time stands still while the loop works, and how late a wake is depends on when it
//! was due, not on how many came before it. So a clock read or a wait more changes no line; only what
//! is sent, and when, does.

use std::collections::{HashMap, VecDeque};
use std::fmt::Display;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use lights::driver::Pace as DriverPace;
use lights::shape::Shape;

use super::super::borrowed::build_preview_emit_context;
use super::super::config::{EffectId, EffectPayload, DEFAULT_EFFECT};
use super::super::effect_source::{create_effect_frame_source, effect_ambilight, EffectLiveSlot};
use super::super::effects::EffectDraw;
use super::super::live::{
    retune_ambilight_live, AmbilightLiveSettings, ColorCorrectionLive, RoomGeometryLive,
};
use super::super::pacing::{capture_interval_for, StripRate};
use super::super::strip_set::StripSpec;
use super::super::test_support::{worker_test_guard, PushSource, Watchdog};
use super::super::usb_output::UsbOutputPlan;
use super::super::worker::{start_ambilight_worker, Area, HostedSpec, WorkerPacing, WorkerTime};
use super::super::AmbilightPayload;
use super::pictures::Picture;
use super::{hold_to_the_recording, of_hue, Device, Page};
use crate::commands::ambilight_capture::{
    AmbilightCaptureError, AmbilightFrameSource, CapturedFrame, LatestFrame, Seen,
};
use crate::commands::hue::frame::{
    HueAreaChannel, HueColorSender, HueColorUpdate, HueScreenRegion,
};
use crate::commands::hue::state_store::{HueActiveOutputContext, HueOutputLive};
use crate::commands::hue_intensity::LightingSmoothingPreset;
use crate::commands::led_calibration::{LedCalibrationConfig, LedSegmentCounts};
use crate::commands::led_output::{
    ColorCorrectionConfig, FirmwareProfile, LedChipType, LedColorOrder, LedOutputBridge,
    LedOutputError, LedPacketSender, LedWhiteTone, StripWire,
};
use crate::commands::room_feed::{Cut, RoomFeed};
use crate::commands::runtime_telemetry::SharedRuntimeTelemetry;
use crate::commands::wled_sink::WledProtocol;
use crate::lights::host::{Facts, Hosted};

/// A wake comes up to this late, in microseconds.
const LATE: u64 = 1_000;

/// What happens at one moment of the script.
#[derive(Clone)]
enum Act {
    Show(Picture, i32),
    Tune(AmbilightPayload),
    Correct(ColorCorrectionConfig),
    Order(LedColorOrder),
    Play(EffectPayload),
    /// The lights with a thread of their own come or go.
    Host(bool),
}

#[derive(Clone)]
struct Cue {
    /// In microseconds.
    at: u64,
    note: Option<&'static str>,
    act: Option<Act>,
}

/// A script being written: each part goes on from the end of the one before.
#[derive(Default)]
struct Script {
    cues: VecDeque<Cue>,
    ends: u64,
}

impl Script {
    fn part(mut self, note: &'static str) -> Self {
        self.cues.push_back(Cue {
            at: self.ends,
            note: Some(note),
            act: None,
        });
        self
    }

    fn act(mut self, act: Act) -> Self {
        self.cues.push_back(Cue {
            at: self.ends,
            note: None,
            act: Some(act),
        });
        self
    }

    fn wait(mut self, ms: u64) -> Self {
        self.ends += ms * 1_000;
        self
    }

    /// `count` acts, one every `us` microseconds.
    fn every(mut self, us: u64, count: i32, act: impl Fn(i32) -> Act) -> Self {
        for step in 0..count {
            self = self.act(act(step));
            self.ends += us;
        }
        self
    }

    fn rolls(self, picture: Picture, a_second: u64, count: i32) -> Self {
        self.every(1_000_000 / a_second, count, |step| Act::Show(picture, step))
    }
}

/// The smoothing and the reading of black bars that most users run with.
fn ambilight() -> AmbilightPayload {
    AmbilightPayload {
        brightness: 1.0,
        black_border_detection: true,
        saturation: Some(1.0),
        lighting_smoothing_preset: Some(LightingSmoothingPreset::Moderate),
        output_delay_ms: Some(0),
        ..AmbilightPayload::default()
    }
}

/// Everything a screen does and a user changes while it is followed.
fn a_screen() -> Script {
    let dragged = |step: i32| step as f32 / 8.0;
    let last = AmbilightPayload {
        brightness: 0.35,
        saturation: Some(1.6),
        ..ambilight()
    };
    let held_back = AmbilightPayload {
        output_delay_ms: Some(100),
        ..last.clone()
    };
    Script::default()
        .part("a still picture")
        .wait(500)
        .part("20 pictures a second")
        .rolls(Picture::Day, 20, 16)
        .part("30 pictures a second")
        .rolls(Picture::Day, 30, 24)
        .part("60 pictures a second")
        .rolls(Picture::Day, 60, 48)
        .part("a cut")
        .act(Act::Show(Picture::Other, 0))
        .wait(500)
        .part("a dark scene")
        .rolls(Picture::Night, 30, 30)
        .part("a film between black bars")
        .rolls(Picture::Film, 24, 54)
        .part("a drag of the brightness over a still picture")
        .act(Act::Show(Picture::Day, 7))
        .wait(120)
        .every(50_000, 8, |step| {
            Act::Tune(AmbilightPayload {
                brightness: 1.0 - 0.65 * dragged(step + 1),
                ..ambilight()
            })
        })
        .part("a drag of the colour correction")
        .every(50_000, 8, |step| {
            Act::Correct(ColorCorrectionConfig {
                kelvin: 6_500 - 400 * (step as u16 + 1),
                tint: 0.4 * dragged(step + 1),
                gamma_r: 2.2 - 0.4 * dragged(step + 1),
                ..ColorCorrectionConfig::default()
            })
        })
        .part("another saturation")
        .act(Act::Tune(last))
        .wait(150)
        .part("another colour order")
        .act(Act::Order(LedColorOrder::Grb))
        .wait(150)
        .part("30 pictures a second, held back by 100 ms")
        .act(Act::Tune(held_back))
        .rolls(Picture::Day, 30, 24)
        .part("a still picture, until the lights rest")
        .wait(5_000)
}

/// One that answers and then fails is opened again and again, over a picture that stands still.
fn a_light_that_comes_and_goes() -> Script {
    let still = Script::default()
        .part("a still picture, until the lights rest")
        .wait(6_000)
        .part("a light that comes and goes");
    (0..4).fold(still, |script, _| {
        script
            .act(Act::Host(false))
            .wait(700)
            .act(Act::Host(true))
            .wait(700)
    })
}

fn effect(id: EffectId) -> EffectPayload {
    EffectPayload {
        id,
        speed: 0.8,
        // Long over: how far a sunrise has come is the wall clock's to say.
        started_at_ms: (id == EffectId::Sunrise).then_some(1),
        ..DEFAULT_EFFECT
    }
}

/// One effect, turned down and sped up halfway.
fn plays(note: &'static str, id: EffectId) -> (Script, Shows) {
    let script = Script::default()
        .part(note)
        .wait(300)
        .act(Act::Play(EffectPayload {
            brightness: 0.4,
            speed: 1.0,
            ..effect(id)
        }))
        .wait(300);
    (script, Shows::Effect(effect(id)))
}

fn a_test() -> (Script, Shows) {
    let dimmer = AmbilightPayload {
        brightness: 0.5,
        ..painted()
    };
    let script = Script::default()
        .part("a test that is drawn")
        .wait(300)
        .act(Act::Tune(dimmer))
        .wait(300);
    (script, Shows::Test)
}

/// What a test runs with: nothing smooths it.
fn painted() -> AmbilightPayload {
    AmbilightPayload {
        smoothing_alpha: Some(1.0),
        black_border_detection: false,
        lighting_smoothing_preset: None,
        ..ambilight()
    }
}

/// Where the worker's picture comes from.
enum Shows {
    Screen,
    /// The app draws it, as a test pattern.
    Test,
    /// The screen, as the scene that measures the delay has it: as it is, unsmoothed.
    Latency,
    Effect(EffectPayload),
}

/// The lights of one page.
#[derive(Default)]
struct Lights {
    strips: Vec<StripSpec>,
    device: Option<Arc<Device>>,
    hue: bool,
    /// The app's page draws the room meanwhile, and gets these frames.
    looked_at: Option<Frames>,
    /// The packet each serial port was sent last.
    last: Packets,
    /// Lights with a thread of their own.
    hosted: Vec<Arc<Hosted>>,
}

/// What the room was given, in the order it came.
type Frames = Arc<Mutex<Vec<Vec<u8>>>>;

type Packets = Arc<Mutex<HashMap<String, Vec<u8>>>>;

fn layout(top: u16, right: u16, bottom: u16, left: u16) -> LedCalibrationConfig {
    LedCalibrationConfig {
        template_id: None,
        counts: LedSegmentCounts {
            top,
            right,
            bottom,
            left,
        },
        bottom_missing: 0,
        corner_ownership: "horizontal".to_string(),
        visual_preset: "vivid".to_string(),
        start_anchor: "left-end".to_string(),
        direction: "cw".to_string(),
        total_leds: top + right + bottom + left,
        start_local_index: None,
    }
}

fn around(leds: u16) -> LedCalibrationConfig {
    let side = leds / 5;
    layout(leds / 2 - side, side, leds / 2 - side, side)
}

impl Lights {
    fn strip(mut self, plan: UsbOutputPlan, layout: LedCalibrationConfig, wire: StripWire) -> Self {
        // The mode's strip follows the live order, one beside it keeps its own.
        let color_order = (!self.strips.is_empty()).then_some(LedColorOrder::Brg);
        self.strips.push(StripSpec {
            plan: Some(plan),
            layout: Some(layout),
            wire,
            correction: ColorCorrectionConfig::default(),
            color_order,
        });
        self
    }

    fn usb(self, name: &'static str, layout: LedCalibrationConfig, wire: StripWire) -> Self {
        self.strip(UsbOutputPlan::Serial(name.to_string()), layout, wire)
    }

    fn wled(protocol: WledProtocol, leds: u16) -> Self {
        Self::default().beside_wled(protocol, around(leds))
    }

    fn beside_wled(self, protocol: WledProtocol, layout: LedCalibrationConfig) -> Self {
        let device = Device::new();
        let plan = UsbOutputPlan::Wled(device.config(protocol, layout.total_leds));
        Self {
            device: Some(Arc::new(device)),
            ..self
        }
        .strip(plan, layout, StripWire::default())
    }

    fn with_hue(self) -> Self {
        Self { hue: true, ..self }
    }

    /// Somebody looks at the room of these lights, by which stream of Hue.
    fn room(&self, hue: Option<&HueOutputLive>) -> Option<Arc<RoomFeed>> {
        let frames = Arc::clone(self.looked_at.as_ref()?);
        let strips = self.strips.iter().filter_map(|strip| {
            let leds = strip.layout.as_ref()?.total_leds;
            Some((strip.plan.clone()?, leds.into()))
        });
        let cut = Cut {
            strips: strips.collect(),
            hue: hue.map(HueOutputLive::generation),
        };
        Some(RoomFeed::looked_at(cut, false, move |frame| {
            frames.lock().unwrap().push(frame);
        }))
    }

    /// A fast one and a slow one, on beats that fall between those of the outputs.
    fn with_hosted(self) -> Self {
        let there = |gap, closest: bool, shape| {
            let light = Hosted::wanted_lit();
            light.comes(Some(Facts {
                shape,
                to_scale: true,
                pace: DriverPace {
                    gap: Duration::from_millis(gap),
                    closest: closest.then_some(Duration::from_millis(8)),
                    ..DriverPace::CAREFUL
                },
                order: [0, 1, 2],
            }));
            light
        };
        let hosted = vec![
            there(16, true, Shape::Chain { zones: 40 }),
            there(37, false, Shape::Point),
        ];
        Self { hosted, ..self }
    }

    /// What the system is asked to leave between two pictures.
    fn capture_interval(&self) -> Duration {
        let rates: Vec<StripRate> = self
            .strips
            .iter()
            .filter_map(|strip| {
                let leds = strip.layout.as_ref()?.total_leds;
                Some(StripRate::of(strip.plan.as_ref()?, leds, strip.wire))
            })
            .collect();
        capture_interval_for(&rates)
    }
}

/// In the bridge's space: beside the screen on the left and on the right, and above it.
fn lamps() -> Vec<HueAreaChannel> {
    [
        (HueScreenRegion::Left, -0.8, 0.2),
        (HueScreenRegion::Right, 0.9, -0.1),
        (HueScreenRegion::Top, 0.1, 0.9),
    ]
    .into_iter()
    .enumerate()
    .map(
        |(id, (screen_region, position_x, position_y))| HueAreaChannel {
            channel_id: id as u8,
            light_ids: vec![format!("lamp-{id}")],
            screen_region,
            position_x,
            position_y,
            position_z: None,
            bridge_position: None,
            light_key: None,
            fixture: None,
        },
    )
    .collect()
}

/// What the script reaches into.
struct Levers {
    settings: Arc<AmbilightLiveSettings>,
    effect: Option<EffectLiveSlot>,
    screen: Option<Arc<LatestFrame>>,
    hosted: Vec<(Arc<Hosted>, Option<Arc<Facts>>)>,
}

struct Running {
    /// In microseconds.
    now: u64,
    script: Script,
    page: Page,
    finished: Option<Sender<()>>,
}

/// The clock, the screen and everything that is sent to.
struct Stage {
    started: Instant,
    levers: Levers,
    device: Option<Arc<Device>>,
    targets: Mutex<Receiver<HueColorUpdate>>,
    running: Mutex<Running>,
}

/// The same for the same moment, whatever woke the loop before it.
fn lateness(due: u64) -> u64 {
    let mut mixed = due.wrapping_add(0x9E37_79B9_7F4A_7C15);
    mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    (mixed ^ (mixed >> 31)) % (LATE + 1)
}

impl Running {
    fn is_over(&self) -> bool {
        self.now >= self.script.ends
    }

    /// Where a line begins: when, in milliseconds, and to whom.
    fn moment(&self, to: impl Display) -> String {
        format!("{}.{:03} {to}", self.now / 1_000, self.now % 1_000)
    }
}

impl Stage {
    fn lock(&self) -> MutexGuard<'_, Running> {
        self.running.lock().unwrap_or_else(|err| err.into_inner())
    }

    fn at(&self, us: u64) -> Instant {
        self.started + Duration::from_micros(us)
    }

    /// Writes down what WLED and Hue were given since the last wait. No time has passed since.
    fn book(&self, running: &mut Running) {
        for (_, datagram) in self.device.iter().flat_map(|device| device.received()) {
            let line = running.moment("wled");
            running.page.sent(line, &datagram);
        }
        for target in self.targets.lock().unwrap().try_iter() {
            let (bytes, light) = of_hue(&target);
            let line = running.moment("hue");
            running.page.weighed(line, &bytes, &light);
        }
    }

    fn play(&self, running: &mut Running) {
        let now = running.now;
        while let Some(cue) = running.script.cues.pop_front_if(|cue| cue.at <= now) {
            if let Some(note) = cue.note {
                running.page.note(note);
            }
            let Levers {
                settings,
                effect,
                screen,
                hosted,
            } = &self.levers;
            match cue.act {
                None => {}
                Some(Act::Show(picture, step)) => {
                    let mut frame = picture.frame(step);
                    frame.captured_at = self.at(cue.at);
                    screen.as_ref().expect("a screen").publish(frame);
                }
                Some(Act::Tune(payload)) => retune_ambilight_live(settings, &payload),
                Some(Act::Correct(correction)) => settings.correction().publish(correction),
                Some(Act::Order(order)) => settings.store_color_order(order),
                Some(Act::Host(there)) => {
                    for (light, facts) in hosted {
                        let facts = facts.as_deref().filter(|_| there);
                        light.comes(facts.cloned());
                    }
                }
                // What `retune_lighting` does to a running effect.
                Some(Act::Play(payload)) => {
                    retune_ambilight_live(settings, &effect_ambilight(&payload));
                    *effect.as_ref().expect("an effect").lock().unwrap() = payload;
                }
            }
        }
    }
}

impl WorkerTime for Stage {
    fn now(&self) -> Instant {
        self.at(self.lock().now)
    }

    fn wait_until(&self, until: Instant, frames: Option<(&LatestFrame, Seen)>) -> bool {
        let mut running = self.lock();
        if running.is_over() {
            if let Some(finished) = running.finished.take() {
                let _ = finished.send(());
            }
            drop(running);
            // Until it is stopped the loop only turns.
            std::thread::yield_now();
            return false;
        }
        self.book(&mut running);
        // What came before the wait ends it at once.
        if let Some((slot, seen)) = frames {
            if slot.wait_beyond(seen, Duration::ZERO) {
                return true;
            }
            if slot.pokes() != seen.pokes {
                return false;
            }
        }
        // Rounded up, or the loop would find itself a moment early and wait for nothing.
        let until = until.saturating_duration_since(self.started).as_nanos();
        let until = u64::try_from(until.div_ceil(1_000)).expect("a moment of the script");
        // A picture and a change wake the loop; one that waits out its beat sees no picture.
        let sees_pictures = frames.is_some_and(|(_, seen)| seen.seq.is_some());
        let wakes = |cue: &&Cue| match cue.act {
            None => false,
            Some(Act::Show(..)) => sees_pictures,
            Some(_) => true,
        };
        let due = running.script.cues.iter().find(wakes);
        let due = due.map_or(until, |cue| until.min(cue.at));
        if due > running.now {
            running.now = due + lateness(due);
        }
        if running.is_over() {
            return false;
        }
        self.play(&mut running);
        drop(running);
        frames.is_some_and(|(slot, seen)| slot.wait_beyond(seen, Duration::ZERO))
    }
}

/// The serial ports, named as their lines are.
struct Ports(Arc<Stage>, Packets);

impl LedPacketSender for Ports {
    fn send(&self, port_name: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        let mut running = self.0.lock();
        if !running.is_over() {
            let line = running.moment(port_name);
            running.page.sent(line, packet);
            let mut last = self.1.lock().unwrap();
            last.insert(port_name.to_string(), packet.to_vec());
        }
        Ok(())
    }

    fn disconnect_session(&self, _port_name: &str) {}
}

/// Drawn anew whenever it is asked for, as a test pattern is.
struct Drawn(Arc<Stage>);

impl AmbilightFrameSource for Drawn {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        let now = self.0.lock().now;
        let mut frame = Picture::Drawn.frame((now / 16_000) as i32);
        frame.captured_at = self.0.at(now);
        Ok(Arc::new(frame))
    }
}

/// Runs the worker over `script` and writes down what each of `lights` is sent.
fn perform(page: Page, lights: &Lights, (script, shows): (Script, Shows)) -> Page {
    let _watchdog = Watchdog::arm("the recording", Duration::from_secs(300));
    let _guard = worker_test_guard();
    let started = Instant::now();
    let settings = |payload: &AmbilightPayload| {
        let correction = ColorCorrectionLive::new(ColorCorrectionConfig::default());
        AmbilightLiveSettings::for_payload(payload, correction)
    };
    let capture_interval = lights.capture_interval();
    let live = WorkerPacing::live(capture_interval);
    let (settings, mut pacing) = match &shows {
        Shows::Screen => (settings(&ambilight()), live),
        Shows::Test => (
            settings(&painted()),
            WorkerPacing {
                synthetic: true,
                ..live
            },
        ),
        Shows::Latency => (
            settings(&painted()),
            WorkerPacing {
                latency: Some(Arc::new(|_| {})),
                ..live
            },
        ),
        Shows::Effect(effect) => {
            let draw = EffectDraw {
                live: Arc::new(Mutex::new(effect.clone())),
                clock: Arc::default(),
            };
            let settings = settings(&effect_ambilight(effect));
            (settings, WorkerPacing::drawn(capture_interval, draw))
        }
    };
    let screen = matches!(shows, Shows::Screen | Shows::Latency).then(|| {
        let mut first = Picture::Day.frame(0);
        first.captured_at = started;
        PushSource::holding(first)
    });
    let (color_sender, targets) = HueColorSender::recording(lamps().len());
    pacing.hosted = lights
        .hosted
        .iter()
        .map(|light| HostedSpec {
            light: Arc::clone(light),
            source: Hosted::SOURCE,
            area: Area::Screen {
                left: -1.0,
                bottom: -1.0,
                right: 1.0,
                top: 1.0,
            },
        })
        .collect();
    let hue = lights.hue.then(|| {
        HueOutputLive::holding(HueActiveOutputContext {
            channels: lamps(),
            color_sender,
        })
    });
    let watched = lights
        .room(hue.as_deref())
        .and_then(|room| Some(build_preview_emit_context(Some(Arc::default()))?.with_room(room)));
    let (finished, over) = channel();
    let stage = Arc::new(Stage {
        started,
        levers: Levers {
            settings: Arc::clone(&settings),
            effect: pacing.effect.as_ref().map(|draw| Arc::clone(&draw.live)),
            screen: screen.as_ref().map(|source| Arc::clone(&source.slot)),
            hosted: lights
                .hosted
                .iter()
                .map(|light| (Arc::clone(light), light.facts()))
                .collect(),
        },
        device: lights.device.clone(),
        targets: Mutex::new(targets),
        running: Mutex::new(Running {
            now: 0,
            script,
            page,
            finished: Some(finished),
        }),
    });
    // The first note stands above the first frame, which goes out before the loop runs.
    stage.play(&mut stage.lock());
    let clock = Arc::clone(&stage);
    pacing.clock = Arc::new(move || clock.now());
    pacing.time = stage.clone();
    let source: Box<dyn AmbilightFrameSource> = match (screen, &shows) {
        (Some(screen), _) => Box::new(screen),
        (None, Shows::Effect(_)) => create_effect_frame_source(),
        (None, _) => Box::new(Drawn(Arc::clone(&stage))),
    };
    let worker = start_ambilight_worker(
        LedOutputBridge::from_sender(Arc::new(Ports(
            Arc::clone(&stage),
            Arc::clone(&lights.last),
        ))),
        lights.strips.clone(),
        settings,
        source,
        SharedRuntimeTelemetry::default(),
        hue,
        None,
        watched,
        RoomGeometryLive::new(None),
        pacing,
    )
    .expect("worker starts");
    over.recv().expect("the script ends");
    worker.stop();
    let page = std::mem::replace(&mut stage.lock().page, Page::new(""));
    page
}

/// A screen, an effect and a test on the same lights.
fn every_mode(name: &'static str, lights: Lights) -> Page {
    [
        (a_screen(), Shows::Screen),
        plays("an effect", EffectId::Wave),
        a_test(),
    ]
    .into_iter()
    .fold(Page::new(name), |page, part| perform(page, &lights, part))
}

const LUMASYNC: FirmwareProfile = FirmwareProfile::LumaSyncV1;
const ADALIGHT: FirmwareProfile = FirmwareProfile::Adalight;
const RGB: LedChipType = LedChipType::Ws2812bGrb;
const RGBW: LedChipType = LedChipType::Sk6812Rgbw;

fn white(white_tone: LedWhiteTone) -> StripWire {
    StripWire {
        white_tone,
        ..StripWire::of(LUMASYNC, RGBW)
    }
}

fn adalight(baud: u32) -> StripWire {
    StripWire {
        baud,
        ..StripWire::of(ADALIGHT, RGB)
    }
}

fn wled_pages() -> impl Iterator<Item = Page> {
    [
        ("wled-ddp-60", WledProtocol::Ddp, 60),
        ("wled-ddp-600", WledProtocol::Ddp, 600),
        ("wled-drgb-60", WledProtocol::Drgb, 60),
        ("wled-drgb-600", WledProtocol::Drgb, 600),
    ]
    .into_iter()
    .map(|(name, protocol, leds)| every_mode(name, Lights::wled(protocol, leds)))
}

fn usb_pages() -> impl Iterator<Item = Page> {
    [
        ("usb-lumasync", 60, StripWire::of(LUMASYNC, RGB)),
        ("usb-rgbw-neutral", 60, white(LedWhiteTone::Neutral)),
        ("usb-rgbw-warm", 60, white(LedWhiteTone::Warm)),
        ("usb-adalight-115200", 164, adalight(115_200)),
        ("usb-adalight-500000", 164, adalight(500_000)),
    ]
    .into_iter()
    .map(|(name, leds, wire)| every_mode(name, Lights::default().usb("usb", around(leds), wire)))
}

fn hue_pages() -> impl Iterator<Item = Page> {
    let beside = Lights::default().usb("usb", around(60), StripWire::of(LUMASYNC, RGB));
    [
        ("hue", Lights::default().with_hue()),
        ("hue-beside-usb", beside.with_hue()),
    ]
    .into_iter()
    .map(|(name, lights)| every_mode(name, lights))
}

/// One above the screen and one down both sides, each with its own wire, speed and order. A test and
/// an effect have only the first of two strips, so the screen alone is run here.
fn two_strips() -> Lights {
    let above = layout(60, 0, 0, 0);
    let sides = layout(0, 20, 0, 20);
    Lights::default()
        .usb("above", above, StripWire::of(LUMASYNC, RGB))
        .usb("sides", sides, adalight(500_000))
}

fn two_strips_page(lights: &Lights) -> Page {
    perform(Page::new("two-strips"), lights, (a_screen(), Shows::Screen))
}

/// A strip on a cable around the screen, and a device above it: the mode's own is the cable's, then the
/// device's.
fn cable_and_wled_page() -> Page {
    let above = || layout(48, 0, 0, 0);
    let around = || around(60);
    let wire = StripWire::of(LUMASYNC, RGB);
    let cable_first = Lights::default()
        .usb("usb", around(), wire)
        .beside_wled(WledProtocol::Ddp, above());
    let device_first = Lights::default()
        .beside_wled(WledProtocol::Ddp, above())
        .usb("usb", around(), wire);
    [cable_first, device_first]
        .iter()
        .fold(Page::new("cable-and-wled"), |page, lights| {
            perform(page, lights, (a_screen(), Shows::Screen))
        })
}

/// Every effect but the one that follows the time of day, and the scene that measures the delay.
fn effects_page() -> Page {
    let lights = Lights::default()
        .usb("usb", around(60), StripWire::of(LUMASYNC, RGB))
        .with_hue();
    let effects = [
        ("wave", EffectId::Wave),
        ("cycle", EffectId::Cycle),
        ("breathe", EffectId::Breathe),
        ("candle", EffectId::Candle),
        ("fireplace", EffectId::Fireplace),
        ("drift", EffectId::Drift),
        ("gradient", EffectId::Gradient),
        ("ocean", EffectId::Ocean),
        ("aurora", EffectId::Aurora),
        ("twinkle", EffectId::Twinkle),
        ("comet", EffectId::Comet),
        ("scanner", EffectId::Scanner),
        ("chase", EffectId::Chase),
        ("plasma", EffectId::Plasma),
        ("a sunrise that is over", EffectId::Sunrise),
    ];
    let latency = Script::default()
        .part("the scene that measures the delay")
        .every(200_000, 4, |step| {
            let picture = [Picture::Other, Picture::Night][step as usize % 2];
            Act::Show(picture, step)
        });
    effects
        .into_iter()
        .map(|(note, id)| plays(note, id))
        .chain([(latency, Shows::Latency)])
        .fold(Page::new("effects"), |page, part| {
            perform(page, &lights, part)
        })
}

pub(super) fn pages() -> impl Iterator<Item = Page> {
    wled_pages()
        .chain(usb_pages())
        .chain(hue_pages())
        .chain(std::iter::once_with(|| two_strips_page(&two_strips())))
        .chain(std::iter::once_with(cable_and_wled_page))
        .chain(std::iter::once_with(effects_page))
}

#[test]
fn a_wled_device_is_sent_what_was_recorded() {
    hold_to_the_recording(wled_pages());
}

#[test]
fn a_usb_strip_is_sent_what_was_recorded() {
    hold_to_the_recording(usb_pages());
}

#[test]
fn hue_is_handed_what_was_recorded() {
    hold_to_the_recording(hue_pages());
}

#[test]
fn two_strips_are_each_sent_what_was_recorded() {
    hold_to_the_recording([two_strips_page(&two_strips())]);
}

#[test]
fn a_cable_and_a_wled_device_are_each_sent_what_was_recorded() {
    hold_to_the_recording([cable_and_wled_page()]);
}

/// The device takes its datagrams faster than the cable its packets, and either would be sent on its own
/// beat alone.
#[test]
fn a_wled_device_beside_a_cable_moves_nothing_of_what_the_cable_is_sent() {
    let alone = || Lights::default().usb("usb", around(60), StripWire::of(LUMASYNC, RGB));
    let page = |lights: Lights| perform(Page::new("beside"), &lights, (a_screen(), Shows::Screen));
    let beside = page(alone().beside_wled(WledProtocol::Ddp, layout(48, 0, 0, 0)));
    page(alone()).is_kept_by(&beside.of("usb"));
}

#[test]
fn every_effect_draws_what_was_recorded() {
    hold_to_the_recording([effects_page()]);
}

/// The same pages with the room on the app's page: the lights get what they got, byte for byte and at
/// the same moments, while they move and where they rest.
#[test]
fn a_room_that_is_looked_at_changes_nothing_of_what_the_lights_are_sent() {
    let usb = |leds| Lights::default().usb("usb", around(leds), StripWire::of(LUMASYNC, RGB));
    let seen = |lights: Lights| Lights {
        looked_at: Some(Frames::default()),
        ..lights
    };
    let beside = seen(usb(60).with_hue());
    let device = seen(Lights::wled(WledProtocol::Ddp, 60));
    let lamps = seen(Lights::default().with_hue());
    let two = seen(two_strips());
    let watched = [&beside, &device, &lamps, &two].map(|lights| lights.looked_at.clone().unwrap());
    let (room, sent) = (Arc::clone(&watched[3]), Arc::clone(&two.last));

    hold_to_the_recording([
        every_mode("hue-beside-usb", beside),
        every_mode("wled-ddp-60", device),
        every_mode("hue", lamps),
        two_strips_page(&two),
    ]);

    for (frames, leds) in watched.into_iter().zip([60, 60, 0, 100]) {
        let frames = frames.lock().unwrap();
        assert!(frames.len() > 100, "{} frames", frames.len());
        let count = |frame: &[u8]| u32::from_le_bytes(frame[8..12].try_into().unwrap());
        assert!(frames.iter().all(|frame| count(frame) == leds));
    }

    let room = room.lock().unwrap();
    shows_what_two_strips_are_sent(room.last().unwrap(), &sent.lock().unwrap());
}

/// At rest, each LED of `two_strips` as the page draws it against the light its strip was told to make: the
/// first 60 of the strip above, the next 40 of the one down the sides, in the brightness and the colour
/// correction the script ends with.
fn shows_what_two_strips_are_sent(frame: &[u8], sent: &HashMap<String, Vec<u8>>) {
    let part = |byte: u8| f32::from(byte) / 255.0;
    // The first carries its brightness beside its pixels, and follows the colour order of the mode.
    let above = &sent["above"];
    let brightness = part(above[2]);
    let above = above[5..185].as_chunks::<3>().0.iter();
    let above = above.map(|&[g, r, b]| [r, g, b].map(|byte| part(byte) * brightness));
    let sides = sent["sides"][6..].as_chunks::<3>().0.iter();
    let sides = sides.map(|&[b, r, g]| [r, g, b].map(part));
    let sent: Vec<[f32; 3]> = above.chain(sides).collect();
    let drawn = frame[16..].as_chunks::<3>().0.iter();
    let drawn: Vec<[f32; 3]> = drawn
        .map(|led| led.map(|byte| part(byte).powf(2.2)))
        .collect();
    assert_eq!((drawn.len(), sent.len()), (100, 100));
    let furthest = drawn
        .iter()
        .zip(&sent)
        .flat_map(|(drawn, sent)| [0, 1, 2].map(|c| (drawn[c] - sent[c]).abs()))
        .fold(0.0, f32::max);
    // Both are whole bytes, and a strip shares out what a byte leaves over among its LEDs.
    assert!(furthest < 2.0 / 255.0, "{furthest} apart");
}

/// Whether somebody takes what it is given or its thread hangs is all one to the worker, which is why
/// nobody takes it here.
#[test]
fn a_light_with_a_thread_of_its_own_takes_nothing_from_the_others() {
    let beside = || {
        Lights::default()
            .usb("usb", around(60), StripWire::of(LUMASYNC, RGB))
            .with_hue()
    };
    let wled = || Lights::wled(WledProtocol::Drgb, 60);
    let parts = |lights: &Lights| {
        let parts = [(a_screen(), Shows::Screen), a_test()];
        let page = |page, part| perform(page, lights, part);
        parts.into_iter().fold(Page::new("beside"), page)
    };
    two_strips_page(&two_strips()).is_kept_by(&two_strips_page(&two_strips().with_hosted()));
    for lights in [&beside as &dyn Fn() -> Lights, &wled] {
        let with = lights().with_hosted();
        parts(&lights()).is_kept_by(&parts(&with));
        for light in with.hosted {
            assert!(light.given().is_some(), "it was given nothing");
        }
    }
}

#[test]
fn a_light_that_comes_and_goes_over_a_still_picture_has_nothing_sent_to_the_others() {
    let beside = || {
        Lights::default()
            .usb("usb", around(60), StripWire::of(LUMASYNC, RGB))
            .with_hue()
    };
    let wled = || Lights::wled(WledProtocol::Drgb, 60);
    let page = |lights: &Lights| {
        let part = (a_light_that_comes_and_goes(), Shows::Screen);
        perform(Page::new("comes and goes"), lights, part)
    };
    for lights in [&beside as &dyn Fn() -> Lights, &wled] {
        let with = lights().with_hosted();
        page(&lights()).is_kept_by(&page(&with));
        for light in with.hosted {
            assert!(light.given().is_some(), "it was given nothing");
        }
    }
}
