//! Bounded-retry policy + state-machine transition fns for the Hue runtime.
//!
//! Carved out of the original `hue_stream_lifecycle.rs`. This module is the
//! single home of:
//!
//! - `next_backoff_ms` (exponential backoff, capped) for the
//!   `Reconnecting → Reconnecting → Failed` ladder.
//! - `register_transient_fault`, `register_area_taken_over` and
//!   `register_auth_invalid` — the fault transitions to `Reconnecting` /
//!   `Failed`.
//! - `start_with_evidence` — the strict-gate state transition consumed by
//!   `start_hue_stream` and `restart_hue_stream`.
//! - `status_refresh_with_evidence` — the periodic poll path used by
//!   `get_hue_stream_status`.
//! - `stop_with_timeout` — the synchronous cleanup that drops both
//!   `active_stream` and `persistent_sender` so the background mpsc
//!   channel can close.

use std::time::Instant;

use super::state_store::{
    make_result, status_with, HueRetryPolicy, HueRuntimeActionHint, HueRuntimeCommandResult,
    HueRuntimeGateEvidence, HueRuntimeOwner, HueRuntimeState, HueRuntimeTriggerSource,
};

pub(crate) fn next_backoff_ms(policy: &HueRetryPolicy, attempt_index: u8) -> u64 {
    let exponent = u32::from(attempt_index.saturating_sub(1));
    let factor = 2_u64.saturating_pow(exponent);
    let raw = policy.base_backoff_ms.saturating_mul(factor);
    raw.min(policy.cap_backoff_ms)
}

/// `Failed` is a stopped stream (docs/architecture/hue.md): dropping the
/// runtime's handles and publishing `None` to the worker's slot is what ends
/// the sender, which deactivates the area itself on the way out.
fn let_go_of_the_stream(owner: &mut HueRuntimeOwner) {
    owner.set_active_stream(None);
    owner.persistent_sender = None;
}

pub(crate) fn register_transient_fault(
    owner: &mut HueRuntimeOwner,
    details: &str,
    trigger_source: HueRuntimeTriggerSource,
) -> HueRuntimeCommandResult {
    if owner.user_override_pending {
        owner.state = HueRuntimeState::Idle;
        owner.last_status = status_with(
            HueRuntimeState::Idle,
            "HUE_STOPPED_BY_USER",
            "User action canceled reconnect workflow.",
            None,
            trigger_source,
        );
        return make_result(owner);
    }

    owner.state = HueRuntimeState::Reconnecting;
    let next_attempt_index = owner.reconnect_attempt.saturating_add(1);
    if next_attempt_index >= owner.retry_policy.max_attempts {
        owner.reconnect_attempt = owner.retry_policy.max_attempts;
        owner.state = HueRuntimeState::Failed;
        let_go_of_the_stream(owner);
        owner.last_status = status_with(
            HueRuntimeState::Failed,
            "TRANSIENT_RETRY_EXHAUSTED",
            "Transient retry budget exhausted. Hue runtime moved to failed state.",
            Some(details.to_string()),
            trigger_source,
        );
        owner.last_status.action_hint = Some(HueRuntimeActionHint::Retry);
        owner.last_status.remaining_attempts = Some(0);
        owner.last_status.next_attempt_ms = None;
        return make_result(owner);
    }

    owner.reconnect_attempt = next_attempt_index;
    owner.last_status = status_with(
        HueRuntimeState::Reconnecting,
        "TRANSIENT_RETRY_SCHEDULED",
        "Hue runtime scheduled bounded reconnect attempt.",
        Some(details.to_string()),
        trigger_source,
    );
    owner.last_status.action_hint = Some(HueRuntimeActionHint::Reconnect);
    owner.last_status.remaining_attempts = Some(
        owner
            .retry_policy
            .max_attempts
            .saturating_sub(owner.reconnect_attempt),
    );
    owner.last_status.next_attempt_ms = Some(next_backoff_ms(
        &owner.retry_policy,
        owner.reconnect_attempt,
    ));
    // Record error for telemetry.
    owner.last_error_code = Some(owner.last_status.code.clone());
    owner.last_error_at = Some(Instant::now());
    make_result(owner)
}

