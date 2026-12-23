//! Which sender `build_hue_sender` ends up with, and what it leaves on the
//! bridge on the way there.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::super::state_store::StartHueStreamRequest;
use super::super::test_bridge::{Reply, TestBridge};
use super::super::transport::blocking_client_for_key;
use super::builder::{abandon_handshake, build_hue_sender, SpawnedHueSender};
use super::dtls_loop::HueSenderTarget;
use super::entertainment::{wait_for_shutdown, DeactivateToken};
use super::test_support::bridge_channel;

fn build(bridge: &TestBridge, client_key: &str) -> SpawnedHueSender {
    let request = StartHueStreamRequest {
        bridge_ip: bridge.authority.clone(),
        username: "app-key".to_string(),
        client_key: client_key.to_string(),
        area_id: "area-1".to_string(),
        trigger_source: None,
        channel_placements: None,
    };
    build_hue_sender(
        &request,
        vec![bridge_channel(1)],
        Arc::new(HashMap::new()),
        Arc::new(AtomicU32::new(0)),
    )
}

fn area_actions(bridge: &TestBridge) -> Vec<serde_json::Value> {
    bridge
        .puts_to("/clip/v2/resource/entertainment_configuration/area-1")
        .iter()
        .map(|put| put.json()["action"].clone())
        .collect()
}

/// The HTTP fallback is up: a colour reaches the light, and the thread ends
/// with its last handle.
fn assert_drives_lights_over_http(bridge: &TestBridge, sender: SpawnedHueSender) {
    assert!(!sender.uses_dtls);
    assert_eq!(sender.cipher_name, None);
    sender.color_sender.try_send(255, 0, 0, 1.0);
    let give_up = Instant::now() + Duration::from_secs(5);
    while bridge.puts_to("/clip/v2/resource/light/light-1").is_empty() {
        assert!(Instant::now() < give_up, "no light PUT arrived");
        std::thread::sleep(Duration::from_millis(5));
    }
    drop(sender.color_sender);
    assert!(wait_for_shutdown(
        &sender.shutdown_signal,
        Duration::from_secs(5)
    ));
}

#[test]
fn without_a_client_key_the_fallback_starts_and_the_area_is_never_activated() {
    let bridge = TestBridge::start(|_, _, _| Reply::ok());

    let sender = build(&bridge, " ");

    assert!(area_actions(&bridge).is_empty());
    assert!(!sender.deactivate_token.was_acquired());
    assert_drives_lights_over_http(&bridge, sender);
}

#[test]
fn a_failed_dtls_bring_up_gives_the_area_back_before_the_fallback_starts() {
    let bridge = TestBridge::start(|_, _, _| Reply::ok());

    // Not hex, so DTLS fails right after the activation.
    let sender = build(&bridge, "not-hex!");

    assert_eq!(area_actions(&bridge), ["start", "stop"]);
    assert!(sender.deactivate_token.was_acquired());
    assert_drives_lights_over_http(&bridge, sender);
}

#[test]
fn an_area_the_bridge_will_not_activate_is_not_deactivated() {
    let bridge = TestBridge::start(|_, path, _| {
        if path.contains("entertainment_configuration") {
            Reply::json(503, serde_json::json!({}))
        } else {
            Reply::ok()
        }
    });

    let sender = build(&bridge, "00112233445566778899aabbccddeeff");

    assert_eq!(area_actions(&bridge), ["start"]);
    assert!(!sender.deactivate_token.was_acquired());
    assert_drives_lights_over_http(&bridge, sender);
}

/// The handshake thread reads the flag once it is through; were the area given
/// back first, one finishing in between would start a sender nobody owns.
#[test]
fn an_abandoned_handshake_is_flagged_before_the_area_is_given_back() {
    let abandoned = Arc::new(AtomicBool::new(false));
    let seen_at_stop = Arc::new(AtomicBool::new(false));
    let (flag, seen) = (Arc::clone(&abandoned), Arc::clone(&seen_at_stop));
    let bridge = TestBridge::start(move |_, _, _| {
        seen.store(flag.load(Ordering::Acquire), Ordering::Release);
        Reply::ok()
    });
    let target = HueSenderTarget {
        client: blocking_client_for_key("app-key").unwrap(),
        bridge_ip: bridge.authority.clone(),
        username: "app-key".to_string(),
        client_key: String::new(),
        area_id: "area-1".to_string(),
        channels: Vec::new(),
        light_metadata: Arc::new(HashMap::new()),
        packet_counter: Arc::new(AtomicU32::new(0)),
        deactivate_token: DeactivateToken::new(),
    };

    abandon_handshake(&target, &abandoned);

    assert_eq!(area_actions(&bridge), ["stop"]);
    assert!(seen_at_stop.load(Ordering::Acquire));
    assert!(target.deactivate_token.was_acquired());
}
