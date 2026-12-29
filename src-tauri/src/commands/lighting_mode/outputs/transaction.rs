//! The lighting transaction itself: one ticket's turn at the lights, from
//! the running state to the newest intent, phase by phase.

use super::*;
use crate::commands::local_reconnect::launch_gathered;
use crate::commands::on_screen::{choice_answered, choice_pressed};
use crate::lights::switch::{LightChoice, Switched};
use crate::lights::{count_lights, LightCounts};

#[derive(Clone, Debug, PartialEq)]
pub(super) enum TxKind {
    Choice(LightingOrigin),
    /// A choice that switches lights and names no mode. A strip that is not there yet is no news of it: the
    /// light's own state says so, and it joins once it connects.
    Lights {
        origin: LightingOrigin,
        /// Hue is among them, and goes off.
        hue_off: bool,
    },
    Boot,
    /// The boot restore's one retry once a held area frees.
    BootRetry,
    /// The boot restore's resume once the strip or WLED panel it found
    /// missing connects. `returning`: it was a return that waited, until then.
    BootSinkRetry {
        returning: Option<Instant>,
    },
    /// The launch ran for a while and never saw the screen.
    NoPicture {
        reason: String,
    },
    /// A strip or WLED panel bound while the mode ran without the `usb` it selects. Saves nothing.
    /// `asked_again`: it never went, but failed to start in an earlier turn (`ask_for_output_again`).
    SinkJoin {
        asked_again: bool,
    },
    /// The last local output went. `previous` is the selection before it did. `hue_to_join`: a launch
    /// restore ran on it alone, with Hue still to join.
    UsbGone {
        previous: OutputTargets,
        gone: Gone,
        hue_to_join: bool,
    },
    Release {
        trigger: HueRuntimeTriggerSource,
        previous: OutputTargets,
    },
    /// The Hue page's Start again and Reconnect: a fresh stream, with Hue in
    /// the mode that runs.
    HueRestart,
    /// A strip connected while the mode already writes another: a run that would drive it beside
    /// that one, or take the mode to it, is applied again. Saves nothing. `asked_again`: as for
    /// `SinkJoin`, when the mode went on with another strip.
    StripJoin {
        asked_again: bool,
    },
    /// A saved setting the running mode reads changed: re-apply what runs, on
    /// what it runs on. Changes no intent and saves nothing.
    Refresh,
    /// Hue comes back after its area's lights were changed (`area_change.rs`). Changes no intent and saves
    /// nothing.
    AreaChange,
    /// The computer locked, slept or blanked its display (`resume: false`), or
    /// the user came back. Turns the lights off as Off does, saves nothing and
    /// raises no outcome: nobody was there to press anything.
    Away {
        resume: bool,
    },
    /// The light of an app starts, over whatever runs. Saves nothing and raises no outcome: the rule
    /// hears why it did not start. `named_again`: it is the one that runs, asked for once more, which starts
    /// a capture or a worker that died.
    AppLight {
        named_again: bool,
    },
    /// It is over, and what was there before comes back. Over an Off the lights are handed back.
    AppLightOver,
}

impl TxKind {
    fn is_boot(&self) -> bool {
        matches!(
            self,
            Self::Boot | Self::BootRetry | Self::BootSinkRetry { .. }
        )
    }

    /// The user is back, a strip they waited for is, or one that had only just woken went again.
    /// Until when a strip is waited for then.
    fn returns_until(&self, outputs: &OutputsState) -> Option<Instant> {
        match self {
            Self::Away { resume: true }
            | Self::AppLightOver
            | Self::UsbGone {
                gone: Gone::Unplugged,
                ..
            } => outputs.return_deadline(),
            Self::BootSinkRetry { returning } => *returning,
            _ => None,
        }
    }

    /// A Hue that will not start is waited for, as the launch does.
    fn waits_for_hue(&self) -> bool {
        matches!(
            self,
            Self::Boot
                | Self::UsbGone {
                    hue_to_join: true,
                    ..
                }
        )
    }

    /// It runs on the newest ticket as it stands, so the request that took it may still be to run.
    fn shares_a_ticket(&self) -> bool {
        matches!(
            self,
            Self::SinkJoin { .. } | Self::StripJoin { .. } | Self::Refresh | Self::AreaChange
        )
    }

    /// The one more try an output that failed to start gets.
    fn asks_again(&self) -> bool {
        matches!(
            self,
            Self::SinkJoin { asked_again: true } | Self::StripJoin { asked_again: true }
        )
    }

    /// Someone pressed something and reads the answer.
    fn is_a_press(&self) -> bool {
        matches!(
            self,
            Self::Choice(_) | Self::Lights { .. } | Self::HueRestart
        )
    }

    fn release_trigger(&self) -> Option<HueRuntimeTriggerSource> {
        match self {
            Self::Release { trigger, .. } => Some(trigger.clone()),
            _ => None,
        }
    }

    /// The selection from before the mode's last target went: the user did not
    /// deselect anything.
    fn selection_to_keep(&self) -> Option<OutputTargets> {
        match self {
            Self::UsbGone { previous, .. } | Self::Release { previous, .. } => {
                Some(previous.clone())
            }
            _ => None,
        }
    }
}

/// How a transaction ended, before it is put on the wire.
pub(super) enum Ending {
    Applied,
    Refused(String),
    /// A mode was chosen with every light switched off.
    NoLights,
    /// A Hue restart whose mode ended before its turn.
    NothingRunning,
    StartFailed,
    Superseded,
    ShuttingDown,
}

/// Every Hue stop this module makes, so its owner and whether the bridge
/// confirmed it are recorded alike. `true` when the stop confirmed.
pub(super) async fn stop_hue_stream<R: Runtime>(
    app: &AppHandle<R>,
    ticket: u64,
    driver: &dyn HueDriver,
    trigger: HueRuntimeTriggerSource,
    lights: HueLightsAfterStop,
    outcome: &mut ApplyOutputsOutcome,
) -> bool {
    let state = app.state::<LightingRuntimeState>();
    let result = wait_on_bridge(app, ticket, driver.stop(trigger, lights)).await;
    state.outputs.set_owner(HueOwner::Nobody);
    let confirmed = result.status.code == "HUE_STREAM_STOPPED";
    state
        .outputs
        .hue_stop_unconfirmed
        .store(!confirmed, Ordering::SeqCst);
    if !confirmed && !outcome.stop_failed.contains(&OutputTarget::Hue) {
        outcome.stop_failed.push(OutputTarget::Hue);
    }
    confirmed
}

/// A start that gave up for the request behind `ticket` holds the lights it read, or switched on,
/// for the stop that follows. That stop asks whose they are.
pub(super) fn owe_what_a_cut_short_start_left(
    state: &LightingRuntimeState,
    ticket: u64,
    driver: &dyn HueDriver,
) {
    if state.outputs.is_superseded(ticket) && driver.runtime_active() {
        state.outputs.set_owner(HueOwner::Transaction);
    }
}

/// What an apply is asked for, and what its refusal has to know.
struct Attempt<'t> {
    kind: LightingModeKind,
    intent: &'t LightingIntent,
    running: &'t LightingModeConfig,
    hue_ran_before: bool,
    /// Hue's start had a saved bridge and area to go on.
    had_config: bool,
    waive_hue_gate: bool,
    restart_dead_worker: bool,
    /// The outputs changed under a mode whose capture is already being brought back.
    outlives_its_capture: bool,
}

pub(super) struct Transaction<'a, R: Runtime> {
    app: &'a AppHandle<R>,
    state: State<'a, LightingRuntimeState>,
    driver: Arc<dyn HueDriver>,
    ticket: u64,
    kind: TxKind,
    outcome: ApplyOutputsOutcome,
    applied_generation: u64,
    /// The mode this transaction asked for runs, with the payloads it read.
    carried: bool,
    /// `Some(x)` sets the snapshot's held-out reason to `x` when it finishes.
    held_out: Option<Option<HueLeftOutReason>>,
    /// What the last Hue start answered in its status `details`.
    hue_start_details: Option<String>,
    /// The launch restore or the return left the strip out because none was there yet.
    boot_sink_missing: bool,
    /// The same for one that is listed and would not start: what the mode's start answered.
    returning_sink_failed: Option<CommandStatus>,
    waits_for_sink: bool,
    /// This turn set a wait for Hue or for a strip, answered since or not. What brings the mode back
    /// then saves nothing and answers nobody.
    wait_set: bool,
    /// Who made the choice that this launch, or the wait it was left to, carries on.
    carries: Option<LightingOrigin>,
    /// The choice was refused for a light that is only late, and is left to the launch.
    kept: bool,
    /// The output the last apply had for the mode, and the ones an apply of this turn found dead.
    aimed_at: Option<UsbOutputPlan>,
    failed_outputs: Vec<UsbOutputPlan>,
    /// Those, each with the code it failed with; `None` while the turn has asked no strip to carry a
    /// mode and ended none.
    not_started: Option<Vec<NotStarted>>,
    /// What ran when the turn began, a dim since its start included.
    shown_before: LightingModeConfig,
    /// The mode its request named, before a refusal settles the intent on what still runs.
    asked: LightingModeKind,
    /// What runs is an app's light that is over, so a mode that is refused does not leave it on.
    ends_an_app_light: bool,
}

impl<'a, R: Runtime> Transaction<'a, R> {
    fn new(app: &'a AppHandle<R>, ticket: u64, kind: TxKind) -> Self {
        let state = app.state::<LightingRuntimeState>();
        let shown_before = state.snapshot.read().mode;
        let intent = state.outputs.intent();
        let carries = intent
            .chosen_from
            // An Off still waiting for the return is no light of this turn's.
            .filter(|_| intent.persist_mode || intent.kind != LightingModeKind::Off)
            .filter(|_| {
                matches!(
                    kind,
                    TxKind::Boot | TxKind::BootRetry | TxKind::BootSinkRetry { returning: None }
                )
            });
        Self {
            app,
            state,
            driver: hue_driver_for(app),
            ticket,
            kind,
            outcome: ApplyOutputsOutcome::default(),
            applied_generation: 0,
            carried: false,
            held_out: None,
            hue_start_details: None,
            boot_sink_missing: false,
            returning_sink_failed: None,
            waits_for_sink: false,
            wait_set: false,
            carries,
            kept: false,
            aimed_at: None,
            failed_outputs: Vec::new(),
            not_started: None,
            shown_before,
            asked: intent.kind,
            ends_an_app_light: false,
        }
    }

    fn superseded(&self) -> bool {
        self.state.outputs.is_superseded(self.ticket)
    }

    fn publish_phase(&self, phase: LightingPhase) {
        let ticket = self.ticket;
        self.state.snapshot.publish(self.app, |snapshot| {
            snapshot.phase = phase;
            snapshot.request_id = Some(ticket);
        });
    }

    /// A light that no target names is on, so the mode has something to run on without any of them.
    fn lights_on(&self) -> bool {
        self.state.outputs.driven.any_on()
    }

    fn hue_live(&self) -> bool {
        self.driver.output_live().current().is_some()
    }

    fn persisted(&self) -> Option<PersistedShellState> {
        shell_state::persisted(self.app)
    }

    fn hue_request(&self) -> Option<StartHueStreamRequest> {
        let trigger = match self.kind {
            TxKind::HueRestart => HueRuntimeTriggerSource::DeviceSurface,
            _ => HueRuntimeTriggerSource::ModeControl,
        };
        self.persisted()
            .and_then(|state| hue_start_request(&state, trigger))
    }

