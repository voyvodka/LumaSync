//! Retunes: a brightness or colour nudge within the running kind. A drag
//! commits at up to 20 Hz, so a retune never waits for a transition — it has
//! its own turn, never takes `transitions` or the runtime lock, and reaches
//! the outputs through what the last transaction left accepting. See
//! docs/architecture/lighting-transaction.md.
#![deny(clippy::await_holding_lock)]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use log::warn;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};

use super::config::{normalize_effect, unix_ms_now, EffectId, DEFAULT_SOLID};
use super::config_check::clamp_color_correction;
use super::driven::{Driven, Still};
use super::effect_source::{effect_ambilight, EffectLiveSlot};
use super::live::{retune_ambilight_live, AmbilightLiveSettings, ColorCorrectionLive};
use super::runtime::LightingRuntimeOwner;
use super::snapshot::SnapshotSink;
use super::strip_set::strip_to_drive;
use super::usb_output::{send_all, ActiveStrip, SolidHold, SolidUsbOutput};
use super::{
    AmbilightPayload, EffectPayload, LightingModeConfig, LightingModeKind, LightingRuntimeState,
    SolidColorPayload,
};
use crate::commands::hue::frame::HueSolidColor;
use crate::commands::hue::state_store::{HueOutputLive, HUE_OUTPUT_CONTEXT_MISSING};
use crate::commands::hue_intensity::LightingSmoothingPreset;
use crate::commands::led_output::{ColorCorrectionConfig, Late};
use crate::commands::shell_state;
use crate::commands::status::CommandStatus;

/// A retune's persisted write waits this long for the drag to settle.
const RETUNE_PERSIST_DEBOUNCE: Duration = Duration::from_millis(300);

/// `ScenePlay` in `src/shared/contracts/lightingRuntime.ts`: the payload beside it is a scene's, so the
/// brightness in it is nobody's choice.
#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenePlay {
    /// What this run plays at. `None` plays at the user's brightness.
    #[serde(default)]
    pub level: Option<f32>,
    /// It changes the look that runs and picks no light: a step of an edit, a dim, or the running kind named
    /// alone to start one that died again. What an app's light is changed to so is that run's.
    #[serde(default)]
    pub adjusts: bool,
}

impl ScenePlay {
    /// A scene that was picked.
    pub(crate) fn at(level: Option<f32>) -> Self {
        Self {
            level,
            adjusts: false,
        }
    }

    pub(crate) fn level(self) -> Option<f32> {
        self.level
            .filter(|level| level.is_finite())
            .map(|level| level.clamp(0.0, 1.0))
    }
}

/// `LightingTuning` in `src/shared/contracts/lightingRuntime.ts`.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LightingTuning {
    #[serde(default)]
    pub solid: Option<SolidColorPayload>,
    #[serde(default)]
    pub ambilight: Option<AmbilightPayload>,
    #[serde(default)]
    pub effect: Option<EffectPayload>,
    /// The one correction every light shares: alone it reaches whatever runs, beside a payload only
    /// that payload's kind.
    #[serde(default)]
    pub color_correction: Option<ColorCorrectionConfig>,
    /// The payload is a scene played over the same kind.
    #[serde(default)]
    pub scene: Option<ScenePlay>,
}

impl LightingTuning {
    /// What `normalize_mode_config` does for a start, so a retune stores,
    /// publishes and saves the same values a start would have.
    fn normalized(self) -> Self {
        Self {
            solid: self.solid.map(SolidColorPayload::resolved),
            ambilight: self.ambilight,
            effect: self.effect.map(normalize_effect),
            color_correction: self.color_correction.map(clamp_color_correction),
            scene: self.scene,
        }
    }

    /// Its payload at what the mode runs at.
    fn stamp_brightness(&mut self, brightness: Option<f32>) {
        let Some(brightness) = brightness else {
            return;
        };
        if let Some(solid) = self.solid.as_mut() {
            solid.brightness = brightness;
        }
        if let Some(ambilight) = self.ambilight.as_mut() {
            ambilight.brightness = brightness;
        }
        if let Some(effect) = self.effect.as_mut() {
            effect.brightness = brightness;
        }
    }

    /// The payload of `mode`'s own kind, in place of the one it was published with.
    pub(super) fn show_in(&self, mode: &mut LightingModeConfig) {
        match mode.kind {
            LightingModeKind::Solid if self.solid.is_some() => {
                mode.solid = self.solid.clone().map(SolidColorPayload::shown);
            }
            LightingModeKind::Ambilight if self.ambilight.is_some() => {
                mode.ambilight = self.ambilight.clone();
            }
            LightingModeKind::Effect if self.effect.is_some() => mode.effect = self.effect.clone(),
            _ => {}
        }
        if self.color_correction.is_some() {
            mode.color_correction = self.color_correction.clone();
        }
    }

    /// The brightness the retuned payload carries.
    fn brightness(&self) -> Option<f32> {
        self.solid
            .as_ref()
            .map(|solid| solid.brightness)
            .or_else(|| self.ambilight.as_ref().map(|a| a.brightness))
            .or_else(|| self.effect.as_ref().map(|effect| effect.brightness))
    }

