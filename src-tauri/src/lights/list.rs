//! The list as it is now, its revision, and who is told of a change.

use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use ::lights::shape::CountFrom;
use log::warn;
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::brand_rows::{BrandRow, KnownShape, SavedBrand};
use super::host::{Finder, Report, Sockets};
use super::roster::{self, own_order, Roster, Said};
use super::saved::{self, address, Device, Hue, Saved, Strip};
use super::search::{offers, Search};
use super::standing::{
    of_brand_row, of_hue, of_step, of_strip, Answered, HueFacts, Standing, StripFacts,
};
use super::wire::{
    LightBrand, LightCountFrom, LightDevice, LightHardware, LightPlaceSide, LightReason, LightRow,
    LightSide, LightState, LightUsb, LightsSnapshot, SavedLightSettings, HUE_LIGHT_ID,
};
use crate::commands::hue::health::{HueBridgeVerdict, HueHealthMonitor, HueHealthSnapshot};
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::hue::state_store::{
    acquire_hue_runtime, HueRuntimeState, HueRuntimeStateStore,
};
use crate::commands::led_calibration::LedSegment;
use crate::commands::led_output::FirmwareProfile;
use crate::commands::lighting_mode::hue_driver::hue_output_for;
use crate::commands::lighting_mode::snapshot::{
    BootHueRetryState, HueLeftOutReason, LightingPhase, LightingRuntimeSnapshot,
};
use crate::commands::lighting_mode::{later, LightingRuntimeState};
use crate::commands::local_outputs::{LocalFacts, LocalOutputRegistry};
use crate::commands::runtime_telemetry::{send_trouble, RuntimeTelemetryState, SendTrouble};
use crate::commands::shell_state::{ShellStateStore, LIGHTS_KEY};

/// At most four events a second.
const ANNOUNCE_EVERY: Duration = Duration::from_millis(250);

/// The saved keys a row is read from.
pub(super) const SAVED_KEYS: &[&str] = &[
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
    // Which of them the room has a place for.
    "roomMap",
    LIGHTS_KEY,
];

/// The saved keys that say which area Hue plays on and with what key. A pairing writes them again,
/// changed or not.
const HUE_KEYS: &[&str] = &[
    "lastHueBridge",
    "lastHueAreaId",
    "hueAppKey",
    "credentialStorageBackend",
];

/// What the lighting snapshot says about a light. A colour drag publishes ten of those a second.
#[derive(Clone, Debug, Default, PartialEq)]
struct LightingFacts {
    starting_hue: bool,
    held_out: Option<HueLeftOutReason>,
    /// With the request that failed for it.
    not_started: Option<(u64, HueLeftOutReason)>,
    waiting: Option<BootHueRetryState>,
}

impl LightingFacts {
    fn of(snapshot: &LightingRuntimeSnapshot) -> Self {
        // A choice of Hue alone that did not start leaves nothing running to carry a reason.
        let not_started = snapshot
            .last_outcome
            .as_ref()
            .and_then(|last| Some((last.request_id, last.outcome.hue_not_started?)));
        Self {
            starting_hue: snapshot.phase == LightingPhase::StartingHue,
            held_out: snapshot.hue_held_out_reason,
            not_started,
            waiting: snapshot.boot_hue_retry,
        }
    }

    fn left_out(&self) -> Option<HueLeftOutReason> {
        self.held_out.or(self.not_started.map(|(_, reason)| reason))
    }

    /// Hue was tried again since `before`, or something new is said against it.
    fn has_news_of_hue(&self, before: &Self) -> bool {
        fn is_new<T: PartialEq>(now: &Option<T>, before: &Option<T>) -> bool {
            now.is_some() && now != before
        }
        self.starting_hue
            || is_new(&self.held_out, &before.held_out)
            || is_new(&self.not_started, &before.not_started)
            || is_new(&self.waiting, &before.waiting)
    }
}