    /// `waive_hue_gate` keeps a mode that already runs on Hue on it while the
    /// stream is between sessions (reconnecting): the worker follows the slot.
    async fn apply_waiving(
        &mut self,
        kind: &LightingModeKind,
        targets: &[OutputTarget],
        waive_hue_gate: bool,
        restart_dead_worker: bool,
        started_by: StartedBy,
    ) -> Result<LightingModeCommandResult, String> {
        let stored = self.state.tuning.stored();
        self.applied_generation = stored.generation;
        let payload = payload_for(
            *kind,
            targets,
            &stored,
            self.persisted().as_ref(),
            self.driver.stream_area_id().as_deref(),
        );
        let hue_output = self.driver.output_live();
        info!(
            "[outputs] #{} apply {:?} on {:?}",
            self.ticket, payload.kind, payload.targets
        );
        let failed = self.failed_outputs.clone();
        self.not_started.get_or_insert_default();
        let applied = blocking(self.app, move |app| {
            // Before the apply: a start that fails takes long enough for the watcher to act.
            let strips = strips_from(
                &app.state::<LocalOutputRegistry>(),
                shell_state::persisted(app).as_ref(),
            )?
            .without(&failed);
            let result = apply_config_blocking(
                app,
                payload,
                hue_output,
                waive_hue_gate,
                restart_dead_worker,
                started_by,
                &failed,
            )?;
            // Refused over a test or a picture, it leaves that one running, and that is no mode.
            publish_running(app, &read_users_mode(app)?);
            Ok((result, strips.primary().cloned()))
        })
        .await;
        let result = applied.map(|(result, aimed_at)| {
            self.aimed_at = aimed_at;
            result
        });
        if let Ok(result) = &result {
            self.outcome.apply_status = Some(result.status.clone());
            self.outcome.wled_advisory = result.wled_advisory.clone();
        }
        result
    }

    /// Who asks for the screen. A mode that runs already outlives a capture that will not start, unless
    /// it is what the user just pressed for.
    fn capture_started_by(&self, attempt: &Attempt<'_>) -> StartedBy {
        // An app's light that cannot see the screen gives way to what ran before, so it has to fail.
        let answers =
            matches!(self.kind, TxKind::AppLight { .. }) && attempt.running.kind != attempt.kind;
        if answers || self.kind.is_a_press() && !attempt.outlives_its_capture {
            StartedBy::Press
        } else if attempt.running.kind == attempt.kind {
            StartedBy::Unattended
        } else if self.kind.is_boot() && self.kind.returns_until(&self.state.outputs).is_none() {
            StartedBy::Launch
        } else {
            StartedBy::Unattended
        }
    }

    async fn stop_lighting(&mut self) -> Result<LightingModeCommandResult, String> {
        info!("[outputs] #{} stop lighting", self.ticket);
        self.not_started.get_or_insert_default();
        let ended = blocking(self.app, |app| end_lighting_blocking(app, false)).await?;
        if let Some(wled) = ended.wled {
            wled.switch_off(self.app).await;
        }
        Ok(ended.result)
    }

    /// `true` when the stop confirmed. One that did not stays listed active.
    /// Every stop restores the lights but a user's Off, which reads
    /// `hueOffBehavior` itself (`reconcile_off`).
    async fn stop_hue(&mut self, trigger: HueRuntimeTriggerSource) -> bool {
        self.stop_hue_then(trigger, HueLightsAfterStop::Restore)
            .await
    }

    async fn stop_hue_then(
        &mut self,
        trigger: HueRuntimeTriggerSource,
        lights: HueLightsAfterStop,
    ) -> bool {
        info!(
            "[outputs] #{} stop Hue ({trigger:?}, lights: {lights:?})",
            self.ticket
        );
        stop_hue_stream(
            self.app,
            self.ticket,
            self.driver.as_ref(),
            trigger,
            lights,
            &mut self.outcome,
        )
        .await
    }

    /// Starts Hue and says whether it is up, or on its way up. A start left
    /// retrying keeps going unseen; nothing here will use it, so it is
    /// cancelled at once.
    async fn start_hue(&mut self, request: StartHueStreamRequest) -> bool {
        self.publish_phase(LightingPhase::StartingHue);
        let restart = self.kind == TxKind::HueRestart;
        info!(
            "[outputs] #{} {} Hue on area {}",
            self.ticket,
            if restart { "restart" } else { "start" },
            request.area_id
        );
        let give_up = hue_unwanted(self.app, self.ticket);
        let start = if restart {
            self.driver.restart(request, give_up)
        } else {
            self.driver.start(request, give_up)
        };
        let started = wait_on_bridge(self.app, self.ticket, start).await;
        let code = started.status.code;
        self.outcome.hue_start_code = Some(code.clone());
        self.hue_start_details = started.status.details;
        let ok = is_hue_start_ok(&code);
        if ok && code != "HUE_START_NOOP_ALREADY_ACTIVE" {
            self.state.outputs.set_owner(HueOwner::Transaction);
        }
        if !ok {
            owe_what_a_cut_short_start_left(&self.state, self.ticket, self.driver.as_ref());
        }
        if code == "TRANSIENT_RETRY_SCHEDULED" {
            self.stop_hue(HueRuntimeTriggerSource::System).await;
        }
        ok
    }

    fn hue_was_already_active(&self) -> bool {
        self.outcome.hue_start_code.as_deref() == Some("HUE_START_NOOP_ALREADY_ACTIVE")
    }

    /// The saved area, when the stream that is live or being brought back is
    /// on another one. A stream opened elsewhere names no area here and is
    /// left where it is.
    fn hue_area_moved(&self) -> Option<StartHueStreamRequest> {
        let live = self.driver.stream_area_id()?;
        let request = self.hue_request()?;
        (request.area_id != live).then_some(request)
    }

    /// Takes the stream to the saved area. A start on a running stream is a
    /// no-op whatever its area, so the old session stops first — its lights go
    /// back — and the new area is read after that.
    async fn move_hue(&mut self, request: StartHueStreamRequest) -> bool {
        info!(
            "[outputs] #{} the saved Hue area is now {}; moving the stream",
            self.ticket, request.area_id
        );
        self.publish_phase(LightingPhase::StartingHue);
        if !self.stop_hue(HueRuntimeTriggerSource::System).await || self.superseded() {
            return false;
        }
        self.start_hue(request).await
    }

    /// A press that named Hue alone, and Hue did not start: the reply says
    /// why, since nothing runs beside it to carry a held-out reason.
    fn note_hue_not_started(&mut self, had_config: bool) {
        let answers = self.kind.is_a_press() || matches!(self.kind, TxKind::AppLight { .. });
        if answers || self.carries.is_some() {
            self.outcome.hue_not_started = Some(self.hue_refusal(had_config));
        }
    }

    /// Hue was asked, and what kept it from starting passes by itself.
    fn hue_is_late(&self, had_config: bool) -> bool {
        self.outcome
            .hue_start_code
            .as_deref()
            .is_some_and(|code| !is_hue_start_ok(code))
            && matches!(
                self.hue_refusal(had_config),
                HueLeftOutReason::Unreachable | HueLeftOutReason::InUse
            )
    }

    /// The device gate found no strip, and the launch is still to find one, or to put Hue in the place
    /// of one whose port was refused.
    fn strip_is_late(&self) -> bool {
        let Some(saved) = self.persisted() else {
            return false;
        };
        if self.state.outputs.usb_refused.load(Ordering::SeqCst) {
            return hue_is_paired(&saved);
        }
        !saved.strips_on().is_empty()
    }

    /// A choice made in the tray before the page was there, and refused for a light that is only late,
    /// is left for the launch to bring up. A window's is told in its reply, and has a page to tell it.
    fn keep_for_the_launch(
        &self,
        running: LightingModeKind,
        reason: &str,
        had_config: bool,
    ) -> bool {
        self.kind == TxKind::Choice(LightingOrigin::Tray)
            && running == LightingModeKind::Off
            && match reason {
                "DEVICE_NOT_CONNECTED" => self.strip_is_late() || self.hue_is_late(had_config),
                "HUE_NOT_READY" => self.hue_is_late(had_config),
                _ => false,
            }
            && self.state.outputs.keep_for_the_launch()
    }

    fn hue_refusal(&self, had_config: bool) -> HueLeftOutReason {
        hue_refusal_reason(
            had_config,
            self.outcome.hue_start_code.as_deref(),
            self.hue_start_details.as_deref(),
        )
    }

    async fn reconcile(&mut self) -> Result<Ending, String> {
        let intent = self.state.outputs.intent();
        if matches!(self.kind, TxKind::Refresh | TxKind::StripJoin { .. }) {
            if self.state.is_closing() {
                return Ok(Ending::ShuttingDown);
            }
            // An Off that shares this ticket has its own turn, with nothing to refresh before it.
            if intent.owes_off() {
                return Ok(Ending::Applied);
            }
            // A choice still to run shares the ticket, and plans with this strip in its own turn.
            if matches!(self.kind, TxKind::StripJoin { .. })
                && (intent.persist_mode || blocking(self.app, strips_are_current).await?)
            {
                return Ok(Ending::Applied);
            }
            let running = blocking(self.app, read_running).await?;
            // Nor before a request that takes an output out, which shares it too: an unplug or a Hue
            // release re-plans the mode itself, and a refusal here would end it first.
            if running_targets(&running)
                .iter()
                .any(|target| !intent.targets.contains(target))
            {
                return Ok(Ending::Applied);
            }
            // Nor while no strip is left for it: whatever took the last one out has a turn of its own, and
            // a switch from one strip to another waits for the second to open.
            if running_targets(&running).contains(&OutputTarget::Usb) && !usb_available(self.app) {
                return Ok(Ending::Applied);
            }
            return self.reconcile_refresh(&intent, &running).await;
        }
        if matches!(self.kind, TxKind::SinkJoin { .. }) {
            // Asked again in the turn: what ran before it may have answered the join.
            // A choice still to save shares this ticket and gets its own turn to answer.
            let running = blocking(self.app, read_running).await?;
            if intent.persist_mode
                || !sink_join_due(&intent, running.kind, &running_targets(&running))
                || !usb_available(self.app)
                || blocking(self.app, preview_owns_lights).await?
            {
                info!(
                    "[outputs] #{} strip join no longer due; nothing changed",
                    self.ticket
                );
                return Ok(Ending::Applied);
            }
        }
        // What ran before this turn ended the mode; a restart never lights one.
        if self.kind == TxKind::HueRestart && intent.kind == LightingModeKind::Off {
            return Ok(Ending::NothingRunning);
        }
        self.publish_phase(if intent.kind == LightingModeKind::Off {
            LightingPhase::Stopping
        } else {
            LightingPhase::Applying
        });
        if self.state.is_closing() {
            return Ok(Ending::ShuttingDown);
        }
        let running = blocking(self.app, read_running).await?;
        if let Some(trigger) = self.kind.release_trigger() {
            // An Off it overtook is this turn's to run, and to save.
            if running.kind == LightingModeKind::Off && !intent.owes_off() {
                self.state.tuning.close(None).await;
                self.stop_hue(trigger).await;
                self.commit().await;
                return Ok(Ending::Applied);
            }
        }
        if intent.kind == LightingModeKind::Off {
            let ending = self.reconcile_off(&intent, &running).await?;
            return Ok(self.or_without_a_picture(&running, ending));
        }
        let ending = self.reconcile_on(&intent, &running).await?;
        if matches!(ending, Ending::Superseded | Ending::ShuttingDown) {
            return Ok(ending);
        }
        let returning = self.kind.returns_until(&self.state.outputs);
        self.waits_for_sink = self.boot_sink_missing
            || self.returning_sink_failed.is_some()
            || (self.outcome.mode_ended && returning.is_some());
        if self.waits_for_sink {
            let listed = match (self.returning_sink_failed.take(), &self.kind) {
                (None, _) => Listed::Answers,
                (Some(failure), TxKind::BootSinkRetry { .. }) => Listed::FailedAgain(failure),
                (Some(failure), _) => Listed::Failed(failure),
            };
            let set = wait_for_local_sink(self.app, self.ticket, intent.kind, returning, listed);
            // Beside a refusal that left another mode running, the strip joins that one.
            let for_this_mode =
                self.carried || self.state.snapshot.read().mode.kind == LightingModeKind::Off;
            self.wait_set |= set && for_this_mode;
        }
        if self.wait_set {
            // It has not been refused yet.
            self.outcome.hue_not_started = None;
            if intent.persist_mode && !self.carried {
                persist_mode(self.app, &intent.kind, &self.state.tuning.stored());
            }
        } else if self.carries.is_some()
            && !self.carried
            && matches!(ending, Ending::Applied)
            && !self.superseded()
        {
            // No output was left to run it on, nor one to wait for.
            if intent.targets.contains(&OutputTarget::Usb) {
                // The strip that answered the wait has gone again.
                let gate = no_device_status();
                let reason = gate.code.clone();
                self.outcome.apply_status = Some(gate);
                return Ok(Ending::Refused(reason));
            }
            return Ok(Ending::StartFailed);
        }
        // Whatever carries it on: each turn is a new ticket, which ends the wait set by the one before.
        if self.carried
            && intent.kind == LightingModeKind::Ambilight
            && self
                .state
                .capture_watch
                .launch_without_a_picture()
                .is_some()
        {
            end_a_launch_without_a_picture(self.app, self.ticket);
        }
        Ok(ending)
    }

