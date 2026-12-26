use super::bar::Shade;
use super::menu::tests::{facts, scene};
use super::sign::Sign;
use super::trouble::tests::light;
use super::trouble::{Said, What};
use super::*;
use crate::lights::wire::{LightBrand, LightRow, LightState};

/// Changes the facts and draws, as the main thread does when nothing holds it.
fn drawn(desk: &mut Desk, change: impl FnOnce(&mut TrayFacts)) -> Vec<Change> {
    if desk.change(Instant::now(), |desk| change(&mut desk.facts)) {
        desk.take_changes()
    } else {
        Vec::new()
    }
}

/// The lights came on, or went out, while the menu stood open: a line that had turned into its
/// opposite did the reverse of what the user had read.
#[test]
fn a_press_does_what_stood_there_when_the_menu_opened() {
    let mut desk = Desk::new(facts());
    desk.opened();
    assert_eq!(desk.pressed().power, Power::On);

    let lit = |facts: &mut TrayFacts| facts.running.kind = LightingModeKind::Ambilight;
    assert_eq!(drawn(&mut desk, lit), [], "nothing moves under the pointer");
    assert_eq!(desk.pressed().power, Power::On);

    // The system closes the menu first and hands the press over after.
    desk.open = false;
    assert!(desk
        .take_changes()
        .contains(&Change::Text(Slot::Power, "Turn Lights Off".into())));
    assert_eq!(desk.pressed().power, Power::On);

    desk.opened();
    assert_eq!(desk.pressed().power, Power::Off);
    drawn(&mut desk, |facts| {
        facts.running.kind = LightingModeKind::Off
    });
    assert_eq!(desk.pressed().power, Power::Off);
}

/// Linux: the desktop follows each change at once, so what stands there is what was drawn last.
#[test]
fn where_nothing_says_the_menu_opens_a_press_does_what_was_drawn_last() {
    let mut desk = Desk::new(facts());
    drawn(&mut desk, |facts| {
        facts.running.kind = LightingModeKind::Solid
    });
    assert_eq!(desk.pressed().power, Power::Off);
}

#[test]
fn an_older_snapshot_that_arrives_last_moves_nothing() {
    let mut desk = Desk::new(facts());
    let mut snapshot = LightingRuntimeSnapshot {
        revision: 5,
        ..LightingRuntimeSnapshot::default()
    };
    snapshot.mode.kind = LightingModeKind::Solid;
    let now = Instant::now();
    desk.follow(now, &snapshot, false, false);
    let older = LightingRuntimeSnapshot {
        revision: 4,
        ..LightingRuntimeSnapshot::default()
    };
    desk.follow(now, &older, false, false);
    assert_eq!(desk.facts.running.kind, LightingModeKind::Solid);
}

/// The list moved under an open menu, or between the last draw and the press.
#[test]
fn a_press_on_a_scene_plays_the_one_that_stood_there() {
    let mut desk = Desk::new(facts());
    drawn(&mut desk, |facts| {
        facts.scenes = vec![scene("a", 0.1), scene("b", 0.2), scene("c", 0.3)];
    });
    desk.opened();
    let level = |desk: &Desk, at| match desk.scene(at) {
        Some(Action::Play(play)) => play.level,
        _ => None,
    };
    assert_eq!(level(&desk, 1), Some(0.2));

    drawn(&mut desk, |facts| facts.scenes.rotate_left(1));
    assert_eq!(level(&desk, 1), Some(0.2), "b, wherever it stands now");
    drawn(&mut desk, |facts| facts.scenes[0].level = Some(0.25));
    assert_eq!(level(&desk, 1), Some(0.25), "as it was edited since");
    drawn(&mut desk, |facts| {
        facts.scenes.retain(|scene| scene.id != "b")
    });
    assert_eq!(desk.scene(1), None);
    assert_eq!(desk.scene(7), None);

    let running = desk.facts.scenes[0].mode.clone().unwrap();
    drawn(&mut desk, |facts| facts.running = running);
    assert_eq!(desk.scene(2), Some(Action::Rerun(LightingModeKind::Solid)));
    assert_eq!(desk.action(Slot::Scene(2)), desk.scene(2));
}

/// As its chip does in the window: the scene stays then, after the app has closed too.
#[test]
fn a_press_on_the_scene_an_app_plays_chooses_it() {
    let mut desk = Desk::new(facts());
    desk.facts.scenes = vec![scene("a", 0.1)];
    let mut snapshot = LightingRuntimeSnapshot {
        revision: 1,
        for_app: true,
        ..LightingRuntimeSnapshot::default()
    };
    snapshot.mode = desk.facts.scenes[0].mode.clone().unwrap();
    snapshot.mode.level = Some(0.1);
    desk.follow(Instant::now(), &snapshot, false, true);
    desk.take_changes();
    assert_eq!(desk.pressed().lines[&Slot::Scene(0)].checked, Some(true));

    assert!(matches!(desk.scene(0), Some(Action::Play(_))));

    snapshot.for_app = false;
    desk.follow(Instant::now(), &snapshot, false, true);
    assert_eq!(desk.scene(0), Some(Action::Rerun(LightingModeKind::Solid)));
}

/// The line said one thing as the menu opened, and the lights went the other way before the press.
#[test]
fn the_on_off_line_runs_what_it_said() {
    let mut desk = Desk::new(facts());
    drawn(&mut desk, |facts| facts.last_lit = LightingModeKind::Effect);
    let run = |kind| Some(Action::Run(kind));

    desk.opened();
    drawn(&mut desk, |facts| {
        facts.running.kind = LightingModeKind::Solid
    });
    assert_eq!(desk.action(Slot::Power), run(LightingModeKind::Effect));

    desk.open = false;
    desk.take_changes();
    desk.opened();
    drawn(&mut desk, |facts| {
        facts.running.kind = LightingModeKind::Off
    });
    assert_eq!(desk.action(Slot::Power), run(LightingModeKind::Off));
}

