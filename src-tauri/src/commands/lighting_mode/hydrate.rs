//! Backend safety nets for a request that arrives without what the user saved:
//! calibration, ambilight settings and output stamps, read from the persisted
//! shell state. Caller-wins throughout.

use log::info;
use tauri::{AppHandle, Manager, Runtime};

use super::config::{LightingModeConfig, LightingModeKind};
use super::strip_set::{strips_among, StripSet};
use crate::commands::led_calibration::LedCalibrationConfig;
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::shell_state::{self, PersistedShellState};

/// Stamps the saved hardware and the id of the strip the mode is for. Then, when the saved primary is unplugged
/// or has no layout and another strip takes the mode: whatever the caller left unset comes from that strip's own
/// setup, whatever that lacks: never the primary's firmware or chip. Runs before `hydrate_mode_payload`, which reads the primary's.
pub(super) fn stamp_stand_in(payload: &mut LightingModeConfig, strips: &StripSet) {
    payload.saved_hardware = strips.payload_hardware();
    payload.unplaced = false;
    payload.strip_id = strips.payload_id();
    let Some(setup) = strips.stand_in() else {
        return;
    };
    let laid_out = payload
        .led_calibration
        .as_ref()
        .is_some_and(|layout| layout.total_leds > 1);
    if !laid_out {
        payload.led_calibration = setup.usable_layout().cloned();
        payload.unplaced = payload.led_calibration.is_none();
    }
    payload.firmware_profile.get_or_insert(setup.profile);
    payload.chip_type.get_or_insert(setup.chip);
    payload.color_order.get_or_insert(setup.color_order);
}

/// The layout a mode that brings none is applied with: that of the strip it is for.
pub(super) fn saved_layout_for(
    strips: &StripSet,
    load: &dyn Fn() -> Option<PersistedShellState>,
) -> Option<LedCalibrationConfig> {
    let mut payload = LightingModeConfig::default();
    stamp_stand_in(&mut payload, strips);
    maybe_hydrate_led_calibration(&mut payload, load);
    payload.led_calibration
}

/// The layout the preview draws while no mode runs on a strip: that of the one a mode would be for.
pub(crate) fn layout_to_draw<R: Runtime>(app: &AppHandle<R>) -> Option<LedCalibrationConfig> {
    let connected = app.try_state::<LocalOutputRegistry>();
    let connected = connected.map(|registry| registry.connected_outputs());
    let saved = shell_state::persisted(app);
    let strips = strips_among(connected.unwrap_or_default(), saved.as_ref());
    saved_layout_for(&strips, &|| saved.clone())
}

/// Every payload hydrator, run by both mode entry points (`set_lighting_mode`
/// and `apply_and_broadcast`). One function so neither can run a subset: when
/// `set_lighting_mode` skipped the output stamps, an unstamped LED-control-popup
/// click restarted a running SK6812 worker onto the WS2812B encoder. `load`
/// is the shell-state reader, injected so the chain is testable without an
/// `AppHandle`; it is only called when a field is actually missing.
pub(super) fn hydrate_mode_payload(
    payload: &mut LightingModeConfig,
    load: &dyn Fn() -> Option<PersistedShellState>,
) {
    maybe_hydrate_led_calibration(payload, load);
    maybe_hydrate_ambilight_settings(payload, load);
    maybe_hydrate_output_stamps(payload, load);
}