    /// The launch ended for want of a picture, and answers as one that could not start.
    fn or_without_a_picture(&mut self, ran: &LightingModeConfig, ending: Ending) -> Ending {
        let TxKind::NoPicture { reason } = &self.kind else {
            return ending;
        };
        if !matches!(ending, Ending::Applied) || ran.kind == LightingModeKind::Off {
            return ending;
        }
        self.outcome.mode_ended = true;
        self.outcome.apply_status = Some(worker_start_failed(ran.kind, Some(reason.clone())));
        Ending::StartFailed
    }

    async fn reconcile_off(
        &mut self,
        intent: &LightingIntent,
        running: &LightingModeConfig,
    ) -> Result<Ending, String> {
        let hue_up = self.hue_live() || self.driver.runtime_active();
        // Pressing Off — in a window, the popup or the tray — turns the lights
        // off. Every other way lighting ends lets them go back as they were.
        // Read off the intent: an unplug or a Hue release can take the Off's turn.
        // docs/architecture/lighting-transaction.md ("Off turns the lights off").
        let user_off = intent.owes_off();
        let hands_back = self.state.outputs.hands_back();
        let end = self.state.outputs.end_of(intent);
        let releasing = self.kind.release_trigger();
        let stop_hue = releasing.is_some()
            || if user_off && intent.persist_mode {
                // The user chose Off. As the frontend's Off did, a configured bridge
                // gets its stop even when no stream is known here, which also
                // cancels a retry. A target change while Off stops nothing.
                hue_up || self.hue_request().is_some()
            } else {
                hue_up && self.state.outputs.owner() == HueOwner::Transaction
            };
        if user_off || running.kind != LightingModeKind::Off {
            self.not_started.get_or_insert_default();
        }
        self.state.tuning.close(None).await;
        // The worker holds a handle on the Hue sender, which exits only once
        // every handle is gone, so the worker stops first — whatever its
        // targets. See docs/architecture/hue.md.
        let mut wled = None;
        let ends_a_mode = blocking(self.app, read_users_mode).await?.kind != LightingModeKind::Off;
        // A start from Off that panicked runs by no name, and may have left a colour that is sent again and again.
        if running.kind != LightingModeKind::Off || self.state.is_broken() {
            info!("[outputs] #{} stop lighting", self.ticket);
            match end_run(self.app, user_off).await {
                Ok(left) => wled = left,
                Err(error) => {
                    warn!("[outputs] stop_lighting before the Hue stop failed: {error}");
                    self.outcome.stop_failed.push(OutputTarget::Usb);
                }
            }
        } else if user_off && !hands_back {
            // A mode that ended by itself has left them lit, and this is the only way to put them out.
            wled = blank_what_ended(self.app, running.clone()).await?;
        }
        // Before the bridge is waited for, and whether or not the run could be stopped.
        if let Some((said, by)) = end {
            self.state.outputs.driven.ends(said, by);
        }
        // Read now, not from the request: the setting may have changed since
        // the mode started, and in another window.
        let hue_lights = if user_off && !hands_back {
            self.persisted()
                .map(|persisted| persisted.hue_off_behavior())
                .unwrap_or(HueLightsAfterStop::TurnOff)
        } else {
            HueLightsAfterStop::Restore
        };
        let app = self.app;
        let wled_off = async move {
            if let Some(wled) = wled {
                wled.switch_off(app).await;
            }
        };
        if stop_hue && self.superseded() {
            wled_off.await;
            return Ok(Ending::Superseded);
        }
        // Read off the intent, as `user_off` is: an unplug can take the leave's turn.
        let nobody_there = user_off && !intent.persist_mode;
        let hue_off = async {
            if stop_hue {
                self.publish_phase(LightingPhase::Stopping);
                self.stop_hue_then(
                    releasing.unwrap_or(HueRuntimeTriggerSource::ModeControl),
                    hue_lights,
                )
                .await;
            }
            if nobody_there {
                self.hand_back_the_test_stream().await;
            }
        };
        tokio::join!(hue_off, wled_off);
        if let Some(previous) = self.kind.selection_to_keep() {
            // Of a test or a picture over Off nothing of the user's ended.
            if self.state.outputs.has_no_light(intent) && ends_a_mode {
                self.state
                    .outputs
                    .update_intent(|intent| intent.keep_selected(&previous));
            }
        }
        self.held_out = Some(None);
        if intent.persist_mode {
            persist_mode(self.app, &intent.kind, &self.state.tuning.stored());
        }
        self.settle(|intent| {
            intent.persist_mode = false;
            intent.switch_off = false;
        });
        self.save_lights_out(intent);
        self.carried = true;
        self.commit().await;
        Ok(Ending::Applied)
    }

    /// A test's window cannot hand back the stream it opened from behind the lock, and an Off leaves it
    /// to that window.
    async fn hand_back_the_test_stream(&mut self) {
        let driver = Arc::clone(&self.driver);
        let released = lease_release(
            self.app,
            self.ticket,
            driver.as_ref(),
            &mut self.outcome,
            Returned::Everyone,
        )
        .await;
        if let Err(error) = released {
            warn!("[outputs] the stream a test opened was not handed back: {error}");
        }
    }