/// The newest lighting snapshot that was delivered, and what became of what it says against Hue.
#[derive(Default)]
struct Lighting {
    /// Publishers can deliver out of order.
    revision: Option<u64>,
    facts: LightingFacts,
    answered: Answered,
    /// The bridge is being asked, or was, since Hue was last tried.
    hue_asked: bool,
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
    lighting: Mutex<Lighting>,
    /// Taken under `held`, and never the other way round.
    pub(super) search: Mutex<Search>,
    /// The ones every brand's lights are reached by, too: a port they answer to is bound once.
    pub(super) sockets: Sockets,
    /// One for good: whoever lists HID devices has a thread that can hang.
    pub(super) finder: OnceLock<Finder>,
    /// Held while a found device is asked how it is and saved.
    adding: tokio::sync::Mutex<()>,
    /// How often somebody had to wait for that.
    #[cfg(test)]
    pub(super) waits_to_add: std::sync::atomic::AtomicUsize,
    /// Held from a count to its publish, so an older one is never published last.
    counting: Mutex<()>,
}

impl LightsState {
    pub(super) async fn one_at_a_time(&self) -> tokio::sync::MutexGuard<'_, ()> {
        if let Ok(first) = self.adding.try_lock() {
            return first;
        }
        #[cfg(test)]
        self.waits_to_add
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.adding.lock().await
    }
}

/// `lights_on` and `lights_lit` of the lighting snapshot.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LightCounts {
    on: u32,
    lit: u32,
}

impl LightCounts {
    /// A light without a device, or with one of a newer build, has no switch.
    fn of(rows: &[LightRow]) -> Self {
        let on = rows.iter().filter(|row| row.on && row.brand.is_some());
        let lit = on.clone().filter(|row| row.state == LightState::Lit);
        Self {
            on: on.count() as u32,
            lit: lit.count() as u32,
        }
    }

    pub fn show_in(self, snapshot: &mut LightingRuntimeSnapshot) {
        snapshot.lights_on = self.on;
        snapshot.lights_lit = self.lit;
    }

    fn are_shown_in(self, snapshot: &LightingRuntimeSnapshot) -> bool {
        snapshot.lights_on == self.on && snapshot.lights_lit == self.lit
    }
}

/// Counts the lights now for `publish`, which shows them. A turn at the lights ends with it: the list
/// itself is looked at a moment later, and a mode would run on no light until then.
pub fn count_lights<R: Runtime, T>(
    app: &AppHandle<R>,
    publish: impl FnOnce(LightCounts) -> T,
) -> T {
    let Some(state) = app.try_state::<LightsState>() else {
        return publish(LightCounts::default());
    };
    let _counting = locked(&state.counting);
    let (saved, local) = strips_now(app);
    publish(LightCounts::of(&rows(app, &saved, &local)))
}

/// What a light came to by itself, a strip that connected or a stream that dropped, moves the numbers too.
fn show_counts<R: Runtime>(app: &AppHandle<R>, counted: LightCounts) {
    let Some(lighting) = app.try_state::<LightingRuntimeState>() else {
        return;
    };
    if counted.are_shown_in(&lighting.snapshot.read()) {
        return;
    }
    count_lights(app, |lights| {
        lighting
            .snapshot
            .publish(app, |snapshot| lights.show_in(snapshot))
    });
}

pub(super) fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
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
    let of = app.clone();
    later(app, async move {
        tokio::time::sleep(wait).await;
        let announced = tauri::async_runtime::spawn_blocking(move || announce(&of)).await;
        if let Err(error) = announced {
            warn!("[lights] the list was not looked at: {error}");
        }
    });
}

/// `note_changed` for a write of the shell state.
pub fn note_saved<'k, R: Runtime>(app: &AppHandle<R>, keys: impl Iterator<Item = &'k str>) {
    let (mut listed, mut of_hue) = (false, false);
    keys.for_each(|key| {
        listed |= SAVED_KEYS.contains(&key);
        of_hue |= HUE_KEYS.contains(&key);
    });
    if of_hue {
        note_hue_answered(app);
    } else if listed {
        note_changed(app);
    }
}

/// The user did something about whatever keeps Hue out: until it is tried again, nothing that is
/// remembered against it counts.
pub(super) fn note_hue_answered<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<LightsState>() {
        locked(&state.lighting).answered = Answered::ALL;
    }
    note_changed(app);
}

