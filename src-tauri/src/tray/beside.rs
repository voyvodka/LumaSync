//! A left click on the tray icon, on Windows: the compact window beside it, until the user clicks somewhere
//! else. It is the main window itself, borrowed: the page lays it out for compact, and everything about it is
//! put back once it closes, so nothing of the visit is saved. docs/architecture/ui-and-shell.md, "Compact
//! beside the tray icon". On the other systems nothing here is ever called for.

mod click;
#[cfg(windows)]
mod native;
#[cfg(not(windows))]
#[path = "beside/no_native.rs"]
mod native;
mod place;

use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{AppHandle, Emitter, EventTarget, LogicalSize, Manager, Runtime, WebviewWindow};

use self::click::{closes_for_lost_focus, looks_again_at, Act, Clicks, Heard, Window};
use self::place::{beside, floor_within, Rect, Screen};
use crate::commands::preview::PreviewSessionState;
use crate::commands::window_visibility::{
    a_button_is_down, hide_page_before_a_move, in_front, let_page_rest, refresh, wake_page,
};
use crate::events::SHELL_BESIDE_EVENT;
use crate::{bring_forward, MAIN_WINDOW_LABEL};

/// How long the page has to lay itself out before the window comes as it is. A page that is up needs some
/// tens of milliseconds, also after hours in the tray.
const PAGE_ANSWERS_WITHIN: Duration = Duration::from_secs(1);

/// `BesideNews` in `src/shared/contracts/shell.ts`.
#[derive(Clone, Copy, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BesideNews {
    turn: u64,
    state: BesideState,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BesideState {
    /// Lay out compact and answer.
    Asked,
    /// It is over, and the window is as it was before.
    Over,
    /// The user moved it: it stays as it is, an ordinary window.
    Kept,
}

/// `BesideAnswer` in `src/shared/contracts/shell.ts`. Sizes in logical pixels, the interface size included.
#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BesideAnswer {
    /// Something in the window is unfinished.
    AsIs,
    #[serde(rename_all = "camelCase")]
    Place {
        width: f64,
        height: f64,
        min_width: f64,
        min_height: f64,
    },
    Show,
}

/// The window beside the icon, and as it was before.
struct Borrowed {
    at: (i32, i32),
    inner: (u32, u32),
    before: Option<native::Before>,
}

#[derive(Default)]
enum Stage {
    #[default]
    Away,
    /// The page was asked. `Some` once it stands in its place, hidden.
    Coming {
        icon: Rect,
        borrowed: Option<Borrowed>,
    },
    Open {
        shown: Instant,
        borrowed: Borrowed,
    },
}

#[derive(Default)]
struct Inner {
    clicks: Clicks,
    /// Which visit this is: an answer to an earlier one counts for nothing.
    turn: u64,
    stage: Stage,
}

#[derive(Default)]
pub struct Beside {
    inner: Mutex<Inner>,
}

impl Beside {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

fn main_window<R: Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    app.get_webview_window(MAIN_WINDOW_LABEL)
}

/// The left button on the icon; `None` for anything else the icon tells.
fn heard(event: &TrayIconEvent) -> Option<(Heard, Rect)> {
    let (heard, rect) = match event {
        TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state,
            rect,
            ..
        } => {
            let heard = match button_state {
                MouseButtonState::Down => Heard::Down,
                MouseButtonState::Up => Heard::Up,
            };
            (heard, rect)
        }
        TrayIconEvent::DoubleClick {
            button: MouseButton::Left,
            rect,
            ..
        } => (Heard::Double, rect),
        _ => return None,
    };
    let at = rect.position.to_physical::<i32>(1.0);
    let size = rect.size.to_physical::<u32>(1.0);
    Some((heard, Rect::at((at.x, at.y), (size.width, size.height))))
}

/// On the main thread, as everything here.
pub(super) fn hear<R: Runtime>(app: &AppHandle<R>, event: &TrayIconEvent) {
    let (Some((heard, icon)), Some(state)) = (heard(event), app.try_state::<Beside>()) else {
        return;
    };
    let on_screen = main_window(app).is_some_and(|window| window.is_visible().unwrap_or(false));
    let act = {
        let mut inner = state.lock();
        let window = match inner.stage {
            Stage::Open { .. } => Window::Beside,
            Stage::Coming { .. } => Window::Coming,
            Stage::Away if on_screen => Window::Ordinary,
            Stage::Away => Window::Hidden,
        };
        let double_click = native::double_click_time();
        inner
            .clicks
            .hear(Instant::now(), heard, window, double_click)
    };
    match act {
        Act::Nothing => {}
        Act::OpenBeside => ask(app, &state, icon),
        Act::CloseBeside => {
            close(app);
        }
        Act::BringForward => bring_forward(app),
    }
}

