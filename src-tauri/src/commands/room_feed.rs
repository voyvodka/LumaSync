//! What the strips and the lamps show, for the 3D room on the app's own page: the feed of the
//! preview's twin (`preview::feed`) with a slower beat, every strip of the run and a layout that says
//! which light each colour is of. Contract: `src/shared/contracts/roomLights.ts`. Design:
//! docs/architecture/room-map.md, "The room shows the strips' own colours".
//!
//! It is held to three things. Nobody looks: a worker reads one number and does no more. Somebody
//! looks: the lights are sent what they would have been, when they would have been
//! (`OutputSchedule::room_due`). And a page that forgot it cannot keep it open: the window hidden or
//! reloaded and a channel that is gone each end it here.
//!
//! A frame carries what it was cut for (`Cut`), and one the layout was not made for goes nowhere: the
//! worker of a new mode sends before the layout of that mode is made, and the colours of one strip
//! must never light another.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, WebviewWindow};

use super::hue::state_store::HueRuntimeStateStore;
use super::light_frames::{painted_frame, static_frame, FrameStream, Sent};
use super::lighting_mode::{later, LightingModeConfig, LightingModeKind, LightingRuntimeState};
use super::local_outputs::UsbOutputPlan;
use super::shell_state;
use super::status::CommandStatus;
use super::window_visibility::main_window_is_on_screen;
use crate::events::ROOM_LIGHTS_LAYOUT_EVENT;

const ROOM_LIGHTS_SUBSCRIBED: &str = "ROOM_LIGHTS_SUBSCRIBED";
const ROOM_LIGHTS_WINDOW_HIDDEN: &str = "ROOM_LIGHTS_WINDOW_HIDDEN";
const ROOM_LIGHTS_FAILED: &str = "ROOM_LIGHTS_FAILED";
const ROOM_LIGHTS_UNSUBSCRIBED: &str = "ROOM_LIGHTS_UNSUBSCRIBED";

/// 15 frames a second: every one is a whole picture of the room to draw.
const EVERY_MS: u32 = 66;
/// For a computer that has been seen to draw the room slowly.
const SLOW_EVERY_MS: u32 = 200;

/// `RoomLightsLayout` in `src/shared/contracts/roomLights.ts`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomLightsLayout {
    pub layout_revision: u32,
    pub strips: Vec<RoomLightsStrip>,
    /// The entertainment channels, in frame order.
    pub lamps: Vec<u8>,
}

/// `RoomLightsStrip` in `src/shared/contracts/roomLights.ts`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomLightsStrip {
    /// `None` for an output no saved light is.
    pub id: Option<String>,
    pub leds: usize,
}

/// `RoomLightsSubscribeResult` in `src/shared/contracts/roomLights.ts`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomLightsSubscribeResult {
    pub subscription: Option<u32>,
    pub layout: Option<RoomLightsLayout>,
    pub status: CommandStatus,
}

/// `RoomLightsUnsubscribeResult` in `src/shared/contracts/roomLights.ts`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomLightsUnsubscribeResult {
    pub status: CommandStatus,
}

/// Which lights the colours of a frame are of: each strip's output with its LEDs, and the stream the
/// lamps are of, as `HueOutputLive` counts it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Cut {
    pub strips: Vec<(UsbOutputPlan, usize)>,
    pub hue: Option<u64>,
}

type Relayout = Arc<dyn Fn() + Send + Sync>;

#[derive(Default)]
struct Inner {
    stream: Option<FrameStream>,
    /// Counted from 1, so a page that lets go late ends its own feed and not the one after it.
    subscription: u32,
    every_ms: u32,
    layout: Option<(Cut, RoomLightsLayout)>,
    /// Never reset, or a frame on its way could match a later layout.
    revision: u32,
    asked_for: bool,
    relayout: Option<Relayout>,
}

/// One for the app, held by the lighting runtime.
#[derive(Default)]
pub struct RoomFeed {
    /// Milliseconds between two frames, 0 while the worker need make none.
    every_ms: AtomicU32,
    inner: Mutex<Inner>,
    /// A layout asked for by a frame and not made yet.
    relayout_pending: AtomicBool,
    /// One refresh at a time, or an older look at the mode could land after a newer one.
    refreshing: Mutex<()>,
}

