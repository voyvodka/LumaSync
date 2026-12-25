//! Every light the app has, as one list: which there are and how each one is, whatever drives it and
//! whatever key it is saved under. Contract: `src/shared/contracts/lights.ts`. Design:
//! docs/architecture/contracts-and-state.md, "The list of lights".
//!
//! The drivers are the crate `lights`, which paths here name as `::lights`.

mod list;
mod saved;
mod standing;
pub mod wire;

#[cfg(test)]
mod named_test_tests;
#[cfg(test)]
mod run_tests;
#[cfg(test)]
mod tests;

pub use list::{get_lights, note_changed, note_lighting, note_saved, LightsState};
