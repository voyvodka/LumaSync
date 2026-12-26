//! Lights that are switched one by one, over everything that can run or be on its way. What a press leaves
//! is what the same lights would have had, had they been on from the start: each case runs once with the
//! press and once without, and the mode, the strips, the stream, the ports and what is saved have to come
//! out the same. Then an Off, which leaves every one of them dark.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use serialport::SerialPortInfo;
use tauri::async_runtime::{block_on, spawn};
use tauri::ipc::Channel;
use tauri::Manager;

use super::app_light_life_tests::{
    closes, kind_only, request, save_only, scenes, solid, starts, with_the_rule,
};
use super::gone_output_tests::{away_changes, wait_until};
use super::hue_driver::HueDriver;
use super::led_test_pattern::{
    start_led_test_pattern, stop_led_test_pattern, StartLedTestPatternPayload,
};
use super::outputs::{
    apply_outputs_with, drop_local_output, note_hue_reachable, ApplyOutputsRequest, Gone,
    LightingOrigin,
};
use super::picture_press_tests::{start, with_preview};
use super::snapshot::OutputTarget;
use super::test_support::{calibration, listed_port, Rig, RigSetup, SilentBoard};
use super::tuning::ScenePlay;
use super::{LightingModeConfig, LightingModeKind};
use crate::app_light::saved::AppLight;
use crate::commands::device_connection::{
    connect_port, SerialPortAccess, SerialPortIo, SettledPort,
};
use crate::commands::led_output::{LedOutputBridge, LedOutputError, LedPacketSender};
use crate::commands::lighting_mode::outputs::ConnectedBy;
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::local_reconnect::LocalReconnect;
use crate::commands::preview::feed::refresh;
use crate::commands::preview::{PreviewSessionState, SceneKind};
use crate::commands::shell_state::ShellStateStore;
use crate::lights::commands::forget_light;

const A: &str = "COM-A";
const B: &str = "COM-B";
/// Addresses reserved for documentation (RFC 5737): no device has them.
const PANEL: &str = "192.0.2.10";
const SHELF: &str = "192.0.2.11";

// ---------------------------------------------------------------------------
// Ports as a system has them
// ---------------------------------------------------------------------------

#[derive(Default)]
struct Plugs {
    there: BTreeSet<String>,
    /// Held open by the writer of the lights, so nobody else can open it.
    held: BTreeSet<String>,
    /// The last frame. A strip keeps it when its port is closed, and loses it when the port is opened: that
    /// starts its board anew.
    shows: BTreeMap<String, Vec<u8>>,
    opened: Vec<String>,
}

#[derive(Default)]
struct Ports(Mutex<Plugs>, Mutex<()>);

impl Ports {
    fn plug(&self, port: &str) {
        self.0.lock().unwrap().there.insert(port.to_string());
    }

    fn lit(&self, port: &str) -> bool {
        let plugs = self.0.lock().unwrap();
        let shows = plugs.shows.get(port);
        // Past the header of a LumaSync packet and ahead of its checksum.
        shows.is_some_and(|packet| packet[5..packet.len() - 1].iter().any(|byte| *byte != 0))
    }

    fn held(&self, port: &str) -> bool {
        self.0.lock().unwrap().held.contains(port)
    }

    fn opened(&self) -> Vec<String> {
        self.0.lock().unwrap().opened.clone()
    }

    /// No board gets past its settle while this is held.
    fn hold_opens(&self) -> std::sync::MutexGuard<'_, ()> {
        self.1.lock().unwrap()
    }
}

impl LedPacketSender for Ports {
    fn send(&self, port: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        let mut plugs = self.0.lock().unwrap();
        if !plugs.there.contains(port) {
            return Err(LedOutputError {
                code: "LED_OUTPUT_WRITE_FAILED",
                details: None,
            });
        }
        plugs.held.insert(port.to_string());
        plugs.shows.insert(port.to_string(), packet.to_vec());
        Ok(())
    }

    fn disconnect_session(&self, port: &str) {
        self.0.lock().unwrap().held.remove(port);
    }
}

impl SerialPortIo for Ports {
    fn available_ports(&self) -> serialport::Result<Vec<SerialPortInfo>> {
        let there = self.0.lock().unwrap().there.clone();
        Ok(there.into_iter().map(listed_port).collect())
    }

    fn open_and_settle(&self, port: &str) -> serialport::Result<SettledPort> {
        drop(self.1.lock().unwrap());
        let mut plugs = self.0.lock().unwrap();
        plugs.opened.push(port.to_string());
        if plugs.held.contains(port) {
            let kind = serialport::ErrorKind::Io(std::io::ErrorKind::PermissionDenied);
            return Err(serialport::Error::new(kind, "the app holds it itself"));
        }
        plugs.shows.remove(port);
        Ok(Box::new(SilentBoard))
    }
}

// ---------------------------------------------------------------------------
// The lights of a case
// ---------------------------------------------------------------------------

/// Which lights are on, of `a`, `b` and `hue`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct On {
    a: bool,
    b: bool,
    hue: bool,
}

const fn on(a: bool, b: bool, hue: bool) -> On {
    On { a, b, hue }
}

impl On {
    fn none(self) -> bool {
        self == on(false, false, false)
    }

    fn pressed(mut self, press: Press) -> Self {
        for (id, wanted) in press {
            match *id {
                "a" => self.a = *wanted,
                "b" => self.b = *wanted,
                _ => self.hue = *wanted,
            }
        }
        self
    }

    fn targets(self) -> Vec<&'static str> {
        let strips = (self.a || self.b).then_some("usb");
        strips
            .into_iter()
            .chain(self.hue.then_some("hue"))
            .collect()
    }
}

type Press = &'static [(&'static str, bool)];

const STARTS: &[On] = &[
    on(true, false, false),
    on(true, true, false),
    on(false, false, true),
    on(true, false, true),
    on(true, true, true),
];