/// `note_changed` for the Hue health. A key that was refused is good again once the bridge takes it, but
/// only an answer to a question asked since then says so. A stream can also come up with no mode, which
/// no lighting snapshot tells of.
pub fn note_hue_health<R: Runtime>(app: &AppHandle<R>, health: &HueHealthSnapshot) {
    let bridge = &health.bridge;
    if let Some(state) = app.try_state::<LightsState>() {
        let mut lighting = locked(&state.lighting);
        if health.stream.active {
            // Whatever kept it out is over. How this stream ends is not known yet.
            lighting.answered = Answered {
                left_out: true,
                failure: false,
            };
        } else if bridge.probing {
            lighting.hue_asked = true;
        } else if std::mem::take(&mut lighting.hue_asked)
            && bridge.verdict == Some(HueBridgeVerdict::Reachable)
            && lighting.facts.left_out() == Some(HueLeftOutReason::Auth)
        {
            lighting.answered = Answered::ALL;
        }
    }
    note_changed(app);
}

/// `note_changed` for a lighting snapshot, where it says something new about a light.
pub fn note_lighting<R: Runtime>(app: &AppHandle<R>, snapshot: &LightingRuntimeSnapshot) {
    let Some(state) = app.try_state::<LightsState>() else {
        return;
    };
    let facts = LightingFacts::of(snapshot);
    {
        let mut lighting = locked(&state.lighting);
        if lighting.revision >= Some(snapshot.revision) {
            return;
        }
        let first = lighting.revision.replace(snapshot.revision).is_none();
        if !first && lighting.facts == facts {
            return;
        }
        if facts.has_news_of_hue(&lighting.facts) {
            lighting.answered = Answered::default();
            lighting.hue_asked = false;
        }
        lighting.facts = facts;
    }
    note_changed(app);
}

pub(super) fn announce<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<LightsState>();
    {
        let mut pace = locked(&state.pace);
        pace.scheduled = false;
        pace.last = Some(Instant::now());
    }
    let snapshot = {
        let mut held = locked(&state.held);
        look(app, &mut held);
        let counted = LightCounts::of(&held.snapshot.lights);
        let news = held.announced != held.snapshot.revision;
        held.announced = held.snapshot.revision;
        let snapshot = news.then(|| held.snapshot.clone());
        drop(held);
        show_counts(app, counted);
        snapshot
    };
    if let Some(snapshot) = snapshot {
        tell(app, snapshot);
    }
    // Nothing is locked, and this thread may wait for the disk.
    roster::learn(app);
}

