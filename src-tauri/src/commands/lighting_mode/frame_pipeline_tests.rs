//! Equivalence, allocation and cost checks for the ambilight worker's per-frame
//! step. See docs/architecture/capture-and-pipeline.md, "Measuring the frame
//! budget".

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::frame_pipeline::{
    strip_topology_for, AmbilightFramePipeline, FramePipelineConfig, FrameSettings, Reads,
    StageConfig,
};
use super::live::{AmbilightLiveSettings, RoomGeometryLive};
use super::pacing::StripPace;
use super::sampling::{
    hue_sample_table, BlackBorderCache, FrameSampler, HueSampleTable, SampleWindow, PAINTED_WINDOW,
};
use super::smoothing::{decay, smoothstep, Pace, SMOOTHING_REFERENCE_INTERVAL};
use super::strip_set::StripSpec;
use super::test_support::{worker_test_guard, ServesOnce, SteppedTime};
use super::usb_output::UsbOutputPlan;
use super::worker::{start_ambilight_worker, WorkerPacing};
use super::*;
use crate::commands::ambilight_capture::{
    AmbilightCaptureError, AmbilightFrameSource, BlackBorderInsets, CapturedFrame,
};
use crate::commands::ambilight_scene::{LightSetState, LightTopology, SceneAnalyzer};
use crate::commands::hue::frame::{HueAreaChannel, HueColorSender, HueRgb, HueScreenRegion};
use crate::commands::hue::state_store::{
    HueActiveOutputContext, HueChannelPlacementOverride, HueOutputLive,
};
use crate::commands::hue_intensity::LightingSmoothingPreset;
use crate::commands::led_calibration::{
    build_led_sequence, LedCalibrationConfig, LedSegmentCounts, LedSequenceItem, StripShape,
};
use crate::commands::led_laps::laps_of;
use crate::commands::led_output::correction::oklab::Oklab;
use crate::commands::led_output::{
    ColorCorrectionConfig, EncoderPlan, FirmwareProfile, LedChipType, LedColorOrder,
    LedOutputBridge, LedOutputError, LedPacketSender, SerialSink, StripWire,
};
use crate::commands::runtime_telemetry::SharedRuntimeTelemetry;
use crate::models::room_map::{RoomDimensions, RoomGeometry, RoomSampling, TvAnchorPlacement};
use crate::models::strip_tape::StripTape;
use crate::test_wait::wait_until;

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
        light_places: Vec::new(),
        runs: Vec::new(),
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
        .map(|(&point, &reach)| sampler.lamp(frame, point, reach, PAINTED_WINDOW))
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
            id: None,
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

fn strip_300() -> LedCalibrationConfig {
    calibration(90, 60, 90, 60)
}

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
                    laps: laps_of(led_calibration, StripTape::default()),
                    window: SampleWindow::Edge,
                },
                topology: strip_topology_for(&laps_of(led_calibration, StripTape::default())),
                send_interval: sends_every(led_calibration, wire),
                in_room: None,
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

/// What one steady-state frame may allocate: nothing. The sampled strip, the
/// smoothers, the Hue path, the scene stage, the border cache and the sink, with
/// its bytes and its packet, reuse their buffers.
const ALLOCS_PER_FRAME: usize = 0;

/// An output step with no new frame encodes the strip into the packet it has.
const ALLOCS_PER_TICK: usize = 0;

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
            id: None,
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