const PRESSES: &[Press] = &[
    &[("a", false)],
    &[("a", true)],
    &[("b", true)],
    &[("b", false)],
    &[("hue", true)],
    &[("hue", false)],
    &[("a", false), ("b", true)],
    &[("a", false), ("hue", true)],
    &[("b", true), ("hue", false)],
    &[("a", false), ("b", false), ("hue", false)],
];

/// What is on the lights, or on its way to them, when the press comes.
#[derive(Clone, Copy, Debug, PartialEq)]
enum While {
    Off,
    Mode(LightingModeKind),
    /// A launch whose bridge does not answer until after the press.
    BridgeLate,
    /// A launch whose strips are plugged in after the press.
    StripsLate,
    /// The press comes while the launch is still asking the bridge.
    Launching,
    /// The same with a mode the user has just chosen.
    Starting,
    Picture,
    /// A test of strip `a`.
    Test,
    App,
    Away,
}

struct World {
    rig: Rig,
    ports: Arc<Ports>,
}

fn strip(id: &str, port: &str, on: bool) -> Value {
    json!({
        "id": id, "enabled": on, "hardware": {}, "layout": calibration(),
        "transport": { "kind": "serial", "portName": port },
    })
}

impl World {
    /// The app at rest, with the lights that are on connected and `last` the mode it had.
    fn new(lights: On, last: LightingModeKind, plugged: bool) -> Self {
        let mode = json!({ "kind": last, "solid": solid(40, 0.8).solid });
        let rig = with_preview(Rig::new(RigSetup {
            serial_connected: false,
            calibrated: false,
            state: json!({
                "ledStrips": [strip("a", A, lights.a), strip("b", B, lights.b)],
                "lastOutputTargets": lights.targets(),
                "lightingMode": mode,
                "trayMenu": scenes(1.4),
            }),
            ..RigSetup::default()
        }));
        with_the_rule(&rig);
        let ports = Arc::new(Ports::default());
        rig.state()
            .replace_output_bridge_for_tests(LedOutputBridge::from_sender(ports.clone()));
        rig.app.manage(SerialPortAccess::from_io(ports.clone()));
        rig.app.manage(LocalReconnect::default());
        let world = Self { rig, ports };
        if plugged {
            world.plug_in();
        }
        world
    }

    /// Both cables, and what the port watcher does about them.
    fn plug_in(&self) {
        for port in [A, B] {
            self.ports.plug(port);
        }
        for port in [A, B] {
            block_on(connect_port(&self.rig.handle(), port, ConnectedBy::Itself));
        }
        self.rest();
    }

    fn registry(&self) -> tauri::State<'_, LocalOutputRegistry> {
        self.rig.app.state::<LocalOutputRegistry>()
    }

    fn send(&self, request: ApplyOutputsRequest) -> String {
        let answer = block_on(apply_outputs_with(&self.rig.handle(), request)).unwrap();
        answer.status.code
    }

    fn choose(&self, mode: LightingModeConfig) -> String {
        self.send(request(Some(mode), None, LightingOrigin::User, None))
    }

    fn boot(&self) {
        self.send(request(None, None, LightingOrigin::Boot, None));
    }

    fn press(&self, press: Press) -> String {
        self.send(switching(press))
    }

    /// Nothing is on its way, a turn set off by the last one included.
    fn rest(&self) {
        wait_until("something still goes on", || {
            let state = self.rig.state();
            self.rig.wait_for_rest();
            let opening = !self.registry().facts().connecting.is_empty();
            let idle = json!(state.snapshot.read().phase) == "idle";
            !opening && idle && !state.has_work_under_way()
        });
    }

    fn facts(&self) -> Value {
        self.rest();
        let rig = &self.rig;
        let state = rig.state();
        let running = rig.running();
        let shown = state.snapshot.read();
        let intent = state.outputs.intent();
        let strip = |port: &str| {
            let connected = self.registry().connected_serial_ports();
            let driven = state.drives_serial(port);
            // A picture that moves can be dark there at any moment.
            let moves = driven && rig.worker_running();
            json!({
                "connected": connected.iter().any(|one| one == port),
                "driven": driven,
                "lit": (!moves).then(|| self.ports.lit(port)),
            })
        };
        let saved = rig.app.state::<ShellStateStore>().snapshot().state.unwrap();
        json!({
            "runs": running.kind,
            "on": running.targets,
            "shown": {
                "kind": shown.mode.kind,
                "active": shown.active_targets,
                "selected": shown.selected_targets,
                "missing": shown.missing_targets,
                "strip": shown.usb_held_out_reason,
                "hue": shown.hue_held_out_reason,
                "wait": shown.boot_hue_retry,
            },
            "wanted": format!("{:?} {:?} {:?}", intent.kind, intent.targets, intent.missing),
            "a": strip(A),
            "b": strip(B),
            "hue": {
                "streams": rig.hue.streaming(),
                "active": rig.hue.runtime_active(),
                "is": state.outputs.hue_belongs_to(),
            },
            "borrowed": state.scene_active() || state.test_pattern_active(),
            "saved": {
                "strips": saved["ledStrips"],
                "outputs": saved["lastOutputTargets"],
                "mode": saved["lightingMode"]["kind"],
            },
        })
    }
}

fn switching(press: Press) -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        lights: Some(press.iter().map(|(id, on)| (id.to_string(), *on)).collect()),
        ..request(None, None, LightingOrigin::User, None)
    }
}

fn plain(kind: LightingModeKind) -> LightingModeConfig {
    kind_only(kind)
}

/// The kind a mode has at the end of a case, where a light is on.
fn mode_of(during: While) -> LightingModeKind {
    match during {
        While::Off => LightingModeKind::Off,
        While::Mode(kind) => kind,
        _ => LightingModeKind::Solid,
    }
}

/// A test of the strip `a`, as its page makes it.
fn test_strip_a(world: &World) {
    let payload: StartLedTestPatternPayload = serde_json::from_value(json!({
        "pattern": { "kind": "solid", "r": 0, "g": 255, "b": 0 },
        "brightness": 1.0,
        "lights": ["a"],
    }))
    .unwrap();
    block_on(start_led_test_pattern(world.rig.handle(), payload)).unwrap();
}

