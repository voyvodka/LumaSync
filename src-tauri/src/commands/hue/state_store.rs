//! Hue runtime state store, DTOs, and the in-memory ownership model.
//!
//! Carved out of the original `hue_stream_lifecycle.rs`. This module owns:
//!
//! - The start request (`StartHueStreamRequest`, built in Rust) and the
//!   wire-visible status DTOs (`HueRuntimeStatus`, `HueRuntimeCommandResult`,
//!   etc.) — every `serde(rename_all = "camelCase")` shape is preserved
//!   exactly.
//! - The runtime state machine enums (`HueRuntimeState`,
//!   `HueRuntimeTriggerSource`, `HueRuntimeActionHint`).
//! - `HueRuntimeOwner` (the locked-behind-`Mutex` runtime body),
//!   `HueRuntimeStateStore` (the Tauri-managed handle), and the
//!   `acquire_hue_runtime` helper that recovers from poison guards.
//! - `HueActiveStreamContext` (live DTLS/HTTP session params) and
//!   `HueActiveOutputContext` (the lock-free snapshot used by the
//!   ambilight worker).
//! - `status_with`, `make_result` —
//!   small in-memory helpers that mutate the owner.
//!
//! Field visibilities on `HueRuntimeOwner` and `HueActiveStreamContext`
//! are kept at `pub(crate)` so `runtime_telemetry.rs` can read uptime,
//! packet counters, cipher, error codes, and reconnect tallies without a
//! getter API surface — same crate-wide access as before the split.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use log::error;
use serde::{Deserialize, Serialize};

use super::credential_store::REDACTED;
use super::frame::{HueAreaChannel, HueColorSender, HueMotion, HueRgb, HueSolidColor};
use super::light_restore::{HueLightRestore, RestorePace};
use super::sender::{is_shutdown_signaled, DeactivateToken, ShutdownSignal};
use crate::commands::ambilight_capture::{LatestFrame, WorkerWake};
use crate::models::room_map::{known_fixture, known_look, HueFixture, HueLookAt};

// ---------------------------------------------------------------------------
// Retry policy tunables (consumed by retry.rs)
// ---------------------------------------------------------------------------

pub(crate) const DEFAULT_RETRY_MAX_ATTEMPTS: u8 = 3;
pub(crate) const DEFAULT_RETRY_BASE_MS: u64 = 400;
pub(crate) const DEFAULT_RETRY_CAP_MS: u64 = 2_000;

// ---------------------------------------------------------------------------
// State machine enums
// ---------------------------------------------------------------------------

/// State machine driving the Hue entertainment stream lifecycle, from idle
/// through starting/running to a terminal `Failed`.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq, Debug)]
pub enum HueRuntimeState {
    Idle,
    Starting,
    Running,
    Reconnecting,
    Stopping,
    Failed,
}

