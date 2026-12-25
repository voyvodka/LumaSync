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
    let running = match blocking(app, read_running).await {
        Ok(running) if running.kind != LightingModeKind::Off => running,
        _ => return,
    };
    info!("[outputs] #{ticket} waits on the bridge; the Off behind it darkens the strip now");
    match end_run(app, &running, true).await {
        Ok(Some(wled)) => power_off_left_wled(app, wled.ip).await,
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

/// Stops the mode and, with `darken`, paints what it drove black. Answers the WLED device that is
/// still to be switched off.
pub(super) async fn end_run<R: Runtime>(
    app: &AppHandle<R>,
    running: &LightingModeConfig,
    darken: bool,
) -> Result<Option<WledSinkConfig>, String> {
    blocking(app, stop_lighting_blocking).await?;
    if !darken {
        return Ok(None);
    }
    let ended = running.clone();
    let off = blocking(app, move |app| Ok(blank_usb_after_off(app, &ended)))
        .await
        .unwrap_or_default();
    Ok(off.and_then(|off| off.wled))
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
