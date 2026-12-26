//! Reconnect monitor + abort guard + active-stream-context plumbing.
//!
//! Carved out of the original `hue_stream_lifecycle.rs`. This module owns:
//!
//! - `StartAbortGuard` — RAII guard that flips the runtime to `Failed` if
//!   `start_hue_stream_on`/`restart_hue_stream_on` exit before the active-stream
//!   context is stored.
//! - `spawn_hue_sender_with` — builds the sender wired to the owner's packet
//!   counter, so telemetry sees the packets it sends.
//! - `store_active_stream_context` — the in-memory writer that hands a
//!   freshly-spawned sender into `HueRuntimeOwner` and resets the
//!   per-session telemetry counters.
//! - `spawn_reconnect_monitor` — the Tokio task that polls a
//!   `ShutdownSignal` and reacts to background sender thread exits with a
//!   bounded retry ladder.
//! - `internal_restart_stream` — the lock-aware restart pipeline used by
//!   the reconnect monitor to bring up a new DTLS session without going
//!   through `restart_hue_stream_on`.
//!
//! The historical 1 s sleep that followed the
//! reconnect-path deactivation has been removed. Both root causes
//! (missing DTLS `close_notify`, double deactivate PUT) are now fixed at
//! the source — the sender thread emits `close_notify` before drop, and
//! `DeactivateToken` guarantees a single PUT regardless of which call
//! site (sender thread / foreground stop / reconnect monitor) wins the
//! race.

use std::collections::HashMap;
use std::sync::atomic::AtomicU32;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use log::info;

use super::super::hue_onboarding::{
    check_hue_stream_readiness_with_freshness, ActiveStreamerView, AreaListError,
    HueStreamReadinessResponse, ACTIVE_STREAMER_REASON,
};
use super::area_cache::HueReadFreshness;
use super::commands::HUE_STOP_TIMEOUT_SECS;
use super::frame::HueAreaChannel;
use super::retry::{next_backoff_ms, register_area_taken_over, register_transient_fault};
use super::sender::{
    apply_channel_placements, build_hue_sender, deactivate_with_token, fetch_area_channels,
    fetch_light_metadata_for_channels, name_fixtures, wait_for_shutdown, DeactivateToken,
    HueLightMetadata, ShutdownSignal, SpawnedHueSender,
};
use super::state_store::{
    acquire_hue_runtime, status_with, HueActiveStreamContext, HueRuntimeActionHint,
    HueRuntimeOwner, HueRuntimeState, HueRuntimeTriggerSource, StartHueStreamRequest,
};
use super::transport::{blocking_client_for_key, blocking_client_with_timeout, trust_for_app_key};

// ---------------------------------------------------------------------------
// Active-stream-context store
// ---------------------------------------------------------------------------

/// Builds a sender for a request; `build_hue_sender` outside tests.
pub(crate) type HueSenderBuild = Arc<
    dyn Fn(
            &StartHueStreamRequest,
            Vec<HueAreaChannel>,
            Arc<HashMap<String, HueLightMetadata>>,
            Arc<AtomicU32>,
        ) -> SpawnedHueSender
        + Send
        + Sync,
>;

/// What a reconnect takes from outside the runtime: the sender it builds.
#[derive(Clone)]
pub(crate) struct ReconnectDeps {
    build: HueSenderBuild,
}

impl ReconnectDeps {
    pub(crate) fn production() -> Self {
        Self {
            build: Arc::new(|request, channels, light_metadata, packet_counter| {
                build_hue_sender(request, channels, light_metadata, packet_counter)
            }),
        }
    }
}

/// Build the sender on a blocking thread — DTLS handshake / HTTP activate
/// create and drop a `reqwest::blocking::Client`, which panics on a Tokio
/// worker. `Err` means the build task panicked.
pub(crate) async fn spawn_hue_sender_with<F>(
    runtime: &Arc<Mutex<HueRuntimeOwner>>,
    build: F,
) -> Result<SpawnedHueSender, tokio::task::JoinError>
where
    F: FnOnce(Arc<AtomicU32>) -> SpawnedHueSender + Send + 'static,
{
    let packet_counter = Arc::clone(&acquire_hue_runtime(runtime).packet_send_count);
    tokio::task::spawn_blocking(move || build(packet_counter)).await
}

