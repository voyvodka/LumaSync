//! The Off/Solid/Ambilight transition and the mode commands that drive it:
//! `apply_mode_change` under the runtime lock, the turn queue the async
//! commands wait in.

use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use log::{info, warn};
use tauri::{AppHandle, Manager, Runtime};

use super::borrowed::{build_lamp_sink, build_preview_emit_context, LampGate, LampSink};
use super::config::{
    normalize_mode_config, wled_frame_advisory, LightingModeCommandResult, LightingModeConfig,
    LightingModeKind, SavedHardware, WledLiveFrameAdvisory, DEFAULT_EFFECT, DEFAULT_SOLID,
};
use super::config_check;
use super::driven::DrivenLight;
use super::effect_source::worker_ambilight;
use super::effects::EffectDraw;
use super::hydrate::{hydrate_mode_payload, stamp_stand_in};
use super::latency::LatencySink;
use super::live::{retune_ambilight_live, AmbilightLiveSettings, RoomGeometryLive};
use super::outputs::{is_gate_code, note_borrowed, LeftWled};
use super::pacing::{capture_interval_for, StripRate};
use super::runtime::{AmbilightCaptureRequest, LightingRuntimeOwner, LightingRuntimeState};
use super::snapshot;
use super::strip_records::Beside;
use super::strip_set::{strips_from, StripSet, StripSpec};
use super::usb_output::{
    blank_all, mode_led_count, open_all, send_all, uncounted_leds, ActiveStrip, SolidHold,
    SolidUsbOutput, StripNotSent, UsbOutputPlan,
};
use super::worker::{start_ambilight_worker, HostedSpec, WorkerPacing};
use super::SOLID_OUTPUT_ATTEMPTS;
use crate::commands::ambilight_capture::supervised::StartedBy;
use crate::commands::displays::aim_capture;
use crate::commands::hue::frame::HueSolidColor;
use crate::commands::hue::state_store::{HueOutputLive, HueSolidHold, HUE_OUTPUT_CONTEXT_MISSING};
use crate::commands::led_laps::lit_leds;
use crate::commands::led_output::{apply_color_correction_rgb, Late, LedOutputBridge};
use crate::commands::local_outputs::{LocalOutputRegistry, NotStarted};
use crate::commands::on_screen::{EndedBy, OnScreenState};
use crate::commands::runtime_telemetry::{
    watch_capture, RuntimeTelemetryState, SharedRuntimeTelemetry,
};
use crate::commands::shell_state;
use crate::commands::status::CommandStatus;
use crate::commands::test_pattern::{TestPatternConfig, TestPatternLive};
use crate::models::strip_tape::StripTape;

pub(super) fn command_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus {
        code: code.to_string(),
        message: message.to_string(),
        details,
    }
}

fn make_result(mode: LightingModeConfig, status: CommandStatus) -> LightingModeCommandResult {
    LightingModeCommandResult {
        active: mode.kind != LightingModeKind::Off,
        mode,
        status,
        wled_advisory: None,
    }
}

fn push_trace(trace: &mut Option<&mut Vec<&'static str>>, step: &'static str) {
    if let Some(events) = trace.as_mut() {
        events.push(step);
    }
}

/// The strips a run drives beside the mode's own, whatever its kind, from the set the apply planned with:
/// never for a preview scene, a latency run or a test pattern that names no strips (`borrowed`), which are
/// the mode's strip's alone.
fn planned_extras(
    strips: &StripSet,
    next: &LightingModeConfig,
    plan: Option<&UsbOutputPlan>,
    borrowed: bool,
) -> Vec<ActiveStrip> {
    let fans_out =
        next.kind != LightingModeKind::Off && (!borrowed || strips.named) && plan.is_some();
    if !fans_out {
        return Vec::new();
    }
    strips
        .fan_out()
        .others
        .iter()
        .filter_map(|&index| {
            let strip = &strips.driven[index];
            let setup = strip.saved.as_ref()?;
            let layout = setup.usable_layout().cloned();
            // A test's picture has nothing for a strip nobody has laid out.
            if borrowed && layout.is_none() {
                return None;
            }
            let uncounted = || usize::from(uncounted_leds(&strip.output));
            let lit = |layout| lit_leds(layout, setup.hardware.tape);
            let leds = layout.as_ref().map_or_else(uncounted, lit);
            Some(ActiveStrip {
                id: strip.strip_id.clone(),
                plan: strip.output.clone(),
                led_count: leds,
                layout,
                wire: setup.wire(),
                color_order: setup.color_order,
            })
        })
        .collect()
}

/// The outputs of the strips that started.
fn outputs_of_the_run(mode_strip: Option<&ActiveStrip>, beside: &[Beside]) -> Vec<UsbOutputPlan> {
    let started = beside.iter().filter(|beside| beside.refusal.is_none());
    let strips = mode_strip
        .into_iter()
        .chain(started.map(|beside| &beside.strip));
    strips.map(|strip| strip.plan.clone()).collect()
}

/// Paints the strips that are not `keep` black for as long as a run that names its own has the lights. A strip
/// on a cable stays as it was painted; a WLED device has to be told again and again, or its own light comes up.
fn keep_others_dark(owner: &mut LightingRuntimeOwner, keep: &[UsbOutputPlan]) {
    for device in owner.strips.hold_others(&owner.output_bridge, keep) {
        let output = SolidUsbOutput::for_strip(&owner.output_bridge, &device);
        match SolidHold::dark(&output) {
            Ok(hold) => owner.solid_holds.push(hold),
            Err(reason) => warn!(
                "[apply_mode_change] {:?} is not kept black — {reason}",
                device.plan
            ),
        }
    }
}

/// A strip that hung at its start is no part of the run, so nothing else would close its port, and the next
/// try has to open it anew.
fn close_late_ports(
    bridge: &LedOutputBridge,
    strips: &[ActiveStrip],
    sent: &[Result<(), StripNotSent>],
) {
    let late = strips.iter().zip(sent).filter_map(|(strip, sent)| {
        let is_late = sent.as_ref().is_err_and(|failure| failure.late != Late::No);
        match &strip.plan {
            UsbOutputPlan::Serial(port) if is_late => Some(port.as_str()),
            _ => None,
        }
    });
    let late: Vec<&str> = late.collect();
    if !late.is_empty() {
        bridge.disconnect_sessions(&late);
    }
}

/// The running mode writes the strips an apply of it on `strips` would: the same one for itself,
/// and the same ones beside it with the same setup. A mode that drives none reads none. Solid lays its colours out
/// by the strips' ids, so there each has to be the light it was: of two rows on one port the first can be forgotten.
pub(super) fn drives_strips_of(owner: &LightingRuntimeOwner, strips: &StripSet) -> bool {
    let Some(running) = owner.strips.mode_plan() else {
        return true;
    };
    let borrowed = owner.preview.has_the_lights();
    let beside = planned_extras(strips, &owner.active_mode, Some(running), borrowed);
    let is_painted_by_the_same = || {
        let asked = owner.strips.asked_beside().map(|strip| &strip.id);
        owner.active_mode.strip_id == strips.payload_id()
            && beside.iter().map(|strip| &strip.id).eq(asked)
    };
    strips.primary() == Some(running)
        && beside.iter().eq(owner.strips.asked_beside())
        && (owner.active_mode.kind != LightingModeKind::Solid || is_painted_by_the_same())
}

