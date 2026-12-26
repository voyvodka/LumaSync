//! Callers other than the user's own choice: away edges, settings saves,
//! the tray menu and a Hue release.

use super::super::runtime::later;
use super::*;
use crate::commands::preview::{choice_answered, choice_pressed, PreviewSessionState};

/// Which way the user went: away (locked, asleep, display off) or back.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AwayEdge {
    Leave,
    Return,
}

/// An away edge whose intent is already recorded and whose ticket is taken,
/// waiting only for its turn at the lights.
pub(crate) struct AwayTurn {
    ticket: u64,
    kind: TxKind,
}

impl AwayTurn {
    pub(crate) async fn run<R: Runtime>(
        self,
        app: &AppHandle<R>,
    ) -> Result<ApplyOutputsResult, String> {
        run_ticketed(app, self.ticket, self.kind).await
    }
}

#[cfg(test)]
impl OutputsState {
    /// The last thing a return writes. While this is held it has its ticket and gets no further.
    pub(crate) fn hold_the_return_for_tests(&self) -> impl Drop + '_ {
        locked(&self.returned_until)
    }

    pub(crate) fn is_away_for_tests(&self) -> bool {
        locked(&self.away).is_some()
    }
}

/// Records an away edge at once, on the thread that heard it, so a quick lock
/// and unlock take their tickets in the order they happened; only the lights
/// wait for a turn. `None` when there is nothing to do: the setting keeps the
/// lights on, they were already off, or nothing was put out to put back.
/// docs/architecture/lighting-transaction.md ("Away").
pub(crate) fn prepare_away<R: Runtime>(app: &AppHandle<R>, edge: AwayEdge) -> Option<AwayTurn> {
    let state = app.state::<LightingRuntimeState>();
    let outputs = &state.outputs;
    let (ticket, kind) = match edge {
        AwayEdge::Leave => {
            if shell_state::persisted(app).is_some_and(|persisted| persisted.away_lights_kept()) {
                return None;
            }
            outputs.is_away.store(true, Ordering::SeqCst);
            let intent = outputs.intent();
            if !intent.known || intent.owes_off() {
                return None;
            }
            // A launch restore that lit the strip first has not ended while Hue waits to join it.
            let hue_waits = outputs.hue_waits_to_join();
            let put_out = if intent.kind == LightingModeKind::Off {
                // Off, but a launch restore or a return would still light it once the bridge or a strip
                // answers.
                outputs.waiting_mode()?
            } else {
                PutOut {
                    kind: intent.kind,
                    launching: intent.launching || hue_waits,
                }
            };
            // A choice still on its way in is saved now: the Off below takes
            // its turn before it would have been.
            if intent.persist_mode {
                persist_mode(app, &intent.kind, &state.tuning.stored());
            }
            locked(&outputs.away).replace(put_out);
            locked(&outputs.returned_until).take();
            let ticket = outputs.admit_mode(|intent| {
                intent.run(LightingModeKind::Off);
                intent.persist_mode = false;
                intent.switch_off = true;
                if hue_waits {
                    // Left out of the session for as long as it waited.
                    intent.bring(OutputTarget::Hue);
                }
            });
            cancel_boot_retry(app, "the user went away");
            outputs.cancel_boot_sink_wait("the user went away");
            (ticket, TxKind::Away { resume: false })
        }
        AwayEdge::Return => {
            outputs.is_away.store(false, Ordering::SeqCst);
            // The mode only: an output unplugged while away stays out of it.
            let Some((back, ticket)) = outputs.admit_return() else {
                settle_the_lights(app);
                return None;
            };
            locked(&outputs.returned_until).replace(Instant::now() + RETURN_SINK_WAIT_WINDOW);
            let kind = if back.launching {
                TxKind::Boot
            } else {
                TxKind::Away { resume: true }
            };
            (ticket, kind)
        }
    };
    Some(AwayTurn { ticket, kind })
}

