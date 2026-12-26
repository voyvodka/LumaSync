//! What a run leaves in the list, over the real transaction: a strip that lights, one that was asked
//! and did not start, one a test holds dark. And how the list is announced.

use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::Manager;

use super::list::LightsState;
use super::tests::listed;
use crate::commands::led_output::{LedOutputBridge, LedOutputError, LedPacketSender};
use crate::commands::lighting_mode::{calibration_for_tests, Rig, RigSetup, TEST_PORT};
use crate::commands::local_outputs::LocalOutputRegistry;
pub(super) const SECOND: &str = "COM-B";

/// Serial ports of which some refuse every write.
#[derive(Default)]
pub(super) struct Ports {
    pub(super) dead: Mutex<BTreeSet<String>>,
    wrote: Mutex<Vec<(String, Vec<u8>)>>,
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
