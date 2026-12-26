//! The changes against a scripted bridge (`test_bridge/areas.rs`), through a real lighting
//! transaction and a settings file in memory.

use serde_json::{json, Value};
use tauri::async_runtime::block_on;
use tauri::Manager;

use super::super::super::lighting_mode::{Rig, RigSetup};
use super::super::test_bridge::areas::{area, held, AreaBridge, Lamp, Meets};
use super::change::{HueAreaChanges, Work};
use super::clip::{Area, Bridge};
use super::commands::{answer, say_create, say_delete, say_save, say_undo};
use super::wire::{HueAreaChange, HueAreaChangeResult, HueAreaDraft, HueAreaUndoOf};
/// Two Plays and a floor lamp in the living room, a strip in the study, and a plug that cannot join.
fn household() -> Vec<Lamp> {
    vec![
        Lamp::new("left", "Play sol", "hue_play").in_room("Salon"),
        Lamp::new("right", "Play sağ", "hue_play").in_room("Salon"),
        Lamp::new("floor", "Lamp", "floor_shade").in_room("Salon"),
        Lamp::new("strip", "Desk strip", "hue_lightstrip")
            .long()
            .in_room("Study"),
        Lamp::new("plug", "Plug", "plug")
            .that_cannot_join()
            .in_room("Salon"),
    ]
}

/// `area-1`, the chosen one: both Plays, the left one at half its share.
pub(super) fn salon() -> Value {
    let mut left = held("left", &[[-0.8, 0.9, -0.2]]);
    left["equalization_factor"] = json!(0.5);
    area(
        "area-1",
        "Salon",
        vec![left, held("right", &[[0.8, 0.9, -0.2]])],
    )
}

pub(super) struct House {
    pub(super) rig: Rig,
    pub(super) hue: AreaBridge,
}

impl House {
    fn new(areas: Vec<Value>, state: Value) -> Self {
        let rig = Rig::new(RigSetup {
            state,
            ..RigSetup::default()
        });
        Self::over(rig, areas)
    }

    pub(super) fn over(rig: Rig, areas: Vec<Value>) -> Self {
        rig.app.manage(HueAreaChanges::default());
        Self {
            rig,
            hue: AreaBridge::start(household(), areas),
        }
    }

    /// With `area-1` made here.
    pub(super) fn with_salon() -> Self {
        Self::new(vec![salon()], json!({ "hueChangeableAreas": ["area-1"] }))
    }

    pub(super) fn bridge(&self) -> Bridge {
        Bridge::new(&self.hue.bridge.authority, "app-key").unwrap()
    }

    pub(super) fn revision(&self) -> String {
        Area::read(&self.hue.area("area-1")).revision()
    }

    fn create(&self, draft: Value, seen: &[&str]) -> HueAreaChangeResult {
        let app = self.rig.handle();
        let draft: HueAreaDraft = serde_json::from_value(draft).unwrap();
        let seen: Vec<String> = seen.iter().map(|id| id.to_string()).collect();
        let bridge = self.bridge();
        let report = block_on(Work { app: &app, bridge }.create(&draft, &seen));
        answer(&app, report, say_create)
    }

    fn save_as(&self, revision: &str, change: Value) -> HueAreaChangeResult {
        let app = self.rig.handle();
        let change: HueAreaChange = serde_json::from_value(change).unwrap();
        let bridge = self.bridge();
        let report = block_on(Work { app: &app, bridge }.save("area-1", revision, &change));
        answer(&app, report, say_save)
    }

    pub(super) fn save(&self, change: Value) -> HueAreaChangeResult {
        self.save_as(&self.revision(), change)
    }

    pub(super) fn delete(&self) -> HueAreaChangeResult {
        let app = self.rig.handle();
        let revision = self.revision();
        let bridge = self.bridge();
        let report = block_on(Work { app: &app, bridge }.delete("area-1", &revision));
        answer(&app, report, say_delete)
    }

    fn undo(&self, id: u64) -> HueAreaChangeResult {
        let app = self.rig.handle();
        let bridge = self.bridge();
        let report = block_on(Work { app: &app, bridge }.undo(id));
        answer(&app, report, say_undo)
    }

    pub(super) fn undo_last(&self, after: &HueAreaChangeResult) -> HueAreaChangeResult {
        self.undo(after.undo.as_ref().expect("an undo on offer").id)
    }

    fn kinds_written(&self) -> Vec<(String, String)> {
        let writes = self.hue.writes().into_iter();
        writes.map(|(method, id, _)| (method, id)).collect()
    }
}

