//! What a run leaves in the list, over the real transaction: a strip that lights, one that was asked
//! and did not start, one a test holds dark. And how the list is announced.

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::async_runtime::block_on;
use tauri::{Listener, Manager};

use super::commands::retry_light;
use super::list::{note_changed, note_lighting, snapshot, LightsState};
use super::tests::{answer, listed};
use crate::commands::led_output::{LedOutputBridge, LedOutputError, LedPacketSender};
use crate::commands::lighting_mode::outputs::{
    apply_outputs_with, ApplyOutputsRequest, LightingOrigin,
};
use crate::commands::lighting_mode::snapshot::{
    LightingPhase, LightingRuntimeSnapshot, SnapshotSink,
};
use crate::commands::lighting_mode::{
    calibration_for_tests, LightingModeConfig, LightingModeKind, Rig, RigSetup, TEST_PORT,
};
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::test_wait::{wait_until, Gate, FAR_OFF};

pub(super) const SECOND: &str = "COM-B";

/// Serial ports of which some refuse every write.
#[derive(Default)]
pub(super) struct Ports {
    pub(super) dead: Mutex<BTreeSet<String>>,
    wrote: Mutex<Vec<(String, Vec<u8>)>>,
}

impl Ports {
    /// The colours in each LumaSync packet `port` took.
    pub(super) fn taken(&self, port: &str) -> Vec<Vec<u8>> {
        let wrote = self.wrote.lock().unwrap();
        let to_it = wrote.iter().filter(|(to, _)| to == port);
        to_it
            .map(|(_, packet)| packet[5..packet.len() - 1].to_vec())
            .collect()
    }

    /// The packets `port` was sent since the last look, whole.
    pub(super) fn take(&self, port: &str) -> Vec<Vec<u8>> {
        let mut wrote = self.wrote.lock().unwrap();
        let to_it = wrote.extract_if(.., |(to, _)| to == port);
        to_it.map(|(_, packet)| packet).collect()
    }

    pub(super) fn shown(&self, port: &str) -> Vec<u8> {
        self.taken(port).pop().unwrap_or_default()
    }

    pub(super) fn lit(&self, port: &str) -> bool {
        self.shown(port).iter().any(|byte| *byte != 0)
    }
}

impl LedPacketSender for Ports {
    fn send(&self, port: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        if self.dead.lock().unwrap().contains(port) {
            return Err(LedOutputError {
                code: "LED_OUTPUT_WRITE_FAILED",
                details: Some("Broken pipe".to_string()),
            });
        }
        let sent = (port.to_string(), packet.to_vec());
        self.wrote.lock().unwrap().push(sent);
        Ok(())
    }

    fn disconnect_session(&self, _port: &str) {}
}

pub(super) fn strip(id: &str, port: &str) -> Value {
    json!({
        "id": id,
        "enabled": true,
        "transport": { "kind": "serial", "portName": port },
        "hardware": {},
        "layout": calibration_for_tests(),
    })
}

/// The rig with the list managed and two saved strips connected, `desk` the mode's own.
pub(super) fn rig_with(strips: Value) -> (Rig, Arc<Ports>) {
    let rig = Rig::new(RigSetup {
        state: json!({ "ledStrips": strips, "lastOutputTargets": ["usb"] }),
        ..RigSetup::default()
    });
    let ports = Arc::new(Ports::default());
    rig.state()
        .replace_output_bridge_for_tests(LedOutputBridge::from_sender(ports.clone()));
    // Later than any test looks.
    rig.state()
        .outputs
        .set_output_retry_wait(Duration::from_secs(600));
    let registry = rig.app.state::<LocalOutputRegistry>();
    registry.ports_listed(&[listed(TEST_PORT, true, None), listed(SECOND, true, None)]);
    registry.set_serial_for_tests(SECOND, true, 0);
    rig.app.manage(LightsState::default());
    (rig, ports)
}

pub(super) fn two_strips() -> (Rig, Arc<Ports>) {
    rig_with(json!([strip("desk", TEST_PORT), strip("shelf", SECOND)]))
}

