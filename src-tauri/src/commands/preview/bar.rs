//! The bar on the lit screen: where it stands, and whether it is open or small.
//!
//! The page draws it and says how large that is (`fit_preview_bar`); everything
//! about the window is decided here, so the page needs no window permission and a
//! page that hangs changes nothing. Its place is kept per screen as a distance from
//! the nearest edge, saved only when the user drags it. The row of tiles stands on
//! that edge's side of the bar and the other rows open away from it, so the tiles
//! stay where they are; so does the small form's nearest corner.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Runtime, State, WebviewWindow};

use super::exclusion;
use super::session::{emit_session, PreviewSessionState};
use super::windows::LED_CONTROL_POPUP_LABEL_PREFIX;
use crate::commands::displays::DisplayInfoPayload;
use crate::commands::shell_state::{self, PersistedShellState};
use crate::commands::window_visibility::in_front;

/// `ShellState.ledPreviewBar` in `src/shared/contracts/shell.ts`: a place per display id.
const BAR_PLACES_KEY: &str = "ledPreviewBar";

/// The open bar's width and the height of its row of tiles, in the page's pixels.
/// The page measures itself; these stand in until it has.
const OPEN_SIZE: (f64, f64) = (774.0, 80.0);
const SMALL_SIZE: (f64, f64) = (170.0, 40.0);
/// Below the screen's top edge until the user drags it.
const DEFAULT_TOP: f64 = 32.0;
/// Clear of the twin's band of LEDs, which is 18 px deep.
const EDGE_GAP: f64 = 24.0;
/// How near the middle of the screen the bar's own has to be to count as centred.
const CENTRE_REACH: f64 = 24.0;
/// The part of the screen the strip reads along each edge. Where nothing can be
/// kept out of the capture the bar stays off it.
const READ_BAND: f64 = 0.06;

/// A drag has ended when the bar has not moved for this long and no button is down.
const DRAG_SETTLES_AFTER: Duration = Duration::from_millis(200);
/// Focus goes from one window of ours to the next with nothing in front in between.
const SHRINK_AFTER: Duration = Duration::from_millis(150);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BarSide {
    Left,
    Center,
    Right,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BarEdge {
    Top,
    Bottom,
}

/// `LedPreviewBarPlace` in `src/shared/contracts/shell.ts`: logical pixels from the
/// screen's edges.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LedPreviewBarPlace {
    pub side: BarSide,
    /// From `side`; 0 for `center`.
    pub x: f64,
    pub edge: BarEdge,
    /// From `edge`.
    pub y: f64,
}

impl Default for LedPreviewBarPlace {
    fn default() -> Self {
        Self {
            side: BarSide::Center,
            x: 0.0,
            edge: BarEdge::Top,
            y: DEFAULT_TOP,
        }
    }
}

/// `PreviewBar` in `src/shared/contracts/preview.ts`.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewBar {
    pub open: bool,
    pub opens_up: bool,
    pub side: BarSide,
    pub narrow: bool,
}

/// The bar of the open session.
#[derive(Clone, Copy, Debug)]
pub(super) struct Bar {
    pub open: bool,
    pub place: LedPreviewBarPlace,
    /// What the page measured, in its own pixels.
    size: Option<(f64, f64)>,
    /// Where it was put last, in the units the window reports its place in; a move
    /// from anywhere else is the user's.
    put_at: Option<(i32, i32)>,
    /// Counts the moves, so a wait begun by an earlier one ends in nothing.
    moves: u64,
    narrow: bool,
    /// The interface size the page is drawn at.
    zoom: f64,
}

/// A screen in logical pixels, and how much of each edge the bar keeps off.
#[derive(Clone, Copy, Debug)]
struct Screen {
    width: f64,
    height: f64,
    clear_x: f64,
    clear_y: f64,
}