impl RoomFeed {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// How often the room is given a frame now; `None` while nobody looks. Read by every worker on
    /// every turn of its loop.
    pub fn every(&self) -> Option<Duration> {
        match self.every_ms.load(Ordering::Relaxed) {
            0 => None,
            ms => Some(Duration::from_millis(ms.into())),
        }
    }

    pub(super) fn subscribe(&self, channel: Channel, slow: bool, relayout: Relayout) -> u32 {
        let mut inner = self.lock();
        inner.stream = Some(FrameStream::new(channel));
        inner.subscription = inner.subscription.wrapping_add(1).max(1);
        inner.every_ms = if slow { SLOW_EVERY_MS } else { EVERY_MS };
        inner.layout = None;
        inner.relayout = Some(relayout);
        self.relayout_pending.store(false, Ordering::SeqCst);
        inner.subscription
    }

    fn close(&self, inner: &mut Inner) -> bool {
        self.every_ms.store(0, Ordering::SeqCst);
        inner.layout = None;
        inner.relayout = None;
        inner.stream.take().is_some()
    }

    /// Whoever looks is gone, whatever the page says of it.
    pub(super) fn stop(&self, why: &str) {
        if self.close(&mut self.lock()) {
            log::info!("[room-lights] the feed ends: {why}");
        }
    }

    /// `true` when the feed that ends is that one.
    pub(super) fn unsubscribe(&self, subscription: u32) -> bool {
        let mut inner = self.lock();
        inner.subscription == subscription && self.close(&mut inner)
    }

    pub(crate) fn is_watched(&self) -> bool {
        self.lock().stream.is_some()
    }

    /// Nothing runs: no worker is asked, and the layout stands for the page to go out by.
    fn rest(&self) {
        let _inner = self.lock();
        self.every_ms.store(0, Ordering::SeqCst);
    }

    /// Takes over what the lights are now. The layout, and whether it is another one; `None` with
    /// nobody there. A run on Hue feeds the room before its stream has a lamp: a stream that comes up
    /// is another cut, and the worker's next frame is what asks for the layout with its lamps.
    pub(super) fn set_layout(
        &self,
        cut: Cut,
        ids: Vec<Option<String>>,
        lamps: Vec<u8>,
        drawn_by_a_worker: bool,
    ) -> Option<(RoomLightsLayout, bool)> {
        let mut inner = self.lock();
        inner.stream.as_ref()?;
        let strips: Vec<RoomLightsStrip> = ids
            .into_iter()
            .zip(&cut.strips)
            .map(|(id, (_, leds))| RoomLightsStrip { id, leds: *leds })
            .collect();
        let feeds = drawn_by_a_worker && (!strips.is_empty() || cut.hue.is_some());
        let held = inner.layout.take().filter(|(was, layout)| {
            *was == cut && layout.strips == strips && layout.lamps == lamps
        });
        let changed = held.is_none();
        let (cut, layout) = held.unwrap_or_else(|| {
            inner.revision = inner.revision.wrapping_add(1);
            let layout_revision = inner.revision;
            let layout = RoomLightsLayout {
                layout_revision,
                strips,
                lamps,
            };
            (cut, layout)
        });
        inner.asked_for |= changed;
        inner.layout = Some((cut, layout.clone()));
        let every_ms = if feeds { inner.every_ms } else { 0 };
        self.every_ms.store(every_ms, Ordering::SeqCst);
        Some((layout, changed))
    }

    /// Sends the frame unless it repeats the last one. One of other lights than the layout has asks for
    /// a new layout instead, once.
    pub fn send(&self, cut: &Cut, leds: &[[u8; 3]], lamps: &[[u8; 3]]) {
        let mut inner = self.lock();
        let Inner {
            stream,
            layout,
            asked_for,
            relayout,
            ..
        } = &mut *inner;
        let (Some(stream), Some((was, layout))) = (stream, layout) else {
            return;
        };
        if was != cut {
            if !self.relayout_pending.swap(true, Ordering::SeqCst) {
                let relayout = relayout.clone();
                drop(inner);
                if let Some(relayout) = relayout {
                    relayout();
                }
            }
            return;
        }
        let asked = std::mem::take(asked_for);
        match stream.send(layout.layout_revision, asked, leds, lamps) {
            Sent::Frame(1) => log::info!(
                "[room-lights] first frame: {} strips, {} LEDs, {} lamps",
                layout.strips.len(),
                leds.len(),
                lamps.len()
            ),
            Sent::Frame(_) | Sent::Repeats => {}
            Sent::Closed => {
                self.close(&mut inner);
                log::info!("[room-lights] the feed ends: its channel is gone");
            }
        }
    }
}

