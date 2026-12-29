//! The light of an app over the user's own (`crate::app_light` decides when). What the user had is held
//! here, in memory, for as long as the app's light runs, and nothing the app's light is, or is dimmed to,
//! is saved. docs/architecture/lighting-transaction.md ("The light of an app")

use super::super::runtime::later;
use super::*;
use crate::app_light::saved::AppLight;
use crate::app_light::watch::{Lights, NotStarted, Turn};
use crate::commands::on_screen::{choice_answered, choice_pressed, OnScreenState};

/// The lights, as the rule for apps asks for them.
pub(crate) struct AppLighting<R: Runtime>(pub(crate) AppHandle<R>);

/// What an app's light plays.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct AppPlay {
    /// Its payload where it is a scene; a mode alone runs as the user last set it.
    pub(super) mode: LightingModeConfig,
    pub(super) level: Option<f32>,
    /// A scene's own response, in place of the saved one.
    pub(super) smoothing: Option<LightingSmoothingPreset>,
}

impl AppPlay {
    /// `None` for a scene that is not there, or that this build cannot play. Read from the tray's copy of
    /// the scenes, whose level the frontend has worked out.
    pub(super) fn of<R: Runtime>(app: &AppHandle<R>, light: &AppLight) -> Option<Self> {
        match light {
            AppLight::Kind(kind) => Some(Self {
                mode: LightingModeConfig {
                    kind: *kind,
                    ..LightingModeConfig::default()
                },
                level: None,
                smoothing: None,
            }),
            AppLight::Scene(id) => {
                let scene = shell_state::persisted(app)?.tray_scene(id)?;
                let mode = scene.mode?;
                Some(Self {
                    smoothing: (mode.kind == LightingModeKind::Ambilight)
                        .then(|| scene.smoothing.unwrap_or_default()),
                    level: scene.level,
                    mode,
                })
            }
        }
    }
}

/// What the user had before the first app's light.
#[derive(Clone, Debug)]
pub(super) struct Before {
    /// What ran or was to run; Off where nothing was.
    pub(super) kind: LightingModeKind,
    /// It comes back as a launch does, and waits for what is still missing.
    launching: bool,
    /// Hue was still to join it, and is asked with it then.
    hue_waited: bool,
    /// Nothing was lit, so the lights are handed back rather than switched off.
    dark: bool,
    pub(super) looks: StoredTuning,
    /// Selected then, and out of the session because the app's light could not start on them.
    left_out: OutputTargets,
    /// Who made the choice of `kind` that the launch's waits still owe an answer. The app's light is none.
    chosen_from: Option<LightingOrigin>,
    /// A window changed the response, which was kept out of the file: the windows show it as the setting.
    response_shown: bool,
    /// The schedule put the lights out meanwhile: they end off, and are not handed back.
    put_out: bool,
    /// What the schedule switches as this comes back; until then the app's light keeps its lights.
    lights: Option<LightChoice>,
}

/// The app's light that runs.
#[derive(Clone, Debug)]
struct AppRun {
    light: AppLight,
    play: AppPlay,
    /// What it runs as. Another mode than the light's own once an edit has changed it.
    kind: LightingModeKind,
    before: Before,
}

#[derive(Default)]
pub(super) struct AppLightState {
    run: Option<AppRun>,
    /// The user chose another light, whose turn at the lights is still to come: what it goes back to where
    /// it is refused.
    chosen_over: Option<Before>,
    /// What the outputs show, or showed last, is an app's light.
    shown: bool,
    /// The turn that starts it runs, whatever is chosen meanwhile.
    starting: bool,
}

/// What a choice by hand took from an app's light.
pub(super) struct TakenOver {
    pub(super) looks: StoredTuning,
    pub(super) response_shown: bool,
    /// Lights the schedule was still to switch, which the choice drops.
    pub(super) lights_owed: bool,
}

/// Why nothing was begun in this turn.
enum NotNow {
    /// Another request waits for its turn at the lights, and goes first.
    Pending,
    /// The user has chosen since, or nothing is held any more.
    Overtaken,
}

impl OutputsState {
    pub(crate) fn holds_app_light(&self) -> bool {
        locked(&self.app_light).run.is_some()
    }

    /// What the outputs show is an app's light. Not what is left of one that was put out, by a lock, a quit
    /// or its last output going. What is lit goes by what was applied, not by the kind that is asked for: a
    /// change of it can still be refused, and the light goes on.
    pub(crate) fn shows_for_app(&self, running: LightingModeKind) -> bool {
        let state = locked(&self.app_light);
        state.run.as_ref().is_some_and(|run| match running {
            LightingModeKind::Off => run.kind == LightingModeKind::Off,
            _ => state.shown,
        })
    }

    /// The light the user had before an app's, while one runs.
    pub(super) fn before_app_light(&self) -> Option<Before> {
        let state = locked(&self.app_light);
        state.run.as_ref().map(|run| run.before.clone())
    }

    /// Ends what is held for an app. The outputs it went on without are selected again.
    fn let_go(intent: &mut LightingIntent, state: &mut AppLightState) -> Option<Before> {
        let before = state.run.take()?.before;
        for target in &before.left_out {
            if intent.missing.contains(target) {
                intent.bring(*target);
            }
        }
        Some(before)
    }

    /// A choice of a light by hand ends the app's, whether or not it is refused afterwards. Written as if
    /// that light had never been, so the choice is made over the user's own. With the intent locked.
    pub(super) fn choose_over_app_light(&self, intent: &mut LightingIntent) -> Option<TakenOver> {
        let mut state = locked(&self.app_light);
        let before = Self::let_go(intent, &mut state)?;
        intent.run(before.kind);
        let taken = TakenOver {
            looks: before.looks.clone(),
            response_shown: before.response_shown,
            lights_owed: before.lights.is_some(),
        };
        state.chosen_over = Some(before);
        Some(taken)
    }