impl Screen {
    fn of(display: &DisplayInfoPayload, can_hide_from_capture: bool) -> Self {
        let scale = scale_of(display);
        let (width, height) = (
            f64::from(display.width) / scale,
            f64::from(display.height) / scale,
        );
        let clear = |length: f64| {
            if can_hide_from_capture {
                EDGE_GAP
            } else {
                EDGE_GAP.max(length * READ_BAND)
            }
        };
        Self {
            width,
            height,
            clear_x: clear(width),
            clear_y: clear(height),
        }
    }
}

fn scale_of(display: &DisplayInfoPayload) -> f64 {
    if display.scale_factor.is_finite() && display.scale_factor > 0.0 {
        display.scale_factor
    } else {
        1.0
    }
}

/// `at` moved so that `length` of it fits between the margins; centred where it cannot.
fn fitted(at: f64, length: f64, of: f64, clear: f64) -> f64 {
    let last = of - clear - length;
    if last < clear {
        ((of - length) / 2.0).max(0.0)
    } else {
        at.clamp(clear, last)
    }
}

/// The bar's top left corner on the screen.
fn corner(place: LedPreviewBarPlace, (width, height): (f64, f64), screen: Screen) -> (f64, f64) {
    let x = match place.side {
        BarSide::Left => place.x,
        BarSide::Center => (screen.width - width) / 2.0,
        BarSide::Right => screen.width - width - place.x,
    };
    let y = match place.edge {
        BarEdge::Top => place.y,
        BarEdge::Bottom => screen.height - height - place.y,
    };
    (
        fitted(x, width, screen.width, screen.clear_x),
        fitted(y, height, screen.height, screen.clear_y),
    )
}

/// Where the user left it, by the edges it is nearest to.
fn place_left_at(
    (x, y): (f64, f64),
    (width, height): (f64, f64),
    screen: Screen,
) -> LedPreviewBarPlace {
    let x = fitted(x, width, screen.width, screen.clear_x);
    let y = fitted(y, height, screen.height, screen.clear_y);
    let off_centre = x + width / 2.0 - screen.width / 2.0;
    let (side, x) = if off_centre.abs() <= CENTRE_REACH {
        (BarSide::Center, 0.0)
    } else if off_centre < 0.0 {
        (BarSide::Left, x)
    } else {
        (BarSide::Right, screen.width - x - width)
    };
    let (edge, y) = if y + height / 2.0 <= screen.height / 2.0 {
        (BarEdge::Top, y)
    } else {
        (BarEdge::Bottom, screen.height - y - height)
    };
    LedPreviewBarPlace {
        side,
        x: x.round(),
        edge,
        y: y.round(),
    }
}

impl PersistedShellState {
    /// Where the bar was left on `display_id`; the usual place for one it never was moved on.
    pub(super) fn bar_place(&self, display_id: &str) -> LedPreviewBarPlace {
        self.preview_bar_places()
            .and_then(|places| places.get(display_id).cloned())
            .and_then(|place| serde_json::from_value::<LedPreviewBarPlace>(place).ok())
            .filter(|place| place.x.is_finite() && place.y.is_finite())
            .unwrap_or_default()
    }
}

fn zoom<R: Runtime>(app: &AppHandle<R>) -> f64 {
    shell_state::persisted(app).map_or(1.0, |state| state.ui_zoom())
}

/// What the bar takes from the settings. Kept in the session, so nothing on the main thread, and
/// nobody with the session's lock, waits for a settings write to reach the disk.
#[derive(Clone, Copy, Debug)]
pub(super) struct BarSettings {
    place: LedPreviewBarPlace,
    zoom: f64,
}

impl Default for BarSettings {
    fn default() -> Self {
        Self {
            place: LedPreviewBarPlace::default(),
            zoom: 1.0,
        }
    }
}

impl BarSettings {
    /// For a bar on `display_id`: where the user left it there.
    pub(super) fn of(saved: Option<&PersistedShellState>, display_id: &str) -> Self {
        saved.map_or_else(Self::default, |saved| Self {
            place: saved.bar_place(display_id),
            zoom: saved.ui_zoom(),
        })
    }

