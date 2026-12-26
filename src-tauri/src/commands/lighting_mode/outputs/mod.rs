//! The lighting transaction: one command takes the running mode and its
//! outputs to what the user asked for, in the order the hardware needs, and
//! says what runs afterwards. The ordering rules it owns used to live in the
//! frontend orchestrator. Design: docs/architecture/lighting-transaction.md.
//!
//! Level-triggered: a request writes its intent on arrival and takes a
//! ticket; the transaction that gets the turn reconciles the running state
//! toward the *current* intent, and one whose ticket is no longer the newest
//! stops at the next phase boundary without touching hardware again.
#![deny(clippy::await_holding_lock)]

use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use log::{info, warn};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Listener, Manager, Runtime, State};

use super::config::{normalize_effect, WledLiveFrameAdvisory, DEFAULT_EFFECT, DEFAULT_SOLID};
use super::driven::{Driven, Press, Said, LIGHT_ROWS_CHANGED};
use super::hue_driver::{hue_driver_for, HueAreaVerdict, HueDriver};
use super::hydrate::saved_layout_for;
use super::snapshot::{
    parse_targets, publish_running, BootHueRetryState, HueLeftOutReason, LightingPhase,
    LightingRuntimeSnapshot, OutputTarget, OutputTargets, UsbHeldOutReason,
};
use super::strip_set::{strip_to_drive, strip_to_drive_without, strips_among, strips_from};
use super::transition::{
    apply_config_blocking, code_of, drives_strips_of, end_lighting_blocking, no_device_status,
    worker_start_failed,
};
use super::tuning::{
    accepting_for_running, retune_lighting, LightingTuning, RunLook, ScenePlay, StoredTuning,
    TuningCell,
};
use super::{
    AmbilightPayload, EffectPayload, LightingModeCommandResult, LightingModeConfig,
    LightingModeKind, LightingRuntimeState, SolidColorPayload,
};
use crate::commands::ambilight_capture::supervised::StartedBy;
use crate::commands::hue::commands::GiveUp;
use crate::commands::hue::health::{self, BOOT_RESUME_PROBE_WINDOW};
use crate::commands::hue::hue_config::{hue_start_request, room_sampling_from_state};
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::hue::state_store::{HueRuntimeTriggerSource, StartHueStreamRequest};
use crate::commands::hue_intensity::LightingSmoothingPreset;
use crate::commands::hue_onboarding::ACTIVE_STREAMER_REASON;
use crate::commands::local_outputs::{LocalOutputRegistry, NotStarted, UsbOutputPlan};
use crate::commands::shell_state::{self, PersistedShellState, SavedSceneLevel, SCENE_LEVEL_KEY};
use crate::commands::status::CommandStatus;
use crate::commands::wled_discovery::{power_off_wled, WledPowerOffError};
use crate::commands::wled_sink::WledSinkConfig;
use crate::lights::switch::LightChoice;
use crate::lights::wire::HUE_LIGHT_ID;
use crate::models::led_strips::{LedStrip, OTHER_STRIPS_CHANGED, PRIMARY_HARDWARE_CHANGED};

mod app_light;
mod area_change;
mod away_tray;
mod boot;
mod bridge_wait;
mod gone_output;
#[cfg(test)]
mod launch_tests;
mod lease;
mod outside;
#[cfg(test)]
pub(crate) mod park_tests;
mod switch;
mod transaction;
mod wled_off;

// Every item keeps its `outputs::` path: the callers and the tests name them there.
pub(crate) use app_light::*;
pub(crate) use area_change::{change_area_with_hue_let_go, mode_is_on_hue};
pub use away_tray::*;
use away_tray::{goes_on_in, picture_takes_lights, save_smoothing};
pub use boot::*;
use bridge_wait::*;
pub(crate) use gone_output::*;
use lease::*;
pub(crate) use lease::{
    borrow_hue_for_picture, hue_known_unreachable, latest_choice, return_hue_from_pictures,
    wake_bridge_waits, PictureHue,
};
pub(crate) use outside::set_from_outside;
use outside::HeldBy;
pub use outside::OutsideRequest;
#[cfg(test)]
pub(crate) use switch::has_something_to_light;
use switch::*;
pub(crate) use switch::{follow_saved_strips, note_strips_saved, port_is_back};
pub(crate) use transaction::*;
pub(crate) use wled_off::*;

/// The readiness loop's cadence while a streamer holds the area.
pub(crate) const BOOT_HUE_RETRY_POLL: Duration = Duration::from_secs(3);

/// The bridge drops a silent session after ~10 s; after a killed process it
/// took 10–20 s.
pub(crate) const BOOT_HUE_RETRY_WINDOW: Duration = Duration::from_secs(25);

/// How long a launch restore that found no strip or WLED panel waits for one.
/// Auto-reconnect settles a serial controller for ~2 s after its scan; this
/// covers a slow USB enumeration too.
pub(crate) const BOOT_SINK_WAIT_WINDOW: Duration = Duration::from_secs(30);

/// The same after a sleep, a lock or a dark display. Hubs and WLED boards can take longer to wake than
/// a login does.
pub(crate) const RETURN_SINK_WAIT_WINDOW: Duration = Duration::from_secs(120);

/// How long a launch may hold its outputs dark without a single picture from the screen. It covers a
/// slow login, and ends a capture that can never work here.
pub(crate) const LAUNCH_PICTURE_WAIT: Duration = Duration::from_secs(60);

/// How long a mode that went on without an output which failed to start, but is still there, waits
/// before it asks for it once more: longer than the port watcher needs to call an unplugged one lost.
pub(crate) const OUTPUT_RETRY_WAIT: Duration = Duration::from_secs(4);

/// A settings save waits this long for the edit to settle before the running
/// mode is re-applied: the room map saves on every drag move.
pub(crate) const SETTINGS_REFRESH_DEBOUNCE: Duration = Duration::from_millis(300);

/// Saved keys the running mode reads when it is applied. A save of any of them,
/// from any window, re-applies what runs once the edit settles. LED Setup saves
/// `ledCalibration` while a test pattern owns the strip; the refresh leaves a
/// test alone, and the test's own stop re-reads it.
const SETTINGS_THE_MODE_READS: &[&str] = &[
    "selectedDisplayId",
    "lightingIntensityPreset",
    "colorCorrection",
    "firmwareProfile",
    "selectedChipType",
    "ledColorOrder",
    "roomMap",
    "lastHueAreaId",
    "ledCalibration",
    PRIMARY_HARDWARE_CHANGED,
    OTHER_STRIPS_CHANGED,
    LIGHT_ROWS_CHANGED,
];

/// Saved keys a Hue pairing lives in. A save that leaves no pairing behind
/// takes back a launch restore parked for the bridge.
const HUE_PAIRING_KEYS: &[&str] = &[
    "lastHueBridge",
    "hueAppKey",
    "hueClientKey",
    "credentialStorageBackend",
];

// ---------------------------------------------------------------------------
// Wire shapes — `src/shared/contracts/lightingRuntime.ts`
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LightingOrigin {
    User,
    Tray,
    Popup,
    Boot,
    LeaseHue,
}

impl LightingOrigin {
    /// A choice: its targets are saved on arrival and its mode once it runs.
    fn is_choice(self) -> bool {
        matches!(self, Self::User | Self::Tray | Self::Popup)
    }
}

/// `targets` arrives as names so an unknown one is answered with a coded
/// status, which a failed deserialisation could never carry.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyOutputsRequest {
    #[serde(default)]
    pub mode: Option<LightingModeConfig>,
    /// By output, for a window that names no lights yet. Not beside `lights`.
    #[serde(default)]
    pub targets: Option<Vec<String>>,
    /// The lights this choice switches, by id. The others stay as they are.
    #[serde(default)]
    pub lights: Option<LightChoice>,
    pub origin: LightingOrigin,
    /// `mode` is a scene: its brightness is the scene's, not one the user chose.
    #[serde(default)]
    pub scene: Option<ScenePlay>,
}

/// A request whose targets parsed.
struct Request {
    mode: Option<LightingModeConfig>,
    targets: Option<OutputTargets>,
    /// They are switched in what is saved by then.
    lights: Option<NamedLights>,
    origin: LightingOrigin,
    scene: Option<ScenePlay>,
    /// Not asked for by a program outside the app.
    by_hand: bool,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyOutputsOutcome {
    pub hue_start_code: Option<String>,
    pub hue_left_out: Option<HueLeftOutReason>,
    /// A choice that named Hue did not run on it, and ran on nothing else.
    pub hue_not_started: Option<HueLeftOutReason>,
    pub apply_status: Option<CommandStatus>,
    pub stop_failed: Vec<OutputTarget>,
    pub dropped_targets: Vec<OutputTarget>,
    pub mode_ended: bool,
    /// The bound WLED device and the strip layout disagree on the LED count:
    /// part of the strip will not follow. Only said by the apply that found it.
    pub wled_advisory: Option<WledLiveFrameAdvisory>,
}

/// A choice's answer as the snapshot carries it, so a surface that did not
/// make the choice — the main window for the tray and the popup — can say
/// what happened. Choices publish one, and two endings nobody waits for any more: a launch without a
/// picture and a return whose strip never started. A superseded choice publishes none. One left to a
/// wait of the launch publishes where the last wait ends without light, after its own turn.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightingOutcome {
    pub request_id: u64,
    pub origin: LightingOrigin,
    /// The mode that was asked for; the snapshot's own is what runs.
    pub kind: LightingModeKind,
    pub status: CommandStatus,
    pub outcome: ApplyOutputsOutcome,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyOutputsResult {
    pub status: CommandStatus,
    pub request_id: u64,
    pub snapshot: LightingRuntimeSnapshot,
    pub outcome: ApplyOutputsOutcome,
}

/// `reason` is the code of the gate that refused the choice.
fn refused_status(reason: String) -> CommandStatus {
    outputs_status(
        "OUTPUTS_REFUSED",
        "The lighting change was refused; what was running still runs.",
        Some(reason),
    )
}

/// Sole constructor for the transaction's status, so the contract verifier
/// can harvest its codes from one call shape.
fn outputs_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus {
        code: code.to_string(),
        message: message.to_string(),
        details,
    }
}

