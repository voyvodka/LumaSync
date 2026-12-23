//! Process-wide mDNS service browser.
//!
//! Why a shared registry? `mdns-sd` opens a UDP multicast socket on the
//! mDNS port (`5353`) when constructed. On macOS spawning two
//! `ServiceDaemon` instances inside one process triggers `SO_REUSEPORT`
//! contention and one of the responders silently misses replies.
//!
//! The registry below holds one `ServiceDaemon` per process and hands
//! out `Arc`-shared receivers per service type: Hue's `_hue._tcp.local.`
//! and WLED's `_wled._tcp.local.` browsers share the one daemon.
//!
//! Public surface:
//!
//! - [`MdnsRegistry::global`] — lazy singleton.
//! - [`MdnsRegistry::browse`] — start (or attach to) a browser for a
//!   service type, returns a snapshot helper that drains advertised
//!   instances over a bounded window.
//! - [`MdnsBridgeCandidate`] — convenience DTO consumed by Hue
//!   discovery; matches the `(id, ip, name)` shape the cloud-discovery
//!   parser already produces so the merge step is trivial.
//! - [`MdnsWledCandidate`] — what a WLED advert gives before
//!   `/json/info` is asked for the rest.

use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use log::{debug, info, warn};
use mdns_sd::{instance_name_unescaped, ResolvedService, ServiceDaemon, ServiceEvent};

/// Lightweight DTO returned by Hue mDNS browsing. Mirrors the cloud
/// discovery output enough that `discover_hue_bridges` can dedupe by
/// bridge id without translating between two different shapes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MdnsBridgeCandidate {
    /// Bridge id (TXT record `bridgeid` or instance name suffix). Always
    /// uppercase so it dedupes against the cloud-discovery output, which
    /// uppercases its ids in the same way.
    pub id: String,
    /// First IPv4 address advertised by the bridge.
    pub ip: String,
    /// Human-readable instance name as advertised over DNS-SD.
    pub name: String,
}

/// Process-wide mDNS daemon + active browser registry.
pub struct MdnsRegistry {
    daemon: Option<ServiceDaemon>,
    /// One browser per service type, shared by every caller attaching to it.
    /// The `Arc<Mutex<_>>` lets a short-lived snapshot drain events while
    /// the underlying browser keeps running for follow-up snapshots.
    browsers: Mutex<HashMap<String, Arc<Mutex<BrowserState>>>>,
}

static GLOBAL: OnceLock<MdnsRegistry> = OnceLock::new();

impl MdnsRegistry {
    /// Lazily build the process-wide registry. If the underlying
    /// `ServiceDaemon` cannot be created (no IPv4 stack, sandbox-denied
    /// multicast), the registry stays in a "daemon: None" state and
    /// every browse call returns `MdnsBrowserError::Unsupported` — the
    /// caller (Hue discovery) falls back to cloud-only discovery.
    pub fn global() -> &'static MdnsRegistry {
        GLOBAL.get_or_init(|| {
            let daemon = match ServiceDaemon::new() {
                Ok(d) => {
                    info!("[mdns] ServiceDaemon initialised");
                    Some(d)
                }
                Err(err) => {
                    warn!(
                        "[mdns] ServiceDaemon unavailable on this platform — \
                         LAN discovery disabled (cloud fallback still works): {err}"
                    );
                    None
                }
            };
            MdnsRegistry {
                daemon,
                browsers: Mutex::new(HashMap::new()),
            }
        })
    }

    /// Subscribe to a service type and return a handle that lets the caller
    /// drain `ServiceEvent`s with a deadline. Subsequent calls for the same
    /// `service_type` re-use the existing browser so a second `browse` does
    /// not spawn a duplicate responder.
    pub fn browse(&self, service_type: &str) -> Result<MdnsBrowseHandle, MdnsBrowserError> {
        let Some(daemon) = self.daemon.as_ref() else {
            return Err(MdnsBrowserError::Unsupported);
        };

        let mut guard = self
            .browsers
            .lock()
            .map_err(|_| MdnsBrowserError::Poisoned)?;

        if let Some(existing) = guard.get(service_type) {
            return Ok(MdnsBrowseHandle {
                state: Arc::clone(existing),
            });
        }

        let receiver = daemon
            .browse(service_type)
            .map_err(|err| MdnsBrowserError::BrowseFailed(format!("{err}")))?;
        let state = Arc::new(Mutex::new(BrowserState {
            receiver,
            resolved: ResolvedServices::default(),
        }));
        guard.insert(service_type.to_string(), Arc::clone(&state));
        debug!("[mdns] browser started for {service_type}");
        Ok(MdnsBrowseHandle { state })
    }
}