    async fn reconcile_on(
        &mut self,
        intent: &LightingIntent,
        running: &LightingModeConfig,
    ) -> Result<Ending, String> {
        let usb_present = usb_available(self.app);
        let usb_selected = intent.targets.contains(&OutputTarget::Usb);
        let restarting = self.kind == TxKind::HueRestart;
        // Both are about Hue: a strip that is not there is not their news.
        let only_hue = restarting || self.kind == TxKind::AreaChange;
        // Nor is it an app's: it stays selected, and joins once it connects.
        let for_an_app = matches!(self.kind, TxKind::AppLight { .. } | TxKind::AppLightOver);
        let switching = matches!(self.kind, TxKind::Lights { .. });
        let returns = self.kind.returns_until(&self.state.outputs).is_some();
        let want_usb = usb_selected
            && (usb_present
                || !(self.kind.is_boot() || returns || only_hue || for_an_app || switching));
        // Auto-reconnect is still settling the strip when the launch restore
        // runs, and one that slept with the computer is still waking after a return; the first local
        // sink to connect resumes it (`wait_for_local_sink`).
        self.boot_sink_missing =
            (self.kind == TxKind::Boot || returns) && usb_selected && !usb_present;
        // A strip that came up first resumes the mode on itself; Hue is the
        // held area's wait to bring back, or the unanswered bridge's, not this one's.
        let want_hue = intent.targets.contains(&OutputTarget::Hue)
            && self.kind.release_trigger().is_none()
            && !(matches!(self.kind, TxKind::BootSinkRetry { .. })
                && self.state.outputs.hue_waits_to_join());
        let running_before = running_targets(running);
        let hue_ran_before = running_before.contains(&OutputTarget::Hue);
        // A join keeps a reconnecting Hue as the settings refresh does: a start
        // answers "already active", and the gate would then stop the stream.
        let mut waive_hue_gate = matches!(self.kind, TxKind::SinkJoin { .. }) && hue_ran_before;

        self.state.tuning.close(Some(intent.kind)).await;

        // Phase 1 — Hue first: the worker is handed the stream it will drive,
        // so a stream that is not up yet leaves the worker without Hue. A
        // restart opens a fresh one whatever is up, on the saved area; a
        // worker already on Hue follows the slot to it.
        let mut hue_ok = !restarting && (self.hue_live() || waive_hue_gate);
        let mut had_config = true;
        let mut hue_moved = false;
        // Asked of one being brought back too: a start only says it is already
        // active, whichever area it is on.
        if want_hue && !restarting {
            if let Some(request) = self.hue_area_moved() {
                hue_moved = true;
                hue_ok = self.move_hue(request).await;
                if self.state.is_closing() {
                    return Ok(Ending::ShuttingDown);
                }
                if self.superseded() {
                    return Ok(Ending::Superseded);
                }
            }
        }
        if want_hue && !hue_ok && !hue_moved {
            match self.hue_request() {
                None => had_config = false,
                Some(request) => {
                    hue_ok = self.start_hue(request).await;
                    if self.state.is_closing() {
                        return Ok(Ending::ShuttingDown);
                    }
                    // Between sessions the runtime is active with no stream to show for it. The
                    // gate would refuse the mode, and leaving Hue out would stop the reconnect.
                    waive_hue_gate |= hue_ok && self.hue_was_already_active();
                }
            }
            if self.superseded() {
                return Ok(Ending::Superseded);
            }
        }

        let with_strip;
        let (intent, want_usb) = if want_hue && !usb_selected && self.strip_came_back() {
            with_strip = intent.with_usb();
            (&with_strip, true)
        } else {
            (intent, want_usb)
        };

        // Phase 2 — the mode, on what can run it.
        let mut run_on: Vec<OutputTarget> = Vec::new();
        if want_usb {
            run_on.push(OutputTarget::Usb);
        }
        if want_hue && hue_ok {
            run_on.push(OutputTarget::Hue);
        }
        let mut hue_left_out = want_hue && !hue_ok;
        // Choosing the running mode again is how the user restarts one whose capture died, and a new
        // Hue stream with no frames to carry would stay dark.
        let named_again = self.kind == TxKind::AppLight { named_again: true };
        let asks = intent.persist_mode || restarting || named_again || self.kind.is_a_press();
        let dead = asks && blocking(self.app, worker_dead).await?;
        let restart_dead_worker = (intent.persist_mode || restarting || named_again) && dead;
        let attempt = Attempt {
            kind: intent.kind,
            intent,
            running,
            hue_ran_before,
            had_config,
            waive_hue_gate,
            restart_dead_worker,
            outlives_its_capture: dead && !restart_dead_worker && intent.kind == running.kind,
        };

        if run_on.is_empty() && !self.lights_on() {
            // Nobody starts Hue again for an app's light, so it ends as with any last output that goes.
            let ends_with_hue =
                self.kind == TxKind::AreaChange && self.state.outputs.holds_app_light();
            if want_hue && !ends_with_hue {
                // Hue alone, and Hue did not come up: nothing to run it on.
                self.note_hue_not_started(had_config);
                let mut running_after = running.clone();
                // The stream it ran on has moved away and did not come back:
                // what ran has nothing left to drive.
                if hue_moved && running.kind != LightingModeKind::Off {
                    self.publish_phase(LightingPhase::Stopping);
                    match self.stop_lighting().await {
                        Ok(result) => running_after = result.mode,
                        Err(error) => {
                            warn!("[outputs] stop_lighting after a failed Hue move: {error}");
                            self.outcome.stop_failed.push(OutputTarget::Usb);
                        }
                    }
                }
                return self
                    .refuse(&attempt, running_after, "HUE_NOT_READY".to_string())
                    .await;
            }
            let ended = self.end_mode(running, hue_ran_before).await?;
            self.save_lights_out(intent);
            let outputs = &self.state.outputs;
            let has_a_light = !outputs.is_every_light_off(intent, self.persisted().as_ref());
            return Ok(match ended {
                Ending::Applied if intent.persist_mode && !has_a_light => Ending::NoLights,
                ended => ended,
            });
        }

        // Read before the checks: a retune that lands during them is still to be replayed.
        let generation = self.state.tuning.stored().generation;
        let unchanged = intent.kind == running.kind
            && run_on == running_before
            && !hue_moved
            && !restart_dead_worker
            && self.state.tuning.is_current()
            // A strip that came or went since shows only here: the kind and the targets are the same.
            && blocking(self.app, strips_are_current).await?;
        let mut running_after = running.clone();
        let mut gate_absorbed = false;
        let mut apply_code = None;
        if unchanged {
            self.applied_generation = generation;
            crate::commands::room_feed::refresh_later(self.app);
        } else {
            self.publish_phase(LightingPhase::Applying);
            let mut result = match self
                .apply_or_refuse(&attempt, &run_on, running.clone())
                .await?
            {
                Ok(result) => result,
                Err(ending) => return Ok(ending),
            };

            // The Hue gate refused a [usb, hue] run: run on USB alone. The
            // gate returns before the previous mode is touched, so this is a
            // clean second attempt; the stream this opened feeds nothing.
            if result.status.code == "HUE_NOT_READY" && (run_on.len() > 1 || self.lights_on()) {
                hue_left_out = true;
                if self.state.outputs.owner() == HueOwner::Transaction {
                    self.stop_hue(HueRuntimeTriggerSource::System).await;
                }
                run_on.retain(|t| *t == OutputTarget::Usb);
                if self.superseded() {
                    return Ok(Ending::Superseded);
                }
                result = match self.apply_or_refuse(&attempt, &run_on, result.mode).await? {
                    Ok(result) => result,
                    Err(ending) => return Ok(ending),
                };
            }

            // The device gate refused USB beside another output. It returned
            // before teardown, so the mode runs on the rest — the running mode
            // when USB was being added, the new choice when it was a mode — and
            // USB drops from this session's selection until a strip connects.
            if result.status.code == "DEVICE_NOT_CONNECTED"
                && (run_on.len() > 1 || self.lights_on())
            {
                run_on.retain(|t| *t != OutputTarget::Usb);
                gate_absorbed = run_on == running_before
                    && running.kind == intent.kind
                    && !self.state.outputs.shows_what_was_chosen_over();
                if gate_absorbed || blocking(self.app, |app| Ok(strip_ever_added(app))).await? {
                    self.drop_target(OutputTarget::Usb);
                } else {
                    // `usb` is only a fresh install's default then: no strip is missing.
                    self.state
                        .outputs
                        .update_intent(|intent| intent.miss(OutputTarget::Usb));
                }
                if !gate_absorbed {
                    if self.superseded() {
                        return Ok(Ending::Superseded);
                    }
                    result = match self.apply_or_refuse(&attempt, &run_on, result.mode).await? {
                        Ok(result) => result,
                        Err(ending) => return Ok(ending),
                    };
                }
            }
            result = match self.or_without_usb(&attempt, &mut run_on, result).await? {
                Ok(result) => result,
                Err(ending) => return Ok(ending),
            };
            if returns && usb_output_failed(&result) {
                // The list can still name a strip that went with the sleep: the port watcher did not run
                // meanwhile and needs two looks to call it lost.
                warn!(
                    "[outputs] #{} the strip is not awake yet: {:?}",
                    self.ticket, result.status.details
                );
                self.returning_sink_failed = Some(result.status.clone());
                return self.end_mode(&result.mode, hue_ran_before).await;
            }
            running_after = result.mode;
            apply_code = Some(result.status.code);
        }

        if apply_code.as_deref() == Some("LIGHTING_MODE_SHUTTING_DOWN") {
            return Ok(Ending::ShuttingDown);
        }
        let gated = apply_code.as_deref().is_some_and(is_gate_code) && !gate_absorbed;
        if gated || running_after.kind != intent.kind {
            let reason = apply_code.unwrap_or_default();
            if reason == "HUE_NOT_READY" && run_on == [OutputTarget::Hue] {
                self.note_hue_not_started(had_config);
            }
            return self.refuse(&attempt, running_after, reason).await;
        }

        let ran = running_targets(&running_after);
        if ran.contains(&OutputTarget::Hue) {
            self.held_out = Some(None);
            if self.state.outputs.owner() == HueOwner::Lease {
                // A mode started during a test adopts its stream; the lease
                // leaves it to the mode when it ends.
                self.state.outputs.set_owner(HueOwner::Transaction);
            }
        }
        if hue_left_out && (ran.contains(&OutputTarget::Usb) || running_after.with_lights) {
            let reason = self.hue_refusal(had_config);
            self.outcome.hue_left_out = Some(reason);
            self.drop_target(OutputTarget::Hue);
            if !self.maybe_schedule_rejoin(reason, had_config) {
                self.held_out = Some(Some(reason));
            }
        }

        // Phase 3 — Hue down, after the worker has let go of it.
        self.hue_down(&running_after, hue_ran_before).await;
        self.carried = true;
        self.commit().await;
        self.settle(|_| self.state.tuning.rest_at(None));
        if intent.persist_mode {
            // An Off that came during a slow Hue stop is dark, and saved, by now.
            if !self.state.outputs.off_waits_behind(self.ticket) {
                persist_mode(self.app, &intent.kind, &self.state.tuning.stored());
            }
            self.settle(|intent| intent.persist_mode = false);
        }
        Ok(Ending::Applied)
    }

    /// A strip that connects puts `usb` back in the session without a ticket, so one that did while this
    /// turn asked the bridge is missing from the intent it began with.
    fn strip_came_back(&self) -> bool {
        let selected = self.state.outputs.intent().targets;
        selected.contains(&OutputTarget::Usb) && usb_available(self.app)
    }

    /// Re-applies the running mode on what it runs on, so the payload is
    /// stamped from the settings as saved now. A mode that ended, or a test
    /// pattern or preview scene that owns the strip, is left alone.
    async fn reconcile_refresh(
        &mut self,
        intent: &LightingIntent,
        running: &LightingModeConfig,
    ) -> Result<Ending, String> {
        let display_chosen = self
            .state
            .outputs
            .display_chosen
            .swap(false, Ordering::SeqCst);
        if running.kind == LightingModeKind::Off || blocking(self.app, preview_owns_lights).await? {
            return Ok(Ending::Applied);
        }
        let mut targets = running_targets(running);
        let hue_ran_before = targets.contains(&OutputTarget::Hue);
        if targets.is_empty() && !self.lights_on() {
            // Whoever switched the last light off may have asked for another one, in a turn still to come.
            return if self.state.outputs.somebody_waits() {
                Ok(Ending::Applied)
            } else {
                self.end_mode(running, hue_ran_before).await
            };
        }
        self.state.tuning.close(Some(running.kind)).await;
        if hue_ran_before {
            if let Some(request) = self.hue_area_moved() {
                let moved = self.move_hue(request).await;
                if self.state.is_closing() {
                    return Ok(Ending::ShuttingDown);
                }
                if self.superseded() {
                    return Ok(Ending::Superseded);
                }
                if !moved {
                    let reason = self.hue_refusal(true);
                    targets.retain(|t| *t != OutputTarget::Hue);
                    if targets.is_empty() && !self.lights_on() {
                        return self.end_mode(running, hue_ran_before).await;
                    }
                    self.outcome.hue_left_out = Some(reason);
                    self.held_out = Some(Some(reason));
                    self.drop_target(OutputTarget::Hue);
                }
            }
        }
        self.publish_phase(LightingPhase::Applying);
        // What runs on Hue keeps it through a reconnect: the Hue gate would
        // refuse the whole re-apply, and the strip would never see the change.
        let waive_hue_gate = targets.contains(&OutputTarget::Hue);
        let attempt = Attempt {
            kind: running.kind,
            intent,
            running,
            hue_ran_before,
            had_config: true,
            waive_hue_gate,
            restart_dead_worker: display_chosen,
            outlives_its_capture: true,
        };
        let result = match self
            .apply_or_refuse(&attempt, &targets, running.clone())
            .await?
        {
            Ok(result) => result,
            Err(ending) => return Ok(ending),
        };
        // A cable just pulled: the watcher needs two polls to say so.
        let result = match self.or_without_usb(&attempt, &mut targets, result).await? {
            Ok(result) => result,
            Err(ending) => return Ok(ending),
        };
        if result.status.code == "LIGHTING_MODE_SHUTTING_DOWN" {
            return Ok(Ending::ShuttingDown);
        }
        if is_gate_code(&result.status.code) || result.mode.kind != running.kind {
            return self.refuse(&attempt, result.mode, result.status.code).await;
        }
        self.carried = true;
        self.commit().await;
        Ok(Ending::Applied)
    }

    /// `apply_waiving`, or the transaction's end when the apply broke rather than answered: a
    /// poisoned lock, a blocking task that died. `running_after` is what runs if it does.
    async fn apply_or_refuse(
        &mut self,
        attempt: &Attempt<'_>,
        targets: &[OutputTarget],
        running_after: LightingModeConfig,
    ) -> Result<Result<LightingModeCommandResult, Ending>, String> {
        match self
            .apply_waiving(
                &attempt.kind,
                targets,
                attempt.waive_hue_gate,
                attempt.restart_dead_worker,
                self.capture_started_by(attempt),
            )
            .await
        {
            Ok(result) => Ok(Ok(result)),
            Err(error) => {
                warn!("[outputs] #{} apply failed: {error}", self.ticket);
                self.refuse(attempt, running_after, error).await.map(Err)
            }
        }
    }

    /// `result`, or the apply that follows it when the local output failed its own start beside
    /// another output — a dead port after a replug, a WLED device that stopped answering. Unlike a
    /// gate refusal this comes after the teardown, so the mode starts again on the rest, and USB
    /// drops from the session's selection until a strip connects. One that is still there gets one more
    /// try without a connect. Any other failure (capture) still ends the mode.
    async fn or_without_usb(
        &mut self,
        attempt: &Attempt<'_>,
        run_on: &mut Vec<OutputTarget>,
        result: LightingModeCommandResult,
    ) -> Result<Result<LightingModeCommandResult, Ending>, String> {
        let result = match self.or_on_another_strip(attempt, run_on, result).await? {
            Ok(result) => result,
            Err(ending) => return Ok(Err(ending)),
        };
        let is_alone = run_on.len() < 2 && !self.lights_on();
        if !usb_output_failed(&result) || is_alone || !run_on.contains(&OutputTarget::Usb) {
            return Ok(Ok(result));
        }
        warn!(
            "[outputs] #{} the local output failed beside another; running without it: {:?}",
            self.ticket, result.status.details
        );
        run_on.retain(|t| *t != OutputTarget::Usb);
        self.drop_target(OutputTarget::Usb);
        if !self.kind.asks_again() {
            ask_for_output_again(self.app);
        }
        if self.superseded() {
            return Ok(Err(Ending::Superseded));
        }
        self.apply_or_refuse(attempt, run_on, result.mode).await
    }

