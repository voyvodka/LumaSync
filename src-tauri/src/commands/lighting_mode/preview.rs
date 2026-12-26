//! The LED twin's feed on the worker side: the preview state a worker carries
//! and the frames it hands the preview session while a twin is subscribed.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;

use tauri::{AppHandle, Runtime};

use super::config::LightingModeConfig;
use super::led_test_pattern::StartLedTestPatternPayload;
use super::runtime::LightingRuntimeState;
use super::sampling::strip_for_worker;
use super::strip_set::resolve_strips;
use crate::commands::ambilight_capture::{LatestFrame, WorkerWake};
use crate::commands::local_outputs::UsbOutputPlan;
use crate::commands::preview::SceneKind;
use crate::commands::room_feed::RoomFeed;
use crate::commands::test_pattern::{TestPatternConfig, TestPatternLiveSlot};
use crate::models::led_strips::LedStrip;
use crate::models::room_map::RoomSampling;

/// LED preview runtime state carried alongside the lighting worker.
#[derive(Default)]
pub(super) struct PreviewRuntime {
    /// The synthetic pattern currently driving the worker (status reporting).
    pub(super) active_test_pattern: Option<TestPatternConfig>,
    /// The mode a running test pattern interrupted, for its stop to restore.
    /// Written and cleared under the runtime lock: a user's mode change drops
    /// it in the same critical section that replaces the test, so a stop that
    /// races it cannot revive the pre-test mode over the user's choice.
    pub(super) test_prior: Option<LightingModeConfig>,
    /// The newest test run, counted from 1. A change to a running test keeps its number, so the
    /// window that started it can tell its own test's end from any other
    /// (`LightingRuntimeSnapshot::ended_test_run`).
    pub(super) test_run: u64,
    /// Animation phase (f32 bits) shared with the running `SyntheticFrameSource`.
    /// Carried across the rebuilds that a calibration or geometry change still
    /// forces, so the animation never restarts from zero.
    pub(super) pattern_phase: Arc<AtomicU32>,
    /// Pattern + speed of the running synthetic source. Writing it retunes the
    /// test in place; `None` means no synthetic worker is up.
    pub(super) pattern_live: Option<TestPatternLiveSlot>,
    /// The start under way is the running test once more, for other lights: it goes on with what is painted by
    /// then, which a blink changes under it.
    pub(super) test_goes_on: bool,
    /// The preview scene Ambilight runs for. Set and cleared with
    /// `session_prior` under the runtime lock, like `test_prior`: a user's mode
    /// change clears both in the critical section that replaces the scene.
    pub(super) scene: Option<SceneKind>,
    /// The press `scene` plays for.
    pub(super) scene_press: u64,
    /// The mode the scene interrupted, for its stop to restore.
    pub(super) session_prior: Option<LightingModeConfig>,
    /// The running worker was started for a scene. Entering or leaving one
    /// rebuilds the worker rather than retuning it, so the history skip it was
    /// started with matches what it captures.
    pub(super) scene_worker: bool,
    /// The running worker measures for the latency scene, so a switch to or
    /// from it rebuilds the worker rather than retuning it.
    pub(super) latency_worker: bool,
    /// What the newest test was started with, its lights among it. Read only while one runs.
    pub(super) test_payload: Option<StartLedTestPatternPayload>,
}

impl PreviewRuntime {
    fn lit_scene(&self) -> Option<u64> {
        self.scene.map(|_| self.scene_press)
    }

    /// The lights go to a mode: the scene is over with what it interrupted. Its press, when one played.
    pub(super) fn end_scene(&mut self) -> Option<u64> {
        let lit = self.lit_scene();
        self.scene = None;
        lit
    }

    /// A test or a scene lights the outputs, and the mode it interrupted waits.
    pub(super) fn has_the_lights(&self) -> bool {
        self.active_test_pattern.is_some() || self.scene.is_some()
    }

    /// The newest test run that is over.
    pub(super) fn ended_test_run(&self) -> u64 {
        if self.active_test_pattern.is_some() {
            self.test_run.saturating_sub(1)
        } else {
            self.test_run
        }
    }
}