/// A reconnect found another app streaming the area. Terminal, like an
/// exhausted budget, but named for what happened; a user stop still wins.
pub(crate) fn register_area_taken_over(
    owner: &mut HueRuntimeOwner,
    details: &str,
) -> HueRuntimeCommandResult {
    if owner.user_override_pending {
        return make_result(owner);
    }
    owner.state = HueRuntimeState::Failed;
    owner.reconnect_attempt = owner.retry_policy.max_attempts;
    owner.last_status = status_with(
        HueRuntimeState::Failed,
        "HUE_AREA_TAKEN_OVER",
        "Another app started streaming to the entertainment area.",
        Some(details.to_string()),
        HueRuntimeTriggerSource::System,
    );
    owner.last_status.action_hint = Some(HueRuntimeActionHint::Retry);
    owner.last_status.remaining_attempts = Some(0);
    owner.last_status.next_attempt_ms = None;
    owner.last_error_code = Some(owner.last_status.code.clone());
    owner.last_error_at = Some(Instant::now());
    make_result(owner)
}

pub(crate) fn register_auth_invalid(
    owner: &mut HueRuntimeOwner,
    details: &str,
    trigger_source: HueRuntimeTriggerSource,
) -> HueRuntimeCommandResult {
    owner.state = HueRuntimeState::Failed;
    let_go_of_the_stream(owner);
    owner.last_status = status_with(
        HueRuntimeState::Failed,
        "AUTH_INVALID_CREDENTIALS",
        "Hue credentials are invalid and require repair.",
        Some(details.to_string()),
        trigger_source,
    );
    owner.last_status.action_hint = Some(HueRuntimeActionHint::Repair);
    owner.last_status.remaining_attempts = Some(0);
    owner.last_status.next_attempt_ms = None;
    // Record error for telemetry.
    owner.last_error_code = Some(owner.last_status.code.clone());
    owner.last_error_at = Some(Instant::now());
    make_result(owner)
}

pub(crate) fn start_with_evidence(
    owner: &mut HueRuntimeOwner,
    evidence: &HueRuntimeGateEvidence,
    trigger_source: HueRuntimeTriggerSource,
) -> HueRuntimeCommandResult {
    owner.user_override_pending = false;

    if owner.state.is_active() {
        let noop = status_with(
            owner.state.clone(),
            "HUE_START_NOOP_ALREADY_ACTIVE",
            "Hue runtime already active. Start request is a no-op.",
            None,
            trigger_source,
        );
        // A start landing mid-retry must not relabel the runtime Running:
        // nothing streams until the monitor reconnects, and the retry status
        // (attempts left, next backoff) is what the UI reports meanwhile.
        if owner.state == HueRuntimeState::Running {
            owner.last_status = noop.clone();
        }
        let mut result = make_result(owner);
        result.status = noop;
        return result;
    }

    if evidence.auth_invalid_evidence {
        owner.state = HueRuntimeState::Failed;
        owner.set_active_stream(None);
        owner.last_status = status_with(
            HueRuntimeState::Failed,
            "AUTH_INVALID_CREDENTIALS",
            "Hue credentials are invalid. Re-pair is required before starting stream.",
            Some("Bridge returned explicit auth-invalid evidence.".to_string()),
            trigger_source,
        );
        owner.last_status.action_hint = Some(HueRuntimeActionHint::Repair);
        return make_result(owner);
    }

    let strict_gate_ok = evidence.bridge_configured
        && evidence.credentials_valid
        && evidence.area_selected
        && evidence.readiness_current
        && evidence.ready;

    if !strict_gate_ok {
        return block_start(owner, evidence, trigger_source);
    }

    owner.reconnect_attempt = 0;
    owner.state = HueRuntimeState::Starting;
    owner.last_status = status_with(
        HueRuntimeState::Starting,
        "HUE_STREAM_STARTING",
        "Hue runtime is starting.",
        None,
        trigger_source.clone(),
    );

    owner.state = HueRuntimeState::Running;
    owner.last_status = status_with(
        HueRuntimeState::Running,
        "HUE_STREAM_RUNNING",
        "Hue runtime is running.",
        None,
        trigger_source,
    );
    make_result(owner)
}

