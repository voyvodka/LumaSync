//! The launch restore's waits: the boot Hue retry, the parked resume the
//! health monitor answers, and the wait for a strip to connect.

use super::super::runtime::later;
use super::*;
use crate::commands::displays::waits_for_the_chosen;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ReleaseWait {
    Free,
    Timeout,
    NotBusy,
    /// The bridge did not answer: the wait parks until it does.
    Unreachable,
    Cancelled,
}

pub(super) async fn sleep_or_cancel(token: &CancelToken, duration: Duration) {
    let notified = token.notify.notified();
    tokio::pin!(notified);
    // Registered before the flag is read, so a cancel between the two wakes it.
    notified.as_mut().enable();
    if token.is_cancelled() {
        return;
    }
    tokio::select! {
        _ = tokio::time::sleep(duration) => {}
        _ = notified => {}
    }
}

/// Polls until the area frees, stops being merely busy, or the window
/// closes. `on_busy` fires once, when the first probe confirms busy.
pub(crate) async fn wait_for_area_release<P, F>(
    mut probe: P,
    token: &CancelToken,
    mut on_busy: impl FnMut(),
    poll: Duration,
    window: Duration,
) -> ReleaseWait
where
    P: FnMut() -> F,
    F: Future<Output = HueAreaVerdict>,
{
    let started = tokio::time::Instant::now();
    let mut busy_seen = false;
    loop {
        if token.is_cancelled() {
            return ReleaseWait::Cancelled;
        }
        let verdict = probe().await;
        if token.is_cancelled() {
            return ReleaseWait::Cancelled;
        }
        match verdict {
            HueAreaVerdict::Free => return ReleaseWait::Free,
            // None clears by polling: a re-pair or an unusable area never
            // does, a bridge that does not answer does once it answers.
            HueAreaVerdict::Unreachable => return ReleaseWait::Unreachable,
            HueAreaVerdict::Other => return ReleaseWait::NotBusy,
            HueAreaVerdict::Busy => {}
        }
        if !busy_seen {
            busy_seen = true;
            on_busy();
        }
        if started.elapsed() + poll > window {
            return ReleaseWait::Timeout;
        }
        sleep_or_cancel(token, poll).await;
    }
}

pub(super) fn schedule_boot_retry<R: Runtime>(
    app: &AppHandle<R>,
    plan: BootRetryPlan,
    request: StartHueStreamRequest,
) {
    let state = app.state::<LightingRuntimeState>();
    let token = Arc::new(CancelToken::default());
    if let Some(previous) = locked(&state.outputs.boot_retry).replace(BootRetry {
        token: Arc::clone(&token),
        plan,
    }) {
        previous.token.cancel();
    }
    info!("[outputs] boot Hue retry scheduled: {plan:?}");
    tokio::spawn(run_boot_retry(app.clone(), plan, token, request));
}

