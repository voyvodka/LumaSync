//! The health monitor's schedule on a paused clock, over a fake runtime and
//! bridge, plus the classifier path a re-pair verdict comes from.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::Notify;
use tokio::time::{advance, Instant};

use super::health::{
    HealthBackend, HealthFuture, HealthSink, HueBridgeVerdict, HueHealthMonitor, HueHealthSnapshot,
    HueHealthTarget, HueHealthWatch, HueStreamHealth, StreamRead, BRIDGE_PROBE_INTERVAL,
};
use super::state_store::{HueRuntimeOwner, HueRuntimeState};
use crate::commands::hue_onboarding::{
    HueStreamReadiness, HueStreamReadinessResponse, HueValidateCredentialsResponse,
};
use crate::commands::status::CommandStatus;

const BRIDGE: &str = "192.168.1.20";
const AREA: &str = "area-1";

#[derive(Default, Clone, Copy, Debug, PartialEq, Eq)]
struct Calls {
    validate: usize,
    readiness: usize,
    stream_local: usize,
    stream_bridge: usize,
}

struct FakeBackend {
    target: Mutex<Option<HueHealthTarget>>,
    validate_code: Mutex<&'static str>,
    /// The next probe waits for this before it answers.
    held_probe: Mutex<Option<Arc<Notify>>>,
    readiness: Mutex<(&'static str, Vec<String>)>,
    /// `Some` while a stream runs on that bridge and area.
    live: Mutex<Option<(String, String)>>,
    calls: Mutex<Calls>,
}

impl FakeBackend {
    fn configured() -> Arc<Self> {
        Arc::new(Self {
            target: Mutex::new(Some(target())),
            validate_code: Mutex::new("HUE_CREDENTIAL_VALID"),
            held_probe: Mutex::new(None),
            readiness: Mutex::new(("HUE_STREAM_READY", Vec::new())),
            live: Mutex::new(None),
            calls: Mutex::new(Calls::default()),
        })
    }

    fn calls(&self) -> Calls {
        *self.calls.lock().unwrap()
    }

    fn answer_validate(&self, code: &'static str) {
        *self.validate_code.lock().unwrap() = code;
    }

    fn readiness_response(&self) -> HueStreamReadinessResponse {
        let (code, reasons) = self.readiness.lock().unwrap().clone();
        HueStreamReadinessResponse {
            status: CommandStatus::new(code, "readiness", None),
            readiness: HueStreamReadiness {
                ready: code == "HUE_STREAM_READY",
                reasons,
            },
        }
    }
}

impl HealthBackend for FakeBackend {
    fn target(&self) -> Option<HueHealthTarget> {
        self.target.lock().unwrap().clone()
    }

    fn stream(&self, bridge_check: bool) -> HealthFuture<'_, StreamRead> {
        Box::pin(async move {
            let live = self.live.lock().unwrap().clone();
            {
                let mut calls = self.calls.lock().unwrap();
                if bridge_check {
                    calls.stream_bridge += 1;
                } else {
                    calls.stream_local += 1;
                }
            }
            let mut status = HueRuntimeOwner::default().last_status;
            if live.is_some() {
                status.state = HueRuntimeState::Running;
                status.code = "HUE_STREAM_RUNNING".to_string();
            }
            let readiness = (bridge_check && live.is_some()).then(|| self.readiness_response());
            StreamRead {
                health: HueStreamHealth {
                    active: live.is_some(),
                    status,
                },
                stream_area: live,
                readiness,
            }
        })
    }

    fn validate(
        &self,
        _target: HueHealthTarget,
    ) -> HealthFuture<'_, HueValidateCredentialsResponse> {
        Box::pin(async move {
            self.calls.lock().unwrap().validate += 1;
            let held = self.held_probe.lock().unwrap().take();
            if let Some(answer) = held {
                answer.notified().await;
            }
            let code = *self.validate_code.lock().unwrap();
            HueValidateCredentialsResponse {
                status: CommandStatus::new(code, "validate", None),
                valid: code == "HUE_CREDENTIAL_VALID",
            }
        })
    }

    fn readiness(&self, _target: HueHealthTarget) -> HealthFuture<'_, HueStreamReadinessResponse> {
        Box::pin(async move {
            self.calls.lock().unwrap().readiness += 1;
            self.readiness_response()
        })
    }

    fn wall_clock_ms(&self) -> u64 {
        1_700_000_000_000
    }
}

#[derive(Default)]
struct Recorder(Mutex<Vec<HueHealthSnapshot>>);

impl Recorder {}

impl HealthSink for Recorder {
    fn emit_health(&self, snapshot: &HueHealthSnapshot) {
        self.0.lock().unwrap().push(snapshot.clone());
    }
}

fn target() -> HueHealthTarget {
    HueHealthTarget {
        bridge_ip: BRIDGE.to_string(),
        username: String::new(),
        area_id: AREA.to_string(),
    }
}

fn monitor(backend: &Arc<FakeBackend>) -> (HueHealthMonitor, Arc<Recorder>) {
    let recorder = Arc::new(Recorder::default());
    let monitor = HueHealthMonitor::new(backend.clone(), recorder.clone());
    (monitor, recorder)
}

const VISIBLE: HueHealthWatch = HueHealthWatch {
    visible: true,
    area_readiness: false,
};

/// Runs a pass `after` from now, as the task would when its timer fired.
async fn pass_after(monitor: &HueHealthMonitor, after: Duration) -> Option<Instant> {
    advance(after).await;
    monitor.run_once().await
}

// ---------------------------------------------------------------------------
// Bridge probe cadence and give-up
// ---------------------------------------------------------------------------

#[tokio::test(start_paused = true)]
async fn an_unreachable_bridge_gives_up_after_four_failures_and_90_seconds() {
    let backend = FakeBackend::configured();
    backend.answer_validate("HUE_CREDENTIAL_CHECK_FAILED");
    let (monitor, _) = monitor(&backend);
    monitor.watch("main", VISIBLE);

    monitor.run_once().await;
    for _ in 0..2 {
        pass_after(&monitor, BRIDGE_PROBE_INTERVAL).await;
        assert!(!monitor.snapshot().bridge.gave_up);
    }
    let parked = pass_after(&monitor, BRIDGE_PROBE_INTERVAL).await;
    let snapshot = monitor.snapshot();
    assert!(snapshot.bridge.gave_up, "4 failures over 90 s");
    assert_eq!(snapshot.bridge.verdict, Some(HueBridgeVerdict::Unreachable));
    assert_eq!(parked, None, "a bridge that is gone is not asked again");

    pass_after(&monitor, Duration::from_secs(600)).await;
    assert_eq!(backend.calls().validate, 4);

    // The manual retry probes at once; `gaveUp` stays until the bridge answers.
    monitor.retry();
    monitor.run_once().await;
    assert_eq!(backend.calls().validate, 5);
    assert!(monitor.snapshot().bridge.gave_up);

    backend.answer_validate("HUE_CREDENTIAL_VALID");
    pass_after(&monitor, BRIDGE_PROBE_INTERVAL).await;
    let snapshot = monitor.snapshot();
    assert!(!snapshot.bridge.gave_up);
    assert_eq!(snapshot.bridge.verdict, Some(HueBridgeVerdict::Reachable));
}
