//! Equivalence, allocation and cost checks for the ambilight worker's per-frame
//! step. See docs/architecture/capture-and-pipeline.md, "Measuring the frame
//! budget".

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use super::frame_pipeline::{
    strip_topology_for, AmbilightFramePipeline, FramePipelineConfig, FrameSettings, Reads,
    StageConfig,
};
use super::live::{AmbilightLiveSettings, RoomGeometryLive};
use super::pacing::StripPace;
use super::sampling::{
    border_detections_on_this_thread, hue_sample_table, sample_window_for, strip_for_worker,
    BlackBorderCache, FrameSampler, HueSampleTable, SampleWindow, SYNTHETIC_SAMPLE_WINDOW,
    WHOLE_FRAME_SAMPLE_WINDOW,
};
use super::smoothing::{decay, smoothstep, Pace, TimeSmoother, SMOOTHING_REFERENCE_INTERVAL};
use super::strip_set::StripSpec;
use super::test_support::{worker_test_guard, PushSource, ServesOnce, SteppedTime};
use super::usb_output::UsbOutputPlan;
use super::worker::{start_ambilight_worker, WorkerPacing};
use super::*;
use crate::commands::ambilight_capture::{
    detect_black_borders, AmbilightCaptureError, AmbilightFrameSource, BlackBorderInsets,
    CapturedFrame, LatestFrame, BLACK_BORDER_THRESHOLD,
};
use crate::commands::ambilight_scene::{LightSetState, LightTopology, SceneAnalyzer};
use crate::commands::hue::frame::{HueAreaChannel, HueColorSender, HueRgb, HueScreenRegion};
use crate::commands::hue::state_store::{
    HueActiveOutputContext, HueChannelPlacementOverride, HueOutputLive,
};
use crate::commands::hue_intensity::LightingSmoothingPreset;
use crate::commands::led_calibration::{
    build_led_sequence, sample_frame_for_sequence, sample_frame_within_insets,
    LedCalibrationConfig, LedSegment, LedSegmentCounts, LedSequenceItem, StripShape,
};
use crate::commands::led_output::correction::light_of_code;
use crate::commands::led_output::correction::oklab::Oklab;
use crate::commands::led_output::{
    ColorCorrectionConfig, EncoderPlan, FirmwareProfile, LedChipType, LedColorOrder,
    LedOutputBridge, LedOutputError, LedPacketSender, SerialSink, StripWire,
};
use crate::commands::runtime_telemetry::{read_runtime_telemetry, SharedRuntimeTelemetry};
use crate::models::room_map::{RoomDimensions, RoomGeometry, RoomSampling, TvAnchorPlacement};
use crate::test_wait::{wait_until, FAR_OFF};

mod stages;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/// What ScreenCaptureKit hands the worker for a 1920×1080 or 3840×2160 display
/// (`MAX_CAPTURE_DIM` 640, integer scale). A 2560×1600 panel gives 640×400.
const FRAME_W: u32 = 640;
const FRAME_H: u32 = 360;

fn calibration(top: u16, right: u16, bottom: u16, left: u16) -> LedCalibrationConfig {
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
        visual_preset: "subtle".to_string(),
        start_anchor: "top-start".to_string(),
        start_local_index: None,
        direction: "cw".to_string(),
        total_leds: top + right + bottom + left,
    }
}

fn strip_164() -> LedCalibrationConfig {
    calibration(50, 32, 50, 32)
}

fn strip_300() -> LedCalibrationConfig {
    calibration(90, 60, 90, 60)
}

const WIRE_COMBOS: [(FirmwareProfile, LedChipType); 4] = [
    (FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
    (FirmwareProfile::LumaSyncV1, LedChipType::Sk6812Rgbw),
    (FirmwareProfile::Adalight, LedChipType::Ws2812bGrb),
    (FirmwareProfile::Adalight, LedChipType::Sk6812Rgbw),
];

/// Non-default on every axis, so a per-frame LUT or Kelvin rebuild would do
/// real work instead of hitting the shared 2.2 table.
fn color_correction() -> ColorCorrectionConfig {
    ColorCorrectionConfig {
        gamma_r: 2.4,
        gamma_g: 2.2,
        gamma_b: 2.0,
        kelvin: 5000,
        saturation: 1.2,
        ..ColorCorrectionConfig::default()
    }
}

/// Deterministic content with a fixed letterbox, so black-border detection
/// answers the same whenever its 2.5 s timer happens to fire. The palette
/// changes every 12 frames (a hard cut) and a bright block moves every frame.
fn scene_frame(width: u32, height: u32, t: u32) -> CapturedFrame {
    let (w, h) = (width as usize, height as usize);
    let bar = h / 10;
    let palette = (t / 12) % 3;
    let block_x = (t as usize * 23) % w;
    let block_y = h / 2 + (t as usize * 7) % (h / 4);
    let mut pixels_rgb = Vec::with_capacity(w * h);
    for y in 0..h {
        for x in 0..w {
            if y < bar || y >= h - bar {
                pixels_rgb.push([0, 0, 0]);
                continue;
            }
            if x.abs_diff(block_x) < w / 10 && y.abs_diff(block_y) < h / 8 {
                pixels_rgb.push([255, 220, 40]);
                continue;
            }
            pixels_rgb.push(match palette {
                0 => [(x * 255 / w) as u8, (y * 255 / h) as u8, 90],
                1 => [40, (x * 200 / w) as u8 + 30, (255 - y * 255 / h) as u8],
                _ => [(255 - x * 255 / w) as u8, 60, (y * 180 / h) as u8 + 40],
            });
        }
    }
    CapturedFrame::new(width, height, pixels_rgb)
}

fn scene_frames(width: u32, height: u32, count: u32) -> Vec<Arc<CapturedFrame>> {
    (0..count)
        .map(|t| Arc::new(scene_frame(width, height, t)))
        .collect()
}

fn hue_channel(channel_id: u8, x: f32, y: f32, z: Option<f32>) -> HueAreaChannel {
    HueAreaChannel {
        channel_id,
        light_key: None,
        bridge_position: None,
        light_ids: vec![format!("light-{channel_id}")],
        screen_region: HueScreenRegion::Center,
        position_x: x,
        position_y: y,
        position_z: z,
        fixture: None,
    }
}

fn hue_channels() -> Vec<HueAreaChannel> {
    vec![
        hue_channel(0, -0.8, 0.9, Some(0.3)),
        hue_channel(3, 0.7, -0.6, None),
    ]
}

fn placement(channel_id: u8, x: f32, y: f32, z: Option<f32>) -> HueChannelPlacementOverride {
    HueChannelPlacementOverride {
        channel_id,
        light_key: None,
        fixture: None,
        look_at: None,
        standing: Default::default(),
        position_x: x,
        position_y: y,
        position_z: z,
    }
}

fn room_geometry(placements: Vec<HueChannelPlacementOverride>) -> RoomSampling {
    RoomSampling::WithScreen(RoomGeometry {
        dimensions: RoomDimensions {
            width_meters: 4.0,
            depth_meters: 5.0,
            height_meters: 2.5,
        },
        tv: TvAnchorPlacement {
            x: 1.4,
            y: 0.0,
            width: 1.2,
            height: 0.1,
            rotation: None,
            locked: None,
            mount_height_meters: None,
        },
        hue_placements: placements,
    })
}

fn live_settings() -> Arc<AmbilightLiveSettings> {
    AmbilightLiveSettings::new(0.9, true, 0.35, 1.0)
}

/// Settings and room-map changes a running worker receives, keyed by the
/// capture call they precede. The threaded run applies them from inside
/// `capture_frame`, so they land on the same frame in both runs.
/// `border_off_at` exists for the lock-step tests only: re-enabling detection
/// waits on a wall-clock timer, which a threaded run cannot pin to a frame.
fn apply_script(
    call: usize,
    live: &AmbilightLiveSettings,
    room: &RoomGeometryLive,
    border_off_at: Option<usize>,
) {
    match call {
        6 => live.update(0.6, true, 0.8, 1.3, None),
        10 => room.publish(Some(room_geometry(vec![placement(
            0,
            -0.2,
            0.5,
            Some(0.8),
        )]))),
        14 => live.store_color_order(LedColorOrder::Grb),
        18 => room.publish(Some(room_geometry(vec![
            placement(3, 0.9, 0.9, Some(-0.4)),
            placement(0, -1.0, -1.0, None),
        ]))),
        22 => live.update(1.0, true, 0.2, 0.7, Some(LightingSmoothingPreset::Intense)),
        26 => room.publish(None),
        _ => {}
    }
    if border_off_at == Some(call) {
        live.update(
            live.read_brightness(),
            false,
            live.read_smoothing_alpha(),
            live.read_saturation(),
            None,
        );
    }
}

#[derive(Default)]
struct RecordingSender {
    packets: Mutex<Vec<Vec<u8>>>,
}

impl LedPacketSender for RecordingSender {
    fn send(&self, _port_name: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        self.packets
            .lock()
            .expect("packets lock")
            .push(packet.to_vec());
        Ok(())
    }

    fn disconnect_session(&self, _port_name: &str) {}
}

const PORT: &str = "perf-port";

// ---------------------------------------------------------------------------
// Reference: the worker's per-frame glue written out inline, with I/O replaced
// by recording and time fixed at one frame per `FRAME_GAP`. It is the
// yardstick both the threaded worker and the extracted step are held to —
// change it only together with the worker, and say why. Changed since the
// extraction: the strip samples inside the black-border insets; smoothing is
// time-based and runs on the smoothed-then-corrected order for every sink, and
// the mode's saturation is a factor of each output's correction, and the strip is
// rounded once, by its sink. What is sampled is light, and it is smoothed in Oklab,
// each light at a speed of its own and none faster than its strip is served. The
// strip is given its lights one send interval ahead of where they are.
// ---------------------------------------------------------------------------

/// Time between analysed frames in the lock-step runs: the reference
/// cadence, so the scene stage's per-frame rates are exactly the tuned ones.
const FRAME_GAP: Duration = SMOOTHING_REFERENCE_INTERVAL;

/// Per-channel colours and the brightness they were sent with.
type HueSend = (Vec<HueRgb>, f32);

struct ReferenceFrame {
    packet: Vec<u8>,
    /// The smoothed strip as its output gets it, before its correction.
    strip: Vec<Oklab>,
    hue: Option<HueSend>,
    brightness: f32,
    color_order: LedColorOrder,
    saturation: f32,
}

impl ReferenceFrame {
    fn send(&self, sink: &mut SerialSink) {
        sink.set_brightness(self.brightness);
        sink.set_color_order(self.color_order);
        sink.send_light(&self.strip, self.saturation)
            .expect("reference send");
    }
}

/// The last packet of a strip that is sent these frames and no other. A byte is held while the light is
/// close to its step (`OutputStage`), so a packet depends on the one before it on the wire: a frame
/// that never got there holds nothing.
fn last_of<'a>(wire: StripWire, frames: impl Iterator<Item = &'a ReferenceFrame>) -> Vec<u8> {
    let sent = Arc::new(RecordingSender::default());
    let bridge = LedOutputBridge::from_sender(sent.clone());
    let mut sink = SerialSink::on_wire(
        bridge,
        Some(PORT.to_string()),
        1.0,
        wire,
        &color_correction(),
    );
    frames.for_each(|frame| frame.send(&mut sink));
    let last = sent.packets.lock().expect("packets lock").pop();
    last.expect("a frame was sent")
}

/// One set of lights on its way: `state += (1 − e^(−dt/τ)) · (target − state)` on each axis, one three
/// hundred-thousandths away being there, and each light's `1/τ` from the preset's two ends.
#[derive(Default)]
struct ReferenceLights {
    state: Vec<Oklab>,
    target: Vec<Oklab>,
    own_hurry: Vec<f32>,
    rate: Vec<f32>,
}

impl ReferenceLights {
    fn start(&mut self, lights: &[[f32; 3]]) {
        self.state = in_oklab(lights);
        self.target = self.state.clone();
        self.own_hurry = vec![0.0; lights.len()];
        self.rate = vec![0.0; lights.len()];
    }

    fn step(&mut self) {
        for i in 0..self.state.len() {
            let k = 1.0 - decay(self.rate[i] * FRAME_GAP.as_secs_f32());
            let (Oklab(s), Oklab(t)) = (&mut self.state[i], &self.target[i]);
            for c in 0..3 {
                let left = t[c] - s[c];
                s[c] = if left.abs() <= 0.000_03 {
                    t[c]
                } else {
                    s[c] + k * left
                };
            }
        }
    }

    /// The lights as they will be `lead` from now, their targets staying.
    fn ahead(&self, lead: Duration) -> Vec<Oklab> {
        let ways = self.state.iter().zip(&self.target).zip(&self.rate);
        ways.map(|((Oklab(s), Oklab(t)), rate)| {
            let share = 1.0 - decay(rate * lead.as_secs_f32());
            Oklab([0, 1, 2].map(|c| s[c] + share * (t[c] - s[c])))
        })
        .collect()
    }

    fn aim(&mut self, lights: &[[f32; 3]], pace: Pace, frame_hurry: f32) {
        if self.state.len() != lights.len() {
            self.start(lights);
            return;
        }
        self.target = in_oklab(lights);
        for i in 0..lights.len() {
            let (Oklab(s), Oklab(t)) = (self.state[i], self.target[i]);
            let left = [t[0] - s[0], t[1] - s[1], t[2] - s[2]];
            let far = (left[0] * left[0] + left[1] * left[1] + left[2] * left[2]).sqrt();
            self.own_hurry[i] = (self.own_hurry[i] * 0.85).max(smoothstep(0.04, 0.14, far));
            self.rate[i] = pace.rate(self.own_hurry[i].max(frame_hurry));
        }
    }
}

/// The light of every LED, the crop given.
fn sampled_within(
    frame: &CapturedFrame,
    sequence: &[LedSequenceItem],
    shape: &StripShape,
    insets: &BlackBorderInsets,
) -> Vec<[f32; 3]> {
    let content = insets.content_bounds(frame.width as usize, frame.height as usize);
    let (mut sampler, mut lights) = (FrameSampler::default(), Vec::new());
    sampler.read(frame, &content, false, true, |_| true);
    sampler.strip(sequence, shape, &mut lights);
    lights
}

fn boxed(
    frame: &CapturedFrame,
    sequence: &[LedSequenceItem],
    shape: &StripShape,
    share: f32,
    insets: &BlackBorderInsets,
) -> Vec<[f32; 3]> {
    let mut lights = Vec::new();
    sample_frame_within_insets(frame, sequence, shape, share, insets, &mut lights);
    lights
}

