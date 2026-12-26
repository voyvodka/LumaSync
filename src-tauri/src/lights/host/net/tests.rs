//! The network over sockets of this computer.

use super::*;
#[test]
fn a_login_that_leads_somewhere_else_is_not_sent() {
    for bad in ["", "../x", "a/b", "a?b", "a b"] {
        let secret = Secret(bad.to_string());
        assert!(filled_in("/api/{token}", Some(&secret)).is_err(), "{bad:?}");
    }
    assert_eq!(filled_in("/json", None), Ok("/json".to_string()));
}
