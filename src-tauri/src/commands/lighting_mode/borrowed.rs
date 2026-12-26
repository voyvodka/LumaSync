//! What borrows the lights for a while, a test or something set on the screen, and what a worker makes for the
//! app's own pages: the lamps' colours for the overlay and the 3D room's.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Runtime};

use super::config::LightingModeConfig;
use super::led_test_pattern::StartLedTestPatternPayload;
use super::runtime::LightingRuntimeState;
use super::sampling::strip_for_worker;
use super::strip_set::resolve_strips;
use crate::commands::ambilight_capture::{LatestFrame, WorkerWake};
use crate::commands::local_outputs::UsbOutputPlan;
use crate::commands::on_screen::colours::{send_frame, LampColour};
use crate::commands::on_screen::SceneKind;
use crate::commands::room_feed::RoomFeed;
use crate::commands::test_pattern::{TestPatternConfig, TestPatternLiveSlot};
use crate::lights::host::Hosted;
use crate::models::led_strips::LedStrip;

/// Carried alongside the lighting worker.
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
    /// The scene Ambilight runs for. Set and cleared with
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
    /// The running worker measures the delay, so a switch to or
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

/// Whether the overlay takes the lamps' colours: the session opens and shuts it, every worker reads it.
#[derive(Debug, Default)]
pub struct LampGate {
    open: AtomicBool,
    wake: WorkerWake,
}

impl LampGate {
    pub fn is_open(&self) -> bool {
        self.open.load(Ordering::Relaxed)
    }

    pub fn set(&self, open: bool) {
        self.open.store(open, Ordering::SeqCst);
        self.wake.poke();
    }
}

/// Who on the app's pages looks at what a worker makes: whether it has the lamps' colours for the overlay this
/// tick, and a frame for the 3D room.
#[derive(Clone)]
pub struct PreviewEmitContext {
    gate: Arc<LampGate>,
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

/// At most one frame per display refresh: the overlay cannot draw faster.
pub const LAMP_FRAME_INTERVAL_MS: u64 = 16;

/// Where the picture lies in the frame, inside its black bars, as shares of the frame.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Content {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

impl Default for Content {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
        }
    }
}

/// Hands the overlay the lamps' colours, those of other brands by the light's id, and where the picture lies. Without the Tauri runtime type parameter,
/// so the worker does not depend on it.
pub type LampSink = Arc<dyn Fn(&[LampColour], &[(&str, [u8; 3])], Content) + Send + Sync>;

pub(super) fn build_lamp_sink<R: Runtime>(app: &AppHandle<R>) -> LampSink {
    let app_handle = app.clone();
    Arc::new(
        move |lamps: &[LampColour], others: &[(&str, [u8; 3])], content: Content| {
            send_frame(&app_handle, lamps, others, content);
        },
    )
}

/// `None` without a session gate wired (the worker then makes nothing for the overlay).
pub(super) fn build_preview_emit_context(
    preview_gate: Option<Arc<LampGate>>,
) -> Option<PreviewEmitContext> {
    preview_gate.map(|gate| PreviewEmitContext { gate, room: None })
}

/// What the 3D room needs from the running mode: every strip it writes, the mode's own first and in the
/// order the worker sends them, and the mode itself when no worker runs to send frames.
pub struct RoomModeView {
    pub strips: Vec<(UsbOutputPlan, usize)>,
    /// The saved light each is, by its place in `strips`.
    pub ids: Vec<Option<String>>,
    /// Those of other brands that are there, with their zones.
    pub lights: Vec<(String, usize)>,
    pub still: Option<LightingModeConfig>,
    pub drives_hue: bool,
}

impl LightingRuntimeState {
    /// The running mode when no worker runs to send frames (Solid, Off), and whether it drives Hue.
    fn still_view(&self) -> (Option<LightingModeConfig>, bool) {
        let mut view = {
            let owner = self.lock_owner_recovered();
            let targets = owner.active_mode.targets.as_deref().unwrap_or_default();
            let runs = owner.active_mode.kind != super::LightingModeKind::Off;
            let still = owner.worker.is_none().then(|| LightingModeConfig {
                color_correction: Some(owner.correction.snapshot().1),
                ..owner.active_mode.clone()
            });
            (still, runs && targets.iter().any(|target| target == "hue"))
        };
        // A Solid retune reaches the outputs and the store, never the running
        // mode's copy, which would draw the colour from before it.
        if let Some(still) = view
            .0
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
                    let (_, lit) = strip_for_worker(strip.layout.as_ref(), strip.wire.tape, true);
                    (strip.plan.clone(), usize::from(lit))
                })
                .collect()
        };
        let outputs = strips.iter().map(|(plan, _)| plan.clone()).collect();
        let ids = resolve_strips(saved, outputs).driven;
        // A mode change between the two looks refreshes the room again.
        let (still, drives_hue) = self.still_view();
        let there = |id: String, light: &Hosted| {
            let zones = light.facts()?.shape.zones();
            (zones > 0).then_some((id, zones))
        };
        let lights = if still.is_some() {
            let lit = self.outputs.driven.all().into_iter().filter(|one| one.on);
            lit.filter_map(|one| there(one.id, &one.light)).collect()
        } else {
            let owner = self.lock_owner_recovered();
            let lit = owner.hosted.iter();
            lit.filter_map(|one| there(one.id.clone(), &one.light))
                .collect()
        };
        RoomModeView {
            strips,
            ids: ids.into_iter().map(|strip| strip.strip_id).collect(),
            lights,
            still,
            drives_hue,
        }
    }

    /// Whether a scene owns the lights.
    pub fn scene_active(&self) -> bool {
        let owner = self.lock_owner_recovered();
        owner.preview.scene.is_some()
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
