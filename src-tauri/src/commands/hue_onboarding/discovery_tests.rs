//! Discovery payload parsing and the manual-IP input check.

use super::discovery::{
    discover_with, merge_discovery_sources, parse_bridge_config_payload, parse_discovery_payload,
    verify_hue_bridge_ip_input, HueBridgeSummary,
};

// ── discovery ────────────────────────────────────────────────────────

/// An empty list is a legitimate answer from the cloud discovery endpoint,
/// not a failure: the manual-IP path is still open, and the code says so.
#[test]
fn an_empty_discovery_list_is_not_reported_as_a_failure() {
    let response = parse_discovery_payload("[]");

    assert_eq!(response.status.code, "HUE_DISCOVERY_EMPTY");
    assert!(response.bridges.is_empty());
}

#[test]
fn a_discovered_bridge_carries_its_ip_into_the_display_name() {
    let response = parse_discovery_payload(
        r#"[{"id":"001788fffe123456","internalipaddress":"192.168.1.50"}]"#,
    );

    assert_eq!(response.status.code, "HUE_DISCOVERY_OK");
    assert_eq!(response.bridges.len(), 1);
    assert_eq!(response.bridges[0].ip, "192.168.1.50");
    assert_eq!(response.bridges[0].id, "001788fffe123456");
    assert!(response.bridges[0].name.contains("192.168.1.50"));
}

#[test]
fn every_discovered_bridge_is_listed_in_the_order_given() {
    let response = parse_discovery_payload(
        r#"[
          {"id":"bridge-1","internalipaddress":"192.168.1.50"},
          {"id":"bridge-2","internalipaddress":"192.168.1.51"}
        ]"#,
    );

    assert_eq!(response.status.code, "HUE_DISCOVERY_OK");
    let found: Vec<_> = response
        .bridges
        .iter()
        .map(|bridge| (bridge.id.as_str(), bridge.ip.as_str()))
        .collect();
    assert_eq!(
        found,
        [("bridge-1", "192.168.1.50"), ("bridge-2", "192.168.1.51")]
    );
}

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

#[test]
fn unparseable_discovery_json_fails_with_the_reason_attached() {
    let response = parse_discovery_payload("<html>gateway timeout</html>");

    assert_eq!(response.status.code, "HUE_DISCOVERY_FAILED");
    assert!(response.status.details.is_some());
}

/// The parser's reason has to reach the user: the merge is what the command
/// returns.
#[test]
fn the_merge_keeps_why_the_cloud_reply_could_not_be_read() {
    let cloud = parse_discovery_payload("<html>gateway timeout</html>");
    let reason = cloud.status.details.clone();

    let merged = merge_discovery_sources(Ok(cloud), Vec::new());

    assert_eq!(merged.status.code, "HUE_DISCOVERY_FAILED");
    assert!(reason.is_some());
    assert_eq!(merged.status.details, reason);
}

// ── manual IP ────────────────────────────────────────────────────────

#[test]
fn a_manual_ip_that_is_not_an_ipv4_address_is_refused_with_a_hint() {
    let response = verify_hue_bridge_ip_input("999.20.1.300");

    assert_eq!(response.status.code, "HUE_IP_INVALID");
    assert!(response.status.details.is_some());
}

/// Any device may answer `/api/config` on plain HTTP with some JSON.
#[test]
fn json_that_names_no_bridge_is_not_a_bridge() {
    for payload in [
        r#"{"name":"Printer"}"#,
        r#"{"name":"Printer","bridgeid":"unknown"}"#,
        r#"{"bridgeid":7}"#,
        "[]",
    ] {
        let response = parse_bridge_config_payload("192.168.1.9", payload, None);

        assert_eq!(response.status.code, "HUE_IP_UNREACHABLE", "{payload}");
        assert!(response.bridge.is_none(), "{payload}");
    }
}

#[test]
fn a_bridge_is_known_by_its_config_or_else_by_its_certificate() {
    let id_of = |payload: &str, answering| {
        parse_bridge_config_payload("192.168.1.9", payload, answering)
            .bridge
            .map(|bridge| bridge.id)
    };

    assert_eq!(
        id_of(r#"{"bridgeid":"001788FFFE7E57B1"}"#, None).as_deref(),
        Some("001788FFFE7E57B1")
    );
    assert_eq!(
        id_of(r#"{"name":"Hue"}"#, Some("001788fffe7e57b1")).as_deref(),
        Some("001788fffe7e57b1")
    );
}