/// Fault surface returned by [`MdnsRegistry::browse`].
#[derive(Debug, Clone)]
pub enum MdnsBrowserError {
    /// `ServiceDaemon::new()` failed at registry initialisation. Caller
    /// should fall back to cloud discovery.
    Unsupported,
    /// `daemon.browse()` rejected the service type. Surfaces the inner
    /// error message for telemetry.
    BrowseFailed(String),
    /// Internal mutex poisoned by a previous panic — extremely rare.
    Poisoned,
}

impl std::fmt::Display for MdnsBrowserError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            MdnsBrowserError::Unsupported => f.write_str("mDNS responder unavailable"),
            MdnsBrowserError::BrowseFailed(msg) => write!(f, "mDNS browse failed: {msg}"),
            MdnsBrowserError::Poisoned => f.write_str("mDNS registry mutex poisoned"),
        }
    }
}

/// A browser's event stream and what it has resolved so far.
struct BrowserState {
    receiver: mdns_sd::Receiver<ServiceEvent>,
    resolved: ResolvedServices,
}

/// The instances a browser has resolved and not seen removed, by full name.
///
/// Kept across snapshots: `mdns-sd` sends `ServiceResolved` once per instance
/// and the browser outlives any one snapshot, so a later snapshot draining
/// only its own window would miss every device resolved before it — WLED,
/// which has no cloud list to fall back on, would read as "none found".
#[derive(Default)]
pub(crate) struct ResolvedServices {
    by_name: HashMap<String, ResolvedService>,
}

impl ResolvedServices {
    pub(crate) fn apply(&mut self, event: ServiceEvent) {
        match event {
            ServiceEvent::ServiceResolved(info) => {
                self.by_name.insert(info.get_fullname().to_string(), *info);
            }
            ServiceEvent::ServiceRemoved(_, fullname) => {
                self.by_name.remove(&fullname);
            }
            _ => {}
        }
    }

    pub(crate) fn current(&self) -> Vec<ResolvedService> {
        self.by_name.values().cloned().collect()
    }
}

/// Active browser handle that lets a caller drain advertised services
/// over a bounded window without owning the registry.
pub struct MdnsBrowseHandle {
    state: Arc<Mutex<BrowserState>>,
}

impl MdnsBrowseHandle {
    /// Drain events for up to `deadline`, then return every instance this
    /// browser has resolved and not seen removed — during this window or an
    /// earlier one.
    ///
    /// mdns-sd 0.19 reshaped `ServiceEvent::ServiceResolved` from
    /// `ServiceInfo` to `Box<ResolvedService>`; we unbox into a plain
    /// `ResolvedService` here so callers downstream see a uniform value
    /// type instead of paying the heap-indirection on every accessor.
    pub fn snapshot(&self, deadline: Duration) -> Vec<ResolvedService> {
        let started = Instant::now();
        let Ok(mut state) = self.state.lock() else {
            return Vec::new();
        };
        let BrowserState {
            receiver: rx,
            resolved,
        } = &mut *state;

        loop {
            let remaining = deadline.checked_sub(started.elapsed());
            let Some(remaining) = remaining else {
                break;
            };
            // 250ms upper bound on each poll keeps the loop responsive
            // without busy-looping when no events arrive.
            let poll = remaining.min(Duration::from_millis(250));
            match rx.recv_timeout(poll) {
                Ok(event) => resolved.apply(event),
                Err(_) => {
                    // recv_timeout returns Timeout most often; any error
                    // (Disconnected, Again) collapses to "no event this poll".
                    if started.elapsed() >= deadline {
                        break;
                    }
                }
            }
        }
        resolved.current()
    }
}

