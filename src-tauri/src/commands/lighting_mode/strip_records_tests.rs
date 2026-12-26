//! Each move a strip record makes, and which ports are painted, dropped or left alone as it does.

use std::sync::{Arc, Mutex};

use super::super::{LightingModeConfig, LightingModeKind};
use super::*;
use crate::commands::led_output::{LedOutputError, LedPacketSender};
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};

/// What each port saw, in order: `(port, Some(frame length))` for a write, `None` for a release.
#[derive(Default)]
struct Wire(Mutex<Vec<(String, Option<usize>)>>);

impl Wire {
    fn take(&self) -> Vec<(String, Option<usize>)> {
        std::mem::take(&mut self.0.lock().unwrap())
    }
}

impl LedPacketSender for Wire {
    fn send(&self, port: &str, packet: &[u8]) -> Result<(), LedOutputError> {
        assert!(
            packet[5..packet.len() - 1].iter().all(|&byte| byte == 0),
            "the records only ever paint black"
        );
        self.0
            .lock()
            .unwrap()
            .push((port.to_string(), Some(packet.len())));
        Ok(())
    }
    fn disconnect_session(&self, port: &str) {
        self.0.lock().unwrap().push((port.to_string(), None));
    }
}

fn wire() -> (LedOutputBridge, Arc<Wire>) {
    let wire = Arc::new(Wire::default());
    (LedOutputBridge::from_sender(wire.clone()), wire)
}

/// The v1 frame for `leds` pixels.
const fn frame_len(leds: usize) -> usize {
    5 + 3 * leds + 1
}

fn serial(port: &str, leds: usize) -> ActiveStrip {
    ActiveStrip {
        led_count: leds,
        ..ActiveStrip::of_mode(
            UsbOutputPlan::Serial(port.to_string()),
            &LightingModeConfig {
                kind: LightingModeKind::Ambilight,
                ..Default::default()
            },
        )
    }
}

fn wled(leds: u16) -> ActiveStrip {
    ActiveStrip {
        id: None,
        plan: UsbOutputPlan::Wled(WledSinkConfig {
            ip: "192.168.1.40".parse().unwrap(),
            port: 4048,
            led_count: leds,
            protocol: WledProtocol::Ddp,
        }),
        ..serial("", usize::from(leds))
    }
}

fn beside(strip: ActiveStrip, started: bool) -> Beside {
    let refusal = (!started).then(|| "LED_OUTPUT_PORT_OPEN_FAILED".to_string());
    Beside { strip, refusal }
}

/// A run on A (30 LEDs) with B (20) beside it, and C asked for but not started.
fn a_and_b_running() -> StripRecords {
    let mut records = StripRecords::default();
    records.begin_apply(false, true);
    records.started(
        Some(serial("A", 30)),
        vec![
            beside(serial("B", 20), true),
            beside(serial("C", 10), false),
        ],
    );
    records
}

fn plans(strips: impl IntoIterator<Item = ActiveStrip>) -> Vec<UsbOutputPlan> {
    strips.into_iter().map(|strip| strip.plan).collect()
}

fn ports(names: &[&str]) -> Vec<UsbOutputPlan> {
    let port = |name: &&str| UsbOutputPlan::Serial(name.to_string());
    names.iter().map(port).collect()
}

#[test]
fn a_run_records_what_started_apart_from_what_it_asked_for() {
    let records = a_and_b_running();
    let running: Vec<_> = records.running().cloned().collect();
    assert_eq!(running, [serial("A", 30), serial("B", 20)]);
    let asked: Vec<_> = records.asked_beside().cloned().collect();
    assert_eq!(asked, [serial("B", 20), serial("C", 10)]);
    assert_eq!(records.mode_plan(), Some(&serial("A", 30).plan));
    assert_eq!(
        records.held_ports(),
        ["A", "B"],
        "a refused strip holds none"
    );
    assert!(records.written(&serial("C", 10).plan).is_none());
}

#[test]
fn a_stopped_run_is_kept_for_the_off_and_taken_once() {
    let mut records = a_and_b_running();
    records.begin_apply(true, false);
    assert!(records.running().next().is_none());
    assert!(records.asked_beside().next().is_none());
    assert_eq!(records.mode_plan(), None);
    // An Off after the Off: the run that lit something is still the last one.
    records.begin_apply(false, false);
    assert_eq!(
        plans(records.take_ended()),
        [serial("A", 30).plan, serial("B", 20).plan]
    );
    assert!(records.take_ended().is_empty());
    assert_eq!(records.held_ports(), ["A", "B"], "the sessions stay open");
}

#[test]
fn a_run_that_drove_nothing_leaves_an_off_nothing_to_paint() {
    let mut records = a_and_b_running();
    records.begin_apply(true, true);
    records.started(None, Vec::new());
    records.begin_apply(true, false);
    assert!(records.take_ended().is_empty());
    assert_eq!(records.held_ports(), ["A", "B"]);
}