/// The lights `from`, and `during`, as they are when the press comes.
fn before(from: On, during: While) -> World {
    let kind = mode_of(during);
    let launches = matches!(
        during,
        While::BridgeLate | While::StripsLate | While::Launching
    );
    let world = World::new(from, kind, during != While::StripsLate);
    match during {
        While::Off => {
            world.boot();
        }
        While::BridgeLate => {
            world
                .rig
                .hue
                .script_starts(&["TRANSIENT_RETRY_SCHEDULED"; 12]);
            world.boot();
            note_hue_reachable(&world.rig.handle(), false);
        }
        While::StripsLate => world.boot(),
        While::Launching | While::Starting => {}
        _ => {
            world.choose(plain(kind));
        }
    }
    if !launches {
        world.rest();
    }
    match during {
        While::Picture => {
            block_on(start(&world.rig, SceneKind::Spiral)).unwrap();
        }
        While::Test => test_strip_a(&world),
        While::App => {
            starts(&world.rig, &AppLight::Scene("party".to_string())).unwrap();
        }
        While::Away => {
            away_changes(&world.rig, true);
            world.rest();
        }
        _ => {}
    }
    world
}

/// The press, and what was on its way when it came.
fn pressed(world: &World, during: While, press: Press) {
    let rig = &world.rig;
    let app = rig.handle();
    match during {
        While::Launching | While::Starting => {
            let gate = rig.hue.hold_starts();
            let entered = rig.hue.starts_entered();
            let chosen = if during == While::Launching {
                request(None, None, LightingOrigin::Boot, None)
            } else {
                let mode = Some(plain(LightingModeKind::Solid));
                request(mode, None, LightingOrigin::User, None)
            };
            let of = app.clone();
            let asked = spawn(async move { apply_outputs_with(&of, chosen).await });
            wait_until("the bridge was not asked", || {
                rig.hue.starts_entered() > entered
            });
            let of = app.clone();
            let press_made = spawn(async move { apply_outputs_with(&of, switching(press)).await });
            // What was asked first gives up for it, or it waits behind that.
            wait_until("the press never asked for its turn", || {
                rig.state().waiting_for_the_turn() > 0
                    || rig.hue.starts_entered() > entered + 1
                    || press_made.inner().is_finished()
            });
            gate.add_permits(64);
            block_on(asked).unwrap().unwrap();
            block_on(press_made).unwrap().unwrap();
        }
        _ => {
            world.press(press);
        }
    }
    world.rest();
    match during {
        While::BridgeLate => {
            rig.hue.rescript_starts(&[]);
            note_hue_reachable(&app, true);
        }
        While::StripsLate => world.plug_in(),
        While::Test => {
            // Its window still sends its stop.
            block_on(stop_led_test_pattern(app)).unwrap();
        }
        While::App => closes(rig),
        While::Away => away_changes(rig, false),
        _ => {}
    }
}

/// The same lights on from the start, and the mode over them.
fn as_if_they_had_been(on: On, kind: LightingModeKind) -> Value {
    let world = World::new(on, kind, true);
    world.boot();
    if on.none() {
        return world.facts();
    }
    world.choose(plain(kind));
    world.facts()
}

fn tell_apart(path: &str, with: &Value, wanted: &Value, wrong: &mut Vec<String>) {
    match (with, wanted) {
        (Value::Object(_), Value::Object(fields)) => {
            for key in fields.keys() {
                tell_apart(&format!("{path}.{key}"), &with[key], &wanted[key], wrong);
            }
        }
        _ if with == wanted => {}
        _ => wrong.push(format!("  {path}: {with}, wanted {wanted}")),
    }
}

fn holds(
    from: On,
    during: While,
    press: Press,
    as_if: &mut BTreeMap<(On, String), Value>,
) -> Result<(), String> {
    let to = from.pressed(press);
    let kind = mode_of(during);
    let wanted = as_if
        .entry((to, format!("{kind:?}")))
        .or_insert_with(|| as_if_they_had_been(to, kind))
        .clone();

    let world = before(from, during);
    pressed(&world, during, press);
    let is = world.facts();
    let mut wrong = Vec::new();
    for name in ["runs", "on", "shown", "wanted", "a", "b", "hue", "borrowed"] {
        tell_apart(name, &is[name], &wanted[name], &mut wrong);
    }
    let strips = json!([strip("a", A, to.a), strip("b", B, to.b)]);
    tell_apart("saved.strips", &is["saved"]["strips"], &strips, &mut wrong);
    tell_apart(
        "saved.outputs",
        &is["saved"]["outputs"],
        &json!(to.targets()),
        &mut wrong,
    );
    // The next launch goes by it: with the last light the user switched the lights off.
    let next = if to.none() {
        LightingModeKind::Off
    } else {
        kind
    };
    tell_apart("saved.mode", &is["saved"]["mode"], &json!(next), &mut wrong);
    for (port, on) in [(A, to.a), (B, to.b)] {
        if !on && world.ports.held(port) {
            wrong.push(format!("  {port} is off and still held open"));
        }
    }

    world.choose(plain(LightingModeKind::Off));
    let off = world.facts();
    for port in [A, B] {
        if world.ports.lit(port) {
            wrong.push(format!("  {port} is lit after an Off"));
        }
    }
    if off["runs"] != "off" || off["hue"]["streams"] == json!(true) {
        wrong.push(format!("  the Off left {off}"));
    }
    if wrong.is_empty() {
        return Ok(());
    }
    Err(format!(
        "{from:?}, {press:?} during {during:?}\n{}",
        wrong.join("\n")
    ))
}

fn hold(during: &[While], starts: impl Fn(On) -> bool) {
    let mut as_if = BTreeMap::new();
    let mut wrong = Vec::new();
    for &during in during {
        for &from in STARTS.iter().filter(|from| starts(**from)) {
            for &press in PRESSES {
                wrong.extend(holds(from, during, press, &mut as_if).err());
            }
        }
    }
    assert!(
        wrong.is_empty(),
        "{} cases differ:\n{}",
        wrong.len(),
        wrong.join("\n")
    );
}