impl HueRuntimeState {
    /// A stream is up, coming up, or being brought back.
    pub(crate) fn is_active(&self) -> bool {
        matches!(self, Self::Starting | Self::Running | Self::Reconnecting)
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum HueRuntimeTriggerSource {
    ModeControl,
    DeviceSurface,
    System,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum HueRuntimeActionHint {
    Retry,
    Reconnect,
    Repair,
    Revalidate,
    AdjustArea,
}

// ---------------------------------------------------------------------------
// Wire-visible DTOs
// ---------------------------------------------------------------------------

/// Coded status describing the current (or most recent) Hue runtime state,
/// returned by every stream-lifecycle command.
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HueRuntimeStatus {
    pub state: HueRuntimeState,
    pub code: String,
    pub message: String,
    pub details: Option<String>,
    pub remaining_attempts: Option<u8>,
    pub next_attempt_ms: Option<u64>,
    pub action_hint: Option<HueRuntimeActionHint>,
    pub trigger_source: HueRuntimeTriggerSource,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HueRuntimeCommandResult {
    pub active: bool,
    pub status: HueRuntimeStatus,
}

/// Parameters needed to start (or restart) the Hue entertainment stream for
/// a given bridge and area.
#[derive(Clone)]
pub struct StartHueStreamRequest {
    pub bridge_ip: String,
    pub username: String,
    pub client_key: String,
    pub area_id: String,
    pub trigger_source: Option<HueRuntimeTriggerSource>,
    /// The user's own placements for this area. Sparse and addressed by the
    /// bridge's `channel_id` — a positional array would reintroduce the ordinal
    /// this replaced. Absent ⇒ every channel keeps the bridge's position.
    pub channel_placements: Option<Vec<HueChannelPlacementOverride>>,
}

impl std::fmt::Debug for StartHueStreamRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StartHueStreamRequest")
            .field("bridge_ip", &self.bridge_ip)
            .field("username", &REDACTED)
            .field("client_key", &REDACTED)
            .field("area_id", &self.area_id)
            .field("trigger_source", &self.trigger_source)
            .field("channel_placements", &self.channel_placements)
            .finish()
    }
}

/// One channel's locally authored position. The screen region is never carried:
/// it is re-derived from the position so there is one writable source.
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HueChannelPlacementOverride {
    pub channel_id: u8,
    pub position_x: f32,
    pub position_y: f32,
    /// Absent on snapshots and requests written before height was carried, and
    /// whenever the local height is not known to be real — the bridge's own
    /// `z` is kept then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position_z: Option<f32>,
    /// Whose place it is, matched before `channel_id`. Absent on a place saved
    /// before keys were kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub light_key: Option<String>,
    /// What the user says the light is, which sets how much of the picture it takes. Absent: the
    /// bridge's word stands.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[serde(deserialize_with = "known_fixture")]
    pub fixture: Option<HueFixture>,
    /// Where on the picture the user has it look. Absent: where its place in the room says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[serde(deserialize_with = "known_look")]
    pub look_at: Option<HueLookAt>,
    #[serde(skip)]
    pub standing: PlaceStanding,
}

/// Which of two places one light has: a light that left waits in the room with
/// its place, and an older build that finds it again seeds it a second one.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PlaceStanding {
    /// In the room, and the user's: named, locked, or at a height they gave.
    #[default]
    Given,
    /// In the room with nothing given; the user's if it is not where the bridge
    /// has the light.
    Plain,
    /// Set aside.
    Waiting,
}

/// Evidence collected before a stream-lifecycle transition is allowed to
/// proceed, gating the runtime against half-configured state.
#[derive(Clone, Debug)]
pub struct HueRuntimeGateEvidence {
    pub bridge_configured: bool,
    pub credentials_valid: bool,
    pub area_selected: bool,
    pub readiness_current: bool,
    pub ready: bool,
    pub auth_invalid_evidence: bool,
    /// Why readiness said no, as wire tokens: the readiness `status.code` and,
    /// when a foreign session holds the area, `HUE_STREAM_NOT_READY_ACTIVE_STREAMER`.
    /// Appended to a gate-blocked status's `details` so the frontend can tell
    /// a busy area from an unreachable bridge without a new code.
    pub readiness_blockers: Vec<String>,
}

// ---------------------------------------------------------------------------
// Retry policy struct (definition + Default impl) — consumed by retry.rs
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub(crate) struct HueRetryPolicy {
    pub(crate) max_attempts: u8,
    pub(crate) base_backoff_ms: u64,
    pub(crate) cap_backoff_ms: u64,
}

impl Default for HueRetryPolicy {
    fn default() -> Self {
        Self {
            max_attempts: DEFAULT_RETRY_MAX_ATTEMPTS,
            base_backoff_ms: DEFAULT_RETRY_BASE_MS,
            cap_backoff_ms: DEFAULT_RETRY_CAP_MS,
        }
    }
}

// ---------------------------------------------------------------------------
// Runtime ownership types
// ---------------------------------------------------------------------------

pub(crate) struct HueRuntimeOwner {
    pub(crate) state: HueRuntimeState,
    pub(crate) active_stream: Option<HueActiveStreamContext>,
    /// The area of the last session, from its start on; `stream_area` says whether it still counts.
    pub(crate) session_area: Option<String>,
    pub(crate) reconnect_attempt: u8,
    pub(crate) user_override_pending: bool,
    /// Stops asked for so far, never the one a restart opens with. A start
    /// compares it across its readiness read to learn that one landed: the
    /// flag above cannot say, since a start clears it and a restart sets it.
    pub(crate) stops: u64,
    /// Sessions brought up so far, reconnects of one not counted. Whoever is
    /// still at work on an older one compares it (`overtaken`).
    pub(crate) sessions: u64,
    /// The session whose reconnect monitor is driving a restart
    /// (`internal_restart_stream`). Set under the runtime lock in the same
    /// atomic check-and-set the monitor uses to claim the restart, and
    /// cleared once that restart resolves (success or give-up). A monitor a
    /// newer session overtook holds its claim until its backoff ends; the
    /// newer session's claims over it, and each clears only its own.
    ///
    /// This is the monitor's *only* double-trigger guard. It must NOT be
    /// conflated with `state == Reconnecting`: the status poll
    /// (`refresh_hue_stream_status`) also marks the runtime `Reconnecting` via
    /// `register_transient_fault` to surface `TRANSIENT_RETRY_SCHEDULED` to
    /// the UI, but does so WITHOUT launching a restart. If the monitor keyed
    /// its guard off `Reconnecting`, a status poll winning the race would
    /// dead-end the monitor and strand the runtime in `Reconnecting` with
    /// `active_stream = None` forever. Keying off this claim lets the monitor
    /// still perform the restart in that case.
    ///
    /// Two readers besides the claim: the dead-sender probe leaves a death a
    /// claimed reconnect has already counted alone, and a stop that overtakes
    /// a reconnect mid-build waits for it to clear before touching the lights.
    pub(crate) reconnect_claim: Option<u64>,
    pub(crate) last_status: HueRuntimeStatus,
    pub(crate) retry_policy: HueRetryPolicy,
    /// Instant when the current stream session started (for uptime calculation).
    pub(crate) stream_started_at: Option<Instant>,
    /// Cumulative reconnect counters for the current app session.
    pub(crate) session_reconnect_total: u32,
    pub(crate) session_reconnect_success: u32,
    /// DTLS cipher negotiated during handshake (stored for telemetry).
    pub(crate) dtls_cipher: Option<String>,
    /// Instant when the current DTLS connection was established.
    pub(crate) dtls_connected_at: Option<Instant>,
    /// Last error code reported (for telemetry display).
    pub(crate) last_error_code: Option<String>,
    /// Instant of the last error (for "X min ago" display).
    pub(crate) last_error_at: Option<Instant>,
    /// Approximate packet send rate (updated by sender thread via shared atomic on telemetry read).
    pub(crate) packet_send_count: Arc<std::sync::atomic::AtomicU32>,
    /// Last time packet_send_count was sampled for rate calculation.
    pub(crate) packet_rate_sampled_at: Option<Instant>,
    pub(crate) packet_rate_last_count: u32,
    /// The area's lights as they were before this session first streamed.
    /// Survives reconnects, restarts of the same area and a `Failed` runtime;
    /// only a stop (or a start onto another area) takes it. See `light_restore`.
    pub(crate) light_restore: Option<HueLightRestore>,
    /// What a new session's restores take. Only a test changes it.
    pub(crate) restore_pace: RestorePace,
    /// The area's lights may have changed since `light_restore` was read (`let_go_of_hue_stream_on`):
    /// the next start puts those back and reads the area anew.
    pub(crate) restore_is_outdated: bool,
    /// `active_stream`'s output context as the ambilight worker sees it.
    pub(crate) output_live: Arc<HueOutputLive>,
}

impl HueRuntimeOwner {
    /// The user stopped it, or it stopped itself: whoever is still bringing a
    /// stream up, or waiting to bring one back, has been overtaken.
    pub(crate) fn has_ended(&self) -> bool {
        self.user_override_pending || !self.state.is_active()
    }