/// What a running worker was built from: a change to any of it restarts the worker. Destructured
/// with no `..`, so a new field does not compile until it is placed.
pub(super) fn worker_identity(mode: &LightingModeConfig) -> impl PartialEq + '_ {
    let LightingModeConfig {
        kind,
        targets,
        // The capture under the worker moves to another display by itself.
        display_id: _,
        // Each is read only when the encoder is built, so retuning atomics ignores them.
        led_calibration,
        firmware_profile,
        chip_type,
        saved_hardware,
        // Written into the running worker's live settings.
        ambilight: _,
        effect: _,
        // The worker re-reads it from `room_geometry_live`; here it would restart per drag commit.
        room_geometry: _,
        // The worker re-reads it from `ambilight_live` every frame, and a restart would re-open
        // capture for what is a byte shuffle.
        color_order: _,
        // The worker re-reads it when its cell moves: a tint cannot be judged through restarts.
        color_correction: _,
        // No worker reads them; the payload carries the level already.
        solid: _,
        level: _,
        // Such a light comes and goes under the running worker: the first one that is switched on, and the
        // last one off, restarts nothing.
        with_lights: _,
        // Said by the layout that is not there.
        unplaced: _,
        // Solid alone reads it, which has no worker.
        strip_id: _,
    } = mode;
    // Only a mode that drives the strip reads its hardware: a strip plugged in beside a mode on Hue
    // alone must not restart it. The speed is the one sent at, not the one saved.
    let hardware = mode.drives_usb().then(|| {
        let SavedHardware {
            // The speed that is sent at is.
            serial_baud: _,
            white_tone,
            tape,
        } = *saved_hardware;
        (mode.serial_baud(), white_tone, tape)
    });
    (
        kind,
        targets,
        led_calibration,
        firmware_profile,
        chip_type,
        hardware,
    )
}

/// A worker kind's start, as a literal per kind so the contract verifier finds each code.
fn worker_started(kind: LightingModeKind) -> CommandStatus {
    match kind {
        LightingModeKind::Effect => command_status(
            "EFFECT_MODE_STARTED",
            "Effect runtime started with frame output pipeline.",
            None,
        ),
        _ => command_status(
            "AMBILIGHT_MODE_STARTED",
            "Ambilight runtime started with frame output pipeline.",
            None,
        ),
    }
}

/// The device gate's answer: the mode names a strip and none is connected.
pub(super) fn no_device_status() -> CommandStatus {
    command_status(
        "DEVICE_NOT_CONNECTED",
        "Cannot apply lighting mode while device is disconnected.",
        Some("Connect a supported serial controller before changing mode.".to_string()),
    )
}

pub(super) fn worker_start_failed(
    kind: LightingModeKind,
    details: Option<String>,
) -> CommandStatus {
    match kind {
        LightingModeKind::Effect => command_status(
            "EFFECT_MODE_START_FAILED",
            "Effect runtime could not start.",
            details,
        ),
        _ => command_status(
            "AMBILIGHT_MODE_START_FAILED",
            "Ambilight runtime could not start.",
            details,
        ),
    }
}

pub(super) fn stop_previous(
    owner: &mut LightingRuntimeOwner,
    trace: &mut Option<&mut Vec<&'static str>>,
) {
    push_trace(trace, "stop_previous");
    let t0 = std::time::Instant::now();
    owner.source += 1;
    // First: whatever the next mode writes must not be followed by a resend.
    owner.solid_holds.clear();
    owner.hue_solid_hold = None;
    owner.preview.scene_worker = false;
    owner.preview.latency_worker = false;
    // The test ends with its worker, whether or not the next mode starts.
    owner.preview.active_test_pattern = None;
    owner.preview.pattern_live = None;
    owner.ambilight_live = None;
    owner.room_geometry_live = None;
    owner.effect_live = None;
    let had_worker = owner.worker.is_some();
    if let Some(worker) = owner.worker.take() {
        worker.stop();
    }
    owner.hosted.clear();
    // Do NOT close the cached serial port handle here — reopening the port
    // toggles DTR and resets the MCU before the packet lands. See
    // docs/architecture/device-output.md (DTR reset).
    // `strips` is deliberately kept: it is the only record of which ports
    // hold a cached session, and `release_others` needs it after this stop
    // to release those the next mode no longer uses.
    let total_ms = t0.elapsed().as_millis();
    info!(
        "[stop_previous] completed in {total_ms}ms had_worker={had_worker} last_ports={:?} (cached serial sessions preserved to avoid DTR-reset cycle)",
        owner.strips.held_ports()
    );
}

/// Everything one mode apply depends on besides what runs. It has no `Default`, so a caller that
/// leaves something out does not compile, rather than inheriting it from the apply before.
pub(super) struct ApplyRequest {
    pub(super) mode: LightingModeConfig,
    /// The connected outputs with their saved setups; `primary` is what the "usb" channel writes.
    pub(super) strips: StripSet,
    /// A light with a thread of its own is switched on, whatever the mode's targets. Said here for every
    /// mode, since a mode that is built for its return after a test knows nothing of it.
    pub(super) lights_on: bool,
    /// Every light with a thread of its own, on or off: the worker is started for all of them, so that a
    /// switch restarts none.
    pub(super) lights: Vec<DrivenLight>,
    /// The Hue runtime's live slot, whatever the mode's targets.
    pub(super) hue_output: Option<Arc<HueOutputLive>>,
    /// For a mode already running on Hue: a reconnecting stream does not refuse the strip its new
    /// settings.
    pub(super) waive_hue_gate: bool,
    /// The user chose the running mode or its display again: a capture that stopped is asked for at
    /// once and a worker that panicked starts afresh, where every other apply keeps it as it is.
    pub(super) restart_dead_worker: bool,
    /// Who wants the capture this apply may open, which decides what a failure of it does.
    pub(super) started_by: StartedBy,
    /// `Some` runs the synthetic source in place of capture, and past the device and Hue gates.
    pub(super) test_pattern: Option<TestPatternConfig>,
    /// The tape an unsaved draft says the test's own strip is, in place of the saved one. Not in the mode's
    /// `saved_hardware`, which every hydration stamps from the file.
    pub(super) test_tape: Option<StripTape>,
    pub(super) preview_scene: bool,
    /// Where the latency scene's measurement goes.
    pub(super) latency_sink: Option<LatencySink>,
    pub(super) telemetry: SharedRuntimeTelemetry,
    pub(super) lamp_sink: Option<LampSink>,
    /// The session's `lamp_gate` flag. Cloned into each worker so an overlay
    /// opened *after* the worker starts turns the feed on without a restart.
    pub(super) preview_gate: Option<Arc<LampGate>>,
}

impl ApplyRequest {
    /// Off, which reads none of the rest.
    pub(super) fn off() -> Self {
        Self {
            mode: LightingModeConfig::default(),
            strips: StripSet::default(),
            lights_on: false,
            lights: Vec::new(),
            hue_output: None,
            waive_hue_gate: false,
            restart_dead_worker: false,
            started_by: StartedBy::Press,
            test_pattern: None,
            test_tape: None,
            preview_scene: false,
            latency_sink: None,
            telemetry: SharedRuntimeTelemetry::default(),
            lamp_sink: None,
            preview_gate: None,
        }
    }
}

/// What the state machine's own tests ask for: a mode on one output, and nothing else.
#[cfg(test)]
impl ApplyRequest {
    pub(super) fn unconnected(mode: LightingModeConfig) -> Self {
        Self {
            mode,
            ..Self::off()
        }
    }

    pub(super) fn on_port(mode: LightingModeConfig, port: &str) -> Self {
        Self::on(mode, UsbOutputPlan::Serial(port.to_string()))
    }