/// The strict gate's refusal: `Idle`, with what was missing in `details`.
pub(crate) fn block_start(
    owner: &mut HueRuntimeOwner,
    evidence: &HueRuntimeGateEvidence,
    trigger_source: HueRuntimeTriggerSource,
) -> HueRuntimeCommandResult {
    let mut missing = Vec::new();
    if !evidence.bridge_configured {
        missing.push("bridge");
    }
    if !evidence.credentials_valid {
        missing.push("credentials");
    }
    if !evidence.area_selected {
        missing.push("area");
    }
    if !evidence.readiness_current {
        missing.push("readiness");
    }
    if evidence.readiness_current && !evidence.ready {
        missing.push("ready");
    }

    // The blocker tokens are a wire contract (documented on
    // `CONFIG_NOT_READY_GATE_BLOCKED` in hue.ts): the frontend tells a
    // busy area from an unreachable bridge by them. Keep them verbatim.
    let mut details = format!("Missing prerequisites: {}", missing.join(", "));
    if !evidence.readiness_blockers.is_empty() {
        details.push_str("; readiness: ");
        details.push_str(&evidence.readiness_blockers.join(", "));
    }

    owner.state = HueRuntimeState::Idle;
    owner.set_active_stream(None);
    owner.last_status = status_with(
        HueRuntimeState::Idle,
        "CONFIG_NOT_READY_GATE_BLOCKED",
        "Hue stream start blocked by strict backend readiness gate.",
        Some(details),
        trigger_source,
    );
    owner.last_status.action_hint = Some(if !evidence.area_selected {
        HueRuntimeActionHint::AdjustArea
    } else {
        HueRuntimeActionHint::Revalidate
    });
    make_result(owner)
}

pub(crate) fn status_refresh_with_evidence(
    owner: &mut HueRuntimeOwner,
    evidence: &HueRuntimeGateEvidence,
    details: Option<String>,
) -> HueRuntimeCommandResult {
    if owner.user_override_pending || !owner.state.is_active() {
        return make_result(owner);
    }

    if evidence.auth_invalid_evidence {
        let reason =
            details.unwrap_or_else(|| "Hue readiness reported auth-invalid evidence.".to_string());
        return register_auth_invalid(owner, &reason, HueRuntimeTriggerSource::System);
    }

    if !evidence.readiness_current {
        let reason = details.unwrap_or_else(|| {
            "Hue readiness check reported a transient transport fault.".to_string()
        });
        return register_transient_fault(owner, &reason, HueRuntimeTriggerSource::System);
    }

    if !evidence.ready {
        owner.state = HueRuntimeState::Running;
        owner.last_status = status_with(
            HueRuntimeState::Running,
            "CONFIG_NOT_READY_GATE_BLOCKED",
            "Hue stream is active but area readiness is currently not satisfied.",
            details,
            HueRuntimeTriggerSource::System,
        );
        owner.last_status.action_hint = Some(HueRuntimeActionHint::Revalidate);
        owner.last_status.remaining_attempts = Some(
            owner
                .retry_policy
                .max_attempts
                .saturating_sub(owner.reconnect_attempt),
        );
        owner.last_status.next_attempt_ms = None;
        return make_result(owner);
    }

    owner.reconnect_attempt = 0;
    owner.state = HueRuntimeState::Running;
    owner.last_status = status_with(
        HueRuntimeState::Running,
        "HUE_STREAM_RUNNING",
        "Hue runtime is running.",
        details,
        HueRuntimeTriggerSource::System,
    );
    make_result(owner)
}