/// After the running mode, its strips or its tuning changed: tells the page of a new layout, and shows
/// it a mode no worker draws. Takes the lighting lock and then the feed's, never the other way round.
pub fn refresh<R: Runtime>(app: &AppHandle<R>) {
    let Some(runtime) = app.try_state::<LightingRuntimeState>() else {
        return;
    };
    let room = &runtime.room;
    if !room.is_watched() {
        return;
    }
    let _one_at_a_time = room.refreshing.lock().unwrap_or_else(|p| p.into_inner());
    room.relayout_pending.store(false, Ordering::SeqCst);
    let saved = shell_state::persisted(app).map(|state| state.strips());
    let view = runtime.room_view(&saved.unwrap_or_default());
    let is_off = |mode: &LightingModeConfig| mode.kind == LightingModeKind::Off;
    if view.still.as_ref().is_some_and(is_off) {
        // The page lets the strips go out by the mode. A layout that names none comes to it first, and
        // would have them dark at once.
        room.rest();
        return;
    }
    let hue = app
        .try_state::<HueRuntimeStateStore>()
        .filter(|_| view.drives_hue)
        .map(|store| store.output_live().snapshot());
    let (hue, context) = hue.map_or((None, None), |(seen, context)| (Some(seen), context));
    let lamps: Vec<u8> = context
        .iter()
        .flat_map(|context| &context.channels)
        .map(|channel| channel.channel_id)
        .collect();
    let cut = Cut {
        strips: view.strips,
        hue,
    };
    let lamp_count = lamps.len();
    let Some((layout, changed)) =
        room.set_layout(cut.clone(), view.ids, lamps, view.still.is_none())
    else {
        return;
    };
    if changed {
        let told = app.emit_to(
            EventTarget::webview_window(crate::MAIN_WINDOW_LABEL),
            ROOM_LIGHTS_LAYOUT_EVENT,
            &layout,
        );
        if let Err(error) = told {
            log::warn!("[room-lights] the page was not told of a layout: {error}");
        }
    }
    let leds: usize = layout.strips.iter().map(|strip| strip.leds).sum();
    if let Some(still) = view.still.filter(|_| leds + lamp_count > 0) {
        let strips = layout.strips.iter();
        let strips: Vec<_> = strips.map(|one| (one.id.as_deref(), one.leds)).collect();
        let channels = context.iter().flat_map(|context| &context.channels);
        let light_keys: Vec<_> = channels.map(|one| one.light_key.as_deref()).collect();
        let (leds, lamps) = painted_frame(&still, &strips, &light_keys).unwrap_or_else(|| {
            let colour = static_frame(&still);
            (vec![colour; leds], vec![colour; lamp_count])
        });
        room.send(&cut, &leds, &lamps);
    }
}

/// The strips were saved anew and the run goes on as it is: which light each of them is may be another.
pub fn refresh_later<R: Runtime>(app: &AppHandle<R>) {
    let runtime = app.try_state::<LightingRuntimeState>();
    if !runtime.is_some_and(|runtime| runtime.room.is_watched()) {
        return;
    }
    let of = app.clone();
    later(app, async move {
        let looked = tauri::async_runtime::spawn_blocking(move || refresh(&of)).await;
        if let Err(error) = looked {
            log::error!("[room-lights] the lights could not be read: {error}");
        }
    });
}

/// The window went off the screen, or its page is being loaded anew.
pub fn page_leaves<R: Runtime>(app: &AppHandle<R>, why: &str) {
    if let Some(runtime) = app.try_state::<LightingRuntimeState>() {
        runtime.room.stop(why);
    }
}

