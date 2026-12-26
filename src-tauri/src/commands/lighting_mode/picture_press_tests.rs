//! Presses that cross: a picture on the screen, its stop, a mode, a test, LED Setup and the lit screen
//! going, with a bridge that takes its time. The last press has the lights, and the picture's window
//! never waits for them.

use super::test_support::Rig;
// ---------------------------------------------------------------------------
// The tray's lines
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// An output that is switched while a picture plays
// ---------------------------------------------------------------------------

pub(crate) fn strip_is_dark(rig: &Rig) -> bool {
    rig.log
        .packets()
        .last()
        .is_some_and(|(_, packet)| packet.iter().skip(5).take(3).all(|byte| *byte == 0))
}
