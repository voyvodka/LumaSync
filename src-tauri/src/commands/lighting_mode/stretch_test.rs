//! A stretch of one strip lit for as long as somebody asks where it is: the light of "Set up on the screen".
//! A test as any other, on the strip that is named, which goes by the LEDs on the wire alone: nobody has said yet
//! how they lie. Each stretch retunes the one that runs, so the mode it interrupted waits for the last.
//! docs/architecture/ui-and-shell.md, "A strip is set up on the screen".

use tauri::{AppHandle, Manager, Runtime};

use super::blink::along_the_top;
use super::led_test_pattern::{
    start_led_test_pattern_blocking, stop_led_test_pattern_blocking, StartLedTestPatternPayload,
};
use super::outputs::dark_while_away;
use super::runtime::LightingRuntimeState;
use super::strip_set::strips_from;
use super::transition::run_mode_transition;
use super::usb_output::UsbOutputPlan;
use crate::commands::led_output::white_of_uncounted;
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::shell_state;
use crate::commands::test_pattern::TestPatternKind;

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
            led_calibration: Some(along_the_top(leds)),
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

#[cfg(test)]
mod tests {
    use crate::commands::ambilight_capture::BlackBorderInsets;
    use crate::commands::led_laps::Laid;
    use crate::commands::lighting_mode::blink::along_the_top;
    use crate::commands::lighting_mode::sampling::{
        read_strip, sample_window_for, strip_for_worker, FrameSampler,
    };
    use crate::commands::test_pattern::{
        create_synthetic_frame_source, TestPatternConfig, TestPatternKind, TestPatternSpeed,
    };
    use crate::models::strip_tape::StripTape;

    /// The LEDs that get light, of a strip of `leds`.
    fn lit(leds: u16, from: u16, to: u16) -> Vec<usize> {
        let layout = along_the_top(leds);
        let config = TestPatternConfig {
            kind: TestPatternKind::Stretch { from, to },
            brightness: 0.5,
            speed: TestPatternSpeed::Med,
            display_aspect: 16.0 / 9.0,
        };
        let tape = StripTape::default();
        let mut source =
            create_synthetic_frame_source(config, Some(layout.clone()), tape, None, None);
        let frame = source.capture_frame().unwrap();
        let (Laid::Round(laps), of) = strip_for_worker(Some(&layout), tape, true) else {
            panic!("it goes along one line");
        };
        let mut colours = Vec::new();
        read_strip(
            &mut FrameSampler::default(),
            &frame,
            &laps,
            sample_window_for(true, true, true),
            &BlackBorderInsets::default(),
            &mut colours,
        );
        assert_eq!((colours.len(), of), (usize::from(leds), leds));
        let is_lit = |led: &usize| colours[*led] != [0.0; 3];
        (0..colours.len()).filter(is_lit).collect()
    }

    #[test]
    fn a_stretch_lights_its_own_leds_and_no_other() {
        for leds in [68, 100, 400] {
            for led in 0..leds {
                assert_eq!(lit(leds, led, led + 1), [usize::from(led)], "of {leds}");
            }
            assert_eq!(lit(leds, leds - 3, leds + 9).len(), 3);
            assert!(lit(leds, leds, leds + 1).is_empty());
        }
    }
}