    /// An app's light went dark with the strip, and the user's own under it did as well. `false` without one.
    pub(super) fn rest_under_app_light(&self) -> bool {
        let mut state = locked(&self.app_light);
        let Some(before) = state.run.as_mut().map(|run| &mut run.before) else {
            return false;
        };
        if before.kind != LightingModeKind::Off {
            before.looks.rests_at = before.looks.level.map(|level| (before.kind, level));
        }
        true
    }

    /// The kind an app's light runs, for a launch restore of a page that reloads.
    pub(super) fn app_light_kind(&self) -> Option<LightingModeKind> {
        locked(&self.app_light).run.as_ref().map(|run| run.kind)
    }

    /// An output that went is no longer one the app's light left out.
    pub(super) fn app_light_lost(&self, target: OutputTarget) {
        if let Some(run) = locked(&self.app_light).run.as_mut() {
            run.before.left_out.remove(&target);
        }
    }

    /// A mode was applied, or what ran was stopped. Whether what the outputs showed until then was an
    /// app's light, whose last frame never stays on a strip.
    pub(crate) fn note_shown(&self, lit: bool) -> bool {
        let mut state = locked(&self.app_light);
        let shows = lit && (state.run.is_some() || state.starting);
        if lit && !shows {
            state.chosen_over = None;
        }
        std::mem::replace(&mut state.shown, shows)
    }

    /// What is being put out is an app's light over lights that were off: they go back to how they were,
    /// where an Off would switch lamps and devices off that LumaSync never had on.
    pub(crate) fn hands_back(&self) -> bool {
        let state = locked(&self.app_light);
        state.run.as_ref().is_some_and(|run| run.before.dark)
    }

    /// A light that waited for an output may come up now, unless an app's has the lights.
    pub(super) fn may_come_up(&self, kind: LightingModeKind) -> bool {
        self.app_light_kind().is_none_or(|runs| runs == kind)
    }

    /// `Err` while a request is on its way, asked with the intent locked, as every ticket is taken.
    fn may_begin(&self, turn: Option<&Turn>) -> Result<(), NotNow> {
        if turn.is_some_and(Turn::is_overtaken) {
            return Err(NotNow::Overtaken);
        }
        let latest = self.latest_ticket.load(Ordering::SeqCst);
        if latest > self.last_turn.load(Ordering::SeqCst) {
            return Err(NotNow::Pending);
        }
        Ok(())
    }

    /// Writes an app's light into the intent. `held` is what the user has now, for the first one.
    fn admit_app_light(
        &self,
        turn: Option<&Turn>,
        light: &AppLight,
        play: &AppPlay,
        held: Before,
    ) -> Result<u64, NotNow> {
        let mut intent = locked(&self.intent);
        self.may_begin(turn)?;
        let mut state = locked(&self.app_light);
        match state.run.as_mut() {
            Some(run) => {
                run.light = light.clone();
                run.play = play.clone();
                run.kind = play.mode.kind;
            }
            // Only the light that runs is changed in place, and it is gone.
            None if turn.is_none() => return Err(NotNow::Overtaken),
            None => {
                state.run = Some(AppRun {
                    light: light.clone(),
                    play: play.clone(),
                    kind: play.mode.kind,
                    before: Before {
                        chosen_from: intent.chosen_from.take(),
                        ..held
                    },
                });
            }
        }
        intent.run(play.mode.kind);
        intent.persist_mode = false;
        // Off for an app puts out what LumaSync lights, as a lock does, and saves nothing.
        intent.switch_off = play.mode.kind == LightingModeKind::Off;
        Ok(self.issue_ticket())
    }

    /// The app's light did not start, or is over. What comes back, with the ticket to do it under; none for
    /// a request behind it, whose own turn does.
    fn admit_before(&self, ticket: u64) -> Option<(Before, Option<u64>)> {
        let mut intent = locked(&self.intent);
        let before = Self::let_go(&mut intent, &mut locked(&self.app_light))?;
        self.write_before(&mut intent, &before);
        let next = (!self.is_superseded(ticket)).then(|| self.issue_ticket());
        Some((before, next))
    }

    fn admit_giving_back(
        &self,
        turn: Option<&Turn>,
        nothing_runs: bool,
    ) -> Result<(Before, Option<u64>), NotNow> {
        let mut intent = locked(&self.intent);
        self.may_begin(turn)?;
        let mut state = locked(&self.app_light);
        let before = Self::let_go(&mut intent, &mut state).ok_or(NotNow::Overtaken)?;
        if nothing_runs && before.kind != LightingModeKind::Off && self.wait_for(&before) {
            intent.chosen_from = before.chosen_from;
            return Ok((before, None));
        }
        // Nothing is lit for a user who is away: it is what the return brings back.
        let away = locked(&self.away).is_some();
        drop(state);
        self.write_before(&mut intent, &before);
        let ticket = (!away).then(|| self.issue_ticket());
        Ok((before, ticket))
    }

    /// What waits for an output that went under the app's light, or is still waking after a return, brings
    /// the user's light up in its place, as a launch where it was one. `false` where nothing waits.
    fn wait_for(&self, before: &Before) -> bool {
        let kind = before.kind;
        let mut waits = false;
        let mut plan_for = |plan: &mut BootRetryPlan| {
            if let BootRetryPlan::Resume { kind: waiting, .. } = plan {
                *waiting = kind;
                waits = true;
            }
        };
        if let Some(retry) = locked(&self.boot_retry).as_mut() {
            plan_for(&mut retry.plan);
        }
        if let Some(plan) = locked(&self.boot_hue_parked).as_mut() {
            plan_for(plan);
        }
        if let Some(wait) = locked(&self.boot_sink_wait).as_mut() {
            wait.kind = kind;
            wait.returning &= !before.launching;
            waits = true;
        }
        waits
    }

