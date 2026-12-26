//! What a click on the icon comes to. Windows tells a double click as down, up, double, up, and takes the
//! focus from a window of ours with the press itself, before anybody knows what the click is for.

use std::time::{Duration, Instant};

/// The left button on the icon.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Heard {
    Down,
    Up,
    /// In place of the second `Down`.
    Double,
}

/// The main window as the click finds it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Window {
    Hidden,
    /// It was asked for and is not there yet.
    Coming,
    Beside,
    /// An ordinary one, wherever and however it is.
    Ordinary,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Act {
    Nothing,
    OpenBeside,
    CloseBeside,
    /// Forward as it is, unmoved and in its own size.
    BringForward,
}

/// How long before the button is heard of the focus can go: both come with the one press.
const SAME_PRESS: Duration = Duration::from_millis(200);

#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Clicks {
    pressed: Option<Instant>,
    released: Option<Instant>,
    double: bool,
    /// The window beside the icon closed because it lost the focus.
    closed: Option<Instant>,
}

impl Clicks {
    pub(super) fn window_closed(&mut self, now: Instant) {
        self.closed = Some(now);
    }

    /// `double_click` is how far apart the two clicks of one can be here.
    pub(super) fn hear(
        &mut self,
        now: Instant,
        heard: Heard,
        window: Window,
        double_click: Duration,
    ) -> Act {
        match heard {
            Heard::Down => {
                self.pressed = Some(now);
                Act::Nothing
            }
            Heard::Double => {
                self.pressed = Some(now);
                self.double = true;
                Act::Nothing
            }
            Heard::Up => {
                let released = self.released.replace(now);
                let double = std::mem::take(&mut self.double);
                let again = double || released.is_some_and(|at| now < at + double_click);
                self.act(window, again)
            }
        }
    }

    fn act(&self, window: Window, again: bool) -> Act {
        match window {
            Window::Coming => Act::Nothing,
            // The first click did what there was to do; the second one took the focus.
            Window::Beside | Window::Ordinary if again => Act::BringForward,
            Window::Hidden if again => Act::Nothing,
            Window::Beside => Act::CloseBeside,
            Window::Ordinary => Act::BringForward,
            Window::Hidden => match (self.closed, self.pressed) {
                // This very press closed it, by taking the focus from it.
                (Some(closed), Some(pressed)) if closed + SAME_PRESS >= pressed => Act::Nothing,
                _ => Act::OpenBeside,
            },
        }
    }
}

/// Whether the window beside the icon closes for a focus lost now. The second press of a double click takes
/// it from a window that has only just come, and while the LEDs are on screen the user looks at those.
pub(super) fn closes_for_lost_focus(
    now: Instant,
    shown: Instant,
    double_click: Duration,
    set_on_screen: bool,
) -> bool {
    !set_on_screen && now >= shown + double_click
}

/// When a focus that did not close it is looked at again: once the system has settled on another window, and
/// no earlier than a second click could still come.
pub(super) fn looks_again_at(now: Instant, shown: Instant, double_click: Duration) -> Instant {
    now.max(shown + double_click) + FOCUS_SETTLES_IN
}

/// The window library hears that the focus went before the system has given it to another window.
const FOCUS_SETTLES_IN: Duration = Duration::from_millis(100);
