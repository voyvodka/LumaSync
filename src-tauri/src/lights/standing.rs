//! How a light is, from what is saved of it and what is known now. The first rule that fits counts;
//! docs/architecture/contracts-and-state.md, "The list of lights", has them as a table.

use ::lights::driver::{Trouble, UserStep};
use ::lights::life::State;

use super::brand_rows::{BrandRow, SavedBrand};
use super::host::{KEYS_LOCKED, NO_PERMISSION, TAKEN};
use super::roster::Said;
use super::saved::{address, Device, Hue, Strip};
use super::wire::{LightReason, LightState};
use crate::commands::hue::health::HueBridgeVerdict;
use crate::commands::hue::state_store::HueRuntimeState;
use crate::commands::lighting_mode::snapshot::{BootHueRetryState, HueLeftOutReason};
use crate::commands::local_outputs::{LocalFacts, UsbOutputPlan};
use crate::commands::runtime_telemetry::SendTrouble;

/// What `detail` says of a light whose worker ended on a panic. The mode still reads as running.
const WORKER_STOPPED: &str = "LIGHTING_WORKER_STOPPED";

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

/// Of a light in the list of brand lights. `is_driven`: this build has a thread for such a row. `said`: what is
/// known from that thread, where there is one.
pub(super) fn of_brand_row(row: &BrandRow, is_driven: bool, said: Option<&Said>) -> Standing {
    let brand = match &row.brand {
        SavedBrand::Unknown(name) => {
            return Standing {
                detail: name.clone(),
                ..Standing::blocked(LightReason::NewerVersion)
            }
        }
        SavedBrand::Known(_) if !is_driven => return Standing::blocked(LightReason::NotOffered),
        SavedBrand::Known(brand) => *brand,
    };
    if brand
        .place(row.address.as_deref(), row.usb.is_some())
        .is_none()
    {
        return Standing::blocked(LightReason::NoDevice);
    }
    if !row.on {
        return Standing::just(LightState::Off);
    }
    match said {
        Some(said) => of_a_thread(said, brand.is_on_a_cable()),
        None => Standing::blocked(LightReason::Fault),
    }
}

/// Of a light that is switched on.
fn of_a_thread(Said { report, is_out }: &Said, on_a_cable: bool) -> Standing {
    if report.crashed {
        return Standing::blocked(LightReason::Fault);
    }
    match report.state {
        // Nothing runs. A plug that is out is seen all the same, as a strip's is, and what the last try came to
        // is still worth a word.
        State::Off if *is_out => Standing::just(LightState::Unplugged),
        State::Off if report.stranger => {
            Standing::because(LightState::Ready, LightReason::OtherDevice)
        }
        State::Off => match report.trouble {
            Some(trouble) => Standing {
                state: LightState::Ready,
                ..of_trouble(trouble, on_a_cable)
            },
            None => Standing::just(LightState::Ready),
        },
        State::Opening if report.stranger => {
            Standing::because(LightState::Silent, LightReason::OtherDevice)
        }
        State::Opening => match report.trouble {
            Some(trouble) => of_trouble(trouble, on_a_cable),
            None => Standing::just(LightState::Opening),
        },
        State::Lit => Standing::just(LightState::Lit),
        State::Silent => Standing::just(LightState::Silent),
        State::Taken => Standing::because(LightState::Taken, LightReason::OtherApp),
        State::Unplugged => Standing::just(LightState::Unplugged),
        State::Blocked(trouble) => match of_trouble(trouble, on_a_cable) {
            why if why.state == LightState::Blocked => why,
            // It is not tried again, so it is no light that may come yet.
            _ => Standing::blocked(LightReason::Fault),
        },
    }
}

/// Of a light that is tried again, but for what only the user can put right.
fn of_trouble(trouble: Trouble, on_a_cable: bool) -> Standing {
    match trouble {
        Trouble::Gone if on_a_cable => Standing::just(LightState::Unplugged),
        Trouble::Silent | Trouble::TimedOut | Trouble::Gone => {
            Standing::because(LightState::Silent, LightReason::NoAnswer)
        }
        Trouble::Unheard => Standing::because(LightState::Silent, LightReason::Unheard),
        // That is only another wish.
        Trouble::Cancelled => Standing::just(LightState::Opening),
        Trouble::Refused(KEYS_LOCKED) => Standing::blocked(LightReason::KeychainLocked),
        Trouble::Refused(TAKEN) if on_a_cable => Standing::blocked(LightReason::PortInUse),
        Trouble::Refused(NO_PERMISSION) if on_a_cable => {
            Standing::blocked(LightReason::PermissionDenied)
        }
        Trouble::Refused(code) => {
            Standing::blocked(LightReason::Fault).saying(format!("REFUSED({code})"))
        }
        Trouble::Garbled(what) => {
            Standing::blocked(LightReason::Fault).saying(format!("GARBLED({what})"))
        }
        Trouble::NeedsPairing => Standing::blocked(LightReason::NeedsPairing),
        Trouble::Unsupported => Standing::blocked(LightReason::Unsupported),
        Trouble::NeedsUser(step) => Standing::blocked(of_step(step)),
    }
}

pub(super) fn of_step(step: UserStep) -> LightReason {
    match step {
        UserStep::PressButton => LightReason::PressButton,
        UserStep::AllowLocalControl => LightReason::AllowLocalControl,
        UserStep::UpdateFirmware => LightReason::UpdateFirmware,
        UserStep::PowerCycle => LightReason::PowerCycle,
        UserStep::Replug => LightReason::Replug,
        UserStep::SetZoneCount => LightReason::SetZoneCount,
        UserStep::SetUniverse => LightReason::SetUniverse,
        // No brand that is offered says it, and its sentence comes with the first that does.
        UserStep::MoveToWifi => LightReason::Unsupported,
        UserStep::SwitchOffDynamicLighting => LightReason::SwitchOffDynamicLighting,
        UserStep::AllowInFirewall => LightReason::AllowInFirewall,
    }
}

