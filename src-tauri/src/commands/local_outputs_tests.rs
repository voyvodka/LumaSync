use std::net::Ipv4Addr;

use super::{LocalOutputRegistry, LocalOutputStatus, UsbOutputPlan};
use crate::commands::device_connection::{command_status, SerialConnectionStatus};
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};

fn connected(port: &str, at: u128) -> SerialConnectionStatus {
    SerialConnectionStatus {
        port_name: Some(port.to_string()),
        connected: true,
        status: command_status("CONNECT_OK", "ok", None),
        updated_at_unix_ms: at,
        firmware: None,
    }
}

fn failed(code: &str) -> SerialConnectionStatus {
    SerialConnectionStatus {
        port_name: None,
        connected: false,
        status: command_status(code, "failed", None),
        updated_at_unix_ms: 1,
        firmware: None,
    }
}

fn wled(last_octet: u8) -> WledSinkConfig {
    WledSinkConfig {
        ip: Ipv4Addr::new(192, 168, 1, last_octet),
        port: 21324,
        led_count: 60,
        protocol: WledProtocol::Drgb,
    }
}

fn serial_entry(registry: &LocalOutputRegistry, port: &str) -> Option<(bool, String)> {
    registry
        .snapshot()
        .outputs
        .into_iter()
        .find_map(|output| match output {
            LocalOutputStatus::Serial(entry) if entry.port_name == port => {
                Some((entry.connected, entry.status.code))
            }
            _ => None,
        })
}

#[test]
fn a_second_strip_joins_the_first_which_stays_driven() {
    let registry = LocalOutputRegistry::default();
    registry.serial_connected(connected("COM3", 5));

    registry.serial_connected(connected("COM4", 6));

    assert_eq!(
        serial_entry(&registry, "COM3"),
        Some((true, "CONNECT_OK".into()))
    );
    assert_eq!(
        registry.connected_serial_ports(),
        vec!["COM3".to_string(), "COM4".to_string()]
    );
    assert_eq!(
        registry.driven(),
        Some(UsbOutputPlan::Serial("COM3".into()))
    );
}

#[test]
fn the_snapshot_serialises_as_the_contract_says() {
    let registry = LocalOutputRegistry::default();
    registry.serial_failed(Some("COM3"), failed("CONNECT_TIMEOUT"));
    registry.wled_bound(wled(42));

    let json = serde_json::to_value(registry.snapshot()).expect("serialises");

    assert_eq!(json["revision"], 2);
    assert_eq!(json["outputs"][0]["kind"], "serial");
    assert_eq!(json["outputs"][0]["portName"], "COM3");
    assert_eq!(json["outputs"][0]["firmware"], serde_json::Value::Null);
    assert!(json["outputs"][0]["updatedAtUnixMs"].is_number());
    assert_eq!(json["outputs"][1]["kind"], "wled");
    assert_eq!(json["outputs"][1]["ip"], "192.168.1.42");
    assert_eq!(json["outputs"][1]["ledCount"], 60);
    assert_eq!(json["outputs"][1]["connected"], true);
    assert_eq!(json["outputs"][1]["reachable"], true);
}

// ---------------------------------------------------------------------------
// A leave with another output connected: the mode moves onto what remains
// ---------------------------------------------------------------------------

mod leave {
    use tauri::async_runtime::block_on;
    use tauri::Manager;

    use super::super::LocalOutputRegistry;
    use crate::commands::lighting_mode::outputs::{
        apply_outputs_with, ApplyOutputsRequest, LightingOrigin,
    };
    use crate::commands::lighting_mode::snapshot::OutputTarget;
    use crate::commands::lighting_mode::{
        LightingModeConfig, LightingModeKind, Rig, RigSetup, SolidColorPayload, TEST_PORT as PORT,
    };
    use crate::commands::wled_discovery::let_go_of_wled;
    use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};
    use crate::test_wait::{wait_until, FAR_OFF};

    // Loopback and the discard port: a frame sent to it goes nowhere.
    fn wled() -> WledSinkConfig {
        WledSinkConfig {
            ip: "127.0.0.1".parse().expect("loopback"),
            port: 9,
            led_count: 1,
            protocol: WledProtocol::Drgb,
        }
    }

    fn solid_on_usb(rig: &Rig) {
        let started = block_on(apply_outputs_with(
            &rig.handle(),
            ApplyOutputsRequest {
                mode: Some(LightingModeConfig {
                    kind: LightingModeKind::Solid,
                    solid: Some(SolidColorPayload {
                        r: 200,
                        g: 20,
                        b: 30,
                        brightness: 1.0,
                        kelvin: None,
                        painted: None,
                    }),
                    ..LightingModeConfig::default()
                }),
                targets: Some(vec!["usb".to_string()]),
                lights: None,
                origin: LightingOrigin::User,
                scene: None,
            },
        ))
        .expect("apply resolves");
        assert_eq!(started.status.code, "OUTPUTS_APPLIED", "setup: {started:?}");
    }

    // Switched off alone, a device in realtime mode shows its last frame until that times out.
    #[test]
    fn letting_go_of_the_driven_wled_device_paints_it_black_first() {
        let device = std::net::UdpSocket::bind("127.0.0.1:0").expect("bind");
        device.set_read_timeout(Some(FAR_OFF)).expect("timeout");
        let config = WledSinkConfig {
            port: device.local_addr().expect("addr").port(),
            ..wled()
        };
        let rig = Rig::new(RigSetup {
            serial_connected: false,
            ..RigSetup::default()
        });
        rig.app.state::<LocalOutputRegistry>().wled_bound(config);
        rig.set_serial_connected(true);
        solid_on_usb(&rig);
        assert!(rig.state().drives_wled(config.ip));
        // `recv_from`: Windows refuses `recv` on a socket that is not connected.
        let mut datagram = [0u8; 2048];
        let (len, _) = device.recv_from(&mut datagram).expect("the Solid frame");
        assert!(datagram[2..len].iter().any(|byte| *byte != 0));

        let result = block_on(let_go_of_wled(&rig.handle(), wled().ip));

        assert_eq!(result, Ok(()));
        // Resends of the Solid frame may lie before it.
        loop {
            let (len, _) = device.recv_from(&mut datagram).expect("a black frame");
            assert_eq!(datagram[0], 2, "DRGB");
            if datagram[2..len].iter().all(|byte| *byte == 0) {
                break;
            }
        }
    }

    // The watcher's loss of the driven strip, with a WLED device still bound: the mode moves onto it.
    #[test]
    fn an_unplugged_driven_strip_moves_the_mode_onto_what_remains() {
        let rig = Rig::new(RigSetup::default());
        rig.set_serial_connected(true);
        rig.app.state::<LocalOutputRegistry>().wled_bound(wled());
        solid_on_usb(&rig);
        rig.app
            .state::<LocalOutputRegistry>()
            .serial_lost(PORT, u128::MAX)
            .expect("cleared");

        crate::commands::device_connection::follow_lost_ports(
            &rig.handle(),
            &[PORT.to_string()],
            true,
        );

        wait_until("the mode moves onto the WLED device", || {
            rig.state().drives_wled(wled().ip)
        });
        assert!(rig
            .state()
            .snapshot
            .read()
            .active_targets
            .contains(&OutputTarget::Usb));
        // By the run as it moves, and by the leave.
        assert_eq!(rig.log.forgotten(), [PORT, PORT]);
    }
}
