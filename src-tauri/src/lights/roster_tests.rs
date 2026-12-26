use std::sync::atomic::AtomicUsize;
use std::sync::mpsc::{channel, Sender};

use ::lights::driver::{End, Met, Pace, Seek};
use ::lights::life::Want;
use ::lights::shape::Shape;
use tauri::async_runtime::block_on;
use tauri::Listener;

use super::super::host::{Air, Facts, Sockets};
use super::super::list::{announce, count_lights, snapshot, LightCounts};
use super::super::run_tests::{choose, two_strips};
use super::super::search::BrandsHandle;
use super::super::wire::LightState;
use super::*;
use crate::away::{note as note_away, AwayWatch, Reason};
use crate::commands::lighting_mode::outputs::{
    apply_outputs_with, ApplyOutputsRequest, ApplyOutputsResult, LightingOrigin,
};
use crate::commands::lighting_mode::snapshot::LightingRuntimeSnapshot;
use crate::commands::lighting_mode::{calibration_for_tests, LightingModeKind, PlaceSide, Rig};
use crate::commands::shell_state::{persisted, update_as_user};
use crate::events::LIGHTS_CHANGED_EVENT;
use crate::shutdown::{app_cleanup_steps, run_cleanup, CleanupBudget};
use crate::test_wait::{wait_until, FAR_OFF};

use LightingModeKind::{Off, Solid};

const ME: &str = "000102030405060708090a0b0c0d0e0f";
const DARK: Want = Want::Left(End::Dark);

/// Threads that stand still.
struct Fake {
    started: Mutex<Vec<(LightSpec, Arc<Hosted>)>>,
    ended: Mutex<Vec<String>>,
    /// What each light was wanted to be when the app let go of it.
    left: Mutex<Vec<(String, Option<Want>)>>,
    /// Asked before there was a light of it.
    asked: Mutex<Vec<LightSpec>>,
    says: Mutex<Outcome<Looked>>,
    parts: Mutex<Vec<Part>>,
    /// What a press on a light's button comes to, and how often a pairing was stopped.
    gives: Mutex<Outcome<Secret>>,
    stops: AtomicUsize,
    /// Nobody presses one while this is held.
    press: Mutex<()>,
    /// No light says how it is while this is held.
    holds: Mutex<()>,
}

impl Default for Fake {
    fn default() -> Self {
        Self {
            started: Mutex::default(),
            ended: Mutex::default(),
            left: Mutex::default(),
            asked: Mutex::default(),
            says: Mutex::new(Ok(Looked::default())),
            parts: Mutex::default(),
            gives: Mutex::new(Err(Trouble::Silent)),
            stops: AtomicUsize::default(),
            press: Mutex::default(),
            holds: Mutex::default(),
        }
    }
}

impl Threads for Arc<Fake> {
    fn starts(&self, light: LightSpec) -> Option<Arc<Hosted>> {
        let hosted = Arc::<Hosted>::default();
        let started = (light, Arc::clone(&hosted));
        self.started.lock().unwrap().push(started);
        Some(hosted)
    }

    fn ends(&self, id: &str) {
        self.ended.lock().unwrap().push(id.to_string());
    }

    fn quits(&self, _: Duration) {
        let started = self.started.lock().unwrap();
        let word = |light: &Hosted| light.wished().map(|wish| wish.want);
        let lights = started.iter();
        let lights = lights.map(|(spec, light)| (spec.id.clone(), word(light)));
        self.left.lock().unwrap().extend(lights);
    }

    fn looks_at(&self, light: LightSpec) -> Outcome<Looked> {
        self.asked.lock().unwrap().push(light);
        drop(self.holds.lock().unwrap());
        self.says.lock().unwrap().clone()
    }

    fn parts_of(&self, light: LightSpec) -> Outcome<Vec<Part>> {
        self.asked.lock().unwrap().push(light);
        Ok(self.parts.lock().unwrap().clone())
    }

    fn begins_pairing(&self) -> u64 {
        0
    }

    fn pairs_with(&self, light: LightSpec, _: u64) -> Outcome<Secret> {
        self.asked.lock().unwrap().push(light);
        drop(self.press.lock().unwrap());
        self.gives.lock().unwrap().clone()
    }

    fn stops_pairing(&self) {
        self.stops.fetch_add(1, Ordering::SeqCst);
    }
}

impl Fake {
    fn starts_of(&self, id: &str) -> usize {
        let started = self.started.lock().unwrap();
        started.iter().filter(|(spec, _)| spec.id == id).count()
    }

    fn last(&self, id: &str) -> (LightSpec, Arc<Hosted>) {
        let started = self.started.lock().unwrap();
        let mut of = started.iter().rev().filter(|(spec, _)| spec.id == id);
        of.next().cloned().expect("it was started")
    }
}