    /// For the session about to open on `display`.
    pub(super) async fn read_awaited<R: Runtime>(
        app: &AppHandle<R>,
        display: Option<&DisplayInfoPayload>,
    ) -> Self {
        let Some(id) = display.map(|display| display.id.clone()) else {
            return Self::default();
        };
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            Self::of(shell_state::persisted(&app).as_ref(), &id)
        })
        .await
        .unwrap_or_default()
    }
}

/// Too narrow for the seven tiles in one row at the chosen interface size.
fn is_narrow(display: &DisplayInfoPayload, zoom: f64) -> bool {
    let screen = Screen::of(display, exclusion::supported());
    OPEN_SIZE.0 * zoom > screen.width - 2.0 * screen.clear_x
}

impl Bar {
    pub(super) fn on(settings: BarSettings, display: &DisplayInfoPayload, open: bool) -> Self {
        Self {
            open,
            place: settings.place,
            size: None,
            put_at: None,
            moves: 0,
            narrow: is_narrow(display, settings.zoom),
            zoom: settings.zoom,
        }
    }

    #[cfg(test)]
    pub(super) fn for_test() -> Self {
        Self {
            open: true,
            place: LedPreviewBarPlace::default(),
            size: None,
            put_at: None,
            moves: 0,
            narrow: false,
            zoom: 1.0,
        }
    }

    /// The lit screen is another one now, or of another shape.
    pub(super) fn follow(
        &mut self,
        saved: Option<&PersistedShellState>,
        display: &DisplayInfoPayload,
        moved: bool,
    ) {
        if moved {
            self.place = BarSettings::of(saved, &display.id).place;
        }
        self.narrow = is_narrow(display, self.zoom);
    }

    fn set_zoom(&mut self, zoom: f64, display: &DisplayInfoPayload) {
        self.zoom = zoom;
        self.narrow = is_narrow(display, zoom);
    }

    pub(super) fn zoom(&self) -> f64 {
        self.zoom
    }

    pub(super) fn wire(&self) -> PreviewBar {
        PreviewBar {
            open: self.open,
            opens_up: self.place.edge == BarEdge::Bottom,
            side: self.place.side,
            narrow: self.narrow,
        }
    }

    /// Whether it changed. `size` goes with the form that had it.
    pub(super) fn set_open(&mut self, open: bool) -> bool {
        let changed = self.open != open;
        if changed && open {
            self.size = None;
        }
        self.open = open;
        changed
    }

    /// Moved by the user to `at`: which move this is. A pixel either way is the
    /// rounding between points and pixels.
    pub(super) fn moved_to(&mut self, at: (i32, i32)) -> Option<u64> {
        let put_there = self
            .put_at
            .is_some_and(|put| (put.0 - at.0).abs() <= 1 && (put.1 - at.1).abs() <= 1);
        if put_there {
            return None;
        }
        self.moves += 1;
        Some(self.moves)
    }

    fn frame(&self, display: &DisplayInfoPayload) -> Frame {
        let (width, height) = self.size();
        let size = (width * self.zoom, height * self.zoom);
        let screen = Screen::of(display, exclusion::supported());
        Frame::on(display, corner(self.place, size, screen), size)
    }

    /// For a window no session has yet.
    pub(super) fn put_on<R: Runtime>(
        &self,
        window: &WebviewWindow<R>,
        display: &DisplayInfoPayload,
    ) {
        self.frame(display).apply(window);
    }

    fn size(&self) -> (f64, f64) {
        self.size
            .unwrap_or(if self.open { OPEN_SIZE } else { SMALL_SIZE })
    }
}

/// Puts the window where the session's bar belongs. Main thread.
pub(super) fn put_in_place<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<PreviewSessionState>() else {
        return;
    };
    let Some((label, bar, display)) = state.bar_and_display() else {
        return;
    };
    let Some(window) = app.get_webview_window(&label) else {
        return;
    };
    let frame = bar.frame(&display);
    // Before the move: Windows tells of it from inside the call that makes it.
    state.with_bar(|bar| bar.put_at = Some(frame.at));
    frame.apply(&window);
}

