//! What may reach a serial `open()`: connect admits only what the listing
//! offers as supported, and a mode change writes only to a port that is
//! connected. Driven over a synthetic port inventory and a recording output
//! path, so every runner sees the same ports and every open is observable.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use serialport::{SerialPortInfo, SerialPortType, UsbPortInfo};
use tauri::test::MockRuntime;
use tauri::App;

use super::{invoke, main_webview, mock_app_with_serial_ports, open_port, status_code};
use crate::commands::device_connection::{Listening, SerialPortAccess, SerialPortIo, SettledPort};
use crate::commands::device_handshake::SerialRoundTrip;
use crate::test_wait::FAR_OFF;

const CH340: (u16, u16) = (0x1A86, 0x7523);
const CALL_OUT: &str = "/dev/cu.usbserial-10";
const TTY_SIBLING: &str = "/dev/tty.usbserial-10";
const BLUETOOTH: &str = "/dev/cu.Bluetooth-Incoming-Port";
const UNKNOWN_USB: &str = "/dev/cu.usbmodem-unlisted";

#[derive(Default)]
struct FakeSerialPorts {
    ports: Mutex<Vec<SerialPortInfo>>,
    opened: Mutex<Vec<String>>,
    /// Every open fails with this `Unknown` error, as a wedged driver's does.
    refuse_open: Option<&'static str>,
    /// An open waits here until the test sends, so another call can meet it.
    hold_open: Option<Mutex<std::sync::mpsc::Receiver<()>>>,
}

impl FakeSerialPorts {
    fn opened(&self) -> Vec<String> {
        self.opened.lock().expect("opened lock poisoned").clone()
    }
}

impl SerialPortIo for FakeSerialPorts {
    fn available_ports(&self) -> serialport::Result<Vec<SerialPortInfo>> {
        Ok(self.ports.lock().expect("ports lock poisoned").clone())
    }

    fn open_and_settle(&self, port_name: &str) -> serialport::Result<SettledPort> {
        self.opened
            .lock()
            .expect("opened lock poisoned")
            .push(port_name.to_string());
        if let Some(hold) = &self.hold_open {
            hold.lock()
                .expect("hold lock poisoned")
                .recv_timeout(FAR_OFF)
                .expect("the test lets the open go");
        }
        if let Some(description) = self.refuse_open {
            return Err(serialport::Error::new(
                serialport::ErrorKind::Unknown,
                description,
            ));
        }
        Ok(Box::new(SilentDevice))
    }

    fn listening(&self) -> Listening {
        Listening::TO_NOBODY
    }
}

/// Answers nothing, like an Adalight sketch: admission is all these tests read.
struct SilentDevice;

impl SerialRoundTrip for SilentDevice {
    fn write_all(&mut self, _bytes: &[u8]) -> std::io::Result<()> {
        Ok(())
    }

    fn read_with_timeout(&mut self, _buf: &mut [u8], _timeout: Duration) -> std::io::Result<usize> {
        Ok(0)
    }
}

fn usb_port(name: &str, (vid, pid): (u16, u16)) -> SerialPortInfo {
    SerialPortInfo {
        port_name: name.to_string(),
        port_type: SerialPortType::UsbPort(UsbPortInfo {
            vid,
            pid,
            serial_number: None,
            manufacturer: None,
            product: None,
            location: None,
        }),
    }
}

/// What a Mac with one CH340 adapter enumerates: the adapter under both of
/// its paths, the Bluetooth phantom, and a USB device off the allowlist.
fn mac_inventory() -> Arc<FakeSerialPorts> {
    Arc::new(FakeSerialPorts {
        ports: Mutex::new(vec![
            usb_port(CALL_OUT, CH340),
            usb_port(TTY_SIBLING, CH340),
            SerialPortInfo {
                port_name: BLUETOOTH.to_string(),
                port_type: SerialPortType::BluetoothPort,
            },
            usb_port(UNKNOWN_USB, (0xDEAD, 0xBEEF)),
        ]),
        ..FakeSerialPorts::default()
    })
}

fn connect_app(ports: Arc<FakeSerialPorts>) -> App<MockRuntime> {
    mock_app_with_serial_ports(
        tauri::generate_handler![
            crate::commands::device_connection::list_serial_ports,
            crate::commands::device_connection::run_serial_health_check,
            crate::commands::local_outputs::get_local_outputs
        ],
        SerialPortAccess::from_io(ports),
    )
}

#[test]
fn connect_opens_exactly_the_ports_the_listing_offers_as_supported() {
    let ports = mac_inventory();
    let app = connect_app(Arc::clone(&ports));
    let webview = main_webview(&app);

    let listed = invoke(&webview, "list_serial_ports", json!({})).expect("listing must resolve");
    let listed = listed["ports"].as_array().expect("`ports` is an array");
    assert!(!listed.is_empty());

    let mut supported = Vec::new();
    for port in listed {
        let name = port["name"].as_str().expect("port name");
        let response = open_port(&app, name);
        assert_eq!(
            response["connected"], port["isSupported"],
            "connect must agree with the listing for {name}: {response}"
        );
        if port["isSupported"] == json!(true) {
            supported.push(name.to_string());
        }
    }

    assert!(supported.contains(&CALL_OUT.to_string()));
    assert!(!supported.contains(&BLUETOOTH.to_string()));
    assert!(!supported.contains(&UNKNOWN_USB.to_string()));
    #[cfg(target_os = "macos")]
    assert!(!supported.contains(&TTY_SIBLING.to_string()));
    assert_eq!(ports.opened(), supported);
}

#[test]
fn refused_names_never_reach_open() {
    let ports = mac_inventory();
    let app = connect_app(Arc::clone(&ports));
    let webview = main_webview(&app);

    for (name, code) in [
        (BLUETOOTH, "PORT_UNSUPPORTED"),
        (UNKNOWN_USB, "PORT_UNSUPPORTED"),
        ("/dev/cu.usbserial-unplugged", "PORT_NOT_FOUND"),
    ] {
        let response = open_port(&app, name);
        assert_eq!(status_code(&response), code, "input {name:?}");
        assert_eq!(response["connected"], json!(false), "input {name:?}");
        assert_eq!(response["portName"], Value::Null, "input {name:?}");
    }

    assert_eq!(ports.opened(), Vec::<String>::new());
    let outputs = invoke(&webview, "get_local_outputs", json!({})).expect("outputs must resolve");
    assert_eq!(outputs["outputs"], json!([]));
}
