//! Tauri command surface for the Hue entertainment runtime.
//!
//! Carved out of the original `hue_stream_lifecycle.rs`. This module owns
//! the `#[tauri::command]` entry points `get_hue_stream_status`,
//! `get_hue_area_channels` and `simulate_hue_fault`, and the bodies the
//! lighting transaction's Hue driver starts, restarts and stops with
//! (`start_hue_stream_on`, `restart_hue_stream_on`, `stop_hue_stream_on`).
//! All call sites use the data plane and runtime state machine that now
//! live in sibling submodules `frame`, `dtls`, `sender`, `state_store`,
//! `retry`, and `reconnect`.
//!
//! `lib.rs` registers these commands from `commands::hue::commands` directly.

use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::AtomicU32;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use log::{error, info, warn};
use serde::{Deserialize, Serialize};
use tauri::State;

use super::super::hue_onboarding::{
    check_hue_stream_readiness_with_freshness, ActiveStreamerView, AreaListError,
    HueStreamReadinessResponse, ACTIVE_STREAMER_REASON,
};
use super::super::status::CommandStatus;
use super::area_cache::HueReadFreshness;
use super::credential_store::effective_hue_app_key;
use super::frame::{HueAreaChannel, HueAreaChannelInfo};
use super::light_restore::{
    adopt_light_snapshot, restore_lights, switch_on_lights, take_light_restore_for_abandoned_start,
    take_light_restore_for_other_area, HueLightRestore, HueLightsAfterStop,
};
use super::reconnect::{
    spawn_hue_sender_with, spawn_reconnect_monitor, store_active_stream_context, AreaSession,
    StartAbortGuard,
};
use super::retry::{
    block_start, mark_stopped, register_auth_invalid, register_transient_fault,
    start_with_evidence, status_refresh_with_evidence,
};
#[cfg(debug_assertions)]
use super::sender::signal_shutdown_complete;
use super::sender::{
    apply_channel_placements, build_hue_sender, fetch_area_channels, fetch_lights_for_channels,
    is_shutdown_signaled, name_fixtures, wait_for_shutdown, HueLightFetch, HueLightMetadata,
    ShutdownSignal, SpawnedHueSender,
};
use super::state_store::{
    acquire_hue_runtime, channels_to_info_via_owner, make_result, status_with,
    HueRuntimeActionHint, HueRuntimeCommandResult, HueRuntimeGateEvidence, HueRuntimeOwner,
    HueRuntimeState, HueRuntimeStateStore, HueRuntimeTriggerSource, StartHueStreamRequest,
};
use super::transport::{is_valid_bridge_addr, HUE_HTTP_TIMEOUT_MS};

// ---------------------------------------------------------------------------
// Tauri-command-only constants
// ---------------------------------------------------------------------------

/// Maximum time (in seconds) to wait for the sender thread to shut down
/// before reporting a partial-stop timeout.
pub(crate) const HUE_STOP_TIMEOUT_SECS: u64 = 3;

/// A stop with a deadline aims every wait at this much before it: a request
/// timed out on the deadline itself still has to unwind, and the call
/// returned past it. docs/architecture/hue.md ("Quit").
const HUE_STOP_DEADLINE_RESERVE: Duration = Duration::from_millis(100);

/// Below this much time left the deactivate is not sent: it could not land.
const HUE_STOP_MIN_REQUEST_WINDOW: Duration = Duration::from_millis(50);

// Every `Result` below is structural, never a throwing surface — coded failures
// ride the status object. Tauri *requires* it of an `async` command taking a
// reference: dropping it fails the `AsyncCommandMustReturnResult` bound.

// ---------------------------------------------------------------------------
// Tauri command: list channel metadata for the selected entertainment area
// ---------------------------------------------------------------------------

/// Response for `get_hue_area_channels` — status plus the resolved channels.
/// `channels` is empty on every failure arm; `status.code` is the discriminator.
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HueAreaChannelListResponse {
    pub status: CommandStatus,
    pub channels: Vec<HueAreaChannelInfo>,
}

/// Sole constructor for this command's status, so the contract verifier can
/// harvest the emitted code set from one call shape.
fn area_channels_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus {
        code: code.to_string(),
        message: message.to_string(),
        details,
    }
}

/// Return channel metadata for the selected Hue entertainment area.
/// Prefers the channels already resolved by the active runtime stream to avoid
/// a redundant bridge round-trip (and race with `start_hue_stream_on`). Falls back
/// to a live bridge fetch only when the runtime has no matching data.
#[tauri::command]
pub async fn get_hue_area_channels(
    bridge_ip: String,
    username: String,
    area_id: String,
    runtime_state: State<'_, HueRuntimeStateStore>,
) -> Result<HueAreaChannelListResponse, String> {
    if !is_valid_bridge_addr(&bridge_ip) {
        return Ok(HueAreaChannelListResponse {
            status: area_channels_status(
                "HUE_AREA_CHANNELS_FAILED",
                "Could not load Hue entertainment channels for the selected area.",
                Some(format!(
                    "`{bridge_ip}` is not a local-network bridge address."
                )),
            ),
            channels: Vec::new(),
        });
    }
    // Fast path: reuse channels already resolved by the running stream (brief lock, no I/O).
    if let Some(channels) = channels_to_info_via_owner(&runtime_state, &area_id) {
        return Ok(ok_or_empty(channels));
    }
    // Slow path: fetch directly from bridge (no lock held). An empty `username`
    // means "resolve from the OS keychain".
    let username = effective_hue_app_key(&username);
    Ok(
        match fetch_area_channels(&bridge_ip, &username, &area_id).await {
            Ok(channels) => ok_or_empty(super::frame::channels_to_info(&channels)),
            Err(AreaListError::AuthInvalid) => {
                warn!("Hue area channel fetch rejected with 403 type=1 — re-pair required");
                HueAreaChannelListResponse {
                    status: area_channels_status(
                        "AUTH_INVALID_RE_PAIR_REQUIRED",
                        "Hue bridge rejected our credentials. Re-pair the bridge to continue.",
                        Some("Bridge returned HTTP 403 with unauthorized-user error.".to_string()),
                    ),
                    channels: Vec::new(),
                }
            }
            // Empty `channels` here is not "there are none" — the caller is
            // required to keep the list it already had. See `HUE_AREA_CHANNELS_STATUS`.
            Err(AreaListError::Unreachable(message)) => {
                warn!("Hue bridge unreachable while loading channels for {area_id}: {message}");
                HueAreaChannelListResponse {
                    status: area_channels_status(
                        "HUE_AREA_CHANNELS_UNREACHABLE",
                        "Could not reach the Hue bridge. Showing the last known channels.",
                        Some(message),
                    ),
                    channels: Vec::new(),
                }
            }
            Err(AreaListError::Other(message)) => {
                warn!("Failed to load Hue area channels for {area_id}: {message}");
                HueAreaChannelListResponse {
                    status: area_channels_status(
                        "HUE_AREA_CHANNELS_FAILED",
                        "Could not load Hue entertainment channels for the selected area.",
                        Some(message),
                    ),
                    channels: Vec::new(),
                }
            }
        },
    )
}

fn ok_or_empty(channels: Vec<HueAreaChannelInfo>) -> HueAreaChannelListResponse {
    if channels.is_empty() {
        return HueAreaChannelListResponse {
            status: area_channels_status(
                "HUE_AREA_CHANNELS_EMPTY",
                "The selected Hue entertainment area has no channels.",
                Some(
                    "Add lights to the Entertainment Area in the Hue app, then refresh."
                        .to_string(),
                ),
            ),
            channels,
        };
    }
    HueAreaChannelListResponse {
        status: area_channels_status("HUE_AREA_CHANNELS_OK", "Hue area channels loaded.", None),
        channels,
    }
}

/// Readiness answered with a refusal of our key — the re-pair evidence.
fn is_auth_rejection(readiness_code: &str) -> bool {
    readiness_code.starts_with("AUTH_INVALID_") || readiness_code == "HUE_CREDENTIAL_INVALID"
}

/// Wire tokens for why readiness said no; see `readiness_blockers` on the evidence.
fn readiness_blockers(readiness: &HueStreamReadinessResponse) -> Vec<String> {
    if readiness.readiness.ready {
        return Vec::new();
    }
    let mut blockers = vec![readiness.status.code.clone()];
    if readiness
        .readiness
        .reasons
        .iter()
        .any(|reason| reason == ACTIVE_STREAMER_REASON)
    {
        blockers.push(ACTIVE_STREAMER_REASON.to_string());
    }
    blockers
}

/// Gate evidence for `start_hue_stream_on` and `restart_hue_stream_on`, shared so
/// the two cannot drift apart.
fn start_gate_evidence(
    request: &StartHueStreamRequest,
    readiness: &HueStreamReadinessResponse,
) -> HueRuntimeGateEvidence {
    HueRuntimeGateEvidence {
        bridge_configured: !request.bridge_ip.trim().is_empty(),
        credentials_valid: !request.username.trim().is_empty(),
        area_selected: !request.area_id.trim().is_empty(),
        readiness_current: readiness.status.code != "HUE_STREAM_READINESS_FAILED",
        ready: readiness.readiness.ready,
        auth_invalid_evidence: is_auth_rejection(&readiness.status.code),
        readiness_blockers: readiness_blockers(readiness),
    }
}

/// The start gate's readiness read. Forced: it gates a start, so it must not
/// run off a snapshot taken before whatever the user did to get here.
async fn start_readiness(request: StartHueStreamRequest) -> HueStreamReadinessResponse {
    check_hue_stream_readiness_with_freshness(
        request.bridge_ip,
        request.username,
        request.area_id,
        HueReadFreshness::Force,
        ActiveStreamerView::Foreign,
    )
    .await
}

/// Asked between the steps of a start: the app quits, or a newer request runs
/// without Hue. Each step can wait seconds on the bridge.
pub(crate) type GiveUp = Arc<dyn Fn() -> bool + Send + Sync>;

/// Start the Hue entertainment stream for the request's bridge and area: read
/// readiness, spawn the DTLS or HTTP sender, store the stream. `give_up` is
/// read before each of those and never after the stream is stored, which the
/// stop that follows takes down: a start the quit overtook must not open a
/// stream the quit's Hue step already passed.
pub(crate) async fn start_hue_stream_on(
    runtime_state: &HueRuntimeStateStore,
    mut request: StartHueStreamRequest,
    give_up: &GiveUp,
) -> HueRuntimeCommandResult {
    let _wake = super::health::WakeOnDrop;
    // MUST precede the readiness call and the `credentials_valid` evidence —
    // every downstream reader, including the stored `ActiveHueStream`, takes
    // the key from this one field. See docs/architecture/hue.md.
    request.username = effective_hue_app_key(&request.username);

    // A stop still restoring lights leaves the runtime `Idle`; reading the
    // area now would snapshot a half-restored state.
    runtime_state.wait_for_stop_to_settle().await;

    let stops_before = acquire_hue_runtime(&runtime_state.runtime).stops;
    let readiness = start_readiness(request.clone());
    let build = production_sender(&request);
    open_stream(
        runtime_state,
        &request,
        BringUpKind::Start,
        stops_before,
        give_up,
        readiness,
        build,
    )
    .await
}

/// The gate and the bring-up of `start_hue_stream_on` and `restart_hue_stream_on`.
/// `stops_before` is the runtime's stop count when this start was let in: one
/// that has landed since is the newer decision, and `start_with_evidence`
/// would forget it. `readiness` is polled here, with no lock held; a test
/// hands in its own answer.
pub(super) async fn open_stream<R, B>(
    runtime_state: &HueRuntimeStateStore,
    request: &StartHueStreamRequest,
    kind: BringUpKind,
    stops_before: u64,
    give_up: &GiveUp,
    readiness: R,
    build: B,
) -> HueRuntimeCommandResult
where
    R: Future<Output = HueStreamReadinessResponse>,
    B: FnOnce(
            Vec<HueAreaChannel>,
            Arc<HashMap<String, HueLightMetadata>>,
            Arc<AtomicU32>,
        ) -> SpawnedHueSender
        + Send
        + 'static,
{
    let _opening = runtime_state.open_area(&request.area_id).await;
    if give_up() {
        return make_result(&acquire_hue_runtime(&runtime_state.runtime));
    }
    let gate = start_gate_evidence(request, &readiness.await);

    let (result, session) = {
        let mut owner = acquire_hue_runtime(&runtime_state.runtime);
        if give_up() || owner.stops != stops_before {
            return make_result(&owner);
        }
        let result = start_with_evidence(&mut owner, &gate, kind.trigger(request));
        // If the stream was already active (NOOP), return early without re-fetching
        // channels. Re-fetching while the stream is live can fail and would overwrite
        // the working channel/sender state with empty data, breaking solid color.
        if result.status.code == "HUE_START_NOOP_ALREADY_ACTIVE" {
            return result;
        }
        if result.active {
            owner.session_area = Some(request.area_id.clone());
        }
        (result, owner.sessions)
    }; // lock released before async I/O

    let runtime = runtime_state.runtime_arc();
    bring_up_stream(&runtime, session, request, result, kind, give_up, build).await
}

/// Which command is bringing a stream up.
#[derive(Clone, Copy)]
pub(super) enum BringUpKind {
    Start,
    Restart,
}

impl BringUpKind {
    fn trigger(self, request: &StartHueStreamRequest) -> HueRuntimeTriggerSource {
        request.trigger_source.clone().unwrap_or(match self {
            Self::Start => HueRuntimeTriggerSource::ModeControl,
            Self::Restart => HueRuntimeTriggerSource::DeviceSurface,
        })
    }
}

/// `build_hue_sender` for this request, in the shape `bring_up_stream` takes.
fn production_sender(
    request: &StartHueStreamRequest,
) -> impl FnOnce(
    Vec<HueAreaChannel>,
    Arc<HashMap<String, HueLightMetadata>>,
    Arc<AtomicU32>,
) -> SpawnedHueSender
       + Send
       + 'static {
    let request = request.clone();
    move |channels, light_metadata, packet_counter| {
        build_hue_sender(&request, channels, light_metadata, packet_counter)
    }
}