pub(crate) fn stop_with_timeout(
    owner: &mut HueRuntimeOwner,
    timed_out: bool,
    trigger_source: HueRuntimeTriggerSource,
) -> HueRuntimeCommandResult {
    owner.user_override_pending = true;
    owner.state = HueRuntimeState::Stopping;
    owner.last_status = status_with(
        HueRuntimeState::Stopping,
        "HUE_STREAM_STOPPING",
        "Hue runtime stop requested. Running deterministic cleanup.",
        Some("cleanup-order=stream-stop->state-restore".to_string()),
        trigger_source.clone(),
    );

    // Dropping active_stream (and thus the sender Arc) closes the mpsc channel,
    // which causes the background thread to exit. DTLS deactivation is performed
    // by the caller AFTER releasing the lock to avoid blocking the mutex on HTTP I/O.

    owner.reconnect_attempt = 0;
    owner.set_active_stream(None);
    // Drop persistent_sender so the background thread's mpsc channel closes
    // immediately (Arc refcount falls to zero). Without this, wait_for_shutdown
    // always times out because the thread's recv loop never sees Disconnected.
    owner.persistent_sender = None;
    owner.state = HueRuntimeState::Idle;
    if timed_out {
        owner.last_status = status_with(
            HueRuntimeState::Idle,
            "HUE_STOP_TIMEOUT_PARTIAL",
            "Hue runtime reached stop timeout; partial-stop cleanup reported.",
            Some("retry stop to ensure bridge state restore".to_string()),
            trigger_source,
        );
        owner.last_status.action_hint = Some(HueRuntimeActionHint::Retry);
    } else {
        owner.last_status = status_with(
            HueRuntimeState::Idle,
            "HUE_STREAM_STOPPED",
            "Hue runtime stopped and state restored to non-stream mode.",
            None,
            trigger_source,
        );
    }
    make_result(owner)
}

#[cfg(test)]
mod tests {
    use super::*;

    use super::super::state_store::test_helpers::{
        dummy_active_stream_context, observable_active_stream_context,
        strict_gate_missing_readiness, strict_gate_ready,
    };
    use super::super::state_store::HuePersistentSender;

    #[test]
    fn start_fails_with_config_not_ready_when_strict_gate_is_missing() {
        let mut owner = HueRuntimeOwner::default();
        let result = start_with_evidence(
            &mut owner,
            &strict_gate_missing_readiness(),
            HueRuntimeTriggerSource::ModeControl,
        );

        assert_eq!(result.status.code, "CONFIG_NOT_READY_GATE_BLOCKED");
        assert_eq!(result.status.state, HueRuntimeState::Idle);
        assert!(!result.active);
    }

    #[test]
    fn an_area_taken_over_mid_stream_fails_under_its_own_code() {
        let mut owner = HueRuntimeOwner {
            state: HueRuntimeState::Reconnecting,
            ..HueRuntimeOwner::default()
        };

        let result = register_area_taken_over(&mut owner, "held by another app");

        assert_eq!(result.status.code, "HUE_AREA_TAKEN_OVER");
        assert_eq!(result.status.state, HueRuntimeState::Failed);
        assert_eq!(result.status.remaining_attempts, Some(0));
        assert_eq!(owner.state, HueRuntimeState::Failed);
    }

    #[test]
    fn a_user_stop_outranks_a_take_over() {
        let mut owner = HueRuntimeOwner {
            state: HueRuntimeState::Idle,
            user_override_pending: true,
            ..HueRuntimeOwner::default()
        };

        let result = register_area_taken_over(&mut owner, "held by another app");

        assert_ne!(result.status.code, "HUE_AREA_TAKEN_OVER");
        assert_eq!(owner.state, HueRuntimeState::Idle);
    }

    /// The gate details are what the frontend reads to tell a busy area from
    /// an unreachable bridge; the tokens must arrive verbatim.
    #[test]
    fn a_gate_blocked_by_a_foreign_streamer_names_it_in_details() {
        let mut owner = HueRuntimeOwner::default();
        let mut busy = strict_gate_ready();
        busy.ready = false;
        busy.readiness_blockers = vec![
            "HUE_STREAM_NOT_READY".to_string(),
            "HUE_STREAM_NOT_READY_ACTIVE_STREAMER".to_string(),
        ];

        let result = start_with_evidence(&mut owner, &busy, HueRuntimeTriggerSource::ModeControl);

        assert_eq!(result.status.code, "CONFIG_NOT_READY_GATE_BLOCKED");
        assert_eq!(
            result.status.details.as_deref(),
            Some(
                "Missing prerequisites: ready; readiness: HUE_STREAM_NOT_READY, \
                 HUE_STREAM_NOT_READY_ACTIVE_STREAMER"
            )
        );
    }

    #[test]
    fn a_gate_blocked_by_an_unreachable_bridge_names_it_in_details() {
        let mut owner = HueRuntimeOwner::default();
        let result = start_with_evidence(
            &mut owner,
            &strict_gate_missing_readiness(),
            HueRuntimeTriggerSource::ModeControl,
        );

        let details = result.status.details.unwrap();
        assert!(details.contains("HUE_STREAM_READINESS_FAILED"), "{details}");
        assert!(!details.contains("ACTIVE_STREAMER"), "{details}");
    }