#[test]
fn a_press_leaves_the_lights_as_if_they_had_been_so_under_every_mode() {
    let modes = [
        While::Off,
        While::Mode(LightingModeKind::Solid),
        While::Mode(LightingModeKind::Ambilight),
        While::Mode(LightingModeKind::Effect),
    ];
    hold(&modes, |_| true);
}

#[test]
fn a_press_while_a_light_is_late_brings_the_launch_up_on_the_lights_that_are_on() {
    hold(&[While::BridgeLate], |from| from.hue);
    hold(&[While::StripsLate], |from| from.a);
}

#[test]
fn a_press_while_the_bridge_is_asked_has_its_way() {
    hold(&[While::Launching, While::Starting], |from| from.hue);
}

#[test]
fn a_press_over_a_picture_a_test_or_an_apps_light_leaves_the_mode_under_it() {
    hold(&[While::Picture, While::App], |_| true);
    hold(&[While::Test], |from| from.a);
}

#[test]
fn a_press_for_a_user_who_is_away_shows_at_the_return() {
    hold(&[While::Away], |_| true);
}

/// Switched off with its last light and turned on again, the night light came back at the user's brightness.
#[test]
fn the_last_light_switched_off_rests_the_scene_as_an_off_does() {
    let world = before(
        on(true, false, false),
        While::Mode(LightingModeKind::Ambilight),
    );
    let night = ScenePlay::at(Some(0.12));
    let mode = Some(solid(255, 0.12));
    world.send(request(mode, None, LightingOrigin::User, Some(night)));
    world.press(&[("a", false)]);
    let saved = |key: &str| world.rig.saved("lightingMode").unwrap()[key].clone();
    assert_eq!(saved("kind"), json!("off"));
    assert_eq!(world.rig.saved("lastLitKind"), Some(json!("solid")));

    world.press(&[("a", true)]);
    world.rest();
    assert_eq!(world.rig.running().kind, LightingModeKind::Off);
    world.choose(plain(LightingModeKind::Solid));
    assert_eq!(world.rig.running().level, Some(0.12));
}

/// The last light goes off under the light of an app. The look and the level of that light were kept as the
/// user's own, or the night light came back bright.
#[test]
fn the_last_light_switched_off_under_an_apps_light_rests_the_users_own_scene() {
    let world = before(
        on(true, false, true),
        While::Mode(LightingModeKind::Ambilight),
    );
    let night = Some(solid(255, 0.12));
    let level = Some(ScenePlay::at(Some(0.12)));
    world.send(request(night, None, LightingOrigin::User, level));
    let users = world.rig.saved("lightingMode").unwrap();
    starts(&world.rig, &AppLight::Scene("campfire".to_string())).unwrap();

    // One light less is no end of it.
    world.press(&[("hue", false)]);
    world.rest();
    let outputs = &world.rig.state().outputs;
    assert!(outputs.holds_app_light() && world.rig.state().snapshot.read().for_app);
    assert_eq!(world.rig.saved("lastOutputTargets"), Some(json!(["usb"])));

    world.press(&[("a", false)]);
    world.rest();
    assert!(!outputs.holds_app_light());
    let mut wanted = users.clone();
    wanted["kind"] = json!("off");
    assert_eq!(world.rig.saved("lightingMode"), Some(wanted));
    closes(&world.rig);
    world.press(&[("a", true)]);
    world.rest();
    assert_eq!(world.rig.running().kind, LightingModeKind::Off);

    world.choose(plain(LightingModeKind::Solid));
    let running = world.rig.running();
    assert_eq!(running.level, Some(0.12));
    assert_eq!(running.solid.unwrap().r, 255);
    assert_eq!(world.rig.saved("lightingMode"), Some(users));
}

/// The app opens with no light on: that is said, as to a choice, and nothing of the user's is touched.
#[test]
fn an_app_that_opens_with_every_light_off_is_told_so() {
    let world = before(on(true, false, false), While::Mode(LightingModeKind::Solid));
    world.press(&[("a", false)]);
    world.rest();
    let users = world.facts();
    let refused = starts(&world.rig, &AppLight::Scene("party".to_string())).unwrap_err();
    let why = refused.0.expect("what the list says");
    assert_eq!(why.status.code, "OUTPUTS_NO_LIGHTS");
    assert_eq!(world.facts(), users);
}

/// The bridge did not answer as the mode started, so it runs on the strip and Hue is only missing. It answers
/// again since.
fn hue_left_out() -> World {
    let world = World::new(on(true, false, true), LightingModeKind::Off, true);
    world.boot();
    world.rig.hue.script_starts(&["HUE_BRIDGE_UNREACHABLE"]);
    let solid = plain(LightingModeKind::Solid);
    assert_eq!(world.choose(solid), "OUTPUTS_APPLIED_PARTIAL");
    world.rest();
    world
}

/// Every window had its switches off and said so, and the next launch lit Hue by itself.
#[test]
fn the_last_light_switched_off_beside_a_hue_that_was_left_out_is_an_off() {
    let world = hue_left_out();
    world.press(&[("a", false)]);
    let ended = world.facts();
    assert_eq!(ended["runs"], json!("off"));
    assert_eq!(ended["shown"]["missing"], json!(["hue"]), "still its own");
    assert_eq!(ended["saved"]["outputs"], json!(["hue"]));
    assert_eq!(ended["saved"]["mode"], json!("off"));
    assert!(!world.rig.hue.streaming() && !world.ports.lit(A));

    // The next launch, on what is saved.
    let saved = world
        .rig
        .app
        .state::<ShellStateStore>()
        .snapshot()
        .state
        .unwrap();
    drop(world);
    let next = World::new(on(false, false, true), LightingModeKind::Off, true);
    next.rig.seed(Value::Object(saved));
    next.boot();
    next.rest();
    assert_eq!(next.rig.running().kind, LightingModeKind::Off);
    assert!(!next.rig.hue.streaming());
}