fn tell<R: Runtime>(app: &AppHandle<R>, snapshot: LightsSnapshot) {
    crate::tray::follow_lights(app, &snapshot);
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
    let (saved, local) = strips_now(app);
    let lights = rows(app, &saved, &local);
    let offered = offers(app);
    let (found, search) = {
        let state = app.state::<LightsState>();
        let search = locked(&state.search);
        (search.found(&saved, &local, &offered), search.state())
    };
    let now = LightsSnapshot {
        revision: held.snapshot.revision,
        lights,
        found,
        search,
        offered,
    };
    if held.snapshot != now {
        held.snapshot = now;
        held.snapshot.revision += 1;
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

/// What is saved and what is connected, which the rows and what is found are both read from.
pub(super) fn strips_now<R: Runtime>(app: &AppHandle<R>) -> (Saved, LocalFacts) {
    let saved = app
        .try_state::<ShellStateStore>()
        .map(|store| store.with_state(|state| state.map(saved::read).unwrap_or_default()))
        .unwrap_or_default();
    let local = app
        .try_state::<LocalOutputRegistry>()
        .map(|registry| registry.facts())
        .unwrap_or_default();
    (saved, local)
}

fn rows<R: Runtime>(app: &AppHandle<R>, saved: &Saved, local: &LocalFacts) -> Vec<LightRow> {
    let sends = app
        .try_state::<RuntimeTelemetryState>()
        .map(|telemetry| send_trouble(&telemetry.shared_snapshot()))
        .unwrap_or_default();
    let hue = saved.hue.is_some();
    let hue = hue.then(|| hue_facts(app, local, &sends));
    let offered = offers(app);
    let roster = app.try_state::<Roster>();
    let brands = saved.driven_rows(&offered).map(|row| {
        let said = roster.as_ref().and_then(|roster| roster.said_of(&row.id));
        (row.id.clone(), said)
    });
    rows_of(saved, local, &sends, hue.as_ref(), &brands.collect())
}

/// What the brand lights that are driven say, by their ids. `None` for one without a thread.
pub(super) type BrandReports = BTreeMap<String, Option<Said>>;

/// The rows, in the order the strips are saved, then the brand lights, and Hue last: a light never moves for
/// its state.
pub(super) fn rows_of(
    saved: &Saved,
    local: &LocalFacts,
    sends: &SendTrouble,
    hue_facts: Option<&HueFacts>,
    brands: &BrandReports,
) -> Vec<LightRow> {
    let strips = saved.strips.iter().enumerate().map(|(at, strip)| {
        let mut before = saved.strips[..at].iter();
        let facts = StripFacts {
            local,
            sends,
            second_on_it: before
                .any(|other| (other.on || !strip.on) && other.device.is_same(&strip.device)),
        };
        strip_row(strip, &facts)
    });
    let hue = saved.hue.as_ref().zip(hue_facts);
    strips
        .chain(
            saved
                .brands
                .iter()
                .map(|row| brand_row(row, brands.get(&row.id))),
        )
        .chain(hue.map(|(hue, facts)| hue_row(hue, of_hue(hue, facts))))
        .collect()
}

fn strip_row(strip: &Strip, facts: &StripFacts) -> LightRow {
    let Standing {
        state,
        reason,
        detail,
    } = of_strip(strip, facts);
    let facts = facts.local;
    let (brand, address, device_name, device_zones, firmware) = match &strip.device {
        Device::None | Device::Unknown(_) => (None, None, None, None, None),
        Device::Serial(port) => {
            let brand = match strip.profile {
                FirmwareProfile::Adalight => LightBrand::ADALIGHT,
                FirmwareProfile::LumaSyncV1 => LightBrand::LUMASYNC,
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
            (Some(LightBrand::WLED), Some(ip.clone()), None, zones, None)
        }
    };
    LightRow {
        id: strip.id.clone(),
        brand,
        name: strip.name.clone(),
        device_name,
        address,
        on: strip.on,
        enabled: strip.enabled,
        state,
        reason,
        detail,
        layout: strip.layout.clone(),
        tape: strip.tape,
        hardware: strip.hardware.clone(),
        device_zones,
        after_off: None,
        firmware,
        device: None,
    }
}

/// `driven`: this build has a thread for it, and what that says. One that is not driven is never on, whatever is
/// saved: nothing lights it here, so it counts among no lights that are on.
fn brand_row(row: &BrandRow, driven: Option<&Option<Said>>) -> LightRow {
    let is_driven = driven.is_some();
    let said = driven.and_then(Option::as_ref);
    let Standing {
        state,
        reason,
        detail,
    } = of_brand_row(row, is_driven, said);
    if !is_driven {
        return LightRow {
            state,
            reason,
            detail,
            ..bare_row(row)
        };
    }
    let report = said.map(|said| &said.report);
    let met = report.and_then(|report| report.met.as_ref());
    let facts = report.and_then(|report| report.facts.as_ref());
    let known = &row.known;
    let has_state = report.and_then(|report| report.has_state);
    let after_off = match row.restores {
        true => HueLightsAfterStop::Restore,
        false => HueLightsAfterStop::TurnOff,
    };
    LightRow {
        device_name: match row.is_a_part() {
            true => known.name.clone(),
            false => met.and_then(|met| met.name.clone()).or(known.name.clone()),
        },
        // As a strip without a device: nothing could light it.
        on: row.on && reason != Some(LightReason::NoDevice),
        enabled: row.on,
        state,
        reason,
        detail,
        layout: row.layout.as_ref().map(|layout| json!(layout)),
        hardware: row.hardware.clone(),
        device_zones: facts
            .and_then(|facts| u32::try_from(facts.shape.zones()).ok())
            .or(known.zones.map(u32::from)),
        after_off: (has_state.or(known.has_state) == Some(true)).then_some(after_off),
        device: Some(device(row, report)),
        ..bare_row(row)
    }
}

/// What such a light is called until the user names it: one of several on a device, or of a maker its brand does not
/// name, by its own name, any other by its maker.
fn called(row: &BrandRow) -> String {
    let is_of_any = matches!(row.brand, SavedBrand::Known(brand) if brand.is_of_any_maker());
    let own = (row.known.name.as_ref()).filter(|_| row.is_a_part() || is_of_any);
    match (own, &row.brand) {
        (Some(name), _) => name.clone(),
        (None, SavedBrand::Known(brand)) => brand.maker(row.settings.variant).to_string(),
        (None, SavedBrand::Unknown(_)) => String::new(),
    }
}

/// What was set on it, and what it says of itself: now, or when it was open last.
fn device(row: &BrandRow, report: Option<&Report>) -> LightDevice {
    let known = &row.known;
    let met = report.and_then(|report| report.met.as_ref());
    let facts = report.and_then(|report| report.facts.as_ref());
    let sides = row.sides.iter().map(|placed| LightPlaceSide {
        side: match placed.side {
            LedSegment::Left => LightSide::Left,
            LedSegment::Top => LightSide::Top,
            LedSegment::Right => LightSide::Right,
            LedSegment::Bottom => LightSide::Bottom,
        },
        turned: placed.turned,
    });
    let settings = row.settings;
    LightDevice {
        called: called(row),
        part_kind: known.part_kind,
        look: row.look,
        usb: row.usb.as_ref().map(LightUsb::from),
        model: met
            .and_then(|met| met.model.clone())
            .or(known.model.clone()),
        shape: facts
            .map(|facts| KnownShape::of(&facts.shape))
            .or(known.shape),
        sides: (!row.sides.is_empty()).then(|| sides.collect()),
        in_room: row.in_room,
        settings: SavedLightSettings {
            zones: settings.zones,
            universe: settings.universe,
            variant: settings.variant,
            blend: settings.blend,
        },
        counts: report
            .map(|report| report.counts.clone())
            .unwrap_or_default(),
        count_from: report
            .and_then(|report| report.count_from)
            .map(|from| match from {
                CountFrom::Device => LightCountFrom::Device,
                CountFrom::Table => LightCountFrom::Table,
                CountFrom::User => LightCountFrom::User,
            }),
        hint: report.and_then(|report| report.hint).map(of_step),
        confirmed: matches!(row.brand, SavedBrand::Known(brand) if brand.answers()),
        color_order: match (&row.brand, row.hardware.color_order) {
            (SavedBrand::Known(brand), None) => {
                own_order(*brand, &row.hardware, facts.map(|facts| &**facts)).or(known.color_order)
            }
            _ => None,
        },
    }
}

/// Who it is and nothing more.
fn bare_row(row: &BrandRow) -> LightRow {
    LightRow {
        id: row.id.clone(),
        brand: match row.brand {
            SavedBrand::Known(brand) => Some(brand),
            SavedBrand::Unknown(_) => None,
        },
        name: row.name.clone(),
        device_name: None,
        address: row.address.clone().filter(|_| !row.is_hid()),
        on: false,
        enabled: false,
        state: LightState::Blocked,
        reason: None,
        detail: None,
        layout: None,
        tape: None,
        hardware: LightHardware::default(),
        device_zones: None,
        after_off: None,
        firmware: None,
        device: None,
    }
}

fn hue_row(hue: &Hue, standing: Standing) -> LightRow {
    LightRow {
        id: HUE_LIGHT_ID.to_string(),
        brand: Some(LightBrand::HUE),
        name: None,
        device_name: hue.bridge_name.clone(),
        address: Some(hue.ip.clone()),
        on: hue.on,
        enabled: true,
        state: standing.state,
        reason: standing.reason,
        detail: standing.detail,
        layout: None,
        tape: None,
        hardware: LightHardware::default(),
        device_zones: None,
        after_off: Some(hue.after_off),
        firmware: None,
        device: None,
    }
}

fn hue_facts<R: Runtime>(app: &AppHandle<R>, local: &LocalFacts, sends: &SendTrouble) -> HueFacts {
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
        left_out: lighting.left_out(),
        waiting: lighting.waiting,
        answered: app
            .try_state::<LightsState>()
            .map(|state| locked(&state.lighting).answered)
            .unwrap_or_default(),
        worker_stopped: sends.worker_stopped,
    }
}