/// `put_in_place` from any thread.
pub(super) fn put_in_place_later<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || put_in_place(&handle)) {
        log::warn!("[preview] the bar was not placed: {error}");
    }
}

/// Where the window goes, in the pixels it will report itself in, and in points for
/// the platforms that place by those.
struct Frame {
    at: (i32, i32),
    #[cfg_attr(not(windows), allow(dead_code))]
    size: (u32, u32),
    #[cfg_attr(windows, allow(dead_code))]
    logical: (LogicalPosition<f64>, LogicalSize<f64>),
}

impl Frame {
    fn on(display: &DisplayInfoPayload, (x, y): (f64, f64), (width, height): (f64, f64)) -> Self {
        let scale = scale_of(display);
        let physical = |v: f64| (v * scale).round();
        Self {
            at: (
                display.x + physical(x) as i32,
                display.y + physical(y) as i32,
            ),
            size: (physical(width) as u32, physical(height) as u32),
            logical: (
                LogicalPosition::new(
                    f64::from(display.x) / scale + x,
                    f64::from(display.y) / scale + y,
                ),
                LogicalSize::new(width, height),
            ),
        }
    }

    #[cfg(windows)]
    fn apply<R: Runtime>(&self, window: &WebviewWindow<R>) {
        crate::commands::window_visibility::place_in_one_step(window, self.at, self.size);
    }

    #[cfg(not(windows))]
    fn apply<R: Runtime>(&self, window: &WebviewWindow<R>) {
        let (position, size) = self.logical;
        if let Err(error) = window
            .set_size(size)
            .and_then(|()| window.set_position(position))
        {
            log::warn!("[preview] the bar was not placed: {error}");
        }
    }
}

/// The size the bar's window is built at, before its page has measured anything.
pub(super) fn first_size(open: bool) -> LogicalSize<f64> {
    let (width, height) = if open { OPEN_SIZE } else { SMALL_SIZE };
    LogicalSize::new(width, height)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FitPreviewBarPayload {
    pub width: f64,
    pub height: f64,
}

/// The page drew the bar at another size: the window takes it, from the corner it
/// stands on. A size no bar has is refused, not drawn.
#[tauri::command]
pub fn fit_preview_bar<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, PreviewSessionState>,
    payload: FitPreviewBarPayload,
) -> Result<(), String> {
    let fits = |length: f64| length.is_finite() && (1.0..=2000.0).contains(&length);
    if !fits(payload.width) || !fits(payload.height) {
        return Err(format!(
            "PREVIEW_BAR_SIZE_INVALID: {}x{}",
            payload.width, payload.height
        ));
    }
    let size = (payload.width.ceil(), payload.height.ceil());
    let changed = state.with_bar(|bar| bar.size.replace(size) != Some(size));
    if changed == Some(true) {
        put_in_place_later(&app);
    }
    Ok(())
}

/// The small bar was pressed. The window's focus alone does not say so: a drag of the
/// small bar takes it too, and must not open it on the way.
#[tauri::command]
pub fn expand_preview_bar<R: Runtime>(app: AppHandle<R>) {
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || set_open(&handle, true)) {
        log::warn!("[preview] the bar did not open: {error}");
    }
}

/// A window of ours came to the front or left it. The main window there opens the
/// bar; with another program there it is small, unless a scene plays. The bar's own
/// window changes nothing: it is small or open as it was pressed.
pub fn follow_front<R: Runtime>(app: &AppHandle<R>) {
    let is_on = app
        .try_state::<PreviewSessionState>()
        .is_some_and(|state| state.bar_and_display().is_some());
    if !is_on || follow_front_now(app) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SHRINK_AFTER).await;
        let handle = app.clone();
        let asked = app.run_on_main_thread(move || {
            if !follow_front_now(&handle) {
                set_open(&handle, false);
            }
        });
        if let Err(error) = asked {
            log::warn!("[preview] the bar did not shrink: {error}");
        }
    });
}

