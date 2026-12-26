//! Where a light stands: the nine spots, and the guess for one nobody placed.

use super::assumptions::FIRST_POINT_IS_LEFT_OR_LOW;
use super::wire::{HueAreaPlaceFrom, HueAreaPoint, HueAreaSpot};

/// Beside the screen, and as far from the middle as a lamp usually gets.
const SIDE: f64 = 0.8;
const FRONT: f64 = 0.9;
const BACK: f64 = -0.8;

/// The height of a screen that nobody placed: 40 % of the room's
/// (`DEFAULT_TV_MOUNT_HEIGHT_FRACTION`).
const SCREEN_HEIGHT: f64 = -0.2;
const FLOOR_LAMP_HEIGHT: f64 = 0.0;
const CEILING: f64 = 1.0;

/// How far a strip reaches to each side of its middle.
const STRIP_REACH: f64 = 0.4;
/// The two ends of a light that stands on the floor.
const STANDING: [f64; 2] = [-0.9, 0.2];

const SPOTS: [(HueAreaSpot, f64, f64); 9] = [
    (HueAreaSpot::FrontLeft, -SIDE, FRONT),
    (HueAreaSpot::FrontMiddle, 0.0, FRONT),
    (HueAreaSpot::FrontRight, SIDE, FRONT),
    (HueAreaSpot::MiddleLeft, -SIDE, 0.0),
    (HueAreaSpot::Middle, 0.0, 0.0),
    (HueAreaSpot::MiddleRight, SIDE, 0.0),
    (HueAreaSpot::BackLeft, -SIDE, BACK),
    (HueAreaSpot::BackMiddle, 0.0, BACK),
    (HueAreaSpot::BackRight, SIDE, BACK),
];

pub(super) fn middle_of(points: &[HueAreaPoint]) -> HueAreaPoint {
    let count = points.len().max(1) as f64;
    let mean = |of: fn(&HueAreaPoint) -> f64| points.iter().map(of).sum::<f64>() / count;
    HueAreaPoint {
        x: mean(|p| p.x),
        y: mean(|p| p.y),
        z: mean(|p| p.z),
    }
}

/// The spot nearest to the middle of `points`.
pub(super) fn spot_of(points: &[HueAreaPoint]) -> HueAreaSpot {
    let middle = middle_of(points);
    let away = |x: f64, y: f64| (x - middle.x).powi(2) + (y - middle.y).powi(2);
    let nearest = SPOTS
        .iter()
        .min_by(|a, b| away(a.1, a.2).total_cmp(&away(b.1, b.2)));
    nearest.map_or(HueAreaSpot::Middle, |(spot, ..)| *spot)
}

pub(super) fn moved_to(points: &[HueAreaPoint], spot: HueAreaSpot) -> Vec<HueAreaPoint> {
    let (x, y) = SPOTS
        .iter()
        .find(|(known, ..)| *known == spot)
        .map_or((0.0, 0.0), |(_, x, y)| (*x, *y));
    with_middle_at(points, x, y)
}

/// `points` moved together, so that their middle is at `(x, y)`: the light keeps its
/// length, its direction and its height. One that would reach out of the room
/// stops at the wall, as long as it was.
pub(super) fn with_middle_at(points: &[HueAreaPoint], x: f64, y: f64) -> Vec<HueAreaPoint> {
    let middle = middle_of(points);
    let step = |by: f64, of: fn(&HueAreaPoint) -> f64| {
        let least = points.iter().map(of).fold(f64::INFINITY, f64::min);
        let most = points.iter().map(of).fold(f64::NEG_INFINITY, f64::max);
        by.max(-1.0 - least).min(1.0 - most)
    };
    let (dx, dy) = (step(x - middle.x, |p| p.x), step(y - middle.y, |p| p.y));
    // To the five decimals the bridge keeps, so nothing passes a wall by a rounding.
    let kept = |at: f64| (at * 100_000.0).round() / 100_000.0;
    let along = |p: &HueAreaPoint| HueAreaPoint {
        x: kept(p.x + dx),
        y: kept(p.y + dy),
        z: p.z,
    };
    points.iter().map(along).collect()
}

/// A light as far as its place can be guessed from it.
pub(super) struct Unplaced<'a> {
    pub name: &'a str,
    pub archetype: &'a str,
    /// It has two ends.
    pub is_long: bool,
}

/// Letters a word is compared by: a Turkish name is typed with and without its dots.
fn plain(text: &str) -> String {
    let plain = |letter: char| match letter {
        'ı' | 'İ' | 'I' => 'i',
        'ğ' | 'Ğ' => 'g',
        'ş' | 'Ş' => 's',
        'ç' | 'Ç' => 'c',
        'ö' | 'Ö' => 'o',
        'ü' | 'Ü' => 'u',
        other => other,
    };
    text.chars().map(plain).collect::<String>().to_lowercase()
}

