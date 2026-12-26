//! The launch restore parking for the bridge while the health monitor hears from it.

use std::sync::atomic::Ordering;

use super::OutputsState;

/// For the tests beside this module.
impl OutputsState {
    /// The launch restore still waits for the bridge. Nothing but the end of that wait can start Hue.
    pub(crate) fn launch_waits_for_the_bridge(&self) -> bool {
        self.boot_hue_parked()
    }

    /// The edit of what was saved has not settled yet, so nobody has read it.
    pub(crate) fn has_settings_to_read(&self) -> bool {
        self.settings_beyond_strips.load(Ordering::SeqCst)
            || self.other_strips_changed.load(Ordering::SeqCst)
            || self.light_rows_changed.load(Ordering::SeqCst)
    }
}