/// A turn whose end tells the lights that no target names what holds now: a light that was changed while
/// nothing runs, or paused with nothing to come back to. A test or a scene is drawn for them anew in it.
fn settle_the_lights<R: Runtime>(app: &AppHandle<R>) {
    if app
        .state::<LightingRuntimeState>()
        .outputs
        .driven
        .is_empty()
    {
        return;
    }
    let of = app.clone();
    later(app, async move {
        let state = of.state::<LightingRuntimeState>();
        let turn = state.take_turn().await;
        if let Err(error) = blocking(&of, super::super::preview_scene::draw_borrowed_anew).await {
            warn!("[outputs] a changed light is not in the test or the scene that runs: {error}");
        }
        drop(turn);
    });
}

/// Once the turns that are under way at the lights are over, and the lights were told what holds now.
pub(crate) async fn once_the_lights_are_told<R: Runtime>(app: &AppHandle<R>) {
    drop(app.state::<LightingRuntimeState>().take_turn().await);
}

/// `prepare_away` and its turn in one, for a caller with nothing to order.
#[cfg(test)]
pub(crate) async fn away_with<R: Runtime>(
    app: &AppHandle<R>,
    edge: AwayEdge,
) -> Result<Option<ApplyOutputsResult>, String> {
    match prepare_away(app, edge) {
        Some(turn) => turn.run(app).await.map(Some),
        None => Ok(None),
    }
}

/// What `note_correction_saved` is told after a write that starts now.
pub fn corrections_retuned<R: Runtime>(app: &AppHandle<R>) -> u64 {
    app.try_state::<LightingRuntimeState>()
        .map_or(0, |state| state.tuning.corrections_retuned())
}

/// A window saved the colour correction, in a write that began at `covered`
/// (`corrections_retuned`). The re-apply is `note_settings_saved`'s.
pub fn note_correction_saved<R: Runtime>(app: &AppHandle<R>, covered: u64) {
    if let Some(state) = app.try_state::<LightingRuntimeState>() {
        state.tuning.correction_saved(covered);
    }
}

/// Called for every write a window makes to the shell state. A write naming a
/// setting the running mode reads re-applies the mode once the edit settles.
/// This replaces the per-setting re-dispatches each settings panel used to
/// make, which reached only the window that made them.
pub fn note_settings_saved<'k, R: Runtime>(
    app: &AppHandle<R>,
    keys: impl IntoIterator<Item = &'k str>,
) {
    let keys: Vec<&str> = keys.into_iter().collect();
    let Some(state) = app.try_state::<LightingRuntimeState>() else {
        return;
    };
    if state.outputs.boot_hue_parked() && keys.iter().any(|key| HUE_PAIRING_KEYS.contains(key)) {
        // Read after the save, not in it: this runs under the shell-state lock.
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if !hue_paired(&app)
                && app
                    .state::<LightingRuntimeState>()
                    .outputs
                    .cancel_boot_hue_park("the bridge was forgotten")
            {
                health::note_boot_resume_pending(&app, false);
            }
        });
    }
    let read: Vec<&str> = keys
        .into_iter()
        .filter(|key| SETTINGS_THE_MODE_READS.contains(key))
        .collect();
    if read.is_empty() {
        return;
    }
    if read.contains(&"selectedDisplayId") {
        state.outputs.display_chosen.store(true, Ordering::SeqCst);
    }
    for key in &read {
        let named = match *key {
            // The first strip's own can run beside the one the mode is for.
            "ledCalibration" | OTHER_STRIPS_CHANGED => &state.outputs.other_strips_changed,
            LIGHT_ROWS_CHANGED => &state.outputs.light_rows_changed,
            _ => &state.outputs.settings_beyond_strips,
        };
        named.store(true, Ordering::SeqCst);
    }
    let generation = state
        .outputs
        .settings_generation
        .fetch_add(1, Ordering::SeqCst)
        + 1;
    state.tuning.mark_stale();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SETTINGS_REFRESH_DEBOUNCE).await;
        let Some(state) = app.try_state::<LightingRuntimeState>() else {
            return;
        };
        if state.outputs.settings_generation.load(Ordering::SeqCst) != generation {
            return;
        }
        // Before the flags are read, so that whoever waits for them sees one or the other.
        #[cfg(test)]
        let _under_way = super::super::runtime::one_more_under_way(&app);
        // Read here, not in the save: that runs under the shell-state lock.
        let beyond = state
            .outputs
            .settings_beyond_strips
            .swap(false, Ordering::SeqCst);
        let others = state
            .outputs
            .other_strips_changed
            .swap(false, Ordering::SeqCst);
        let lights = state
            .outputs
            .light_rows_changed
            .swap(false, Ordering::SeqCst);
        if !beyond
            && !lights
            && calibration_is_current(&app)
            && (!others || blocking(&app, strips_are_current).await.unwrap_or(false))
        {
            crate::commands::room_feed::refresh_later(&app);
            return;
        }
        match refresh_running_with(&app).await {
            Ok(Some(result)) => info!("[outputs] settings refresh: {}", result.status.code),
            Ok(None) => {}
            Err(error) => warn!("[outputs] settings refresh failed: {error}"),
        }
        if lights {
            settle_the_lights(&app);
        }
    });
}

