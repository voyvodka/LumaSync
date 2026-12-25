use super::menu::tests::facts;
use super::menu::Change;
use super::*;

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

    let lit = |facts: &mut TrayFacts| facts.running = LightingModeKind::Ambilight;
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
    drawn(&mut desk, |facts| facts.running = LightingModeKind::Off);
    assert_eq!(desk.pressed().power, Power::Off);
}

/// Linux: the desktop follows each change at once, so what stands there is what was drawn last.
#[test]
fn where_nothing_says_the_menu_opens_a_press_does_what_was_drawn_last() {
    let mut desk = Desk::new(facts());
    drawn(&mut desk, |facts| facts.running = LightingModeKind::Solid);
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
    assert_eq!(desk.facts.running, LightingModeKind::Solid);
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

    use super::super::*;
    use crate::commands::shell_state::ShellStateStore;
    use crate::ipc_tests::{invoke, main_webview, mock_app};

    fn with_tray(saved: Value) -> App<MockRuntime> {
        let app = mock_app(tauri::generate_handler![update_tray_labels]);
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
                "(Brightness (100%))",
                "  10%",
                "  25%",
                "  50%",
                "  75%",
                "  ✓ 100%",
                "-",
                "Show LEDs on Screen",
                "Close LEDs on Screen",
                "-",
                "Quit LumaSync",
            ]
        );
    }

    /// A start into the tray shows no window, and its page needs a moment.
    #[test]
    fn a_later_start_speaks_the_users_language_and_names_their_colour_before_the_page_is_there() {
        let app = with_tray(json!({
            "trayMenu": { "texts": turkish() },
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
        assert_eq!(lines[9], "(Brightness (35%))");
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
            });
            invoke(&webview, "update_tray_labels", json!({ "labels": labels })).unwrap();
        };
        push(turkish());

        let lines = reads(&app);
        assert_eq!(lines[0], "LumaSync'i Aç");
        assert_eq!(lines[2], "(● Ambilight · USB + Hue)");
        assert_eq!(lines[6], "(Solid Colour (White))");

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
        let labels = json!({ "texts": texts, "status": "", "lockedModes": [] });
        assert!(invoke(&webview, "update_tray_labels", json!({ "labels": labels })).is_err());
        assert_eq!(reads(&app)[0], "Open LumaSync");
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
        assert_eq!(lines[9], "Brightness (100%)");

        // A press ticks its line at once; what runs did not change.
        let tray = app.state::<Tray<MockRuntime>>();
        tray.items
            .make(&menu::Change::Checked(Slot::Mode(1), true))
            .unwrap();
        assert_eq!(reads(&app)[6], "✓ Solid Colour (White)");
        untick(&handle);
        assert_eq!(reads(&app)[6], "Solid Colour (White)");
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
