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
//! - [`MdnsRegistry::listen`] — the same browser for as long as what it returns lives: the last
//!   listener ends it.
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

/// What comes from a browser within this time.
type Events = Box<dyn FnMut(Duration) -> Option<ServiceEvent> + Send>;

/// The mDNS daemon, behind a seam.
trait Browses: Send + Sync {
    fn browse(&self, service_type: &str) -> Result<Events, String>;
    fn stops(&self, service_type: &str);
}

impl Browses for ServiceDaemon {
    fn browse(&self, service_type: &str) -> Result<Events, String> {
        let receiver = ServiceDaemon::browse(self, service_type).map_err(|err| err.to_string())?;
        Ok(Box::new(move |wait| receiver.recv_timeout(wait).ok()))
    }

    fn stops(&self, service_type: &str) {
        if let Err(err) = self.stop_browse(service_type) {
            // The daemon drops a browser whose events nobody takes.
            debug!("[mdns] browser for {service_type} was not stopped: {err}");
        }
    }
}

struct Browser {
    state: Arc<Mutex<BrowserState>>,
    /// How many listen. `None`: somebody browses it by the round and counts on what it has resolved since
    /// the first one, so it stays.
    listeners: Option<usize>,
}

/// Process-wide mDNS daemon + active browser registry.
pub struct MdnsRegistry {
    daemon: Option<Box<dyn Browses>>,
    /// One browser per service type, shared by every caller attaching to it.
    /// The `Arc<Mutex<_>>` lets a short-lived snapshot drain events while
    /// the underlying browser keeps running for follow-up snapshots.
    browsers: Mutex<HashMap<String, Browser>>,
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
            let daemon: Option<Box<dyn Browses>> = match ServiceDaemon::new() {
                Ok(d) => {
                    info!("[mdns] ServiceDaemon initialised");
                    Some(Box::new(d))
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
        self.attach(service_type, |browser| browser.listeners = None)
    }

    /// As [`browse`](Self::browse), and the browser asks the network only until the last of these is
    /// dropped.
    pub(crate) fn listen(
        &'static self,
        service_type: &str,
    ) -> Result<MdnsListening, MdnsBrowserError> {
        let handle = self.attach(service_type, |browser| {
            browser.listeners = browser.listeners.map(|count| count + 1);
        })?;
        Ok(MdnsListening {
            registry: self,
            service_type: service_type.to_string(),
            handle,
        })
    }

    fn attach(
        &self,
        service_type: &str,
        counts: impl FnOnce(&mut Browser),
    ) -> Result<MdnsBrowseHandle, MdnsBrowserError> {
        let Some(daemon) = self.daemon.as_ref() else {
            return Err(MdnsBrowserError::Unsupported);
        };

        let mut guard = self
            .browsers
            .lock()
            .map_err(|_| MdnsBrowserError::Poisoned)?;

        if let Some(existing) = guard.get_mut(service_type) {
            counts(existing);
            return Ok(MdnsBrowseHandle {
                state: Arc::clone(&existing.state),
            });
        }

        let events = daemon
            .browse(service_type)
            .map_err(MdnsBrowserError::BrowseFailed)?;
        let state = Arc::new(Mutex::new(BrowserState {
            events,
            resolved: ResolvedServices::default(),
        }));
        let mut browser = Browser {
            state: Arc::clone(&state),
            listeners: Some(0),
        };
        counts(&mut browser);
        guard.insert(service_type.to_string(), browser);
        debug!("[mdns] browser started for {service_type}");
        Ok(MdnsBrowseHandle { state })
    }

    /// One listener less. The daemon is told under the lock, so that a browser which starts at the same
    /// moment is not the one that ends.
    fn let_go(&self, service_type: &str) {
        let Ok(mut guard) = self.browsers.lock() else {
            return;
        };
        let Some(browser) = guard.get_mut(service_type) else {
            return;
        };
        let Some(listeners) = &mut browser.listeners else {
            return;
        };
        *listeners = listeners.saturating_sub(1);
        if *listeners > 0 {
            return;
        }
        guard.remove(service_type);
        if let Some(daemon) = &self.daemon {
            daemon.stops(service_type);
        }
        debug!("[mdns] browser ended for {service_type}");
    }
}

/// A browser that somebody listens to.
pub(crate) struct MdnsListening {
    registry: &'static MdnsRegistry,
    service_type: String,
    handle: MdnsBrowseHandle,
}

impl Drop for MdnsListening {
    fn drop(&mut self) {
        self.registry.let_go(&self.service_type);
    }
}

/// A device's advert, as a light's driver reads it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct MdnsRecord {
    pub addresses: Vec<Ipv4Addr>,
    /// `name=` and the instance, then the TXT record, one `key=value` a line.
    pub text: String,
}

/// Bytes of [`MdnsRecord::text`]. A light says less than two hundred, and the network says anything.
const LONGEST_RECORD: usize = 1024;

impl MdnsListening {
    /// Listens for `within` and gives every device that is there, not only the new ones.
    pub(crate) fn records(&self, within: Duration) -> Vec<MdnsRecord> {
        let services = self.handle.snapshot(within);
        services.into_iter().filter_map(record_of).collect()
    }
}

fn record_of(info: ResolvedService) -> Option<MdnsRecord> {
    let mut addresses: Vec<Ipv4Addr> = info.get_addresses_v4().into_iter().collect();
    addresses.sort();
    let mut text = String::new();
    let mut says = |key: &str, value: &str| {
        // One value must not pass for two lines.
        let plain = |text: &str| text.replace(char::is_control, " ");
        text.push_str(&format!("{}={}\n", plain(key), plain(value)));
    };
    says("name", &instance_name_unescaped(info.get_fullname()));
    for property in info.get_properties().iter() {
        says(property.key(), property.val_str());
    }
    (!addresses.is_empty() && text.len() <= LONGEST_RECORD)
        .then_some(MdnsRecord { addresses, text })
}

/// Fault surface returned by [`MdnsRegistry::browse`].
#[derive(Debug, Clone, PartialEq, Eq)]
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
    events: Events,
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
        let BrowserState { events, resolved } = &mut *state;

        loop {
            let remaining = deadline.checked_sub(started.elapsed());
            let Some(remaining) = remaining else {
                break;
            };
            // 250ms upper bound on each poll keeps the loop responsive
            // without busy-looping when no events arrive.
            let poll = remaining.min(Duration::from_millis(250));
            match events(poll) {
                Some(event) => resolved.apply(event),
                None => {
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
            .map(|suffix| suffix.trim().to_uppercase())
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

    fn txt_with_bridgeid(bridge_id: &str) -> Vec<TxtProperty> {
        vec![TxtProperty::from(&("bridgeid", bridge_id))]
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
}