/// The light each lamp of Hue's table sees, the crop given.
fn lamps_within(
    frame: &CapturedFrame,
    table: &HueSampleTable,
    insets: &BlackBorderInsets,
) -> Vec<[f32; 3]> {
    let content = insets.content_bounds(frame.width as usize, frame.height as usize);
    let mut sampler = FrameSampler::default();
    sampler.read(frame, &content, false, true, |_| false);
    let lamps = table.sample_points.iter().zip(&table.reach);
    lamps
        .map(|(&point, &reach)| sampler.lamp(frame, point, reach))
        .collect()
}

fn in_oklab(lights: &[[f32; 3]]) -> Vec<Oklab> {
    lights.iter().map(|&light| Oklab::of_light(light)).collect()
}

/// The beat of a strip on this wire, which no light of it moves faster than.
fn sends_every(led_calibration: &LedCalibrationConfig, wire: StripWire) -> Duration {
    let plan = UsbOutputPlan::Serial(PORT.to_string());
    let pace = StripPace::of(&plan, led_calibration.total_leds, wire);
    pace.limits().interval
}

struct ReferenceLoop {
    send_interval: Duration,
    led_sequence: Vec<LedSequenceItem>,
    strip_shape: StripShape,
    scene_enabled: bool,
    scene: SceneAnalyzer,
    strip_topology: LightTopology,
    strip_scene_state: LightSetState,
    room_generation: u64,
    hue_table: HueSampleTable,
    hue_scene_state: LightSetState,
    hue_scene_scratch: Vec<[f32; 3]>,
    border_cache: BlackBorderCache,
    plan: EncoderPlan,
    strip: ReferenceLights,
    hue: ReferenceLights,
    sink: SerialSink,
    sent: Arc<RecordingSender>,
    hue_channels: Vec<HueAreaChannel>,
    room_geometry: Arc<RoomGeometryLive>,
}

impl ReferenceLoop {
    fn new(
        led_calibration: &LedCalibrationConfig,
        hue_channels: Vec<HueAreaChannel>,
        live_settings: &AmbilightLiveSettings,
        room_geometry: Arc<RoomGeometryLive>,
        profile: FirmwareProfile,
        chip_type: LedChipType,
    ) -> Self {
        let color_correction = color_correction();
        let sent = Arc::new(RecordingSender::default());
        let sink = SerialSink::on_wire(
            LedOutputBridge::from_sender(sent.clone()),
            Some(PORT.to_string()),
            live_settings.read_brightness(),
            StripWire::of(profile, chip_type),
            &color_correction,
        );
        let strip_topology = LightTopology::Chain {
            closed: {
                let cal = led_calibration;
                cal.counts.top > 0
                    && cal.counts.right > 0
                    && cal.counts.bottom > 0
                    && cal.counts.left > 0
                    && cal.bottom_missing == 0
            },
        };
        let (room_generation, initial_geometry) = room_geometry.snapshot();
        let hue_table = hue_sample_table(&hue_channels, initial_geometry.as_ref());
        Self {
            send_interval: sends_every(led_calibration, StripWire::of(profile, chip_type)),
            led_sequence: build_led_sequence(led_calibration),
            strip_shape: StripShape::of(led_calibration),
            scene_enabled: true,
            scene: SceneAnalyzer::new(),
            strip_topology,
            strip_scene_state: LightSetState::default(),
            room_generation,
            hue_table,
            hue_scene_state: LightSetState::default(),
            hue_scene_scratch: Vec::new(),
            border_cache: BlackBorderCache::new(live_settings.read_black_border_detection()),
            plan: EncoderPlan::new(&color_correction),
            strip: ReferenceLights::default(),
            hue: ReferenceLights::default(),
            sink,
            sent,
            hue_channels,
            room_geometry,
        }
    }

    fn take_packet(&self) -> Vec<u8> {
        self.sent
            .packets
            .lock()
            .expect("packets lock")
            .pop()
            .expect("reference sink sent a packet")
    }

    /// `start_ambilight_worker` before it spawns: sample, send once, and the
    /// strip smoother starts from it.
    fn warmup(
        &mut self,
        frame: &CapturedFrame,
        live_settings: &AmbilightLiveSettings,
    ) -> ReferenceFrame {
        let whole = BlackBorderInsets::default();
        self.strip.start(&sampled_within(
            frame,
            &self.led_sequence,
            &self.strip_shape,
            &whole,
        ));
        self.send(ReferenceFrame {
            packet: Vec::new(),
            strip: self.strip.state.clone(),
            hue: None,
            brightness: live_settings.read_brightness(),
            color_order: live_settings.read_color_order(),
            saturation: 1.0,
        })
    }

    fn send(&mut self, mut frame: ReferenceFrame) -> ReferenceFrame {
        frame.send(&mut self.sink);
        frame.packet = self.take_packet();
        frame
    }

    /// One frame, `FRAME_GAP` after the previous one.
    fn frame(
        &mut self,
        raw_frame: &CapturedFrame,
        live_settings: &AmbilightLiveSettings,
    ) -> ReferenceFrame {
        self.border_cache.update_if_due(raw_frame);
        let mut sampled = sampled_within(
            raw_frame,
            &self.led_sequence,
            &self.strip_shape,
            self.border_cache.insets(),
        );
        let crop = self.border_cache.insets().clone();
        self.border_cache
            .set_enabled(live_settings.read_black_border_detection());
        let brightness = live_settings.read_brightness();
        let color_order = live_settings.read_color_order();
        let saturation = live_settings.read_saturation();
        let alpha_ceiling = live_settings.read_smoothing_alpha();

        // The gap since the previous frame, under the previous frame's targets.
        self.strip.step();
        self.hue.step();

        let pace = Pace::of_preset(alpha_ceiling);
        let hurry = if self.scene_enabled {
            self.scene
                .observe_frame(raw_frame, self.border_cache.insets(), alpha_ceiling);
            self.scene.process(
                &mut sampled,
                &self.strip_topology,
                &[],
                &mut self.strip_scene_state,
            );
            self.scene.hurry()
        } else {
            0.0
        };
        let strip_pace = pace.for_sends_every(self.send_interval);
        self.strip.aim(&sampled, strip_pace, hurry);

        let hue = if self.hue_channels.is_empty() {
            None
        } else {
            if self.room_geometry.generation() != self.room_generation {
                let (seen, geometry) = self.room_geometry.snapshot();
                self.room_generation = seen;
                self.hue_table = hue_sample_table(&self.hue_channels, geometry.as_ref());
            }
            self.hue_scene_scratch = lamps_within(raw_frame, &self.hue_table, &crop);
            if self.scene_enabled {
                self.scene.process(
                    &mut self.hue_scene_scratch,
                    &LightTopology::Apart,
                    &self.hue_table.affinity,
                    &mut self.hue_scene_state,
                );
            }
            self.hue.aim(&self.hue_scene_scratch, pace, hurry);
            let colors = self
                .hue
                .state
                .iter()
                .map(|&colour| self.plan.light(colour, saturation))
                .collect();
            Some((colors, brightness))
        };

        let strip = self.strip.ahead(self.send_interval);
        self.send(ReferenceFrame {
            packet: Vec::new(),
            strip,
            hue,
            brightness,
            color_order,
            saturation,
        })
    }
}

// ---------------------------------------------------------------------------
// The threaded worker against the reference
// ---------------------------------------------------------------------------

/// Serves `frames` in order, applying the script before each, then reports the
/// display as gone so the worker idles without producing more output. Each
/// frame served moves the worker's smoothing clock on by `FRAME_GAP`, so the
/// threaded run smooths exactly as the lock-step reference does however its
/// output steps fall.
struct ScriptedFrameSource {
    frames: Vec<Arc<CapturedFrame>>,
    next: usize,
    live: Arc<AmbilightLiveSettings>,
    room: Arc<RoomGeometryLive>,
    served: Arc<AtomicU32>,
}

impl AmbilightFrameSource for ScriptedFrameSource {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        let Some(frame) = self.frames.get(self.next) else {
            return Err(AmbilightCaptureError::InvalidFrame(
                "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND",
            ));
        };
        apply_script(self.next, &self.live, &self.room, None);
        self.next += 1;
        self.served.fetch_add(1, Ordering::SeqCst);
        Ok(Arc::clone(frame))
    }
}

/// A smoothing clock that reads one `FRAME_GAP` per frame served. Frames are
/// polled slower than the slowest strip's send gate (SK6812, 164 LEDs: 59 ms),
/// so most of them reach the wire. A wake some milliseconds late passes one over.
fn scripted_clock(served: &Arc<AtomicU32>) -> WorkerPacing {
    let base = Instant::now();
    let served = Arc::clone(served);
    WorkerPacing {
        clock: Arc::new(move || base + FRAME_GAP * served.load(Ordering::SeqCst)),
        ..WorkerPacing::live(Duration::from_millis(70))
    }
}

fn reference_run(
    frames: &[Arc<CapturedFrame>],
    led_calibration: &LedCalibrationConfig,
    profile: FirmwareProfile,
    chip_type: LedChipType,
    border_off_at: Option<usize>,
) -> (ReferenceFrame, Vec<ReferenceFrame>) {
    let live = live_settings();
    let room = RoomGeometryLive::new(None);
    apply_script(0, &live, &room, border_off_at);
    let mut reference = ReferenceLoop::new(
        led_calibration,
        hue_channels(),
        &live,
        Arc::clone(&room),
        profile,
        chip_type,
    );
    let warmup = reference.warmup(&frames[0], &live);
    let outputs = frames[1..]
        .iter()
        .enumerate()
        .map(|(i, frame)| {
            apply_script(i + 1, &live, &room, border_off_at);
            reference.frame(frame, &live)
        })
        .collect();
    (warmup, outputs)
}

/// Frames after the warm-up capture. Enough to cross every scripted event.
const LOOP_FRAMES: u32 = 30;

/// The worker also steps its outputs between frames; with the smoothing
/// clock standing still there, those repeat the last value.
fn without_repeats<T: PartialEq>(mut items: Vec<T>) -> Vec<T> {
    items.dedup();
    items
}

/// How many frames were passed over: a later one reached the strip, and they did not.
fn assert_worker_matches_reference(
    profile: FirmwareProfile,
    chip_type: LedChipType,
    late: Duration,
) -> usize {
    let _watchdog = Watchdog::arm("worker_output_matches_reference", Duration::from_secs(90));
    let _guard = worker_test_guard();
    let calibration = strip_164();
    let frames = scene_frames(FRAME_W, FRAME_H, LOOP_FRAMES + 1);
    let (reference_warmup, reference) =
        reference_run(&frames, &calibration, profile, chip_type, None);

    let live = live_settings();
    let room = RoomGeometryLive::new(None);
    let sent = Arc::new(RecordingSender::default());
    let (color_sender, rx) = HueColorSender::recording(2);
    let hue_output = HueOutputLive::holding(HueActiveOutputContext {
        channels: hue_channels(),
        color_sender,
    });
    let served = Arc::new(AtomicU32::new(0));
    let pacing = WorkerPacing {
        time: SteppedTime::late_by(late),
        ..scripted_clock(&served)
    };
    let runtime = start_ambilight_worker(
        LedOutputBridge::from_sender(sent.clone()),
        vec![StripSpec {
            plan: Some(UsbOutputPlan::Serial(PORT.to_string())),
            layout: Some(calibration),
            wire: StripWire::of(profile, chip_type),
            correction: color_correction(),
            color_order: None,
        }],
        Arc::clone(&live),
        Box::new(ScriptedFrameSource {
            frames: frames.clone(),
            next: 0,
            live: Arc::clone(&live),
            room: Arc::clone(&room),
            served: Arc::clone(&served),
        }),
        SharedRuntimeTelemetry::default(),
        Some(hue_output),
        None,
        None,
        Arc::clone(&room),
        pacing,
    )
    .expect("worker starts");

    let expected_hue: Vec<HueSend> = without_repeats(
        reference
            .iter()
            .map(|frame| frame.hue.clone().expect("hue output every frame"))
            .collect(),
    );
    let mut hue_updates = Vec::new();
    wait_until("Hue is sent every frame", || {
        while let Ok(update) = rx.try_recv() {
            hue_updates.push((update.channel_colors, update.brightness));
        }
        hue_updates.dedup();
        hue_updates.len() >= expected_hue.len()
    });
    runtime.stop();

    assert_eq!(
        without_repeats(hue_updates),
        expected_hue,
        "every Hue update must match the reference frame for frame"
    );

    // Pacing decides which frames reach the wire, never what lights they show: each
    // packet must be, to the byte, that of a later frame than the last one, sent after those
    // that were sent before it.
    let packets = without_repeats(sent.packets.lock().expect("packets lock").clone());
    assert!(packets.len() >= 10, "only {} packets sent", packets.len());
    assert_eq!(packets[0], reference_warmup.packet, "warm-up packet");
    let wire = StripWire::of(profile, chip_type);
    let mut on_the_wire = vec![&reference_warmup];
    let mut later = reference.iter();
    for (n, packet) in packets[1..].iter().enumerate() {
        let frame = later.find(|&frame| {
            let sent = on_the_wire.iter().copied().chain([frame]);
            last_of(wire, sent) == *packet
        });
        on_the_wire.push(frame.unwrap_or_else(|| {
            panic!(
                "packet {} is not that of any later frame than the last one",
                n + 1
            )
        }));
    }
    let come_to = reference.len() - later.len();
    come_to - (on_the_wire.len() - 1)
}

#[test]
fn worker_output_matches_reference_v1_sk6812() {
    let (profile, chip) = (FirmwareProfile::LumaSyncV1, LedChipType::Sk6812Rgbw);
    assert_worker_matches_reference(profile, chip, Duration::ZERO);
}

#[test]
fn worker_output_matches_reference_adalight_ws2812b() {
    let (profile, chip) = (FirmwareProfile::Adalight, LedChipType::Ws2812bGrb);
    assert_worker_matches_reference(profile, chip, Duration::ZERO);
}

/// Frame 1 comes before the strip's turn after the warm-up, and the next wake, 60 ms late, finds frame 2
/// due as well.
#[test]
fn worker_output_matches_reference_where_frames_are_passed_over() {
    for (profile, chip) in [
        (FirmwareProfile::LumaSyncV1, LedChipType::Sk6812Rgbw),
        (FirmwareProfile::Adalight, LedChipType::Ws2812bGrb),
    ] {
        let late = Duration::from_millis(60);
        let passed_over = assert_worker_matches_reference(profile, chip, late);
        assert!(
            passed_over > 0,
            "every frame was sent, so this proves nothing"
        );
    }
}

// ---------------------------------------------------------------------------
// The extracted step, driven the way the worker drives it
// ---------------------------------------------------------------------------