    pub(super) fn on(mode: LightingModeConfig, output: UsbOutputPlan) -> Self {
        Self {
            strips: super::strip_set::resolve_strips(&[], vec![output]),
            ..Self::unconnected(mode)
        }
    }
}

pub(super) fn apply_mode_change(
    owner: &mut LightingRuntimeOwner,
    request: ApplyRequest,
) -> LightingModeCommandResult {
    apply_mode_change_traced(owner, request, None)
}

/// Wraps the mode change so the WLED length advisory is derived once, from the
/// mode that actually took effect. Attaching it per success branch would mean
/// every future branch has to remember to, and the ones that refuse a change
/// must not carry it at all.
pub(super) fn apply_mode_change_traced(
    owner: &mut LightingRuntimeOwner,
    request: ApplyRequest,
    trace: Option<&mut Vec<&'static str>>,
) -> LightingModeCommandResult {
    let wled_sink = match request.strips.primary() {
        Some(UsbOutputPlan::Wled(config)) => Some(*config),
        _ => None,
    };
    let mut result = apply_mode_change_inner(owner, request, trace);
    result.wled_advisory = match wled_sink {
        Some(sink) => wled_frame_advisory(&result.mode, Some(&sink)),
        None => advisory_beside(owner, &result.mode),
    };
    result
}

/// The same for a device that runs beside the mode's strip, by the layout and the length that one has of its
/// own.
fn advisory_beside(
    owner: &LightingRuntimeOwner,
    mode: &LightingModeConfig,
) -> Option<WledLiveFrameAdvisory> {
    owner.strips.running_beside().find_map(|strip| {
        let UsbOutputPlan::Wled(sink) = &strip.plan else {
            return None;
        };
        let of_its_own = LightingModeConfig {
            led_calibration: strip.layout.clone(),
            saved_hardware: SavedHardware {
                tape: strip.wire.tape,
                ..mode.saved_hardware
            },
            ..mode.clone()
        };
        wled_frame_advisory(&of_its_own, Some(sink))
    })
}

