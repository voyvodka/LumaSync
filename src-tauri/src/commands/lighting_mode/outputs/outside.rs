//! What a program outside the app asks of the lights. It goes the ways of a press: a scene and a brightness as the
//! tray plays and dims them, everything else as one request. It gives way to whoever has the lights, and to a choice
//! made after it. docs/architecture/lighting-transaction.md ("A program outside the app")

use super::*;

/// How long it waits for what is under way: a settings refresh, or a start that is nearly there.
const START_WAIT: Duration = Duration::from_millis(if cfg!(test) { 300 } else { 5_000 });

/// `OutsideRequest` in `src/shared/contracts/lightingRuntime.ts`.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutsideRequest {
    /// Its payload's brightness is not read.
    #[serde(default)]
    pub mode: Option<LightingModeConfig>,
    /// `mode` is a scene. Its response comes in the Ambilight payload.
    #[serde(default)]
    pub scene: Option<ScenePlay>,
    /// What `mode` comes up at, or what runs is dimmed to.
    #[serde(default)]
    pub brightness: Option<f32>,
    #[serde(default)]
    pub lights: Option<LightChoice>,
}

impl OutsideRequest {
    fn kind(&self) -> Option<LightingModeKind> {
        self.mode.as_ref().map(|mode| mode.kind)
    }

    /// It only asks whether a light may blink.
    fn asks_to_blink(&self) -> bool {
        self.mode.is_none() && self.brightness.is_none() && self.lights.is_none()
    }

    fn is_off(&self) -> bool {
        self.kind() == Some(LightingModeKind::Off)
    }
}

/// Who has the lights: the `details` of `OUTPUTS_HELD`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum HeldBy {
    /// The computer is locked, asleep, or its display dark.
    Away,
    /// They are the light of an app.
    App,
    /// The user tries them out: a test, a picture of the preview, LED Setup, a scene being edited.
    Hand,
    /// A change of them is under way.
    Starting,
}

impl HeldBy {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Away => "away",
            Self::App => "app",
            Self::Hand => "hand",
            Self::Starting => "starting",
        }
    }
}

impl OutputsState {
    /// A request at the lights has not had its turn yet.
    fn turn_is_pending(&self) -> bool {
        self.latest_ticket.load(Ordering::SeqCst) > self.last_turn.load(Ordering::SeqCst)
    }

    /// The user has pressed something since `since`, or came back to the computer. Nothing asked from outside
    /// counts in either.
    fn is_overtaken(&self, intent: &LightingIntent, since: u64) -> bool {
        intent.chosen_ticket > since || self.pressed.load(Ordering::SeqCst) > since
    }

    /// `record_arrival`, unless somebody got ahead since the lights were found free: asked with the intent locked,
    /// as every ticket is taken, so nothing comes in between.
    pub(super) fn record_from_outside(
        &self,
        since: u64,
        request: &Request,
        running_kind: LightingModeKind,
        persisted: Option<&PersistedShellState>,
        saved_now: impl Fn() -> Option<PersistedShellState>,
    ) -> Result<Arrival, CommandStatus> {
        let mut intent = locked(&self.intent);
        if self.is_overtaken(&intent, since) {
            return Err(overtaken_status());
        }
        if locked(&self.away).is_some() {
            return Err(held_status(HeldBy::Away));
        }
        if self.holds_app_light() {
            return Err(held_status(HeldBy::App));
        }
        let is_off = request.mode.as_ref().map(|mode| mode.kind) == Some(LightingModeKind::Off);
        if !is_off && self.turn_is_pending() {
            return Err(held_status(HeldBy::Starting));
        }
        Ok(self.arrive(
            &mut intent,
            request,
            running_kind,
            persisted,
            SaveTargets::Changes,
            saved_now,
        ))
    }
}

/// Who has the lights against `request`, apart from a change that is under way.
async fn holder<R: Runtime>(app: &AppHandle<R>, request: &OutsideRequest) -> Option<HeldBy> {
    let outputs = &app.state::<LightingRuntimeState>().outputs;
    // With the lights kept on behind a lock the screen is still not there to be followed.
    let needs_the_screen = request.kind() == Some(LightingModeKind::Ambilight);
    if locked(&outputs.away).is_some()
        || dark_while_away(app)
        || (needs_the_screen && crate::away::is_away(app))
    {
        return Some(HeldBy::Away);
    }
    // A dim of an app's light is that run's alone, and a light's switch is no choice of what runs. A blink would
    // take the light away from it.
    if (request.mode.is_some() || request.asks_to_blink()) && outputs.holds_app_light() {
        return Some(HeldBy::App);
    }
    let tried_out = crate::app_light::is_held(app)
        || blocking(app, |app| {
            Ok(preview_owns_lights(app)? || picture_takes_lights(app))
        })
        .await
        .unwrap_or(true);
    tried_out.then_some(HeldBy::Hand)
}

