//! The onboarding commands' network halves over the real transport, against a
//! local HTTPS bridge.

use std::sync::Arc;
use std::time::Duration;

use serde_json::json;

use super::super::bridge_identity::BridgeTrust;
use super::super::credential_store::tests::InMemoryStore;
use super::super::credential_store::{SecretStore, KEY_HUE_APP_KEY, KEY_HUE_BRIDGE_ID};
use super::super::pin_store::{MemoryPinStore, PinRecord, PinStore};
use super::super::test_bridge::{Reply, TestBridge, TEST_BRIDGE_ID};
use super::build_async_client;
use crate::commands::hue_onboarding::{pair_bridge_at, validate_app_key_at};

fn client(trust: BridgeTrust, store: &Arc<MemoryPinStore>) -> reqwest::Client {
    build_async_client(&trust, store.clone(), Duration::from_secs(5)).unwrap()
}

fn paired() -> Reply {
    Reply::json(
        200,
        json!([{ "success": { "username": "new-key", "clientkey": "00112233445566778899aabbccddeeff" } }]),
    )
}

/// The owner of a new pair is the bridge its certificate names — not the
/// address, which a DHCP renewal hands to something else.
#[tokio::test]
async fn a_new_pair_is_owned_by_the_bridge_the_certificate_names() {
    let bridge = TestBridge::start(|_, _, _| paired());
    let pins = Arc::new(MemoryPinStore::default());
    let keychain = InMemoryStore::default();

    let response = pair_bridge_at(
        &client(BridgeTrust::pairing(), &pins),
        &bridge.authority,
        &keychain,
    )
    .await;

    assert_eq!(response.status.code, "HUE_PAIRING_OK");
    assert_eq!(
        keychain.get(KEY_HUE_BRIDGE_ID).unwrap().as_deref(),
        Some(TEST_BRIDGE_ID)
    );
    assert!(pins.get(TEST_BRIDGE_ID).is_some());
}

/// A bridge that has shown a Signify-signed certificate cannot be
/// impersonated with a self-signed one, even by the link-button flow: the
/// request whose answer carries the client key is never sent.
#[tokio::test]
async fn pairing_refuses_a_downgraded_certificate_before_anything_is_sent() {
    let bridge = TestBridge::start(|_, _, _| paired());
    let pins = Arc::new(MemoryPinStore::default());
    pins.set(TEST_BRIDGE_ID, &PinRecord::SignifySigned(String::new()))
        .unwrap();
    let keychain = InMemoryStore::default();

    let response = pair_bridge_at(
        &client(BridgeTrust::pairing(), &pins),
        &bridge.authority,
        &keychain,
    )
    .await;

    assert_eq!(response.status.code, "HUE_BRIDGE_IDENTITY_MISMATCH");
    assert!(response.credentials.is_none());
    assert!(bridge.requests().is_empty());
    assert_eq!(keychain.get(KEY_HUE_APP_KEY).unwrap(), None);
}

#[tokio::test]
async fn a_key_bound_to_another_bridge_is_never_sent_and_reads_as_a_mismatch() {
    let bridge = TestBridge::start(|_, _, _| Reply::ok());
    let pins = Arc::new(MemoryPinStore::default());
    let endpoint = format!("https://{}/clip/v2/resource/bridge", bridge.authority);

    let response = validate_app_key_at(
        &client(BridgeTrust::bridge("001788fffe000a01"), &pins),
        &endpoint,
        &bridge.authority,
        "kc-key",
        &InMemoryStore::default(),
    )
    .await;

    assert_eq!(response.status.code, "HUE_BRIDGE_IDENTITY_MISMATCH");
    assert!(!response.valid);
    assert!(bridge.requests().is_empty());
}