/// An area a DTLS session of ours activated, and what giving it back takes.
/// HTTP fallback activates nothing, so it has none.
pub(crate) struct AreaSession {
    bridge_ip: String,
    username: String,
    area_id: String,
    token: Arc<DeactivateToken>,
}

impl AreaSession {
    pub(crate) fn of_stream(stream: &HueActiveStreamContext) -> Option<Self> {
        stream.uses_dtls.then(|| Self {
            bridge_ip: stream.bridge_ip.clone(),
            username: stream.username.clone(),
            area_id: stream.area_id.clone(),
            token: Arc::clone(&stream.deactivate_token),
        })
    }

    fn of_request(request: &StartHueStreamRequest, token: &Arc<DeactivateToken>) -> Self {
        Self {
            bridge_ip: request.bridge_ip.clone(),
            username: request.username.clone(),
            area_id: request.area_id.clone(),
            token: Arc::clone(token),
        }
    }

    /// Somebody's deactivate PUT is on its way or has landed.
    pub(crate) fn deactivate_taken(&self) -> bool {
        self.token.was_acquired()
    }

    /// The single deactivate PUT, a no-op when somebody else has sent it. For
    /// a stop with a deadline: `timeout` bounds the request.
    pub(crate) fn deactivate_within(&self, timeout: Duration) -> Result<(), String> {
        let client = blocking_client_with_timeout(&trust_for_app_key(&self.username), timeout)?;
        self.deactivate_over(&client)
    }

    /// Best effort, on a blocking thread and over the shared client.
    pub(crate) async fn deactivate(self) {
        let _ = tokio::task::spawn_blocking(move || {
            if let Ok(client) = blocking_client_for_key(&self.username) {
                let _ = self.deactivate_over(&client);
            }
        })
        .await;
    }

    fn deactivate_over(&self, client: &reqwest::blocking::Client) -> Result<(), String> {
        deactivate_with_token(
            &self.token,
            client,
            &self.bridge_ip,
            &self.username,
            &self.area_id,
        )
    }
}

/// Store an already-spawned sender into the runtime owner.  This function only
/// touches in-memory fields — no I/O — so it is safe to call under the lock.
pub(crate) fn store_active_stream_context(
    owner: &mut HueRuntimeOwner,
    request: &StartHueStreamRequest,
    channels: Vec<HueAreaChannel>,
    spawned: SpawnedHueSender,
) {
    let SpawnedHueSender {
        color_sender,
        uses_dtls,
        shutdown_signal,
        cipher_name,
        deactivate_token,
    } = spawned;

    owner.set_active_stream(Some(HueActiveStreamContext {
        bridge_ip: request.bridge_ip.clone(),
        username: request.username.clone(),
        area_id: request.area_id.clone(),
        channels,
        color_sender,
        uses_dtls,
        shutdown_signal,
        deactivate_token,
    }));

    // Update telemetry tracking fields.
    owner.stream_started_at = Some(Instant::now());
    owner.reconnect_attempt = 0;
    owner
        .packet_send_count
        .store(0, std::sync::atomic::Ordering::Relaxed);
    owner.packet_rate_sampled_at = Some(Instant::now());
    owner.packet_rate_last_count = 0;
    if uses_dtls {
        owner.dtls_cipher = cipher_name;
        owner.dtls_connected_at = Some(Instant::now());
    }
}

// ---------------------------------------------------------------------------
// RAII abort guard for the start/restart pipelines
// ---------------------------------------------------------------------------

/// RAII guard that resets the Hue runtime to `Failed` if `start_hue_stream_on`
/// exits without successfully completing step 4c.  Call `.disarm()` once
/// `store_active_stream_context` has been called.
pub(crate) struct StartAbortGuard {
    runtime: Arc<Mutex<HueRuntimeOwner>>,
    armed: bool,
}

