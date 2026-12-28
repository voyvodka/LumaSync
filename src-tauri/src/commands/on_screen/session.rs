//! "Set on screen": one session, opened by a press, that has the lights for as long as it is open and gives
//! them back. The state, its commands and its end; every way out goes through `end_session`.
//!
//! Ambilight runs for the session as it runs for the user (`scene`), on the picture that is on the screen, or
//! on one of the app's own under the overlay.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, State};

use super::colours::ColourFeed;
use super::exclusion;
use super::scene::{self, SceneKind, TestScene};
use super::strip::FoundStrip;
use super::windows::{build_overlay, is_on_screen_window, next_overlay_label, reuse_on_display};
use crate::commands::displays::{light_display_off_main, DisplayInfoPayload, DisplaySnapshot};
use crate::commands::hue::hue_config::room_sampling_for;
use crate::commands::light_areas::LightAreaAsk;
use crate::commands::lighting_mode::borrowed::{Content, LampGate};
use crate::commands::lighting_mode::later;
use crate::commands::lighting_mode::stretch_test::end_stretch;
use crate::commands::main_thread::on_main;
use crate::commands::overlay_window::place_on_display;
use crate::commands::room_affinity::room_geometry_rejection;
use crate::commands::shell_state;
use crate::commands::status::CommandStatus;
use crate::commands::window_visibility::{
    hide_page_over_others, in_front, refresh, show_page_where_it_was,
};
use crate::events::ON_SCREEN_SESSION_EVENT;
use crate::models::room_map::HueLookAt;
use crate::tray::Picture;

const ON_SCREEN_OPENED: &str = "ON_SCREEN_OPENED";
const ON_SCREEN_CLOSED: &str = "ON_SCREEN_CLOSED";
pub(super) const ON_SCREEN_NOT_OPEN: &str = "ON_SCREEN_NOT_OPEN";
pub(super) const ON_SCREEN_UPDATED: &str = "ON_SCREEN_UPDATED";
const ON_SCREEN_NO_LIGHT: &str = "ON_SCREEN_NO_LIGHT";
const ON_SCREEN_NO_GEOMETRY: &str = "ON_SCREEN_NO_GEOMETRY";
pub(super) const ON_SCREEN_DISPLAY_NOT_FOUND: &str = "ON_SCREEN_DISPLAY_NOT_FOUND";
const ON_SCREEN_UNSUPPORTED: &str = "ON_SCREEN_UNSUPPORTED";
pub(super) const ON_SCREEN_OPEN_FAILED: &str = "ON_SCREEN_OPEN_FAILED";
const ON_SCREEN_CLOSE_FAILED: &str = "ON_SCREEN_CLOSE_FAILED";

/// Nobody has picked, dragged or pressed a key for this long, and the session ends by itself.
const UNTOUCHED: Duration = Duration::from_secs(60);
/// The pictures are only watched.
const UNTOUCHED_SCENES: Duration = Duration::from_secs(15 * 60);
/// Who sets up a strip gets up to look behind the screen.
const UNTOUCHED_STRIP: Duration = Duration::from_secs(5 * 60);
/// A page that has not asked for its session by then is a dead one, over the whole screen.
const PAGE_SILENT: Duration = Duration::from_secs(10);
/// The focus is nobody's for a moment while it goes from one window to the next.
const FOCUS_MOVES: Duration = Duration::from_millis(250);

/// `ON_SCREEN_END` in `src/shared/contracts/onScreen.ts`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EndedBy {
    Done,
    Untouched,
    ModeChosen,
    DisplayGone,
    HueLost,
    OtherProgram,
    LedSetup,
    Away,
    Failed,
}

/// A lamp of the area, as the page that opened the session names it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnScreenLamp {
    pub name: String,
    pub channel_ids: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    tag = "show",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Shown {
    /// One lamp's part of the picture, to be moved.
    Area {
        area_id: String,
        channel_id: u8,
        lamps: Vec<OnScreenLamp>,
        lights: Vec<LightAreaAsk>,
        /// The app's own colour picture lies under the overlay.
        picture: bool,
    },
    /// A flashing picture, to see how late the lights are.
    Delay,
    /// The app's own pictures, to see what the lights make of them.
    Scenes,
    /// A strip that is set up by pressing where its LEDs are. Nothing plays: single LEDs of it are lit
    /// (`stretch_test`).
    Strip {
        /// `None` for one that is connected and not saved.
        strip_id: Option<String>,
        /// How many LEDs it has, where that is known.
        leds: Option<u16>,
    },
}

impl Shown {
    /// The lamp being set is one of another brand, which needs no Hue.
    fn sets_another(&self) -> bool {
        matches!(self, Self::Area { channel_id, lights, .. }
            if lights.iter().any(|light| light.channel_id == *channel_id && light.light_id.is_some()))
    }

    fn sets_hue(&self) -> bool {
        matches!(self, Self::Area { .. }) && !self.sets_another()
    }
}

