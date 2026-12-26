//! Three beats of white on one light, over whatever runs. On a strip it is a test that names the strip and
//! is stopped by itself: docs/architecture/device-output.md ("Blink is a short test"). A light with a thread
//! of its own blinks beside the run: docs/architecture/lighting-transaction.md, "What a light with a thread
//! of its own is told".

use std::sync::Arc;
use std::time::Duration;

use lights::life::State;
use log::info;
use tauri::{AppHandle, Manager, Runtime};

use super::driven::NoBlink;
use super::led_test_pattern::{
    start_led_test_pattern_blocking, stop_led_test_pattern_blocking, StartLedTestPatternPayload,
};
use super::outputs::dark_while_away;
use super::runtime::{LightingRuntimeOwner, LightingRuntimeState};
use super::strip_set::{strips_from, DrivenStrip};
use super::transition::run_mode_transition;
use super::usb_output::UsbOutputPlan;
use crate::commands::led_calibration::{LedCalibrationConfig, LedSegmentCounts, MAX_TOTAL_LEDS};
use crate::commands::led_output::white_of_uncounted;
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::preview::PreviewSessionState;
use crate::commands::shell_state;
use crate::commands::test_pattern::TestPatternKind;
use crate::lights::host::Hosted;

/// Long enough on to see where it is, short enough off to read as one signal.
const BEAT_ON: Duration = Duration::from_millis(350);
const BEAT_OFF: Duration = Duration::from_millis(220);
const BEATS: usize = 3;

/// How long a light with a thread of its own is waited for: one that is dark is found and opened first.
const OPENS_WITHIN: Duration = Duration::from_millis(if cfg!(test) { 300 } else { 6_000 });
/// How often it is looked at meanwhile.
const LOOKS: Duration = Duration::from_millis(20);

const WHITE: TestPatternKind = TestPatternKind::Solid {
    r: 255,
    g: 255,
    b: 255,
};
const BLACK: TestPatternKind = TestPatternKind::Solid { r: 0, g: 0, b: 0 };

/// What a strip with no layout yet is lit with. A blink is the first thing a new strip does, before
/// anybody has counted its LEDs.
const UNCOUNTED_LEDS: u16 = 60;

#[derive(Debug, PartialEq)]
pub(crate) enum BlinkRefusal {
    /// It is not connected, does not answer, or took no picture.
    NotReached(Option<String>),
    /// A test or a preview scene has the lights.
    Busy,
}

/// Blinks the light `id`, a saved strip or one with a thread of its own, and gives the lights back.
pub(crate) async fn blink_strip<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
) -> Result<(), BlinkRefusal> {
    if app.state::<LightingRuntimeState>().outputs.driven.has(id) {
        return blink_hosted(app, id).await;
    }
    // Not in the turn alone: that can come after a wait for the bridge, for the picture itself.
    if has_a_picture(app) {
        return Err(BlinkRefusal::Busy);
    }
    let strip = id.to_string();
    let run = run_mode_transition(app.clone(), move |app| Ok(start(app, &strip)))
        .await
        .map_err(|error| BlinkRefusal::NotReached(Some(error)))??;
    let mut shown = WHITE;
    for beat in 0..BEATS {
        tokio::time::sleep(BEAT_ON).await;
        if beat + 1 == BEATS {
            break;
        }
        if !show(app, run, &mut shown, BLACK).await {
            break;
        }
        tokio::time::sleep(BEAT_OFF).await;
        if !show(app, run, &mut shown, WHITE).await {
            break;
        }
    }
    let ended = run_mode_transition(app.clone(), move |app| {
        let state = app.state::<LightingRuntimeState>();
        if is_ours(&state.lock_owner_recovered(), run, &shown) {
            stop_led_test_pattern_blocking(app)?;
        }
        let taken_over = state.lock_owner_recovered().preview.has_the_lights();
        Ok(taken_over)
    });
    let taken_over = ended.await.unwrap_or_else(|error| {
        log::warn!("[blink] the lights were not given back: {error}");
        false
    });
    if driven(app, id).is_none() {
        return Err(BlinkRefusal::NotReached(None));
    }
    if taken_over || has_a_picture(app) {
        return Err(BlinkRefusal::Busy);
    }
    info!("[blink] {id} blinked");
    Ok(())
}

/// No turn at the lights: nothing else changes for it, and whatever runs goes on.
async fn blink_hosted<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<(), BlinkRefusal> {
    if is_borrowed(app) {
        return Err(BlinkRefusal::Busy);
    }
    if dark_while_away(app) {
        return Err(BlinkRefusal::NotReached(Some("away".to_string())));
    }
    let driven = Arc::clone(&app.state::<LightingRuntimeState>().outputs.driven);
    let light = driven.blink(id).map_err(|why| match why {
        NoBlink::Blinks => BlinkRefusal::Busy,
        NoBlink::NotThere => BlinkRefusal::NotReached(None),
    })?;
    match beats(&light.light, |white| light.shows(white)).await {
        Beats::All => {
            info!("[blink] {id} blinked");
            Ok(())
        }
        Beats::CutShort => cut_short(app),
        Beats::Never(None) => cut_short(app).and(Err(BlinkRefusal::NotReached(None))),
        Beats::Never(state) => Err(BlinkRefusal::NotReached(
            state.map(|state| format!("{state:?}")),
        )),
    }
}