#[test]
fn a_release_paints_what_the_run_lit_and_never_touches_a_port_that_stays() {
    let (bridge, wire) = wire();
    let mut records = a_and_b_running();
    records.begin_apply(true, true);
    records.release_others(&bridge, &ports(&["A"]));
    records.started(Some(serial("A", 30)), Vec::new());
    assert_eq!(
        wire.take(),
        [("B".into(), Some(frame_len(20))), ("B".into(), None)]
    );
    assert_eq!(records.held_ports(), ["A"]);

    records.begin_apply(true, true);
    records.release_others(&bridge, &ports(&["A"]));
    assert!(wire.take().is_empty(), "a restart on A reopened it");
}

#[test]
fn a_strip_that_stops_starting_is_painted_with_the_setup_it_ran_with() {
    let (bridge, wire) = wire();
    let mut records = a_and_b_running();
    records.begin_apply(true, true);
    records.release_others(&bridge, &ports(&["A"]));
    records.started(Some(serial("A", 30)), vec![beside(serial("B", 25), false)]);
    assert_eq!(
        wire.take(),
        [("B".into(), Some(frame_len(20))), ("B".into(), None)]
    );
    assert_eq!(records.held_ports(), ["A"]);
    assert_eq!(records.asked_beside().count(), 1);
}

#[test]
fn a_port_only_its_session_is_left_of_is_let_go_unpainted() {
    let (bridge, wire) = wire();
    let mut records = a_and_b_running();
    // Ended without the user's Off, so nothing took the record: the start after it is not the run
    // that lit B.
    records.begin_apply(true, false);
    records.begin_apply(false, true);
    records.release_others(&bridge, &ports(&["A"]));
    assert_eq!(wire.take(), [("B".into(), None)]);
}

#[test]
fn a_run_on_the_mode_s_strip_alone_paints_the_others_once_and_keeps_them_warm() {
    let (bridge, wire) = wire();
    let mut records = a_and_b_running();
    for painted in [vec![("B".to_string(), Some(frame_len(20)))], Vec::new()] {
        records.begin_apply(true, true);
        records.hold_others(&bridge, &ports(&["A"]));
        records.started(Some(serial("A", 30)), Vec::new());
        assert_eq!(wire.take(), painted);
        let held: Vec<_> = records.in_state(StripState::Held).cloned().collect();
        assert_eq!(held, [serial("B", 20)]);
        assert_eq!(records.held_ports(), ["A", "B"]);
    }
    // The run it hands back to takes B without a release.
    records.begin_apply(true, true);
    records.release_others(&bridge, &ports(&["A", "B"]));
    records.started(Some(serial("A", 30)), vec![beside(serial("B", 20), true)]);
    assert!(wire.take().is_empty());
    assert_eq!(records.in_state(StripState::Held).count(), 0);
}

#[test]
fn a_switch_to_wled_keeps_the_serial_session_and_leaves_no_session_of_its_own() {
    let mut records = a_and_b_running();
    records.begin_apply(true, true);
    records.started(Some(wled(40)), Vec::new());
    assert_eq!(records.mode_plan(), Some(&wled(40).plan));
    assert_eq!(records.held_ports(), ["A", "B"]);

    records.begin_apply(true, false);
    assert_eq!(plans(records.take_ended()), [wled(40).plan]);
    assert!(records.written(&wled(40).plan).is_none());
    assert_eq!(records.held_ports(), ["A", "B"]);
}

#[test]
fn a_forgotten_port_leaves_only_the_run_that_still_names_it() {
    let mut running = a_and_b_running();
    running.forget("B");
    assert_eq!(running.held_ports(), ["A", "B"]);
    assert_eq!(running.asked_beside().count(), 2);

    let mut ended = a_and_b_running();
    ended.begin_apply(true, false);
    ended.forget("B");
    assert_eq!(ended.held_ports(), ["A"]);
    assert_eq!(plans(ended.take_ended()), [serial("A", 30).plan]);
    ended.forget("A");
    assert!(ended.held_ports().is_empty());
}

#[test]
fn a_forgotten_port_is_no_longer_asked_for() {
    let mut records = a_and_b_running();
    records.forget("C");
    let asked: Vec<_> = records.asked_beside().cloned().collect();
    assert_eq!(asked, [serial("B", 20)]);
}

#[test]
fn a_strip_that_came_back_is_asked_for_again_unless_it_runs() {
    let mut records = a_and_b_running();
    assert!(!records.came_back(&serial("B", 20).plan));
    assert!(!records.came_back(&serial("C", 10).plan));
    let asked: Vec<_> = records.asked_beside().cloned().collect();
    assert_eq!(asked, [serial("B", 20)]);
    assert_eq!(records.running().count(), 2);
}

/// Painting it would open the port again, and reset the board if it is back by then.
#[test]
fn an_unplugged_strip_is_never_painted_unless_it_came_back() {
    for back in [false, true] {
        let (bridge, wire) = wire();
        let mut records = a_and_b_running();
        records.forget("A");
        if back {
            assert!(records.came_back(&serial("A", 30).plan));
            assert!(!records.came_back(&serial("A", 30).plan), "told once");
        }
        records.begin_apply(true, true);
        records.release_others(&bridge, &ports(&["B"]));
        let expected: &[(String, Option<usize>)] = if back {
            &[("A".into(), Some(frame_len(30))), ("A".into(), None)]
        } else {
            &[("A".into(), None)]
        };
        assert_eq!(wire.take(), expected, "came back: {back}");
    }
}
