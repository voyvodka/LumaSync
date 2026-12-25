//! The list as it is now, its revision, and who is told of a change.

use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use log::warn;
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::saved::{self, address, Device, Hue, Saved, Strip};
use super::standing::{of_hue, of_strip, HueFacts, Standing};
use super::wire::{LightBrand, LightHardware, LightRow, LightsSnapshot, HUE_LIGHT_ID};
use crate::commands::hue::health::HueHealthMonitor;
use crate::commands::hue::state_store::{
    acquire_hue_runtime, HueRuntimeState, HueRuntimeStateStore,
};
use crate::commands::led_output::FirmwareProfile;
use crate::commands::lighting_mode::hue_driver::hue_output_for;
use crate::commands::lighting_mode::snapshot::{
    BootHueRetryState, HueLeftOutReason, LightingPhase, LightingRuntimeSnapshot,
};
use crate::commands::lighting_mode::LightingRuntimeState;
use crate::commands::local_outputs::{LocalFacts, LocalOutputRegistry};
use crate::commands::shell_state::ShellStateStore;

/// At most four events a second.
const ANNOUNCE_EVERY: Duration = Duration::from_millis(250);

/// The saved keys a row is read from.
const SAVED_KEYS: &[&str] = &[
    "ledStrips",
    "lastSuccessfulPort",
    "lastWledSink",
    "ledCalibration",
    "firmwareProfile",
    "selectedChipType",
    "ledColorOrder",
    "lastOutputTargets",
    "lastHueBridge",
    "lastHueAreaId",
    "hueAppKey",
    "credentialStorageBackend",
    "hueOffBehavior",
];

/// What the lighting snapshot says about a light. A colour drag publishes ten of those a second.
#[derive(Clone, Debug, Default, PartialEq)]
struct LightingFacts {
    starting_hue: bool,
    left_out: Option<HueLeftOutReason>,
    waiting: Option<BootHueRetryState>,
}

impl LightingFacts {
    fn of(snapshot: &LightingRuntimeSnapshot) -> Self {
        // A choice of Hue alone that did not start leaves nothing running to carry a reason.
        let not_started = snapshot
            .last_outcome
            .as_ref()
            .and_then(|last| last.outcome.hue_not_started);
        Self {
            starting_hue: snapshot.phase == LightingPhase::StartingHue,
            left_out: snapshot.hue_held_out_reason.or(not_started),
            waiting: snapshot.boot_hue_retry,
        }
    }
}

#[derive(Default)]
struct Held {
    snapshot: LightsSnapshot,
    announced: u64,
}

#[derive(Default)]
struct Pace {
    /// A look is on its way, and sees whatever changes until it begins.
    scheduled: bool,
    last: Option<Instant>,
}

#[derive(Default)]
pub struct LightsState {
    held: Mutex<Held>,
    pace: Mutex<Pace>,
    lighting: Mutex<Option<LightingFacts>>,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Something a row is read from may have changed. Never waits, and may be called under any lock but
/// this module's: the list is read later, on another thread.
pub fn note_changed<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<LightsState>() else {
        return;
    };
    let wait = {
        let mut pace = locked(&state.pace);
        if std::mem::replace(&mut pace.scheduled, true) {
            return;
        }
        pace.last
            .map(|last| ANNOUNCE_EVERY.saturating_sub(last.elapsed()))
            .unwrap_or_default()
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(wait).await;
        let announced = tauri::async_runtime::spawn_blocking(move || announce(&app)).await;
        if let Err(error) = announced {
            warn!("[lights] the list was not looked at: {error}");
        }
    });
}

/// `note_changed` for a write of the shell state.
pub fn note_saved<'k, R: Runtime>(app: &AppHandle<R>, mut keys: impl Iterator<Item = &'k str>) {
    if keys.any(|key| SAVED_KEYS.contains(&key)) {
        note_changed(app);
    }
}

/// `note_changed` for a lighting snapshot, where it says something new about a light.
pub fn note_lighting<R: Runtime>(app: &AppHandle<R>, snapshot: &LightingRuntimeSnapshot) {
    let Some(state) = app.try_state::<LightsState>() else {
        return;
    };
    let facts = Some(LightingFacts::of(snapshot));
    let before = std::mem::replace(&mut *locked(&state.lighting), facts.clone());
    if before != facts {
        note_changed(app);
    }
}

fn announce<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<LightsState>();
    {
        let mut pace = locked(&state.pace);
        pace.scheduled = false;
        pace.last = Some(Instant::now());
    }
    let snapshot = {
        let mut held = locked(&state.held);
        look(app, &mut held);
        if held.announced == held.snapshot.revision {
            return;
        }
        held.announced = held.snapshot.revision;
        held.snapshot.clone()
    };
    if let Err(error) = app.emit_to(
        crate::MAIN_WINDOW_LABEL,
        crate::events::LIGHTS_CHANGED_EVENT,
        snapshot,
    ) {
        warn!("[lights] could not announce the list: {error}");
    }
}