pub(super) async fn run_boot_retry<R: Runtime>(
    app: AppHandle<R>,
    plan: BootRetryPlan,
    token: Arc<CancelToken>,
    request: StartHueStreamRequest,
) {
    let driver = hue_driver_for(&app);
    let announce = || {
        info!(
            "[outputs] boot Hue retry: the area is still held; waiting for the bridge to free it"
        );
        app.state::<LightingRuntimeState>()
            .snapshot
            .publish(&app, |snapshot| match plan {
                BootRetryPlan::Resume { .. } => {
                    snapshot.boot_hue_retry = Some(BootHueRetryState::Waiting)
                }
                BootRetryPlan::Rejoin { .. } => {
                    snapshot.hue_held_out_reason = Some(HueLeftOutReason::Busy)
                }
            });
    };
    let outcome = wait_for_area_release(
        || driver.probe_area(request.clone()),
        &token,
        announce,
        BOOT_HUE_RETRY_POLL,
        BOOT_HUE_RETRY_WINDOW,
    )
    .await;

    let state = app.state::<LightingRuntimeState>();
    {
        let mut slot = locked(&state.outputs.boot_retry);
        if slot
            .as_ref()
            .is_some_and(|retry| Arc::ptr_eq(&retry.token, &token))
        {
            slot.take();
        }
    }
    let notice = |snapshot: &mut LightingRuntimeSnapshot, resume, rejoin| match plan {
        BootRetryPlan::Resume { .. } => snapshot.boot_hue_retry = resume,
        BootRetryPlan::Rejoin { .. } => snapshot.hue_held_out_reason = rejoin,
    };
    match outcome {
        ReleaseWait::Cancelled => {}
        ReleaseWait::Timeout => {
            warn!("[outputs] boot Hue retry: the area stayed held for the whole wait");
            match plan {
                BootRetryPlan::Resume { kind, since, .. } => {
                    let gave_up = Some(BootHueRetryState::GaveUp);
                    hue_brought_nothing(&app, since, kind, HueLeftOutReason::InUse, gave_up).await;
                }
                BootRetryPlan::Rejoin { .. } => {
                    state.snapshot.publish(&app, |snapshot| {
                        snapshot.hue_held_out_reason = Some(HueLeftOutReason::BusyGaveUp)
                    });
                }
            }
            note_end_of_app_light(&app);
        }
        ReleaseWait::NotBusy | ReleaseWait::Unreachable => {
            let (BootRetryPlan::Resume { left_out, .. } | BootRetryPlan::Rejoin { left_out, .. }) =
                plan;
            let (waits_on, reason) = if outcome == ReleaseWait::Unreachable {
                info!("[outputs] boot Hue retry: the bridge did not answer");
                (park_boot_hue(&app, plan), HueLeftOutReason::Unreachable)
            } else {
                warn!("[outputs] boot Hue retry: the refusal was not a busy area; not retrying");
                (false, left_out)
            };
            state
                .snapshot
                .publish(&app, |snapshot| notice(snapshot, None, Some(left_out)));
            if let (false, BootRetryPlan::Resume { kind, since, .. }) = (waits_on, plan) {
                hue_brought_nothing(&app, since, kind, reason, None).await;
            }
            note_end_of_app_light(&app);
        }
        ReleaseWait::Free => {
            info!("[outputs] boot Hue retry: the area is free");
            state
                .snapshot
                .publish(&app, |snapshot| notice(snapshot, None, None));
            resume_boot_hue(&app, plan).await;
        }
    }
}

/// A wait of the launch that ended without light: tells the choice left to it, if this was the last
/// one that could bring it up, as its own turn would have told it. It stays saved: it is the user's last
/// word, only its light was not there, and the next launch or "turn on" brings it up.
fn answer_left_choice<R: Runtime>(
    app: &AppHandle<R>,
    since: u64,
    kind: LightingModeKind,
    status: CommandStatus,
    outcome: ApplyOutputsOutcome,
) -> LeftChoice {
    let state = app.state::<LightingRuntimeState>();
    let left = state.outputs.take_left_choice(since);
    if let LeftChoice::Unanswered(origin) = left {
        warn!(
            "[outputs] nothing came to bring the chosen {kind:?} up on: {:?}",
            status.details
        );
        // Newer than every answer so far, or the page takes it for old news.
        let request_id = state.outputs.lease_id();
        state.snapshot.publish(app, |snapshot| {
            snapshot.boot_hue_retry = None;
            snapshot.last_outcome = Some(LightingOutcome {
                request_id,
                origin,
                kind,
                status,
                outcome,
            });
        });
    }
    left
}

/// A resume's wait on Hue is over and brought nothing. The launch's own light shows `quiet` for it; a
/// choice that was left to the wait is told, or left to the wait for a strip.
async fn hue_brought_nothing<R: Runtime>(
    app: &AppHandle<R>,
    since: u64,
    kind: LightingModeKind,
    reason: HueLeftOutReason,
    quiet: Option<BootHueRetryState>,
) {
    let state = app.state::<LightingRuntimeState>();
    let show = |notice| {
        if state.snapshot.read().boot_hue_retry != notice {
            state
                .snapshot
                .publish(app, |snapshot| snapshot.boot_hue_retry = notice);
        }
    };
    if state.outputs.intent().chosen_from.is_none() {
        return show(quiet);
    }
    // The turn that set this wait may be about to set one for a strip, and a strip's own can be lighting
    // the choice, or telling it.
    let turn = state.take_turn().await;
    let outcome = ApplyOutputsOutcome {
        hue_not_started: Some(reason),
        ..ApplyOutputsOutcome::default()
    };
    let status = refused_status("HUE_NOT_READY".to_string());
    let left = answer_left_choice(app, since, kind, status, outcome);
    drop(turn);
    let lit = state.snapshot.read().mode.kind != LightingModeKind::Off;
    match left {
        LeftChoice::Unanswered(_) => {}
        LeftChoice::Nobody if lit => show(quiet),
        LeftChoice::Nobody | LeftChoice::StillWaits => show(None),
    }
}

