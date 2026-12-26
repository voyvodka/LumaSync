//! The lights an area can be made of, each with the place it most likely has.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

use serde_json::Value;

use super::super::hue_config::{placed_points, RoomPlacementView};
use super::assumptions::{
    KEPT_WITHIN, NAME_MAX_CHARS, SEGMENTS, SEGMENTS_OF_A_PLAIN_LIGHT, TICKED_AT_FIRST,
};
use super::clip::{Area, Bridge, Unread};
use super::place::{guesses, middle_of, says, spot_of, with_middle_at, Unplaced};
use super::wire::{HueAreaLight, HueAreaPlaceFrom, HueAreaPoint, HueAreaRoom};

/// What the bridge says of its lights and rooms, each list in one read.
pub(super) struct Household {
    entertainment: Vec<Value>,
    lights: Vec<Value>,
    devices: Vec<Value>,
    rooms: Vec<Value>,
}

impl Household {
    pub(super) async fn read(bridge: &Bridge) -> Result<Self, Unread> {
        Ok(Self {
            entertainment: bridge.list("entertainment").await?,
            lights: bridge.list("light").await?,
            devices: bridge.list("device").await?,
            rooms: bridge.list("room").await?,
        })
    }
}

fn text<'a>(item: Option<&'a Value>, path: &str) -> Option<&'a str> {
    let found = item?.pointer(path)?.as_str()?.trim();
    (!found.is_empty()).then_some(found)
}

fn by_id(items: &[Value]) -> HashMap<&str, &Value> {
    let with_id = items
        .iter()
        .filter_map(|item| Some((item.get("id")?.as_str()?, item)));
    with_id.collect()
}

/// A light as the bridge describes it, before it has a place.
struct Candidate {
    light: HueAreaLight,
    is_long: bool,
}

fn candidates(household: &Household, area: Option<&Area>) -> Vec<Candidate> {
    let lights = by_id(&household.lights);
    let devices = by_id(&household.devices);
    let mut room_of: HashMap<&str, &Value> = HashMap::new();
    for room in &household.rooms {
        let children = room.get("children").and_then(Value::as_array);
        for child in children.into_iter().flatten() {
            if let Some(device) = child.get("rid").and_then(Value::as_str) {
                room_of.insert(device, room);
            }
        }
    }
    let described = |service: &Value| {
        let service_id = service.get("id")?.as_str()?;
        let can_join = service.get("renderer").and_then(Value::as_bool) == Some(true);
        let in_area = area.is_some_and(|area| area.light(service_id).is_some());
        if !can_join && !in_area {
            return None;
        }
        let owner = text(Some(service), "/owner/rid");
        let device = owner.and_then(|id| devices.get(id)).copied();
        let light_id = text(Some(service), "/renderer_reference/rid");
        let light = light_id.and_then(|id| lights.get(id)).copied();
        let of_either = |path: &str| text(light, path).or_else(|| text(device, path));
        let room = owner.and_then(|id| room_of.get(id)).copied();
        let segments = service.pointer(SEGMENTS);
        let segments = segments.and_then(Value::as_u64).unwrap_or(1);
        Some(Candidate {
            is_long: segments > SEGMENTS_OF_A_PLAIN_LIGHT,
            light: HueAreaLight {
                light_id: light_id.map(str::to_string),
                name: of_either("/metadata/name").map(str::to_string),
                archetype: of_either("/metadata/archetype").map(str::to_string),
                room_id: text(room, "/id").map(str::to_string),
                room_name: text(room, "/metadata/name").map(str::to_string),
                in_area,
                can_join,
                ..unknown(service_id)
            },
        })
    };
    let mut found: Vec<Candidate> = household
        .entertainment
        .iter()
        .filter_map(described)
        .collect();
    // One the bridge lists no more is still in the area until it is taken out.
    for held in area.into_iter().flat_map(|area| &area.lights) {
        let is_listed = |other: &Candidate| other.light.service_id == held.service_id;
        if !found.iter().any(is_listed) {
            found.push(Candidate {
                is_long: held.points.len() > 1,
                light: HueAreaLight {
                    in_area: true,
                    ..unknown(&held.service_id)
                },
            });
        }
    }
    let name = |text: &Option<String>| text.as_deref().unwrap_or_default().to_lowercase();
    found.sort_by_cached_key(|c| {
        let light = &c.light;
        let room = (name(&light.room_name), light.room_id.clone());
        let order = (light.room_id.is_none(), room);
        (order, name(&light.name), light.service_id.clone())
    });
    found
}

fn unknown(service_id: &str) -> HueAreaLight {
    HueAreaLight {
        service_id: service_id.to_string(),
        light_id: None,
        name: None,
        archetype: None,
        room_id: None,
        room_name: None,
        in_area: false,
        can_join: false,
        points: Vec::new(),
        spot: spot_of(&[]),
        place_from: HueAreaPlaceFrom::Spread,
        suggested: false,
    }
}