/// `OnScreenSession` in `src/shared/contracts/onScreen.ts`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OnScreenSession {
    Closed {
        ended_by: Option<EndedBy>,
        /// What the setup of a strip came to, until the next session.
        #[serde(skip_serializing_if = "Option::is_none")]
        found: Option<FoundStrip>,
    },
    Open {
        display_id: String,
        /// The lights are still on their way.
        starting: bool,
        content: Content,
        /// Of the app's own pictures the one that was chosen last.
        test_scene: TestScene,
        #[serde(flatten)]
        shown: Shown,
    },
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnScreenResult {
    pub session: OnScreenSession,
    pub status: CommandStatus,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(
    tag = "show",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OpenOnScreenPayload {
    Area {
        area_id: String,
        channel_id: u8,
        lamps: Vec<OnScreenLamp>,
        lights: Vec<LightAreaAsk>,
    },
    Delay,
    /// With none named, the one that was chosen last.
    Scenes {
        #[serde(default)]
        scene: Option<TestScene>,
    },
    Strip {
        strip_id: Option<String>,
        leds: Option<u16>,
    },
}

/// The strip that is set up in the open session.
pub(super) struct StripAsked {
    pub number: u64,
    pub strip_id: Option<String>,
    pub leds: Option<u16>,
}

struct OpenSession {
    /// Never given to a second session, so what ends late ends its own.
    number: u64,
    /// The lit screen, as it was last seen.
    display: DisplayInfoPayload,
    label: String,
    shown: Shown,
    content: Content,
    /// The app's window stood on that screen and is out of the way.
    main_hidden: bool,
    /// The window of the app's own picture, from its build until it is let go.
    scene_label: Option<String>,
    /// The scene has its place on the screen, which the user's own picture needs no window for.
    scene_up: bool,
    /// What plays once Ambilight runs for it.
    scene: Option<SceneKind>,
    /// One was pressed and does not play yet.
    scene_starting: bool,
    touched: Instant,
    opened: Instant,
    page_asked: bool,
    /// The bridge's stream has been up for it. While it is opened its health says that there is none.
    hue_came_up: bool,
    /// The overlay had the focus, so that losing it says something.
    had_focus: bool,
    /// An LED of the strip that is set up is lit, so that a test that is over says something.
    strip_lit: bool,
}

/// What a scene start needs from the open session.
pub(super) struct SceneTarget {
    pub display: DisplayInfoPayload,
    pub scene_label: Option<String>,
    /// The window the scene must stay under.
    pub over_scene: String,
}

impl OpenSession {
    fn wire(&self, test_scene: TestScene) -> OnScreenSession {
        let mut shown = self.shown.clone();
        if let Shown::Area { picture, .. } = &mut shown {
            *picture = self.scene == Some(SceneKind::Colour);
        }
        OnScreenSession::Open {
            display_id: self.display.id.clone(),
            starting: self.scene_starting,
            content: self.content,
            test_scene,
            shown,
        }
    }
}

#[derive(Default)]
struct Inner {
    open: Option<OpenSession>,
    opening: bool,
    /// An end that came while the open was under way.
    close_requested: Option<EndedBy>,
    ended_by: Option<EndedBy>,
    found: Option<FoundStrip>,
    sessions: u64,
    /// The last session's overlay, hidden for the next one to reuse.
    idle: Option<String>,
    /// The last scene's window, hidden for the next scene to reuse.
    idle_scene: Option<String>,
    /// Counts the presses that start or end a scene: the last one wins, also over a
    /// start that is still waiting for its lights.
    scene_presses: u64,
    /// The last of them that started one, and the last that ended one.
    scene_start: u64,
    scene_end: u64,
    /// Where the open session has lights look, by channel, `None` for where they look by themselves. Over the
    /// saved room until the session is over.
    looks: BTreeMap<u8, Option<HueLookAt>>,
    /// Kept from one session to the next.
    test_scene: TestScene,
    /// How long the lights are held back while that is tried, for as long as the session.
    held_back: Option<u16>,
    /// Somebody waits for the lights to have them follow what is dragged, and reads the newest once they are free.
    follow_waits: bool,
}

impl Inner {
    fn wire(&self) -> OnScreenSession {
        self.open.as_ref().map_or(
            OnScreenSession::Closed {
                ended_by: self.ended_by,
                found: self.found.clone(),
            },
            |open| open.wire(self.test_scene),
        )
    }

    /// A press that ends every scene before it. One on its way hears of it at its next step; the
    /// window goes with the press, or the next scene would find it here and play in it.
    fn end_scene(&mut self) -> EndedScene {
        self.scene_presses += 1;
        self.scene_end = self.scene_presses;
        self.let_scene_go(self.scene_presses)
    }

    fn has_scene(&self) -> bool {
        self.open
            .as_ref()
            .is_some_and(|open| open.scene_starting || open.scene_up)
    }

    fn let_scene_go(&mut self, press: u64) -> EndedScene {
        let Some(open) = self.open.as_mut() else {
            return EndedScene {
                press,
                window: None,
                session: None,
            };
        };
        open.scene = None;
        open.scene_starting = false;
        open.scene_up = false;
        EndedScene {
            press,
            window: open.scene_label.take(),
            session: Some(open.number),
        }
    }
}

/// What a press that ended a scene leaves to do, away from the lock.
pub(super) struct EndedScene {
    pub press: u64,
    /// The scene's window, to be taken off the screen.
    pub window: Option<String>,
    /// The session it played for, which is over with it.
    pub session: Option<u64>,
}

/// What `set_scene` found.
pub(super) enum SceneSet {
    Playing(OnScreenSession),
    /// A mode change took the lights and the window before the scene was
    /// recorded; the lights are the user's.
    Superseded,
    Closed,
}

/// What an open session does about a change of the displays.
enum Followed {
    /// The same display, maybe of another shape: these windows with it.
    Stays(Vec<String>, DisplayInfoPayload),
    /// The light comes from another one, or from none.
    Ends,
}

/// Tauri-managed. `lamp_gate` lives outside the mutex so the worker's per-frame gate reads it without the
/// lock; it means the overlay has asked for the lamps' colours, not merely that it exists.
#[derive(Default)]
pub struct OnScreenState {
    inner: Mutex<Inner>,
    lamp_gate: Arc<LampGate>,
    pub(super) feed: ColourFeed,
    /// Held while a scene's window is built.
    pub(super) scene_build: tokio::sync::Mutex<()>,
}

impl OnScreenState {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The gate each worker reads per frame: with it off the worker makes no colours for the overlay.
    pub fn lamp_gate(&self) -> Arc<LampGate> {
        Arc::clone(&self.lamp_gate)
    }

    pub(crate) fn session(&self) -> OnScreenSession {
        self.lock().wire()
    }

    /// Our windows that hear the session, and the session.
    fn listeners_and_session(&self) -> (Vec<String>, OnScreenSession) {
        let inner = self.lock();
        let open = inner.open.as_ref();
        let labels = open.map(|open| {
            let scene = open.scene_label.clone();
            std::iter::once(open.label.clone()).chain(scene).collect()
        });
        (labels.unwrap_or_default(), inner.wire())
    }

    /// Open, or on its way.
    pub(crate) fn is_on(&self) -> bool {
        let inner = self.lock();
        inner.open.is_some() || inner.opening
    }

    pub(crate) fn picture(&self) -> Picture {
        let inner = self.lock();
        match inner.open.as_ref() {
            Some(open) if open.scene.is_some() => Picture::Plays,
            Some(_) if inner.has_scene() => Picture::Coming,
            _ => Picture::None,
        }
    }

    fn number(&self) -> Option<u64> {
        self.lock().open.as_ref().map(|open| open.number)
    }

    /// Something was picked, moved or typed. `false` with no session open.
    pub(super) fn touch(&self) -> bool {
        self.with_open(|open| open.touched = Instant::now())
            .is_some()
    }

    fn with_open<T>(&self, change: impl FnOnce(&mut OpenSession) -> T) -> Option<T> {
        self.lock().open.as_mut().map(change)
    }

    /// How long session `number` may still go on as it is, and why it ends then. `None` once it is over.
    fn left(&self, number: u64) -> Option<(Duration, EndedBy)> {
        let inner = self.lock();
        let open = inner.open.as_ref().filter(|open| open.number == number)?;
        if !open.page_asked {
            let left = PAGE_SILENT.saturating_sub(open.opened.elapsed());
            return Some((left, EndedBy::Failed));
        }
        let limit = match open.shown {
            Shown::Scenes => UNTOUCHED_SCENES,
            Shown::Strip { .. } => UNTOUCHED_STRIP,
            Shown::Area { .. } | Shown::Delay => UNTOUCHED,
        };
        let left = limit.saturating_sub(open.touched.elapsed());
        Some((left, EndedBy::Untouched))
    }

    /// Whether the picture lies elsewhere in the frame than before.
    pub(super) fn set_content(&self, content: Content) -> bool {
        self.with_open(|open| std::mem::replace(&mut open.content, content) != content)
            .unwrap_or_default()
    }

    /// Has `channel_ids` look there from now on. `false` with no session open.
    pub(super) fn set_looks(&self, channel_ids: &[u8], look: Option<HueLookAt>) -> bool {
        let mut inner = self.lock();
        if inner.open.is_none() {
            return false;
        }
        inner
            .looks
            .extend(channel_ids.iter().map(|&channel| (channel, look)));
        true
    }

    /// A look that could not be saved is no more: the saved one shows again.
    pub(super) fn drop_looks(&self, channel_ids: &[u8]) {
        let mut inner = self.lock();
        inner
            .looks
            .retain(|channel, _| !channel_ids.contains(channel));
    }

    pub(crate) fn looks(&self) -> BTreeMap<u8, Option<HueLookAt>> {
        self.lock().looks.clone()
    }

    /// The lamps of other brands in the open session: the number each goes by there, and the light it is.
    pub(crate) fn others(&self) -> Vec<(u8, String)> {
        let inner = self.lock();
        let Some(Shown::Area { lights, .. }) = inner.open.as_ref().map(|open| &open.shown) else {
            return Vec::new();
        };
        let named = lights
            .iter()
            .filter_map(|light| Some((light.channel_id, light.light_id.clone()?)));
        named.collect()
    }

    /// `true` where the app's picture is on the screen already, and only draws another from now on.
    pub(super) fn choose_test_scene(&self, scene: TestScene) -> bool {
        let mut inner = self.lock();
        inner.test_scene = scene;
        let open = inner.open.as_ref();
        open.is_some_and(|open| open.scene == Some(SceneKind::Colour))
    }

    pub(super) fn hold_back(&self, delay_ms: u16) {
        self.lock().held_back = Some(delay_ms);
    }

    pub(crate) fn held_back(&self) -> Option<u16> {
        self.lock().held_back
    }

    /// Whether somebody has to go to the lights with what was dragged. Not before they are the scene's, whose start
    /// takes it along, and not while another one waits for them already.
    pub(super) fn ask_to_follow(&self) -> bool {
        let mut inner = self.lock();
        let plays = inner.open.as_ref().is_some_and(|open| open.scene.is_some());
        plays && !std::mem::replace(&mut inner.follow_waits, true)
    }

    /// What is dragged from here on needs another one to go.
    pub(crate) fn follows_now(&self) {
        self.lock().follow_waits = false;
    }

    fn hue_came_up(&self) {
        self.with_open(|open| open.hue_came_up = true);
    }

    pub(super) fn area_id(&self) -> Option<String> {
        match &self.lock().open.as_ref()?.shown {
            Shown::Area { area_id, .. } => Some(area_id.clone()),
            Shown::Delay | Shown::Scenes | Shown::Strip { .. } => None,
        }
    }

    pub(super) fn strip_asked(&self) -> Option<StripAsked> {
        let inner = self.lock();
        let open = inner.open.as_ref()?;
        let Shown::Strip { strip_id, leds } = &open.shown else {
            return None;
        };
        Some(StripAsked {
            number: open.number,
            strip_id: strip_id.clone(),
            leds: *leds,
        })
    }

    pub(super) fn is_number(&self, number: u64) -> bool {
        self.number() == Some(number)
    }

    pub(super) fn strip_was_lit(&self, number: u64, lit: bool) {
        self.with_open(|open| {
            if open.number == number {
                open.strip_lit = lit;
            }
        });
    }

    fn keep_found(&self, found: FoundStrip) {
        let mut inner = self.lock();
        if inner.open.is_some() {
            inner.found = Some(found);
        }
    }

    fn follow(&self, seen: &DisplaySnapshot) -> Option<Followed> {
        let mut inner = self.lock();
        let open = inner.open.as_mut()?;
        let display = seen
            .displays
            .iter()
            .find(|display| display.id == open.display.id)
            .filter(|display| seen.capture.display_id.as_deref() == Some(&display.id));
        let Some(display) = display else {
            return Some(Followed::Ends);
        };
        open.display.clone_from(display);
        let windows = std::iter::once(open.label.clone()).chain(open.scene_label.clone());
        Some(Followed::Stays(windows.collect(), display.clone()))
    }

    pub(super) fn scene_target(&self) -> Option<SceneTarget> {
        let inner = self.lock();
        inner.open.as_ref().map(|open| SceneTarget {
            display: open.display.clone(),
            scene_label: open.scene_label.clone(),
            over_scene: open.label.clone(),
        })
    }

    /// A press that starts a scene, by its number. `None` with no session open.
    pub(super) fn press_start(&self) -> Option<u64> {
        let mut inner = self.lock();
        let open = inner.open.as_mut()?;
        open.scene_starting = open.scene.is_none();
        inner.scene_presses += 1;
        inner.scene_start = inner.scene_presses;
        Some(inner.scene_presses)
    }

    pub(super) fn end_scene(&self) -> EndedScene {
        self.lock().end_scene()
    }

    /// The lights were chosen: whatever plays, or is on its way, is over. `None` with neither.
    pub(super) fn end_scene_for_choice(&self) -> Option<EndedScene> {
        let mut inner = self.lock();
        inner.has_scene().then(|| inner.end_scene())
    }

    /// A scene plays or is on its way.
    pub(crate) fn has_scene(&self) -> bool {
        self.lock().has_scene()
    }

    /// A light test was asked for: a scene on its way is over. One that plays ends once the test is
    /// known to start (`supersede_scene`), and a refused one leaves it alone.
    pub(super) fn press_test(&self) {
        let mut inner = self.lock();
        inner.scene_presses += 1;
        inner.scene_end = inner.scene_presses;
    }

    /// The lights of the scene of press `lit` went to something else, in that one's turn. `None` for
    /// a scene pressed since: it has the window by now, and asks for itself whether it is still to
    /// play.
    pub(super) fn supersede_scene(&self, lit: u64) -> Option<EndedScene> {
        let mut inner = self.lock();
        if inner.scene_start <= lit {
            return Some(inner.end_scene());
        }
        if let Some(open) = inner.open.as_mut() {
            open.scene = None;
            open.scene_starting = true;
        }
        None
    }

    /// The scene of press `press` does not play after all. `None` when another was pressed since,
    /// which has the window, the lights and Hue to see to.
    pub(super) fn abandon_scene(&self, press: u64) -> Option<EndedScene> {
        let mut inner = self.lock();
        (inner.scene_start <= press).then(|| inner.let_scene_go(press))
    }

    pub(crate) fn is_last_press(&self, press: u64) -> bool {
        self.lock().scene_presses == press
    }

    /// Something ended the scene of press `press`; another scene pressed since is no end.
    pub(super) fn scene_ended_since(&self, press: u64) -> bool {
        self.lock().scene_end > press
    }

    /// A scene is on the screen, its lights up or still on their way.
    pub(super) fn has_scene_window(&self) -> bool {
        self.with_open(|open| open.scene_label.is_some())
            .unwrap_or_default()
    }

    /// The scene has its place: in the window just built, or on the user's own picture. `false` when the session
    /// ended during the build: the window is the caller's to take away.
    pub(super) fn adopt_scene_window(&self, label: Option<&str>) -> bool {
        self.with_open(|open| {
            open.scene_label = label.map(str::to_string);
            open.scene_up = true;
        })
        .is_some()
    }

    /// The window of the picture that gives way to the user's own.
    pub(super) fn take_scene_window(&self) -> Option<String> {
        self.with_open(|open| open.scene_label.take()).flatten()
    }

    /// The next scene in the place of the one that plays, ahead of its own turn at the lights: they
    /// follow the screen already.
    pub(super) fn show_next_scene(&self, kind: SceneKind) -> bool {
        self.with_open(|open| open.scene.as_mut().map(|scene| *scene = kind).is_some())
            .unwrap_or_default()
    }

    /// The lights of the scene of press `press` are up; record it as playing, unless its place is gone, because the
    /// session ended or a mode change took the lights in between. A scene pressed since shows already, and stays.
    pub(super) fn set_scene(&self, press: u64, kind: SceneKind) -> SceneSet {
        let mut inner = self.lock();
        let pressed_since = inner.scene_start > press;
        let test_scene = inner.test_scene;
        let Some(open) = inner.open.as_mut() else {
            return SceneSet::Closed;
        };
        if !open.scene_up {
            return SceneSet::Superseded;
        }
        open.scene_starting = false;
        open.scene = Some(open.scene.filter(|_| pressed_since).unwrap_or(kind));
        SceneSet::Playing(open.wire(test_scene))
    }

    // Every write of the gate happens under the session lock, so a show, a
    // subscribe and a drop cannot interleave into a gate open with no channel
    // or shut with one.

    /// Registers the overlay's channel and opens the gate, in the same critical section that checks the caller
    /// is the open session's overlay.
    pub(super) fn subscribe(&self, label: &str, channel: tauri::ipc::Channel) -> bool {
        let inner = self.lock();
        if inner.open.as_ref().is_none_or(|open| open.label != label) {
            return false;
        }
        self.feed.subscribe(channel);
        self.lamp_gate.set(true);
        true
    }

    pub(super) fn drop_subscriber(&self) {
        let _inner = self.lock();
        self.lamp_gate.set(false);
        self.feed.clear();
    }

    /// Also answers why an end came while it opened.
    fn commit(&self, open: OpenSession) -> (OnScreenSession, Option<EndedBy>) {
        let mut inner = self.lock();
        let wire = open.wire(inner.test_scene);
        inner.open = Some(open);
        inner.opening = false;
        inner.ended_by = None;
        inner.found = None;
        inner.looks.clear();
        inner.held_back = None;
        (wire, inner.close_requested.take())
    }

    /// `true` when an open is in flight: the end is left to it.
    fn defer_end_to_open(&self, by: EndedBy) -> bool {
        let mut inner = self.lock();
        if inner.opening {
            inner.close_requested = Some(by);
        }
        inner.opening
    }

    pub(super) fn take_idle_scene(&self) -> Option<String> {
        self.lock().idle_scene.take()
    }

    pub(super) fn set_idle_scene(&self, label: String) {
        self.lock().idle_scene = Some(label);
    }

    fn take(&self, by: EndedBy) -> Option<OpenSession> {
        let mut inner = self.lock();
        let taken = inner.open.take();
        if taken.is_some() {
            inner.ended_by = Some(by);
        }
        inner.looks.clear();
        self.lamp_gate.set(false);
        self.feed.clear();
        taken
    }

    fn next_number(&self) -> u64 {
        let mut inner = self.lock();
        inner.sessions += 1;
        inner.sessions
    }
}

impl OpenSession {
    fn new(
        number: u64,
        display: DisplayInfoPayload,
        label: String,
        shown: Shown,
        main_hidden: bool,
    ) -> Self {
        let now = Instant::now();
        Self {
            number,
            display,
            label,
            shown,
            content: Content::default(),
            main_hidden,
            scene_label: None,
            scene_up: false,
            scene: None,
            scene_starting: false,
            touched: now,
            opened: now,
            page_asked: false,
            hue_came_up: false,
            had_focus: false,
            strip_lit: false,
        }
    }
}

/// Clears `opening` on every way out of an open, early returns included.
struct OpeningGuard<'a>(&'a OnScreenState);

impl Drop for OpeningGuard<'_> {
    fn drop(&mut self) {
        let mut inner = self.0.lock();
        inner.opening = false;
        inner.close_requested = None;
    }
}

