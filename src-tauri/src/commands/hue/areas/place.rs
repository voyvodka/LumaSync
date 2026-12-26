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

#[cfg(test)]
mod tests {
    use super::*;

    fn at(x: f64, y: f64, z: f64) -> HueAreaPoint {
        HueAreaPoint { x, y, z }
    }

    fn close(got: &[HueAreaPoint], want: &[HueAreaPoint]) -> bool {
        got.len() == want.len()
            && got.iter().zip(want).all(|(a, b)| {
                [(a.x, b.x), (a.y, b.y), (a.z, b.z)]
                    .iter()
                    .all(|(a, b)| (a - b).abs() < 1e-9)
            })
    }

    fn lamp<'a>(name: &'a str, archetype: &'a str) -> Unplaced<'a> {
        Unplaced {
            name,
            archetype,
            is_long: false,
        }
    }

    #[test]
    fn every_spot_is_the_nearest_to_a_light_put_there() {
        for (spot, x, y) in SPOTS {
            let there = moved_to(&[at(0.3, -0.1, 0.4)], spot);
            assert!(close(&there, &[at(x, y, 0.4)]), "{spot:?}: {there:?}");
            assert_eq!(spot_of(&there), spot);
        }
    }

    #[test]
    fn a_long_light_moves_whole_and_stops_at_the_wall() {
        let strip = [at(-0.4, 0.9, -0.2), at(0.4, 0.9, -0.2)];
        let behind = moved_to(&strip, HueAreaSpot::BackMiddle);
        assert!(close(&behind, &[at(-0.4, -0.8, -0.2), at(0.4, -0.8, -0.2)]));

        // Its middle cannot reach 0.8 without an end outside the room.
        let left = moved_to(&strip, HueAreaSpot::FrontLeft);
        assert!(
            close(&left, &[at(-1.0, 0.9, -0.2), at(-0.2, 0.9, -0.2)]),
            "{left:?}"
        );

        let upright = [at(0.0, 0.0, -0.9), at(0.0, 0.0, 0.2)];
        let right = moved_to(&upright, HueAreaSpot::FrontRight);
        assert!(close(&right, &[at(0.8, 0.9, -0.9), at(0.8, 0.9, 0.2)]));
    }

    #[test]
    fn a_name_says_where_in_both_languages_and_only_as_a_word() {
        let from = |name: &str| {
            let (points, from) = guesses(&[lamp(name, "sultan_bulb")]).swap_remove(0);
            (spot_of(&points), from)
        };
        let by_name = |spot| (spot, HueAreaPlaceFrom::Name);
        assert_eq!(from("Play sol"), by_name(HueAreaSpot::FrontLeft));
        assert_eq!(from("Play SAĞ"), by_name(HueAreaSpot::FrontRight));
        assert_eq!(from("Sağdaki lamba"), by_name(HueAreaSpot::FrontRight));
        assert_eq!(from("Back left"), by_name(HueAreaSpot::BackLeft));
        assert_eq!(from("arka"), by_name(HueAreaSpot::BackMiddle));
        assert_eq!(from("Tavan"), by_name(HueAreaSpot::Middle));
        let nothing = (HueAreaSpot::FrontMiddle, HueAreaPlaceFrom::Spread);
        assert_eq!(from("Solar"), nothing);
        assert_eq!(from("Playback"), nothing);
        assert_eq!(from("Left and right"), nothing);
    }

    #[test]
    fn a_ceiling_lamp_and_a_screens_strip_need_no_name() {
        let ceiling = guesses(&[lamp("Lamp 3", "pendant_round")]).swap_remove(0);
        assert_eq!(ceiling, (vec![at(0.0, 0.0, 1.0)], HueAreaPlaceFrom::Type));
        let strip = Unplaced {
            is_long: true,
            ..lamp("Gradient", "hue_lightstrip_tv")
        };
        let (points, from) = guesses(&[strip]).swap_remove(0);
        assert_eq!(from, HueAreaPlaceFrom::Type);
        assert!(close(&points, &[at(-0.4, 0.9, -0.2), at(0.4, 0.9, -0.2)]));
    }

    #[test]
    fn what_nothing_places_spreads_along_the_front() {
        let lamps = ["One", "Two", "Three"].map(|name| lamp(name, "hue_play"));
        let xs: Vec<f64> = guesses(&lamps).iter().map(|(p, _)| p[0].x).collect();
        assert_eq!(xs, [-0.8, 0.0, 0.8]);
        // One that says where it is takes no part in it.
        let lamps = ["One", "Left", "Two"].map(|name| lamp(name, "hue_play"));
        let placed = guesses(&lamps);
        let xs: Vec<f64> = placed.iter().map(|(p, _)| p[0].x).collect();
        assert_eq!(xs, [-0.8, -0.8, 0.8]);
    }

    /// `lampFamily.ts` draws by the same table: a light the room hangs from the ceiling must not be
    /// offered beside the screen.
    #[test]
    fn every_archetype_has_the_height_of_the_look_the_room_gives_it() {
        let looks: std::collections::HashMap<String, Vec<String>> =
            serde_json::from_str(include_str!("../fixtures/lamp_archetypes.json")).unwrap();
        for (look, archetypes) in &looks {
            let height = match look.as_str() {
                "ceiling" | "ceilingPanel" | "pendant" => CEILING,
                "floorLamp" | "signe" => FLOOR_LAMP_HEIGHT,
                _ => SCREEN_HEIGHT,
            };
            for archetype in archetypes {
                let got = guesses(&[lamp("x", archetype)])[0].0[0].z;
                assert_eq!(got, height, "{archetype} as {look}");
            }
        }
    }

    #[test]
    fn a_light_stands_as_high_and_the_way_its_kind_does() {
        let height = |archetype: &str| guesses(&[lamp("x", archetype)])[0].0[0].z;
        assert_eq!(height("hue_play"), -0.2);
        assert_eq!(height("floor_shade"), 0.0);
        assert_eq!(height("recessed_ceiling"), 1.0);

        let long = |name: &'static str, archetype: &'static str| {
            let light = Unplaced {
                is_long: true,
                ..lamp(name, archetype)
            };
            guesses(&[light]).swap_remove(0).0
        };
        // A Signe from the floor up, a strip along the wall it is at.
        assert!(close(
            &long("Signe right", "hue_signe"),
            &[at(0.8, 0.9, -0.9), at(0.8, 0.9, 0.2)]
        ));
        assert!(close(
            &long("Tube left", "vertical_tube"),
            &[at(-0.8, 0.9, -0.9), at(-0.8, 0.9, 0.2)]
        ));
        // A long one of a kind not known here lies as a strip does.
        assert!(close(
            &long("New back", "hue_lantern_2030"),
            &[at(-0.4, -0.8, -0.2), at(0.4, -0.8, -0.2)]
        ));
        assert!(close(
            &long("Strip back", "hue_lightstrip"),
            &[at(-0.4, -0.8, -0.2), at(0.4, -0.8, -0.2)]
        ));
    }
}