    /// A monitor is already bringing this session's stream back.
    pub(crate) fn is_reconnecting(&self) -> bool {
        self.reconnect_claim == Some(self.sessions)
    }

    /// `has_ended`, or a newer session has begun since `session`: a stop
    /// followed by a start leaves nothing else to see.
    pub(crate) fn overtaken(&self, session: u64) -> bool {
        self.has_ended() || self.sessions != session
    }

    /// Every production write of `active_stream` goes through here, so the
    /// worker's slot never disagrees with the stream the runtime holds.
    pub(crate) fn set_active_stream(&mut self, stream: Option<HueActiveStreamContext>) {
        self.output_live
            .publish(stream.as_ref().map(HueActiveStreamContext::output_context));
        if let Some(stream) = &stream {
            self.session_area = Some(stream.area_id.clone());
        }
        self.active_stream = stream;
        super::health::wake();
    }

    /// The area this session streams to, before its first stream is up and between two streams of it
    /// too: a reconnect goes back to the area it was started on, whatever has been saved since.
    pub(crate) fn stream_area(&self) -> Option<&str> {
        self.session_area
            .as_deref()
            .filter(|_| self.active_stream.is_some() || self.state.is_active())
    }
}

#[derive(Clone)]
pub(crate) struct HueActiveStreamContext {
    pub(crate) bridge_ip: String,
    pub(crate) username: String,
    pub(crate) area_id: String,
    pub(crate) channels: Vec<HueAreaChannel>,
    pub(crate) color_sender: HueColorSender,
    /// Whether this context uses real DTLS streaming (true) or HTTP fallback (false).
    pub(crate) uses_dtls: bool,
    /// Fires when the background sender thread exits. Used by `stop_hue_stream`
    /// to wait for graceful shutdown before reporting success or timeout.
    pub(crate) shutdown_signal: ShutdownSignal,
    /// One-shot dedupe primitive for the entertainment-configuration
    /// deactivation PUT. Shared by the sender thread (drains it during
    /// `close_notify` cleanup), the foreground `stop_hue_stream` Tauri
    /// command, and the reconnect monitor — whoever calls
    /// `try_acquire` first wins and performs the single PUT; later
    /// callers no-op. Introduced to fix the duplicate-PUT
    /// race that produced "phantom active streamer" 403s.
    pub(crate) deactivate_token: Arc<DeactivateToken>,
}

impl std::fmt::Debug for HueActiveStreamContext {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HueActiveStreamContext")
            .field("bridge_ip", &self.bridge_ip)
            .field("username", &REDACTED)
            .field("area_id", &self.area_id)
            .field("channels", &self.channels)
            .field("color_sender", &self.color_sender)
            .field("uses_dtls", &self.uses_dtls)
            .field("shutdown_signal", &self.shutdown_signal)
            .field("deactivate_token", &self.deactivate_token)
            .finish()
    }
}

impl HueActiveStreamContext {
    fn output_context(&self) -> HueActiveOutputContext {
        HueActiveOutputContext {
            channels: self.channels.clone(),
            color_sender: self.color_sender.clone(),
        }
    }
}

/// Lock-free snapshot of the channels + sender needed to push color, read by
/// the ambilight worker without touching the runtime mutex.
#[derive(Clone, Debug)]
pub struct HueActiveOutputContext {
    pub channels: Vec<HueAreaChannel>,
    pub color_sender: HueColorSender,
}