/// Nothing ran, for want of a light that is still switched on: that ends no mode, and the next launch has it.
#[test]
fn a_light_put_away_while_another_only_failed_is_no_off() {
    let refused_at_launch = |lights: On| {
        let world = World::new(lights, LightingModeKind::Solid, false);
        world
            .rig
            .hue
            .script_starts(&["AUTH_INVALID_CREDENTIALS"; 4]);
        world.boot();
        block_on(drop_local_output(&world.rig.handle(), Gone::Refused)).unwrap();
        world.rest();
        assert_eq!(world.rig.running().kind, LightingModeKind::Off);
        world
    };
    let kind = |world: &World| world.rig.saved("lightingMode").unwrap()["kind"].clone();

    // The strip's port was refused, and another strip is switched off.
    let world = refused_at_launch(on(true, false, false));
    world.press(&[("b", false)]);
    world.rest();
    assert_eq!(kind(&world), json!("solid"));
    drop(world);

    // Neither started, and the strip is forgotten. Hue is still on.
    let world = refused_at_launch(on(true, false, true));
    world.rig.state().outputs.miss_for_tests(OutputTarget::Hue);
    block_on(forget_light(world.rig.handle(), "a".to_string()));
    world.rest();
    assert_eq!(kind(&world), json!("solid"));
}

/// It spoke of a strip that is not connected, where the strip is only switched off.
#[test]
fn an_app_that_opens_with_only_a_left_out_hue_on_is_told_what_the_windows_say() {
    let party = || AppLight::Scene("party".to_string());
    let world = hue_left_out();
    world.press(&[("a", false)]);
    world.rest();
    let users = world.facts();
    let why = starts(&world.rig, &party()).unwrap_err().0.expect("a word");
    assert_eq!(why.status.code, "OUTPUTS_NO_LIGHTS");
    assert_eq!(world.facts(), users);

    // Its area is gone, which is what its row says too.
    world.rig.seed(json!({ "lastHueAreaId": null }));
    let why = starts(&world.rig, &party()).unwrap_err().0.expect("a word");
    assert_eq!(why.status.code, "OUTPUTS_REFUSED");
    assert_eq!(json!(why.outcome.hue_not_started), json!("config"));
    assert!(why.outcome.apply_status.is_none());
}

/// It answered that it had been applied, and everything stayed dark.
#[test]
fn a_mode_chosen_with_only_a_left_out_hue_on_asks_hue() {
    let solid = || plain(LightingModeKind::Solid);
    let as_if = as_if_they_had_been(on(false, false, true), LightingModeKind::Solid);
    let world = hue_left_out();
    world.press(&[("a", false)]);
    world.rest();
    world.rig.hue.script_starts(&["HUE_BRIDGE_UNREACHABLE"]);
    assert_eq!(world.choose(solid()), "OUTPUTS_REFUSED");
    let told = world.rig.state().snapshot.read().last_outcome.unwrap();
    assert_eq!(json!(told.outcome.hue_not_started), json!("unreachable"));
    assert_eq!(world.rig.running().kind, LightingModeKind::Off);

    assert_eq!(world.choose(solid()), "OUTPUTS_APPLIED");
    world.rest();
    assert!(world.rig.hue.streaming() && !world.ports.lit(A));
    assert_eq!(world.rig.running().targets.unwrap(), ["hue"]);
    let facts = world.facts();
    for name in ["runs", "on", "shown", "wanted", "a", "b", "hue"] {
        assert_eq!(facts[name], as_if[name], "{name}");
    }
}

/// `usb` stands for the strip still to come on a machine that never had one, and that is no light of the user's.
#[test]
fn hue_switched_off_where_there_never_was_a_strip_is_an_off() {
    let world = World::new(on(false, false, true), LightingModeKind::Off, true);
    world
        .rig
        .seed(json!({ "ledStrips": [], "lastOutputTargets": ["usb", "hue"] }));
    world.boot();
    assert_eq!(
        world.choose(plain(LightingModeKind::Solid)),
        "OUTPUTS_APPLIED"
    );
    world.rest();
    world.press(&[("hue", false)]);
    let ended = world.facts();
    assert_eq!(ended["runs"], json!("off"));
    assert_eq!(ended["saved"]["mode"], json!("off"));
    assert_eq!(
        world.choose(plain(LightingModeKind::Solid)),
        "OUTPUTS_NO_LIGHTS"
    );
}

// ---------------------------------------------------------------------------
// A strip that is forgotten
// ---------------------------------------------------------------------------

/// The lights went off with it, and the next launch turned the old mode on by itself on whatever was switched on
/// since.
#[test]
fn the_last_light_forgotten_is_an_off_as_one_switched_off_is() {
    let world = before(on(true, false, false), While::Mode(LightingModeKind::Solid));
    let forget = |id: &str| {
        let id = id.to_string();
        block_on(forget_light(world.rig.handle(), id)).status.code
    };
    assert_eq!(forget("a"), "LIGHT_FORGOTTEN");
    world.rest();
    let mode = || world.rig.saved("lightingMode").unwrap()["kind"].clone();
    assert_eq!(world.rig.running().kind, LightingModeKind::Off);
    assert_eq!(mode(), json!("off"));
    assert_eq!(world.rig.saved("lastLitKind"), Some(json!("solid")));

    world.press(&[("b", true)]);
    world.rest();
    assert_eq!(world.rig.running().kind, LightingModeKind::Off);
    assert_eq!(mode(), json!("off"), "what a launch would bring up");
}

