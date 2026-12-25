//! The menu while a test picture of the preview has the lights, or is about to: what it says, and what
//! each line that can be pressed comes to, over the real session and the real transaction.

use std::time::{Duration, Instant};

use serde_json::json;
use tauri::async_runtime::{block_on, spawn};
use tauri::Manager;

use super::menu::tests::scene;
use super::*;
use crate::commands::lighting_mode::outputs::{
    apply_outputs_with, ApplyOutputsRequest, LightingOrigin,
};
use crate::commands::lighting_mode::tuning::ScenePlay;
use crate::commands::lighting_mode::{given_back, play, previewing, start, Rig};
use crate::commands::preview::scene::stop_preview_scene;
use crate::commands::preview::{PreviewSessionState, SceneKind};

const NIGHT: f32 = 0.12;
const YOURS: f32 = 0.35;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Over {
    Off,
    Mode(LightingModeKind),
    /// The scene at a level of its own that stands first in the list.
    Night,
}

const OVERS: [Over; 5] = [
    Over::Off,
    Over::Mode(LightingModeKind::Ambilight),
    Over::Mode(LightingModeKind::Solid),
    Over::Mode(LightingModeKind::Effect),
    Over::Night,
];

fn wait_until(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !done() {
        assert!(Instant::now() < deadline, "timed out: {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn choose(rig: &Rig, mode: LightingModeConfig, level: Option<f32>) {
    let request = ApplyOutputsRequest {
        mode: Some(mode),
        targets: Some(vec!["usb".into()]),
        lights: None,
        origin: LightingOrigin::User,
        scene: level.map(|level| ScenePlay { level: Some(level) }),
    };
    let chosen = block_on(apply_outputs_with(&rig.handle(), request)).unwrap();
    assert_eq!(chosen.status.code, "OUTPUTS_APPLIED", "setup: {chosen:?}");
}

fn kind_only(kind: LightingModeKind) -> LightingModeConfig {
    LightingModeConfig {
        kind,
        ..LightingModeConfig::default()
    }
}

/// The menu over a rig, drawn on nothing.
struct Menu {
    rig: Rig,
    desk: Desk,
}

impl Menu {
    fn over(over: Over) -> Self {
        let rig = previewing();
        let mut dimmed = kind_only(LightingModeKind::Ambilight);
        dimmed.ambilight = Some(serde_json::from_value(json!({ "brightness": YOURS })).unwrap());
        choose(&rig, dimmed, None);
        let night = scene("night", NIGHT);
        match over {
            Over::Off => choose(&rig, kind_only(LightingModeKind::Off), None),
            Over::Mode(kind) => choose(&rig, kind_only(kind), None),
            Over::Night => choose(&rig, night.mode.clone().unwrap(), Some(NIGHT)),
        }
        let mut desk = Desk::new(first_facts(shell_state::persisted(&rig.handle()).as_ref()));
        desk.facts.preview_available = true;
        desk.facts.scenes = vec![night, scene("bright", 0.8)];
        Self { rig, desk }
    }

    /// The menu as it reads when it is opened now.
    fn open(&mut self) -> MenuView {
        let app = self.rig.handle();
        let snapshot = self.rig.state().snapshot.read();
        self.desk.open = false;
        self.desk.follow(&snapshot);
        self.desk.facts.brightness = tray_looks(&app).brightness.unwrap();
        self.desk.facts.preview = app.state::<PreviewSessionState>().for_tray();
        self.desk.take_changes();
        self.desk.opened();
        self.desk.drawn.clone()
    }

    fn press(&self, slot: Slot) {
        let action = self.desk.action(slot).expect("the line does something");
        perform(&self.rig.handle(), action);
    }

    fn runs(&self) -> (LightingModeKind, Option<f32>, f32) {
        let snapshot = self.rig.state().snapshot.read();
        (snapshot.mode.kind, snapshot.mode.level, snapshot.brightness)
    }

    /// No picture anywhere, and the lights are what every window is told.
    fn settles_at(&self, what: &str, wanted: (LightingModeKind, Option<f32>, f32)) {
        wait_until(&format!("{what}: {wanted:?}"), || {
            given_back(&self.rig)
                && self.rig.running().kind == wanted.0
                && self.runs() == wanted
                && self.rig.state().snapshot.read().phase == LightingPhase::Idle
        });
    }
}

fn ticked(view: &MenuView) -> Vec<Slot> {
    let ticks = |slot: &Slot| matches!(slot, Slot::Mode(_) | Slot::Scene(_));
    view.lines
        .iter()
        .filter(|(slot, line)| ticks(slot) && line.checked == Some(true))
        .map(|(slot, _)| *slot)
        .collect()
}

/// (status, on/off line, tooltip, brightness line)
fn says(view: &MenuView) -> [&str; 4] {
    [
        &view.lines[&Slot::Status].text,
        &view.lines[&Slot::Power].text,
        &view.tooltip,
        &view.lines[&Slot::Brightness].text,
    ]
}

#[test]
fn the_menu_says_that_a_picture_has_the_lights_and_calls_it_no_mode() {
    for over in OVERS {
        let mut menu = Menu::over(over);
        let before = menu.open();
        let percent = if over == Over::Night { 12 } else { 35 };
        let brightness = format!("Brightness ({percent}%)");

        play(&menu.rig, SceneKind::Spiral);
        let view = menu.open();
        assert_eq!(
            says(&view),
            [
                "● Test picture",
                "Turn Lights Off",
                "LumaSync · Test picture",
                &brightness
            ],
            "{over:?}"
        );
        assert_eq!(ticked(&view), [], "{over:?}");
        assert_eq!(view.lines[&Slot::ShowPreview].checked, Some(true));
        // While Off there is nothing to dim, with a picture or without.
        assert_eq!(view.lines[&Slot::Brightness].enabled, over != Over::Off);

        block_on(stop_preview_scene(menu.rig.handle())).unwrap();
        let after = menu.open();
        assert_eq!(says(&after), says(&before), "{over:?}");
        assert_eq!(ticked(&after), ticked(&before), "{over:?}");
    }
}

/// Every line that can be pressed, over everything a picture can interrupt.
#[test]
fn each_line_pressed_during_a_picture_ends_it_and_gives_what_the_line_said() {
    for over in OVERS {
        let lines = {
            let mut menu = Menu::over(over);
            play(&menu.rig, SceneKind::Spiral);
            let view = menu.open();
            let dims = view.lines[&Slot::Brightness].enabled;
            let chooses = |slot: &Slot| match slot {
                Slot::Power | Slot::Mode(_) | Slot::Scene(_) => true,
                Slot::Step(_) => dims,
                _ => false,
            };
            let lines = view.lines.into_iter();
            lines
                .filter(|(slot, line)| line.enabled && chooses(slot))
                .map(|(slot, _)| slot)
                .collect::<Vec<_>>()
        };
        let steps = if over == Over::Off { 0 } else { 5 };
        assert_eq!(lines.len(), 1 + 3 + 2 + steps, "{over:?}: {lines:?}");

        for slot in lines {
            let mut menu = Menu::over(over);
            let interrupted = menu.runs();
            play(&menu.rig, SceneKind::Spiral);
            menu.open();

            menu.press(slot);

            let wanted = match slot {
                Slot::Power => (LightingModeKind::Off, None, YOURS),
                // The interrupted mode comes back as it was, a scene's level included.
                Slot::Mode(at) if LIT_MODES[at] == interrupted.0 => interrupted,
                Slot::Mode(at) => (LIT_MODES[at], None, YOURS),
                Slot::Scene(0) => (LightingModeKind::Solid, Some(NIGHT), YOURS),
                Slot::Scene(_) => (LightingModeKind::Solid, Some(0.8), YOURS),
                Slot::Step(at) => {
                    let step = f32::from(BRIGHTNESS_STEPS[at]) / 100.0;
                    match over {
                        // As without a picture: this run alone, and the user's stays.
                        Over::Night => (interrupted.0, Some(step), YOURS),
                        _ => (interrupted.0, None, step),
                    }
                }
                other => unreachable!("{other:?}"),
            };
            menu.settles_at(&format!("{over:?}, {slot:?}"), wanted);
            let saved = menu.rig.saved("lightingMode").unwrap();
            assert_eq!(saved["kind"], json!(wanted.0), "{over:?}, {slot:?}");
            assert_eq!(
                saved["ambilight"]["brightness"],
                json!(wanted.2),
                "{over:?}, {slot:?}: the user's"
            );
        }
    }
}

/// The mode is still on the lights: its line is ticked, and a retune would be taken by it while the
/// picture came up all the same.
#[test]
fn a_line_pressed_while_a_picture_is_on_its_way_ends_it() {
    let solid = Over::Mode(LightingModeKind::Solid);
    for (over, slot, wanted) in [
        (Over::Off, Slot::Power, (LightingModeKind::Off, None, YOURS)),
        (solid, Slot::Power, (LightingModeKind::Off, None, YOURS)),
        (solid, Slot::Mode(1), (LightingModeKind::Solid, None, YOURS)),
        (
            solid,
            Slot::Scene(1),
            (LightingModeKind::Solid, Some(0.8), YOURS),
        ),
        (solid, Slot::Step(3), (LightingModeKind::Solid, None, 0.75)),
    ] {
        let mut menu = Menu::over(over);
        let app = menu.rig.handle();
        let session = app.state::<PreviewSessionState>();
        let building = block_on(session.hold_scene_build_for_test());
        let picture = spawn(start(&menu.rig, SceneKind::Spiral));
        wait_until("no picture comes", || session.has_scene());
        let view = menu.open();
        assert_eq!(says(&view)[1], "Turn Lights Off", "{over:?}");
        assert_ne!(view.tooltip, "LumaSync · Test picture");
        assert_eq!(ticked(&view).contains(&Slot::Mode(1)), over == solid);

        menu.press(slot);

        wait_until("the picture still comes", || !session.has_scene());
        drop(building);
        let picture = block_on(picture).unwrap().unwrap();
        assert_eq!(picture.status.code, "PREVIEW_SCENE_NOT_RUNNING");
        menu.settles_at(&format!("{over:?}, {slot:?}"), wanted);
    }
}

/// The window's stop, then the step: the picture has left the screen, and not the lights yet.
#[test]
fn a_step_pressed_before_the_picture_is_off_the_lights_is_not_lost() {
    let mut menu = Menu::over(Over::Mode(LightingModeKind::Solid));
    play(&menu.rig, SceneKind::Spiral);
    menu.open();
    let app = menu.rig.handle();
    let state = menu.rig.state();
    let turn = state.hold_transition_for_tests();
    let stopped = spawn(stop_preview_scene(app.clone()));
    wait_until("the picture is still up", || {
        !app.state::<PreviewSessionState>().has_scene()
    });

    menu.press(Slot::Step(3));
    std::thread::sleep(Duration::from_millis(50));
    drop(turn);

    block_on(stopped).unwrap().unwrap();
    menu.settles_at("the step", (LightingModeKind::Solid, None, 0.75));
}

/// The preview turned off in the menu takes a picture with it.
#[test]
fn turning_the_preview_off_brings_the_interrupted_mode_back() {
    for over in [Over::Off, Over::Night] {
        let mut menu = Menu::over(over);
        let interrupted = menu.runs();
        play(&menu.rig, SceneKind::Spiral);
        menu.open();

        menu.press(Slot::ShowPreview);

        menu.settles_at(&format!("{over:?}"), interrupted);
        let view = menu.open();
        assert_eq!(view.lines[&Slot::ShowPreview].checked, Some(false));
        assert_ne!(view.tooltip, "LumaSync · Test picture");
    }
}