/// What became of the three beats.
#[derive(Debug, PartialEq)]
pub(crate) enum Beats {
    All,
    /// Something else was wanted of the light after it was seen.
    CutShort,
    /// It was not lit in time, and how it is instead; `None` where something else was wanted of it before.
    Never(Option<State>),
}

/// Waits until `light`, which is wanted lit, is, and shows it the beats. `shows`: white or dark, and `false` once that
/// is no longer wanted.
pub(crate) async fn beats(light: &Hosted, shows: impl Fn(bool) -> bool) -> Beats {
    let from = tokio::time::Instant::now();
    loop {
        let state = light.report().state;
        if state == State::Lit {
            break;
        }
        if !shows(true) {
            return Beats::Never(None);
        }
        if from.elapsed() >= OPENS_WITHIN || matches!(state, State::Blocked(_)) {
            return Beats::Never(Some(state));
        }
        tokio::time::sleep(LOOKS).await;
    }
    for beat in 0..BEATS {
        if !shows(true) {
            return Beats::CutShort;
        }
        tokio::time::sleep(BEAT_ON).await;
        if beat + 1 < BEATS {
            if !shows(false) {
                return Beats::CutShort;
            }
            tokio::time::sleep(BEAT_OFF).await;
        }
    }
    Beats::All
}

/// Something else was wanted of the light before the blink was over. It was seen by then.
fn cut_short<R: Runtime>(app: &AppHandle<R>) -> Result<(), BlinkRefusal> {
    if is_borrowed(app) {
        Err(BlinkRefusal::Busy)
    } else {
        Ok(())
    }
}

/// A test or a picture of the preview has the lights.
fn is_borrowed<R: Runtime>(app: &AppHandle<R>) -> bool {
    let state = app.state::<LightingRuntimeState>();
    let is_shown = state.lock_owner_recovered().preview.has_the_lights();
    is_shown || has_a_picture(app)
}

/// A picture of the preview plays or is on its way.
fn has_a_picture<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<PreviewSessionState>()
        .is_some_and(|preview| preview.has_scene())
}

/// The connected output the strip is on.
fn driven<R: Runtime>(app: &AppHandle<R>, id: &str) -> Option<DrivenStrip> {
    let strips = strips_from(
        &app.state::<LocalOutputRegistry>(),
        shell_state::persisted(app).as_ref(),
    );
    strips.ok()?.only(&[id.to_string()]).driven.pop()
}

/// Runs in the turn at the lights. The number of the test it started.
fn start<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<u64, BlinkRefusal> {
    if is_borrowed(app) {
        return Err(BlinkRefusal::Busy);
    }
    let strip = driven(app, id).ok_or(BlinkRefusal::NotReached(None))?;
    // UDP packets go out whether or not anybody is there.
    if app.state::<LocalOutputRegistry>().is_silent(&strip.output) {
        return Err(BlinkRefusal::NotReached(None));
    }
    let uncounted = (!strip.laid_out()).then_some(match strip.output {
        UsbOutputPlan::Wled(config) => config.led_count,
        UsbOutputPlan::Serial(_) => UNCOUNTED_LEDS,
    });
    let payload = StartLedTestPatternPayload {
        pattern: WHITE,
        // The port of a computer may be all that feeds a strip nobody has set up.
        brightness: uncounted.map_or(0.5, |leds| white_of_uncounted(leds).min(0.5)),
        speed: None,
        targets: None,
        lights: Some(vec![id.to_string()]),
        led_calibration: uncounted.map(along_the_top),
        tape: None,
    };
    let refusal = match start_led_test_pattern_blocking(app, payload) {
        Ok(started) => match started.run_id {
            Some(run) => return Ok(run),
            None => started.status.details.unwrap_or(started.status.code),
        },
        Err(error) => error,
    };
    // A start that fails has stopped what ran before it.
    if let Err(error) = stop_led_test_pattern_blocking(app) {
        log::warn!("[blink] the mode did not come back after a failed start: {error}");
    }
    Err(BlinkRefusal::NotReached(Some(refusal)))
}

/// Paints the strip in `next`. False once the test is over, or is somebody else's.
async fn show<R: Runtime>(
    app: &AppHandle<R>,
    run: u64,
    shown: &mut TestPatternKind,
    next: TestPatternKind,
) -> bool {
    let (app, before, now) = (app.clone(), shown.clone(), next.clone());
    let painted = tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<LightingRuntimeState>();
        let owner = state.lock_owner_recovered();
        if !is_ours(&owner, run, &before) {
            return false;
        }
        if let Some(live) = &owner.preview.pattern_live {
            live.lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .kind = now;
        }
        true
    })
    .await
    .unwrap_or(false);
    if painted {
        *shown = next;
    }
    painted
}

/// The run that is on is still this one. A test that starts over it keeps the number, so what it paints
/// tells them apart.
fn is_ours(owner: &LightingRuntimeOwner, run: u64, shown: &TestPatternKind) -> bool {
    let preview = &owner.preview;
    preview.active_test_pattern.is_some()
        && preview.test_run == run
        && preview.pattern_live.as_ref().is_some_and(|live| {
            live.lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .kind
                == *shown
        })
}

fn along_the_top(leds: u16) -> LedCalibrationConfig {
    let leds = leds.min(MAX_TOTAL_LEDS as u16);
    LedCalibrationConfig {
        template_id: None,
        counts: LedSegmentCounts {
            top: leds,
            right: 0,
            bottom: 0,
            left: 0,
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
