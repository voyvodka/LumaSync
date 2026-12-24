/// One lit place of a light, in metres on its own face: x right, y up, seen from the front.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Cell {
    pub x: f32,
    pub y: f32,
    pub size: f32,
}

/// What the light is, in zones: the colours it can show at once. A place on the device without a lamp
/// is no zone; the driver fills it with black when it packs a frame.
#[derive(Clone, Debug, PartialEq)]
pub enum Shape {
    /// One colour, wherever the user puts it.
    Point,
    /// Zones along a run whose bends the device does not know.
    Chain { zones: u16 },
    /// Zones at true places on one rigid face: panels, tiles, a matrix.
    Surface { cells: Vec<Cell> },
}

/// As many as one light may have.
pub const MOST_ZONES: usize = 4096;
/// Metres from the middle of its own face.
const FARTHEST: f32 = 100.0;

impl Shape {
    /// It has zones, not too many, and all of them are somewhere.
    pub fn is_sound(&self) -> bool {
        let near = |place: f32| place.abs() < FARTHEST;
        (1..=MOST_ZONES).contains(&self.zones())
            && match self {
                Self::Surface { cells } => cells
                    .iter()
                    .all(|cell| near(cell.x) && near(cell.y) && cell.size > 0.0 && near(cell.size)),
                _ => true,
            }
    }

    pub fn zones(&self) -> usize {
        match self {
            Self::Point => 1,
            Self::Chain { zones } => usize::from(*zones),
            Self::Surface { cells } => cells.len(),
        }
    }
}

/// Who said how many zones there are. A count from a table can be wrong.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CountFrom {
    Device,
    Table,
    User,
}
