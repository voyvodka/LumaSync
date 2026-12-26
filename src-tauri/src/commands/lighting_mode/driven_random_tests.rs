//! Whatever happens in whatever order, and what has to hold after each of it for the lights with a thread
//! of their own. A run that breaks a rule names its seed and what happened; `LUMASYNC_DRIVEN_SEEDS` runs more
//! of them, or `7..8` one alone.

use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;
use std::sync::Arc;

use lights::driver::End;
use lights::life::Want;
use serde_json::json;
use tauri::async_runtime::{block_on, spawn, spawn_blocking, JoinHandle};
use tauri::Manager;

use super::app_light_life_tests::{
    ambilight, apps, boot, kind_only, solid, strip_comes, with_the_rule,
};
use super::driven::{Blinking, Driven, DrivenLight, Said, Shown, Word, LIGHT_ROWS_CHANGED};
use super::led_test_pattern::{start_led_test_pattern, stop_led_test_pattern};
use super::outputs::{
    apply_outputs_with, drop_local_output, latest_choice, note_settings_saved,
    refresh_running_with, restart_hue_with, AppLighting, ApplyOutputsRequest, Gone, LightingOrigin,
};
use super::preview_scene::{start_scene_queued, stop_scenes_queued};
use super::test_support::{calibration, Rig, RigSetup, PORT};
use super::{blink_strip, LightingModeKind};
use crate::app_light::saved::AppLight;
use crate::app_light::watch::Lights;
use crate::away::{is_away, note as note_away, Reason};
use crate::commands::preview::SceneKind;
use crate::test_wait::wait_until;

const LAMPS: [&str; 3] = ["lamp", "back", "shelf"];
const STRIP: &str = "strip-1";
const SEEDS: Range<u64> = 0..30;
const STEPS: usize = 14;
const TARGETS: [&[&str]; 4] = [&[], &["usb"], &["hue"], &["usb", "hue"]];

/// xorshift64*, so that a seed is the same run on every computer.
struct Dice(u64);

