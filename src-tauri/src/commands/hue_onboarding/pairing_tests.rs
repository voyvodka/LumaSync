//! Pairing-payload error mapping and credential validation, including
//! against a local stand-in for the bridge.

use super::pairing::parse_pairing_payload;

// ── pairing ──────────────────────────────────────────────────────────

#[test]
fn pairing_succeeds_only_when_both_secrets_are_present() {
    let response =
        parse_pairing_payload(r#"[{"success":{"username":"app-key","clientkey":"PSK-HEX"}}]"#);

    assert_eq!(response.status.code, "HUE_PAIRING_OK");
    let credentials = response.credentials.expect("credentials on success");
    assert_eq!(credentials.username, "app-key");
    assert_eq!(credentials.client_key, "PSK-HEX");
}

/// Without `clientkey` there is no DTLS pre-shared key, so streaming could
/// never start. Reporting this as success would strand the user at the next
/// step with no explanation.
#[test]
fn a_success_missing_the_client_key_is_a_failure_not_a_partial_success() {
    let response = parse_pairing_payload(r#"[{"success":{"username":"app-key"}}]"#);

    assert_eq!(response.status.code, "HUE_PAIRING_FAILED");
    assert!(response.credentials.is_none());
}

/// Error 101 is the overwhelmingly common first-run case and the only one
/// with an action the user can take, so it must not collapse into the
/// catch-all.
#[test]
fn the_unpressed_link_button_gets_its_own_code() {
    let response = parse_pairing_payload(
        r#"[{"error":{"type":101,"description":"link button not pressed"}}]"#,
    );

    assert_eq!(response.status.code, "HUE_PAIRING_LINK_BUTTON_NOT_PRESSED");
    assert!(response.credentials.is_none());
}