/// What is known of a light's place before anything is guessed.
enum Known {
    /// The area on the bridge has it.
    OnBridge(Vec<HueAreaPoint>, HueAreaPlaceFrom),
    /// The user has it in the room: a point for each segment.
    InRoom(Vec<(f64, f64, Option<f64>)>),
    Nowhere,
}

/// Every light that can be in `area`, or in a new one, with the place it has or
/// most likely has. `area_ids` are the areas whose places in the room count for a
/// light that is not in `area`, the likeliest first.
pub(super) fn lights_for(
    household: &Household,
    area: Option<&Area>,
    room: Option<&RoomPlacementView>,
    area_ids: &[&str],
) -> Vec<HueAreaLight> {
    let candidates = candidates(household, area);
    let in_room = |light: &HueAreaLight, ids: &[&str]| {
        room.map(|room| placed_points(room, &light.service_id, ids))
            .unwrap_or_default()
    };
    let known = |candidate: &Candidate| {
        let light = &candidate.light;
        let held = area.and_then(|area| Some((area, area.light(&light.service_id)?)));
        if let Some((area, held)) = held {
            let from = if stands_elsewhere(&in_room(light, &[&area.id]), &held.points) {
                HueAreaPlaceFrom::Room
            } else {
                HueAreaPlaceFrom::Bridge
            };
            return Known::OnBridge(held.points.clone(), from);
        }
        match in_room(light, area_ids) {
            places if places.is_empty() => Known::Nowhere,
            places => Known::InRoom(places),
        }
    };
    let known: Vec<Known> = candidates.iter().map(known).collect();

    // What is nowhere yet spreads along the front, the lights of each Hue room on
    // their own: those of another room are most likely not taken along.
    let mut guessed: Vec<_> = candidates.iter().map(|_| None).collect();
    let is_nowhere = |at: &usize| matches!(known[*at], Known::Nowhere);
    let nowhere: Vec<usize> = (0..known.len()).filter(is_nowhere).collect();
    let room_of = |at: &usize| candidates[*at].light.room_id.as_deref();
    for of_one_room in nowhere.chunk_by(|a, b| room_of(a) == room_of(b)) {
        let unplaced: Vec<Unplaced> = of_one_room
            .iter()
            .map(|at| candidates[*at].unplaced())
            .collect();
        for (at, guess) in of_one_room.iter().zip(guesses(&unplaced)) {
            guessed[*at] = Some(guess);
        }
    }

    let place = |((candidate, known), guess): ((Candidate, Known), Option<_>)| {
        let (points, from) = match known {
            Known::OnBridge(points, from) => (points, from),
            Known::InRoom(places) => {
                let shape = guesses(&[candidate.unplaced()]).swap_remove(0).0;
                (as_in_the_room(&places, &shape), HueAreaPlaceFrom::Room)
            }
            Known::Nowhere => guess.expect("one for each that is nowhere"),
        };
        HueAreaLight {
            spot: spot_of(&points),
            points,
            place_from: from,
            ..candidate.light
        }
    };
    let described = candidates.into_iter().zip(known);
    described.zip(guessed).map(place).collect()
}

impl Candidate {
    fn unplaced(&self) -> Unplaced<'_> {
        Unplaced {
            name: self.light.name.as_deref().unwrap_or_default(),
            archetype: self.light.archetype.as_deref().unwrap_or_default(),
            is_long: self.is_long,
        }
    }
}

/// The user moved it in the room since the bridge was last told.
fn stands_elsewhere(in_room: &[(f64, f64, Option<f64>)], on_bridge: &[HueAreaPoint]) -> bool {
    if in_room.is_empty() || on_bridge.is_empty() {
        return false;
    }
    let count = in_room.len() as f64;
    let x = in_room.iter().map(|(x, ..)| x).sum::<f64>() / count;
    let y = in_room.iter().map(|(_, y, _)| y).sum::<f64>() / count;
    let there = middle_of(on_bridge);
    (x - there.x).abs() > KEPT_WITHIN || (y - there.y).abs() > KEPT_WITHIN
}

/// The light where the room has it: its ends at the first and the last segment, or
/// the `shape` it would have put there whole. A height nobody measured is the
/// shape's.
fn as_in_the_room(places: &[(f64, f64, Option<f64>)], shape: &[HueAreaPoint]) -> Vec<HueAreaPoint> {
    let (first, last) = (places[0], places[places.len() - 1]);
    if shape.len() < 2 || places.len() > 1 {
        let ends = if shape.len() < 2 {
            vec![first]
        } else {
            vec![first, last]
        };
        let height = |at: usize| shape.get(at).map_or(0.0, |point| point.z);
        return ends
            .into_iter()
            .enumerate()
            .map(|(at, (x, y, z))| HueAreaPoint {
                x,
                y,
                z: z.unwrap_or_else(|| height(at)),
            })
            .collect();
    }
    with_middle_at(shape, first.0, first.1)
}