/// The live stream's output context, shared with the running ambilight worker
/// so that a reconnect, a restart or a stop reaches it without a mode change.
/// Same shape as the lighting worker's `RoomGeometryLive`: the worker reads
/// `generation` once per frame and takes the lock only when it moved, and the
/// generation stored under the lock is the one it records as seen.
///
/// Mirrors `HueRuntimeOwner::active_stream` and is written with it in
/// `set_active_stream`. Its copy of the sender is one of the handles the
/// sender waits out before it exits — see docs/architecture/hue.md.
///
/// It also holds the running Solid mode's colour, because no worker re-sends
/// that: a stream published while one is held is sent it at once.
#[derive(Debug)]
pub struct HueOutputLive {
    generation: AtomicU64,
    slot: Mutex<HueOutputSlot>,
    wake: WorkerWake,
}

#[derive(Debug, Default)]
struct HueOutputSlot {
    generation: u64,
    context: Option<HueActiveOutputContext>,
    solid: Option<HueSolidColor>,
}

impl HueOutputSlot {
    fn send_solid(&self) -> Result<(), &'static str> {
        let Some(context) = &self.context else {
            return Err(HUE_OUTPUT_CONTEXT_MISSING);
        };
        if context.channels.is_empty() {
            return Err("HUE_COLOR_APPLY_SKIPPED_NO_LIGHTS");
        }
        if let Some(color) = &self.solid {
            color.send_to(&context.color_sender, &context.channels);
        }
        Ok(())
    }
}

/// No stream is up to take the colour.
pub(crate) const HUE_OUTPUT_CONTEXT_MISSING: &str = "HUE_OUTPUT_CONTEXT_MISSING";

impl HueOutputLive {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            generation: AtomicU64::new(0),
            slot: Mutex::default(),
            wake: WorkerWake::default(),
        })
    }

    /// Every stream that comes or goes from here on wakes the worker that waits on `slot`. One that
    /// goes too: its sender cannot exit before the worker lets go of its handle.
    pub(crate) fn wakes(&self, slot: Option<&Arc<LatestFrame>>) {
        self.wake.attach(slot);
    }

    /// Production writes go through `HueRuntimeOwner::set_active_stream`.
    pub(crate) fn publish(&self, context: Option<HueActiveOutputContext>) {
        let replaced = {
            let mut slot = self.lock();
            let next = slot.generation.wrapping_add(1);
            slot.generation = next;
            self.generation.store(next, Ordering::Relaxed);
            let replaced = std::mem::replace(&mut slot.context, context);
            // Under the lock, so a retune cannot land between the two.
            let _ = slot.send_solid();
            replaced
        };
        drop(replaced);
        self.wake.poke();
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HueOutputSlot> {
        self.slot.lock().unwrap_or_else(|err| err.into_inner())
    }

    /// Sends the running Solid mode's colour to every channel and keeps it for
    /// the streams that follow. An `Err` says why nothing took it now; it is
    /// kept all the same. Never blocks.
    pub(crate) fn hold_solid(&self, color: HueSolidColor) -> Result<(), &'static str> {
        let mut slot = self.lock();
        slot.solid = Some(color);
        slot.send_solid()
    }

    /// The Solid mode ended, or Hue was stopped: the next stream starts clean.
    pub(crate) fn release_solid(&self) {
        self.lock().solid = None;
    }

    pub(crate) fn generation(&self) -> u64 {
        self.generation.load(Ordering::Relaxed)
    }

    pub(crate) fn snapshot(&self) -> (u64, Option<HueActiveOutputContext>) {
        let slot = self.lock();
        (slot.generation, slot.context.clone())
    }

    pub(crate) fn current(&self) -> Option<HueActiveOutputContext> {
        self.snapshot().1
    }

    /// A slot no runtime writes to, already holding `context`.
    #[cfg(test)]
    pub(crate) fn holding(context: HueActiveOutputContext) -> Arc<Self> {
        let live = Self::new();
        live.publish(Some(context));
        live
    }
}

/// Held by the lighting runtime while a Solid mode drives Hue, and dropped
/// before whatever runs next: no later stream is then sent its colour.
pub(crate) struct HueSolidHold(Arc<HueOutputLive>);

impl HueSolidHold {
    pub(crate) fn over(live: &Arc<HueOutputLive>) -> Self {
        Self(Arc::clone(live))
    }
}

impl Drop for HueSolidHold {
    fn drop(&mut self) {
        self.0.release_solid();
    }
}

impl Default for HueRuntimeOwner {
    fn default() -> Self {
        Self {
            state: HueRuntimeState::Idle,
            active_stream: None,
            session_area: None,
            reconnect_attempt: 0,
            user_override_pending: false,
            stops: 0,
            sessions: 0,
            reconnect_claim: None,
            last_status: status_with(
                HueRuntimeState::Idle,
                "HUE_STREAM_IDLE",
                "Hue runtime is idle.",
                None,
                HueRuntimeTriggerSource::System,
            ),
            retry_policy: HueRetryPolicy::default(),
            stream_started_at: None,
            session_reconnect_total: 0,
            session_reconnect_success: 0,
            dtls_cipher: None,
            dtls_connected_at: None,
            last_error_code: None,
            last_error_at: None,
            packet_send_count: Arc::new(std::sync::atomic::AtomicU32::new(0)),
            packet_rate_sampled_at: None,
            packet_rate_last_count: 0,
            light_restore: None,
            restore_pace: RestorePace::default(),
            restore_is_outdated: false,
            output_live: HueOutputLive::new(),
        }
    }
}

