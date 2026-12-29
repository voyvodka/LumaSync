//! A call to the bridge that holds the turn. A bridge that answers slowly, or not at all, keeps it
//! for many seconds, and an Off, a lock or a sleep must not wait that long to darken the strip.
//! docs/architecture/lighting-transaction.md ("An Off never waits on the bridge").

use super::super::preview_scene::stop_scenes_up_to;
use super::*;

/// Waits for `call`, made by the turn that holds `ticket`. When a newer request leaves an Off to run
/// meanwhile, what the runtime drives goes dark at once, still inside this turn, so nothing else
/// moves the outputs beside it. The Off's own turn finds the strip dark and ends Hue.
pub(super) async fn wait_on_bridge<R: Runtime, T>(
    app: &AppHandle<R>,
    ticket: u64,
    call: impl Future<Output = T>,
) -> T {
    wait_on_bridge_for(app, ticket, None, call).await
}

/// `wait_on_bridge`, for a `picture` too: once that is over, the mode it interrupted comes back the same
/// way, and an Off can still come after.
pub(super) async fn wait_on_bridge_for<R: Runtime, T>(
    app: &AppHandle<R>,
    ticket: u64,
    mut picture: Option<&PictureOnItsWay>,
    call: impl Future<Output = T>,
) -> T {
    let outputs = &app.state::<LightingRuntimeState>().outputs;
    tokio::pin!(call);
    loop {
        let arrival = outputs.arrived.notified();
        tokio::pin!(arrival);
        // Registered before the intent is read, so a request between the two wakes it.
        arrival.as_mut().enable();
        if outputs.off_waits_behind(ticket) {
            return tokio::join!(call, go_dark(app, ticket)).0;
        }
        if let Some(over) = picture.filter(|picture| (picture.ended)()) {
            picture = None;
            let mut back = std::pin::pin!(give_the_lights_back(app, over.press));
            tokio::select! {
                answer = &mut call => {
                    back.await;
                    return answer;
                }
                () = &mut back => continue,
            }
        }
        tokio::select! {
            answer = &mut call => return answer,
            _ = arrival => {}
        }
    }
}

async fn give_the_lights_back<R: Runtime>(app: &AppHandle<R>, press: u64) {
    info!("[outputs] a picture ended while its Hue stream was opened; the lights go back now");
    if let Err(error) = blocking(app, move |app| stop_scenes_up_to(app, press)).await {
        warn!("[outputs] the lights did not come back early after the picture: {error}");
    }
}

async fn go_dark<R: Runtime>(app: &AppHandle<R>, ticket: u64) {
    save_shown_off(app);
    let outputs = &app.state::<LightingRuntimeState>().outputs;
    let end = outputs.end_of(&outputs.intent());
    let runs = blocking(app, read_running).await;
    let ended = match runs {
        Ok(running) if running.kind != LightingModeKind::Off => {
            info!(
                "[outputs] #{ticket} waits on the bridge; the Off behind it darkens the strip now"
            );
            end_run(app, true).await
        }
        _ => Ok(None),
    };
    // Also with nothing running: a start that failed can be waiting here, with its last picture on them.
    if let Some((said, by)) = end {
        outputs.driven.ends(said, by);
    }
    match ended {
        Ok(Some(wled)) => wled.switch_off(app).await,
        Ok(None) => {}
        Err(error) => warn!("[outputs] the strip was not darkened early: {error}"),
    }
}

/// Every window reads Off from here on, and the Off's own turn, which saves it, can be many seconds
/// away: a quit in between must find it saved. The turn still owes the save, and makes it again.
fn save_shown_off<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<LightingRuntimeState>();
    let intent = state.outputs.intent();
    if intent.owes_off() && intent.persist_mode {
        persist_mode(app, &intent.kind, &state.tuning.stored());
    }
}

/// `end_lighting_blocking`, off the async workers.
pub(super) async fn end_run<R: Runtime>(
    app: &AppHandle<R>,
    darken: bool,
) -> Result<Option<LeftWled>, String> {
    let ended = blocking(app, move |app| end_lighting_blocking(app, darken)).await?;
    Ok(ended.wled)
}

/// The strips `ended` left lit, black. The WLED device among them is still to be switched off.
pub(super) async fn blank_what_ended<R: Runtime>(
    app: &AppHandle<R>,
    ended: LightingModeConfig,
) -> Result<Option<LeftWled>, String> {
    blocking(app, move |app| Ok(blank_usb_after_off(app, &ended))).await
}

/// `blank_what_ended` with the WLED device switched off, as an Off leaves it, or handed back where an app's
/// light goes that had come over lights that were off.
pub(super) async fn darken_what_ended<R: Runtime>(app: &AppHandle<R>, ended: LightingModeConfig) {
    let outputs = &app.state::<LightingRuntimeState>().outputs;
    let left = if outputs.hands_back() {
        blocking(app, move |app| {
            hand_back_strips(app, &ended);
            Ok(None)
        })
        .await
    } else {
        blank_what_ended(app, ended).await
    };
    match left {
        Ok(Some(wled)) => wled.switch_off(app).await,
        Ok(None) => {}
        Err(error) => warn!("[outputs] the strips of the mode that ended stay lit: {error}"),
    }
}

/// Asked by the bridge work of the turn that holds `ticket`, so it can stop short: a newer request
/// wants the lights off, or Hue out of them.
pub(super) fn hue_unwanted<R: Runtime>(app: &AppHandle<R>, ticket: u64) -> GiveUp {
    let app = app.clone();
    Arc::new(move || {
        app.state::<LightingRuntimeState>()
            .outputs
            .hue_unwanted_behind(ticket)
    })
}