/// `false` when neither window of ours is in front.
fn follow_front_now<R: Runtime>(app: &AppHandle<R>) -> bool {
    if main_in_front(app) {
        set_open(app, true);
        return true;
    }
    app.try_state::<PreviewSessionState>()
        .and_then(|state| state.bar_and_display())
        .and_then(|(label, ..)| app.get_webview_window(&label))
        .is_some_and(|bar| in_front(&bar))
}

/// `follow_front` from any thread.
pub(super) fn follow_front_later<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || follow_front(&handle)) {
        log::warn!("[preview] the bar did not follow the window in front: {error}");
    }
}

/// The tray's own window, which has the focus while its menu is open and for a
/// moment after, is not it.
pub(super) fn main_in_front<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.get_webview_window(crate::MAIN_WINDOW_LABEL)
        .is_some_and(|main| in_front(&main))
}

fn set_open<R: Runtime>(app: &AppHandle<R>, open: bool) {
    let changed = app
        .try_state::<PreviewSessionState>()
        .is_some_and(|state| state.set_bar_open(open));
    if !changed {
        return;
    }
    // It grows ahead of its page, which has nowhere to draw otherwise, and shrinks
    // behind it, once the page has drawn the small form and measured it.
    if open {
        put_in_place(app);
    }
    emit_session(app);
}

/// The interface size changed: the page draws at it, and the window with it. Two quick changes run
/// side by side, so each looks again after it has set its own.
pub(super) fn follow_zoom<R: Runtime>(app: &AppHandle<R>) {
    let mut set = zoom(app);
    loop {
        apply_zoom(app, set);
        let now = zoom(app);
        if now == set {
            return;
        }
        set = now;
    }
}

/// A change made while the session opened found no bar to tell.
pub(super) fn catch_up_with_zoom<R: Runtime>(app: &AppHandle<R>) {
    let drawn_at = app
        .try_state::<PreviewSessionState>()
        .and_then(|state| state.with_bar(|bar| bar.zoom));
    if drawn_at.is_some_and(|drawn_at| drawn_at != zoom(app)) {
        follow_zoom(app);
    }
}

fn apply_zoom<R: Runtime>(app: &AppHandle<R>, zoom: f64) {
    let Some(state) = app.try_state::<PreviewSessionState>() else {
        return;
    };
    let windows = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| label.starts_with(LED_CONTROL_POPUP_LABEL_PREFIX));
    for (_, window) in windows {
        if let Err(error) = window.set_zoom(zoom) {
            log::warn!("[ui-zoom] the preview's bar was not zoomed: {error}");
        }
    }
    let Some((.., display)) = state.bar_and_display() else {
        return;
    };
    state.with_bar(|bar| bar.set_zoom(zoom, &display));
    put_in_place_later(app);
    emit_session(app);
}

/// The bar's window is somewhere else. Not where it was put, the user drags it: once
/// it rests there, the place is kept for this screen and the bar pushed back inside.
pub fn note_moved<R: Runtime>(app: &AppHandle<R>, label: &str, at: (i32, i32)) {
    let Some(turn) = app
        .try_state::<PreviewSessionState>()
        .and_then(|state| state.note_bar_moved(label, at))
    else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(DRAG_SETTLES_AFTER).await;
            let current = app
                .try_state::<PreviewSessionState>()
                .and_then(|state| state.with_bar(|bar| bar.moves));
            if current != Some(turn) {
                return;
            }
            if !crate::commands::window_visibility::a_button_is_down() {
                break;
            }
        }
        let handle = app.clone();
        let asked = app.run_on_main_thread(move || settle(&handle));
        if let Err(error) = asked {
            log::warn!("[preview] the bar's place was not kept: {error}");
        }
    });
}