/// Tauri-managed handle wrapping the mutex-guarded `HueRuntimeOwner`.
pub struct HueRuntimeStateStore {
    pub(crate) runtime: Arc<Mutex<HueRuntimeOwner>>,
    /// Held by `stop_hue_stream` from its first lock until the light restore
    /// has finished. The runtime reads `Idle` for all of that, so without it a
    /// start could snapshot lights the restore had not reached yet and later
    /// write that half-restored state back. See docs/architecture/hue.md.
    pub(crate) stop_in_flight: Arc<tokio::sync::Mutex<()>>,
    output_live: Arc<HueOutputLive>,
    /// Held over the writes that take lights out of an area, or the area itself away.
    area_writes: tokio::sync::Mutex<()>,
    /// The areas starts are at work on. A session has its area only once readiness has answered.
    opening: Mutex<Vec<String>>,
    #[cfg(test)]
    held_off: std::sync::atomic::AtomicUsize,
}

/// No start reads its area until this is dropped (`hold_starts_off`).
pub(crate) type StartsHeldOff<'a> = tokio::sync::MutexGuard<'a, ()>;

/// A start at work on its area, until dropped.
pub(crate) struct OpeningArea<'a> {
    store: &'a HueRuntimeStateStore,
    area_id: String,
}

impl Drop for OpeningArea<'_> {
    fn drop(&mut self) {
        let mut opening = self.store.opening();
        if let Some(at) = opening.iter().position(|id| *id == self.area_id) {
            opening.swap_remove(at);
        }
    }
}

impl Default for HueRuntimeStateStore {
    fn default() -> Self {
        Self::with_runtime(HueRuntimeOwner::default())
    }
}

impl HueRuntimeStateStore {
    fn with_runtime(owner: HueRuntimeOwner) -> Self {
        let output_live = Arc::clone(&owner.output_live);
        Self {
            runtime: Arc::new(Mutex::new(owner)),
            stop_in_flight: Arc::new(tokio::sync::Mutex::new(())),
            output_live,
            area_writes: tokio::sync::Mutex::default(),
            opening: Mutex::default(),
            #[cfg(test)]
            held_off: Default::default(),
        }
    }

    fn opening(&self) -> std::sync::MutexGuard<'_, Vec<String>> {
        self.opening.lock().unwrap_or_else(|gone| gone.into_inner())
    }

    /// The first step of a start, before it reads the area: waits for a write that is changing or
    /// deleting one, and lets none begin on this one until the guard goes.
    pub(crate) async fn open_area(&self, area_id: &str) -> OpeningArea<'_> {
        #[cfg(test)]
        self.held_off.fetch_add(1, Ordering::SeqCst);
        let _no_write = self.area_writes.lock().await;
        #[cfg(test)]
        self.held_off.fetch_sub(1, Ordering::SeqCst);
        self.opening().push(area_id.to_string());
        OpeningArea {
            store: self,
            area_id: area_id.to_string(),
        }
    }

    pub(crate) fn is_opening(&self, area_id: &str) -> bool {
        self.opening().iter().any(|id| id == area_id)
    }

    /// How many starts wait for a write to be over.
    #[cfg(test)]
    pub(crate) fn starts_held_off(&self) -> usize {
        self.held_off.load(Ordering::SeqCst)
    }

    /// While this is held no start reads its area. Whoever holds it looks first whether one is
    /// already at work there, and never waits for the lighting's turn: a start may hold that.
    pub(crate) async fn hold_starts_off(&self) -> StartsHeldOff<'_> {
        self.area_writes.lock().await
    }

    /// A runtime that streams into `live`, the slot of a fake driver.
    #[cfg(test)]
    pub(crate) fn streaming_into(live: Arc<HueOutputLive>) -> Self {
        Self::with_runtime(HueRuntimeOwner {
            output_live: live,
            ..HueRuntimeOwner::default()
        })
    }

    /// The slot a running ambilight worker follows, without the runtime lock.
    pub fn output_live(&self) -> Arc<HueOutputLive> {
        Arc::clone(&self.output_live)
    }

    /// `HueRuntimeOwner::stream_area`.
    pub(crate) fn stream_area(&self) -> Option<String> {
        let owner = acquire_hue_runtime(&self.runtime);
        owner.stream_area().map(str::to_string)
    }

    /// Clone the shared runtime handle for use outside the Tauri `State<>`
    /// extractor (e.g. background tasks like the reconnect monitor).
    pub fn runtime_arc(&self) -> Arc<Mutex<HueRuntimeOwner>> {
        Arc::clone(&self.runtime)
    }

    /// Wait for a stop in flight, restore included, to finish. Starts call
    /// this before anything reads the bridge; it does not hold anything, so a
    /// later stop can still overtake the start it let through.
    pub(crate) async fn wait_for_stop_to_settle(&self) {
        drop(self.stop_in_flight.lock().await);
    }
}

// ---------------------------------------------------------------------------
// Lock-acquisition + status-construction helpers
// ---------------------------------------------------------------------------

