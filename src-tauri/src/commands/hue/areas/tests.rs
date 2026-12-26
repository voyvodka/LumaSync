//! The changes against a scripted bridge (`test_bridge/areas.rs`), through a real lighting
//! transaction and a settings file in memory.

use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;

use serde_json::{json, Value};
use tauri::async_runtime::{block_on, JoinHandle};
use tauri::Manager;

use super::super::super::lighting_mode::outputs::{
    apply_outputs_with, ApplyOutputsRequest, LightingOrigin,
};
use super::super::super::lighting_mode::{
    LightingModeConfig, LightingModeKind, Rig, RigSetup, SolidColorPayload,
};
use super::super::commands::{open_stream, BringUpKind};
use super::super::sender::SpawnedHueSender;
use super::super::state_store::test_helpers::{readiness, stream_request};
use super::super::state_store::HueRuntimeStateStore;
use super::super::test_bridge::areas::{area, held, AreaBridge, Lamp, Meets};
use super::super::test_bridge::{light_json, FakeHue, Reply};
use super::change::{HueAreaChanges, Work};
use super::clip::{Area, Bridge};
use super::commands::{answer, read_with, say_create, say_delete, say_save, say_undo};
use super::kept::{keep, move_area};
use super::wire::{
    HueAreaChange, HueAreaChangeResult, HueAreaDraft, HueAreaPart, HueAreaPlaceFrom,
    HueAreaReadResult, HueAreaSpot, HueAreaStreamer, HueAreaUndoOf,
};
use crate::test_wait::{wait_until, FAR_OFF};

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

    fn read(&self, id: Option<&str>) -> HueAreaReadResult {
        block_on(read_with(&self.rig.handle(), &self.bridge(), id))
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

    /// Lights the chosen area with a solid colour, beside the strip or alone.
    fn light(&self, targets: &[&str]) {
        let mode = LightingModeConfig {
            kind: LightingModeKind::Solid,
            solid: Some(SolidColorPayload {
                r: 10,
                g: 20,
                b: 30,
                brightness: 1.0,
                kelvin: None,
                painted: None,
            }),
            ..LightingModeConfig::default()
        };
        let request = ApplyOutputsRequest {
            mode: Some(mode),
            targets: Some(targets.iter().map(|target| target.to_string()).collect()),
            lights: None,
            origin: LightingOrigin::User,
            scene: None,
        };
        let lit = block_on(apply_outputs_with(&self.rig.handle(), request)).unwrap();
        assert_eq!(lit.status.code, "OUTPUTS_APPLIED", "setup");
        assert_eq!(self.rig.hue.live_area().as_deref(), Some("area-1"), "setup");
        self.rig.log.clear();
    }

    fn kinds_written(&self) -> Vec<(String, String)> {
        let writes = self.hue.writes().into_iter();
        writes.map(|(method, id, _)| (method, id)).collect()
    }
}

/// A real start on `area-1`, on a bridge of its own. It says each time it is at a
/// step, and goes on when told to: the readiness read, then the build.
struct RealStart {
    _hue: FakeHue,
    at: Receiver<()>,
    go_on: Sender<()>,
    running: JoinHandle<()>,
}

impl RealStart {
    fn begin(app: tauri::AppHandle<tauri::test::MockRuntime>) -> Self {
        let lit = light_json(true, 30.0, Some(367), (0.45, 0.41));
        let hue = FakeHue::start(&[("area-1", &["light-1"])], &[("light-1", lit)], |_| {
            Reply::ok()
        });
        let request = stream_request(&hue.bridge.authority, "area-1");
        let (says, at) = channel();
        let (go_on, told) = channel();
        let running = tauri::async_runtime::spawn(async move {
            let step = Arc::new(std::sync::Mutex::new((says, told)));
            let wait = |step: &std::sync::Mutex<(Sender<()>, Receiver<()>)>| {
                let step = step.lock().unwrap();
                let _ = step.0.send(());
                let _ = step.1.recv_timeout(FAR_OFF / 2);
            };
            let reading = Arc::clone(&step);
            let read = async move {
                let held = tauri::async_runtime::spawn_blocking(move || wait(&reading));
                held.await.unwrap();
                readiness("HUE_STREAM_READY", true, &[])
            };
            let build = move |_: Vec<_>, _, _| {
                wait(&step);
                SpawnedHueSender::inert()
            };
            let store = app.state::<HueRuntimeStateStore>();
            let kind = BringUpKind::Start;
            let wanted = Arc::new(|| false) as _;
            open_stream(store.inner(), &request, kind, 0, &wanted, read, build).await;
        });
        Self {
            _hue: hue,
            at,
            go_on,
            running,
        }
    }

    fn reaches_a_step(&self) {
        self.at
            .recv_timeout(FAR_OFF / 2)
            .expect("the start goes on");
    }