    /// Auth evidence wins over every other gate term: a revoked key must read
    /// as re-pair, never as a gate the user could clear by waiting.
    #[test]
    fn auth_evidence_on_the_gate_is_a_re_pair_not_a_block() {
        let mut owner = HueRuntimeOwner::default();
        let mut gate = strict_gate_ready();
        gate.ready = false;
        gate.auth_invalid_evidence = true;
        gate.readiness_blockers = vec!["AUTH_INVALID_RE_PAIR_REQUIRED".to_string()];

        let result = start_with_evidence(&mut owner, &gate, HueRuntimeTriggerSource::ModeControl);

        assert_eq!(result.status.code, "AUTH_INVALID_CREDENTIALS");
        assert_eq!(result.status.state, HueRuntimeState::Failed);
        assert_eq!(
            result.status.action_hint,
            Some(HueRuntimeActionHint::Repair)
        );
    }

    #[test]
    fn start_is_idempotent_while_starting_or_running() {
        let mut owner = HueRuntimeOwner::default();

        let _ = start_with_evidence(
            &mut owner,
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );
        let second = start_with_evidence(
            &mut owner,
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );

        assert_eq!(second.status.code, "HUE_START_NOOP_ALREADY_ACTIVE");
        assert_eq!(second.status.state, HueRuntimeState::Running);
        assert!(second.active);
    }

    #[test]
    fn start_during_a_retry_keeps_the_runtime_reconnecting() {
        let mut owner = HueRuntimeOwner::default();
        let _ = start_with_evidence(
            &mut owner,
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );
        let _ =
            register_transient_fault(&mut owner, "udp timeout", HueRuntimeTriggerSource::System);

        let noop = start_with_evidence(
            &mut owner,
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );

        assert_eq!(noop.status.code, "HUE_START_NOOP_ALREADY_ACTIVE");
        assert_eq!(noop.status.state, HueRuntimeState::Reconnecting);
        assert!(noop.active);
        assert_eq!(owner.state, HueRuntimeState::Reconnecting);
        // The retry status the UI and telemetry read survives the no-op.
        assert_eq!(owner.last_status.code, "TRANSIENT_RETRY_SCHEDULED");
        assert_eq!(owner.reconnect_attempt, 1);
    }

    #[test]
    fn start_while_the_monitor_is_restarting_does_not_claim_running() {
        let mut owner = HueRuntimeOwner {
            state: HueRuntimeState::Starting,
            ..HueRuntimeOwner::default()
        };

        let noop = start_with_evidence(
            &mut owner,
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );

        assert_eq!(noop.status.code, "HUE_START_NOOP_ALREADY_ACTIVE");
        assert_eq!(owner.state, HueRuntimeState::Starting);
    }

    #[test]
    fn transient_faults_exhaust_into_failed_and_auth_invalid_sets_repair_hint() {
        let mut owner = HueRuntimeOwner::default();

        let _ = start_with_evidence(
            &mut owner,
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );

        let first =
            register_transient_fault(&mut owner, "udp timeout", HueRuntimeTriggerSource::System);
        assert_eq!(first.status.code, "TRANSIENT_RETRY_SCHEDULED");
        assert_eq!(first.status.state, HueRuntimeState::Reconnecting);

        let _ =
            register_transient_fault(&mut owner, "udp timeout", HueRuntimeTriggerSource::System);
        let exhausted =
            register_transient_fault(&mut owner, "udp timeout", HueRuntimeTriggerSource::System);

        assert_eq!(exhausted.status.code, "TRANSIENT_RETRY_EXHAUSTED");
        assert_eq!(exhausted.status.state, HueRuntimeState::Failed);
        assert_eq!(
            exhausted.status.action_hint,
            Some(HueRuntimeActionHint::Retry)
        );

        let auth =
            register_auth_invalid(&mut owner, "unauthorized", HueRuntimeTriggerSource::System);
        assert_eq!(auth.status.code, "AUTH_INVALID_CREDENTIALS");
        assert_eq!(auth.status.action_hint, Some(HueRuntimeActionHint::Repair));
    }