/// `start_ambilight_worker` without the thread, the capture or the telemetry:
/// the same constructors, then per frame `sample` → `analyze` →
/// `advance` → the serial sink, in the worker's order, one `FRAME_GAP` apart.
struct PipelineRun {
    pipeline: AmbilightFramePipeline,
    led_sequence: Vec<LedSequenceItem>,
    strip_shape: StripShape,
    sink: SerialSink,
    now: Instant,
}

impl PipelineRun {
    fn new(
        led_calibration: &LedCalibrationConfig,
        live_settings: &AmbilightLiveSettings,
        room_geometry: Arc<RoomGeometryLive>,
        profile: FirmwareProfile,
        chip_type: LedChipType,
        bridge: LedOutputBridge,
    ) -> Self {
        Self::corrected(
            led_calibration,
            live_settings,
            room_geometry,
            StripWire::of(profile, chip_type),
            bridge,
            &color_correction(),
        )
    }

    fn corrected(
        led_calibration: &LedCalibrationConfig,
        live_settings: &AmbilightLiveSettings,
        room_geometry: Arc<RoomGeometryLive>,
        wire: StripWire,
        bridge: LedOutputBridge,
        correction: &ColorCorrectionConfig,
    ) -> Self {
        let sink = SerialSink::on_wire(
            bridge,
            Some(PORT.to_string()),
            live_settings.read_brightness(),
            wire,
            correction,
        );
        let led_sequence = build_led_sequence(led_calibration);
        let pipeline = AmbilightFramePipeline::new(FramePipelineConfig {
            stages: vec![StageConfig {
                reads: Reads::Strip {
                    sequence: led_sequence.clone(),
                    shape: StripShape::of(led_calibration),
                    window: SampleWindow::Edge,
                },
                topology: strip_topology_for(Some(led_calibration)),
                send_interval: sends_every(led_calibration, wire),
            }],
            scene_enabled: true,
            hue_channels: Some(hue_channels()),
            room_geometry,
            black_border_detection: live_settings.read_black_border_detection(),
            color_correction: correction.clone(),
            painted: false,
            effect: None,
        });
        Self {
            pipeline,
            led_sequence,
            strip_shape: StripShape::of(led_calibration),
            sink,
            now: Instant::now(),
        }
    }

    fn send(&mut self, live_settings: &AmbilightLiveSettings) {
        self.sink.set_brightness(live_settings.read_brightness());
        self.sink.set_color_order(live_settings.read_color_order());
        self.sink
            .send_light(self.pipeline.strip(0), self.pipeline.saturation())
            .expect("send");
    }

    /// The worker samples its warm-up frame before the pipeline exists, so
    /// uncropped and without touching the border cache.
    fn warmup(&mut self, frame: &CapturedFrame, live_settings: &AmbilightLiveSettings) {
        let whole = BlackBorderInsets::default();
        let sampled = sampled_within(frame, &self.led_sequence, &self.strip_shape, &whole);
        self.pipeline
            .seed_strips(std::slice::from_ref(&sampled), self.now);
        self.send(live_settings);
    }

    fn frame(
        &mut self,
        raw_frame: &CapturedFrame,
        live_settings: &AmbilightLiveSettings,
    ) -> Option<&[HueRgb]> {
        self.now += FRAME_GAP;
        self.pipeline.sample(raw_frame);
        let settings = FrameSettings {
            black_border_detection: live_settings.read_black_border_detection(),
            alpha_ceiling: live_settings.read_smoothing_alpha(),
            saturation: live_settings.read_saturation(),
            output_delay: Duration::ZERO,
        };
        self.pipeline.analyze(raw_frame, settings, self.now);
        self.pipeline.advance(self.now);
        self.send(live_settings);
        self.pipeline.hue_colors()
    }

    /// An output step with no new frame, `dt` after the last one.
    fn tick(&mut self, dt: Duration, live_settings: &AmbilightLiveSettings) {
        self.now += dt;
        self.pipeline.advance(self.now);
        self.send(live_settings);
    }
}

fn assert_step_matches_reference(
    led_calibration: &LedCalibrationConfig,
    frames: &[Arc<CapturedFrame>],
    profile: FirmwareProfile,
    chip_type: LedChipType,
) {
    const BORDER_OFF_AT: usize = 28;
    let (reference_warmup, reference) = reference_run(
        frames,
        led_calibration,
        profile,
        chip_type,
        Some(BORDER_OFF_AT),
    );

    let live = live_settings();
    let room = RoomGeometryLive::new(None);
    apply_script(0, &live, &room, Some(BORDER_OFF_AT));
    let sent = Arc::new(RecordingSender::default());
    let mut run = PipelineRun::new(
        led_calibration,
        &live,
        Arc::clone(&room),
        profile,
        chip_type,
        LedOutputBridge::from_sender(sent.clone()),
    );
    let pop = || sent.packets.lock().expect("packets lock").pop();
    run.warmup(&frames[0], &live);
    assert_eq!(pop(), Some(reference_warmup.packet), "warm-up packet");
    for (i, (frame, expected)) in frames[1..].iter().zip(&reference).enumerate() {
        let n = i + 1;
        apply_script(n, &live, &room, Some(BORDER_OFF_AT));
        let hue = run
            .frame(frame, &live)
            .map(|colors| (colors.to_vec(), live.read_brightness()));
        assert_eq!(
            hue, expected.hue,
            "Hue colours, frame {n} ({profile:?}/{chip_type:?})"
        );
        assert_eq!(
            run.pipeline.strip(0),
            expected.strip.as_slice(),
            "smoothed strip, frame {n} ({profile:?}/{chip_type:?})"
        );
        assert_eq!(
            pop().as_ref(),
            Some(&expected.packet),
            "serial packet, frame {n} ({profile:?}/{chip_type:?})"
        );
    }
}

#[test]
fn extracted_step_matches_reference_164_leds_640x360() {
    let frames = scene_frames(FRAME_W, FRAME_H, LOOP_FRAMES + 1);
    for (profile, chip_type) in WIRE_COMBOS {
        assert_step_matches_reference(&strip_164(), &frames, profile, chip_type);
    }
}

#[test]
fn extracted_step_matches_reference_300_leds_640x400() {
    let frames = scene_frames(640, 400, LOOP_FRAMES + 1);
    for (profile, chip_type) in WIRE_COMBOS {
        assert_step_matches_reference(&strip_300(), &frames, profile, chip_type);
    }
}

// ---------------------------------------------------------------------------
// Review item 17: one frame, analysed once; outputs that do not depend on how
// often they are stepped
// ---------------------------------------------------------------------------

/// A strip and Hue fed frames at 20 Hz must show the same colours at the same
/// moments whether the outputs are stepped at 20, 25 or 60 Hz — the strip-on
/// and Hue-only cadences used to give one preset two different speeds.
#[test]
fn outputs_are_the_same_whatever_the_output_rate() {
    let frames = scene_frames(FRAME_W, FRAME_H, 13);
    let calibration = strip_164();
    let frame_gap = Duration::from_millis(50);
    let checkpoint_gap = Duration::from_millis(200);
    let end = Duration::from_millis(600);
    let settings = FrameSettings {
        black_border_detection: true,
        alpha_ceiling: 0.35,
        saturation: 1.0,
        output_delay: Duration::ZERO,
    };
    // Frames, output steps and checkpoints merged in time order, as the
    // worker meets them.
    let run_at = |tick: Duration| -> Vec<(Vec<Oklab>, Vec<HueRgb>)> {
        let live = live_settings();
        let mut run = PipelineRun::new(
            &calibration,
            &live,
            RoomGeometryLive::new(None),
            FirmwareProfile::LumaSyncV1,
            LedChipType::Ws2812bGrb,
            LedOutputBridge::from_sender(Arc::new(NullSender)),
        );
        let start = run.now;
        run.warmup(&frames[0], &live);
        let mut checkpoints = Vec::new();
        let (mut next_frame, mut next_tick, mut next_checkpoint) = (1usize, tick, checkpoint_gap);
        loop {
            let frame_at = (next_frame < frames.len()).then(|| frame_gap * next_frame as u32);
            let at = [frame_at, Some(next_tick), Some(next_checkpoint)]
                .into_iter()
                .flatten()
                .min()
                .expect("an event");
            if at > end {
                break;
            }
            let now = start + at;
            if frame_at == Some(at) {
                let frame = &frames[next_frame];
                run.pipeline.sample(frame);
                run.pipeline.analyze(frame, settings, now);
                next_frame += 1;
            }
            run.pipeline.advance(now);
            if next_tick == at {
                next_tick += tick;
            }
            if next_checkpoint == at {
                checkpoints.push((
                    run.pipeline.strip(0).to_vec(),
                    run.pipeline.hue_colors().expect("hue colours").to_vec(),
                ));
                next_checkpoint += checkpoint_gap;
            }
        }
        checkpoints
    };
    let at_20 = run_at(Duration::from_millis(50));
    assert_eq!(at_20.len(), 3);
    for (label, tick) in [
        ("25 Hz", Duration::from_millis(40)),
        ("60 Hz", Duration::from_nanos(16_666_667)),
    ] {
        let other = run_at(tick);
        assert_eq!(other.len(), at_20.len(), "{label}: checkpoints");
        for ((strip_a, hue_a), (strip_b, hue_b)) in at_20.iter().zip(&other) {
            let axes = |strip: &[Oklab]| strip.iter().flat_map(|c| c.0).collect::<Vec<_>>();
            for (a, b) in axes(strip_a).iter().zip(axes(strip_b)) {
                assert!((a - b).abs() < 0.000_15, "{label}: strip {a} vs {b}");
            }
            for (a, b) in hue_a.iter().flatten().zip(hue_b.iter().flatten()) {
                assert!((a - b).abs() < 1e-4, "{label}: hue {a} vs {b}");
            }
        }
    }
}

/// Serves one and the same frame on every call, and counts the calls.
struct StillScreen {
    frame: Arc<CapturedFrame>,
    calls: Arc<AtomicUsize>,
}

impl AmbilightFrameSource for StillScreen {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        Ok(Arc::clone(&self.frame))
    }
}

/// Review item 17: the worker used to re-run the whole step on whatever frame
/// the source still held, several times per captured frame, and telemetry
/// counted each pass as a captured frame. A frame is analysed once: a still
/// screen polled a hundred times is two captures in the first window — the
/// warm-up and the one analysis — not a hundred.
#[test]
fn a_frame_is_analysed_once_however_often_the_worker_looks() {
    let _watchdog = Watchdog::arm(
        "a_frame_is_analysed_once_however_often_the_worker_looks",
        Duration::from_secs(60),
    );
    let _guard = worker_test_guard();
    let calls = Arc::new(AtomicUsize::new(0));
    let telemetry = SharedRuntimeTelemetry::default();
    let (color_sender, hue_updates) = HueColorSender::recording(2);
    let time = SteppedTime::standing();
    let runtime = start_ambilight_worker(
        LedOutputBridge::from_sender(Arc::new(NullSender)),
        vec![StripSpec {
            plan: Some(UsbOutputPlan::Serial(PORT.to_string())),
            layout: Some(strip_164()),
            wire: StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
            correction: color_correction(),
            color_order: None,
        }],
        live_settings(),
        Box::new(StillScreen {
            frame: Arc::new(scene_frame(FRAME_W, FRAME_H, 0)),
            calls: Arc::clone(&calls),
        }),
        Arc::clone(&telemetry),
        Some(HueOutputLive::holding(HueActiveOutputContext {
            channels: hue_channels(),
            color_sender,
        })),
        None,
        None,
        RoomGeometryLive::new(None),
        time.pacing(Duration::from_millis(2)),
    )
    .expect("worker starts");

    // The first window of the telemetry, and not the second.
    time.run_to(Duration::from_millis(1_100));
    let flushed = read_runtime_telemetry(&telemetry).expect("telemetry");
    runtime.stop();

    let polled = calls.load(Ordering::SeqCst);
    assert!(polled >= 50, "the source was only polled {polled} times");
    assert!(
        flushed.capture_fps <= 2.0,
        "a still screen reported {} captured frames per second over {polled} polls",
        flushed.capture_fps
    );
    // The outputs kept stepping on the one frame: the strip is resent and Hue
    // keeps its newest target on hand.
    assert!(flushed.send_fps >= 10.0, "send fps {}", flushed.send_fps);
    assert!(hue_updates.try_iter().count() >= 10);
}

/// A push source wakes the worker when its callback publishes, instead of the
/// worker sleeping a fixed interval and re-reading the slot.
#[test]
fn a_published_frame_wakes_a_waiting_reader_at_once() {
    let latest = LatestFrame::new();
    latest.publish(CapturedFrame::new(1, 1, vec![[0, 0, 0]]));
    let seen = latest.latest().expect("frame").seq;
    assert!(
        !latest.wait_newer(seen, Duration::from_millis(5)),
        "nothing newer yet"
    );

    let publisher = Arc::clone(&latest);
    let started = Instant::now();
    let handle = thread::spawn(move || {
        thread::sleep(Duration::from_millis(20));
        publisher.publish(CapturedFrame::new(1, 1, vec![[9, 9, 9]]));
    });
    assert!(latest.wait_newer(seen, FAR_OFF));
    assert!(
        started.elapsed() < FAR_OFF,
        "woke on the timeout, not on the publish"
    );
    handle.join().expect("publisher");
    assert_eq!(latest.latest().expect("frame").pixels_rgb, vec![[9, 9, 9]]);
}

#[test]
fn a_failed_slot_stays_failed_and_never_wakes_its_reader() {
    let latest = LatestFrame::new();
    let gone = AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND");
    latest.fail(gone.clone());
    latest.fail(AmbilightCaptureError::FrameUnavailable);
    // A frame that was still in flight when the capture stopped.
    latest.publish(CapturedFrame::new(1, 1, vec![[9, 9, 9]]));

    assert_eq!(latest.latest(), Err(gone), "the first reason holds");
    let started = Instant::now();
    assert!(!latest.wait_newer(0, Duration::from_millis(20)));
    assert!(
        started.elapsed() >= Duration::from_millis(20),
        "a worker waiting on a failed slot would spin"
    );
}