/// Whether one of `words` stands in `text` as a word of its own.
pub(super) fn says(text: &str, words: &[&str]) -> bool {
    let text = plain(text);
    text.split(|letter: char| !letter.is_alphanumeric())
        .any(|word| words.contains(&word))
}

const LEFT: &[&str] = &["left", "sol", "solda", "soldaki"];
const RIGHT: &[&str] = &["right", "sag", "sagda", "sagdaki"];
const BEHIND: &[&str] = &["back", "arka", "arkada", "arkadaki"];
const OVERHEAD: &[&str] = &["ceiling", "tavan", "tavanda", "tavandaki"];

/// The bridge's words for a lamp, grouped as `lampFamily.ts` groups them for the room.
fn hangs(archetype: &str) -> bool {
    archetype.starts_with("ceiling_")
        || archetype.starts_with("pendant_")
        || archetype.starts_with("recessed_ceiling")
        || archetype == "hue_centris"
}

/// One long light from the floor up.
fn is_a_pole(archetype: &str) -> bool {
    matches!(archetype, "hue_signe" | "vertical_tube")
}

fn stands_on_the_floor(archetype: &str) -> bool {
    archetype.starts_with("floor_")
        || archetype.starts_with("up_and_down")
        || archetype == "bollard"
        || is_a_pole(archetype)
}

/// Behind the screen, whatever it is called.
fn is_the_screens(archetype: &str) -> bool {
    matches!(archetype, "hue_lightstrip_tv" | "hue_lightstrip_pc")
}

fn height_of(light: &Unplaced) -> f64 {
    if says(light.name, OVERHEAD) || hangs(light.archetype) {
        CEILING
    } else if stands_on_the_floor(light.archetype) {
        FLOOR_LAMP_HEIGHT
    } else {
        SCREEN_HEIGHT
    }
}

/// The light with its middle at `(x, y)`: a long one stands upright if it is made
/// to, and runs along the wall it is at if not.
fn standing_at(light: &Unplaced, x: f64, y: f64) -> Vec<HueAreaPoint> {
    let z = height_of(light);
    if !light.is_long {
        return vec![HueAreaPoint { x, y, z }];
    }
    let mut ends = if is_a_pole(light.archetype) {
        STANDING.map(|z| HueAreaPoint { x, y, z })
    } else if y.abs() < 0.5 && x.abs() > 0.5 {
        [-STRIP_REACH, STRIP_REACH].map(|by| HueAreaPoint { x, y: y + by, z })
    } else {
        [-STRIP_REACH, STRIP_REACH].map(|by| HueAreaPoint {
            x: (x + by).clamp(-1.0, 1.0),
            y,
            z,
        })
    };
    if !FIRST_POINT_IS_LEFT_OR_LOW {
        ends.reverse();
    }
    ends.to_vec()
}

/// A place for each of `lights`: by the words in its name, else by what it is. The
/// rest have nothing to go by and stand along the front, in the order given.
pub(super) fn guesses(lights: &[Unplaced]) -> Vec<(Vec<HueAreaPoint>, HueAreaPlaceFrom)> {
    let told: Vec<_> = lights.iter().map(told_place).collect();
    let spread = told.iter().filter(|place| place.is_none()).count();
    let mut nth = 0;
    let along_the_front = |nth: usize| match spread {
        0 | 1 => 0.0,
        _ => -SIDE + 2.0 * SIDE * nth as f64 / (spread - 1) as f64,
    };
    let place = |(light, told): (&Unplaced, Option<(f64, f64, HueAreaPlaceFrom)>)| {
        let (x, y, from) = told.unwrap_or_else(|| {
            nth += 1;
            (along_the_front(nth - 1), FRONT, HueAreaPlaceFrom::Spread)
        });
        (standing_at(light, x, y), from)
    };
    lights.iter().zip(told).map(place).collect()
}

fn told_place(light: &Unplaced) -> Option<(f64, f64, HueAreaPlaceFrom)> {
    let (left, right) = (says(light.name, LEFT), says(light.name, RIGHT));
    let behind = says(light.name, BEHIND);
    let overhead = says(light.name, OVERHEAD);
    // Named after both sides it is on neither.
    let x = match (left, right) {
        (true, false) => -SIDE,
        (false, true) => SIDE,
        _ => 0.0,
    };
    if left != right || behind || overhead {
        let y = if behind {
            BACK
        } else if overhead || hangs(light.archetype) {
            0.0
        } else {
            FRONT
        };
        return Some((x, y, HueAreaPlaceFrom::Name));
    }
    if hangs(light.archetype) {
        return Some((0.0, 0.0, HueAreaPlaceFrom::Type));
    }
    is_the_screens(light.archetype).then_some((0.0, FRONT, HueAreaPlaceFrom::Type))
}
