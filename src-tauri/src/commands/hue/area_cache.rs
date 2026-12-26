//! Process-wide, single-flight cache for the entertainment-area snapshot —
//! removes cross-command polling duplication on the IPC side. See
//! docs/architecture/hue.md.

use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use tokio::sync::Mutex as AsyncMutex;

use super::super::hue_onboarding::{AreaListError, HueEntertainmentArea};

/// Cached result of one `fetch_hue_entertainment_areas` round-trip. Failures
/// are cached too: an unreachable bridge otherwise turns both polling loops
/// into a request storm against a host that is already struggling.
pub(crate) type AreaSnapshot = Result<Vec<HueEntertainmentArea>, AreaListError>;

/// How long a snapshot may be reused — derived from the polling co-firing
/// interval, not tuned. See docs/architecture/hue.md.
pub(crate) const HUE_AREA_CACHE_TTL_MS: u64 = 1_500;

/// Ceiling on distinct `(bridge_ip, username)` slots. One bridge is the norm;
/// the cap only exists so a caller that walks addresses cannot grow the map
/// without bound.
const MAX_SLOTS: usize = 8;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum HueReadFreshness {
    /// Reuse a snapshot younger than the TTL; join an in-flight fetch.
    Cached,
    /// Always perform a real round-trip, without queueing behind a poll.
    Force,
}

struct CacheEntry {
    value: AreaSnapshot,
    /// Time the round-trip was *issued*, not completed — age is measured
    /// conservatively so a slow bridge cannot stretch the effective TTL.
    issued_at: Instant,
    generation: u64,
}

#[derive(Default)]
struct Slot {
    entry: AsyncMutex<Option<CacheEntry>>,
}

static SLOTS: OnceLock<Mutex<HashMap<String, Arc<Slot>>>> = OnceLock::new();
static GENERATION: AtomicU64 = AtomicU64::new(0);

fn lock_slots() -> MutexGuard<'static, HashMap<String, Arc<Slot>>> {
    SLOTS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|poison| {
            log::error!("Hue area cache mutex was poisoned — recovering from poison guard.");
            poison.into_inner()
        })
}

fn cache_key(bridge_ip: &str, username: &str) -> String {
    format!("{bridge_ip}|{username}")
}

fn slot_for(key: &str) -> Arc<Slot> {
    let mut slots = lock_slots();
    if !slots.contains_key(key) && slots.len() >= MAX_SLOTS {
        slots.clear();
    }
    Arc::clone(slots.entry(key.to_string()).or_default())
}

/// Drop every cached snapshot and invalidate any fetch already in flight.
///
/// Must be called by anything that mutates bridge-side entertainment state —
/// the `entertainment_configuration` activate/deactivate PUTs and re-pairing.
/// Clearing the map (rather than only bumping the generation) means a caller
/// arriving after the mutation opens a fresh slot instead of joining the
/// pre-mutation flight and waiting out its timeout.
pub(crate) fn invalidate_hue_area_cache() {
    GENERATION.fetch_add(1, Ordering::AcqRel);
    lock_slots().clear();
}

/// Read the entertainment-area snapshot for `(bridge_ip, username)`,
/// delegating to `fetch` on a miss.
pub(crate) async fn read_area_snapshot<F, Fut>(
    bridge_ip: &str,
    username: &str,
    freshness: HueReadFreshness,
    fetch: F,
) -> AreaSnapshot
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = AreaSnapshot>,
{
    read_area_snapshot_with_ttl(
        bridge_ip,
        username,
        freshness,
        Duration::from_millis(HUE_AREA_CACHE_TTL_MS),
        fetch,
    )
    .await
}

async fn read_area_snapshot_with_ttl<F, Fut>(
    bridge_ip: &str,
    username: &str,
    freshness: HueReadFreshness,
    ttl: Duration,
    fetch: F,
) -> AreaSnapshot
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = AreaSnapshot>,
{
    let key = cache_key(bridge_ip, username);

    if freshness == HueReadFreshness::Force {
        // A forced read must never queue behind an in-flight poll: the shared
        // bridge client's timeout is 5 s and the caller is either a user
        // action or a stream mutation gate.
        let generation = GENERATION.load(Ordering::Acquire);
        let issued_at = Instant::now();
        let value = fetch().await;
        store_forced(&key, &value, issued_at, generation);
        return value;
    }

    let slot = slot_for(&key);
    // Held across the fetch — this *is* the single-flight gate.
    let mut guard = slot.entry.lock().await;
    let generation = GENERATION.load(Ordering::Acquire);

    if let Some(entry) = guard.as_ref() {
        if entry.generation == generation && entry.issued_at.elapsed() < ttl {
            return entry.value.clone();
        }
    }

    let issued_at = Instant::now();
    let value = fetch().await;

    *guard = if GENERATION.load(Ordering::Acquire) == generation {
        Some(CacheEntry {
            value: value.clone(),
            issued_at,
            generation,
        })
    } else {
        // A mutation landed mid-flight: this result describes the bridge as it
        // was *before* the mutation and must not outlive the call that asked
        // for it.
        None
    };

    value
}

/// Best-effort publish of a forced read. Skipped on lock contention (a poll is
/// mid-flight and will publish its own, newer result) and when a mutation has
/// landed since the fetch was issued.
fn store_forced(key: &str, value: &AreaSnapshot, issued_at: Instant, generation: u64) {
    if GENERATION.load(Ordering::Acquire) != generation {
        return;
    }
    let slot = slot_for(key);
    let Ok(mut guard) = slot.entry.try_lock() else {
        return;
    };
    if guard
        .as_ref()
        .is_some_and(|entry| entry.issued_at > issued_at)
    {
        return;
    }
    *guard = Some(CacheEntry {
        value: value.clone(),
        issued_at,
        generation,
    });
}