/// Resumes a launch restore Hue was kept out of: the mode it could not run,
/// or Hue beside the strip it runs on. Once.
pub(super) async fn resume_boot_hue<R: Runtime>(app: &AppHandle<R>, plan: BootRetryPlan) {
    let state = app.state::<LightingRuntimeState>();
    let snapshot = state.snapshot.read();
    let ended_off = snapshot.mode.kind == LightingModeKind::Off;
    if let BootRetryPlan::Resume { kind, .. } = plan {
        // Only the strip's own resume runs a mode without the user
        // (every choice cancels this wait); it left Hue to this one.
        // Anything else has had its say.
        let hue_to_add = (snapshot.mode.kind == kind || state.outputs.holds_app_light())
            && !snapshot.active_targets.contains(&OutputTarget::Hue)
            && state.outputs.intent().targets.contains(&OutputTarget::Hue);
        if !ended_off && !hue_to_add {
            return;
        }
    }
    let lights = match plan {
        BootRetryPlan::Resume { kind, .. } if ended_off => Some(kind),
        _ => None,
    };
    let admitted = state
        .outputs
        .admit_resume(plan.since(), lights, |intent| match plan {
            BootRetryPlan::Resume { kind, .. } if ended_off => intent.launch(kind),
            BootRetryPlan::Resume { .. } => {}
            BootRetryPlan::Rejoin { .. } => {
                intent.bring(OutputTarget::Hue);
            }
        });
    let Some(ticket) = admitted else {
        return;
    };
    if let Err(error) = run_ticketed(app, ticket, TxKind::BootRetry).await {
        warn!("[outputs] boot Hue retry failed: {error}");
    }
}

// ---------------------------------------------------------------------------
// The parked boot Hue resume — answered by the health monitor
// ---------------------------------------------------------------------------

/// The slice of `hue://health` the parked resume reads.
#[derive(Deserialize)]
pub(super) struct HueHealthView {
    bridge: HueBridgeView,
    stream: HueStreamView,
}

#[derive(Deserialize)]
pub(super) struct HueBridgeView {
    verdict: Option<String>,
    probing: bool,
}

#[derive(Deserialize)]
pub(super) struct HueStreamView {
    active: bool,
}

/// Follows the health monitor's own event rather than polling: a launch
/// restore parked for a bridge that did not answer resumes on the first
/// publish that says it does. See docs/architecture/lighting-transaction.md
/// ("The launch's wait for the bridge").
pub fn listen_hue_health<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    app.listen(crate::events::HUE_HEALTH_CHANGED_EVENT, move |event| {
        match serde_json::from_str::<HueHealthView>(event.payload()) {
            // A probe in flight still carries the previous verdict; only its
            // answer counts.
            Ok(view) => note_hue_reachable(
                &handle,
                view.stream.active
                    || (!view.bridge.probing
                        && view.bridge.verdict.as_deref() == Some("reachable")),
            ),
            Err(error) => warn!("[outputs] unreadable Hue health event: {error}"),
        }
    });
}

/// One health publish. On the edge into reachable a parked resume runs, once;
/// by then a quit or a forgotten bridge has taken it back.
pub(crate) fn note_hue_reachable<R: Runtime>(app: &AppHandle<R>, reachable: bool) {
    let Some(state) = app.try_state::<LightingRuntimeState>() else {
        return;
    };
    let Some(plan) = state.outputs.take_boot_hue_park(reachable) else {
        return;
    };
    fire_parked(app, plan);
}

/// Parks a launch restore's Hue plan until the bridge answers. While it
/// waits the health monitor probes the bridge even with no window shown, on
/// a bounded schedule; the wait ends when the plan fires, is cancelled, or
/// its window runs out. `false` when nothing waits and nothing resumes. See
/// docs/architecture/lighting-transaction.md.
pub(super) fn park_boot_hue<R: Runtime>(app: &AppHandle<R>, plan: BootRetryPlan) -> bool {
    let state = app.state::<LightingRuntimeState>();
    match state.outputs.park_boot_hue(plan) {
        Parked::Spent => return false,
        Parked::Taken => {}
        Parked::FireNow(plan) => {
            info!("[outputs] the bridge already answers; resuming the launch restore now");
            fire_parked(app, plan);
        }
        Parked::Waiting(generation) => {
            health::note_boot_resume_pending(app, true);
            // Answered or taken back in between: that end has already said so, and nothing would stop
            // the hidden probing again.
            if !state.outputs.boot_hue_parked() {
                health::note_boot_resume_pending(app, false);
                return true;
            }
            let window = state.outputs.boot_hue_park_window();
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(window).await;
                lapse_boot_hue_park(&app, generation).await;
            });
        }
    }
    true
}

