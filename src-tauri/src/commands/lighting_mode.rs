//! Lighting mode state machine — owns the Off/Solid/Ambilight transitions,
//! the ambilight capture→sample→correct→send worker thread, and the LED
//! test-pattern path that reuses the same worker plumbing.
//!
//! This file is the façade: the code lives in the submodules below, split by
//! what it does, and the paths the rest of the crate uses are re-exported here.
//!
//! - `config`, `config_check`, `hydrate` — the request, its validation, and the
//!   persisted-state fallbacks
//! - `transition` — `apply_mode_change` and the mode commands
//! - `runtime`, `strip_records`, `live` — the managed state, the strips it writes and holds, and
//!   the settings a worker re-reads
//! - `worker`, `frame_pipeline`, `sampling`, `smoothing`, `schedule`, `pacing`,
//!   `output_profile`, `usb_output` — the ambilight worker and what it drives
//! - `scene_look` — which of the user's scenes the running light is
//! - `borrowed`, `preview_scene`, `led_test_pattern` — what borrows the lights: a picture on the screen and the LED
//!   test, with the lamps' feed for the overlay
//! - `outputs`, `snapshot`, `tuning`, `hue_driver` — the lighting transaction

use std::sync::atomic::AtomicUsize;

mod blink;
pub mod borrowed;
mod config;
pub(crate) mod config_check;
pub(crate) mod driven;
mod effect_source;
mod effects;
mod frame_pipeline;
pub mod hue_driver;
mod hydrate;
pub mod latency;
pub mod led_test_pattern;
pub(crate) mod light_area;
mod live;
pub(crate) mod output_profile;
pub mod outputs;
mod pacing;
mod painting;
pub mod preview_scene;
mod runtime;
mod sampling;
pub(crate) mod scene_look;
mod schedule;
pub(crate) mod smoothing;
pub mod snapshot;
mod strip_records;
mod strip_set;
pub mod transition;
pub mod tuning;
mod usb_output;
mod worker;

pub use config::{
    AmbilightPayload, EffectPayload, LightingModeCommandResult, LightingModeConfig,
    LightingModeKind, SolidColorPayload,
};
pub(crate) use config::{DEFAULT_EFFECT, DEFAULT_SOLID};
pub use led_test_pattern::{start_led_test_pattern, stop_led_test_pattern};
pub(crate) use runtime::later;
pub use runtime::LightingRuntimeState;
pub use transition::stop_lighting_blocking;

pub(crate) use blink::{beats, blink_strip, Beats, BlinkRefusal};
pub(crate) use painting::{hue_colours, lights_of, PartColour};
pub(crate) use preview_scene::revive_borrowed_queued;
pub(crate) use strip_set::strip_to_drive;
pub(crate) use worker::{Area, PlaceSide};

#[cfg(test)]
pub(crate) use led_test_pattern::LedTestPatternResult;
#[cfg(test)]
pub(crate) use sampling::SYNTHETIC_SAMPLE_WINDOW;
#[cfg(test)]
pub(crate) use transition::{set_lighting_mode, stop_lighting, AppliedModeProbe};

static ACTIVE_AMBILIGHT_WORKERS: AtomicUsize = AtomicUsize::new(0);
static SOLID_OUTPUT_ATTEMPTS: AtomicUsize = AtomicUsize::new(0);
static AMBILIGHT_FRAME_ATTEMPTS: AtomicUsize = AtomicUsize::new(0);
static AMBILIGHT_CAPTURE_ATTEMPTS: AtomicUsize = AtomicUsize::new(0);

