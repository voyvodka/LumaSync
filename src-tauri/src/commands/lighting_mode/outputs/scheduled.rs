//! An entry of the schedule at the lights (`crate::schedule` decides when). With the lights free it is a request
//! as a program outside makes it. Behind a lock and under an app's light it is saved at once and written into
//! what comes back, since what is only remembered would be lost with the app.
//! docs/architecture/light-schedule.md

use super::app_light::AppPlay;
use super::switch::{connect_missing, leave, let_go_later, Leaving, NamedLights};
use super::*;
use crate::app_light::saved::AppLight;
use crate::lights::offers;
use crate::lights::switch::{switch_lights, switchable, LightChoice, Switched};

/// What an entry came to.
#[derive(Debug)]
pub(crate) enum Went {
    /// The lights are as it says, or will be as they come back.
    Done,
    /// The user tries the lights out, or a start is under way.
    Waits,
    /// The user has chosen since.
    Overtaken,
    /// `None`: none of its lights is there any more.
    Refused(Option<Box<LightingOutcome>>),
}

struct Planned {
    play: AppPlay,
    lights: Option<LightChoice>,
}

/// `named` are its lights, where it is not for all of them.
fn planned<R: Runtime>(
    app: &AppHandle<R>,
    light: &AppLight,
    named: Option<&[String]>,
) -> Result<Planned, Went> {
    let Some(play) = AppPlay::of(app, light) else {
        let status = refused_status("the scene is gone, or this build cannot play it".to_string());
        return Err(refused(LightingModeKind::Off, untouched(app, status)));
    };
    if play.mode.kind == LightingModeKind::Off {
        return Ok(Planned { play, lights: None });
    }
    let offered = offers(app);
    let there = app
        .state::<shell_state::ShellStateStore>()
        .with_state(|state| state.map(|state| switchable(state, &offered)))
        .unwrap_or_default();
    let is_for = |id: &String| named.is_none_or(|named| named.contains(id));
    let lights: LightChoice = there
        .into_iter()
        .map(|id| {
            let on = is_for(&id);
            (id, on)
        })
        .collect();
    if named.is_some() && !lights.values().any(|on| *on) {
        return Err(Went::Refused(None));
    }
    Ok(Planned {
        play,
        lights: Some(lights),
    })
}

fn refused(kind: LightingModeKind, result: ApplyOutputsResult) -> Went {
    Went::Refused(Some(Box::new(LightingOutcome {
        request_id: result.request_id,
        origin: LightingOrigin::Boot,
        kind,
        status: result.status,
        outcome: result.outcome,
    })))
}

/// Writes the entry into what comes back, for a user who is away or an app that has the lights. `None` where
/// they are free. Never waits for a turn: the return asks this on the thread that heard of it.
pub(crate) fn keep_scheduled<R: Runtime>(
    app: &AppHandle<R>,
    light: &AppLight,
    named: Option<&[String]>,
) -> Option<Went> {
    let state = app.state::<LightingRuntimeState>();
    let outputs = &state.outputs;
    if !outputs.holds_app_light() && !outputs.is_away.load(Ordering::SeqCst) {
        return None;
    }
    let Planned { play, lights } = match planned(app, light, named) {
        Ok(planned) => planned,
        Err(went) => return Some(went),
    };
    let kind = play.mode.kind;
    let brightness =
        shell_state::persisted(app).map_or(1.0, |persisted| persisted.lighting_brightness());
    let for_the_app = outputs.schedule_under_app_light(&play, lights.as_ref(), brightness);
    let under_an_app = for_the_app.is_some();
    let looks = match for_the_app {
        Some(looks) => looks,
        None => outputs.schedule_while_away(&state.tuning, &play, brightness)?,
    };
    if let Some(smoothing) = play.smoothing {
        if let Err(error) = save_smoothing(app, smoothing) {
            warn!("[outputs] the scene's smoothing was not saved: {error}");
        }
    }
    persist_mode(app, &kind, &looks);
    match lights {
        // The app's light stays on the lights it has.
        lights if under_an_app => crate::schedule::owe_lights(app, lights.as_ref()),
        Some(lights) => {
            if let Some(leaving) = switch_now(app, &lights) {
                let_go_later(app, leaving);
            }
        }
        None => {}
    }
    info!("[outputs] asked by the schedule: {kind:?} is what comes back");
    Some(Went::Done)
}