/// Fills a missing or degenerate calibration from the saved one, so the Solid
/// and Ambilight encoders size USB packets for the real strip:
///
/// 1. A payload calibration with `total_leds > 1` is kept — caller-wins.
/// 2. Otherwise the persisted `ledCalibration`, the user's saved setup.
/// 3. With neither, `None`: the strip takes one colour (`uncounted_leds`).
///
/// This function is the **only** safety net for frontend payload drops
/// (a v1.5 hardware-repro bug where every Solid frame and every
/// ambilight worker iteration was emitting a 1-LED packet despite the
/// user having a 59-LED calibration on disk). Callers that already
/// own a fully-hydrated payload pay no observable cost — the function
/// short-circuits on the `total_leds > 1` check before touching disk.
pub(super) fn maybe_hydrate_led_calibration(
    payload: &mut LightingModeConfig,
    load: &dyn Fn() -> Option<PersistedShellState>,
) {
    let payload_total_leds = payload
        .led_calibration
        .as_ref()
        .map(|cal| cal.total_leds)
        .unwrap_or(0);

    if payload_total_leds > 1 {
        return;
    }
    payload.led_calibration = None;
    if payload.unplaced {
        return;
    }

    if let Some(persisted) = load().and_then(|state| state.led_calibration()) {
        if persisted.drives_leds() {
            info!(
                "[set_lighting_mode] led_calibration fallback engaged — payload_total_leds={payload_total_leds} disk_total_leds={} (frontend payload missing or degenerate; using persisted shell-state)",
                persisted.total_leds
            );
            payload.led_calibration = Some(persisted);
            return;
        }
    }

    info!(
        "[set_lighting_mode] led_calibration unavailable — payload_total_leds={payload_total_leds} disk_total_leds=0 (one colour for the whole strip)"
    );
}

/// Apply backend-side ambilight-settings fallback to an incoming
/// `LightingModeConfig` (v1.5 H1 fix — bug H1). Triggers ONLY when
/// `kind == Ambilight` and the payload's `ambilight` field is entirely
/// absent — frontend is source of truth for present-but-default values
/// (a deliberate slider commit at saturation 1.0 must round-trip
/// untouched). This narrow trigger keeps the safety net from masking
/// frontend bugs that would otherwise be visible.
///
/// The backend recovery path for a frontend dispatch that went out without
/// the saved settings, so one missed stamp does not strip the user's
/// settings down to backend defaults.
fn maybe_hydrate_ambilight_settings(
    payload: &mut LightingModeConfig,
    load: &dyn Fn() -> Option<PersistedShellState>,
) {
    if payload.kind != LightingModeKind::Ambilight {
        return;
    }
    if payload.ambilight.is_some() {
        // Caller-wins: frontend is source of truth for any
        // present-but-default value. Do NOT compare to defaults here.
        return;
    }
    if let Some(persisted) = load().and_then(|state| state.ambilight()) {
        info!(
            "[set_lighting_mode] ambilight settings fallback engaged — payload.ambilight=None disk.ambilight=Some (frontend payload missing; using persisted shell-state)"
        );
        payload.ambilight = Some(persisted);
    }
}

/// Fill any output stamp the caller left unset from the persisted shell state
/// (caller-wins: a stamp already on the payload is never overwritten). The LED
/// control popup sends none, and server-built configs have no payload to
/// inherit from.
///
/// Without this a synthetic test drives an SK6812 RGBW strip through the
/// WS2812B encoder and an Adalight controller through the LumaSync v1 header,
/// and drops the user's colour correction entirely — so the test lights
/// nothing, or the wrong colours, on exactly the hardware it exists to verify.
fn maybe_hydrate_output_stamps(
    payload: &mut LightingModeConfig,
    load: &dyn Fn() -> Option<PersistedShellState>,
) {
    if payload.color_correction.is_some()
        && payload.firmware_profile.is_some()
        && payload.chip_type.is_some()
        && payload.color_order.is_some()
    {
        return;
    }
    let Some(state) = load() else {
        return;
    };
    if payload.color_correction.is_none() {
        payload.color_correction = state.color_correction();
    }
    if payload.firmware_profile.is_none() {
        payload.firmware_profile = state.firmware_profile();
    }
    if payload.chip_type.is_none() {
        payload.chip_type = state.chip_type();
    }
    if payload.color_order.is_none() {
        payload.color_order = state.color_order();
    }
    info!(
        "[preview] output stamps hydrated — correction={} profile={:?} chip={:?} order={:?}",
        payload.color_correction.is_some(),
        payload.firmware_profile,
        payload.chip_type,
        payload.color_order,
    );
}
