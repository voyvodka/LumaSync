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
    leds_on_screen: bool,
) -> bool {
    !leds_on_screen && now >= shown + double_click
}

/// When a focus that did not close it is looked at again: once the system has settled on another window, and
/// no earlier than a second click could still come.
pub(super) fn looks_again_at(now: Instant, shown: Instant, double_click: Duration) -> Instant {
    now.max(shown + double_click) + FOCUS_SETTLES_IN
}

/// The window library hears that the focus went before the system has given it to another window.
const FOCUS_SETTLES_IN: Duration = Duration::from_millis(100);

#[cfg(test)]
mod tests {
    use super::*;

    const DOUBLE: Duration = Duration::from_millis(500);
    const MS: Duration = Duration::from_millis(1);

    struct Mouse {
        clicks: Clicks,
        now: Instant,
        window: Window,
        acts: Vec<Act>,
    }

    impl Mouse {
        fn over(window: Window) -> Self {
            Self {
                clicks: Clicks::default(),
                now: Instant::now() + 1000 * MS,
                window,
                acts: Vec::new(),
            }
        }

        fn hear(&mut self, after: u32, heard: Heard) -> &mut Self {
            self.now += after * MS;
            let act = self.clicks.hear(self.now, heard, self.window, DOUBLE);
            match act {
                Act::OpenBeside => self.window = Window::Beside,
                Act::CloseBeside => self.window = Window::Hidden,
                Act::Nothing | Act::BringForward => {}
            }
            if heard == Heard::Up {
                self.acts.push(act);
            }
            self
        }

        fn click(&mut self, after: u32) -> &mut Self {
            self.hear(after, Heard::Down).hear(60, Heard::Up)
        }

        fn double_click(&mut self, after: u32) -> &mut Self {
            self.click(after)
                .hear(120, Heard::Double)
                .hear(60, Heard::Up)
        }

        /// The press takes the focus from the window, a moment before or after it is heard.
        fn click_that_takes_the_focus(&mut self, after: u32, before: bool) -> &mut Self {
            if before {
                self.now += after * MS;
                self.lose_focus();
                self.hear(5, Heard::Down);
            } else {
                self.hear(after, Heard::Down);
                self.now += 5 * MS;
                self.lose_focus();
            }
            self.hear(60, Heard::Up)
        }

        fn lose_focus(&mut self) {
            assert_eq!(self.window, Window::Beside);
            self.window = Window::Hidden;
            self.clicks.window_closed(self.now);
        }
    }

    #[test]
    fn a_click_opens_it_and_a_later_one_closes_it() {
        let mut mouse = Mouse::over(Window::Hidden);
        mouse.click(0).click(2000).click(2000);
        assert_eq!(
            mouse.acts,
            [Act::OpenBeside, Act::CloseBeside, Act::OpenBeside]
        );
    }

    /// The press on the icon has closed it already: opened again by the release, it could never be closed.
    #[test]
    fn a_click_that_closed_it_by_taking_the_focus_does_not_open_it_again() {
        for before in [true, false] {
            let mut mouse = Mouse::over(Window::Hidden);
            mouse
                .click(0)
                .click_that_takes_the_focus(2000, before)
                .click(2000);
            assert_eq!(
                mouse.acts,
                [Act::OpenBeside, Act::Nothing, Act::OpenBeside],
                "before: {before}"
            );
        }

        // Closed by a click elsewhere, a while ago.
        let mut mouse = Mouse::over(Window::Hidden);
        mouse.click(0);
        mouse.now += 2000 * MS;
        mouse.lose_focus();
        mouse.click(400);
        assert_eq!(mouse.acts, [Act::OpenBeside, Act::OpenBeside]);
    }

    #[test]
    fn a_double_click_is_one() {
        let mut mouse = Mouse::over(Window::Hidden);
        mouse.double_click(0);
        assert_eq!(mouse.acts, [Act::OpenBeside, Act::BringForward]);
        assert_eq!(mouse.window, Window::Beside);

        // The next one closes it, and a third click in a hurry changes nothing.
        mouse.acts.clear();
        mouse.double_click(2000).click(150);
        assert_eq!(mouse.acts, [Act::CloseBeside, Act::Nothing, Act::Nothing]);
    }

    #[test]
    fn a_window_on_its_way_is_not_asked_for_twice() {
        let mut mouse = Mouse::over(Window::Coming);
        mouse.double_click(0).click(2000);
        assert_eq!(mouse.acts, [Act::Nothing; 3]);
    }

    #[test]
    fn an_open_window_only_comes_forward() {
        let mut mouse = Mouse::over(Window::Ordinary);
        mouse.click(0).click(2000).double_click(2000);
        assert_eq!(mouse.acts, [Act::BringForward; 4]);
    }

    #[test]
    fn the_focus_counts_once_a_second_click_can_no_longer_come() {
        let shown = Instant::now();
        for (after, leds_on_screen, closes) in [
            (0, false, false),
            (499, false, false),
            (500, false, true),
            (60_000, false, true),
            (60_000, true, false),
        ] {
            assert_eq!(
                closes_for_lost_focus(shown + after * MS, shown, DOUBLE, leds_on_screen),
                closes,
                "{after} ms"
            );
        }
        // A click elsewhere right after it came: nothing more is heard of the focus.
        for (after, again) in [(0, 600), (300, 600), (500, 600), (900, 1000)] {
            let at = looks_again_at(shown + after * MS, shown, DOUBLE);
            assert_eq!(at, shown + again * MS, "{after} ms");
            assert!(closes_for_lost_focus(at, shown, DOUBLE, false));
        }
    }
}