/// The page draws the room and wants its colours. Async, and the refresh on a blocking thread: it
/// waits on the lighting lock, which a transition can hold for seconds.
#[tauri::command]
pub async fn subscribe_room_lights<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    on_frame: Channel,
    slow: bool,
) -> RoomLightsSubscribeResult {
    let Some(runtime) = app.try_state::<LightingRuntimeState>() else {
        return hidden();
    };
    let relayout = {
        let app = app.clone();
        // Off the worker: a transition holds the lighting lock while it waits for this very worker.
        Arc::new(move || {
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || refresh(&app));
        })
    };
    let subscription = runtime.room.subscribe(on_frame, slow, relayout);
    // Asked after: a window that goes from here on ends the feed itself.
    if window.label() != crate::MAIN_WINDOW_LABEL || !main_window_is_on_screen(&app) {
        runtime.room.unsubscribe(subscription);
        return hidden();
    }
    let looked = app.clone();
    let layout = tauri::async_runtime::spawn_blocking(move || {
        refresh(&looked);
        let runtime = looked.state::<LightingRuntimeState>();
        let inner = runtime.room.lock();
        inner.layout.as_ref().map(|(_, layout)| layout.clone())
    })
    .await;
    match layout {
        Ok(layout) => RoomLightsSubscribeResult {
            subscription: Some(subscription),
            layout,
            status: CommandStatus::ok(ROOM_LIGHTS_SUBSCRIBED, "The room gets the lights' colours."),
        },
        Err(error) => {
            log::error!("[room-lights] the lights could not be read: {error}");
            runtime.room.unsubscribe(subscription);
            unopened(ROOM_LIGHTS_FAILED, "The lights could not be read.")
        }
    }
}

fn hidden() -> RoomLightsSubscribeResult {
    unopened(
        ROOM_LIGHTS_WINDOW_HIDDEN,
        "The main window is not on screen, so nobody sees the room.",
    )
}

fn unopened(code: &str, message: &str) -> RoomLightsSubscribeResult {
    RoomLightsSubscribeResult {
        subscription: None,
        layout: None,
        status: CommandStatus::ok(code, message),
    }
}

/// The page looks no more. One that says it late, after it asked again, ends nothing.
#[tauri::command]
pub fn unsubscribe_room_lights<R: Runtime>(
    app: AppHandle<R>,
    subscription: u32,
) -> RoomLightsUnsubscribeResult {
    if let Some(runtime) = app.try_state::<LightingRuntimeState>() {
        runtime.room.unsubscribe(subscription);
    }
    RoomLightsUnsubscribeResult {
        status: CommandStatus::ok(ROOM_LIGHTS_UNSUBSCRIBED, "The room gets no more colours."),
    }
}

/// A feed somebody looks at, for a worker with no app round it.
#[cfg(test)]
impl RoomFeed {
    pub(super) fn looked_at(
        cut: Cut,
        slow: bool,
        on_frame: impl Fn(Vec<u8>) + Send + Sync + 'static,
    ) -> Arc<Self> {
        let room = Arc::new(Self::default());
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Raw(bytes) = body {
                on_frame(bytes);
            }
            Ok(())
        });
        room.subscribe(channel, slow, Arc::new(|| {}));
        let ids = vec![None; cut.strips.len()];
        room.set_layout(cut, ids, Vec::new(), true);
        room
    }
}

/// What the command does, without a window.
#[cfg(test)]
pub(crate) fn look_for_tests<R: Runtime>(app: &AppHandle<R>, on_frame: Channel) -> u32 {
    let of = app.clone();
    let relayout = Arc::new(move || {
        let app = of.clone();
        tauri::async_runtime::spawn_blocking(move || refresh(&app));
    });
    let room = &app.state::<LightingRuntimeState>().room;
    let subscription = room.subscribe(on_frame, false, relayout);
    refresh(app);
    subscription
}

#[cfg(test)]
pub(crate) fn layout_for_tests<R: Runtime>(app: &AppHandle<R>) -> Option<RoomLightsLayout> {
    let runtime = app.state::<LightingRuntimeState>();
    let inner = runtime.room.lock();
    inner.layout.as_ref().map(|(_, layout)| layout.clone())
}

#[cfg(test)]
#[path = "room_feed_tests.rs"]
mod tests;