/// `holder`, once what is under way is over. An Off waits for nothing, as in the tray: it is what ends a start.
async fn wait_until_free<R: Runtime>(
    app: &AppHandle<R>,
    request: &OutsideRequest,
) -> Option<HeldBy> {
    let outputs = &app.state::<LightingRuntimeState>().outputs;
    let until = tokio::time::Instant::now() + START_WAIT;
    loop {
        let changed = outputs.lights_changed.notified();
        tokio::pin!(changed);
        // Registered before the look, so a turn that ends between the two wakes it.
        changed.as_mut().enable();
        if let Some(holder) = holder(app, request).await {
            return Some(holder);
        }
        if request.is_off() || !outputs.turn_is_pending() {
            return None;
        }
        if tokio::time::timeout_at(until, changed).await.is_err() {
            return Some(HeldBy::Starting);
        }
    }
}

/// What the user's sliders and colours last came to.
#[derive(PartialEq)]
struct Look {
    brightness: Option<f32>,
    level: Option<f32>,
    solid: Option<SolidColorPayload>,
    ambilight: Option<AmbilightPayload>,
    effect: Option<EffectPayload>,
}

impl Look {
    fn of<R: Runtime>(app: &AppHandle<R>) -> Self {
        let stored = app.state::<LightingRuntimeState>().tuning.stored();
        Self {
            brightness: stored.brightness,
            level: stored.level,
            solid: stored.solid,
            ambilight: stored.ambilight,
            effect: stored.effect,
        }
    }
}

/// The body of `set_lights_from_outside`.
pub(crate) async fn set_from_outside<R: Runtime>(
    app: &AppHandle<R>,
    mut request: OutsideRequest,
) -> Result<ApplyOutputsResult, String> {
    let state = app.state::<LightingRuntimeState>();
    let outputs = &state.outputs;
    let since = outputs.latest_ticket.load(Ordering::SeqCst);
    let looks = Look::of(app);
    // A drag takes no ticket.
    let is_overtaken = || outputs.is_overtaken(&outputs.intent(), since) || Look::of(app) != looks;
    if let Some(by) = wait_until_free(app, &request).await {
        info!("[outputs] asked from outside: held ({})", by.as_str());
        return Ok(untouched(app, held_status(by)));
    }
    request.brightness = request
        .brightness
        .filter(|brightness| brightness.is_finite())
        .map(|brightness| brightness.clamp(0.0, 1.0));

    if is_overtaken() {
        return Ok(untouched(app, overtaken_status()));
    }
    let starts = match request.kind() {
        None => false,
        Some(LightingModeKind::Off) => true,
        Some(kind) => !goes_on_in(app, kind).await?,
    };
    let result = if starts {
        if let Err(status) = make_ready(app, &request, &is_overtaken).await {
            return Ok(untouched(app, status));
        }
        let (mode, scene) = coming_up(app, &request);
        choose(app, since, mode, scene, request.lights).await
    } else {
        let lights = request.lights.take().filter(|lights| !lights.is_empty());
        let has_switched = lights.is_some();
        let switched = match lights {
            Some(lights) => choose(app, since, None, None, Some(lights)).await?,
            None => untouched(app, unchanged_status()),
        };
        if is_overtaken() {
            return Ok(untouched(app, overtaken_status()));
        }
        let changes = request.mode.is_some() || request.brightness.is_some();
        if changes && switched.status.code.starts_with("OUTPUTS_APPLIED") {
            // Somebody can have come during the switch's turn, which is done all the same.
            match make_ready(app, &request, &is_overtaken).await {
                Ok(()) => change_what_runs(app, request).await?,
                Err(status) if has_switched && status.code == "OUTPUTS_HELD" => {
                    info!("[outputs] asked from outside: held after a switch");
                }
                Err(status) => return Ok(untouched(app, status)),
            }
        }
        Ok(switched)
    };
    let mut result = result?;
    info!("[outputs] asked from outside: {}", result.status.code);
    result.snapshot = state.snapshot.read();
    Ok(result)
}