    /// A user who left while the lights were off for an app: nothing was put out for the return.
    fn keep_for_the_return(&self, before: &Before) {
        *locked(&self.away) = before.put_out();
    }

    fn write_before(&self, intent: &mut LightingIntent, before: &Before) {
        if before.hue_waited {
            intent.bring(OutputTarget::Hue);
        }
        intent.chosen_from = before.chosen_from;
        let mut away = locked(&self.away);
        if away.is_some() {
            *away = before.put_out();
        } else if before.launching {
            intent.launch(before.kind);
        } else {
            intent.run(before.kind);
            if before.put_out {
                intent.switch_off = true;
                intent.persist_mode = true;
            }
        }
    }

    /// The schedule's time came under an app's light: what that gives back is the entry's from here on. What is
    /// to be saved of it, or `None` without such a light.
    pub(super) fn schedule_under_app_light(
        &self,
        play: &AppPlay,
        lights: Option<&LightChoice>,
        users_brightness: f32,
    ) -> Option<StoredTuning> {
        let _intent = locked(&self.intent);
        let mut state = locked(&self.app_light);
        let before = &mut state.run.as_mut()?.before;
        let kind = play.mode.kind;
        let is_off = kind == LightingModeKind::Off;
        before.looks.brightness.get_or_insert(users_brightness);
        before.looks.choose(&play.mode, play.level, before.kind);
        before.put_out = is_off && !before.dark;
        before.dark &= is_off;
        before.kind = kind;
        before.launching &= !is_off;
        before.hue_waited &= !is_off;
        before.chosen_from = None;
        before.lights = lights.cloned();
        Some(before.looks.clone())
    }

    /// What the outputs show is an app's light, and neither that app nor a choice still to be answered has
    /// a use for it.
    pub(super) fn shows_an_app_light_that_is_over(&self) -> bool {
        let state = locked(&self.app_light);
        state.shown && state.run.is_none() && state.chosen_over.is_none()
    }

    /// What runs is an app's light that a choice by hand has ended, so no choice goes on in it.
    pub(super) fn shows_what_was_chosen_over(&self) -> bool {
        let state = locked(&self.app_light);
        state.shown && state.run.is_none()
    }

    /// `ticket` is the one it answers, if it answers one.
    pub(super) fn turn_is_over(&self, ticket: Option<u64>) {
        if let Some(ticket) = ticket {
            self.last_turn.fetch_max(ticket, Ordering::SeqCst);
        }
        self.lights_changed.notify_waiters();
    }

    /// The light a refused choice was made over, while an app's light, which that choice ended, still
    /// shows.
    fn left_showing(&self) -> Option<Before> {
        let mut state = locked(&self.app_light);
        let shows = state.shown && state.run.is_none();
        state.chosen_over.take().filter(|_| shows)
    }

    /// Whether the app's light ended by itself, and what was held for it then.
    fn take_ended(&self, running: LightingModeKind) -> Option<Before> {
        let mut intent = locked(&self.intent);
        let mut state = locked(&self.app_light);
        let kind = state.run.as_ref()?.kind;
        let goes_on = kind == LightingModeKind::Off
            || running == kind
            || self.latest_ticket.load(Ordering::SeqCst) > self.last_turn.load(Ordering::SeqCst)
            || locked(&self.away).is_some()
            || self.waiting_mode().is_some();
        if goes_on {
            return None;
        }
        Self::let_go(&mut intent, &mut state)
    }

    /// What an app's light runs as.
    fn runs_for_app(&self) -> Option<AppRun> {
        locked(&self.app_light).run.clone()
    }

    /// Writes another mode into the run of an app's light, which goes on. What it was, with the ticket; none
    /// without such a light.
    fn admit_change_of_the_run(&self, kind: LightingModeKind) -> Option<(AppRun, u64)> {
        let mut intent = locked(&self.intent);
        let mut state = locked(&self.app_light);
        let run = state.run.as_mut()?;
        let was = run.clone();
        run.kind = kind;
        intent.run(kind);
        intent.persist_mode = false;
        intent.switch_off = kind == LightingModeKind::Off;
        // As for a choice: made while away, it is what the return finds.
        locked(&self.away).take();
        Some((was, self.issue_ticket()))
    }
}

impl Before {
    fn put_out(&self) -> Option<PutOut> {
        (self.kind != LightingModeKind::Off).then_some(PutOut {
            kind: self.kind,
            launching: self.launching,
        })
    }

    /// The turn that brings it back.
    fn turn(&self) -> TxKind {
        if self.launching && self.kind != LightingModeKind::Off {
            TxKind::Boot
        } else {
            TxKind::AppLightOver
        }
    }
}

impl<R: Runtime> Lights for AppLighting<R> {
    fn start(&self, light: &AppLight, turn: &Turn) -> Result<(), NotStarted> {
        let (app, light, turn) = (self.0.clone(), light.clone(), turn.clone());
        // A task of its own, so a panic in it is an answer here and not the end of the rule's thread.
        let started =
            tauri::async_runtime::spawn(async move { start_app_light(&app, &light, &turn).await });
        match tauri::async_runtime::block_on(started) {
            Ok(answer) => answer,
            Err(error) => {
                warn!("[outputs] the light of an app broke off: {error}");
                let app = self.0.clone();
                locked(&app.state::<LightingRuntimeState>().outputs.app_light).starting = false;
                let back = tauri::async_runtime::spawn(async move { give_back(&app, None).await });
                if let Err(error) = tauri::async_runtime::block_on(back) {
                    warn!("[outputs] the lights did not come back after it: {error}");
                }
                Err(NotStarted::default())
            }
        }
    }

