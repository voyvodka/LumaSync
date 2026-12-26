//! The LED test pattern's reading of the transition's result, and how the window that started a test
//! learns that it ended.

use tauri::async_runtime::block_on;

use super::gone_output_tests::{choose, light_a_test, wait_until};
use super::led_test_pattern::stop_led_test_pattern;
use super::test_support::{Rig, RigSetup};
use super::LightingModeKind;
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