    #[test]
    fn command_status_refresh_marks_running_runtime_as_reconnecting_on_transient_fault() {
        let mut owner = HueRuntimeOwner::default();
        let ready_gate = strict_gate_ready();
        let mut transient_fault_gate = strict_gate_ready();
        transient_fault_gate.readiness_current = false;
        transient_fault_gate.ready = false;

        let _ = start_with_evidence(
            &mut owner,
            &ready_gate,
            HueRuntimeTriggerSource::ModeControl,
        );
        let result = status_refresh_with_evidence(&mut owner, &transient_fault_gate, None);

        assert_eq!(result.status.state, HueRuntimeState::Reconnecting);
        assert_eq!(result.status.code, "TRANSIENT_RETRY_SCHEDULED");
        assert!(result.status.next_attempt_ms.is_some());
        assert_eq!(result.status.remaining_attempts, Some(2));
    }

    #[test]
    fn command_status_refresh_preserves_retry_budget_for_not_ready_area_state() {
        let mut owner = HueRuntimeOwner::default();
        let ready_gate = strict_gate_ready();
        let mut not_ready_gate = strict_gate_ready();
        not_ready_gate.ready = false;

        let _ = start_with_evidence(
            &mut owner,
            &ready_gate,
            HueRuntimeTriggerSource::ModeControl,
        );
        owner.reconnect_attempt = 1;

        let result = status_refresh_with_evidence(
            &mut owner,
            &not_ready_gate,
            Some("area readiness dropped".to_string()),
        );

        assert_eq!(result.status.state, HueRuntimeState::Running);
        assert_eq!(result.status.code, "CONFIG_NOT_READY_GATE_BLOCKED");
        assert_eq!(
            result.status.action_hint,
            Some(HueRuntimeActionHint::Revalidate)
        );
        assert_eq!(result.status.remaining_attempts, Some(2));
        assert_eq!(owner.reconnect_attempt, 1);
    }

    #[test]
    fn command_status_refresh_exhausts_retry_budget_and_marks_failed() {
        let mut owner = HueRuntimeOwner::default();
        let ready_gate = strict_gate_ready();
        let mut transient_fault_gate = strict_gate_ready();
        transient_fault_gate.readiness_current = false;
        transient_fault_gate.ready = false;

        let _ = start_with_evidence(
            &mut owner,
            &ready_gate,
            HueRuntimeTriggerSource::ModeControl,
        );
        let _ = status_refresh_with_evidence(&mut owner, &transient_fault_gate, None);
        let _ = status_refresh_with_evidence(&mut owner, &transient_fault_gate, None);
        let exhausted = status_refresh_with_evidence(&mut owner, &transient_fault_gate, None);

        assert_eq!(exhausted.status.state, HueRuntimeState::Failed);
        assert_eq!(exhausted.status.code, "TRANSIENT_RETRY_EXHAUSTED");
        assert_eq!(exhausted.status.remaining_attempts, Some(0));
    }

    #[test]
    fn command_status_refresh_marks_auth_invalid_fault_as_repair_required() {
        let mut owner = HueRuntimeOwner::default();
        let ready_gate = strict_gate_ready();
        let mut auth_invalid_gate = strict_gate_ready();
        auth_invalid_gate.auth_invalid_evidence = true;

        let _ = start_with_evidence(
            &mut owner,
            &ready_gate,
            HueRuntimeTriggerSource::ModeControl,
        );
        let result = status_refresh_with_evidence(&mut owner, &auth_invalid_gate, None);

        assert_eq!(result.status.state, HueRuntimeState::Failed);
        assert_eq!(result.status.code, "AUTH_INVALID_CREDENTIALS");
        assert_eq!(
            result.status.action_hint,
            Some(HueRuntimeActionHint::Repair)
        );
    }

    fn owner_streaming() -> (
        HueRuntimeOwner,
        std::sync::mpsc::Receiver<super::super::frame::HueColorUpdate>,
    ) {
        let mut owner = HueRuntimeOwner::default();
        let _ = start_with_evidence(
            &mut owner,
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );
        let (context, rx) = observable_active_stream_context();
        owner.persistent_sender = Some(HuePersistentSender {
            area_id: context.area_id.clone(),
            channels: context.channels.clone(),
            sender: context.color_sender.clone(),
        });
        owner.set_active_stream(Some(context));
        (owner, rx)
    }