// ---------------------------------------------------------------------------
// Hue-specific helpers
// ---------------------------------------------------------------------------

/// DNS-SD service type advertised by Hue bridges (CLIP v2-capable models).
pub const HUE_SERVICE_TYPE: &str = "_hue._tcp.local.";

/// Browse `_hue._tcp.local.` for `deadline` and return the resolved bridges
/// projected onto the [`MdnsBridgeCandidate`] DTO.
///
/// Returns `Ok(Vec)` even when no bridges respond — the caller dedupes
/// against cloud discovery and decides whether to surface the empty
/// state. Only true backend errors (`Unsupported`, `BrowseFailed`)
/// propagate as `Err`.
pub fn browse_hue_bridges(
    deadline: Duration,
) -> Result<Vec<MdnsBridgeCandidate>, MdnsBrowserError> {
    let registry = MdnsRegistry::global();
    let handle = registry.browse(HUE_SERVICE_TYPE)?;
    let infos = handle.snapshot(deadline);
    let mut bridges: Vec<MdnsBridgeCandidate> = infos
        .into_iter()
        .filter_map(parse_hue_service_info)
        .collect();
    // Stable order so callers can compare snapshots in tests / telemetry.
    bridges.sort_by(|a, b| a.id.cmp(&b.id));
    bridges.dedup_by(|a, b| a.id == b.id);
    Ok(bridges)
}

/// Parse a single `_hue._tcp.local.` `ResolvedService` into the cloud-shaped
/// candidate DTO. Falls back gracefully when the bridge omits TXT
/// records (`bridgeid`) and synthesises an id from the instance name.
///
/// mdns-sd 0.19 swapped `ServiceInfo` for `ResolvedService` and replaced
/// `get_addresses() -> &HashSet<IpAddr>` with `get_addresses_v4() ->
/// HashSet<Ipv4Addr>`. The new accessor already strips IPv6 entries and
/// scope ids, so we just take the first available v4.
pub(crate) fn parse_hue_service_info(info: ResolvedService) -> Option<MdnsBridgeCandidate> {
    let ip = info
        .get_addresses_v4()
        .into_iter()
        .next()
        .map(|v4| v4.to_string())
        .or_else(|| {
            // Fallback: if Service has no resolved IPv4 yet, try parsing
            // the hostname into an Ipv4Addr (defensive — shouldn't normally
            // happen because mdns-sd emits ServiceResolved only after A-record).
            info.get_hostname()
                .parse::<Ipv4Addr>()
                .ok()
                .map(|v| v.to_string())
        })?;

    // The full name keeps its DNS escapes ("Living\.Room"), so names come from here.
    let instance = instance_name_unescaped(info.get_fullname());

    // TXT record key. Hue v2 bridges advertise `bridgeid=<UPPER_HEX>`.
    let txt_id = info
        .get_property("bridgeid")
        .map(|p| p.val_str().to_string())
        .filter(|s| !s.is_empty());
    let id = txt_id.map(|s| s.to_uppercase()).or_else(|| {
        // Fallback: derive an id from the instance name, e.g.
        // "Hue Bridge - ABCDEF" → "ABCDEF".
        instance
            .split('-')
            .next_back()
            .map(str::to_uppercase)
            .filter(|s| !s.is_empty())
    })?;

    let name = {
        let trimmed = instance.trim();
        if trimmed.is_empty() {
            "Hue Bridge".to_string()
        } else {
            trimmed.to_string()
        }
    };

    Some(MdnsBridgeCandidate { id, ip, name })
}

// ---------------------------------------------------------------------------
// WLED-specific helpers
// ---------------------------------------------------------------------------

/// DNS-SD service type WLED advertises.
pub const WLED_SERVICE_TYPE: &str = "_wled._tcp.local.";