/// `apply` is what the mode's own start answered.
fn start_failed_status(apply: Option<&CommandStatus>) -> CommandStatus {
    outputs_status(
        "OUTPUTS_START_FAILED",
        "The lighting mode could not start, and nothing is running.",
        apply.and_then(|status| status.details.clone()),
    )
}

fn no_lights_status() -> CommandStatus {
    outputs_status(
        "OUTPUTS_NO_LIGHTS",
        "No light is switched on, so there is nothing to run the mode on.",
        None,
    )
}

fn held_status(by: HeldBy) -> CommandStatus {
    outputs_status(
        "OUTPUTS_HELD",
        "Somebody else has the lights; nothing was touched.",
        Some(by.as_str().to_string()),
    )
}

fn nothing_running_status() -> CommandStatus {
    outputs_status(
        "OUTPUTS_NOTHING_RUNNING",
        "Lighting is off, so there is no mode for Hue to join.",
        None,
    )
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/// What the user asked for, as of the newest request.
#[derive(Clone, Debug, Default)]
pub(crate) struct LightingIntent {
    known: bool,
    pub(crate) kind: LightingModeKind,
    /// The selection for this session; a left-out target drops from it.
    pub(crate) targets: OutputTargets,
    /// A choice asked for `kind` and it has not been saved yet. Level, not
    /// edge: a choice superseded by an unplug is saved by whichever
    /// transaction runs it.
    persist_mode: bool,
    /// Who made the choice of `kind` that nobody has answered yet: the launch that carries it on
    /// answers for it, or the last of the waits it is left to. `None` for a launch's own light.
    chosen_from: Option<LightingOrigin>,
    /// The user pressed Off, or went away, and nothing has run it yet. Level, as `persist_mode` is:
    /// whichever transaction ends the mode switches the lights off rather than letting them go back.
    switch_off: bool,
    /// `kind` comes from a launch restore that is still running: a leave that puts it out hands it back
    /// as one, which waits for a bridge or a strip that is not there yet.
    launching: bool,
    /// The ticket of the request that last said what should run.
    mode_ticket: u64,
    /// The same of the last one somebody made: a launch restore says it for nobody.
    chosen_ticket: u64,
    /// What the user has on and left `targets` only because it went away or would not start. The next
    /// strip to connect puts `usb` back; Hue waits to be turned on again. Never an output the user
    /// turned off.
    pub(crate) missing: OutputTargets,
}

impl LightingIntent {
    /// What should run, where nobody pressed Off or went away.
    fn run(&mut self, kind: LightingModeKind) {
        self.kind = kind;
        self.switch_off = false;
        self.launching = false;
    }

    /// `run`, for a launch restore or its resume.
    fn launch(&mut self, kind: LightingModeKind) {
        self.run(kind);
        self.launching = true;
    }

    /// An Off the user is owed: the lights end dark, whatever else ends the mode.
    fn owes_off(&self) -> bool {
        self.kind == LightingModeKind::Off && self.switch_off
    }

    /// What the session went on without and the user has on. A missing `usb` can also stand for a strip that
    /// never was.
    fn went_without(&self, saved: Option<&PersistedShellState>) -> OutputTargets {
        let on = saved.and_then(saved_targets).unwrap_or_default();
        self.missing.intersection(&on).copied().collect()
    }

    fn with_usb(&self) -> Self {
        let mut intent = self.clone();
        intent.targets.insert(OutputTarget::Usb);
        intent
    }

    /// `target` is out of the session through no choice of the user's.
    fn miss(&mut self, target: OutputTarget) {
        if self.targets.remove(&target) {
            self.missing.insert(target);
        }
    }

    fn bring(&mut self, target: OutputTarget) {
        self.missing.remove(&target);
        self.targets.insert(target);
    }

    /// A launch asks every output the user has on, whatever this session went on without.
    fn bring_all(&mut self) {
        let missing = std::mem::take(&mut self.missing);
        self.targets.extend(missing);
    }

    /// The user let go of `target`.
    fn give_up(&mut self, target: OutputTarget) {
        self.missing.remove(&target);
        self.targets.remove(&target);
    }

    /// The lights a choice named, as they are saved now.
    fn follow_lights(&mut self, lights: NamedLights, saved: Option<&PersistedShellState>) {
        if lights.strips {
            let any_on = saved.is_some_and(|saved| !saved.strips_on().is_empty());
            if !any_on {
                self.give_up(OutputTarget::Usb);
            } else if lights.a_strip_on {
                self.bring(OutputTarget::Usb);
            }
        }
        if lights.hue.is_some() {
            let on = saved
                .and_then(PersistedShellState::last_output_targets)
                .is_some_and(|names| names.iter().any(|name| name == OutputTarget::Hue.as_str()));
            if on {
                self.bring(OutputTarget::Hue);
            } else {
                self.give_up(OutputTarget::Hue);
            }
        }
    }

    /// The saved port was refused at launch: `usb` is out for this session, and a paired Hue stands in
    /// for it where no light of a brand is on (`lights_on`). False when the outputs name another light, so
    /// nothing changes.
    fn refuse_usb(&mut self, hue_paired: bool, lights_on: bool) -> bool {
        // An empty selection was saved by a build that wrote this same fallback down. With a light of a brand
        // it is the user's own: every strip and Hue are off.
        let wants_usb =
            self.targets.contains(&OutputTarget::Usb) || (self.targets.is_empty() && !lights_on);
        if !wants_usb {
            return false;
        }
        self.targets.remove(&OutputTarget::Usb);
        self.missing.insert(OutputTarget::Usb);
        if hue_paired && !lights_on {
            self.bring(OutputTarget::Hue);
        }
        true
    }

    /// A mode ended with its last output: what of the selection from `before` is only missing is selected again,
    /// for when it comes back. A light that was switched meanwhile stays as it was switched.
    fn keep_selected(&mut self, before: &OutputTargets) {
        for target in before {
            if self.missing.contains(target) {
                self.bring(*target);
            }
        }
    }
}

/// Who connected a local output.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ConnectedBy {
    User,
    /// The user's Try again on a strip that is saved.
    Retry,
    /// The launch, or a port that was plugged back in.
    Itself,
}

/// How the last local output stopped being there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Gone {
    /// The cable, which the user is told about.
    Unplugged,
    /// Let go of from the Devices page.
    Released,
    /// It never came: the saved port was refused at launch.
    Refused,
}

/// What a choice's targets do to the saved ones.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum SaveTargets {
    /// Only what they change against the session's selection, which is what the sender saw. That one
    /// can lack an output the user has on, a strip unplugged or a bridge that would not start, and
    /// hold one that stands in for it; neither is the user's choice.
    Changes,
    /// Exactly as sent.
    Outright,
}

/// What a request came to as it arrived.
struct Arrival {
    ticket: u64,
    /// The targets to save, when the request is a choice that named them.
    to_save: Option<OutputTargets>,
    /// It names the mode that runs, and no other choice is on its way.
    runs_already: bool,
    /// What ran, or was on its way, until then. `None` where nobody has said yet in this session.
    before: Option<LightingModeKind>,
    /// It is a launch restore, and carries on the choice that was still on its way.
    carries_choice: bool,
    /// It is a launch restore, and this session has a light already, newer than the saved one.
    goes_on: bool,
    /// It is the session's first launch restore: the page is there from here on.
    first_launch: bool,
    /// It took the lights from an app.
    taken: Option<TakenOver>,
    /// It switches lights while a launch or a return is on its way or waits for one of them, and brings
    /// that mode up on the lights that are on now.
    carries_on: Option<PutOut>,
    /// What going away had put out, when a mode is chosen in its place.
    put_out: Option<PutOut>,
}

/// What `admit_drop` wrote down.
struct Dropped {
    ticket: u64,
    /// The selection from before.
    previous: OutputTargets,
    hue_to_join: bool,
}

/// Who opened the Hue stream, which decides who may stop it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum HueOwner {
    /// No transaction and no lease: the state until one opens a stream, and
    /// after each stop. A stream found under it is left alone unless the
    /// running mode used it.
    #[default]
    Nobody,
    Transaction,
    Lease,
}

/// Who borrows the stream (`lease.rs`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HueHolder {
    /// A test pattern: LED Setup, or an Identify in Devices.
    Test,
    /// A test picture of the preview, by the number of its press.
    Picture(u64),
}