/// Main thread. The write is not: it syncs files.
fn settle<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<PreviewSessionState>() else {
        return;
    };
    let Some((label, _, display)) = state.bar_and_display() else {
        return;
    };
    let Some(window) = app.get_webview_window(&label) else {
        return;
    };
    let (Ok(at), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return;
    };
    let scale = scale_of(&display);
    let logical = |v: f64| v / scale;
    let place = place_left_at(
        (
            logical(f64::from(at.x - display.x)),
            logical(f64::from(at.y - display.y)),
        ),
        (
            logical(f64::from(size.width)),
            logical(f64::from(size.height)),
        ),
        Screen::of(&display, exclusion::supported()),
    );
    state.with_bar(|bar| bar.place = place);
    put_in_place(app);
    // The rows open the other way in the other half of the screen.
    emit_session(app);
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || save_place(&app, &display.id, place));
}

fn save_place<R: Runtime>(app: &AppHandle<R>, display_id: &str, place: LedPreviewBarPlace) {
    let Ok(value) = serde_json::to_value(place) else {
        return;
    };
    let written = shell_state::update_from_rust(app, |state| {
        let places = state
            .entry(BAR_PLACES_KEY)
            .or_insert_with(|| Value::Object(Map::new()));
        if !places.is_object() {
            *places = Value::Object(Map::new());
        }
        if let Value::Object(places) = places {
            places.insert(display_id.to_string(), value);
        }
        true
    });
    if let Err(error) = written {
        log::warn!("[preview] the bar's place was not saved: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HD: Screen = Screen {
        width: 1920.0,
        height: 1080.0,
        clear_x: EDGE_GAP,
        clear_y: EDGE_GAP,
    };
    const TILES: (f64, f64) = (774.0, 80.0);
    const TALLEST: (f64, f64) = (774.0, 186.0);
    const SMALL: (f64, f64) = (170.0, 40.0);

    fn display(width: u32, height: u32, scale_factor: f64) -> DisplayInfoPayload {
        DisplayInfoPayload {
            id: "tv".into(),
            label: String::new(),
            built_in: false,
            width,
            height,
            x: 0,
            y: 0,
            scale_factor,
            is_primary: true,
        }
    }

    #[test]
    fn it_stands_in_the_middle_under_the_top_edge_until_it_is_dragged() {
        let place = LedPreviewBarPlace::default();
        assert_eq!(corner(place, TILES, HD), (573.0, 32.0));
        assert_eq!(corner(place, SMALL, HD), (875.0, 32.0));
    }

    /// The tiles are at the side of the bar that does not move.
    #[test]
    fn the_rows_open_away_from_the_edge_it_stands_on() {
        let low = place_left_at((1100.0, 960.0), TILES, HD);
        assert_eq!(low.edge, BarEdge::Bottom);
        let bottom_of = |size: (f64, f64)| corner(low, size, HD).1 + size.1;
        assert_eq!(bottom_of(TILES), 1040.0);
        assert_eq!(bottom_of(TALLEST), 1040.0);
        assert_eq!(corner(low, TILES, HD).0, corner(low, TALLEST, HD).0);

        let high = place_left_at((1100.0, 100.0), TILES, HD);
        assert_eq!(high.edge, BarEdge::Top);
        assert_eq!(corner(high, TALLEST, HD).1, 100.0);
    }

    #[test]
    fn the_small_form_keeps_the_bars_nearest_corner() {
        let place = place_left_at((1100.0, 960.0), TILES, HD);
        assert_eq!((place.side, place.x), (BarSide::Right, 46.0));
        let (x, y) = corner(place, SMALL, HD);
        assert_eq!((x + SMALL.0, y + SMALL.1), (1874.0, 1040.0));

        let left = place_left_at((60.0, 100.0), SMALL, HD);
        assert_eq!(left.side, BarSide::Left);
        assert_eq!(corner(left, TILES, HD), (60.0, 100.0));
    }

    #[test]
    fn near_the_middle_it_is_centred() {
        assert_eq!(
            place_left_at((573.0 + 20.0, 32.0), TILES, HD),
            LedPreviewBarPlace::default()
        );
    }

    /// The whole of it, its × included, and off the LEDs at the edge.
    #[test]
    fn it_is_pushed_back_inside_the_screen() {
        let place = place_left_at((1700.0, 1060.0), TILES, HD);
        let (x, y) = corner(place, TILES, HD);
        assert_eq!((x + TILES.0, y + TILES.1), (1896.0, 1056.0));
        let (x, y) = corner(place_left_at((-300.0, -90.0), TILES, HD), TILES, HD);
        assert_eq!((x, y), (24.0, 24.0));
        // Left there small, open it still fits.
        let place = place_left_at((1000.0, 500.0), SMALL, HD);
        let (x, _) = corner(place, TILES, HD);
        assert!(x >= 24.0 && x + TILES.0 <= 1896.0, "{x}");
    }

    #[test]
    fn a_screen_it_does_not_fit_on_shows_its_start() {
        let tiny = Screen { width: 700.0, ..HD };
        assert_eq!(corner(LedPreviewBarPlace::default(), TILES, tiny).0, 0.0);
    }

    /// Where nothing is kept out of the capture the strip would light from the bar.
    #[test]
    fn it_stays_off_the_band_the_strip_reads_where_it_would_be_seen() {
        let seen = Screen::of(&display(3840, 2160, 2.0), false);
        assert_eq!((seen.width, seen.height), (1920.0, 1080.0));
        let (_, y) = corner(LedPreviewBarPlace::default(), TILES, seen);
        assert_eq!(y, 1080.0 * READ_BAND);
        let (x, _) = corner(place_left_at((0.0, 400.0), TILES, seen), TILES, seen);
        assert_eq!(x, 1920.0 * READ_BAND);
        let hidden = Screen::of(&display(3840, 2160, 2.0), true);
        assert_eq!(hidden.clear_y, EDGE_GAP);
    }

    #[test]
    fn it_is_narrow_only_where_seven_tiles_do_not_fit() {
        assert!(!is_narrow(&display(1920, 1080, 1.0), 1.25));
        assert!(is_narrow(&display(1920, 1080, 2.0), 1.25));
        assert!(!is_narrow(&display(1920, 1080, 2.0), 1.0));
    }

    #[test]
    fn a_place_is_kept_for_each_screen_and_a_broken_one_reads_as_the_usual() {
        let state = PersistedShellState::from_file_json(
            r#"{ "shell-state": { "ledPreviewBar": {
                "tv": { "side": "right", "x": 46, "edge": "bottom", "y": 40 },
                "desk": { "side": "nowhere" } } } }"#,
        )
        .unwrap();
        let tv = state.bar_place("tv");
        assert_eq!(
            (tv.side, tv.edge, tv.y),
            (BarSide::Right, BarEdge::Bottom, 40.0)
        );
        assert_eq!(state.bar_place("desk"), LedPreviewBarPlace::default());
        assert_eq!(state.bar_place("beamer"), LedPreviewBarPlace::default());
    }

    #[test]
    fn saving_one_screens_place_leaves_the_others() {
        let app = tauri::test::mock_app();
        app.manage(shell_state::ShellStateStore::in_memory());
        let seeded = serde_json::json!({
            "ledPreviewBar": { "desk": { "side": "left", "x": 30, "edge": "top", "y": 30 } }
        });
        shell_state::patch_from_rust(app.handle(), seeded.as_object().unwrap().clone()).unwrap();
        let place = LedPreviewBarPlace {
            side: BarSide::Right,
            x: 46.0,
            edge: BarEdge::Bottom,
            y: 40.0,
        };
        save_place(app.handle(), "tv", place);
        let state = shell_state::persisted(app.handle()).unwrap();
        assert_eq!(state.bar_place("tv"), place);
        assert_eq!(state.bar_place("desk").side, BarSide::Left);
    }

    /// A settings write is on its way to the disk for as long as `during` runs, on its own thread; it
    /// has to be done before that write is.
    fn beside_a_slow_settings_write(
        app: &tauri::App<tauri::test::MockRuntime>,
        during: impl FnOnce(&AppHandle<tauri::test::MockRuntime>) + Send + 'static,
    ) {
        use std::sync::mpsc::channel;
        let (writing, written) = channel();
        let (finish, finished) = channel::<()>();
        let handle = app.handle().clone();
        let write = std::thread::spawn(move || {
            shell_state::update_from_rust(&handle, |_| {
                writing.send(()).unwrap();
                let _ = finished.recv();
                false
            })
        });
        written.recv().unwrap();
        let (done, answered) = channel();
        let handle = app.handle().clone();
        let beside = std::thread::spawn(move || {
            during(&handle);
            done.send(()).unwrap();
        });
        let in_time = answered.recv_timeout(crate::test_wait::FAR_OFF / 2).is_ok();
        finish.send(()).unwrap();
        write.join().unwrap().unwrap();
        beside.join().unwrap();
        assert!(in_time, "it waited for the settings write");
    }

    fn previewing() -> tauri::App<tauri::test::MockRuntime> {
        let app = tauri::test::mock_app();
        app.manage(shell_state::ShellStateStore::in_memory());
        app.manage(PreviewSessionState::default());
        tauri::WebviewWindowBuilder::new(&app, "led-control-popup-1", Default::default())
            .build()
            .expect("the bar");
        app.state::<PreviewSessionState>().open_for_test(
            "tv",
            "led-twin-overlay-1",
            "led-control-popup-1",
        );
        app
    }

    /// Both run on the main thread, which then answers nobody.
    #[test]
    fn the_bar_opens_and_is_placed_without_waiting_for_a_settings_write() {
        let app = previewing();
        let state = app.state::<PreviewSessionState>();
        state.with_bar(|bar| bar.open = false);
        beside_a_slow_settings_write(&app, |app| {
            expand_preview_bar(app.clone());
            put_in_place(app);
        });
        assert_eq!(state.with_bar(|bar| bar.open), Some(true));
    }

    /// The main thread takes the session's lock whenever the session is told.
    #[test]
    fn a_change_of_the_displays_reads_the_settings_with_the_session_free() {
        use crate::commands::displays::{
            CaptureDisplayState, CaptureDisplayStatus, DisplaySnapshot,
        };
        let app = previewing();
        beside_a_slow_settings_write(&app, |app| {
            let handle = app.clone();
            let settings = app.state::<shell_state::ShellStateStore>();
            let before = settings.came();
            std::thread::spawn(move || {
                let seen = DisplaySnapshot {
                    revision: 1,
                    displays: vec![display(1280, 720, 1.0)],
                    capture: CaptureDisplayStatus {
                        state: CaptureDisplayState::Chosen,
                        display_id: Some("tv".into()),
                        name: None,
                        width: None,
                        height: None,
                    },
                    save_failed: false,
                };
                crate::commands::preview::follow_displays(&handle, &seen);
            });
            crate::test_wait::wait_until("it asks for the settings", || settings.came() > before);
            let _ = app.state::<PreviewSessionState>().listeners_and_session();
        });
    }

    /// Its own moves are not the user's, or every placement would be saved as one.
    #[test]
    fn only_a_move_from_where_it_was_put_is_a_drag() {
        let mut bar = Bar::for_test();
        bar.put_at = Some((573, 32));
        assert_eq!(bar.moved_to((573, 32)), None);
        assert_eq!(bar.moved_to((574, 31)), None);
        assert_eq!(bar.moved_to((600, 40)), Some(1));
        assert_eq!(bar.moved_to((610, 44)), Some(2));
    }

    #[test]
    fn it_grows_to_the_open_size_before_its_page_has_drawn_it() {
        let mut bar = Bar::for_test();
        bar.open = false;
        bar.size = Some(SMALL);
        assert!(bar.set_open(true));
        assert_eq!(bar.size(), OPEN_SIZE);
        assert!(!bar.set_open(true));
        bar.size = Some(TALLEST);
        assert!(bar.set_open(false));
        assert_eq!(
            bar.size(),
            TALLEST,
            "until the page has drawn the small one"
        );
    }
}