/// LED Setup saves the layout on every step, most of them leaving it as the
/// running mode already carries it; a mode off the strip does not read it.
pub(super) fn calibration_is_current<R: Runtime>(app: &AppHandle<R>) -> bool {
    let running = app.state::<LightingRuntimeState>().snapshot.read().mode;
    if !running_targets(&running).contains(&OutputTarget::Usb) {
        return true;
    }
    let saved = shell_state::persisted(app);
    let Ok(strips) = strips_from(&app.state::<LocalOutputRegistry>(), saved.as_ref()) else {
        return false;
    };
    running.led_calibration == saved_layout_for(&strips, &|| saved.clone())
}

/// Test hook called while a transaction compares the strips, off its thread.
#[cfg(test)]
pub(crate) struct StripsCheckProbe(pub(crate) Box<dyn Fn() + Send + Sync>);

/// The running mode drives the strips the saved setup asks for, each as it is
/// saved, and draws for the lights there are. A strip that is not connected, or that the mode would leave out, is
/// saved without restarting anything.
pub(super) fn strips_are_current<R: Runtime>(app: &AppHandle<R>) -> Result<bool, String> {
    #[cfg(test)]
    if let Some(probe) = app.try_state::<StripsCheckProbe>() {
        (probe.0)();
    }
    let strips = strips_from(
        &app.state::<LocalOutputRegistry>(),
        shell_state::persisted(app).as_ref(),
    )?;
    let state = app.state::<LightingRuntimeState>();
    let lights = state.outputs.driven.all();
    let owner = state.lock_owner_recovered();
    Ok(owner.draws_for(&lights) && drives_strips_of(&owner, &strips))
}

/// The request a tray mode sends. The payload is left out on purpose: the
/// transaction keeps the last colour — `DEFAULT_SOLID` before any — the last
/// Ambilight settings, and the last effect.
pub(crate) fn tray_request(kind: LightingModeKind) -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        mode: Some(LightingModeConfig {
            kind,
            ..LightingModeConfig::default()
        }),
        targets: None,
        lights: None,
        origin: LightingOrigin::Tray,
        scene: None,
    }
}

/// The answer is published as the snapshot's `lastOutcome`: the tray has no
/// window to read a reply, so the main window raises it.
pub fn run_tray_lighting<R: Runtime>(app: &AppHandle<R>, kind: LightingModeKind) {
    note_tray_press(app);
    let of = app.clone();
    later(app, async move {
        let app = of;
        match apply_outputs_with(&app, tray_request(kind)).await {
            Ok(result) => info!("[outputs] tray {kind:?}: {}", result.status.code),
            Err(error) => warn!("[outputs] tray {kind:?} failed: {error}"),
        }
    });
}

/// The running mode's own item: no choice, as its button in the main window is none, unless the
/// mode's worker is dead and this is how it is started again, or a picture only interrupted the mode.
pub fn rerun_tray_lighting<R: Runtime>(app: &AppHandle<R>, kind: LightingModeKind) {
    let of = app.clone();
    later(app, async move {
        let app = of;
        let gone = blocking(&app, |app| {
            Ok(picture_takes_lights(app) || worker_dead(app)?)
        });
        if gone.await.unwrap_or(false) {
            run_tray_lighting(&app, kind);
        }
    });
}