impl StartAbortGuard {
    pub(crate) fn new(runtime: Arc<Mutex<HueRuntimeOwner>>) -> Self {
        Self {
            runtime,
            armed: true,
        }
    }
    pub(crate) fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for StartAbortGuard {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let mut owner = acquire_hue_runtime(&self.runtime);
        if matches!(
            owner.state,
            HueRuntimeState::Starting | HueRuntimeState::Running
        ) {
            owner.state = HueRuntimeState::Failed;
            owner.set_active_stream(None);
            owner.last_status = status_with(
                HueRuntimeState::Failed,
                "HUE_STREAM_START_ABORTED",
                "Hue stream start was aborted before the stream context could be established.",
                Some("Retry start. If this persists, check bridge connectivity.".to_string()),
                HueRuntimeTriggerSource::System,
            );
            owner.last_status.action_hint = Some(HueRuntimeActionHint::Retry);
        }
    }
}

// ---------------------------------------------------------------------------
// Reconnect-in-progress RAII guard
// ---------------------------------------------------------------------------

/// Clears its session's `HueRuntimeOwner::reconnect_claim` when the monitor
/// leaves its restart critical section, on EVERY exit path (early backoff
/// return, readiness give-up, successful restart, or panic). Pairs with the
/// atomic check-and-set the monitor performs to claim the restart, so a
/// status-poll/monitor race can never leave the claim stuck and block all
/// future self-healing reconnects.
struct ReconnectClaimGuard {
    session: u64,
    runtime: Arc<Mutex<HueRuntimeOwner>>,
}

impl Drop for ReconnectClaimGuard {
    fn drop(&mut self) {
        let mut owner = acquire_hue_runtime(&self.runtime);
        if owner.reconnect_claim == Some(self.session) {
            owner.reconnect_claim = None;
        }
    }
}

/// Outcome of the monitor's atomic restart-claim decision.
#[derive(Debug, PartialEq, Eq)]
enum ReconnectClaim {
    /// The monitor may proceed to restart; `reconnect_claim` was set.
    Proceed,
    /// The monitor must bail without restarting (intentional stop, exhausted
    /// `Failed` runtime, a newer session, or this one's restart in flight).
    Abort,
}

/// Atomic check-and-set that decides whether the reconnect monitor should
/// drive a restart. Performed under the runtime lock so a status-poll/monitor
/// race can never launch two restarts.
///
/// Returns `Abort` (and does NOT set the claim) when:
/// - a user stop is pending or the runtime is `Idle`/`Stopping` (user wins),
/// - the runtime is `Failed` (exhausted budget self-aborts),
/// - a newer session has begun than the `session` the monitor watched,
/// - a restart of this session is already in flight. An older session's claim
///   is no reason: its monitor, asleep in its backoff, will not heal this one.
///
/// Otherwise records the claim and returns `Proceed`. The
/// guard deliberately does NOT treat `state == Reconnecting` as a reason to
/// abort: the status poll marks the runtime `Reconnecting` for the UI without
/// launching a restart, and the monitor must still be able to heal that case.
fn try_claim_reconnect(owner: &mut HueRuntimeOwner, session: u64) -> ReconnectClaim {
    // `is_reconnecting`: another monitor already claimed it (no restart storm).
    if owner.overtaken(session) || owner.is_reconnecting() {
        return ReconnectClaim::Abort;
    }
    owner.reconnect_claim = Some(session);
    ReconnectClaim::Proceed
}

/// Did the dead-sender probe count this death before the monitor claimed it?
/// The probe takes the dead stream down as it counts, and nothing else leaves
/// a `Reconnecting` runtime with no stream while no restart is in flight.
fn the_probe_counted_this_death(owner: &HueRuntimeOwner) -> bool {
    owner.state == HueRuntimeState::Reconnecting && owner.active_stream.is_none()
}

/// How long each blocking chunk of the shutdown wait lasts. Only bounds how
/// often the liveness re-check runs; the condvar still wakes instantly on a
/// real signal.
const MONITOR_WAIT_CHUNK: Duration = Duration::from_secs(5);