pub(super) fn answer(session: OnScreenSession, code: &str, message: &str) -> OnScreenResult {
    OnScreenResult {
        session,
        status: CommandStatus::ok(code, message),
    }
}

pub(super) fn refusal(
    session: OnScreenSession,
    code: &str,
    message: &str,
    details: Option<String>,
) -> OnScreenResult {
    OnScreenResult {
        session,
        status: CommandStatus::new(code, message, details),
    }
}

pub(super) fn not_open() -> OnScreenResult {
    answer(
        OnScreenSession::Closed {
            ended_by: None,
            found: None,
        },
        ON_SCREEN_NOT_OPEN,
        "Nothing is being set on the screen.",
    )
}

fn failure(code: &str, message: &str, details: String) -> OnScreenResult {
    refusal(
        OnScreenSession::Closed {
            ended_by: None,
            found: None,
        },
        code,
        message,
        Some(details),
    )
}

/// To the session's windows and the main window; the tray follows. Sent from the main thread with the session
/// as it is then, not as the caller saw it: two changes on two threads can ask in either order, and the last
/// event a window gets must be the current state.
pub(super) fn emit_session<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    let posted = app.run_on_main_thread(move || {
        let Some(state) = handle.try_state::<OnScreenState>() else {
            return;
        };
        let (mut labels, session) = state.listeners_and_session();
        labels.push(crate::MAIN_WINDOW_LABEL.to_string());
        crate::tray::follow_on_screen(&handle, state.is_on(), state.picture());
        for label in labels {
            if let Err(error) = handle.emit_to(
                EventTarget::webview_window(label.as_str()),
                ON_SCREEN_SESSION_EVENT,
                &session,
            ) {
                log::warn!("[on-screen] session not sent to {label}: {error}");
            }
        }
    });
    if let Err(error) = posted {
        log::warn!("[on-screen] session event not posted: {error}");
    }
}

