//! The lamps' colours for the overlay, as they are sent to the lights. A frame is four bytes for each lamp: its
//! entertainment channel, red, green and blue as a screen shows them. So a frame says by itself whose colours it
//! has, whatever the bridge has numbered anew meanwhile.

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

    #[cfg(test)]
    pub(super) fn has_subscriber(&self) -> bool {
        self.0.lock().unwrap().is_some()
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
pub fn send_frame<R: Runtime>(app: &AppHandle<R>, lamps: &[LampColour], content: Content) {
    let Some(state) = app.try_state::<OnScreenState>() else {
        return;
    };
    if state.set_content(content) {
        emit_session(app);
    }
    if !state.feed.send(lamps) {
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

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;

    #[test]
    fn a_frame_says_whose_colours_it_has_and_a_repeat_is_not_sent() {
        let frames = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&frames);
        let feed = ColourFeed::default();
        assert!(feed.send(&[(3, [1, 2, 3])]), "nobody asked");
        feed.subscribe(Channel::new(move |body| {
            if let InvokeResponseBody::Raw(bytes) = body {
                seen.lock().unwrap().push(bytes);
            }
            Ok(())
        }));
        for frame in [
            vec![(3, [1, 2, 3]), (0, [9, 9, 9])],
            vec![(3, [1, 2, 3]), (0, [9, 9, 9])],
            vec![(4, [1, 2, 3]), (0, [9, 9, 9])],
            vec![],
            vec![],
        ] {
            assert!(feed.send(&frame));
        }
        let expected = [
            vec![3, 1, 2, 3, 0, 9, 9, 9],
            vec![4, 1, 2, 3, 0, 9, 9, 9],
            vec![],
        ];
        assert_eq!(*frames.lock().unwrap(), expected);
    }
}