/// Outcome of one `internal_restart_stream` attempt.
///
/// The distinction is the point: `Retryable` must re-arm the monitor (a
/// readiness blip that heals on its own used to dead-end self-healing after a
/// single attempt), while `Abandoned` must not (a user stop or a terminal
/// runtime state is a decision, not a failure).
#[derive(Debug)]
enum RestartOutcome {
    /// A fresh sender is running and has armed its own monitor.
    Restarted,
    /// Failed for a reason that may clear; consume another retry-budget slot.
    Retryable(String),
    /// User stop or terminal runtime state — exit without re-arming.
    Abandoned,
    /// Another app streams the area now. Waiting out the budget cannot win it
    /// back, and "retries exhausted" would name the wrong cause.
    TakenOver(String),
}

// ---------------------------------------------------------------------------
// Reconnect monitor (HUE-08) — detects sender thread exit and triggers retry
// ---------------------------------------------------------------------------

/// Spawns a Tokio task that monitors the sender thread's shutdown signal.
/// When the signal fires (sender died), it triggers register_transient_fault
/// and attempts bounded reconnection.
///
/// The monitor exits when:
/// - All retry attempts are exhausted (transitions to Failed)
/// - A successful reconnect occurs (new monitor spawned by restart flow)
/// - User manually stops the stream (user_override_pending = true)
///
/// `deactivate_token` is the watched session's own, for a DTLS session (the
/// only kind that activates the area). The monitor keeps it rather than
/// reading it off `active_stream`, which the dead-sender probe or a failed
/// attempt's first step may already have cleared: until a deactivate PUT for
/// that session has landed, the bridge may still name it the area's streamer.
///
/// `session` is the watched one, named by the caller: a sender can die long
/// after a stop gave up on it, and by then the runtime holds a newer session.
pub(crate) fn spawn_reconnect_monitor(
    session: u64,
    shutdown_signal: ShutdownSignal,
    deactivate_token: Option<Arc<DeactivateToken>>,
    runtime: Arc<Mutex<HueRuntimeOwner>>,
    request: StartHueStreamRequest,
) {
    spawn_reconnect_monitor_with(
        session,
        shutdown_signal,
        deactivate_token,
        runtime,
        request,
        ReconnectDeps::production(),
    );
}