/// Why a light could not be asked how it is, and the code behind it. `None`: it is not there any more.
pub(super) fn of_a_refusal(trouble: Trouble, on_a_cable: bool) -> Option<(LightReason, String)> {
    let standing = of_trouble(trouble, on_a_cable);
    if standing.state == LightState::Unplugged {
        return None;
    }
    let code = standing.detail.unwrap_or_else(|| format!("{trouble:?}"));
    Some((standing.reason.unwrap_or(LightReason::Fault), code))
}

/// What is known of the strips now.
pub(super) struct StripFacts<'a> {
    pub local: &'a LocalFacts,
    pub sends: &'a SendTrouble,
    /// An earlier row is on the same port or device, and what is sent there is that one's.
    pub second_on_it: bool,
}

impl StripFacts<'_> {
    fn writes(&self, output: &UsbOutputPlan) -> bool {
        !self.second_on_it && self.local.run.writes(output)
    }
}

/// `off` is only said of a light nothing is sent to: the mode goes on with a strip that was just switched
/// off until its turn moves it.
pub(super) fn of_strip(strip: &Strip, facts: &StripFacts) -> Standing {
    let local = facts.local;
    match &strip.device {
        Device::None => Standing::blocked(LightReason::NoDevice),
        Device::Unknown(kind) => Standing::blocked(LightReason::NewerVersion).saying(kind),
        Device::Serial(port) => {
            let output = UsbOutputPlan::Serial(port.clone());
            if !strip.on && !facts.writes(&output) {
                return Standing::just(LightState::Off);
            }
            let connected = local.serial.get(port).is_some_and(|entry| entry.connected);
            if connected {
                of_connected(strip, &output, facts)
            } else {
                of_port(port, local)
            }
        }
        Device::Wled { ip, .. } => {
            let bound = local.wled.filter(|config| Some(config.ip) == address(ip));
            let written = bound.is_some_and(|config| facts.writes(&UsbOutputPlan::Wled(config)));
            if !strip.on && !written {
                return Standing::just(LightState::Off);
            }
            let Some(config) = bound else {
                return of_unbound_wled(ip, local);
            };
            if !local.wled_reachable {
                return Standing::just(LightState::Silent);
            }
            of_connected(strip, &UsbOutputPlan::Wled(config), facts)
        }
    }
}

/// One without a layout is lit in one colour. That it has none is said where nothing else is.
fn of_connected(strip: &Strip, output: &UsbOutputPlan, facts: &StripFacts) -> Standing {
    let standing = of_written(output, facts);
    match standing.state {
        LightState::Lit | LightState::Ready if !strip.laid_out => {
            Standing::because(standing.state, LightReason::SetZoneCount)
        }
        _ => standing,
    }
}

fn of_written(output: &UsbOutputPlan, facts: &StripFacts) -> Standing {
    if facts.second_on_it {
        return Standing::just(LightState::Ready);
    }
    if let Some(code) = facts.local.run.failure_of(output) {
        return Standing::blocked(LightReason::Fault).saying(code);
    }
    if !facts.writes(output) {
        return Standing::just(LightState::Ready);
    }
    if facts.sends.worker_stopped {
        return Standing::blocked(LightReason::Fault).saying(WORKER_STOPPED);
    }
    let mut failing = facts.sends.failing.iter();
    match failing.find(|one| one.output.is_same_output(output)) {
        // The worker goes on sending to it.
        Some(failing) => Standing::just(LightState::Silent).saying(&failing.code),
        None => Standing::just(LightState::Lit),
    }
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
/// of, as a strip is, and stays so once the first is forgotten.
fn of_unbound_wled(ip: &str, facts: &LocalFacts) -> Standing {
    match &facts.wled_restore {
        Some(restore) if restore.ip.trim() == ip => match &restore.status {
            None => Standing::just(LightState::Opening),
            Some(status) => {
                Standing::because(LightState::Blocked, LightReason::NoAnswer).saying(&status.code)
            }
        },
        None if !facts.wled_asked => Standing::just(LightState::Opening),
        _ => Standing::just(LightState::Off),
    }
}

/// What is remembered against Hue and is over: the user did something about it, or the area streamed,
/// and nothing was tried since.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct Answered {
    /// `left_out`, and a wait that gave up.
    pub left_out: bool,
    /// A stream that failed.
    pub failure: bool,
}

impl Answered {
    pub(super) const ALL: Self = Self {
        left_out: true,
        failure: true,
    };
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
    pub answered: Answered,
    /// The worker that sent it its light ended on a panic.
    pub worker_stopped: bool,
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
    if lit && facts.worker_stopped {
        return Standing::blocked(LightReason::Fault).saying(WORKER_STOPPED);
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
        Some(BootHueRetryState::GaveUp) if !unreachable && !facts.answered.left_out => {
            return Standing::blocked(LightReason::Held)
        }
        _ => {}
    }
    // The reason stands until it is answered, and a bridge that answers again has outlived this one.
    let answers = facts.verdict == Some(HueBridgeVerdict::Reachable);
    let left_out = facts
        .left_out
        .filter(|_| !facts.answered.left_out)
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
    if facts.runtime == HueRuntimeState::Failed && !facts.answered.failure {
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