/// Asked again right before the look changes: whether the user has said something since, or somebody has the lights.
/// The response of a scene is saved here, since the mode reads it from the settings, as when the tray plays one.
async fn make_ready<R: Runtime>(
    app: &AppHandle<R>,
    request: &OutsideRequest,
    is_overtaken: &(dyn Fn() -> bool + Sync),
) -> Result<(), CommandStatus> {
    let ask = || async {
        if is_overtaken() {
            return Err(overtaken_status());
        }
        holder(app, request)
            .await
            .map_or(Ok(()), |by| Err(held_status(by)))
    };
    ask().await?;
    let scene = request.scene.and(request.mode.as_ref());
    let Some(ambilight) = scene.and_then(|mode| mode.ambilight.as_ref()) else {
        return Ok(());
    };
    let smoothing = ambilight.lighting_smoothing_preset.unwrap_or_default();
    let saved = blocking(app, move |app| save_smoothing(app, smoothing)).await;
    if let Err(error) = saved {
        warn!("[outputs] the scene's smoothing was not saved: {error}");
    }
    ask().await
}

async fn choose<R: Runtime>(
    app: &AppHandle<R>,
    since: u64,
    mode: Option<LightingModeConfig>,
    scene: Option<ScenePlay>,
    lights: Option<LightChoice>,
) -> Result<ApplyOutputsResult, String> {
    let request = ApplyOutputsRequest {
        mode,
        targets: None,
        lights,
        origin: LightingOrigin::User,
        scene,
    };
    let by = AskedBy::Outside { since };
    apply_outputs_saving(app, request, SaveTargets::Changes, by, None).await
}

/// The mode to start, at the brightness it is to come up at: started first and dimmed after, a dark room would be
/// lit at the old one in between.
fn coming_up<R: Runtime>(
    app: &AppHandle<R>,
    request: &OutsideRequest,
) -> (Option<LightingModeConfig>, Option<ScenePlay>) {
    let Some(mut mode) = request.mode.clone() else {
        return (None, None);
    };
    let kind = mode.kind;
    if kind == LightingModeKind::Off {
        return (Some(mode), None);
    }
    let state = app.state::<LightingRuntimeState>();
    let persisted = shell_state::persisted(app);
    let mut stored = state.tuning.stored();
    let has_a_look = mode.chosen_brightness().is_some();
    let Some(brightness) = request.brightness else {
        if has_a_look && request.scene.is_none() {
            let yours = stored
                .brightness
                .or_else(|| Some(persisted.as_ref()?.lighting_brightness()));
            mode.stamp_brightness(yours.unwrap_or(1.0));
        }
        return (Some(mode), request.scene);
    };
    let runs = state.outputs.intent().kind;
    let mut own_level = request.scene.is_some_and(|scene| scene.level.is_some());
    if has_a_look {
        mode.stamp_brightness(brightness);
        if let Some(ambilight) = mode.ambilight.as_mut() {
            // A dim writes down the response that runs.
            ambilight
                .lighting_smoothing_preset
                .get_or_insert_with(Default::default);
        }
    } else {
        // Turned on again, or started again after its worker died, it is the scene it was, whose level this moves.
        own_level = match runs {
            LightingModeKind::Off => state.tuning.level_at_rest(kind).is_some(),
            runs => runs == kind && stored.level.is_some(),
        };
        stored.brightness = Some(brightness);
        stored.level = None;
        let look = payload_for(kind, &[], &stored, persisted.as_ref(), None);
        mode.solid = look.solid;
        mode.ambilight = look.ambilight;
        mode.effect = look.effect;
    }
    // At the user's brightness the scene is its look alone, and this is that brightness.
    let scene = own_level.then(|| ScenePlay::at(Some(brightness)));
    (Some(mode), scene)
}

