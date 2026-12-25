//! The Hue lease — a test pattern, or a test picture of the preview, borrowing the stream.
//! Each is a holder of its own: a test can start while a picture holds the stream and the
//! other way round, and the one that ends must not take it from the one that lights with it.

use super::*;

impl OutputsState {
    /// A picture that lights Hue holds the stream from there on, not from its own turn to borrow it: the
    /// end of the picture before it can come in between, and is not to take the stream for a mode's.
    pub(crate) fn hold_hue_for_picture(&self, press: u64) {
        self.with_lease(|lease| lease.take_up(HueHolder::Picture(press)));
    }
}

#[cfg(test)]
impl OutputsState {
    /// A test or a picture holds the stream.
    pub(crate) fn hue_is_lent(&self) -> bool {
        self.with_lease(|lease| lease.test || lease.picture.is_some())
    }

    pub(crate) fn hue_belongs_to(&self) -> String {
        format!("{:?}", self.owner())
    }
}

/// Bring Hue up for a test run that targets it, and hand back only what the
/// lease itself opened. A stream a live mode owns, or that a mode started
/// during the run adopted, is left to that mode: stopping it would turn off
/// lights the test never turned on.
pub(super) async fn lease_hue<R: Runtime>(
    app: &AppHandle<R>,
    request: Request,
) -> Result<ApplyOutputsResult, String> {
    let state = app.state::<LightingRuntimeState>();
    let _turn = state.transitions.lock().await;
    let id = state.outputs.lease_id();
    // The lease is no newest ticket of its own; a request after this one arrived behind it.
    let ticket = state.outputs.latest_ticket.load(Ordering::SeqCst);
    let driver = hue_driver_for(app);
    let mut outcome = ApplyOutputsOutcome::default();
    let acquire = request
        .targets
        .as_ref()
        .is_some_and(|targets| targets.contains(&OutputTarget::Hue));

    let refused = if acquire {
        let holder = HueHolder::Test;
        lease_acquire(app, ticket, driver.as_ref(), &mut outcome, holder, None).await
    } else {
        lease_release(app, ticket, driver.as_ref(), &mut outcome, Returned::Test).await?;
        false
    };
    let status = if refused {
        outputs_status(
            "OUTPUTS_REFUSED",
            "Hue could not be started for the test; it runs without Hue.",
            outcome.hue_start_code.clone(),
        )
    } else if outcome.stop_failed.is_empty() {
        outputs_status("OUTPUTS_APPLIED", "Lighting updated.", None)
    } else {
        outputs_status(
            "OUTPUTS_APPLIED_PARTIAL",
            "The Hue stream did not confirm its stop.",
            None,
        )
    };
    Ok(ApplyOutputsResult {
        status,
        request_id: id,
        snapshot: state.snapshot.read(),
        outcome,
    })
}

/// `true` when the lease could not bring Hue up.
pub(super) async fn lease_acquire<R: Runtime>(
    app: &AppHandle<R>,
    ticket: u64,
    driver: &dyn HueDriver,
    outcome: &mut ApplyOutputsOutcome,
    holder: HueHolder,
    picture: Option<&PictureOnItsWay>,
) -> bool {
    let state = app.state::<LightingRuntimeState>();
    if !state.outputs.with_lease(|lease| lease.take_up(holder)) {
        return false;
    }
    if driver.output_live().current().is_some() {
        return false;
    }
    let Some(request) = shell_state::persisted(app)
        .and_then(|persisted| hue_start_request(&persisted, HueRuntimeTriggerSource::ModeControl))
    else {
        outcome.hue_left_out = Some(HueLeftOutReason::Config);
        return true;
    };
    // The start would sit out its HTTP timeouts (~7 s) against a bridge the
    // monitor already found silent, and the pattern — and its Stop — wait on it.
    if hue_known_unreachable(app) {
        outcome.hue_left_out = Some(HueLeftOutReason::Unreachable);
        warn!("[outputs] the bridge is known unreachable; the {holder} runs without Hue");
        return true;
    }
    let unwanted = hue_unwanted(app, ticket);
    let give_up: GiveUp = match picture {
        // The mode that ended it goes on with the stream, so a start on its way is still for somebody.
        Some(picture) => {
            let (app, ended) = (app.clone(), Arc::clone(&picture.ended));
            Arc::new(move || {
                let outputs = &app.state::<LightingRuntimeState>().outputs;
                unwanted() || (ended() && !outputs.hue_wanted_behind(ticket))
            })
        }
        None => unwanted,
    };
    let start = driver.start(request, give_up);
    let code = wait_on_bridge_for(app, ticket, picture, start)
        .await
        .status
        .code;
    outcome.hue_start_code = Some(code.clone());
    let opened = is_hue_start_ok(&code) && code != "HUE_START_NOOP_ALREADY_ACTIVE";
    if opened {
        state.outputs.set_owner(HueOwner::Lease);
        state.outputs.with_lease(|lease| lease.opened = true);
    } else {
        // Asked once: a choice that comes between two questions would leave what goes on to nobody.
        let superseded = state.outputs.is_superseded(ticket);
        let ended = picture.is_some_and(|picture| (picture.ended)());
        // Left retrying it would come up unseen, and with no lights in it it is up: nobody would stop it.
        let goes_on =
            code == "TRANSIENT_RETRY_SCHEDULED" || driver.output_live().current().is_some();
        if superseded {
            owe_what_a_cut_short_start_left(&state, ticket, driver);
        } else if ended && driver.runtime_active() {
            // Cut short with no choice behind it, what it left is the lease's own to give back.
            state.outputs.set_owner(HueOwner::Lease);
            state.outputs.with_lease(|lease| lease.opened = true);
        } else if goes_on {
            let trigger = HueRuntimeTriggerSource::System;
            let lights = HueLightsAfterStop::Restore;
            stop_hue_stream(app, ticket, driver, trigger, lights, outcome).await;
        }
    }
    if !is_hue_start_ok(&code) {
        warn!("[outputs] Hue lease start refused ({code}); the {holder} runs without Hue");
        return true;
    }
    false
}