/// A display unplugged under ScreenCaptureKit or WGC: no frame comes any more,
/// so nothing but the slot can tell the worker. The error is recorded again
/// and again, since it counts as ongoing only while it is recent.
#[test]
fn a_push_capture_that_dies_mid_run_keeps_being_reported() {
    let _watchdog = Watchdog::arm(
        "a_push_capture_that_dies_mid_run_keeps_being_reported",
        Duration::from_secs(60),
    );
    let _guard = worker_test_guard();
    let telemetry = SharedRuntimeTelemetry::default();
    let source = PushSource::holding(scene_frame(FRAME_W, FRAME_H, 0));
    let slot = Arc::clone(&source.slot);
    let reads = Arc::clone(&source.reads);
    let time = SteppedTime::standing();
    let runtime = start_ambilight_worker(
        LedOutputBridge::from_sender(Arc::new(NullSender)),
        vec![StripSpec {
            plan: Some(UsbOutputPlan::Serial(PORT.to_string())),
            layout: Some(strip_164()),
            wire: StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
            correction: color_correction(),
            color_order: None,
        }],
        live_settings(),
        Box::new(source),
        Arc::clone(&telemetry),
        None,
        None,
        None,
        RoomGeometryLive::new(None),
        time.pacing(Duration::from_millis(33)),
    )
    .expect("worker starts");

    let reads_before = reads.load(Ordering::SeqCst);
    slot.fail(AmbilightCaptureError::InvalidFrame(
        "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND",
    ));
    // Longer than an error counts as ongoing after it was last recorded.
    let failed_for = Duration::from_millis(4_200);
    time.run_to(failed_for);
    let snapshot = read_runtime_telemetry(&telemetry).expect("telemetry");
    let failed_reads = reads.load(Ordering::SeqCst) - reads_before;
    runtime.stop();

    assert_eq!(
        snapshot.last_capture_error_code.as_deref(),
        Some("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND")
    );
    assert!(
        snapshot.last_capture_error_at_secs <= Some(1),
        "the outage read as over: {:?}",
        snapshot.last_capture_error_at_secs
    );
    let most = failed_for.as_millis() as usize / 400 + 2;
    assert!(
        (3..=most).contains(&failed_reads),
        "{failed_reads} reads of a failed source in {failed_for:?}"
    );
}

// ---------------------------------------------------------------------------
// Black-border crop on the strip
// ---------------------------------------------------------------------------

const PICTURE_TOP: [u8; 3] = [200, 40, 40];
const PICTURE_MIDDLE: [u8; 3] = [60, 160, 60];
const PICTURE_BOTTOM: [u8; 3] = [40, 40, 200];

/// A 2.39:1 picture letterboxed into a 640×360 frame — 46-row bars — whose
/// top third is red and bottom third blue. A top LED that samples the
/// picture reads red; one that samples the bar reads black.
fn letterboxed_frame() -> CapturedFrame {
    let (w, h) = (FRAME_W as usize, FRAME_H as usize);
    let picture_h = (w as f32 / 2.39).round() as usize;
    let bar = (h - picture_h) / 2;
    let band = picture_h / 3;
    let mut pixels_rgb = Vec::with_capacity(w * h);
    for y in 0..h {
        let pixel = if y < bar || y >= h - bar {
            [0, 0, 0]
        } else if y < bar + band {
            PICTURE_TOP
        } else if y >= h - bar - band {
            PICTURE_BOTTOM
        } else {
            PICTURE_MIDDLE
        };
        pixels_rgb.extend(std::iter::repeat_n(pixel, w));
    }
    CapturedFrame::new(FRAME_W, FRAME_H, pixels_rgb)
}

/// The codes a screen would need for this light.
fn codes_of(colours: &[Oklab]) -> Vec<[u8; 3]> {
    let code = |v: f32| (v.powf(1.0 / 2.2) * 255.0).round() as u8;
    colours.iter().map(|c| c.light().map(code)).collect()
}

/// The strip colours the pipeline hands the sink on its first frame. Scene
/// stage off and alpha 1.0, so they are the samples themselves.
fn first_strip_frame(
    led_calibration: &LedCalibrationConfig,
    black_border_detection: bool,
    frame: &CapturedFrame,
) -> Vec<[u8; 3]> {
    first_outputs(
        led_calibration,
        black_border_detection,
        frame,
        SampleWindow::Edge,
        None,
    )
    .0
}

/// `first_strip_frame`, plus the Hue colours when `hue_channels` is given.
fn first_outputs(
    led_calibration: &LedCalibrationConfig,
    black_border_detection: bool,
    frame: &CapturedFrame,
    sample_window: SampleWindow,
    hue_channels: Option<Vec<HueAreaChannel>>,
) -> (Vec<[u8; 3]>, Option<Vec<HueRgb>>) {
    let mut pipeline = AmbilightFramePipeline::new(FramePipelineConfig {
        stages: vec![StageConfig {
            reads: Reads::Strip {
                sequence: build_led_sequence(led_calibration),
                shape: StripShape::of(led_calibration),
                window: sample_window,
            },
            topology: strip_topology_for(Some(led_calibration)),
            send_interval: Duration::ZERO,
        }],
        scene_enabled: false,
        hue_channels,
        room_geometry: RoomGeometryLive::new(None),
        black_border_detection,
        color_correction: ColorCorrectionConfig::default(),
        painted: false,
        effect: None,
    });
    let now = Instant::now();
    pipeline.sample(frame);
    pipeline.analyze(
        frame,
        FrameSettings {
            black_border_detection,
            alpha_ceiling: 1.0,
            saturation: 1.0,
            output_delay: Duration::ZERO,
        },
        now,
    );
    pipeline.advance(now);
    (
        codes_of(pipeline.strip(0)),
        pipeline.hue_colors().map(<[HueRgb]>::to_vec),
    )
}

fn colors_on(
    led_calibration: &LedCalibrationConfig,
    strip: &[[u8; 3]],
    segment: LedSegment,
) -> Vec<[u8; 3]> {
    build_led_sequence(led_calibration)
        .iter()
        .zip(strip)
        .filter(|(item, _)| item.segment == segment)
        .map(|(_, color)| *color)
        .collect()
}

#[test]
fn letterboxed_strip_takes_the_picture_edge_not_the_bars() {
    let frame = letterboxed_frame();
    for led_calibration in [calibration(24, 10, 24, 10), strip_164()] {
        let strip = first_strip_frame(&led_calibration, true, &frame);
        let top = colors_on(&led_calibration, &strip, LedSegment::Top);
        let bottom = colors_on(&led_calibration, &strip, LedSegment::Bottom);
        assert!(
            top.iter().all(|&color| color == PICTURE_TOP),
            "top LEDs must take the picture's top edge: {top:?}"
        );
        assert!(
            bottom.iter().all(|&color| color == PICTURE_BOTTOM),
            "bottom LEDs must take the picture's bottom edge: {bottom:?}"
        );

        // The same frame without detection: the bars are most of what the top and
        // bottom LEDs see, which is what makes the assertion above mean anything.
        let uncropped = first_strip_frame(&led_calibration, false, &frame);
        for segment in [LedSegment::Top, LedSegment::Bottom] {
            assert!(
                colors_on(&led_calibration, &uncropped, segment)
                    .iter()
                    .all(|&color| color != PICTURE_TOP && color != PICTURE_BOTTOM),
                "{segment:?} LEDs sample the bar with detection off"
            );
        }
    }
}