#[test]
fn a_mode_line_starts_its_mode_and_the_running_ones_only_starts_a_dead_one_again() {
    let mut desk = Desk::new(facts());
    let run = |kind| Some(Action::Run(kind));
    let modes = |desk: &Desk| [0, 1, 2].map(|at| desk.action(Slot::Mode(at)));
    assert_eq!(
        modes(&desk),
        [
            run(LightingModeKind::Ambilight),
            run(LightingModeKind::Solid),
            run(LightingModeKind::Effect),
        ]
    );

    drawn(&mut desk, |facts| {
        facts.running.kind = LightingModeKind::Solid
    });
    assert_eq!(
        modes(&desk),
        [
            run(LightingModeKind::Ambilight),
            Some(Action::Rerun(LightingModeKind::Solid)),
            run(LightingModeKind::Effect),
        ]
    );
}

#[test]
fn a_brightness_line_sets_what_it_says() {
    let desk = Desk::new(facts());
    for (at, step) in [0.1, 0.25, 0.5, 0.75, 1.0].into_iter().enumerate() {
        assert_eq!(desk.action(Slot::Step(at)), Some(Action::Dim(step)));
        let says = &desk.pressed().lines[&Slot::Step(at)].text;
        assert_eq!(*says, format!("{}%", (step * 100.0).round()));
    }
}

#[test]
fn the_other_lines_do_their_own_and_the_ones_that_only_say_something_do_nothing() {
    let desk = Desk::new(facts());
    for (slot, action) in [
        (Slot::Open, Some(Action::Open)),
        (Slot::ShowPreview, Some(Action::ShowPreview(true))),
        (Slot::CloseOverlays, Some(Action::CloseOverlays)),
        (Slot::Quit, Some(Action::Quit)),
        (Slot::Trouble, None),
        (Slot::Scenes, None),
        (Slot::Brightness, None),
    ] {
        assert_eq!(desk.action(slot), action, "{slot:?}");
    }
}

fn list(revision: u64, lights: &[LightRow]) -> LightsSnapshot {
    LightsSnapshot {
        revision,
        lights: lights.to_vec(),
        ..LightsSnapshot::default()
    }
}

fn strip(state: LightState) -> LightRow {
    light("strip", LightBrand::LUMASYNC, state)
}

#[test]
fn one_light_that_gets_light_fills_the_icon_and_a_late_list_does_not_empty_it() {
    let mut desk = Desk::new(facts());
    let now = Instant::now();
    let hue = light("hue", LightBrand::HUE, LightState::Silent);
    let mut lit = |revision, state| {
        let lights = list(revision, &[strip(state), hue.clone()]);
        desk.change(now, |desk| desk.follow_lights(now, &lights));
        desk.facts.lit
    };
    assert!(!lit(0, LightState::Ready));
    assert!(lit(3, LightState::Lit));
    assert!(lit(2, LightState::Ready), "an older list");
    assert!(!lit(4, LightState::Ready));
}

/// Explorer started after LumaSync, or anew: what was said meanwhile never reached a bar.
#[test]
fn a_new_bar_is_told_again_what_the_icon_says() {
    let mut desk = Desk::new(facts());
    let now = Instant::now();
    desk.change(now, |desk| {
        desk.follow_lights(now, &list(1, &[strip(LightState::Lit)]))
    });
    desk.take_changes();
    assert!(desk.change(now, |desk| desk.bar_changed = true));
    assert_eq!(
        desk.take_changes(),
        [
            Change::Tooltip("LumaSync · Lights off".into()),
            Change::Sign(
                Sign {
                    lit: true,
                    dot: false
                },
                None
            ),
        ]
    );
    assert!(!desk.change(now, |_| {}), "once");
}

fn a_fault() -> Option<Said> {
    Some(Said {
        what: What::CaptureStopped,
        fault: true,
    })
}

/// Windows says each change of its colours several times, and that of the apps' own as well.
#[test]
fn a_bar_of_another_colour_has_the_dot_drawn_again_once_and_nothing_else() {
    let mut desk = Desk::new(facts());
    let on = |desk: &mut Desk, bar| {
        desk.facts.bar = Some(bar);
        desk.take_changes()
    };
    assert_eq!(on(&mut desk, Shade::Dark), []);
    assert_eq!(on(&mut desk, Shade::Light), [], "there is no dot");

    desk.facts.trouble = a_fault();
    let dotted = Sign {
        lit: false,
        dot: true,
    };
    let sign = |bar| Change::Sign(dotted, Some(bar));
    assert!(on(&mut desk, Shade::Light).contains(&sign(Shade::Light)));
    assert_eq!(on(&mut desk, Shade::Light), []);
    assert_eq!(on(&mut desk, Shade::Dark), [sign(Shade::Dark)]);
    assert_eq!(on(&mut desk, Shade::Dark), []);
}