    fn goes_on(&self) {
        self.go_on.send(()).unwrap();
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
// Read
// ---------------------------------------------------------------------------

#[test]
fn a_new_area_is_offered_the_lights_of_one_room_with_a_place_for_each() {
    let house = House::new(
        vec![area("other", "Salon", vec![held("strip", &[[0.0; 3]])])],
        json!({}),
    );

    let read = house.read(None);

    assert_eq!(read.status.code, "HUE_AREA_READ");
    assert!(read.area.is_none());
    assert_eq!(read.area_ids, ["other"]);
    assert_eq!(
        read.suggested_name.as_deref(),
        Some("Salon 2"),
        "the name is taken"
    );
    let row = |id: &str| {
        let light = read.lights.iter().find(|light| light.service_id == id);
        let light = light.unwrap_or_else(|| panic!("{id} is not offered"));
        (light.suggested, light.spot, light.place_from)
    };
    assert_eq!(
        row("ent-left"),
        (true, HueAreaSpot::FrontLeft, HueAreaPlaceFrom::Name)
    );
    assert_eq!(
        row("ent-right"),
        (true, HueAreaSpot::FrontRight, HueAreaPlaceFrom::Name)
    );
    assert_eq!(
        row("ent-floor"),
        (true, HueAreaSpot::FrontMiddle, HueAreaPlaceFrom::Spread)
    );
    assert!(!row("ent-strip").0, "another room");
    assert_eq!(read.lights.len(), 4, "a plug cannot join");
    let strip = read
        .lights
        .iter()
        .find(|l| l.service_id == "ent-strip")
        .unwrap();
    assert_eq!(
        strip.points.len(),
        2,
        "a light with several colours has two ends"
    );
    assert_eq!(strip.light_id.as_deref(), Some("strip"));
    assert_eq!(strip.room_name.as_deref(), Some("Study"));
    assert!(house.hue.writes().is_empty(), "reading writes nothing");
}

#[test]
fn ten_at_most_are_ticked_and_those_beside_the_screen_first() {
    let mut lamps: Vec<Lamp> = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"]
        .into_iter()
        .map(|id| Lamp::new(id, id, "sultan_bulb").in_room("Hall"))
        .collect();
    lamps.push(Lamp::new("z", "TV light", "sultan_bulb").in_room("Hall"));
    lamps.push(Lamp::new("n", "None", "sultan_bulb"));
    let rig = Rig::new(RigSetup::default());
    let hue = AreaBridge::start(lamps, Vec::new());
    let bridge = Bridge::new(&hue.bridge.authority, "app-key").unwrap();

    let read = block_on(read_with(&rig.handle(), &bridge, None));

    let ticked: Vec<_> = read.lights.iter().filter(|light| light.suggested).collect();
    assert_eq!(ticked.len(), 10);
    assert!(ticked.iter().any(|light| light.service_id == "ent-z"));
    // Four places of the front were kept for lamps that stay out.
    let mut across: Vec<f64> = ticked.iter().map(|light| light.points[0].x).collect();
    across.sort_by(f64::total_cmp);
    let gaps: Vec<f64> = across.windows(2).map(|two| two[1] - two[0]).collect();
    assert_eq!((across[0], across[9]), (-0.8, 0.8));
    assert!(
        gaps.iter().all(|gap| (gap - gaps[0]).abs() < 1e-9),
        "{across:?}"
    );
    assert_eq!(read.suggested_name.as_deref(), Some("Hall"));
}

#[test]
fn a_new_area_can_be_made_of_any_room_the_one_by_the_screen_first() {
    let plug = Lamp {
        can_join: false,
        ..Lamp::new("w", "White", "sultan_bulb").in_room("Bath")
    };
    let mut lamps = vec![
        Lamp::new("n", "None", "sultan_bulb"),
        Lamp::new("k", "Kitchen", "sultan_bulb").in_room("Kitchen"),
        Lamp::new("p", "Hue play", "hue_play").in_room("Study"),
        plug,
    ];
    let hall = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "l"];
    lamps.extend(
        hall.into_iter()
            .map(|id| Lamp::new(id, id, "sultan_bulb").in_room("Hall")),
    );
    let rig = Rig::new(RigSetup::default());
    let taken = area("one", "Kitchen", vec![held("k", &[[0.0; 3]])]);
    let hue = AreaBridge::start(lamps, vec![taken]);
    let bridge = Bridge::new(&hue.bridge.authority, "app-key").unwrap();

    let read = block_on(read_with(&rig.handle(), &bridge, None));

    let rooms: Vec<_> = read
        .rooms
        .iter()
        .map(|room| {
            let area_name = room.area_name.as_deref();
            (
                room.name.as_deref(),
                area_name,
                room.service_ids.len(),
                room.light_count,
            )
        })
        .collect();
    assert_eq!(
        rooms,
        [
            (Some("Study"), Some("Study"), 1, 1),
            (Some("Hall"), Some("Hall"), 10, 11),
            (Some("Kitchen"), Some("Kitchen 2"), 1, 1),
            (None, None, 1, 1),
            (Some("Bath"), None, 0, 0),
        ]
    );
    let ticked: Vec<_> = read.lights.iter().filter(|light| light.suggested).collect();
    assert_eq!(ticked.len(), 1, "the lights of the first room");
    assert_eq!(read.suggested_name.as_deref(), Some("Study"));

    let one = block_on(read_with(&rig.handle(), &bridge, Some("one")));
    assert!(one.rooms.is_empty(), "an area there is made of no room");
    assert_eq!(one.area.map(|area| area.kind).as_deref(), Some("screen"));
}

#[test]
fn a_light_the_user_placed_in_the_room_is_offered_there() {
    let placed = |area: &str, key: &str, x: f64, y: f64, z: Option<&str>| {
        json!({
            "channelIndex": 0, "channelId": 0, "entertainmentAreaId": area,
            "lightKey": key, "x": x, "y": y, "z": 0.5, "zOrigin": z
        })
    };
    let house = House::new(
        vec![salon()],
        json!({ "roomMap": { "zones": [], "hueChannels": [
            placed("area-1", "ent-left:0", -0.3, 0.1, Some("user")),
            placed("area-1", "ent-right:0", 0.8, 0.9, Some("bridge")),
            placed("area-2", "ent-floor:0", 0.7, -0.6, None),
            placed("area-2", "ent-strip:0", -0.9, 0.2, Some("user")),
            placed("area-2", "ent-strip:1", -0.9, -0.5, Some("user")),
        ] } }),
    );
    let read = house.read(Some("area-1"));
    let light = |id: &str| {
        read.lights
            .iter()
            .find(|light| light.service_id == id)
            .unwrap()
    };

    // The bridge's own points, and a word that the room has it elsewhere.
    assert_eq!(light("ent-left").points[0].x, -0.8);
    assert_eq!(light("ent-left").place_from, HueAreaPlaceFrom::Room);
    assert_eq!(light("ent-right").place_from, HueAreaPlaceFrom::Bridge);
    // Not in this area: where the room has it, and as high as its kind where nobody said.
    let floor = &light("ent-floor").points;
    assert_eq!((floor[0].x, floor[0].y, floor[0].z), (0.7, -0.6, 0.0));
    let strip = &light("ent-strip").points;
    assert_eq!([strip[0].y, strip[1].y, strip[0].z], [0.2, -0.5, 0.5]);
}

#[test]
fn an_area_says_who_streams_to_it_and_whether_it_may_be_changed() {
    let mut held_elsewhere = salon();
    held_elsewhere["status"] = json!("active");
    held_elsewhere["active_streamer"] = json!({ "rid": "x", "rtype": "auth_v1" });
    let house = House::new(vec![held_elsewhere], json!({}));

    let read = house.read(Some("area-1"));
    let state = read.area.unwrap();
    assert_eq!(state.streamer, HueAreaStreamer::OtherApp);
    assert!(!state.may_change);
    assert_eq!(state.revision, house.revision());
    assert_eq!(state.channels.len(), 2);
    assert_eq!(state.channels[1].light_key.as_deref(), Some("ent-right:0"));

    let streamer = || house.read(Some("area-1")).area.unwrap().streamer;
    house.light(&["hue"]);
    assert_eq!(streamer(), HueAreaStreamer::Ours);
    assert_eq!(house.read(Some("gone")).status.code, "HUE_AREA_GONE");
}

#[test]
fn a_light_the_bridge_no_longer_lists_is_still_shown_in_its_area() {
    let mut lost = salon();
    lost["locations"]["service_locations"]
        .as_array_mut()
        .unwrap()
        .push(held("sold", &[[0.0, 0.0, 0.0]]));
    let house = House::new(vec![lost], json!({}));
    let read = house.read(Some("area-1"));
    let sold = read
        .lights
        .iter()
        .find(|l| l.service_id == "ent-sold")
        .unwrap();
    assert!(sold.in_area && !sold.can_join && sold.name.is_none());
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

#[test]
fn an_area_made_elsewhere_meanwhile_is_shown_and_none_is_made() {
    let house = House::with_salon();
    let found = house.create(two_plays(), &[]);
    assert_eq!(found.status.code, "HUE_AREA_LIST_CHANGED");
    assert_eq!(found.areas.unwrap()[0].id, "area-1");
    assert!(house.hue.writes().is_empty());

    let made = house.create(two_plays(), &["area-1"]);
    assert_eq!(made.status.code, "HUE_AREA_CREATED");
}

#[test]
fn a_draft_the_bridge_could_not_take_is_never_sent() {
    let house = House::new(Vec::new(), json!({}));
    let refused = |change: fn(&mut Value)| {
        let mut draft = two_plays();
        change(&mut draft);
        let result = house.create(draft, &[]);
        assert_eq!(result.status.code, "HUE_AREA_CHANGE_INVALID");
        result.status.details.unwrap()
    };
    assert_eq!(refused(|d| d["name"] = json!("  ")), "name");
    assert_eq!(refused(|d| d["name"] = json!("ş".repeat(33))), "name");
    assert_eq!(refused(|d| d["lights"] = json!([])), "lights");
    assert_eq!(
        refused(|d| d["lights"][1] = d["lights"][0].clone()),
        "lights"
    );
    assert_eq!(
        refused(|d| d["lights"][0]["serviceId"] = json!("../x")),
        "lights.serviceId"
    );
    assert_eq!(
        refused(|d| d["lights"][0]["points"] = json!([])),
        "lights.points"
    );
    assert_eq!(
        refused(|d| d["lights"][0]["points"][0]["x"] = json!(1.2)),
        "lights.points"
    );
    assert!(house.hue.bridge.requests().is_empty());

    // 32 letters are 32, however many bytes they take.
    let mut longest = two_plays();
    longest["name"] = json!("ş".repeat(32));
    assert_eq!(house.create(longest, &[]).status.code, "HUE_AREA_CREATED");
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
        (result.status.code, result.not_saved, result.status.details)
    };
    let (code, _, words) = come_to(Meets::No(400, "too many lights"));
    assert_eq!(code, "HUE_AREA_REFUSED");
    assert!(words.unwrap().contains("too many lights"));
    assert_eq!(come_to(Meets::No(507, "full")).0, "HUE_AREA_BRIDGE_FULL");
    assert_eq!(come_to(Meets::EmptyYes).0, "HUE_AREA_REFUSED");
    let lost_one = |area: &mut Value| {
        area["locations"]["service_locations"]
            .as_array_mut()
            .unwrap()
            .pop();
    };
    let (code, missing, _) = come_to(Meets::InPart(lost_one));
    assert_eq!(
        (code.as_str(), missing),
        ("HUE_AREA_IN_PART", vec![HueAreaPart::Lights])
    );
    // It never answered, and the area is there all the same.
    assert_eq!(come_to(Meets::Silence { done: true }).0, "HUE_AREA_CREATED");
    assert_eq!(
        come_to(Meets::Silence { done: false }).0,
        "HUE_AREA_NOT_REACHED"
    );
}

#[test]
fn a_bridge_that_cannot_be_read_after_a_create_leaves_it_open() {
    let house = House::new(Vec::new(), json!({}));
    house.hue.goes_deaf_after_the_next_write();
    let result = house.create(two_plays(), &[]);
    assert_eq!(result.status.code, "HUE_AREA_OUTCOME_UNKNOWN");
    assert!(result.areas.is_none() && result.area.is_none() && result.undo.is_none());
}

// ---------------------------------------------------------------------------
// Save
// ---------------------------------------------------------------------------

#[test]
fn a_new_name_sends_the_name_alone() {
    let house = House::with_salon();
    let saved = house.save(json!({ "name": "TV" }));
    assert_eq!(saved.status.code, "HUE_AREA_SAVED", "{:?}", saved.status);
    let sent = json!({ "metadata": { "name": "TV" } });
    assert_eq!(house.hue.writes(), [("PUT".into(), "area-1".into(), sent)]);
    assert_eq!(saved.area.unwrap().name, "TV");
}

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

#[test]
fn a_name_and_lights_go_in_two_writes() {
    let house = House::with_salon();
    let saved = house.save(json!({
        "name": "TV",
        "removed": ["ent-left"],
        "added": [{ "serviceId": "ent-floor", "points": [{ "x": 0, "y": 0.5, "z": 0 }] }],
    }));
    assert_eq!(saved.status.code, "HUE_AREA_SAVED", "{:?}", saved.status);
    let puts = || ("PUT".to_string(), "area-1".to_string());
    assert_eq!(house.kinds_written(), [puts(), puts()]);
    let area = house.hue.area("area-1");
    assert_eq!(area["metadata"]["name"], "TV");
    let keys: Vec<_> = saved
        .area
        .unwrap()
        .channels
        .into_iter()
        .map(|c| c.light_key.unwrap())
        .collect();
    assert_eq!(keys, ["ent-right:0", "ent-floor:0"]);
}

#[test]
fn what_the_bridge_has_already_is_not_sent_again() {
    let house = House::with_salon();
    let same =
        json!({ "name": "Salon", "moved": [{ "serviceId": "ent-left", "spot": "frontLeft" }] });
    assert_eq!(house.save(same).status.code, "HUE_AREA_NOTHING_TO_SAVE");
    assert!(house.hue.writes().is_empty());
}

#[test]
fn an_area_changed_behind_our_back_is_shown_and_not_overwritten() {
    let house = House::with_salon();
    let seen = house.revision();
    house
        .hue
        .behind_our_back(|areas| areas[0]["metadata"]["name"] = json!("Phone"));

    let stopped = house.save_as(&seen, json!({ "name": "TV" }));

    assert_eq!(stopped.status.code, "HUE_AREA_CHANGED_ELSEWHERE");
    let now = stopped.area.unwrap();
    assert_eq!(now.name, "Phone");
    assert!(house.hue.writes().is_empty());
    assert_eq!(
        house
            .save_as(&now.revision, json!({ "name": "TV" }))
            .status
            .code,
        "HUE_AREA_SAVED"
    );

    // A stream that begins, or lights listed the other way round, are no change to the area.
    let seen = house.revision();
    house.hue.behind_our_back(|areas| {
        areas[0]["locations"]["service_locations"]
            .as_array_mut()
            .unwrap()
            .reverse();
        areas[0]["stream_proxy"]["mode"] = json!("manual");
    });
    assert_eq!(house.revision(), seen);
}

#[test]
fn an_area_that_was_not_made_here_is_asked_about_once() {
    let house = House::new(vec![salon()], json!({}));
    let asked = house.save(json!({ "name": "TV" }));
    assert_eq!(asked.status.code, "HUE_AREA_ASK_FIRST");
    assert_eq!(house.delete().status.code, "HUE_AREA_ASK_FIRST");
    assert!(house.hue.writes().is_empty());

    let allow = |id: &str| {
        let answer = super::commands::allow_hue_area_change(house.rig.handle(), id.to_string());
        block_on(answer).code
    };
    assert_eq!(allow("area-1"), "HUE_AREA_ALLOWED");
    assert_eq!(allow("area-1"), "HUE_AREA_ALLOWED");
    assert_eq!(allow("../area"), "HUE_AREA_INVALID");
    assert_eq!(
        house.rig.saved("hueChangeableAreas"),
        Some(json!(["area-1"]))
    );
    assert_eq!(
        house.save(json!({ "name": "TV" })).status.code,
        "HUE_AREA_SAVED"
    );
}

#[test]
fn an_area_another_app_streams_to_is_left_alone() {
    let house = House::with_salon();
    house
        .hue
        .behind_our_back(|areas| areas[0]["status"] = json!("active"));
    assert_eq!(
        house.save(json!({ "name": "TV" })).status.code,
        "HUE_AREA_IN_USE"
    );
    assert_eq!(house.delete().status.code, "HUE_AREA_IN_USE");
    assert!(house.hue.writes().is_empty());
    assert_eq!(house.rig.saved("lastHueAreaId"), Some(json!("area-1")));
}

#[test]
fn an_area_that_is_gone_is_chosen_no_more() {
    let house = House::with_salon();
    let seen = house.revision();
    house.hue.behind_our_back(|areas| areas.clear());
    let gone = house.save_as(&seen, json!({ "name": "TV" }));
    assert_eq!(gone.status.code, "HUE_AREA_GONE");
    assert_eq!(house.rig.saved("lastHueAreaId"), None);
    assert_eq!(house.rig.saved("hueChangeableAreas"), Some(json!([])));
}

/// A list that came with an error lacks areas that are there.
#[test]
fn a_bridge_in_trouble_has_lost_no_area() {
    let house = House::with_salon();
    let seen = house.revision();
    house.hue.is_troubled(true);
    let stopped = house.save_as(&seen, json!({ "name": "TV" }));
    assert_eq!(stopped.status.code, "HUE_AREA_NOT_REACHED");
    assert_eq!(stopped.status.details.as_deref(), Some("internal error"));
    assert_eq!(house.read(None).status.code, "HUE_AREA_NOT_REACHED");
    assert_eq!(
        house.create(two_plays(), &[]).status.code,
        "HUE_AREA_NOT_REACHED"
    );
    assert!(house.hue.writes().is_empty());
    assert_eq!(house.rig.saved("lastHueAreaId"), Some(json!("area-1")));
}

#[test]
fn a_change_that_makes_no_area_is_never_sent() {
    let house = House::with_salon();
    let refused = |change: Value| {
        let result = house.save(change);
        assert_eq!(result.status.code, "HUE_AREA_CHANGE_INVALID");
        result.status.details.unwrap()
    };
    let again = json!({ "serviceId": "ent-left", "points": [{ "x": 0, "y": 0, "z": 0 }] });
    assert_eq!(refused(json!({ "name": "" })), "name");
    assert_eq!(
        refused(json!({ "moved": [{ "serviceId": "ent-floor", "spot": "middle" }] })),
        "moved"
    );
    assert_eq!(refused(json!({ "removed": ["ent-floor"] })), "removed");
    assert_eq!(
        refused(json!({ "removed": ["ent-left", "ent-right"] })),
        "removed"
    );
    assert_eq!(refused(json!({ "added": [again] })), "added");
    assert!(house.hue.writes().is_empty());
}

#[test]
fn while_lit_a_name_and_a_place_are_saved_without_a_pause() {
    let house = House::with_salon();
    house.light(&["hue"]);
    house
        .hue
        .behind_our_back(|areas| areas[0]["status"] = json!("active"));

    let quiet = json!({ "name": "TV", "moved": [{ "serviceId": "ent-left", "spot": "middle" }] });
    let saved = house.save(quiet);
    assert_eq!(saved.status.code, "HUE_AREA_SAVED");
    assert_eq!(saved.area.unwrap().streamer, HueAreaStreamer::Ours);
    assert!(
        !saved.areas.unwrap()[0].active_streamer,
        "ours is no other app"
    );
    assert!(
        house.rig.log.events().is_empty(),
        "{:?}",
        house.rig.log.events()
    );
    assert!(house.rig.hue.streaming());
}

/// The start takes seconds, and the bridge says nothing of it before the end.
#[test]
fn an_area_being_started_is_ours_from_the_start_s_first_read_to_its_stream() {
    let house = House::with_salon();
    let start = RealStart::begin(house.rig.handle());
    for step in ["its readiness read", "its build"] {
        start.reaches_a_step();
        let state = house.read(Some("area-1")).area.unwrap();
        assert_eq!(state.streamer, HueAreaStreamer::Ours, "{step}");
        let saved = house.save(json!({ "name": "TV", "removed": ["ent-left"] }));
        assert_eq!(saved.status.code, "HUE_AREA_STILL_LIT", "{step}");
        // The rig's Hue stops; this start, which does not hear of it, is still there.
        assert_eq!(house.delete().status.code, "HUE_AREA_STILL_LIT", "{step}");
        assert!(house.hue.writes().is_empty(), "{step}");
        start.goes_on();
    }
    block_on(start.running).unwrap();
}

/// A start that begins while the lights are being written, or the area deleted,
/// reads the area only once that is done.
#[test]
fn a_start_waits_for_a_change_that_is_being_written() {
    let removes = |house: &House| house.save(json!({ "name": "TV", "removed": ["ent-left"] }));
    let deletes = |house: &House| house.delete();
    type Change = fn(&House) -> HueAreaChangeResult;
    let changes: [(Change, &str); 2] = [(removes, "HUE_AREA_SAVED"), (deletes, "HUE_AREA_DELETED")];
    for (change, code) in changes {
        let house = House::with_salon();
        let app = house.rig.handle();
        let (says, begun) = channel();
        house.hue.next_writes(vec![Meets::Then(Box::new(move |_| {
            let start = RealStart::begin(app.clone());
            wait_until("the start read the area while it was written", || {
                app.state::<HueRuntimeStateStore>().starts_held_off() == 1
            });
            says.send(start).unwrap();
        }))]);

        let result = change(&house);

        let start = begun.recv().unwrap();
        assert_eq!(result.status.code, code);
        start.reaches_a_step();
        start.goes_on();
        start.reaches_a_step();
        start.goes_on();
        block_on(start.running).unwrap();
    }
}

#[test]
fn what_a_save_came_to_is_what_the_bridge_then_has() {
    let both = || json!({ "name": "TV", "moved": [{ "serviceId": "ent-left", "spot": "middle" }] });
    let come_to = |meets: Vec<Meets>| {
        let house = House::with_salon();
        house.hue.next_writes(meets);
        let result = house.save(both());
        (result.status.code, result.not_saved, result.undo.is_some())
    };
    use HueAreaPart::{Name, Places};
    let no = || Meets::No(503, "streaming");
    let expect =
        |code: &str, missing: Vec<HueAreaPart>, undo: bool| (code.to_string(), missing, undo);
    assert_eq!(
        come_to(vec![no(), no()]),
        expect("HUE_AREA_REFUSED", vec![Name, Places], false)
    );
    assert_eq!(
        come_to(vec![no(), Meets::Yes]),
        expect("HUE_AREA_IN_PART", vec![Name], true)
    );
    assert_eq!(
        come_to(vec![Meets::EmptyYes, Meets::EmptyYes]),
        expect("HUE_AREA_REFUSED", vec![Name, Places], false)
    );
    // Partly done by its own word, and all of it there: what is there counts.
    assert_eq!(
        come_to(vec![Meets::InPart(|_| {})]),
        expect("HUE_AREA_SAVED", vec![], true)
    );
    let renamed = Meets::Then(Box::new(|areas| {
        areas[0]["metadata"]["name"] = json!("Phone")
    }));
    assert_eq!(
        come_to(vec![Meets::Yes, renamed]),
        expect("HUE_AREA_IN_PART", vec![Name], true)
    );
    let deleted = Meets::Then(Box::new(|areas| areas.clear()));
    assert_eq!(
        come_to(vec![Meets::Yes, deleted]),
        expect("HUE_AREA_GONE", vec![], false)
    );
}

#[test]
fn a_bridge_that_goes_silent_is_not_sent_the_second_write() {
    let house = House::with_salon();
    house.hue.next_writes(vec![Meets::Stalls]);
    let change = json!({ "name": "TV", "moved": [{ "serviceId": "ent-left", "spot": "middle" }] });
    let saved = house.save(change);
    assert_eq!(saved.status.code, "HUE_AREA_IN_PART");
    assert_eq!(saved.not_saved, [HueAreaPart::Places]);
    assert_eq!(house.hue.writes().len(), 1);
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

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

#[test]
fn a_lit_area_is_let_go_of_before_it_is_deleted_and_the_strip_goes_on() {
    let house = House::with_salon();
    house.light(&["usb", "hue"]);

    assert_eq!(house.delete().status.code, "HUE_AREA_DELETED");

    let events = house.rig.log.events();
    assert!(
        events.contains(&"hue:stop:device_surface".to_string()),
        "{events:?}"
    );
    assert!(!house.rig.hue.streaming());
    let running = house.rig.running();
    assert_eq!(running.kind, LightingModeKind::Solid);
    assert_eq!(running.targets, Some(vec!["usb".to_string()]));
    assert!(house.hue.areas().is_empty());
}

#[test]
fn a_mode_on_hue_alone_ends_with_its_area() {
    let house = House::with_salon();
    house.light(&["hue"]);
    assert_eq!(house.delete().status.code, "HUE_AREA_DELETED");
    assert_eq!(house.rig.running().kind, LightingModeKind::Off);
}

#[test]
fn an_area_hue_does_not_let_go_of_stays() {
    let house = House::with_salon();
    house.light(&["hue"]);
    house.rig.hue.script_stops(&["HUE_STOP_TIMEOUT_PARTIAL"]);
    let kept = house.delete();
    assert_eq!(kept.status.code, "HUE_AREA_STILL_LIT", "{:?}", kept.status);
    assert!(house.hue.writes().is_empty());
    assert_eq!(house.rig.saved("lastHueAreaId"), Some(json!("area-1")));
}

/// Our own stream, which the bridge still names after our stop.
#[test]
fn an_area_the_bridge_still_streams_to_after_our_stop_is_no_other_app_s() {
    let house = House::with_salon();
    house.light(&["hue"]);
    house
        .hue
        .behind_our_back(|areas| areas[0]["status"] = json!("active"));
    let kept = house.delete();
    assert_eq!(kept.status.code, "HUE_AREA_STILL_LIT", "{:?}", kept.status);
    assert!(kept.area.is_some() && kept.areas.is_some());
    assert!(house.hue.writes().is_empty());
    assert_eq!(house.rig.saved("lastHueAreaId"), Some(json!("area-1")));
}

/// Deleted, and nobody saw it: the copy is all there is of the area.
#[test]
fn a_delete_nobody_saw_the_end_of_can_be_taken_back_once_the_area_is_gone() {
    let house = House::with_salon();
    house.hue.goes_deaf_after_the_next_write();
    let deleted = house.delete();
    assert_eq!(deleted.status.code, "HUE_AREA_OUTCOME_UNKNOWN");
    let undo = deleted.undo.expect("the copy is kept");
    assert_eq!(undo.of, HueAreaUndoOf::Delete);
    house.hue.hears_again();
    let gone = house.save_as("any", json!({ "name": "TV" }));
    assert_eq!(gone.status.code, "HUE_AREA_GONE");
    assert_eq!(
        gone.undo.as_ref(),
        Some(&undo),
        "learning it takes nothing away"
    );

    let undone = house.undo(undo.id);

    assert_eq!(undone.status.code, "HUE_AREA_UNDONE", "{:?}", undone.status);
    let new = undone.area.unwrap().id;
    assert_eq!(undone.replaced_area_id.as_deref(), Some("area-1"));
    assert_eq!(house.hue.areas().len(), 1);
    assert_eq!(house.rig.saved("lastHueAreaId"), Some(json!(new)));
    assert_eq!(house.rig.saved("hueChangeableAreas"), Some(json!([new])));
}

/// Not deleted, and nobody saw that either. Whatever reads the list next finds it
/// there and chooses it again.
#[test]
fn an_area_that_outlived_a_delete_nobody_saw_the_end_of_is_chosen_again() {
    let after = |next: &dyn Fn(&House, u64)| {
        let house = House::with_salon();
        house.hue.next_writes(vec![Meets::EmptyYes]);
        house.hue.goes_deaf_after_the_next_write();
        let kept = house.delete();
        assert_eq!(kept.status.code, "HUE_AREA_OUTCOME_UNKNOWN");
        assert_eq!(house.rig.saved("lastHueAreaId"), None);
        house.hue.hears_again();
        next(&house, kept.undo.expect("the copy is kept").id);
    };
    let chosen = |house: &House| house.rig.saved("lastHueAreaId");

    after(&|house, id| {
        let undone = house.undo(id);
        assert_eq!(undone.status.code, "HUE_AREA_UNDONE");
        assert_eq!(undone.area.unwrap().id, "area-1");
        assert!(undone.replaced_area_id.is_none() && undone.undo.is_none());
        assert_eq!(house.hue.writes().len(), 1, "it is there: none is made");
        assert_eq!(chosen(house), Some(json!("area-1")));
    });
    after(&|house, _| {
        let saved = house.save(json!({ "name": "TV" }));
        assert_eq!(saved.status.code, "HUE_AREA_SAVED");
        assert_eq!(chosen(house), Some(json!("area-1")));
    });
    after(&|house, _| {
        let deleted = house.delete();
        assert_eq!(deleted.status.code, "HUE_AREA_DELETED");
        assert_eq!(chosen(house), None);
        let new = house.undo_last(&deleted).area.unwrap().id;
        assert_eq!(chosen(house), Some(json!(new)), "it was the chosen one");
    });
    // It was never gone, so a later change that fails has nothing to offer back.
    after(&|house, id| {
        house.hue.next_writes(vec![Meets::No(400, "in use")]);
        let refused = house.delete();
        assert_eq!(refused.status.code, "HUE_AREA_REFUSED");
        assert!(refused.undo.is_none(), "{:?}", refused.undo);
        assert_eq!(house.undo(id).status.code, "HUE_AREA_UNDO_EXPIRED");
        assert_eq!(chosen(house), Some(json!("area-1")));
    });
}

#[test]
fn an_area_the_bridge_keeps_is_chosen_again() {
    for (meets, code) in [
        (Meets::No(400, "in use"), "HUE_AREA_REFUSED"),
        (Meets::Silence { done: false }, "HUE_AREA_NOT_REACHED"),
    ] {
        let house = House::with_salon();
        house.hue.next_writes(vec![meets]);
        let kept = house.delete();
        assert_eq!(kept.status.code, code);
        assert_eq!(house.rig.saved("lastHueAreaId"), Some(json!("area-1")));
        assert_eq!(
            house.rig.saved("hueChangeableAreas"),
            Some(json!(["area-1"]))
        );
        assert!(kept.undo.is_none());
    }
}

// ---------------------------------------------------------------------------
// Undo
// ---------------------------------------------------------------------------

#[test]
fn an_undone_create_takes_the_area_away() {
    let house = House::new(Vec::new(), json!({}));
    let made = house.create(two_plays(), &[]);
    let undone = house.undo_last(&made);
    assert_eq!(undone.status.code, "HUE_AREA_UNDONE", "{:?}", undone.status);
    assert!(house.hue.areas().is_empty());
    assert!(undone.undo.is_none(), "there is no way forward again");
    assert_eq!(
        house.undo(made.undo.unwrap().id).status.code,
        "HUE_AREA_UNDO_EXPIRED"
    );
}

#[test]
fn an_undone_edit_puts_back_what_it_changed() {
    let house = House::with_salon();
    let before = house.hue.area("area-1");
    let saved = house.save(json!({
        "name": "TV",
        "moved": [{ "serviceId": "ent-right", "spot": "middle" }],
        "removed": ["ent-left"],
        "added": [{ "serviceId": "ent-floor", "points": [{ "x": 0, "y": 0.5, "z": 0 }] }],
    }));
    let undone = house.undo_last(&saved);
    assert_eq!(undone.status.code, "HUE_AREA_UNDONE", "{:?}", undone.status);
    let after = house.hue.area("area-1");
    assert_eq!(after["metadata"], before["metadata"]);
    assert_eq!(
        after["locations"], before["locations"],
        "the left light's share included"
    );
}

#[test]
fn an_undo_stops_where_somebody_changed_the_area_since() {
    let house = House::with_salon();
    let saved = house.save(json!({ "name": "TV" }));
    house.hue.behind_our_back(|areas| {
        areas[0]["locations"]["service_locations"][0]["positions"][0]["x"] = json!(0.1);
    });
    let stopped = house.undo_last(&saved);
    assert_eq!(stopped.status.code, "HUE_AREA_CHANGED_ELSEWHERE");
    assert_eq!(house.hue.area("area-1")["metadata"]["name"], "TV");
    assert!(stopped.undo.is_none(), "the undo is over");
}

/// Somebody was at the area between our write and the read after it.
#[test]
fn an_undo_leaves_alone_what_somebody_else_changed_as_we_saved() {
    let undone = |change: Value, meanwhile: fn(&mut Vec<Value>)| {
        let house = House::with_salon();
        house
            .hue
            .next_writes(vec![Meets::Then(Box::new(meanwhile))]);
        let saved = house.save(change);
        let undone = saved.undo.map(|undo| house.undo(undo.id).status.code);
        let area = house.hue.area("area-1");
        let lights = area["locations"]["service_locations"].clone();
        (undone, area["metadata"]["name"].clone(), lights)
    };
    let done = Some("HUE_AREA_UNDONE".to_string());
    let moved = json!({ "moved": [{ "serviceId": "ent-left", "spot": "middle" }] });
    let renames: fn(&mut Vec<Value>) = |areas| areas[0]["metadata"]["name"] = json!("Phone");
    let moves: fn(&mut Vec<Value>) = |areas| {
        areas[0]["locations"]["service_locations"][1]["positions"][0]["x"] = json!(0.1);
    };
    let before = salon()["locations"]["service_locations"].clone();

    let (code, name, lights) = undone(moved.clone(), renames);
    assert_eq!((code, name), (done.clone(), json!("Phone")));
    assert_eq!(lights, before, "ours goes back");

    let (code, name, lights) = undone(json!({ "name": "TV" }), moves);
    assert_eq!((code, name), (done, json!("Salon")));
    assert_eq!(lights[1]["positions"][0]["x"], 0.1);

    // The list goes to the bridge whole, so there is no way back beside theirs.
    let (code, _, lights) = undone(moved, moves);
    assert_eq!(code, None);
    assert_eq!(lights[0]["positions"][0]["x"], 0.0);
}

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

#[test]
fn an_undo_the_bridge_refused_can_be_tried_again_and_the_last_change_is_the_one() {
    let house = House::with_salon();
    let first = house.save(json!({ "name": "One" }));
    let second = house.save(json!({ "name": "Two" }));
    assert_eq!(house.undo_last(&first).status.code, "HUE_AREA_UNDO_EXPIRED");
    house.hue.next_writes(vec![Meets::No(503, "busy")]);
    let refused = house.undo_last(&second);
    assert_eq!(refused.status.code, "HUE_AREA_REFUSED");
    assert_eq!(refused.undo, second.undo);
    assert_eq!(house.undo_last(&second).status.code, "HUE_AREA_UNDONE");
    assert_eq!(house.hue.area("area-1")["metadata"]["name"], "One");
}

#[test]
fn an_undone_edit_lets_go_of_hue_too_where_lights_come_or_go() {
    let house = House::with_salon();
    let before = house.hue.area("area-1")["locations"].clone();
    let saved = house.save(json!({ "removed": ["ent-left"] }));
    house.light(&["usb", "hue"]);
    let undone = house.undo_last(&saved);
    assert_eq!(undone.status.code, "HUE_AREA_UNDONE", "{:?}", undone.status);
    assert_eq!(house.hue.area("area-1")["locations"], before);
    assert_eq!(house.rig.log.events(), ["hue:let-go", "hue:start"]);
    assert!(house.rig.hue.streaming());
}

/// Everything kept under the old id is there under the new one after one save: the open room, a second
/// room, the zones, the lights set aside, the bridge's last known positions, the leave and the choice.
#[test]
fn an_undone_delete_makes_the_area_again_with_all_that_was_kept_for_it() {
    let record = |area: &str| json!({ "channelIndex": 0, "channelId": 0, "entertainmentAreaId": area, "x": 0.1, "y": 0.2, "z": 0 });
    let room = |other: &str| {
        json!({
            "dimensions": { "widthMeters": 5, "depthMeters": 4, "heightMeters": 2.5 },
            "hueChannels": [record("area-1"), record(other)],
            "hueLightsAside": [record("area-1")],
            "zones": [{ "id": "z", "name": "Sofa", "entertainmentAreaId": "area-1", "channelIndices": [0] }],
            "tvAnchor": { "x": 1, "y": 0, "width": 1.2, "height": 0.1 },
        })
    };
    let mut music = salon();
    music["configuration_type"] = json!("music");
    let relay =
        json!({ "mode": "manual", "node": { "rid": "ent-left", "rtype": "entertainment" } });
    music["stream_proxy"] = relay.clone();
    let house = House::new(
        vec![music.clone()],
        json!({
            "hueChangeableAreas": ["area-0", "area-1"],
            "roomMap": room("area-2"),
            "roomLayouts": { "activeId": "room-1", "rooms": [
                { "id": "room-1" }, { "id": "room-2", "config": room("area-3") }
            ] },
            "roomCopies": {
                "changed": [{ "roomId": "room-1", "at": 1, "left": "x", "config": room("area-4") }],
                "removed": [{ "id": "room-3", "place": 2, "at": 2, "config": room("area-5"),
                    "before": { "at": 1, "left": "y", "config": room("area-6") } }],
            },
            "hueBridgeSyncedPositions": { "area-1": [{ "channelId": 0, "positionX": 0.1, "positionY": 0.2 }], "area-2": [] },
        }),
    );
    let deleted = house.delete();
    assert_eq!(deleted.undo.as_ref().unwrap().of, HueAreaUndoOf::Delete);
    let revisions = house
        .rig
        .app
        .state::<super::super::super::shell_state::ShellStateStore>();
    let before = revisions.snapshot().revision;

    let undone = house.undo_last(&deleted);

    assert_eq!(undone.status.code, "HUE_AREA_UNDONE", "{:?}", undone.status);
    assert_eq!(undone.replaced_area_id.as_deref(), Some("area-1"));
    assert_eq!(
        revisions.snapshot().revision,
        before + 1,
        "one save for all of it"
    );
    let new = undone.area.unwrap();
    assert_ne!(new.id, "area-1");
    let again = house.hue.area(&new.id);
    assert_eq!(again["configuration_type"], "music");
    assert_eq!(again["stream_proxy"], relay);
    assert_eq!(again["metadata"], music["metadata"]);
    assert_eq!(
        again["locations"], music["locations"],
        "each light's share included"
    );

    let saved = |key: &str| house.rig.saved(key).unwrap();
    let moved = |room: &Value, other: &str| {
        assert_eq!(room["hueChannels"], json!([record(&new.id), record(other)]));
        assert_eq!(room["hueLightsAside"], json!([record(&new.id)]));
        assert_eq!(room["zones"][0]["entertainmentAreaId"], json!(new.id));
        assert_eq!(room["tvAnchor"]["width"], 1.2);
    };
    moved(&saved("roomMap"), "area-2");
    moved(&saved("roomLayouts")["rooms"][1]["config"], "area-3");
    let copies = saved("roomCopies");
    moved(&copies["changed"][0]["config"], "area-4");
    moved(&copies["removed"][0]["config"], "area-5");
    moved(&copies["removed"][0]["before"]["config"], "area-6");
    let whole = serde_json::to_string(&revisions.snapshot().state).unwrap();
    assert!(!whole.contains("area-1\""), "nothing keeps the old id");
    let positions = saved("hueBridgeSyncedPositions");
    assert_eq!(positions[&new.id][0]["positionX"], 0.1);
    assert!(positions.get("area-1").is_none() && positions.get("area-2").is_some());
    assert_eq!(saved("hueChangeableAreas"), json!(["area-0", new.id]));
    assert_eq!(saved("lastHueAreaId"), json!(new.id));
    assert!(
        house.rig.log.events().is_empty(),
        "Hue comes back only when it is turned on"
    );
}

/// The first try made the area, and nobody saw it. One like it that was there
/// before is somebody else's.
#[test]
fn an_undone_delete_tried_twice_makes_one_area() {
    let house = House::with_salon();
    let deleted = house.delete();
    house.hue.behind_our_back(|areas| {
        let mut twin = salon();
        twin["id"] = json!("theirs");
        areas.push(twin);
    });
    house.hue.goes_deaf_after_the_next_write();
    let lost = house.undo_last(&deleted);
    assert_eq!(lost.status.code, "HUE_AREA_OUTCOME_UNKNOWN");
    assert_eq!(lost.undo, deleted.undo);
    house.hue.hears_again();

    let undone = house.undo_last(&deleted);

    assert_eq!(undone.status.code, "HUE_AREA_UNDONE", "{:?}", undone.status);
    let writes = house.kinds_written().into_iter();
    let posts = writes.filter(|(method, _)| method == "POST").count();
    assert_eq!(posts, 1);
    assert_eq!(house.hue.areas().len(), 2);
    let new = undone.area.unwrap().id;
    assert_ne!(new, "theirs");
    assert_eq!(undone.replaced_area_id.as_deref(), Some("area-1"));
    let left = &house.hue.area(&new)["locations"]["service_locations"][0];
    assert_eq!(left["equalization_factor"], 0.5, "its share comes too");
    assert_eq!(house.rig.saved("lastHueAreaId"), Some(json!(new)));
}

#[test]
fn an_undone_delete_never_takes_the_choice_from_another_area() {
    let house = House::with_salon();
    let deleted = house.delete();
    let choose = |state: &mut serde_json::Map<String, Value>| {
        state.insert("lastHueAreaId".into(), json!("area-9"));
        true
    };
    block_on(keep(&house.rig.handle(), choose)).unwrap();
    assert_eq!(house.undo_last(&deleted).status.code, "HUE_AREA_UNDONE");
    assert_eq!(house.rig.saved("lastHueAreaId"), Some(json!("area-9")));
}

#[test]
fn a_change_is_not_taken_back_on_another_bridge() {
    let house = House::with_salon();
    let deleted = house.delete();
    let pair = |id: &str| {
        let bridge = json!({ "ip": "192.168.1.51", "id": id });
        let change = move |state: &mut serde_json::Map<String, Value>| {
            state.insert("lastHueBridge".into(), bridge);
            true
        };
        block_on(keep(&house.rig.handle(), change)).unwrap();
    };
    pair("another");
    let kept = house.undo_last(&deleted);
    assert_eq!(kept.status.code, "HUE_AREA_UNDO_EXPIRED");
    assert!(kept.undo.is_none() && house.hue.areas().is_empty());
    // The same one at a new address is the same bridge.
    pair("ABC");
    assert_eq!(house.undo_last(&deleted).status.code, "HUE_AREA_UNDONE");
}

#[test]
fn an_undone_delete_says_what_of_the_area_did_not_come_back() {
    let house = House::with_salon();
    let deleted = house.delete();
    house
        .hue
        .next_writes(vec![Meets::Yes, Meets::No(400, "no share")]);
    let undone = house.undo_last(&deleted);
    assert_eq!(undone.status.code, "HUE_AREA_IN_PART");
    assert_eq!(undone.not_saved, [HueAreaPart::Balance]);
    assert!(undone.replaced_area_id.is_some() && undone.undo.is_none());
}

/// Whatever word the bridge has for a relay the user chose, it goes back or is named.
#[test]
fn an_undone_delete_says_so_when_the_chosen_relay_did_not_come_back() {
    // With a share of the brightness to give back in a write of its own, and without.
    for (mode, share) in [("manual", 0.5), ("by_hand", 1.0)] {
        let relay =
            json!({ "mode": mode, "node": { "rid": "ent-left", "rtype": "entertainment" } });
        let undone = |meets: Vec<Meets>| {
            let mut salon = salon();
            salon["stream_proxy"] = relay.clone();
            salon["locations"]["service_locations"][0]["equalization_factor"] = json!(share);
            let house = House::new(vec![salon], json!({ "hueChangeableAreas": ["area-1"] }));
            let deleted = house.delete();
            house.hue.next_writes(meets);
            let undone = house.undo_last(&deleted);
            let made = house.hue.area(&undone.area.unwrap().id);
            (
                undone.status.code,
                undone.not_saved,
                made["stream_proxy"].clone(),
            )
        };
        let (code, missing, there) = undone(Vec::new());
        assert_eq!((code.as_str(), missing), ("HUE_AREA_UNDONE", Vec::new()));
        assert_eq!(there, relay);

        let picks_its_own = |area: &mut Value| {
            area["stream_proxy"] = json!({ "mode": "auto", "node": { "rid": "ent-relay" } });
        };
        let (code, missing, _) = undone(vec![Meets::InPart(picks_its_own)]);
        assert_eq!(code, "HUE_AREA_IN_PART", "{mode}");
        assert_eq!(missing, [HueAreaPart::Relay], "{mode}");
    }
}

#[test]
fn forgetting_the_bridge_ends_the_undo_and_the_list() {
    let house = House::with_salon();
    house.save(json!({ "name": "TV" }));
    let store = super::super::credential_store::tests::InMemoryStore::default();
    let app = house.rig.handle();
    let forgotten = super::super::forget::forget_hue_bridge_with(&app, "abc", &store);
    assert_eq!(block_on(forgotten).code, "HUE_FORGET_OK");
    assert!(house
        .rig
        .app
        .state::<HueAreaChanges>()
        .on_offer(&house.rig.handle())
        .is_none());
    assert_eq!(house.rig.saved("hueChangeableAreas"), None);
}

/// A file of an older build, or one that is damaged, has less in it.
#[test]
fn moving_an_area_takes_the_settings_as_they_are() {
    let moved = |state: Value| {
        let mut state = state.as_object().cloned().unwrap();
        move_area(&mut state, "old", "new");
        Value::Object(state)
    };
    assert_eq!(moved(json!({})), json!({ "hueChangeableAreas": ["new"] }));
    let odd = json!({
        "roomMap": { "hueChannels": null, "zones": [null, { "entertainmentAreaId": "old" }] },
        "roomLayouts": { "rooms": "?" },
        "roomCopies": { "changed": 3, "removed": [null, { "before": 4 }, { "config": { "zones": [{ "entertainmentAreaId": "old" }] } }] },
        "hueBridgeSyncedPositions": [],
        "hueChangeableAreas": "?",
    });
    let after = moved(odd);
    assert_eq!(
        after["roomMap"]["zones"],
        json!([null, { "entertainmentAreaId": "new" }])
    );
    assert_eq!(
        after["roomCopies"]["removed"][2]["config"]["zones"][0]["entertainmentAreaId"],
        "new"
    );
    assert_eq!(after["hueChangeableAreas"], json!(["new"]));
}
