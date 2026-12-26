//! Lights that come to, or leave, the area Hue streams to. The bridge numbers the area's channels anew
//! then, so Hue is let go of, the change is made and Hue is brought back, all in one turn at the lights;
//! the strip goes on meanwhile. docs/architecture/lighting-transaction.md ("Hue pauses while its area's
//! lights change").

use super::*;
use crate::commands::preview::PreviewSessionState;

/// The turn that waits here has no request of its own, so any Off that nobody has run is one to answer.
const NO_TICKET: u64 = 0;

/// Makes `change`, which writes the lights of `area_id`, with Hue off the area. The error says why Hue
/// did not let go; nothing was changed then. Changes neither what should run nor what is saved.
pub(crate) async fn change_area_with_hue_let_go<R: Runtime, T>(
    app: &AppHandle<R>,
    area_id: &str,
    change: impl Future<Output = T>,
) -> Result<T, String> {
    let state = app.state::<LightingRuntimeState>();
    let turn = state.take_turn().await;
    if state.is_closing() {
        return Err("The app is shutting down.".to_string());
    }
    let driver = hue_driver_for(app);
    if driver.stream_area_id().as_deref() != Some(area_id) {
        // Given up while this waited for its turn, and no start can begin before the turn ends.
        return Ok(wait_beside_the_strip(app, change).await);
    }
    info!("[outputs] Hue lets go of area {area_id}: its lights are being changed");
    state
        .snapshot
        .publish(app, |snapshot| snapshot.phase = LightingPhase::StartingHue);
    let let_go = wait_beside_the_strip(app, driver.let_go()).await;
    let changed = if let_go.status.code == "HUE_STREAM_STOPPED" {
        Ok(wait_beside_the_strip(app, change).await)
    } else {
        Err("The stream did not confirm its end.".to_string())
    };
    let is_area_left = bring_hue_back(app, driver.as_ref()).await;
    state.snapshot.publish(app, |snapshot| {
        snapshot.phase = LightingPhase::Idle;
        let mode = snapshot.mode.clone();
        let is_unconfirmed = state.outputs.hue_stop_unconfirmed();
        snapshot.set_running(&mode, driver.runtime_active(), is_unconfirmed);
    });
    drop(turn);
    if !is_area_left {
        // As for one that is deleted here: Hue leaves the mode.
        let released = release_hue_of_its_area(app).await;
        if let Err(error) = released {
            warn!("[outputs] Hue did not leave the mode with its area: {error}");
        }
    }
    changed
}

/// Waits for `call` as every turn waits on the bridge. A picture that ends meanwhile gives the strip back
/// at once, as an Off darkens it.
async fn wait_beside_the_strip<R: Runtime, T>(
    app: &AppHandle<R>,
    call: impl Future<Output = T>,
) -> T {
    let press = app.state::<LightingRuntimeState>().lit_scene();
    let picture = press.map(|press| PictureOnItsWay {
        press,
        ended: Arc::new({
            let app = app.clone();
            move || !app.state::<PreviewSessionState>().has_scene()
        }),
    });
    wait_on_bridge_for(app, NO_TICKET, picture.as_ref(), call).await
}

/// `false` when there is no area to come back to.
async fn bring_hue_back<R: Runtime>(app: &AppHandle<R>, driver: &dyn HueDriver) -> bool {
    let state = app.state::<LightingRuntimeState>();
    let outputs = &state.outputs;
    let newest = outputs.latest_ticket.load(Ordering::SeqCst);
    // It reads what this leaves and goes on from there, what the lamps are owed included.
    let request_waits = state.snapshot.read().request_id.unwrap_or_default() != newest;
    let unwanted = nobody_wants_hue(app);
    if unwanted() {
        info!("[outputs] nothing wants Hue back after its area's change");
        // The quit gives Hue back itself, and so does a lease.
        let is_owed_here = !state.is_closing() && outputs.owner() != HueOwner::Lease;
        if !request_waits && is_owed_here {
            let mut outcome = ApplyOutputsOutcome::default();
            let (system, restore) = (HueRuntimeTriggerSource::System, HueLightsAfterStop::Restore);
            stop_hue_stream(app, NO_TICKET, driver, system, restore, &mut outcome).await;
        }
        return true;
    }
    let Some(request) = shell_state::persisted(app)
        .and_then(|saved| hue_start_request(&saved, HueRuntimeTriggerSource::ModeControl))
    else {
        return false;
    };
    let borrowed = is_lent(app) || blocking(app, preview_owns_lights).await.unwrap_or(true);
    if !request_waits && !borrowed {
        // The mode's own: without Hue it goes on, or not, as after a restart that failed.
        if let Err(error) = run_in_turn(app, newest, TxKind::AreaChange).await {
            warn!("[outputs] Hue was not brought back after its area's change: {error}");
        }
        note_end_of_app_light(app);
        return true;
    }
    // A test or a picture goes on as it is, and a request that waits has the rest to say.
    let start = driver.start(request, Arc::clone(&unwanted));
    let code = wait_beside_the_strip(app, start).await.status.code;
    let is_up = driver.output_live().current().is_some();
    let comes_up_unseen = code == "TRANSIENT_RETRY_SCHEDULED" || is_up;
    if !is_hue_start_ok(&code) && !unwanted() && comes_up_unseen {
        driver.let_go().await;
    }
    info!("[outputs] Hue after its area's change: {code}");
    true
}

/// Neither the mode that should run nor a test or a picture on the screen is on Hue any more.
fn nobody_wants_hue<R: Runtime>(app: &AppHandle<R>) -> GiveUp {
    let app = app.clone();
    Arc::new(move || {
        let state = app.state::<LightingRuntimeState>();
        let intent = state.outputs.intent();
        if state.is_closing() || intent.owes_off() {
            return true;
        }
        !mode_is_on_hue(&app) && !is_lent(&app)
    })
}

/// The mode that should run has Hue in it, though the turn that starts it may still be to come.
pub(crate) fn mode_is_on_hue<R: Runtime>(app: &AppHandle<R>) -> bool {
    let intent = app.state::<LightingRuntimeState>().outputs.intent();
    intent.kind != LightingModeKind::Off && intent.targets.contains(&OutputTarget::Hue)
}

/// To a test, or to a picture that is still on the screen.
fn is_lent<R: Runtime>(app: &AppHandle<R>) -> bool {
    let shows_picture = app.state::<PreviewSessionState>().has_scene();
    app.state::<LightingRuntimeState>()
        .outputs
        .with_lease(|lease| lease.test || (lease.picture.is_some() && shows_picture))
}