/// One with another light beside it ends nothing, and one that is off switches nothing off.
#[test]
fn a_light_forgotten_beside_another_that_is_on_is_no_off() {
    for (from, forgotten) in [
        (on(true, true, false), "a"),
        (on(true, false, true), "a"),
        (on(false, false, true), "a"),
        (on(true, false, false), "b"),
    ] {
        let world = before(from, While::Mode(LightingModeKind::Solid));
        block_on(forget_light(world.rig.handle(), forgotten.to_string()));
        world.rest();
        let kind = world.rig.saved("lightingMode").unwrap()["kind"].clone();
        assert_eq!(kind, json!("solid"), "{from:?}, {forgotten} forgotten");
        assert_eq!(world.rig.running().kind, LightingModeKind::Solid);
    }
}

/// A launch that waited for it has nothing left to wait for.
#[test]
fn a_strip_forgotten_while_a_launch_waits_for_it_ends_the_launch() {
    let world = before(on(true, false, false), While::StripsLate);
    assert!(world.rig.state().outputs.waits_for_a_strip());
    block_on(forget_light(world.rig.handle(), "a".to_string()));
    assert!(!world.rig.state().outputs.waits_for_a_strip());
    world.press(&[("b", true)]);
    world.plug_in();
    assert_eq!(world.rig.running().kind, LightingModeKind::Off);
    let kind = world.rig.saved("lightingMode").unwrap()["kind"].clone();
    assert_eq!(kind, json!("off"));
}

/// The user is away, or an app has the lights off: what they had comes back, on a light switched on meanwhile.
#[test]
fn the_last_light_forgotten_while_away_leaves_the_mode_to_the_return() {
    let world = before(on(true, false, false), While::Away);
    block_on(forget_light(world.rig.handle(), "a".to_string()));
    world.press(&[("b", true)]);
    away_changes(&world.rig, false);
    world.rest();
    assert_eq!(world.rig.running().kind, LightingModeKind::Solid);
    assert!(world.ports.lit(B));
    let kind = world.rig.saved("lightingMode").unwrap()["kind"].clone();
    assert_eq!(kind, json!("solid"));
}

/// The end of the mode wrote the selection from before it over the press, and the session had no light at all.
#[test]
fn a_hue_switched_on_while_the_last_strip_is_let_go_of_stays_on() {
    let world = cables_and_devices(LightingModeKind::Solid);
    world.press(&[("panel", true), ("a", false), ("b", false)]);
    world.rest();
    assert!(world.drives_device(PANEL));
    // The device takes its time to answer that it is off.
    let (asked, is_asked) = std::sync::mpsc::channel();
    let (answers, answer) = std::sync::mpsc::channel::<()>();
    let gate = Mutex::new(Some((asked, answer)));
    world.rig.log.catch_up_with(move || {
        if let Some((asked, answer)) = gate.lock().unwrap().take() {
            asked.send(()).unwrap();
            let _ = answer.recv_timeout(Duration::from_secs(20));
        }
    });
    let app = world.rig.handle();
    let forgotten = spawn(async move { forget_light(app, "panel".to_string()).await });
    is_asked.recv_timeout(Duration::from_secs(20)).unwrap();
    let app = world.rig.handle();
    let pressed = switching(&[("hue", true)]);
    let pressed = spawn(async move { apply_outputs_with(&app, pressed).await });
    wait_until("the press never asked for its turn", || {
        world.rig.state().waiting_for_the_turn() > 0
    });
    answers.send(()).unwrap();
    assert_eq!(block_on(forgotten).unwrap().status.code, "LIGHT_FORGOTTEN");
    block_on(pressed).unwrap().unwrap();
    world.rest();

    let shown = world.rig.state().snapshot.read();
    assert_eq!(shown.selected_targets, [OutputTarget::Hue]);
    assert!(shown.missing_targets.is_empty());
    let mode = plain(LightingModeKind::Solid);
    assert_eq!(world.choose(mode), "OUTPUTS_APPLIED");
    assert!(world.rig.hue.streaming());
}

// ---------------------------------------------------------------------------
// The preview
// ---------------------------------------------------------------------------

/// The band around the screen went away with the strip, and with every light off nothing was drawn.
#[test]
fn a_strip_that_is_off_keeps_its_band_in_the_preview() {
    for to in [on(false, false, false), on(false, false, true)] {
        let world = before(
            on(true, false, to.hue),
            While::Mode(LightingModeKind::Ambilight),
        );
        let preview = world.rig.app.state::<PreviewSessionState>();
        preview.subscribe_for_test("led-twin-overlay-1", Channel::new(|_| Ok(())));
        let band = || {
            refresh(&world.rig.handle());
            let layout = preview.twin_layout_for_test().unwrap();
            layout.leds.map(|leds| leds.total_leds)
        };
        assert_eq!(band(), Some(59), "while it is on");
        world.press(&[("a", false)]);
        world.rest();
        assert_eq!(band(), Some(59), "{to:?}");
    }
}

// ---------------------------------------------------------------------------
// Cables and a WLED device
// ---------------------------------------------------------------------------

fn wled_strip(id: &str, ip: &str) -> Value {
    json!({
        "id": id, "enabled": false, "hardware": {}, "layout": calibration(),
        "transport": { "kind": "wled", "sink": { "ip": ip, "port": 4048, "ledCount": 59, "protocol": "ddp" } },
    })
}

/// Two cables and two devices, `a` and `b` on.
fn cables_and_devices(kind: LightingModeKind) -> World {
    let world = World::new(on(true, true, false), kind, false);
    world.rig.seed(json!({ "ledStrips": [
        strip("a", A, true), strip("b", B, true), wled_strip("panel", PANEL), wled_strip("shelf", SHELF),
    ] }));
    world.plug_in();
    *world.rig.wled_there.lock().unwrap() = vec![PANEL.to_string(), SHELF.to_string()];
    world.boot();
    world.rest();
    world
}

impl World {
    /// The strips that are on, as they are saved.
    fn on(&self) -> Vec<String> {
        let strips = self.rig.saved("ledStrips").unwrap();
        let strips = strips.as_array().unwrap().iter();
        strips
            .filter(|strip| strip["enabled"] == json!(true))
            .map(|strip| strip["id"].as_str().unwrap().to_string())
            .collect()
    }