impl Dice {
    fn new(seed: u64) -> Self {
        Self(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }

    fn below(&mut self, most: usize) -> usize {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        ((self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 33) as usize) % most
    }

    fn of<T: Clone>(&mut self, all: &[T]) -> T {
        all[self.below(all.len())].clone()
    }

    fn once_in(&mut self, times: usize) -> bool {
        self.below(times) == 0
    }
}

#[derive(Clone, Debug, PartialEq)]
enum Act {
    Choose(LightingModeKind, Option<usize>),
    Off,
    Targets(usize),
    Away(Reason, bool),
    Test(Option<Vec<String>>),
    StopTest,
    Scene(SceneKind),
    StopScene,
    AppStarts(AppLight),
    AppCloses,
    Unplug,
    PlugIn,
    Switch(&'static str, bool),
    /// Every lamp goes off, and before a turn has followed that, the strip is chosen: for a mode, or for
    /// the one that runs.
    LampsForTheStrip(Option<LightingModeKind>),
    /// Another thread has the light: it was changed, or has another address.
    Replace(&'static str),
    /// Forgotten and added again, which makes it a light nobody told anything.
    AddAnew(&'static str),
    /// Its row is written, and no choice is made of it.
    RowChanged(&'static str, bool),
    /// The strip is laid out, or not yet.
    Layout(bool),
    /// It goes on until its light is told something else, or is stopped.
    BlinkLamp(&'static str),
    StopBlinks,
    Refresh,
    RestartHue,
    Blink,
}

#[derive(Clone, Debug)]
enum Step {
    One(Act),
    /// They stand behind each other for the turn, so that all but the last can be overtaken. `blind`: no
    /// capture opens meanwhile, and a mode that needs one fails after it has stopped what ran.
    Crossing {
        acts: Vec<Act>,
        blind: bool,
    },
    /// The second comes while the bridge owes the first an answer, which it gives afterwards.
    SilentBridge(Act, Act),
    /// The next start of a stream, and the next capture, are refused.
    Refusals,
    /// A mode on the lamps alone, and the choice that takes them from it is refused: the strip is gone.
    LampsAway(LightingModeKind, bool),
    /// The light is forgotten, and the lights settle without it before it is there again.
    Forgotten(&'static str),
}

fn act(dice: &mut Dice) -> Act {
    use LightingModeKind::{Ambilight, Effect, Off, Solid};
    let reason = |dice: &mut Dice| dice.of(&[Reason::Locked, Reason::DisplayOff, Reason::Asleep]);
    match dice.below(34) {
        0..=4 => {
            let targets = dice.once_in(2).then(|| dice.below(TARGETS.len()));
            Act::Choose(dice.of(&[Solid, Ambilight, Effect]), targets)
        }
        5..=7 => Act::Off,
        8 => Act::Targets(dice.below(TARGETS.len())),
        9 | 10 => Act::Away(reason(dice), true),
        11 | 12 => Act::Away(reason(dice), false),
        13 => {
            let named = |id: &str| id.to_string();
            let some = dice.of(&[
                vec![named(LAMPS[0])],
                vec![named(LAMPS[1]), named(STRIP)],
                vec![named(STRIP)],
            ]);
            Act::Test(dice.once_in(2).then_some(some))
        }
        14 => Act::StopTest,
        15 => Act::Scene(dice.of(&[SceneKind::Spiral, SceneKind::Latency])),
        16 => Act::StopScene,
        17 => Act::AppStarts(dice.of(&[
            AppLight::Scene("campfire".into()),
            AppLight::Scene("film".into()),
            AppLight::Kind(Off),
        ])),
        18 => Act::AppCloses,
        19 => Act::Unplug,
        20 => Act::PlugIn,
        21 => Act::Switch(dice.of(&LAMPS), dice.once_in(2)),
        22 => Act::Refresh,
        24 | 25 => Act::Replace(dice.of(&LAMPS)),
        26 => Act::AddAnew(dice.of(&LAMPS)),
        27 => Act::RowChanged(dice.of(&LAMPS), dice.once_in(2)),
        28 => Act::Layout(false),
        30 | 31 => Act::BlinkLamp(dice.of(&LAMPS)),
        32 => Act::StopBlinks,
        29 => Act::Layout(true),
        23 => Act::LampsForTheStrip(dice.once_in(2).then_some(Ambilight)),
        _ => Act::RestartHue,
    }
}

/// What a bridge is asked for.
fn about_hue(dice: &mut Dice) -> Act {
    let (with, without) = (2 + dice.below(2), dice.below(2));
    dice.of(&[
        Act::Choose(LightingModeKind::Ambilight, Some(with)),
        Act::Targets(with),
        Act::Targets(without),
        Act::RestartHue,
        Act::Off,
    ])
}

fn step(dice: &mut Dice) -> Step {
    match dice.below(13) {
        0..=2 => {
            let many = 2 + dice.below(2);
            Step::Crossing {
                blind: dice.once_in(3),
                acts: (0..many).map(|_| act(dice)).collect(),
            }
        }
        3 | 4 => Step::SilentBridge(
            about_hue(dice),
            if dice.once_in(2) {
                dice.of(&[Act::Off, Act::Away(Reason::Locked, true)])
            } else {
                act(dice)
            },
        ),
        5 => Step::Refusals,
        6 => {
            use LightingModeKind::{Ambilight, Effect, Solid};
            Step::LampsAway(dice.of(&[Solid, Ambilight, Effect]), dice.once_in(2))
        }
        7 => Step::Forgotten(dice.of(&LAMPS)),
        _ => Step::One(act(dice)),
    }
}

fn asks(mode: Option<LightingModeKind>, targets: Option<usize>) -> ApplyOutputsRequest {
    let mode = mode.map(|kind| match kind {
        LightingModeKind::Solid => solid(40, 1.0),
        LightingModeKind::Ambilight => ambilight(1.0),
        _ => kind_only(kind),
    });
    let names = |at: usize| TARGETS[at].iter().map(|name| name.to_string()).collect();
    ApplyOutputsRequest {
        mode,
        targets: targets.map(names),
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    }
}

struct World {
    rig: Rig,
    /// An app that closes under a test waits for its end.
    closing: Vec<JoinHandle<()>>,
    blinks: Vec<Blinking>,
    /// The words of the log that were looked at.
    seen: usize,
    /// Lights that were told to go dark and have not done it, with no mode chosen since.
    owed_an_off: BTreeSet<String>,
    /// Lights that are dark for a pause, or were lit since by nothing the user chose.
    held: BTreeSet<String>,
}

impl World {
    fn new(dice: &mut Dice) -> Self {
        let rig = Rig::new(RigSetup::default());
        with_the_rule(&rig);
        rig.save_strip_as(STRIP);
        rig.seed(json!({ "lastOutputTargets": ["usb"] }));
        let launches = dice.once_in(2);
        if launches {
            let kind = dice.of(&["ambilight", "effect", "off"]);
            let targets = dice.of(&TARGETS);
            rig.seed(json!({ "lightingMode": { "kind": kind }, "lastOutputTargets": targets }));
        }
        // Later than any of this goes on.
        let outputs = &rig.state().outputs;
        outputs.set_output_retry_wait(std::time::Duration::from_secs(600));
        for id in LAMPS {
            outputs.driven.put_for_tests(id, id != "shelf");
        }
        let mut world = Self {
            closing: Vec::new(),
            blinks: Vec::new(),
            seen: 0,
            owed_an_off: BTreeSet::new(),
            held: BTreeSet::new(),
            rig,
        };
        world.change("back", |light| light.restores = true);
        if launches {
            if dice.once_in(2) {
                note_away(&world.rig.handle(), Reason::Locked, true);
            }
            boot(&world.rig);
            world.rests(Vec::new());
        }
        world
    }

    fn driven(&self) -> &Driven {
        // The state lives as long as the app does.
        &self
            .rig
            .app
            .state::<super::LightingRuntimeState>()
            .inner()
            .outputs
            .driven
    }

    fn change(&self, id: &str, change: impl FnOnce(&mut DrivenLight)) {
        let mut light = self.driven().light(id).unwrap();
        change(&mut light);
        self.driven().put(light);
    }

    /// `act`, on its way. What is heard at once is heard by the time this is back.
    fn begin(&mut self, act: &Act) -> Option<JoinHandle<()>> {
        let app = self.rig.handle();
        let sends = |request: ApplyOutputsRequest| {
            let of = app.clone();
            let before = latest_choice(&app);
            let sent = spawn(async move {
                apply_outputs_with(&of, request).await.unwrap();
            });
            // The next one is behind it.
            wait_until("it has its ticket", || latest_choice(&app) != before);
            Some(sent)
        };
        match act.clone() {
            Act::Choose(kind, targets) => sends(asks(Some(kind), targets)),
            Act::Off => sends(asks(Some(LightingModeKind::Off), None)),
            Act::Targets(targets) => sends(asks(None, Some(targets))),
            Act::Away(reason, gone) => {
                note_away(&app, reason, gone);
                None
            }
            Act::Test(lights) => {
                let test = json!({
                    "pattern": { "kind": "guide" }, "brightness": 1.0, "lights": lights,
                });
                let test = serde_json::from_value(test).unwrap();
                Some(spawn(async move {
                    start_led_test_pattern(app, test).await.unwrap();
                }))
            }
            Act::StopTest => Some(spawn(async move {
                stop_led_test_pattern(app).await.unwrap();
            })),
            Act::Scene(kind) => Some(spawn(async move {
                start_scene_queued(app, kind).await.unwrap();
            })),
            Act::StopScene => Some(spawn(async move {
                stop_scenes_queued(app, u64::MAX).await.unwrap();
            })),
            Act::AppStarts(light) => {
                let turn = apps(&self.rig).turn_for_tests();
                Some(spawn_blocking(move || {
                    let _ = AppLighting(app).start(&light, &turn);
                }))
            }
            Act::AppCloses => {
                let turn = apps(&self.rig).turn_for_tests();
                self.closing
                    .push(spawn_blocking(move || AppLighting(app).give_back(&turn)));
                None
            }
            Act::Unplug => {
                self.rig.set_serial_connected(false);
                Some(spawn(async move {
                    drop_local_output(&app, Gone::Unplugged).await.unwrap();
                }))
            }
            Act::PlugIn => {
                strip_comes(&self.rig);
                None
            }
            Act::Switch(id, on) => {
                self.change(id, |light| light.on = on);
                // The turn of a choice that switches a light, which names no output.
                sends(asks(None, None))
            }
            Act::LampsForTheStrip(kind) => {
                for id in LAMPS {
                    self.change(id, |light| light.on = false);
                }
                sends(asks(kind, Some(1)))
            }
            Act::Replace(id) => {
                self.change(id, |light| light.light = Arc::default());
                None
            }
            Act::AddAnew(id) => {
                let mut light = self.driven().light(id).unwrap();
                light.light = Arc::default();
                self.driven().take_out(id);
                self.driven().put(light);
                note_settings_saved(&app, [LIGHT_ROWS_CHANGED]);
                None
            }
            Act::RowChanged(id, on) => {
                self.change(id, |light| light.on = on);
                note_settings_saved(&app, [LIGHT_ROWS_CHANGED]);
                None
            }
            Act::Layout(is_laid_out) => {
                let mut strip = json!({
                    "id": STRIP, "enabled": true, "hardware": {},
                    "transport": { "kind": "serial", "portName": PORT },
                });
                if is_laid_out {
                    strip["layout"] = calibration();
                }
                self.rig.seed(json!({ "ledStrips": [strip] }));
                None
            }
            Act::BlinkLamp(id) => {
                let driven = Arc::clone(&self.rig.state().outputs.driven);
                self.blinks.extend(driven.blink(id));
                None
            }
            Act::StopBlinks => {
                self.blinks.clear();
                None
            }
            Act::Refresh => Some(spawn(async move {
                refresh_running_with(&app).await.unwrap();
            })),
            Act::RestartHue => Some(spawn(async move {
                restart_hue_with(&app).await.unwrap();
            })),
            Act::Blink => Some(spawn(async move {
                let _ = blink_strip(&app, STRIP).await;
            })),
        }
    }

    /// Whatever was begun has had its turn.
    fn rests(&mut self, begun: Vec<Option<JoinHandle<()>>>) {
        for one in begun.into_iter().flatten() {
            block_on(one).unwrap();
        }
        let state = self.rig.state();
        wait_until("what was saved is read", || {
            !state.outputs.has_settings_to_read()
        });
        loop {
            self.rig.wait_for_rest();
            // One that closes an app waits for the end of a test, and has looked by now if there is one.
            let borrowed = {
                let state = self.rig.state();
                let owner = state.lock_owner_recovered();
                owner.preview.has_the_lights()
            };
            if borrowed || self.closing.iter().all(|one| one.inner().is_finished()) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        self.closing.retain(|one| !one.inner().is_finished());
        self.rig.wait_for_rest();
    }

    /// What ends the picture that is shown over what the user has, where one is.
    fn end_of_the_borrowed(&self) -> Option<Act> {
        let state = self.rig.state();
        let owner = state.lock_owner_recovered();
        if owner.preview.active_test_pattern.is_some() {
            Some(Act::StopTest)
        } else if owner.preview.has_the_lights() {
            Some(Act::StopScene)
        } else {
            let app_has_them = state.outputs.app_light_kind_for_tests().is_some();
            app_has_them.then_some(Act::AppCloses)
        }
    }

    fn wants(&self) -> BTreeMap<String, Option<Want>> {
        let word = |id| self.driven().word_for_tests(id).0;
        LAMPS.map(|id| (id.to_string(), word(id))).into()
    }

    fn is_pausing(&self) -> bool {
        let app_has_them_off =
            self.rig.state().outputs.app_light_kind_for_tests() == Some(LightingModeKind::Off);
        is_away(&self.rig.handle()) || app_has_them_off
    }

    fn does(&mut self, step: &Step) -> Result<(), String> {
        let before = self.wants();
        let was_away = is_away(&self.rig.handle());
        let was_pausing = self.is_pausing();
        let nothing_borrowed = {
            let state = self.rig.state();
            let owner = state.lock_owner_recovered();
            let users_own = owner.active_mode.kind != LightingModeKind::Off;
            users_own && !owner.preview.has_the_lights() && !state.outputs.hands_back()
        };
        match step {
            Step::One(act) => {
                let begun = self.begin(act);
                self.rests(vec![begun]);
                let now = self.wants();
                for id in LAMPS {
                    let was_ours = matches!(before[id], Some(Want::Lit | Want::Paused));
                    let restores = id == "back";
                    if *act == Act::Off && was_ours {
                        let end = if restores { End::PutBack } else { End::Dark };
                        if now[id] != Some(Want::Left(end)) {
                            return Err(format!("the user's Off left {id} {:?}", now[id]));
                        }
                    }
                    let leaves = matches!(act, Act::Away(_, true)) && !was_away;
                    let goes = leaves && nothing_borrowed;
                    if goes && before[id] == Some(Want::Lit) && now[id] != Some(Want::Paused) {
                        return Err(format!("the lock left {id} {:?}", now[id]));
                    }
                }
            }
            Step::Crossing { acts, blind } => {
                if *blind {
                    let refusal = "AMBILIGHT_CAPTURE_PERMISSION_DENIED";
                    self.rig.capture.refuse(Some(refusal));
                }
                let app = self.rig.handle();
                let state = app.state::<super::LightingRuntimeState>();
                let turn = state.hold_transition_for_tests();
                let begun = acts.iter().map(|act| self.begin(act)).collect();
                // Most of them stand in the queue by now; which first is part of what is tried.
                std::thread::yield_now();
                drop(turn);
                self.rests(begun);
                self.rig.capture.refuse(None);
                self.ended_by_an_off(acts, &before, nothing_borrowed && !was_pausing)?;
            }
            Step::SilentBridge(first, second) => {
                let (starts, stops) = (self.rig.hue.hold_starts(), self.rig.hue.hold_stops());
                let asked = self.rig.hue.starts_entered() + self.rig.hue.stops_entered();
                let begun = self.begin(first);
                wait_until("the bridge is asked, or nobody asks it", || {
                    let now = self.rig.hue.starts_entered() + self.rig.hue.stops_entered();
                    let state = self.rig.state();
                    let is_done = begun.as_ref().is_none_or(|one| one.inner().is_finished());
                    now > asked || (is_done && !state.has_work_under_way())
                });
                let is_held = self.rig.hue.starts_entered() + self.rig.hue.stops_entered() > asked;
                let after = self.begin(second);
                let ends = matches!(second, Act::Off | Act::Away(_, true));
                let owes_off = self.rig.state().outputs.intent().owes_off_for_tests();
                let mut late = None;
                if is_held && ends && owes_off {
                    // Not one of them waits for the bridge.
                    let mut looks = 0;
                    while self.wants().values().any(|want| *want == Some(Want::Lit)) {
                        looks += 1;
                        if looks > 5_000 {
                            late = Some("a lamp stayed lit for as long as the bridge was silent");
                            break;
                        }
                        std::thread::sleep(std::time::Duration::from_millis(1));
                    }
                }
                starts.add_permits(1_000);
                stops.add_permits(1_000);
                self.rests(vec![begun, after]);
                if let Some(late) = late {
                    return Err(late.to_string());
                }
                let acts = [first.clone(), second.clone()];
                self.ended_by_an_off(&acts, &before, nothing_borrowed && !was_pausing)?;
            }
            Step::LampsAway(kind, names_it) => {
                self.change("lamp", |light| light.on = true);
                for act in [
                    Act::Unplug,
                    Act::Choose(*kind, Some(0)),
                    Act::LampsForTheStrip(names_it.then_some(*kind)),
                ] {
                    let begun = self.begin(&act);
                    self.rests(vec![begun]);
                }
            }
            Step::Forgotten(id) => {
                let mut light = self.driven().light(id).unwrap();
                light.light = Arc::default();
                self.driven().take_out(id);
                note_settings_saved(&self.rig.handle(), [LIGHT_ROWS_CHANGED]);
                self.rests(Vec::new());
                self.lights_something()?;
                self.driven().put(light);
                note_settings_saved(&self.rig.handle(), [LIGHT_ROWS_CHANGED]);
                self.rests(Vec::new());
            }
            Step::Refusals => {
                let refused = [("CONFIG_NOT_READY_GATE_BLOCKED", None)];
                self.rig.hue.rescript_starts(&refused);
                self.rig
                    .capture
                    .refuse(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));
                let begun = self.begin(&Act::Choose(LightingModeKind::Ambilight, None));
                self.rests(vec![begun]);
                self.rig.capture.refuse(None);
            }
        }
        let acts = match step {
            Step::One(act) => vec![act],
            Step::Crossing { acts, .. } => acts.iter().collect(),
            Step::SilentBridge(first, second) => vec![first, second],
            Step::Refusals | Step::LampsAway(..) | Step::Forgotten(_) => Vec::new(),
        };
        let is_chosen = matches!(step, Step::Refusals | Step::LampsAway(..))
            || acts
                .iter()
                .any(|act| matches!(act, Act::Choose(..) | Act::LampsForTheStrip(Some(_))));
        let may_end_a_pause = |act: &&Act| {
            matches!(
                act,
                Act::Away(_, false) | Act::AppCloses | Act::AppStarts(_)
            )
        };
        let is_steady = was_pausing
            && self.is_pausing()
            && !is_chosen
            && self.closing.is_empty()
            && !acts.iter().any(may_end_a_pause);
        if let Step::One(Act::Choose(..)) = step {
            let log = self.driven().log();
            let since = &log[self.seen..];
            for (id, _) in self
                .wants()
                .iter()
                .filter(|(_, want)| **want == Some(Want::Lit))
            {
                if !since.iter().any(|word| word.id == *id && word.wish.pressed) {
                    return Err(format!("{id} was chosen, and not taken back"));
                }
            }
        }
        self.keeps_the_rules(is_chosen, is_steady)
    }

    /// Every thread does what it was told. One of a light that is out of its plug rests as well, and has
    /// still to do it.
    fn hears(&mut self, dice: &mut Dice) {
        for id in LAMPS {
            let is_unplugged = dice.once_in(3);
            let light = self.driven().light(id).unwrap().light;
            light.says(|report| (report.at_rest, report.owes) = (true, is_unplugged));
            if !is_unplugged && self.wants()[id] == Some(Want::Left(End::Dark)) {
                self.owed_an_off.remove(id);
            }
        }
    }

    fn lights_something(&self) -> Result<(), String> {
        let app = self.rig.handle();
        let state = app.state::<super::LightingRuntimeState>();
        let owner = state.lock_owner_recovered();
        let names_none = owner
            .active_mode
            .targets
            .as_ref()
            .is_some_and(Vec::is_empty);
        let is_the_users = owner.run().is_some() && !owner.preview.has_the_lights();
        if is_the_users && names_none && !state.outputs.driven.any_on() {
            return Err("a mode runs with no light on".to_string());
        }
        Ok(())
    }

    /// The user's Off came last, over a mode of theirs, and whatever stood before it was overtaken or ran:
    /// what was lit goes dark, and in between it was not put back.
    fn ended_by_an_off(
        &self,
        acts: &[Act],
        before: &BTreeMap<String, Option<Want>>,
        over_a_mode: bool,
    ) -> Result<(), String> {
        let is_plain = |act: &Act| {
            matches!(
                act,
                Act::Choose(..)
                    | Act::Off
                    | Act::Targets(_)
                    | Act::Refresh
                    | Act::RestartHue
                    | Act::Unplug
                    | Act::PlugIn
            )
        };
        if !over_a_mode || acts.last() != Some(&Act::Off) || !acts.iter().all(is_plain) {
            return Ok(());
        }
        let now = self.wants();
        for id in LAMPS
            .into_iter()
            .filter(|id| before[*id] == Some(Want::Lit))
        {
            let end = if id == "back" {
                End::PutBack
            } else {
                End::Dark
            };
            if now[id] != Some(Want::Left(end)) {
                return Err(format!("an Off that came last left {id} {:?}", now[id]));
            }
        }
        Ok(())
    }

    /// What holds once nobody waits for the lights any more, and for every word that was said since.
    /// `is_chosen`: a mode was. `is_steady`: whatever paused the lights did so all the time.
    fn keeps_the_rules(&mut self, is_chosen: bool, is_steady: bool) -> Result<(), String> {
        let log = self.driven().log();
        let mut last: BTreeMap<&str, &Word> = BTreeMap::new();
        for (at, word) in log.iter().enumerate() {
            let was = last.insert(&word.id, word);
            if at < self.seen {
                continue;
            }
            may_follow(was.filter(|_| !word.is_first), word)?;
            if word.is_first {
                self.owed_an_off.remove(&word.id);
                self.held.remove(&word.id);
            }
            if word.wish.pressed && !is_chosen {
                return Err(format!("nobody chose it: {word:?}"));
            }
            if word.wish.want == Want::Paused {
                self.held.insert(word.id.clone());
            } else if word.wish.want != Want::Lit && self.held.remove(&word.id) {
                // The user's own word, or an app's light over lights that were off, which is over.
                let is_said = word.said == Some(Said::Off) || word.said == Some(Said::Ended);
                if is_steady && word.on && !is_said {
                    return Err(format!("{} was let go of in the pause: {word:?}", word.id));
                }
            }
            match word.wish.want {
                Want::Lit => {}
                Want::Left(End::Dark) => {
                    self.owed_an_off.insert(word.id.clone());
                }
                want if !is_chosen && self.owed_an_off.contains(&word.id) => {
                    return Err(format!("{} never heard its Off and is {want:?}", word.id));
                }
                _ => {}
            }
        }
        self.seen = log.len();
        if is_chosen {
            self.owed_an_off.clear();
            self.held.clear();
        }

        let app = self.rig.handle();
        let state = app.state::<super::LightingRuntimeState>();
        self.lights_something()?;
        let (source, runs) = {
            let owner = state.lock_owner_recovered();
            (owner.source, owner.run())
        };
        let run = state.outputs.driven.run();
        let same = |run: &super::driven::Run| (run.source, run.shown.clone());
        if run.as_ref().map(same) != runs.as_ref().map(same) {
            return Err(format!(
                "{runs:?} runs, and the lights were told of {run:?}"
            ));
        }
        let pausing = self.is_pausing();
        self.blinks.retain(|blink| blink.shows(true));
        for id in LAMPS {
            let on = self.driven().light(id).unwrap().on;
            let word = self.driven().word_for_tests(id).0;
            let is_shown = run.as_ref().is_some_and(|run| match &run.shown {
                Shown::All => true,
                Shown::Only(ids) => ids.iter().any(|named| named == id),
            });
            let is_lit = word == Some(Want::Lit);
            if is_lit != (on && is_shown) {
                return Err(format!("{id} is {word:?}: on {on}, shown {is_shown}",));
            }
            // What its thread was told is that word, also when it is another thread by now.
            let light = self.driven().light(id).unwrap().light;
            let wish = light.wished();
            let mut blinks = self.blinks.iter();
            if blinks.any(|blink| Arc::ptr_eq(&blink.light, &light)) {
                if wish.is_none_or(|wish| wish.want != Want::Lit) {
                    return Err(format!("{id} blinks and is {wish:?}"));
                }
                continue;
            }
            if wish.map(|wish| wish.want) != word {
                return Err(format!("{id} was told {wish:?}, and its word is {word:?}"));
            }
            let Some(wish) = wish else {
                continue;
            };
            if is_lit && wish.source != source {
                return Err(format!("{id} waits for run {} of {source}", wish.source));
            }
            let is_paused = wish.want == Want::Paused;
            if is_paused && !pausing && run.is_none() {
                return Err(format!("{id} is paused, and nothing pauses it"));
            }
            if is_paused && !on {
                return Err(format!("{id} is switched off and only paused"));
            }
        }
        Ok(())
    }

    /// The app quits with a turn under way, and what waits is let through afterwards.
    fn quits(mut self, dice: &mut Dice) -> Result<(), String> {
        let app = self.rig.handle();
        let state = app.state::<super::LightingRuntimeState>();
        let turn = state.hold_transition_for_tests();
        let begun: Vec<_> = (0..2).map(|_| self.begin(&act(dice))).collect();
        state.mark_closing();
        let said = self.driven().log();
        for id in LAMPS {
            // The host puts back what is lit, and that is from before an Off it had not heard.
            let is_lit = self.driven().word_for_tests(id).0 == Some(Want::Lit);
            if is_lit && self.owed_an_off.contains(id) {
                return Err(format!("{id} is lit over its Off as the app quits"));
            }
        }
        let left = LAMPS.map(|id| self.driven().light(id).unwrap().light.wished());
        drop(turn);
        super::stop_lighting_blocking(&app).unwrap();
        for one in begun.into_iter().flatten() {
            block_on(one).unwrap();
        }
        self.rig.wait_for_rest();
        self.blinks.clear();
        for (id, wish) in LAMPS.into_iter().zip(left) {
            if self.driven().light(id).unwrap().light.wished() != wish {
                return Err(format!(
                    "{id} was told something after the app had begun to quit"
                ));
            }
        }
        let since = self.driven().log().len() - said.len();
        if since > 0 {
            return Err(format!("{since} words after the app had begun to quit"));
        }
        Ok(())
    }
}

/// The rules for one word after another.
fn may_follow(was: Option<&Word>, word: &Word) -> Result<(), String> {
    let Some(was) = was else {
        let is_put_back = word.wish.want == Want::Left(End::PutBack) && word.on;
        return if is_put_back && word.pausing && word.said != Some(Said::Off) {
            Err(format!(
                "put back in a pause, of which nobody told it: {word:?}"
            ))
        } else {
            Ok(())
        };
    };
    let (then, now) = (was.wish.want, word.wish.want);
    if word.wish.turn <= was.wish.turn {
        return Err(format!("{word:?} is no newer than {was:?}"));
    }
    if word.is_said_again {
        return if then == now {
            Ok(())
        } else {
            Err(format!("a new thread was told something else: {word:?}"))
        };
    }
    if word.ends_a_blink {
        // Dark was what the blink read of the light as it began.
        let is_its =
            then == now || (then, now) == (Want::Left(End::Dark), Want::Left(End::PutBack));
        return if is_its {
            Ok(())
        } else {
            Err(format!("the end of a blink said something else: {word:?}"))
        };
    }
    let by = word.said;
    let allowed = match (then, now) {
        // What was left is only ever lit again.
        (Want::Left(_), now) => now == Want::Lit,
        (Want::Paused | Want::Lit, Want::Left(End::PutBack)) => {
            !word.pausing || by == Some(Said::Ended) || by == Some(Said::Off) || !word.on
        }
        (Want::Paused, Want::Paused) => false,
        // Dark for good is a word of the user's: about all of them, about this one, or one from before.
        (_, Want::Left(End::Dark)) => by == Some(Said::Off) || !word.on || word.owed_an_off,
        _ => true,
    };
    if allowed {
        Ok(())
    } else {
        Err(format!("{then:?} became {now:?}: {word:?}"))
    }
}

fn seeds() -> Range<u64> {
    let Ok(asked) = std::env::var("LUMASYNC_DRIVEN_SEEDS") else {
        return SEEDS;
    };
    match asked.split_once("..") {
        Some((from, to)) => from.parse().unwrap()..to.parse().unwrap(),
        None => 0..asked.parse().unwrap(),
    }
}

#[test]
fn whatever_happens_every_light_is_told_what_it_should_be() {
    for seed in seeds() {
        let mut dice = Dice::new(seed);
        let mut world = World::new(&mut dice);
        let mut steps: Vec<Step> = Vec::new();
        for at in 0..STEPS {
            // A blink takes the time of its beats, so one run in ten has one.
            let step = if seed % 10 == 3 && at == STEPS / 2 {
                Step::Crossing {
                    acts: vec![Act::Blink, act(&mut dice), act(&mut dice)],
                    blind: false,
                }
            } else {
                let ends = world.end_of_the_borrowed();
                let ends = ends.filter(|_| dice.once_in(3));
                ends.map_or_else(|| step(&mut dice), Step::One)
            };
            steps.push(step.clone());
            if let Err(broken) = world.does(&step) {
                let log = world.driven().log();
                panic!("seed {seed}, step {at}: {broken}\n{steps:#?}\n{log:#?}");
            }
            if dice.once_in(2) {
                world.hears(&mut dice);
            }
        }
        if let Err(broken) = world.quits(&mut dice) {
            panic!("seed {seed}, at the end: {broken}\n{steps:#?}");
        }
    }
}