/// The bridge never answered within the park's window: stop probing and say
/// so the way the area wait's end does.
pub(super) async fn lapse_boot_hue_park<R: Runtime>(app: &AppHandle<R>, generation: u64) {
    let state = app.state::<LightingRuntimeState>();
    let Some(plan) = state.outputs.lapse_boot_hue_park(generation) else {
        return;
    };
    warn!("[outputs] the bridge never answered while the launch restore waited; giving up");
    health::note_boot_resume_pending(app, false);
    match plan {
        BootRetryPlan::Resume { kind, since, .. } => {
            let gave_up = Some(BootHueRetryState::GaveUp);
            hue_brought_nothing(app, since, kind, HueLeftOutReason::Unreachable, gave_up).await;
        }
        BootRetryPlan::Rejoin { left_out, .. } => {
            state.snapshot.publish(app, |snapshot| {
                snapshot.hue_held_out_reason = Some(left_out)
            });
        }
    }
    note_end_of_app_light(app);
}

/// Runs a taken plan off the caller's thread — `note_hue_reachable` runs
/// inside the monitor's publish.
pub(super) fn fire_parked<R: Runtime>(app: &AppHandle<R>, plan: BootRetryPlan) {
    let of = app.clone();
    later(app, async move {
        let app = of;
        health::note_boot_resume_pending(&app, false);
        if app.state::<LightingRuntimeState>().is_closing() {
            return;
        }
        if !hue_paired(&app) {
            info!("[outputs] the bridge answers, but it is no longer paired; not resuming");
            if let BootRetryPlan::Resume { kind, since, .. } = plan {
                hue_brought_nothing(&app, since, kind, HueLeftOutReason::Config, None).await;
            }
            return;
        }
        info!("[outputs] the bridge answers; resuming the launch restore on Hue ({plan:?})");
        resume_boot_hue(&app, plan).await;
    });
}

pub(super) fn hue_paired<R: Runtime>(app: &AppHandle<R>) -> bool {
    shell_state::persisted(app).is_some_and(|persisted| hue_is_paired(&persisted))
}

// ---------------------------------------------------------------------------
// The boot wait for a strip — the launch restore's resume once one connects
// ---------------------------------------------------------------------------

/// What an output that is connected already means to a wait for one.
#[derive(Clone, Debug)]
pub(super) enum Listed {
    /// It connected while the turn ran, and answers the wait.
    Answers,
    /// It would not start, so the next connect counts. It is asked once more, for where nothing
    /// connects again and only the first open came too early.
    Failed(CommandStatus),
    FailedAgain(CommandStatus),
}

/// Called by a launch restore, or a return, that left the local output out because no strip
/// or WLED panel was bound yet. See docs/architecture/lighting-transaction.md
/// ("The launch's wait for a strip"). `false` when a newer request took the wait back; one that is
/// answered as it is set was still set.
pub(super) fn wait_for_local_sink<R: Runtime>(
    app: &AppHandle<R>,
    since: u64,
    kind: LightingModeKind,
    returning: Option<Instant>,
    listed: Listed,
) -> bool {
    let state = app.state::<LightingRuntimeState>();
    let deadline = returning.unwrap_or_else(|| Instant::now() + BOOT_SINK_WAIT_WINDOW);
    locked(&state.outputs.boot_sink_wait).replace(BootSinkWait {
        kind,
        since,
        deadline,
        returning: returning.is_some(),
        failure: match &listed {
            Listed::Answers => None,
            Listed::Failed(status) | Listed::FailedAgain(status) => Some(status.clone()),
        },
    });
    // Asked after the wait is there: a request takes its ticket first and the wait back after, so
    // one of the two sees the other.
    if state.outputs.is_superseded(since) {
        state
            .outputs
            .cancel_boot_sink_wait("a newer request came first");
        return false;
    }
    info!("[outputs] no strip or WLED panel yet; waiting for one to connect");
    end_strip_wait_at(app, since, deadline);
    match listed {
        // One that connected while the restore ran found no wait to answer.
        Listed::Answers if usb_available(app) => {
            answer_boot_sink_wait(app);
        }
        Listed::Failed(_) => ask_waiting_output_again(app, since),
        Listed::Answers | Listed::FailedAgain(_) => {}
    }
    true
}