pub(super) fn choose(rig: &Rig, kind: LightingModeKind) -> String {
    block_on(chosen(&rig.handle(), kind))
}

async fn chosen(
    app: &tauri::AppHandle<tauri::test::MockRuntime>,
    kind: LightingModeKind,
) -> String {
    let request = ApplyOutputsRequest {
        mode: Some(LightingModeConfig {
            kind,
            ..LightingModeConfig::default()
        }),
        targets: None,
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    };
    let result = apply_outputs_with(app, request).await;
    result.expect("it resolves").status.code
}

/// `id: state` or `id: state reason detail` of every light but Hue.
pub(super) fn says(rig: &Rig) -> Vec<String> {
    let rows = json!(snapshot(&rig.handle()));
    let rows = rows["lights"].as_array().unwrap().iter();
    rows.filter(|row| row["id"] != "hue")
        .map(|row| {
            let why = ["reason", "detail"].map(|key| row[key].as_str());
            let why: Vec<&str> = why.into_iter().flatten().collect();
            let said = format!(
                "{}: {} {}",
                row["id"].as_str().unwrap(),
                row["state"].as_str().unwrap(),
                why.join(" ")
            );
            said.trim_end().to_string()
        })
        .collect()
}

/// A test delivers the snapshots itself.
struct Undelivered;

impl SnapshotSink for Undelivered {
    fn emit_snapshot(&self, _: &LightingRuntimeSnapshot) {}
}

const REFUSED: &str = "blocked fault LED_OUTPUT_WRITE_FAILED";

#[test]
fn a_strip_beside_the_modes_that_does_not_start_says_why_until_an_off() {
    let (rig, ports) = two_strips();
    assert_eq!(says(&rig), ["desk: ready", "shelf: ready"]);
    ports.dead.lock().unwrap().insert(SECOND.to_string());

    assert_eq!(choose(&rig, LightingModeKind::Ambilight), "OUTPUTS_APPLIED");
    assert_eq!(
        says(&rig),
        ["desk: lit".into(), format!("shelf: {REFUSED}")]
    );

    choose(&rig, LightingModeKind::Off);
    assert_eq!(says(&rig), ["desk: ready", "shelf: ready"]);
}

#[test]
fn the_modes_strip_that_fails_says_so_while_another_carries_the_mode() {
    let (rig, ports) = two_strips();
    ports.dead.lock().unwrap().insert(TEST_PORT.to_string());

    assert_eq!(choose(&rig, LightingModeKind::Ambilight), "OUTPUTS_APPLIED");
    assert_eq!(
        says(&rig),
        [format!("desk: {REFUSED}"), "shelf: lit".into()]
    );

    // It connected again: nothing is known against it, whatever the mode makes of it next.
    rig.app
        .state::<LocalOutputRegistry>()
        .serial_connected(answer(TEST_PORT, true, "CONNECT_OK"));
    assert_eq!(says(&rig), ["desk: ready", "shelf: lit"]);
}

#[test]
fn the_only_strip_that_fails_keeps_its_reason_under_the_off_it_left() {
    let (rig, ports) = rig_with(json!([strip("desk", TEST_PORT)]));
    ports.dead.lock().unwrap().insert(TEST_PORT.to_string());
    // An unsaved port would carry the mode in its place.
    rig.app
        .state::<LocalOutputRegistry>()
        .serial_disconnected(SECOND);

    assert_eq!(
        choose(&rig, LightingModeKind::Solid),
        "OUTPUTS_START_FAILED"
    );
    assert_eq!(says(&rig), [format!("desk: {REFUSED}")]);

    choose(&rig, LightingModeKind::Off);
    assert_eq!(says(&rig), ["desk: ready"]);
}

#[test]
fn a_solid_and_an_effect_light_every_strip() {
    let (rig, _ports) = two_strips();
    for kind in [LightingModeKind::Solid, LightingModeKind::Effect] {
        assert_eq!(choose(&rig, kind), "OUTPUTS_APPLIED");
        assert_eq!(says(&rig), ["desk: lit", "shelf: lit"]);
    }
}

