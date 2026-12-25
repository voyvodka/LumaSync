//! How a light is, from what is saved of it and what is known now. The first rule that fits counts;
//! docs/architecture/contracts-and-state.md, "The list of lights", has them as a table.

use super::saved::{address, Device, Hue, Strip};
use super::wire::{LightReason, LightState};
use crate::commands::hue::health::HueBridgeVerdict;
use crate::commands::hue::state_store::HueRuntimeState;
use crate::commands::lighting_mode::snapshot::{BootHueRetryState, HueLeftOutReason};
use crate::commands::local_outputs::{LocalFacts, UsbOutputPlan};

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Standing {
    pub state: LightState,
    pub reason: Option<LightReason>,
    pub detail: Option<String>,
}

impl Standing {
    fn just(state: LightState) -> Self {
        Self {
            state,
            reason: None,
            detail: None,
        }
    }

    fn because(state: LightState, reason: LightReason) -> Self {
        Self {
            reason: Some(reason),
            ..Self::just(state)
        }
    }

    fn blocked(reason: LightReason) -> Self {
        Self::because(LightState::Blocked, reason)
    }

    fn saying(self, detail: impl Into<String>) -> Self {
        Self {
            detail: Some(detail.into()),
            ..self
        }
    }
}

/// `off` is only said of a light nothing is sent to: a mode can still drive a strip that is switched
/// off when it is the only one connected (`StripSet::payload_index`).
pub(super) fn of_strip(strip: &Strip, facts: &LocalFacts) -> Standing {
    match &strip.device {
        Device::None => Standing::blocked(LightReason::NoDevice),
        Device::Unknown(kind) => Standing::blocked(LightReason::NewerVersion).saying(kind),
        Device::Serial(port) => {
            let output = UsbOutputPlan::Serial(port.clone());
            if !strip.on && !facts.run.writes(&output) {
                return Standing::just(LightState::Off);
            }
            let connected = facts.serial.get(port).is_some_and(|entry| entry.connected);
            if connected {
                of_connected(strip, &output, facts)
            } else {
                of_port(port, facts)
            }
        }
        Device::Wled { ip, .. } => {
            let bound = facts.wled.filter(|config| Some(config.ip) == address(ip));
            let written =
                bound.is_some_and(|config| facts.run.writes(&UsbOutputPlan::Wled(config)));
            if !strip.on && !written {
                return Standing::just(LightState::Off);
            }
            let Some(config) = bound else {
                return of_unbound_wled(ip, facts);
            };
            if !facts.wled_reachable {
                return Standing::just(LightState::Silent);
            }
            of_connected(strip, &UsbOutputPlan::Wled(config), facts)
        }
    }
}

fn of_connected(strip: &Strip, output: &UsbOutputPlan, facts: &LocalFacts) -> Standing {
    if !strip.laid_out {
        return Standing::blocked(LightReason::SetZoneCount);
    }
    if let Some(code) = facts.run.failure_of(output) {
        return Standing::blocked(LightReason::Fault).saying(code);
    }
    Standing::just(if facts.run.writes(output) {
        LightState::Lit
    } else {
        LightState::Ready
    })
}

fn of_port(port: &str, facts: &LocalFacts) -> Standing {
    let Some(ports) = facts.ports.as_ref() else {
        return Standing::just(LightState::Opening);
    };
    if facts.connecting.contains(port) {
        return Standing::just(LightState::Opening);
    }
    let entry = facts.serial.get(port).map(|entry| &entry.status.code);
    let code = facts.unopened.get(port).or(entry);
    let Some(listed) = ports.get(port) else {
        let unplugged = Standing::just(LightState::Unplugged);
        return match code {
            Some(code) => unplugged.saying(code),
            None => unplugged,
        };
    };
    if !listed.supported {
        return port_trouble("PORT_UNSUPPORTED");
    }
    match code {
        Some(code) => port_trouble(code),
        None => Standing::just(LightState::Opening),
    }
}

/// What a port that is not connected says with its code. The code is text, so no compiler asks for one
/// that is added; a test runs every code a connect can answer through here.
pub(super) fn port_trouble(code: &str) -> Standing {
    let standing = match code {
        "PORT_NOT_FOUND" => Standing::just(LightState::Unplugged),
        "PORT_UNSUPPORTED" => Standing::blocked(LightReason::PortRefused),
        "CONNECT_IO_ERROR" => Standing::blocked(LightReason::PortInUse),
        "CONNECT_PERMISSION_DENIED" => Standing::blocked(LightReason::PermissionDenied),
        "CONNECT_REPLUG_REQUIRED" => Standing::blocked(LightReason::Replug),
        // Let go of, by Disconnect or because another output was connected.
        "DISCONNECTED" => Standing::just(LightState::Off),
        _ => Standing::blocked(LightReason::Fault),
    };
    standing.saying(code)
}

