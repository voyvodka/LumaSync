//! Whether a worker makes anything for the overlay at all.

use std::sync::Arc;

use super::borrowed::LampGate;

/// Only an overlay that asked reads the frame, so a worker with none must not
/// build one every tick; one that asks mid-run turns it on.
#[test]
fn the_lamps_colours_follow_the_session_gate() {
    let gate = Arc::new(LampGate::default());
    let ctx = super::borrowed::build_preview_emit_context(Some(Arc::clone(&gate)))
        .expect("a wired gate yields a context");
    assert!(!ctx.should_enrich(), "nobody asked ⇒ no frame");
    gate.set(true);
    assert!(ctx.should_enrich(), "one asked mid-run ⇒ frames");
}

#[test]
fn no_gate_builds_nothing() {
    assert!(super::borrowed::build_preview_emit_context(None).is_none());
}