/// The mode ran on the strip alone, and somebody pulled the cable.
#[test]
fn a_line_that_time_brings_leads_to_the_light_and_goes_once_it_was_pressed() {
    let mut desk = Desk::new(facts());
    let began = Instant::now();
    let snapshot = |revision, kind| {
        let mut snapshot = LightingRuntimeSnapshot {
            revision,
            ..LightingRuntimeSnapshot::default()
        };
        snapshot.mode.kind = kind;
        snapshot
    };
    let running = snapshot(1, LightingModeKind::Solid);
    let mut ended = snapshot(2, LightingModeKind::Off);
    ended.usb_held_out_reason = Some(UsbHeldOutReason::UnpluggedLightsOff);
    desk.change(began, |desk| {
        desk.follow(began, &running, false, false);
        desk.follow_lights(began, &list(1, &[strip(LightState::Lit)]));
        desk.follow_lights(began, &list(2, &[strip(LightState::Unplugged)]));
        desk.follow(began, &ended, false, false);
    });
    assert_eq!(desk.action(Slot::Trouble), None);
    let at = desk.next_look(began).expect("it looks again");
    assert_eq!(desk.next_look(began), None, "one waits for that already");

    assert!(desk.change(at, |_| {}));
    desk.take_changes();
    let place = TrayPlace::Light { id: "strip".into() };
    assert_eq!(
        desk.action(Slot::Trouble),
        Some(Action::GoTo(place.clone()))
    );

    // What stood there when the menu opened, although it goes meanwhile.
    desk.opened();
    desk.change(at, |desk| desk.page_opened(&place));
    assert_eq!(desk.facts.trouble, None);
    assert_eq!(desk.action(Slot::Trouble), Some(Action::GoTo(place)));
    desk.open = false;
    assert!(desk.take_changes().contains(&Change::Hidden));
}

#[test]
fn a_place_is_said_in_the_contracts_words() {
    let contract = include_str!("../../../src/shared/contracts/shell.ts");
    let (_, union) = contract.split_once("export type TrayPlace =").unwrap();
    let (union, _) = union.split_once("};").unwrap_or((union, ""));
    for place in [
        TrayPlace::Light { id: "a".into() },
        TrayPlace::LedSetup,
        TrayPlace::Lights,
        TrayPlace::AddLight,
    ] {
        let wire = serde_json::to_value(&place).unwrap();
        let name = format!("{{ place: {}", wire["place"]);
        assert!(union.contains(&name), "{name} is not in TrayPlace");
    }
}

#[test]
fn where_a_closed_window_went_is_said_in_the_contracts_words() {
    use crate::ClosedTo::{MenuBar, Minimized, Panel, Taskbar};

    let contract = include_str!("../../../src/shared/contracts/shell.ts");
    let (_, table) = contract.split_once("export const CLOSED_TO").unwrap();
    let (table, _) = table.split_once("as const").unwrap();
    for to in [Taskbar, MenuBar, Panel, Minimized] {
        let word = serde_json::to_string(&to).unwrap();
        assert!(table.contains(&word), "{word} is not in CLOSED_TO");
    }
}

/// The preview was turned on in the window, or off by its own bar, while the menu stood open.
#[test]
fn the_preview_line_does_what_its_tick_said() {
    let mut desk = Desk::new(facts());
    let turned = |on| move |facts: &mut TrayFacts| facts.preview.on = on;
    desk.opened();
    drawn(&mut desk, turned(true));
    assert_eq!(
        desk.action(Slot::ShowPreview),
        Some(Action::ShowPreview(true))
    );

    desk.open = false;
    assert!(desk
        .take_changes()
        .contains(&Change::Checked(Slot::ShowPreview, true)));
    desk.opened();
    drawn(&mut desk, turned(false));
    assert_eq!(
        desk.action(Slot::ShowPreview),
        Some(Action::ShowPreview(false))
    );
}

/// `muda` builds menus on the main thread alone, which a test thread is on Windows and is not on
/// macOS; on Linux it needs a display.
#[cfg(target_os = "windows")]
mod native {

    use std::time::Duration;

    use serde_json::{json, Value};
    use tauri::async_runtime::block_on;
    use tauri::menu::MenuItemKind;
    use tauri::test::MockRuntime;
    use tauri::App;

    use super::super::menu::tests::scene;
    use super::super::*;
    use super::{a_fault, list, strip, Shade};
    use crate::app_light::saved::AppLight;
    use crate::commands::lighting_mode::outputs::{
        apply_outputs_with, drop_local_output, lapse_strip_wait, tray_request, ApplyOutputsRequest,
        Gone, LightingOrigin,
    };
    use crate::commands::lighting_mode::{
        app_closes, app_starts, calibration_for_tests, with_the_rule, Rig, RigSetup, TEST_PORT,
    };
    use crate::commands::local_outputs::LocalOutputRegistry;
    use crate::commands::preview::PreviewSessionState;
    use crate::commands::shell_state::ShellStateStore;
    use crate::ipc_tests::{invoke, main_webview, mock_app};
    use crate::lights::wire::{LightRow, LightState};
    use crate::test_wait::wait_until as until;

    fn with_tray(saved: Value) -> App<MockRuntime> {
        let app = mock_app(tauri::generate_handler![
            update_tray_labels,
            update_tray_scenes
        ]);
        app.state::<ShellStateStore>()
            .patch(
                saved.as_object().cloned().unwrap(),
                Vec::new(),
                None,
                |_, _| {},
            )
            .unwrap();
        app.manage(Tray::build(app.handle()).expect("the menu builds"));
        app
    }