pub(crate) fn spawn_reconnect_monitor_with(
    session: u64,
    shutdown_signal: ShutdownSignal,
    deactivate_token: Option<Arc<DeactivateToken>>,
    runtime: Arc<Mutex<HueRuntimeOwner>>,
    request: StartHueStreamRequest,
    deps: ReconnectDeps,
) {
    tokio::spawn(async move {
        // Block on the condvar the signal was built around instead of polling
        // it five times a second. Chunked so a signal that can never fire
        // cannot pin a blocking-pool thread for the life of the process.
        let signalled = {
            let signal = Arc::clone(&shutdown_signal);
            let probe = Arc::clone(&runtime);
            tokio::task::spawn_blocking(move || loop {
                if wait_for_shutdown(&signal, MONITOR_WAIT_CHUNK) {
                    return true;
                }
                if acquire_hue_runtime(&probe).overtaken(session) {
                    return false;
                }
            })
            .await
        };
        if !matches!(signalled, Ok(true)) {
            return;
        }

        // Sender thread has exited — check if this is an intentional stop and,
        // in the SAME lock acquisition, atomically claim the restart.
        //
        // Why one lock block: the status poll (`refresh_hue_stream_status`) may
        // have already flipped `state` to `Reconnecting` via
        // `register_transient_fault` to surface `TRANSIENT_RETRY_SCHEDULED` to
        // the UI — WITHOUT launching any restart. The old guard returned early
        // on `state == Reconnecting`, which dead-ended the monitor and left the
        // runtime stuck in `Reconnecting` with `active_stream = None` forever.
        // The double-trigger guard is now `reconnect_claim`, set
        // here and cleared by `ReconnectClaimGuard` on every exit path.
        let (_claim_guard, mut death_counted) = {
            let mut owner = acquire_hue_runtime(&runtime);
            match try_claim_reconnect(&mut owner, session) {
                ReconnectClaim::Proceed => (
                    ReconnectClaimGuard {
                        session,
                        runtime: Arc::clone(&runtime),
                    },
                    the_probe_counted_this_death(&owner),
                ),
                ReconnectClaim::Abort => return,
            }
        };

        // Bounded by `register_transient_fault`, which owns the budget and
        // exits the ladder through `Failed`. One death spends one slot.
        let mut fault_detail = "DTLS sender thread exited unexpectedly".to_string();
        loop {
            let backoff_ms = {
                let mut owner = acquire_hue_runtime(&runtime);
                owner.session_reconnect_total += 1;
                if std::mem::take(&mut death_counted) {
                    next_backoff_ms(&owner.retry_policy, owner.reconnect_attempt)
                } else {
                    let result = register_transient_fault(
                        &mut owner,
                        &fault_detail,
                        HueRuntimeTriggerSource::System,
                    );

                    if owner.state == HueRuntimeState::Failed {
                        info!("Reconnect monitor: retry budget exhausted, entering Failed state.");
                        return;
                    }

                    result.status.next_attempt_ms.unwrap_or(400)
                }
            };

            // Wait for backoff.
            info!("Reconnect monitor: waiting {backoff_ms}ms before reconnect attempt.");
            tokio::time::sleep(Duration::from_millis(backoff_ms)).await;

            // Check state again before attempting reconnect.
            if acquire_hue_runtime(&runtime).overtaken(session) {
                return;
            }

            // Attempt restart using internal logic.
            info!("Reconnect monitor: attempting stream restart.");
            let attempt = internal_restart_stream(
                &runtime,
                session,
                &request,
                &deps,
                deactivate_token.as_ref(),
            )
            .await;
            // A failure of this session's is no news about the next one.
            if !matches!(attempt, RestartOutcome::Restarted)
                && acquire_hue_runtime(&runtime).overtaken(session)
            {
                info!("Reconnect monitor: a stop or a newer stream overtook the restart.");
                return;
            }
            match attempt {
                RestartOutcome::Restarted => {
                    let mut owner = acquire_hue_runtime(&runtime);
                    owner.session_reconnect_success += 1;
                    info!("Reconnect monitor: stream restarted successfully.");
                    // New monitor is spawned by the restart flow.
                    return;
                }
                RestartOutcome::Abandoned => {
                    info!("Reconnect monitor: restart abandoned — user stop or terminal state.");
                    return;
                }
                RestartOutcome::Retryable(detail) => {
                    info!("Reconnect monitor: restart attempt failed ({detail}); re-arming.");
                    fault_detail = detail;
                }
                RestartOutcome::TakenOver(detail) => {
                    info!("Reconnect monitor: another app streams the area now; giving up.");
                    let mut owner = acquire_hue_runtime(&runtime);
                    register_area_taken_over(&mut owner, &detail);
                    return;
                }
            }
        }
    });
}

/// Why readiness refused a reconnect. Only the streamer sentinel alone reads
/// as a take-over: an area that also lost its channels would not come back
/// once the other app let go either. And only once our own session has let
/// go: until a deactivate PUT for it has landed, the streamer the bridge names
/// may be that session, which the bridge holds for about ten seconds.
fn restart_refused(
    readiness: &HueStreamReadinessResponse,
    our_session_may_hold_the_area: bool,
) -> RestartOutcome {
    let detail = format!(
        "Readiness check failed during reconnect: {}",
        readiness.status.message
    );
    let reasons = &readiness.readiness.reasons;
    if !our_session_may_hold_the_area && reasons.len() == 1 && reasons[0] == ACTIVE_STREAMER_REASON
    {
        RestartOutcome::TakenOver(detail)
    } else {
        RestartOutcome::Retryable(detail)
    }
}

fn unread_channels(error: AreaListError) -> String {
    match error {
        AreaListError::AuthInvalid => "the bridge refused the key".to_string(),
        AreaListError::Unreachable(message) | AreaListError::Other(message) => message,
    }
}

