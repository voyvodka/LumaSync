use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tauri::test::MockRuntime;
use tauri::{App, Listener};

use super::*;
use crate::ipc_tests::{invoke, main_webview, mock_app};
use crate::test_wait::wait_until;

const ICON: Rect = Rect {
    left: 1700,
    top: 1032,
    right: 1732,
    bottom: 1080,
};

fn asked(turn: u64, borrowed: Option<Borrowed>) -> Inner {
    Inner {
        clicks: Clicks::default(),
        turn,
        stage: Stage::Coming {
            icon: ICON,
            borrowed,
        },
    }
}

fn borrowed() -> Borrowed {
    Borrowed {
        at: (1556, 540),
        inner: (320, 480),
        before: None,
    }
}

fn open(turn: u64) -> Inner {
    Inner {
        stage: Stage::Open {
            shown: Instant::now(),
            borrowed: borrowed(),
        },
        ..asked(turn, None)
    }
}

/// The app with the window at that point of a visit, and what the page is told from here on.
fn with(inner: Inner) -> (App<MockRuntime>, Arc<Mutex<Vec<Value>>>) {
    let app = mock_app(tauri::generate_handler![answer_beside, leave_beside]);
    app.manage(Beside {
        inner: Mutex::new(inner),
    });
    let told = Arc::new(Mutex::new(Vec::new()));
    let heard = Arc::clone(&told);
    main_webview(&app).listen(SHELL_BESIDE_EVENT, move |event| {
        let news = serde_json::from_str(event.payload()).unwrap();
        heard.lock().unwrap().push(news);
    });
    (app, told)
}

fn stage(app: &App<MockRuntime>) -> &'static str {
    match app.state::<Beside>().lock().stage {
        Stage::Away => "away",
        Stage::Coming { .. } => "coming",
        Stage::Open { .. } => "open",
    }
}

fn answer(app: &App<MockRuntime>, turn: u64, answer: Value) -> Value {
    let webview = app.get_webview_window(MAIN_WINDOW_LABEL).unwrap();
    let args = json!({ "turn": turn, "answer": answer });
    invoke(&webview, "answer_beside", args).expect("it never rejects")
}

#[test]
fn only_the_visit_that_was_asked_for_is_answered() {
    for (name, inner, turn, said, goes_on, then) in [
        (
            "laid out",
            asked(3, Some(borrowed())),
            3,
            json!({ "kind": "show" }),
            true,
            "open",
        ),
        (
            "an earlier visit's",
            asked(3, Some(borrowed())),
            2,
            json!({ "kind": "show" }),
            false,
            "coming",
        ),
        (
            "shown before it has a place",
            asked(3, None),
            3,
            json!({ "kind": "show" }),
            false,
            "coming",
        ),
        (
            "something unfinished",
            asked(3, None),
            3,
            json!({ "kind": "asIs" }),
            false,
            "away",
        ),
        (
            "over already",
            Inner {
                turn: 3,
                ..Inner::default()
            },
            3,
            json!({ "kind": "show" }),
            false,
            "away",
        ),
        // The mock has no display, so there is no place: the window comes as it is.
        (
            "nowhere to stand",
            asked(3, None),
            3,
            json!({ "kind": "place", "width": 320, "height": 480, "minWidth": 320, "minHeight": 460 }),
            false,
            "away",
        ),
    ] {
        let (app, told) = with(inner);
        assert_eq!(answer(&app, turn, said), json!(goes_on), "{name}");
        assert_eq!(stage(&app), then, "{name}");
        assert!(
            told.lock().unwrap().is_empty(),
            "{name}: the answer says it"
        );
    }
}

/// Dead, still loading, or swapped out: the click opens a window all the same.
#[test]
fn a_page_that_does_not_answer_leaves_an_ordinary_window() {
    for inner in [asked(3, None), asked(3, Some(borrowed()))] {
        let (app, told) = with(inner);
        give_up(app.handle(), 2);
        assert_eq!(stage(&app), "coming", "another visit's time is up");
        give_up(app.handle(), 3);
        assert_eq!(stage(&app), "away");
        let over = json!({ "turn": 3, "state": "over" });
        assert_eq!(*told.lock().unwrap(), [over], "it may be laid out by now");
    }
    let (app, _) = with(open(3));
    give_up(app.handle(), 3);
    assert_eq!(stage(&app), "open", "it came in time");
}