/// Acquire the Hue runtime mutex, recovering from poison if a previous holder
/// panicked.  This ensures a single panic inside the lock does not permanently
/// brick the Hue subsystem for the rest of the application lifetime.
pub(crate) fn acquire_hue_runtime(
    runtime: &Mutex<HueRuntimeOwner>,
) -> std::sync::MutexGuard<'_, HueRuntimeOwner> {
    runtime.lock().unwrap_or_else(|poison| {
        error!("Hue runtime mutex was poisoned — recovering from poison guard.");
        poison.into_inner()
    })
}

pub(crate) fn status_with(
    state: HueRuntimeState,
    code: &str,
    message: &str,
    details: Option<String>,
    trigger_source: HueRuntimeTriggerSource,
) -> HueRuntimeStatus {
    HueRuntimeStatus {
        state,
        code: code.to_string(),
        message: message.to_string(),
        details,
        remaining_attempts: None,
        next_attempt_ms: None,
        action_hint: None,
        trigger_source,
    }
}

pub(crate) fn make_result(owner: &HueRuntimeOwner) -> HueRuntimeCommandResult {
    HueRuntimeCommandResult {
        active: owner.state.is_active(),
        status: owner.last_status.clone(),
    }
}

// ---------------------------------------------------------------------------
// Per-channel apply helper
// ---------------------------------------------------------------------------

/// Send individual colours per channel (ambilight path).
/// `channel_colors` must be ordered the same as `context.channels`.
/// `Err` when the context has no channels. Never blocks the caller.
pub(crate) fn apply_hue_channels_with_context(
    context: &HueActiveOutputContext,
    channel_colors: Vec<HueRgb>,
    brightness: f32,
    motion: HueMotion,
) -> Result<(), String> {
    if context.channels.is_empty() {
        return Err("HUE_COLOR_APPLY_SKIPPED_NO_LIGHTS".to_string());
    }
    context
        .color_sender
        .try_send_channels(channel_colors, brightness, motion);
    Ok(())
}

/// Does a live stream of THIS process hold this bridge's area? Read by the
/// readiness poll so the bridge's `active_streamer` for our own running stream
/// is not reported as a foreign client holding the area.
///
/// Deliberately narrow: `Running` with a sender that has not exited. A session
/// left on the bridge by an earlier process (an unclean exit) holds the area
/// under the same application key, and must keep reading as busy — nobody has
/// shown the bridge accepts a fresh start over it.
pub(crate) fn streams_area(
    runtime_state: &HueRuntimeStateStore,
    bridge_ip: &str,
    area_id: &str,
) -> bool {
    let owner = acquire_hue_runtime(&runtime_state.runtime);
    owner.state == HueRuntimeState::Running
        && owner.active_stream.as_ref().is_some_and(|stream| {
            stream.bridge_ip == bridge_ip
                && stream.area_id == area_id
                && !is_shutdown_signaled(&stream.shutdown_signal)
        })
}

/// Lock-only fast-path lookup of channel info from the runtime owner. Returns
/// `Some(info)` if the active stream already has channel data for the
/// requested area; the caller falls back to `fetch_area_channels` only when
/// this returns `None`. The area check is load-bearing: the frontend persists
/// channel overrides keyed by the area id it asked for, so a wrong answer here
/// survives restart.
pub(crate) fn channels_to_info_via_owner(
    runtime_state: &HueRuntimeStateStore,
    area_id: &str,
) -> Option<Vec<super::frame::HueAreaChannelInfo>> {
    let owner = acquire_hue_runtime(&runtime_state.runtime);
    owner
        .active_stream
        .as_ref()
        .filter(|stream| stream.area_id == area_id && !stream.channels.is_empty())
        .map(|stream| super::frame::channels_to_info(&stream.channels))
}

#[cfg(test)]
pub(crate) mod test_helpers {
    //! Shared test fixtures for the `commands::hue` submodules. Each one's
    //! `#[cfg(test)] mod tests` block reaches in here so the fixtures live
    //! in one place and stay in lockstep with `HueRuntimeOwner` /
    //! `HueActiveStreamContext` field changes.

    use super::super::frame::{HueAreaChannel, HueColorSender, HueColorUpdate, HueScreenRegion};
    use super::super::sender::{new_shutdown_signal, DeactivateToken};
    use super::{HueActiveStreamContext, HueRuntimeGateEvidence, StartHueStreamRequest};
    use crate::commands::hue_onboarding::{HueStreamReadiness, HueStreamReadinessResponse};
    use crate::commands::status::CommandStatus;

    pub(crate) fn session_of(runtime: &std::sync::Mutex<super::HueRuntimeOwner>) -> u64 {
        super::acquire_hue_runtime(runtime).sessions
    }

    pub(crate) fn stream_request(bridge_ip: &str, area_id: &str) -> StartHueStreamRequest {
        StartHueStreamRequest {
            bridge_ip: bridge_ip.to_string(),
            username: "app-key".to_string(),
            client_key: String::new(),
            area_id: area_id.to_string(),
            trigger_source: None,
            channel_placements: None,
        }
    }