/// Runs the entry on lights that are free.
pub(crate) async fn run_scheduled<R: Runtime>(
    app: &AppHandle<R>,
    light: &AppLight,
    named: Option<&[String]>,
) -> Went {
    let Planned { mut play, lights } = match planned(app, light, named) {
        Ok(planned) => planned,
        Err(went) => return went,
    };
    let kind = play.mode.kind;
    let is_a_scene = matches!(light, AppLight::Scene(_));
    let mut brightness = None;
    if kind == LightingModeKind::Ambilight && !is_a_scene {
        // By its kind alone it would come back as the scene it last was, at that one's level.
        let tuning = &app.state::<LightingRuntimeState>().tuning;
        let saved = shell_state::persisted(app);
        let look = tuning.stored().ambilight;
        play.mode.ambilight = look
            .or_else(|| saved.as_ref()?.ambilight())
            .or_else(|| Some(AmbilightPayload::full()));
        brightness = tuning
            .brightness()
            .or_else(|| Some(saved.as_ref()?.lighting_brightness()));
    }
    if let (Some(ambilight), Some(smoothing)) = (play.mode.ambilight.as_mut(), play.smoothing) {
        ambilight.lighting_smoothing_preset = Some(smoothing);
    }
    let request = OutsideRequest {
        mode: Some(play.mode),
        scene: is_a_scene.then(|| ScenePlay::at(play.level)),
        brightness,
        lights,
    };
    let asked = super::outside::set_for(app, request, |since| AskedBy::Schedule { since }).await;
    let result = match asked {
        Ok(result) => result,
        Err(error) => untouched(app, refused_status(error)),
    };
    match result.status.code.as_str() {
        "OUTPUTS_SUPERSEDED" => Went::Overtaken,
        "OUTPUTS_HELD" => Went::Waits,
        code if code.starts_with("OUTPUTS_APPLIED") => Went::Done,
        _ => refused(kind, result),
    }
}

impl OutputsState {
    /// The schedule's time came while the user is away: what the return puts back is the entry's from here on.
    /// What is to be saved of it, or `None` where the user is back.
    fn schedule_while_away(
        &self,
        tuning: &TuningCell,
        play: &AppPlay,
        users_brightness: f32,
    ) -> Option<StoredTuning> {
        let kind = play.mode.kind;
        let mut intent = locked(&self.intent);
        // Asked with the intent locked, as the return writes it.
        if !self.is_away.load(Ordering::SeqCst) {
            return None;
        }
        let mut away = locked(&self.away);
        let was = away.take();
        *away = (kind != LightingModeKind::Off).then_some(PutOut {
            kind,
            launching: was.is_some_and(|was| was.launching),
        });
        intent.chosen_from = None;
        tuning.recall_brightness(|| Some(users_brightness));
        let was = was.map_or(LightingModeKind::Off, |was| was.kind);
        Some(tuning.choose(&play.mode, play.level, was))
    }
}

/// Switches lights with no turn for it: the one that comes next plans with them. What went off is to be let go of
/// after that turn. `None` where it could not be saved.
fn switch_now<R: Runtime>(app: &AppHandle<R>, choice: &LightChoice) -> Option<Leaving> {
    let offered = offers(app);
    let mut switched = Err(String::new());
    let saved = shell_state::update_from_rust(app, |state| {
        switched = switch_lights(state, choice, &offered);
        switched.is_ok()
    });
    let Switched { on, off } = match (switched, saved) {
        (Ok(switched), Ok(_)) => switched,
        (Err(id), Ok(_)) => {
            warn!("[outputs] the schedule names a light that is gone: {id}");
            return None;
        }
        (_, Err(error)) => {
            warn!("[outputs] the schedule could not switch the lights: {error}");
            return None;
        }
    };
    let state = app.state::<LightingRuntimeState>();
    let saved = shell_state::persisted(app);
    let strips = saved
        .as_ref()
        .map(PersistedShellState::strips)
        .unwrap_or_default();
    let intent = {
        let mut intent = locked(&state.outputs.intent);
        intent.follow_lights(NamedLights::of(choice, &strips), saved.as_ref());
        intent.clone()
    };
    state
        .snapshot
        .publish(app, |snapshot| snapshot.select(&intent));
    let _ = connect_missing(app, on);
    Some(leave(app, off))
}

/// The app's light is over: the lights the schedule named under it are switched, inside the turn that brings the
/// user's own back.
pub(super) async fn settle_owed_lights<R: Runtime>(app: &AppHandle<R>, lights: LightChoice) {
    let switched = blocking(app, move |app| {
        crate::schedule::forget_owed_lights(app);
        Ok(switch_now(app, &lights))
    });
    if let Ok(Some(leaving)) = switched.await {
        let_go_later(app, leaving);
    }
}
