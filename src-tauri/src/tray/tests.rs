use super::menu::tests::{facts, scene};
use super::sign::Sign;
use super::*;
use crate::lights::wire::{LightBrand, LightHardware, LightRow};

/// Changes the facts and draws, as the main thread does when nothing holds it.
fn drawn(desk: &mut Desk, change: impl FnOnce(&mut TrayFacts)) -> Vec<Change> {
    if desk.change(|desk| change(&mut desk.facts)) {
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
    desk.follow(&snapshot);
    desk.follow(&LightingRuntimeSnapshot {
        revision: 4,
        ..LightingRuntimeSnapshot::default()
    });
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
        (Slot::Status, None),
        (Slot::Scenes, None),
        (Slot::Brightness, None),
    ] {
        assert_eq!(desk.action(slot), action, "{slot:?}");
    }
}

fn light(id: &str, state: LightState) -> LightRow {
    LightRow {
        id: id.into(),
        brand: Some(LightBrand::LumaSync),
        name: None,
        device_name: None,
        address: Some("COM7".into()),
        on: true,
        enabled: true,
        state,
        reason: None,
        detail: None,
        layout: None,
        hardware: LightHardware::default(),
        device_zones: None,
        after_off: None,
        firmware: None,
    }
}

#[test]
fn one_light_that_gets_light_fills_the_icon_and_a_late_list_does_not_empty_it() {
    let mut desk = Desk::new(facts());
    let list = |revision, states: &[LightState]| LightsSnapshot {
        revision,
        lights: states.iter().map(|state| light("a", *state)).collect(),
    };
    desk.follow_lights(&list(0, &[]));
    assert!(!desk.facts.lit);
    desk.follow_lights(&list(3, &[LightState::Unplugged, LightState::Lit]));
    assert!(desk.facts.lit);
    desk.follow_lights(&list(2, &[LightState::Unplugged, LightState::Ready]));
    assert!(desk.facts.lit);
    desk.follow_lights(&list(4, &[LightState::Unplugged, LightState::Ready]));
    assert!(!desk.facts.lit);
}

/// Explorer started after LumaSync, or anew: what was said meanwhile never reached a bar.
#[test]
fn a_new_bar_is_told_again_what_the_icon_says() {
    let mut desk = Desk::new(facts());
    drawn(&mut desk, |facts| facts.lit = true);
    assert!(desk.change(|desk| desk.bar_changed = true));
    assert_eq!(
        desk.take_changes(),
        [
            Change::Tooltip("LumaSync · Lights off".into()),
            Change::Sign(Sign { lit: true }),
        ]
    );
    assert!(!desk.change(|_| {}), "once");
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
    use std::time::{Duration, Instant};

    use serde_json::{json, Value};
    use tauri::menu::MenuItemKind;
    use tauri::test::MockRuntime;
    use tauri::App;

    use super::super::menu::tests::scene;
    use super::super::*;
    use crate::commands::preview::PreviewSessionState;
    use crate::commands::shell_state::ShellStateStore;
    use crate::ipc_tests::{invoke, main_webview, mock_app};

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
                "(○ Lights off)",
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
        assert_eq!(lines[4], "Işıkları Aç");
        assert_eq!(lines[6], "Solid Colour (Orange)");
        assert_eq!(lines[7], "Effect (Fireplace)");
        assert_eq!(lines[9], "Sahneler");
        assert_eq!(lines[10], "  Gece & Dizi".replace('&', "&&"));
        assert_eq!(lines[11], "(Brightness (35%))");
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
                "status": "● Ambilight · USB + Hue",
                "lockedModes": ["solid"],
                "previewAvailable": true,
            });
            invoke(&webview, "update_tray_labels", json!({ "labels": labels })).unwrap();
        };
        push(turkish());

        let lines = reads(&app);
        assert_eq!(lines[0], "LumaSync'i Aç");
        assert_eq!(lines[2], "(● Ambilight · USB + Hue)");
        assert_eq!(lines[6], "(Solid Colour (White))");
        assert_eq!(lines[lines.len() - 4], "Show LEDs on Screen");

        let kept = || {
            app.state::<ShellStateStore>()
                .snapshot()
                .state
                .and_then(|state| state.get("trayMenu").cloned())
        };
        let deadline = Instant::now() + Duration::from_secs(5);
        while kept().is_none() {
            assert!(Instant::now() < deadline, "the words were not kept");
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(kept().unwrap()["texts"], turkish());

        // The same words again are not written again.
        let revision = app.state::<ShellStateStore>().snapshot().revision;
        push(turkish());
        assert_eq!(app.state::<ShellStateStore>().snapshot().revision, revision);

        // A page that reloads takes what it had disabled with it.
        page_leaves(app.handle());
        assert_eq!(reads(&app)[6], "Solid Colour (White)");
    }

    #[test]
    fn a_push_that_lacks_a_word_is_refused_whole() {
        let app = with_tray(json!({}));
        let webview = main_webview(&app);
        let mut texts = turkish();
        texts.as_object_mut().unwrap().remove("turnOff");
        let labels =
            json!({ "texts": texts, "status": "", "lockedModes": [], "previewAvailable": true });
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
        assert_eq!(lines[4], "Turn Lights Off");
        assert_eq!(lines[5], "✓ Ambilight");
        assert_eq!(lines[10], "Brightness (100%)");

        // A press ticks its line at once; what runs did not change.
        let tray = app.state::<Tray<MockRuntime>>();
        tray.items
            .make(&handle, &menu::Change::Checked(Slot::Mode(1), true))
            .unwrap();
        assert_eq!(reads(&app)[6], "✓ Solid Colour (White)");
        untick(&handle);
        assert_eq!(reads(&app)[6], "Solid Colour (White)");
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
        assert_eq!(reads(&app)[4], "Turn Lights Off");
        let tray = app.state::<Tray<MockRuntime>>();
        // The system hands the press over after the close: it said "on" where it was pressed.
        assert_eq!(
            tray.desk().action(Slot::Power),
            Some(Action::Run(LightingModeKind::Ambilight))
        );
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