    pub(crate) fn readiness(
        code: &str,
        ready: bool,
        reasons: &[&str],
    ) -> HueStreamReadinessResponse {
        HueStreamReadinessResponse {
            status: CommandStatus::new(code, "", None),
            readiness: HueStreamReadiness {
                ready,
                reasons: reasons.iter().map(|reason| reason.to_string()).collect(),
            },
        }
    }

    pub(crate) fn strict_gate_ready() -> HueRuntimeGateEvidence {
        HueRuntimeGateEvidence {
            bridge_configured: true,
            credentials_valid: true,
            area_selected: true,
            readiness_current: true,
            ready: true,
            auth_invalid_evidence: false,
            readiness_blockers: Vec::new(),
        }
    }

    pub(crate) fn strict_gate_missing_readiness() -> HueRuntimeGateEvidence {
        HueRuntimeGateEvidence {
            bridge_configured: true,
            credentials_valid: true,
            area_selected: true,
            readiness_current: false,
            ready: false,
            auth_invalid_evidence: false,
            readiness_blockers: vec!["HUE_STREAM_READINESS_FAILED".to_string()],
        }
    }

    /// Helper: build a dummy `HueActiveStreamContext` for tests that need one
    /// without spawning a real background thread.
    pub(crate) fn dummy_active_stream_context() -> HueActiveStreamContext {
        HueActiveStreamContext {
            bridge_ip: "192.168.1.2".to_string(),
            username: "username".to_string(),
            area_id: "area".to_string(),
            channels: vec![HueAreaChannel {
                channel_id: 0,
                light_key: None,
                bridge_position: None,
                light_ids: vec!["light-1".to_string()],
                screen_region: HueScreenRegion::Center,
                position_x: 0.0,
                position_y: 0.0,
                position_z: None,
                fixture: None,
            }],
            color_sender: HueColorSender::with_mailbox(1).0,
            uses_dtls: false,
            shutdown_signal: new_shutdown_signal(),
            deactivate_token: DeactivateToken::new(),
        }
    }

    /// Same as `dummy_active_stream_context` but hands back the receiver so a
    /// test can assert what actually reached the sender thread.
    pub(crate) fn observable_active_stream_context() -> (
        HueActiveStreamContext,
        std::sync::mpsc::Receiver<HueColorUpdate>,
    ) {
        let (color_sender, rx) = HueColorSender::recording(1);
        let mut ctx = dummy_active_stream_context();
        ctx.color_sender = color_sender;
        (ctx, rx)
    }

    /// Every write of a stand-in DTLS socket, in order.
    #[derive(Clone, Default)]
    pub(crate) struct PacketLog(std::sync::Arc<std::sync::Mutex<Vec<Vec<u8>>>>);

    impl PacketLog {
        pub(crate) fn packets(&self) -> Vec<Vec<u8>> {
            self.0.lock().expect("packets").clone()
        }
    }

    impl std::io::Write for PacketLog {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().expect("packets").push(buf.to_vec());
            Ok(buf.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    /// A DTLS stream whose real send loop writes to `socket`, one channel per
    /// entry of `lights`.
    pub(crate) fn live_stream_context<W>(
        bridge_ip: &str,
        lights: &[&[&str]],
        mut socket: W,
    ) -> HueActiveStreamContext
    where
        W: std::io::Write + Send + 'static,
    {
        use super::super::sender::{
            signal_shutdown_complete, DtlsSendLoop, HUE_SENDER_MIN_INTERVAL_MS,
        };
        use std::time::Duration;

        let mut context = dummy_active_stream_context();
        context.bridge_ip = bridge_ip.to_string();
        context.uses_dtls = true;
        context.channels = lights
            .iter()
            .enumerate()
            .map(|(index, ids)| HueAreaChannel {
                channel_id: index as u8,
                light_key: None,
                bridge_position: None,
                light_ids: ids.iter().map(|id| id.to_string()).collect(),
                ..context.channels[0].clone()
            })
            .collect();
        let (color_sender, rx) = HueColorSender::with_mailbox(context.channels.len());
        context.color_sender = color_sender;
        let channels = context.channels.clone();
        let shutdown = std::sync::Arc::clone(&context.shutdown_signal);
        std::thread::spawn(move || {
            DtlsSendLoop {
                area_id: "area",
                channels: &channels,
                light_metadata: &std::collections::HashMap::new(),
                packet_counter: &std::sync::atomic::AtomicU32::new(0),
                deactivate_token: &DeactivateToken::new(),
                min_interval: Duration::from_millis(HUE_SENDER_MIN_INTERVAL_MS),
                keepalive: Duration::from_secs(60),
                pulse_length: Duration::from_secs(4),
            }
            .run(&mut socket, &rx);
            signal_shutdown_complete(&shutdown);
        });
        context
    }
}

#[cfg(test)]
mod tests {
    use super::test_helpers::dummy_active_stream_context;
    use super::*;