/// A reconnect a stop overtook after its build: nothing will store or stop
/// its sender, and the build activated the area. Dropping the handle ends the
/// sender, which deactivates the area itself before it signals. Awaited, so
/// `reconnect_claim` clears only once the area is given back — the
/// stop waits on that flag before it restores or switches off the lights.
async fn settle_abandoned_reconnect(spawned: SpawnedHueSender) {
    let SpawnedHueSender {
        color_sender,
        shutdown_signal,
        ..
    } = spawned;
    drop(color_sender);
    let _ = tokio::task::spawn_blocking(move || {
        wait_for_shutdown(&shutdown_signal, Duration::from_secs(HUE_STOP_TIMEOUT_SECS))
    })
    .await;
}

/// Internal stream restart logic for the reconnect monitor.
/// Replicates the core logic of `restart_hue_stream_on` but accepts
/// Arc<Mutex<HueRuntimeOwner>> directly instead of Tauri State<>.
///
/// Fault registration belongs to the caller: this fn reports *why* an attempt
/// ended and the monitor decides whether that spends a retry-budget slot.
async fn internal_restart_stream(
    runtime: &Arc<Mutex<HueRuntimeOwner>>,
    session: u64,
    request: &StartHueStreamRequest,
    deps: &ReconnectDeps,
    session_token: Option<&Arc<DeactivateToken>>,
) -> RestartOutcome {
    // 1. Clear the dead stream, then deactivate its session. The slot is a
    //    newer session's once one has begun.
    {
        let mut owner = acquire_hue_runtime(runtime);
        if owner.overtaken(session) {
            return RestartOutcome::Abandoned;
        }
        owner.set_active_stream(None);
    }

    // Best-effort, dedupe-aware DTLS deactivation outside the lock. If the
    // sender thread's own PUT landed, this call is a fast in-process no-op;
    // if that PUT, or an earlier attempt's, failed, the token was handed
    // back and this one sends it again.
    //
    // The historical 1 s sleep that used to follow this block was a
    // band-aid for the bridge "phantom active streamer" symptom caused by
    // the missing close_notify alert + double-deactivate race. Both root
    // causes are now fixed (sender emits close_notify before drop, and the
    // dedupe token guarantees a single PUT) so the sleep is gone.
    if let Some(token) = session_token {
        AreaSession::of_request(request, token).deactivate().await;
    }
    let our_session_may_hold_the_area = session_token.is_some_and(|token| !token.was_acquired());

    // 2. Readiness check (async, no lock held). Forced: this is the
    // pre-restart gate and the deactivate above just mutated the area.
    let readiness = check_hue_stream_readiness_with_freshness(
        request.bridge_ip.clone(),
        request.username.clone(),
        request.area_id.clone(),
        HueReadFreshness::Force,
        ActiveStreamerView::Foreign,
    )
    .await;
    if !readiness.readiness.ready {
        // Deliberately NOT relaxed for `ACTIVE_STREAMER` the way the health
        // poll is: a busy area may be a foreign client's, and we must not
        // hijack it. Whose it is only decides how the attempt ends.
        return restart_refused(&readiness, our_session_may_hold_the_area);
    }

    // 3. Set state to Starting. A stop reads `Starting` under a claimed
    //    reconnect as "may hold the area" and waits for it (`stop_hue_runtime`).
    {
        let mut owner = acquire_hue_runtime(runtime);
        if owner.overtaken(session) {
            return RestartOutcome::Abandoned;
        }
        owner.state = HueRuntimeState::Starting;
    }

    // 4. Fetch channels. An empty list is a failure too: readiness has just
    //    counted this area's channels.
    let mut channels =
        match fetch_area_channels(&request.bridge_ip, &request.username, &request.area_id).await {
            Ok(channels) if !channels.is_empty() => channels,
            read => {
                if acquire_hue_runtime(runtime).overtaken(session) {
                    return RestartOutcome::Abandoned;
                }
                let why = read.map_or_else(unread_channels, |_| "the area has none".to_string());
                return RestartOutcome::Retryable(format!(
                    "Could not read the area's channels during reconnect: {why}"
                ));
            }
        };
    if let Some(placements) = &request.channel_placements {
        apply_channel_placements(&mut channels, placements);
    }

    // 4b. Pre-fetch per-light gamut metadata. Graceful:
    //     any per-light fetch failure simply omits that light from the cache
    //     so the frame builder treats it as `HueGamutType::Other` (no clip).
    let light_metadata =
        fetch_light_metadata_for_channels(&request.bridge_ip, &request.username, &channels).await;
    name_fixtures(&mut channels, &light_metadata);
    let light_metadata = Arc::new(light_metadata);

    // The build activates the area; a stop that landed during the fetches
    // must not see it activated only to be given back.
    if acquire_hue_runtime(runtime).overtaken(session) {
        return RestartOutcome::Abandoned;
    }

    // 5. Spawn sender (blocking), wired to the owner's packet counter.
    // A panicked spawn must not be stored as a live context: its shutdown
    // signal would never fire and the next monitor would wait on it forever.
    let build = Arc::clone(&deps.build);
    let (req, sender_channels) = (request.clone(), channels.clone());
    let Ok(spawned) = spawn_hue_sender_with(runtime, move |packet_counter| {
        build(&req, sender_channels, light_metadata, packet_counter)
    })
    .await
    else {
        return RestartOutcome::Retryable(
            "Sender spawn task panicked during reconnect".to_string(),
        );
    };
    let shutdown_signal = Arc::clone(&spawned.shutdown_signal);
    let uses_dtls = spawned.uses_dtls;
    let next_token = uses_dtls.then(|| Arc::clone(&spawned.deactivate_token));

    // 6. Store context and spawn new monitor.
    let abandoned = {
        let mut owner = acquire_hue_runtime(runtime);
        if owner.overtaken(session) {
            Some(spawned)
        } else {
            store_active_stream_context(&mut owner, request, channels, spawned);
            owner.state = HueRuntimeState::Running;
            owner.last_status = if uses_dtls {
                status_with(
                    HueRuntimeState::Running,
                    "HUE_STREAM_RUNNING_DTLS",
                    "Hue entertainment stream active via DTLS (reconnected).",
                    None,
                    HueRuntimeTriggerSource::System,
                )
            } else {
                status_with(
                    HueRuntimeState::Running,
                    "HUE_STREAM_RUNNING",
                    "Hue stream running (reconnected).",
                    None,
                    HueRuntimeTriggerSource::System,
                )
            };
            None
        }
    };
    if let Some(spawned) = abandoned {
        settle_abandoned_reconnect(spawned).await;
        return RestartOutcome::Abandoned;
    }

    // Spawn new monitor for the new connection.
    spawn_reconnect_monitor_with(
        session,
        shutdown_signal,
        next_token,
        Arc::clone(runtime),
        request.clone(),
        deps.clone(),
    );

    RestartOutcome::Restarted
}