#[test]
fn each_way_it_ends_is_told_once_and_only_where_there_is_something_to_end() {
    type End = fn(&AppHandle<MockRuntime>);
    let ends: [(&str, End); 3] = [
        ("closed", |app| assert!(close(app))),
        ("opened from the menu", |app| end(app)),
        ("the page loads anew", |app| page_leaves(app)),
    ];
    for (name, ends) in ends {
        let (app, told) = with(open(7));
        ends(app.handle());
        assert_eq!(stage(&app), "away", "{name}");
        end(app.handle());
        assert!(!close(app.handle()));
        let over = json!({ "turn": 7, "state": "over" });
        assert_eq!(*told.lock().unwrap(), [over], "{name}");
    }
}

/// The page asked for that itself, so it is not told.
#[test]
fn leaving_compact_gives_the_frame_back_first() {
    let (app, told) = with(open(7));
    let webview = app.get_webview_window(MAIN_WINDOW_LABEL).unwrap();
    let leave = || invoke(&webview, "leave_beside", json!({})).unwrap();
    assert_eq!(leave(), json!(true));
    assert_eq!(leave(), json!(false));
    assert!(told.lock().unwrap().is_empty());
}

/// The interface size moves and sizes it too, with no button down.
#[test]
fn only_a_drag_makes_it_an_ordinary_window() {
    let own = || [Moved::To((1556, 540)), Moved::Sized((320, 480))];
    let other = || [Moved::To((900, 300)), Moved::Sized((400, 600))];
    for (name, moves, button_down, kept) in [
        ("put there", own(), false, false),
        ("pressed and not moved", own(), true, false),
        ("moved by the page", other(), false, false),
        ("dragged", other(), true, true),
    ] {
        for one in moves {
            let (app, told) = with(open(7));
            moved_with(app.handle(), one, button_down);
            assert_eq!(stage(&app), if kept { "away" } else { "open" }, "{name}");
            if kept {
                // The drag goes on.
                moved_with(app.handle(), Moved::To((901, 301)), true);
            }
            let news = json!({ "turn": 7, "state": "kept" });
            let said = if kept { vec![news] } else { vec![] };
            assert_eq!(*told.lock().unwrap(), said, "{name}");
        }
    }
}

/// Open for longer than a second click could still come, in an app that knows of the LEDs on screen.
fn open_a_while(leds_on_screen: bool) -> (App<MockRuntime>, Arc<Mutex<Vec<Value>>>) {
    let mut inner = open(7);
    if let Stage::Open { shown, .. } = &mut inner.stage {
        *shown -= native::double_click_time();
    }
    let (app, told) = with(inner);
    if leds_on_screen {
        app.state::<PreviewSessionState>().open_for_test(
            "DISPLAY1",
            "led-twin-overlay-1",
            "led-control-popup-1",
        );
    }
    (app, told)
}

#[test]
fn a_click_elsewhere_closes_it() {
    let (app, told) = open_a_while(false);
    lost_focus(app.handle());
    assert_eq!(stage(&app), "away");
    let over = json!({ "turn": 7, "state": "over" });
    assert_eq!(*told.lock().unwrap(), [over]);
}

/// The second press of a double click takes the focus too; nothing more is heard of it.
#[test]
fn a_focus_lost_as_it_came_closes_it_once_no_second_click_can_come() {
    let inner = open(7);
    let Stage::Open { shown, .. } = &inner.stage else {
        unreachable!("it is open");
    };
    let no_second_click = *shown + native::double_click_time();
    let (app, told) = with(inner);
    let just_before = no_second_click - Duration::from_millis(1);
    let again = loses_focus(app.handle(), just_before).expect("it is looked at again");
    assert_eq!(stage(&app), "open");
    assert!(told.lock().unwrap().is_empty());
    assert!(again >= no_second_click);
    assert!(closes(app.handle(), again));
    assert_eq!(stage(&app), "away");
    let over = json!({ "turn": 7, "state": "over" });
    assert_eq!(*told.lock().unwrap(), [over]);
}

/// Nothing is heard of the focus a second time, so it has to happen by itself.
#[test]
fn a_window_that_lost_the_focus_as_it_came_closes_by_itself() {
    let (app, _) = with(open(7));
    lost_focus(app.handle());
    wait_until("it was not looked at again", || stage(&app) == "away");
}

/// The focus went while the LEDs were on screen, and it cannot go a second time.
#[test]
fn it_closes_once_the_leds_it_stayed_open_for_are_off() {
    let (app, told) = open_a_while(true);
    assert!(!closes(app.handle(), Instant::now()));
    let preview = app.state::<PreviewSessionState>();
    crate::tray::follow_preview(app.handle(), preview.for_tray());
    assert_eq!(stage(&app), "open", "they are on");

    preview.close_for_test();
    crate::tray::follow_preview(app.handle(), preview.for_tray());
    assert_eq!(stage(&app), "away");
    let over = json!({ "turn": 7, "state": "over" });
    assert_eq!(*told.lock().unwrap(), [over]);
}

