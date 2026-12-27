//! A stretch of one strip lit for as long as somebody asks where it is: the light of "Set up on the screen".
//! A test as any other, on the strip that is named, which goes by the LEDs on the wire alone: nobody has said yet
//! how they lie. Each stretch retunes the one that runs, so the mode it interrupted waits for the last.
//! docs/architecture/ui-and-shell.md, "A strip is set up on the screen".

use tauri::{AppHandle, Manager, Runtime};

use super::led_test_pattern::{
    start_led_test_pattern_blocking, stop_led_test_pattern_blocking, StartLedTestPatternPayload,
};
use super::outputs::dark_while_away;
use super::runtime::LightingRuntimeState;
use super::strip_set::strips_from;
use super::transition::run_mode_transition;
use super::usb_output::UsbOutputPlan;
use crate::commands::led_calibration::{LedCalibrationConfig, LedSegmentCounts, MAX_TOTAL_LEDS};
use crate::commands::led_output::white_of_uncounted;
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::shell_state;
use crate::commands::test_pattern::TestPatternKind;

/// `leds` as the strip has them on the wire, wide enough apart in a drawn picture for each to have a colour alone.
fn round_a_frame(leds: u16) -> LedCalibrationConfig {
    let leds = leds.clamp(4, MAX_TOTAL_LEDS as u16);
    let side = (u32::from(leds) * 9 / 50) as u16;
    let top = (leds - 2 * side) / 2;
    LedCalibrationConfig {
        template_id: None,
        counts: LedSegmentCounts {
            top,
            right: side,
            bottom: leds - 2 * side - top,
            left: side,
        },
        bottom_missing: 0,
        corner_ownership: "horizontal".to_string(),
        visual_preset: "subtle".to_string(),
        start_anchor: "top-start".to_string(),
        direction: "cw".to_string(),
        total_leds: leds,
        start_local_index: None,
    }
}

/// Lights the LEDs `from` to before `to` of a strip of `leds`, the rest dark. `None` for the strip that is connected
/// and not saved. `false` where no strip takes it. `is_wanted` is asked in the turn at the lights: the page that asked
/// may be gone by then.
pub(crate) async fn light_stretch<R: Runtime>(
    app: &AppHandle<R>,
    strip: Option<String>,
    leds: u16,
    (from, to): (u16, u16),
    is_wanted: impl FnOnce() -> bool + Send + 'static,
) -> Result<bool, String> {
    run_mode_transition(app.clone(), move |app| {
        if !is_wanted() || dark_while_away(app) || !is_there(app, strip.as_deref())? {
            return Ok(false);
        }
        let payload = StartLedTestPatternPayload {
            pattern: TestPatternKind::Stretch { from, to },
            // The port of a computer may be all that feeds it.
            brightness: white_of_uncounted(to.saturating_sub(from)).min(0.5),
            speed: None,
            targets: strip.is_none().then(|| vec!["usb".to_string()]),
            lights: strip.map(|id| vec![id]),
            led_calibration: Some(round_a_frame(leds)),
            tape: Some(serde_json::json!({})),
        };
        let started = start_led_test_pattern_blocking(app, payload)?;
        if started.active && !started.preview_only {
            return Ok(true);
        }
        log::warn!(
            "[on-screen] the strip shows nothing: {} {}",
            started.status.code,
            started.status.details.as_deref().unwrap_or_default()
        );
        // A start that fails has stopped what ran before it.
        if stretch_runs(app) || !started.active {
            stop_led_test_pattern_blocking(app)?;
        }
        Ok(false)
    })
    .await
}

/// UDP packets go out whether or not anybody is there.
fn is_there<R: Runtime>(app: &AppHandle<R>, strip: Option<&str>) -> Result<bool, String> {
    let registry = app.state::<LocalOutputRegistry>();
    let strips = strips_from(&registry, shell_state::persisted(app).as_ref())?;
    let strips = match strip {
        Some(id) => strips.only(&[id.to_string()]),
        None => strips,
    };
    Ok(strips.driven.iter().any(|strip| match &strip.output {
        UsbOutputPlan::Wled(_) => !registry.is_silent(&strip.output),
        UsbOutputPlan::Serial(_) => true,
    }))
}

/// Whether what is lit is still a stretch: LED Setup's own test, started over it, is not to be ended for it.
pub(crate) fn stretch_runs<R: Runtime>(app: &AppHandle<R>) -> bool {
    let state = app.state::<LightingRuntimeState>();
    let owner = state.lock_owner_recovered();
    let test = owner.preview.active_test_pattern.as_ref();
    test.is_some_and(|test| matches!(test.kind, TestPatternKind::Stretch { .. }))
}

/// The lights as they were before the first stretch.
pub(crate) async fn end_stretch<R: Runtime>(app: &AppHandle<R>) {
    let ended = run_mode_transition(app.clone(), |app| {
        if stretch_runs(app) {
            stop_led_test_pattern_blocking(app)?;
        }
        Ok(())
    });
    if let Err(error) = ended.await {
        log::warn!("[on-screen] the lights did not come back after the setup: {error}");
    }
}