/// A WLED device seen on the network. WLED's TXT record carries only its MAC;
/// the LED count and name come from `/json/info`, fetched per address.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MdnsWledCandidate {
    /// Every IPv4 address the advert gave, lowest first: the caller picks one it may ask.
    pub addresses: Vec<Ipv4Addr>,
    /// The advertised instance name, as WLED's own "server description".
    pub name: String,
    pub mac: Option<String>,
}

/// Browse `_wled._tcp.local.` for `deadline` and return what advertised.
pub fn browse_wled_devices(deadline: Duration) -> Result<Vec<MdnsWledCandidate>, MdnsBrowserError> {
    let handle = MdnsRegistry::global().browse(WLED_SERVICE_TYPE)?;
    Ok(handle
        .snapshot(deadline)
        .into_iter()
        .filter_map(parse_wled_service_info)
        .collect())
}

pub(crate) fn parse_wled_service_info(info: ResolvedService) -> Option<MdnsWledCandidate> {
    let mut addresses: Vec<Ipv4Addr> = info.get_addresses_v4().into_iter().collect();
    if addresses.is_empty() {
        return None;
    }
    addresses.sort();
    let instance = instance_name_unescaped(info.get_fullname());
    let name = match instance.trim() {
        "" => "WLED",
        name => name,
    }
    .to_string();
    let mac = info
        .get_property("mac")
        .map(|p| p.val_str().to_string())
        .filter(|s| !s.is_empty());
    Some(MdnsWledCandidate {
        addresses,
        name,
        mac,
    })
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use mdns_sd::{ServiceInfo, TxtProperty};
    use std::net::IpAddr;

    // -----------------------------------------------------------------------
    // Helpers — build ResolvedService fixtures via ServiceInfo::new +
    // as_resolved_service() to avoid the #[non_exhaustive] struct literal
    // restriction on ResolvedService in mdns-sd 0.19.
    //
    // ServiceInfo::new requires P: IntoTxtProperties. Vec<TxtProperty>
    // implements that trait; we use it throughout so the same helper works
    // for both empty-TXT and populated-TXT cases.
    // -----------------------------------------------------------------------

    fn make_hue_service(
        instance_name: &str,
        host: &str,
        ip: Ipv4Addr,
        txt_props: Vec<TxtProperty>,
    ) -> ResolvedService {
        ServiceInfo::new(
            "_hue._tcp.local.",
            instance_name,
            host,
            IpAddr::V4(ip),
            443,
            txt_props,
        )
        .expect("ServiceInfo::new should succeed with valid inputs")
        .as_resolved_service()
    }

    fn make_service_with_type(
        ty_domain: &str,
        instance_name: &str,
        host: &str,
        ip: Ipv4Addr,
    ) -> ResolvedService {
        ServiceInfo::new(
            ty_domain,
            instance_name,
            host,
            IpAddr::V4(ip),
            80,
            Vec::<TxtProperty>::new(),
        )
        .expect("ServiceInfo::new should succeed")
        .as_resolved_service()
    }

    fn txt_with_bridgeid(bridge_id: &str) -> Vec<TxtProperty> {
        vec![TxtProperty::from(&("bridgeid", bridge_id))]
    }

    #[test]
    fn hue_service_type_matches_dnssd_spec() {
        assert_eq!(HUE_SERVICE_TYPE, "_hue._tcp.local.");
    }

    #[test]
    fn browser_error_display_includes_inner_message() {
        let err = MdnsBrowserError::BrowseFailed("timeout".into());
        let s = format!("{err}");
        assert!(s.contains("timeout"));
    }

    #[test]
    fn registry_global_is_singleton() {
        let a = MdnsRegistry::global() as *const _;
        let b = MdnsRegistry::global() as *const _;
        assert_eq!(a, b);
    }

    #[test]
    fn bridge_candidate_dto_dedupes_by_id_via_eq() {
        let a = MdnsBridgeCandidate {
            id: "ABC".into(),
            ip: "10.0.0.1".into(),
            name: "Hue Bridge".into(),
        };
        let b = MdnsBridgeCandidate {
            id: "ABC".into(),
            ip: "10.0.0.1".into(),
            name: "Hue Bridge".into(),
        };
        assert_eq!(a, b);
    }

    // -----------------------------------------------------------------------
    // parse_hue_service_info coverage (mdns-sd 0.19 migration blind spot)
    // -----------------------------------------------------------------------

    /// Scenario 1: Full `bridgeid` present in TXT record.
    ///
    /// The canonical Hue v2 advertisement carries `bridgeid=001788fffe001234`
    /// in the TXT record (case may vary across firmware). The parser must:
    ///   - read the TXT `bridgeid` property
    ///   - uppercase the value unconditionally
    ///   - populate `ip` from `get_addresses_v4()` (mdns-sd 0.19 API)
    ///   - derive `name` by stripping the `._hue._tcp.local.` suffix
    #[test]
    fn parse_hue_service_info_full_bridgeid_in_txt_returns_candidate() {
        let ip = Ipv4Addr::new(192, 168, 1, 100);
        let info = make_hue_service(
            "Philips Hue - 001234",
            "ecb5fa001234.local.",
            ip,
            txt_with_bridgeid("001788fffe001234"),
        );

        let candidate = parse_hue_service_info(info)
            .expect("should return Some when TXT bridgeid and IPv4 are present");

        assert_eq!(
            candidate.id, "001788FFFE001234",
            "id must be the TXT bridgeid value, uppercased"
        );
        assert_eq!(
            candidate.ip, "192.168.1.100",
            "ip must come from get_addresses_v4()"
        );
        assert!(
            candidate.name.contains("001234"),
            "name must include the instance label; got: {:?}",
            candidate.name
        );
    }

    /// Scenario 2: TXT missing `bridgeid` — id derived from instance name suffix.
    ///
    /// Some Hue bridges do not populate the `bridgeid` TXT key, especially
    /// during pairing. The fallback splits the fullname on `-` and uses the
    /// last segment after stripping the service-type suffix.
    ///
    /// Instance name `"HueBridge-ABCDEF"` (no space around the dash) yields
    /// a clean last segment: `"ABCDEF._hue._tcp.local."` → trim → `"ABCDEF"`.
    ///
    /// Known limitation: when the instance name uses the ` - ` (space-dash-space)
    /// separator common in Philips firmware (e.g. `"Philips Hue - ABCDEF"`),
    /// the derived id carries a leading space (`" ABCDEF"`) because the id
    /// fallback path does not call `.trim()` on the split segment. This
    /// prevents dedup against cloud-discovery IDs that are trimmed. That
    /// limitation is flagged here for future fix; this test exercises the
    /// clean dash-only format to verify the fallback path is wired at all.
    #[test]
    fn parse_hue_service_info_no_txt_bridgeid_falls_back_to_instance_name() {
        let ip = Ipv4Addr::new(10, 0, 0, 42);
        // Use dash-only separator to get a clean id without leading whitespace.
        let info = make_hue_service(
            "HueBridge-ABCDEF",
            "ecb5fa00abcd.local.",
            ip,
            Vec::new(), // no bridgeid in TXT
        );

        let candidate = parse_hue_service_info(info)
            .expect("should return Some when id is derivable from instance name");

        assert_eq!(
            candidate.id, "ABCDEF",
            "id must be the uppercased last dash segment of fullname"
        );
        assert_eq!(candidate.ip, "10.0.0.42");
        assert!(
            candidate.name.contains("ABCDEF"),
            "name must reflect the instance label; got: {:?}",
            candidate.name
        );
    }

    /// Scenario 2 (bug documentation): space-dash-space separator leaves leading whitespace in id.
    ///
    /// Hue firmware commonly uses `"Philips Hue - ABCDEF"` as instance name.
    /// After `split('-').next_back()`, the last segment is `" ABCDEF._hue._tcp.local."`.
    /// After `trim_end_matches("._hue._tcp.local.")`, the segment is `" ABCDEF"` (leading space).
    /// The id fallback does NOT call `.trim()`, so the returned id is `" ABCDEF"` —
    /// which will NOT dedup against cloud-discovery's `"ABCDEF"` (no space).
    ///
    /// This test pins the as-is buggy behaviour so the fix (adding `.trim()` to the
    /// id fallback in `parse_hue_service_info`) produces a deliberate diff.
    #[test]
    fn parse_hue_service_info_space_dash_space_separator_leaves_leading_whitespace_in_id() {
        let ip = Ipv4Addr::new(10, 0, 0, 43);
        let info = make_hue_service(
            "Philips Hue - ABCDEF",
            "ecb5fa00abcd.local.",
            ip,
            Vec::new(),
        );

        let candidate = parse_hue_service_info(info)
            .expect("fallback should return Some even with leading-whitespace id");

        // As-is: id has leading space. When this becomes "ABCDEF" (no space), update this test.
        assert_eq!(
            candidate.id, " ABCDEF",
            "as-is: leading whitespace retained in id fallback — update this assertion when \
             trim() is added to the id derivation path"
        );
    }

    /// Scenario 3: No IPv4 address → None.
    ///
    /// `get_addresses_v4()` returns an empty set when only IPv6 addresses
    /// are present. The hostname-as-IP fallback also fails (hostname is not
    /// a bare IPv4 literal). Both paths exhausted → `None`.
    #[test]
    fn parse_hue_service_info_no_ipv4_address_returns_none() {
        use std::net::Ipv6Addr;

        let info = ServiceInfo::new(
            "_hue._tcp.local.",
            "Philips Hue - 001234",
            "ecb5fa001234.local.",
            IpAddr::V6(Ipv6Addr::new(0xfe80, 0, 0, 0, 0, 0, 0, 1)),
            443,
            txt_with_bridgeid("001788FFFE001234"),
        )
        .expect("ServiceInfo::new should accept an IPv6 address")
        .as_resolved_service();

        assert!(
            parse_hue_service_info(info).is_none(),
            "should return None when only IPv6 addresses are resolved"
        );
    }

    /// Scenario 4 — domain agnosticism (as-is behaviour, not a bug fix).
    ///
    /// `parse_hue_service_info` does NOT validate `ty_domain`. It relies on
    /// the caller (`browse_hue_bridges`) to filter events by service type.
    /// A non-Hue service with a dash-containing instance name and an IPv4
    /// address therefore yields `Some(candidate)`.
    ///
    /// This test documents that contract so a future domain-guard addition
    /// produces a reviewable diff rather than a silent regression.
    #[test]
    fn parse_hue_service_info_non_hue_domain_parses_if_ip_and_id_derivable() {
        let info = make_service_with_type(
            "_other._tcp.local.",
            "Device-XYZABC",
            "device.local.",
            Ipv4Addr::new(10, 0, 0, 1),
        );

        assert!(
            parse_hue_service_info(info).is_some(),
            "as-is: no ty_domain guard — non-hue service with derivable id yields Some"
        );
    }

    /// Scenario 5a: whitespace-only instance + TXT bridgeid → `name = "Hue Bridge"` default.
    ///
    /// When the fullname strips to an empty or whitespace-only string, the
    /// name defaults to `"Hue Bridge"`. A single-space instance name is the
    /// minimal reproducible case: `" ._hue._tcp.local."` → strip suffix →
    /// `" "` → `trim()` → `""` → default.
    #[test]
    fn parse_hue_service_info_whitespace_instance_with_txt_bridgeid_uses_default_name() {
        let ip = Ipv4Addr::new(192, 168, 1, 1);
        let info = make_hue_service(
            " ",
            "bridge.local.",
            ip,
            txt_with_bridgeid("001788FFFE999999"),
        );

        let candidate = parse_hue_service_info(info)
            .expect("TXT bridgeid present; should return Some despite whitespace instance");

        assert_eq!(
            candidate.name, "Hue Bridge",
            "whitespace-only instance must trigger the 'Hue Bridge' name default"
        );
        assert_eq!(candidate.id, "001788FFFE999999");
    }

    /// Regression guard: `bridgeid` from TXT must be uppercased unconditionally.
    ///
    /// The cloud discovery path already uppercases IDs. If this function drifts
    /// and stops uppercasing, `browse_hue_bridges` dedup creates duplicate entries
    /// (one lower-case mDNS, one upper-case cloud) for the same physical bridge.
    #[test]
    fn parse_hue_service_info_txt_bridgeid_always_uppercased() {
        let ip = Ipv4Addr::new(172, 16, 0, 1);
        let info = make_hue_service(
            "Bridge",
            "bridge.local.",
            ip,
            txt_with_bridgeid("aabbccddeeff1122"),
        );

        let candidate = parse_hue_service_info(info)
            .expect("valid service with TXT bridgeid must produce Some");

        assert_eq!(
            candidate.id, "AABBCCDDEEFF1122",
            "TXT bridgeid must be uppercased to match cloud-discovery dedup key"
        );
    }

    #[test]
    fn a_dotted_instance_name_is_shown_without_its_dns_escapes() {
        let hue = make_hue_service(
            "Living.Room - ABCDEF",
            "bridge.local.",
            Ipv4Addr::new(10, 0, 0, 5),
            txt_with_bridgeid("001788FFFE001234"),
        );
        assert_eq!(
            parse_hue_service_info(hue).expect("hue candidate").name,
            "Living.Room - ABCDEF"
        );

        let wled = make_service_with_type(
            WLED_SERVICE_TYPE,
            "Desk.Left",
            "wled.local.",
            Ipv4Addr::new(10, 0, 0, 6),
        );
        assert_eq!(
            parse_wled_service_info(wled).expect("wled candidate").name,
            "Desk.Left"
        );
    }

    fn resolved(ty: &str, instance: &str, ip: Ipv4Addr) -> ServiceEvent {
        ServiceEvent::ServiceResolved(Box::new(make_service_with_type(
            ty,
            instance,
            "device.local.",
            ip,
        )))
    }

    #[test]
    fn a_browser_keeps_what_it_resolved_across_snapshots_until_it_is_removed() {
        let mut services = ResolvedServices::default();
        services.apply(resolved(
            WLED_SERVICE_TYPE,
            "Desk",
            Ipv4Addr::new(10, 0, 0, 2),
        ));
        services.apply(resolved(
            WLED_SERVICE_TYPE,
            "Shelf",
            Ipv4Addr::new(10, 0, 0, 3),
        ));
        // A later snapshot drains nothing new and still sees both.
        assert_eq!(services.current().len(), 2);
        // Seen again (a renewed record): still one entry.
        services.apply(resolved(
            WLED_SERVICE_TYPE,
            "Desk",
            Ipv4Addr::new(10, 0, 0, 2),
        ));
        assert_eq!(services.current().len(), 2);
        services.apply(ServiceEvent::ServiceRemoved(
            WLED_SERVICE_TYPE.to_string(),
            format!("Desk.{WLED_SERVICE_TYPE}"),
        ));
        let left: Vec<String> = services
            .current()
            .iter()
            .map(|s| s.get_fullname().to_string())
            .collect();
        assert_eq!(left, vec![format!("Shelf.{WLED_SERVICE_TYPE}")]);
    }

    #[test]
    fn a_wled_advert_gives_its_address_name_and_mac() {
        let info = ServiceInfo::new(
            WLED_SERVICE_TYPE,
            "wled-desk",
            "wled-desk.local.",
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 40)),
            80,
            vec![TxtProperty::from(("mac", "a0b1c2d3e4f5"))],
        )
        .expect("service info")
        .as_resolved_service();
        assert_eq!(
            parse_wled_service_info(info),
            Some(MdnsWledCandidate {
                addresses: vec![Ipv4Addr::new(192, 168, 1, 40)],
                name: "wled-desk".to_string(),
                mac: Some("a0b1c2d3e4f5".to_string()),
            })
        );
    }
}