/// The wait that `since` set is over: a mode that a return ended for want of the strip says so now, and
/// a choice left to the launch.
fn end_strip_wait_at<R: Runtime>(app: &AppHandle<R>, since: u64, deadline: Instant) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(deadline.saturating_duration_since(Instant::now())).await;
        lapse_strip_wait(&app, since);
    });
}

pub(crate) fn lapse_strip_wait<R: Runtime>(app: &AppHandle<R>, since: u64) {
    let state = app.state::<LightingRuntimeState>();
    let Some(wait) = locked(&state.outputs.boot_sink_wait).take_if(|wait| wait.since == since)
    else {
        return;
    };
    note_end_of_app_light(app);
    if state.snapshot.read().mode.kind != LightingModeKind::Off {
        return;
    }
    if !wait.returning {
        let gate = no_device_status();
        let status = refused_status(gate.code.clone());
        let outcome = ApplyOutputsOutcome {
            apply_status: Some(gate),
            ..ApplyOutputsOutcome::default()
        };
        answer_left_choice(app, since, wait.kind, status, outcome);
        return;
    }
    // Still listed: plugging it in again is no advice for a port that would not open.
    if let Some(failure) = wait.failure.filter(|_| usb_available(app)) {
        warn!("[outputs] the strip is there and never started after the return: {failure:?}");
        state.snapshot.publish(app, |snapshot| {
            snapshot.last_outcome = Some(LightingOutcome {
                request_id: since,
                origin: LightingOrigin::Boot,
                kind: wait.kind,
                status: start_failed_status(Some(&failure)),
                outcome: ApplyOutputsOutcome {
                    apply_status: Some(failure),
                    mode_ended: true,
                    ..ApplyOutputsOutcome::default()
                },
            });
        });
        return;
    }
    // `usb` is only a fresh install's default then: no strip is missing.
    if !strip_ever_added(app) {
        return;
    }
    warn!("[outputs] no strip came back after the return; the lights stay off");
    state.snapshot.publish(app, |snapshot| {
        snapshot.usb_held_out_reason = Some(UsbHeldOutReason::UnpluggedLightsOff);
    });
}

/// The strip is listed and would not start. One that went with the sleep leaves the list within
/// seconds and is heard of when it connects; one that is still there is asked once more.
fn ask_waiting_output_again<R: Runtime>(app: &AppHandle<R>, since: u64) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<LightingRuntimeState>();
        tokio::time::sleep(state.outputs.output_retry_wait()).await;
        let waits = locked(&state.outputs.boot_sink_wait)
            .as_ref()
            .is_some_and(|wait| wait.since == since);
        if waits && !state.is_closing() && usb_available(&app) {
            info!("[outputs] the output that failed to start is still there; asking it once more");
            answer_boot_sink_wait(&app);
        }
    });
}

/// A launch that has shown no picture, and since when it has had to.
#[derive(Clone, Copy, Debug)]
pub(super) struct LaunchWait {
    /// The newest turn that carries it on.
    pub(super) since: u64,
    began: tokio::time::Instant,
    /// The capture target's revision then.
    aimed: u64,
}

/// A launch that runs without ever having shown a picture ends after a while, as one that failed at
/// once does: held for good it would keep the Hue area, and its lamps dark, from login on. Every turn that
/// carries it on begins its time anew, for the one task that waits.
pub(super) fn end_a_launch_without_a_picture<R: Runtime>(app: &AppHandle<R>, since: u64) {
    let state = app.state::<LightingRuntimeState>();
    let begins = |since| LaunchWait {
        since,
        began: tokio::time::Instant::now(),
        aimed: state.capture_target.revision(),
    };
    let waits = locked(&state.outputs.launch_wait).replace(begins(since));
    if waits.is_some() {
        state.outputs.launch_carried_on.notify_one();
        return;
    }
    #[cfg(test)]
    state.outputs.launch_waits.fetch_add(1, Ordering::SeqCst);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<LightingRuntimeState>();
        let outputs = &state.outputs;
        loop {
            let Some(wait) = *locked(&outputs.launch_wait) else {
                return;
            };
            let over = tokio::time::sleep_until(wait.began + outputs.launch_picture_wait());
            tokio::select! {
                () = over => {}
                () = outputs.launch_carried_on.notified() => continue,
            }
            let answered = launch_is_answered(&app, wait.since, wait.aimed).await;
            let mut waits = locked(&outputs.launch_wait);
            if waits.is_none_or(|newest| newest.since != wait.since) {
                continue;
            }
            // Under one lock with the end of the task, so the next launch starts one of its own.
            if answered {
                *waits = None;
                #[cfg(test)]
                outputs.launch_waits.fetch_sub(1, Ordering::SeqCst);
                return;
            }
            *waits = Some(LaunchWait {
                began: tokio::time::Instant::now(),
                aimed: state.capture_target.revision(),
                ..wait
            });
        }
    });
}