    fn give_back(&self, turn: &Turn) {
        let (app, turn) = (self.0.clone(), turn.clone());
        let back = tauri::async_runtime::spawn(async move { give_back(&app, Some(&turn)).await });
        if let Err(error) = tauri::async_runtime::block_on(back) {
            warn!("[outputs] the lights did not come back after an app: {error}");
        }
    }
}

/// The words of a refusal that never reached the lights.
fn refused(kind: LightingModeKind, reason: &str) -> NotStarted {
    let status = refused_status(reason.to_string());
    not_started(kind, status, ApplyOutputsOutcome::default(), 0)
}

/// Nothing is there for a light to start on.
#[derive(Clone, Copy, Debug)]
enum NoOutput {
    /// Every light is switched off.
    NoneOn,
    NoStrip,
    Hue(HueLeftOutReason),
}

impl NoOutput {
    /// In the words of a choice that met the same.
    fn refuses(self, kind: LightingModeKind) -> NotStarted {
        let mut outcome = ApplyOutputsOutcome::default();
        let status = match self {
            Self::NoneOn => no_lights_status(),
            Self::NoStrip => {
                let code = "DEVICE_NOT_CONNECTED";
                outcome.apply_status = Some(CommandStatus::new(
                    code,
                    "Connect a USB LED device before enabling lighting modes.",
                    None,
                ));
                refused_status(code.to_string())
            }
            Self::Hue(reason) => {
                outcome.hue_not_started = Some(reason);
                refused_status("HUE_NOT_READY".to_string())
            }
        };
        not_started(kind, status, outcome, 0)
    }
}

fn not_started(
    kind: LightingModeKind,
    status: CommandStatus,
    outcome: ApplyOutputsOutcome,
    request_id: u64,
) -> NotStarted {
    NotStarted(Some(Box::new(LightingOutcome {
        request_id,
        origin: LightingOrigin::Boot,
        kind,
        status,
        outcome,
    })))
}

async fn start_app_light<R: Runtime>(
    app: &AppHandle<R>,
    light: &AppLight,
    turn: &Turn,
) -> Result<(), NotStarted> {
    let Some(play) = AppPlay::of(app, light) else {
        // The page sees that by itself: its own list lacks the scene, or shows it as one of a newer build.
        return Err(refused(
            LightingModeKind::Off,
            "the scene is gone, or this build cannot play it",
        ));
    };
    let state = app.state::<LightingRuntimeState>();
    loop {
        let changed = state.outputs.lights_changed.notified();
        tokio::pin!(changed);
        // Registered before the look, so a turn that ends between the two wakes it.
        changed.as_mut().enable();
        {
            let _turn = state.take_turn().await;
            if nobody_may_light(app).await {
                return Err(NotStarted::default());
            }
            match begin(app, light, &play, Some(turn)).await {
                Ok(started) => return started,
                Err(NotNow::Overtaken) => return Err(NotStarted::default()),
                Err(NotNow::Pending) => {}
            }
        }
        changed.await;
    }
}

/// The app quits, the user is away, or a test or a picture has the lights: the rule asks again after it.
async fn nobody_may_light<R: Runtime>(app: &AppHandle<R>) -> bool {
    let state = app.state::<LightingRuntimeState>();
    state.is_closing()
        || locked(&state.outputs.away).is_some()
        || dark_while_away(app)
        || blocking(app, preview_owns_lights).await.unwrap_or(true)
}

/// Why `kind` cannot start on what is there, asked before anything is touched.
fn no_output_for<R: Runtime>(app: &AppHandle<R>, kind: LightingModeKind) -> Option<NoOutput> {
    if kind == LightingModeKind::Off {
        return None;
    }
    let state = app.state::<LightingRuntimeState>();
    let intent = state.outputs.intent();
    let persisted = shell_state::persisted(app);
    if state.outputs.has_no_light(&intent) {
        return Some(no_light_for(app, &intent, persisted.as_ref()));
    }
    let targets = intent.targets;
    let on_strip = targets.contains(&OutputTarget::Usb) && usb_available(app);
    if on_strip {
        return None;
    }
    if state.outputs.driven.any_on() {
        return None;
    }
    let paired = persisted.is_some_and(|saved| hue_is_paired(&saved));
    let on_hue = targets.contains(&OutputTarget::Hue)
        && (hue_driver_for(app).runtime_active() || paired && !hue_known_unreachable(app));
    if on_hue {
        return None;
    }
    let hue_alone = targets.contains(&OutputTarget::Hue) && !targets.contains(&OutputTarget::Usb);
    Some(match (hue_alone, paired) {
        (false, _) => NoOutput::NoStrip,
        (true, true) => NoOutput::Hue(HueLeftOutReason::Unreachable),
        (true, false) => NoOutput::Hue(HueLeftOutReason::Config),
    })
}

/// Why no light is on, in what the windows say of the lights: one the session went on without is named while
/// something keeps it, and a Hue that could light again has its switch off there.
fn no_light_for<R: Runtime>(
    app: &AppHandle<R>,
    intent: &LightingIntent,
    saved: Option<&PersistedShellState>,
) -> NoOutput {
    let went_without = intent.went_without(saved);
    if went_without.contains(&OutputTarget::Usb) {
        return NoOutput::NoStrip;
    }
    if !went_without.contains(&OutputTarget::Hue) {
        return NoOutput::NoneOn;
    }
    if !saved.is_some_and(hue_is_paired) {
        return NoOutput::Hue(HueLeftOutReason::Config);
    }
    if hue_known_unreachable(app) {
        return NoOutput::Hue(HueLeftOutReason::Unreachable);
    }
    NoOutput::NoneOn
}