/// Whether a twin takes frames: the session opens and shuts it, every worker reads it.
#[derive(Debug, Default)]
pub struct TwinGate {
    open: AtomicBool,
    wake: WorkerWake,
}

impl TwinGate {
    pub fn is_open(&self) -> bool {
        self.open.load(Ordering::Relaxed)
    }

    pub fn set(&self, open: bool) {
        self.open.store(open, Ordering::SeqCst);
        self.wake.poke();
    }

    /// The twin wants a frame though nothing about it changed.
    pub fn ask_for_frame(&self) {
        self.wake.poke();
    }
}

/// Who on the app's pages looks at what a worker makes: whether it builds a twin frame this tick,
/// and one for the 3D room.
#[derive(Clone)]
pub struct PreviewEmitContext {
    gate: Arc<TwinGate>,
    room: Option<Arc<RoomFeed>>,
}

impl PreviewEmitContext {
    pub(super) fn with_room(self, room: Arc<RoomFeed>) -> Self {
        Self {
            room: Some(room),
            ..self
        }
    }

    pub(super) fn room(&self) -> Option<&Arc<RoomFeed>> {
        self.room.as_ref()
    }

    pub(super) fn should_enrich(&self) -> bool {
        self.gate.is_open()
    }

    /// The gate wakes the worker that waits on `slot` from here on.
    pub(super) fn wakes(&self, slot: Option<&Arc<LatestFrame>>) {
        self.gate.wake.attach(slot);
    }
}

/// At most one twin frame per display refresh: the twin cannot draw faster.
pub const TWIN_FRAME_INTERVAL_MS: u64 = 16;

/// Hands the worker's frame — strip LEDs, then Hue lamps, as the twin draws
/// them — to the preview session. Without the Tauri runtime type parameter, so
/// the worker does not depend on it.
pub type TwinFrameSink = Arc<dyn Fn(&[[u8; 3]], &[[u8; 3]]) + Send + Sync>;

pub(super) fn build_twin_sink<R: Runtime>(app: &AppHandle<R>) -> TwinFrameSink {
    let app_handle = app.clone();
    Arc::new(move |leds: &[[u8; 3]], lamps: &[[u8; 3]]| {
        crate::commands::preview::feed::send_frame(&app_handle, leds, lamps);
    })
}

/// `None` without a session gate wired (the worker then builds no twin frame).
pub(super) fn build_preview_emit_context(
    preview_gate: Option<Arc<TwinGate>>,
) -> Option<PreviewEmitContext> {
    preview_gate.map(|gate| PreviewEmitContext { gate, room: None })
}

/// What the twin needs from the running mode: the layout it runs, and the mode
/// itself when no worker runs to send frames (Solid, Off).
pub struct TwinModeView {
    pub layout: Option<crate::commands::led_calibration::LedCalibrationConfig>,
    pub still: Option<LightingModeConfig>,
    /// A mode, a test or a scene runs.
    pub runs: bool,
    pub drives_strip: bool,
    /// The running mode drives Hue, so the twin has lamps to place.
    pub drives_hue: bool,
    /// What the lamps sample the picture by; `None` for a mode that shows no picture.
    pub room_geometry: Option<RoomSampling>,
}

/// What the 3D room needs from the running mode: every strip it writes, the mode's own first and in the
/// order the worker sends them, and the mode itself when no worker runs to send frames.
pub struct RoomModeView {
    pub strips: Vec<(UsbOutputPlan, usize)>,
    /// The saved light each is, by its place in `strips`.
    pub ids: Vec<Option<String>>,
    pub still: Option<LightingModeConfig>,
    pub drives_hue: bool,
}