fn ask<R: Runtime>(app: &AppHandle<R>, state: &Beside, icon: Rect) {
    let Some(window) = main_window(app) else {
        return;
    };
    let turn = {
        let mut inner = state.lock();
        inner.turn += 1;
        inner.stage = Stage::Coming {
            icon,
            borrowed: None,
        };
        inner.turn
    };
    // It lays itself out before anybody sees it.
    wake_page(&window);
    tell(app, turn, BesideState::Asked);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(PAGE_ANSWERS_WITHIN).await;
        let of = app.clone();
        let asked = app.run_on_main_thread(move || give_up(&of, turn));
        if let Err(error) = asked {
            log::warn!("[tray] the window was not opened: {error}");
        }
    });
}

/// The page is dead, not there yet or too slow: the window comes as "Open LumaSync" opens it.
fn give_up<R: Runtime>(app: &AppHandle<R>, turn: u64) {
    let state = app.state::<Beside>();
    let coming = {
        let inner = state.lock();
        inner.turn == turn && matches!(inner.stage, Stage::Coming { .. })
    };
    if coming {
        log::warn!("[tray] the page did not answer; opening the window as it was");
        crate::show_and_focus_settings(app);
    }
}

fn tell<R: Runtime>(app: &AppHandle<R>, turn: u64, state: BesideState) {
    let main = EventTarget::webview_window(MAIN_WINDOW_LABEL);
    let news = BesideNews { turn, state };
    if let Err(error) = app.emit_to(main, SHELL_BESIDE_EVENT, news) {
        log::warn!("[tray] the page did not hear {state:?}: {error}");
    }
}

/// What the page has to say to `BesideState::Asked`, first where it is to stand and then that it is laid
/// out. `false` where the visit is over: the page goes back to what it was. Sync, so on the main thread.
#[tauri::command]
pub fn answer_beside<R: Runtime>(app: AppHandle<R>, turn: u64, answer: BesideAnswer) -> bool {
    let (Some(state), Some(window)) = (app.try_state::<Beside>(), main_window(&app)) else {
        return false;
    };
    let mut inner = state.lock();
    if inner.turn != turn {
        return false;
    }
    let Stage::Coming { icon, borrowed } = &mut inner.stage else {
        return false;
    };
    match answer {
        BesideAnswer::AsIs => {
            inner.stage = Stage::Away;
            drop(inner);
            bring_forward(&app);
            false
        }
        BesideAnswer::Place {
            width,
            height,
            min_width,
            min_height,
        } => {
            let icon = *icon;
            drop(inner);
            let min = LogicalSize::new(min_width, min_height);
            let placed = borrow(&window, icon, (width, height), min);
            let mut inner = state.lock();
            match (&mut inner.stage, placed) {
                (Stage::Coming { borrowed, .. }, Some(placed)) => {
                    *borrowed = Some(placed);
                    true
                }
                _ => {
                    inner.stage = Stage::Away;
                    drop(inner);
                    bring_forward(&app);
                    false
                }
            }
        }
        BesideAnswer::Show => {
            let Some(borrowed) = borrowed.take() else {
                return false;
            };
            inner.stage = Stage::Open {
                shown: Instant::now(),
                borrowed,
            };
            drop(inner);
            bring_forward(&app);
            true
        }
    }
}

/// The display the icon is on, or the main one for an icon that is on none, as while it is hidden.
fn screen_of<R: Runtime>(window: &WebviewWindow<R>, icon: Rect) -> Option<Screen> {
    let screens: Vec<Screen> = window
        .available_monitors()
        .ok()?
        .iter()
        .map(|monitor| {
            let (at, size) = (monitor.position(), monitor.size());
            let work = monitor.work_area();
            Screen {
                whole: Rect::at((at.x, at.y), (size.width, size.height)),
                work: Rect::at(
                    (work.position.x, work.position.y),
                    (work.size.width, work.size.height),
                ),
                scale: monitor.scale_factor(),
            }
        })
        .collect();
    let holds = |screen: &&Screen| screen.whole.holds(icon.centre());
    screens.iter().find(holds).or(screens.first()).copied()
}

/// Puts the hidden window beside the icon at `size`, and keeps what it was.
fn borrow<R: Runtime>(
    window: &WebviewWindow<R>,
    icon: Rect,
    size: (f64, f64),
    min: LogicalSize<f64>,
) -> Option<Borrowed> {
    let screen = screen_of(window, icon)?;
    let flyout = native::flyout_over(icon.centre());
    let physical = |length: f64| (length * screen.scale).round() as u32;
    let size = (physical(size.0), physical(size.1));
    let (at, size) = beside(icon, flyout, &screen, size);
    let min = floor_within(min, size, screen.scale);

    let before = native::before(window);
    // First: a full window's floor would hold it at that size.
    for set in [
        window.set_min_size(Some(min)),
        window.set_maximizable(false),
    ] {
        if let Err(error) = set {
            log::warn!("[tray] the window kept its limits: {error}");
        }
    }
    let at = native::place(window, at, size);
    Some(Borrowed {
        at,
        inner: size,
        before,
    })
}

