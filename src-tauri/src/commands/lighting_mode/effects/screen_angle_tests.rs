//! What Hue lights show with the screen at an angle, and that a room without one is read bit for bit as it
//! was before there was any. The rooms and the lamps are the file the editor's own tests go by.

use serde::Deserialize;
use serde_json::{json, Value};

use super::emitters::{emitters_at, screen_in_room, Emitter, Places};
use crate::commands::hue::frame::{HueAreaChannel, HueScreenRegion};
use crate::commands::hue::hue_config::to_room_geometry;
use crate::commands::hue::sender::apply_channel_placements;
use crate::commands::room_affinity::room_aware_hue_samples;
use crate::commands::shell_state::PersistedShellState;
use crate::models::room_map::{RoomGeometry, RoomSampling};

const FIXTURE: &str =
    include_str!("../../../../../src/shared/contracts/__tests__/fixtures/screenAngle.json");

#[derive(Deserialize)]
struct Fixture {
    rooms: Vec<PinnedRoom>,
    turned: Turned,
    stored: Vec<Stored>,
}

/// One monitor turned about its middle, and what each lamp round it then reads.
#[derive(Deserialize)]
struct Turned {
    dimensions: Value,
    monitor: Value,
    lamps: Vec<Lamp>,
    cases: Vec<Case>,
}

/// A place in metres; its height is the screen's.
#[derive(Deserialize)]
struct Lamp {
    x: f64,
    y: f64,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    rotation: f64,
    lamps: Vec<Reads>,
}

/// `across`: how far to the right of the screen's middle for who sits before it, in half screens.
#[derive(Deserialize)]
struct Reads {
    lamp: String,
    across: f64,
    affinity: f32,
}