    /// `result`, or the apply that follows it on another connected strip when the mode's own failed its
    /// start. The watcher moves a mode off an unplugged strip, but takes seconds to call it lost, and one
    /// that failed on it meanwhile had already ended, with a strip that works beside it.
    async fn or_on_another_strip(
        &mut self,
        attempt: &Attempt<'_>,
        run_on: &[OutputTarget],
        mut result: LightingModeCommandResult,
    ) -> Result<Result<LightingModeCommandResult, Ending>, String> {
        let mut moved = false;
        while usb_output_failed(&result) && run_on.contains(&OutputTarget::Usb) {
            let Some(failed) = self.aimed_at.take() else {
                break;
            };
            let reason = result.status.details.as_deref().unwrap_or_default();
            self.not_started.get_or_insert_default().push(NotStarted {
                output: failed.clone(),
                code: code_of(reason).to_string(),
            });
            self.failed_outputs.push(failed);
            if strip_to_drive_without(self.app, &self.failed_outputs).is_none() {
                break;
            }
            if self.superseded() {
                return Ok(Err(Ending::Superseded));
            }
            warn!(
                "[outputs] #{} {:?} failed; going on with another strip: {:?}",
                self.ticket, self.failed_outputs, result.status.details
            );
            result = match self.apply_or_refuse(attempt, run_on, result.mode).await? {
                Ok(result) => result,
                Err(ending) => return Ok(Err(ending)),
            };
            moved = true;
        }
        if moved && !usb_output_failed(&result) && !self.kind.asks_again() {
            ask_for_output_again(self.app);
        }
        Ok(Ok(result))
    }

    /// `target` did not run: it leaves this session's selection, never the saved one.
    fn drop_target(&mut self, target: OutputTarget) {
        self.outcome.dropped_targets.push(target);
        self.state.outputs.miss(self.ticket, target);
    }

    /// A refused choice ended the level on arrival, and what it would have replaced still runs at it.
    /// A newer request that names a mode has said its own by now; one about the outputs has not.
    fn keep_running_level(&self) {
        if !self.state.outputs.is_said_anew(self.ticket) {
            self.state.tuning.keep_level(self.shown_before.level);
        }
    }

    /// The lights `mode` ran on, which no target names, are all off by now. A test or a scene over it has the
    /// lights to itself, and the mode it interrupted is asked for again when it ends.
    async fn runs_on_nothing(&self, mode: &LightingModeConfig) -> Result<bool, String> {
        Ok(mode.kind != LightingModeKind::Off
            && running_targets(mode).is_empty()
            && !self.lights_on()
            && !blocking(self.app, preview_owns_lights).await?)
    }

    /// The mode did not run. What was running still runs — unless it drives a
    /// target the user has just deselected, which must not stay lit, or ran on
    /// lights that no target names and that are all off by now. A torn
    /// down mode (`running_after` Off) is a failed start, not a refusal.
    async fn refuse(
        &mut self,
        attempt: &Attempt<'_>,
        mut running_after: LightingModeConfig,
        reason: String,
    ) -> Result<Ending, String> {
        let &Attempt {
            intent,
            running,
            hue_ran_before,
            had_config,
            ..
        } = attempt;
        // The old run ended before the new one could not start, and its strips show its last frame.
        if running_after.kind == LightingModeKind::Off && running.kind != LightingModeKind::Off {
            darken_what_ended(self.app, running.clone()).await;
        }
        let deselected = running_targets(&running_after)
            .iter()
            .any(|target| !intent.targets.contains(target));
        let on_nothing = self.runs_on_nothing(&running_after).await?;
        if self.ends_an_app_light
            || (deselected && !self.kind.is_boot())
            || on_nothing
            || blocking(self.app, lights_one_that_is_off).await?
        {
            self.publish_phase(LightingPhase::Stopping);
            match self.stop_lighting().await {
                Ok(result) => running_after = result.mode,
                Err(error) => {
                    warn!("[outputs] stop_lighting after a refused re-apply failed: {error}");
                    self.outcome.stop_failed.push(OutputTarget::Usb);
                }
            }
        }
        self.hue_down(&running_after, hue_ran_before).await;
        // A test or a picture that lights on is no mode, and stands in the way of no wait.
        let runs = blocking(self.app, read_users_mode).await?.kind;
        self.kept = self.keep_for_the_launch(runs, &reason, had_config);
        if !self.kept {
            self.settle_kind(runs);
        }
        // Once the intent is settled: a wait that is answered at once writes it anew.
        self.maybe_schedule_resume(intent, runs, had_config);
        if runs != LightingModeKind::Off {
            self.keep_running_level();
        }
        // Before the commit, which would give what still runs the brightness of what did not.
        self.state.tuning.return_lent_brightness(self.ticket);
        if running_after.kind == LightingModeKind::Off && running.kind != LightingModeKind::Off {
            self.outcome.mode_ended = true;
            self.held_out = Some(None);
        }
        self.commit().await;
        let start_failed = running_after.kind == LightingModeKind::Off
            && !is_gate_code(&reason)
            && self
                .outcome
                .apply_status
                .as_ref()
                .is_some_and(|status| status.code == reason);
        if start_failed {
            Ok(Ending::StartFailed)
        } else {
            Ok(Ending::Refused(reason))
        }
    }

    /// Nothing is left to run the mode on: it ends, the way Off does, and the
    /// selection is kept for when the target comes back. Session only.
    async fn end_mode(
        &mut self,
        running: &LightingModeConfig,
        hue_ran_before: bool,
    ) -> Result<Ending, String> {
        if running.kind != LightingModeKind::Off {
            self.publish_phase(LightingPhase::Stopping);
            if let Err(error) = self.stop_lighting().await {
                warn!("[outputs] stop_lighting failed: {error}");
                self.outcome.stop_failed.push(OutputTarget::Usb);
            }
            self.outcome.mode_ended = true;
        }
        self.hue_down(&LightingModeConfig::default(), hue_ran_before)
            .await;
        let keep = self.kind.selection_to_keep();
        self.settle(|intent| {
            intent.run(LightingModeKind::Off);
            intent.persist_mode = false;
        });
        if let Some(before) = keep {
            self.state
                .outputs
                .update_intent(|intent| intent.keep_selected(&before));
        }
        self.held_out = Some(None);
        self.commit().await;
        Ok(Ending::Applied)
    }

    /// The user switched the last light off, which ends the mode for the next launch too, or that one lit by
    /// itself what every window calls off. Only the kind is written, since what else is saved of the mode is
    /// the user's already. For a user who is away, or an app the lights are off for, the mode ends with its return.
    /// A mode chosen with no light on is refused, and with nothing running before it that ends nothing. A Hue
    /// that is let go of with its area or its bridge was not switched off. Nor does a press end anything where
    /// nothing ran and a light that failed is still on: the next launch tries that one again.
    fn save_lights_out(&self, intent: &LightingIntent) {
        let outputs = &self.state.outputs;
        let ends_later = outputs.ends_with_its_return();
        let refused = matches!(self.kind, TxKind::Choice(_))
            && intent.persist_mode
            && !self.outcome.mode_ended;
        let let_go = self
            .kind
            .selection_to_keep()
            .is_some_and(|selected| !selected.is_empty());
        let ended = outputs.has_no_light(intent)
            && (self.outcome.mode_ended
                || outputs.is_every_light_off(intent, self.persisted().as_ref()));
        if !ended || self.kind.is_boot() || ends_later || refused || let_go {
            return;
        }
        // Under an app's light it is the user's own that is switched off with it.
        if intent.kind != LightingModeKind::Off && !outputs.rest_under_app_light() {
            let level = self.state.tuning.stored().level;
            self.state
                .tuning
                .rest_at(level.map(|level| (intent.kind, level)));
        }
        persist_lights_out(self.app);
    }

    /// Level-triggered release: a Hue stream the running mode does not use is
    /// stopped if this module opened it, or if the mode that used it is gone.
    /// A test lease's stream is its own to stop.
    async fn hue_down(&mut self, running_after: &LightingModeConfig, hue_ran_before: bool) {
        let needed = running_targets(running_after).contains(&OutputTarget::Hue);
        let releasing = self.kind.release_trigger();
        // A stop the bridge did not confirm left no owner, and the press that asks for it once more would
        // find nothing of its own to stop. One this turn made itself was asked for just now.
        let owed = matches!(self.kind, TxKind::Lights { hue_off: true, .. })
            && self.state.outputs.hue_stop_unconfirmed()
            && !self.outcome.stop_failed.contains(&OutputTarget::Hue);
        if needed || !(self.hue_live() || self.driver.runtime_active() || owed) {
            return;
        }
        let owner = self.state.outputs.owner();
        let ours = releasing.is_some() || owner == HueOwner::Transaction || hue_ran_before || owed;
        if !ours || (owner == HueOwner::Lease && releasing.is_none()) {
            return;
        }
        self.publish_phase(LightingPhase::Stopping);
        self.stop_hue(releasing.unwrap_or(HueRuntimeTriggerSource::System))
            .await;
    }

    /// Installs what retunes may reach now and applies one that arrived
    /// while this transaction ran.
    async fn commit(&mut self) {
        if self.carried {
            self.state.tuning.keep_lent_brightness(self.ticket);
        }
        let hue_output = self.driver.output_live();
        let accepting = blocking(self.app, move |app| {
            Ok(accepting_for_running(app, hue_output))
        })
        .await
        .unwrap_or(None);
        let landed = |stored: &StoredTuning, replay: Option<&LightingTuning>| {
            self.state
                .snapshot
                .amend(|snapshot| snapshot.follow(stored, replay));
        };
        self.state
            .tuning
            .commit(accepting, self.applied_generation, self.carried, landed)
            .await;
    }

    fn settle(&self, change: impl FnOnce(&mut LightingIntent)) {
        let shares = self.kind.shares_a_ticket();
        self.state.outputs.settle_mode(self.ticket, shares, change);
    }

    /// What was asked for did not run: the intent follows what does, so a
    /// later reconcile does not retry a choice that was already answered.
    fn settle_kind(&self, kind: LightingModeKind) {
        self.settle(|intent| {
            if intent.kind != kind {
                intent.run(kind);
                intent.persist_mode = false;
            }
        });
    }

    /// A launch whose restore a held area refused waits for it once. So does one that ran on the strip
    /// until that was unplugged.
    fn maybe_schedule_resume(
        &mut self,
        intent: &LightingIntent,
        runs: LightingModeKind,
        had_config: bool,
    ) {
        if !self.kind.waits_for_hue() || !had_config || runs != LightingModeKind::Off {
            return;
        }
        let plan = BootRetryPlan::Resume {
            kind: intent.kind,
            left_out: self.hue_refusal(had_config),
            since: self.ticket,
        };
        self.wait_for_hue(plan, had_config);
    }

    /// Sets the wait the start's refusal calls for, unless a request that has arrived since is the
    /// answer to it. Asked again once it is set, as `wait_for_local_sink` does. `true` when the area
    /// is waited for.
    fn wait_for_hue(&mut self, plan: BootRetryPlan, had_config: bool) -> bool {
        // A choice somebody waits to hear of is refused at once for what will not pass.
        let for_good = self.carries.is_some() && !self.hue_is_late(had_config);
        if for_good || self.state.outputs.has_answered(plan) {
            return false;
        }
        let scheduled = self.schedule_hue_wait(plan, had_config);
        if self.state.outputs.has_answered(plan) {
            cancel_boot_retry(self.app, "a newer request came first");
        }
        scheduled
    }

    fn schedule_hue_wait(&mut self, plan: BootRetryPlan, had_config: bool) -> bool {
        if self.outcome.hue_start_code.as_deref() != Some("CONFIG_NOT_READY_GATE_BLOCKED") {
            self.wait_set |= self.maybe_park(plan, had_config);
            return false;
        }
        let Some(request) = self.hue_request() else {
            return false;
        };
        schedule_boot_retry(self.app, plan, request);
        self.wait_set = true;
        true
    }