fn destroy<R: Runtime>(app: &AppHandle<R>, label: &str, failures: &mut Vec<String>) {
    if let Some(window) = app.get_webview_window(label) {
        if let Err(error) = window.destroy() {
            failures.push(format!("{label}: {error}"));
        }
    }
}

/// Every window of ours there is but those kept for the next session: one stranded by an earlier failed destroy
/// or open goes too. The overlay takes every click and has no title bar, so nothing on screen could dismiss a
/// survivor.
fn destroy_strays<R: Runtime>(
    app: &AppHandle<R>,
    kept: [Option<&String>; 2],
) -> (usize, Vec<String>) {
    let labels: Vec<String> = app
        .webview_windows()
        .into_keys()
        .filter(|label| is_on_screen_window(label) && !kept.contains(&Some(label)))
        .collect();
    let mut failures = Vec::new();
    for label in &labels {
        destroy(app, label, &mut failures);
    }
    (labels.len(), failures)
}

/// `true` once the window is off screen.
fn hide<R: Runtime>(app: &AppHandle<R>, label: &str) -> bool {
    app.get_webview_window(label)
        .is_some_and(|window| hide_page_over_others(&window).is_ok())
}

/// The app's window out of the way where it stands on the lit screen: it would be what the user sees under the
/// veil. On another one it stays.
fn hide_main_on<R: Runtime>(app: &AppHandle<R>, display: &DisplayInfoPayload) -> bool {
    let Some(main) = app.get_webview_window(crate::MAIN_WINDOW_LABEL) else {
        return false;
    };
    let is_seen = main.is_visible().unwrap_or_default() && !main.is_minimized().unwrap_or_default();
    let (Ok(at), Ok(size)) = (main.outer_position(), main.outer_size()) else {
        return false;
    };
    let spans = |at: i32, size: u32, from: i32, length: u32| {
        at < from.saturating_add_unsigned(length) && at.saturating_add_unsigned(size) > from
    };
    let is_there = spans(at.x, size.width, display.x, display.width)
        && spans(at.y, size.height, display.y, display.height);
    if !is_seen || !is_there {
        return false;
    }
    if let Err(error) = hide_page_over_others(&main) {
        log::warn!("[on-screen] the app's window stays on the screen: {error}");
        return false;
    }
    refresh(app);
    true
}

