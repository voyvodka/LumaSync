//! Room map command surface.
//!
//! Submodule layout:
//!
//! - `save_load` — `copy_background_image` and `update_hue_channel_positions`.
//!   The room-map document itself is persisted frontend-side through the
//!   shellStore, so neither command carries a `RoomMapConfig`.
//! - `background` — the size-limited copy behind `copy_background_image` and
//!   the startup prune of copies no image layer references.
//!
//! Hue zones have no command: their rules live in the editor
//! (`src/features/room-map/model/hueZoneRules.ts`), and only
//! `hue::hue_config` reads the stored ones.

pub mod background;
pub mod save_load;