    /// The menu as the system holds it: `✓ Ambilight`, `(Brightness)` for a grey line, `-` a rule.
    fn reads(app: &App<MockRuntime>) -> Vec<String> {
        fn line(text: String, enabled: bool, ticked: bool) -> String {
            let text = if ticked { format!("✓ {text}") } else { text };
            if enabled {
                text
            } else {
                format!("({text})")
            }
        }
        fn read(items: Vec<MenuItemKind<MockRuntime>>, into: &mut Vec<String>) {
            for item in items {
                match item {
                    MenuItemKind::MenuItem(item) => into.push(line(
                        item.text().unwrap(),
                        item.is_enabled().unwrap(),
                        false,
                    )),
                    MenuItemKind::Check(item) => into.push(line(
                        item.text().unwrap(),
                        item.is_enabled().unwrap(),
                        item.is_checked().unwrap(),
                    )),
                    MenuItemKind::Submenu(menu) => {
                        into.push(line(
                            menu.text().unwrap(),
                            menu.is_enabled().unwrap(),
                            false,
                        ));
                        let mut inside = Vec::new();
                        read(menu.items().unwrap(), &mut inside);
                        into.extend(inside.into_iter().map(|line| format!("  {line}")));
                    }
                    _ => into.push("-".into()),
                }
            }
        }
        let mut lines = Vec::new();
        read(
            app.state::<Tray<MockRuntime>>().items.menu.items().unwrap(),
            &mut lines,
        );
        lines
    }

    fn turkish() -> Value {
        let mut texts: Value = serde_json::from_str(include_str!(
            "../../../src/shared/contracts/trayTextsFallback.json"
        ))
        .unwrap();
        texts["openSettings"] = json!("LumaSync'i Aç");
        texts["turnOn"] = json!("Işıkları Aç");
        texts["scenes"] = json!("Sahneler");
        texts["quit"] = json!("LumaSync & Çık");
        texts
    }

    #[test]
    fn a_first_start_reads_in_english_with_the_lights_off() {
        assert_eq!(
            reads(&with_tray(json!({}))),
            [
                "Open LumaSync",
                "-",
                "Turn Lights On",
                "Ambilight",
                "Solid Colour (White)",
                "Effect (Wave)",
                "-",
                "(Scenes)",
                "(Brightness (100%))",
                "  10%",
                "  25%",
                "  50%",
                "  75%",
                "  ✓ 100%",
                "-",
                "(Show LEDs on Screen)",
                "Close Stuck Windows",
                "-",
                "Quit LumaSync",
            ]
        );
    }

    /// A start into the tray shows no window, and its page needs a moment.
    #[test]
    fn a_later_start_speaks_the_users_language_and_names_their_colour_before_the_page_is_there() {
        let app = with_tray(json!({
            "trayMenu": {
                "texts": turkish(),
                "scenes": [{ "id": "a", "name": "Gece & Dizi", "mode": { "kind": "ambilight" }, "level": null, "smoothing": null }],
            },
            "lastOutputTargets": ["usb"],
            "ledStrips": [{ "id": "strip-1", "transport": { "kind": "serial", "portName": "COM7" } }],
            "lastLitKind": "solid",
            "lightingMode": {
                "kind": "off",
                "solid": { "r": 255, "g": 110, "b": 20, "brightness": 0.35 },
                "effect": { "id": "fireplace", "brightness": 0.35 },
            },
        }));
        let lines = reads(&app);
        assert_eq!(lines[0], "LumaSync'i Aç");
        assert_eq!(lines[2], "Işıkları Aç");
        assert_eq!(lines[4], "Solid Colour (Orange)");
        assert_eq!(lines[5], "Effect (Fireplace)");
        assert_eq!(lines[7], "Sahneler");
        assert_eq!(lines[8], "  Gece & Dizi".replace('&', "&&"));
        assert_eq!(lines[9], "(Brightness (35%))");
        assert_eq!(
            lines[lines.len() - 4],
            "Show LEDs on Screen",
            "a light is saved"
        );
        assert_eq!(lines.last().unwrap(), "LumaSync && Çık");
        let tray = app.state::<Tray<MockRuntime>>();
        assert_eq!(tray.desk().facts.last_lit, LightingModeKind::Solid);
    }

    #[test]
    fn the_pages_words_line_and_locks_are_drawn_and_the_words_kept() {
        let app = with_tray(json!({}));
        let webview = main_webview(&app);
        let push = |texts: Value| {
            let labels = json!({
                "texts": texts,
                "lockedModes": ["solid"],
                "previewAvailable": true,
                "lightNames": {},
                "openLight": null,
            });
            invoke(&webview, "update_tray_labels", json!({ "labels": labels })).unwrap();
        };
        push(turkish());

        let lines = reads(&app);
        assert_eq!(lines[0], "LumaSync'i Aç");
        assert_eq!(lines[4], "(Solid Colour (White))");
        assert_eq!(lines[lines.len() - 4], "Show LEDs on Screen");

        let kept = || {
            app.state::<ShellStateStore>()
                .snapshot()
                .state
                .and_then(|state| state.get("trayMenu").cloned())
        };
        crate::test_wait::wait_until("the words are kept", || kept().is_some());
        assert_eq!(kept().unwrap()["texts"], turkish());

        // The same words again are not written again.
        let revision = app.state::<ShellStateStore>().snapshot().revision;
        push(turkish());
        assert_eq!(app.state::<ShellStateStore>().snapshot().revision, revision);

        // A page that reloads takes what it had disabled with it.
        crate::main_page_loads_anew(app.handle());
        assert_eq!(reads(&app)[4], "Solid Colour (White)");
    }

    #[test]
    fn a_push_that_lacks_a_word_is_refused_whole() {
        let app = with_tray(json!({}));
        let webview = main_webview(&app);
        let mut texts = turkish();
        texts.as_object_mut().unwrap().remove("turnOff");
        let labels = json!({ "texts": texts, "lockedModes": [], "previewAvailable": true, "lightNames": {}, "openLight": null });
        assert!(invoke(&webview, "update_tray_labels", json!({ "labels": labels })).is_err());
        assert_eq!(reads(&app)[0], "Open LumaSync");
    }