/// Starts `play` over what runs, inside the turn at the lights. What ran before is back where it does not
/// start.
async fn begin<R: Runtime>(
    app: &AppHandle<R>,
    light: &AppLight,
    play: &AppPlay,
    turn: Option<&Turn>,
) -> Result<Result<(), NotStarted>, NotNow> {
    let state = app.state::<LightingRuntimeState>();
    let outputs = &state.outputs;
    let kind = play.mode.kind;
    if let Some(none) = no_output_for(app, kind) {
        return Ok(Err(none.refuses(kind)));
    }
    let intent = outputs.intent();
    let waiting = outputs.waiting_mode();
    let hue_waits = outputs.hue_waits_to_join();
    let earlier = outputs.runs_for_app();
    let looks = state.tuning.stored();
    if earlier.is_none() {
        // From here on nothing that runs is saved.
        if intent.persist_mode {
            persist_mode(app, &intent.kind, &looks);
        } else if state.tuning.save_is_due() {
            persist_running_choice(app);
        }
    }
    let lit = intent.kind != LightingModeKind::Off;
    let puts_out = kind == LightingModeKind::Off;
    let shows_nothing_yet = intent.kind == LightingModeKind::Ambilight
        && state.capture_watch.launch_without_a_picture().is_some();
    let held = Before {
        kind: match waiting {
            Some(waiting) if !lit => waiting.kind,
            _ => intent.kind,
        },
        launching: intent.launching
            || shows_nothing_yet
            || (!lit && waiting.is_some())
            || (lit && puts_out && (hue_waits || outputs.strip_waits_to_join())),
        hue_waited: lit && puts_out && hue_waits,
        dark: !lit,
        looks: looks.clone(),
        left_out: OutputTargets::new(),
        chosen_from: None,
        response_shown: false,
        put_out: false,
        lights: None,
    };
    let ticket = outputs.admit_app_light(turn, light, play, held.clone())?;
    if !lit || puts_out {
        // Held with the light they were for, which waits again once it is given back. With a mode that
        // runs they stay, and what comes late joins the app's light.
        cancel_boot_retry(app, "the light of an app");
        outputs.cancel_boot_sink_wait("the light of an app");
    }
    let users = outputs.before_app_light().map(|before| before.looks);
    let saved = shell_state::persisted(app);
    // Its own from the start, so that one an edit brings is kept when the light is applied again.
    let response = || {
        saved
            .as_ref()
            .and_then(PersistedShellState::lighting_intensity_preset)
            .unwrap_or_default()
    };
    let look = RunLook {
        mode: &play.mode,
        level: play.level,
        smoothing: (kind == LightingModeKind::Ambilight)
            .then(|| play.smoothing.unwrap_or_else(response)),
        begins: turn.is_some(),
    };
    let delay = saved.as_ref().and_then(PersistedShellState::ambilight);
    state
        .tuning
        .play(users.unwrap_or(held.looks), look, delay.as_ref());
    let result = run_for_an_app(app, ticket, false).await;
    let answer = settle_start(app, ticket, &intent, kind, result);
    let failed = match answer {
        Ok(()) => return Ok(Ok(())),
        Err(failed) => failed,
    };
    match earlier {
        Some(run) => go_back_to(app, ticket, run, looks).await,
        None => bring_back(app, outputs.admit_before(ticket)).await,
    }
    Ok(Err(failed))
}

async fn run_for_an_app<R: Runtime>(
    app: &AppHandle<R>,
    ticket: u64,
    named_again: bool,
) -> Result<ApplyOutputsResult, String> {
    let app_light = &app.state::<LightingRuntimeState>().outputs.app_light;
    locked(app_light).starting = true;
    let result = run_in_turn(app, ticket, TxKind::AppLight { named_again }).await;
    locked(app_light).starting = false;
    result
}

/// What a start came to. One that a later request took the turn from runs in that one's turn.
fn settle_start<R: Runtime>(
    app: &AppHandle<R>,
    ticket: u64,
    before: &LightingIntent,
    kind: LightingModeKind,
    result: Result<ApplyOutputsResult, String>,
) -> Result<(), NotStarted> {
    let state = app.state::<LightingRuntimeState>();
    let outputs = &state.outputs;
    let result = result.map_err(|error| refused(kind, &error))?;
    if result.status.code == "OUTPUTS_SUPERSEDED" {
        return if outputs.holds_app_light() {
            Ok(())
        } else {
            Err(NotStarted::default())
        };
    }
    let runs =
        result.status.code.starts_with("OUTPUTS_APPLIED") && result.snapshot.mode.kind == kind;
    if !runs {
        return Err(not_started(kind, result.status, result.outcome, ticket));
    }
    let now = outputs.intent().targets;
    if let Some(run) = locked(&outputs.app_light).run.as_mut() {
        run.before.left_out.extend(before.targets.difference(&now));
    }
    Ok(())
}