// Test-only serial guard. `start_ambilight_worker` mutates the process-global
// `ACTIVE_AMBILIGHT_WORKERS` counter, and several tests across BOTH test
// modules below either spawn real worker threads or assert exact counter
// values. Under `cargo test`'s default thread-level parallelism those tests
// race on the shared counter (one test spawns a worker -> count==1 while
// another asserts count==0). This mutex serialises every worker-touching test
// so the global counter is guaranteed to start at 0 for each one. It lives at
// the parent-module scope so both `transition_tests` and `lighting_mode_tests`
// share the SAME lock. `Mutex::new(())` is a const fn, so no lazy
// initialisation is needed. Test-execution ordering only -- zero production
// impact.
#[cfg(test)]
static WORKER_TEST_GUARD: std::sync::Mutex<()> = std::sync::Mutex::new(());
/// What stops each worker started under the guard, for a test that fails and lets go of nothing.
#[cfg(test)]
static WORKERS_UNDER_THE_GUARD: std::sync::Mutex<
    Vec<std::sync::Weak<std::sync::atomic::AtomicBool>>,
> = std::sync::Mutex::new(Vec::new());

#[cfg(test)]
mod frame_pipeline_tests;
#[cfg(test)]
pub(crate) use frame_pipeline_tests::alloc_count;

#[cfg(test)]
mod callers_tests;

#[cfg(test)]
mod outputs_tests;

#[cfg(test)]
mod launch_picture_tests;
#[cfg(test)]
mod outside_tests;
#[cfg(test)]
mod scene_level_tests;
#[cfg(test)]
mod tray_launch_tests;
#[cfg(test)]
mod tray_wait_tests;

#[cfg(test)]
mod away_tests;

#[cfg(test)]
mod off_first_tests;

#[cfg(test)]
mod gone_output_tests;

#[cfg(test)]
mod driven_draw_tests;
#[cfg(test)]
mod driven_random_tests;
#[cfg(test)]
mod driven_tests;
#[cfg(test)]
mod driven_turn_tests;

#[cfg(test)]
mod transition_tests;

#[cfg(test)]
mod source_tests;

#[cfg(test)]
mod usb_output_tests;

#[cfg(test)]
mod effect_tests;

#[cfg(test)]
mod effect_engine_tests;

#[cfg(test)]
mod lighting_mode_tests;

#[cfg(test)]
mod config_tests;

#[cfg(test)]
mod live_tests;

#[cfg(test)]
mod correction_live_tests;

#[cfg(test)]
mod pacing_tests;

#[cfg(test)]
mod send_timing_tests;

#[cfg(test)]
mod recording_tests;

#[cfg(test)]
mod schedule_tests;

#[cfg(test)]
mod picture_quality_tests;

#[cfg(test)]
mod borrowed_tests;
#[cfg(test)]
mod preview_scene_tests;

#[cfg(test)]
mod picture_press_tests;

#[cfg(test)]
mod picture_life_tests;

#[cfg(test)]
mod app_light_adjust_tests;
#[cfg(test)]
mod app_light_life_tests;
#[cfg(test)]
mod app_light_tests;

#[cfg(test)]
mod led_test_pattern_tests;

#[cfg(test)]
mod strip_set_tests;

#[cfg(test)]
mod switch_life_tests;

#[cfg(test)]
mod fan_out_tests;

#[cfg(test)]
mod cable_and_wled_tests;

#[cfg(test)]
#[path = "../bench/mod.rs"]
mod bench;

#[cfg(test)]
mod test_support;
#[cfg(test)]
pub(crate) use app_light_life_tests::{
    closes as app_closes, solid as colour, starts as app_starts, with_the_rule, YOURS,
};
#[cfg(test)]
pub(crate) use gone_output_tests::{
    away_changes, choose, light_a_test, open_hue_for_a_test, unplug, wait_until,
};
#[cfg(test)]
pub(crate) use picture_life_tests::{last_packet, settled};
#[cfg(test)]
pub(crate) use picture_press_tests::{
    given_back, play, previewing, start, strip_is_dark, with_preview,
};
#[cfg(test)]
pub(crate) use test_support::{
    calibration as calibration_for_tests, EventLog, FakeHue, Rig, RigSetup, Watchdog,
    PORT as TEST_PORT,
};
