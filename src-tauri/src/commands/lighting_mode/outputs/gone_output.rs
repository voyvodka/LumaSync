//! What lights an output that is no longer connected, when no mode does: a test pattern or a preview
//! scene, which the snapshot never shows. docs/architecture/lighting-transaction.md ("A test pattern
//! is not the mode").

use super::super::led_test_pattern::stop_led_test_pattern_blocking;
use super::super::preview_scene::stop_scene_lighting;
use super::super::transition::run_mode_transition;
use super::super::usb_output::UsbOutputPlan;
use super::*;

/// Ends the test or scene that writes to an output the registry no longer holds, as its own stop
/// does: the mode it interrupted comes back on what is left. Left running, it opened the port again
/// as soon as it was back, and every connect then met the app's own handle.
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
        if app.state::<LightingRuntimeState>().scene_active() {
            stop_scene_lighting(app)?;
            crate::commands::preview::scene_superseded(app);
        } else {
            stop_led_test_pattern_blocking(app)?;
        }
        Ok(())
    })
    .await;
    if let Err(error) = ended {
        warn!("[outputs] the test or scene on a gone output did not end: {error}");
    }
    forget_unplugged_writers(app).await;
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

/// Lets go of the writers of ports that were unplugged under a run which has ended since. The run
/// may have opened one again between the unplug and its end, and nothing else would close it.
pub(super) async fn forget_unplugged_writers<R: Runtime>(app: &AppHandle<R>) {
    let _ = blocking(app, |app| {
        let state = app.state::<LightingRuntimeState>();
        let left = state.lock_owner_recovered().strips.unplugged_leftovers();
        for port in left {
            state.forget_serial_session(&port);
        }
        Ok(())
    })
    .await;
}