/// Another look or another brightness of what runs: retunes, which leave a sunrise and a wait for Hue as they are.
async fn change_what_runs<R: Runtime>(
    app: &AppHandle<R>,
    request: OutsideRequest,
) -> Result<(), String> {
    let mode = request
        .mode
        .filter(|mode| mode.chosen_brightness().is_some());
    if let Some(mut mode) = mode {
        if request.scene.is_none() {
            let runs_at = app
                .state::<LightingRuntimeState>()
                .tuning
                .stored()
                .run_brightness()
                .or_else(|| Some(shell_state::persisted(app)?.lighting_brightness()));
            mode.stamp_brightness(runs_at.unwrap_or(1.0));
        }
        if let (Some(_), Some(ambilight)) = (request.scene, mode.ambilight.as_mut()) {
            ambilight
                .lighting_smoothing_preset
                .get_or_insert_with(Default::default);
        }
        let tuning = LightingTuning {
            solid: mode.solid,
            ambilight: mode.ambilight,
            effect: mode.effect,
            // Not picked by hand: an app that comes to the front still gets its light.
            scene: request.scene.map(|scene| ScenePlay {
                adjusts: true,
                ..scene
            }),
            ..LightingTuning::default()
        };
        retune_lighting(app.clone(), tuning).await?;
    }
    if let Some(brightness) = request.brightness {
        dim_from_tray(app, brightness).await?;
    }
    Ok(())
}

fn overtaken_status() -> CommandStatus {
    outputs_status("OUTPUTS_SUPERSEDED", "A newer choice took over.", None)
}

fn unchanged_status() -> CommandStatus {
    outputs_status("OUTPUTS_APPLIED", "The lights go on in what runs.", None)
}

#[cfg(test)]
mod tests {
    use tauri::async_runtime::block_on;

    use super::super::super::outside_tests::{held, Held};
    use super::super::super::test_support::{Rig, RigSetup};
    use super::*;

    fn colour() -> Option<LightingModeConfig> {
        Some(LightingModeConfig {
            kind: LightingModeKind::Solid,
            solid: Some(DEFAULT_SOLID),
            ..LightingModeConfig::default()
        })
    }

    #[test]
    fn a_request_is_read_as_the_contract_writes_it() {
        let read = |request: Value| serde_json::from_value::<OutsideRequest>(request);
        let all = read(json!({
            "mode": { "kind": "effect" }, "scene": { "level": null }, "brightness": 0.4, "lights": { "hue": true },
        }))
        .unwrap();
        assert_eq!(all.kind(), Some(LightingModeKind::Effect));
        assert_eq!(
            (all.scene, all.brightness),
            (Some(ScenePlay::at(None)), Some(0.4))
        );
        assert_eq!(all.lights.unwrap().get("hue"), Some(&true));
        assert!(read(json!({})).unwrap().mode.is_none());
        assert!(read(json!({ "brightness": "40" })).is_err());
    }

    /// Between the look at who has the lights and the ticket, somebody else came.
    #[test]
    fn whoever_got_ahead_of_the_ticket_keeps_the_lights() {
        for (by, code) in [
            (Some(Held::Locked), "OUTPUTS_HELD"),
            (Some(Held::App), "OUTPUTS_HELD"),
            (None, "OUTPUTS_SUPERSEDED"),
        ] {
            let rig = by.map_or_else(|| Rig::new(RigSetup::default()), |by| held(by).0);
            let app = rig.handle();
            let mut since = rig.state().outputs.intent().chosen_ticket;
            if by.is_none() {
                block_on(apply_outputs_with(
                    &app,
                    tray_request(LightingModeKind::Off),
                ))
                .unwrap();
            } else {
                since += 100;
            }
            let runs = rig.running();
            let asked = |lights| block_on(choose(&app, since, colour(), None, lights)).unwrap();

            assert_eq!(asked(None).status.code, code, "{by:?}");
            assert_eq!(rig.running(), runs);
            // The light was switched before that, and what runs follows it.
            let hue = [("hue".to_string(), true)].into_iter().collect();
            assert_eq!(asked(Some(hue)).status.code, "OUTPUTS_APPLIED", "{by:?}");
            assert_eq!(rig.running().kind, runs.kind);
            assert_eq!(rig.running().solid, runs.solid);
        }
    }

    #[test]
    fn a_turn_that_is_still_to_come_is_not_taken_over() {
        let rig = Rig::new(RigSetup::default());
        let app = rig.handle();
        let outputs = &rig.state().outputs;
        let ticket = outputs.request_on_its_way_for_tests();
        let answer = block_on(choose(&app, u64::MAX, colour(), None, None)).unwrap();
        assert_eq!(answer.status.details.as_deref(), Some("starting"));
        outputs.answered_for_tests(ticket);
        let answer = block_on(choose(&app, u64::MAX, colour(), None, None)).unwrap();
        assert_eq!(answer.status.code, "OUTPUTS_APPLIED");
    }
}