/// The Hue sampler used to derive the content rectangle from the insets
/// itself, per channel. It now takes `content_bounds`, computed once per
/// frame; this is that arithmetic, rounding to the nearest row since a
/// truncated `48 / 360` lost the bar's last row, and the two must agree on
/// every frame size and inset the detector can produce (0 to its 0.40 cap).
#[test]
fn hue_content_rectangle_is_the_one_the_inline_arithmetic_gave() {
    let inline = |w: usize, h: usize, insets: &BlackBorderInsets| {
        let ct = (h as f32 * insets.top).round() as usize;
        let cb = h
            .saturating_sub((h as f32 * insets.bottom).round() as usize)
            .max(ct + 1);
        let cl = (w as f32 * insets.left).round() as usize;
        let cr = w
            .saturating_sub((w as f32 * insets.right).round() as usize)
            .max(cl + 1);
        (ct..cb, cl..cr)
    };
    let fractions = [0.0, 0.0125, 0.1278, 0.25, 0.3333, 0.4];
    for (w, h) in [(640, 360), (640, 400), (1, 1), (7, 3), (3840, 2160)] {
        for &top in &fractions {
            for &bottom in &fractions {
                for &side in &fractions {
                    let insets = BlackBorderInsets {
                        top,
                        bottom,
                        left: side,
                        right: side / 2.0,
                    };
                    assert_eq!(
                        insets.content_bounds(w, h),
                        inline(w, h, &insets),
                        "{w}x{h} {insets:?}"
                    );
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Test patterns are never cropped
// ---------------------------------------------------------------------------

/// A test pattern is painted on black, so the detector reads its unlit part
/// as letterbox bars. Cropped, every LED and every Hue channel would sample a
/// shifted rectangle and the pattern would light the wrong places. The test's
/// own settings keep detection off; this pins that, and shows on a mostly
/// black frame that it matters.
#[test]
fn black_border_detection_never_crops_a_test_pattern() {
    let led_calibration = strip_164();
    // A frame the way a test paints one: black, with light only where a few
    // LEDs are — here mid-way up both sides, so the top and the bottom read
    // as bars.
    let (w, h) = (FRAME_W, FRAME_H);
    let mut pixels = vec![[0u8, 0, 0]; (w * h) as usize];
    for y in h / 3..2 * h / 3 {
        for x in (0..w / 12).chain(w - w / 12..w) {
            pixels[(y * w + x) as usize] = [255, 255, 255];
        }
    }
    let frame = CapturedFrame::new(w, h, pixels);

    let insets = detect_black_borders(&frame, BLACK_BORDER_THRESHOLD).unwrap_or_default();
    assert_ne!(
        insets,
        BlackBorderInsets::default(),
        "the frame must read as bordered, or this test proves nothing"
    );

    let settings = led_test_pattern::test_pattern_ambilight(1.0);
    assert!(
        !settings.black_border_detection,
        "a test pattern must run with black-border detection off"
    );

    let run = |detection: bool| {
        first_outputs(
            &led_calibration,
            detection,
            &frame,
            SampleWindow::Box(SYNTHETIC_SAMPLE_WINDOW),
            Some(hue_channels()),
        )
    };
    let (strip, hue) = run(settings.black_border_detection);
    let painted = sample_frame_for_sequence(
        &frame,
        &build_led_sequence(&led_calibration),
        &StripShape::of(&led_calibration),
        SYNTHETIC_SAMPLE_WINDOW,
    );
    assert_eq!(strip, painted, "the strip shows the pattern as painted");

    let (cropped_strip, cropped_hue) = run(true);
    assert_ne!(cropped_strip, painted, "detection on would move the strip");
    assert_ne!(cropped_hue, hue, "detection on would move Hue");
}

/// Review item 27, the intended change for Hue: the live saturation slider
/// reached the strip only, and Hue was corrected before it was smoothed. Hue
/// now gets the strip's order — sample, live saturation, smoothing, then the
/// colour plan — at the wire's precision.
#[test]
fn live_saturation_reaches_hue() {
    let frame = scene_frame(FRAME_W, FRAME_H, 3);
    let hue_at = |saturation: f32| -> Vec<HueRgb> {
        let calibration = strip_164();
        let mut pipeline = AmbilightFramePipeline::new(FramePipelineConfig {
            stages: vec![StageConfig {
                reads: Reads::Strip {
                    sequence: build_led_sequence(&calibration),
                    shape: StripShape::of(&calibration),
                    window: SampleWindow::Edge,
                },
                topology: strip_topology_for(Some(&calibration)),
                send_interval: Duration::ZERO,
            }],
            scene_enabled: false,
            hue_channels: Some(hue_channels()),
            room_geometry: RoomGeometryLive::new(None),
            black_border_detection: false,
            color_correction: color_correction(),
            painted: false,
            effect: None,
        });
        let now = Instant::now();
        pipeline.sample(&frame);
        let settings = FrameSettings {
            black_border_detection: false,
            alpha_ceiling: 1.0,
            saturation,
            output_delay: Duration::ZERO,
        };
        pipeline.analyze(&frame, settings, now);
        pipeline.advance(now);
        pipeline.hue_colors().expect("hue colours").to_vec()
    };

    let plan = EncoderPlan::new(&color_correction());
    let table = hue_sample_table(&hue_channels(), None);
    let expected = |saturation: f32| -> Vec<HueRgb> {
        lamps_within(&frame, &table, &BlackBorderInsets::default())
            .into_iter()
            .map(|light| plan.light(Oklab::of_light(light), saturation))
            .collect()
    };
    let plain = hue_at(1.0);
    let vivid = hue_at(1.6);
    assert_eq!(plain, expected(1.0));
    assert_eq!(vivid, expected(1.6));
    assert_ne!(plain, vivid, "the slider must change what Hue shows");
}

// ---------------------------------------------------------------------------
// Frame-budget guard. Wall-clock time on a shared CI runner is noise, so this
// counts what a regression adds instead: heap allocations, the bytes they ask
// for, and LUT tabulations. All three are deterministic.
// ---------------------------------------------------------------------------

pub(crate) mod alloc_count {
    use std::alloc::{GlobalAlloc, Layout, System};
    use std::cell::Cell;

    /// Counts only on a thread inside `measure`; every other test in the
    /// binary pays one thread-local read per allocation and nothing else.
    pub struct CountingAllocator;

    thread_local! {
        static ACTIVE: Cell<bool> = const { Cell::new(false) };
        static COUNT: Cell<usize> = const { Cell::new(0) };
        static BYTES: Cell<usize> = const { Cell::new(0) };
    }

    fn record(bytes: usize) {
        let _ = ACTIVE.try_with(|active| {
            if active.get() {
                COUNT.with(|count| count.set(count.get() + 1));
                BYTES.with(|total| total.set(total.get() + bytes));
            }
        });
    }

    unsafe impl GlobalAlloc for CountingAllocator {
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            record(layout.size());
            unsafe { System.alloc(layout) }
        }

        unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
            record(layout.size());
            unsafe { System.alloc_zeroed(layout) }
        }

        unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
            record(new_size);
            unsafe { System.realloc(ptr, layout, new_size) }
        }

        unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
            unsafe { System.dealloc(ptr, layout) }
        }
    }

    /// (allocations, bytes requested) made by `f` on this thread.
    pub fn measure(f: impl FnOnce()) -> (usize, usize) {
        restart();
        f();
        ACTIVE.with(|active| active.set(false));
        (COUNT.with(Cell::get), BYTES.with(Cell::get))
    }

    /// Start counting on this thread from zero, for a thread the test does not
    /// drive directly — the serial writer counts from inside its port.
    pub fn restart() {
        COUNT.with(|count| count.set(0));
        BYTES.with(|total| total.set(0));
        ACTIVE.with(|active| active.set(true));
    }

    /// Allocations on this thread since the last `restart`.
    pub fn count_so_far() -> usize {
        COUNT.with(Cell::get)
    }
}

#[global_allocator]
static COUNTING_ALLOCATOR: alloc_count::CountingAllocator = alloc_count::CountingAllocator;

/// What one steady-state frame may allocate: nothing. The sampled strip, the
/// smoothers, the Hue path, the scene stage, the border cache and the sink, with
/// its bytes and its packet, reuse their buffers.
const ALLOCS_PER_FRAME: usize = 0;

/// The twin's feed runs on the capture thread at up to 60 Hz: a frame that
/// repeats the last one — a still picture — must cost no allocation; a changed
/// one costs the owned body the channel takes.
#[test]
fn an_unchanged_twin_frame_allocates_nothing() {
    use crate::commands::preview::feed::TwinFeed;

    let feed = TwinFeed::default();
    feed.subscribe(
        "led-twin-overlay-1".into(),
        tauri::ipc::Channel::new(|_| Ok(())),
    );
    let leds = vec![[1u8, 2, 3]; 120];
    let lamps = vec![[4u8, 5, 6]; 4];
    feed.send(&leds, &lamps);
    feed.send(&leds, &lamps);

    let (allocs, _) = alloc_count::measure(|| {
        feed.send(&leds, &lamps);
    });
    assert_eq!(allocs, 0, "an unchanged twin frame allocated");
}

/// The same for the 3D room, whose worker compares what the frame is of as well.
#[test]
fn an_unchanged_room_frame_allocates_nothing() {
    use crate::commands::room_feed::{Cut, RoomFeed};

    let cut = Cut {
        strips: vec![(UsbOutputPlan::Serial(PORT.to_string()), 120)],
        hue: Some(1),
    };
    let room = RoomFeed::looked_at(cut.clone(), false, |_| {});
    let leds = vec![[1u8, 2, 3]; 120];
    room.send(&cut, &leds, &[]);
    room.send(&cut, &leds, &[]);

    let (allocs, _) = alloc_count::measure(|| room.send(&cut, &leds, &[]));
    assert_eq!(allocs, 0, "an unchanged room frame allocated");
}

/// An output step with no new frame encodes the strip into the packet it has.
const ALLOCS_PER_TICK: usize = 0;

/// Accepts the packet without keeping it, so the timing report's sink costs
/// only its encode.
/// Takes the first write, then fails every one after it the way a dead port does.
struct FailsAfterFirst(AtomicUsize);

impl LedPacketSender for FailsAfterFirst {
    fn send(&self, _port_name: &str, _packet: &[u8]) -> Result<(), LedOutputError> {
        if self.0.fetch_add(1, Ordering::SeqCst) == 0 {
            return Ok(());
        }
        Err(LedOutputError {
            code: "LED_OUTPUT_WRITE_FAILED",
            details: Some("Broken pipe".to_string()),
        })
    }

    fn disconnect_session(&self, _port_name: &str) {}
}

#[test]
fn a_strip_that_stops_taking_frames_is_reported_by_its_code() {
    let _watchdog = Watchdog::arm(
        "a_strip_that_stops_taking_frames_is_reported_by_its_code",
        Duration::from_secs(60),
    );
    let _guard = worker_test_guard();
    let telemetry = SharedRuntimeTelemetry::default();
    let time = SteppedTime::standing();
    let runtime = start_ambilight_worker(
        LedOutputBridge::from_sender(Arc::new(FailsAfterFirst(Default::default()))),
        vec![StripSpec {
            plan: Some(UsbOutputPlan::Serial(PORT.to_string())),
            layout: Some(strip_164()),
            wire: StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
            correction: color_correction(),
            color_order: None,
        }],
        live_settings(),
        Box::new(StillScreen {
            frame: Arc::new(scene_frame(FRAME_W, FRAME_H, 0)),
            calls: Arc::new(AtomicUsize::new(0)),
        }),
        Arc::clone(&telemetry),
        None,
        None,
        None,
        RoomGeometryLive::new(None),
        time.pacing(Duration::from_millis(2)),
    )
    .expect("worker starts");

    time.run_to(Duration::from_millis(1_100));
    let snapshot = read_runtime_telemetry(&telemetry).expect("telemetry");
    runtime.stop();
    assert_eq!(
        snapshot.last_output_error_code.as_deref(),
        Some("LED_OUTPUT_WRITE_FAILED")
    );
}

struct NullSender;

impl LedPacketSender for NullSender {
    fn send(&self, _port_name: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        std::hint::black_box(packet);
        Ok(())
    }

    fn disconnect_session(&self, _port_name: &str) {}
}

/// The port behind the production serial writer. It runs on the writer
/// thread, so it is where that thread's allocations are counted: each write
/// reads what the writer allocated since the previous one, past warm-up.
struct CountingPort {
    writes: Arc<AtomicUsize>,
    writer_allocs: Arc<AtomicUsize>,
}

/// Writes before the writer's two ping-pong buffers have both grown.
const WRITER_WARM_WRITES: usize = 4;

impl std::io::Write for CountingPort {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if self.writes.fetch_add(1, Ordering::SeqCst) >= WRITER_WARM_WRITES {
            self.writer_allocs
                .fetch_add(alloc_count::count_so_far(), Ordering::SeqCst);
        }
        std::hint::black_box(buf);
        alloc_count::restart();
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn gamma_curve_builds() -> usize {
    crate::commands::led_output::gamma_lut_builds_on_this_thread()
}

fn assert_steady_frames_within_budget(
    led_calibration: &LedCalibrationConfig,
    (width, height): (u32, u32),
    profile: FirmwareProfile,
    chip_type: LedChipType,
    room: RoomSampling,
) {
    const WARM_FRAMES: usize = 8;
    let frames = scene_frames(width, height, 40);
    let live = live_settings();
    let room = RoomGeometryLive::new(Some(room));

    let writes = Arc::new(AtomicUsize::new(0));
    let writer_allocs = Arc::new(AtomicUsize::new(0));
    let (port_writes, port_allocs) = (Arc::clone(&writes), Arc::clone(&writer_allocs));
    let bridge = LedOutputBridge::with_serial_writer_for_tests(move |_| {
        Ok(Box::new(CountingPort {
            writes: Arc::clone(&port_writes),
            writer_allocs: Arc::clone(&port_allocs),
        }))
    });

    let before_construction = gamma_curve_builds();
    let mut run = PipelineRun::new(
        led_calibration,
        &live,
        room,
        profile,
        chip_type,
        bridge.clone(),
    );
    let after_construction = gamma_curve_builds();
    assert!(
        after_construction > before_construction,
        "construction must register its own curves, or the zero below proves nothing"
    );

    // Past the first border detection, the first two (logged) scene frames and
    // the growth of every scratch buffer.
    // The writer is let catch up after every send: a frame that replaces one still waiting
    // leaves the second buffer unused, and its first growth then lands in a measured frame.
    run.warmup(&frames[0], &live);
    bridge.wait_idle_for_tests(PORT);
    for frame in &frames[1..WARM_FRAMES] {
        run.frame(frame, &live);
        bridge.wait_idle_for_tests(PORT);
    }

    let leds = led_calibration.total_leds;
    let before_steady = gamma_curve_builds();
    for (n, frame) in frames[WARM_FRAMES..].iter().enumerate() {
        let (allocs, bytes) = alloc_count::measure(|| {
            std::hint::black_box(run.frame(frame, &live));
        });
        assert_eq!(
            allocs, ALLOCS_PER_FRAME,
            "steady frame {n} ({leds} LEDs, {profile:?}/{chip_type:?}) asked for {bytes} bytes"
        );
        bridge.wait_idle_for_tests(PORT);
        let (allocs, bytes) = alloc_count::measure(|| {
            run.tick(Duration::from_millis(16), &live);
        });
        assert_eq!(
            allocs, ALLOCS_PER_TICK,
            "output step after frame {n} ({leds} LEDs, {profile:?}/{chip_type:?}) asked for {bytes} bytes"
        );
        bridge.wait_idle_for_tests(PORT);
    }
    assert_eq!(
        gamma_curve_builds(),
        before_steady,
        "a steady frame tabulated a gamma curve; build it once per worker"
    );

    bridge.wait_idle_for_tests(PORT);
    assert!(
        writes.load(Ordering::SeqCst) > WRITER_WARM_WRITES,
        "the writer never got past warm-up, so it was never measured"
    );
    assert_eq!(
        writer_allocs.load(Ordering::SeqCst),
        0,
        "the serial writer allocated per frame ({leds} LEDs, {profile:?}/{chip_type:?}); \
         it must reuse its two buffers"
    );
}

/// The worker checks the Hue output slot every frame. Until a Hue start,
/// reconnect, restart or stop moves it, that check must cost no allocation —
/// it is one atomic load, not a lock and a clone of the context.
#[test]
fn an_unchanged_hue_output_slot_costs_a_frame_no_allocation() {
    use super::worker::HueOutputFollower;

    let (color_sender, _frames) = HueColorSender::recording(2);
    let live = HueOutputLive::holding(HueActiveOutputContext {
        channels: hue_channels(),
        color_sender,
    });
    let mut follower = HueOutputFollower::new(Arc::clone(&live));
    let mut swapped = 0;
    let (allocs, _) = alloc_count::measure(|| {
        for _ in 0..100 {
            swapped += usize::from(follower.refresh());
        }
    });
    assert_eq!(swapped, 0);
    assert_eq!(allocs, 0, "the per-frame Hue slot check allocated");

    live.publish(None);
    assert!(
        follower.refresh(),
        "a published change must reach the worker"
    );
    assert!(follower.context.is_none());
}

#[test]
fn steady_frame_allocations_and_lut_builds_stay_within_budget() {
    let placements = vec![placement(0, -0.2, 0.5, Some(0.8))];
    let with_tv = room_geometry(placements.clone());
    assert_steady_frames_within_budget(
        &strip_164(),
        (FRAME_W, FRAME_H),
        FirmwareProfile::LumaSyncV1,
        LedChipType::Ws2812bGrb,
        with_tv.clone(),
    );
    assert_steady_frames_within_budget(
        &strip_300(),
        (640, 400),
        FirmwareProfile::LumaSyncV1,
        LedChipType::Sk6812Rgbw,
        with_tv,
    );
    assert_steady_frames_within_budget(
        &strip_300(),
        (640, 400),
        FirmwareProfile::Adalight,
        LedChipType::Ws2812bGrb,
        RoomSampling::without_tv(None, placements),
    );
}

/// Nor does a frame that goes on in black past the layout, to the end of the strip and then to where an
/// older, longer one may have left light.
#[test]
fn a_frame_to_the_end_of_a_longer_strip_allocates_nothing() {
    use crate::commands::wled_sink::{CorrectedWledSink, WledProtocol, WledUdpSink};
    use crate::models::strip_tape::StripTape;

    let strip = in_oklab(&[[0.2, 0.4, 0.1]; 104]);
    let tape = |leds| StripTape {
        leds: Some(leds),
        ..StripTape::default()
    };
    for (profile, chip) in [
        (FirmwareProfile::LumaSyncV1, LedChipType::Sk6812Rgbw),
        (FirmwareProfile::Adalight, LedChipType::Ws2812bGrb),
    ] {
        let bridge =
            LedOutputBridge::with_serial_writer_for_tests(|_| Ok(Box::new(std::io::sink())));
        let sink = |leds| {
            let wire = StripWire::of(profile, chip).on_tape(tape(leds));
            let port = Some(PORT.to_string());
            SerialSink::on_wire(bridge.clone(), port, 0.8, wire, &color_correction())
        };
        sink(300).send_light(&strip, 1.2).expect("the longer strip");
        let mut sink = sink(180);
        for _ in 0..4 {
            sink.send_light(&strip, 1.2).expect("warm-up send");
            bridge.wait_idle_for_tests(PORT);
        }
        for n in 0..16 {
            let (allocs, _) = alloc_count::measure(|| {
                sink.send_light(&strip, 1.2).expect("send");
            });
            assert_eq!(allocs, 0, "{profile:?}/{chip:?} frame {n}");
            bridge.wait_idle_for_tests(PORT);
        }
    }

    let receiver = std::net::UdpSocket::bind("127.0.0.1:0").expect("bind receiver");
    let port = receiver.local_addr().expect("receiver addr").port();
    let device = WledUdpSink::new(std::net::Ipv4Addr::LOCALHOST, port, 180, WledProtocol::Ddp);
    let mut sink = CorrectedWledSink::new(device, color_correction()).on_tape(tape(200));
    crate::commands::led_sink::LedSink::start(&mut sink).expect("bind");
    for _ in 0..4 {
        sink.send_light(&strip, 1.2).expect("warm-up send");
    }
    let (allocs, _) = alloc_count::measure(|| {
        for _ in 0..16 {
            sink.send_light(&strip, 1.2).expect("send");
        }
    });
    assert_eq!(allocs, 0);
}

/// A WLED frame's allocations: none. The corrected strip and the datagram are
/// buffers the sink keeps, and each datagram is sent as it is written.
const WLED_ALLOCS_PER_FRAME: usize = 0;

#[test]
fn corrected_wled_sink_frame_allocations_stay_within_budget() {
    use crate::commands::led_sink::LedSink;
    use crate::commands::wled_sink::{CorrectedWledSink, WledProtocol, WledUdpSink};

    // Loopback only; nothing reads it, so UDP simply drops what overflows.
    let receiver = std::net::UdpSocket::bind("127.0.0.1:0").expect("bind receiver");
    let port = receiver.local_addr().expect("receiver addr").port();
    let light = |v: u16| f32::from(v % 256) / 255.0;
    let strip: Vec<Oklab> = (0..164)
        .map(|i| Oklab::of_light([light(i), light(i * 3), light(i * 7)]))
        .collect();

    for protocol in [WledProtocol::Ddp, WledProtocol::Drgb] {
        let mut sink = CorrectedWledSink::new(
            WledUdpSink::new(std::net::Ipv4Addr::LOCALHOST, port, 164, protocol),
            color_correction(),
        );
        sink.start().expect("bind");
        sink.set_brightness(0.8);
        for _ in 0..4 {
            sink.send_light(&strip, 1.2).expect("warm-up send");
        }
        for n in 0..16 {
            let (allocs, _) = alloc_count::measure(|| {
                sink.send_light(&strip, 1.2).expect("send");
            });
            assert_eq!(
                allocs, WLED_ALLOCS_PER_FRAME,
                "{protocol:?} frame {n} made {allocs} allocations; the budget is \
                 {WLED_ALLOCS_PER_FRAME}"
            );
        }
    }
}

// ---------------------------------------------------------------------------
// Timing report — local only. Run it in release for numbers worth quoting:
//   cargo test --release --lib frame_budget_report -- --ignored --nocapture
// ---------------------------------------------------------------------------

struct Timing {
    median_us: f64,
    p95_us: f64,
    mean_us: f64,
}

fn time_calls(iterations: usize, mut call: impl FnMut(usize)) -> Timing {
    for i in 0..iterations / 10 {
        call(i);
    }
    let mut samples: Vec<f64> = (0..iterations)
        .map(|i| {
            let started = Instant::now();
            call(i);
            started.elapsed().as_secs_f64() * 1e6
        })
        .collect();
    samples.sort_by(f64::total_cmp);
    Timing {
        median_us: samples[samples.len() / 2],
        p95_us: samples[samples.len() * 95 / 100],
        mean_us: samples.iter().sum::<f64>() / samples.len() as f64,
    }
}

fn print_timing(label: &str, timing: &Timing) {
    println!(
        "  {label:<44} {:>9.1} {:>9.1} {:>9.1}",
        timing.median_us, timing.p95_us, timing.mean_us
    );
}

/// Two lines of white strokes over the lower part of `frame`.
fn with_letters(frame: &CapturedFrame) -> CapturedFrame {
    let (w, h) = (frame.width as usize, frame.height as usize);
    let mut pixels = frame.pixels_rgb.clone();
    for (i, px) in pixels.iter_mut().enumerate() {
        let (x, y) = (i % w, i / w * 360 / h);
        let line = (300..313).contains(&y) || (320..333).contains(&y);
        if line && (w / 4..w * 3 / 4).contains(&x) && x % 6 < 2 {
            *px = [235; 3];
        }
    }
    CapturedFrame::new(frame.width, frame.height, pixels)
}

fn report_scenario(
    led_calibration: &LedCalibrationConfig,
    (width, height): (u32, u32),
    profile: FirmwareProfile,
    chip_type: LedChipType,
    saturation: f32,
) {
    const ITERATIONS: usize = 2000;
    let frames = scene_frames(width, height, 48);
    let frame_at = |i: usize| frames[i % frames.len()].as_ref();
    let live = AmbilightLiveSettings::new(0.9, true, 0.35, saturation);
    let correction = ColorCorrectionConfig {
        saturation,
        ..color_correction()
    };
    let geometry = room_geometry(vec![placement(0, -0.2, 0.5, Some(0.8))]);
    let room = RoomGeometryLive::new(Some(geometry.clone()));
    let leds = led_calibration.total_leds;
    println!(
        "\n{leds} LEDs + 2 Hue channels (room-aware), {width}x{height}, {profile:?}/{chip_type:?}, saturation {saturation} twice [{}]",
        if cfg!(debug_assertions) { "debug" } else { "release" }
    );
    println!(
        "  {:<44} {:>9} {:>9} {:>9}",
        "stage (µs per frame)", "median", "p95", "mean"
    );

    let mut run = PipelineRun::corrected(
        led_calibration,
        &live,
        room,
        StripWire::of(profile, chip_type),
        LedOutputBridge::from_sender(Arc::new(NullSender)),
        &correction,
    );
    run.warmup(frame_at(0), &live);
    let full = time_calls(ITERATIONS, |i| {
        std::hint::black_box(run.frame(frame_at(i + 1), &live));
    });
    print_timing("frame step (sample, analyse, advance, encode)", &full);
    let tick = time_calls(ITERATIONS, |_| {
        run.tick(Duration::from_millis(16), &live);
    });
    print_timing("output step (advance, Hue colour, encode)", &tick);

    let sequence = build_led_sequence(led_calibration);
    let insets = detect_black_borders(frame_at(0), BLACK_BORDER_THRESHOLD).unwrap_or_default();
    let shape = StripShape::of(led_calibration);
    let content = insets.content_bounds(width as usize, height as usize);
    let (mut sampler, mut lights) = (FrameSampler::default(), Vec::new());
    print_timing(
        "  strip sampling (inside the border insets)",
        &time_calls(ITERATIONS, |i| {
            sampler.read(frame_at(i), &content, false, true, |_| true);
            sampler.strip(&sequence, &shape, &mut lights);
            std::hint::black_box(&lights);
        }),
    );
    // Grain is the most there can be: nearly all of it stands out, and little is beside it.
    let grain = (0..width * height).map(|i| [60 + (i.wrapping_mul(2_654_435_761) >> 25) as u8; 3]);
    let grain = CapturedFrame::new(width, height, grain.collect());
    for (what, frame) in [("letters", with_letters(frame_at(0))), ("grain", grain)] {
        print_timing(
            &format!("  strip sampling, {what} in the picture"),
            &time_calls(ITERATIONS, |_| {
                sampler.read(&frame, &content, false, true, |_| true);
                sampler.strip(&sequence, &shape, &mut lights);
                std::hint::black_box(&lights);
            }),
        );
    }
    print_timing(
        "  black-border detection (every 0.5 s)",
        &time_calls(ITERATIONS, |i| {
            std::hint::black_box(detect_black_borders(frame_at(i), BLACK_BORDER_THRESHOLD));
        }),
    );
    let mut scene = SceneAnalyzer::new();
    print_timing(
        "  scene: frame histogram + mean",
        &time_calls(ITERATIONS, |i| {
            scene.observe_frame(frame_at(i), &insets, 0.35);
        }),
    );
    let sampled = sampled_within(frame_at(0), &sequence, &shape, &Default::default());
    let topology = strip_topology_for(Some(led_calibration));
    let mut strip_state = LightSetState::default();
    let mut lights = sampled.clone();
    print_timing(
        "  scene: strip coherence + ambience",
        &time_calls(ITERATIONS, |_| {
            lights.copy_from_slice(&sampled);
            scene.process(&mut lights, &topology, &[], &mut strip_state);
        }),
    );
    let table = hue_sample_table(&hue_channels(), Some(&geometry));
    print_timing(
        "  Hue sampling (room-aware sample points)",
        &time_calls(ITERATIONS, |i| {
            for (&point, &reach) in table.sample_points.iter().zip(&table.reach) {
                std::hint::black_box(sampler.lamp(frame_at(i), point, reach));
            }
        }),
    );
    let mut smoother = TimeSmoother::default();
    smoother.seed(&sampled);
    print_timing(
        "  strip smoothing (target + time step)",
        &time_calls(ITERATIONS, |_| {
            smoother.aim(&sampled, Pace::of_preset(0.35), 0.5, FRAME_GAP);
            smoother.advance(Duration::from_millis(16));
        }),
    );
    let colours = in_oklab(&sampled);
    for (combo_profile, combo_chip) in WIRE_COMBOS {
        let mut sink = SerialSink::on_wire(
            LedOutputBridge::from_sender(Arc::new(NullSender)),
            Some(PORT.to_string()),
            0.8,
            StripWire::of(combo_profile, combo_chip),
            &correction,
        );
        print_timing(
            &format!("  output stage and packet {combo_profile:?}/{combo_chip:?}"),
            &time_calls(ITERATIONS, |_| {
                sink.send_light(&colours, saturation).expect("send");
            }),
        );
    }
    println!(
        "  frame step, median: {:.3}% of a 16.7 ms (60 Hz) frame, {:.3}% of 50 ms (20 Hz capture)",
        full.median_us / 16_667.0 * 100.0,
        full.median_us / 50_000.0 * 100.0
    );
    println!(
        "  per second at 30 Hz capture + 60 Hz output: {:.0} µs (frame steps) + {:.0} µs (output steps)",
        full.median_us * 30.0,
        tick.median_us * 30.0
    );
}

#[test]
#[ignore = "timing report, not a check; see docs/architecture/capture-and-pipeline.md"]
fn frame_budget_report() {
    for (strip, size, chip_type) in [
        (strip_164(), (FRAME_W, FRAME_H), LedChipType::Ws2812bGrb),
        (strip_300(), (640, 400), LedChipType::Sk6812Rgbw),
    ] {
        // Off 1.0 the saturation stage runs, once for the mode and once for the strip.
        for saturation in [1.0, 1.5] {
            report_scenario(
                &strip,
                size,
                FirmwareProfile::LumaSyncV1,
                chip_type,
                saturation,
            );
        }
    }
    stages::report_ten_lights();
}

/// What reaches the Hue wire on a two-bulb area, after the engine, the smoother and the correction:
/// never all below 2 % for any effect at a middling brightness. The engine's floor alone passed
/// its own test while the wire sat about a fifth short (sRGB out, gamma 2.2 back in), and a floor
/// that jumped between lamps dipped while the smoother handed over.
#[test]
fn a_few_bulbs_never_go_dark_on_the_wire() {
    use super::effects::{EffectClockSlot, EffectDraw};

    let led_calibration = strip_164();
    let channels: Vec<HueAreaChannel> = [(0u8, 0.168f32), (1, -0.558)]
        .into_iter()
        .map(|(i, x)| HueAreaChannel {
            channel_id: i,
            light_key: None,
            bridge_position: None,
            light_ids: vec![format!("light-{i}")],
            screen_region: HueScreenRegion::Center,
            position_x: x,
            position_y: 1.0,
            position_z: Some(-0.5),
            fixture: None,
        })
        .collect();
    let brightness = 0.61f32;
    for &(tag, id) in super::config::EffectId::TAGS {
        let mut pipeline = AmbilightFramePipeline::new(FramePipelineConfig {
            stages: vec![StageConfig {
                reads: Reads::Strip {
                    sequence: build_led_sequence(&led_calibration),
                    shape: StripShape::of(&led_calibration),
                    window: SampleWindow::Box(SYNTHETIC_SAMPLE_WINDOW),
                },
                topology: strip_topology_for(Some(&led_calibration)),
                send_interval: Duration::ZERO,
            }],
            scene_enabled: false,
            hue_channels: Some(channels.clone()),
            room_geometry: RoomGeometryLive::new(None),
            black_border_detection: false,
            color_correction: ColorCorrectionConfig::default(),
            painted: false,
            effect: Some(EffectDraw {
                live: Arc::new(Mutex::new(super::config::normalize_effect(
                    super::EffectPayload {
                        id,
                        brightness,
                        ..super::config::DEFAULT_EFFECT
                    },
                ))),
                clock: EffectClockSlot::default(),
            }),
        });
        let tick = CapturedFrame::new(1, 1, vec![[0, 0, 0]]);
        let settings = FrameSettings {
            black_border_detection: false,
            alpha_ceiling: 1.0,
            saturation: 1.0,
            output_delay: Duration::ZERO,
        };
        let start = Instant::now();
        for n in 0..400u64 {
            let now = start + Duration::from_millis(n * 40);
            pipeline.sample(&tick);
            pipeline.analyze(&tick, settings, now);
            pipeline.advance(now);
            // The smoother starts from black: give it two seconds to arrive.
            if n < 50 {
                continue;
            }
            let colours = pipeline.hue_colors().expect("hue colours");
            let wire = colours.iter().flatten().fold(0.0f32, |a, &c| a.max(c)) * brightness;
            assert!(
                wire >= 0.019,
                "{tag}: {wire:.4} on the wire at step {n}: {colours:?}"
            );
        }
    }
}

/// An effect step next to the strip and six Hue channels allocates nothing once
/// warm: the payload is copied and the palette rebuilt only on a retune, and
/// every output buffer keeps its capacity.
#[test]
fn a_steady_effect_step_allocates_nothing() {
    use super::effects::{EffectClockSlot, EffectDraw};

    let led_calibration = strip_164();
    let channels: Vec<HueAreaChannel> = (0..6)
        .map(|i| HueAreaChannel {
            channel_id: i,
            light_key: None,
            bridge_position: None,
            light_ids: vec![format!("light-{i}")],
            screen_region: HueScreenRegion::Center,
            position_x: -0.9 + 0.36 * f32::from(i),
            position_y: 0.6,
            position_z: Some(0.2),
            fixture: None,
        })
        .collect();
    for &(_, id) in super::config::EffectId::TAGS {
        let mut pipeline = AmbilightFramePipeline::new(FramePipelineConfig {
            stages: vec![StageConfig {
                reads: Reads::Strip {
                    sequence: build_led_sequence(&led_calibration),
                    shape: StripShape::of(&led_calibration),
                    window: SampleWindow::Box(SYNTHETIC_SAMPLE_WINDOW),
                },
                topology: strip_topology_for(Some(&led_calibration)),
                send_interval: Duration::ZERO,
            }],
            scene_enabled: false,
            hue_channels: Some(channels.clone()),
            room_geometry: RoomGeometryLive::new(None),
            black_border_detection: false,
            color_correction: ColorCorrectionConfig::default(),
            painted: false,
            effect: Some(EffectDraw {
                live: Arc::new(Mutex::new(super::EffectPayload {
                    id,
                    colors: Some(vec![super::config::EffectColor {
                        r: 255,
                        g: 120,
                        b: 10,
                    }]),
                    ..super::config::DEFAULT_EFFECT
                })),
                clock: EffectClockSlot::default(),
            }),
        });
        let tick = CapturedFrame::new(1, 1, vec![[0, 0, 0]]);
        let settings = FrameSettings {
            black_border_detection: false,
            alpha_ceiling: 1.0,
            saturation: 1.0,
            output_delay: Duration::ZERO,
        };
        let start = Instant::now();
        let mut step = |n: u64| {
            let now = start + Duration::from_millis(n * 16);
            pipeline.sample(&tick);
            pipeline.analyze(&tick, settings, now);
            pipeline.advance(now);
        };
        for n in 0..8 {
            step(n);
        }
        for n in 8..24 {
            let (allocs, _) = alloc_count::measure(|| step(n));
            assert_eq!(allocs, 0, "{id:?} step {n} made {allocs} allocations");
        }
    }
}

#[test]
fn a_worker_that_panics_is_counted_out_and_its_stop_returns() {
    let _guard = worker_test_guard();
    let before = ACTIVE_AMBILIGHT_WORKERS.load(Ordering::SeqCst);
    let live = live_settings();
    let room = RoomGeometryLive::new(None);
    let served = Arc::new(AtomicU32::new(0));
    let runtime = start_ambilight_worker(
        LedOutputBridge::from_sender(Arc::new(RecordingSender::default())),
        vec![StripSpec {
            plan: Some(UsbOutputPlan::Serial(PORT.to_string())),
            layout: Some(strip_164()),
            wire: StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
            correction: color_correction(),
            color_order: None,
        }],
        Arc::clone(&live),
        Box::new(ServesOnce::new(scene_frame(FRAME_W, FRAME_H, 0), || {
            panic!("frame source broke mid-run")
        })),
        SharedRuntimeTelemetry::default(),
        None,
        None,
        None,
        Arc::clone(&room),
        scripted_clock(&served),
    )
    .expect("worker starts");

    wait_until("the worker has panicked", || runtime.handle.is_finished());
    assert_eq!(ACTIVE_AMBILIGHT_WORKERS.load(Ordering::SeqCst), before);
    runtime.stop();
}

// ---------------------------------------------------------------------------
// A strip with no layout on record (sweep B8)
// ---------------------------------------------------------------------------

/// The worker's fallback: one LED on the top edge, which samples the edge's middle.
fn layoutless_strip() -> (Vec<LedSequenceItem>, StripShape) {
    let calibration = LedCalibrationConfig {
        template_id: None,
        counts: LedSegmentCounts {
            top: 1,
            right: 0,
            bottom: 0,
            left: 0,
        },
        bottom_missing: 0,
        corner_ownership: "horizontal".to_string(),
        visual_preset: "subtle".to_string(),
        start_anchor: "top-start".to_string(),
        start_local_index: None,
        direction: "cw".to_string(),
        total_leds: 1,
    };
    (
        build_led_sequence(&calibration),
        StripShape::of(&calibration),
    )
}

/// Left half red, right half blue, six black rows top and bottom.
fn halves_between_bars() -> CapturedFrame {
    let (w, h) = (64u32, 36u32);
    let mut pixels = Vec::with_capacity((w * h) as usize);
    for y in 0..h {
        for x in 0..w {
            pixels.push(if !(6..30).contains(&y) {
                [0, 0, 0]
            } else if x < w / 2 {
                [200, 0, 0]
            } else {
                [0, 0, 200]
            });
        }
    }
    CapturedFrame::new(w, h, pixels)
}

#[test]
fn a_whole_frame_window_from_the_lone_led_takes_the_picture_mean() {
    let (sequence, shape) = layoutless_strip();
    let frame = halves_between_bars();

    let full = boxed(
        &frame,
        &sequence,
        &shape,
        WHOLE_FRAME_SAMPLE_WINDOW,
        &BlackBorderInsets::default(),
    );
    // A third of the sampled rows are bars; the rest split evenly between red and blue. It is their
    // light that is shared out, not their codes.
    let share = |part: f32| [200.0, 0.0, 200.0].map(|code| light_of_code(code) * part);
    let close = |is: &[[f32; 3]], should: [f32; 3]| {
        assert_eq!(is.len(), 1);
        for (is, should) in is[0].iter().zip(should) {
            assert!((is - should).abs() < 1e-5, "{is} for {should}");
        }
    };
    close(&full, share(1.0 / 3.0));

    let inside = boxed(
        &frame,
        &sequence,
        &shape,
        WHOLE_FRAME_SAMPLE_WINDOW,
        &BlackBorderInsets {
            top: 6.0 / 36.0,
            bottom: 6.0 / 36.0,
            left: 0.0,
            right: 0.0,
        },
    );
    close(&inside, share(0.5)); // The bars stay out of the mean.

    let edge = sampled_within(&frame, &sequence, &shape, &BlackBorderInsets::default());
    let most = edge[0].iter().fold(0.0, |most: f32, &v| most.max(v));
    assert!(
        most < 0.01,
        "the top edge is hardly more than the bar: {most}"
    );
}

#[test]
fn the_sample_window_follows_the_frame_kind_and_the_strip() {
    for (synthetic, has_layout, has_strip, expected) in [
        (true, true, true, SampleWindow::Box(SYNTHETIC_SAMPLE_WINDOW)),
        (
            true,
            false,
            true,
            SampleWindow::Box(SYNTHETIC_SAMPLE_WINDOW),
        ),
        (false, true, true, SampleWindow::Edge),
        (
            false,
            false,
            true,
            SampleWindow::Box(WHOLE_FRAME_SAMPLE_WINDOW),
        ),
        // Hue only: the strip sample is discarded, so it is not worth a whole-frame mean.
        (false, false, false, SampleWindow::Edge),
        (false, true, false, SampleWindow::Edge),
    ] {
        assert_eq!(
            sample_window_for(synthetic, has_layout, has_strip),
            expected,
            "synthetic={synthetic} layout={has_layout} strip={has_strip}"
        );
    }
}

#[test]
fn a_strip_with_no_layout_shows_the_picture_not_its_own_spot() {
    let _watchdog = Watchdog::arm(
        "a_strip_with_no_layout_shows_the_picture_not_its_own_spot",
        Duration::from_secs(60),
    );
    let _guard = worker_test_guard();
    // A red patch where the lone LED sits — the top edge's middle — on a blue screen.
    let mut pixels = Vec::with_capacity((FRAME_W * FRAME_H) as usize);
    for y in 0..FRAME_H {
        for x in 0..FRAME_W {
            pixels.push(
                if (FRAME_W * 3 / 8..FRAME_W * 5 / 8).contains(&x) && y < FRAME_H / 4 {
                    [220, 30, 30]
                } else {
                    [20, 40, 200]
                },
            );
        }
    }
    let sent = Arc::new(RecordingSender::default());
    let runtime = start_ambilight_worker(
        LedOutputBridge::from_sender(sent.clone()),
        vec![StripSpec {
            plan: Some(UsbOutputPlan::Serial(PORT.to_string())),
            layout: None,
            wire: StripWire::of(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
            correction: color_correction(),
            color_order: None,
        }],
        live_settings(),
        Box::new(StillScreen {
            frame: Arc::new(CapturedFrame::new(FRAME_W, FRAME_H, pixels)),
            calls: Arc::new(AtomicUsize::new(0)),
        }),
        SharedRuntimeTelemetry::default(),
        None,
        None,
        None,
        RoomGeometryLive::new(None),
        WorkerPacing::live(Duration::from_millis(2)),
    )
    .expect("worker starts");

    let first = || sent.packets.lock().expect("packets lock").first().cloned();
    wait_until("a packet reaches the wire", || first().is_some());
    runtime.stop();
    let packet = first().expect("waited for");

    // A 5-byte header, the pixels, a checksum. Blue is the last byte in RGB and GRB alike.
    let (pixels, rest) = packet[5..packet.len() - 1].as_chunks::<3>();
    assert_eq!((pixels.len(), rest.len()), (300, 0), "{packet:?}");
    for pixel in pixels {
        assert!(
            pixel[2] > pixel[0] && pixel[2] > pixel[1],
            "the strip took {pixel:?} instead of the picture's blue"
        );
    }
}

#[test]
fn a_session_with_no_strip_output_and_no_layout_has_no_strip() {
    let (sequence, _, leds) = strip_for_worker(None, false);
    assert!(sequence.is_empty(), "Hue alone samples no phantom LED");
    assert_eq!(leds, 0);

    let (sequence, _, leds) = strip_for_worker(None, true);
    assert_eq!(
        (sequence.len(), leds),
        (1, 1),
        "a strip with no layout still lights as one"
    );

    let calibration = strip_164();
    let (sequence, _, leds) = strip_for_worker(Some(&calibration), false);
    assert_eq!(
        (sequence.len(), leds),
        (164, 164),
        "a layout is kept whatever drives it"
    );
}

// ---------------------------------------------------------------------------
// Strip stages: one frame, several strips
// ---------------------------------------------------------------------------

fn stage(led_calibration: &LedCalibrationConfig) -> StageConfig {
    StageConfig {
        reads: Reads::Strip {
            sequence: build_led_sequence(led_calibration),
            shape: StripShape::of(led_calibration),
            window: SampleWindow::Edge,
        },
        topology: strip_topology_for(Some(led_calibration)),
        send_interval: Duration::ZERO,
    }
}

fn staged_pipeline(
    strips: &[&LedCalibrationConfig],
    hue_channels: Option<Vec<HueAreaChannel>>,
) -> AmbilightFramePipeline {
    AmbilightFramePipeline::new(FramePipelineConfig {
        stages: strips.iter().map(|cal| stage(cal)).collect(),
        scene_enabled: true,
        hue_channels,
        room_geometry: RoomGeometryLive::new(None),
        black_border_detection: true,
        color_correction: color_correction(),
        painted: false,
        effect: None,
    })
}

type StripFrame = Vec<Oklab>;

/// Every stage's smoothed strip and Hue's colours after each of `frames`, `FRAME_GAP` apart.
fn staged_run(
    strips: &[&LedCalibrationConfig],
    hue_channels: Option<Vec<HueAreaChannel>>,
    frames: &[Arc<CapturedFrame>],
) -> (Vec<Vec<StripFrame>>, Vec<Option<Vec<HueRgb>>>) {
    let mut pipeline = staged_pipeline(strips, hue_channels);
    let settings = FrameSettings {
        black_border_detection: true,
        alpha_ceiling: 0.35,
        saturation: 1.1,
        output_delay: Duration::ZERO,
    };
    let mut now = Instant::now();
    let mut strip_frames = vec![Vec::new(); strips.len()];
    let mut hue = Vec::new();
    for frame in frames {
        now += FRAME_GAP;
        pipeline.sample(frame);
        pipeline.analyze(frame, settings, now);
        pipeline.advance(now);
        for (i, out) in strip_frames.iter_mut().enumerate() {
            out.push(pipeline.strip(i).to_vec());
        }
        hue.push(pipeline.hue_colors().map(<[HueRgb]>::to_vec));
    }
    (strip_frames, hue)
}

/// A still screen comes to rest within a few seconds, on every strip and on Hue, and from there the
/// outputs are given the same light at every step; the next change wakes it.
#[test]
fn a_still_picture_comes_to_rest_and_a_new_one_ends_it() {
    let second = calibration(20, 10, 20, 10);
    let mut pipeline = staged_pipeline(&[&strip_164(), &second], Some(hue_channels()));
    let settings = FrameSettings {
        black_border_detection: true,
        alpha_ceiling: 0.35,
        saturation: 1.0,
        output_delay: Duration::ZERO,
    };
    let show = |pipeline: &mut AmbilightFramePipeline, n: u32, now: Instant| {
        let frame = scene_frame(FRAME_W, FRAME_H, n);
        pipeline.sample(&frame);
        pipeline.analyze(&frame, settings, now);
    };
    let mut shown_at = Instant::now();
    show(&mut pipeline, 0, shown_at);
    pipeline.advance(shown_at);
    for n in [12, 24] {
        shown_at += Duration::from_secs(60);
        show(&mut pipeline, n, shown_at);
        assert!(!pipeline.at_rest(), "a new picture is on its way");
        let mut steps = 0u32;
        while !pipeline.at_rest() {
            steps += 1;
            pipeline.advance(shown_at + Duration::from_millis(16) * steps);
        }
        // Moderate on a still screen settles with a time constant of 341 ms: some ten of them.
        assert!(
            (30..320).contains(&steps),
            "at rest after {steps} steps of 16 ms"
        );
        let given = |pipeline: &AmbilightFramePipeline| {
            (
                pipeline.strip(0).to_vec(),
                pipeline.strip(1).to_vec(),
                pipeline.hue_colors().expect("hue colours").to_vec(),
            )
        };
        let last = given(&pipeline);
        pipeline.advance(shown_at + Duration::from_secs(30));
        assert_eq!(given(&pipeline), last);
        assert!(pipeline.at_rest());
    }
}

#[test]
fn two_strips_share_one_border_detection_per_frame() {
    let first = strip_164();
    let second = calibration(20, 10, 20, 10);
    let mut pipeline = staged_pipeline(&[&first, &second], None);
    let frame = scene_frame(FRAME_W, FRAME_H, 0);
    let before = border_detections_on_this_thread();
    pipeline.sample(&frame);
    // A cache per stage would scan the frame once for each strip.
    assert_eq!(border_detections_on_this_thread() - before, 1);
}

#[test]
fn each_strip_runs_as_it_would_alone() {
    let first = strip_164();
    let second = calibration(20, 10, 20, 10);
    let frames = scene_frames(FRAME_W, FRAME_H, 40);
    let (together, _) = staged_run(&[&first, &second], None, &frames);
    let (first_alone, _) = staged_run(&[&first], None, &frames);
    let (second_alone, _) = staged_run(&[&second], None, &frames);
    // A scene state shared between the stages would let one strip's spread steer the other's.
    assert_eq!(together[0], first_alone[0], "the 164-LED strip");
    assert_eq!(together[1], second_alone[0], "the 60-LED strip");
}

#[test]
fn hue_is_the_same_with_no_strip_one_or_two() {
    let first = strip_164();
    let second = calibration(20, 10, 20, 10);
    let frames = scene_frames(FRAME_W, FRAME_H, 30);
    let (_, none) = staged_run(&[], Some(hue_channels()), &frames);
    let (_, one) = staged_run(&[&first], Some(hue_channels()), &frames);
    let (_, two) = staged_run(&[&first, &second], Some(hue_channels()), &frames);
    assert!(none.iter().all(Option::is_some), "hue colours every frame");
    assert_eq!(one, none);
    assert_eq!(two, none);
}

// ---------------------------------------------------------------------------
// The output delay
// ---------------------------------------------------------------------------

/// A pipeline on a clock of its own, given frames that say when they were captured.
struct Delayed {
    pipeline: AmbilightFramePipeline,
    settings: FrameSettings,
    start: Instant,
}

type Showing = (Vec<Oklab>, Option<Vec<HueRgb>>);

impl Delayed {
    fn by(delay_ms: u64) -> Self {
        Self {
            pipeline: staged_pipeline(&[&strip_164()], Some(hue_channels())),
            settings: FrameSettings {
                black_border_detection: false,
                alpha_ceiling: 0.35,
                saturation: 1.0,
                output_delay: Duration::from_millis(delay_ms),
            },
            start: Instant::now(),
        }
    }

    fn at(&self, ms: u64) -> Instant {
        self.start + Duration::from_millis(ms)
    }

    /// Frame `n`, captured at `ms` and seen at once.
    fn sees(&mut self, n: u64, code: u8, ms: u64) {
        self.sees_at(n, code, ms, ms);
    }

    fn sees_at(&mut self, n: u64, code: u8, captured: u64, ms: u64) {
        let mut frame = CapturedFrame::new(64, 36, vec![[code, code / 2, 40]; 64 * 36]);
        (frame.seq, frame.captured_at) = (n, self.at(captured));
        let now = self.at(ms);
        self.pipeline.sample(&frame);
        self.pipeline.analyze(&frame, self.settings, now);
    }

    fn shows(&mut self, ms: u64) -> Showing {
        self.pipeline.advance(self.at(ms));
        (
            self.pipeline.strip(0).to_vec(),
            self.pipeline.hue_colors().map(<[HueRgb]>::to_vec),
        )
    }
}

fn apart(a: &Showing, b: &Showing) -> f32 {
    let strips = a.0.iter().zip(&b.0).flat_map(|(a, b)| {
        let axes = a.0.into_iter().zip(b.0);
        axes.map(|(a, b)| (a - b).abs())
    });
    let lamps = a.1.iter().flatten().zip(b.1.iter().flatten());
    let lamps = lamps.flat_map(|(a, b)| a.iter().zip(b).map(|(a, b)| (a - b).abs()));
    strips.chain(lamps).fold(0.0, f32::max)
}

/// Two dark scenes and a cut to a bright one, a frame every 33 ms.
fn scene_code(n: u64) -> u8 {
    match n {
        0..=9 => 30 + (n % 3) as u8,
        10..=19 => 60,
        _ => 200,
    }
}

/// What the lights show is what they show without a delay, that much later — a cut included, which
/// speeds nothing up before it is there — however often the outputs are stepped.
#[test]
fn a_delay_shows_the_same_picture_later() {
    let run = |delay: u64, every: u64| {
        let mut run = Delayed::by(delay);
        let mut shown = Vec::new();
        for ms in 0..1400 {
            if ms % 33 == 0 {
                run.sees(ms / 33, scene_code(ms / 33), ms);
            }
            if ms % every == 0 {
                shown.push((ms, run.shows(ms)));
            }
        }
        shown
    };
    let prompt = run(0, 5);
    for (delay, every) in [(200, 5), (300, 5), (200, 40)] {
        let mut compared = 0;
        for (ms, late) in run(delay, every) {
            let Some(before) = ms.checked_sub(delay) else {
                continue;
            };
            // The warm-up seeds the strip in the app; here both start from their first frame, the
            // delayed one with nothing to show before it.
            let (_, prompt) = prompt.iter().find(|(at, _)| *at == before).expect("a step");
            assert!(
                apart(&late, prompt) < 2e-4,
                "{delay} ms, at {ms}: {}",
                apart(&late, prompt)
            );
            compared += 1;
        }
        assert!(compared > 20);
    }
}

/// The last frame of a fade, and then a screen that stands still: the room's colour goes on to that
/// frame's, at the same moments however the outputs are stepped, and that much later with a delay.
#[test]
fn a_still_screen_settles_the_same_at_any_output_rate_and_delay() {
    let run = |delay: u64, every: u64| {
        let mut run = Delayed::by(delay);
        let mut shown = Vec::new();
        for ms in 0..4000 {
            if ms % 33 == 0 && ms < 990 {
                run.sees(ms / 33, 200 - 6 * (ms / 33) as u8, ms);
            }
            if ms % every == 0 {
                shown.push((ms, run.shows(ms)));
            }
        }
        (shown, run)
    };
    let (prompt, settled) = run(0, 5);
    assert!(settled.pipeline.at_rest());
    let at = |ms: u64| &prompt[(ms / 5) as usize].1;
    assert!(
        apart(at(1050), at(3995)) > 0.05,
        "the scene before is still in the lights"
    );
    for (delay, every) in [(0, 50), (0, 145), (200, 5), (300, 40)] {
        for (ms, shown) in run(delay, every).0 {
            if let Some(before) = ms.checked_sub(delay) {
                let gap = apart(&shown, at(before));
                assert!(gap < 2e-4, "{delay} ms, every {every}, at {ms}: {gap}");
            }
        }
    }
}

/// A slider moved twenty times a second analyses the frame on hand again and again. Each takes the
/// place of what waits of the same frame, so every frame is still shown, at its time.
#[test]
fn a_setting_moved_during_a_delay_loses_no_frame() {
    let run = |drag: bool| {
        let mut run = Delayed::by(300);
        let mut shown = Vec::new();
        for ms in 0..1400 {
            if ms % 33 == 0 {
                run.sees(ms / 33, scene_code(ms / 33), ms);
            }
            if drag && ms % 50 == 21 {
                run.settings.saturation = 1.0 + (ms % 7) as f32 / 10.0;
                let n = ms / 33;
                run.sees_at(n, scene_code(n), n * 33, ms);
            }
            if ms % 16 == 0 {
                shown.push(run.shows(ms).0);
            }
        }
        shown
    };
    let (still, dragged) = (run(false), run(true));
    for (step, (a, b)) in still.iter().zip(&dragged).enumerate() {
        for (a, b) in a.iter().zip(b) {
            // The scene stage relates a frame seen twice a little differently.
            assert!(
                (a.0[0] - b.0[0]).abs() < 0.01,
                "step {step}: {a:?} and {b:?}"
            );
        }
    }
}

#[test]
fn the_delay_asked_for_is_a_setting_of_the_analysis() {
    let live = live_settings();
    assert_eq!(FrameSettings::read(&live).output_delay, Duration::ZERO);
    let payload: AmbilightPayload =
        serde_json::from_str(r#"{"brightness": 1.0, "outputDelayMs": 120}"#).expect("a payload");
    super::live::retune_ambilight_live(&live, &payload);
    let delay = FrameSettings::read(&live).output_delay;
    assert_eq!(delay, Duration::from_millis(120));
}

#[test]
fn a_frame_held_back_is_due_at_its_time_and_keeps_the_loop_awake() {
    let mut run = Delayed::by(100);
    run.sees(1, 60, 0);
    assert_eq!(run.pipeline.next_due(), Some(run.at(100)));
    assert!(!run.pipeline.at_rest());
    run.shows(99);
    assert!(run.pipeline.next_due().is_some());
    let shown = run.shows(100);
    assert_eq!(run.pipeline.next_due(), None);
    assert!(run.pipeline.at_rest(), "the first frame is started from");
    assert!(shown.1.is_some());

    // The same frame again, for a setting: it is late already, and shown at once.
    run.sees_at(1, 60, 0, 120);
    assert_eq!(run.pipeline.next_due(), None);

    // A shorter delay counts for what waits.
    run.sees(2, 200, 200);
    run.settings.output_delay = Duration::ZERO;
    run.sees(3, 60, 233);
    assert_eq!(run.pipeline.next_due(), None);
    let mut plain = Delayed::by(0);
    plain.sees(3, 60, 233);
    let gap = apart(&run.shows(5000), &plain.shows(5000));
    assert!(gap < 1e-4, "the newest frame is where they end up: {gap}");
}

/// Hue comes back with other channels while frames wait: none of what was meant for the old ones
/// reaches the new.
#[test]
fn channels_that_change_during_a_delay_get_their_own_light() {
    let mut run = Delayed::by(100);
    run.sees(1, 60, 0);
    run.shows(120);
    run.sees(2, 200, 130);
    run.pipeline
        .set_hue_channels(Some(vec![hue_channel(7, 0.0, 0.0, None)]));
    run.shows(235);
    run.sees(3, 200, 240);
    let (_, hue) = run.shows(345);
    assert_eq!(hue.expect("the new channel").len(), 1);
}

#[test]
fn a_painted_picture_is_never_held_back() {
    let mut pipeline = AmbilightFramePipeline::new(FramePipelineConfig {
        stages: vec![stage(&strip_164())],
        scene_enabled: false,
        hue_channels: None,
        room_geometry: RoomGeometryLive::new(None),
        black_border_detection: false,
        color_correction: ColorCorrectionConfig::default(),
        painted: true,
        effect: None,
    });
    let mut run = Delayed::by(300);
    std::mem::swap(&mut run.pipeline, &mut pipeline);
    run.sees(1, 60, 0);
    assert_eq!(run.pipeline.next_due(), None);
    assert_eq!(run.shows(0).0.len(), 164);
}

#[test]
fn a_steady_delay_allocates_nothing() {
    let mut run = Delayed::by(300);
    let frames: Vec<CapturedFrame> = (0..80u64)
        .map(|n| {
            let mut frame = scene_frame(FRAME_W, FRAME_H, n as u32);
            (frame.seq, frame.captured_at) = (n, run.at(n * 33));
            frame
        })
        .collect();
    for (n, frame) in frames.iter().enumerate() {
        let now = run.at(n as u64 * 33);
        let (allocs, _) = alloc_count::measure(|| {
            run.pipeline.sample(frame);
            run.pipeline.analyze(frame, run.settings, now);
            run.pipeline.advance(now);
        });
        if n > 40 {
            assert_eq!(allocs, 0, "frame {n}");
        }
    }
}

// ---------------------------------------------------------------------------
// The colour a strip is given ahead of time
// ---------------------------------------------------------------------------

/// A strip on a wire of its own beat, on a clock of the test's.
struct Leading {
    pipeline: AmbilightFramePipeline,
    sink: SerialSink,
    sent: Arc<RecordingSender>,
    settings: FrameSettings,
    now: Instant,
}

impl Leading {
    fn new(
        send_interval: Duration,
        alpha_ceiling: f32,
        correction: &ColorCorrectionConfig,
    ) -> Self {
        let sent = Arc::new(RecordingSender::default());
        let sink = SerialSink::on_wire(
            LedOutputBridge::from_sender(sent.clone()),
            Some(PORT.to_string()),
            1.0,
            StripWire::of(FirmwareProfile::Adalight, LedChipType::Ws2812bGrb),
            correction,
        );
        let pipeline = AmbilightFramePipeline::new(FramePipelineConfig {
            stages: vec![StageConfig {
                send_interval,
                ..stage(&calibration(8, 0, 0, 0))
            }],
            scene_enabled: true,
            hue_channels: None,
            room_geometry: RoomGeometryLive::new(None),
            black_border_detection: false,
            color_correction: correction.clone(),
            painted: false,
            effect: None,
        });
        Self {
            pipeline,
            sink,
            sent,
            settings: FrameSettings {
                black_border_detection: false,
                alpha_ceiling,
                saturation: 1.0,
                output_delay: Duration::ZERO,
            },
            now: Instant::now(),
        }
    }

    fn sees(&mut self, code: u8) {
        let frame = CapturedFrame::new(64, 36, vec![[code; 3]; 64 * 36]);
        self.pipeline.sample(&frame);
        self.pipeline.analyze(&frame, self.settings, self.now);
    }

    /// The bytes on the wire `ms` later, at this brightness.
    fn sends(&mut self, ms: u64, brightness: f32) -> Vec<u8> {
        self.now += Duration::from_millis(ms);
        self.pipeline.advance(self.now);
        self.sink.set_brightness(brightness);
        self.sink
            .send_light(self.pipeline.strip(0), 1.0)
            .expect("send");
        let mut packets = self.sent.packets.lock().expect("packets lock");
        packets.pop().expect("a packet")[6..].to_vec()
    }
}

const PRESETS: [f32; 4] = [0.15, 0.35, 0.6, 1.0];

/// A picture that stands is on its target, and ahead of that there is nothing: the bytes are those of a
/// strip given its lights as they are, for every preset, brightness and gamma.
#[test]
fn ahead_of_a_still_picture_is_that_picture() {
    for alpha in PRESETS {
        for gamma in [1.0, 2.2, 2.8] {
            let correction = ColorCorrectionConfig {
                gamma_r: gamma,
                gamma_g: gamma,
                gamma_b: gamma,
                ..ColorCorrectionConfig::default()
            };
            let [mut plain, mut ahead] =
                [0, 45].map(|ms| Leading::new(Duration::from_millis(ms), alpha, &correction));
            for code in [30u8, 200, 61] {
                for run in [&mut plain, &mut ahead] {
                    run.sees(code);
                    run.sends(20_000, 1.0);
                    run.sends(16, 1.0);
                    assert!(run.pipeline.at_rest());
                }
                for brightness in [1.0, 0.3, 0.1] {
                    assert_eq!(
                        ahead.sends(16, brightness),
                        plain.sends(16, brightness),
                        "alpha {alpha}, gamma {gamma}, code {code} at {brightness}"
                    );
                }
            }
        }
    }
}

/// What goes out lies between where a light is and where it is sent, so no cut is overshot: not on the
/// bytes, and not where a second cut turns the light back before it has arrived.
#[test]
fn a_cut_is_never_overshot() {
    let settled = |code: u8, alpha: f32| {
        let mut run = Leading::new(Duration::from_millis(45), alpha, &Default::default());
        run.sees(code);
        run.sends(0, 1.0)
    };
    for alpha in PRESETS {
        for (from, to) in [(30u8, 220u8), (220, 30), (16, 50)] {
            for turned_after in [20u64, 45, 90, 2000] {
                let (low, high) = (from.min(to), from.max(to));
                let (least, most) = (settled(low, alpha), settled(high, alpha));
                let mut run = Leading::new(Duration::from_millis(45), alpha, &Default::default());
                run.sees(from);
                run.sends(0, 1.0);
                let mut last = run.sends(1000, 1.0);
                for (target, up, lasts) in [(to, to > from, turned_after), (from, from > to, 2000)]
                {
                    run.sees(target);
                    for step in 0..=lasts / 15 {
                        let sent = run.sends(if step == 0 { 0 } else { 15 }, 1.0);
                        for (i, (&now, &was)) in sent.iter().zip(&last).enumerate() {
                            assert!(
                                now >= least[i] && now <= most[i],
                                "{from} to {to}, back after {turned_after} ms: {now} is past {} to {}",
                                least[i],
                                most[i]
                            );
                            let on_its_way = if up { now >= was } else { now <= was };
                            assert!(on_its_way, "{from} to {to}: {was} to {now} turns round");
                        }
                        last = sent;
                    }
                }
            }
        }
    }
}

/// The first packet after a frame shows the frame, and what it shows is where the light is when the next
/// one leaves.
#[test]
fn a_packet_shows_the_light_at_the_end_of_its_time_on_the_strip() {
    let interval = Duration::from_millis(45);
    let mut run = Leading::new(interval, 0.35, &Default::default());
    run.sees(30);
    run.sends(500, 1.0);
    run.sees(200);
    let mut promised: Option<Vec<Oklab>> = None;
    for _ in 0..12 {
        run.sends(0, 1.0);
        let state = run.pipeline.state_of(0).to_vec();
        if let Some(promised) = promised {
            for (state, promised) in state.iter().zip(&promised) {
                for c in 0..3 {
                    assert!((state.0[c] - promised.0[c]).abs() < 5e-5);
                }
            }
        }
        promised = Some(run.pipeline.strip(0).to_vec());
        run.now += interval;
    }
}

/// An effect is where it is drawn at every step, and so is a painted frame: nothing lies ahead.
#[test]
fn what_is_not_smoothed_has_nothing_ahead() {
    let interval = Duration::from_millis(45);
    let mut run = Leading::new(interval, 1.0, &Default::default());
    let mut painted = AmbilightFramePipeline::new(FramePipelineConfig {
        stages: vec![StageConfig {
            send_interval: interval,
            ..stage(&calibration(8, 0, 0, 0))
        }],
        scene_enabled: false,
        hue_channels: None,
        room_geometry: RoomGeometryLive::new(None),
        black_border_detection: false,
        color_correction: ColorCorrectionConfig::default(),
        painted: true,
        effect: None,
    });
    std::mem::swap(&mut run.pipeline, &mut painted);
    for code in [30, 200, 90] {
        run.sees(code);
        run.sends(3, 1.0);
        assert_eq!(run.pipeline.strip(0), run.pipeline.state_of(0));
        assert!(run.pipeline.at_rest());
    }
}