#[cfg(test)]
mod tests {
    use super::*;

    use super::super::retry::start_with_evidence;
    use super::super::state_store::test_helpers::{
        readiness, session_of, stream_request, strict_gate_ready,
    };
    use super::super::state_store::HueRuntimeStateStore;

    fn test_request() -> StartHueStreamRequest {
        StartHueStreamRequest {
            username: "hue-user".to_string(),
            trigger_source: Some(HueRuntimeTriggerSource::ModeControl),
            ..stream_request("192.168.1.2", "living-room")
        }
    }

    fn not_ready(code: &str, reasons: &[&str]) -> HueStreamReadinessResponse {
        readiness(code, false, reasons)
    }

    #[test]
    fn a_reconnect_refused_only_by_another_streamer_is_a_take_over() {
        let taken = restart_refused(
            &not_ready("HUE_STREAM_NOT_READY", &[ACTIVE_STREAMER_REASON]),
            false,
        );
        assert!(matches!(taken, RestartOutcome::TakenOver(_)), "{taken:?}");

        let ours = restart_refused(
            &not_ready("HUE_STREAM_NOT_READY", &[ACTIVE_STREAMER_REASON]),
            true,
        );
        assert!(matches!(ours, RestartOutcome::Retryable(_)), "{ours:?}");

        let emptied = restart_refused(
            &not_ready(
                "HUE_STREAM_NOT_READY",
                &[ACTIVE_STREAMER_REASON, "no channels"],
            ),
            false,
        );
        assert!(
            matches!(emptied, RestartOutcome::Retryable(_)),
            "{emptied:?}"
        );

        let silent = restart_refused(
            &not_ready("HUE_STREAM_READINESS_FAILED", &["no answer"]),
            false,
        );
        assert!(matches!(silent, RestartOutcome::Retryable(_)), "{silent:?}");
    }

