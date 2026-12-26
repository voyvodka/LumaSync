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
