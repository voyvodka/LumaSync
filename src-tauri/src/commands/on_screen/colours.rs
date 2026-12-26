//! The lamps' colours for the overlay, as they are sent to the lights. A frame is four bytes for each lamp: its
//! entertainment channel, or for one of another brand the number the session has for it, red, green and blue as a
//! screen shows them. So a frame says by itself whose colours it has, whatever the bridge has numbered anew meanwhile.

use std::sync::Mutex;

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

use super::session::{emit_session, OnScreenState, ON_SCREEN_NOT_OPEN};
use crate::commands::lighting_mode::borrowed::Content;
use crate::commands::status::CommandStatus;

const ON_SCREEN_SUBSCRIBED: &str = "ON_SCREEN_SUBSCRIBED";

pub(crate) type LampColour = (u8, [u8; 3]);

struct Subscriber {
    channel: Channel,
    last: Vec<u8>,
}

#[derive(Default)]
pub(crate) struct ColourFeed(Mutex<Option<Subscriber>>);

impl ColourFeed {
    pub(crate) fn subscribe(&self, channel: Channel) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(Subscriber {
            channel,
            last: Vec::new(),
        });
    }

    pub(super) fn clear(&self) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    /// Sends the frame unless it repeats the last one. `false` when the page is gone.
    pub(crate) fn send(&self, lamps: &[LampColour]) -> bool {
        let mut inner = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let Some(subscriber) = inner.as_mut() else {
            return true;
        };
        let same = lamps.len() * 4 == subscriber.last.len()
            && subscriber
                .last
                .as_chunks::<4>()
                .0
                .iter()
                .zip(lamps)
                .all(|(was, (channel, colour))| was[0] == *channel && was[1..] == *colour);
        if same {
            return true;
        }
        subscriber.last.clear();
        for (channel, colour) in lamps {
            subscriber.last.push(*channel);
            subscriber.last.extend(colour);
        }
        let frame = InvokeResponseBody::Raw(subscriber.last.clone());
        subscriber.channel.send(frame).is_ok()
    }
}

/// Hands a frame from the worker to the overlay, at most one for each refresh of a screen and only while the gate
/// is open, and says where in the frame the picture lies.
pub fn send_frame<R: Runtime>(
    app: &AppHandle<R>,
    lamps: &[LampColour],
    others: &[(&str, [u8; 3])],
    content: Content,
) {
    let Some(state) = app.try_state::<OnScreenState>() else {
        return;
    };
    let mut lamps = lamps.to_vec();
    if !others.is_empty() {
        for (channel, light) in state.others() {
            let own = others.iter().find(|(id, _)| *id == light);
            lamps.extend(own.map(|&(_, colour)| (channel, colour)));
        }
    }
    if state.set_content(content) {
        emit_session(app);
    }
    if !state.feed.send(&lamps) {
        log::info!("[on-screen] the overlay's channel closed; its colours stop");
        state.drop_subscriber();
    }
}

/// The overlay takes the lamps' colours on a channel.
#[tauri::command]
pub fn subscribe_on_screen_colors<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    on_frame: Channel,
) -> CommandStatus {
    if app
        .state::<OnScreenState>()
        .subscribe(window.label(), on_frame)
    {
        CommandStatus::ok(ON_SCREEN_SUBSCRIBED, "The overlay gets the lamps' colours.")
    } else {
        CommandStatus::ok(ON_SCREEN_NOT_OPEN, "Nothing is being set on the screen.")
    }
}
