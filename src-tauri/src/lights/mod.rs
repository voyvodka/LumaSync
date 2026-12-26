//! Every light the app has, as one list: which there are and how each one is, whatever drives it and
//! whatever key it is saved under. Contract: `src/shared/contracts/lights.ts`. Design:
//! docs/architecture/contracts-and-state.md, "The list of lights".
//!
//! The drivers are the crate `lights`, which paths here name as `::lights`.

pub(crate) mod adding;
mod brand_rows;
mod brands;
mod change;
pub(crate) mod commands;
pub(crate) mod firewall;
mod found_blink;
// The search and the roster use it. A look, a pairing and a report of a light come with the commands for them.
#[cfg_attr(not(test), allow(dead_code, unused_imports))]
pub(crate) mod host;
mod keys;
pub(crate) mod list;
pub(crate) mod pairing;
pub(crate) mod reporting;
mod roster;
mod saved;
pub(crate) mod search;
mod standing;
pub(crate) mod switch;
pub mod wire;

#[cfg(test)]
mod brand_rows_tests;
#[cfg(test)]
mod command_tests;
#[cfg(test)]
mod named_test_tests;
#[cfg(test)]
mod run_tests;
#[cfg(test)]
mod strip_length_tests;
#[cfg(test)]
mod tests;

pub use adding::{add_light, find_light_at, replace_light, start_light_search, stop_light_search};
pub use commands::{
    blink_found, blink_light, forget_light, get_light_brands, retry_light, update_light,
};
pub use firewall::open_firewall_settings;
pub use list::{
    count_lights, get_lights, note_changed, note_hue_health, note_lighting, note_saved,
    LightCounts, LightsState,
};
pub use pairing::{pair_light, stop_pairing};
pub use reporting::report_light;
pub(crate) use roster::{follow_rows, install, ports_listed, quit};
pub(crate) use saved::{address, Device};
pub(crate) use search::offers;

// The tray's tests over a rig build native menus, which only Windows does off the main thread.
#[cfg(test)]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn listed_for_tests(
    port: &str,
) -> crate::commands::device_connection::SerialPortDescriptor {
    tests::listed(port, true, None)
}