/// Another light for the app, or another app's, did not start: the one before it runs on.
async fn go_back_to<R: Runtime>(app: &AppHandle<R>, ticket: u64, was: AppRun, looks: StoredTuning) {
    let state = app.state::<LightingRuntimeState>();
    let outputs = &state.outputs;
    let kind = was.kind;
    let next = {
        let mut intent = locked(&outputs.intent);
        let mut app_light = locked(&outputs.app_light);
        let Some(run) = app_light.run.as_mut() else {
            return;
        };
        run.light = was.light;
        run.play = was.play;
        run.kind = kind;
        if outputs.is_superseded(ticket) {
            None
        } else {
            intent.run(kind);
            Some(outputs.issue_ticket())
        }
    };
    state.tuning.take_looks(looks);
    let Some(ticket) = next else {
        return;
    };
    let again = run_for_an_app(app, ticket, false).await;
    let runs = again.is_ok_and(|result| result.snapshot.mode.kind == kind);
    if !runs && !outputs.is_superseded(ticket) {
        // The rule still has it on, and hears that it ended.
        note_end_of_app_light(app);
    }
}

/// Gives the lights back to what was there before the app's.
async fn give_back<R: Runtime>(app: &AppHandle<R>, turn: Option<&Turn>) {
    let state = app.state::<LightingRuntimeState>();
    let outputs = &state.outputs;
    loop {
        let changed = outputs.lights_changed.notified();
        tokio::pin!(changed);
        changed.as_mut().enable();
        {
            let _turn = state.take_turn().await;
            if state.is_closing()
                || turn.is_some_and(Turn::is_overtaken)
                || !outputs.holds_app_light()
            {
                return;
            }
            // A test or a picture has the lights: what it gives them back to is the app's light until then.
            let borrowed = blocking(app, preview_owns_lights).await.unwrap_or(false);
            if !borrowed {
                if dark_while_away(app) && locked(&outputs.away).is_none() {
                    if let Some(before) = outputs.before_app_light() {
                        outputs.keep_for_the_return(&before);
                    }
                }
                let nothing_runs = state.snapshot.read().mode.kind == LightingModeKind::Off;
                match outputs.admit_giving_back(turn, nothing_runs) {
                    Ok(given) => return bring_back(app, Some(given)).await,
                    Err(NotNow::Overtaken) => return,
                    Err(NotNow::Pending) => {}
                }
            }
        }
        changed.await;
    }
}

/// Runs `before` again inside the turn at the lights, where there is a ticket for it.
async fn bring_back<R: Runtime>(app: &AppHandle<R>, given: Option<(Before, Option<u64>)>) {
    let Some((before, ticket)) = given else {
        return;
    };
    let state = app.state::<LightingRuntimeState>();
    if before.kind == LightingModeKind::Off {
        // For the app's light alone, whose output went.
        cancel_boot_retry(app, "the light of an app is over");
        state
            .outputs
            .cancel_boot_sink_wait("the light of an app is over");
    }
    if state.tuning.save_is_due() {
        // A delay that was changed a moment ago outlives the run.
        persist_delay_of_the_run(app);
    }
    state.tuning.take_looks(before.looks.clone());
    if let Some(lights) = before.lights.clone() {
        // Before the plan for it: a lamp it is not for would flash up in it.
        settle_owed_lights(app, lights).await;
    }
    tell_the_response(app, before.response_shown).await;
    let Some(ticket) = ticket else {
        tell_whose_light(app);
        return;
    };
    if let Err(error) = run_in_turn(app, ticket, before.turn()).await {
        warn!("[outputs] the lights did not come back after an app: {error}");
    }
}

/// A choice by hand was refused with the app's light still on, which that choice ended: what was there
/// before comes back, inside the same turn.
pub(super) async fn end_left_showing<R: Runtime>(app: &AppHandle<R>, ticket: u64) {
    let state = app.state::<LightingRuntimeState>();
    let outputs = &state.outputs;
    if outputs.is_superseded(ticket) || state.is_closing() {
        return;
    }
    let Some(before) = outputs.left_showing() else {
        return;
    };
    outputs.write_before(&mut locked(&outputs.intent), &before);
    state.tuning.take_looks(before.looks.clone());
    if let Err(error) = run_in_turn(app, ticket, before.turn()).await {
        warn!("[outputs] the lights did not come back after an app: {error}");
    }
}

/// An app's light is over with no turn at the lights to follow, whose end would say so and would show the
/// user's brightness again.
fn tell_whose_light<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<LightingRuntimeState>();
    let shown = state.snapshot.read();
    let for_app = state.outputs.shows_for_app(shown.mode.kind);
    let brightness = state.tuning.brightness().unwrap_or(shown.brightness);
    if shown.for_app != for_app || shown.brightness != brightness {
        state.snapshot.publish(app, |snapshot| {
            snapshot.for_app = for_app;
            snapshot.brightness = brightness;
        });
    }
}

/// Asked once a turn, or a wait for an output, is over: an app's light that ended with its last output,
/// say. Nothing comes back then, as after any mode that ended so, and its app is left alone.
pub(super) fn note_end_of_app_light<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<LightingRuntimeState>();
    // The quit put it out, and the rule has stopped.
    if state.is_closing() {
        return;
    }
    let running = state.snapshot.read().mode.kind;
    let Some(before) = state.outputs.take_ended(running) else {
        return;
    };
    info!("[outputs] the light of an app ended by itself");
    state.tuning.take_looks(before.looks);
    tell_whose_light(app);
    crate::app_light::light_ended(app);
    if let Some(lights) = before.lights {
        let of = app.clone();
        later(app, async move {
            let state = of.state::<LightingRuntimeState>();
            let turn = state.take_turn().await;
            settle_owed_lights(&of, lights).await;
            drop(turn);
        });
    }
    if before.response_shown {
        let of = app.clone();
        later(app, async move { tell_the_response(&of, true).await });
    }
}