fn bring_main_back<R: Runtime>(app: &AppHandle<R>, by: EndedBy) {
    let Some(main) = app.get_webview_window(crate::MAIN_WINDOW_LABEL) else {
        return;
    };
    let shown = show_page_where_it_was(&main).and_then(|()| match by {
        // The user is in that program now.
        EndedBy::OtherProgram => Ok(()),
        _ => main.set_focus(),
    });
    if let Err(error) = shown {
        log::warn!("[on-screen] the app's window did not come back: {error}");
    }
    refresh(app);
}

/// Opens the session over the screen the light comes from, on a press, and has Ambilight run for it. Asked again
/// while it is open, it goes on with the other lamp or the other picture.
///
/// Answers once the lights are up, or are known not to come: the session tells the pages of itself before.
#[tauri::command]
pub async fn open_on_screen<R: Runtime>(
    app: AppHandle<R>,
    payload: OpenOnScreenPayload,
) -> Result<OnScreenResult, String> {
    let shown = match payload {
        OpenOnScreenPayload::Delay => Shown::Delay,
        OpenOnScreenPayload::Scenes { scene } => {
            if let Some(scene) = scene {
                app.state::<OnScreenState>().choose_test_scene(scene);
            }
            Shown::Scenes
        }
        OpenOnScreenPayload::Strip { strip_id, leds } => Shown::Strip { strip_id, leds },
        OpenOnScreenPayload::Area {
            area_id,
            channel_id,
            lamps,
            lights,
        } => {
            if !exclusion::supported() {
                return Ok(failure(
                    ON_SCREEN_UNSUPPORTED,
                    "Nothing can keep the overlay out of the picture the lights follow on this system.",
                    std::env::consts::OS.to_string(),
                ));
            }
            let room = shell_state::persisted(&app).and_then(|state| state.room_placement_view());
            let room = room_sampling_for(room.as_ref(), &area_id);
            if let Some(why) = room_geometry_rejection(room.sampled_by()) {
                return Ok(failure(
                    ON_SCREEN_NO_GEOMETRY,
                    "The saved room cannot be read, so no light can be told where to look.",
                    why.to_string(),
                ));
            }
            Shown::Area {
                area_id,
                channel_id,
                lamps,
                lights,
                picture: false,
            }
        }
    };
    let kind = match &shown {
        Shown::Area { .. } => SceneKind::Screen,
        Shown::Delay => SceneKind::Delay,
        Shown::Scenes => SceneKind::Colour,
        Shown::Strip { .. } => return open_for_a_strip(&app, shown).await,
    };
    let state = app.state::<OnScreenState>();
    end_setup(&app, EndedBy::Done);
    let shown_already = state.reshow(&shown);
    if shown_already.is_some() {
        focus_overlay(&app);
    }
    let opened = match shown_already {
        Some(false) => {
            emit_session(&app);
            return Ok(answer(
                state.session(),
                ON_SCREEN_UPDATED,
                "Another lamp is being set.",
            ));
        }
        // Another picture: its lights start below, as the first one's do.
        Some(true) => None,
        None => {
            let display = light_display_off_main(&app).await;
            let for_open = shown.clone();
            let opened = on_main(&app, move |app| open_now(app, display, for_open)).await;
            Some(opened.unwrap_or_else(|reason| {
                Err(Box::new(failure(
                    ON_SCREEN_OPEN_FAILED,
                    "The main thread did not run the open.",
                    reason,
                )))
            }))
        }
    };
    emit_session(&app);
    match opened {
        Some(Err(refused)) => return Ok(*refused),
        Some(Ok(number)) => watch_over(&app, number),
        None => {}
    }
    let started = scene::start_scene(app.clone(), kind).await?;
    let is_area = matches!(shown, Shown::Area { .. });
    let on_hue = crate::commands::lighting_mode::preview_scene::hue_streams(&app);
    if on_hue {
        state.hue_came_up();
    }
    if started.status.code == ON_SCREEN_UPDATED && is_area && !on_hue && !shown.sets_another() {
        end_session(&app, EndedBy::Failed);
        return Ok(refusal(
            state.session(),
            ON_SCREEN_NO_LIGHT,
            "Hue does not light, so there is no lamp to set.",
            None,
        ));
    }
    Ok(if started.status.code == ON_SCREEN_UPDATED {
        answer(started.session, ON_SCREEN_OPENED, "Set on the screen.")
    } else {
        started
    })
}