    fn drives_device(&self, ip: &str) -> bool {
        self.rig.state().drives_wled(ip.parse().unwrap())
    }

    fn device(&self) -> Option<String> {
        self.registry()
            .wled_config()
            .map(|bound| bound.ip.to_string())
    }

    fn is_dark_and_free(&self, port: &str) -> bool {
        let connected = self.registry().connected_serial_ports();
        !self.ports.lit(port) && !self.ports.held(port) && !connected.contains(&port.to_string())
    }
}

#[test]
fn a_wled_device_runs_beside_the_cables_and_another_one_takes_its_place() {
    for kind in [LightingModeKind::Solid, LightingModeKind::Ambilight] {
        let world = cables_and_devices(kind);
        world.rig.log.clear();
        let offs = |ip: &str| {
            let events = world.rig.log.events();
            let off = format!("wled:off:{ip}");
            events.iter().filter(|event| **event == off).count()
        };
        let drives_cable = |port: &str| world.rig.state().drives_serial(port);

        assert_eq!(world.press(&[("panel", true)]), "OUTPUTS_APPLIED");
        world.rest();
        assert_eq!(world.on(), ["a", "b", "panel"]);
        assert_eq!(world.rig.running().kind, kind);
        assert!(world.drives_device(PANEL) && drives_cable(A) && drives_cable(B));

        // The first device is switched off, as an Off does, and no cable is touched.
        assert_eq!(world.press(&[("shelf", true)]), "OUTPUTS_APPLIED");
        world.rest();
        assert_eq!(world.on(), ["a", "b", "shelf"]);
        assert_eq!(world.device().as_deref(), Some(SHELF));
        assert!(world.drives_device(SHELF) && !world.drives_device(PANEL));
        assert!(drives_cable(A) && drives_cable(B));
        assert_eq!((offs(PANEL), offs(SHELF)), (1, 0));

        assert_eq!(world.press(&[("a", false)]), "OUTPUTS_APPLIED");
        world.rest();
        assert_eq!(world.on(), ["b", "shelf"]);
        assert!(world.is_dark_and_free(A) && drives_cable(B) && world.drives_device(SHELF));

        assert_eq!(world.press(&[("shelf", false)]), "OUTPUTS_APPLIED");
        world.rest();
        assert_eq!(world.on(), ["b"]);
        assert_eq!(world.device(), None);
        assert!(drives_cable(B));
        assert_eq!((offs(PANEL), offs(SHELF)), (1, 1));
        assert_eq!(world.rig.running().kind, kind);
    }
}

/// The cables stay lit, and the list says why the device is not.
#[test]
fn a_device_that_does_not_answer_leaves_the_cables_lit() {
    let world = cables_and_devices(LightingModeKind::Solid);
    world.rig.wled_there.lock().unwrap().clear();
    world.press(&[("panel", true)]);
    world.rest();
    assert_eq!(world.on(), ["a", "b", "panel"]);
    assert_eq!(world.rig.running().kind, LightingModeKind::Solid);
    assert!(world.ports.lit(A) && world.ports.lit(B));
    let told = world.registry().facts().wled_restore.unwrap();
    assert_eq!(told.status.unwrap().code, "WLED_BRIDGE_UNREACHABLE");
}

// ---------------------------------------------------------------------------
// Presses that cross
// ---------------------------------------------------------------------------

#[test]
fn an_off_does_not_wait_for_a_strip_that_is_still_opening() {
    let world = before(on(true, false, false), While::Mode(LightingModeKind::Solid));
    let app = world.rig.handle();
    let held = world.ports.hold_opens();
    let pressed = {
        let app = app.clone();
        spawn(
            async move { apply_outputs_with(&app, switching(&[("a", false), ("b", true)])).await },
        )
    };
    wait_until("the port was not asked for", || {
        world.registry().facts().connecting.contains(B)
    });

    assert_eq!(
        world.choose(plain(LightingModeKind::Off)),
        "OUTPUTS_APPLIED"
    );
    assert!(!world.ports.lit(A));
    let overtaken = block_on(pressed).unwrap().unwrap();
    assert_eq!(overtaken.status.code, "OUTPUTS_SUPERSEDED");
    drop(held);
    world.rest();

    assert_eq!(world.on(), ["b"]);
    assert_eq!(world.rig.running().kind, LightingModeKind::Off);
    assert!(world.is_dark_and_free(A) && !world.ports.lit(B));
    assert_eq!(world.registry().connected_serial_ports(), [B]);
}

/// The save re-applies the mode, which has no strip it could be applied on until the other one is there.
#[test]
fn a_setting_saved_while_the_next_strip_opens_does_not_end_the_mode() {
    let world = before(on(true, false, false), While::Mode(LightingModeKind::Solid));
    let held = world.ports.hold_opens();
    let app = world.rig.handle();
    let pressed =
        spawn(
            async move { apply_outputs_with(&app, switching(&[("a", false), ("b", true)])).await },
        );
    wait_until("the port was not asked for", || {
        world.registry().facts().connecting.contains(B)
    });
    let state = world.rig.state();
    let turn = state.hold_transition_for_tests();
    save_only(
        &world.rig,
        json!({ "colorCorrection": { "saturation": 1.2 } }),
    );
    world.rig.wait_in_the_queue(1);
    drop(turn);
    world.rig.wait_in_the_queue(0);
    // The save has had its turn once this one is given.
    drop(state.hold_transition_for_tests());
    assert_eq!(world.rig.running().kind, LightingModeKind::Solid);
    drop(held);

    let answer = block_on(pressed).unwrap().unwrap();
    assert_eq!(answer.status.code, "OUTPUTS_APPLIED");
    world.rest();
    assert!(world.rig.state().drives_serial(B) && world.ports.lit(B));
    assert!(world.is_dark_and_free(A));
}