fn apply_mode_change_inner(
    owner: &mut LightingRuntimeOwner,
    request: ApplyRequest,
    trace: Option<&mut Vec<&'static str>>,
) -> LightingModeCommandResult {
    let ApplyRequest {
        mode,
        strips,
        lights_on,
        lights,
        hue_output,
        waive_hue_gate,
        restart_dead_worker,
        started_by,
        test_pattern,
        test_tape,
        preview_scene,
        latency_sink,
        telemetry,
        lamp_sink,
        preview_gate,
    } = request;
    let mut normalized_next = normalize_mode_config(mode);
    if let Some(tape) = test_tape {
        normalized_next.saved_hardware.tape = tape.light_part();
    }
    normalized_next.with_lights |= lights_on && normalized_next.kind != LightingModeKind::Off;
    let correction = normalized_next.color_correction.clone().unwrap_or_default();

    // Universal calibration diagnostic — dump the led_calibration shape
    // visible to apply_mode_change for both Solid and Ambilight. The
    // frontend hydration path ought to stamp this, but a v1.5 hardware
    // bug surfaced as `led_count=1` on the wire despite a 59-LED
    // calibration sitting on disk. Logging here makes the live drag
    // session show whether the payload is actually carrying the
    // calibration into apply_mode_change or whether something between
    // frontend and the runtime is dropping it.
    info!(
        "[apply_mode_change] kind={:?} led_calibration_total_leds={} targets={:?} strips {}",
        normalized_next.kind,
        normalized_next
            .led_calibration
            .as_ref()
            .map(|c| c.total_leds as i32)
            .unwrap_or(-1),
        normalized_next.targets,
        strips.summary(),
    );

    // Checked under the runtime lock, which the quit's own stop also takes: a
    // start ordered after that stop is refused here, before `stop_previous`,
    // and one ordered before it is stopped by it. Off still runs.
    if normalized_next.kind != LightingModeKind::Off && owner.closing.load(Ordering::SeqCst) {
        warn!("[apply_mode_change] refused — the app is shutting down");
        return make_result(
            owner.active_mode.clone(),
            command_status(
                "LIGHTING_MODE_SHUTTING_DOWN",
                "The app is shutting down; the lighting mode was not changed.",
                None,
            ),
        );
    }

    // Refused before anything is read off it or torn down, like the gates below.
    if normalized_next.kind != LightingModeKind::Off {
        if let Err(reason) = config_check::check_mode_config(&normalized_next) {
            warn!("[apply_mode_change] refused — {reason}");
            return make_result(
                owner.active_mode.clone(),
                command_status(
                    "LIGHTING_MODE_INVALID_CONFIG",
                    "The lighting settings are not valid; the lighting mode was not changed.",
                    Some(reason),
                ),
            );
        }
    }

    let requested_targets = normalized_next.targets.clone().unwrap_or_default();
    let needs_usb = normalized_next.drives_usb();
    let needs_hue = requested_targets.iter().any(|t| t == "hue");
    // The caller hands over the Hue runtime's live slot whatever the targets.
    // A worker given it while not targeting Hue would sample and send Hue every
    // frame, and follow the stream into every reconnect — so only a mode that
    // names Hue gets it. See docs/architecture/hue.md.
    let hue_output = hue_output.filter(|_| needs_hue);
    let hue_context = hue_output.as_ref().and_then(|live| live.current());
    // A synthetic test request (LED Setup) bypasses the device/Hue
    // gates so it can run with no sink.
    let is_test = test_pattern.is_some();

    // Resolve the "usb" channel once. A serial plan needs a port that is
    // connected now: a name alone was never admitted by a connect,
    // and opening it would bypass the allowlist. The set holds connected
    // outputs only. See docs/architecture/device-output.md.
    let usb_plan: Option<UsbOutputPlan> = strips.primary().cloned();
    let usb_available = usb_plan.is_some();

    // USB gate: only applies when USB is a required target.
    if normalized_next.kind != LightingModeKind::Off && needs_usb && !usb_available && !is_test {
        log::warn!(
            "[apply_mode_change] gated DEVICE_NOT_CONNECTED — kind={:?} requested_targets={:?}",
            normalized_next.kind,
            requested_targets,
        );
        return make_result(owner.active_mode.clone(), no_device_status());
    }

    // Hue gate: when Hue target requested, Hue output context must be available.
    if normalized_next.kind != LightingModeKind::Off
        && needs_hue
        && hue_context.is_none()
        && !is_test
        && !waive_hue_gate
    {
        return make_result(
            owner.active_mode.clone(),
            command_status(
                "HUE_NOT_READY",
                "Hue streaming is not available. Ensure bridge is paired and entertainment area is selected.",
                Some("HUE_RUNTIME_GATE_FAILED".to_string()),
            ),
        );
    }

    let mut trace = trace;

    let painted = owner.preview.pattern_live.as_ref();
    let painted = painted.filter(|_| owner.preview.test_goes_on).map(|live| {
        let live = live.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        live.kind.clone()
    });
    let test_pattern = test_pattern.map(|next| TestPatternConfig {
        kind: painted.unwrap_or_else(|| next.kind.clone()),
        ..next
    });

    // A running test retunes in place too: its pattern and speed sit in a cell the
    // frame source re-reads each frame, so only the frame geometry forces a rebuild.
    // Without it every colour commit was a full worker teardown.
    let preview_retune = match (
        test_pattern.as_ref(),
        owner.preview.active_test_pattern.as_ref(),
    ) {
        (None, None) => true,
        (Some(next), Some(current)) => {
            owner.preview.pattern_live.is_some() && next.display_aspect == current.display_aspect
        }
        // Live→test needs a synthetic source built; test→live needs the real one back.
        _ => false,
    };

    // Fast path: ambilight already running and only settings changed (brightness,
    // black border detection, smoothing alpha) — update live atomics in-place
    // without stopping the worker or recreating SCStream.
    // The output the next worker would write to; a retune keeps the running one only when it matches.
    let next_usb_plan = usb_plan.clone().filter(|_| needs_usb);
    // The strips the next run would drive beside the mode's; a retune keeps the running worker
    // only when they are the ones it was asked for, in the same order.
    let named_test = is_test && strips.named;
    let borrowed = is_test || preview_scene || latency_sink.is_some();
    let next_extras = planned_extras(&strips, &normalized_next, next_usb_plan.as_ref(), borrowed);
    let worker_kind = matches!(
        normalized_next.kind,
        LightingModeKind::Ambilight | LightingModeKind::Effect
    );
    if worker_kind
        && worker_identity(&normalized_next) == worker_identity(&owner.active_mode)
        && owner
            .worker
            .as_ref()
            .is_some_and(|worker| !(restart_dead_worker && worker.dead()) || worker.retry_capture())
        && next_usb_plan.as_ref() == owner.strips.mode_plan()
        && next_extras.iter().eq(owner.strips.asked_beside())
        && owner.draws_for(&lights)
        && preview_retune
        && preview_scene == owner.preview.scene_worker
        && latency_sink.is_some() == owner.preview.latency_worker
    {
        if let Some(live) = &owner.ambilight_live {
            let effect = normalized_next.effect.clone();
            let cfg = worker_ambilight(effect.as_ref(), normalized_next.ambilight.as_ref());
            retune_ambilight_live(live, &cfg);
            if let (Some(effect), Some(slot)) = (effect, owner.effect_live.as_ref()) {
                *slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = effect;
            }
            // Unconditional: the atomic is the worker's only copy, so it must
            // follow every apply, including one that returns to the default.
            live.store_color_order(normalized_next.color_order.unwrap_or_default());
            if owner.correction.publish_changed(&correction) {
                info!("[ambilight-live-update] colour correction updated");
            }
            if normalized_next.room_geometry != owner.active_mode.room_geometry {
                if let Some(cell) = &owner.room_geometry_live {
                    log::info!(
                        "[ambilight-live-update] room geometry {}",
                        if normalized_next.room_geometry.is_some() {
                            "updated"
                        } else {
                            "cleared"
                        }
                    );
                    cell.publish(normalized_next.room_geometry.clone());
                }
            }
            owner.active_mode = normalized_next;
            if let Some(next) = test_pattern {
                if let Some(slot) = owner.preview.pattern_live.as_ref() {
                    let mut cell = slot.lock().unwrap_or_else(|err| err.into_inner());
                    *cell = TestPatternLive::from_config(&next);
                }
                owner.preview.active_test_pattern = Some(next);
            }
            let status = if owner.active_mode.kind == LightingModeKind::Effect {
                command_status(
                    "EFFECT_MODE_UPDATED",
                    "Effect settings updated in running worker.",
                    None,
                )
            } else {
                command_status(
                    "AMBILIGHT_MODE_UPDATED",
                    "Ambilight settings updated in running worker.",
                    None,
                )
            };
            return make_result(owner.active_mode.clone(), status);
        }
    }

    owner.strips.begin_apply(
        owner.active_mode.kind != LightingModeKind::Off,
        normalized_next.kind != LightingModeKind::Off,
    );
    let continues_a_test = owner.preview.active_test_pattern.is_some();
    stop_previous(owner, &mut trace);
    if normalized_next.kind != LightingModeKind::Off {
        // After the stop, so the run that ends never shows it.
        owner.correction.publish_changed(&correction);
    }

    match normalized_next.kind {
        LightingModeKind::Off => {
            owner.active_mode = LightingModeConfig::default();
            make_result(
                owner.active_mode.clone(),
                command_status("LIGHTING_MODE_STOPPED", "Lighting runtime stopped.", None),
            )
        }
        LightingModeKind::Solid => {
            push_trace(&mut trace, "start_solid");
            let payload = normalized_next.solid.clone().unwrap_or(DEFAULT_SOLID);

            // USB solid output (only if USB target requested and a sink -- serial
            // or WLED -- is available)
            if needs_usb {
                let Some(plan) = usb_plan.clone() else {
                    owner.active_mode = LightingModeConfig::default();
                    return make_result(
                        owner.active_mode.clone(),
                        command_status(
                            "SOLID_MODE_APPLY_FAILED",
                            "Solid mode payload could not be applied.",
                            Some("LED_OUTPUT_PORT_UNAVAILABLE".to_string()),
                        ),
                    );
                };

                SOLID_OUTPUT_ATTEMPTS.fetch_add(1, Ordering::SeqCst);

                log::info!(
                    "[apply_mode_change] solid led_calibration={}",
                    normalized_next
                        .led_calibration
                        .as_ref()
                        .map(|c| format!("Some(total_leds={})", c.total_leds))
                        .unwrap_or_else(|| "None".to_string())
                );
                // The mode's own strip first, then every strip beside it.
                let strips: Vec<ActiveStrip> =
                    std::iter::once(ActiveStrip::of_mode(plan.clone(), &normalized_next))
                        .chain(next_extras)
                        .collect();
                let outputs: Vec<SolidUsbOutput> = strips
                    .iter()
                    .map(|strip| SolidUsbOutput::for_strip(&owner.output_bridge, strip))
                    .collect();
                let solid_led_count = strips[0].led_count;

                // Diagnostic: dump the post-correction RGB triplet that
                // actually goes onto the wire. Useful when investigating
                // "LED #0 is dark even though I picked a bright colour" —
                // exposes brightness clamps, gamma surprises, kelvin tints,
                // and saturation math without firing up a USB sniffer.
                let (corrected_r, corrected_g, corrected_b) =
                    apply_color_correction_rgb((payload.r, payload.g, payload.b), &correction);
                let brightness_byte = (payload.brightness.clamp(0.0, 1.0) * 255.0).floor() as u8;

                // A device is told its colour again from the first frame on, not once the cables have theirs: one
                // that is opened for it takes seconds, and the device goes back to its own light in less.
                let hold = |strip: &ActiveStrip, output: &SolidUsbOutput| {
                    let hold = SolidHold::start(output, correction.clone(), &payload);
                    hold.map_err(|reason| warn!(
                        "[apply_mode_change] the solid colour is not resent on {:?}, and goes when the strip's own timeout ends — {reason}",
                        strip.plan
                    )).ok()
                };
                let is_wled = |strip: &ActiveStrip| matches!(strip.plan, UsbOutputPlan::Wled(_));
                let mut holds: Vec<Option<SolidHold>> = strips
                    .iter()
                    .zip(&outputs)
                    .map(|(strip, output)| is_wled(strip).then(|| hold(strip, output)).flatten())
                    .collect();
                let sent = send_all(&outputs, &payload, &correction);
                close_late_ports(&owner.output_bridge, &strips, &sent);
                if let Err(failure) = &sent[0] {
                    let reason = failure.reason.clone();
                    // Ahead of the black frame that takes the colour back.
                    holds.clear();
                    warn!(
                        "[apply_mode_change] solid USB send FAILED — sink={plan:?} led_count={solid_led_count} reason={reason}"
                    );
                    let lit = strips.into_iter().zip(&sent);
                    let lit = lit.filter(|(_, sent)| sent.is_ok()).map(|(strip, _)| strip);
                    owner.strips.take_back(&owner.output_bridge, lit.collect());
                    owner.active_mode = LightingModeConfig::default();
                    return make_result(
                        owner.active_mode.clone(),
                        command_status(
                            "SOLID_MODE_APPLY_FAILED",
                            "Solid mode payload could not be applied.",
                            Some(reason),
                        ),
                    );
                }

                info!(
                    "[apply_mode_change] solid USB frame sent — sink={plan:?} led_count={solid_led_count} brightness_byte={brightness_byte} input=({}, {}, {}) corrected=({corrected_r}, {corrected_g}, {corrected_b})",
                    payload.r,
                    payload.g,
                    payload.b,
                );

                let mut run = Vec::new();
                let started = strips.into_iter().zip(&outputs).zip(holds);
                for (((strip, output), held), sent) in started.zip(sent) {
                    let refusal = sent.err().map(|failure| failure.reason);
                    if let Some(reason) = &refusal {
                        warn!(
                            "[apply_mode_change] {:?} left out — its colour did not go out: {reason}",
                            strip.plan
                        );
                    } else {
                        let held = if is_wled(&strip) {
                            held
                        } else {
                            hold(&strip, output)
                        };
                        owner.solid_holds.extend(held);
                        // For an Off, if this start breaks off before `started`.
                        owner.strips.opened(&strip);
                    }
                    run.push(Beside { strip, refusal });
                }
                let mode_strip = run.remove(0).strip;
                // A strip the run before drove and this one does not is blanked and let go here, rather
                // than left on its last frame.
                let kept = outputs_of_the_run(Some(&mode_strip), &run);
                owner.strips.release_others(&owner.output_bridge, &kept);
                owner.strips.started(Some(mode_strip), run);
            }

            // Hue solid output (if hue target requested and context available)
            let mut hue_skip_reason: Option<String> = None;
            if needs_hue {
                let sent = match hue_output.as_ref() {
                    Some(live) => {
                        owner.hue_solid_hold = Some(HueSolidHold::over(live));
                        live.hold_solid(HueSolidColor::of(&payload, &correction))
                    }
                    None => Err(HUE_OUTPUT_CONTEXT_MISSING),
                };
                // A missing context is only reachable on the test path
                // and a settings refresh during a reconnect; the Hue gate above
                // rejects one for every other real mode.
                if let Err(reason) = sent {
                    warn!("[apply_mode_change] solid Hue send SKIPPED — reason={reason}");
                    hue_skip_reason = Some(reason.to_string());
                }
            }

            owner.active_mode = normalized_next;
            let status = match hue_skip_reason {
                Some(reason) => command_status(
                    "SOLID_MODE_HUE_OUTPUT_SKIPPED",
                    "Solid mode applied, but the Hue output was skipped.",
                    Some(reason),
                ),
                None => command_status(
                    "SOLID_MODE_APPLIED",
                    "Solid mode applied successfully.",
                    None,
                ),
            };
            make_result(owner.active_mode.clone(), status)
        }
        LightingModeKind::Ambilight | LightingModeKind::Effect => {
            push_trace(&mut trace, "start_ambilight");
            let worker_kind = normalized_next.kind;
            // An effect draws its frames; nothing is captured.
            let effect = (normalized_next.kind == LightingModeKind::Effect)
                .then(|| normalized_next.effect.clone().unwrap_or(DEFAULT_EFFECT));
            let effect_live = effect.clone().map(|effect| Arc::new(Mutex::new(effect)));

            let test_pattern = test_pattern.filter(|_| effect.is_none());

            let ambilight_cfg =
                worker_ambilight(effect.as_ref(), normalized_next.ambilight.as_ref());
            let live_settings =
                AmbilightLiveSettings::for_payload(&ambilight_cfg, Arc::clone(&owner.correction));
            live_settings.store_color_order(normalized_next.color_order.unwrap_or_default());

            info!("[apply_mode_change] starting ambilight — needs_usb={needs_usb} needs_hue={needs_hue} hue_output={}", hue_context.is_some());

            // Fresh per worker: the old cell belongs to the source being torn
            // down, and handing it on would let a stale write reach it.
            let pattern_live = test_pattern
                .as_ref()
                .map(|cfg| Arc::new(Mutex::new(TestPatternLive::from_config(cfg))));

            let mode_rate = usb_plan.as_ref().filter(|_| needs_usb).map(|plan| {
                StripRate::of(
                    plan,
                    mode_led_count(&normalized_next, plan),
                    normalized_next.wire(),
                )
            });
            let strip_rates: Vec<StripRate> = mode_rate
                .into_iter()
                .chain(next_extras.iter().map(|record| {
                    StripRate::of(
                        &record.plan,
                        u16::try_from(record.led_count).unwrap_or(u16::MAX),
                        record.wire,
                    )
                }))
                .collect();
            let capture_interval = capture_interval_for(&strip_rates);
            let frame_source = {
                let req = AmbilightCaptureRequest {
                    target: Arc::clone(&owner.capture_target),
                    started_by,
                    watch: Arc::clone(&owner.capture_watch),
                    led_calibration: normalized_next.led_calibration.clone(),
                    tape: normalized_next.wire().tape,
                    test_pattern: test_pattern.clone(),
                    pattern_phase: Some(Arc::clone(&owner.preview.pattern_phase)),
                    pattern_live: pattern_live.clone(),
                    frame_interval: capture_interval,
                    effect: effect_live.clone(),
                };
                match (owner.frame_source_factory)(req) {
                    Ok(source) => {
                        info!("[apply_mode_change] frame_source created OK");
                        source
                    }
                    Err(reason) => {
                        warn!(
                            "[apply_mode_change] frame_source FAILED: {}",
                            reason.as_reason()
                        );
                        owner.active_mode = LightingModeConfig::default();
                        return make_result(
                            owner.active_mode.clone(),
                            worker_start_failed(worker_kind, Some(reason.as_reason())),
                        );
                    }
                }
            };

            // Resolve the sink for the worker: only pass one if USB is a required target
            let usb_plan_for_worker: Option<UsbOutputPlan> = if needs_usb {
                match usb_plan.clone() {
                    Some(plan) => Some(plan),
                    // A synthetic test runs preview-only (no
                    // USB sink) when no device is connected — no gate.
                    None if is_test => None,
                    None => {
                        owner.active_mode = LightingModeConfig::default();
                        return make_result(
                            owner.active_mode.clone(),
                            worker_start_failed(
                                worker_kind,
                                Some("LED_OUTPUT_PORT_UNAVAILABLE".to_string()),
                            ),
                        );
                    }
                }
            } else {
                None
            };

            // An effect and a test draw their picture, so there is no capture to tell of.
            watch_capture(
                &telemetry,
                (effect.is_none() && !is_test).then(|| Arc::clone(&owner.capture_watch)),
            );
            let preview_ctx = build_preview_emit_context(preview_gate)
                .map(|ctx| ctx.with_room(Arc::clone(&owner.room)));
            let room_geometry_live = RoomGeometryLive::new(normalized_next.room_geometry.clone());

            // The mode's own strip first. The capture is on its way to its first frame meanwhile.
            let mode_strip = usb_plan_for_worker
                .clone()
                .map(|plan| ActiveStrip::of_mode(plan, &normalized_next));
            let run: Vec<ActiveStrip> = mode_strip.iter().cloned().chain(next_extras).collect();
            let opened = open_all(&owner.output_bridge, &run);
            close_late_ports(&owner.output_bridge, &run, &opened);
            let mut beside: Vec<Beside> = Vec::with_capacity(run.len());
            for (strip, opened) in run.into_iter().zip(opened) {
                let refusal = opened.err().map(|failure| failure.reason);
                match &refusal {
                    Some(reason) => warn!(
                        "[apply_mode_change] {:?} did not open: {reason}",
                        strip.plan
                    ),
                    None => owner.strips.opened(&strip),
                }
                beside.push(Beside { strip, refusal });
            }
            if mode_strip.is_some() {
                if let Some(reason) = beside.remove(0).refusal {
                    owner.active_mode = LightingModeConfig::default();
                    return make_result(
                        owner.active_mode.clone(),
                        worker_start_failed(worker_kind, Some(reason)),
                    );
                }
            }

            // The mode's strip first — the one the "usb" channel drives, or a layout sampled for
            // a test with no output — then every strip beside it that opened.
            let mut strips = vec![StripSpec {
                id: normalized_next.strip_id.clone(),
                plan: usb_plan_for_worker.clone(),
                layout: normalized_next.led_calibration.clone(),
                wire: normalized_next.wire(),
                correction: correction.clone(),
                color_order: None,
            }];
            let there = beside.iter().filter(|beside| beside.refusal.is_none());
            strips.extend(there.map(|beside| beside.strip.spec(correction.clone())));
            let source = owner.source;
            let hosted: Vec<HostedSpec> = lights
                .into_iter()
                .map(|light| light.for_worker(source))
                .collect();
            let pacing = match &effect_live {
                Some(live) => WorkerPacing::drawn(
                    capture_interval,
                    EffectDraw {
                        live: Arc::clone(live),
                        clock: Arc::clone(&owner.effect_clock),
                    },
                ),
                // A test pattern paints its frames too.
                None => WorkerPacing {
                    synthetic: is_test,
                    pattern: pattern_live.clone(),
                    preview_scene,
                    latency: latency_sink.clone(),
                    ..WorkerPacing::live(capture_interval)
                },
            };
            match start_ambilight_worker(
                owner.output_bridge.clone(),
                strips,
                Arc::clone(&live_settings),
                frame_source,
                telemetry,
                hue_output,
                lamp_sink,
                preview_ctx,
                Arc::clone(&room_geometry_live),
                WorkerPacing {
                    hosted: hosted.clone(),
                    ..pacing
                },
            ) {
                Ok(worker) => {
                    owner.worker = Some(worker);
                    owner.hosted = hosted;
                    owner.ambilight_live = Some(live_settings);
                    owner.room_geometry_live = Some(room_geometry_live);
                    owner.effect_live = effect_live;
                    owner.active_mode = normalized_next;
                    if test_pattern.is_some() && !continues_a_test {
                        owner.preview.test_run += 1;
                    }
                    owner.preview.active_test_pattern = test_pattern;
                    owner.preview.pattern_live = pattern_live;
                    owner.preview.scene_worker = preview_scene;
                    owner.preview.latency_worker = latency_sink.is_some();
                    // What runs is what started: a strip beside the mode's that would not is
                    // recorded as asked for, and its port is not held.
                    let mut given: Vec<&mut Beside> = beside
                        .iter_mut()
                        .filter(|beside| beside.refusal.is_none())
                        .collect();
                    let worker = owner.worker.iter();
                    for (place, reason) in worker.flat_map(|worker| &worker.left_out) {
                        given[place - 1].refusal = Some(reason.clone());
                    }
                    let kept = outputs_of_the_run(mode_strip.as_ref(), &beside);
                    let alone_by_kind = owner.preview.active_test_pattern.is_some()
                        || owner.preview.scene_worker
                        || owner.preview.latency_worker;
                    // A test that names its lights and has no strip among them: none is one of its lights.
                    if named_test || (alone_by_kind && mode_strip.is_some()) {
                        keep_others_dark(owner, &kept);
                    } else if mode_strip.is_some() {
                        owner.strips.release_others(&owner.output_bridge, &kept);
                    }
                    owner.strips.started(mode_strip, beside);
                    make_result(owner.active_mode.clone(), worker_started(worker_kind))
                }
                Err(reason) => {
                    owner.active_mode = LightingModeConfig::default();
                    make_result(
                        owner.active_mode.clone(),
                        worker_start_failed(worker_kind, Some(reason)),
                    )
                }
            }
        }
    }
}