/// A picture of the preview has the lights, is on its way to them, or is not off them yet.
pub(super) fn picture_takes_lights<R: Runtime>(app: &AppHandle<R>) -> bool {
    let on_screen = app
        .try_state::<PreviewSessionState>()
        .is_some_and(|preview| preview.has_scene());
    on_screen || app.state::<LightingRuntimeState>().scene_active()
}

/// A scene as the tray plays it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct TrayPlay {
    pub(crate) mode: LightingModeConfig,
    pub(crate) level: Option<f32>,
    pub(crate) smoothing: Option<LightingSmoothingPreset>,
}

/// A press on a tray line that says what should run, and what had been said by then.
#[derive(Clone, Copy, Debug)]
pub(crate) struct TrayPress {
    nth: u64,
    since: u64,
}

pub(crate) fn note_tray_press<R: Runtime>(app: &AppHandle<R>) -> TrayPress {
    let outputs = &app.state::<LightingRuntimeState>().outputs;
    TrayPress {
        nth: outputs.tray_presses.fetch_add(1, Ordering::SeqCst) + 1,
        since: outputs.intent().chosen_ticket,
    }
}

/// Plays a scene as a window does: its smoothing is saved first, since the mode reads it from there,
/// and a choice made during that write wins over it. Over the mode that runs it is a retune, which
/// leaves a wait for Hue and a sunrise's start as they are. `None` for one that was overtaken.
pub(crate) async fn play_from_tray<R: Runtime>(
    app: &AppHandle<R>,
    press: TrayPress,
    play: TrayPlay,
) -> Result<Option<CommandStatus>, String> {
    if let Some(smoothing) = play.smoothing {
        let saved = blocking(app, move |app| save_smoothing(app, smoothing)).await;
        if let Err(error) = saved {
            warn!("[outputs] the scene's smoothing was not saved: {error}");
        }
    }
    {
        let outputs = &app.state::<LightingRuntimeState>().outputs;
        if outputs.tray_presses.load(Ordering::SeqCst) != press.nth
            || outputs.is_chosen_anew(press.since)
        {
            return Ok(None);
        }
    }
    let mut mode = play.mode;
    let scene = Some(ScenePlay::at(play.level));
    if goes_on_in(app, mode.kind).await? {
        if let (Some(ambilight), Some(smoothing)) = (mode.ambilight.as_mut(), play.smoothing) {
            ambilight.lighting_smoothing_preset = Some(smoothing);
        }
        let tuning = LightingTuning {
            solid: mode.solid,
            ambilight: mode.ambilight,
            effect: mode.effect,
            scene,
            ..LightingTuning::default()
        };
        let retuned = retune_lighting(app.clone(), tuning).await?;
        return Ok(Some(retuned.status));
    }
    let request = ApplyOutputsRequest {
        mode: Some(mode),
        targets: None,
        lights: None,
        origin: LightingOrigin::Tray,
        scene,
    };
    let applied = apply_outputs_with(app, request).await?;
    Ok(Some(applied.status))
}

/// `kind` runs, is meant to, and can take another look as it is: a dead worker has to be started again,
/// and a test or a picture that has the lights, or is about to, is ended by a choice.
pub(super) async fn goes_on_in<R: Runtime>(
    app: &AppHandle<R>,
    kind: LightingModeKind,
) -> Result<bool, String> {
    let state = app.state::<LightingRuntimeState>();
    if let Some(users) = state.outputs.before_app_light() {
        // The scene is played over the user's own light, and ends the app's.
        return Ok(users.kind == kind && state.snapshot.read().mode.kind == kind);
    }
    if state.outputs.intent().kind != kind || state.snapshot.read().mode.kind != kind {
        return Ok(false);
    }

    blocking(app, |app| {
        Ok(!worker_dead(app)? && !preview_owns_lights(app)? && !picture_takes_lights(app))
    })
    .await
}