impl std::fmt::Display for HueHolder {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Test => "test",
            Self::Picture(_) => "picture",
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Returned {
    Test,
    PicturesUpTo(u64),
    /// The user is away: no window can hand anything back.
    Everyone,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Lease {
    test: bool,
    picture: Option<u64>,
    /// The lease opened the stream, so the last holder owes it a stop. Not when it was streaming
    /// already, or refused: hands off then.
    opened: bool,
}

impl Lease {
    /// `false` when the test holds it already; another picture takes the one before's place.
    fn take_up(&mut self, holder: HueHolder) -> bool {
        match holder {
            HueHolder::Test => !std::mem::replace(&mut self.test, true),
            HueHolder::Picture(press) => {
                self.picture = Some(press);
                true
            }
        }
    }

    /// Whether the stream is to be stopped now: the lease opened it and nobody holds it any more.
    fn give_back(&mut self, returned: Returned) -> bool {
        if matches!(returned, Returned::Test | Returned::Everyone) {
            self.test = false;
        }
        self.picture = self.picture.filter(|&press| match returned {
            Returned::Test => true,
            Returned::PicturesUpTo(last) => press > last,
            Returned::Everyone => false,
        });
        !self.test && self.picture.is_none() && std::mem::take(&mut self.opened)
    }
}

#[derive(Clone, Copy, Debug)]
enum BootRetryPlan {
    Resume {
        kind: LightingModeKind,
        /// Why the start that is waited for was refused.
        left_out: HueLeftOutReason,
        since: u64,
    },
    Rejoin {
        left_out: HueLeftOutReason,
        since: u64,
    },
}

impl BootRetryPlan {
    /// The ticket of the launch restore that waits.
    fn since(self) -> u64 {
        match self {
            Self::Resume { since, .. } | Self::Rejoin { since, .. } => since,
        }
    }
}

/// What a wait of the launch that brought no light up owes the choice left to it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LeftChoice {
    /// Nobody chose, someone has chosen since, or a turn is on its way that answers by itself.
    Nobody,
    /// Another wait can still bring it up, and answers when it ends.
    StillWaits,
    /// It is over: whoever takes this tells it.
    Unanswered(LightingOrigin),
}

/// What parking a launch restore's Hue plan came to.
enum Parked {
    /// This launch already resumed once: nothing waits.
    Spent,
    /// The bridge's answer took the plan as it was parked, and resumes it.
    Taken,
    /// The monitor already has the bridge answering.
    FireNow(BootRetryPlan),
    /// Waiting, under this generation, for the bridge to answer.
    Waiting(u64),
}

#[derive(Default)]
pub(crate) struct CancelToken {
    cancelled: AtomicBool,
    notify: tokio::sync::Notify,
}

impl CancelToken {
    pub(crate) fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

struct BootRetry {
    token: Arc<CancelToken>,
    plan: BootRetryPlan,
}

/// A launch restore, or a return, that left the local output out because no strip or WLED
/// panel was there yet. Answered by the first one to connect before `deadline`.
#[derive(Clone, Debug)]
struct BootSinkWait {
    kind: LightingModeKind,
    /// The ticket of the launch restore or the return that waits.
    since: u64,
    deadline: Instant,
    /// The mode ran before the user went away: it comes back as one that goes on, not as a launch.
    returning: bool,
    /// How the mode's start failed on an output that is listed and would not open.
    failure: Option<CommandStatus>,
}

/// What going away put out.
#[derive(Clone, Copy, Debug)]
struct PutOut {
    kind: LightingModeKind,
    /// It was still a launch restore, running or waiting for the bridge or a strip; it comes back as
    /// one, so it waits again for whichever is still missing.
    launching: bool,
}

#[derive(Default)]
pub(crate) struct OutputsState {
    /// The lights that no target names.
    pub(crate) driven: Arc<Driven>,
    /// The user is away and the lights go out for it, whether or not something was put out then.
    is_away: AtomicBool,
    /// A save since the last refresh changed a light that no target names.
    light_rows_changed: AtomicBool,
    next_ticket: AtomicU64,
    latest_ticket: AtomicU64,
    /// The newest ticket whose turn is over: with a newer one out, somebody waits for the lights.
    last_turn: AtomicU64,
    /// Woken when a turn is over, a test or a picture comes or goes, and by a choice by hand, for an
    /// answer of the rule for apps that waits for its own turn.
    lights_changed: tokio::sync::Notify,
    /// Locked after the intent, never before it.
    app_light: Mutex<AppLightState>,
    /// The newest ticket of a choice by hand, one that only switches lights included.
    pressed: AtomicU64,
    /// Presses on the tray that say what should run; the newest one counts.
    tray_presses: AtomicU64,
    /// The page has sent its launch restore. Written with the intent locked.
    launch_asked: AtomicBool,
    /// Woken by every ticket, for a turn waiting on the bridge (`wait_on_bridge`).
    arrived: tokio::sync::Notify,
    intent: Mutex<LightingIntent>,
    hue_owner: Mutex<HueOwner>,
    lease: Mutex<Lease>,
    hue_stop_unconfirmed: AtomicBool,
    boot_retry: Mutex<Option<BootRetry>>,
    boot_sink_wait: Mutex<Option<BootSinkWait>>,
    /// Until then a strip that goes is one that is still waking, not one that was unplugged.
    returned_until: Mutex<Option<Instant>>,
    /// `None` is `LAUNCH_PICTURE_WAIT`; tests shorten it.
    launch_picture_wait: Mutex<Option<Duration>>,
    /// The launch that has shown no picture yet, for the one task that asks about it.
    launch_wait: Mutex<Option<LaunchWait>>,
    /// Another turn carries it on.
    launch_carried_on: tokio::sync::Notify,
    /// The tasks that wait for it.
    #[cfg(test)]
    launch_waits: std::sync::atomic::AtomicUsize,
    /// The launch found the saved port refused, and nothing has connected since. Every launch request
    /// of this session is answered with it, a reload's too.
    usb_refused: AtomicBool,
    /// A local output came back by itself and is still there, with `usb` not chosen since.
    unasked_output: AtomicBool,
    /// What going away put out, for coming back to put back. Memory only: a
    /// crash while away resumes the last real choice from disk at launch.
    away: Mutex<Option<PutOut>>,
    /// A launch restore Hue was left out of because the bridge did not
    /// answer, waiting for the health monitor to see it reachable.
    boot_hue_parked: Mutex<Option<BootRetryPlan>>,
    /// Set once a parked resume fired: at most one per launch.
    boot_hue_park_spent: AtomicBool,
    /// Whether the last Hue health publish said the bridge answers; the park
    /// fires on the edge into it, or at once when it already does.
    hue_reachable: AtomicBool,
    /// Tells a park's timeout from a later park's.
    boot_hue_park_generation: AtomicU64,
    /// `None` is `BOOT_RESUME_PROBE_WINDOW`; tests shorten it.
    boot_hue_park_window: Mutex<Option<Duration>>,
    /// `None` is `OUTPUT_RETRY_WAIT`; tests shorten it.
    output_retry_wait: Mutex<Option<Duration>>,
    /// An output that failed to start is to be asked once more, when that wait ends.
    output_retry_pending: AtomicBool,
    /// Bumped by every save of a setting the mode reads; a refresh runs only
    /// if no later save arrived during its debounce.
    settings_generation: AtomicU64,
    /// A save since the last refresh named a setting other than a strip's own,
    /// so the refresh runs whatever the strips say.
    settings_beyond_strips: AtomicBool,
    /// A save since the last refresh named the captured display, the same one again included: the
    /// refresh restarts a capture that died.
    display_chosen: AtomicBool,
    /// A save since the last refresh changed a strip other than the primary.
    other_strips_changed: AtomicBool,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl OutputsState {
    /// The session has no light. The user can still have one on that it went on without (`went_without`).
    fn has_no_light(&self, intent: &LightingIntent) -> bool {
        intent.targets.is_empty() && !self.driven.any_on()
    }

    /// Every light is switched off.
    fn is_every_light_off(
        &self,
        intent: &LightingIntent,
        saved: Option<&PersistedShellState>,
    ) -> bool {
        self.has_no_light(intent) && intent.went_without(saved).is_empty()
    }

    /// The end of every turn. `EndOfTurn` has said by then that its ticket is answered.
    pub(super) fn settle_after_a_turn(&self) {
        let overtaken = self.somebody_waits();
        let is_away = self.is_away.load(Ordering::SeqCst) || locked(&self.away).is_some();
        let pausing = is_away || self.app_light_kind() == Some(LightingModeKind::Off);
        self.driven.turn_is_over(overtaken, pausing);
    }

    /// How the Off that `intent` owes leaves the lights that no target names, and the request that wanted it.
    /// `None` where it owes none.
    fn end_of(&self, intent: &LightingIntent) -> Option<(Said, u64)> {
        let said = if self.hands_back() {
            Said::Ended
        } else if !intent.owes_off() {
            return None;
        } else if intent.persist_mode {
            Said::Off
        } else {
            Said::Paused
        };
        Some((said, intent.mode_ticket))
    }

    /// A request has its ticket and has not had its turn. The turn that asks may be that request's own.
    fn somebody_waits(&self) -> bool {
        self.latest_ticket.load(Ordering::SeqCst) > self.last_turn.load(Ordering::SeqCst)
    }

    fn issue_ticket(&self) -> u64 {
        let ticket = self.next_ticket.fetch_add(1, Ordering::SeqCst) + 1;
        self.latest_ticket.fetch_max(ticket, Ordering::SeqCst);
        self.arrived.notify_waiters();
        ticket
    }

    /// Writes the intent and takes a ticket under one lock, so whoever sees the ticket sees what it
    /// asked for.
    fn admit(&self, change: impl FnOnce(&mut LightingIntent)) -> u64 {
        let mut intent = locked(&self.intent);
        change(&mut intent);
        self.issue_ticket()
    }

    /// For a request that says what should run.
    fn issue_mode_ticket(&self, intent: &mut LightingIntent) -> u64 {
        intent.mode_ticket = self.issue_ticket();
        intent.chosen_ticket = intent.mode_ticket;
        intent.mode_ticket
    }

    /// The lights go out for a user who leaves. The ticket, and the mode that was chosen and is not saved yet;
    /// `None` with nothing to put out. Under one lock: a mode chosen between the look at what runs and the Off
    /// would be put out with it, and the return would bring back the one from before.
    fn admit_leave(&self) -> Option<(u64, Option<LightingModeKind>)> {
        let mut intent = locked(&self.intent);
        if !intent.known || intent.owes_off() {
            return None;
        }
        // A launch restore that lit the strip first has not ended while Hue waits to join it.
        let hue_waits = self.hue_waits_to_join();
        let put_out = if intent.kind == LightingModeKind::Off {
            // Off, but a launch restore or a return would still light it once the bridge or a strip
            // answers.
            self.waiting_mode()?
        } else {
            PutOut {
                kind: intent.kind,
                launching: intent.launching || hue_waits,
            }
        };
        locked(&self.away).replace(put_out);
        locked(&self.returned_until).take();
        let unsaved = intent.persist_mode.then_some(intent.kind);
        intent.run(LightingModeKind::Off);
        intent.persist_mode = false;
        intent.switch_off = true;
        if hue_waits {
            // Left out of the session for as long as it waited.
            intent.bring(OutputTarget::Hue);
        }
        Some((self.issue_mode_ticket(&mut intent), unsaved))
    }

    /// What was put out comes back. Under one lock with its ticket: in between, an app's light that is to
    /// come back would count as ended.
    fn admit_return(&self) -> Option<(PutOut, u64)> {
        let mut intent = locked(&self.intent);
        let back = locked(&self.away).take()?;
        if back.launching {
            intent.launch(back.kind);
        } else {
            intent.run(back.kind);
        }
        let ticket = self.issue_mode_ticket(&mut intent);
        Some((back, ticket))
    }

    /// Lets a launch wait that has its answer write the intent, unless someone has said what should
    /// run since that launch.
    /// `lights` is the mode it brings up where nothing runs.
    fn admit_resume(
        &self,
        since: u64,
        lights: Option<LightingModeKind>,
        change: impl FnOnce(&mut LightingIntent),
    ) -> Option<u64> {
        let mut intent = locked(&self.intent);
        if intent.mode_ticket > since || !lights.is_none_or(|kind| self.may_come_up(kind)) {
            return None;
        }
        change(&mut intent);
        Some(self.issue_ticket())
    }

    /// Whether a turn after `since` has said what should run.
    fn is_said_anew(&self, since: u64) -> bool {
        locked(&self.intent).mode_ticket > since
    }

    /// `is_said_anew`, by someone.
    fn is_chosen_anew(&self, since: u64) -> bool {
        locked(&self.intent).chosen_ticket > since
    }

    /// Takes the choice left to the waits of the launch, for the end of one that lit nothing. `since`
    /// is the ticket of the turn that waited, or that a wait's answer ran.
    fn take_left_choice(&self, since: u64) -> LeftChoice {
        let mut intent = locked(&self.intent);
        let on_its_way = intent.launching && intent.kind != LightingModeKind::Off;
        let Some(origin) = intent.chosen_from else {
            return LeftChoice::Nobody;
        };
        if intent.mode_ticket > since || on_its_way {
            return LeftChoice::Nobody;
        }
        if self.waiting_mode().is_some() {
            return LeftChoice::StillWaits;
        }
        intent.chosen_from = None;
        LeftChoice::Unanswered(origin)
    }

    /// A launch behind the turn that holds `ticket` carries that turn's choice on, and answers for it.
    fn is_carried_on(&self, ticket: u64) -> bool {
        let intent = locked(&self.intent);
        intent.mode_ticket > ticket && intent.launching && intent.persist_mode
    }

    /// Leaves a choice that came before the page as it was asked for: the launch still to come brings
    /// it up. `false` once the page has asked.
    fn keep_for_the_launch(&self) -> bool {
        let mut intent = locked(&self.intent);
        if !intent.persist_mode || self.launch_asked.load(Ordering::SeqCst) {
            return false;
        }
        intent.launching = true;
        true
    }

    /// The light this session already has: it runs, starts, or waits for an output.
    fn light_of_the_session(
        &self,
        intent: &LightingIntent,
        running_kind: LightingModeKind,
    ) -> Option<LightingModeKind> {
        [intent.kind, running_kind]
            .into_iter()
            .find(|kind| *kind != LightingModeKind::Off)
            .or_else(|| self.waiting_mode().map(|waiting| waiting.kind))
    }

    /// `target` did not run for the turn that holds `ticket`. A launch behind it asks every output anew.
    fn miss(&self, ticket: u64, target: OutputTarget) {
        let mut intent = locked(&self.intent);
        if intent.mode_ticket <= ticket || !intent.launching {
            intent.miss(target);
        }
    }

    /// A request behind the launch restore that set `plan` has answered its wait already, as it
    /// would have by cancelling it: it said what should run, took Hue out, or, for a rejoin, chose
    /// the outputs.
    fn has_answered(&self, plan: BootRetryPlan) -> bool {
        let intent = locked(&self.intent);
        self.is_superseded(plan.since())
            && (intent.mode_ticket > plan.since()
                || !intent.targets.contains(&OutputTarget::Hue)
                || matches!(plan, BootRetryPlan::Rejoin { .. }))
    }

    /// An Off arrived behind the turn that holds `ticket`, and waits for it.
    fn off_waits_behind(&self, ticket: u64) -> bool {
        let intent = locked(&self.intent);
        self.is_superseded(ticket) && intent.owes_off()
    }

    /// What arrived behind the turn that holds `ticket` runs without Hue.
    fn hue_unwanted_behind(&self, ticket: u64) -> bool {
        let intent = locked(&self.intent);
        self.is_superseded(ticket)
            && (intent.kind == LightingModeKind::Off
                || !intent.targets.contains(&OutputTarget::Hue))
    }

    /// What arrived behind the turn that holds `ticket` runs on Hue.
    fn hue_wanted_behind(&self, ticket: u64) -> bool {
        self.is_superseded(ticket) && !self.hue_unwanted_behind(ticket)
    }

    /// An id for a lease operation: unique, but never the newest ticket, so a
    /// test pattern borrowing Hue supersedes no mode change.
    fn lease_id(&self) -> u64 {
        self.next_ticket.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn is_superseded(&self, ticket: u64) -> bool {
        self.latest_ticket.load(Ordering::SeqCst) != ticket
    }

    pub(crate) fn intent(&self) -> LightingIntent {
        locked(&self.intent).clone()
    }

    pub(crate) fn hue_stop_unconfirmed(&self) -> bool {
        self.hue_stop_unconfirmed.load(Ordering::SeqCst)
    }

    fn owner(&self) -> HueOwner {
        locked(&self.hue_owner).to_owned()
    }

    fn set_owner(&self, owner: HueOwner) {
        locked(&self.hue_owner).clone_from(&owner);
    }

    fn with_lease<T>(&self, change: impl FnOnce(&mut Lease) -> T) -> T {
        change(&mut locked(&self.lease))
    }

    /// Writes the request into the intent and takes its ticket, under one
    /// lock: a Hue restart that arrives with an Off either sees it or is
    /// overtaken by it.
    fn record_arrival(
        &self,
        request: &Request,
        running_kind: LightingModeKind,
        persisted: Option<&PersistedShellState>,
        save: SaveTargets,
        saved_now: impl Fn() -> Option<PersistedShellState>,
    ) -> Arrival {
        let mut intent = locked(&self.intent);
        self.arrive(
            &mut intent,
            request,
            running_kind,
            persisted,
            save,
            saved_now,
        )
    }

    /// `record_arrival`, for a caller that asked something of the intent under the same lock.
    fn arrive(
        &self,
        intent: &mut LightingIntent,
        request: &Request,
        running_kind: LightingModeKind,
        persisted: Option<&PersistedShellState>,
        save: SaveTargets,
        saved_now: impl Fn() -> Option<PersistedShellState>,
    ) -> Arrival {
        let ticket = self.issue_ticket();
        if request.by_hand && request.origin.is_choice() {
            self.pressed.fetch_max(ticket, Ordering::SeqCst);
        }
        let chooses = request.origin.is_choice() && request.mode.is_some();
        // A mode chosen while away is what runs on return. One asked for from outside is refused then.
        let put_out = (chooses && request.by_hand)
            .then(|| locked(&self.away).take())
            .flatten();
        let taken = chooses
            .then(|| self.choose_over_app_light(intent))
            .flatten();
        // The user's own light is asked for again, though an app's has the lights.
        let running_kind = match &taken {
            Some(_) => intent.kind,
            None => running_kind,
        };
        // Read before it is written over: what runs may have been answered by a choice still on its way.
        let runs_already = running_kind != LightingModeKind::Off
            && request.mode.as_ref().map(|mode| mode.kind) == Some(running_kind)
            && (!intent.known || intent.kind == running_kind);
        let before = intent.known.then_some(intent.kind);
        let is_launch = request.origin == LightingOrigin::Boot;
        let carries_choice = is_launch && intent.persist_mode;
        let first_launch = is_launch && !self.launch_asked.swap(true, Ordering::SeqCst);
        let goes_on = is_launch
            && (carries_choice
                || self.holds_app_light()
                || self.light_of_the_session(intent, running_kind).is_some());
        let to_save = self.write_intent(intent, request, running_kind, persisted, save);
        if let Some(lights) = request.lights {
            intent.follow_lights(lights, saved_now().as_ref());
        }
        if chooses && self.has_no_light(intent) && intent.kind != LightingModeKind::Off {
            // Its lights are those the session went on without: they light, or say what keeps them.
            for target in intent.went_without(saved_now().as_ref()) {
                intent.bring(target);
            }
        }
        let carries_on = (request.lights.is_some() && request.mode.is_none())
            .then(|| self.carry_on(intent))
            .flatten();
        if request.mode.is_some() || is_launch {
            intent.mode_ticket = ticket;
        }
        // Nobody chose what is asked for from outside, and it drops no scene the tray is about to play.
        if request.by_hand && request.mode.is_some() && !is_launch {
            intent.chosen_ticket = ticket;
        }
        Arrival {
            ticket,
            to_save,
            runs_already,
            before,
            carries_choice,
            goes_on,
            first_launch,
            taken,
            carries_on,
            put_out,
        }
    }

    /// The mode of a launch or a return that has not come up yet, for the turn of a choice that switched
    /// lights: with the wait it set the choice would have ended it, or left it waiting for a light that is
    /// off beside one that is there.
    fn carry_on(&self, intent: &mut LightingIntent) -> Option<PutOut> {
        if intent.kind != LightingModeKind::Off {
            let (usb, hue) = (OutputTarget::Usb, OutputTarget::Hue);
            let hue_is_on = intent.targets.contains(&hue) || intent.missing.contains(&hue);
            if hue_is_on && !intent.targets.contains(&usb) && self.pending_retry_is_rejoin() {
                // It ran on the strip alone and Hue was to join it: now it waits for Hue.
                intent.bring(hue);
                intent.launching = true;
            }
            // With the last light off there is nothing to bring it up on: the choice ends it.
            return (intent.launching && !self.has_no_light(intent)).then_some(PutOut {
                kind: intent.kind,
                launching: true,
            });
        }
        let waits = self.waiting_mode().filter(|waits| {
            !intent.owes_off() && !self.has_no_light(intent) && self.may_come_up(waits.kind)
        })?;
        if waits.launching {
            intent.launch(waits.kind);
        } else {
            intent.run(waits.kind);
        }
        Some(waits)
    }

    /// Puts Hue in the intent and takes a ticket, unless there is no mode for
    /// it to join. While Off one that was missing is there again for the next.
    fn admit_hue_restart(&self) -> Option<u64> {
        let mut intent = locked(&self.intent);
        if !intent.known {
            return None;
        }
        if intent.kind == LightingModeKind::Off {
            if intent.missing.contains(&OutputTarget::Hue) {
                intent.bring(OutputTarget::Hue);
            }
            return None;
        }
        intent.bring(OutputTarget::Hue);
        Some(self.issue_ticket())
    }

    fn write_intent(
        &self,
        intent: &mut LightingIntent,
        request: &Request,
        running_kind: LightingModeKind,
        persisted: Option<&PersistedShellState>,
        save: SaveTargets,
    ) -> Option<OutputTargets> {
        let saved = || {
            persisted.and_then(saved_targets).unwrap_or_else(|| {
                let has_strips = !persisted.is_some_and(all_strips_are_off);
                has_strips
                    .then_some(OutputTarget::Usb)
                    .into_iter()
                    .collect()
            })
        };
        if request.origin == LightingOrigin::Boot {
            let light = self.light_of_the_session(intent, running_kind);
            let kind = request
                .mode
                .as_ref()
                .map(|mode| mode.kind)
                .or(light)
                .or_else(|| self.app_light_kind())
                .or_else(|| Some(persisted?.lighting_mode()?.kind))
                .unwrap_or_default();
            // Only while nothing runs or is to run: a webview reload restores too, and must
            // not turn off lights the user has on.
            // Nor light a locked screen: a restore while away (a reload, a
            // crashed webview) waits for the return like everything else.
            let stay_off = (light.is_none()
                && !self.holds_app_light()
                && persisted.is_some_and(PersistedShellState::launch_lights_off))
                || locked(&self.away).is_some();
            if intent.persist_mode {
                // The tray is there before the page is: what was chosen in it and is still on its way
                // is what the launch brings up, not the light of last time.
                intent.launching = true;
                intent.bring_all();
            } else {
                intent.clone_from(&LightingIntent {
                    known: true,
                    kind: if stay_off {
                        LightingModeKind::Off
                    } else {
                        kind
                    },
                    targets: request.targets.clone().unwrap_or_else(saved),
                    launching: true,
                    // Left to a wait that this launch sets anew, or to a return.
                    chosen_from: intent.chosen_from,
                    chosen_ticket: intent.chosen_ticket,
                    ..LightingIntent::default()
                });
            }
            if self.usb_refused.load(Ordering::SeqCst) {
                let hue_paired = persisted.is_some_and(hue_is_paired);
                intent.refuse_usb(hue_paired, self.driven.any_on());
            }
            return None;
        }
        if !intent.known {
            intent.clone_from(&LightingIntent {
                known: true,
                kind: running_kind,
                targets: saved(),
                ..LightingIntent::default()
            });
        }
        if let Some(mode) = &request.mode {
            intent.run(mode.kind);
            intent.persist_mode = request.origin.is_choice();
            intent.chosen_from = Some(request.origin);
            intent.switch_off = intent.persist_mode && mode.kind == LightingModeKind::Off;
        }
        let targets = request.targets.clone()?;
        let before = std::mem::replace(&mut intent.targets, targets.clone());
        // While its area is waited for Hue is out of the session and still on to the user, so its switch
        // turns it off by naming what the session has. Nothing else sends that.
        let ends_the_wait = request.origin.is_choice()
            && targets == before
            && !targets.contains(&OutputTarget::Hue)
            && self.pending_retry_is_rejoin();
        if ends_the_wait {
            intent.give_up(OutputTarget::Hue);
        }
        // Only a request that turns an output on or off says what the user wants of it.
        intent
            .missing
            .retain(|target| targets.contains(target) == before.contains(target));
        if !request.origin.is_choice() {
            return None;
        }
        if save == SaveTargets::Outright {
            return Some(targets);
        }
        let mut chosen: OutputTargets = saved();
        chosen.retain(|target| targets.contains(target) || !before.contains(target));
        chosen.extend(targets.difference(&before));
        if ends_the_wait {
            chosen.remove(&OutputTarget::Hue);
        }
        Some(chosen)
    }

    /// The last local output went: takes `usb` out of the session and a ticket, and hands back the
    /// selection as it was. `None` when nothing follows from it: `usb` is neither selected nor
    /// driven, or it is all there is and nothing runs, which leaves the selection as Off does. With
    /// `hue_waits` the mode still had Hue coming, and goes on with it: `Dropped::hue_to_join`.
    fn admit_drop(&self, running: &LightingRuntimeSnapshot, hue_waits: bool) -> Option<Dropped> {
        let usb = OutputTarget::Usb;
        let mut intent = locked(&self.intent);
        let runs = running.mode.kind != LightingModeKind::Off;
        let concerned = intent.targets.contains(&usb) || running.active_targets.contains(&usb);
        let is_all_there_is = intent.targets.len() == 1 && !self.driven.any_on();
        if !intent.known || !concerned || (!runs && is_all_there_is) {
            return None;
        }
        // The launch itself still asks the bridge, or an unplug before this one that took its wait back: a
        // bridge that has not answered them has answered nobody.
        let hue_asked = intent.launching
            && intent.kind != LightingModeKind::Off
            && intent.targets.contains(&OutputTarget::Hue);
        let hue_to_join = hue_waits || hue_asked;
        if hue_to_join {
            intent.bring(OutputTarget::Hue);
            // The unplug takes the wait back; a lock that comes before its turn ends must still see one.
            intent.launching = true;
        }
        let previous = intent.targets.clone();
        intent.miss(usb);
        self.app_light_lost(usb);
        Some(Dropped {
            ticket: self.issue_ticket(),
            previous,
            hue_to_join,
        })
    }

    /// The launch's saved port was refused. What that leaves, or `None` when there is nothing to say
    /// now: the launch restore has not asked yet, or the outputs name another light.
    fn admit_refusal(&self, hue_paired: bool) -> Option<LightingIntent> {
        let mut intent = locked(&self.intent);
        self.usb_refused.store(true, Ordering::SeqCst);
        let is_out = intent.known && intent.refuse_usb(hue_paired, self.driven.any_on());
        is_out.then(|| intent.clone())
    }

    /// A local output came: a `usb` that was only missing is selected again. What that leaves, when
    /// this session has a selection, for the snapshot.
    fn usb_came_back(&self) -> Option<LightingIntent> {
        let mut intent = locked(&self.intent);
        self.usb_refused.store(false, Ordering::SeqCst);
        if intent.missing.contains(&OutputTarget::Usb) {
            intent.bring(OutputTarget::Usb);
        }
        intent.known.then(|| intent.clone())
    }

    /// `Deselected` while an output that came by itself has no `usb` to run on. Asked once per change
    /// to either, so choosing `usb` and turning it off again is not told back to the user.
    fn unasked_output(&self) -> Option<UsbHeldOutReason> {
        let intent = locked(&self.intent);
        if !intent.known {
            return None;
        }
        if intent.targets.contains(&OutputTarget::Usb) {
            self.unasked_output.store(false, Ordering::SeqCst);
        }
        self.unasked_output
            .load(Ordering::SeqCst)
            .then_some(UsbHeldOutReason::Deselected)
    }

    /// `kind` was interrupted and nothing runs now. A request that waits for its turn is left to it: a strip
    /// that was switched off is gone from here on, and its turn runs the mode on the lights that are on.
    pub(super) fn mode_did_not_come_back(&self, kind: LightingModeKind) {
        self.update_intent(|intent| {
            let request_waits =
                self.latest_ticket.load(Ordering::SeqCst) > self.last_turn.load(Ordering::SeqCst);
            if intent.kind == kind && !intent.persist_mode && !request_waits {
                intent.run(LightingModeKind::Off);
            }
        });
    }

    fn update_intent(&self, change: impl FnOnce(&mut LightingIntent)) {
        change(&mut locked(&self.intent));
    }

    /// What should run follows what the turn that holds `ticket` came to, unless a newer request has
    /// said since: an Off that arrived during a slow end was overwritten by the mode still running. Where the
    /// turn `shares` its ticket, the request that said so may still be to run, and answers for it itself. One
    /// that waits and said nothing of the mode, a Hue release say, leaves it to this turn.
    fn settle_mode(&self, ticket: u64, shares: bool, change: impl FnOnce(&mut LightingIntent)) {
        let mut intent = locked(&self.intent);
        let is_to_run = shares && intent.mode_ticket > self.last_turn.load(Ordering::SeqCst);
        if intent.mode_ticket <= ticket && !is_to_run {
            change(&mut intent);
        }
    }

    /// What the user had is held for a user who is away, or under an app that has the lights off. Not under a
    /// light of an app that has just gone out with its last output: nothing comes back after that one.
    fn ends_with_its_return(&self) -> bool {
        let off_for_an_app = self.app_light_kind() == Some(LightingModeKind::Off);
        off_for_an_app || locked(&self.away).is_some()
    }

    fn take_boot_retry(&self) -> Option<BootRetry> {
        locked(&self.boot_retry).take()
    }

    fn boot_retry_pending(&self) -> bool {
        locked(&self.boot_retry).is_some()
    }

    /// The mode of a launch restore, or of a return, that ended Off and still waits to run.
    fn waiting_mode(&self) -> Option<PutOut> {
        let resumed = |plan: BootRetryPlan| match plan {
            BootRetryPlan::Resume { kind, .. } => Some(PutOut {
                kind,
                launching: true,
            }),
            BootRetryPlan::Rejoin { .. } => None,
        };
        let area = locked(&self.boot_retry).as_ref().map(|retry| retry.plan);
        let bridge = *locked(&self.boot_hue_parked);
        let strip = locked(&self.boot_sink_wait).clone();
        area.and_then(resumed)
            .or_else(|| bridge.and_then(resumed))
            .or_else(|| {
                strip
                    .filter(|wait| Instant::now() < wait.deadline)
                    .map(|wait| PutOut {
                        kind: wait.kind,
                        launching: !wait.returning,
                    })
            })
    }

    /// How long a strip that is not there is still waited for after a return; `None` past it.
    fn return_deadline(&self) -> Option<Instant> {
        locked(&self.returned_until).filter(|until| Instant::now() < *until)
    }

    /// The ticket of the turn that waits for a strip.
    #[cfg(test)]
    pub(crate) fn waits_for_a_strip_since(&self) -> Option<u64> {
        locked(&self.boot_sink_wait).as_ref().map(|wait| wait.since)
    }

    fn launch_picture_wait(&self) -> Duration {
        locked(&self.launch_picture_wait).unwrap_or(LAUNCH_PICTURE_WAIT)
    }

    /// The turn whose launch is asked about.
    #[cfg(test)]
    pub(crate) fn launch_ticket(&self) -> u64 {
        locked(&self.launch_wait).map_or(0, |wait| wait.since)
    }

    #[cfg(test)]
    pub(crate) fn launch_waits(&self) -> usize {
        self.launch_waits.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub(crate) fn set_launch_picture_wait(&self, wait: Duration) {
        locked(&self.launch_picture_wait).replace(wait);
    }

    fn cancel_boot_sink_wait(&self, reason: &str) {
        if locked(&self.boot_sink_wait).take().is_some() {
            info!("[outputs] boot wait for a strip cancelled: {reason}");
        }
    }

    /// As a start that went on without `target` leaves it.
    #[cfg(test)]
    pub(crate) fn miss_for_tests(&self, target: OutputTarget) {
        self.update_intent(|intent| intent.miss(target));
    }

    #[cfg(test)]
    pub(crate) fn waits_for_the_bridge(&self) -> bool {
        self.boot_hue_parked()
    }

    #[cfg(test)]
    pub(crate) fn waits_for_a_strip(&self) -> bool {
        locked(&self.boot_sink_wait).is_some()
    }

    /// A wait past its window lapses unanswered.
    #[cfg(test)]
    pub(crate) fn lapse_boot_sink_wait(&self) {
        if let Some(wait) = locked(&self.boot_sink_wait).as_mut() {
            wait.deadline = Instant::now();
        }
    }

    fn strip_waits_to_join(&self) -> bool {
        locked(&self.boot_sink_wait).is_some()
    }

    /// A launch restore still waits for the area or the bridge.
    fn hue_waits_to_join(&self) -> bool {
        self.boot_retry_pending() || self.boot_hue_parked()
    }

    fn pending_retry_is_rejoin(&self) -> bool {
        matches!(
            locked(&self.boot_retry).as_ref().map(|retry| retry.plan),
            Some(BootRetryPlan::Rejoin { .. })
        ) || matches!(
            *locked(&self.boot_hue_parked),
            Some(BootRetryPlan::Rejoin { .. })
        )
    }

    fn boot_hue_parked(&self) -> bool {
        locked(&self.boot_hue_parked).is_some()
    }

    fn park_boot_hue(&self, plan: BootRetryPlan) -> Parked {
        if self.boot_hue_park_spent.load(Ordering::SeqCst) {
            return Parked::Spent;
        }
        let generation = self.boot_hue_park_generation.fetch_add(1, Ordering::SeqCst) + 1;
        locked(&self.boot_hue_parked).replace(plan);
        // The monitor already has the bridge answering: an edge will not come. Asked after the plan is
        // there: an answer is noted first and takes the plan after, so one of the two sees the other.
        if self.hue_reachable.load(Ordering::SeqCst) {
            let Some(plan) = locked(&self.boot_hue_parked).take() else {
                return Parked::Taken;
            };
            self.boot_hue_park_spent.store(true, Ordering::SeqCst);
            return Parked::FireNow(plan);
        }
        info!("[outputs] boot Hue resume parked until the bridge answers: {plan:?}");
        Parked::Waiting(generation)
    }

    fn cancel_boot_hue_park(&self, reason: &str) -> bool {
        let cancelled = locked(&self.boot_hue_parked).take().is_some();
        if cancelled {
            info!("[outputs] parked boot Hue resume cancelled: {reason}");
        }
        cancelled
    }

    /// The park `generation` made, if it is still waiting once its window ends.
    fn lapse_boot_hue_park(&self, generation: u64) -> Option<BootRetryPlan> {
        if self.boot_hue_park_generation.load(Ordering::SeqCst) != generation {
            return None;
        }
        locked(&self.boot_hue_parked).take()
    }

    fn boot_hue_park_window(&self) -> Duration {
        locked(&self.boot_hue_park_window).unwrap_or(BOOT_RESUME_PROBE_WINDOW)
    }

    /// A park window short enough for a test to see it end.
    #[cfg(test)]
    pub(crate) fn set_boot_hue_park_window(&self, window: Duration) {
        locked(&self.boot_hue_park_window).replace(window);
    }

    fn output_retry_wait(&self) -> Duration {
        locked(&self.output_retry_wait).unwrap_or(OUTPUT_RETRY_WAIT)
    }

    #[cfg(test)]
    pub(crate) fn output_retry_pending(&self) -> bool {
        self.output_retry_pending.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub(crate) fn set_output_retry_wait(&self, wait: Duration) {
        locked(&self.output_retry_wait).replace(wait);
    }

    /// The parked plan, on the edge into reachable. Takes it: it fires once.
    fn take_boot_hue_park(&self, reachable: bool) -> Option<BootRetryPlan> {
        let was = self.hue_reachable.swap(reachable, Ordering::SeqCst);
        if !reachable || was {
            return None;
        }
        let plan = locked(&self.boot_hue_parked).take()?;
        self.boot_hue_park_spent.store(true, Ordering::SeqCst);
        Some(plan)
    }
}

/// Forgetting the bridge ends every launch wait on it: the area wait and a
/// resume parked for the bridge to answer. Called first thing, so no step of
/// the forget that fails can leave one behind to fire on a later answer.
pub(crate) fn cancel_boot_hue_waits<R: Runtime>(app: &AppHandle<R>, reason: &str) {
    if app.try_state::<LightingRuntimeState>().is_some() {
        cancel_boot_retry(app, reason);
    }
}

/// A boot retry the user overtook: every choice supersedes it, and its notice
/// goes with it. A resume parked until the bridge answers goes too.
fn cancel_boot_retry<R: Runtime>(app: &AppHandle<R>, reason: &str) {
    let state = app.state::<LightingRuntimeState>();
    if state.outputs.cancel_boot_hue_park(reason) {
        health::note_boot_resume_pending(app, false);
    }
    let Some(retry) = state.outputs.take_boot_retry() else {
        // A wait that already gave up still says so; the choice answers it as
        // it would a pending one. Without this the notice outlived the choice
        // whenever the wait ended first.
        if state.snapshot.read().boot_hue_retry == Some(BootHueRetryState::GaveUp) {
            state
                .snapshot
                .publish(app, |snapshot| snapshot.boot_hue_retry = None);
        }
        return;
    };
    info!("[outputs] boot Hue retry cancelled: {reason}");
    retry.token.cancel();
    state.snapshot.publish(app, |snapshot| match retry.plan {
        BootRetryPlan::Resume { .. } => snapshot.boot_hue_retry = None,
        BootRetryPlan::Rejoin { .. } => {
            if snapshot.hue_held_out_reason == Some(HueLeftOutReason::Busy) {
                snapshot.hue_held_out_reason = None;
            }
        }
    });
}

// ---------------------------------------------------------------------------
// Small readers
// ---------------------------------------------------------------------------

fn target_strings<'t>(targets: impl IntoIterator<Item = &'t OutputTarget>) -> Vec<String> {
    targets
        .into_iter()
        .map(|t| t.as_str().to_string())
        .collect()
}

/// The targets a running mode drives; none for one on lights that no target names.
/// `apply_mode_change` refuses an unknown name, so none runs to be dropped here.
fn running_targets(mode: &LightingModeConfig) -> Vec<OutputTarget> {
    if mode.kind == LightingModeKind::Off {
        return Vec::new();
    }
    let named = mode.targets.iter().flatten();
    named
        .filter_map(|target| OutputTarget::parse(target))
        .chain(mode.drives_usb().then_some(OutputTarget::Usb))
        .collect::<OutputTargets>()
        .into_iter()
        .collect()
}

/// `isHueStartCodeOk`: the stream is up, or on its way up.
fn is_hue_start_ok(code: &str) -> bool {
    matches!(
        code,
        "HUE_STREAM_RUNNING"
            | "HUE_STREAM_RUNNING_DTLS"
            | "HUE_STREAM_STARTING"
            | "HUE_START_NOOP_ALREADY_ACTIVE"
    )
}

/// Why a start that named Hue could not use it. The start gate's `details`
/// end in `"; readiness: <code>[, <sentinel>]"` — a wire contract documented
/// on `CONFIG_NOT_READY_GATE_BLOCKED` in `hue.ts` — and only those tokens are
/// read, never the prose around them.
fn hue_refusal_reason(
    had_config: bool,
    start_code: Option<&str>,
    start_details: Option<&str>,
) -> HueLeftOutReason {
    if !had_config {
        return HueLeftOutReason::Config;
    }
    let blockers: Vec<&str> = start_details
        .and_then(|details| details.split_once("; readiness: "))
        .map(|(_, tokens)| tokens.split(", ").map(str::trim).collect())
        .unwrap_or_default();
    match start_code {
        Some(code) if code.starts_with("AUTH_INVALID_") || code.starts_with("HUE-AUTH-") => {
            HueLeftOutReason::Auth
        }
        _ if blockers.contains(&ACTIVE_STREAMER_REASON) => HueLeftOutReason::InUse,
        Some("HUE_STREAM_RUNNING_NO_LIGHTS") => HueLeftOutReason::NoLights,
        _ if blockers.contains(&"HUE_STREAM_NOT_READY") => HueLeftOutReason::NoLights,
        _ => HueLeftOutReason::Unreachable,
    }
}

/// A start that failed on the local output alone: its own open or write error, carried in the
/// details of the mode's start failure.
fn usb_output_failed(result: &LightingModeCommandResult) -> bool {
    matches!(
        result.status.code.as_str(),
        "SOLID_MODE_APPLY_FAILED" | "AMBILIGHT_MODE_START_FAILED" | "EFFECT_MODE_START_FAILED"
    ) && result
        .status
        .details
        .as_deref()
        .is_some_and(|details| details.starts_with("LED_OUTPUT_") || details.starts_with("WLED_"))
}

/// Refusals `apply_mode_change` returns before it touches the running mode.
pub(super) fn is_gate_code(code: &str) -> bool {
    matches!(
        code,
        "DEVICE_NOT_CONNECTED"
            | "HUE_NOT_READY"
            | "LIGHTING_MODE_SHUTTING_DOWN"
            | "LIGHTING_MODE_INVALID_CONFIG"
    )
}

/// A bridge and an area to stream to are saved.
pub(crate) fn hue_is_paired(persisted: &PersistedShellState) -> bool {
    hue_start_request(persisted, HueRuntimeTriggerSource::ModeControl).is_some()
}

/// A strip or a WLED device is saved: one that is not there is missing, rather than never there.
pub(crate) fn has_a_strip(persisted: &PersistedShellState) -> bool {
    let strips = persisted.strips();
    strips.iter().any(|strip| strip.transport.is_some())
}

fn strip_ever_added<R: Runtime>(app: &AppHandle<R>) -> bool {
    shell_state::persisted(app).is_some_and(|state| has_a_strip(&state))
}

/// The outputs the user lights; what is saved, until the launch or a choice has said it for this
/// session. `None` where nobody ever chose; empty with every light switched off.
pub(crate) fn chosen_targets<R: Runtime>(app: &AppHandle<R>) -> Option<OutputTargets> {
    let intent = app.state::<LightingRuntimeState>().outputs.intent();
    if intent.known {
        return Some(intent.targets);
    }
    saved_targets(&shell_state::persisted(app)?)
}

fn usb_available<R: Runtime>(app: &AppHandle<R>) -> bool {
    strip_to_drive(app).is_some()
}

/// The user's Ambilight on `targets`, as a choice of it would apply it — the
/// payload a preview scene borrows the lights with.
pub(crate) fn ambilight_payload_for(
    targets: &[OutputTarget],
    stored: &StoredTuning,
    persisted: Option<&PersistedShellState>,
    stream_area: Option<&str>,
) -> LightingModeConfig {
    // A choice of Ambilight ends a scene's level, so its lights are borrowed at the user's brightness.
    let mut stored = stored.clone();
    stored.level = None;
    payload_for(
        LightingModeKind::Ambilight,
        targets,
        &stored,
        persisted,
        stream_area,
    )
}

/// The mode a test pattern or a preview scene interrupted, as a choice of it
/// would apply it now. Retunes reach the store, never the running mode's copy
/// the prior was taken from; a payload the store never held is the prior's.
pub(crate) fn restore_payload_for(
    prior: &LightingModeConfig,
    stored: &StoredTuning,
    persisted: Option<&PersistedShellState>,
    stream_area: Option<&str>,
) -> LightingModeConfig {
    if prior.kind == LightingModeKind::Off {
        return LightingModeConfig::default();
    }
    let mut stored = stored.clone();
    stored.solid = stored.solid.or_else(|| prior.solid.clone());
    stored.ambilight = stored.ambilight.or_else(|| prior.ambilight.clone());
    stored.effect = stored.effect.or_else(|| prior.effect.clone());
    let mut mode = payload_for(
        prior.kind,
        &running_targets(prior),
        &stored,
        persisted,
        stream_area,
    );
    mode.targets = prior.targets.clone();
    mode
}

/// The chosen display as the display list names it; by its old id until a list has seen it.
fn chosen_display_id(persisted: &PersistedShellState) -> Option<String> {
    persisted
        .capture_display()
        .and_then(|record| record.key)
        .or_else(|| persisted.selected_display_id())
        .filter(|id| !id.is_empty())
}

/// The mode to apply: the newest payloads, stamped the way the frontend's
/// hydration stamped them — display, smoothing preset and room geometry. The
/// calibration and output stamps are filled by `apply_config_blocking`.
/// `stream_area`: see `room_sampling_from_state`.
fn payload_for(
    kind: LightingModeKind,
    targets: &[OutputTarget],
    stored: &StoredTuning,
    persisted: Option<&PersistedShellState>,
    stream_area: Option<&str>,
) -> LightingModeConfig {
    let saved_mode = persisted.and_then(PersistedShellState::lighting_mode);
    let mut mode = LightingModeConfig {
        kind,
        targets: Some(target_strings(targets)),
        display_id: persisted.and_then(chosen_display_id),
        // It is planned for the lights that no target names. One that goes off before the apply asks is
        // answered by its own turn, and until then the mode is for no strip either.
        with_lights: targets.is_empty(),
        // Unsaved it is the newer one; else the apply fills in the saved one.
        color_correction: stored.unsaved_correction(),
        ..LightingModeConfig::default()
    };
    let room = || persisted.and_then(|state| room_sampling_from_state(state, stream_area));
    match kind {
        LightingModeKind::Solid => {
            mode.solid = stored
                .solid
                .clone()
                .or_else(|| saved_mode.and_then(|saved| saved.solid));
        }
        LightingModeKind::Ambilight => {
            let mut ambilight = stored
                .ambilight
                .clone()
                .or_else(|| persisted.and_then(PersistedShellState::ambilight))
                .unwrap_or_else(AmbilightPayload::full);
            ambilight.lighting_smoothing_preset = Some(
                stored
                    .smoothing
                    .or_else(|| persisted?.lighting_intensity_preset())
                    .unwrap_or_default(),
            );
            mode.ambilight = Some(ambilight);
            mode.room_geometry = room();
        }
        LightingModeKind::Effect => {
            mode.effect = stored
                .effect
                .clone()
                .or_else(|| saved_mode.and_then(|saved| saved.effect));
            // Drawn in screen space: Hue samples it by room, as it does the screen.
            mode.room_geometry = room();
        }
        LightingModeKind::Off => {}
    }
    let runs_at = stored
        .run_brightness()
        .or_else(|| persisted.map(PersistedShellState::lighting_brightness));
    if let Some(brightness) = runs_at {
        // The default too: it runs, so it runs at that brightness.
        match kind {
            LightingModeKind::Solid => {
                mode.solid.get_or_insert(DEFAULT_SOLID);
            }
            LightingModeKind::Effect => {
                mode.effect.get_or_insert(DEFAULT_EFFECT);
            }
            _ => {}
        }
        mode.stamp_brightness(brightness);
    }
    if kind != LightingModeKind::Off {
        mode.level = stored.level;
    }
    mode
}

/// Writes `lightingMode`: the kind and both payloads. The selection is
/// `lastOutputTargets`, saved on arrival, so no copy of it goes here. A lit
/// kind is also `lastLitKind`, in the same write: an Off leaves it, so Lights'
/// power button (and a later tray "turn on") knows what to bring back after a
/// relaunch that found the lights off.
fn persist_mode<R: Runtime>(app: &AppHandle<R>, kind: &LightingModeKind, stored: &StoredTuning) {
    let mut mode = shell_state::persisted(app)
        .and_then(|state| state.lighting_mode_object())
        .unwrap_or_default();
    let mut put = |key: &str, value: Option<Value>| {
        if let Some(value) = value {
            mode.insert(key.to_string(), value);
        }
    };
    put("kind", serde_json::to_value(kind).ok());
    put(
        "solid",
        stored
            .solid
            .as_ref()
            .and_then(|s| serde_json::to_value(s).ok()),
    );
    put(
        "ambilight",
        stored
            .ambilight
            .as_ref()
            .and_then(|a| serde_json::to_value(a).ok()),
    );
    put(
        "effect",
        stored
            .effect
            .as_ref()
            .and_then(|e| serde_json::to_value(e).ok()),
    );
    // Without a look of its own a mode runs at the default one, and the user's brightness is read off
    // the look of the mode that last lit.
    match kind {
        LightingModeKind::Off => {}
        LightingModeKind::Solid => {
            mode.entry("solid").or_insert(json!(DEFAULT_SOLID));
        }
        LightingModeKind::Effect => {
            mode.entry("effect").or_insert(json!(DEFAULT_EFFECT));
        }
        LightingModeKind::Ambilight => {
            mode.entry("ambilight")
                .or_insert(json!(AmbilightPayload::full()));
        }
    }
    // Every payload on disk at the user's brightness, never a scene's level, those this session never
    // touched too: a build that keeps one per mode then reads the same value
    // whichever mode it starts.
    if let Some(brightness) = stored.brightness {
        for key in ["solid", "ambilight", "effect"] {
            if let Some(Value::Object(payload)) = mode.get_mut(key) {
                payload.insert("brightness".to_string(), Value::from(brightness));
            }
        }
    }
    // Switched off, the scene keeps its level there for when it is turned on again.
    let level = match kind {
        LightingModeKind::Off => stored.rests_at,
        lit => stored.level.map(|level| (*lit, level)),
    };
    match level.and_then(|(kind, level)| SavedSceneLevel::beside(&mode, kind, level)) {
        Some(saved) => {
            mode.insert(SCENE_LEVEL_KEY.to_string(), json!(saved));
        }
        None => {
            mode.remove(SCENE_LEVEL_KEY);
        }
    }
    // Stamped per dispatch and never part of the saved mode; `targets` is a
    // copy an older build wrote, which nothing read.
    for derived in ["ledCalibration", "roomGeometry", "targets"] {
        mode.remove(derived);
    }
    let mut set = Map::new();
    set.insert("lightingMode".to_string(), Value::Object(mode));
    if *kind != LightingModeKind::Off {
        if let Ok(lit) = serde_json::to_value(kind) {
            set.insert("lastLitKind".to_string(), lit);
        }
    }
    if let Err(error) = shell_state::patch_from_rust(app, set) {
        warn!("[outputs] could not save lightingMode: {error}");
    }
}

/// Writes Off as the kind of `lightingMode` and leaves the rest of it as it is.
fn persist_lights_out<R: Runtime>(app: &AppHandle<R>) {
    let off = json!(LightingModeKind::Off);
    let written = shell_state::update_from_rust(app, |state| {
        let mode = state.get_mut("lightingMode").and_then(Value::as_object_mut);
        let Some(kind) = mode.and_then(|mode| mode.get_mut("kind")) else {
            return false;
        };
        if *kind == off {
            return false;
        }
        let lit = std::mem::replace(kind, off);
        // A file from before the key says it with the kind alone.
        state.entry("lastLitKind").or_insert(lit);
        true
    });
    if let Err(error) = written {
        warn!("[outputs] could not save that the lights are off: {error}");
    }
}

/// Adds `hue` to the outputs as they are saved now. Never the session's
/// selection: a strip that is only unplugged is missing from that one.
fn persist_hue_target<R: Runtime>(app: &AppHandle<R>) {
    let written = shell_state::update_from_rust(app, |state| {
        let hue = Value::from(OutputTarget::Hue.as_str());
        let mut targets = match state.get("lastOutputTargets") {
            Some(Value::Array(saved)) => saved.clone(),
            _ => vec![Value::from(OutputTarget::Usb.as_str())],
        };
        if targets.contains(&hue) {
            return false;
        }
        targets.push(hue);
        state.insert("lastOutputTargets".to_string(), Value::Array(targets));
        true
    });
    if let Err(error) = written {
        warn!("[outputs] could not save lastOutputTargets: {error}");
    }
}

/// A retune's settled write: the running choice with its newest payloads.
pub(crate) fn persist_running_choice<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<LightingRuntimeState>();
    // What runs is a test; saving it would write over the user's settings.
    if state.scene_active() {
        return;
    }
    if state.outputs.holds_app_light() {
        persist_delay_of_the_run(app);
        return;
    }
    let intent = state.outputs.intent();
    if intent.kind == LightingModeKind::Off || state.snapshot.read().mode.kind != intent.kind {
        return;
    }
    persist_mode(app, &intent.kind, &state.tuning.stored());
}

async fn blocking<R, T, F>(app: &AppHandle<R>, work: F) -> Result<T, String>
where
    R: Runtime,
    T: Send + 'static,
    F: FnOnce(&AppHandle<R>) -> Result<T, String> + Send + 'static,
{
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || work(&app))
        .await
        .unwrap_or_else(|error| Err(format!("LIGHTING_TRANSITION_WORKER_FAILED: {error}")))
}

/// A poisoned lock still says what runs; the stop that follows reports it.
fn read_running<R: Runtime>(app: &AppHandle<R>) -> Result<LightingModeConfig, String> {
    let state = app.state::<LightingRuntimeState>();
    let owner = state.lock_owner_recovered();
    Ok(owner.active_mode.clone())
}

/// `LightingRuntimeOwner::users_mode`.
fn read_users_mode<R: Runtime>(app: &AppHandle<R>) -> Result<LightingModeConfig, String> {
    let state = app.state::<LightingRuntimeState>();
    let owner = state.lock_owner_recovered();
    Ok(owner.users_mode().clone())
}

fn worker_dead<R: Runtime>(app: &AppHandle<R>) -> Result<bool, String> {
    Ok(app.state::<LightingRuntimeState>().worker_dead())
}

/// A test pattern or a preview scene owns the strip: its own stop restores the
/// mode, re-reading the saved settings, so a refresh leaves it alone.
fn preview_owns_lights<R: Runtime>(app: &AppHandle<R>) -> Result<bool, String> {
    let state = app.state::<LightingRuntimeState>();
    let owner = state.lock_owner_recovered();
    Ok(owner.preview.has_the_lights())
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/// Take the running mode and its outputs to the request, in the order the
/// hardware needs. Coded refusals ride `status`; a rejection is a broken
/// runtime lock, never a refusal.
#[tauri::command]
pub async fn apply_outputs<R: Runtime>(
    app: AppHandle<R>,
    request: ApplyOutputsRequest,
    unless_away: Option<bool>,
) -> Result<ApplyOutputsResult, String> {
    if unless_away == Some(true) && dark_while_away(&app) {
        return Ok(not_while_away(&app));
    }
    apply_outputs_with(&app, request).await
}

/// What a program outside the app asks of the lights. It is answered `OUTPUTS_HELD`, and nothing is touched,
/// while somebody else has them; a request that names nothing asks whether a light may blink.
#[tauri::command]
pub async fn set_lights_from_outside<R: Runtime>(
    app: AppHandle<R>,
    request: OutsideRequest,
) -> Result<ApplyOutputsResult, String> {
    set_from_outside(&app, request).await
}

/// The last published snapshot. Sync and lock-free: it answers at once, even
/// while a transition holds the runtime.
#[tauri::command]
pub fn get_lighting_runtime(
    runtime_state: State<'_, LightingRuntimeState>,
) -> LightingRuntimeSnapshot {
    runtime_state.snapshot.read()
}