    /// The same wait for a restore running on USB with Hue left out, one whose strip came back before
    /// its unplug was over included. Its first probe decides the notice, so nothing is raised yet.
    fn maybe_schedule_rejoin(&mut self, left_out: HueLeftOutReason, had_config: bool) -> bool {
        if !self.kind.waits_for_hue() || !had_config {
            return false;
        }
        let plan = BootRetryPlan::Rejoin {
            left_out,
            since: self.ticket,
        };
        self.wait_for_hue(plan, had_config)
    }

    /// A launch whose Hue start failed for a bridge that did not answer —
    /// Wi-Fi not up yet at login — waits for the health monitor to see it
    /// answer. The gate's refusal gets there through the area wait instead.
    fn maybe_park(&self, plan: BootRetryPlan, had_config: bool) -> bool {
        let refused = self
            .outcome
            .hue_start_code
            .as_deref()
            .is_some_and(|code| !is_hue_start_ok(code));
        refused
            && self.hue_refusal(had_config) == HueLeftOutReason::Unreachable
            && park_boot_hue(self.app, plan)
    }

    /// The choice `LightingIntent::chosen_from` names is neither lit nor answered by this turn, and
    /// something is still to do either.
    fn leaves_the_choice_open(&self, lit: bool) -> bool {
        match self.kind {
            // The request whose ticket it runs on has a turn of its own.
            _ if self.kind.shares_a_ticket() => true,
            _ if lit => false,
            // The return brings it back.
            TxKind::Away { .. } => true,
            TxKind::Boot if !self.wait_set => self.carries.is_none(),
            // A window's choice, cut off by a reload, waits as the launch's own light does.
            _ if self.wait_set => self.carries == Some(LightingOrigin::Tray),
            _ => self.kept || self.state.outputs.waiting_mode().is_some(),
        }
    }

    /// What should run is dark for want of its strip, unplugged or gone at the return: a scene comes back at
    /// its level when it is lit again, as one that was switched off does. Not where a press was refused, nor
    /// where the user let go of the last light.
    fn rest_what_went_with_its_strip(&self) {
        let by_hand = self.kind.is_a_press()
            || matches!(
                self.kind,
                TxKind::Release { .. }
                    | TxKind::UsbGone {
                        gone: Gone::Released,
                        ..
                    }
            );
        let intent = self.state.outputs.intent();
        let on_a_strip = [&intent.targets, &intent.missing]
            .iter()
            .any(|outputs| outputs.contains(&OutputTarget::Usb));
        let strip_is_gone =
            on_a_strip && (!self.failed_outputs.is_empty() || !usb_available(self.app));
        if by_hand
            || self.asked == LightingModeKind::Off
            || intent.persist_mode
            || !strip_is_gone
            || self.state.snapshot.read().mode.kind != LightingModeKind::Off
        {
            return;
        }
        let tuning = &self.state.tuning;
        self.settle(|_| {
            if self.state.outputs.rest_under_app_light() {
                return;
            }
            if let Some(scene) = scene_put_out(tuning, self.asked, &self.shown_before) {
                tuning.rest_at(Some(scene));
            }
        });
    }

    fn finish(mut self, ending: Ending) -> ApplyOutputsResult {
        if !matches!(ending, Ending::Superseded | Ending::ShuttingDown) {
            // For the ends that are no refusal: no light on, a strip with no layout.
            self.state.tuning.return_lent_brightness(self.ticket);
            self.rest_what_went_with_its_strip();
        }
        if let Some(not_started) = self.not_started.take() {
            let registry = self.app.state::<LocalOutputRegistry>();
            if registry.turn_ended(not_started) {
                crate::lights::note_changed(self.app);
            }
        }
        let status = match ending {
            Ending::Superseded => outputs_status(
                "OUTPUTS_SUPERSEDED",
                "A newer lighting request took over.",
                None,
            ),
            Ending::ShuttingDown => outputs_status(
                "OUTPUTS_SHUTTING_DOWN",
                "The app is shutting down; nothing new was started.",
                None,
            ),
            Ending::Refused(reason) => refused_status(reason),
            Ending::NoLights => no_lights_status(),
            Ending::NothingRunning => nothing_running_status(),
            Ending::StartFailed => start_failed_status(self.outcome.apply_status.as_ref()),
            Ending::Applied
                if self.outcome.hue_left_out.is_some()
                    || !self.outcome.stop_failed.is_empty()
                    || !self.outcome.dropped_targets.is_empty() =>
            {
                outputs_status(
                    "OUTPUTS_APPLIED_PARTIAL",
                    "The lighting mode runs, but not on every output asked for.",
                    None,
                )
            }
            Ending::Applied => outputs_status("OUTPUTS_APPLIED", "Lighting updated.", None),
        };
        let superseded = status.code == "OUTPUTS_SUPERSEDED";
        let snapshot = if superseded {
            self.state.snapshot.read()
        } else {
            let intent = self.state.outputs.intent();
            let held_out = self.held_out;
            let ticket = self.ticket;
            let hue_live = self.driver.runtime_active();
            let hue_unconfirmed = self.state.outputs.hue_stop_unconfirmed();
            // Every choice's answer rides the snapshot, whoever made it: the
            // tray has no reply to read and the main window did not ask.
            // So does the end of a launch nobody waits for any more.
            let left_to_the_launch = self.kept || self.state.outputs.is_carried_on(ticket);
            let kept = self.kept;
            let lit = self.state.snapshot.read().mode.kind != LightingModeKind::Off;
            let answers = match self.kind {
                TxKind::Choice(_) if left_to_the_launch => None,
                TxKind::Choice(origin) | TxKind::Lights { origin, .. } => Some(origin),
                TxKind::Boot if !self.wait_set => self.carries,
                TxKind::BootRetry | TxKind::BootSinkRetry { returning: None } if !lit => {
                    match self.state.outputs.take_left_choice(ticket) {
                        LeftChoice::Unanswered(origin) => Some(origin),
                        LeftChoice::Nobody | LeftChoice::StillWaits => None,
                    }
                }
                TxKind::NoPicture { .. } if self.outcome.mode_ended => Some(LightingOrigin::Boot),
                _ => None,
            };
            let last_outcome = answers.map(|origin| LightingOutcome {
                request_id: ticket,
                origin,
                kind: self.asked,
                status: status.clone(),
                outcome: self.outcome.clone(),
            });
            if !self.leaves_the_choice_open(lit) {
                self.settle(|intent| intent.chosen_from = None);
            }
            let tuning = &self.state.tuning;
            let ended_by_unplug = self.outcome.mode_ended
                && !self.waits_for_sink
                && matches!(
                    self.kind,
                    TxKind::UsbGone {
                        gone: Gone::Unplugged,
                        ..
                    }
                );
            let publish = |lights: LightCounts| {
                self.state.snapshot.publish(self.app, |snapshot| {
                    lights.show_in(snapshot);
                    // A Hue stop after the last apply changed what is driven.
                    let mode = snapshot.mode.clone();
                    snapshot.set_running(&mode, hue_live, hue_unconfirmed);
                    // Asked anew: lights that are off already are not put out again for an app.
                    snapshot.for_app = self.state.outputs.shows_for_app(mode.kind);
                    // Off carries no payload: the user's value says what a lit mode would run at.
                    // Read here, or a dim since would be written over.
                    if let Some(brightness) = tuning.brightness() {
                        snapshot.brightness = brightness;
                    }
                    snapshot.phase = LightingPhase::Idle;
                    snapshot.request_id = Some(ticket);
                    snapshot.select(&intent);
                    if let Some(held_out) = held_out {
                        snapshot.hue_held_out_reason = held_out;
                    }
                    if ended_by_unplug {
                        snapshot.usb_held_out_reason = Some(UsbHeldOutReason::UnpluggedLightsOff);
                    } else if mode.kind != LightingModeKind::Off
                        && snapshot.usb_held_out_reason
                            == Some(UsbHeldOutReason::UnpluggedLightsOff)
                    {
                        // The launch's wait for Hue brought the mode back without the strip.
                        snapshot.usb_held_out_reason = Some(UsbHeldOutReason::Unplugged);
                    }
                    // An older refusal is no news beside a choice that is still to come up.
                    if kept || last_outcome.is_some() {
                        snapshot.last_outcome = last_outcome;
                    }
                })
            };
            count_lights(self.app, publish)
        };
        info!(
            "[outputs] #{} {} — running {:?} on {:?}",
            self.ticket, status.code, snapshot.mode.kind, snapshot.active_targets
        );
        ApplyOutputsResult {
            status,
            request_id: self.ticket,
            snapshot,
            outcome: self.outcome,
        }
    }
}

pub(super) async fn run_ticketed<R: Runtime>(
    app: &AppHandle<R>,
    ticket: u64,
    kind: TxKind,
) -> Result<ApplyOutputsResult, String> {
    let state = app.state::<LightingRuntimeState>();
    let _turn = state.take_turn().await;
    let result = run_in_turn(app, ticket, kind).await;
    note_end_of_app_light(app);
    result
}

/// `run_ticketed` for a caller that has the turn already.
pub(super) async fn run_in_turn<R: Runtime>(
    app: &AppHandle<R>,
    ticket: u64,
    kind: TxKind,
) -> Result<ApplyOutputsResult, String> {
    let state = app.state::<LightingRuntimeState>();
    let _over = EndOfTurn {
        outputs: &state.outputs,
        // Another's ticket is answered by the turn of whoever took it, which may still be to come.
        ticket: (!kind.shares_a_ticket()).then_some(ticket),
    };
    let ends_an_app_light = state.outputs.shows_an_app_light_that_is_over();
    run_transaction(app, ticket, kind, ends_an_app_light).await
}

/// Says that the turn is over however it ends: a ticket nobody answers would be waited for without end.
struct EndOfTurn<'a> {
    outputs: &'a OutputsState,
    ticket: Option<u64>,
}

impl Drop for EndOfTurn<'_> {
    fn drop(&mut self) {
        self.outputs.turn_is_over(self.ticket);
    }
}

async fn run_transaction<R: Runtime>(
    app: &AppHandle<R>,
    ticket: u64,
    kind: TxKind,
    ends_an_app_light: bool,
) -> Result<ApplyOutputsResult, String> {
    let state = app.state::<LightingRuntimeState>();
    let mut transaction = Transaction::new(app, ticket, kind);
    transaction.ends_an_app_light = ends_an_app_light;
    if transaction.superseded() {
        return Ok(transaction.finish(Ending::Superseded));
    }
    match transaction.reconcile().await {
        Ok(ending) => {
            // On a shared ticket the choice made over an app's light has its own turn to come.
            if !matches!(ending, Ending::Superseded) && !transaction.kind.shares_a_ticket() {
                // Before the answer is published, which says what runs.
                Box::pin(end_left_showing(app, ticket)).await;
            }
            if !matches!(ending, Ending::Superseded)
                && !transaction.kind.shares_a_ticket()
                && !transaction.kept
            {
                transaction.settle(|intent| intent.launching = false);
            }
            Ok(transaction.finish(ending))
        }
        Err(error) => {
            let ticket = transaction.ticket;
            state.snapshot.publish(app, |snapshot| {
                snapshot.phase = LightingPhase::Idle;
                snapshot.request_id = Some(ticket);
            });
            Err(error)
        }
    }
}

/// A request that names an output this build does not know. Nothing was
/// recorded, saved or touched.
pub(super) fn invalid_request<R: Runtime>(
    app: &AppHandle<R>,
    reason: String,
) -> ApplyOutputsResult {
    let state = app.state::<LightingRuntimeState>();
    warn!("[outputs] request refused: {reason}");
    ApplyOutputsResult {
        status: outputs_status(
            "OUTPUTS_INVALID_REQUEST",
            "The lighting request named an output that does not exist; nothing was changed.",
            Some(reason),
        ),
        request_id: state.outputs.lease_id(),
        snapshot: state.snapshot.read(),
        outcome: ApplyOutputsOutcome::default(),
    }
}