    /// Must-preserve (b): a user stop (`user_override_pending`) must win —
    /// the monitor must abort and never claim a restart.
    #[test]
    fn user_stop_wins_over_reconnect_claim() {
        let mut owner = HueRuntimeOwner::default();
        let _ = start_with_evidence(
            &mut owner,
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );
        owner.user_override_pending = true;
        owner.state = HueRuntimeState::Stopping;

        let session = owner.sessions;
        assert_eq!(
            try_claim_reconnect(&mut owner, session),
            ReconnectClaim::Abort
        );
        assert!(owner.reconnect_claim.is_none());
    }

    /// A reconnect deactivates the area like a stop does, but Hue output has
    /// not ended: it must neither put the lights back nor read them again (they
    /// show our stream, or the bridge's "restored but on" state, by now).
    /// Readiness refuses the loopback bridge, so the attempt ends Retryable
    /// right after the part of the reconnect that looks like a stop.
    #[tokio::test]
    async fn a_reconnect_neither_restores_nor_resnapshots_the_lights() {
        use super::super::light_restore::{
            HueLightRestore, HueLightSnapshot, HueLightState, RestorePace,
        };
        use super::super::state_store::test_helpers::dummy_active_stream_context;
        use super::super::test_bridge::{light_json, FakeHue, Reply};

        let hue = FakeHue::start(
            &[("living-room", &["light-1"])],
            &[("light-1", light_json(true, 100.0, None, (0.6, 0.3)))],
            |_| Reply::ok(),
        );
        let mut request = test_request();
        request.bridge_ip = hue.bridge.authority.clone();

        let store = HueRuntimeStateStore::default();
        let runtime = store.runtime_arc();
        let token = {
            let mut owner = acquire_hue_runtime(&runtime);
            let _ = start_with_evidence(
                &mut owner,
                &strict_gate_ready(),
                HueRuntimeTriggerSource::ModeControl,
            );
            let mut context = dummy_active_stream_context();
            context.bridge_ip = request.bridge_ip.clone();
            context.area_id = request.area_id.clone();
            context.uses_dtls = true;
            let token = Arc::clone(&context.deactivate_token);
            owner.active_stream = Some(context);
            owner.light_restore = Some(HueLightRestore {
                bridge_ip: request.bridge_ip.clone(),
                username: request.username.clone(),
                area_id: request.area_id.clone(),
                lights: vec![HueLightSnapshot {
                    light_id: "light-1".to_string(),
                    state: HueLightState {
                        on: false,
                        brightness: Some(30.0),
                        color: None,
                    },
                }],
                pace: RestorePace::default(),
            });
            token
        };

        let outcome = internal_restart_stream(
            &runtime,
            session_of(&runtime),
            &request,
            &ReconnectDeps::production(),
            Some(&token),
        )
        .await;

        assert!(
            matches!(outcome, RestartOutcome::Retryable(_)),
            "{outcome:?}"
        );
        let requests = hue.bridge.requests();
        assert_eq!(requests.len(), 1, "{requests:?}");
        assert_eq!(requests[0].method, "PUT");
        assert!(requests[0]
            .path
            .ends_with("/entertainment_configuration/living-room"));
        let owner = acquire_hue_runtime(&runtime);
        let held = owner.light_restore.as_ref().expect("snapshot survives");
        assert!(!held.lights[0].state.on);
    }
}
