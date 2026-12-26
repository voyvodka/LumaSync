//! The shutdown-signal primitive, the deactivate dedupe token, and what the
//! area PUTs report.

use super::entertainment::{settle_deactivate, DeactivateToken};
// -----------------------------------------------------------------------
// DeactivateToken — dedupe primitive for entertainment-config
// deactivation across the sender thread, foreground stop, and reconnect monitor.
// -----------------------------------------------------------------------

#[test]
fn a_failed_put_hands_the_token_back_so_a_later_caller_retries() {
    let token = DeactivateToken::new();
    assert!(token.try_acquire(), "first caller wins");

    let outcome = settle_deactivate(&token, "area-1", Err("bridge unreachable".to_string()));

    assert!(outcome.is_err(), "the failure still reaches the caller");
    assert!(
        !token.was_acquired(),
        "a burned token after a failed PUT means nothing ever deactivates the area"
    );
    assert!(token.try_acquire(), "the next caller can retry");
}