/// Ends the launch where it still shows nothing. `false`, to be asked again, while an LED test or a
/// preview has the lights, which needs no screen; while the chosen display alone is missing, which is
/// waited for however long it takes; and where the capture was told another display than at `aimed`,
/// the revision its time began with, since a display that joins has the whole of it.
pub(crate) async fn launch_is_answered<R: Runtime>(
    app: &AppHandle<R>,
    since: u64,
    aimed: u64,
) -> bool {
    let state = app.state::<LightingRuntimeState>();
    if state.is_closing() || state.snapshot.read().mode.kind != LightingModeKind::Ambilight {
        return true;
    }
    let Some(reason) = state.capture_watch.launch_without_a_picture() else {
        return true;
    };
    if state.outputs.is_said_anew(since) {
        return true;
    }
    if waits_for_the_chosen(app) || state.capture_target.revision() != aimed {
        return false;
    }
    if blocking(app, preview_owns_lights).await.unwrap_or(false) {
        return false;
    }
    let Some(ticket) = state
        .outputs
        .admit_resume(since, None, |intent| intent.run(LightingModeKind::Off))
    else {
        return true;
    };
    warn!("[outputs] the launch never saw the screen ({reason}); ending it");
    if let Err(error) = run_ticketed(app, ticket, TxKind::NoPicture { reason }).await {
        warn!("[outputs] the launch without a picture did not end: {error}");
    }
    true
}

/// The launch's wait for a local output, taken: nothing else answers it. `None` once its window has
/// passed, whose end is `lapse_strip_wait`'s to say.
fn take_boot_sink_wait(state: &LightingRuntimeState) -> Option<BootSinkWait> {
    locked(&state.outputs.boot_sink_wait).take_if(|wait| Instant::now() < wait.deadline)
}

/// The turn that resumes a launch restore which waited for a strip: the mode it ended without, or
/// the one that runs beside it.
fn admit_strip_resume(state: &LightingRuntimeState, wait: &BootSinkWait) -> Option<u64> {
    let ended_off = state.snapshot.read().mode.kind == LightingModeKind::Off;
    let lights = ended_off.then_some(wait.kind);
    state.outputs.admit_resume(wait.since, lights, |intent| {
        if ended_off && wait.returning {
            intent.run(wait.kind);
        } else if ended_off {
            intent.launch(wait.kind);
        }
    })
}

/// The saved port was refused at launch: this session goes on without `usb`, and says so. A launch
/// restore still waiting for the strip runs on what is left; one that has not asked yet is told when
/// it does.
pub(super) async fn refuse_local_output<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<Option<ApplyOutputsResult>, String> {
    let state = app.state::<LightingRuntimeState>();
    let Some(intent) = state.outputs.admit_refusal(hue_paired(app)) else {
        return Ok(None);
    };
    info!(
        "[outputs] the saved port was refused; this session goes on with {:?}",
        intent.targets
    );
    state.snapshot.publish(app, |snapshot| {
        snapshot.select(&intent);
        snapshot.usb_held_out_reason = Some(UsbHeldOutReason::PortRefused);
    });
    let Some(wait) = take_boot_sink_wait(&state) else {
        return Ok(None);
    };
    let nothing_is_left = state.outputs.has_no_light(&intent);
    if nothing_is_left && !wait.returning {
        // Nothing is left to bring the launch up on.
        let (status, outcome) = (start_failed_status(None), ApplyOutputsOutcome::default());
        answer_left_choice(app, wait.since, wait.kind, status, outcome);
    }
    // Hue has a wait of its own, which resumes the launch once the bridge is ready.
    if nothing_is_left || state.outputs.hue_waits_to_join() {
        return Ok(None);
    }
    let Some(ticket) = admit_strip_resume(&state, &wait) else {
        return Ok(None);
    };
    run_ticketed(app, ticket, TxKind::Boot).await.map(Some)
}

