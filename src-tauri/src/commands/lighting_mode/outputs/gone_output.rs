//! What lights an output when no mode does: a test pattern or a preview scene, which the snapshot never
//! shows. It ends when its output is no longer connected, and over Off when the user goes away.
//! docs/architecture/lighting-transaction.md ("A test pattern is not the mode").

use super::super::led_test_pattern::stop_led_test_pattern_blocking;
use super::super::preview_scene::stop_scene_lighting;
use super::super::transition::run_mode_transition;
use super::super::usb_output::UsbOutputPlan;
use super::*;

/// Ends the test or scene that writes to an output the registry no longer holds, as its own stop
/// does: the mode it interrupted comes back on what is left. Left running, it kept writing
/// to an output nobody has, and no Disconnect or Forget could take the output from it.
pub(super) async fn end_borrowed_on_gone_output<R: Runtime>(app: &AppHandle<R>) {
    if !blocking(app, borrowed_on_gone_output)
        .await
        .unwrap_or(false)
    {
        return;
    }
    let ended = run_mode_transition(app.clone(), |app| {
        // Asked again in the turn: a choice before it may have ended it.
        if !borrowed_on_gone_output(app)? {
            return Ok(());
        }
        info!("[outputs] a test or scene lights an output that is gone; ending it");
        end_borrowed(app)
    })
    .await;
    if let Err(error) = ended {
        warn!("[outputs] the test or scene on a gone output did not end: {error}");
    }
}

/// The user is away and the lights are off until the return. A test or a scene asks before it starts, in
/// the turn: one whose start was still on its way when the user left is not there yet for the leave to
/// end.
pub(crate) fn dark_while_away<R: Runtime>(app: &AppHandle<R>) -> bool {
    crate::away::is_away(app)
        && !shell_state::persisted(app).is_some_and(|persisted| persisted.away_lights_kept())
}

/// The user went away with the mode Off: a test or scene that lights something ends, dark, and nothing
/// is kept to bring back. Asked in the turn, since the snapshot shows neither, and the user may be back
/// by then.
pub(crate) async fn end_borrowed_while_away<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let state = app.state::<LightingRuntimeState>();
    let _turn = state.transitions.lock().await;
    let left = blocking(app, |app| {
        if !dark_while_away(app) {
            return Ok(false);
        }
        if borrowed_lights_something(app)? {
            info!(
                "[outputs] the user went away while a test or scene lights the outputs; ending it"
            );
            end_borrowed(app)?;
        }
        Ok(true)
    });
    if !left.await? {
        return Ok(());
    }
    // The window that opened the stream for its test cannot hand it back from behind the lock, whether
    // the test had started or not.
    let ticket = state.outputs.latest_ticket.load(Ordering::SeqCst);
    let mut outcome = ApplyOutputsOutcome::default();
    lease_release(
        app,
        ticket,
        hue_driver_for(app).as_ref(),
        &mut outcome,
        Returned::Everyone,
    )
    .await
}

/// Runs in the turn at the lights.
fn end_borrowed<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    if let Some(scene) = app.state::<LightingRuntimeState>().lit_scene() {
        stop_scene_lighting(app)?;
        crate::commands::preview::scene_superseded(app, scene);
    } else {
        stop_led_test_pattern_blocking(app)?;
    }
    Ok(())
}

/// A test with no output to light runs in the preview window alone.
fn borrowed_lights_something<R: Runtime>(app: &AppHandle<R>) -> Result<bool, String> {
    if !preview_owns_lights(app)? {
        return Ok(false);
    }
    let state = app.state::<LightingRuntimeState>();
    let owner = state.lock_owner_recovered();
    let drives_strip = owner.strips.running().next().is_some();
    Ok(drives_strip || running_targets(&owner.active_mode).contains(&OutputTarget::Hue))
}

fn borrowed_on_gone_output<R: Runtime>(app: &AppHandle<R>) -> Result<bool, String> {
    if !preview_owns_lights(app)? {
        return Ok(false);
    }
    let connected = app
        .state::<LocalOutputRegistry>()
        .connected_outputs_checked()?;
    let state = app.state::<LightingRuntimeState>();
    let owner = state.lock_owner_recovered();
    let gone = owner
        .strips
        .running()
        .any(|strip| !connected.iter().any(|left| same_output(left, &strip.plan)));
    Ok(gone)
}

/// The LED count and protocol of a WLED device can change under a run; its address is what it is.
fn same_output(left: &UsbOutputPlan, written: &UsbOutputPlan) -> bool {
    match (left, written) {
        (UsbOutputPlan::Wled(left), UsbOutputPlan::Wled(written)) => left.ip == written.ip,
        _ => left == written,
    }
}