/// The overlay alone: its page has the LEDs lit, one after the other. Whatever was set on the screen before is over.
async fn open_for_a_strip<R: Runtime>(
    app: &AppHandle<R>,
    shown: Shown,
) -> Result<OnScreenResult, String> {
    end_if_on(app, EndedBy::Done);
    let display = light_display_off_main(app).await;
    let opened = on_main(app, move |app| open_now(app, display, shown)).await;
    emit_session(app);
    Ok(match opened {
        Ok(Ok(number)) => {
            watch_over(app, number);
            answer(
                app.state::<OnScreenState>().session(),
                ON_SCREEN_OPENED,
                "A strip is set up on the screen.",
            )
        }
        Ok(Err(refused)) => *refused,
        Err(reason) => failure(
            ON_SCREEN_OPEN_FAILED,
            "The main thread did not run the open.",
            reason,
        ),
    })
}

/// Ends the setup of a strip that is open, for whatever takes the lights or the screen from it.
pub(super) fn end_setup<R: Runtime>(app: &AppHandle<R>, by: EndedBy) {
    let number = app.state::<OnScreenState>().strip_asked();
    end_session_of(app, number.map(|asked| asked.number), by);
}

/// No test lights a strip any more. The setup that lit it is over with it: the strip was unplugged, the user went
/// away or a mode was chosen. Skipped while quitting: the windows go with the app, and a call to one could wait for the
/// main thread before the strip is dark.
pub(crate) fn strip_test_is_over<R: Runtime>(app: &AppHandle<R>) {
    if crate::shutdown::in_progress() {
        return;
    }
    let state = app.try_state::<OnScreenState>();
    let of_a_strip = |open: &mut OpenSession| open.strip_lit.then_some(open.number);
    let number = state
        .and_then(|state| state.with_open(of_a_strip))
        .flatten();
    if number.is_none() {
        return;
    }
    // Not in this turn at the lights: the windows need the main thread, which a computer that goes to sleep has wait
    // for the turn, and the strip is painted black later in it.
    let of = app.clone();
    later(app, async move {
        let ended = tauri::async_runtime::spawn_blocking(move || {
            end_session_of(&of, number, EndedBy::ModeChosen);
        });
        if let Err(error) = ended.await {
            log::warn!("[on-screen] the setup of a strip did not end: {error}");
        }
    });
}