    #[test]
    fn the_list_follows_every_edit_made_in_the_window() {
        let app = with_tray(json!({}));
        let webview = main_webview(&app);
        let push = |names: &[&str]| {
            let scenes: Vec<_> = names.iter().map(|name| scene(name, 0.5)).collect();
            invoke(&webview, "update_tray_scenes", json!({ "scenes": scenes })).unwrap();
            let lines = reads(&app);
            let from = lines
                .iter()
                .position(|line| line.contains("Scenes"))
                .expect("the submenu");
            let list = lines[from + 1..]
                .iter()
                .take_while(|line| line.starts_with("  "))
                .map(|line| line.trim().to_string())
                .collect::<Vec<_>>();
            assert_eq!(list, names);
            assert_eq!(lines[from] == "Scenes", !names.is_empty());
        };
        push(&["Film", "Oyun", "Gece"]);
        push(&["Gece", "Film", "Oyun"]);
        push(&["Gece", "Kitap"]);
        push(&["Gece", "Kitap", "Film", "Oyun", "Uyku"]);
        push(&[]);
        push(&["Film"]);
    }

    #[test]
    fn the_menu_follows_what_runs_from_any_thread() {
        let app = with_tray(json!({}));
        let handle = app.handle().clone();
        let mut snapshot = LightingRuntimeSnapshot {
            revision: 1,
            ..LightingRuntimeSnapshot::default()
        };
        snapshot.mode.kind = LightingModeKind::Ambilight;
        follow(&handle, &snapshot);
        let lines = reads(&app);
        assert_eq!(lines[2], "Turn Lights Off");
        assert_eq!(lines[3], "✓ Ambilight");
        assert_eq!(lines[8], "Brightness (100%)");

        // A press ticks its line at once; what runs did not change.
        let tray = app.state::<Tray<MockRuntime>>();
        tray.items
            .make(&handle, &menu::Change::Checked(Slot::Mode(1), true))
            .unwrap();
        assert_eq!(reads(&app)[4], "✓ Solid Colour (White)");
        untick(&handle);
        assert_eq!(reads(&app)[4], "Solid Colour (White)");
    }

    /// Said while a menu is open too, as it is when the user has the settings beside it.
    #[test]
    fn a_word_on_the_colours_has_the_dot_follow_the_bar_as_it_is_then() {
        let app = with_tray(json!({}));
        let tray = app.state::<Tray<MockRuntime>>();
        let another = match bar::shade() {
            Some(Shade::Light) => Shade::Dark,
            _ => Shade::Light,
        };
        {
            let mut desk = tray.desk();
            desk.facts.trouble = a_fault();
            desk.facts.bar = Some(another);
            desk.take_changes();
            assert_eq!(desk.drawn.bar, Some(another));
        }

        hear(app.handle(), Heard::Opens);
        hear(app.handle(), Heard::BarColoured);
        assert_eq!(tray.desk().drawn.bar, Some(another));
        assert!(!tray.desk().bar_changed, "the icon has reached this bar");
        hear(app.handle(), Heard::Closes);
        assert_eq!(tray.desk().drawn.bar, bar::shade());
    }

    #[test]
    fn a_menu_that_is_open_is_drawn_once_it_closes() {
        let app = with_tray(json!({}));
        let handle = app.handle();
        let before = reads(&app);
        hear(handle, Heard::Opens);

        let mut snapshot = LightingRuntimeSnapshot {
            revision: 1,
            ..LightingRuntimeSnapshot::default()
        };
        snapshot.mode.kind = LightingModeKind::Ambilight;
        follow(handle, &snapshot);
        assert_eq!(reads(&app), before);

        hear(handle, Heard::Closes);
        assert_eq!(reads(&app)[2], "Turn Lights Off");
        let tray = app.state::<Tray<MockRuntime>>();
        // The system hands the press over after the close: it said "on" where it was pressed.
        assert_eq!(
            tray.desk().action(Slot::Power),
            Some(Action::Run(LightingModeKind::Ambilight))
        );
    }

    /// The menu grows and shrinks around the lines that are always there.
    #[test]
    fn the_line_that_says_what_is_wrong_stands_under_the_first_one_while_it_is_there() {
        let app = with_tray(json!({}));
        let handle = app.handle();
        let without = reads(&app);
        let is = |lights: &[LightRow], revision| {
            follow_lights(handle, &list(revision, lights));
            reads(&app)
        };

        let with = is(&[], 1);
        assert_eq!(
            with[..5],
            [
                "Open LumaSync",
                "-",
                "No light connected · Add a Light",
                "-",
                "Turn Lights On"
            ]
        );
        assert_eq!(with[4..], without[2..]);

        assert_eq!(is(&[strip(LightState::Ready)], 2), without);
        assert_eq!(is(&[], 3), with);
    }

    fn strip_on(id: &str, port: &str) -> Value {
        json!({
            "id": id,
            "enabled": true,
            "transport": { "kind": "serial", "portName": port },
            "hardware": {},
            "layout": calibration_for_tests(),
        })
    }