/// The Hue rooms a new area can be made of, the likeliest first: the room of a light
/// that says TV or Play, else the one with the most lights that can join. A room whose
/// lights all cannot is last and takes none. In a room with more than an area takes, the ones that are taken
/// share the front among themselves.
pub(super) fn rooms_of(
    household: &Household,
    lights: &mut [HueAreaLight],
    taken: &[String],
) -> Vec<HueAreaRoom> {
    let is_by_the_screen = |light: &HueAreaLight| {
        let says =
            |text: &Option<String>| says(text.as_deref().unwrap_or_default(), &["tv", "play"]);
        says(&light.name) || says(&light.archetype)
    };
    let mut rooms: Vec<(Option<String>, Vec<usize>)> = Vec::new();
    for (at, light) in lights.iter().enumerate() {
        match rooms.iter_mut().find(|(known, _)| *known == light.room_id) {
            Some((_, of_room)) => of_room.push(at),
            None => rooms.push((light.room_id.clone(), vec![at])),
        }
    }
    // Stable, so of equals the lights' own order decides and not the bridge's.
    rooms.sort_by_key(|(id, of_room)| {
        let screen = of_room.iter().any(|at| is_by_the_screen(&lights[*at]));
        Reverse((screen, id.is_some(), of_room.len()))
    });
    let mut described: Vec<HueAreaRoom> = Vec::new();
    for (room_id, mut of_room) in rooms {
        let light_count = of_room.len();
        // Of more than fit, those beside the screen first.
        of_room.sort_by_key(|at| !is_by_the_screen(&lights[*at]));
        if light_count > TICKED_AT_FIRST {
            of_room.truncate(TICKED_AT_FIRST);
            // In the order they are listed in, as the whole room was spread.
            of_room.sort_unstable();
            spread_again(lights, &of_room);
        }
        let name = lights[of_room[0]].room_name.clone();
        described.push(HueAreaRoom {
            room_id,
            area_name: name.as_deref().map(|name| free_name(name, taken)),
            name,
            service_ids: of_room
                .iter()
                .map(|at| lights[*at].service_id.clone())
                .collect(),
            light_count,
        });
    }
    described.extend(rooms_without(household, &described));
    described
}

/// Places for those of `chosen` that nothing placed, along the front as if they were the only ones.
fn spread_again(lights: &mut [HueAreaLight], chosen: &[usize]) {
    let nowhere: Vec<usize> = chosen
        .iter()
        .copied()
        .filter(|at| lights[*at].place_from == HueAreaPlaceFrom::Spread)
        .collect();
    let unplaced: Vec<Unplaced> = nowhere
        .iter()
        .map(|at| Unplaced {
            name: lights[*at].name.as_deref().unwrap_or_default(),
            archetype: lights[*at].archetype.as_deref().unwrap_or_default(),
            is_long: lights[*at].points.len() > 1,
        })
        .collect();
    let places = guesses(&unplaced);
    for (at, (points, _)) in nowhere.into_iter().zip(places) {
        lights[at].spot = spot_of(&points);
        lights[at].points = points;
    }
}

/// The rooms that have lights, and none that can be in an area.
fn rooms_without(household: &Household, known: &[HueAreaRoom]) -> Vec<HueAreaRoom> {
    let lit: HashSet<&str> = household
        .lights
        .iter()
        .filter_map(|light| text(Some(light), "/owner/rid"))
        .collect();
    let has_lights = |room: &&Value| {
        let children = room.get("children").and_then(Value::as_array);
        let mut devices = children.into_iter().flatten();
        devices.any(|child| text(Some(child), "/rid").is_some_and(|id| lit.contains(id)))
    };
    let is_known = |id: &str| known.iter().any(|room| room.room_id.as_deref() == Some(id));
    let rooms = household.rooms.iter().filter(has_lights);
    let mut without: Vec<HueAreaRoom> = rooms
        .filter_map(|room| {
            let id = text(Some(room), "/id").filter(|id| !is_known(id))?;
            Some(HueAreaRoom {
                room_id: Some(id.to_string()),
                name: text(Some(room), "/metadata/name").map(str::to_string),
                area_name: None,
                service_ids: Vec::new(),
                light_count: 0,
            })
        })
        .collect();
    without.sort_by_cached_key(|room| room.name.as_deref().unwrap_or_default().to_lowercase());
    without
}

/// `name`, with a number where another area has it, within the bridge's length.
fn free_name(name: &str, taken: &[String]) -> String {
    let is_taken = |name: &str| taken.iter().any(|other| other.trim() == name);
    let cut = |room_for: usize| {
        let cut: String = name
            .trim()
            .chars()
            .take(NAME_MAX_CHARS - room_for)
            .collect();
        cut.trim_end().to_string()
    };
    let numbered = (2..).map(|n| {
        let number = format!(" {n}");
        cut(number.len()) + &number
    });
    let mut names = std::iter::once(cut(0)).chain(numbered);
    names.find(|name| !is_taken(name)).unwrap_or_default()
}