/// Resumes a launch restore that was waiting for a local output: the mode it could not run, or the
/// strip beside the Hue it ran on. `false` when none was waiting.
fn answer_boot_sink_wait<R: Runtime>(app: &AppHandle<R>) -> bool {
    let state = app.state::<LightingRuntimeState>();
    let Some(wait) = take_boot_sink_wait(&state) else {
        return false;
    };
    let seen = state.outputs.latest_ticket.load(Ordering::SeqCst);
    let of = app.clone();
    later(app, async move {
        let app = of;
        let state = app.state::<LightingRuntimeState>();
        // A request since the connect has had its say.
        if state.outputs.latest_ticket.load(Ordering::SeqCst) != seen {
            return;
        }
        let snapshot = state.snapshot.read();
        if snapshot.active_targets.contains(&OutputTarget::Usb) {
            return;
        }
        let Some(ticket) = admit_strip_resume(&state, &wait) else {
            return;
        };
        info!("[outputs] a strip connected; resuming on it");
        let kind = TxKind::BootSinkRetry {
            returning: wait.returning.then_some(wait.deadline),
        };
        match run_ticketed(&app, ticket, kind).await {
            Ok(result) => info!("[outputs] boot strip resume: {}", result.status.code),
            Err(error) => warn!("[outputs] boot strip resume failed: {error}"),
        }
    });
    true
}

/// A strip is plugged in and switched off, so nothing connects it. The user is told, unless another strip
/// is on; a launch restore still to come tells it with its own answer.
pub(crate) fn strip_left_off<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<LightingRuntimeState>() else {
        return;
    };
    state.outputs.unasked_output.store(true, Ordering::SeqCst);
    let unasked = state.outputs.unasked_output();
    if unasked.is_some() && state.snapshot.read().usb_held_out_reason != unasked {
        state
            .snapshot
            .publish(app, |snapshot| snapshot.usb_held_out_reason = unasked);
    }
}

/// Nothing is connected any more: there is no strip to turn `usb` on for.
pub(crate) fn no_output_left<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<LightingRuntimeState>() else {
        return;
    };
    if usb_available(app) {
        return;
    }
    state.outputs.unasked_output.store(false, Ordering::SeqCst);
    if state.snapshot.read().usb_held_out_reason == Some(UsbHeldOutReason::Deselected) {
        state
            .snapshot
            .publish(app, |snapshot| snapshot.usb_held_out_reason = None);
    }
}

/// `output` was bound: a serial strip connected, or a WLED panel. A `usb` that was only missing is
/// selected again, for this session as it left it. Then the launch's wait takes the output, or a mode
/// running without the channel does, or one already writing it takes this beside, or under, what it
/// drives. A mode that is Off stays Off. One that came by itself while `usb` is not selected stays
/// dark, and the snapshot says so. The registry has announced the output by now.
pub(crate) fn output_connected<R: Runtime>(
    app: &AppHandle<R>,
    output: &UsbOutputPlan,
    by: ConnectedBy,
) {
    let Some(state) = app.try_state::<LightingRuntimeState>() else {
        return;
    };
    // First: whatever takes the strip below writes it.
    if let UsbOutputPlan::Serial(port) = output {
        state.serial_port_back(port);
    }
    let intent = state.outputs.usb_came_back();
    state
        .outputs
        .unasked_output
        .store(by == ConnectedBy::Itself, Ordering::SeqCst);
    let unasked = state.outputs.unasked_output();
    let shown = state.snapshot.read();
    let mut now = shown.clone();
    if let Some(intent) = &intent {
        now.select(intent);
    }
    if shown.selected_targets != now.selected_targets
        || shown.missing_targets != now.missing_targets
        || shown.usb_held_out_reason != unasked
    {
        // With the mode Off no transaction follows to say so.
        state.snapshot.publish(app, |snapshot| {
            snapshot.selected_targets = now.selected_targets;
            snapshot.missing_targets = now.missing_targets;
            snapshot.usb_held_out_reason = unasked;
        });
    }
    let resumed = answer_boot_sink_wait(app);
    let output = output.clone();
    let of = app.clone();
    later(app, async move {
        let app = of;
        let lost_colour = blocking(&app, move |app| {
            let state = app.state::<LightingRuntimeState>();
            let mut owner = state.lock_owner_recovered();
            let dark = owner.strips.came_back(&output);
            let mode = &owner.active_mode;
            Ok((dark && mode.kind == LightingModeKind::Solid).then(|| mode.solid.clone()))
        });
        let state = app.state::<LightingRuntimeState>();
        match lost_colour.await {
            // The unplug's own turn can find the strip back and nothing to change. A worker lights it
            // with its next frame; Solid sends none by itself.
            Ok(Some(colour)) => state.tuning.resend_solid(colour).await,
            Ok(None) => {}
            Err(error) => warn!("[outputs] strip join: {error}"),
        }
        // In the turn both ask whether they are due: an unplug still on its way when the strip came
        // back leaves a mode running without it only once it has run.
        let kinds: &[TxKind] = if resumed {
            &[TxKind::StripJoin { asked_again: false }]
        } else {
            &[
                TxKind::SinkJoin { asked_again: false },
                TxKind::StripJoin { asked_again: false },
            ]
        };
        for kind in kinds {
            // The newest ticket as it stands, as `join_local_sink` takes.
            let ticket = state.outputs.latest_ticket.load(Ordering::SeqCst);
            if let Err(error) = run_ticketed(&app, ticket, kind.clone()).await {
                warn!("[outputs] strip join failed: {error}");
            }
        }
    });
}