pub(super) fn save_smoothing<R: Runtime>(
    app: &AppHandle<R>,
    smoothing: LightingSmoothingPreset,
) -> Result<(), String> {
    let saved = shell_state::persisted(app)
        .and_then(|state| state.lighting_intensity_preset())
        .unwrap_or_default();
    if saved == smoothing {
        return Ok(());
    }
    let mut set = Map::new();
    set.insert(shell_state::SMOOTHING_KEY.to_string(), json!(smoothing));
    shell_state::patch_from_rust(app, set)?;
    // Rust's own writes re-apply nothing, and what runs has to take it on where the scene is refused.
    note_settings_saved(app, [shell_state::SMOOTHING_KEY]);
    Ok(())
}

pub(crate) fn play_scene_from_tray<R: Runtime>(app: &AppHandle<R>, play: TrayPlay) {
    let press = note_tray_press(app);
    let of = app.clone();
    later(app, async move {
        let app = of;
        match play_from_tray(&app, press, play).await {
            Ok(Some(status)) => info!("[outputs] tray scene: {}", status.code),
            Ok(None) => info!("[outputs] tray scene: overtaken by a newer choice"),
            Err(error) => warn!("[outputs] tray scene failed: {error}"),
        }
    });
}

/// What the tray names beside what runs: the brightness, and what a press on Solid and on Effect brings
/// back, which under the light of an app is the user's own still. `None` where this session has not said, before the launch restore.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct TrayLooks {
    pub(crate) brightness: Option<f32>,
    pub(crate) solid: Option<SolidColorPayload>,
    pub(crate) effect: Option<EffectPayload>,
}

pub(crate) fn tray_looks<R: Runtime>(app: &AppHandle<R>) -> TrayLooks {
    let state = app.state::<LightingRuntimeState>();
    let runs = state.tuning.stored();
    let brightness = runs.brightness;
    let users = state.outputs.before_app_light();
    let users = users.map_or(runs, |before| before.looks);
    TrayLooks {
        brightness,
        solid: users.solid,
        effect: users.effect,
    }
}

/// The slider's own way: what runs, or is coming up, at `brightness`. A scene that plays at a level of
/// its own is dimmed for this run, and the user's brightness stays. Nothing takes a retune while a
/// picture has the lights, so there it is a request that ends the picture, as the slider's is, and the
/// mode comes back dimmed.
pub(crate) async fn dim_from_tray<R: Runtime>(
    app: &AppHandle<R>,
    brightness: f32,
) -> Result<Option<CommandStatus>, String> {
    let state = app.state::<LightingRuntimeState>();
    let kind = state.outputs.intent().kind;
    if kind == LightingModeKind::Off {
        return Ok(None);
    }
    let persisted = shell_state::persisted(app);
    let stored = state.tuning.stored();
    let mut mode = payload_for(kind, &[], &stored, persisted.as_ref(), None);
    mode.stamp_brightness(brightness);
    if blocking(app, |app| Ok(picture_takes_lights(app))).await? {
        let request = ApplyOutputsRequest {
            mode: Some(LightingModeConfig {
                kind,
                solid: mode.solid,
                ambilight: mode.ambilight,
                effect: mode.effect,
                ..LightingModeConfig::default()
            }),
            targets: None,
            lights: None,
            origin: LightingOrigin::Tray,
            scene: stored.level.map(|_| ScenePlay {
                level: Some(brightness),
                adjusts: true,
            }),
        };
        let applied = adjust_outputs_with(app, request).await?;
        return Ok(Some(applied.status));
    }
    let tuning = LightingTuning {
        solid: mode.solid,
        ambilight: mode.ambilight,
        effect: mode.effect,
        ..LightingTuning::default()
    };
    let retuned = retune_lighting(app.clone(), tuning).await?;
    Ok(Some(retuned.status))
}

pub fn set_tray_brightness<R: Runtime>(app: &AppHandle<R>, brightness: f32) {
    let of = app.clone();
    later(app, async move {
        let app = of;
        match dim_from_tray(&app, brightness).await {
            Ok(Some(status)) => info!("[outputs] tray brightness: {}", status.code),
            Ok(None) => {}
            Err(error) => warn!("[outputs] tray brightness failed: {error}"),
        }
    });
}

