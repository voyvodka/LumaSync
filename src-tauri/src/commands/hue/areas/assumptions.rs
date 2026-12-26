//! What this module takes a bridge to do that nobody has watched one do. Each is
//! documented, or follows from what is; none is measured. One evening on a real
//! bridge settles them, and a wrong one is put right here, with the test bridge
//! (`test_bridge/areas.rs`), which plays the same bridge.
//!
//! What a constant below does not stand for:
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
//! 9. An area reads as streamed to no more once our stop has returned. Where it
//!    still does, the delete, or the save whose lights come or go, says that Hue
//!    did not let go (`HUE_AREA_STILL_LIT`).
//! 10. A Hue room lists its lights as devices, in `children[].rid`, and an
//!     `entertainment` service and a light name their device in `owner.rid`.
//! 11. An area takes new lights as soon as our stream is off it, and can be
//!     streamed to again as soon as the change reads back.
//! 12. A light that left the area is still put back by a write to the light, and
//!     what the bridge itself puts on it after a stream lands within the time the
//!     restore watches (`light_restore.rs`), as for one that stayed.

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

/// Where an `entertainment` service says how many colours its light can show. One that
/// does not say it here counts as a plain light, and is offered with one point.
pub(super) const SEGMENTS: &str = "/segments/max_segments";

/// A light with more segments than this has two points, its ends.
pub(super) const SEGMENTS_OF_A_PLAIN_LIGHT: u64 = 1;

/// Where an area says how its relay was chosen, and which lamp it is.
pub(super) const RELAY_MODE: &str = "/stream_proxy/mode";
pub(super) const RELAY_LAMP: &str = "/stream_proxy/node/rid";

/// The mode of a relay the bridge picks itself. Any other is taken for the user's
/// choice, so that one spelled otherwise than documented is not lost in an undo.
pub(super) const RELAY_BY_ITSELF: &str = "auto";

/// The first point of a light with two is its left end, or its lower one.
pub(super) const FIRST_POINT_IS_LEFT_OR_LOW: bool = true;