fn two_plays() -> Value {
    json!({
        "name": " Salon 2 ",
        "lights": [
            { "serviceId": "ent-left", "points": [{ "x": -0.8, "y": 0.9, "z": -0.2 }] },
            { "serviceId": "ent-right", "points": [{ "x": 0.0, "y": 0.9, "z": -0.2 }], "spot": "backRight" },
        ],
    })
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

#[test]
fn an_area_is_made_with_one_write_and_belongs_to_this_computer() {
    let house = House::new(Vec::new(), json!({}));

    let made = house.create(two_plays(), &[]);

    assert_eq!(made.status.code, "HUE_AREA_CREATED", "{:?}", made.status);
    let point = |x: f64, y: f64| json!([{ "x": x, "y": y, "z": -0.2 }]);
    let light = |id: &str, points: Value| json!({ "service": { "rid": id, "rtype": "entertainment" }, "positions": points });
    assert_eq!(
        house.hue.writes(),
        [(
            "POST".to_string(),
            "entertainment_configuration".to_string(),
            json!({
                "type": "entertainment_configuration",
                "metadata": { "name": "Salon 2" },
                "configuration_type": "screen",
                "locations": { "service_locations": [
                    light("ent-left", point(-0.8, 0.9)),
                    light("ent-right", point(0.8, -0.8)),
                ] },
            })
        )]
    );
    let state = made.area.unwrap();
    assert!(state.may_change);
    assert_eq!(
        house.rig.saved("hueChangeableAreas"),
        Some(json!([state.id]))
    );
    assert_eq!(made.areas.unwrap()[0].light_count, 2);
    let undo = made.undo.unwrap();
    assert_eq!((undo.of, undo.area_id), (HueAreaUndoOf::Create, state.id));
    assert_eq!(
        house.rig.saved("lastHueAreaId"),
        Some(json!("area-1")),
        "which area is chosen is the page's to say"
    );
}

// ---------------------------------------------------------------------------
// Save
// ---------------------------------------------------------------------------

#[test]
fn a_moved_light_sends_the_whole_list_and_moves_nothing_else() {
    let house = House::with_salon();
    let before = house.hue.area("area-1");

    let saved =
        house.save(json!({ "moved": [{ "serviceId": "ent-right", "spot": "backMiddle" }] }));

    assert_eq!(saved.status.code, "HUE_AREA_SAVED", "{:?}", saved.status);
    let writes = house.hue.writes();
    assert_eq!(writes.len(), 1);
    let sent = &writes[0].2;
    assert_eq!(sent.as_object().unwrap().len(), 1, "no name: {sent}");
    let lights = &sent["locations"]["service_locations"];
    assert_eq!(
        lights[0], before["locations"]["service_locations"][0],
        "its share included"
    );
    let there = json!({ "x": 0.0, "y": -0.8, "z": -0.2 });
    assert_eq!(lights[1]["positions"], json!([there]));
    assert_eq!(lights[1]["position"], there);
    let channel = &saved.area.unwrap().channels[1];
    assert_eq!((channel.position_x, channel.position_y), (0.0, -0.8));
}

/// The answer to a write is only a reason; what is there is read.
#[test]
fn what_a_create_came_to_is_what_the_bridge_then_has() {
    let come_to = |meets: Meets| {
        let house = House::new(Vec::new(), json!({}));
        house.hue.next_writes(vec![meets]);
        let result = house.create(two_plays(), &[]);
        assert_eq!(result.area.is_some(), !house.hue.areas().is_empty());
        assert_eq!(result.undo.is_some(), result.area.is_some());
        (result.status.code, result.status.details)
    };
    let (code, words) = come_to(Meets::No(400, "too many lights"));
    assert_eq!(code, "HUE_AREA_REFUSED");
    assert!(words.unwrap().contains("too many lights"));
    // It never answered, and the area is there all the same.
    assert_eq!(come_to(Meets::Silence { done: true }).0, "HUE_AREA_CREATED");
    assert_eq!(
        come_to(Meets::Silence { done: false }).0,
        "HUE_AREA_NOT_REACHED"
    );
}

#[test]
fn a_deleted_area_is_chosen_no_more_and_nothing_else_is() {
    let house = House::new(
        vec![
            salon(),
            area("area-2", "Desk", vec![held("strip", &[[0.0; 3]])]),
        ],
        json!({ "hueChangeableAreas": ["area-1"] }),
    );
    let deleted = house.delete();
    assert_eq!(
        deleted.status.code, "HUE_AREA_DELETED",
        "{:?}",
        deleted.status
    );
    assert_eq!(
        house.kinds_written(),
        [("DELETE".to_string(), "area-1".to_string())]
    );
    assert_eq!(house.rig.saved("lastHueAreaId"), None);
    assert_eq!(house.rig.saved("hueChangeableAreas"), Some(json!([])));
    let left: Vec<_> = deleted
        .areas
        .unwrap()
        .into_iter()
        .map(|area| area.id)
        .collect();
    assert_eq!(left, ["area-2"]);
    assert!(
        house.rig.log.events().is_empty(),
        "Hue was off and stays off"
    );
}

// ---------------------------------------------------------------------------
// Undo
// ---------------------------------------------------------------------------

/// Only a part of our own change came: nobody else is in it, and it goes back.
#[test]
fn half_a_change_of_ours_can_be_taken_back() {
    let house = House::with_salon();
    let without_the_new_one = |area: &mut Value| {
        let lights = area["locations"]["service_locations"].as_array_mut();
        lights.unwrap().pop();
    };
    house
        .hue
        .next_writes(vec![Meets::InPart(without_the_new_one)]);
    let saved = house.save(json!({
        "removed": ["ent-left"],
        "added": [{ "serviceId": "ent-floor", "points": [{ "x": 0, "y": 0.5, "z": 0 }] }],
    }));
    assert_eq!(saved.status.code, "HUE_AREA_IN_PART");
    assert_eq!(house.undo_last(&saved).status.code, "HUE_AREA_UNDONE");
    let lights = &house.hue.area("area-1")["locations"]["service_locations"];
    assert_eq!(lights, &salon()["locations"]["service_locations"]);
}