/// The body of `apply_outputs`, over an `AppHandle` so tests drive it directly.
pub(crate) async fn apply_outputs_with<R: Runtime>(
    app: &AppHandle<R>,
    request: ApplyOutputsRequest,
) -> Result<ApplyOutputsResult, String> {
    let by = AskedBy::hand(adjusts_what_runs(app, &request));
    apply_outputs_saving(app, request, SaveTargets::Changes, by, None).await
}

/// `apply_outputs_with` for a request that is known to change the look that runs and to pick no light.
pub(super) async fn adjust_outputs_with<R: Runtime>(
    app: &AppHandle<R>,
    request: ApplyOutputsRequest,
) -> Result<ApplyOutputsResult, String> {
    apply_outputs_saving(
        app,
        request,
        SaveTargets::Changes,
        AskedBy::hand(true),
        None,
    )
    .await
}

/// A light that is switched on is taken back from whoever has it.
fn presses_of(choice: &LightChoice) -> Vec<Press> {
    let on = choice.iter().filter(|(_, on)| **on);
    on.map(|(id, _)| Press::One(id.clone())).collect()
}

fn named_lights<R: Runtime>(app: &AppHandle<R>, choice: &LightChoice) -> NamedLights {
    let strips = shell_state::persisted(app).map(|saved| saved.strips());
    NamedLights::of(choice, &strips.unwrap_or_default())
}

/// The rest of a choice that switches lights, for one whose write also changed the lights themselves: `choice`
/// is saved by now, with what `switched` says it did.
pub(crate) async fn follow_switched<R: Runtime>(
    app: &AppHandle<R>,
    choice: &LightChoice,
    switched: Switched,
) -> Result<ApplyOutputsResult, String> {
    let request = ApplyOutputsRequest {
        mode: None,
        targets: None,
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    };
    let saved = Some((named_lights(app, choice), switched, presses_of(choice)));
    apply_outputs_saving(
        app,
        request,
        SaveTargets::Changes,
        AskedBy::hand(false),
        saved,
    )
    .await
}

/// The user's outputs are `targets` from here on, whatever this session made of them: forgetting a
/// bridge takes Hue out of the session first, so against that there is nothing left to change.
pub(crate) async fn choose_targets_outright<R: Runtime>(
    app: &AppHandle<R>,
    targets: Vec<String>,
) -> Result<ApplyOutputsResult, String> {
    let request = ApplyOutputsRequest {
        mode: None,
        targets: Some(targets),
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    };
    apply_outputs_saving(
        app,
        request,
        SaveTargets::Outright,
        AskedBy::hand(false),
        None,
    )
    .await
}

/// Whose request it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum AskedBy {
    /// The user's, or the app's own. `adjusts`: it changes the look that runs and picks no light.
    Hand { adjusts: bool },
    /// A program outside the app, which asked when `since` was the newest ticket.
    Outside { since: u64 },
    /// The schedule, whose time came when `since` was the newest ticket. It gives way as a program does.
    Schedule { since: u64 },
}

impl AskedBy {
    pub(super) fn hand(adjusts: bool) -> Self {
        Self::Hand { adjusts }
    }

    /// For the log.
    pub(super) fn said(self) -> &'static str {
        match self {
            Self::Hand { .. } => "asked by hand",
            Self::Outside { .. } => "asked from outside",
            Self::Schedule { .. } => "asked by the schedule",
        }
    }
}

pub(super) async fn apply_outputs_saving<R: Runtime>(
    app: &AppHandle<R>,
    request: ApplyOutputsRequest,
    save: SaveTargets,
    by: AskedBy,
    saved: Option<(NamedLights, Switched, Vec<Press>)>,
) -> Result<ApplyOutputsResult, String> {
    let adjusts = by == AskedBy::hand(true);
    let changes = request
        .mode
        .as_ref()
        .filter(|_| adjusts && request.targets.is_none() && request.lights.is_none());
    if let Some(mode) = changes {
        if let Some(changed) = change_the_run(app, mode, request.scene).await? {
            return Ok(changed);
        }
    }
    let targets = match request.targets.as_ref().map(parse_targets).transpose() {
        Ok(targets) => targets,
        Err(reason) => return Ok(invalid_request(app, reason)),
    };
    let lights = request.lights.filter(|lights| !lights.is_empty());
    if lights.is_some() && (targets.is_some() || !request.origin.is_choice()) {
        let reason = "lights are switched by a choice, and not beside outputs".to_string();
        return Ok(invalid_request(app, reason));
    }
    let mut presses = lights.as_ref().map(presses_of).unwrap_or_default();
    let (saved_lights, saved) = saved
        .map(|(named, switched, its_presses)| {
            presses.extend(its_presses);
            (named, switched)
        })
        .unzip();
    let named = lights.as_ref().map(|lights| named_lights(app, lights));
    let named = named.or(saved_lights);
    let mut switched = match lights {
        None => saved.unwrap_or_default(),
        // Before the ticket: every turn plans with what is saved, this one's and any ahead of it.
        Some(lights) => match switch_saved(app, lights).await {
            Ok(switched) => switched,
            Err(NotSwitched::Unknown(id)) => {
                return Ok(invalid_request(app, format!("unknown light \"{id}\"")))
            }
            Err(NotSwitched::NotSaved(error)) => return Ok(not_saved(app, error)),
        },
    };
    let mut request = Request {
        mode: request.mode,
        targets,
        lights: named,
        origin: request.origin,
        scene: request.scene,
        by_hand: matches!(by, AskedBy::Hand { .. }),
    };
    if request.origin == LightingOrigin::LeaseHue {
        return lease_hue(app, request).await;
    }
    let state = app.state::<LightingRuntimeState>();

    // One asked for from outside is no choice that keeps the light of an app out.
    let by_hand = request.by_hand && request.mode.is_some() && request.origin.is_choice();
    if by_hand && !adjusts {
        // Before the ticket: an answer of the rule for apps made until now is late from here on.
        crate::app_light::hand_choice(app);
    }

    let persisted = shell_state::persisted(app);
    let running = state.snapshot.read().mode;
    let running_kind = running.kind;
    let saved_now = || shell_state::persisted(app);
    let mut untold = None;
    let outside = match by {
        AskedBy::Outside { since } | AskedBy::Schedule { since } if request.mode.is_some() => {
            let arrived = state.outputs.record_from_outside(
                since,
                &request,
                running_kind,
                persisted.as_ref(),
                saved_now,
            );
            match arrived {
                Err(status) if request.lights.is_none() => {
                    return Ok(untouched(app, status));
                }
                Err(status) => {
                    // The lights are switched by now, and what runs follows them.
                    untold = matches!(by, AskedBy::Schedule { .. }).then_some(status);
                    request.mode = None;
                    request.scene = None;
                    None
                }
                Ok(arrival) => Some(arrival),
            }
        }
        _ => None,
    };
    let Arrival {
        ticket,
        to_save,
        runs_already,
        before,
        carries_choice,
        goes_on,
        first_launch,
        taken,
        carries_on,
        put_out,
    } = outside.unwrap_or_else(|| {
        state
            .outputs
            .record_arrival(&request, running_kind, persisted.as_ref(), save, saved_now)
    });
    if adjusts && taken.is_some() {
        // An app's light started just now, and is over all the same.
        crate::app_light::hand_choice(app);
    }
    let lights_a_mode = |mode: &LightingModeConfig| mode.kind != LightingModeKind::Off;
    if request.origin.is_choice() && request.mode.as_ref().is_some_and(lights_a_mode) {
        presses.push(Press::All);
    }
    // A light that is in somebody's own app is taken from it by a hand alone.
    for press in presses.into_iter().filter(|_| request.by_hand) {
        state.outputs.driven.press(press, ticket);
    }
    let kind = match request.origin {
        LightingOrigin::Boot => TxKind::Boot,
        _ if carries_on.is_some_and(|waits| waits.launching) => TxKind::Boot,
        _ if carries_on.is_some() => TxKind::Away { resume: true },
        origin => match &request.lights {
            Some(lights) if request.mode.is_none() => TxKind::Lights {
                origin,
                hue_off: lights.hue == Some(false),
            },
            _ => TxKind::Choice(origin),
        },
    };
    let app_response = taken.as_ref().map(|taken| taken.response_shown);
    let running = match taken {
        Some(taken) => {
            state.tuning.take_looks(taken.looks);
            if taken.lights_owed {
                crate::schedule::forget_owed_lights(app);
            }
            // What runs is the app's, which nothing of the user's is read off.
            LightingModeConfig::default()
        }
        None => running,
    };
    // After the ticket, or the picture's end would light the interrupted mode ahead of an Off.
    let chosen = request.mode.is_some() || request.targets.is_some() || request.lights.is_some();
    let picture = (request.origin.is_choice() && chosen)
        .then(|| choice_pressed(app))
        .flatten();
    // After the ticket: a launch restore still running sets its wait, then looks for a newer one.
    answer_boot_waits(
        app,
        request.mode.is_some() || request.origin == LightingOrigin::Boot,
        request.targets.as_ref(),
    );
    if let Some(lights) = request.lights {
        answer_waits_for_lights(app, lights, carries_on.is_some());
    }
    match (&request.mode, request.origin) {
        (Some(mode), _) => {
            // Stamped here, not only when applied, so what is saved carries it.
            let effect = mode.effect.clone().map(normalize_effect);
            let mut ambilight = mode.ambilight.clone();
            if let Some(ambilight) = ambilight.as_mut() {
                state.tuning.recall_delay(ambilight, || {
                    persisted.as_ref().and_then(PersistedShellState::ambilight)
                });
            }
            let mut solid = mode.solid.clone();
            if let Some(solid) = solid.as_mut() {
                state
                    .tuning
                    .recall_painted(solid, || persisted.as_ref()?.lighting_mode()?.solid);
            }
            // A payload of the chosen kind chose the brightness too, unless it is a scene's; the kind
            // alone keeps the user's.
            let brightness = mode.chosen_brightness();
            let started_again = brightness.is_none() && runs_already;
            if before.is_none() && running_kind == LightingModeKind::Off {
                // The light of last time, on or off then: what the tray turns on or off before the page is
                // there.
                let last = persisted
                    .as_ref()
                    .and_then(PersistedShellState::last_scene_level);
                state.tuning.rest_at(last);
            }
            let before = before.unwrap_or(running_kind);
            if mode.kind == LightingModeKind::Off {
                let lit = put_out.map_or(before, |put_out| put_out.kind);
                rest_the_scene(&state.tuning, lit, &running);
            }
            let level = match request.scene {
                // The running mode asked for once more, after its capture or worker died.
                _ if started_again => None,
                Some(scene) => Some(scene.level()),
                // The lights turned on again.
                None if brightness.is_none() && before == LightingModeKind::Off => {
                    Some(state.tuning.level_at_rest(mode.kind))
                }
                None => Some(None),
            };
            if request.scene.is_some() || (request.origin.is_choice() && brightness.is_none()) {
                state.tuning.recall_brightness(|| {
                    persisted
                        .as_ref()
                        .map(PersistedShellState::lighting_brightness)
                });
            }
            // One that was asked for before this and never ran is no brightness of the user's.
            state.tuning.return_lent_brightness(ticket);
            if !request.by_hand && brightness.is_some() && request.scene.is_none() {
                state.tuning.lend_brightness(ticket);
            }
            state.tuning.store(
                solid.as_ref(),
                ambilight.as_ref(),
                effect.as_ref(),
                brightness.filter(|_| request.scene.is_none()),
                level,
            );
            if request.origin.is_choice()
                && mode.kind == LightingModeKind::Effect
                && running_kind != LightingModeKind::Effect
            {
                let saved = persisted
                    .as_ref()
                    .and_then(PersistedShellState::lighting_mode)
                    .and_then(|saved| saved.effect);
                state.tuning.restart_sunrise(saved.as_ref());
            }
        }
        (None, LightingOrigin::Boot) => {
            if let Some(persisted) = persisted.as_ref() {
                let mode = persisted.lighting_mode();
                if goes_on {
                    let brightness = persisted.lighting_brightness();
                    state.tuning.fill(mode.unwrap_or_default(), brightness);
                } else {
                    state.tuning.store(
                        mode.as_ref()
                            .and_then(|mode| mode.solid.clone())
                            .map(SolidColorPayload::said_in_full)
                            .as_ref(),
                        mode.as_ref().and_then(|mode| mode.ambilight.as_ref()),
                        mode.as_ref().and_then(|mode| mode.effect.as_ref()),
                        Some(persisted.lighting_brightness()),
                        Some(persisted.scene_level()),
                    );
                    state.tuning.rest_at(persisted.last_scene_level());
                }
            }
        }
        _ => {}
    }
    if request.origin == LightingOrigin::Boot {
        // The launch's answer about the strip, whichever of the two came first.
        let refused = state.outputs.usb_refused.load(Ordering::SeqCst)
            && state.outputs.intent().missing.contains(&OutputTarget::Usb);
        let unasked = state.outputs.unasked_output();
        let intent = state.outputs.intent();
        state.snapshot.publish(app, |snapshot| {
            // Before the bridge is waited for: a switch sends what is selected here, one light changed.
            snapshot.select(&intent);
            snapshot.usb_held_out_reason =
                refused.then_some(UsbHeldOutReason::PortRefused).or(unasked);
            // The page takes what it finds for old news. A press the tray could not answer is told as
            // one of now, unless a newer choice is on its way.
            let untold = snapshot.last_outcome.as_mut().filter(|answer| {
                first_launch
                    && !carries_choice
                    && answer.origin == LightingOrigin::Tray
                    && !answer.status.code.starts_with("OUTPUTS_APPLIED")
            });
            if let Some(answer) = untold {
                answer.request_id = ticket;
            }
        });
    }
    if request.origin.is_choice() && chosen {
        // A new choice answers "is Hue in the mode" afresh, and "is the strip". A mode picked for the
        // other lights says nothing about a strip that waits with `usb` off.
        let unasked = state.outputs.unasked_output();
        let intent = state.outputs.intent();
        let only_strips =
            request.mode.is_none() && request.lights.is_some_and(|lights| lights.hue.is_none());
        let about_hue = !only_strips;
        state.snapshot.publish(app, |snapshot| {
            snapshot.select(&intent);
            if about_hue {
                snapshot.hue_held_out_reason = None;
            }
            snapshot.usb_held_out_reason = unasked;
        });
    }
    if let Some(shown) = app_response {
        let scene = request.scene.and(request.mode.as_ref());
        settle_the_response(app, shown, scene).await;
    }
    if let Some(targets) = to_save {
        switched = save_outputs(app, &targets).await;
    }
    let leaving = leave(app, switched.off);
    if let Some(connected) = connect_missing(app, switched.on) {
        // Only a mode that runs waits, and only with nothing else to run on until then: what is late joins
        // it. A choice by output has no light of its own to say that the strip is still to come.
        let runs = state.outputs.intent().kind != LightingModeKind::Off;
        let joins = matches!(kind, TxKind::Lights { .. }) && has_something_to_light(app);
        if runs && !joins && carries_on.is_none() {
            wait_for_strips(app, ticket, connected).await;
        }
    }
    if request.origin == LightingOrigin::Boot {
        launch_gathered(app).await;
    }
    let mut result = run_ticketed(app, ticket, kind).await;
    if !leaving.is_empty() {
        let overtaken = result
            .as_ref()
            .is_ok_and(|result| result.status.code == "OUTPUTS_SUPERSEDED");
        if overtaken {
            let_go_later(app, leaving);
        } else {
            let_go_of(app, leaving).await;
            if let Ok(result) = result.as_mut() {
                result.snapshot = state.snapshot.read();
            }
        }
    }
    choice_answered(app, picture);
    if request.origin == LightingOrigin::Boot {
        crate::app_light::ready(app);
    }
    if let (Some(status), Ok(result)) = (untold, result.as_mut()) {
        // An entry is the whole light, so one that only switched is not done.
        result.status = status;
    }
    result
}