impl OnScreenState {
    /// The open session goes on with `shown`. Whether another picture has to play for it; `None` with none open.
    fn reshow(&self, shown: &Shown) -> Option<bool> {
        self.with_open(|open| {
            let is_other = std::mem::discriminant(&open.shown) != std::mem::discriminant(shown);
            open.shown = shown.clone();
            open.touched = Instant::now();
            is_other
        })
    }
}

fn take_focus<R: Runtime>(app: &AppHandle<R>, label: &str) {
    if let Some(overlay) = app.get_webview_window(label) {
        if let Err(error) = overlay.set_focus() {
            log::warn!("[on-screen] the overlay did not take the focus: {error}");
        }
    }
}

/// Another lamp was pressed in the app's window, on another screen: the keys are the overlay's again.
fn focus_overlay<R: Runtime>(app: &AppHandle<R>) {
    let label = app
        .state::<OnScreenState>()
        .with_open(|open| open.label.clone());
    if let Some(label) = label {
        take_focus(app, &label);
    }
}

/// An overlay that failed can be there all the same, unseen over the whole screen, and takes every click. How many went.
fn sweep_failed_overlay<R: Runtime>(app: &AppHandle<R>) -> usize {
    let kept = app.state::<OnScreenState>().lock().idle_scene.clone();
    destroy_strays(app, [None, kept.as_ref()]).0
}

/// On the main thread. `display` is read before: it can write the settings, and the main thread must not.
fn open_now<R: Runtime>(
    app: &AppHandle<R>,
    display: Result<Option<DisplayInfoPayload>, String>,
    shown: Shown,
) -> Result<u64, Box<OnScreenResult>> {
    let state = app.state::<OnScreenState>();
    {
        let mut inner = state.lock();
        if inner.opening || inner.open.is_some() {
            return Err(Box::new(answer(
                inner.wire(),
                ON_SCREEN_UPDATED,
                "Another press opens it already.",
            )));
        }
        inner.opening = true;
    }
    let _opening = OpeningGuard(state.inner());
    let display = match display {
        Ok(Some(display)) => display,
        Ok(None) => {
            return Err(Box::new(failure(
                ON_SCREEN_DISPLAY_NOT_FOUND,
                "No display to show it on.",
                "no display was enumerated".to_string(),
            )))
        }
        Err(reason) => {
            return Err(Box::new(failure(
                ON_SCREEN_OPEN_FAILED,
                "Could not read the displays.",
                reason,
            )))
        }
    };
    // Before a window of ours is there, so none is ever in a frame.
    exclusion::session_opening(app);
    let number = state.next_number();
    let idle = state.lock().idle.take();
    let reused = idle.filter(|label| {
        let window = app.get_webview_window(label);
        let back = window.map(|window| reuse_on_display(&window, &display));
        if let Some(Err(reason)) = &back {
            log::warn!("[on-screen] the kept overlay was not reused: {reason}");
            destroy(app, label, &mut Vec::new());
        }
        matches!(back, Some(Ok(())))
    });
    let label = match reused {
        Some(label) => label,
        None => {
            let label = next_overlay_label();
            if let Err(reason) = build_overlay(app, &label, &display) {
                sweep_failed_overlay(app);
                exclusion::session_ended(app);
                return Err(Box::new(failure(
                    ON_SCREEN_OPEN_FAILED,
                    "The overlay could not be opened.",
                    reason,
                )));
            }
            label
        }
    };
    // After the overlay is there to take the focus, or it would go to another program.
    take_focus(app, &label);
    let main_hidden = hide_main_on(app, &display);
    let open = OpenSession::new(number, display, label, shown, main_hidden);
    match state.commit(open) {
        (_, Some(by)) => Err(Box::new(end_session(app, by))),
        (_, None) => {
            exclusion::session_opened(app);
            Ok(number)
        }
    }
}

/// Ends session `number` once nobody has touched it for a while, or its page never came.
fn watch_over<R: Runtime>(app: &AppHandle<R>, number: u64) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some((left, by)) = app.state::<OnScreenState>().left(number) {
            if left.is_zero() {
                log::info!("[on-screen] the session ends: {by:?}");
                end_session(&app, by);
                return;
            }
            tokio::time::sleep(left).await;
        }
    });
}

/// The displays changed: a session goes with its own, and is over when the light comes from another one.
pub(crate) fn follow_displays<R: Runtime>(app: &AppHandle<R>, seen: &DisplaySnapshot) {
    let Some(followed) = app
        .try_state::<OnScreenState>()
        .and_then(|state| state.follow(seen))
    else {
        return;
    };
    match followed {
        Followed::Ends => {
            end_session(app, EndedBy::DisplayGone);
        }
        Followed::Stays(windows, display) => {
            let handle = app.clone();
            let posted = app.run_on_main_thread(move || {
                for label in windows {
                    let placed = handle
                        .get_webview_window(&label)
                        .map(|window| place_on_display(&window, &display));
                    if let Some(Err(error)) = placed {
                        log::warn!("[on-screen] {label} did not follow its display: {error}");
                    }
                }
            });
            if let Err(error) = posted {
                log::warn!("[on-screen] the overlay cannot follow its display: {error}");
            }
            emit_session(app);
        }
    }
}

/// `end_session` for whatever plays for session `number` alone: one opened since goes on.
pub(super) fn end_session_of<R: Runtime>(app: &AppHandle<R>, number: Option<u64>, by: EndedBy) {
    if number.is_some() && app.state::<OnScreenState>().number() == number {
        end_session(app, by);
    }
}

