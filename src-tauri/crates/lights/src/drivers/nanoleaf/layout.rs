//! Where the lit places of a wall are.
use serde_json::Value;

use crate::shape::Cell;

const STRIP: i64 = 29;

/// Millimetres per layout unit and the width in units. `None`: it has no light of its own.
fn panel(kind: i64) -> Option<(f32, f32)> {
    Some(match kind {
        // The microphone, the controllers and the connectors.
        1 | 12 | 16 | 19 | 20 => return None,
        0 => (1.60, 150.0),
        2..=4 => (1.50, 100.0),
        9 | 15 => (1.716, 67.0),
        17 => (1.81, 154.0),
        18 => (1.81, 77.0),
        30..=32 => (1.667, 180.0),
        // A kind this build does not know has light more likely than not. Blocks, whose numbers are not
        // published, join Shapes.
        _ => (1.716, 134.0),
    })
}

/// The ids in the order of the zones, and the places. No places: a strip behind a TV, whose layout is a
/// drawing and no measure.
pub fn read(layout: &Value) -> Option<(Vec<u16>, Option<Vec<Cell>>)> {
    let turned = layout["globalOrientation"]["value"].as_f64().unwrap_or(0.0) as f32;
    let (sin, cos) = turned.to_radians().sin_cos();
    let mut places = Vec::new();
    for place in layout["layout"]["positionData"].as_array()? {
        let kind = place["shapeType"].as_i64()?;
        let Some((millimetres, width)) = panel(kind) else {
            continue;
        };
        let id = u16::try_from(place["panelId"].as_u64()?).ok()?;
        let (x, y) = (place["x"].as_f64()? as f32, place["y"].as_f64()? as f32);
        let metres = millimetres / 1000.0;
        // The wall is the layout turned by minus the orientation set in the vendor's app; y is up.
        let cell = Cell {
            x: (x * cos + y * sin) * metres,
            y: (y * cos - x * sin) * metres,
            size: width * metres,
        };
        places.push((kind, id, cell));
    }
    if places.is_empty() {
        return None;
    }
    if places.iter().all(|(kind, ..)| *kind == STRIP) {
        let mut ids: Vec<u16> = places.iter().map(|(_, id, _)| *id).collect();
        ids.sort_unstable();
        return Some((ids, None));
    }
    let (ids, cells) = places.into_iter().map(|(_, id, cell)| (id, cell)).unzip();
    Some((ids, Some(cells)))
}