/// Reads the list again. Under the lock from the first read to the revision, or a slow look could put
/// back what a later one had already seen change.
fn look<R: Runtime>(app: &AppHandle<R>, held: &mut Held) {
    let lights = rows(app);
    if held.snapshot.lights != lights {
        held.snapshot.revision += 1;
        held.snapshot.lights = lights;
    }
}

/// The list as it is now. An answer that is news to the event's listeners is still announced.
pub(crate) fn snapshot<R: Runtime>(app: &AppHandle<R>) -> LightsSnapshot {
    let Some(state) = app.try_state::<LightsState>() else {
        return LightsSnapshot::default();
    };
    let mut held = locked(&state.held);
    look(app, &mut held);
    let snapshot = held.snapshot.clone();
    let news = held.announced != snapshot.revision;
    drop(held);
    if news {
        note_changed(app);
    }
    snapshot
}

/// Every light with its state. Never rejects and never waits for a light or for a mode change.
#[tauri::command]
pub async fn get_lights<R: Runtime>(app: AppHandle<R>) -> LightsSnapshot {
    snapshot(&app)
}

fn rows<R: Runtime>(app: &AppHandle<R>) -> Vec<LightRow> {
    let saved = app
        .try_state::<ShellStateStore>()
        .map(|store| store.with_state(|state| state.map(saved::read).unwrap_or_default()))
        .unwrap_or_default();
    let local = app
        .try_state::<LocalOutputRegistry>()
        .map(|registry| registry.facts())
        .unwrap_or_default();
    let hue = saved.hue.is_some().then(|| hue_facts(app, &local));
    rows_of(&saved, &local, hue.as_ref())
}

/// The rows, in the order the strips are saved and Hue last: a light never moves for its state.
pub(super) fn rows_of(
    saved: &Saved,
    local: &LocalFacts,
    hue_facts: Option<&HueFacts>,
) -> Vec<LightRow> {
    let strips = saved.strips.iter().map(|strip| strip_row(strip, local));
    let hue = saved.hue.as_ref().zip(hue_facts);
    strips
        .chain(hue.map(|(hue, facts)| hue_row(hue, of_hue(hue, facts))))
        .collect()
}

fn strip_row(strip: &Strip, facts: &LocalFacts) -> LightRow {
    let Standing {
        state,
        reason,
        detail,
    } = of_strip(strip, facts);
    let (brand, address, device_name, device_zones, firmware) = match &strip.device {
        Device::None | Device::Unknown(_) => (None, None, None, None, None),
        Device::Serial(port) => {
            let brand = match strip.profile {
                FirmwareProfile::Adalight => LightBrand::Adalight,
                FirmwareProfile::LumaSyncV1 => LightBrand::LumaSync,
            };
            let listed = facts.ports.as_ref().and_then(|ports| ports.get(port));
            let entry = facts.serial.get(port).filter(|entry| entry.connected);
            (
                Some(brand),
                Some(port.clone()),
                listed.and_then(|port| port.product.clone()),
                None,
                entry.and_then(|entry| entry.firmware.clone()),
            )
        }
        Device::Wled { ip, zones } => {
            let bound = facts.wled.filter(|config| Some(config.ip) == address(ip));
            let zones = bound.map(|config| u32::from(config.led_count)).or(*zones);
            (Some(LightBrand::Wled), Some(ip.clone()), None, zones, None)
        }
    };
    LightRow {
        id: strip.id.clone(),
        brand,
        name: strip.name.clone(),
        device_name,
        address,
        on: strip.on,
        state,
        reason,
        detail,
        layout: strip.layout.clone(),
        hardware: strip.hardware.clone(),
        device_zones,
        after_off: None,
        firmware,
    }
}

fn hue_row(hue: &Hue, standing: Standing) -> LightRow {
    LightRow {
        id: HUE_LIGHT_ID.to_string(),
        brand: Some(LightBrand::Hue),
        name: None,
        device_name: hue.bridge_name.clone(),
        address: Some(hue.ip.clone()),
        on: hue.on,
        state: standing.state,
        reason: standing.reason,
        detail: standing.detail,
        layout: None,
        hardware: LightHardware::default(),
        device_zones: None,
        after_off: Some(hue.after_off),
        firmware: None,
    }
}

fn hue_facts<R: Runtime>(app: &AppHandle<R>, local: &LocalFacts) -> HueFacts {
    let lighting = app
        .try_state::<LightingRuntimeState>()
        .map(|state| LightingFacts::of(&state.snapshot.read()))
        .unwrap_or_default();
    let (runtime, code) = app
        .try_state::<HueRuntimeStateStore>()
        .map(|store| {
            let owner = acquire_hue_runtime(&store.runtime);
            (owner.state.clone(), owner.last_status.code.clone())
        })
        .unwrap_or((HueRuntimeState::Idle, String::new()));
    HueFacts {
        streaming: hue_output_for(app).is_some_and(|live| live.current().is_some()),
        driven: local.run.drives_hue,
        starting: lighting.starting_hue,
        runtime,
        code,
        verdict: app
            .try_state::<HueHealthMonitor>()
            .and_then(|monitor| monitor.snapshot().bridge.verdict),
        left_out: lighting.left_out,
        waiting: lighting.waiting,
    }
}