/// A choice by hand has taken the lights from an app: what that leaves of the response, for the windows and
/// for a `scene` that has one.
pub(super) async fn settle_the_response<R: Runtime>(
    app: &AppHandle<R>,
    shown: bool,
    scene: Option<&LightingModeConfig>,
) {
    tell_the_response(app, shown).await;
    // A window saved the scene's response before it sent the scene, and that was kept out of the file.
    let Some(ambilight) = scene.and_then(|scene| scene.ambilight.clone()) else {
        return;
    };
    let smoothing = ambilight.lighting_smoothing_preset.unwrap_or_default();
    if let Err(error) = blocking(app, move |app| save_smoothing(app, smoothing)).await {
        warn!("[outputs] the scene's smoothing was not saved: {error}");
    }
}

/// The windows show the response an app's light was given as the setting: the saved one is told again.
async fn tell_the_response<R: Runtime>(app: &AppHandle<R>, shown: bool) {
    if !shown {
        return;
    }
    let told = blocking(app, |app| {
        let saved = shell_state::persisted(app).and_then(|saved| saved.lighting_intensity_preset());
        match saved {
            Some(saved) => {
                let mut set = Map::new();
                set.insert(shell_state::SMOOTHING_KEY.to_string(), json!(saved));
                shell_state::patch_from_rust(app, set)
            }
            None => shell_state::remove_from_rust(app, &[shell_state::SMOOTHING_KEY]),
        }
    });
    if let Err(error) = told.await {
        warn!("[outputs] the windows were not told of the saved response: {error}");
    }
}

/// A window saves Ambilight's response as a setting. While an app's Ambilight runs it is that run's alone,
/// so it is taken out of the write and given to the light.
pub(crate) fn keep_response_for_the_run<R: Runtime>(
    app: &AppHandle<R>,
    set: &mut Map<String, Value>,
) {
    let Some(state) = app.try_state::<LightingRuntimeState>() else {
        return;
    };
    let Some(preset) = shell_state::smoothing_preset(set.get(shell_state::SMOOTHING_KEY)) else {
        return;
    };
    {
        let mut app_light = locked(&state.outputs.app_light);
        let Some(run) = app_light.run.as_mut() else {
            return;
        };
        if run.kind != LightingModeKind::Ambilight {
            return;
        }
        run.before.response_shown = true;
    }
    set.remove(shell_state::SMOOTHING_KEY);
    state.tuning.smooth_run(preset);
    note_settings_saved(app, [shell_state::SMOOTHING_KEY]);
}

/// The scenes were handed over anew: one that plays for an app follows what it is now.
pub(crate) fn follow_app_scene<R: Runtime>(app: &AppHandle<R>) {
    let holds = app
        .try_state::<LightingRuntimeState>()
        .is_some_and(|state| state.outputs.holds_app_light());
    if !holds {
        return;
    }
    let of = app.clone();
    later(app, async move { play_scene_as_it_is_now(&of).await });
}

pub(crate) async fn play_scene_as_it_is_now<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<LightingRuntimeState>();
    loop {
        let changed = state.outputs.lights_changed.notified();
        tokio::pin!(changed);
        changed.as_mut().enable();
        {
            let _turn = state.take_turn().await;
            let Some(AppRun {
                light, play: plays, ..
            }) = state.outputs.runs_for_app()
            else {
                return;
            };
            // Without the scene the rule ends the light itself.
            let Some(now) = AppPlay::of(app, &light).filter(|now| *now != plays) else {
                return;
            };
            if state.is_closing() {
                return;
            }
            if !nobody_may_light(app).await {
                match begin(app, &light, &now, None).await {
                    Ok(Ok(())) => return,
                    Ok(Err(refused)) => {
                        warn!("[outputs] the changed scene of an app did not start: {refused:?}");
                        return;
                    }
                    Err(NotNow::Overtaken) => return,
                    Err(NotNow::Pending) => {}
                }
            }
        }
        changed.await;
    }
}

/// Whether `request` changes the look that runs and picks no light: a step of an edit, or a slider moved while
/// a picture has the lights, which no retune reaches. Asks for no lock of the lighting, since the request
/// has no ticket yet and one pressed after it would go first.
pub(super) fn adjusts_what_runs<R: Runtime>(
    app: &AppHandle<R>,
    request: &ApplyOutputsRequest,
) -> bool {
    let Some(mode) = &request.mode else {
        return false;
    };
    if !request.origin.is_choice() {
        return false;
    }
    match request.scene {
        Some(scene) => scene.adjusts,
        // A mode that is pressed names its kind alone.
        None => {
            mode.chosen_brightness().is_some()
                && mode.kind == app.state::<LightingRuntimeState>().outputs.intent().kind
                && app
                    .try_state::<OnScreenState>()
                    .is_some_and(|preview| preview.has_scene())
        }
    }
}