/// Everything after the start gate, shared by `start_hue_stream_on` and
/// `restart_hue_stream_on`, for the session that gate began. `build` spawns the
/// sender; it is a parameter so a test can drive this whole path against a
/// local bridge without a DTLS peer or the OS keychain.
async fn bring_up_stream<B>(
    runtime: &Arc<Mutex<HueRuntimeOwner>>,
    session: u64,
    request: &StartHueStreamRequest,
    result: HueRuntimeCommandResult,
    kind: BringUpKind,
    give_up: &GiveUp,
    build: B,
) -> HueRuntimeCommandResult
where
    B: FnOnce(
            Vec<HueAreaChannel>,
            Arc<HashMap<String, HueLightMetadata>>,
            Arc<AtomicU32>,
        ) -> SpawnedHueSender
        + Send
        + 'static,
{
    // Abort guard: if we exit before step 4c stores the context, roll back to Failed.
    let mut abort_guard = StartAbortGuard::new(Arc::clone(runtime));

    // A snapshot held for another bridge or area belongs to a session that
    // ended without a stop. Its lights go back before this area is read, so a
    // light in both areas is snapshotted in its real state.
    if result.active {
        let other = take_light_restore_for_other_area(
            &mut acquire_hue_runtime(runtime),
            &request.bridge_ip,
            &request.area_id,
        );
        if let Some(other) = other {
            // Nothing of this start is on the bridge yet, so nothing to
            // paint under: `Starting` here is this start's own state.
            let _ = tokio::task::spawn_blocking(move || {
                restore_lights(&other, Instant::now() + other.pace.budget, &|| false)
            })
            .await;
        }
        // The same for a snapshot from before the area's lights were changed: they are read anew below.
        // It stays held meanwhile, for a stop that overtakes this start.
        let outdated = {
            let owner = acquire_hue_runtime(runtime);
            let held = owner.light_restore.clone();
            held.filter(|_| owner.restore_is_outdated)
        };
        if let Some(outdated) = outdated {
            let (probe, give_up) = (Arc::clone(runtime), Arc::clone(give_up));
            let _ = tokio::task::spawn_blocking(move || {
                restore_lights(&outdated, Instant::now() + outdated.pace.budget, &|| {
                    give_up() || acquire_hue_runtime(&probe).overtaken(session)
                })
            })
            .await;
        }
    }

    // 3. Async channel fetch -- no lock held.
    let fetched = if result.active {
        fetch_area_channels(&request.bridge_ip, &request.username, &request.area_id).await
    } else {
        Ok(Vec::new())
    };

    // 4a. Lock briefly for the race-condition guard, and to refuse a start
    //     whose channels could not be read.
    let mut channels = {
        let mut owner = acquire_hue_runtime(runtime);
        if owner.overtaken(session) {
            abort_guard.disarm();
            return make_result(&owner);
        }
        if result.active && give_up() {
            abort_guard.disarm();
            return leave_to_the_next_stop(&mut owner, None, kind.trigger(request));
        }
        match fetched {
            Ok(channels) => channels,
            Err(error) => {
                abort_guard.disarm();
                return refuse_unread_channels(&mut owner, error, result.status.trigger_source);
            }
        }
    }; // lock released before blocking I/O
    if let Some(placements) = &request.channel_placements {
        apply_channel_placements(&mut channels, placements);
    }
    let has_no_lights = result.active && channels.is_empty();

    // 4a-bis. Pre-fetch per-light gamut metadata, and the
    //         lights' state from the same GETs. The sender activates the area
    //         next, so this is the last read before we touch the lights: the
    //         restore's snapshot point. Graceful: failures fall back to
    //         `HueGamutType::Other` (no clip) and to not restoring that light.
    let lights = if result.active {
        fetch_lights_for_channels(&request.bridge_ip, &request.username, &channels).await
    } else {
        HueLightFetch::default()
    };
    name_fixtures(&mut channels, &lights.metadata);
    let light_metadata = Arc::new(lights.metadata);
    let captured = HueLightRestore {
        bridge_ip: request.bridge_ip.clone(),
        username: request.username.clone(),
        area_id: request.area_id.clone(),
        lights: lights.states,
        pace: acquire_hue_runtime(runtime).restore_pace,
    };

    // 4a-ter. Switch on the lights that read off (after Off, every one of them)
    //         while the area is not yet ours: the bridge is not documented to
    //         do it for a stream. `captured` keeps them "off", so the session's
    //         restore puts them back off. See docs/architecture/hue.md.
    if result.active && !give_up() {
        let switch_on = captured.off_lights_switched_on();
        if !switch_on.lights.is_empty() {
            let probe = Arc::clone(runtime);
            let give_up = Arc::clone(give_up);
            let _ = tokio::task::spawn_blocking(move || {
                switch_on_lights(
                    &switch_on,
                    Instant::now() + switch_on.pace.switch_on,
                    &|| give_up() || acquire_hue_runtime(&probe).overtaken(session),
                )
            })
            .await;
        }
    }

    // The build activates the area and can sit out the whole handshake.
    if result.active {
        let stopped = {
            let mut owner = acquire_hue_runtime(runtime);
            if owner.overtaken(session) {
                Some(make_result(&owner))
            } else if give_up() {
                abort_guard.disarm();
                return leave_to_the_next_stop(&mut owner, Some(captured), kind.trigger(request));
            } else {
                None
            }
        };
        if let Some(result) = stopped {
            abort_guard.disarm();
            switch_off_again(runtime, captured).await;
            return result;
        }
    }

    // 4b. Spawn the sender, wired to the owner's packet counter.
    let spawned = if result.active {
        let sender_channels = channels.clone();
        spawn_hue_sender_with(runtime, move |packet_counter| {
            build(sender_channels, light_metadata, packet_counter)
        })
        .await
        .unwrap_or_else(|_join_err| {
            error!("build_hue_sender task panicked, using no-op sender.");
            SpawnedHueSender::inert()
        })
    } else {
        SpawnedHueSender::inert()
    };

    // 4c. Re-acquire lock to store the spawned sender context.
    let stored = {
        let mut owner = acquire_hue_runtime(runtime);

        // Second race-condition guard: a stop may have arrived while we were
        // spawning the sender.
        if owner.overtaken(session) {
            abort_guard.disarm();
            // That stop found no context to deactivate and no snapshot to
            // restore; the sender may already have taken the area. Settled
            // below, once the lock is released.
            let result = make_result(&owner);
            let restore = take_light_restore_for_abandoned_start(&mut owner, captured);
            Err((result, spawned, restore))
        } else {
            store_active_stream_context(&mut owner, request, channels, spawned);
            adopt_light_snapshot(&mut owner, captured);
            abort_guard.disarm();

            if has_no_lights {
                owner.last_status = match kind {
                    BringUpKind::Start => status_with(
                        HueRuntimeState::Running,
                        "HUE_STREAM_RUNNING_NO_LIGHTS",
                        "Hue runtime started but no color-addressable lights were resolved for the selected area.",
                        Some("Revalidate area members and restart Hue runtime.".to_string()),
                        HueRuntimeTriggerSource::System,
                    ),
                    BringUpKind::Restart => status_with(
                        HueRuntimeState::Running,
                        "HUE_STREAM_RUNNING_NO_LIGHTS",
                        "Hue runtime restarted but no color-addressable lights were resolved for the selected area.",
                        Some("Revalidate area members and retry.".to_string()),
                        HueRuntimeTriggerSource::System,
                    ),
                };
                owner.last_status.action_hint = Some(HueRuntimeActionHint::Revalidate);
                return make_result(&owner);
            }

            // If DTLS was established, update the status to indicate entertainment streaming.
            if let Some(stream) = owner.active_stream.as_ref() {
                if stream.uses_dtls {
                    owner.last_status = status_with(
                        HueRuntimeState::Running,
                        "HUE_STREAM_RUNNING_DTLS",
                        "Hue entertainment stream active via DTLS.",
                        None,
                        HueRuntimeTriggerSource::System,
                    );
                }
            }

            Ok(make_result(&owner))
        }
    };
    let final_result = match stored {
        Ok(result) => result,
        Err((result, spawned, restore)) => {
            settle_abandoned_start(runtime, spawned, restore).await;
            return result;
        }
    };

    // Spawn reconnect monitor to detect sender thread exit and trigger bounded retry.
    {
        let owner = acquire_hue_runtime(runtime);
        if let Some(ref stream) = owner.active_stream {
            spawn_reconnect_monitor(
                session,
                Arc::clone(&stream.shutdown_signal),
                stream
                    .uses_dtls
                    .then(|| Arc::clone(&stream.deactivate_token)),
                Arc::clone(runtime),
                request.clone(),
            );
        }
    }

    final_result
}

/// A start that gave up, with the stop that made it do so still to come. The
/// lights it read, some of them switched on by now, are held for that stop: it
/// alone knows whether they go back or off.
fn leave_to_the_next_stop(
    owner: &mut HueRuntimeOwner,
    captured: Option<HueLightRestore>,
    trigger: HueRuntimeTriggerSource,
) -> HueRuntimeCommandResult {
    info!("[hue] the start stopped short: nothing wants the stream any more");
    if let Some(captured) = captured {
        adopt_light_snapshot(owner, captured);
    }
    mark_stopped(owner, trigger)
}

/// A start that a stop overtook before its build took nothing on the bridge but
/// may have switched lamps on, which that stop could not know of. Only those are
/// written: the others are the stop's, whose restore may still be running.
async fn switch_off_again(runtime: &Arc<Mutex<HueRuntimeOwner>>, captured: HueLightRestore) {
    let lamps = captured.off_lights();
    let runtime = Arc::clone(runtime);
    let _ = tokio::task::spawn_blocking(move || {
        restore_lights(&lamps, Instant::now() + lamps.pace.budget, &|| {
            a_newer_session_began(&runtime)
        })
    })
    .await;
}

/// A start whose channel read failed. An unread list is not an empty one: it
/// says what the readiness gate would have said of the same answer.
fn refuse_unread_channels(
    owner: &mut HueRuntimeOwner,
    error: AreaListError,
    trigger: HueRuntimeTriggerSource,
) -> HueRuntimeCommandResult {
    match error {
        AreaListError::AuthInvalid => {
            warn!("Hue start: the bridge refused our key while reading the area's channels");
            register_auth_invalid(
                owner,
                "Bridge refused the key while its channels were read.",
                trigger,
            )
        }
        AreaListError::Unreachable(message) | AreaListError::Other(message) => {
            warn!("Hue start: could not read the area's channels: {message}");
            let unread = HueRuntimeGateEvidence {
                bridge_configured: true,
                credentials_valid: true,
                area_selected: true,
                readiness_current: false,
                ready: false,
                auth_invalid_evidence: false,
                readiness_blockers: vec!["HUE_STREAM_READINESS_FAILED".to_string()],
            };
            block_start(owner, &unread, trigger)
        }
    }
}

/// A start that a stop overtook: nothing will ever store or stop its sender,
/// and it may have activated the area. Dropping the handle ends the sender,
/// which deactivates the area itself before it signals; then the lights go back.
async fn settle_abandoned_start(
    runtime: &Arc<Mutex<HueRuntimeOwner>>,
    spawned: SpawnedHueSender,
    restore: HueLightRestore,
) {
    let SpawnedHueSender {
        color_sender,
        shutdown_signal,
        ..
    } = spawned;
    drop(color_sender);
    let runtime = Arc::clone(runtime);
    let _ = tokio::task::spawn_blocking(move || {
        wait_for_shutdown(&shutdown_signal, Duration::from_secs(HUE_STOP_TIMEOUT_SECS));
        restore_lights(&restore, Instant::now() + restore.pace.budget, &|| {
            a_newer_session_began(&runtime)
        });
    })
    .await;
}

/// A stop leaves the runtime `Idle`; any of these means a start has begun
/// since, and a restore still running must not write under it. The
/// transaction's stop has its own gate (`stop_in_flight`) that already holds
/// starts back; an abandoned start's restore and the quit path have no such
/// gate.
fn a_newer_session_began(runtime: &Arc<Mutex<HueRuntimeOwner>>) -> bool {
    acquire_hue_runtime(runtime).state.is_active()
}

/// `stop_hue_stream_on` with the lights put back, as the stop tests drive it.
#[cfg(test)]
pub(crate) async fn stop_hue_stream(
    trigger_source: Option<HueRuntimeTriggerSource>,
    runtime_state: State<'_, HueRuntimeStateStore>,
) -> Result<HueRuntimeCommandResult, String> {
    let trigger = trigger_source.unwrap_or(HueRuntimeTriggerSource::System);
    Ok(stop_hue_stream_on(runtime_state.inner(), trigger, HueLightsAfterStop::Restore).await)
}

/// Stop the Hue entertainment stream with a bounded wait for the background
/// sender thread to exit, then give the area's lights what `lights` says: put
/// back the way they were before the session first streamed, or — for a
/// user's Off — switched off. If the thread does not shut down within
/// `HUE_STOP_TIMEOUT_SECS`, the stop reports `HUE_STOP_TIMEOUT_PARTIAL` with
/// an action hint to retry. The lighting transaction's Hue driver stops here,
/// so every stop holds `stop_in_flight` across the restore — or the
/// switch-off. Transient stops — reconnect, restart of the same area — never
/// come through here. See docs/architecture/hue.md.
///
/// `async` so the blocking work runs on the blocking pool: the deactivate,
/// sender wait and restore would otherwise block the caller's runtime thread.
pub(crate) async fn stop_hue_stream_on(
    runtime_state: &HueRuntimeStateStore,
    trigger: HueRuntimeTriggerSource,
    lights: HueLightsAfterStop,
) -> HueRuntimeCommandResult {
    let _wake = super::health::WakeOnDrop;
    let runtime = runtime_state.runtime_arc();
    let in_flight = Arc::clone(&runtime_state.stop_in_flight).lock_owned().await;
    let stopped = tokio::task::spawn_blocking(move || {
        let _in_flight = in_flight;
        stop_hue_runtime(&runtime, trigger, None, lights)
    })
    .await;
    stopped.unwrap_or_else(|_join_err| {
        error!("stop_hue_stream task panicked; reporting the runtime as it stands.");
        make_result(&acquire_hue_runtime(&runtime_state.runtime))
    })
}

/// Ends the stream so that its area's lights can be changed, under a mode that goes on. The sender is waited
/// for as in a stop; the rest of the session stays. What the lamps were is still owed, and may be of lights
/// the area does not have any more: the next start puts it back and reads the area anew, and a stop that
/// comes first puts it back or switches it off. A Solid colour is kept for the stream to come.
pub(crate) async fn let_go_of_hue_stream_on(
    runtime_state: &HueRuntimeStateStore,
    trigger: HueRuntimeTriggerSource,
) -> HueRuntimeCommandResult {
    let _wake = super::health::WakeOnDrop;
    let runtime = runtime_state.runtime_arc();
    let in_flight = Arc::clone(&runtime_state.stop_in_flight).lock_owned().await;
    let ended = tokio::task::spawn_blocking(move || {
        let _in_flight = in_flight;
        end_session(&runtime, trigger, SessionEnd::Pause, &|ceiling| ceiling).0
    })
    .await;
    ended.unwrap_or_else(|_join_err| {
        error!("let_go_of_hue_stream task panicked; reporting the runtime as it stands.");
        make_result(&acquire_hue_runtime(&runtime_state.runtime))
    })
}

/// The quit path's stop (`shutdown.rs` `[shutdown]` step 2). Same stop and
/// restore as `stop_hue_stream_on`, but the deactivate PUT, the sender wait and
/// the restore all end `HUE_STOP_DEADLINE_RESERVE` before `deadline`, so the
/// call returns by it and a slow bridge cannot run into the shutdown watchdog.
/// Quitting is not choosing Off: the lights always go back as they were. One
/// already going off, or back, is left to finish first: it took the snapshot
/// with it, and the process ending would cut it short.
pub fn stop_hue_stream_before_exit(
    runtime_state: &HueRuntimeStateStore,
    deadline: Instant,
) -> HueRuntimeCommandResult {
    let _in_flight = wait_for_stop_in_flight(runtime_state, deadline);
    stop_hue_runtime(
        &runtime_state.runtime,
        HueRuntimeTriggerSource::System,
        Some(deadline),
        HueLightsAfterStop::Restore,
    )
}

/// Where a step that must be over by `deadline` aims.
fn ahead_of(deadline: Instant) -> Instant {
    deadline
        .checked_sub(HUE_STOP_DEADLINE_RESERVE)
        .unwrap_or(deadline)
}

