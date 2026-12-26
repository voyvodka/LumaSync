//! Where the compact window stands beside the tray icon. In physical pixels of the desktop, which can be
//! negative on a second display.

use tauri::LogicalSize;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Rect {
    pub(super) left: i32,
    pub(super) top: i32,
    pub(super) right: i32,
    pub(super) bottom: i32,
}

impl Rect {
    pub(super) fn at((x, y): (i32, i32), (width, height): (u32, u32)) -> Self {
        Self {
            left: x,
            top: y,
            right: x + width as i32,
            bottom: y + height as i32,
        }
    }

    pub(super) fn centre(&self) -> (i32, i32) {
        ((self.left + self.right) / 2, (self.top + self.bottom) / 2)
    }

    pub(super) fn holds(&self, (x, y): (i32, i32)) -> bool {
        (self.left..self.right).contains(&x) && (self.top..self.bottom).contains(&y)
    }

    fn width(&self) -> i32 {
        self.right - self.left
    }

    fn height(&self) -> i32 {
        self.bottom - self.top
    }
}

/// The display the icon is on.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Screen {
    pub(super) whole: Rect,
    /// Without the taskbar, unless that hides itself.
    pub(super) work: Rect,
    pub(super) scale: f64,
}

/// To the taskbar and to the edges of the screen, in logical pixels, as the system's own flyouts have it.
const GAP: f64 = 12.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Side {
    Bottom,
    Top,
    Left,
    Right,
}

/// The side the taskbar is on: where it takes room from the work area, the one nearest to the icon, else
/// simply the nearest, for a bar that hides itself.
fn side_of((x, y): (i32, i32), screen: &Screen) -> Side {
    let Screen { whole, work, .. } = screen;
    let sides = [
        (Side::Bottom, whole.bottom - work.bottom, whole.bottom - y),
        (Side::Top, work.top - whole.top, y - whole.top),
        (Side::Left, work.left - whole.left, x - whole.left),
        (Side::Right, whole.right - work.right, whole.right - x),
    ];
    let nearest = |taken: bool| {
        let sides = sides.iter().filter(|(_, room, _)| !taken || *room > 0);
        sides
            .min_by_key(|(_, _, distance)| *distance)
            .map(|side| side.0)
    };
    nearest(true).or(nearest(false)).unwrap_or(Side::Bottom)
}

/// The window's place for `size`, which is made smaller where the screen is. `flyout` is the list behind
/// the taskbar's ^, when the icon is in it: the window stands clear of that too, as long as there is room.
pub(super) fn beside(
    icon: Rect,
    flyout: Option<Rect>,
    screen: &Screen,
    size: (u32, u32),
) -> ((i32, i32), (u32, u32)) {
    let gap = (GAP * screen.scale).round() as i32;
    let work = screen.work;
    let width = (size.0 as i32).min(work.width() - 2 * gap);
    let height = (size.1 as i32).min(work.height() - 2 * gap);
    let side = side_of(icon.centre(), screen);
    let anchor = flyout.unwrap_or(icon);

    let away = match side {
        Side::Bottom => work.bottom.min(anchor.top) - gap - height,
        Side::Top => work.top.max(anchor.bottom) + gap,
        Side::Left => work.left.max(anchor.right) + gap,
        Side::Right => work.right.min(anchor.left) - gap - width,
    };
    let (x, y) = icon.centre();
    let (left, top) = match side {
        Side::Bottom | Side::Top => (x - width / 2, away),
        Side::Left | Side::Right => (away, y - height / 2),
    };
    // Where there is no room clear of the list it stands over it, as little as can be: the list closes as the
    // window takes the focus.
    let left = left.min(work.right - gap - width).max(work.left + gap);
    let top = top.min(work.bottom - gap - height).max(work.top + gap);
    ((left, top), (width as u32, height as u32))
}