/// End the session from wherever it is, and say why. Safe to call again: a second call
/// finds nothing open, and still clears any window left behind.
pub fn end_session<R: Runtime>(app: &AppHandle<R>, by: EndedBy) -> OnScreenResult {
    let Some(state) = app.try_state::<OnScreenState>() else {
        return not_open();
    };
    if state.defer_end_to_open(by) {
        return answer(
            OnScreenSession::Closed {
                ended_by: Some(by),
                found: None,
            },
            ON_SCREEN_CLOSED,
            "It closes as its open finishes.",
        );
    }
    // Queued behind any mode change in flight, never restored inline: a
    // transition from here would block the thread a window close runs on.
    let ended = state.end_scene_for_choice();
    let open = state.take(by);
    if let Some(ended) = ended {
        scene::lights_go_back_later(app, ended.press);
        if let Some(label) = ended.window {
            scene::park_scene_window(app, &state, label);
        }
    }
    // Asked of what it is and not of `strip_lit`: a light can be on its way.
    if open
        .as_ref()
        .is_some_and(|open| matches!(open.shown, Shown::Strip { .. }))
    {
        let of = app.clone();
        later(app, async move { end_stretch(&of).await });
    }
    scene::except_no_window_later(app);
    let previously_idle = state.lock().idle.take();
    let kept = open
        .as_ref()
        .map(|open| open.label.clone())
        .or(previously_idle)
        .filter(|label| hide(app, label));
    let idle_scene = state.take_idle_scene().filter(|label| hide(app, label));
    let (swept, failures) = destroy_strays(app, [kept.as_ref(), idle_scene.as_ref()]);
    {
        let mut inner = state.lock();
        inner.idle = kept;
        inner.idle_scene = idle_scene;
    }
    // A window that outlived its destroy stays out of the capture.
    if failures.is_empty() {
        exclusion::session_ended(app);
    }
    if open.as_ref().is_some_and(|open| open.main_hidden) {
        bring_main_back(app, by);
    }
    emit_session(app);

    if !failures.is_empty() {
        let details = failures.join("; ");
        log::error!("[on-screen] a window outlived the session: {details}");
        return failure(
            ON_SCREEN_CLOSE_FAILED,
            "A window could not be closed.",
            details,
        );
    }
    if open.is_none() && swept == 0 {
        return not_open();
    }
    answer(state.session(), ON_SCREEN_CLOSED, "Closed.")
}

/// Ends a session that is open, for the ways out that have nothing to say of one that is not.
pub(crate) fn end_if_on<R: Runtime>(app: &AppHandle<R>, by: EndedBy) {
    let is_on = app
        .try_state::<OnScreenState>()
        .is_some_and(|state| state.is_on());
    if is_on {
        end_session(app, by);
    }
}

/// The bridge's stream is over for good, as its health says: a lamp that does not light cannot be set. Only one that
/// was up in this session is over: until then it is still being opened, beside a strip that shows the scene already.
pub(crate) fn hue_is_gone<R: Runtime>(app: &AppHandle<R>) {
    let sets_a_lamp = |open: &mut OpenSession| open.hue_came_up && open.shown.sets_hue();
    let state = app.try_state::<OnScreenState>();
    if state.and_then(|state| state.with_open(sets_a_lamp)) == Some(true) {
        end_session(app, EndedBy::HueLost);
    }
}

/// Done, or Escape. Answers once the lights are back. `found`: what the setup of a strip came to, for LED Setup.
#[tauri::command]
pub async fn close_on_screen<R: Runtime>(
    app: AppHandle<R>,
    found: Option<FoundStrip>,
) -> Result<OnScreenResult, String> {
    if let Some(found) = found {
        app.state::<OnScreenState>().keep_found(found);
    }
    scene::stop_scene(app).await
}

/// What a window reads on mount; `on-screen://session` brings it each change after.
#[tauri::command]
pub fn get_on_screen<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    state: State<'_, OnScreenState>,
) -> OnScreenSession {
    state.with_open(|open| open.page_asked |= open.label == window.label());
    state.session()
}

/// A key or a pick on the overlay that changes nothing here.
#[tauri::command]
pub fn touch_on_screen(state: State<'_, OnScreenState>) {
    state.touch();
}

/// The focus moved, at one of our windows. Another program in front ends the session: its film is not to go dark
/// behind it. Between two windows of ours the focus is nobody's for a moment.
pub fn focus_moved<R: Runtime>(app: &AppHandle<R>, label: &str, has_it: bool) {
    let Some(state) = app.try_state::<OnScreenState>() else {
        return;
    };
    let number = state.with_open(|open| {
        open.had_focus |= has_it && open.label == label;
        open.had_focus.then_some(open.number)
    });
    let Some(number) = number.flatten().filter(|_| !has_it) else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FOCUS_MOVES).await;
        let handle = app.clone();
        let asked = app.run_on_main_thread(move || {
            let labels = handle.state::<OnScreenState>().listeners_and_session().0;
            let main = std::iter::once(crate::MAIN_WINDOW_LABEL.to_string());
            let is_ours = labels.into_iter().chain(main).any(|label| {
                let window = handle.get_webview_window(&label);
                window.is_some_and(|window| in_front(&window))
            });
            if !is_ours {
                end_session_of(&handle, Some(number), EndedBy::OtherProgram);
            }
        });
        if let Err(error) = asked {
            log::warn!("[on-screen] who has the focus was not asked: {error}");
        }
    });
}

/// A window of the session that goes away on its own ends the session. Matched by label, which no second window
/// gets, so one from an earlier session dying late cannot end the current one. Skipped while quitting.
pub fn on_session_window_destroyed<R: Runtime>(app: &AppHandle<R>, label: &str) {
    if crate::shutdown::in_progress() {
        return;
    }
    let Some(state) = app.try_state::<OnScreenState>() else {
        return;
    };
    let is_its = state
        .with_open(|open| open.label == label || open.scene_label.as_deref() == Some(label))
        .unwrap_or_default();
    if is_its {
        end_session(app, EndedBy::DisplayGone);
    }
}
