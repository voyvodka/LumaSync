//! What this module takes a bridge to do that nobody has watched one do. Each is
//! documented, or follows from what is; none is measured. One evening on a real
//! bridge settles them, and a wrong one is put right here, with the test bridge
//! (`test_bridge/areas.rs`), which plays the same bridge.
//!
//! What has no number to stand for it:
//!
//! 1. A POST answers with the new area's id in `data[0].rid`, and an area made
//!    again after a delete gets another id than it had.
//! 2. A PUT with the full `locations` list may add lights and take some out, not
//!    only move them.
//! 3. `metadata`, `locations`, `configuration_type` and `stream_proxy` can each be
//!    left out of a PUT, and what is left out stays. So a name and the lights go
//!    in two writes, and one that is refused does not blur the other.
//! 4. `equalization_factor` goes back as it was read; a POST does not take it, a
//!    PUT does. `stream_proxy` is given only where it was chosen by hand.
//! 5. A name that another area has is taken.
//! 6. While this app streams to the area, the bridge takes a new name and new
//!    places. If it refuses them, the save says so and nothing else happens.
//! 7. An `entertainment` service with `renderer: true` can join an area, and
//!    `renderer_reference` names its light.
//! 8. A read right after a write shows what the write did.

/// The longest name, in characters and not in bytes.
pub(super) const NAME_MAX_CHARS: usize = 32;

/// `configuration_type` of an area made here.
pub(super) const NEW_AREA_KIND: &str = "screen";

/// Ticked at first in a new area. Not a limit: how many an area takes is the
/// bridge's to say, and it may be more on a newer one.
pub(super) const TICKED_AT_FIRST: usize = 10;

/// How far a place that was written may read back from what was asked for. The
/// bridge cuts to five decimals; this is what the sync verdict allows as well
/// (`hueSyncState.ts`).
pub(super) const KEPT_WITHIN: f64 = 0.005;

/// A bridge that holds no more areas.
pub(super) const FULL_STATUS: u16 = 507;

/// A light with more segments than this has two points, its ends.
pub(super) const SEGMENTS_OF_A_PLAIN_LIGHT: u64 = 1;

/// The first point of a light with two is its left end, or its lower one.
pub(super) const FIRST_POINT_IS_LEFT_OR_LOW: bool = true;