/// Two strips, and these brand lights at the launch. All that is offered is `offered`.
fn rig(offered: &[&'static str], rows: Value) -> (Rig, Arc<Fake>) {
    let fake = Arc::<Fake>::default();
    (rig_over(offered, rows, Box::new(Arc::clone(&fake))), fake)
}

fn rig_over(offered: &[&'static str], rows: Value, threads: Box<dyn Threads>) -> Rig {
    let (rig, _ports) = two_strips();
    rig.app.manage(LightsState::default());
    rig.app.manage(BrandsHandle {
        offered: offered.to_vec(),
        air: Arc::<Air>::default(),
        networks: Vec::new(),
    });
    rig.seed(json!({ "lights": { "took": [], "me": ME, "rows": rows } }));
    begin(&rig.handle(), threads, &Journal::at(nowhere("journal")));
    rig
}

#[path = "brand_adding_tests.rs"]
mod adding;
#[path = "brand_change_tests.rs"]
mod changing;
#[path = "brand_pairing_tests.rs"]
mod pairing;

/// A file no other test has.
fn nowhere(name: &str) -> std::path::PathBuf {
    let unique = format!("lumasync-roster-{name}-{}.json", uuid::Uuid::new_v4());
    std::env::temp_dir().join(unique)
}

fn bars() -> Value {
    json!({ "id": "bars", "brand": "govee", "address": "192.168.1.60", "on": true })
}

fn row(rig: &Rig, at: usize) -> Value {
    rig.saved("lights").unwrap()["rows"][at].clone()
}

/// The user changes row 0, as a command of the page does.
fn change(rig: &Rig, change: impl FnOnce(&mut Value)) {
    update_as_user(&rig.handle(), |state| {
        change(&mut state["lights"]["rows"][0]);
        true
    })
    .unwrap();
}

fn told(rig: &Rig, id: &str) -> Option<DrivenLight> {
    rig.state().outputs.driven.light_for_tests(id)
}

fn want(rig: &Rig, id: &str) -> Option<Want> {
    let light = told(rig, id)?.light;
    light.wished().map(|wish| wish.want)
}

fn switches(rig: &Rig, id: &str, on: bool) -> ApplyOutputsResult {
    let request = ApplyOutputsRequest {
        mode: None,
        targets: None,
        lights: Some([(id.to_string(), on)].into()),
        origin: LightingOrigin::User,
        scene: None,
    };
    block_on(apply_outputs_with(&rig.handle(), request)).unwrap()
}

fn chain(zones: u16) -> Facts {
    Facts {
        shape: Shape::Chain { zones },
        to_scale: false,
        pace: Pace::CAREFUL,
    }
}

// ---------------------------------------------------------------------------
// From a row to a thread
// ---------------------------------------------------------------------------

#[test]
fn a_thread_gets_what_the_row_says() {
    let layout = calibration_for_tests();
    let total = layout["totalLeds"].as_u64().unwrap() as u16;
    let rows = json!([
        {
            "id": "bars", "brand": "govee", "address": "192.168.1.60", "identity": "AA:BB", "on": true,
            "part": 2, "partIdentity": "p2", "keyRef": "k1", "afterOff": "restore",
            "settings": { "zones": 12, "universe": 3, "variant": "drgb", "blend": false },
            "hardware": { "chipType": "sk6812-rgbw", "colorOrder": "grb", "serialBaud": 500000, "whiteTone": "warm" },
            "sides": [{ "side": "left" }, { "side": "right", "turned": true }, { "side": "left" }, { "side": "up" }],
            "known": { "zones": 15, "model": "H6056", "hasState": true },
        },
        { "id": "round", "brand": "ddp", "address": "192.168.1.61", "layout": layout, "settings": { "zones": 9 } },
        { "id": "tape", "brand": "awa", "address": "COM7", "usb": { "vid": 0x303A, "pid": 0x80C2, "serial": "5A7B2210", "location": "1-4" } },
        { "id": "part", "brand": "ddp", "address": "192.168.1.62", "screen": { "left": -1, "bottom": 0, "right": 0, "top": 1 } },
        { "id": "lamp", "brand": "govee", "address": "192.168.1.63", "sides": [{ "side": "top" }], "layout": layout, "known": { "shape": "point" } },
        { "id": "all", "brand": "govee", "address": "192.168.1.64", "screen": { "left": 1, "bottom": 0, "right": 0, "top": 1 } },
    ]);
    let (rig, fake) = rig(&["govee", "ddp", "awa"], rows);

    let (spec, _) = fake.last("bars");
    assert_eq!(spec.brand, "govee");
    assert_eq!(spec.place, Place::Net("192.168.1.60".parse().unwrap()));
    assert_eq!(spec.identity.as_deref(), Some("aa:bb"));
    let setup = &spec.setup;
    assert_eq!((setup.part, setup.identity.as_deref()), (2, Some("p2")));
    assert_eq!((setup.zones, setup.known_zones), (Some(12), Some(15)));
    assert_eq!((setup.universe, setup.blend), (Some(3), Some(false)));
    assert_eq!(setup.variant, Some(Variant::Drgb));
    assert_eq!(setup.me, std::array::from_fn(|at| at as u8));
    assert_eq!(setup.model.as_deref(), Some("H6056"));
    assert_eq!((setup.baud, setup.order), (Some(500_000), Some([1, 0, 2])));
    assert_eq!(setup.white, Some([1.0, 0.477, 0.154]));
    let bars = told(&rig, "bars").unwrap();
    assert!(bars.on && bars.restores);
    let left = PlaceSide {
        side: LedSegment::Left,
        turned: false,
    };
    let right = PlaceSide {
        side: LedSegment::Right,
        turned: true,
    };
    assert_eq!(bars.area, Area::Sides(vec![left, right]));

    let (round, _) = fake.last("round");
    assert_eq!(round.setup.zones, Some(total), "its layout says it");
    let round = told(&rig, "round").unwrap();
    assert!(!round.on && !round.restores);
    assert!(matches!(round.area, Area::Strip(ref layout) if layout.total_leds == total));

    let (tape, _) = fake.last("tape");
    assert_eq!(tape.place, Place::Port("COM7".into()));
    let plug = tape.plug.unwrap();
    assert_eq!((plug.vid, plug.pid), (0x303A, 0x80C2));
    assert_eq!(plug.location.as_deref(), Some("1-4"));

    let area = |id: &str| match told(&rig, id).unwrap().area {
        Area::Screen {
            left,
            bottom,
            right,
            top,
        } => [left, bottom, right, top],
        other => panic!("{other:?}"),
    };
    assert_eq!(area("part"), [-1.0, 0.0, 0.0, 1.0]);
    assert_eq!(area("lamp"), [-1.0, 0.5, 1.0, 1.0]);
    assert_eq!(fake.last("lamp").0.setup.zones, None);
    assert_eq!(area("all"), [-1.0, -1.0, 1.0, 1.0]);
}

#[test]
fn only_a_row_this_build_can_drive_has_a_thread() {
    let mut rows = vec![
        json!({ "id": "later", "brand": "wiz", "address": "192.168.1.60", "on": true }),
        json!({ "id": "wall", "brand": "hologram", "on": true }),
        json!({ "id": "far", "brand": "govee", "address": "bars.local", "on": true }),
        json!({ "id": "hid", "brand": "nanoleaf_usb", "on": true }),
    ];
    // Two strips and Hue are lights too, and the list ends at 32.
    for n in 0..26 {
        rows.push(json!({ "id": format!("b{n}"), "brand": "govee", "address": format!("192.168.1.{n}"), "on": true }));
    }
    let (rig, fake) = rig(&["govee", "nanoleaf_usb"], json!(rows));
    let started = fake.started.lock().unwrap();
    let ids: Vec<&str> = started.iter().map(|(spec, _)| spec.id.as_str()).collect();
    let expected: Vec<String> = (0..25).map(|n| format!("b{n}")).collect();
    assert_eq!(ids, expected);
    assert!(told(&rig, "later").is_none() && told(&rig, "b25").is_none());

    let rows = snapshot(&rig.handle()).lights;
    let on = |id: &str| rows.iter().find(|row| row.id == id).unwrap().on;
    assert!(on("b0") && !on("far") && !on("hid") && !on("later") && !on("wall") && !on("b25"));
    let mut shown = LightingRuntimeSnapshot::default();
    count_lights(&rig.handle(), |counts: LightCounts| {
        counts.show_in(&mut shown)
    });
    assert_eq!(shown.lights_on, 2 + 25);
}

// ---------------------------------------------------------------------------
// A row that changes
// ---------------------------------------------------------------------------

/// Whether the light gets a new thread for it, and whether what runs is applied again.
#[test]
fn a_change_of_a_row_costs_what_it_needs_and_no_more() {
    type Change = fn(&mut Value);
    let changes: [(&str, Change, bool, bool); 14] = [
        ("name", |row| row["name"] = json!("Shelf"), false, false),
        ("on", |row| row["on"] = json!(false), false, false),
        (
            "after off",
            |row| row["afterOff"] = json!("restore"),
            false,
            false,
        ),
        (
            "its count",
            |row| row["known"] = json!({ "zones": 12 }),
            false,
            false,
        ),
        (
            "its state",
            |row| row["known"] = json!({ "hasState": true }),
            false,
            false,
        ),
        (
            "who it is",
            |row| row["identity"] = json!("aa"),
            false,
            false,
        ),
        ("later", |row| row["later"] = json!([1]), false, false),
        (
            "a side",
            |row| row["sides"] = json!([{ "side": "left" }]),
            false,
            true,
        ),
        (
            "a lamp",
            |row| row["screen"] = json!({ "left": 0, "bottom": 0, "right": 1, "top": 1 }),
            false,
            true,
        ),
        (
            "address",
            |row| row["address"] = json!("192.168.1.9"),
            true,
            true,
        ),
        ("key", |row| row["keyRef"] = json!("k2"), true, true),
        (
            "setting",
            |row| row["settings"] = json!({ "zones": 5 }),
            true,
            true,
        ),
        (
            "hardware",
            |row| row["hardware"] = json!({ "colorOrder": "grb" }),
            true,
            true,
        ),
        ("brand", |row| row["brand"] = json!("wiz"), true, true),
    ];
    for (name, by, restarts, applies) in changes {
        // Also with the lights off: nothing else would tell the light.
        for kind in [Solid, Off] {
            let (rig, fake) = rig(&["govee", "wiz"], json!([bars()]));
            choose(&rig, kind);
            let asked = || rig.state().outputs.refreshes_asked_for();
            let before = asked();
            change(&rig, by);
            assert_eq!(fake.starts_of("bars"), 1 + usize::from(restarts), "{name}");
            assert_eq!(asked(), before + u64::from(applies), "{name}");
            assert!(fake.ended.lock().unwrap().is_empty(), "{name}");
            let is_told = told(&rig, "bars").unwrap();
            assert!(Arc::ptr_eq(&is_told.light, &fake.last("bars").1), "{name}");
            assert_eq!(is_told.on, name != "on", "{name}");
            // There is nothing it could be put back to, as far as it said.
            assert!(!is_told.restores, "{name}");
            rig.wait_for_the_settings();
        }
    }
}

#[test]
fn a_row_that_goes_takes_its_thread_along_and_a_strip_with_its_id_does_too() {
    let (rig, fake) = rig(&["govee"], json!([bars()]));
    let asked = || rig.state().outputs.refreshes_asked_for();
    let before = asked();
    assert_eq!(before, 0, "a launch applies its mode with them anyway");
    update_as_user(&rig.handle(), |state| {
        state["lights"]["rows"] = json!([]);
        true
    })
    .unwrap();
    assert_eq!(*fake.ended.lock().unwrap(), ["bars"]);
    assert!(told(&rig, "bars").is_none());
    assert_eq!(asked(), before + 1);

    update_as_user(&rig.handle(), |state| {
        state["lights"]["rows"] = json!([bars()]);
        true
    })
    .unwrap();
    assert_eq!(fake.starts_of("bars"), 2);
    let before = asked();
    // Rust's own write, which applies nothing by itself.
    update_from_rust(&rig.handle(), |state| {
        let strips = state["ledStrips"].as_array_mut().unwrap();
        strips.push(json!({ "id": "bars", "enabled": false }));
        true
    })
    .unwrap();
    assert_eq!(*fake.ended.lock().unwrap(), ["bars", "bars"]);
    assert_eq!(asked(), before + 1);
}

/// The bridge is a light too, and whatever is the 33rd by that has no thread any more.
#[test]
fn a_bridge_that_comes_ends_the_list_sooner_for_the_threads_as_well() {
    let lamp = |n: usize| json!({ "id": format!("b{n}"), "brand": "govee", "address": format!("192.168.1.{n}"), "on": true });
    let rows: Vec<Value> = (0..30).map(lamp).collect();
    let (rig, fake) = rig(&["govee"], json!(rows));
    assert!(fake.ended.lock().unwrap().is_empty() && told(&rig, "b29").is_none());
    let bridge = |there: bool| {
        update_from_rust(&rig.handle(), |state| {
            state["hueAppKey"] = there.then_some("key").into();
            state["lastHueAreaId"] = there.then_some("area").into();
            true
        })
        .unwrap();
    };
    bridge(false);
    assert!(told(&rig, "b29").is_some());
    bridge(true);
    assert!(told(&rig, "b29").is_none());
    assert_eq!(*fake.ended.lock().unwrap(), ["b29"]);
}

/// Over the host itself. Nobody is at that address, and it is outside every home, so nothing is sent.
#[test]
fn thirty_changes_of_a_row_leave_one_thread_that_knows_what_it_is_to_do() {
    let journal = Arc::new(Journal::at(nowhere("host")));
    let host = Host::new(
        Cables::new(Arc::new(|_| false)),
        journal,
        &Sockets::default(),
        Arc::new(|| ()),
    );
    let lamp = json!({ "id": "lamp", "brand": "yeelight", "address": "192.0.2.1", "on": true });
    let rig = rig_over(&["yeelight"], json!([lamp]), Box::new(host));
    choose(&rig, Solid);
    let mut threads = vec![told(&rig, "lamp").unwrap().light];
    for zones in 1..=30 {
        change(&rig, |row| row["settings"] = json!({ "zones": zones }));
        let now = told(&rig, "lamp").unwrap().light;
        assert!(!Arc::ptr_eq(&now, threads.last().unwrap()));
        assert_eq!(want(&rig, "lamp"), Some(Want::Lit), "change {zones}");
        threads.push(now);
    }
    let last = threads.pop().unwrap();
    wait_until("the threads before it are over", || {
        threads.iter().all(|light| light.is_over())
    });
    assert!(!last.is_over());
    update_as_user(&rig.handle(), |state| {
        state["lights"]["rows"] = json!([]);
        true
    })
    .unwrap();
    wait_until("the last one is over", || last.is_over());
}

/// Behind a port a light asks whether that is a strip's, and what is saved says so.
#[test]
fn a_thread_that_asks_the_store_while_the_rows_are_followed_ends() {
    struct Asks(AppHandle<tauri::test::MockRuntime>, Mutex<Sender<bool>>);
    impl Threads for Asks {
        fn starts(&self, _: LightSpec) -> Option<Arc<Hosted>> {
            let (app, tells) = (self.0.clone(), self.1.lock().unwrap().clone());
            std::thread::spawn(move || tells.send(persisted(&app).is_some()));
            Some(Arc::default())
        }

        fn looks_at(&self, _: LightSpec) -> Outcome<Looked> {
            Err(Trouble::Unsupported)
        }

        fn parts_of(&self, _: LightSpec) -> Outcome<Vec<Part>> {
            Err(Trouble::Unsupported)
        }

        fn begins_pairing(&self) -> u64 {
            0
        }

        fn pairs_with(&self, _: LightSpec, _: u64) -> Outcome<Secret> {
            Err(Trouble::Unsupported)
        }

        fn stops_pairing(&self) {}

        fn ends(&self, _: &str) {
            self.starts(LightSpec {
                id: String::new(),
                brand: String::new(),
                place: Place::Here,
                identity: None,
                plug: None,
                key: Key::none(),
                setup: Setup::default(),
            });
        }

        fn quits(&self, _: Duration) {}
    }
    let (rig, _ports) = two_strips();
    rig.app.manage(BrandsHandle {
        offered: vec!["govee"],
        air: Arc::<Air>::default(),
        networks: Vec::new(),
    });
    let (tells, told) = channel();
    rig.seed(json!({ "lights": { "rows": [bars()] } }));
    let threads = Asks(rig.handle(), Mutex::new(tells));
    begin(
        &rig.handle(),
        Box::new(threads),
        &Journal::at(nowhere("asks")),
    );
    change(&rig, |row| row["address"] = json!("192.168.1.9"));
    update_as_user(&rig.handle(), |state| {
        state["lights"]["rows"] = json!([]);
        true
    })
    .unwrap();
    for _ in 0..3 {
        assert!(told.recv_timeout(FAR_OFF).expect("it still waits"));
    }
}

// ---------------------------------------------------------------------------
// Its switch
// ---------------------------------------------------------------------------

#[test]
fn a_switch_of_a_brand_light_moves_that_light_and_nothing_else_in_the_file() {
    let (rig, fake) = rig(&["govee"], json!([bars()]));
    // Off by the output alone, so their own switches are on.
    rig.seed(json!({ "lastOutputTargets": [] }));
    let (strips, targets) = (rig.saved("ledStrips"), rig.saved("lastOutputTargets"));
    assert_eq!(choose(&rig, Solid), "OUTPUTS_APPLIED");
    assert_eq!(want(&rig, "bars"), Some(Want::Lit));

    let off = switches(&rig, "bars", false);
    assert!(off.outcome.mode_ended, "it was all there was");
    assert_eq!(row(&rig, 0)["on"], json!(false));
    assert_eq!(want(&rig, "bars"), Some(DARK));
    assert_eq!(choose(&rig, Solid), "OUTPUTS_NO_LIGHTS");

    assert_eq!(switches(&rig, "bars", true).status.code, "OUTPUTS_APPLIED");
    assert_eq!(row(&rig, 0)["on"], json!(true));
    assert_eq!(rig.saved("ledStrips"), strips);
    assert_eq!(rig.saved("lastOutputTargets"), targets);
    assert_eq!(fake.starts_of("bars"), 1);
}

/// The way of a change from the file to the light, with the lights off, where no turn comes by itself.
#[test]
fn a_setting_changed_while_nothing_runs_reaches_the_light_by_a_turn_of_its_own() {
    let (rig, fake) = rig(&["govee"], json!([bars()]));
    choose(&rig, Solid);
    choose(&rig, Off);
    assert_eq!(want(&rig, "bars"), Some(DARK));
    change(&rig, |row| row["settings"] = json!({ "zones": 5 }));
    rig.wait_for_the_settings();
    assert_eq!(fake.starts_of("bars"), 2);
    // The new thread puts nothing back that the user switched off.
    assert_eq!(want(&rig, "bars"), Some(DARK));

    choose(&rig, Solid);
    change(&rig, |row| row["settings"] = json!({ "zones": 6 }));
    rig.wait_for_the_settings();
    assert_eq!(want(&rig, "bars"), Some(Want::Lit));
}

// ---------------------------------------------------------------------------
// What a light said
// ---------------------------------------------------------------------------

#[test]
fn what_a_light_says_of_itself_is_kept_and_takes_no_turn() {
    let (rig, fake) = rig(&["govee"], json!([bars()]));
    let light = fake.last("bars").1;
    let asked = || rig.state().outputs.refreshes_asked_for();
    let before = asked();
    light.says(|report| {
        report.met = Some(Met {
            identity: Some("aa:bb".into()),
            model: Some("H6056".into()),
            name: None,
        });
        report.facts = Some(Arc::new(chain(12)));
        report.has_state = Some(false);
    });
    learn(&rig.handle());
    let mut expected = bars();
    expected["identity"] = json!("aa:bb");
    expected["known"] =
        json!({ "zones": 12, "model": "H6056", "shape": "chain", "hasState": false });
    assert_eq!(row(&rig, 0), expected);
    assert_eq!((fake.starts_of("bars"), asked()), (1, before));

    // A hand cleared it, or left it empty.
    for blank in [Value::Null, json!(" ")] {
        let mut state = json!({ "lights": { "rows": [bars()] } });
        state["lights"]["rows"][0]["identity"] = blank;
        let roster = rig.app.state::<Roster>();
        let after = learned(&rig.handle(), &roster, state.as_object().unwrap());
        assert_eq!(after["lights"]["rows"][0]["identity"], json!("aa:bb"));
    }

    // Silent again it takes nothing back, and another one at its address is not written down for it.
    let again = |identity: Option<&str>| {
        locked(&rig.app.state::<Roster>().pace).last = None;
        light.says(|report| {
            report.met = identity.map(|identity| Met {
                identity: Some(identity.into()),
                ..Met::default()
            });
            report.facts = None;
        });
        learn(&rig.handle());
    };
    again(None);
    again(Some("cc:dd"));
    assert_eq!(row(&rig, 0), expected);
}

/// Whoever looks at the page does not wait for the disk: what is told in the news itself is still written down.
#[test]
fn the_news_goes_out_before_anything_is_written_down() {
    let (rig, fake) = rig(&["govee"], json!([bars()]));
    let light = fake.last("bars").1;
    let identity = "aa:bb";
    let (here, is_told) = (std::thread::current().id(), Arc::<AtomicBool>::default());
    let tells = Arc::clone(&is_told);
    rig.app.listen_any(LIGHTS_CHANGED_EVENT, move |_| {
        if std::thread::current().id() != here {
            return;
        }
        light.says(|report| {
            report.met = Some(Met {
                identity: Some(identity.into()),
                ..Met::default()
            });
        });
        tells.store(true, Ordering::SeqCst);
    });
    // The app's own look can be the one that tells a change.
    let mut names = 0_u32..;
    while !is_told.load(Ordering::SeqCst) {
        change(&rig, |row| {
            row["name"] = json!(format!("Bars {}", names.next().unwrap()))
        });
        announce(&rig.handle());
    }
    let roster = rig.app.state::<Roster>();
    assert!(locked(&roster.pace).last.is_some());
}

/// A lamp that counts anew in every answer.
#[test]
fn a_light_that_says_something_else_all_the_time_is_written_down_now_and_then() {
    let (rig, fake) = rig(&["govee"], json!([bars()]));
    let light = fake.last("bars").1;
    let says = |zones| light.says(|report| report.facts = Some(Arc::new(chain(zones))));
    says(1);
    learn(&rig.handle());
    assert_eq!(row(&rig, 0)["known"]["zones"], json!(1));
    let roster = rig.app.state::<Roster>();
    // However slow this computer is, the time is not over.
    locked(&roster.pace).last = Some(Instant::now() + FAR_OFF);
    for zones in 2..9 {
        says(zones);
        learn(&rig.handle());
    }
    assert_eq!(row(&rig, 0)["known"]["zones"], json!(1));
    assert!(locked(&roster.pace).scheduled);
    locked(&roster.pace).last = None;
    learn(&rig.handle());
    assert_eq!(row(&rig, 0)["known"]["zones"], json!(8));
}

#[test]
fn a_light_that_moved_keeps_its_thread_and_its_row_follows() {
    let tape = json!({ "id": "tape", "brand": "awa", "address": "COM7", "on": true, "usb": { "vid": 1, "pid": 2, "serial": "5A7B2210", "later": 1 } });
    let (rig, fake) = rig(&["govee", "awa"], json!([bars(), tape]));
    let asked = || rig.state().outputs.refreshes_asked_for();
    let before = asked();
    let to = Place::Net("192.168.1.77".parse().unwrap());
    fake.last("bars")
        .1
        .says(|report| report.moved_to = Some(to));
    let plug = Plug {
        vid: 1,
        pid: 2,
        serial: Some("5A7B2210".into()),
        location: Some("1-3".into()),
    };
    fake.last("tape").1.says(|report| {
        report.moved_to = Some(Place::Port("COM9".into()));
        report.plug = Some(plug);
    });
    learn(&rig.handle());
    assert_eq!(row(&rig, 0)["address"], json!("192.168.1.77"));
    assert_eq!(row(&rig, 1)["address"], json!("COM9"));
    let usb = json!({ "vid": 1, "pid": 2, "serial": "5A7B2210", "location": "1-3", "later": 1 });
    assert_eq!(row(&rig, 1)["usb"], usb);
    assert_eq!((fake.starts_of("bars"), fake.starts_of("tape")), (1, 1));
    assert_eq!(asked(), before);

    // Another change of that row is about the light where it is now.
    change(&rig, |row| row["name"] = json!("Bars"));
    assert_eq!(fake.starts_of("bars"), 1);
}

/// The user has given the row another device by now, and the old thread still says how it was.
#[test]
fn nothing_is_written_down_of_a_light_the_row_is_no_more() {
    let (rig, fake) = rig(&["govee"], json!([bars()]));
    let light = fake.last("bars").1;
    light.says(|report| report.facts = Some(Arc::new(chain(12))));
    // Not told to the roster: the write that is under way.
    let mut rows = rig.saved("lights").unwrap();
    rows["rows"][0]["address"] = json!("192.168.1.9");
    rig.seed(json!({ "lights": rows }));
    learn(&rig.handle());
    assert!(row(&rig, 0).get("known").is_none());
}

/// Nobody knows of a lamp that it is none of the chains until it says so.
#[test]
fn a_lamp_is_placed_beside_the_screen_once_it_said_what_it_is() {
    let mut lamp = bars();
    lamp["sides"] = json!([{ "side": "right" }]);
    let (rig, fake) = rig(&["govee"], json!([lamp]));
    assert!(matches!(told(&rig, "bars").unwrap().area, Area::Sides(_)));
    let asked = rig.state().outputs.refreshes_asked_for();
    fake.last("bars").1.says(|report| {
        report.facts = Some(Arc::new(Facts {
            shape: Shape::Point,
            ..chain(1)
        }));
    });
    learn(&rig.handle());
    let Area::Screen { left, right, .. } = told(&rig, "bars").unwrap().area else {
        panic!("it runs along the side");
    };
    assert_eq!((left, right), (0.5, 1.0));
    assert_eq!(rig.state().outputs.refreshes_asked_for(), asked + 1);
    assert_eq!(fake.starts_of("bars"), 1);
}

#[test]
fn the_list_shows_a_light_as_its_thread_says_and_learns_from_it() {
    let (rig, fake) = rig(&["govee"], json!([bars()]));
    fake.last("bars").1.says(|report| {
        report.state = State::Lit;
        report.facts = Some(Arc::new(chain(12)));
    });
    let rows = snapshot(&rig.handle()).lights;
    let shown = rows.iter().find(|row| row.id == "bars").unwrap();
    assert_eq!((shown.on, shown.state), (true, LightState::Lit));
    assert_eq!(shown.device_zones, Some(12));
    wait_until("it was not written down", || {
        row(&rig, 0)["known"]["zones"] == json!(12)
    });
}

// ---------------------------------------------------------------------------
// A plug that is out and in
// ---------------------------------------------------------------------------

#[test]
fn a_kit_is_told_once_when_its_port_is_there_again() {
    let tape = json!({ "id": "tape", "brand": "awa", "address": "COM7", "on": true, "usb": { "vid": 0x1A86, "pid": 0x7523, "serial": "5A7B2210" } });
    let (rig, fake) = rig(&["awa"], json!([tape]));
    let light = fake.last("tape").1;
    let listed = |serial: &str| {
        let mut port = super::super::listed_for_tests("COM9");
        port.usb.as_mut().unwrap().serial_number = Some(serial.to_string());
        port
    };
    let own = || vec![listed("5A7B2210")];
    // How often it was rung, which is all it is told.
    let rings = |ports: &[SerialPortDescriptor]| {
        let before = light.rings();
        ports_listed(&rig.handle(), ports);
        light.rings() - before
    };
    assert_eq!(rings(&own()), 0, "it was there all the time");
    assert_eq!(rings(&[]), 0);
    assert_eq!(rings(&[listed("B811XY09")]), 0, "a printer with its chip");
    assert_eq!(rings(&own()), 1);
    assert_eq!(rings(&own()), 0);

    // Out and in between two listings. A board that hangs looks the same, so it is told once.
    light.says(|report| report.state = State::Lit);
    assert_eq!(rings(&own()), 0);
    light.says(|report| report.state = State::Unplugged);
    assert_eq!(rings(&own()), 1);
    assert_eq!(rings(&own()), 0);
}

fn hid_id(brand: &str) -> &'static ::lights::driver::Hid {
    let mut brands = ::lights::drivers::BRANDS.iter();
    let ids = brands.find_map(|one| match one.card.seek {
        Seek::Hid([id, ..]) if one.card.brand == brand => Some(id),
        _ => None,
    });
    ids.unwrap()
}

/// It has a path of the system in place of a port, and nobody lists such devices for a list without one.
#[test]
fn a_hid_device_is_told_when_it_is_plugged_in_again() {
    let id = hid_id("nanoleaf_usb");
    let plug = Plug {
        vid: id.vid.unwrap(),
        pid: id.pid.unwrap(),
        serial: Some("5A7B2210".into()),
        location: None,
    };
    let edge = json!({ "id": "edge", "brand": "nanoleaf_usb", "address": "hid-1", "on": true, "usb": { "vid": plug.vid, "pid": plug.pid, "serial": "5A7B2210" } });
    let (rig, fake) = rig(&["nanoleaf_usb"], json!([edge]));
    let (spec, light) = fake.last("edge");
    assert_eq!(spec.place, Place::Hid("hid-1".into()));
    let air = Arc::clone(&rig.app.state::<BrandsHandle>().air);
    let rings = || {
        let before = light.rings();
        ports_listed(&rig.handle(), &[]);
        rig.wait_for_rest();
        light.rings() - before
    };
    assert_eq!(rings(), 0);
    air.plugs("hid-2", plug, id.usage.unwrap_or_default(), None);
    assert_eq!(rings(), 1, "under another path");
    assert_eq!(rings(), 0);
    air.unplugs("hid-2");
    assert_eq!(rings(), 0);
}

/// Not every one says a number. Its socket tells it then, and where the system says none, that it is the only
/// one there; its path is another one after each plug.
#[test]
fn a_hid_device_without_a_number_is_told_too() {
    for (was_in, is_in, others, comes) in [
        (Some("1-4"), Some("1-4"), 0, true),
        (Some("1-4"), Some("1-2"), 0, false),
        (None, None, 0, true),
        // Of two nobody can tell which it is.
        (None, None, 1, false),
    ] {
        let id = hid_id("nanoleaf_usb");
        let plug = |location: Option<&str>| Plug {
            vid: id.vid.unwrap(),
            pid: id.pid.unwrap(),
            serial: None,
            location: location.map(str::to_string),
        };
        let usb = json!({ "vid": id.vid, "pid": id.pid, "location": was_in });
        let edge = json!({ "id": "edge", "brand": "nanoleaf_usb", "address": "hid-1", "on": true, "usb": usb });
        let (rig, fake) = rig(&["nanoleaf_usb"], json!([edge]));
        let light = fake.last("edge").1;
        let air = Arc::clone(&rig.app.state::<BrandsHandle>().air);
        let looks = || {
            let before = light.rings();
            ports_listed(&rig.handle(), &[]);
            rig.wait_for_rest();
            light.rings() - before
        };
        assert_eq!(looks(), 0);
        for other in 0..=others {
            let path = format!("hid-{}", other + 2);
            air.plugs(&path, plug(is_in), id.usage.unwrap_or_default(), None);
        }
        assert_eq!(looks(), u64::from(comes), "{was_in:?} {is_in:?} {others}");
    }
}

/// The list cannot be had while a device hangs in it. That is no plug that was out and in.
#[test]
fn a_list_that_does_not_come_tells_nothing_and_holds_up_no_port() {
    let id = hid_id("nanoleaf_usb");
    let plug = Plug {
        vid: id.vid.unwrap(),
        pid: id.pid.unwrap(),
        serial: Some("5A7B2210".into()),
        location: None,
    };
    let edge = json!({ "id": "edge", "brand": "nanoleaf_usb", "address": "hid-1", "on": true, "usb": { "vid": plug.vid, "pid": plug.pid, "serial": "5A7B2210" } });
    let tape = json!({ "id": "tape", "brand": "awa", "address": "COM7", "on": true });
    let (rig, fake) = rig(&["nanoleaf_usb", "awa"], json!([edge, tape]));
    let (light, tape) = (fake.last("edge").1, fake.last("tape").1);
    let air = Arc::clone(&rig.app.state::<BrandsHandle>().air);
    air.plugs("hid-1", plug, id.usage.unwrap_or_default(), None);
    let looks = || {
        ports_listed(&rig.handle(), &[]);
        rig.wait_for_rest();
    };
    looks();
    let before = light.rings();
    air.fails(true);
    looks();
    air.fails(false);
    looks();
    assert_eq!(light.rings(), before);

    // While it hangs the ports are looked at, and nobody asks a second time.
    let held = air.holds();
    ports_listed(&rig.handle(), &[]);
    wait_until("nobody asked", || air.asks_for_plugs() == 1);
    let before = tape.rings();
    let mut port = super::super::listed_for_tests("COM7");
    port.usb = None;
    ports_listed(&rig.handle(), &[port]);
    assert_eq!(tape.rings(), before + 1);
    assert_eq!(air.asks_for_plugs(), 1);
    drop(held);
    rig.wait_for_rest();
}

#[test]
fn a_kit_that_is_not_plugged_in_says_so_while_nothing_runs() {
    let tape = json!({ "id": "tape", "brand": "awa", "address": "COM7", "on": true });
    let (rig, _) = rig(&["awa"], json!([tape]));
    let state = || {
        let rows = snapshot(&rig.handle()).lights;
        rows.iter().find(|row| row.id == "tape").unwrap().state
    };
    assert_eq!(state(), LightState::Ready);
    ports_listed(&rig.handle(), &[]);
    assert_eq!(state(), LightState::Unplugged);
    ports_listed(&rig.handle(), &[super::super::listed_for_tests("COM7")]);
    assert_eq!(state(), LightState::Ready);
}

// ---------------------------------------------------------------------------
// The journal
// ---------------------------------------------------------------------------

/// It is all that is left of a lamp that a crash left dark.
#[test]
fn only_a_list_that_can_be_read_says_what_is_owed_no_more() {
    let owed = json!({ "brand": "govee", "identity": null, "before": { "on": true }, "darkened": false, "at": 1 });
    let left = json!({ "version": 1, "owed": { "bars": owed, "gone": owed }, "held": {}, "startedAt": null });
    let rows = |rows: Value| json!({ "lights": { "rows": rows } });
    for (saved, kept) in [
        (rows(json!([bars()])), vec!["bars"]),
        // Of a brand that is not offered by now, or that a later build added.
        (
            rows(json!([{ "id": "bars", "brand": "hologram" }])),
            vec!["bars"],
        ),
        (rows(json!([])), vec![]),
        (json!({ "lights": "x" }), vec!["bars", "gone"]),
        (json!({ "lights": { "rows": {} } }), vec!["bars", "gone"]),
        (json!({}), vec!["bars", "gone"]),
        // Begun anew: the first write set the damaged one aside.
        (
            json!({ "lights": { "rows": [bars()] }, "lightsUnread": ["x"] }),
            vec!["bars", "gone"],
        ),
    ] {
        let path = nowhere("left");
        std::fs::write(&path, left.to_string()).unwrap();
        let (rig, _ports) = two_strips();
        rig.seed(saved.clone());
        let fake = Box::new(Arc::<Fake>::default());
        begin(&rig.handle(), fake, &Journal::at(path.clone()));
        let file: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let ids: Vec<&String> = file["owed"].as_object().unwrap().keys().collect();
        assert_eq!(ids, kept, "{saved}");
        std::fs::remove_file(&path).unwrap();
    }
}

/// The host puts back what is lit, and leaves dark what is dark for a lock: a restart behind it would light the
/// room. A mode that was still to start lights nothing any more.
#[test]
fn a_quit_leaves_each_light_to_the_host_as_it_was_wanted_last() {
    for is_locked in [false, true] {
        let (rig, fake) = rig(&["govee"], json!([bars()]));
        rig.app.manage(AwayWatch::default());
        choose(&rig, Solid);
        if is_locked {
            note_away(&rig.handle(), Reason::Locked, true);
            rig.wait_for_rest();
        }
        let wanted = if is_locked { Want::Paused } else { Want::Lit };
        assert_eq!(want(&rig, "bars"), Some(wanted));

        let handle = rig.handle();
        let state = handle.state::<LightingRuntimeState>();
        let turn = state.hold_transition_for_tests();
        let app = rig.handle();
        let late = tauri::async_runtime::spawn(async move {
            let request = ApplyOutputsRequest {
                mode: Some(serde_json::from_value(json!({ "kind": "ambilight" })).unwrap()),
                targets: None,
                lights: None,
                origin: LightingOrigin::User,
                scene: None,
            };
            apply_outputs_with(&app, request).await
        });
        rig.wait_in_the_queue(1);
        let budget = CleanupBudget {
            lighting: FAR_OFF,
            hue_deadline: FAR_OFF,
            hue_grace: FAR_OFF,
            lights_deadline: FAR_OFF,
        };
        run_cleanup(app_cleanup_steps(&handle), &budget);
        assert_eq!(
            *fake.left.lock().unwrap(),
            [("bars".to_string(), Some(wanted))]
        );
        let last = told(&rig, "bars").unwrap().light.wished();
        drop(turn);
        block_on(late).unwrap().unwrap();
        rig.wait_for_rest();
        assert_eq!(told(&rig, "bars").unwrap().light.wished(), last);
    }
}

/// `.bak` is one write older, and the light that is dark may have been added in that write.
#[test]
fn a_list_out_of_the_backup_says_nothing_of_what_is_owed() {
    let folder = nowhere("backup").with_extension("");
    std::fs::create_dir(&folder).unwrap();
    let (settings, left) = (folder.join("shell-state.json"), folder.join("left.json"));
    let owed = json!({ "brand": "govee", "identity": null, "before": { "on": true }, "darkened": false, "at": 1 });
    let owed = json!({ "version": 1, "owed": { "gone": owed }, "held": {}, "startedAt": null })
        .to_string();
    let saved = json!({ "shell-state": { "lights": { "rows": [bars()] } } }).to_string();
    for (now, keeps) in [("{ \"shell-state\": { \"li", true), (&*saved, false)] {
        std::fs::write(&settings, now).unwrap();
        let backup = crate::commands::shell_state::backup_path(&settings);
        std::fs::write(backup, &saved).unwrap();
        std::fs::write(&left, &owed).unwrap();
        let app = tauri::test::mock_app();
        app.manage(ShellStateStore::new(settings.clone()));
        let fake = Box::new(Arc::<Fake>::default());
        begin(app.handle(), fake, &Journal::at(left.clone()));
        let kept = std::fs::read_to_string(&left).unwrap();
        assert_eq!(kept.contains("gone"), keeps, "{now}");
    }
    std::fs::remove_dir_all(&folder).unwrap();
}
