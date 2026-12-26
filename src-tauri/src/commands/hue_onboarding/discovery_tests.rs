//! Discovery payload parsing and the manual-IP input check.

use super::discovery::{discover_with, verify_hue_bridge_ip_input, HueBridgeSummary};

// ── discovery ────────────────────────────────────────────────────────

/// The list of lights looks for bridges by itself, so nothing of that may leave
/// the home network.
#[tokio::test]
async fn a_local_search_asks_no_server() {
    let bridge = HueBridgeSummary {
        id: "001788FFFE123456".into(),
        ip: "192.168.1.50".into(),
        name: "Living room".into(),
        model_id: None,
        software_version: None,
    };
    let cloud = async { panic!("the server was asked") };
    let found = discover_with(true, cloud, async { vec![bridge] }).await;
    assert_eq!(found.status.code, "HUE_DISCOVERY_OK");
    assert_eq!(found.bridges.len(), 1);

    let cloud = async { panic!("the server was asked") };
    let none = discover_with(true, cloud, async { Vec::new() }).await;
    assert_eq!(none.status.code, "HUE_DISCOVERY_EMPTY");
}

// ── manual IP ────────────────────────────────────────────────────────

#[test]
fn a_manual_ip_that_is_not_an_ipv4_address_is_refused_with_a_hint() {
    let response = verify_hue_bridge_ip_input("999.20.1.300");

    assert_eq!(response.status.code, "HUE_IP_INVALID");
    assert!(response.status.details.is_some());
}