/// Takes Hue out of the running mode and stops its stream, for a bridge that is forgotten. With nothing else
/// selected the mode ends, the way Off does; nothing is saved either way.
pub(crate) async fn release_hue_with<R: Runtime>(
    app: &AppHandle<R>,
    trigger: HueRuntimeTriggerSource,
) -> Result<ApplyOutputsResult, String> {
    take_hue_out(app, trigger, |intent| intent.give_up(OutputTarget::Hue)).await
}

/// The same for an area that is deleted. Hue is still switched on, so it is only missing from here on: it is one
/// press, or one more try, from joining an area that is made again.
pub(crate) async fn release_hue_of_its_area<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<ApplyOutputsResult, String> {
    let state = app.state::<LightingRuntimeState>();
    let trigger = HueRuntimeTriggerSource::DeviceSurface;
    take_hue_out(app, trigger, |intent| {
        intent.miss(OutputTarget::Hue);
        state.outputs.app_light_lost(OutputTarget::Hue);
    })
    .await
}

async fn take_hue_out<R: Runtime>(
    app: &AppHandle<R>,
    trigger: HueRuntimeTriggerSource,
    leave: impl FnOnce(&mut LightingIntent),
) -> Result<ApplyOutputsResult, String> {
    let state = app.state::<LightingRuntimeState>();
    let mut previous = OutputTargets::new();
    let ticket = state.outputs.admit(|intent| {
        previous.clone_from(&intent.targets);
        leave(intent);
    });
    let picture = choice_pressed(app);
    cancel_boot_retry(app, "Hue was stopped");
    let released = run_ticketed(app, ticket, TxKind::Release { trigger, previous }).await;
    choice_answered(app, picture);
    released
}

/// A fresh start of Hue that is in the intent already and has its ticket, waiting only for its turn.
pub(crate) struct HueRestart {
    ticket: u64,
    picture: Option<u64>,
}

/// Asks for a fresh Hue stream for the running mode, in the press itself: asked for later, it would come after a
/// press that followed it and bring back the Hue that one left out. While Off there is none to join: a Hue that
/// was missing is in the session again, and nothing else is touched.
pub(crate) fn prepare_hue_restart<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<HueRestart, Box<ApplyOutputsResult>> {
    let state = app.state::<LightingRuntimeState>();
    let Some(ticket) = state.outputs.admit_hue_restart() else {
        info!("[outputs] Hue restart: lighting is off, nothing to join");
        let intent = state.outputs.intent();
        state
            .snapshot
            .publish(app, |snapshot| snapshot.select(&intent));
        return Err(Box::new(ApplyOutputsResult {
            status: nothing_running_status(),
            request_id: state.outputs.lease_id(),
            snapshot: state.snapshot.read(),
            outcome: ApplyOutputsOutcome::default(),
        }));
    };
    let picture = choice_pressed(app);
    cancel_boot_retry(app, "Hue was restarted");
    // The press answers "is Hue in the mode" afresh, as a choice does.
    state
        .snapshot
        .publish(app, |snapshot| snapshot.hue_held_out_reason = None);
    Ok(HueRestart { ticket, picture })
}

pub(crate) async fn run_hue_restart<R: Runtime>(
    app: &AppHandle<R>,
    HueRestart { ticket, picture }: HueRestart,
) -> Result<ApplyOutputsResult, String> {
    let _ = blocking(app, |app| {
        // A press since then may have left Hue out, and saved that.
        let intent = app.state::<LightingRuntimeState>().outputs.intent();
        if intent.targets.contains(&OutputTarget::Hue) {
            persist_hue_target(app);
        }
        Ok(())
    })
    .await;
    let restarted = run_ticketed(app, ticket, TxKind::HueRestart).await;
    choice_answered(app, picture);
    restarted
}

/// `prepare_hue_restart` and its turn in one, for a caller with nothing to order.
#[cfg(test)]
pub(crate) async fn restart_hue_with<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<ApplyOutputsResult, String> {
    match prepare_hue_restart(app) {
        Ok(restart) => run_hue_restart(app, restart).await,
        Err(answered) => Ok(*answered),
    }
}