/// The second press finds the port in whatever state the first one has got it to.
#[test]
fn a_strip_pressed_off_and_on_again_is_lit() {
    for _ in 0..5 {
        let world = before(on(true, false, true), While::Mode(LightingModeKind::Solid));
        let app = world.rig.handle();
        let off = {
            let app = app.clone();
            spawn(async move { apply_outputs_with(&app, switching(&[("a", false)])).await })
        };
        wait_until("the first press was not saved", || world.on().is_empty());
        world.press(&[("a", true)]);
        block_on(off).unwrap().unwrap();
        world.rest();
        assert_eq!(world.on(), ["a"]);
        assert!(world.rig.state().drives_serial(A) && world.ports.lit(A));
    }
}

#[test]
fn two_windows_that_switch_two_lights_at_once_both_get_their_way() {
    let world = before(
        on(true, false, true),
        While::Mode(LightingModeKind::Ambilight),
    );
    let app = world.rig.handle();
    let presses = [&[("b", true)][..], &[("hue", false)]].map(|press| {
        let app = app.clone();
        spawn(async move { apply_outputs_with(&app, switching(press)).await })
    });
    for press in presses {
        block_on(press).unwrap().unwrap();
    }
    world.rest();
    assert_eq!(world.on(), ["a", "b"]);
    assert_eq!(world.rig.saved("lastOutputTargets"), Some(json!(["usb"])));
    let state = world.rig.state();
    assert!(state.drives_serial(A) && state.drives_serial(B));
    assert!(!world.rig.hue.streaming());
}

// ---------------------------------------------------------------------------
// What is refused
// ---------------------------------------------------------------------------

#[test]
fn a_press_on_no_light_changes_nothing() {
    let world = before(on(true, false, true), While::Mode(LightingModeKind::Solid));
    let before = world.facts();
    let stranger = switching(&[("a", false), ("attic", true)]);
    let answer = block_on(apply_outputs_with(&world.rig.handle(), stranger)).unwrap();
    assert_eq!(answer.status.code, "OUTPUTS_INVALID_REQUEST");
    assert_eq!(
        answer.status.details.as_deref(),
        Some("unknown light \"attic\"")
    );

    let both = ApplyOutputsRequest {
        targets: Some(vec!["usb".to_string()]),
        ..switching(&[("hue", false)])
    };
    let launch = ApplyOutputsRequest {
        origin: LightingOrigin::Boot,
        ..switching(&[("hue", false)])
    };
    for refused in [both, launch] {
        assert_eq!(world.send(refused), "OUTPUTS_INVALID_REQUEST");
    }
    // Naming nothing is no choice of lights.
    assert_eq!(world.press(&[]), "OUTPUTS_APPLIED");
    assert_eq!(world.facts(), before);
}

#[test]
fn a_mode_with_every_light_off_says_so_and_one_beside_a_switch_has_its_light() {
    let world = World::new(on(false, false, false), LightingModeKind::Off, true);
    world.boot();
    let kind = LightingModeKind::Solid;
    assert_eq!(world.choose(plain(kind)), "OUTPUTS_NO_LIGHTS");
    assert_eq!(world.rig.running().kind, LightingModeKind::Off);
    let told = world.rig.state().snapshot.read().last_outcome.unwrap();
    assert_eq!(told.status.code, "OUTPUTS_NO_LIGHTS");

    let with_a_light = ApplyOutputsRequest {
        mode: Some(plain(kind)),
        ..switching(&[("a", true)])
    };
    assert_eq!(world.send(with_a_light), "OUTPUTS_APPLIED");
    assert_eq!(world.ports.opened(), [A], "for the light, and no other");
    assert!(world.ports.lit(A));
}

/// The window's one way to stop Hue is its switch, so a press on it again has to ask the bridge again.
#[test]
fn a_hue_whose_stop_did_not_confirm_is_stopped_by_the_next_press() {
    let world = World::new(on(true, false, true), LightingModeKind::Solid, true);
    world.boot();
    world.rest();
    let state = world.rig.state();
    world.rig.hue.script_stops(&["HUE_STOP_TIMEOUT_PARTIAL"]);
    assert_eq!(world.press(&[("hue", false)]), "OUTPUTS_APPLIED_PARTIAL");
    let shows = || state.snapshot.read().active_targets;
    assert_eq!(shows(), [OutputTarget::Usb, OutputTarget::Hue]);

    // A press on another light does not wait for a bridge that may be gone.
    let stops = world.rig.hue.stops_entered();
    world.press(&[("b", true)]);
    world.rest();
    assert_eq!(world.rig.hue.stops_entered(), stops);

    assert_eq!(world.press(&[("hue", false)]), "OUTPUTS_APPLIED");
    assert_eq!(shows(), [OutputTarget::Usb]);
    assert!(world.ports.lit(A) && !world.rig.hue.streaming());
}

// ---------------------------------------------------------------------------
// The window that names no lights yet
// ---------------------------------------------------------------------------

/// The launch leaves a strip alone that is off, so its output has to bring it.
#[test]
fn the_output_of_a_strip_the_launch_left_alone_connects_it() {
    let choose_outputs = |world: &World, targets: &[&str]| {
        world.send(request(None, Some(targets), LightingOrigin::User, None))
    };
    let world = World::new(on(false, false, true), LightingModeKind::Solid, true);
    // As a window left it: the output off, and the strip's own switch on.
    world
        .rig
        .seed(json!({ "ledStrips": [strip("a", A, true), strip("b", B, false)] }));
    world.boot();
    world.rest();
    assert!(world.ports.opened().is_empty() && world.rig.hue.streaming());

    assert_eq!(choose_outputs(&world, &["usb", "hue"]), "OUTPUTS_APPLIED");
    assert!(world.ports.lit(A) && world.rig.state().drives_serial(A));
    assert_eq!(world.ports.opened(), [A]);

    assert_eq!(choose_outputs(&world, &["hue"]), "OUTPUTS_APPLIED");
    world.rest();
    assert!(
        world.is_dark_and_free(A),
        "it kept its last frame, and its port"
    );
    assert_eq!(world.on(), ["a"], "its own switch is left as it is");
    assert!(world.rig.hue.streaming());
}