    /// The rig's strip and Hue, with the menu over the real transaction and the real list.
    fn over_a_rig(lights: Value) -> Rig {
        let mut state = json!({ "ledStrips": [strip_on("desk", TEST_PORT)] });
        state
            .as_object_mut()
            .unwrap()
            .extend(lights.as_object().cloned().unwrap());
        let rig = Rig::new(RigSetup {
            state,
            ..RigSetup::default()
        });
        let app = rig.handle();
        app.manage(crate::lights::LightsState::default());
        app.manage(crate::away::AwayWatch::default());
        app.manage(Tray::build(&app).expect("the menu builds"));
        port_is(&rig, true);
        // The page has asked for its launch: a choice before that is kept for it.
        let launch = ApplyOutputsRequest {
            mode: None,
            targets: None,
            lights: None,
            origin: LightingOrigin::Boot,
            scene: None,
        };
        block_on(apply_outputs_with(&app, launch)).expect("it resolves");
        rig
    }

    fn port_is(rig: &Rig, there: bool) {
        rig.set_serial_connected(there);
        let port = crate::lights::listed_for_tests(TEST_PORT);
        // One listing without it is not enough to call it gone.
        for _ in 0..3 {
            let ports = if there {
                std::slice::from_ref(&port)
            } else {
                &[]
            };
            rig.app.state::<LocalOutputRegistry>().ports_listed(ports);
        }
        crate::lights::note_changed(&rig.handle());
    }

    fn chooses(rig: &Rig, kind: LightingModeKind) {
        block_on(apply_outputs_with(&rig.handle(), tray_request(kind))).expect("it resolves");
    }

    /// The tray has the list as it is, once the lights are at rest.
    fn settled(rig: &Rig) {
        let app = rig.handle();
        until("the tray has the list", || {
            let now = crate::lights::list::snapshot(&app).lights;
            let idle = rig.state().snapshot.read().phase == LightingPhase::Idle;
            let tray = app.state::<Tray<MockRuntime>>();
            let has_it = tray.desk().facts.lights.as_ref() == Some(&now);
            idle && has_it
        });
    }

    /// (line, tooltip, message) that long from now.
    fn says_after(rig: &Rig, wait: u64) -> (Option<String>, String, Option<String>) {
        settled(rig);
        let app = rig.handle();
        let tray = app.state::<Tray<MockRuntime>>();
        let mut desk = tray.desk();
        desk.change(Instant::now() + Duration::from_secs(wait), |_| {});
        let view = desk.facts.view();
        let line = view.lines.get(&Slot::Trouble);
        let told = desk.news.take().map(|(_, body)| body);
        (line.map(|line| line.text.clone()), view.tooltip, told)
    }

    const PULLED: &str = "Strip: not connected";

    fn is_well(tooltip: &str) -> (Option<String>, String, Option<String>) {
        (None, format!("LumaSync · {tooltip}"), None)
    }

    #[test]
    fn a_strip_pulled_out_under_a_mode_is_said_and_one_under_an_off_is_not() {
        let pull = |rig: &Rig| {
            port_is(rig, false);
            block_on(drop_local_output(&rig.handle(), Gone::Unplugged)).unwrap();
        };
        let line = || Some(format!("{PULLED} · Go to Device"));
        let rig = over_a_rig(json!({ "lastOutputTargets": ["usb"] }));
        chooses(&rig, LightingModeKind::Solid);
        assert_eq!(says_after(&rig, 11), is_well("Solid Colour, 100%"));
        pull(&rig);
        assert_eq!(says_after(&rig, 0).0, None);
        let (said, tooltip, told) = says_after(&rig, 11);
        assert_eq!(said, line());
        assert_eq!(tooltip, format!("LumaSync · {PULLED}"));
        let told = told.expect("the room went dark by itself");
        assert!(told.starts_with(PULLED), "{told}");
        assert_eq!(says_after(&rig, 60).2, None, "once");

        // Back in: the mode stays off, and the next time nobody asked for it.
        port_is(&rig, true);
        assert_eq!(says_after(&rig, 11).0, None);

        chooses(&rig, LightingModeKind::Solid);
        chooses(&rig, LightingModeKind::Off);
        pull(&rig);
        assert_eq!(says_after(&rig, 11), is_well("Lights off"));

        // Now somebody asks.
        chooses(&rig, LightingModeKind::Solid);
        assert_eq!(says_after(&rig, 0).0, line());
        assert_eq!(says_after(&rig, 11).2, None, "the choice has its own");
        chooses(&rig, LightingModeKind::Off);
        assert_eq!(says_after(&rig, 11), is_well("Lights off"));
    }

    fn switches(rig: &Rig, lights: &[(&str, bool)]) {
        let request = ApplyOutputsRequest {
            lights: Some(
                lights
                    .iter()
                    .map(|(id, on)| (id.to_string(), *on))
                    .collect(),
            ),
            mode: None,
            ..tray_request(LightingModeKind::Off)
        };
        block_on(apply_outputs_with(&rig.handle(), request)).expect("it resolves");
    }

    /// One light, then the last one, then a mode with none on: each is the user's own word.
    #[test]
    fn a_light_that_is_switched_off_raises_no_line_no_dot_and_no_message() {
        let rig = over_a_rig(json!({
            "lastOutputTargets": ["usb", "hue"],
            "ledStrips": [strip_on("desk", TEST_PORT), strip_on("hall", "COM99")],
        }));
        let dot = || {
            let tray = rig.app.state::<Tray<MockRuntime>>();
            let desk = tray.desk();
            desk.facts.view().sign.dot
        };
        chooses(&rig, LightingModeKind::Solid);
        let (line, ..) = says_after(&rig, 11);
        assert_eq!(line, Some(format!("{PULLED} · Go to Device")), "the hall's");

        switches(&rig, &[("hall", false)]);
        assert_eq!(says_after(&rig, 11), is_well("Solid Colour, 100%"));
        switches(&rig, &[("hue", false)]);
        assert_eq!(says_after(&rig, 11), is_well("Solid Colour, 100%"));
        assert!(!dot());

        switches(&rig, &[("desk", false)]);
        assert_eq!(rig.running().kind, LightingModeKind::Off);
        assert_eq!(says_after(&rig, 11), is_well("Lights off"));
        chooses(&rig, LightingModeKind::Solid);
        assert_eq!(says_after(&rig, 11), is_well("Lights off"));
        assert!(!dot());
    }