/// The launch binds one device, and the registry holds one: another that is saved beside it is let go
/// of, as a strip is.
fn of_unbound_wled(ip: &str, facts: &LocalFacts) -> Standing {
    match &facts.wled_restore {
        Some(restore) if restore.ip.trim() == ip => match &restore.status {
            None => Standing::just(LightState::Opening),
            Some(status) => {
                Standing::because(LightState::Blocked, LightReason::NoAnswer).saying(&status.code)
            }
        },
        None if facts.wled.is_none() => Standing::just(LightState::Opening),
        _ => Standing::just(LightState::Off),
    }
}

/// What is known of the Hue area now.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct HueFacts {
    pub streaming: bool,
    /// The mode that was applied last, a test's too, names Hue.
    pub driven: bool,
    /// A transaction is bringing a stream up.
    pub starting: bool,
    pub runtime: HueRuntimeState,
    /// What the runtime said last, for a stream that failed.
    pub code: String,
    pub verdict: Option<HueBridgeVerdict>,
    pub left_out: Option<HueLeftOutReason>,
    /// The launch's wait for the area.
    pub waiting: Option<BootHueRetryState>,
}

pub(super) fn of_hue(hue: &Hue, facts: &HueFacts) -> Standing {
    let lit = facts.streaming && facts.driven;
    if !hue.on && !lit {
        return Standing::just(LightState::Off);
    }
    if !hue.has_key {
        return Standing::blocked(LightReason::NeedsPairing);
    }
    if !hue.has_area {
        return Standing::blocked(LightReason::NoLights);
    }
    if lit {
        return Standing::just(LightState::Lit);
    }
    if facts.starting || facts.runtime == HueRuntimeState::Starting {
        return Standing::just(LightState::Opening);
    }
    if facts.runtime == HueRuntimeState::Reconnecting {
        return Standing::just(LightState::Silent);
    }
    let unreachable = facts.verdict == Some(HueBridgeVerdict::Unreachable);
    match facts.waiting {
        Some(BootHueRetryState::Waiting) => {
            return Standing::because(LightState::Opening, LightReason::Held)
        }
        // It gives up the same way on a bridge that never answered.
        Some(BootHueRetryState::GaveUp) if !unreachable => {
            return Standing::blocked(LightReason::Held)
        }
        _ => {}
    }
    // The reason stands until the next choice, and a bridge that answers again has outlived this one.
    let answers = facts.verdict == Some(HueBridgeVerdict::Reachable);
    let left_out = facts
        .left_out
        .filter(|reason| !(*reason == HueLeftOutReason::Unreachable && answers));
    if let Some(reason) = left_out {
        return left_out_of_a_run(reason, hue);
    }
    match facts.verdict {
        Some(HueBridgeVerdict::CredentialRejected) => {
            return Standing::blocked(LightReason::NeedsPairing)
        }
        Some(HueBridgeVerdict::Unreachable) => {
            return Standing::because(LightState::Silent, LightReason::NoAnswer)
        }
        Some(HueBridgeVerdict::Reachable) | None => {}
    }
    if facts.runtime == HueRuntimeState::Failed {
        return stream_failed(&facts.code);
    }
    Standing::just(LightState::Ready)
}

pub(super) fn left_out_of_a_run(reason: HueLeftOutReason, hue: &Hue) -> Standing {
    match reason {
        HueLeftOutReason::Unreachable => {
            Standing::because(LightState::Silent, LightReason::NoAnswer)
        }
        HueLeftOutReason::Auth => Standing::blocked(LightReason::NeedsPairing),
        // It says only that one of the two was not there.
        HueLeftOutReason::Config => Standing::blocked(if !hue.has_key {
            LightReason::NeedsPairing
        } else if !hue.has_area {
            LightReason::NoLights
        } else {
            LightReason::Fault
        }),
        HueLeftOutReason::Busy => Standing::because(LightState::Opening, LightReason::Held),
        HueLeftOutReason::BusyGaveUp => Standing::blocked(LightReason::Held),
        HueLeftOutReason::InUse => Standing::because(LightState::Taken, LightReason::OtherApp),
        HueLeftOutReason::NoLights => Standing::blocked(LightReason::NoLights),
    }
}

fn stream_failed(code: &str) -> Standing {
    let standing = if code == "HUE_AREA_TAKEN_OVER" {
        Standing::because(LightState::Taken, LightReason::OtherApp)
    } else if code.starts_with("AUTH_INVALID_") || code.starts_with("HUE-AUTH-") {
        Standing::blocked(LightReason::NeedsPairing)
    } else {
        Standing::blocked(LightReason::Fault)
    };
    standing.saying(code)
}
