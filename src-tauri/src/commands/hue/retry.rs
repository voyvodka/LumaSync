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
//!   `start_hue_stream_on` and `restart_hue_stream_on`.
//! - `status_refresh_with_evidence` — the periodic poll path used by
//!   `refresh_hue_stream_status`.
//! - `mark_stopped` — the synchronous cleanup that drops
//!   `active_stream` so the sender's frame mailbox can close.

use std::time::Instant;

use super::state_store::{
    make_result, status_with, HueRetryPolicy, HueRuntimeActionHint, HueRuntimeCommandResult,
    HueRuntimeGateEvidence, HueRuntimeOwner, HueRuntimeState, HueRuntimeStatus,
    HueRuntimeTriggerSource,
};

pub(crate) fn next_backoff_ms(policy: &HueRetryPolicy, attempt_index: u8) -> u64 {
    let exponent = u32::from(attempt_index.saturating_sub(1));
    let factor = 2_u64.saturating_pow(exponent);
    let raw = policy.base_backoff_ms.saturating_mul(factor);
    raw.min(policy.cap_backoff_ms)
}

/// The one way into `Failed`, with the error recorded for telemetry.
///
/// `Failed` is a stopped stream (docs/architecture/hue.md): dropping the
/// runtime's handle and publishing `None` to the worker's slot is what ends
/// the sender, which deactivates the area itself on the way out.
fn fail(
    owner: &mut HueRuntimeOwner,
    status: HueRuntimeStatus,
    hint: HueRuntimeActionHint,
) -> HueRuntimeCommandResult {
    owner.state = status.state.clone();
    owner.set_active_stream(None);
    owner.last_status = status;
    owner.last_status.action_hint = Some(hint);
    owner.last_status.remaining_attempts = Some(0);
    record_error(owner);
    make_result(owner)
}

/// Telemetry shows the last fault, which outlives the status that named it.
fn record_error(owner: &mut HueRuntimeOwner) {
    owner.last_error_code = Some(owner.last_status.code.clone());
    owner.last_error_at = Some(Instant::now());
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

    let next_attempt_index = owner.reconnect_attempt.saturating_add(1);
    if next_attempt_index >= owner.retry_policy.max_attempts {
        owner.reconnect_attempt = owner.retry_policy.max_attempts;
        return fail(
            owner,
            status_with(
                HueRuntimeState::Failed,
                "TRANSIENT_RETRY_EXHAUSTED",
                "Transient retry budget exhausted. Hue runtime moved to failed state.",
                Some(details.to_string()),
                trigger_source,
            ),
            HueRuntimeActionHint::Retry,
        );
    }

    owner.state = HueRuntimeState::Reconnecting;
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
    record_error(owner);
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
    owner.reconnect_attempt = owner.retry_policy.max_attempts;
    fail(
        owner,
        status_with(
            HueRuntimeState::Failed,
            "HUE_AREA_TAKEN_OVER",
            "Another app started streaming to the entertainment area.",
            Some(details.to_string()),
            HueRuntimeTriggerSource::System,
        ),
        HueRuntimeActionHint::Retry,
    )
}

pub(crate) fn register_auth_invalid(
    owner: &mut HueRuntimeOwner,
    details: &str,
    trigger_source: HueRuntimeTriggerSource,
) -> HueRuntimeCommandResult {
    fail(
        owner,
        status_with(
            HueRuntimeState::Failed,
            "AUTH_INVALID_CREDENTIALS",
            "Hue credentials are invalid and require repair.",
            Some(details.to_string()),
            trigger_source,
        ),
        HueRuntimeActionHint::Repair,
    )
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
        return register_auth_invalid(
            owner,
            "Bridge returned explicit auth-invalid evidence.",
            trigger_source,
        );
    }

    let strict_gate_ok = evidence.bridge_configured
        && evidence.credentials_valid
        && evidence.area_selected
        && evidence.readiness_current
        && evidence.ready;

    if !strict_gate_ok {
        return block_start(owner, evidence, trigger_source);
    }

    owner.sessions = owner.sessions.wrapping_add(1);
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
    if owner.has_ended() {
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

pub(crate) fn mark_stopped(
    owner: &mut HueRuntimeOwner,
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

    // Dropping active_stream (and thus the sender Arc) closes the frame mailbox,
    // which causes the background thread to exit. DTLS deactivation is performed
    // by the caller AFTER releasing the lock to avoid blocking the mutex on HTTP I/O.

    owner.reconnect_attempt = 0;
    owner.set_active_stream(None);
    owner.state = HueRuntimeState::Idle;
    owner.last_status = status_with(
        HueRuntimeState::Idle,
        "HUE_STREAM_STOPPED",
        "Hue runtime stopped and state restored to non-stream mode.",
        None,
        trigger_source,
    );
    make_result(owner)
}

#[cfg(test)]
mod tests {
    use super::*;

    use super::super::state_store::test_helpers::{
        dummy_active_stream_context, strict_gate_missing_readiness, strict_gate_ready,
    };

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
    fn user_stop_prevents_new_reconnect_attempts_during_status_refresh() {
        let mut owner = HueRuntimeOwner::default();

        let _ = start_with_evidence(
            &mut owner,
            &strict_gate_ready(),
            HueRuntimeTriggerSource::ModeControl,
        );
        owner.active_stream = Some(dummy_active_stream_context());
        let _ = mark_stopped(&mut owner, HueRuntimeTriggerSource::DeviceSurface);

        let mut transient_fault_gate = strict_gate_ready();
        transient_fault_gate.readiness_current = false;
        transient_fault_gate.ready = false;

        let result = status_refresh_with_evidence(&mut owner, &transient_fault_gate, None);

        assert_eq!(result.status.state, HueRuntimeState::Idle);
        assert_eq!(result.status.code, "HUE_STREAM_STOPPED");
        assert_eq!(owner.reconnect_attempt, 0);
    }
}