    /// The last light that is lit gives way to one that is not plugged in: the dark is explained at once.
    #[test]
    fn a_light_switched_on_that_is_not_there_is_said() {
        let rig = over_a_rig(json!({
            "lastOutputTargets": ["usb"],
            "ledStrips": [strip_on("desk", TEST_PORT), strip_on("hall", "COM99")],
        }));
        switches(&rig, &[("hall", false)]);
        chooses(&rig, LightingModeKind::Solid);
        switches(&rig, &[("desk", false), ("hall", true)]);
        assert_eq!(rig.running().kind, LightingModeKind::Off);
        let (line, tooltip, told) = says_after(&rig, 0);
        assert_eq!(line, Some(format!("{PULLED} · Go to Device")));
        assert_eq!(tooltip, format!("LumaSync · {PULLED}"));
        assert_eq!(told, None, "the user is looking");
    }

    /// Whoever locks the computer means the dark, whatever else is wrong by then.
    #[test]
    fn a_locked_computer_leaves_no_line_behind() {
        let rig = over_a_rig(json!({ "lastOutputTargets": ["usb", "hue"] }));
        rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);
        chooses(&rig, LightingModeKind::Solid);
        let hue = says_after(&rig, 11).0.expect("Hue was left out");
        assert!(hue.starts_with("Hue: "), "{hue}");

