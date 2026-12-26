//! Lights that are only asked something: how they are, their parts, a login. And what a light needs a
//! login for.

use super::*;
// --- A login ---

#[test]
fn a_key_shows_in_no_log() {
    let held = Key::held(Secret("t0k3n".to_string()));
    assert_eq!(format!("{held:?}"), "Key");
}