/// Nothing was switched, since it could not be saved, and what runs still runs.
fn not_saved<R: Runtime>(app: &AppHandle<R>, reason: String) -> ApplyOutputsResult {
    warn!("[outputs] the lights were not switched: {reason}");
    untouched(app, refused_status(reason))
}

/// An answer that took no ticket.
pub(super) fn untouched<R: Runtime>(
    app: &AppHandle<R>,
    status: CommandStatus,
) -> ApplyOutputsResult {
    let state = app.state::<LightingRuntimeState>();
    ApplyOutputsResult {
        status,
        request_id: state.outputs.lease_id(),
        snapshot: state.snapshot.read(),
        outcome: ApplyOutputsOutcome::default(),
    }
}

/// A start for a press made a while ago finds nobody there: the lights stay dark, and the return has nothing
/// of it to bring back.
pub(super) fn not_while_away<R: Runtime>(app: &AppHandle<R>) -> ApplyOutputsResult {
    let state = app.state::<LightingRuntimeState>();
    info!("[outputs] nothing starts while the user is away");
    ApplyOutputsResult {
        status: refused_status("the user is away, and the lights are dark for it".to_string()),
        request_id: state.outputs.lease_id(),
        snapshot: state.snapshot.read(),
        outcome: ApplyOutputsOutcome::default(),
    }
}

/// What switching lights answers of the waits of a launch or a return: those for a light it turned off, and
/// all of them where its own turn `carries_on` with the mode, which sets them anew.
fn answer_waits_for_lights<R: Runtime>(app: &AppHandle<R>, lights: NamedLights, carries_on: bool) {
    let state = app.state::<LightingRuntimeState>();
    if lights.hue == Some(false) || carries_on {
        cancel_boot_retry(app, "lights were switched");
    }
    let intent = state.outputs.intent();
    let usb = OutputTarget::Usb;
    let no_strip = !intent.targets.contains(&usb) && !intent.missing.contains(&usb);
    if carries_on || (lights.strips && no_strip) {
        state.outputs.cancel_boot_sink_wait("lights were switched");
    }
}

/// The user's Off: what it switches off is what comes back when the light is turned on again. With the
/// lights off already nothing is said anew.
fn rest_the_scene(tuning: &TuningCell, lit: LightingModeKind, running: &LightingModeConfig) {
    if lit != LightingModeKind::Off {
        tuning.rest_at(scene_put_out(tuning, lit, running));
    }
}

/// The scene with a level of its own that goes dark, by its mode and that level. `lit` ran, or was on its way;
/// `running` still ran where that one never came up.
fn scene_put_out(
    tuning: &TuningCell,
    lit: LightingModeKind,
    running: &LightingModeConfig,
) -> Option<(LightingModeKind, f32)> {
    let never_came_up = running.level.filter(|_| running.kind != lit);
    tuning
        .stored()
        .level
        .map(|level| (lit, level))
        .or(never_came_up.map(|level| (running.kind, level)))
}

/// What a request answers of the launch's waits. `runs` says it names a mode, or is a launch.
fn answer_boot_waits<R: Runtime>(app: &AppHandle<R>, runs: bool, targets: Option<&OutputTargets>) {
    let state = app.state::<LightingRuntimeState>();
    // The user always wins over the launch's wait for a held area. A target
    // change that still includes Hue lets a resume keep waiting; a rejoin is
    // answered by any output choice, since the user's own add speaks for itself.
    let cancels_retry = runs
        || targets.is_some_and(|targets| {
            !targets.contains(&OutputTarget::Hue) || state.outputs.pending_retry_is_rejoin()
        });
    if cancels_retry {
        cancel_boot_retry(app, "a newer lighting request");
    }
    // Any request that says what should run answers the launch's wait for a
    // strip: a choice speaks for itself, and an unplug or a newer launch
    // restore changes what the wait was for.
    if runs || targets.is_some() {
        state
            .outputs
            .cancel_boot_sink_wait("a newer lighting request");
    }
}

/// The last local output went: a mode that ran on it goes on with the other outputs, or ends as Off
/// does with none, and nothing is saved. `None` when nothing follows from it. Called once the
/// registry holds no local output; with one left the running mode is refreshed onto it instead.
pub(crate) async fn drop_local_output<R: Runtime>(
    app: &AppHandle<R>,
    gone: Gone,
) -> Result<Option<ApplyOutputsResult>, String> {
    if gone == Gone::Refused {
        return refuse_local_output(app).await;
    }
    no_output_left(app);
    let dropped = take_out_local_output(app, gone).await;
    end_borrowed_on_gone_output(app).await;
    dropped
}

/// The mode's half of `drop_local_output`.
async fn take_out_local_output<R: Runtime>(
    app: &AppHandle<R>,
    gone: Gone,
) -> Result<Option<ApplyOutputsResult>, String> {
    let state = app.state::<LightingRuntimeState>();
    let running = state.snapshot.read();
    // `answer_boot_waits` takes that wait back below; the turn asks Hue itself, and sets its own.
    let hue_waits =
        running.mode.kind != LightingModeKind::Off && state.outputs.pending_retry_is_rejoin();
    let Some(dropped) = state.outputs.admit_drop(&running, hue_waits) else {
        // A re-apply can meet the dead port first and take `usb` out itself; the reason comes here.
        let out_already = running.mode.kind != LightingModeKind::Off
            && state.outputs.intent().missing.contains(&OutputTarget::Usb)
            && running.usb_held_out_reason.is_none();
        if gone == Gone::Unplugged && out_already {
            state.snapshot.publish(app, |snapshot| {
                snapshot.usb_held_out_reason = Some(UsbHeldOutReason::Unplugged);
            });
        }
        return Ok(None);
    };
    let Dropped {
        ticket,
        previous,
        hue_to_join,
    } = dropped;
    let intent = state.outputs.intent();
    let goes_on = !state.outputs.has_no_light(&intent);
    let rest = intent.targets;
    info!("[outputs] the last local output is gone ({gone:?}); going on with {rest:?}");
    answer_boot_waits(app, false, Some(&rest));
    let missed = running.mode.kind != LightingModeKind::Off
        && goes_on
        && previous.contains(&OutputTarget::Usb);
    if gone == Gone::Unplugged && missed {
        state.snapshot.publish(app, |snapshot| {
            snapshot.usb_held_out_reason = Some(UsbHeldOutReason::Unplugged);
        });
    }
    let kind = TxKind::UsbGone {
        previous,
        gone,
        hue_to_join,
    };
    run_ticketed(app, ticket, kind).await.map(Some)
}

/// The body of the settings refresh, over an `AppHandle` so tests drive it
/// directly. `None` when nothing runs to refresh.
///
/// It takes the newest ticket as it stands rather than a new one: a refresh
/// must never supersede a choice in flight, and a choice arriving after it
/// supersedes it — that choice re-applies anyway, since the save marked the
/// running payload stale.
pub(crate) async fn refresh_running_with<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<Option<ApplyOutputsResult>, String> {
    end_borrowed_on_gone_output(app).await;
    let state = app.state::<LightingRuntimeState>();
    if state.snapshot.read().mode.kind == LightingModeKind::Off {
        return Ok(None);
    }
    let ticket = state.outputs.latest_ticket.load(Ordering::SeqCst);
    run_ticketed(app, ticket, TxKind::Refresh).await.map(Some)
}