        lock_and_go_dark(&rig);
        assert_eq!(says_after(&rig, 11), is_well("Lights off"));
    }

    fn lock(rig: &Rig, locked: bool) {
        crate::away::note(&rig.handle(), crate::away::Reason::Locked, locked);
    }

    /// With the lock's own turn over: what goes before that goes by itself.
    fn lock_and_go_dark(rig: &Rig) {
        lock(rig, true);
        until("the lights went out", || {
            rig.running().kind == LightingModeKind::Off
        });
        rig.wait_for_rest();
    }

    /// The lights are dark for want of the strip then, and not because anybody turned them off.
    #[test]
    fn a_strip_that_is_gone_after_the_lock_is_said_once_nobody_waits_for_it() {
        let rig = over_a_rig(json!({ "lastOutputTargets": ["usb"] }));
        chooses(&rig, LightingModeKind::Solid);
        assert_eq!(says_after(&rig, 11), is_well("Solid Colour, 100%"));
        lock_and_go_dark(&rig);
        port_is(&rig, false);
        lock(&rig, false);
        let waits = || rig.state().outputs.waits_for_a_strip_since();
        until("the strip is waited for", || waits().is_some());
        assert_eq!(says_after(&rig, 11).0, None);

        lapse_strip_wait(&rig.handle(), waits().unwrap());
        let (said, tooltip, told) = says_after(&rig, 11);
        assert_eq!(said, Some(format!("{PULLED} · Go to Device")));
        assert_eq!(tooltip, format!("LumaSync · {PULLED}"));
        let told = told.expect("nobody waits for it any more");
        assert!(told.starts_with(PULLED), "{told}");
        assert_eq!(says_after(&rig, 60).2, None, "once");
        let tray = rig.app.state::<Tray<MockRuntime>>();
        assert!(tray.desk().facts.view().sign.dot);
    }

    /// The strip in the hall is unplugged all the while, and nothing went out by itself.
    #[test]
    fn an_apps_end_and_the_lights_it_keeps_off_are_nobodys_trouble() {
        let runs = "LumaSync · Solid Colour, 100%";
        let line = Some(format!("{PULLED} · Go to Device"));
        let rig = over_a_rig(json!({
            "lastOutputTargets": ["usb"],
            "ledStrips": [strip_on("desk", TEST_PORT), strip_on("hall", "COM99")],
        }));
        with_the_rule(&rig);

        // Over lights the user has off. While the app's is on, what it lacks is said.
        app_starts(&rig, &AppLight::Kind(LightingModeKind::Solid)).unwrap();
        let lacks = format!("{runs} · for the open app\n{PULLED}");
        assert_eq!(says_after(&rig, 11), (line.clone(), lacks, None));
        app_closes(&rig);
        assert_eq!(says_after(&rig, 11), is_well("Lights off"));

        // Over a light of the user's, which the app puts out.
        chooses(&rig, LightingModeKind::Solid);
        let lacks = format!("{runs}\n{PULLED}");
        assert_eq!(says_after(&rig, 11), (line.clone(), lacks, None));
        app_starts(&rig, &AppLight::Kind(LightingModeKind::Off)).unwrap();
        assert_eq!(says_after(&rig, 11), is_well("Lights off"));
        app_closes(&rig);
        assert_eq!(says_after(&rig, 11).2, None);
        assert_eq!(rig.running().kind, LightingModeKind::Solid);
    }

    /// Its row in Settings says why. The user asked for no light just now, and none went out.
    #[test]
    fn a_light_that_does_not_start_for_an_app_is_not_said_here() {
        let rig = over_a_rig(json!({ "lastOutputTargets": ["usb"] }));
        with_the_rule(&rig);
        port_is(&rig, false);
        let solid = AppLight::Kind(LightingModeKind::Solid);
        assert!(app_starts(&rig, &solid).is_err());
        assert_eq!(says_after(&rig, 11), is_well("Lights off"));
        app_closes(&rig);
        assert_eq!(says_after(&rig, 11), is_well("Lights off"));
    }

    #[test]
    fn an_apps_light_that_goes_with_its_strip_is_told_as_any_other() {
        let rig = over_a_rig(json!({ "lastOutputTargets": ["usb"] }));
        with_the_rule(&rig);
        app_starts(&rig, &AppLight::Kind(LightingModeKind::Solid)).unwrap();
        assert_eq!(says_after(&rig, 0).0, None);
        port_is(&rig, false);
        block_on(drop_local_output(&rig.handle(), Gone::Unplugged)).unwrap();
        let (said, tooltip, told) = says_after(&rig, 11);
        assert_eq!(said, Some(format!("{PULLED} · Go to Device")));
        assert_eq!(tooltip, format!("LumaSync · {PULLED}"));
        assert!(told.is_some());

        // The app closes later, and nothing comes back for it.
        app_closes(&rig);
        assert_eq!(says_after(&rig, 11).0, said);
    }

    /// It is listed again, and answers to nothing.
    #[test]
    fn a_strip_that_does_not_start_after_the_lock_is_told_once_nobody_waits_for_it() {
        let rig = over_a_rig(json!({ "lastOutputTargets": ["usb"] }));
        rig.state()
            .outputs
            .set_output_retry_wait(Duration::from_millis(20));
        chooses(&rig, LightingModeKind::Solid);
        assert_eq!(says_after(&rig, 11), is_well("Solid Colour, 100%"));
        lock_and_go_dark(&rig);
        rig.fail_usb_writes(usize::MAX);
        lock(&rig, false);
        let waits = || rig.state().outputs.waits_for_a_strip_since();
        until("the strip is waited for", || waits().is_some());
        let first = waits();
        until("it is asked once more", || {
            waits().is_some_and(|now| Some(now) != first)
        });
        assert_eq!(says_after(&rig, 11).2, None, "it is still waited for");

        lapse_strip_wait(&rig.handle(), waits().unwrap());
        let (said, _, told) = says_after(&rig, 11);
        let stopped = "Strip: stopped";
        assert_eq!(said, Some(format!("{stopped} · Go to Device")));
        assert!(told.is_some_and(|told| told.starts_with(stopped)));
        assert_eq!(says_after(&rig, 60).2, None, "once");
    }

    /// Nothing runs on the return then, so the return itself has to reach the tray.
    #[test]
    fn a_strip_pulled_out_behind_a_lock_that_keeps_the_lights_is_told_on_the_return() {
        let rig = over_a_rig(json!({ "lastOutputTargets": ["usb"], "awayLights": "keep" }));
        chooses(&rig, LightingModeKind::Solid);
        assert_eq!(says_after(&rig, 11), is_well("Solid Colour, 100%"));
        lock(&rig, true);
        port_is(&rig, false);
        block_on(drop_local_output(&rig.handle(), Gone::Unplugged)).unwrap();
        let (said, tooltip, told) = says_after(&rig, 11);
        assert_eq!(said, Some(format!("{PULLED} · Go to Device")));
        assert_eq!(tooltip, format!("LumaSync · {PULLED}"));
        assert_eq!(told, None, "nobody is there");

        lock(&rig, false);
        assert_eq!(says_after(&rig, 5).2, None);
        assert!(says_after(&rig, 11).2.is_some());
    }

    /// The tick is the session's: a press ticks the line natively, before anything has opened.
    #[test]
    fn the_preview_line_is_ticked_by_the_session_and_works_without_a_page() {
        let app = with_tray(json!({}));
        let handle = app.handle();
        let line = || reads(&app).into_iter().rev().nth(3).unwrap();
        let session = app.state::<PreviewSessionState>();
        assert_eq!(line(), "(Show LEDs on Screen)");

        session.open_for_test("DISPLAY1", "led-twin-overlay-1", "led-control-popup-1");
        follow_preview(handle, session.for_tray());
        assert_eq!(line(), "✓ Show LEDs on Screen", "on, it can be turned off");

        app.state::<Tray<MockRuntime>>()
            .items
            .make(handle, &menu::Change::Checked(Slot::ShowPreview, false))
            .unwrap();
        press(handle, Slot::ShowPreview);
        assert!(!session.is_on());
        assert_eq!(line(), "(Show LEDs on Screen)");
    }

    /// Mock monitors are none, so the open is refused.
    #[test]
    fn a_preview_that_does_not_open_leaves_its_line_unticked() {
        let app = with_tray(json!({}));
        let handle = app.handle();
        update(handle, |desk| desk.facts.preview_available = true);
        app.state::<Tray<MockRuntime>>()
            .items
            .make(handle, &menu::Change::Checked(Slot::ShowPreview, true))
            .unwrap();

        press(handle, Slot::ShowPreview);

        let lines = reads(&app);
        assert_eq!(lines[lines.len() - 4], "Show LEDs on Screen");
    }

    /// The mode the lights come back in is written by whichever window or press chose it.
    #[test]
    fn a_saved_choice_reaches_the_menu() {
        let app = with_tray(json!({}));
        let set = json!({ "lastLitKind": "effect" });
        shell_state::patch_from_rust(app.handle(), set.as_object().cloned().unwrap()).unwrap();
        let last_lit = || app.state::<Tray<MockRuntime>>().desk().facts.last_lit;
        assert_eq!(last_lit(), LightingModeKind::Effect);

        shell_state::remove_from_rust(app.handle(), &["lastLitKind"]).unwrap();
        assert_eq!(last_lit(), LightingModeKind::Ambilight);
    }
}