    pub(super) fn kind(&self) -> Option<LightingModeKind> {
        if self.solid.is_some() {
            Some(LightingModeKind::Solid)
        } else if self.ambilight.is_some() {
            Some(LightingModeKind::Ambilight)
        } else if self.effect.is_some() {
            Some(LightingModeKind::Effect)
        } else {
            None
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetuneLightingResult {
    pub status: CommandStatus,
}

/// Sole constructor for the retune status, so the contract verifier can
/// harvest its codes from one call shape.
fn retune_status(code: &str, message: &str) -> CommandStatus {
    CommandStatus {
        code: code.to_string(),
        message: message.to_string(),
        details: None,
    }
}

/// What a retune can reach right now.
pub(crate) enum Accepting {
    Ambilight(Arc<AmbilightLiveSettings>),
    /// The effect's payload cell, and the worker's brightness it runs under.
    Effect {
        slot: EffectLiveSlot,
        live: Arc<AmbilightLiveSettings>,
    },
    Solid {
        /// Every strip the mode writes, its own first.
        usb: Vec<SolidUsbOutput>,
        hue: Option<Arc<HueOutputLive>>,
        correction: Arc<ColorCorrectionLive>,
        /// The colour it was started with, for a correction that comes before any was stored.
        running: SolidColorPayload,
        /// The lights with a thread of their own, and the number this run has for them.
        lights: (Arc<Driven>, u64),
    },
}

impl Accepting {
    /// The kind whose retune `apply` takes.
    fn kind(&self) -> LightingModeKind {
        match self {
            Accepting::Ambilight(_) => LightingModeKind::Ambilight,
            Accepting::Effect { .. } => LightingModeKind::Effect,
            Accepting::Solid { .. } => LightingModeKind::Solid,
        }
    }

    /// Pushes the correction and whichever payload matches; `false` when nothing in it was for this
    /// kind.
    fn apply(&self, tuning: &LightingTuning) -> bool {
        let correction = tuning.color_correction.as_ref();
        match self {
            Accepting::Ambilight(live) => {
                if let Some(correction) = correction {
                    live.correction().publish_changed(correction);
                }
                if let Some(cfg) = &tuning.ambilight {
                    retune_ambilight_live(live, cfg);
                }
                correction.is_some() || tuning.ambilight.is_some()
            }
            Accepting::Effect { slot, live } => {
                if let Some(correction) = correction {
                    live.correction().publish_changed(correction);
                }
                if let Some(effect) = &tuning.effect {
                    retune_ambilight_live(live, &effect_ambilight(effect));
                    *slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = effect.clone();
                }
                correction.is_some() || tuning.effect.is_some()
            }
            Accepting::Solid {
                usb,
                hue,
                correction: live,
                running,
                lights: (lights, source),
            } => {
                if let Some(correction) = correction {
                    live.publish_changed(correction);
                } else if tuning.solid.is_none() {
                    return false;
                }
                // A painting that was only kept comes from the store, where a white is as it was asked for.
                let payload = &tuning.solid.as_ref().unwrap_or(running).clone().resolved();
                let (_, correction) = live.snapshot();
                // First: a strip is written to here, and one that hangs takes its time.
                lights.fill(*source, Still::new(payload.clone(), &correction));
                for failure in send_all(usb, payload, &correction)
                    .into_iter()
                    .filter_map(Result::err)
                {
                    // Said once of a strip that hangs, not on every step of a drag.
                    if failure.late != Late::Still {
                        warn!("[retune] solid USB send failed — {}", failure.reason);
                    }
                }
                if let Some(live) = hue {
                    let sent = live.hold_solid(HueSolidColor::of(payload, &correction));
                    match sent {
                        // Between streams: the next one is sent this colour.
                        Ok(()) | Err(HUE_OUTPUT_CONTEXT_MISSING) => {}
                        Err(reason) => warn!("[retune] solid Hue send skipped — {reason}"),
                    }
                }
                true
            }
        }
    }
}

/// The newest payload of each kind, from a retune or a transaction's request.
#[derive(Clone, Debug, Default)]
pub(crate) struct StoredTuning {
    pub(crate) solid: Option<SolidColorPayload>,
    pub(crate) ambilight: Option<AmbilightPayload>,
    pub(crate) effect: Option<EffectPayload>,
    /// The user's one brightness. A payload's own field is the value it was
    /// chosen with; this is what wins (`stamped`), unless `level` does.
    pub(crate) brightness: Option<f32>,
    /// What the scene that runs plays at, where it has a level of its own. The run's alone: the next
    /// mode or scene ends it.
    pub(crate) level: Option<f32>,
    /// The scene that was switched off, or went out with its strip, by its mode and its level. That mode
    /// turned on again by its kind alone is that scene. Another light that runs ends it, and so does another
    /// look of the same mode.
    pub(crate) rests_at: Option<(LightingModeKind, f32)>,
    /// The response of an app's light, in place of the saved one.
    pub(crate) smoothing: Option<LightingSmoothingPreset>,
    /// The newest correction a retune carried, until a save takes it over.
    color_correction: Option<ColorCorrectionConfig>,
    /// The file holds a correction at least as new, so only the replay of a commit still wants ours.
    correction_saved: bool,
    pub(crate) generation: u64,
}

impl StoredTuning {
    /// What the mode runs at.
    pub(crate) fn run_brightness(&self) -> Option<f32> {
        self.level.or(self.brightness)
    }

    /// Every payload at what the mode runs at.
    pub(crate) fn stamped(mut self) -> Self {
        if let Some(brightness) = self.run_brightness() {
            if let Some(solid) = self.solid.as_mut() {
                solid.brightness = brightness;
            }
            if let Some(ambilight) = self.ambilight.as_mut() {
                ambilight.brightness = brightness;
            }
            if let Some(effect) = self.effect.as_mut() {
                effect.brightness = brightness;
            }
        }
        self
    }

    /// A correction the lights show and no save has named yet: it runs in place of the saved one.
    pub(crate) fn unsaved_correction(&self) -> Option<ColorCorrectionConfig> {
        self.color_correction
            .clone()
            .filter(|_| !self.correction_saved)
    }

    fn take_looks(&mut self, looks: Self) {
        let delay = self
            .ambilight
            .as_ref()
            .and_then(|ambilight| ambilight.output_delay_ms);
        let now = std::mem::take(self);
        *self = Self {
            color_correction: now.color_correction,
            correction_saved: now.correction_saved,
            generation: now.generation + 1,
            ..looks
        };
        if let Some(ambilight) = self.ambilight.as_mut() {
            ambilight.output_delay_ms = delay.or(ambilight.output_delay_ms);
        }
    }

    /// As if the user had chosen `mode` while `was` was on, for a light that comes up later.
    pub(crate) fn choose(
        &mut self,
        mode: &LightingModeConfig,
        level: Option<f32>,
        was: LightingModeKind,
    ) {
        self.generation += 1;
        if mode.kind == LightingModeKind::Off {
            if was != LightingModeKind::Off {
                self.rests_at = self.level.map(|level| (was, level));
            }
            self.level = None;
            return;
        }
        self.rests_at = None;
        self.level = level;
        if let Some(solid) = &mode.solid {
            self.solid = Some(solid.clone().said_in_full());
        }
        if let Some(ambilight) = &mode.ambilight {
            let mut next = ambilight.clone();
            next.inherit_delay(self.ambilight.as_ref());
            self.ambilight = Some(next);
        }
        if let Some(effect) = &mode.effect {
            let mut effect = normalize_effect(effect.clone());
            // A sunrise begins as it comes up.
            effect.started_at_ms = None;
            self.effect = Some(effect);
        }
    }

    /// All of it at once, for the commit's replay.
    fn into_tuning(self) -> LightingTuning {
        LightingTuning {
            solid: self.solid,
            ambilight: self.ambilight,
            effect: self.effect,
            color_correction: self.color_correction,
            scene: None,
        }
    }
}

/// What an app's light runs with, over the user's own looks.
pub(crate) struct RunLook<'a> {
    pub(crate) mode: &'a LightingModeConfig,
    pub(crate) level: Option<f32>,
    pub(crate) smoothing: Option<LightingSmoothingPreset>,
    /// It starts now, rather than being changed while it runs.
    pub(crate) begins: bool,
}

#[derive(Clone, Copy, Debug)]
struct LentBrightness {
    before: Option<f32>,
    /// The ticket of the request that asked for the other one.
    ticket: u64,
}

#[derive(Default)]
struct TuningInner {
    stored: StoredTuning,
    accepting: Option<Arc<Accepting>>,
    /// The kind a transaction in flight is bringing up; a retune of that kind
    /// is applied when it commits.
    awaiting: Option<LightingModeKind>,
    /// The stored generation the running mode already carries. `None` once a
    /// mode command outside the transaction has changed what runs.
    applied: Option<u64>,
    /// The Solid colour a strip lost while a transaction held the outputs; its commit sends it.
    owed_solid: Option<SolidColorPayload>,
    /// How many corrections were retuned, so a save knows whether one came after it began.
    corrections: u64,
    /// The user's brightness under the one a program outside asked for, until its mode runs.
    lent: Option<LentBrightness>,
}

/// `turn` orders retunes against each other and against a transaction's
/// close and commit, first come first served. A retune sends while holding it,
/// so once a close returns no retune is mid-send and none can start one.
#[derive(Default)]
pub struct TuningCell {
    turn: Arc<tokio::sync::Mutex<()>>,
    inner: Mutex<TuningInner>,
    persist_scheduled: AtomicBool,
}

pub(crate) enum RetuneOutcome {
    Applied,
    Deferred,
    NotRunning,
}

impl TuningCell {
    fn lock(&self) -> MutexGuard<'_, TuningInner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The newest payloads, at what the mode runs at.
    pub(crate) fn stored(&self) -> StoredTuning {
        self.lock().stored.clone().stamped()
    }

    pub(crate) fn brightness(&self) -> Option<f32> {
        self.lock().stored.brightness
    }

    /// The user's brightness has to be known before a scene plays at another: the scene's own would
    /// otherwise be all there is to save. `saved` is asked only while the session has none.
    pub(crate) fn recall_brightness(&self, saved: impl FnOnce() -> Option<f32>) {
        if self.brightness().is_some() {
            return;
        }
        let brightness = saved().unwrap_or(1.0);
        self.lock().stored.brightness.get_or_insert(brightness);
    }

    /// The request that holds `ticket` brings a brightness of its own, for a mode that can still be refused.
    pub(crate) fn lend_brightness(&self, ticket: u64) {
        let mut inner = self.lock();
        let before = inner.stored.brightness;
        inner.lent = Some(LentBrightness { before, ticket });
    }

    /// The turn that holds `ticket` ran the mode: its brightness is the user's from here on.
    pub(crate) fn keep_lent_brightness(&self, ticket: u64) {
        self.lock().lent.take_if(|lent| lent.ticket <= ticket);
    }

    /// The mode did not run in the turn that holds `ticket`. Nothing to do where the brightness was moved since.
    pub(crate) fn return_lent_brightness(&self, ticket: u64) {
        let mut inner = self.lock();
        if let Some(lent) = inner.lent.take_if(|lent| lent.ticket <= ticket) {
            inner.stored.brightness = lent.before;
            inner.stored.generation += 1;
        }
    }

    /// A refused choice leaves the mode before it running, at the level that one had.
    pub(crate) fn keep_level(&self, level: Option<f32>) {
        self.lock().stored.level = level;
    }

    /// See `StoredTuning::rests_at`.
    pub(crate) fn rest_at(&self, scene: Option<(LightingModeKind, f32)>) {
        self.lock().stored.rests_at = scene;
    }

    /// The level `kind` comes back at when it is turned on again.
    pub(crate) fn level_at_rest(&self, kind: LightingModeKind) -> Option<f32> {
        let rests_at = self.lock().stored.rests_at;
        rests_at
            .filter(|(of, _)| *of == kind)
            .map(|(_, level)| level)
    }

    /// A drag has still to be saved.
    pub(crate) fn save_is_due(&self) -> bool {
        self.persist_scheduled.load(Ordering::SeqCst)
    }

    /// Puts `looks` in place of the ones that run. The correction and the delay are settings of the lights
    /// and the screen, no part of a look, so the newest of each stays.
    pub(crate) fn take_looks(&self, looks: StoredTuning) {
        self.lock().stored.take_looks(looks);
    }

    /// `StoredTuning::choose`, for the looks the user has now. What is to be saved of them.
    pub(crate) fn choose(
        &self,
        mode: &LightingModeConfig,
        level: Option<f32>,
        was: LightingModeKind,
    ) -> StoredTuning {
        let mut inner = self.lock();
        inner.stored.choose(mode, level, was);
        inner.stored.clone().stamped()
    }

    /// Runs `look` over `users`, which are held elsewhere. `saved` has the delay where the session has none.
    pub(crate) fn play(
        &self,
        users: StoredTuning,
        look: RunLook<'_>,
        saved: Option<&AmbilightPayload>,
    ) {
        let mut inner = self.lock();
        let stored = &mut inner.stored;
        let started = stored
            .effect
            .as_ref()
            .and_then(|effect| effect.started_at_ms);
        stored.take_looks(users);
        stored.level = look.level;
        stored.smoothing = look.smoothing;
        if let Some(solid) = &look.mode.solid {
            stored.solid = Some(solid.clone().said_in_full());
        }
        if let Some(ambilight) = &look.mode.ambilight {
            let mut next = ambilight.clone();
            next.inherit_delay(stored.ambilight.as_ref());
            next.inherit_delay(saved);
            stored.ambilight = Some(next);
        }
        if let Some(effect) = &look.mode.effect {
            stored.effect = Some(normalize_effect(effect.clone()));
        }
        if look.mode.kind == LightingModeKind::Effect {
            let sunrise = stored
                .effect
                .as_mut()
                .filter(|effect| effect.id == EffectId::Sunrise);
            if let Some(sunrise) = sunrise {
                let goes_on = started.filter(|_| !look.begins);
                sunrise.started_at_ms = Some(goes_on.unwrap_or_else(unix_ms_now));
            }
        }
    }

    /// The response of the run alone.
    pub(crate) fn smooth_run(&self, smoothing: LightingSmoothingPreset) {
        let mut inner = self.lock();
        inner.stored.smoothing = Some(smoothing);
        inner.stored.generation += 1;
    }

    /// The running mode already carries the newest payloads.
    pub(crate) fn is_current(&self) -> bool {
        let inner = self.lock();
        inner.applied == Some(inner.stored.generation)
    }

    /// Records a request's payloads as the newest, without applying them,
    /// `brightness` as the user's when the request chose it, and `level` as the
    /// run's; `None` leaves the one that runs.
    pub(crate) fn store(
        &self,
        solid: Option<&SolidColorPayload>,
        ambilight: Option<&AmbilightPayload>,
        effect: Option<&EffectPayload>,
        brightness: Option<f32>,
        level: Option<Option<f32>>,
    ) {
        let mut inner = self.lock();
        let level = level.filter(|level| *level != inner.stored.level);
        if solid.is_none()
            && ambilight.is_none()
            && effect.is_none()
            && brightness.is_none()
            && level.is_none()
        {
            return;
        }
        if let Some(level) = level {
            inner.stored.level = level;
        }
        if let Some(brightness) = brightness {
            inner.stored.brightness = Some(brightness);
        }
        inner.stored.rests_at.take_if(|(kind, _)| match kind {
            LightingModeKind::Off => true,
            LightingModeKind::Solid => solid.is_some(),
            LightingModeKind::Ambilight => ambilight.is_some(),
            LightingModeKind::Effect => effect.is_some(),
        });
        if let Some(solid) = solid {
            let mut next = solid.clone();
            next.inherit_painted(inner.stored.solid.as_ref());
            inner.stored.solid = Some(next);
        }
        if let Some(ambilight) = ambilight {
            let mut next = ambilight.clone();
            next.inherit_delay(inner.stored.ambilight.as_ref());
            inner.stored.ambilight = Some(next);
        }
        if let Some(effect) = effect {
            inner.stored.effect = Some(effect.clone());
        }
        inner.stored.generation += 1;
    }

    /// The saved payloads and brightness where the session has none of its own yet.
    pub(crate) fn fill(&self, saved: LightingModeConfig, brightness: f32) {
        let mut inner = self.lock();
        let stored = &mut inner.stored;
        stored.brightness.get_or_insert(brightness);
        stored.solid = stored.solid.take().or(saved.solid);
        stored.ambilight = stored.ambilight.take().or(saved.ambilight);
        stored.effect = stored.effect.take().or(saved.effect);
        stored.generation += 1;
    }

    /// The user chose Effect while another kind ran: a stored sunrise starts
    /// over now instead of resuming at the brightness it had reached. A launch
    /// restore, a return from away and a settings refresh do not come here.
    /// `saved` is the saved mode's effect, which `payload_for` falls back to
    /// when nothing was stored this session.
    pub(crate) fn restart_sunrise(&self, saved: Option<&EffectPayload>) {
        let mut inner = self.lock();
        if inner.stored.effect.is_none() {
            inner.stored.effect = saved.cloned();
        }
        if let Some(effect) = inner
            .stored
            .effect
            .as_mut()
            .filter(|effect| effect.id == EffectId::Sunrise)
        {
            effect.started_at_ms = Some(unix_ms_now());
            inner.stored.generation += 1;
        }
    }

    /// A retune that names a sunrise without its start (a sender that built the
    /// payload afresh) keeps the one that runs rather than starting over.
    pub(crate) fn inherit_sunrise_start(&self, effect: &mut EffectPayload) {
        if effect.id != EffectId::Sunrise || effect.started_at_ms.is_some() {
            return;
        }
        effect.started_at_ms = self
            .lock()
            .stored
            .effect
            .as_ref()
            .filter(|stored| stored.id == EffectId::Sunrise)
            .and_then(|stored| stored.started_at_ms);
    }

    /// The first Ambilight payload of a session that names no delay takes the saved one. Once one is
    /// stored, its own absent delay means none, so `saved`, which copies the whole state, is not
    /// asked on every step of a drag. Called with no lock held: a save holds the shell state's lock
    /// while it takes this cell's.
    pub(crate) fn recall_delay(
        &self,
        ambilight: &mut AmbilightPayload,
        saved: impl FnOnce() -> Option<AmbilightPayload>,
    ) {
        if ambilight.output_delay_ms.is_none() && self.lock().stored.ambilight.is_none() {
            ambilight.inherit_delay(saved().as_ref());
        }
    }

    /// The delay was set where no payload is sent, so the one stored has it too. With none stored the saved one counts.
    pub(crate) fn keep_delay(&self, delay_ms: u16) {
        let mut inner = self.lock();
        if let Some(ambilight) = inner.stored.ambilight.as_mut() {
            ambilight.output_delay_ms = Some(delay_ms);
            inner.stored.generation += 1;
        }
    }

    /// The same for the painting of the first Solid payload of a session.
    pub(crate) fn recall_painted(
        &self,
        solid: &mut SolidColorPayload,
        saved: impl FnOnce() -> Option<SolidColorPayload>,
    ) {
        if solid.painted.is_none() && self.lock().stored.solid.is_none() {
            solid.inherit_painted(saved().as_ref());
        }
    }

    /// A saved setting the running mode reads changed, so the next transaction
    /// re-applies even when its request names nothing new.
    pub(crate) fn mark_stale(&self) {
        self.lock().applied = None;
    }

    /// How many corrections were retuned so far. Read before a write to the shell state starts, for
    /// `correction_saved` after it.
    pub(crate) fn corrections_retuned(&self) -> u64 {
        self.lock().corrections
    }

    /// A save named the colour correction, so the file is as new as the `covered` corrections
    /// retuned before its write began. One retuned while the file was written is newer still and
    /// waits for a save of its own. A start in flight may have read the file before that and still
    /// owes its lights the retuned one.
    pub(crate) fn correction_saved(&self, covered: u64) {
        let mut inner = self.lock();
        if inner.corrections != covered {
            return;
        }
        if inner.accepting.is_none() && inner.awaiting.is_some() {
            inner.stored.correction_saved = true;
        } else {
            inner.stored.color_correction = None;
        }
    }

    /// Before a transaction's first stop: nothing reaches the outputs again
    /// until it commits. `awaiting` is the kind it is bringing up.
    pub(crate) async fn close(&self, awaiting: Option<LightingModeKind>) {
        let _turn = self.turn.lock().await;
        let mut inner = self.lock();
        inner.accepting = None;
        inner.awaiting = awaiting;
    }

    /// `close` for the blocking mode commands and the quit path.
    pub(crate) fn close_blocking(&self) {
        let _turn = self.turn.blocking_lock();
        let mut inner = self.lock();
        inner.accepting = None;
        inner.awaiting = None;
        inner.applied = None;
    }

    /// Installs what runs now, and applies a tuning that arrived after the
    /// transaction read `applied_generation`, so a drag during a start lands.
    /// `carried` says the transaction's own apply ran. `landed` hears what the store holds and what is
    /// replayed, still in this turn: a retune after it says its own.
    pub(crate) async fn commit(
        &self,
        accepting: Option<Accepting>,
        applied_generation: u64,
        carried: bool,
        landed: impl FnOnce(&StoredTuning, Option<&LightingTuning>),
    ) {
        let turn = Arc::clone(&self.turn).lock_owned().await;
        let (stored, replay) = self.install(accepting, applied_generation, carried);
        landed(&stored, replay.as_ref().map(|(_, tuning)| tuning));
        if let Some((accepting, tuning)) = replay {
            let _ = tauri::async_runtime::spawn_blocking(move || {
                let _turn = turn;
                accepting.apply(&tuning);
            })
            .await;
        }
    }

    /// `commit` for a test pattern's or a preview scene's restore, which runs
    /// outside a transaction on the blocking mode-change queue.
    pub(crate) fn commit_blocking(
        &self,
        accepting: Option<Accepting>,
        applied_generation: u64,
        carried: bool,
    ) {
        let _turn = self.turn.blocking_lock();
        let (_, replay) = self.install(accepting, applied_generation, carried);
        if let Some((accepting, tuning)) = replay {
            accepting.apply(&tuning);
        }
    }

    /// Under the turn: what a commit installs. The store as it leaves it, and the replay it owes.
    fn install(
        &self,
        accepting: Option<Accepting>,
        applied_generation: u64,
        carried: bool,
    ) -> (StoredTuning, Option<(Arc<Accepting>, LightingTuning)>) {
        let mut inner = self.lock();
        inner.awaiting = None;
        inner.accepting = accepting.map(Arc::new);
        if carried {
            inner.applied = Some(inner.stored.generation);
        }
        let moved = inner.stored.generation != applied_generation;
        let owed = inner.owed_solid.take();
        let mut stored = inner.stored.clone();
        if inner.stored.correction_saved {
            inner.stored.color_correction = None;
            inner.stored.correction_saved = false;
        }
        let owes = moved || owed.is_some();
        stored.solid = stored.solid.or(owed);
        let stored = stored.stamped();
        let replay = inner
            .accepting
            .clone()
            .filter(|_| owes)
            .map(|accepting| (accepting, stored.clone().into_tuning()));
        (stored, replay)
    }

    /// Writes the Solid colour once more, for a strip that came back dark; `running` is what runs
    /// where none was ever stored. A transaction holding the outputs does it when it commits, since it
    /// may leave the strip as it was. A write that fails is logged and changes nothing else.
    pub(crate) async fn resend_solid(&self, running: Option<SolidColorPayload>) {
        let running = running.unwrap_or(DEFAULT_SOLID);
        let turn = Arc::clone(&self.turn).lock_owned().await;
        let (accepting, solid) = {
            let mut inner = self.lock();
            let Some(accepting) = inner.accepting.clone() else {
                inner.owed_solid = Some(running);
                return;
            };
            let mut stored = inner.stored.clone();
            stored.solid = stored.solid.or(Some(running));
            (accepting, stored.stamped().solid)
        };
        let _ = tauri::async_runtime::spawn_blocking(move || {
            let _turn = turn;
            accepting.apply(&LightingTuning {
                solid,
                ..LightingTuning::default()
            });
        })
        .await;
    }

    pub(crate) async fn retune(&self, mut tuning: LightingTuning) -> RetuneOutcome {
        let kind = tuning.kind();
        if kind.is_none() && tuning.color_correction.is_none() {
            return RetuneOutcome::NotRunning;
        }
        let brightness = tuning.brightness();
        let turn = Arc::clone(&self.turn).lock_owned().await;
        let (accepting, reaches) = {
            let mut inner = self.lock();
            match kind {
                None => {}
                Some(LightingModeKind::Solid) => {
                    if let Some(solid) = tuning.solid.as_mut() {
                        solid.inherit_painted(inner.stored.solid.as_ref());
                    }
                    inner.stored.solid = tuning.solid.clone();
                }
                Some(LightingModeKind::Effect) => inner.stored.effect = tuning.effect.clone(),
                Some(_) => {
                    if let Some(ambilight) = tuning.ambilight.as_mut() {
                        ambilight.inherit_delay(inner.stored.ambilight.as_ref());
                        if inner.stored.smoothing.is_some() {
                            let response = ambilight.lighting_smoothing_preset;
                            inner.stored.smoothing = response.or(inner.stored.smoothing);
                        }
                    }
                    inner.stored.ambilight = tuning.ambilight.clone();
                }
            }
            if let Some(correction) = &tuning.color_correction {
                inner.stored.color_correction = Some(correction.clone());
                inner.stored.correction_saved = false;
                inner.corrections += 1;
            }
            // The user's brightness moves for a retune that reaches the mode or
            // the one coming up, never for another kind — and with the
            // generation, so a transaction reading the store between the two
            // cannot record this generation at the old brightness.
            let lit = match inner.accepting.as_deref() {
                Some(accepting) => Some(accepting.kind()),
                None => inner.awaiting,
            };
            let reaches = lit.is_some_and(|lit| kind.is_none_or(|kind| kind == lit));
            if reaches {
                match (tuning.scene, brightness) {
                    (Some(scene), _) => inner.stored.level = scene.level(),
                    // Dimming a scene that plays at its own level is this run's, not the user's.
                    (None, Some(brightness)) if inner.stored.level.is_some() => {
                        inner.stored.level = Some(brightness);
                    }
                    (None, Some(brightness)) => {
                        inner.stored.brightness = Some(brightness);
                        inner.lent = None;
                    }
                    (None, None) => {}
                }
                tuning.stamp_brightness(inner.stored.run_brightness());
            }
            inner.stored.generation += 1;
            if kind.is_none() && lit == Some(LightingModeKind::Solid) {
                // A still colour is sent once, so a new correction means sending it again.
                tuning.solid = inner.stored.clone().stamped().solid;
            }
            (inner.accepting.clone(), reaches)
        };
        if !reaches {
            return RetuneOutcome::NotRunning;
        }
        if let Some(accepting) = accepting {
            let applied = tauri::async_runtime::spawn_blocking(move || {
                let _turn = turn;
                accepting.apply(&tuning)
            })
            .await
            .unwrap_or(false);
            if applied {
                let mut inner = self.lock();
                inner.applied = Some(inner.stored.generation);
                return RetuneOutcome::Applied;
            }
            return RetuneOutcome::NotRunning;
        }
        RetuneOutcome::Deferred
    }
}

/// What a retune may reach in the mode now running, read under the runtime
/// lock by a transaction that has just committed. A test pattern and a preview
/// scene are retuned through their own commands, never here.
pub(crate) fn accepting_for_running<R: Runtime>(
    app: &AppHandle<R>,
    hue_output: Arc<HueOutputLive>,
) -> Option<Accepting> {
    let driven = strip_to_drive(app);
    let state = app.state::<LightingRuntimeState>();
    let owner = state.runtime.lock().ok()?;
    if owner.preview.has_the_lights() {
        return None;
    }
    match owner.active_mode.kind {
        LightingModeKind::Off => None,
        LightingModeKind::Ambilight => owner.ambilight_live.clone().map(Accepting::Ambilight),
        LightingModeKind::Effect => match (&owner.effect_live, &owner.ambilight_live) {
            (Some(slot), Some(live)) => Some(Accepting::Effect {
                slot: Arc::clone(slot),
                live: Arc::clone(live),
            }),
            _ => None,
        },
        LightingModeKind::Solid => {
            let targets = owner.active_mode.targets.clone().unwrap_or_default();
            let needs_usb = owner.active_mode.drives_usb();
            // The strip the running Solid wrote, which is the mode's strip of its set rather than
            // the earliest connected; the registry's answer only when it recorded none.
            let plan = owner.strips.mode_plan().cloned().or(driven);
            let own = plan.map(|plan| ActiveStrip::of_mode(plan, &owner.active_mode));
            let strips = own.iter().chain(owner.strips.running_beside());
            Some(Accepting::Solid {
                usb: strips
                    .filter(|_| needs_usb)
                    .map(|strip| solid_output_for(&owner, strip))
                    .collect(),
                hue: targets.iter().any(|t| t == "hue").then_some(hue_output),
                correction: Arc::clone(&owner.correction),
                running: owner.active_mode.solid.clone().unwrap_or(DEFAULT_SOLID),
                lights: (Arc::clone(&state.outputs.driven), owner.source),
            })
        }
    }
}

/// The output of a strip the running Solid writes, carrying the hold its colour is resent by, so a retune
/// repaints the strip and the hold's next resend is the new colour rather than the old one.
pub(super) fn solid_output_for(
    owner: &LightingRuntimeOwner,
    strip: &ActiveStrip,
) -> SolidUsbOutput {
    let hold = owner
        .solid_holds
        .iter()
        .find(|hold| hold.is_on(&strip.plan));
    SolidUsbOutput::for_strip(&owner.output_bridge, strip).with_hold(hold.map(SolidHold::handle))
}

pub(super) fn saved_solid<R: Runtime>(app: &AppHandle<R>) -> Option<SolidColorPayload> {
    shell_state::persisted(app)?.lighting_mode()?.solid
}

/// Apply a brightness or colour change to the running mode without a
/// transition. Waits for nothing but earlier retunes.
#[tauri::command]
pub async fn retune_lighting<R: Runtime>(
    app: AppHandle<R>,
    tuning: LightingTuning,
) -> Result<RetuneLightingResult, String> {
    let state = app.state::<LightingRuntimeState>();
    let mut tuning = tuning;
    if tuning.scene.is_some_and(|scene| !scene.adjusts) {
        if state.outputs.holds_app_light() {
            return Ok(RetuneLightingResult {
                status: if super::outputs::choose_scene_over_app(&app, tuning).await? {
                    retune_status(
                        "RETUNE_APPLIED",
                        "The scene was chosen over an app's light.",
                    )
                } else {
                    retune_status("RETUNE_NOT_RUNNING", "The scene could not start.")
                },
            });
        }
        crate::app_light::hand_choice(&app);
    }
    if let Some(effect) = tuning.effect.as_mut() {
        state.tuning.inherit_sunrise_start(effect);
    }
    if let Some(ambilight) = tuning.ambilight.as_mut() {
        state.tuning.recall_delay(ambilight, || {
            shell_state::persisted(&app).and_then(|saved| saved.ambilight())
        });
    }
    if let Some(solid) = tuning.solid.as_mut() {
        state.tuning.recall_painted(solid, || saved_solid(&app));
    }
    if tuning.scene.is_some() {
        state.tuning.recall_brightness(|| {
            shell_state::persisted(&app).map(|saved| saved.lighting_brightness())
        });
    }
    let mut tuning = tuning.normalized();
    // The correction is a setting: the page that moves it saves it, and nothing here does.
    let chose_a_look = tuning.kind().is_some();
    let outcome = state.tuning.retune(tuning.clone()).await;
    let status = match outcome {
        RetuneOutcome::Applied => {
            let stored = state.tuning.stored();
            if let Some(ambilight) = tuning.ambilight.as_mut() {
                ambilight.inherit_delay(stored.ambilight.as_ref());
            }
            if let Some(solid) = tuning.solid.as_mut() {
                solid.inherit_painted(stored.solid.as_ref());
            }
            tuning.stamp_brightness(stored.run_brightness());
            let sink: Arc<dyn SnapshotSink> = Arc::new(app.clone());
            state.snapshot.publish_coalesced(sink, |snapshot| {
                if chose_a_look && snapshot.mode.kind != LightingModeKind::Off {
                    snapshot.brightness = stored.brightness.unwrap_or(snapshot.brightness);
                    snapshot.mode.level = stored.level;
                }
                tuning.show_in(&mut snapshot.mode);
            });
            if chose_a_look {
                schedule_persist(&app);
            }
            crate::commands::room_feed::refresh(&app);
            retune_status("RETUNE_APPLIED", "The running lighting mode was retuned.")
        }
        RetuneOutcome::Deferred => {
            if chose_a_look {
                schedule_persist(&app);
            }
            retune_status(
                "RETUNE_DEFERRED",
                "Stored; the lighting change in progress applies it when it lands.",
            )
        }
        RetuneOutcome::NotRunning => {
            // Nothing is published, and the tray names what the next start brings.
            crate::tray::follow(&app, &state.snapshot.read());
            retune_status(
                "RETUNE_NOT_RUNNING",
                "Stored for the next start; nothing of that kind is running.",
            )
        }
    };
    Ok(RetuneLightingResult { status })
}

/// One trailing write per settled drag, like the frontend writer it replaces.
fn schedule_persist<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<LightingRuntimeState>();
    if state.tuning.persist_scheduled.swap(true, Ordering::SeqCst) {
        return;
    }
    #[cfg(test)]
    let under_way = super::runtime::one_more_under_way(app);
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("lumasync-retune-persist".into())
        .spawn(move || {
            std::thread::sleep(RETUNE_PERSIST_DEBOUNCE);
            let state = app.state::<LightingRuntimeState>();
            state
                .tuning
                .persist_scheduled
                .store(false, Ordering::SeqCst);
            super::outputs::persist_running_choice(&app);
            #[cfg(test)]
            drop(under_way);
        });
    if let Err(error) = spawned {
        warn!("[retune] persist not scheduled: {error}");
        state
            .tuning
            .persist_scheduled
            .store(false, Ordering::SeqCst);
    }
}