/// Takes what is written, once the gate it was opened with is open.
struct GatedPort {
    gate: Option<Gate>,
    wrote: Arc<Ports>,
    name: String,
}

impl std::io::Write for GatedPort {
    fn write(&mut self, packet: &[u8]) -> std::io::Result<usize> {
        if let Some(gate) = &self.gate {
            gate.pass();
        }
        let sent = (self.name.clone(), packet.to_vec());
        self.wrote.wrote.lock().unwrap().push(sent);
        Ok(packet.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// The production writer over a strip beside the mode's own that hangs in its write.
#[test]
fn a_strip_that_hangs_is_left_out_of_a_solid_and_lit_by_a_press_on_try_again() {
    let (rig, _) = two_strips();
    let gate = Gate::default();
    let wrote = Arc::<Ports>::default();
    let (to, passes) = (Arc::clone(&wrote), gate.clone());
    let opened = AtomicUsize::new(0);
    let ports = move |port: &str| -> Result<Box<dyn std::io::Write + Send>, LedOutputError> {
        let hangs = port == SECOND && opened.fetch_add(1, Ordering::SeqCst) == 0;
        Ok(Box::new(GatedPort {
            gate: hangs.then(|| passes.clone()),
            wrote: Arc::clone(&to),
            name: port.to_string(),
        }))
    };
    // The start alone gives up on it, and every other port is waited for.
    let starts = Arc::new(AtomicBool::new(true));
    let (stands, gives_up) = (gate.clone(), Arc::clone(&starts));
    let hangs =
        move |port: &str| port == SECOND && gives_up.load(Ordering::SeqCst) && stands.came() > 0;
    let bridge = LedOutputBridge::with_serial_writer_on_time_for_tests(ports, hangs);
    rig.state().replace_output_bridge_for_tests(bridge);

    assert_eq!(choose(&rig, LightingModeKind::Solid), "OUTPUTS_APPLIED");
    assert_eq!(
        says(&rig),
        ["desk: lit".into(), format!("shelf: {REFUSED}")]
    );
    assert!(wrote.lit(TEST_PORT) && !wrote.lit(SECOND));
    starts.store(false, Ordering::SeqCst);

    // The press opens the port anew: the write that hangs has let go of nothing.
    let retried = block_on(retry_light(rig.handle(), "shelf".to_string()));
    assert_eq!(retried.status.code, "LIGHT_RETRYING");
    wait_until("it did not light", || {
        says(&rig) == ["desk: lit", "shelf: lit"]
    });
    assert!(wrote.lit(SECOND));
    gate.open();
    choose(&rig, LightingModeKind::Off);
    assert!(!wrote.lit(TEST_PORT));
}

/// The production writer over `held`, whose first open hangs until the gate opens, and the opens so far.
fn held_in_its_open(
    rig: &Rig,
    held: &'static str,
    gate: &Gate,
) -> (Arc<Ports>, Arc<Mutex<Vec<String>>>) {
    let (wrote, opens) = (
        Arc::<Ports>::default(),
        Arc::<Mutex<Vec<String>>>::default(),
    );
    let (to, passes, opened) = (Arc::clone(&wrote), gate.clone(), Arc::clone(&opens));
    let ports = move |port: &str| -> Result<Box<dyn std::io::Write + Send>, LedOutputError> {
        let before = {
            let mut opened = opened.lock().unwrap();
            opened.push(port.to_string());
            opened.iter().filter(|one| *one == port).count()
        };
        if port == held && before == 1 {
            passes.pass();
        }
        Ok(Box::new(GatedPort {
            gate: None,
            wrote: Arc::clone(&to),
            name: port.to_string(),
        }))
    };
    // Everybody else is waited for.
    let (stands, opened) = (gate.clone(), Arc::clone(&opens));
    let hangs = move |port: &str| {
        let of = |opened: &Vec<String>| opened.iter().filter(|one| *one == held).count();
        port == held && stands.came() > 0 && of(&opened.lock().unwrap()) == 1
    };
    let bridge = LedOutputBridge::with_serial_writer_on_time_for_tests(ports, hangs);
    rig.state().replace_output_bridge_for_tests(bridge);
    (wrote, opens)
}

/// `choose` on a thread of its own, so one that never comes back fails the test instead of holding it.
fn choose_beside(rig: &Rig, kind: LightingModeKind) -> String {
    let (handle, (send, code)) = (rig.handle(), std::sync::mpsc::channel());
    std::thread::spawn(move || send.send(block_on(chosen(&handle, kind))));
    code.recv_timeout(FAR_OFF / 2)
        .unwrap_or_else(|_| panic!("{kind:?} never came back"))
}

const NOT_OPENED: &str = "blocked fault LED_OUTPUT_PORT_OPEN_FAILED";

#[test]
fn a_strip_that_hangs_in_its_open_is_left_out_of_an_effect_and_an_ambilight_and_an_off_returns() {
    for kind in [LightingModeKind::Effect, LightingModeKind::Ambilight] {
        let (rig, _) = two_strips();
        let gate = Gate::default();
        let (wrote, _) = held_in_its_open(&rig, SECOND, &gate);

        assert_eq!(choose_beside(&rig, kind), "OUTPUTS_APPLIED");
        assert_eq!(
            says(&rig),
            ["desk: lit".into(), format!("shelf: {NOT_OPENED}")]
        );
        wait_until("the strip that is there stays dark", || {
            !wrote.taken(TEST_PORT).is_empty()
        });
        choose_beside(&rig, LightingModeKind::Off);
        assert!(wrote.taken(SECOND).is_empty());
        gate.open();
    }
}

#[test]
fn the_modes_own_strip_that_hangs_in_its_open_gives_way_to_another() {
    let (rig, _) = two_strips();
    let gate = Gate::default();
    let (wrote, opens) = held_in_its_open(&rig, TEST_PORT, &gate);

    assert_eq!(
        choose_beside(&rig, LightingModeKind::Effect),
        "OUTPUTS_APPLIED"
    );
    assert_eq!(
        says(&rig),
        [format!("desk: {NOT_OPENED}"), "shelf: lit".into()]
    );
    wait_until("the other strip stays dark", || {
        !wrote.taken(SECOND).is_empty()
    });
    let shelf = |port: &&String| *port == SECOND;
    assert_eq!(
        opens.lock().unwrap().iter().filter(shelf).count(),
        1,
        "its board was reset once more"
    );
    choose_beside(&rig, LightingModeKind::Off);
    gate.open();
}

fn without_a_layout(id: &str, port: &str) -> Value {
    let mut bare = strip(id, port);
    bare["layout"] = Value::Null;
    bare["hardware"] = json!({ "firmwareProfile": "adalight" });
    bare
}

/// It had the packets of the first strip's firmware, at the first strip's length.
#[test]
fn a_strip_without_a_layout_does_not_take_the_mode_of_one_that_is_away() {
    let (rig, ports) = rig_with(json!([
        strip("desk", TEST_PORT),
        without_a_layout("shelf", SECOND)
    ]));
    rig.app
        .state::<LocalOutputRegistry>()
        .serial_lost(TEST_PORT, u128::MAX);
    for kind in [LightingModeKind::Solid, LightingModeKind::Ambilight] {
        choose(&rig, kind);
        assert!(ports.wrote.lock().unwrap().is_empty(), "{kind:?}");
        assert_eq!(says(&rig)[1], "shelf: blocked setZoneCount");
    }
}

/// No other strip can carry the mode, which is no reason to say that none is connected.
#[test]
fn a_mode_whose_strip_fails_beside_one_without_a_layout_ends_as_a_failed_start() {
    let (rig, ports) = rig_with(json!([
        strip("desk", TEST_PORT),
        without_a_layout("shelf", SECOND)
    ]));
    ports.dead.lock().unwrap().insert(TEST_PORT.to_string());
    assert_eq!(
        choose(&rig, LightingModeKind::Solid),
        "OUTPUTS_START_FAILED"
    );
    assert_eq!(says(&rig)[0], format!("desk: {REFUSED}"));
    assert!(ports.wrote.lock().unwrap().is_empty());
}

/// For the tray, and for a window that does not have the list.
#[test]
fn the_lighting_snapshot_counts_the_lights_that_are_on_and_those_that_are_lit() {
    let mut off = strip("spare", "COM-C");
    off["enabled"] = json!(false);
    let mut bare = strip("wall", "");
    bare["transport"] = Value::Null;
    let (rig, ports) = rig_with(json!([
        strip("desk", TEST_PORT),
        strip("shelf", SECOND),
        off,
        bare
    ]));
    let counted = || {
        let shown = rig.state().snapshot.read();
        (shown.lights_on, shown.lights_lit)
    };
    // With the answer, not a moment after it.
    ports.dead.lock().unwrap().insert(SECOND.to_string());
    choose(&rig, LightingModeKind::Solid);
    assert_eq!(counted(), (2, 1));
    ports.dead.lock().unwrap().clear();
    choose(&rig, LightingModeKind::Ambilight);
    assert_eq!(counted(), (2, 2));

    // By itself, with no turn at the lights to say so.
    ports.dead.lock().unwrap().insert(SECOND.to_string());
    wait_until("the writes fail", || says(&rig)[1].contains("silent"));
    note_changed(&rig.handle());
    wait_until("the tray never heard of it", || counted() == (2, 1));
    ports.dead.lock().unwrap().clear();
    wait_until("the writes land", || says(&rig)[1].contains("lit"));
    note_changed(&rig.handle());
    wait_until("nor that it came back", || counted() == (2, 2));

    choose(&rig, LightingModeKind::Off);
    assert_eq!(counted(), (2, 0));
    let request = ApplyOutputsRequest {
        lights: Some([("shelf".to_string(), false), ("hue".to_string(), true)].into()),
        mode: None,
        targets: None,
        origin: LightingOrigin::User,
        scene: None,
    };
    let answer = block_on(apply_outputs_with(&rig.handle(), request)).unwrap();
    assert_eq!(
        (answer.snapshot.lights_on, answer.snapshot.lights_lit),
        (2, 0)
    );
}

/// Its port stays listed and open: only the writes say so.
#[test]
fn a_strip_whose_frames_stop_arriving_is_not_called_lit() {
    let (rig, ports) = two_strips();
    choose(&rig, LightingModeKind::Ambilight);
    assert_eq!(says(&rig), ["desk: lit", "shelf: lit"]);

    ports.dead.lock().unwrap().insert(SECOND.to_string());
    wait_until("the row never said so", || {
        says(&rig) == ["desk: lit", "shelf: silent LED_OUTPUT_WRITE_FAILED"]
    });

    ports.dead.lock().unwrap().clear();
    wait_until("it goes on once they arrive again", || {
        says(&rig) == ["desk: lit", "shelf: lit"]
    });
}

#[test]
fn a_snapshot_delivered_late_hides_no_later_news() {
    let (rig, _ports) = two_strips();
    rig.seed(json!({ "lastOutputTargets": ["usb", "hue"] }));
    let state = rig.state();
    let publish = |phase| {
        state
            .snapshot
            .publish(&Undelivered, |snapshot| snapshot.phase = phase)
    };
    let heard: Arc<Mutex<Vec<Value>>> = Arc::default();
    let sink = Arc::clone(&heard);
    rig.app
        .listen_any(crate::events::LIGHTS_CHANGED_EVENT, move |event| {
            let list: Value = serde_json::from_str(event.payload()).unwrap();
            sink.lock()
                .unwrap()
                .push(list["lights"][2]["state"].clone());
        });

    let start = publish(LightingPhase::StartingHue);
    let end = publish(LightingPhase::Idle);
    note_lighting(&rig.handle(), &end);
    note_lighting(&rig.handle(), &start);
    wait_until("the list was never announced", || {
        heard.lock().unwrap().last() == Some(&json!("ready"))
    });
    // Past any look that is still on its way.
    rig.wait_for_rest();

    let start_again = publish(LightingPhase::StartingHue);
    note_lighting(&rig.handle(), &start_again);
    wait_until("the second start was never announced", || {
        heard.lock().unwrap().last() == Some(&json!("opening"))
    });
}

#[test]
fn the_list_answers_while_a_mode_change_holds_the_lights() {
    let (rig, _ports) = two_strips();
    choose(&rig, LightingModeKind::Ambilight);
    let state = rig.state();
    let _turn = state.hold_transition_for_tests();
    let _runtime = state.hold_runtime_for_tests();
    let handle = rig.handle();
    let (send, answer) = std::sync::mpsc::channel();
    std::thread::spawn(move || send.send(snapshot(&handle).lights.len()));
    assert_eq!(answer.recv_timeout(FAR_OFF / 2), Ok(3));
}

#[test]
fn the_revision_moves_with_the_list_and_a_burst_is_one_event() {
    let (rig, _ports) = two_strips();
    let heard: Arc<Mutex<Vec<(Instant, Value)>>> = Arc::default();
    let sink = Arc::clone(&heard);
    rig.app
        .listen_any(crate::events::LIGHTS_CHANGED_EVENT, move |event| {
            let payload = serde_json::from_str(event.payload()).unwrap();
            sink.lock().unwrap().push((Instant::now(), payload));
        });
    // Before the first of them: an event is noted some time after it was announced.
    let before = Instant::now();
    let first = snapshot(&rig.handle());
    assert_eq!(first.revision, 1);
    assert_eq!(snapshot(&rig.handle()).revision, 1, "nothing changed");
    // The answer above was news to whoever listens.
    wait_until("the first list was never announced", || {
        heard.lock().unwrap().len() == 1
    });

    let registry = rig.app.state::<LocalOutputRegistry>();
    for _ in 0..20 {
        registry.serial_failed(Some("COM-X"), answer("COM-X", false, "CONNECT_IO_ERROR"));
        note_changed(&rig.handle());
    }
    registry.serial_lost(SECOND, u128::MAX);
    note_changed(&rig.handle());
    wait_until("the change was never announced", || {
        heard.lock().unwrap().len() == 2
    });
    rig.wait_for_rest();

    let heard = heard.lock().unwrap();
    assert_eq!(heard.len(), 2, "a burst is one event, and no news is none");
    assert!(heard[1].0 - before >= Duration::from_millis(200));
    assert_eq!(heard[1].1["revision"], 2);
    assert_eq!(heard[1].1["lights"][1]["state"], "unplugged");
}

/// The watcher's rule: one listing that misses a port is no unplug.
#[test]
fn a_port_is_off_the_listing_after_two_looks_without_it() {
    let registry = LocalOutputRegistry::default();
    let both = [listed("COM1", true, None), listed("COM2", false, None)];
    assert!(registry.ports_listed(&both));
    assert!(!registry.ports_listed(&both), "the same again");
    registry.connect_refused("COM1", "LIST_PORTS_FAILED");
    registry.connect_refused("anything", "PORT_NOT_FOUND");
    assert_eq!(registry.facts().unopened.len(), 1, "a name nobody listed");

    assert!(!registry.ports_listed(&both[1..]), "missed once");
    assert!(!registry.ports_listed(&both), "and back");
    assert!(!registry.ports_listed(&both[1..]));
    assert!(registry.ports_listed(&both[1..]), "gone");
    let facts = registry.facts();
    assert_eq!(facts.ports.unwrap().len(), 1);
    assert!(facts.unopened.is_empty());
}

#[test]
fn a_connect_is_under_way_until_its_answer_is_recorded() {
    let registry = LocalOutputRegistry::default();
    let held = registry.connect_started("COM1");
    assert!(registry.facts().connecting.contains("COM1"));
    registry.serial_connected(answer("COM1", true, "CONNECT_OK"));
    assert!(registry.facts().connecting.is_empty());
    drop(held);

    // An attempt that records nothing.
    drop(registry.connect_started("COM1"));
    assert!(registry.facts().connecting.is_empty());
}