#[cfg(test)]
pub(super) fn set_lighting_mode_blocking<R: Runtime>(
    app: &AppHandle<R>,
    payload: LightingModeConfig,
) -> Result<LightingModeCommandResult, String> {
    app.state::<LightingRuntimeState>().tuning.close_blocking();
    let hue_output = app
        .state::<crate::commands::hue::state_store::HueRuntimeStateStore>()
        .output_live();
    let result = apply_config_blocking(
        app,
        payload,
        hue_output,
        false,
        false,
        StartedBy::Press,
        &[],
    )?;
    snapshot::publish_running(app, &result.mode);
    Ok(result)
}

/// The body of a mode apply: hydrate, apply under the runtime lock, broadcast.
/// `hue_output` is the slot a worker naming Hue follows. Shared by
/// `set_lighting_mode` and the lighting transaction. `waive_hue_gate` is the
/// settings refresh's, for a mode already running on Hue while its stream
/// reconnects. `failed` are outputs this request already found dead: they are
/// planned without.
pub(crate) fn apply_config_blocking<R: Runtime>(
    app: &AppHandle<R>,
    mut payload: LightingModeConfig,
    hue_output: Arc<HueOutputLive>,
    waive_hue_gate: bool,
    restart_dead_worker: bool,
    started_by: StartedBy,
    failed: &[UsbOutputPlan],
) -> Result<LightingModeCommandResult, String> {
    let runtime_state = app.state::<LightingRuntimeState>();
    let local_outputs = app.state::<LocalOutputRegistry>();
    let telemetry_state = app.state::<RuntimeTelemetryState>();
    let preview_session = app.state::<OnScreenState>();
    let t_cmd = std::time::Instant::now();
    let incoming_total_leds = payload
        .led_calibration
        .as_ref()
        .map(|cal| cal.total_leds)
        .unwrap_or(0);
    info!(
        "[set_lighting_mode] invoked kind={:?} payload_led_calibration_total_leds={incoming_total_leds}",
        payload.kind
    );

    // Before the runtime lock: it may look at the displays, which waits for the main thread.
    if payload.kind == LightingModeKind::Ambilight {
        aim_capture(app);
    }

    // One read of the saved state serves the hydration and the strips the apply plans with.
    let persisted = shell_state::persisted(app);
    let strips = strips_from(&local_outputs, persisted.as_ref())?.without(failed);
    stamp_stand_in(&mut payload, &strips);
    hydrate_mode_payload(&mut payload, &|| persisted.clone());

    let lock_t = std::time::Instant::now();
    let mut owner = runtime_state.lock_owner()?;
    let lock_ms = lock_t.elapsed().as_millis();
    if lock_ms > 10 {
        info!("[set_lighting_mode] runtime lock waited {lock_ms}ms");
    }

    // The user's choice ends the scene and is not undone, so its worker is a
    // plain one.
    let borrowed = owner.preview.has_the_lights();
    let ended = owner.active_mode.clone();
    let scene = owner.preview.scene;
    let interrupted = owner.preview.session_prior.take();
    let mut superseded_scene = owner.preview.end_scene();
    let result = apply_mode_change(
        &mut owner,
        ApplyRequest {
            mode: payload,
            strips,
            lights_on: runtime_state.outputs.driven.any_on(),
            lights: runtime_state.outputs.driven.all(),
            hue_output: Some(hue_output),
            waive_hue_gate,
            restart_dead_worker,
            started_by,
            test_pattern: None,
            test_tape: None,
            preview_scene: false,
            latency_sink: None,
            telemetry: telemetry_state.shared_snapshot(),
            lamp_sink: Some(build_lamp_sink(app)),
            preview_gate: Some(preview_session.lamp_gate()),
        },
    );
    // In the same critical section as the change itself, so a late or racing
    // Stop cannot revive the pre-test mode over the user's new selection. Asked
    // of what runs now: a restart that failed leaves a prior with no test, and a
    // refused choice leaves the test, whose stop still needs it.
    if owner.preview.active_test_pattern.is_none() {
        owner.preview.test_prior = None;
    }
    // Refused before what ran was stopped, the choice leaves the scene too: its worker lights on, and
    // without its marker nothing would end it.
    if superseded_scene.is_some() && owner.preview.scene_worker {
        owner.preview.scene = scene;
        owner.preview.session_prior = interrupted;
        superseded_scene = None;
    }
    let gave_way = borrowed && !owner.preview.has_the_lights();
    // Release the runtime lock before broadcasting so a re-entrant
    // listener cannot deadlock on it.
    drop(owner);
    // A gate refuses before anything is touched, and what ran shows on.
    let was_an_apps = !is_gate_code(&result.status.code)
        && runtime_state
            .outputs
            .note_shown(result.mode.kind != LightingModeKind::Off);
    note_applied_mode(app, &result.mode);
    if let Some(scene) = superseded_scene {
        crate::commands::on_screen::scene_superseded(app, scene, EndedBy::ModeChosen);
    }
    if gave_way {
        // A strip the choice does not drive is not to stay on the test's or the scene's last frame.
        switch_off_left_strips(app, &ended);
    } else if was_an_apps {
        hand_back_strips(app, &ended);
    }
    info!(
        "[set_lighting_mode] completed in {}ms",
        t_cmd.elapsed().as_millis()
    );
    Ok(result)
}