/// Closes the window beside the icon and puts it back as it was, hidden. `false` where there is none.
pub(crate) fn close<R: Runtime>(app: &AppHandle<R>) -> bool {
    let (Some(state), Some(window)) = (app.try_state::<Beside>(), main_window(app)) else {
        return false;
    };
    let (turn, borrowed) = {
        let mut inner = state.lock();
        if !matches!(inner.stage, Stage::Open { .. }) {
            return false;
        }
        let Stage::Open { borrowed, .. } = std::mem::take(&mut inner.stage) else {
            return false;
        };
        (inner.turn, borrowed)
    };
    if let Err(error) = hide_page_before_a_move(&window) {
        log::warn!("[tray] the window beside the icon did not close: {error}");
    }
    put_back(&window, borrowed, false);
    refresh(app);
    crate::app_light::page_leaves(app);
    tell(app, turn, BesideState::Over);
    true
}

/// The visit ends and the window goes on, as the ordinary one it was: something else opens it.
pub(crate) fn end<R: Runtime>(app: &AppHandle<R>) {
    if let Some(turn) = give_back(app) {
        tell(app, turn, BesideState::Over);
    }
}

fn give_back<R: Runtime>(app: &AppHandle<R>) -> Option<u64> {
    let (state, window) = (app.try_state::<Beside>()?, main_window(app)?);
    let (turn, stage) = {
        let mut inner = state.lock();
        (inner.turn, std::mem::take(&mut inner.stage))
    };
    match stage {
        Stage::Away => return None,
        Stage::Coming { borrowed, .. } => {
            if let Some(borrowed) = borrowed {
                put_back(&window, borrowed, false);
            }
            let_page_rest(&window);
        }
        Stage::Open { borrowed, .. } => put_back(&window, borrowed, true),
    }
    Some(turn)
}

fn put_back<R: Runtime>(window: &WebviewWindow<R>, borrowed: Borrowed, on_screen: bool) {
    if let Some(before) = borrowed.before {
        native::put_back(window, &before, on_screen);
    }
}

/// The page leaves compact, by the window button or a link: the window is put back before it grows. `false`
/// where it does not stand beside the icon any more.
#[tauri::command]
pub fn leave_beside<R: Runtime>(app: AppHandle<R>) -> bool {
    give_back(&app).is_some()
}

/// The main window lost the focus, by the window library's word, which also says so when the page takes it.
pub(crate) fn lost_focus<R: Runtime>(app: &AppHandle<R>) {
    if let Some(again) = loses_focus(app, Instant::now()) {
        looks_again(app, again);
    }
}

/// When to look at it again, where a focus lost at `now` does not close it.
fn loses_focus<R: Runtime>(app: &AppHandle<R>, now: Instant) -> Option<Instant> {
    if closes(app, now) {
        return None;
    }
    let state = app.try_state::<Beside>()?;
    let Stage::Open { shown, .. } = state.lock().stage else {
        return None;
    };
    Some(looks_again_at(now, shown, native::double_click_time()))
}

fn looks_again<R: Runtime>(app: &AppHandle<R>, again: Instant) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep_until(again.into()).await;
        let of = app.clone();
        let asked = app.run_on_main_thread(move || {
            closes(&of, Instant::now());
        });
        if let Err(error) = asked {
            log::warn!("[tray] the window beside the icon stays open: {error}");
        }
    });
}

fn closes<R: Runtime>(app: &AppHandle<R>, now: Instant) -> bool {
    let (Some(state), Some(window)) = (app.try_state::<Beside>(), main_window(app)) else {
        return false;
    };
    if in_front(&window) {
        return false;
    }
    let leds_on_screen = app
        .try_state::<PreviewSessionState>()
        .is_some_and(|preview| preview.is_on());
    {
        let mut inner = state.lock();
        let Stage::Open { shown, .. } = inner.stage else {
            return false;
        };
        if !closes_for_lost_focus(now, shown, native::double_click_time(), leds_on_screen) {
            return false;
        }
        inner.clicks.window_closed(now);
    }
    close(app)
}

/// The main window stands elsewhere or in another size. By the user's hand it is an ordinary window from
/// then on; the page moves it too, when the interface size changes.
pub(crate) fn moved<R: Runtime>(app: &AppHandle<R>, now: Moved) {
    moved_with(app, now, a_button_is_down());
}

fn moved_with<R: Runtime>(app: &AppHandle<R>, now: Moved, button_down: bool) {
    let Some(state) = app.try_state::<Beside>() else {
        return;
    };
    let turn = {
        let mut inner = state.lock();
        let Stage::Open { borrowed, .. } = &inner.stage else {
            return;
        };
        let as_placed = match now {
            Moved::To(at) => at == borrowed.at,
            Moved::Sized(size) => size == borrowed.inner,
        };
        if as_placed || !button_down {
            return;
        }
        inner.stage = Stage::Away;
        inner.turn
    };
    tell(app, turn, BesideState::Kept);
}

pub(crate) enum Moved {
    To((i32, i32)),
    Sized((u32, u32)),
}

/// The page is loading anew: what it was laid out for is gone, and the window with it.
pub(super) fn page_leaves<R: Runtime>(app: &AppHandle<R>) {
    if !close(app) {
        give_back(app);
    }
}

#[cfg(test)]
#[path = "beside_tests.rs"]
mod tests;