    fn assert_stream_let_go(
        owner: &HueRuntimeOwner,
        rx: &std::sync::mpsc::Receiver<super::super::frame::HueColorUpdate>,
    ) {
        assert_eq!(owner.state, HueRuntimeState::Failed);
        assert!(owner.active_stream.is_none(), "the stream context survived");
        assert!(
            owner.persistent_sender.is_none(),
            "the persistent sender survived"
        );
        assert!(
            owner.output_live.current().is_none(),
            "the worker's slot still holds the sender"
        );
        assert!(rx.recv().is_err(), "a handle kept the sender thread alive");
    }

    /// A `Failed` runtime is a stopped stream. The health poll reaching it
    /// used to leave the sender and the worker's slot in place, so the lamps
    /// went on following the screen under a card that read Stopped.
    #[test]
    fn a_poll_that_exhausts_the_budget_lets_go_of_the_live_sender() {
        let (mut owner, rx) = owner_streaming();
        let mut transient_fault_gate = strict_gate_ready();
        transient_fault_gate.readiness_current = false;
        transient_fault_gate.ready = false;

        for _ in 0..3 {
            let _ = status_refresh_with_evidence(&mut owner, &transient_fault_gate, None);
        }

        assert_eq!(owner.last_status.code, "TRANSIENT_RETRY_EXHAUSTED");
        assert_stream_let_go(&owner, &rx);
    }

    #[test]
    fn a_poll_that_reads_a_refused_key_lets_go_of_the_live_sender() {
        let (mut owner, rx) = owner_streaming();
        let mut auth_invalid_gate = strict_gate_ready();
        auth_invalid_gate.auth_invalid_evidence = true;

        let _ = status_refresh_with_evidence(&mut owner, &auth_invalid_gate, None);

        assert_eq!(owner.last_status.code, "AUTH_INVALID_CREDENTIALS");
        assert_stream_let_go(&owner, &rx);
    }

    /// A fault the budget still covers keeps the stream: the reconnect's
    /// first step needs its deactivate parameters, and a readiness blip on a
    /// live sender must not end it.
    #[test]
    fn a_poll_fault_inside_the_budget_keeps_the_live_sender() {
        let (mut owner, _rx) = owner_streaming();
        let mut transient_fault_gate = strict_gate_ready();
        transient_fault_gate.readiness_current = false;
        transient_fault_gate.ready = false;

        let _ = status_refresh_with_evidence(&mut owner, &transient_fault_gate, None);

        assert_eq!(owner.state, HueRuntimeState::Reconnecting);
        assert!(owner.active_stream.is_some());
        assert!(owner.persistent_sender.is_some());
        assert!(owner.output_live.current().is_some());
    }

    #[test]
    fn user_stop_prevents_new_reconnect_attempts_during_status_refresh() {
        let mut owner = HueRuntimeOwner::default();

        let _ = start_with_evidence(
            &mut owner,
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );
        owner.active_stream = Some(dummy_active_stream_context());
        let _ = stop_with_timeout(&mut owner, false, HueRuntimeTriggerSource::DeviceSurface);

        let mut transient_fault_gate = strict_gate_ready();
        transient_fault_gate.readiness_current = false;
        transient_fault_gate.ready = false;

        let result = status_refresh_with_evidence(&mut owner, &transient_fault_gate, None);

        assert_eq!(result.status.state, HueRuntimeState::Idle);
        assert_eq!(result.status.code, "HUE_STREAM_STOPPED");
        assert_eq!(owner.reconnect_attempt, 0);
    }

    #[test]
    fn stop_runs_deterministic_cleanup_and_timeout_reports_partial_stop() {
        let mut owner = HueRuntimeOwner::default();
        let _ = start_with_evidence(
            &mut owner,
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );

        let timeout = stop_with_timeout(&mut owner, true, HueRuntimeTriggerSource::DeviceSurface);

        assert_eq!(timeout.status.code, "HUE_STOP_TIMEOUT_PARTIAL");
        assert_eq!(timeout.status.state, HueRuntimeState::Idle);
        assert_eq!(
            timeout.status.action_hint,
            Some(HueRuntimeActionHint::Retry)
        );
        assert!(!timeout.active);
    }
}