/// Also called when a test pattern or preview scene gives the lights back: its
/// restore runs the mode on what ran before it. Off stays Off. See
/// docs/architecture/lighting-transaction.md ("A strip that connects later").
pub(crate) fn join_local_sink<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<LightingRuntimeState>();
    let snapshot = state.snapshot.read();
    if !sink_join_due(
        &state.outputs.intent(),
        snapshot.mode.kind,
        &snapshot.active_targets,
    ) || !usb_available(app)
    {
        return;
    }
    let of = app.clone();
    later(app, async move {
        let app = of;
        let state = app.state::<LightingRuntimeState>();
        // The newest ticket, not a new one: a choice in flight is never
        // superseded by this, and one made after it supersedes it.
        let ticket = state.outputs.latest_ticket.load(Ordering::SeqCst);
        info!("[outputs] a strip is bound while the mode runs without it; adding it");
        match run_ticketed(&app, ticket, TxKind::SinkJoin { asked_again: false }).await {
            Ok(result) if result.snapshot.active_targets.contains(&OutputTarget::Usb) => {
                info!("[outputs] strip join: {}", result.status.code)
            }
            Ok(result) => info!(
                "[outputs] strip join left the strip out: {}",
                result.status.code
            ),
            Err(error) => warn!("[outputs] strip join failed: {error}"),
        }
    });
}

/// The local output failed to start and the mode went on without it, on the other lights or on another
/// strip. One that was unplugged is reported by the watcher and joins again when it connects. One that is
/// still there, a cable loose for a second or a network that dropped a packet, will never connect, so the
/// mode takes it back here. Once: each try restarts what runs.
pub(super) fn ask_for_output_again<R: Runtime>(app: &AppHandle<R>) {
    let pending = &app
        .state::<LightingRuntimeState>()
        .outputs
        .output_retry_pending;
    if pending.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<LightingRuntimeState>();
        tokio::time::sleep(state.outputs.output_retry_wait()).await;
        state
            .outputs
            .output_retry_pending
            .store(false, Ordering::SeqCst);
        if state.is_closing() || !usb_available(&app) {
            return;
        }
        let kind = if state.outputs.intent().missing.contains(&OutputTarget::Usb) {
            state.outputs.usb_came_back();
            info!("[outputs] the output that failed to start is still there; asking it once more");
            TxKind::SinkJoin { asked_again: true }
        } else {
            // On another strip; the turn finds nothing to do once the failed one is unplugged.
            TxKind::StripJoin { asked_again: true }
        };
        let ticket = state.outputs.latest_ticket.load(Ordering::SeqCst);
        match run_ticketed(&app, ticket, kind).await {
            Ok(result) => info!(
                "[outputs] asked again: {} on {:?}",
                result.status.code, result.snapshot.active_targets
            ),
            Err(error) => warn!("[outputs] asking the output again failed: {error}"),
        }
    });
}

/// A choice still on its way, with a kind other than what runs, takes the strip itself.
pub(super) fn sink_join_due(
    intent: &LightingIntent,
    running: LightingModeKind,
    driven: &[OutputTarget],
) -> bool {
    intent.known
        && running != LightingModeKind::Off
        && intent.kind == running
        && intent.targets.contains(&OutputTarget::Usb)
        && !driven.contains(&OutputTarget::Usb)
}