    /// A stray `{:?}` in a log line must not print either key.
    #[test]
    fn key_carrying_runtime_structs_do_not_print_their_keys() {
        let request = StartHueStreamRequest {
            bridge_ip: "192.168.1.2".to_string(),
            username: "secret-app-key".to_string(),
            client_key: "secret-client-key".to_string(),
            area_id: "area".to_string(),
            trigger_source: None,
            channel_placements: None,
        };
        let mut context = dummy_active_stream_context();
        context.username = "secret-app-key".to_string();
        let restore = HueLightRestore {
            bridge_ip: "192.168.1.2".to_string(),
            username: "secret-app-key".to_string(),
            area_id: "area".to_string(),
            lights: Vec::new(),
            pace: RestorePace::default(),
        };
        for printed in [
            format!("{request:?}"),
            format!("{context:?}"),
            format!("{restore:?}"),
        ] {
            assert!(!printed.contains("secret-"), "{printed}");
            assert!(printed.contains("192.168.1.2"), "{printed}");
        }
    }
    // ---------------------------------------------------------------------
    // channels_to_info_via_owner — the cache answers an identity question, so
    // it has to prove it matched the area it was asked about.
    // ---------------------------------------------------------------------

    fn store_with(owner: HueRuntimeOwner) -> HueRuntimeStateStore {
        HueRuntimeStateStore::with_runtime(owner)
    }

    #[test]
    fn a_running_stream_owns_only_its_own_bridge_and_area() {
        let store = store_with(HueRuntimeOwner {
            state: HueRuntimeState::Running,
            active_stream: Some(dummy_active_stream_context()),
            ..Default::default()
        });

        assert!(streams_area(&store, "192.168.1.2", "area"));
        assert!(!streams_area(&store, "192.168.1.2", "another-area"));
        assert!(!streams_area(&store, "192.168.1.3", "area"));
    }

    /// Only a live stream of this process counts. A context in any other
    /// state — including mid-start and mid-reconnect — is not proof that the
    /// area's streamer is us.
    #[test]
    fn a_runtime_that_is_not_running_owns_nothing() {
        for state in [
            HueRuntimeState::Idle,
            HueRuntimeState::Starting,
            HueRuntimeState::Reconnecting,
            HueRuntimeState::Stopping,
            HueRuntimeState::Failed,
        ] {
            let store = store_with(HueRuntimeOwner {
                state: state.clone(),
                active_stream: Some(dummy_active_stream_context()),
                ..Default::default()
            });
            assert!(!streams_area(&store, "192.168.1.2", "area"), "{state:?}");
        }
    }

    /// A `Running` label over a sender that already exited is a stream this
    /// process no longer has; the bridge's streamer must read as foreign.
    #[test]
    fn a_running_label_over_an_exited_sender_owns_nothing() {
        let context = dummy_active_stream_context();
        super::super::sender::signal_shutdown_complete(&context.shutdown_signal);
        let store = store_with(HueRuntimeOwner {
            state: HueRuntimeState::Running,
            active_stream: Some(context),
            ..Default::default()
        });
        assert!(!streams_area(&store, "192.168.1.2", "area"));
    }

    /// A fresh process has no stream, so a session an earlier process left on
    /// the bridge keeps reading as busy (the boot retry relies on this).
    #[test]
    fn a_fresh_runtime_owns_nothing() {
        let store = HueRuntimeStateStore::default();
        assert!(!streams_area(&store, "192.168.1.2", "area"));
    }

    /// The area picker read the bridge's `active_streamer` raw, so while we
    /// streamed, our own area was listed as held by another app.
    #[test]
    fn the_area_list_does_not_flag_the_area_our_own_stream_holds() {
        use crate::commands::hue_onboarding::{clear_own_stream, HueEntertainmentArea};

        let held = |id: &str| HueEntertainmentArea {
            id: id.to_string(),
            name: id.to_string(),
            room_name: None,
            kind: "screen".to_string(),
            channel_count: 2,
            light_count: 2,
            active_streamer: true,
        };
        let store = store_with(HueRuntimeOwner {
            state: HueRuntimeState::Running,
            active_stream: Some(dummy_active_stream_context()),
            ..Default::default()
        });

        let mut areas = vec![held("area"), held("another-area")];
        clear_own_stream(&mut areas, "192.168.1.2", &store);
        assert!(!areas[0].active_streamer, "our own stream");
        assert!(areas[1].active_streamer, "another app's stream");

        let mut elsewhere = vec![held("area")];
        clear_own_stream(&mut elsewhere, "192.168.1.3", &store);
        assert!(
            elsewhere[0].active_streamer,
            "same area id on another bridge"
        );

        let mut idle = vec![held("area")];
        clear_own_stream(&mut idle, "192.168.1.2", &HueRuntimeStateStore::default());
        assert!(idle[0].active_streamer, "no stream of ours");
    }

    #[test]
    fn active_stream_answers_only_for_its_own_area() {
        let store = store_with(HueRuntimeOwner {
            active_stream: Some(dummy_active_stream_context()),
            ..Default::default()
        });

        assert!(channels_to_info_via_owner(&store, "area").is_some());
        assert!(channels_to_info_via_owner(&store, "another-area").is_none());
    }

    #[test]
    fn an_empty_channel_list_is_not_an_answer() {
        let mut stream = dummy_active_stream_context();
        stream.channels.clear();
        let store = store_with(HueRuntimeOwner {
            active_stream: Some(stream),
            ..Default::default()
        });

        assert!(channels_to_info_via_owner(&store, "area").is_none());
    }
}
