//! The LED test pattern's reading of the transition's result, and how the window that started a test
//! learns that it ended.

use tauri::async_runtime::block_on;
use tauri::Manager;

use super::gone_output_tests::{choose, light_a_test, wait_until};
use super::led_test_pattern::stop_led_test_pattern;
use super::test_support::{Rig, RigSetup};
use super::LightingModeKind;
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};
/// The mode is on the Hue lights alone, so nothing of it covers what the test left on the strip.
#[test]
fn a_strip_that_only_a_test_lit_is_dark_after_it() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, LightingModeKind::Solid, &["hue"]);
    light_a_test(&rig);
    wait_until("the test never lit the strip", || {
        !rig.log.packets().is_empty()
    });

    block_on(stop_led_test_pattern(rig.handle())).unwrap();

    assert_eq!(rig.running().targets, Some(vec!["hue".to_string()]));
    assert!(super::picture_press_tests::strip_is_dark(&rig));
}

/// It went back to its own light when the mode ended, and is no light of the app by the time of the test.
#[test]
fn a_test_over_off_leaves_a_device_alone_that_the_app_no_longer_has() {
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        ..RigSetup::default()
    });
    let receiver = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let config = WledSinkConfig {
        ip: "127.0.0.1".parse().unwrap(),
        port: receiver.local_addr().unwrap().port(),
        led_count: 59,
        protocol: WledProtocol::Drgb,
    };
    let registry = rig.app.state::<LocalOutputRegistry>();
    registry.wled_bound(config);
    choose(&rig, LightingModeKind::Solid, &["usb"]);
    super::transition::end_lighting_blocking(&rig.handle(), false).unwrap();
    registry.wled_forgotten(config.ip);
    rig.set_serial_connected(true);

    light_a_test(&rig);
    let held = rig.state().lock_owner_recovered().solid_holds.len();
    assert_eq!(held, 0, "the device is kept black");
    block_on(stop_led_test_pattern(rig.handle())).unwrap();

    let events = rig.log.events();
    let put_out = events.iter().any(|event| event.starts_with("wled:off"));
    assert!(!put_out, "{events:?}");
}