/// Force the lighting mode to `Off`, stopping any running worker, for the app
/// shutdown path. It calls it directly, outside the
/// transition queue: quit must never wait behind a queued mode change, and
/// the runtime lock still serialises it against the one in flight.
pub fn stop_lighting_blocking<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<LightingModeCommandResult, String> {
    let ended = end_lighting_blocking(app, false)?;
    if let Some(wled) = ended.wled {
        wled.switch_off_blocking(app);
    }
    Ok(ended.result)
}

/// What `end_lighting_blocking` came to.
pub(crate) struct EndedLighting {
    pub(crate) result: LightingModeCommandResult,
    /// Painted black, and its switch-off still to be waited for.
    pub(crate) wled: Option<LeftWled>,
}

/// Stops what runs. With `darken` the strips it drove are painted black, and so are those a test or a
/// scene lit whoever ends it: its last frame was never the user's. Nor was an app's light, whose strips
/// are only handed back where the lights were off before it.
pub(crate) fn end_lighting_blocking<R: Runtime>(
    app: &AppHandle<R>,
    darken: bool,
) -> Result<EndedLighting, String> {
    let runtime_state = app.state::<LightingRuntimeState>();
    runtime_state.tuning.close_blocking();
    let hands_back = runtime_state.outputs.hands_back();
    let was_an_apps = runtime_state.outputs.note_shown(false);
    let (result, superseded_scene, ended, darken) = {
        // An Off and a quit put the lights out whatever broke before them.
        let is_broken = runtime_state.is_broken();
        let mut owner = runtime_state.lock_owner_recovered();
        let darken = (darken || owner.preview.has_the_lights()) && !hands_back;
        let ended = owner.active_mode.clone();
        let superseded_scene = owner.preview.end_scene();
        owner.preview.session_prior = None;
        let result = apply_mode_change(&mut owner, ApplyRequest::off());
        // Stopping all lighting supersedes any active test; dropped under the
        // same lock so a late Stop cannot revive the pre-test mode.
        owner.preview.test_prior = None;
        if is_broken {
            owner.strips.may_all_be_lit();
        }
        (result, superseded_scene, ended, darken)
    };
    // Nothing runs, so what the broken change left half done is over: a mode can start again.
    runtime_state.runtime.clear_poison();
    note_applied_mode(app, &result.mode);
    snapshot::publish_running(app, &result.mode);
    if let Some(scene) = superseded_scene {
        crate::commands::on_screen::scene_superseded(app, scene, EndedBy::ModeChosen);
    }
    let wled = darken.then(|| blank_usb_after_off(app, &ended)).flatten();
    if !darken && (was_an_apps || hands_back) {
        hand_back_strips(app, &ended);
    }
    Ok(EndedLighting { result, wled })
}