/// An angle as a file may hold it, and where the screen then faces.
#[derive(Deserialize)]
struct Stored {
    rotation: Value,
    faces: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PinnedRoom {
    name: String,
    room_map: Value,
    #[serde(default)]
    read_before: ReadBefore,
}

/// As the build before screens had an angle read the room: the bytes on the wire, and the bits of each number.
#[derive(Default, Deserialize, serde::Serialize, PartialEq, Debug)]
struct ReadBefore {
    geometry: String,
    samples: Vec<String>,
    effect: Vec<String>,
}

fn fixture() -> Fixture {
    serde_json::from_str(FIXTURE).expect("the fixture parses")
}

fn geometry_of(room_map: &Value) -> RoomGeometry {
    let raw = json!({ "shell-state": { "roomMap": room_map, "lastHueAreaId": "area-1" } });
    let state = PersistedShellState::from_file_json(&raw.to_string()).expect("the state parses");
    to_room_geometry(state.room_placement_view().as_ref(), Some("area-1")).expect("it has a screen")
}

fn channel(id: u8, x: f32, y: f32, z: Option<f32>) -> HueAreaChannel {
    HueAreaChannel {
        channel_id: id,
        light_key: None,
        bridge_position: None,
        light_ids: vec![format!("light-{id}")],
        screen_region: HueScreenRegion::Center,
        position_x: x,
        position_y: y,
        position_z: z,
        fixture: None,
    }
}

fn hexed(numbers: &[f32]) -> String {
    let bits: Vec<String> = numbers
        .iter()
        .map(|v| format!("{:08x}", v.to_bits()))
        .collect();
    bits.join(" ")
}

fn read(geometry: &RoomGeometry) -> ReadBefore {
    let mut placed: Vec<HueAreaChannel> = (1..=5).map(|id| channel(id, 0.0, 0.0, None)).collect();
    apply_channel_placements(&mut placed, &geometry.hue_placements);
    let samples = room_aware_hue_samples(geometry, &placed).expect("the geometry is usable");
    let screen = screen_in_room(Some(geometry));
    let room = RoomSampling::WithScreen(geometry.clone());
    let zones = [(-1.0, -1.0), (0.3, 1.0), (1.0, 0.2)];
    let on_screen = emitters_at(Places::Screen(&zones), 0, Some(&room), &screen);
    let lamps = emitters_at(Places::Hue(&placed), 3, Some(&room), &screen);
    let of = |Emitter {
                  pos: [x, y, z], u, ..
              }: &Emitter| hexed(&[*x, *y, *z, *u]);
    ReadBefore {
        geometry: serde_json::to_string(geometry).unwrap(),
        samples: samples
            .iter()
            .map(|s| hexed(&[s.sample_x, s.sample_y, s.affinity]))
            .collect(),
        effect: on_screen.iter().chain(&lamps).map(of).collect(),
    }
}

#[test]
fn a_screen_with_no_angle_is_read_bit_for_bit_as_before_there_was_one() {
    let rooms = fixture().rooms;
    assert!(rooms.len() >= 8, "the fixture lost its rooms");
    for room in rooms {
        let now = read(&geometry_of(&room.room_map));
        assert_eq!(now, room.read_before, "{}", room.name);
    }
}

fn turned_to(fixture: &Fixture, rotation: Option<Value>) -> RoomGeometry {
    let mut screen = fixture.turned.monitor.clone();
    if let Some(rotation) = rotation {
        screen["rotation"] = rotation;
    }
    geometry_of(&json!({ "dimensions": fixture.turned.dimensions, "tvAnchor": screen }))
}

fn lamps_of(fixture: &Fixture) -> Vec<HueAreaChannel> {
    let at = |(i, lamp): (usize, &Lamp)| {
        channel(
            i as u8,
            (lamp.x / 4.0 * 2.0 - 1.0) as f32,
            (1.0 - lamp.y / 5.0 * 2.0) as f32,
            None,
        )
    };
    fixture.turned.lamps.iter().enumerate().map(at).collect()
}

#[test]
fn a_lamp_reads_the_side_of_the_picture_who_sits_before_the_screen_has_it_on() {
    let fixture = fixture();
    let lamps = lamps_of(&fixture);
    assert!(
        fixture.turned.cases.len() >= 12,
        "the fixture lost its angles"
    );
    for case in &fixture.turned.cases {
        let geometry = turned_to(&fixture, Some(json!(case.rotation)));
        let samples = room_aware_hue_samples(&geometry, &lamps).expect("the geometry is usable");
        for (got, want) in samples.iter().zip(&case.lamps) {
            let side = want.across.clamp(-1.0, 1.0) as f32;
            let what = format!("{}, {}: {got:?}", case.name, want.lamp);
            assert!((got.sample_x - side).abs() < 1e-4, "{what}, not {side}");
            assert!((got.affinity - want.affinity).abs() < 1e-4, "{what}");
            assert_eq!(got.sample_y, 0.0, "{what}");
        }
    }
}

#[test]
fn whatever_the_file_holds_as_an_angle_the_screen_stays() {
    let fixture = fixture();
    let lamps = lamps_of(&fixture);
    let read_at = |rotation: Value| {
        let geometry = turned_to(&fixture, Some(rotation));
        room_aware_hue_samples(&geometry, &lamps).expect("the geometry is usable")
    };
    for stored in &fixture.stored {
        let (got, want) = (
            read_at(stored.rotation.clone()),
            read_at(json!(stored.faces)),
        );
        for (got, want) in got.iter().zip(&want) {
            assert!(
                (got.sample_x - want.sample_x).abs() < 1e-5,
                "{}",
                stored.rotation
            );
            assert!(
                (got.affinity - want.affinity).abs() < 1e-5,
                "{}",
                stored.rotation
            );
        }
    }
    let none = serde_json::to_string(&turned_to(&fixture, None)).unwrap();
    for text in [json!("abc"), json!("270"), Value::Null, json!([90])] {
        let read = serde_json::to_string(&turned_to(&fixture, Some(text))).unwrap();
        assert_eq!(read, none);
    }
}

#[test]
fn every_number_that_faces_the_room_is_read_to_the_bit_as_no_angle() {
    let fixture = fixture();
    let bits = |rotation: Option<Value>| {
        let ReadBefore {
            samples, effect, ..
        } = read(&turned_to(&fixture, rotation));
        (samples, effect)
    };
    let none = bits(None);
    for faces in [180.0, 540.0, -180.0, 180.0000000001] {
        assert_eq!(bits(Some(json!(faces))), none, "{faces}");
    }
}

#[test]
fn a_screen_flat_on_a_wall_is_never_refused() {
    let mm = |v: f64| (v * 1000.0).round() / 1000.0;
    let lamp = [channel(0, 0.4, -0.2, None)];
    let mut asked = 0;
    for (width, depth) in [
        (4.0, 5.0),
        (5.13, 4.37),
        (3.333, 3.777),
        (6.0, 4.1),
        (4.35, 3.05),
    ] {
        for screen in [(1.223, 0.08), (0.598, 0.05), (1.107, 0.075), (0.8, 0.033)] {
            for share in 0..40 {
                for (faces, from_wall) in [(180.0, 0), (270.0, 1), (0.0, 2), (90.0, 3)] {
                    let (w, d) = screen;
                    let along = |side: f64| w / 2.0 + (side - w) * f64::from(share) / 39.0;
                    let (x, y) = match from_wall {
                        0 => (along(width), d / 2.0),
                        1 => (width - d / 2.0, along(depth)),
                        2 => (along(width), depth - d / 2.0),
                        _ => (d / 2.0, along(depth)),
                    };
                    let geometry = geometry_of(&json!({
                        "dimensions": { "widthMeters": width, "depthMeters": depth, "heightMeters": 2.5 },
                        "tvAnchor": { "x": mm(x - w / 2.0), "y": mm(y - d / 2.0), "width": w, "height": d, "rotation": faces },
                    }));
                    let read = room_aware_hue_samples(&geometry, &lamp);
                    assert!(read.is_some(), "{:?}", geometry.tv);
                    let (x, y) = geometry.tv.screen_point(&geometry.dimensions);
                    assert!((0.0..=width).contains(&x) && (0.0..=depth).contains(&y));
                    asked += 1;
                }
            }
        }
    }
    assert_eq!(asked, 3200);
}

#[test]
fn an_effect_turns_the_lamps_about_the_screen_and_never_the_strip() {
    let fixture = fixture();
    let lamps = lamps_of(&fixture);
    let strip = [
        (-1.0, -1.0),
        (-1.0, 1.0),
        (0.2, 1.0),
        (1.0, 1.0),
        (1.0, -1.0),
    ];
    let seen = |rotation: f64| {
        let geometry = turned_to(&fixture, Some(json!(rotation)));
        let screen = screen_in_room(Some(&geometry));
        let room = RoomSampling::WithScreen(geometry);
        let of = |places| emitters_at(places, 0, Some(&room), &screen);
        (screen, of(Places::Screen(&strip)), of(Places::Hue(&lamps)))
    };
    let (straight, tape, _) = seen(180.0);
    for rotation in [0.0, 45.0, 90.0, 200.0, 270.0, 315.0] {
        let (screen, turned, _) = seen(rotation);
        for (got, want) in turned.iter().zip(&tape) {
            for axis in 0..3 {
                let (a, b) = (
                    got.pos[axis] - screen.center[axis],
                    want.pos[axis] - straight.center[axis],
                );
                assert!((a - b).abs() < 1e-6, "{rotation}: {got:?} is not {want:?}");
            }
            assert_eq!((got.u, got.seed), (want.u, want.seed));
        }
    }
    let x_of = |rotation: f64| {
        seen(rotation)
            .2
            .iter()
            .map(|lamp| lamp.pos[0])
            .collect::<Vec<_>>()
    };
    let near = |got: &[f32], want: [f32; 2]| {
        got.iter()
            .zip(want)
            .all(|(got, want)| (got - want).abs() < 0.005)
    };
    // By metres, not in the cube, whose sides differ and whose y runs the other way.
    assert!(near(&x_of(270.0), [-0.1075, 1.9925]), "{:?}", x_of(270.0));
    assert!(near(&x_of(90.0), [1.9675, -0.1325]), "{:?}", x_of(90.0));
    // A wave from left to right meets the lamps as the sitter has them, at either side wall.
    let lefter = |rotation: f64| x_of(rotation)[0] < x_of(rotation)[1];
    assert!(lefter(270.0) && !lefter(90.0));
}