/// The window's smallest size, in logical pixels, where the screen left it only `size`: a floor above that
/// would hold it larger than its place.
pub(super) fn floor_within(
    min: LogicalSize<f64>,
    size: (u32, u32),
    scale: f64,
) -> LogicalSize<f64> {
    LogicalSize::new(
        min.width.min(f64::from(size.0) / scale),
        min.height.min(f64::from(size.1) / scale),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const COMPACT: (u32, u32) = (320, 480);

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> Rect {
        Rect {
            left,
            top,
            right,
            bottom,
        }
    }

    fn screen(whole: Rect, work: Rect, scale: f64) -> Screen {
        Screen { whole, work, scale }
    }

    #[test]
    fn it_stands_by_the_icon_on_whichever_side_the_taskbar_is() {
        let hd = rect(0, 0, 1920, 1080);
        for (name, work, icon, at) in [
            (
                "bottom, in the corner",
                rect(0, 0, 1920, 1032),
                rect(1700, 1032, 1732, 1080),
                (1556, 540),
            ),
            (
                "bottom, too near to the edge to be centred",
                rect(0, 0, 1920, 1032),
                rect(1880, 1032, 1912, 1080),
                (1588, 540),
            ),
            (
                "top",
                rect(0, 48, 1920, 1080),
                rect(1700, 0, 1732, 48),
                (1556, 60),
            ),
            (
                "left",
                rect(62, 0, 1920, 1080),
                rect(0, 900, 62, 932),
                (74, 588),
            ),
            (
                "right",
                rect(0, 0, 1858, 1080),
                rect(1858, 500, 1920, 532),
                (1526, 276),
            ),
        ] {
            let screen = screen(hd, work, 1.0);
            assert_eq!(
                beside(icon, None, &screen, COMPACT),
                (at, COMPACT),
                "{name}"
            );
        }
    }

    /// Nothing tells its side but the icon, and it is on top of the work area while it is out.
    #[test]
    fn a_bar_that_hides_itself_is_not_covered() {
        let hd = rect(0, 0, 1920, 1080);
        let screen = screen(hd, hd, 1.0);
        for (icon, at) in [
            (rect(1500, 1036, 1532, 1076), (1356, 544)),
            (rect(1500, 4, 1532, 44), (1356, 56)),
            (rect(4, 500, 44, 532), (56, 276)),
            (rect(1876, 500, 1916, 532), (1544, 276)),
        ] {
            assert_eq!(beside(icon, None, &screen, COMPACT).0, at, "{icon:?}");
        }
    }

    #[test]
    fn each_display_has_its_own_place_and_scale() {
        // Left of the main one, at 150 %, its taskbar at the bottom.
        let left = screen(rect(-2560, -200, 0, 1240), rect(-2560, -200, 0, 1168), 1.5);
        let icon = rect(-400, 1168, -352, 1240);
        let size = (480, 720);
        assert_eq!(beside(icon, None, &left, size), ((-616, 430), size));

        // Above it, at 200 %, with the bar at the top.
        let above = screen(rect(0, -2160, 3840, 0), rect(0, -2064, 3840, 0), 2.0);
        let icon = rect(3700, -2160, 3764, -2064);
        let size = (640, 960);
        assert_eq!(beside(icon, None, &above, size), ((3176, -2040), size));
    }

    /// The list opens over the taskbar, and an icon in it is nowhere near the edge.
    #[test]
    fn it_stands_clear_of_the_list_behind_the_arrow() {
        let hd = screen(rect(0, 0, 1920, 1080), rect(0, 0, 1920, 1032), 1.0);
        let flyout = rect(1560, 860, 1760, 1020);
        let icon = rect(1700, 940, 1740, 980);
        let ((x, y), size) = beside(icon, Some(flyout), &hd, COMPACT);
        assert_eq!((x, y), (1560, 368));
        assert!(y + size.1 as i32 <= flyout.top);

        // No room over it: it covers the list rather than leaving the screen.
        let low = screen(rect(0, 0, 1366, 640), rect(0, 0, 1366, 592), 1.0);
        let flyout = rect(1000, 420, 1200, 580);
        let icon = rect(1100, 500, 1140, 540);
        let ((x, y), size) = beside(icon, Some(flyout), &low, COMPACT);
        assert_eq!(((x, y), size), ((960, 12), COMPACT));
    }

    #[test]
    fn a_screen_too_small_for_it_makes_it_smaller_and_never_loses_it() {
        let tiny = screen(rect(0, 0, 800, 480), rect(0, 0, 800, 432), 1.0);
        let ((x, y), size) = beside(rect(700, 432, 732, 480), None, &tiny, COMPACT);
        assert_eq!(size, (320, 408));
        assert_eq!((x, y), (468, 12));
        let compact = LogicalSize::new(320.0, 460.0);
        let floor = floor_within(compact, size, 1.0);
        assert_eq!(floor, LogicalSize::new(320.0, 408.0));
    }

    #[test]
    fn its_floor_is_its_own_where_there_is_room() {
        // At 150 %.
        let compact = LogicalSize::new(320.0, 460.0);
        assert_eq!(floor_within(compact, (480, 720), 1.5), compact);
        let short = floor_within(compact, (480, 600), 1.5);
        assert_eq!(short, LogicalSize::new(320.0, 400.0));
    }
}
