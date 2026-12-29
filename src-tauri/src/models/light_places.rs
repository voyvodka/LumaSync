//! Where the open room has the lights of other brands: a lamp or panels as a `LampStructure`, a row of zones as a
//! strip that is drawn (`src/shared/contracts/roomMap.ts`). What each takes of the picture goes by it, as a Hue lamp's
//! does. docs/architecture/room-map.md, "A light of another brand stands as a Hue lamp does".

use std::collections::BTreeMap;

use lights::shape::Shape;
use serde::Deserialize;
use serde_json::{Map, Value};

use crate::lights::looks::Look;

use super::room_map::{HueFixture, HueLookAt, TvAnchorPlacement};

/// The whole of a lamp whose zones lie in a row, in metres: nobody has said how long it is.
const ROW_M: f64 = 0.4;
/// A run with no height of its own lies at the skirting, or behind the screen where it is as near to it as this.
const SKIRTING_M: f64 = 0.1;
const BEHIND_SCREEN_M: f64 = 1.0;
/// A pole nobody has said the tape's length on.
const POLE_M: f64 = 1.0;

/// Right on the plan, away from the screen's wall and up, in metres.
pub type Spot = [f64; 3];

#[derive(Clone, Debug, PartialEq)]
pub struct LightPlace {
    pub light_id: String,
    /// The strip behind the screen, whose LEDs may be laid out round it.
    pub is_backlight: bool,
    pub stands: Stands,
    /// How a device was laid out as a strip before, which it is again once it is none.
    before: Option<Box<LightPlace>>,
    /// A strip that stays one whatever its light is: locked, or found to be a device while it was.
    is_kept: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Stands {
    Lamp {
        at: Spot,
        /// Degrees clockwise from the screen's wall. Absent: the wall it is nearest to.
        facing: Option<f64>,
        lies: bool,
        fixture: Option<HueFixture>,
        look: Option<HueLookAt>,
    },
    /// Its first zone at the first of them, its last at the last.
    Run(Vec<Spot>),
}

fn number(entry: &Value, key: &str) -> Option<f64> {
    entry.get(key)?.as_f64().filter(|value| value.is_finite())
}

fn lamp(entry: &Value) -> Option<Stands> {
    let at = [
        number(entry, "x")?,
        number(entry, "y")?,
        number(entry, "mountHeightMeters")?,
    ];
    Some(Stands::Lamp {
        at,
        facing: number(entry, "facing"),
        lies: entry.get("lying") == Some(&Value::Bool(true)),
        fixture: entry
            .get("fixture")
            .and_then(|fixture| HueFixture::deserialize(fixture).ok()),
        look: entry.get("lookAt").and_then(HueLookAt::read),
    })
}

/// `resolveStripCorners` and `resolveStripRises`: one that cannot be read makes the run straight, or level.
fn run(entry: &Value, base: f64) -> Option<Stands> {
    let point = |x: &str, y: &str| Some((number(entry, x)?, number(entry, y)?));
    let start = point("startX", "startY")?;
    let round = |wrap: &Value| {
        let turns = number(wrap, "diameterMeters")? * number(wrap, "turns")?;
        (turns > 0.0).then_some(std::f64::consts::PI * turns)
    };
    if let Some((wrap, round)) = entry
        .get("wrap")
        .and_then(|wrap| Some((wrap, round(wrap)?)))
    {
        let density = number(entry, "ledsPerMeter").filter(|density| *density >= 1.0);
        let by_density = density.and_then(|density| Some(number(entry, "ledCount")? / density));
        let length = by_density.or_else(|| number(wrap, "lengthMeters"));
        let high = length.map_or(POLE_M, |length| {
            (length * length - round * round).max(0.0).sqrt()
        });
        return Some(Stands::Run(vec![
            [start.0, start.1, base],
            [start.0, start.1, base + high],
        ]));
    }
    let corners: Vec<(f64, f64)> = entry
        .get("corners")
        .and_then(Value::as_array)
        .and_then(|corners| {
            let read = |corner| Some((number(corner, "x")?, number(corner, "y")?));
            corners.iter().map(read).collect()
        })
        .unwrap_or_default();
    let rises: Vec<f64> = entry
        .get("rises")
        .and_then(Value::as_array)
        .and_then(|rises| rises.iter().map(Value::as_f64).collect::<Option<Vec<_>>>())
        .filter(|rises| rises.len() == corners.len() + 1)
        .unwrap_or_else(|| vec![0.0; corners.len() + 1]);
    let end = point("endX", "endY")?;
    let points = std::iter::once(start).chain(corners).chain([end]);
    let heights = std::iter::once(0.0).chain(rises);
    let points = points
        .zip(heights)
        .map(|((x, y), rise)| [x, y, base + rise]);
    Some(Stands::Run(points.collect()))
}

/// Each light as what it is now, whatever the room was told as it was put there. A device is no run of zones, though it
/// was laid out as one once.
pub fn with_looks(mut places: Vec<LightPlace>, looks: &BTreeMap<String, Look>) -> Vec<LightPlace> {
    for place in &mut places {
        let look = looks.get(&place.light_id);
        // Nothing but its brand says what it is once the user's pick is taken back: that is no device either.
        let is_none = look.is_none_or(|look| look.is_guess || !look.is.is_device());
        if let Some(before) = place.before.take().filter(|_| is_none) {
            *place = *before;
        }
        let Some(Look { is, is_guess }) = look else {
            continue;
        };
        match &mut place.stands {
            Stands::Lamp { fixture, .. } => *fixture = Some(*is),
            // One that only its brand says something of is what it was laid out as.
            Stands::Run(points) if is.is_device() && !is_guess && !place.is_kept => {
                let at = points.first().copied().unwrap_or_default();
                place.is_backlight = false;
                place.stands = Stands::Lamp {
                    at,
                    facing: None,
                    lies: false,
                    fixture: Some(*is),
                    look: None,
                };
            }
            Stands::Run(_) => {}
        }
    }
    places
}

/// The first object that names a light is its place. `screen`: how high the middle of the screen is.
pub fn light_places(
    room: &Map<String, Value>,
    tv: Option<&TvAnchorPlacement>,
    screen: f64,
) -> Vec<LightPlace> {
    let entries = |key: &str| {
        room.get(key)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
    };
    let named = |entry: &Value| {
        let id = entry.get("lightId")?.as_str()?;
        (!id.is_empty()).then(|| id.to_string())
    };
    let lamps = entries("structures").filter(|entry| entry["kind"] == "lamp");
    // Absent is not `null`, which says that no strip is behind it.
    let binding = room
        .get("tvAnchor")
        .and_then(|tv| tv.get("backlightStripId"));
    let laid_out = |entry: &Value| {
        let height = number(entry, "mountHeightMeters").filter(|height| *height >= 0.0);
        let middle = |from: &str, to: &str| Some((number(entry, from)? + number(entry, to)?) / 2.0);
        let is_near = tv.is_some_and(|tv| {
            let (x, y) = (middle("startX", "endX"), middle("startY", "endY"));
            x.zip(y).is_some_and(|(x, y)| {
                let (dx, dy) = (x - tv.x - tv.width / 2.0, y - tv.y - tv.height / 2.0);
                dx.hypot(dy) <= BEHIND_SCREEN_M
            })
        });
        let is_behind = height.is_none() && is_near;
        let base = height.unwrap_or(if is_behind { screen } else { SKIRTING_M });
        Some(LightPlace {
            light_id: named(entry)?,
            is_backlight: binding.map_or(is_behind, |id| *id == entry["stripId"]),
            stands: run(entry, base)?,
            before: None,
            is_kept: entry["locked"] == true || !entry["laidAs"].is_null(),
        })
    };
    let runs = entries("usbStrips").filter_map(laid_out);
    let lamps = lamps.filter_map(|entry| {
        let light_id = named(entry)?;
        let stays =
            entry["locked"] == true || !matches!(entry["laidAs"].as_str(), None | Some("device"));
        let before = entry.get("strip").filter(|_| !stays).and_then(laid_out);
        let before = before.filter(|before| before.light_id == light_id);
        let is_backlight = entry["isStripBacklight"] == true;
        Some(LightPlace {
            is_backlight: false,
            stands: lamp(entry)?,
            before: before.map(|before| {
                Box::new(LightPlace {
                    is_backlight: is_backlight || before.is_backlight,
                    ..before
                })
            }),
            is_kept: false,
            light_id,
        })
    });
    let mut places: Vec<LightPlace> = Vec::new();
    for place in lamps.chain(runs) {
        if places.iter().all(|other| other.light_id != place.light_id) {
            places.push(place);
        }
    }
    places
}

fn between(from: Spot, to: Spot, share: f64) -> Spot {
    std::array::from_fn(|axis| from[axis] + (to[axis] - from[axis]) * share)
}

/// `count` spots along the run, each in the middle of its own part of it.
fn along(points: &[Spot], count: usize) -> Vec<Spot> {
    let apart = |a: &Spot, b: &Spot| {
        (0..3)
            .map(|axis| (b[axis] - a[axis]).powi(2))
            .sum::<f64>()
            .sqrt()
    };
    let whole: f64 = points.windows(2).map(|leg| apart(&leg[0], &leg[1])).sum();
    let spot = |zone: usize| {
        let mut left = whole * (zone as f64 + 0.5) / count as f64;
        for leg in points.windows(2) {
            let length = apart(&leg[0], &leg[1]);
            if left <= length && length > 0.0 {
                return between(leg[0], leg[1], left / length);
            }
            left -= length;
        }
        points.last().copied().unwrap_or_default()
    };
    (0..count).map(spot).collect()
}

impl Stands {
    /// Where each zone of a light of `shape` stands, in a room `width` by `depth`. Cells keep their places to each other
    /// on a face along the wall that is faced, as someone before it sees them.
    pub fn zones(&self, shape: &Shape, width: f64, depth: f64) -> Vec<Spot> {
        let (at, facing, lies, fixture) = match self {
            Self::Run(points) => return along(points, shape.zones()),
            Self::Lamp {
                at,
                facing,
                lies,
                fixture,
                ..
            } => (*at, *facing, *lies, *fixture),
        };
        let [x, y, height] = at;
        let walls = [(y, 0.0), (width - x, 90.0), (depth - y, 180.0), (x, 270.0)];
        let nearest = walls.into_iter().min_by(|a, b| a.0.total_cmp(&b.0));
        let faced = facing.unwrap_or(nearest.map_or(0.0, |(_, wall)| wall));
        let (sin, cos) = faced.to_radians().sin_cos();
        let on_face = |right: f64, up: f64| [x + cos * right, y + sin * right, height + up];
        match shape {
            Shape::Point => vec![at],
            Shape::Surface { cells } => cells
                .iter()
                .map(|cell| on_face(f64::from(cell.x), f64::from(cell.y)))
                .collect(),
            Shape::Chain { zones } => {
                let stands = !lies
                    && matches!(
                        fixture,
                        Some(
                            HueFixture::PlayBar
                                | HueFixture::Signe
                                | HueFixture::FloorLamp
                                | HueFixture::GlowColumn
                        )
                    );
                let half = ROW_M / 2.0;
                let ends = if stands {
                    [on_face(0.0, -half), on_face(0.0, half)]
                } else {
                    [on_face(-half, 0.0), on_face(half, 0.0)]
                };
                along(&ends, usize::from(*zones))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use lights::shape::Cell;
    use serde_json::json;

    use super::*;

    fn places(room: Value) -> Vec<LightPlace> {
        light_places(room.as_object().unwrap(), None, 1.0)
    }

    /// Wrong light: a headset put on the wall as lines of light, or as a strip, by a build that knew no device.
    #[test]
    fn a_light_that_is_a_device_is_one_whatever_the_room_was_told() {
        let state = json!({ "lights": { "rows": [
            { "id": "a", "brand": "lamp_array", "on": true, "known": { "name": "Logitech G733 Gaming Headset" } },
            { "id": "b", "brand": "lamp_array", "on": true, "known": { "name": "G733", "partKind": "headset" } },
            { "id": "c", "brand": "lamp_array", "on": true, "look": "bulb", "known": { "partKind": "headset" } },
            { "id": "d", "brand": "govee", "on": true, "known": { "model": "H6076" } },
            { "id": "e", "brand": "lamp_array", "on": true, "known": { "name": "LED Controller" } },
            { "id": "f", "brand": "lamp_array", "on": true, "known": { "partKind": "headset" } },
            { "id": "g", "brand": "lamp_array", "on": true, "look": "lightstrip" },
            { "id": "i", "brand": "twinkly", "on": true, "known": { "name": "Tree" } },
            { "id": "h", "brand": "asus", "on": true, "known": { "name": "Header 1" } },
        ] } });
        let looks = crate::lights::looks::looks_in(state.as_object().unwrap());
        let lamp = |id: &str| json!({ "id": id, "kind": "lamp", "lightId": id, "x": 1.0, "y": 0.0, "mountHeightMeters": 1.4, "fixture": "lightLines" });
        let strip = |id: &str, locked: bool| json!({ "stripId": id, "lightId": id, "startX": 0.0, "startY": 0.0, "endX": 2.0, "endY": 0.0, "mountHeightMeters": 1.0, "locked": locked });
        let mut was_a_strip = lamp("g");
        was_a_strip["strip"] = strip("g", false);
        let mut is_automatic = lamp("i");
        is_automatic["strip"] = strip("i", false);
        let room = json!({
            "structures": [lamp("a"), lamp("c"), lamp("d"), was_a_strip, is_automatic],
            "usbStrips": [strip("b", false), strip("e", false), strip("f", true), strip("h", false)],
        });
        let is: BTreeMap<String, Option<HueFixture>> = with_looks(places(room), &looks)
            .into_iter()
            .map(|place| match place.stands {
                Stands::Lamp { fixture, .. } => (place.light_id, fixture),
                Stands::Run(_) => (place.light_id, None),
            })
            .collect();
        let headset = Some(HueFixture::Headset);
        // The last five are strips: guessed, locked, one again, a header, and one whose pick was taken back.
        let as_they_are = [
            headset,
            headset,
            Some(HueFixture::Bulb),
            Some(HueFixture::Signe),
            None,
            None,
            None,
            None,
            None,
        ];
        assert_eq!(is.into_values().collect::<Vec<_>>(), as_they_are);
    }

    #[test]
    fn a_lamp_and_a_run_are_where_the_room_has_them_and_the_first_place_of_a_light_counts() {
        let places = places(json!({
            "structures": [
                { "id": "w", "kind": "window", "x": 1.0, "y": 0.0 },
                { "id": "a", "kind": "lamp", "lightId": "panels", "x": 1.0, "y": 0.2, "mountHeightMeters": 1.5, "lookAt": { "dx": 0.1, "dy": 0.0 } },
                { "id": "b", "kind": "lamp", "lightId": "panels", "x": 4.0, "y": 3.0, "mountHeightMeters": 0.0 },
                { "id": "c", "kind": "lamp", "x": 2.0, "y": 2.0, "mountHeightMeters": 1.0 },
            ],
            "usbStrips": [
                { "stripId": "s", "lightId": "row", "startX": 0.0, "startY": 0.0, "endX": 2.0, "endY": 2.0, "mountHeightMeters": 0.5,
                  "corners": [{ "x": 2.0, "y": 0.0 }], "rises": [0.0, 1.0] },
            ],
        }));
        let [panels, row] = &places[..] else {
            panic!("{places:?}")
        };
        let cell = |x, y| Cell { x, y, size: 0.1 };
        let shape = Shape::Surface {
            cells: vec![cell(-0.5, 0.0), cell(0.5, 0.25)],
        };
        // On the screen's wall what is on the right of its face is on the right of the room.
        assert_eq!(
            panels.stands.zones(&shape, 5.0, 4.0),
            [[0.5, 0.2, 1.5], [1.5, 0.2, 1.75]]
        );
        assert!(matches!(panels.stands, Stands::Lamp { look: Some(_), .. }));
        let zones = row.stands.zones(&Shape::Chain { zones: 4 }, 5.0, 4.0);
        assert_eq!(zones[0][1..], [0.0, 0.5]);
        assert!(zones[0][0] < zones[1][0] && zones[3][0] == 2.0 && zones[3][1] > 1.0);
        assert!(zones[3][2] > zones[2][2] && zones[2][2] > 0.5);
    }
}
