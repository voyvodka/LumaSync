//! Entertainment areas made, changed and deleted from the app. The bridge is
//! read again before every write and believed after it. See
//! docs/architecture/hue.md ("Areas are changed from here").
//!
//! - `assumptions` — what has not been seen on a real bridge yet, all of it
//! - `clip` — an area as the bridge has it, and the three writes
//! - `place` — where a light stands: the nine spots and the guess
//! - `offer` — the lights an area can be made of
//! - `edit` — what a change makes of an area, and what of it has landed
//! - `kept` — what the app keeps under an area's id
//! - `change` — create, save, delete and undo
//! - `commands` — the six commands

mod assumptions;
mod change;
mod clip;
pub mod commands;
mod edit;
mod kept;
#[cfg(test)]
mod lit_change_tests;
mod offer;
mod place;
#[cfg(test)]
mod tests;
mod wire;

pub use change::HueAreaChanges;