/// The strips `ended` lit and what runs now does not: painted black, a WLED device switched off.
pub(super) fn switch_off_left_strips<R: Runtime>(app: &AppHandle<R>, ended: &LightingModeConfig) {
    if let Some(wled) = blank_usb_after_off(app, ended) {
        wled.switch_off_blocking(app);
    }
}

/// The strips an app's light leaves: one black frame, since a strip holds the last one it was sent. A WLED
/// device goes back to its own light by itself once nothing is sent, and a switch-off would keep it from
/// that.
pub(super) fn hand_back_strips<R: Runtime>(app: &AppHandle<R>, ended: &LightingModeConfig) {
    let mut strips = ended_strips(app, ended);
    strips.retain(|strip| matches!(strip.plan, UsbOutputPlan::Serial(_)));
    blank_strips(app, &strips);
}

/// Paint the strips the ended mode drove black. Stopping a mode only stops
/// writing, and a strip holds the last frame it was sent — a Solid colour
/// indefinitely. Must run after the mode has stopped, so no worker frame can
/// follow the black one. Answers with the WLED device among them, wherever it stood in the run, which is to be
/// switched off as well: black alone lasts only until it leaves realtime mode and goes back to its own effect.
/// There is one at most, as the registry holds one. docs/architecture/device-output.md ("Off").
pub(crate) fn blank_usb_after_off<R: Runtime>(
    app: &AppHandle<R>,
    ended: &LightingModeConfig,
) -> Option<LeftWled> {
    // Every run leaves its record, so none means the run drove no strip: painting the registry's
    // strip here would reopen a port no run holds, and the reopen resets its board.
    let (cables, devices): (Vec<_>, Vec<_>) = ended_strips(app, ended)
        .into_iter()
        .partition(|strip| matches!(strip.plan, UsbOutputPlan::Serial(_)));
    blank_strips(app, &devices);
    let device = devices.iter().find_map(|strip| match &strip.plan {
        UsbOutputPlan::Wled(config) => Some(config.ip),
        UsbOutputPlan::Serial(_) => None,
    });
    if cables.is_empty() {
        return device.map(LeftWled::StillOn);
    }
    // A cable that does not answer is waited for, and a computer that goes to sleep would not wait after that.
    let left = device.map(|ip| LeftWled::asked_now(app, ip));
    blank_strips(app, &cables);
    left
}