/// Changes an app's light in a turn of its own, for what a retune cannot do: another mode, and any look while
/// a picture has the lights. It is that run's, so the rule hears of no choice and nothing is saved. `None`
/// where no app's light runs.
pub(super) async fn change_the_run<R: Runtime>(
    app: &AppHandle<R>,
    mode: &LightingModeConfig,
    scene: Option<ScenePlay>,
) -> Result<Option<ApplyOutputsResult>, String> {
    let state = app.state::<LightingRuntimeState>();
    let outputs = &state.outputs;
    let kind = mode.kind;
    let looks = state.tuning.stored();
    let intent = outputs.intent();
    let Some((was, ticket)) = outputs.admit_change_of_the_run(kind) else {
        return Ok(None);
    };
    // As for a choice: a picture goes after the ticket.
    let picture = choice_pressed(app);
    let own_response = mode.ambilight.as_ref();
    if let Some(response) = own_response.and_then(|look| look.lighting_smoothing_preset) {
        state.tuning.smooth_run(response);
    }
    // Started once more, after its capture or worker died.
    let named_again = was.kind == kind && mode.chosen_brightness().is_none();
    let (brightness, level) = match (scene, mode.chosen_brightness()) {
        _ if named_again => (None, None),
        (Some(scene), _) => (None, Some(scene.level())),
        // As a retune dims: a scene at a level of its own is moved there.
        (None, dimmed) if looks.level.is_some() => (None, dimmed.map(Some)),
        (None, dimmed) => (dimmed, None),
    };
    state.tuning.store(
        mode.solid.as_ref(),
        mode.ambilight.as_ref(),
        mode.effect.clone().map(normalize_effect).as_ref(),
        brightness,
        level,
    );
    if kind == LightingModeKind::Effect && was.kind != kind {
        let saved = shell_state::persisted(app)
            .and_then(|saved| saved.lighting_mode())
            .and_then(|saved| saved.effect);
        state.tuning.restart_sunrise(saved.as_ref());
    }
    let result = {
        let _turn = state.take_turn().await;
        let result = run_for_an_app(app, ticket, named_again).await;
        if settle_start(app, ticket, &intent, kind, result.clone()).is_err() {
            go_back_to(app, ticket, was, looks).await;
        }
        note_end_of_app_light(app);
        result
    };
    choice_answered(app, picture);
    let mut result = result?;
    result.snapshot = state.snapshot.read();
    Ok(Some(result))
}

/// A scene played over an app's light of the same kind. In a window that is a retune, which would dress up
/// the app's light and be gone with it, and the user has chosen. `false` where it did not start.
pub(crate) async fn choose_scene_over_app<R: Runtime>(
    app: &AppHandle<R>,
    tuning: LightingTuning,
) -> Result<bool, String> {
    let kind = tuning.kind().unwrap_or_default();
    let users = app
        .state::<LightingRuntimeState>()
        .outputs
        .before_app_light();
    if users.is_some_and(|users| users.kind == kind) {
        return retune_the_users_own(app, kind, tuning).await;
    }
    let request = ApplyOutputsRequest {
        mode: Some(LightingModeConfig {
            kind,
            solid: tuning.solid,
            ambilight: tuning.ambilight,
            effect: tuning.effect,
            ..LightingModeConfig::default()
        }),
        targets: None,
        lights: None,
        // The window reads the answer to a retune, not to a choice, so it is told by the snapshot.
        origin: LightingOrigin::Popup,
        scene: tuning.scene,
    };
    let applied = apply_outputs_with(app, request).await?;
    Ok(applied.status.code.starts_with("OUTPUTS_APPLIED"))
}

/// The scene over the user's own light of its kind, as if no app had taken it: a retune, which leaves a wait
/// for Hue as it is.
async fn retune_the_users_own<R: Runtime>(
    app: &AppHandle<R>,
    kind: LightingModeKind,
    mut tuning: LightingTuning,
) -> Result<bool, String> {
    let state = app.state::<LightingRuntimeState>();
    let outputs = &state.outputs;
    crate::app_light::hand_choice(app);
    let (taken, ticket) = {
        let mut intent = locked(&outputs.intent);
        let taken = outputs.choose_over_app_light(&mut intent);
        (taken, outputs.issue_ticket())
    };
    let response_shown = taken.as_ref().is_some_and(|taken| taken.response_shown);
    if let Some(taken) = taken {
        state.tuning.take_looks(taken.looks);
        if taken.lights_owed {
            crate::schedule::forget_owed_lights(app);
        }
    }
    if let Some(effect) = tuning.effect.as_mut() {
        state.tuning.inherit_sunrise_start(effect);
    }
    let scene = LightingModeConfig {
        kind,
        solid: tuning.solid,
        ambilight: tuning.ambilight,
        effect: tuning.effect.map(normalize_effect),
        ..LightingModeConfig::default()
    };
    state.tuning.store(
        scene.solid.as_ref(),
        scene.ambilight.as_ref(),
        scene.effect.as_ref(),
        None,
        tuning.scene.map(ScenePlay::level),
    );
    settle_the_response(app, response_shown, Some(&scene)).await;
    let played = run_ticketed(app, ticket, TxKind::AppLightOver).await?;
    let runs = played.status.code.starts_with("OUTPUTS_APPLIED");
    if runs {
        let _ = blocking(app, |app| {
            persist_running_choice(app);
            Ok(())
        })
        .await;
    }
    Ok(runs)
}

/// A dim during an app's light is that run's. How long the picture is held back is a setting of the
/// screen's, wherever it was changed, and is the only thing of a run that is saved.
pub(super) fn persist_delay_of_the_run<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<LightingRuntimeState>();
    let Some(delay) = state
        .tuning
        .stored()
        .ambilight
        .and_then(|ambilight| ambilight.output_delay_ms)
    else {
        return;
    };
    if let Err(error) = shell_state::keep_output_delay(app, delay) {
        warn!("[outputs] the output delay was not saved: {error}");
    }
}

/// Tells the rule when a test or a picture has the lights, and when it is over: every apply ends here,
/// with no lock of the lighting held.
pub(crate) fn note_borrowed<R: Runtime>(app: &AppHandle<R>, test: bool, picture: bool) {
    use crate::app_light::{hold_while, rule::Hold};
    hold_while(app, Hold::LedTest, test);
    hold_while(app, Hold::OnScreen, picture);
    if let Some(state) = app.try_state::<LightingRuntimeState>() {
        state.outputs.lights_changed.notify_waiters();
    }
}

/// Wakes an answer of the rule that waits for its turn: it is late by now.
pub(crate) fn wake_app_light<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<LightingRuntimeState>() {
        state.outputs.lights_changed.notify_waiters();
    }
}