/// Only a settled verdict counts: a probe in flight still carries the last one.
pub(crate) fn hue_known_unreachable<R: Runtime>(app: &AppHandle<R>) -> bool {
    let Some(monitor) = app.try_state::<health::HueHealthMonitor>() else {
        return false;
    };
    let bridge = monitor.snapshot().bridge;
    bridge.gave_up
        || (!bridge.probing && bridge.verdict == Some(health::HueBridgeVerdict::Unreachable))
}

pub(super) async fn lease_release<R: Runtime>(
    app: &AppHandle<R>,
    ticket: u64,
    driver: &dyn HueDriver,
    outcome: &mut ApplyOutputsOutcome,
    returned: Returned,
) -> Result<(), String> {
    let state = app.state::<LightingRuntimeState>();
    // What is still held stays up, and its holder owes the stop from here on.
    if !state.outputs.with_lease(|lease| lease.give_back(returned)) {
        return Ok(());
    }
    let running = blocking(app, read_running).await?;
    if running_targets(&running).contains(&OutputTarget::Hue) {
        info!("[outputs] a running mode adopted the leased Hue stream; leaving it up");
        state.outputs.set_owner(HueOwner::Transaction);
        return Ok(());
    }
    if state.outputs.owner() != HueOwner::Lease {
        return Ok(());
    }
    stop_hue_stream(
        app,
        ticket,
        driver,
        HueRuntimeTriggerSource::ModeControl,
        HueLightsAfterStop::Restore,
        outcome,
    )
    .await;
    let hue_live = driver.runtime_active();
    let hue_unconfirmed = state.outputs.hue_stop_unconfirmed();
    state.snapshot.publish(app, |snapshot| {
        // The published mode, not the running one: a test pattern publishes nothing.
        let mode = snapshot.mode.clone();
        snapshot.set_running(&mode, hue_live, hue_unconfirmed);
    });
    Ok(())
}

/// What a picture that wants Hue comes to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PictureHue {
    /// The stream is up, opened for the picture or already there.
    Up,
    /// The bridge does not answer, the area is taken: the picture goes on without Hue.
    Without,
    /// A choice, or another press, came meanwhile and has the lights.
    Overtaken,
}

/// The newest choice, for `borrow_hue_for_picture` to see one that came after it.
pub(crate) fn latest_choice<R: Runtime>(app: &AppHandle<R>) -> u64 {
    app.state::<LightingRuntimeState>()
        .outputs
        .latest_ticket
        .load(Ordering::SeqCst)
}

/// A picture whose Hue stream is being opened, and has the lights already where there is a strip.
pub(super) struct PictureOnItsWay {
    pub(super) press: u64,
    /// It is over, and whatever its start still does is for nobody.
    pub(super) ended: GiveUp,
}

/// Something ended a picture, whose start may hold the turn at the lights and wait on the bridge.
pub(crate) fn wake_bridge_waits<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<LightingRuntimeState>() {
        state.outputs.arrived.notify_waiters();
    }
}

/// Bring Hue up for the picture of press `picture`, as a test does for itself, for as long as it is
/// `wanted`. Asked again in the turn: whoever ended it has given back what was held by then. One that
/// ends while the bridge is asked gives the lights back at once.
pub(crate) async fn borrow_hue_for_picture<R: Runtime>(
    app: &AppHandle<R>,
    picture: u64,
    choice: u64,
    wanted: impl Fn() -> bool + Send + Sync + 'static,
) -> PictureHue {
    let on_its_way = PictureOnItsWay {
        press: picture,
        ended: Arc::new(move || !wanted()),
    };
    let state = app.state::<LightingRuntimeState>();
    let _turn = state.transitions.lock().await;
    let overtaken = || latest_choice(app) != choice || (on_its_way.ended)();
    if overtaken() {
        return PictureHue::Overtaken;
    }
    let refused = lease_acquire(
        app,
        choice,
        hue_driver_for(app).as_ref(),
        &mut ApplyOutputsOutcome::default(),
        HueHolder::Picture(picture),
        Some(&on_its_way),
    )
    .await;
    match (overtaken(), refused) {
        (true, _) => PictureHue::Overtaken,
        (false, true) => PictureHue::Without,
        (false, false) => PictureHue::Up,
    }
}

/// Every picture up to press `picture` is over; one pressed after it keeps the stream.
pub(crate) async fn return_hue_from_pictures<R: Runtime>(app: &AppHandle<R>, picture: u64) {
    let state = app.state::<LightingRuntimeState>();
    let _turn = state.transitions.lock().await;
    let returned = lease_release(
        app,
        latest_choice(app),
        hue_driver_for(app).as_ref(),
        &mut ApplyOutputsOutcome::default(),
        Returned::PicturesUpTo(picture),
    )
    .await;
    if let Err(error) = returned {
        warn!("[outputs] the picture's Hue stream was not handed back: {error}");
    }
}