/// `stop_in_flight`, once the stop that holds it is done, or `None` with
/// `HUE_STOP_DEADLINE_RESERVE` left before `deadline`. Polled: the exit runs on
/// a plain thread, and the lock has no timed wait there.
fn wait_for_stop_in_flight(
    runtime_state: &HueRuntimeStateStore,
    deadline: Instant,
) -> Option<tokio::sync::MutexGuard<'_, ()>> {
    let until = ahead_of(deadline);
    loop {
        if let Ok(free) = runtime_state.stop_in_flight.try_lock() {
            return Some(free);
        }
        if Instant::now() >= until {
            warn!(
                "[hue-stop] another stop was still writing the lights when the exit had to go on"
            );
            return None;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Blocking body of every stop. `deadline` bounds the whole call when given —
/// every step aims at `HUE_STOP_DEADLINE_RESERVE` before it; without one each
/// step keeps its own ceiling. `lights` says what the area's lights get once
/// the stream is down.
pub(crate) fn stop_hue_runtime(
    runtime: &Arc<Mutex<HueRuntimeOwner>>,
    trigger: HueRuntimeTriggerSource,
    deadline: Option<Instant>,
    lights: HueLightsAfterStop,
) -> HueRuntimeCommandResult {
    let deadline = deadline.map(ahead_of);
    let remaining = |ceiling: Duration| match deadline {
        Some(deadline) => ceiling.min(deadline.saturating_duration_since(Instant::now())),
        None => ceiling,
    };

    let (result, light_restore) = end_session(runtime, trigger, SessionEnd::Stop, &remaining);

    // Put the lights back — or, for a user's Off, switch them off through
    // the same writes and watch, so the bridge's own post-stream state
    // cannot turn them back on. Logged, never fatal: a refusal or an
    // unreachable bridge leaves them as the bridge restored them (colour
    // back, on).
    if let Some(restore) = light_restore {
        let restore = match lights {
            HueLightsAfterStop::Restore => restore,
            HueLightsAfterStop::TurnOff => {
                info!(
                    "[hue-restore] area {}: Off chosen, switching {} light(s) off instead of restoring",
                    restore.area_id,
                    restore.lights.len()
                );
                restore.switched_off()
            }
        };
        let restore_deadline = deadline.unwrap_or_else(|| Instant::now() + restore.pace.budget);
        restore_lights(&restore, restore_deadline, &|| {
            a_newer_session_began(runtime)
        });
    }

    result
}

/// What the end of a session leaves of it.
#[derive(Clone, Copy, PartialEq, Eq)]
enum SessionEnd {
    /// Nothing: what its lights were is handed to the caller.
    Stop,
    /// All but the stream (`let_go_of_hue_stream_on`).
    Pause,
}

/// Holds what the session owes its lights as outdated. Where it read none there is still something to
/// hold, or a mode that runs on Hue would find the runtime idle and be refused.
fn hold_what_is_owed(owner: &mut HueRuntimeOwner) {
    if owner.light_restore.is_none() {
        let pace = owner.restore_pace;
        owner.light_restore = owner.active_stream.as_ref().map(|stream| HueLightRestore {
            bridge_ip: stream.bridge_ip.clone(),
            username: stream.username.clone(),
            area_id: stream.area_id.clone(),
            lights: Vec::new(),
            pace,
        });
    }
    owner.restore_is_outdated = owner.light_restore.is_some();
}

/// Ends the stream, waits for its sender and gives the area back. `remaining` caps each wait. Blocking.
/// With the answer, what a stop owes the lights.
fn end_session(
    runtime: &Arc<Mutex<HueRuntimeOwner>>,
    trigger: HueRuntimeTriggerSource,
    end: SessionEnd,
    remaining: &dyn Fn(Duration) -> Duration,
) -> (HueRuntimeCommandResult, Option<HueLightRestore>) {
    // 1. Brief lock: extract the shutdown signal and DTLS deactivation params,
    //    then initiate cleanup.  Dropping the active_stream (and thus the sender
    //    Arc) closes the frame mailbox, which unblocks the background thread's
    //    recv loop.  DTLS deactivation HTTP call happens AFTER the lock is released.
    let (maybe_shutdown, session, light_restore, reconnect_building) = {
        let mut owner = acquire_hue_runtime(runtime);

        // Grab the shutdown signal before mark_stopped drops active_stream.
        let signal = owner
            .active_stream
            .as_ref()
            .map(|s| Arc::clone(&s.shutdown_signal));

        // Extract DTLS deactivation params + dedupe token before active_stream
        // is cleared. The token is the coordination point: whichever of
        // {sender thread, foreground stop, reconnect monitor} acquires it
        // first performs the single PUT; later callers no-op.
        let session = owner
            .active_stream
            .as_ref()
            .and_then(AreaSession::of_stream);

        let light_restore = match end {
            // Taken with or without a live stream: a `Failed` runtime has none,
            // and its lights still show what the session left them.
            SessionEnd::Stop => {
                owner.restore_is_outdated = false;
                owner.light_restore.take()
            }
            SessionEnd::Pause => {
                hold_what_is_owed(&mut owner);
                None
            }
        };

        // A reconnect between its readiness gate and storing its sender
        // (`Starting`) has no stream here to wait for, yet its build may have
        // activated the area. It abandons on seeing this stop and gives the
        // area back before it clears the flag; see step 3b.
        let reconnect_building =
            owner.reconnect_claim.is_some() && owner.state == HueRuntimeState::Starting;

        // Perform synchronous cleanup (drop sender, reset state). If the wait
        // below times out we will re-lock and update the status.
        owner.stops = owner.stops.wrapping_add(1);
        let _ = mark_stopped(&mut owner, trigger.clone());
        if end == SessionEnd::Stop {
            owner.output_live.release_solid();
        }

        (signal, session, light_restore, reconnect_building)
    }; // lock released -- background thread can now observe the channel close.

    // 2. Give the area back and wait for the sender — the order the restore
    //    that follows a stop depends on.
    let shutdown_ok = release_area(session.as_ref(), maybe_shutdown.as_ref(), remaining);

    let result = {
        let mut owner = acquire_hue_runtime(runtime);
        if !shutdown_ok {
            // 3. Overwrite status to reflect the partial-stop timeout.
            owner.last_status = status_with(
                HueRuntimeState::Idle,
                "HUE_STOP_TIMEOUT_PARTIAL",
                "Hue runtime reached stop timeout; partial-stop cleanup reported.",
                Some("retry stop to ensure bridge state restore".to_string()),
                trigger,
            );
            owner.last_status.action_hint = Some(HueRuntimeActionHint::Retry);
        }
        make_result(&owner)
    };

    // 3b. Wait for an overtaken reconnect to give the area back. Writing the
    //     lights while it still held the area gave up on the held area, and
    //     its deactivate then let the bridge switch the lamps on after Off.
    if reconnect_building
        && !wait_for_overtaken_reconnect(
            runtime,
            remaining(Duration::from_secs(HUE_STOP_TIMEOUT_SECS)),
        )
    {
        warn!("[hue-stop] an overtaken reconnect still held the area at the stop's timeout");
    }

    (result, light_restore)
}

/// Takes the area out of entertainment and waits for the old session's sender
/// thread to exit, within `HUE_STOP_TIMEOUT_SECS`; `false` if it did not. The
/// sender signals only after its own deactivate, so `true` also means the
/// bridge no longer counts that session as the area's streamer. `remaining`
/// caps each wait. Blocking, and never under the runtime lock.
fn release_area(
    session: Option<&AreaSession>,
    sender: Option<&ShutdownSignal>,
    remaining: &dyn Fn(Duration) -> Duration,
) -> bool {
    // Best-effort and dedupe-aware. If the sender thread's close_notify
    // cleanup path already drained the token, this call is a fast in-process
    // no-op.
    let deactivate = |session: &AreaSession| {
        let request_timeout = remaining(Duration::from_millis(HUE_HTTP_TIMEOUT_MS));
        if request_timeout < HUE_STOP_MIN_REQUEST_WINDOW {
            return Err("no time left before the deadline".to_string());
        }
        session.deactivate_within(request_timeout)
    };
    let our_deactivate_failed = session.is_some_and(|session| deactivate(session).is_err());

    let sender_exited = sender.is_none_or(|sender| {
        wait_for_shutdown(
            sender,
            remaining(Duration::from_secs(HUE_STOP_TIMEOUT_SECS)),
        )
    });

    // The deactivate above skips when the sender holds the token; if the
    // sender's PUT then failed it handed the token back, and nobody else will
    // send one. Without it the area stays in entertainment: a stop's restore
    // is overridden, and a restart reads its own old session as another app.
    // Not after our own PUT failed: that bridge is not answering, and a
    // second try only doubles the wait.
    if let Some(session) =
        session.filter(|session| !our_deactivate_failed && !session.deactivate_taken())
    {
        let _ = deactivate(session);
    }
    sender_exited
}

/// `false` if the reconnect still runs at `timeout`.
fn wait_for_overtaken_reconnect(runtime: &Arc<Mutex<HueRuntimeOwner>>, timeout: Duration) -> bool {
    let until = Instant::now() + timeout;
    loop {
        if acquire_hue_runtime(runtime).reconnect_claim.is_none() {
            return true;
        }
        if Instant::now() >= until {
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Stop the current stream (if any) and start a fresh one for the given
/// request. A plain start leaves a running or reconnecting stream as it is.
///
/// Not a stop as far as the lights are concerned: the session's snapshot
/// stays held, so a restart of the same area keeps restoring the state from
/// before its first start. A restart onto another area restores the old one
/// in `bring_up_stream`.
pub(crate) async fn restart_hue_stream_on(
    runtime_state: &HueRuntimeStateStore,
    mut request: StartHueStreamRequest,
    give_up: &GiveUp,
) -> HueRuntimeCommandResult {
    let _wake = super::health::WakeOnDrop;
    // Same ordering rule as `start_hue_stream_on` — resolve before any reader.
    request.username = effective_hue_app_key(&request.username);
    runtime_state.wait_for_stop_to_settle().await;

    let readiness = start_readiness(request.clone());
    let build = production_sender(&request);
    restart_stream(runtime_state, &request, give_up, readiness, build).await
}

/// Body of `restart_hue_stream_on`, its readiness answer and sender handed in.
async fn restart_stream<R, B>(
    runtime_state: &HueRuntimeStateStore,
    request: &StartHueStreamRequest,
    give_up: &GiveUp,
    readiness: R,
    build: B,
) -> HueRuntimeCommandResult
where
    R: Future<Output = HueStreamReadinessResponse>,
    B: FnOnce(
            Vec<HueAreaChannel>,
            Arc<HashMap<String, HueLightMetadata>>,
            Arc<AtomicU32>,
        ) -> SpawnedHueSender
        + Send
        + 'static,
{
    // From before the old session ends: between the two the area is no other app's.
    let _opening = runtime_state.open_area(&request.area_id).await;
    // The quit, or the newer request, stops the stream itself, and waits for
    // its sender to exit.
    if give_up() {
        return make_result(&acquire_hue_runtime(&runtime_state.runtime));
    }

    // 1. Stop first -- brief lock, no I/O. Extract DTLS deactivation params
    //    + dedupe token before the lock is released so we can deactivate
    //    outside the lock without re-PUTing what the sender thread already did.
    let (sender, session, reconnect_building, stops_before) = {
        let mut owner = acquire_hue_runtime(&runtime_state.runtime);
        let sender = owner
            .active_stream
            .as_ref()
            .map(|stream| Arc::clone(&stream.shutdown_signal));
        let session = owner
            .active_stream
            .as_ref()
            .and_then(AreaSession::of_stream);
        // As in a stop: its build may have activated the area, and it gives
        // the area back before it clears the flag.
        let reconnect_building =
            owner.reconnect_claim.is_some() && owner.state == HueRuntimeState::Starting;
        let trigger = BringUpKind::Restart.trigger(request);
        let _ = mark_stopped(&mut owner, trigger);
        (sender, session, reconnect_building, owner.stops)
    }; // lock released before async I/O

    // The bridge admits one streamer, and readiness reads any as foreign: read
    // before the old session is off it, a restart was refused by itself.
    let runtime = runtime_state.runtime_arc();
    let _ = tokio::task::spawn_blocking(move || {
        if !release_area(session.as_ref(), sender.as_ref(), &|ceiling| ceiling) {
            warn!("[hue] the old sender still ran when the restart read the bridge");
        }
        if reconnect_building
            && !wait_for_overtaken_reconnect(&runtime, Duration::from_secs(HUE_STOP_TIMEOUT_SECS))
        {
            warn!("[hue] an overtaken reconnect still held the area when the restart read it");
        }
    })
    .await;

    // 2. Gate and bring-up, readiness first: the deactivate above just changed
    //    the area's state.
    open_stream(
        runtime_state,
        request,
        BringUpKind::Restart,
        stops_before,
        give_up,
        readiness,
        build,
    )
    .await
}

/// Poll the current Hue runtime status, refreshing readiness against the
/// bridge when a stream is active.
#[tauri::command]
pub async fn get_hue_stream_status(
    runtime_state: State<'_, HueRuntimeStateStore>,
) -> Result<HueRuntimeCommandResult, String> {
    Ok(refresh_hue_stream_status(runtime_state.inner(), true)
        .await
        .result)
}

/// What one runtime refresh saw, for the health monitor (`health.rs`): the
/// status, the live stream's bridge and area, and the readiness answer when
/// the refresh asked the bridge.
pub(crate) struct HueStreamRefresh {
    pub(crate) result: HueRuntimeCommandResult,
    pub(crate) stream_area: Option<(String, String)>,
    pub(crate) readiness: Option<HueStreamReadinessResponse>,
}

/// Body of `get_hue_stream_status`, shared with the health monitor. With
/// `bridge_check` false it stays local: the dead-sender probe, no readiness
/// round-trip.
pub(crate) async fn refresh_hue_stream_status(
    runtime_state: &HueRuntimeStateStore,
    bridge_check: bool,
) -> HueStreamRefresh {
    // 1. Check if stream is active and read params -- brief lock, no I/O.
    let (active_stream_params, stream_area) = {
        let owner = acquire_hue_runtime(&runtime_state.runtime);
        let stream_area = owner
            .active_stream
            .as_ref()
            .map(|stream| (stream.bridge_ip.clone(), stream.area_id.clone()));
        let params = if owner.state.is_active() {
            owner.active_stream.as_ref().map(|stream| {
                (
                    stream.bridge_ip.clone(),
                    stream.username.clone(),
                    stream.area_id.clone(),
                    Arc::clone(&stream.shutdown_signal),
                )
            })
        } else {
            None
        };
        (params, stream_area)
    }; // lock released before async I/O
    let refreshed = |result: HueRuntimeCommandResult,
                     readiness: Option<HueStreamReadinessResponse>| {
        HueStreamRefresh {
            result,
            stream_area: stream_area.clone(),
            readiness,
        }
    };

    // Non-blocking probe — if the background sender thread has already exited,
    // register a transient fault immediately without doing a network round-trip.
    if let Some((_, _, _, ref shutdown_signal)) = active_stream_params {
        if is_shutdown_signaled(shutdown_signal) {
            let mut owner = acquire_hue_runtime(&runtime_state.runtime);
            // A claimed reconnect has counted this death already, and its
            // first step still needs the dead stream's deactivate parameters.
            if !owner.is_reconnecting()
                && matches!(
                    owner.state,
                    HueRuntimeState::Starting
                        | HueRuntimeState::Running
                        | HueRuntimeState::Reconnecting
                )
            {
                // Clear dead stream/sender contexts so the next start can spawn fresh.
                owner.set_active_stream(None);
                return refreshed(
                    register_transient_fault(
                        &mut owner,
                        "DTLS sender thread exited unexpectedly.",
                        HueRuntimeTriggerSource::System,
                    ),
                    None,
                );
            }
            return refreshed(make_result(&owner), None);
        }
    }

    // 2. If stream is active, check readiness async -- no lock held.
    if let Some((bridge_ip, username, area_id, asked)) =
        active_stream_params.filter(|_| bridge_check)
    {
        // During a health poll the area's active_streamer is us. The readiness
        // check treats a streamer as "not ready" to prevent hijacking a foreign
        // stream; `Ours` tells it this one is our own session, so it neither
        // blocks nor logs. The reconnect path deliberately does not do this.
        let readiness = check_hue_stream_readiness_with_freshness(
            bridge_ip,
            username,
            area_id,
            HueReadFreshness::Cached,
            ActiveStreamerView::Ours,
        )
        .await;

        // 3. Lock briefly to apply the refreshed state.
        let mut owner = acquire_hue_runtime(&runtime_state.runtime);
        apply_health_answer(&mut owner, &asked, &readiness);
        return refreshed(make_result(&owner), Some(readiness));
    }

    let result = make_result(&acquire_hue_runtime(&runtime_state.runtime));
    refreshed(result, None)
}

/// Moves the runtime by a health poll's answer, unless the stream it asked
/// about (`asked`, its shutdown signal) is no longer the live one: the bridge
/// can take the whole request timeout to answer. docs/architecture/hue.md.
fn apply_health_answer(
    owner: &mut HueRuntimeOwner,
    asked: &ShutdownSignal,
    readiness: &HueStreamReadinessResponse,
) {
    let still_live = owner
        .active_stream
        .as_ref()
        .is_some_and(|stream| Arc::ptr_eq(&stream.shutdown_signal, asked))
        && !is_shutdown_signaled(asked);
    if !still_live || owner.is_reconnecting() {
        return;
    }
    let gate = HueRuntimeGateEvidence {
        bridge_configured: true,
        credentials_valid: true,
        area_selected: true,
        readiness_current: readiness.status.code != "HUE_STREAM_READINESS_FAILED",
        ready: readiness.readiness.ready,
        auth_invalid_evidence: is_auth_rejection(&readiness.status.code),
        readiness_blockers: readiness_blockers(readiness),
    };
    // No "not ready" details on a healthy poll: leaking them into the
    // Running status reads as a misleading "Adjust Entertainment Area".
    let details = if readiness.readiness.ready {
        None
    } else {
        readiness
            .status
            .details
            .clone()
            .or_else(|| Some(readiness.status.message.clone()))
    };
    let _ = status_refresh_with_evidence(owner, &gate, details);
}

// ---------------------------------------------------------------------------
// simulate_hue_fault — debug-only command
// ---------------------------------------------------------------------------

/// Debug-only: force the active DTLS stream's shutdown signal to fire,
/// exercising the reconnect monitor without a real bridge fault.
///
/// Returns `CommandStatus` rather than `Result<_, String>` on purpose: a Hue
/// command never throws, so "no stream to fault" has to arrive as a coded
/// status the caller can branch on, not as a rejected promise. The codes are
/// declared in `HUE_DEBUG_COMMAND_CODES` in `src/shared/contracts/hue.ts`.
#[cfg(debug_assertions)]
#[tauri::command]
pub fn simulate_hue_fault(runtime_state: State<'_, HueRuntimeStateStore>) -> CommandStatus {
    let owner = acquire_hue_runtime(&runtime_state.runtime);
    if let Some(ref stream) = owner.active_stream {
        if stream.uses_dtls {
            // Fire shutdown signal to trigger reconnect monitor.
            signal_shutdown_complete(&stream.shutdown_signal);
            info!("simulate_hue_fault: shutdown signal fired for active DTLS stream.");
            return CommandStatus {
                code: "HUE_FAULT_SIMULATED".to_string(),
                message: "Shutdown signal fired on the active DTLS stream.".to_string(),
                details: None,
            };
        }
    }
    CommandStatus {
        code: "NO_ACTIVE_DTLS_STREAM".to_string(),
        message: "No active DTLS stream to fault.".to_string(),
        details: None,
    }
}

/// Release stub for `simulate_hue_fault` — always reports the debug-only
/// command as unavailable, as a coded status for the same reason as above.
#[cfg(not(debug_assertions))]
#[tauri::command]
pub fn simulate_hue_fault() -> CommandStatus {
    CommandStatus {
        code: "SIMULATE_NOT_AVAILABLE_IN_RELEASE".to_string(),
        message: "Fault simulation is available in debug builds only.".to_string(),
        details: None,
    }
}

#[cfg(test)]
mod tests {
    use super::super::state_store::test_helpers::{
        dummy_active_stream_context, readiness, stream_request,
    };
    use super::*;

    fn channel(index: usize) -> HueAreaChannelInfo {
        HueAreaChannelInfo {
            index,
            channel_id: index as u8,
            light_key: None,
            light_ids: vec![format!("light-{index}")],
            position_x: 0.0,
            position_y: 0.0,
            bridge_position_x: None,
            bridge_position_y: None,
            position_z: None,
            light_count: 1,
            auto_region: "left".to_string(),
        }
    }

    fn request() -> StartHueStreamRequest {
        stream_request("192.168.1.180", "area-1")
    }

    /// The three reasons a start can be refused must reach the state machine
    /// as three different pieces of evidence.
    #[test]
    fn a_start_gate_keeps_auth_busy_and_unreachable_apart() {
        let auth = start_gate_evidence(
            &request(),
            &readiness("AUTH_INVALID_RE_PAIR_REQUIRED", false, &["key refused"]),
        );
        assert!(auth.auth_invalid_evidence);

        let busy = start_gate_evidence(
            &request(),
            &readiness("HUE_STREAM_NOT_READY", false, &[ACTIVE_STREAMER_REASON]),
        );
        assert!(!busy.auth_invalid_evidence);
        assert!(busy.readiness_current);
        assert_eq!(
            busy.readiness_blockers,
            vec!["HUE_STREAM_NOT_READY", ACTIVE_STREAMER_REASON]
        );

        let unreachable = start_gate_evidence(
            &request(),
            &readiness("HUE_STREAM_READINESS_FAILED", false, &["no answer"]),
        );
        assert!(!unreachable.auth_invalid_evidence);
        assert!(!unreachable.readiness_current);
        assert_eq!(
            unreachable.readiness_blockers,
            vec!["HUE_STREAM_READINESS_FAILED"]
        );

        let ready = start_gate_evidence(&request(), &readiness("HUE_STREAM_READY", true, &[]));
        assert!(ready.readiness_blockers.is_empty());
    }

    fn owner_streaming(state: HueRuntimeState) -> (HueRuntimeOwner, ShutdownSignal) {
        let mut owner = HueRuntimeOwner::default();
        let context = dummy_active_stream_context();
        let signal = Arc::clone(&context.shutdown_signal);
        owner.set_active_stream(Some(context));
        owner.state = state;
        (owner, signal)
    }

    /// The answer of a health poll that asked about the live stream still
    /// moves the runtime; every test below pins one way it must not.
    #[test]
    fn a_health_answer_about_the_live_stream_is_applied() {
        let (mut owner, asked) = owner_streaming(HueRuntimeState::Running);
        apply_health_answer(
            &mut owner,
            &asked,
            &readiness("HUE_STREAM_READINESS_FAILED", false, &["no answer"]),
        );
        assert_eq!(owner.reconnect_attempt, 1);
        assert_eq!(owner.state, HueRuntimeState::Reconnecting);
    }

    #[test]
    fn a_late_health_failure_does_not_spend_a_second_slot_on_a_claimed_death() {
        let (mut owner, asked) = owner_streaming(HueRuntimeState::Reconnecting);
        owner.reconnect_claim = Some(owner.sessions);
        owner.reconnect_attempt = 1;

        apply_health_answer(
            &mut owner,
            &asked,
            &readiness("HUE_STREAM_READINESS_FAILED", false, &["no answer"]),
        );

        assert_eq!(owner.reconnect_attempt, 1);
    }

    /// The sender died while the poll was out and the monitor has not claimed
    /// it yet: the death is the monitor's to count.
    #[test]
    fn a_late_health_failure_leaves_an_unclaimed_death_to_the_monitor() {
        let (mut owner, asked) = owner_streaming(HueRuntimeState::Running);
        super::super::sender::signal_shutdown_complete(&asked);

        apply_health_answer(
            &mut owner,
            &asked,
            &readiness("HUE_STREAM_READINESS_FAILED", false, &["no answer"]),
        );

        assert_eq!(owner.reconnect_attempt, 0);
        assert_eq!(owner.state, HueRuntimeState::Running);
    }

    /// `stop_hue_runtime` waits for a reconnect it finds `Starting`; a late
    /// success writing `Running` over it made the stop skip that wait.
    #[test]
    fn a_late_health_success_does_not_hide_a_reconnects_build() {
        let (mut owner, asked) = owner_streaming(HueRuntimeState::Starting);
        owner.set_active_stream(None);
        owner.reconnect_claim = Some(owner.sessions);
        owner.reconnect_attempt = 1;

        apply_health_answer(
            &mut owner,
            &asked,
            &readiness("HUE_STREAM_READY", true, &[]),
        );

        assert_eq!(owner.state, HueRuntimeState::Starting);
        assert_eq!(owner.reconnect_attempt, 1);
    }

    #[test]
    fn a_health_answer_about_a_stopped_stream_does_not_land_on_the_next_one() {
        let (_, asked) = owner_streaming(HueRuntimeState::Running);
        let (mut owner, _) = owner_streaming(HueRuntimeState::Running);

        apply_health_answer(
            &mut owner,
            &asked,
            &readiness("AUTH_INVALID_RE_PAIR_REQUIRED", false, &["key refused"]),
        );

        assert_eq!(owner.state, HueRuntimeState::Running);
        assert!(owner.active_stream.is_some());
    }

    #[test]
    fn empty_area_is_a_success_code_distinct_from_a_failed_fetch() {
        let empty = ok_or_empty(Vec::new());
        assert_eq!(empty.status.code, "HUE_AREA_CHANNELS_EMPTY");
        assert!(empty.channels.is_empty());
        assert_ne!(empty.status.code, "HUE_AREA_CHANNELS_FAILED");
    }

    #[test]
    fn resolved_channels_report_ok_and_survive_the_envelope() {
        let response = ok_or_empty(vec![channel(0), channel(1)]);
        assert_eq!(response.status.code, "HUE_AREA_CHANNELS_OK");
        assert_eq!(response.channels.len(), 2);
        assert_eq!(response.status.details, None);
    }
}

/// The light restore, driven through the real start pipeline and the real stop
/// command against a local HTTPS bridge. Readiness and the keychain read are
/// the only parts skipped: the gate result is fed in the way the commands feed
/// it, because `validate_bridge_addr` refuses a loopback bridge and the test
/// binary must not touch the OS keychain.
#[cfg(test)]
mod light_restore_flow {

    use crate::commands::lighting_mode::hue_driver::{HueDriver, ProductionHueDriver};
    use crate::commands::lighting_mode::LightingRuntimeState;

    use std::sync::atomic::{AtomicBool, Ordering};

    use serde_json::{json, Value};
    use tauri::Manager;

    use super::super::frame::HueColorSender;
    use super::super::light_restore::{
        parse_light_state, reads_as, HueLightRestoreStop, HueLightSnapshot, HueLightState,
        RestorePace,
    };
    use super::super::reconnect::{spawn_reconnect_monitor_with, ReconnectDeps};
    use super::super::retry::start_with_evidence;
    use super::super::sender::{new_shutdown_signal, signal_shutdown_complete, DeactivateToken};
    use super::super::state_store::test_helpers::{
        dummy_active_stream_context, readiness, session_of, stream_request, strict_gate_ready,
    };
    use super::super::test_bridge::{light_json, FakeHue, Recorded, Reply, TestBridge};
    use super::*;
    use crate::test_wait::{eventually, wait_until, Gate, FAR_OFF};

    const AREA: &str = "area-1";
    const STOP_PUT: &str = "/clip/v2/resource/entertainment_configuration/";

    /// Nothing overtakes this start.
    fn not_overtaken() -> GiveUp {
        Arc::new(|| false)
    }

    fn request(hue: &FakeHue, area_id: &str) -> StartHueStreamRequest {
        stream_request(&hue.bridge.authority, area_id)
    }

    /// Stands in for `build_hue_sender`: a thread that drains frames and
    /// signals shutdown once every handle is gone, as the real sender does.
    fn fake_sender(
        uses_dtls: bool,
    ) -> impl FnOnce(
        Vec<HueAreaChannel>,
        Arc<HashMap<String, HueLightMetadata>>,
        Arc<AtomicU32>,
    ) -> SpawnedHueSender
           + Send
           + 'static {
        move |channels, _metadata, _counter| {
            let (color_sender, rx) = HueColorSender::with_mailbox(channels.len());
            let shutdown = new_shutdown_signal();
            let signal = Arc::clone(&shutdown);
            std::thread::spawn(move || {
                while rx.recv().is_ok() {}
                signal_shutdown_complete(&signal);
            });
            SpawnedHueSender {
                color_sender,
                uses_dtls,
                shutdown_signal: shutdown,
                cipher_name: None,
                deactivate_token: DeactivateToken::new(),
            }
        }
    }

    fn app() -> tauri::App<tauri::test::MockRuntime> {
        let app = tauri::test::mock_app();
        app.manage(HueRuntimeStateStore::default());
        app.manage(LightingRuntimeState::default());
        restores_at(&app, RestorePace::UNHURRIED);
        app
    }

    /// What the sessions begun from here on are restored at.
    fn restores_at(app: &tauri::App<tauri::test::MockRuntime>, pace: RestorePace) {
        acquire_hue_runtime(&runtime_of(app)).restore_pace = pace;
    }

    /// An app over a bridge that writes over our restore.
    fn watching_app() -> tauri::App<tauri::test::MockRuntime> {
        let app = app();
        restores_at(&app, RestorePace::WATCHING);
        app
    }

    fn runtime_of(app: &tauri::App<tauri::test::MockRuntime>) -> Arc<Mutex<HueRuntimeOwner>> {
        app.state::<HueRuntimeStateStore>().runtime_arc()
    }

    /// What `start_hue_stream_on` does once readiness has passed.
    async fn start(
        runtime: &Arc<Mutex<HueRuntimeOwner>>,
        request: &StartHueStreamRequest,
        kind: BringUpKind,
    ) -> HueRuntimeCommandResult {
        let result = start_with_evidence(
            &mut acquire_hue_runtime(runtime),
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );
        bring_up_stream(
            runtime,
            session_of(runtime),
            request,
            result,
            kind,
            &not_overtaken(),
            fake_sender(true),
        )
        .await
    }

    fn held_light_on(runtime: &Arc<Mutex<HueRuntimeOwner>>, light_id: &str) -> Option<bool> {
        acquire_hue_runtime(runtime)
            .light_restore
            .as_ref()?
            .lights
            .iter()
            .find(|l| l.light_id == light_id)
            .map(|l| l.state.on)
    }

    fn one_area(lights: &[(&str, Value)]) -> FakeHue {
        let ids: Vec<&str> = lights.iter().map(|(id, _)| *id).collect();
        FakeHue::start(&[(AREA, &ids)], lights, |_| Reply::ok())
    }

    fn switch_off() -> Value {
        json!({ "on": { "on": false } })
    }

    /// Off before the stream, the lights read "on" once the bridge has put the
    /// colour back after `action: stop` — the restore must switch them off,
    /// and only after the stop PUT.
    #[tokio::test]
    async fn a_light_that_was_off_is_off_again_after_stop() {
        let hue = one_area(&[(
            "light-1",
            light_json(false, 30.83, Some(367), (0.4583, 0.4099)),
        )]);
        let app = app();
        let runtime = runtime_of(&app);

        let started = start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        assert_eq!(started.status.code, "HUE_STREAM_RUNNING_DTLS");
        assert_eq!(held_light_on(&runtime, "light-1"), Some(false));
        assert!(
            hue.light_puts().is_empty(),
            "nothing restores while streaming"
        );

        let stopped = stop_hue_stream(None, app.state()).await.unwrap();
        assert_eq!(stopped.status.code, "HUE_STREAM_STOPPED");

        assert_eq!(
            hue.light_puts(),
            vec![("light-1".to_string(), switch_off())]
        );
        let stop_put = hue.bridge.puts_to(STOP_PUT);
        let light_put = hue.restore_requests();
        assert_eq!(stop_put[0].json(), json!({ "action": "stop" }));
        assert!(
            stop_put[0].at <= light_put[0].at,
            "restore ran before the area left entertainment"
        );
        assert!(acquire_hue_runtime(&runtime).light_restore.is_none());
    }

    #[tokio::test]
    async fn a_light_in_ct_mode_gets_its_colour_temperature_back() {
        let hue = one_area(&[(
            "light-1",
            light_json(true, 30.83, Some(367), (0.4583, 0.4099)),
        )]);
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        stop_hue_stream(None, app.state()).await.unwrap();

        assert_eq!(
            hue.light_puts(),
            vec![(
                "light-1".to_string(),
                json!({
                    "on": { "on": true },
                    "dimming": { "brightness": 30.83 },
                    "color_temperature": { "mirek": 367 }
                })
            )]
        );
    }

    #[tokio::test]
    async fn a_light_in_xy_mode_gets_its_colour_point_back() {
        let hue = one_area(&[("light-1", light_json(true, 64.0, None, (0.1532, 0.0475)))]);
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        stop_hue_stream(None, app.state()).await.unwrap();

        assert_eq!(
            hue.light_puts(),
            vec![(
                "light-1".to_string(),
                json!({
                    "on": { "on": true },
                    "dimming": { "brightness": 64.0 },
                    "color": { "xy": { "x": 0.1532, "y": 0.0475 } }
                })
            )]
        );
    }

    /// A restart of the same area reads the lights again, and by then they
    /// show the bridge's post-stream state. The first snapshot must win.
    #[tokio::test]
    async fn a_restart_of_the_same_area_keeps_the_first_snapshot() {
        let hue = one_area(&[("light-1", light_json(false, 30.0, Some(367), (0.45, 0.41)))]);
        let app = app();
        let runtime = runtime_of(&app);
        let request = request(&hue, AREA);
        start(&runtime, &request, BringUpKind::Start).await;

        hue.set_light("light-1", light_json(true, 100.0, None, (0.6, 0.3)));
        let _ = mark_stopped(
            &mut acquire_hue_runtime(&runtime),
            HueRuntimeTriggerSource::DeviceSurface,
        );
        let restarted = start(&runtime, &request, BringUpKind::Restart).await;
        assert!(restarted.active);
        assert!(hue.light_puts().is_empty(), "a restart is not a stop");
        assert_eq!(held_light_on(&runtime, "light-1"), Some(false));

        stop_hue_stream(None, app.state()).await.unwrap();
        assert_eq!(
            hue.light_puts(),
            vec![("light-1".to_string(), switch_off())]
        );
    }

    /// Moving to another area ends output on the old one: its lights go back
    /// before the new area is read.
    #[tokio::test]
    async fn a_start_onto_another_area_restores_the_old_one_first() {
        let hue = FakeHue::start(
            &[("area-1", &["light-1"]), ("area-2", &["light-2"])],
            &[
                ("light-1", light_json(false, 30.0, Some(367), (0.45, 0.41))),
                ("light-2", light_json(true, 50.0, Some(250), (0.40, 0.39))),
            ],
            |_| Reply::ok(),
        );
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, "area-1"), BringUpKind::Start).await;
        let _ = mark_stopped(
            &mut acquire_hue_runtime(&runtime),
            HueRuntimeTriggerSource::DeviceSurface,
        );
        start(&runtime, &request(&hue, "area-2"), BringUpKind::Restart).await;

        assert_eq!(
            hue.light_puts(),
            vec![("light-1".to_string(), switch_off())]
        );
        let requests = hue.bridge.requests();
        let restored_at = requests
            .iter()
            .position(|r| r.method == "PUT" && r.path.ends_with("/light/light-1"))
            .unwrap();
        let area_2_read_at = requests
            .iter()
            .position(|r| r.method == "GET" && r.path.ends_with("/light/light-2"))
            .unwrap();
        assert!(restored_at < area_2_read_at);
        assert_eq!(held_light_on(&runtime, "light-2"), Some(true));
        assert_eq!(held_light_on(&runtime, "light-1"), None);

        stop_hue_stream(None, app.state()).await.unwrap();
    }

    /// A mode change that keeps Hue reaches `start_hue_stream_on` on a running
    /// runtime, which answers NOOP before anything is read or written.
    #[tokio::test]
    async fn a_mode_change_that_keeps_hue_neither_restores_nor_rereads() {
        let hue = one_area(&[("light-1", light_json(false, 30.0, Some(367), (0.45, 0.41)))]);
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        let requests_before = hue.bridge.requests().len();
        hue.set_light("light-1", light_json(true, 100.0, None, (0.6, 0.3)));

        let again = start_with_evidence(
            &mut acquire_hue_runtime(&runtime),
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );
        assert_eq!(again.status.code, "HUE_START_NOOP_ALREADY_ACTIVE");
        assert_eq!(hue.bridge.requests().len(), requests_before);
        assert_eq!(held_light_on(&runtime, "light-1"), Some(false));

        stop_hue_stream(None, app.state()).await.unwrap();
    }

    /// A stop that lands while the sender is being built finds nothing to
    /// deactivate or restore. The start that loses the race must restore.
    #[tokio::test]
    async fn a_stop_that_overtakes_a_start_still_restores_the_lights() {
        let hue = one_area(&[("light-1", light_json(false, 30.0, Some(367), (0.45, 0.41)))]);
        let app = app();
        let runtime = runtime_of(&app);
        let result = start_with_evidence(
            &mut acquire_hue_runtime(&runtime),
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );
        let racing = Arc::clone(&runtime);
        let build = move |channels, metadata, counter| {
            let _ = mark_stopped(
                &mut acquire_hue_runtime(&racing),
                HueRuntimeTriggerSource::ModeControl,
            );
            fake_sender(true)(channels, metadata, counter)
        };

        let result = bring_up_stream(
            &runtime,
            session_of(&runtime),
            &request(&hue, AREA),
            result,
            BringUpKind::Start,
            &not_overtaken(),
            build,
        )
        .await;

        assert!(!result.active);
        assert!(acquire_hue_runtime(&runtime).active_stream.is_none());
        assert_eq!(
            hue.light_puts(),
            vec![("light-1".to_string(), switch_off())]
        );
    }

    /// A bridge that passed readiness and then fails the channel read.
    async fn start_with_channels_answering(
        reply: fn() -> Reply,
        kind: BringUpKind,
    ) -> (HueRuntimeCommandResult, Arc<Mutex<HueRuntimeOwner>>) {
        let bridge = TestBridge::start(move |_, _, _| reply());
        let runtime = HueRuntimeStateStore::default().runtime_arc();
        let result = start_with_evidence(
            &mut acquire_hue_runtime(&runtime),
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );
        let request = StartHueStreamRequest {
            bridge_ip: bridge.authority.clone(),
            username: "app-key".to_string(),
            client_key: String::new(),
            area_id: AREA.to_string(),
            trigger_source: None,
            channel_placements: None,
        };
        let never = |_: Vec<HueAreaChannel>, _, _| -> SpawnedHueSender {
            panic!("a start that could not read its channels must build no sender")
        };
        let result = bring_up_stream(
            &runtime,
            session_of(&runtime),
            &request,
            result,
            kind,
            &not_overtaken(),
            never,
        )
        .await;
        (result, runtime)
    }

    /// A start still reading its channels when Off and the next start come and
    /// go. Its failure used to end the stream that start had opened.
    #[tokio::test]
    async fn a_late_channel_read_does_not_take_down_a_newer_stream() {
        let bridge = TestBridge::start(|_, _, _| {
            Reply::json(500, json!({})).after(Duration::from_millis(200))
        });
        let runtime = HueRuntimeStateStore::default().runtime_arc();
        let gate = || {
            start_with_evidence(
                &mut acquire_hue_runtime(&runtime),
                &strict_gate_ready(),
                HueRuntimeTriggerSource::ModeControl,
            )
        };
        let first = gate();
        let session = session_of(&runtime);
        let request = stream_request(&bridge.authority, AREA);
        let never = |_: Vec<HueAreaChannel>, _, _| -> SpawnedHueSender {
            panic!("an overtaken start must build no sender")
        };

        let alone = not_overtaken();
        let (late, _) = tokio::join!(
            bring_up_stream(
                &runtime,
                session,
                &request,
                first,
                BringUpKind::Start,
                &alone,
                never
            ),
            async {
                while bridge.requests().is_empty() {
                    tokio::time::sleep(Duration::from_millis(2)).await;
                }
                let _ = mark_stopped(
                    &mut acquire_hue_runtime(&runtime),
                    HueRuntimeTriggerSource::ModeControl,
                );
                let _ = gate();
                acquire_hue_runtime(&runtime)
                    .set_active_stream(Some(dummy_active_stream_context()));
            }
        );

        let owner = acquire_hue_runtime(&runtime);
        assert!(owner.active_stream.is_some());
        assert_eq!(owner.state, HueRuntimeState::Running);
        assert_ne!(late.status.code, "CONFIG_NOT_READY_GATE_BLOCKED");
    }

    /// A channel read that failed is not an area without lights: the start
    /// used to report `HUE_STREAM_RUNNING_NO_LIGHTS` and leave a dead stream
    /// behind that the next choice took for a live one.
    #[tokio::test]
    async fn a_start_whose_channel_read_fails_is_refused_as_unreachable() {
        for kind in [BringUpKind::Start, BringUpKind::Restart] {
            let (result, runtime) =
                start_with_channels_answering(|| Reply::json(500, json!({})), kind).await;

            assert_eq!(result.status.code, "CONFIG_NOT_READY_GATE_BLOCKED");
            assert_eq!(
                result.status.details.as_deref(),
                Some("Missing prerequisites: readiness; readiness: HUE_STREAM_READINESS_FAILED")
            );
            assert!(!result.active);
            let owner = acquire_hue_runtime(&runtime);
            assert_eq!(owner.state, HueRuntimeState::Idle);
            assert!(owner.active_stream.is_none());
            assert!(owner.output_live.current().is_none());
        }
    }

    #[tokio::test]
    async fn a_start_whose_channel_read_refuses_the_key_asks_for_a_re_pair() {
        let (result, runtime) = start_with_channels_answering(
            || {
                Reply::json(
                    403,
                    json!({ "errors": [{ "description": "unauthorized user" }] }),
                )
            },
            BringUpKind::Start,
        )
        .await;

        assert_eq!(result.status.code, "AUTH_INVALID_CREDENTIALS");
        assert_eq!(
            result.status.action_hint,
            Some(HueRuntimeActionHint::Repair)
        );
        let owner = acquire_hue_runtime(&runtime);
        assert_eq!(owner.state, HueRuntimeState::Failed);
        assert!(owner.active_stream.is_none());
    }

    fn three_lights() -> [(&'static str, Value); 3] {
        [
            ("light-1", light_json(false, 30.0, Some(367), (0.45, 0.41))),
            ("light-2", light_json(true, 40.0, Some(300), (0.44, 0.40))),
            ("light-3", light_json(true, 50.0, None, (0.30, 0.30))),
        ]
    }

    /// A bridge that answers no light PUT while the silence lasts.
    #[derive(Clone, Default)]
    struct Silence {
        fell: Arc<AtomicBool>,
        over: Gate,
    }

    impl Silence {
        fn falls(&self) {
            self.fell.store(true, Ordering::SeqCst);
        }

        fn ends(&self) {
            self.over.open();
        }

        fn is_over(&self) -> bool {
            self.over.has_opened()
        }
    }

    fn area_that_goes_silent() -> (FakeHue, Silence) {
        let silence = Silence::default();
        let bridge = silence.clone();
        let hue = three_light_area(move |_| {
            if bridge.fell.load(Ordering::SeqCst) {
                bridge.over.pass();
            }
            Reply::ok()
        });
        (hue, silence)
    }

    fn three_light_area<P>(put_light: P) -> FakeHue
    where
        P: Fn(&str) -> Reply + Send + Sync + 'static,
    {
        FakeHue::start(
            &[(AREA, &["light-1", "light-2", "light-3"])],
            &three_lights(),
            put_light,
        )
    }

    /// A stop is the end of the Solid colour on Hue: whatever streams next —
    /// another mode, or a stream nobody feeds — must not flash it.
    #[test]
    fn a_stop_forgets_the_solid_colour() {
        use super::super::state_store::test_helpers::observable_active_stream_context;

        let runtime = HueRuntimeStateStore::default().runtime_arc();
        let live = Arc::clone(&acquire_hue_runtime(&runtime).output_live);
        let _ = live.hold_solid(super::super::frame::HueSolidColor::plain(
            [200, 10, 40],
            1.0,
        ));

        stop_hue_runtime(
            &runtime,
            HueRuntimeTriggerSource::ModeControl,
            None,
            HueLightsAfterStop::Restore,
        );

        let (context, frames) = observable_active_stream_context();
        acquire_hue_runtime(&runtime).set_active_stream(Some(context));
        assert!(frames.try_recv().is_err());
    }

    /// The quit path restores every light inside its deadline on a bridge
    /// that answers, paced to the light budget.
    #[tokio::test]
    async fn the_quit_path_restores_inside_its_deadline() {
        let hue = three_light_area(|_| Reply::ok());
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        let started = Instant::now();
        let deadline = started + FAR_OFF;
        let result = tokio::task::spawn_blocking(move || {
            stop_hue_stream_before_exit(&app.state::<HueRuntimeStateStore>(), deadline)
        })
        .await
        .unwrap();

        assert_eq!(result.status.code, "HUE_STREAM_STOPPED");
        assert!(Instant::now() <= deadline, "{:?}", started.elapsed());
        let puts = hue.restore_requests();
        assert_eq!(puts.len(), 3);
        // ~10 requests/s: the third start is two slots behind the first. Measured from before the
        // stop, since a busy machine hears of a request late, and the first one's delay would count
        // against the span.
        let span = puts[2].connected_at.duration_since(started);
        assert!(span >= Duration::from_millis(200), "{span:?}");
    }

    /// A bridge that stops answering mid-quit cannot hold the exit: the stop
    /// returns at its deadline with the lights it could not reach left alone.
    #[tokio::test]
    async fn the_quit_path_gives_up_on_a_silent_bridge_at_its_deadline() {
        let (hue, silence) = area_that_goes_silent();
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        silence.falls();

        // No request has a ceiling of its own here, so only the deadline can end the first PUT.
        let deadline = Instant::now() + Duration::from_millis(500);
        let result = tokio::task::spawn_blocking(move || {
            stop_hue_stream_before_exit(&app.state::<HueRuntimeStateStore>(), deadline)
        })
        .await
        .unwrap();

        assert_eq!(result.status.code, "HUE_STREAM_STOPPED");
        assert!(!silence.is_over(), "the exit waited for the bridge");
        assert!(
            hue.light_puts().len() <= 1,
            "an unanswered request means the bridge is gone; the rest are not tried"
        );
        silence.ends();
    }

    /// The quit's steps aim at a moment before its deadline, since a request that times out takes some time
    /// to unwind: with no more than that left, none is begun.
    #[tokio::test]
    async fn the_quit_path_begins_nothing_in_the_reserve_before_its_deadline() {
        let hue = three_light_area(|_| Reply::ok());
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        tokio::task::spawn_blocking(move || {
            let deadline = Instant::now() + HUE_STOP_DEADLINE_RESERVE;
            stop_hue_stream_before_exit(&app.state::<HueRuntimeStateStore>(), deadline)
        })
        .await
        .unwrap();

        assert_eq!(hue.light_puts().len(), 0);
        assert!(HUE_STOP_DEADLINE_RESERVE >= Duration::from_millis(100));
    }

    /// A read of the watch the bridge does not answer is cut short with the window it began in.
    #[tokio::test]
    async fn a_watch_read_the_bridge_never_answers_ends_with_the_watch() {
        let hue = three_light_area(|_| Reply::ok());
        let app = app();
        restores_at(
            &app,
            RestorePace {
                watch: Duration::from_secs(1),
                ..RestorePace::UNHURRIED
            },
        );
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        let silent = Gate::default();
        hue.answer_bulk_light_reads_behind(&silent);

        let result = tokio::task::spawn_blocking(move || {
            let deadline = Instant::now() + FAR_OFF;
            stop_hue_stream_before_exit(&app.state::<HueRuntimeStateStore>(), deadline)
        })
        .await
        .unwrap();

        assert_eq!(result.status.code, "HUE_STREAM_STOPPED");
        assert_eq!(hue.light_puts().len(), 3);
        assert_eq!(silent.came(), 1, "one read, still unanswered");
        assert!(!silent.has_opened(), "the exit waited for the bridge");
        silent.open();
    }

    /// A refused key ends the restore at the first light and the stop still
    /// reports a clean stop — logged, never fatal.
    #[tokio::test]
    async fn a_bridge_refusing_the_key_ends_the_restore_without_failing_the_stop() {
        let hue = three_light_area(|_| {
            Reply::json(
                403,
                json!({ "errors": [{ "description": "unauthorized user" }] }),
            )
        });
        let app = watching_app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        let stopped = stop_hue_stream(None, app.state()).await.unwrap();

        assert_eq!(stopped.status.code, "HUE_STREAM_STOPPED");
        assert_eq!(hue.light_puts().len(), 1);
        assert_eq!(watch_reads(&hue).count(), 0, "it watched lights it lost");
    }

    /// A light the bridge rejects on its merits (deleted, say) is skipped; the
    /// others are still restored.
    #[tokio::test]
    async fn a_light_the_bridge_rejects_does_not_stop_the_others() {
        let hue = three_light_area(|id| {
            if id == "light-1" {
                Reply::json(404, json!({ "errors": [{ "description": "not found" }] }))
            } else {
                Reply::ok()
            }
        });
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        stop_hue_stream(None, app.state()).await.unwrap();

        let ids: Vec<String> = hue.light_puts().into_iter().map(|(id, _)| id).collect();
        assert_eq!(ids, vec!["light-1", "light-2", "light-3"]);
    }

    // ── a start arriving while a stop is still restoring ─────────────────

    /// Three lights, off before the stream; each restore PUT takes 150 ms to
    /// answer and, like a real bridge, changes what the next GET reports.
    fn slow_restoring_area() -> FakeHue {
        let lights = [
            ("light-1", light_json(false, 30.0, Some(367), (0.45, 0.41))),
            ("light-2", light_json(false, 40.0, Some(300), (0.44, 0.40))),
            ("light-3", light_json(false, 50.0, None, (0.30, 0.30))),
        ];
        let ids: Vec<&str> = lights.iter().map(|(id, _)| *id).collect();
        FakeHue::start(&[(AREA, &ids)], &lights, |_| {
            Reply::ok().after(Duration::from_millis(150))
        })
    }

    /// The bridge's post-stream state: colour back, every lamp on.
    fn lights_left_on(hue: &FakeHue) {
        for (id, light) in [
            ("light-1", light_json(true, 30.0, Some(367), (0.45, 0.41))),
            ("light-2", light_json(true, 40.0, Some(300), (0.44, 0.40))),
            ("light-3", light_json(true, 50.0, None, (0.30, 0.30))),
        ] {
            hue.set_light(id, light);
        }
    }

    async fn once_the_restore_has_begun(hue: &FakeHue) {
        eventually("the stop begins to restore", || {
            !hue.light_puts().is_empty()
        })
        .await;
    }

    /// The runtime reads `Idle` for the whole restore, so a start issued
    /// then used to snapshot the lights the restore had not reached yet —
    /// still on — and its own stop later switched them back on.
    #[tokio::test]
    async fn a_start_during_a_stops_restore_snapshots_the_restored_lights() {
        let hue = slow_restoring_area();
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        lights_left_on(&hue);

        let store = app.state::<HueRuntimeStateStore>();
        let (stopped, _) = tokio::join!(stop_hue_stream(None, app.state()), async {
            once_the_restore_has_begun(&hue).await;
            // What `start_hue_stream_on` does before it reads the bridge.
            store.wait_for_stop_to_settle().await;
            start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        });

        let snapshot: Vec<_> = ["light-1", "light-2", "light-3"]
            .into_iter()
            .map(|light| (light, held_light_on(&runtime, light)))
            .collect();
        // Ended before asserting, so a failure does not leave the second
        // session's reconnect monitor blocking the runtime's shutdown.
        stop_hue_stream(None, app.state()).await.unwrap();

        assert_eq!(stopped.unwrap().status.code, "HUE_STREAM_STOPPED");
        for (light, on) in snapshot {
            assert_eq!(on, Some(false), "{light} was snapshotted mid-restore");
        }
    }

    // Readiness refuses a loopback address, so the command under test ends at
    // its gate without touching the bridge; only when it finishes counts. One
    // that waited finishes after the restore has sent all three PUTs.

    #[tokio::test]
    async fn start_hue_stream_waits_for_a_stop_in_flight() {
        let hue = slow_restoring_area();
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        lights_left_on(&hue);

        let (_, sent) = tokio::join!(stop_hue_stream(None, app.state()), async {
            once_the_restore_has_begun(&hue).await;
            start_hue_stream_on(
                app.state::<HueRuntimeStateStore>().inner(),
                request(&hue, AREA),
                &not_overtaken(),
            )
            .await;
            hue.light_puts().len()
        });

        assert_eq!(sent, 3, "the start ran inside the restore");
    }

    #[tokio::test]
    async fn restart_hue_stream_waits_for_a_stop_in_flight() {
        let hue = slow_restoring_area();
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        lights_left_on(&hue);

        let (_, sent) = tokio::join!(stop_hue_stream(None, app.state()), async {
            once_the_restore_has_begun(&hue).await;
            restart_hue_stream_on(
                app.state::<HueRuntimeStateStore>().inner(),
                request(&hue, AREA),
                &not_overtaken(),
            )
            .await;
            hue.light_puts().len()
        });

        assert_eq!(sent, 3, "the restart ran inside the restore");
    }

    // ── a stop or a quit landing while a start reads readiness ───────────

    fn ready() -> HueStreamReadinessResponse {
        readiness("HUE_STREAM_READY", true, &[])
    }

    /// Off pressed while the card's Start Again reads readiness. The restart
    /// used to clear the stop and open a stream no mode feeds.
    #[tokio::test]
    async fn a_stop_during_a_restarts_readiness_read_stands() {
        let hue = one_area(&[("light-1", before_stream())]);
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        let store = app.state::<HueRuntimeStateStore>();
        let result = restart_stream(
            store.inner(),
            &request(&hue, AREA),
            &not_overtaken(),
            async {
                stop_hue_stream(None, app.state()).await.unwrap();
                ready()
            },
            |_: Vec<HueAreaChannel>, _, _| panic!("the stop was forgotten"),
        )
        .await;

        assert!(!result.active);
        assert_eq!(result.status.code, "HUE_STREAM_STOPPED");
        assert_eq!(acquire_hue_runtime(&runtime).state, HueRuntimeState::Idle);
    }

    /// A DTLS sender that is already sending the area's deactivate when its
    /// handles go, as one woken by the stop is, and takes `sending` over it.
    /// `lands` says whether the bridge takes it.
    fn sender_deactivating(
        sending: Duration,
        lands: bool,
        exited: &Arc<AtomicBool>,
    ) -> impl FnOnce(
        Vec<HueAreaChannel>,
        Arc<HashMap<String, HueLightMetadata>>,
        Arc<AtomicU32>,
    ) -> SpawnedHueSender
           + Send
           + 'static {
        let exited = Arc::clone(exited);
        move |channels, _metadata, _counter| {
            let (color_sender, rx) = HueColorSender::with_mailbox(channels.len());
            let shutdown = new_shutdown_signal();
            let signal = Arc::clone(&shutdown);
            let token = DeactivateToken::new();
            assert!(token.try_acquire());
            let held = Arc::clone(&token);
            std::thread::spawn(move || {
                while rx.recv().is_ok() {}
                std::thread::sleep(sending);
                if !lands {
                    held.release();
                }
                exited.store(true, Ordering::SeqCst);
                signal_shutdown_complete(&signal);
            });
            SpawnedHueSender {
                color_sender,
                uses_dtls: true,
                shutdown_signal: shutdown,
                cipher_name: None,
                deactivate_token: token,
            }
        }
    }

    /// Reconnect on a healthy stream read readiness while the old sender's
    /// deactivate was still on its way, and was refused by its own session.
    #[tokio::test]
    async fn a_restart_reads_the_bridge_only_once_the_old_sender_is_off_it() {
        for lands in [true, false] {
            let hue = one_area(&[("light-1", before_stream())]);
            let app = app();
            let runtime = runtime_of(&app);
            let first = start_with_evidence(
                &mut acquire_hue_runtime(&runtime),
                &strict_gate_ready(),
                HueRuntimeTriggerSource::ModeControl,
            );
            let exited = Arc::new(AtomicBool::new(false));
            bring_up_stream(
                &runtime,
                session_of(&runtime),
                &request(&hue, AREA),
                first,
                BringUpKind::Start,
                &not_overtaken(),
                sender_deactivating(Duration::from_millis(150), lands, &exited),
            )
            .await;

            let at_readiness = Arc::new(Mutex::new(None));
            let seen = Arc::clone(&at_readiness);
            let restarted = restart_stream(
                app.state::<HueRuntimeStateStore>().inner(),
                &request(&hue, AREA),
                &not_overtaken(),
                async {
                    let stop_puts = hue.bridge.puts_to(STOP_PUT).len();
                    seen.lock()
                        .unwrap()
                        .replace((exited.load(Ordering::SeqCst), stop_puts));
                    ready()
                },
                fake_sender(true),
            )
            .await;
            stop_hue_stream(None, app.state()).await.unwrap();

            assert_eq!(restarted.status.code, "HUE_STREAM_RUNNING_DTLS");
            // A deactivate the sender could not land is the restart's to send.
            let expected = (true, usize::from(!lands));
            assert_eq!(*at_readiness.lock().unwrap(), Some(expected), "{lands}");
        }
    }

    /// Reconnect pressed while the monitor is opening a stream of its own: that
    /// build may hold the area, and readiness would read it as another app.
    #[tokio::test]
    async fn a_restart_reads_the_bridge_only_once_an_overtaken_reconnect_has_settled() {
        let hue = one_area(&[("light-1", before_stream())]);
        let app = app();
        let runtime = runtime_of(&app);
        let request = request(&hue, AREA);
        let dead = {
            let mut owner = acquire_hue_runtime(&runtime);
            let _ = start_with_evidence(
                &mut owner,
                &strict_gate_ready(),
                HueRuntimeTriggerSource::ModeControl,
            );
            let context = dummy_active_stream_context();
            let signal = Arc::clone(&context.shutdown_signal);
            owner.set_active_stream(Some(context));
            signal
        };
        signal_shutdown_complete(&dead);

        let building = Arc::new(AtomicBool::new(false));
        let readiness_read = Arc::new(AtomicBool::new(false));
        let (began, read) = (Arc::clone(&building), Arc::clone(&readiness_read));
        let held = Arc::clone(&runtime);
        spawn_reconnect_monitor_with(
            session_of(&runtime),
            dead,
            None,
            Arc::clone(&runtime),
            request.clone(),
            ReconnectDeps::assume_ready(Arc::new(move |_request, channels, lights, counter| {
                began.store(true, Ordering::SeqCst);
                // Open until the restart has stopped it, and then long enough for
                // a restart that does not wait to have read the bridge.
                let overtaken = || acquire_hue_runtime(&held).has_ended();
                let deadline = Instant::now() + Duration::from_secs(5);
                while !overtaken() && Instant::now() < deadline {
                    std::thread::sleep(Duration::from_millis(2));
                }
                let window = Instant::now() + Duration::from_millis(300);
                while !read.load(Ordering::SeqCst) && Instant::now() < window {
                    std::thread::sleep(Duration::from_millis(2));
                }
                fake_sender(true)(channels, lights, counter)
            })),
        );
        let deadline = Instant::now() + Duration::from_secs(5);
        while !building.load(Ordering::SeqCst) {
            assert!(Instant::now() < deadline, "the reconnect never built");
            tokio::time::sleep(Duration::from_millis(2)).await;
        }

        let settled = Arc::new(AtomicBool::new(false));
        let restarted = restart_stream(
            app.state::<HueRuntimeStateStore>().inner(),
            &request,
            &not_overtaken(),
            async {
                let claimed = acquire_hue_runtime(&runtime).reconnect_claim.is_some();
                settled.store(!claimed, Ordering::SeqCst);
                readiness_read.store(true, Ordering::SeqCst);
                ready()
            },
            fake_sender(true),
        )
        .await;
        stop_hue_stream(None, app.state()).await.unwrap();

        assert_eq!(restarted.status.code, "HUE_STREAM_RUNNING_DTLS");
        assert!(
            settled.load(Ordering::SeqCst),
            "readiness was read under a reconnect that may hold the area"
        );
    }

    #[tokio::test]
    async fn a_stop_during_a_starts_readiness_read_stands() {
        let hue = one_area(&[("light-1", before_stream())]);
        let app = app();
        let store = app.state::<HueRuntimeStateStore>();

        let result = open_stream(
            store.inner(),
            &request(&hue, AREA),
            BringUpKind::Start,
            0,
            &not_overtaken(),
            async {
                stop_hue_stream(None, app.state()).await.unwrap();
                ready()
            },
            |_: Vec<HueAreaChannel>, _, _| panic!("the stop was forgotten"),
        )
        .await;

        assert!(!result.active);
        assert_eq!(result.status.code, "HUE_STREAM_STOPPED");
    }

    /// Start again pressed while a mode's own start reads readiness. The
    /// restart's internal stop used to read as Off, and the start gave up.
    #[tokio::test]
    async fn a_restart_during_a_starts_readiness_read_does_not_cancel_it() {
        let hue = one_area(&[("light-1", before_stream())]);
        let app = app();
        let store = app.state::<HueRuntimeStateStore>();
        let refused = || async { readiness("HUE_STREAM_READINESS_FAILED", false, &["no answer"]) };

        let result = open_stream(
            store.inner(),
            &request(&hue, AREA),
            BringUpKind::Start,
            0,
            &not_overtaken(),
            async {
                restart_stream(
                    store.inner(),
                    &request(&hue, AREA),
                    &not_overtaken(),
                    refused(),
                    |_: Vec<HueAreaChannel>, _, _| panic!("the restart was refused"),
                )
                .await;
                ready()
            },
            fake_sender(true),
        )
        .await;
        stop_hue_stream(None, app.state()).await.unwrap();

        assert_eq!(result.status.code, "HUE_STREAM_RUNNING_DTLS");
    }

    /// Whoever asks what this app streams to, while the stream is being built.
    #[tokio::test]
    async fn a_start_names_its_own_area_before_its_stream_is_up() {
        let hue = one_area(&[("light-1", before_stream())]);
        for before in [None, Some("area-0")] {
            let app = app();
            let runtime = runtime_of(&app);
            if let Some(area) = before {
                let mut stream = dummy_active_stream_context();
                stream.area_id = area.to_string();
                let mut owner = acquire_hue_runtime(&runtime);
                owner.set_active_stream(Some(stream));
                let _ = mark_stopped(&mut owner, HueRuntimeTriggerSource::ModeControl);
            }
            let (named, asked) = (Arc::new(Mutex::new(None)), Arc::clone(&runtime));
            let naming = Arc::clone(&named);

            let result = open_stream(
                app.state::<HueRuntimeStateStore>().inner(),
                &request(&hue, AREA),
                BringUpKind::Start,
                0,
                &not_overtaken(),
                async { ready() },
                move |channels, lights, counter| {
                    let area = acquire_hue_runtime(&asked)
                        .stream_area()
                        .map(str::to_string);
                    *naming.lock().unwrap() = area;
                    fake_sender(true)(channels, lights, counter)
                },
            )
            .await;
            stop_hue_stream(None, app.state()).await.unwrap();

            assert_eq!(result.status.code, "HUE_STREAM_RUNNING_DTLS");
            assert_eq!(named.lock().unwrap().as_deref(), Some(AREA), "{before:?}");
        }
    }

    #[tokio::test]
    async fn a_quit_during_a_restarts_readiness_read_opens_nothing() {
        let hue = one_area(&[("light-1", before_stream())]);
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        let closing = Arc::new(AtomicBool::new(false));
        let asked = Arc::clone(&closing);

        let result = restart_stream(
            app.state::<HueRuntimeStateStore>().inner(),
            &request(&hue, AREA),
            &(Arc::new(move || asked.load(Ordering::SeqCst)) as GiveUp),
            async {
                closing.store(true, Ordering::SeqCst);
                ready()
            },
            |_: Vec<HueAreaChannel>, _, _| panic!("a stream opened under the quit"),
        )
        .await;

        assert!(!result.active);
        assert!(acquire_hue_runtime(&runtime).active_stream.is_none());
    }

    /// Between the old session and the new one the runtime streams to nothing, and the bridge may
    /// still name our old stream.
    #[tokio::test]
    async fn a_restart_holds_its_area_from_before_the_old_stream_goes() {
        let hue = one_area(&[("light-1", before_stream())]);
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        let let_go = Arc::new(AtomicBool::new(false));
        let (seen, asked) = (Arc::clone(&let_go), app.handle().clone());
        let watching: GiveUp = Arc::new(move || {
            let store = asked.state::<HueRuntimeStateStore>();
            seen.fetch_or(!store.is_opening(AREA), Ordering::SeqCst);
            false
        });

        let store = app.state::<HueRuntimeStateStore>();
        restart_stream(
            store.inner(),
            &request(&hue, AREA),
            &watching,
            async { ready() },
            fake_sender(true),
        )
        .await;

        assert!(!let_go.load(Ordering::SeqCst));
        assert!(!store.is_opening(AREA), "the session has it now");
        stop_hue_stream(None, app.state()).await.unwrap();
    }

    /// Off pressed while a restart lets the old stream go, which can take
    /// seconds: the bridge is not asked anything more.
    #[tokio::test]
    async fn a_restart_nobody_wants_any_more_asks_the_bridge_nothing_further() {
        let hue = one_area(&[("light-1", before_stream())]);
        let app = app();
        let runtime = runtime_of(&app);
        let first = start_with_evidence(
            &mut acquire_hue_runtime(&runtime),
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );
        let exited = Arc::new(AtomicBool::new(false));
        bring_up_stream(
            &runtime,
            session_of(&runtime),
            &request(&hue, AREA),
            first,
            BringUpKind::Start,
            &not_overtaken(),
            sender_deactivating(Duration::from_millis(50), true, &exited),
        )
        .await;

        let unwanted: GiveUp = Arc::new(move || exited.load(Ordering::SeqCst));
        let result = restart_stream(
            app.state::<HueRuntimeStateStore>().inner(),
            &request(&hue, AREA),
            &unwanted,
            async { panic!("readiness was read for nobody") },
            |_: Vec<HueAreaChannel>, _, _| panic!("a stream opened under the Off"),
        )
        .await;

        assert!(!result.active);
        assert!(
            held_light_on(&runtime, "light-1").is_some(),
            "the Off's stop still has the lights to write"
        );
    }

    /// Off pressed while a start switches the area's dark lamps on: no sender
    /// is built, and the lamps are held for the stop the Off sends.
    #[tokio::test]
    async fn a_start_nobody_wants_any_more_leaves_its_lamps_to_the_next_stop() {
        let dark = light_json(false, 30.0, Some(367), (0.45, 0.41));
        let hue = Arc::new(one_area(&[("light-1", dark)]));
        let app = app();
        let runtime = runtime_of(&app);
        let result = start_with_evidence(
            &mut acquire_hue_runtime(&runtime),
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );
        let seen = Arc::clone(&hue);
        let unwanted: GiveUp = Arc::new(move || !seen.switch_ons().is_empty());

        let result = bring_up_stream(
            &runtime,
            session_of(&runtime),
            &request(&hue, AREA),
            result,
            BringUpKind::Start,
            &unwanted,
            |_: Vec<HueAreaChannel>, _, _| panic!("a stream opened under the Off"),
        )
        .await;

        assert!(!result.active);
        assert_eq!(acquire_hue_runtime(&runtime).state, HueRuntimeState::Idle);
        assert!(!reads_off(&hue, "light-1"), "the lamp was switched on");

        user_off(&app).await;

        assert!(reads_off(&hue, "light-1"));
        assert!(acquire_hue_runtime(&runtime).light_restore.is_none());
    }

    /// The quit's stop finds a start still switching lamps on. The start used
    /// to go on, take the area and open its stream under the exit.
    #[tokio::test]
    async fn a_start_the_quit_overtook_builds_nothing_and_puts_its_lamps_back() {
        let dark = light_json(false, 30.0, Some(367), (0.45, 0.41));
        let app = app();
        let runtime = runtime_of(&app);
        // The bridge answers the switch-on only once the quit's stop has been.
        let stopping = Arc::clone(&runtime);
        let hue = FakeHue::start(&[(AREA, &["light-1"])], &[("light-1", dark)], move |_| {
            wait_until("the quit's stop has been", || {
                acquire_hue_runtime(&stopping).stops > 0
            });
            Reply::ok()
        });
        let result = start_with_evidence(
            &mut acquire_hue_runtime(&runtime),
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );
        let (request, alone) = (request(&hue, AREA), not_overtaken());
        let built = Arc::new(AtomicBool::new(false));
        let building = Arc::clone(&built);

        let (result, _) = tokio::join!(
            bring_up_stream(
                &runtime,
                session_of(&runtime),
                &request,
                result,
                BringUpKind::Start,
                &alone,
                move |channels, lights, counter| {
                    building.store(true, Ordering::SeqCst);
                    fake_sender(true)(channels, lights, counter)
                },
            ),
            async {
                while hue.switch_ons().is_empty() {
                    tokio::time::sleep(Duration::from_millis(1)).await;
                }
                let handle = app.handle().clone();
                tokio::task::spawn_blocking(move || {
                    let store = handle.state::<HueRuntimeStateStore>();
                    stop_hue_stream_before_exit(store.inner(), Instant::now() + FAR_OFF);
                })
                .await
                .unwrap();
            }
        );

        assert!(!result.active);
        assert!(!built.load(Ordering::SeqCst), "it opened a stream anyway");
        assert!(reads_off(&hue, "light-1"));
    }

    /// Off pressed while a start reads the area: the lights are not read, and
    /// nothing is written.
    #[tokio::test]
    async fn a_start_nobody_wants_any_more_stops_after_the_read_it_is_in() {
        let dark = light_json(false, 30.0, Some(367), (0.45, 0.41));
        let hue = Arc::new(one_area(&[("light-1", dark)]));
        let runtime = HueRuntimeStateStore::default().runtime_arc();
        let result = start_with_evidence(
            &mut acquire_hue_runtime(&runtime),
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );
        let seen = Arc::clone(&hue);
        let unwanted: GiveUp = Arc::new(move || !seen.bridge.requests().is_empty());

        let result = bring_up_stream(
            &runtime,
            session_of(&runtime),
            &request(&hue, AREA),
            result,
            BringUpKind::Start,
            &unwanted,
            |_: Vec<HueAreaChannel>, _, _| panic!("a stream opened under the Off"),
        )
        .await;

        assert!(!result.active);
        assert!(hue.switch_ons().is_empty());
        assert!(hue
            .bridge
            .requests()
            .iter()
            .all(|request| !request.path.contains("/light/")));
        assert!(acquire_hue_runtime(&runtime).light_restore.is_none());
    }

    /// The driver asks the lighting runtime whether the app is quitting. The
    /// loopback bridge fails readiness, so a start that did not ask would
    /// answer with the gate's refusal.
    #[tokio::test]
    async fn the_hue_driver_opens_nothing_while_the_app_quits() {
        let hue = one_area(&[("light-1", before_stream())]);
        let app = app();
        let runtime = runtime_of(&app);
        app.state::<LightingRuntimeState>().mark_closing();
        let driver = ProductionHueDriver::new(app.handle());

        let started = driver.start(request(&hue, AREA), not_overtaken()).await;
        assert_eq!(started.status.code, "HUE_STREAM_IDLE");

        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        let restarted = driver.restart(request(&hue, AREA), not_overtaken()).await;
        assert_eq!(restarted.status.code, "HUE_STREAM_RUNNING_DTLS");
        assert!(
            acquire_hue_runtime(&runtime).active_stream.is_some(),
            "the quit's own stop waits for this stream"
        );
        stop_hue_stream(None, app.state()).await.unwrap();
    }

    /// A restart with nothing in its way brings the stream back, and hands it
    /// the Solid colour the old one was showing.
    #[tokio::test]
    async fn a_restart_brings_the_stream_back_in_the_solid_colour() {
        let hue = one_area(&[("light-1", before_stream())]);
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        let store = app.state::<HueRuntimeStateStore>();
        store
            .output_live()
            .hold_solid(super::super::frame::HueSolidColor::plain(
                [200, 10, 40],
                1.0,
            ))
            .unwrap();
        let handed = Arc::new(Mutex::new(None));
        let slot = Arc::clone(&handed);

        let result = restart_stream(
            store.inner(),
            &request(&hue, AREA),
            &not_overtaken(),
            async { ready() },
            move |channels: Vec<HueAreaChannel>, _, _| {
                let (color_sender, frames) = HueColorSender::recording(channels.len());
                *slot.lock().unwrap() = Some(frames);
                SpawnedHueSender {
                    color_sender,
                    ..SpawnedHueSender::inert()
                }
            },
        )
        .await;
        let first = handed.lock().unwrap().take().unwrap().try_recv();
        stop_hue_stream(None, app.state()).await.unwrap();

        assert!(result.active, "{}", result.status.code);
        assert_eq!(first.unwrap().rgb8(), vec![(200, 10, 40)]);
    }

    // ── let go of for a change of the area's lights ──────────────────────

    /// `left` and `right` are lit, `left` was off before; then `left` leaves the area and `floor` comes.
    async fn let_go_and_change(app: &tauri::App<tauri::test::MockRuntime>) -> FakeHue {
        let off = light_json(false, 56.92, Some(446), (0.5190, 0.4152));
        let lights = [
            ("left", off.clone()),
            ("right", before_stream()),
            ("floor", off),
        ];
        let hue = FakeHue::start(&[(AREA, &["left", "right"])], &lights, |_| Reply::ok());
        start(&runtime_of(app), &request(&hue, AREA), BringUpKind::Start).await;
        let store = app.state::<HueRuntimeStateStore>();
        let let_go = let_go_of_hue_stream_on(&store, HueRuntimeTriggerSource::DeviceSurface);
        assert_eq!(let_go.await.status.code, "HUE_STREAM_STOPPED");
        assert_eq!(hue.bridge.puts_to(STOP_PUT).len(), 1);
        assert!(hue.light_puts().is_empty(), "the lamps are still owed");
        // As the bridge leaves them after a stream.
        hue.set_light("left", bridge_post_stream());
        hue.set_light("right", bridge_post_stream());
        hue.set_area(AREA, &["right", "floor"]);
        hue
    }

    /// The lamp that left is back as it was before the next stream, and the one that came goes back to
    /// what it was, both as if the area had been changed with Hue off.
    #[tokio::test]
    async fn after_a_change_of_the_area_each_lamp_gets_back_what_it_was() {
        let app = app();
        let runtime = runtime_of(&app);
        let hue = let_go_and_change(&app).await;

        let again = start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        assert_eq!(again.status.code, "HUE_STREAM_RUNNING_DTLS");
        assert!(reads_off(&hue, "left"), "it left the area");
        assert!(reads_as_before_stream(&hue, "right"));
        assert_eq!(held_light_on(&runtime, "left"), None);
        assert_eq!(held_light_on(&runtime, "right"), Some(true));
        assert_eq!(held_light_on(&runtime, "floor"), Some(false));
        hue.set_light("right", bridge_post_stream());
        hue.set_light("floor", bridge_post_stream());
        stop_hue_stream(None, app.state()).await.unwrap();
        assert!(reads_as_before_stream(&hue, "right") && reads_off(&hue, "floor"));
    }

    /// Off is pressed before the stream is back, wherever the start is by then.
    #[tokio::test]
    async fn an_off_during_a_change_of_the_area_leaves_every_lamp_that_was_lit_dark() {
        for steps in 0..5 {
            let app = app();
            let runtime = runtime_of(&app);
            let hue = let_go_and_change(&app).await;
            if steps > 0 {
                let result = start_with_evidence(
                    &mut acquire_hue_runtime(&runtime),
                    &strict_gate_ready(),
                    HueRuntimeTriggerSource::ModeControl,
                );
                let asked = std::sync::atomic::AtomicUsize::new(0);
                let give_up: GiveUp =
                    Arc::new(move || asked.fetch_add(1, Ordering::SeqCst) + 1 >= steps);
                let session = session_of(&runtime);
                let request = request(&hue, AREA);
                let kind = BringUpKind::Start;
                let build = fake_sender(true);
                bring_up_stream(&runtime, session, &request, result, kind, &give_up, build).await;
                assert!(acquire_hue_runtime(&runtime).active_stream.is_none());
            }

            user_off(&app).await;

            assert!(reads_off(&hue, "right"), "given up at step {steps}");
            assert!(reads_off(&hue, "left"), "given up at step {steps}");
            assert!(acquire_hue_runtime(&runtime).light_restore.is_none());
        }
    }

    /// A mode on Hue goes by whether the runtime is at work, and Solid is sent once.
    #[tokio::test]
    async fn a_let_go_stream_keeps_its_colour_and_its_claim_on_hue() {
        use super::super::state_store::test_helpers::observable_active_stream_context;

        let app = app();
        let runtime = runtime_of(&app);
        let live = Arc::clone(&acquire_hue_runtime(&runtime).output_live);
        // No light of it could be read, so it holds none.
        let mut context = dummy_active_stream_context();
        context.uses_dtls = false;
        signal_shutdown_complete(&context.shutdown_signal);
        acquire_hue_runtime(&runtime).set_active_stream(Some(context));
        let _ = live.hold_solid(super::super::frame::HueSolidColor::plain(
            [200, 10, 40],
            1.0,
        ));
        let driver = ProductionHueDriver::new(app.handle());

        driver.let_go().await;

        assert!(live.current().is_none() && driver.runtime_active());
        let (context, frames) = observable_active_stream_context();
        acquire_hue_runtime(&runtime).set_active_stream(Some(context));
        assert_eq!(frames.try_recv().unwrap().rgb8(), vec![(200, 10, 40)]);
        // What only stood in for lights nobody read is nothing to keep.
        let read = HueLightRestore {
            bridge_ip: String::new(),
            username: String::new(),
            area_id: AREA.to_string(),
            lights: Vec::new(),
            pace: RestorePace::UNHURRIED,
        };
        adopt_light_snapshot(&mut acquire_hue_runtime(&runtime), read);
        assert!(acquire_hue_runtime(&runtime).light_restore.is_none());
    }

    // ── the bridge's own post-stream state landing after ours ────────────

    /// Both lights before the stream, as read off a BSB002 on 2026-09-24.
    fn before_stream() -> Value {
        light_json(true, 56.92, Some(446), (0.5190, 0.4152))
    }

    /// What that bridge put on both lights a few hundred ms after every stop,
    /// on top of a restore it had already acknowledged.
    fn bridge_post_stream() -> Value {
        light_json(true, 30.83, Some(367), (0.4583, 0.4099))
    }

    fn measured_bridge() -> FakeHue {
        let hue = FakeHue::start(
            &[(AREA, &["left", "right"])],
            &[("left", before_stream()), ("right", before_stream())],
            |_| Reply::ok(),
        );
        hue.after_our_restore_bridge_sets(
            Duration::ZERO,
            &[
                ("left", bridge_post_stream()),
                ("right", bridge_post_stream()),
            ],
        );
        hue
    }

    fn reads_as_before_stream(hue: &FakeHue, light: &str) -> bool {
        let want = parse_light_state(&before_stream()).unwrap();
        parse_light_state(&hue.light(light)).is_some_and(|have| reads_as(&want, &have))
    }

    /// Past the bridge's post-stream write, however the stop ended.
    async fn once_the_bridge_is_done(hue: &FakeHue) {
        eventually("the bridge writes its own state", || hue.is_done()).await;
    }

    /// The watch reads every light at once.
    fn watch_reads(hue: &FakeHue) -> impl Iterator<Item = Recorded> {
        let requests = hue.bridge.requests().into_iter();
        requests.filter(|r| r.method == "GET" && r.path == "/clip/v2/resource/light")
    }

    /// Reads of every light the watch made after the last light PUT. One
    /// means it ended on the read that found every re-written light holding,
    /// rather than polling on to the end of its window — counted, not timed,
    /// so a slow runner's requests cannot make an early end look late.
    fn watch_reads_after_the_last_write(hue: &FakeHue) -> usize {
        let last_write = hue
            .bridge
            .puts_to("/clip/v2/resource/light/")
            .last()
            .expect("the stop wrote the lights")
            .at;
        watch_reads(hue).filter(|r| r.at > last_write).count()
    }

    /// The bridge acknowledges `action: stop`, takes our restore, and then
    /// puts its own state on the lights anyway. The restore has to be the
    /// last write.
    #[tokio::test]
    async fn the_restore_outlasts_the_bridges_own_post_stream_state() {
        let hue = measured_bridge();
        let app = watching_app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        let stopped = stop_hue_stream(None, app.state()).await.unwrap();
        once_the_bridge_is_done(&hue).await;

        assert_eq!(stopped.status.code, "HUE_STREAM_STOPPED");
        for light in ["left", "right"] {
            assert!(
                reads_as_before_stream(&hue, light),
                "{light} was left as the bridge put it: {}",
                hue.light(light)
            );
        }
        // Once per light, and once more after the bridge undid it.
        assert_eq!(hue.light_puts().len(), 4, "{:?}", hue.light_puts());
        // Every light written again and read back holding ends the watch
        // before its window does.
        assert_eq!(watch_reads_after_the_last_write(&hue), 1);
    }

    /// The stop skips its own `action: stop` while the sender holds the token.
    /// When the sender's PUT then fails it hands the token back, and the stop
    /// has to send one itself before restoring — or the area stays in
    /// entertainment and overrides every restore write.
    #[tokio::test]
    async fn a_stop_sends_the_deactivate_the_sender_failed_to_land() {
        let hue = one_area(&[("light-1", light_json(false, 30.0, Some(367), (0.45, 0.41)))]);
        let app = app();
        let runtime = runtime_of(&app);
        let result = start_with_evidence(
            &mut acquire_hue_runtime(&runtime),
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );
        let build = |channels: Vec<HueAreaChannel>, _metadata, _counter| {
            let (color_sender, rx) = HueColorSender::with_mailbox(channels.len());
            let shutdown = new_shutdown_signal();
            let signal = Arc::clone(&shutdown);
            // Taken up front, so the stop's own deactivate always finds it
            // held — as it does when the sender's PUT is already on its way.
            let token = DeactivateToken::new();
            assert!(token.try_acquire());
            let held = Arc::clone(&token);
            std::thread::spawn(move || {
                while rx.recv().is_ok() {}
                // That PUT fails, and the token goes back.
                std::thread::sleep(Duration::from_millis(100));
                held.release();
                signal_shutdown_complete(&signal);
            });
            SpawnedHueSender {
                color_sender,
                uses_dtls: true,
                shutdown_signal: shutdown,
                cipher_name: None,
                deactivate_token: token,
            }
        };
        bring_up_stream(
            &runtime,
            session_of(&runtime),
            &request(&hue, AREA),
            result,
            BringUpKind::Start,
            &not_overtaken(),
            build,
        )
        .await;
        let stopped = stop_hue_stream(None, app.state()).await.unwrap();

        assert_eq!(stopped.status.code, "HUE_STREAM_STOPPED");
        let stop_puts = hue.bridge.puts_to(STOP_PUT);
        let light_puts = hue.restore_requests();
        assert_eq!(
            stop_puts.len(),
            1,
            "nobody took the area out of entertainment"
        );
        assert!(stop_puts[0].at <= light_puts[0].at);
    }

    /// The quit path gets the same restore inside its own deadline.
    #[tokio::test]
    async fn the_quit_path_restore_outlasts_the_bridges_post_stream_state() {
        let hue = measured_bridge();
        let app = watching_app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        let deadline = Instant::now() + FAR_OFF;
        let result = tokio::task::spawn_blocking(move || {
            stop_hue_stream_before_exit(&app.state::<HueRuntimeStateStore>(), deadline)
        })
        .await
        .unwrap();
        once_the_bridge_is_done(&hue).await;

        assert_eq!(result.status.code, "HUE_STREAM_STOPPED");
        for light in ["left", "right"] {
            assert!(
                reads_as_before_stream(&hue, light),
                "{light} was left as the bridge put it: {}",
                hue.light(light)
            );
        }
    }

    /// A start issued while a stop is still watching waits for it, reads the
    /// lights as they were before the stream, and nothing of the stop's
    /// restore lands once it has begun.
    #[tokio::test]
    async fn a_start_right_after_stop_waits_out_the_watch_and_is_never_painted_over() {
        let hue = measured_bridge();
        let app = watching_app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        let store = app.state::<HueRuntimeStateStore>();
        let (stopped, puts_when_the_start_began) =
            tokio::join!(stop_hue_stream(None, app.state()), async {
                once_the_restore_has_begun(&hue).await;
                store.wait_for_stop_to_settle().await;
                let puts = hue.light_puts().len();
                start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
                puts
            });
        once_the_bridge_is_done(&hue).await;
        let puts_while_streaming = hue.light_puts().len();
        let held: Vec<Option<HueLightState>> = ["left", "right"]
            .into_iter()
            .map(|light| {
                acquire_hue_runtime(&runtime)
                    .light_restore
                    .as_ref()?
                    .lights
                    .iter()
                    .find(|l| l.light_id == light)
                    .map(|l| l.state.clone())
            })
            .collect();
        stop_hue_stream(None, app.state()).await.unwrap();

        assert_eq!(stopped.unwrap().status.code, "HUE_STREAM_STOPPED");
        assert_eq!(
            puts_while_streaming, puts_when_the_start_began,
            "the stop's restore wrote under the new session"
        );
        let want = parse_light_state(&before_stream()).unwrap();
        for state in held {
            let state = state.expect("the new session holds a snapshot");
            assert!(reads_as(&want, &state), "snapshotted {state:?}");
        }
    }

    /// Another app took the area after ours ended (here: while the runtime
    /// sat `Failed`). Its lights belong to that stream, so nothing is written.
    #[tokio::test]
    async fn a_restore_leaves_an_area_another_app_streams_to() {
        let hue = measured_bridge();
        let app = app();
        restores_at(&app, RestorePace::BUSY_AREA);
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        {
            let mut owner = acquire_hue_runtime(&runtime);
            owner.set_active_stream(None);
            owner.state = HueRuntimeState::Failed;
        }
        hue.another_app_streams(AREA, &["left", "right"]);

        let stopped = stop_hue_stream(None, app.state()).await.unwrap();

        assert_eq!(stopped.status.code, "HUE_STREAM_STOPPED");
        assert!(hue.light_puts().is_empty(), "{:?}", hue.light_puts());
        assert!(acquire_hue_runtime(&runtime).light_restore.is_none());
    }

    fn restore_of(bridge: &TestBridge, lights: &[&str]) -> HueLightRestore {
        HueLightRestore {
            bridge_ip: bridge.authority.clone(),
            username: "app-key".to_string(),
            area_id: AREA.to_string(),
            lights: lights
                .iter()
                .map(|light| HueLightSnapshot {
                    light_id: light.to_string(),
                    state: parse_light_state(&before_stream()).unwrap(),
                })
                .collect(),
            pace: RestorePace::default(),
        }
    }

    /// A bridge whose area read answers `first` once and `then` after that.
    fn area_answering(first: Reply, then: fn() -> Reply) -> TestBridge {
        let first = Mutex::new(Some(first));
        TestBridge::start(move |method, path, _| {
            if method == "GET" && path.contains("entertainment_configuration") {
                return first.lock().unwrap().take().unwrap_or_else(then);
            }
            Reply::ok()
        })
    }

    fn streamed_by_another_app() -> Reply {
        Reply::json(
            200,
            json!({ "errors": [], "data": [{
                "id": AREA,
                "status": "active",
                "active_streamer": { "rid": "another-app", "rtype": "auth_v1" }
            }] }),
        )
    }

    fn unreadable() -> Reply {
        Reply::text(200, "<html>not the bridge's JSON</html>".to_string())
    }

    /// The flake behind #486's "another app" test: a read of the area that
    /// could not be understood — a garbled body, or a first read cut off by
    /// the window on a loaded machine — was taken for "free", and the restore
    /// wrote under the other app's stream. Only a read that says free may.
    #[tokio::test]
    async fn a_restore_never_takes_an_unreadable_area_read_for_free() {
        let bridge = area_answering(unreadable(), streamed_by_another_app);
        let restore = restore_of(&bridge, &["left", "right"]);

        let report = tokio::task::spawn_blocking(move || {
            restore_lights(&restore, Instant::now() + restore.pace.budget, &|| false)
        })
        .await
        .unwrap();

        assert_eq!(report.stopped, Some(HueLightRestoreStop::AreaTaken));
        assert!(bridge.puts_to("/clip/v2/resource/light/").is_empty());
    }

    #[tokio::test]
    async fn a_restore_that_never_gets_a_readable_area_answer_writes_nothing() {
        let bridge = area_answering(unreadable(), unreadable);
        let restore = restore_of(&bridge, &["left"]);

        let report = tokio::task::spawn_blocking(move || {
            restore_lights(&restore, Instant::now() + restore.pace.budget, &|| false)
        })
        .await
        .unwrap();

        assert_eq!(report.stopped, Some(HueLightRestoreStop::AreaUnknown));
        assert!(bridge.puts_to("/clip/v2/resource/light/").is_empty());
    }

    /// The last read of the window gets only what is left of it. One our own
    /// window cut short is a read that went unanswered, not a bridge that is
    /// gone — it read `Unreachable`, and under load flaked the two tests
    /// above. The deadline sits under one request's ceiling, so the only read
    /// is clipped wherever the client comes up in it, on its way to the bridge included.
    #[tokio::test]
    async fn an_area_read_our_window_cut_short_is_unanswered_not_unreachable() {
        let silent = Gate::default();
        let bridge = {
            let silent = silent.clone();
            TestBridge::start(move |_, _, _| {
                silent.pass();
                streamed_by_another_app()
            })
        };
        let restore = restore_of(&bridge, &["left"]);

        let report = tokio::task::spawn_blocking(move || {
            restore_lights(
                &restore,
                Instant::now() + Duration::from_millis(1_000),
                &|| false,
            )
        })
        .await
        .unwrap();

        silent.open();
        assert_eq!(report.stopped, Some(HueLightRestoreStop::AreaUnknown));
        assert!(bridge.puts_to("/clip/v2/resource/light/").is_empty());
    }

    /// An area the bridge no longer has is streamed by nobody: its lights are
    /// still the user's to put back.
    #[tokio::test]
    async fn a_restore_writes_when_the_area_is_gone() {
        let bridge = area_answering(
            Reply::json(404, json!({ "errors": [{ "description": "not found" }] })),
            unreadable,
        );
        let restore = restore_of(&bridge, &["left"]);

        let report = tokio::task::spawn_blocking(move || {
            restore_lights(&restore, Instant::now() + restore.pace.budget, &|| false)
        })
        .await
        .unwrap();

        assert_eq!(report.restored, 1);
    }

    // ── a start switching off lights on ──────────────────────────────────

    /// After Off every lamp of the area is off, and the bridge is not
    /// documented to switch a lamp on for a stream. The start does, before it
    /// activates the area, for the lamps that read off only — and the session
    /// still remembers them off, so its restore puts them back off.
    #[tokio::test]
    async fn a_start_switches_on_the_off_lights_and_the_restore_puts_them_back_off() {
        let hue = FakeHue::start(
            &[(AREA, &["off-lamp", "on-lamp"])],
            &[
                ("off-lamp", light_json(false, 30.0, Some(367), (0.45, 0.41))),
                ("on-lamp", light_json(true, 60.0, Some(300), (0.44, 0.40))),
            ],
            |_| Reply::ok(),
        );
        let app = app();
        let runtime = runtime_of(&app);
        let result = start_with_evidence(
            &mut acquire_hue_runtime(&runtime),
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );
        let activated_at = Arc::new(Mutex::new(None));
        let at = Arc::clone(&activated_at);
        let build = move |channels, metadata, counter| {
            *at.lock().unwrap() = Some(Instant::now());
            fake_sender(true)(channels, metadata, counter)
        };
        let started = bring_up_stream(
            &runtime,
            session_of(&runtime),
            &request(&hue, AREA),
            result,
            BringUpKind::Start,
            &not_overtaken(),
            build,
        )
        .await;

        assert_eq!(started.status.code, "HUE_STREAM_RUNNING_DTLS");
        assert_eq!(hue.switch_ons(), vec!["off-lamp".to_string()]);
        assert_eq!(hue.light("off-lamp")["on"]["on"], json!(true));
        let switched_at = hue
            .bridge
            .puts_to("/clip/v2/resource/light/off-lamp")
            .first()
            .map(|r| r.at)
            .unwrap();
        assert!(switched_at <= activated_at.lock().unwrap().unwrap());
        assert_eq!(held_light_on(&runtime, "off-lamp"), Some(false));

        stop_hue_stream(None, app.state()).await.unwrap();

        assert_eq!(hue.light("off-lamp")["on"]["on"], json!(false));
        assert_eq!(hue.light("on-lamp")["on"]["on"], json!(true));
    }

    #[tokio::test]
    async fn a_start_switches_nothing_on_when_every_light_is_on() {
        let hue = one_area(&[("light-1", before_stream())]);
        let app = app();
        let runtime = runtime_of(&app);

        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        assert!(hue.switch_ons().is_empty());
        stop_hue_stream(None, app.state()).await.unwrap();
    }

    /// Another app holding the area owns its lamps, off ones included.
    #[tokio::test]
    async fn a_start_leaves_off_lights_alone_when_another_app_holds_the_area() {
        let hue = one_area(&[("light-1", light_json(false, 30.0, Some(367), (0.45, 0.41)))]);
        hue.another_app_streams(AREA, &[]);
        let app = app();
        restores_at(&app, RestorePace::BUSY_AREA);
        let runtime = runtime_of(&app);

        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        assert!(hue.switch_ons().is_empty());
        assert_eq!(hue.light("light-1")["on"]["on"], json!(false));
        stop_hue_stream(None, app.state()).await.unwrap();
    }

    /// Whatever a restore is doing, once a newer session has begun it writes
    /// nothing more — the watch included, though the bridge undid the lights.
    #[tokio::test]
    async fn a_restore_stops_writing_once_a_newer_session_began() {
        let hue = measured_bridge();
        let restore = HueLightRestore {
            bridge_ip: hue.bridge.authority.clone(),
            username: "app-key".to_string(),
            area_id: AREA.to_string(),
            lights: ["left", "right"]
                .into_iter()
                .map(|light| HueLightSnapshot {
                    light_id: light.to_string(),
                    state: parse_light_state(&before_stream()).unwrap(),
                })
                .collect(),
            pace: RestorePace::WATCHING,
        };
        for light in ["left", "right"] {
            hue.set_light(light, bridge_post_stream());
        }
        let newer = Arc::new(AtomicBool::new(false));

        let (report, _) = tokio::join!(
            {
                let newer = Arc::clone(&newer);
                tokio::task::spawn_blocking(move || {
                    restore_lights(&restore, Instant::now() + restore.pace.budget, &|| {
                        newer.load(Ordering::SeqCst)
                    })
                })
            },
            async {
                while hue.light_puts().len() < 2 {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
                newer.store(true, Ordering::SeqCst);
                // The bridge's post-stream state lands under the new session.
                for light in ["left", "right"] {
                    hue.set_light(light, bridge_post_stream());
                }
            }
        );

        let report = report.unwrap();
        assert_eq!(report.stopped, Some(HueLightRestoreStop::Superseded));
        assert_eq!(report.reapplied, 0);
        assert_eq!(hue.light_puts().len(), 2);
    }

    // ── a user's Off: the lights switched off, not restored ───────────────

    async fn user_off(app: &tauri::App<tauri::test::MockRuntime>) -> HueRuntimeCommandResult {
        stop_hue_stream_on(
            app.state::<HueRuntimeStateStore>().inner(),
            HueRuntimeTriggerSource::ModeControl,
            HueLightsAfterStop::TurnOff,
        )
        .await
    }

    fn reads_off(hue: &FakeHue, light: &str) -> bool {
        hue.light(light)["on"]["on"] == json!(false)
    }

    /// The measured bridge switches both lamps back on a few hundred ms after
    /// the stop. Off has to outlast that the way the restore does, and every
    /// write it makes is a switch-off.
    #[tokio::test]
    async fn off_switches_every_light_off_and_outlasts_the_bridges_post_stream_state() {
        let hue = measured_bridge();
        let app = watching_app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        let stopped = user_off(&app).await;
        once_the_bridge_is_done(&hue).await;

        assert_eq!(stopped.status.code, "HUE_STREAM_STOPPED");
        for light in ["left", "right"] {
            assert!(
                reads_off(&hue, light),
                "{light} was left as the bridge put it: {}",
                hue.light(light)
            );
        }
        let puts = hue.light_puts();
        // Once per light, and once more after the bridge switched it back on.
        assert_eq!(puts.len(), 4, "{puts:?}");
        assert!(
            puts.iter().all(|(_, body)| *body == switch_off()),
            "{puts:?}"
        );
        assert_eq!(watch_reads_after_the_last_write(&hue), 1);
        assert!(acquire_hue_runtime(&runtime).light_restore.is_none());
    }

    /// Off from a lamp that was already off before the stream: the snapshot
    /// said "off", and so does Off.
    #[tokio::test]
    async fn off_and_restore_agree_on_a_light_that_was_off() {
        let hue = one_area(&[("light-1", light_json(false, 30.0, Some(367), (0.45, 0.41)))]);
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        user_off(&app).await;

        assert_eq!(
            hue.light_puts(),
            vec![("light-1".to_string(), switch_off())]
        );
    }

    /// Off with no session to end has no lights to write: the stop a user's
    /// Off always sends a configured bridge must not reach it.
    #[tokio::test]
    async fn off_with_nothing_streaming_writes_nothing() {
        let hue = one_area(&[("light-1", before_stream())]);
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        stop_hue_stream(None, app.state()).await.unwrap();
        let requests = hue.bridge.requests().len();

        let stopped = user_off(&app).await;

        assert_eq!(stopped.status.code, "HUE_STREAM_STOPPED");
        assert_eq!(hue.bridge.requests().len(), requests);
    }

    /// Another app holding the area owns its lights, Off or not.
    #[tokio::test]
    async fn off_leaves_an_area_another_app_streams_to() {
        let hue = measured_bridge();
        let app = app();
        restores_at(&app, RestorePace::BUSY_AREA);
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        {
            let mut owner = acquire_hue_runtime(&runtime);
            owner.set_active_stream(None);
            owner.state = HueRuntimeState::Failed;
        }
        hue.another_app_streams(AREA, &["left", "right"]);

        user_off(&app).await;

        assert!(hue.light_puts().is_empty(), "{:?}", hue.light_puts());
    }

    /// Ambilight straight after Off: the start waits out Off's watch, so no
    /// switch-off lands under the new stream, and the new session reads the
    /// lamps as Off left them.
    #[tokio::test]
    async fn a_start_right_after_off_is_never_switched_off_under() {
        let hue = measured_bridge();
        let app = watching_app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        let store = app.state::<HueRuntimeStateStore>();
        let (_, puts_when_the_start_began) = tokio::join!(user_off(&app), async {
            once_the_restore_has_begun(&hue).await;
            store.wait_for_stop_to_settle().await;
            let puts = hue.light_puts().len();
            start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
            puts
        });
        once_the_bridge_is_done(&hue).await;
        let puts_while_streaming = hue.light_puts().len();
        let held: Vec<Option<bool>> = ["left", "right"]
            .into_iter()
            .map(|light| held_light_on(&runtime, light))
            .collect();
        stop_hue_stream(None, app.state()).await.unwrap();

        assert_eq!(
            puts_while_streaming, puts_when_the_start_began,
            "Off wrote under the new session"
        );
        assert_eq!(held, vec![Some(false), Some(false)]);
    }

    /// Off, and Quit right after it: the quit found nothing left to stop and
    /// ended the process with the switch-off half written.
    #[tokio::test]
    async fn a_quit_right_after_off_waits_for_the_switch_off() {
        let hue = slow_restoring_area();
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        lights_left_on(&hue);

        let deadline = Instant::now() + FAR_OFF;
        let (_, (quit, off_at_exit, returned)) = tokio::join!(user_off(&app), async {
            once_the_restore_has_begun(&hue).await;
            let handle = app.handle().clone();
            let quit = tokio::task::spawn_blocking(move || {
                stop_hue_stream_before_exit(&handle.state::<HueRuntimeStateStore>(), deadline)
            })
            .await
            .unwrap();
            let off = ["light-1", "light-2", "light-3"].map(|light| reads_off(&hue, light));
            (quit, off, Instant::now())
        });

        assert_eq!(quit.status.code, "HUE_STREAM_STOPPED");
        assert_eq!(off_at_exit, [true; 3]);
        assert!(returned <= deadline);
    }

    /// The Off in flight waits on a bridge that went silent; the exit does not.
    #[tokio::test]
    async fn a_quit_waits_for_an_off_in_flight_no_longer_than_its_deadline() {
        let (hue, silence) = area_that_goes_silent();
        let app = app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;
        silence.falls();

        let (_, waited) = tokio::join!(user_off(&app), async {
            once_the_restore_has_begun(&hue).await;
            let deadline = Instant::now() + Duration::from_millis(200);
            let handle = app.handle().clone();
            let left_in_time = tokio::task::spawn_blocking(move || {
                stop_hue_stream_before_exit(&handle.state::<HueRuntimeStateStore>(), deadline);
            });
            left_in_time.await.unwrap();
            let waited = Instant::now() >= ahead_of(deadline);
            assert!(!silence.is_over(), "the exit waited for the bridge");
            silence.ends();
            waited
        });

        assert!(waited, "it did not wait for the Off at all");
    }

    /// Quitting is not choosing Off, whatever the setting says: the quit path
    /// puts the lights back.
    #[tokio::test]
    async fn quitting_while_streaming_still_restores() {
        let hue = measured_bridge();
        let app = watching_app();
        let runtime = runtime_of(&app);
        start(&runtime, &request(&hue, AREA), BringUpKind::Start).await;

        let deadline = Instant::now() + FAR_OFF;
        tokio::task::spawn_blocking(move || {
            stop_hue_stream_before_exit(&app.state::<HueRuntimeStateStore>(), deadline)
        })
        .await
        .unwrap();
        once_the_bridge_is_done(&hue).await;

        for light in ["left", "right"] {
            assert!(reads_as_before_stream(&hue, light), "{}", hue.light(light));
        }
    }

    #[tokio::test]
    async fn area_channels_refuse_an_address_off_the_local_network() {
        let app = app();
        // Only addresses that fail without leaving the machine, should the
        // guard ever be dropped.
        for address in ["127.0.0.1", "0.0.0.0", "999.1.1.1"] {
            let response =
                get_hue_area_channels(address.into(), String::new(), AREA.into(), app.state())
                    .await
                    .unwrap();
            assert_eq!(
                response.status.code, "HUE_AREA_CHANNELS_FAILED",
                "{address}"
            );
            assert!(response.channels.is_empty());
        }
    }
}
