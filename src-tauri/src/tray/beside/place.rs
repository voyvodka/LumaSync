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