/// Where each Hue channel samples the screen, `(0, 0)` top-left, in `channels`
/// order — the room map's placements over the stream's channels, round the TV or
/// the screen assumed for want of one, as the worker's sample table puts them.
/// `None` where they sample none, or the room cannot be read.
pub fn hue_lamp_screen_points(
    channels: &[crate::commands::hue::frame::HueAreaChannel],
    room: Option<&RoomSampling>,
) -> Option<Vec<(f32, f32)>> {
    let geometry = room?.sampled_by();
    let mut placed = channels.to_vec();
    crate::commands::hue::sender::apply_channel_placements(&mut placed, &geometry.hue_placements);
    let samples = crate::commands::room_affinity::room_aware_hue_samples(geometry, &placed)?;
    Some(
        samples
            .iter()
            .map(|s| {
                (
                    ((s.sample_x + 1.0) / 2.0).clamp(0.0, 1.0),
                    ((1.0 - s.sample_y) / 2.0).clamp(0.0, 1.0),
                )
            })
            .collect(),
    )
}

impl LightingRuntimeState {
    pub fn twin_view(&self) -> TwinModeView {
        let mut view = {
            let owner = self.lock_owner_recovered();
            let targets = owner.active_mode.targets.as_deref().unwrap_or_default();
            let shows_a_picture = matches!(
                owner.active_mode.kind,
                super::LightingModeKind::Ambilight | super::LightingModeKind::Effect
            );
            let runs = owner.active_mode.kind != super::LightingModeKind::Off;
            let drives = |name: &str| runs && targets.iter().any(|target| target == name);
            TwinModeView {
                layout: owner.active_mode.led_calibration.clone(),
                still: owner.worker.is_none().then(|| LightingModeConfig {
                    color_correction: Some(owner.correction.snapshot().1),
                    ..owner.active_mode.clone()
                }),
                runs,
                drives_strip: drives("usb"),
                drives_hue: drives("hue"),
                room_geometry: shows_a_picture.then(|| {
                    let room = owner.active_mode.room_geometry.clone();
                    room.unwrap_or_else(|| RoomSampling::without_tv(None, Vec::new()))
                }),
            }
        };
        // A Solid retune reaches the outputs and the store, never the running
        // mode's copy, which would draw the colour from before it.
        if let Some(still) = view
            .still
            .as_mut()
            .filter(|still| still.kind == super::LightingModeKind::Solid)
        {
            if let Some(solid) = self.tuning.stored().solid {
                still.solid = Some(solid.resolved());
            }
        }
        view
    }

    pub fn room_view(&self, saved: &[LedStrip]) -> RoomModeView {
        let strips: Vec<(UsbOutputPlan, usize)> = {
            let owner = self.lock_owner_recovered();
            let running = owner.strips.running();
            running
                .map(|strip| {
                    let (leds, ..) = strip_for_worker(strip.layout.as_ref(), true);
                    (strip.plan.clone(), leds.len())
                })
                .collect()
        };
        let outputs = strips.iter().map(|(plan, _)| plan.clone()).collect();
        let ids = resolve_strips(saved, outputs).driven;
        // A mode change between the two looks refreshes the room again.
        let TwinModeView {
            still, drives_hue, ..
        } = self.twin_view();
        RoomModeView {
            strips,
            ids: ids.into_iter().map(|strip| strip.strip_id).collect(),
            still,
            drives_hue,
        }
    }

    /// Whether a preview scene owns the lights.
    pub fn scene_active(&self) -> bool {
        let owner = self.lock_owner_recovered();
        owner.preview.scene.is_some()
    }

    /// A scene's marker without its lights, for a test of what it refuses.
    #[cfg(test)]
    pub(crate) fn mark_scene_for_tests(&self, kind: SceneKind) {
        self.lock_owner_recovered().preview.scene = Some(kind);
    }

    /// The press of the scene that owns the lights.
    pub(super) fn lit_scene(&self) -> Option<u64> {
        self.lock_owner_recovered().preview.lit_scene()
    }

    /// Whether a synthetic test pattern drives the worker. Recovers from a
    /// poisoned lock rather than propagating: a stop must still learn it.
    pub fn test_pattern_active(&self) -> bool {
        let owner = self.lock_owner_recovered();
        owner.preview.active_test_pattern.is_some()
    }
}