#[test]
fn what_is_said_is_in_the_contracts_words() {
    // A checkout on Windows may end its lines in CRLF.
    let contract = include_str!("../../../src/shared/contracts/shell.ts").replace("\r\n", "\n");
    let part = |from: &str, to: &str| {
        let (_, rest) = contract.split_once(from).unwrap();
        rest.split_once(to).unwrap().0
    };
    let news = part("export interface BesideNews", "\n}\n");
    for state in [BesideState::Asked, BesideState::Over, BesideState::Kept] {
        let word = serde_json::to_string(&state).unwrap();
        assert!(news.contains(&format!("| {word}")), "{word}");
    }
    let answers = part("export type BesideAnswer", "export const");
    for kind in ["asIs", "place", "show"] {
        assert!(answers.contains(&format!("kind: \"{kind}\"")), "{kind}");
    }
}

/// A real frame of the app's kind, put beside a corner of the screen and back. Hidden but for a moment in
/// which it covers the screen, so it is run by hand:
/// `cargo test --lib -- --ignored --nocapture a_real_window`
#[cfg(windows)]
#[test]
#[ignore = "opens a window over the desktop for a moment"]
fn a_real_window_is_back_to_the_pixel_after_a_visit() {
    use tauri::{PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

    let app = tauri::Builder::<tauri::Wry>::default()
        .any_thread()
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .expect("no app");
    let blank = WebviewUrl::External("about:blank".parse().unwrap());
    // In the build folder: this app has no name, so its profile would lie loose among the user's.
    let profile = std::env::current_exe()
        .expect("the test program")
        .with_file_name("beside-page");
    let window = WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, blank)
        .data_directory(profile)
        .inner_size(900.0, 620.0)
        .visible(false)
        .build()
        .expect("no window");
    window.set_decorations(false).unwrap();
    window
        .set_min_size(Some(LogicalSize::new(800.0, 560.0)))
        .unwrap();
    let handle = app.handle().clone();
    let driver = std::thread::spawn(move || {
        let on_main = |step: &'static str, does: fn(&WebviewWindow)| {
            let (done, wait) = std::sync::mpsc::channel();
            let window = window.clone();
            handle
                .run_on_main_thread(move || {
                    does(&window);
                    done.send(()).unwrap();
                })
                .unwrap();
            wait.recv_timeout(Duration::from_secs(10)).expect(step);
        };
        let rect = |window: &WebviewWindow| {
            (
                window.inner_position().unwrap(),
                window.inner_size().unwrap(),
            )
        };
        on_main("placed", |window| {
            window.set_size(PhysicalSize::new(1101, 703)).unwrap();
            window.set_position(PhysicalPosition::new(211, 97)).unwrap();
        });
        let own = rect(&window);

        for maximized in [false, true] {
            if maximized {
                on_main("maximized", |window| {
                    window.show().unwrap();
                    window.maximize().unwrap();
                    window.hide().unwrap();
                });
                assert!(window.is_maximized().unwrap());
            }
            on_main("a visit", |window| {
                let before = native::before(window).expect("its placement");
                window
                    .set_min_size(Some(LogicalSize::new(320.0, 460.0)))
                    .unwrap();
                native::place(window, (1000, 300), (400, 600));
                assert_eq!(
                    window.inner_position().unwrap(),
                    PhysicalPosition::new(1000, 300)
                );
                assert_eq!(window.inner_size().unwrap(), PhysicalSize::new(400, 600));
                assert!(!window.is_visible().unwrap());
                native::put_back(window, &before, false);
                assert!(!window.is_visible().unwrap());
            });
            println!("back at {:?}, maximized {maximized}", rect(&window));
            if !maximized {
                assert_eq!(rect(&window), own);
                continue;
            }
            on_main("shown again", |window| window.show().unwrap());
            println!("shown at {:?}", rect(&window));
            let screen = window.current_monitor().unwrap().unwrap();
            assert!(window.is_maximized().unwrap());
            let covers = window.inner_size().unwrap().width;
            assert_eq!(covers, screen.size().width, "it is as large as the screen");
            on_main("restored", |window| {
                window.unmaximize().unwrap();
                window.hide().unwrap();
            });
            assert_eq!(rect(&window), own, "and has its own size under that");
        }
        handle.exit(0);
    });
    app.run_return(|_, _| {});
    if let Err(panic) = driver.join() {
        std::panic::resume_unwind(panic);
    }
}