/// Every strip the run that ended drove, each with its own record, and the WLED device it kept black beside
/// them; taken, so a second Off paints nothing.
fn ended_strips<R: Runtime>(app: &AppHandle<R>, ended: &LightingModeConfig) -> Vec<ActiveStrip> {
    let Some(state) = app.try_state::<LightingRuntimeState>() else {
        return Vec::new();
    };
    if ended.kind == LightingModeKind::Off {
        // Lit by a run that ended by itself. A WLED device may have been forgotten or switched off since.
        let bound = app.state::<LocalOutputRegistry>().wled_config();
        let mut strips = state.lock_owner_recovered().strips.take_ended();
        strips.retain(|strip| match &strip.plan {
            UsbOutputPlan::Wled(config) => bound.is_some_and(|bound| bound.ip == config.ip),
            UsbOutputPlan::Serial(_) => true,
        });
        return strips;
    }
    let mut owner = state.lock_owner_recovered();
    let mut strips = Vec::new();
    if ended.drives_usb() {
        strips = owner.strips.take_ended();
    }
    // A test or a picture that followed this one keeps the device black in its turn.
    if !owner.preview.has_the_lights() {
        strips.extend(owner.strips.take_held_devices());
    }
    strips
}

/// Paints `port` black with the layout of the mode that last drove it: a strip let go of while lit
/// holds its last frame as an Off would have left it. Run after the mode stopped driving it.
pub(crate) fn blank_serial_port<R: Runtime>(
    app: &AppHandle<R>,
    port: &str,
    ended: &LightingModeConfig,
) -> Result<(), String> {
    blank_plan(app, UsbOutputPlan::Serial(port.to_string()), ended)
}

/// Paints a WLED device black with the layout of the mode that last drove it, before it is switched
/// off: switched off alone, a device still in realtime mode shows its last frame until that times out.
pub(crate) fn blank_wled<R: Runtime>(
    app: &AppHandle<R>,
    config: crate::commands::wled_sink::WledSinkConfig,
    ended: &LightingModeConfig,
) -> Result<(), String> {
    blank_plan(app, UsbOutputPlan::Wled(config), ended)
}

/// The strip on `plan` as the runtime last wrote it.
fn recorded_strip<R: Runtime>(app: &AppHandle<R>, plan: &UsbOutputPlan) -> Option<ActiveStrip> {
    let state = app.try_state::<LightingRuntimeState>()?;
    let owner = state.lock_owner_recovered();
    owner.strips.written(plan).cloned()
}

fn blank_plan<R: Runtime>(
    app: &AppHandle<R>,
    plan: UsbOutputPlan,
    ended: &LightingModeConfig,
) -> Result<(), String> {
    let recorded = recorded_strip(app, &plan);
    let strip = recorded.unwrap_or_else(|| ActiveStrip::of_mode(plan, ended));
    let painted = blank_strips(app, std::slice::from_ref(&strip));
    app.state::<LightingRuntimeState>()
        .lock_owner_recovered()
        .strips
        .painted(&strip.plan);
    painted.into_iter().next().unwrap_or(Ok(()))
}

/// Paints them black, all at once, and answers for each.
fn blank_strips<R: Runtime>(app: &AppHandle<R>, strips: &[ActiveStrip]) -> Vec<Result<(), String>> {
    if strips.is_empty() {
        return Vec::new();
    }
    let bridge = app
        .state::<LightingRuntimeState>()
        .lock_owner_recovered()
        .output_bridge
        .clone();
    let outputs: Vec<SolidUsbOutput> = strips
        .iter()
        .map(|strip| SolidUsbOutput::for_strip(&bridge, strip))
        .collect();
    let sent = strips.iter().zip(blank_all(&outputs));
    sent.map(|(strip, sent)| {
        let plan = &strip.plan;
        let black_frame = sent.map_err(|failure| failure.reason);
        match &black_frame {
            Ok(()) => info!(
                "[lighting-off] strip blanked — sink={plan:?} led_count={}",
                strip.led_count
            ),
            Err(reason) => {
                warn!("[lighting-off] black frame FAILED — sink={plan:?} reason={reason}")
            }
        }
        black_frame
    })
    .collect()
}

/// Test hook called wherever a mode is applied, after the runtime lock is
/// released, so tests can see which modes ran and in what order.
#[cfg(test)]
pub(crate) struct AppliedModeProbe(pub(crate) Box<dyn Fn(&LightingModeConfig) + Send + Sync>);

pub(super) fn note_applied_mode<R: Runtime>(app: &AppHandle<R>, mode: &LightingModeConfig) {
    #[cfg(test)]
    if let Some(probe) = app.try_state::<AppliedModeProbe>() {
        (probe.0)(mode);
    }
    note_run(app, mode);
    tell_the_lights(app);
    note_borrowed_lights(app);
    // Every apply passes here with the runtime lock released, which is the
    // order the feed takes its locks in.
    crate::commands::room_feed::refresh(app);
}

/// What runs now, for the lights with a thread of their own. What is lit reaches them here, before the turn
/// waits for a bridge.
fn tell_the_lights<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<LightingRuntimeState>() else {
        return;
    };
    let over_lights_that_were_off = state.outputs.hands_back();
    let mut run = state.lock_owner_recovered().run();
    if let Some(run) = &mut run {
        run.borrowed |= over_lights_that_were_off;
    }
    state.outputs.driven.runs(run);
}

/// Whether a test or a picture has the lights now, for the rule for apps, which waits for its end.
fn note_borrowed_lights<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<LightingRuntimeState>() else {
        return;
    };
    let (test, picture) = {
        let owner = state.lock_owner_recovered();
        let preview = &owner.preview;
        (
            preview.active_test_pattern.is_some(),
            preview.scene.is_some(),
        )
    };
    note_borrowed(app, test, picture);
}

/// Copies what the run writes, and what it asked for and did not get, to where a reader finds it without
/// waiting for the runtime lock.
fn note_run<R: Runtime>(app: &AppHandle<R>, mode: &LightingModeConfig) {
    let (Some(state), Some(registry)) = (
        app.try_state::<LightingRuntimeState>(),
        app.try_state::<LocalOutputRegistry>(),
    ) else {
        return;
    };
    let drives_hue = mode.kind != LightingModeKind::Off
        && mode.targets.iter().flatten().any(|target| target == "hue");
    let (writes, refused) = {
        let owner = state.lock_owner_recovered();
        let writes = owner.strips.running().map(|strip| strip.plan.clone());
        let refused = owner.strips.refused().map(|(output, reason)| NotStarted {
            output: output.clone(),
            code: code_of(reason).to_string(),
        });
        (writes.collect(), refused.collect())
    };
    if registry.run_applied(writes, drives_hue, refused) {
        crate::lights::note_changed(app);
    }
}

/// The code a failure's reason begins with (`LedOutputError::as_reason`).
pub(super) fn code_of(reason: &str) -> &str {
    reason.split(':').next().unwrap_or(reason).trim()
}

/// `Err` prefix when the blocking half of a mode command dies before answering.
const LIGHTING_TRANSITION_WORKER_FAILED: &str = "LIGHTING_TRANSITION_WORKER_FAILED";

/// Runs a mode command's blocking body off the main thread, one command at a
/// time and in arrival order. The body joins workers, opens capture and waits
/// out serial settles, which froze the UI for seconds as a sync command. The
/// queue replaces the ordering the main thread used to give for free: a fair
/// async mutex, because a std one wakes queued drag commits in any order and
/// the last value could lose. See docs/architecture/capture-and-pipeline.md.
pub(super) async fn run_mode_transition<R, T, F>(app: AppHandle<R>, body: F) -> Result<T, String>
where
    R: Runtime,
    T: Send + 'static,
    F: FnOnce(&AppHandle<R>) -> Result<T, String> + Send + 'static,
{
    let state = app.state::<LightingRuntimeState>();
    let _turn = state.take_turn().await;
    let worker_app = app.clone();
    tauri::async_runtime::spawn_blocking(move || body(&worker_app))
        .await
        .unwrap_or_else(|error| Err(format!("{LIGHTING_TRANSITION_WORKER_FAILED}: {error}")))
}
