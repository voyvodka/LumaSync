//! From the rows of the list to threads: which brand lights there are, one thread for each, and what they say
//! of themselves back into the file. What a light is told is `lighting_mode::driven`'s, how it is driven the
//! host's. docs/architecture/contracts-and-state.md, "A brand light has a thread".

use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use ::lights::driver::{Outcome, Part, Setup, Trouble, Variant};
use ::lights::life::State;
use ::lights::rounding::NEUTRAL;
use log::{info, warn};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager, Runtime};

use super::brand_rows::{self, BrandRow, Known, KnownShape, SavedBrand, Settings};
use super::found_blink::BLINKS;
use super::host::{
    found_again, is_plugged, plugged_at, strips_of, Cables, Facts, Found, Host, Hosted, Journal,
    Key, LightSpec, Looked, Place, Plug, Plugged, Report, Secret, JOURNAL_FILE,
};
use super::keys;
use super::list::{locked, note_changed, LightsState, SAVED_KEYS};
use super::looks::look_of;
use super::saved::{self, trimmed, Saved};
use super::search::{offers, plugged};
use super::wire::{LightBrand, LightHardware, LightPartKind, LightVariant};
use crate::commands::device_connection::SerialPortDescriptor;
use crate::commands::led_calibration::LedSegment;
use crate::commands::led_output::{white_led_light, LedChipType, LedColorOrder};
use crate::commands::lighting_mode::driven::{DrivenLight, LIGHT_ROWS_CHANGED};
use crate::commands::lighting_mode::outputs::note_settings_saved;
use crate::commands::lighting_mode::{later, Area, LightingRuntimeState};
use crate::commands::secret_store::SecretStore;
use crate::commands::shell_state::{
    update_from_rust, ShellStateStore, LIGHTS_KEY, LIGHTS_UNREAD_KEY,
};
use crate::models::room_map::HueFixture;

/// A light that counts its zones anew in every answer costs no more than this many writes.
const LEARNS_EVERY: Duration = Duration::from_secs(5);

/// Who runs the threads. Behind a seam, or a test would have to have the lights.
pub(super) trait Threads: Send + Sync {
    /// In place of the one with the same id, where there is one. Nothing is waited for.
    fn starts(&self, light: LightSpec) -> Option<Arc<Hosted>>;
    /// Out of the list: it is put back, and its thread ends by itself.
    fn ends(&self, id: &str);
    /// The app ends: every light that is lit is put back, and nobody is waited for longer than `within`.
    fn quits(&self, within: Duration);
    /// What a light says of itself, with nothing changed on it. Blocks until it is said.
    fn looks_at(&self, light: LightSpec) -> Outcome<Looked>;
    /// The lights behind its connection. Blocks as well.
    fn parts_of(&self, light: LightSpec) -> Outcome<Vec<Part>>;
    /// The pairing before ends. The turn of this one.
    fn begins_pairing(&self) -> u64;
    /// Asks the light for a key until somebody pressed its button, for a minute. Blocks as well. Nothing where another
    /// one or a stop came after `turn`.
    fn pairs_with(&self, light: LightSpec, turn: u64) -> Outcome<Secret>;
    fn stops_pairing(&self);
}

impl Threads for Host {
    fn starts(&self, light: LightSpec) -> Option<Arc<Hosted>> {
        self.add(light)
    }

    fn ends(&self, id: &str) {
        self.remove(id);
    }

    fn quits(&self, within: Duration) {
        self.quit(within);
    }

    fn looks_at(&self, light: LightSpec) -> Outcome<Looked> {
        self.probe(light).waits()
    }

    fn parts_of(&self, light: LightSpec) -> Outcome<Vec<Part>> {
        self.parts(light).waits()
    }

    fn begins_pairing(&self) -> u64 {
        Host::begins_pairing(self)
    }

    fn pairs_with(&self, light: LightSpec, turn: u64) -> Outcome<Secret> {
        self.pair(light, turn).waits()
    }

    fn stops_pairing(&self) {
        self.stop_pairing();
    }
}

/// Everything of a row that a thread is started with, but what the light said itself.
#[derive(Clone, Debug, PartialEq)]
struct Drive {
    brand: LightBrand,
    place: Place,
    plug: Option<Plug>,
    part: u16,
    part_identity: Option<String>,
    key: Option<String>,
    hardware: LightHardware,
    settings: Settings,
    /// The total of its layout, for a light whose count nobody has said.
    laid_out: Option<u16>,
}

/// A row that is driven.
struct Driven<'a> {
    row: &'a BrandRow,
    drive: Drive,
    area: Area,
}

struct Kept {
    drive: Drive,
    area: Area,
    /// How far it reaches goes by it, which the running mode reads with the room.
    look: Option<HueFixture>,
    light: Arc<Hosted>,
    cable: Cable,
    /// What the system calls it by now, for a HID device.
    called: Option<String>,
}

/// What the port listing says of a light on a cable. Its thread does not look again by itself once the plug is
/// out, or once the board hangs and is listed all the same.
#[derive(Default)]
struct Cable {
    is_out: bool,
    /// It was told so since it was lit last. The plug can be out and in again between two listings.
    is_told: bool,
}

impl Kept {
    /// `now` is the light this thread drives. One that moved, or whose cable did, has said so itself, and its row
    /// follows it.
    fn drives(&self, now: &Drive) -> bool {
        let report = self.light.report();
        let is_there =
            now.place == self.drive.place || report.moved_to.as_ref() == Some(&now.place);
        let is_on_it =
            now.plug == self.drive.plug || (now.plug.is_some() && now.plug == report.plug);
        let rest = Drive {
            place: self.drive.place.clone(),
            plug: self.drive.plug.clone(),
            ..now.clone()
        };
        is_there && is_on_it && rest == self.drive
    }
}

/// How a light that has a thread is.
pub(super) struct Said {
    pub report: Report,
    /// It goes on a cable, and the system does not list it.
    pub is_out: bool,
}

#[derive(Default)]
struct Pace {
    scheduled: bool,
    last: Option<Instant>,
}

/// The threads of the brand lights. Locked after the shell state's store, and before `Driven` and the host.
pub(crate) struct Roster {
    threads: Box<dyn Threads>,
    kept: Mutex<BTreeMap<String, Kept>>,
    pace: Mutex<Pace>,
    asks_hids: AtomicBool,
    /// Who this installation is to a light, until the file says it.
    me: [u8; 16],
}

impl Roster {
    pub(super) fn over(threads: Box<dyn Threads>) -> Self {
        Self {
            threads,
            kept: Mutex::default(),
            pace: Mutex::default(),
            asks_hids: AtomicBool::new(false),
            me: uuid::Uuid::new_v4().into_bytes(),
        }
    }

    /// For the file, which has none before the first light.
    pub(super) fn me(&self) -> [u8; 16] {
        self.me
    }

    pub(super) fn light(&self, id: &str) -> Option<Arc<Hosted>> {
        let kept = locked(&self.kept);
        kept.get(id).map(|kept| Arc::clone(&kept.light))
    }

    pub(super) fn begins_pairing(&self) -> u64 {
        self.threads.begins_pairing()
    }

    pub(super) fn stops_pairing(&self) {
        self.threads.stops_pairing();
    }

    /// Puts a light back that was started by [`Self::asks`] and is in no list.
    pub(super) fn ends(&self, id: &str) {
        self.threads.ends(id);
    }

    /// Asks the light that `row` would be, before there is one. Blocks.
    pub(super) fn asks<R: Runtime, T>(
        &self,
        app: &AppHandle<R>,
        row: &Map<String, Value>,
        ask: impl FnOnce(&dyn Threads, LightSpec) -> Outcome<T>,
    ) -> Outcome<T> {
        let state = json!({ LIGHTS_KEY: { "rows": [row] } });
        let saved = state.as_object().map(saved::read).unwrap_or_default();
        let brands = saved.brands.iter().filter_map(|row| match row.brand {
            SavedBrand::Known(brand) => Some(brand),
            SavedBrand::Unknown(_) => None,
        });
        let brands: Vec<_> = brands.collect();
        let light = driven_in(&saved, &brands).next();
        let me =
            (app.state::<ShellStateStore>()).with_state(|state| state.and_then(brand_rows::me));
        let spec = light.map(|light| spec(&light, me.unwrap_or(self.me), &keys::store(app)));
        ask(&*self.threads, spec.ok_or(Trouble::Unsupported)?)
    }

    pub(super) fn said_of(&self, id: &str) -> Option<Said> {
        let kept = locked(&self.kept);
        let kept = kept.get(id)?;
        Some(Said {
            report: kept.light.report(),
            is_out: kept.cable.is_out,
        })
    }
}

fn driven_in<'a>(saved: &'a Saved, offered: &'a [LightBrand]) -> impl Iterator<Item = Driven<'a>> {
    saved.driven_rows(offered).filter_map(|row| {
        let SavedBrand::Known(brand) = row.brand else {
            return None;
        };
        let layout = row.layout.as_ref().filter(|_| !is_no_chain(&row.known));
        Some(Driven {
            row,
            drive: Drive {
                brand,
                place: brand.place(row.address.as_deref(), row.usb.is_some())?,
                plug: row.usb.clone(),
                part: row.part,
                part_identity: row.part_identity.clone(),
                key: row.key.clone(),
                hardware: row.hardware.clone(),
                settings: row.settings,
                laid_out: layout.map(|layout| layout.total_leds),
            },
            area: area(row),
        })
    })
}

/// A lamp, or panels: no run that could go round a corner.
fn is_no_chain(known: &Known) -> bool {
    matches!(known.shape, Some(KnownShape::Point | KnownShape::Surface))
}

/// Of the two ways to say it the first that is there counts, unless the room has it elsewhere (`LightPlace`).
fn area(row: &BrandRow) -> Area {
    let is_no_chain = is_no_chain(&row.known);
    if let Some(layout) = row.layout.as_ref().filter(|_| !is_no_chain) {
        return Area::Strip(layout.clone());
    }
    match &row.sides[..] {
        [first, ..] if is_no_chain => beside(first.side),
        [_, ..] => Area::Sides(row.sides.clone()),
        [] => Area::All,
    }
}

/// The quarter of the picture at that side.
fn beside(side: LedSegment) -> Area {
    let (mut left, mut bottom, mut right, mut top) = (-1.0, -1.0, 1.0, 1.0);
    match side {
        LedSegment::Left => right = -0.5,
        LedSegment::Right => left = 0.5,
        LedSegment::Top => bottom = 0.5,
        LedSegment::Bottom => top = -0.5,
    }
    Area::Screen {
        left,
        bottom,
        right,
        top,
    }
}

fn spec(light: &Driven<'_>, me: [u8; 16], store: &Arc<dyn SecretStore>) -> LightSpec {
    let Driven { row, drive, .. } = light;
    let hardware = &drive.hardware;
    let has_white = hardware.chip_type == Some(LedChipType::Sk6812Rgbw);
    let white = || white_led_light(hardware.white_tone.unwrap_or_default()).unwrap_or(NEUTRAL);
    LightSpec {
        id: row.id.clone(),
        brand: drive.brand.name().to_string(),
        place: drive.place.clone(),
        identity: row.identity.clone(),
        plug: drive.plug.clone(),
        key: match &drive.key {
            Some(name) => keys::key(Arc::clone(store), name.clone()),
            None => Key::none(),
        },
        setup: Setup {
            part: drive.part,
            identity: drive.part_identity.clone(),
            model: row.known.model.clone(),
            zones: drive.settings.zones.or(drive.laid_out),
            known_zones: row.known.zones,
            blend: drive.settings.blend,
            variant: (drive.settings.variant == Some(LightVariant::Drgb)).then_some(Variant::Drgb),
            universe: drive.settings.universe,
            baud: hardware.serial_baud,
            white: has_white.then(white),
            order: hardware.color_order.map(|order| order.source_slots()),
            me,
            ..Setup::default()
        },
    }
}

/// The threads are those of the rows `state` has now. Under the store's lock, so in the order of the writes, and
/// a light's thread asks the store too: nothing here waits for one. What runs is applied again where a light came
/// or went, or is driven otherwise. Not where one was switched, which has a turn of its own, nor for its name, for
/// what an Off does to it or for what it said itself.
///
/// `keys`: what the write changed. A strip can have a row's id, and with a strip or a bridge more the list ends
/// sooner.
pub(crate) fn follow_rows<'k, R: Runtime>(
    app: &AppHandle<R>,
    mut keys: impl Iterator<Item = &'k str>,
    state: &Map<String, Value>,
) {
    if keys.any(|key| SAVED_KEYS.contains(&key)) && follow(app, state) {
        note_settings_saved(app, [LIGHT_ROWS_CHANGED]);
    }
}

fn follow<R: Runtime>(app: &AppHandle<R>, state: &Map<String, Value>) -> bool {
    let (Some(roster), Some(lighting)) = (
        app.try_state::<Roster>(),
        app.try_state::<LightingRuntimeState>(),
    ) else {
        return false;
    };
    if !state.contains_key(LIGHTS_KEY) && locked(&roster.kept).is_empty() {
        return false;
    }
    let mut is_other = false;
    let told = &lighting.outputs.driven;
    let (saved, offered) = (saved::read(state), offers(app));
    let rows: Vec<Driven> = driven_in(&saved, &offered).collect();
    let me = brand_rows::me(state).unwrap_or(roster.me);
    let store = keys::store(app);
    // Its thread may need its key to the end.
    let leaves_its_key = |before: &Kept| {
        if let Some(name) = before.drive.key.clone() {
            let of = app.clone();
            before
                .light
                .when_over(move || keys::throw_away(&of, vec![name]));
        }
    };
    let mut kept = locked(&roster.kept);
    kept.retain(|id, before| {
        let stays = rows.iter().any(|light| light.row.id == *id);
        if !stays {
            is_other = true;
            leaves_its_key(before);
            told.take_out(id);
            roster.threads.ends(id);
        }
        stays
    });
    for light in rows {
        let id = &light.row.id;
        let hosted = match kept.get_mut(id).filter(|kept| kept.drives(&light.drive)) {
            Some(kept) => {
                is_other |= kept.area != light.area || kept.look != look_of(light.row);
                (kept.drive, kept.area) = (light.drive, light.area.clone());
                kept.look = look_of(light.row);
                Arc::clone(&kept.light)
            }
            None => {
                is_other = true;
                let has_another = |before: &&Kept| before.drive.key != light.drive.key;
                kept.get(id).filter(has_another).map(leaves_its_key);
                let Some(hosted) = roster.threads.starts(spec(&light, me, &store)) else {
                    warn!("[lights] {id} has no thread");
                    if kept.remove(id).is_some() {
                        told.take_out(id);
                    }
                    continue;
                };
                let started = Kept {
                    drive: light.drive,
                    area: light.area.clone(),
                    look: look_of(light.row),
                    light: Arc::clone(&hosted),
                    cable: Cable::default(),
                    called: None,
                };
                kept.insert(id.clone(), started);
                hosted
            }
        };
        // In place of another it gets the last word of that one here. The first of a light gets its word from a turn.
        told.put(DrivenLight {
            id: id.clone(),
            on: light.row.on,
            restores: light.row.restores && light.row.known.has_state == Some(true),
            light: hosted,
            area: light.area,
        });
    }
    is_other
}

/// The system's ports as they are listed now, which the watcher asks for all the time. HID devices are listed
/// beside it: one that hangs would hold up the news of a strip.
pub(crate) fn ports_listed<R: Runtime>(app: &AppHandle<R>, ports: &[SerialPortDescriptor]) {
    let Some(roster) = app.try_state::<Roster>() else {
        return;
    };
    let ports = ports.iter().map(|port| (port.name.as_str(), port.plug()));
    let ports: Vec<(&str, Option<Plug>)> = ports.collect();
    let is_there = |drive: &Drive| {
        let Place::Port(port) = &drive.place else {
            return None;
        };
        Some(match &drive.plug {
            Some(plug) => {
                let plugs = ports.iter();
                let plugs = plugs.filter_map(|(at, plug)| Some((*at, plug.as_ref()?)));
                found_again(plugs, port, plug).is_some()
            }
            None => ports.iter().any(|(at, _)| at == port),
        })
    };
    roster.plugs_are(app, is_there);
    look_at_hids(app, &roster);
}

/// Asks for the HID devices, where a light of the list is one and nobody asks already.
fn look_at_hids<R: Runtime>(app: &AppHandle<R>, roster: &Roster) {
    let brands: BTreeSet<&'static str> = {
        let kept = locked(&roster.kept);
        let hids = kept
            .values()
            .filter(|kept| matches!(kept.drive.place, Place::Hid(_)));
        hids.map(|kept| kept.drive.brand.name()).collect()
    };
    if brands.is_empty() || roster.asks_hids.swap(true, Ordering::SeqCst) {
        return;
    }
    let of = app.clone();
    later(app, async move {
        let app = of.clone();
        let looked = tauri::async_runtime::spawn_blocking(move || {
            brands.iter().for_each(|brand| hids_are(&app, brand));
        });
        if let Err(error) = looked.await {
            warn!("[lights] the look at the HID devices died: {error}");
        }
        let roster = of.state::<Roster>();
        roster.asks_hids.store(false, Ordering::SeqCst);
    });
}

fn hids_are<R: Runtime>(app: &AppHandle<R>, brand: &str) {
    let roster = app.state::<Roster>();
    // A list that did not come is no empty one: the device that hangs in it would seem to come back.
    let Ok(plugged) = plugged(app, brand) else {
        return;
    };
    roster.plugs_are(app, |drive| match &drive.place {
        Place::Hid(path) if drive.brand.name() == brand => {
            Some(is_plugged(&plugged, path, drive.plug.as_ref()))
        }
        _ => None,
    });
    roster.hids_are_called(app, brand, &plugged);
}

impl Roster {
    /// One that was saved under its driver's name gets its own.
    fn hids_are_called<R: Runtime>(&self, app: &AppHandle<R>, brand: &str, plugged: &[Plugged]) {
        let mut is_news = false;
        let mut lights = locked(&self.kept);
        for kept in lights.values_mut() {
            let Place::Hid(path) = &kept.drive.place else {
                continue;
            };
            if kept.drive.brand.name() != brand {
                continue;
            }
            let Some(at) = plugged_at(plugged, path, kept.drive.plug.as_ref()) else {
                continue;
            };
            let at = Place::Hid(at.to_string());
            let on = plugged.iter().find(|on| on.place == at);
            let called = on.and_then(|on| on.name.clone());
            if called.is_some() && called != kept.called {
                kept.called = called;
                is_news = true;
            }
        }
        drop(lights);
        if is_news {
            note_changed(app);
        }
    }

    /// `is_there`: whether that light is plugged in; `None` where this listing does not say.
    fn plugs_are<R: Runtime>(&self, app: &AppHandle<R>, is_there: impl Fn(&Drive) -> Option<bool>) {
        let mut is_news = false;
        for kept in locked(&self.kept).values_mut() {
            let Some(is_there) = is_there(&kept.drive) else {
                continue;
            };
            let state = kept.light.report().state;
            let cable = &mut kept.cable;
            cable.is_told &= state != State::Lit;
            let was_out = std::mem::replace(&mut cable.is_out, !is_there);
            is_news |= was_out == is_there;
            let waits = state == State::Unplugged && !cable.is_told;
            if is_there && (was_out || waits) {
                cable.is_told = true;
                kept.light.slot.found(Found::Again);
            }
        }
        if is_news {
            note_changed(app);
        }
    }
}

/// In which order it takes its colours by itself. With one that was set it says that one, which is not its own.
pub(super) fn own_order(
    brand: LightBrand,
    set: &LightHardware,
    facts: Option<&Facts>,
) -> Option<LedColorOrder> {
    let is_its_own = brand.takes_hardware("colorOrder") && set.color_order.is_none();
    LedColorOrder::of_slots(facts.filter(|_| is_its_own)?.order)
}

/// What a light said that its row does not have yet, and the light that said it.
struct Learned {
    of: Drive,
    identity: Option<String>,
    known: Known,
    moved_to: Option<Place>,
    plug: Option<Plug>,
}

impl Learned {
    fn from(kept: &Kept) -> Self {
        let report = kept.light.report();
        let shape = report.facts.as_ref().map(|facts| &facts.shape);
        let mut known = Known::of(report.met.as_ref(), shape, report.has_state);
        known.part_kind = report.kind.map(LightPartKind::from);
        known.color_order = own_order(
            kept.drive.brand,
            &kept.drive.hardware,
            report.facts.as_deref(),
        );
        if kept.drive.brand.has_parts() {
            // It says the name of the whole device, and its row has the one of its part.
            known.name = None;
        } else if known.name.is_none() {
            known.name.clone_from(&kept.called);
        }
        Self {
            of: kept.drive.clone(),
            identity: report.met.and_then(|met| met.identity),
            known,
            moved_to: report.moved_to,
            plug: report.plug,
        }
    }

    /// Only what is said now and differs: a light that is silent takes nothing back.
    fn goes_into(self, row: &mut Map<String, Value>) {
        if let Some(identity) = self.identity {
            // The first that answered is the one. Another one there is a stranger, and the host says so.
            if row.get("identity").and_then(trimmed).is_none() {
                row.insert("identity".into(), identity.into());
            }
        }
        let Ok(Value::Object(known)) = serde_json::to_value(&self.known) else {
            return;
        };
        writes(row, "known", known);
        match self.moved_to {
            Some(Place::Net(ip)) => {
                row.insert("address".into(), ip.to_string().into());
            }
            Some(Place::Port(path) | Place::Hid(path)) => {
                row.insert("address".into(), path.into());
            }
            _ => {}
        }
        if let Some(plug) = self.plug {
            writes(row, "usb", brand_rows::of_plug(&plug));
        }
    }
}

/// `null` leaves what is there, and so does everything this build does not know.
fn writes(row: &mut Map<String, Value>, field: &str, said: Map<String, Value>) {
    let mut kept = match row.get(field) {
        Some(Value::Object(kept)) => kept.clone(),
        _ => Map::new(),
    };
    kept.extend(said.into_iter().filter(|(_, value)| !value.is_null()));
    if !kept.is_empty() {
        row.insert(field.into(), Value::Object(kept));
    }
}

/// `state` with what the lights said since. A row that is another light by now learns nothing of the old one.
fn learned<R: Runtime>(
    app: &AppHandle<R>,
    roster: &Roster,
    state: &Map<String, Value>,
) -> Map<String, Value> {
    let (saved, offered) = (saved::read(state), offers(app));
    let kept = locked(&roster.kept);
    let mut after = state.clone();
    for light in driven_in(&saved, &offered) {
        let Some(kept) = kept.get(&light.row.id) else {
            continue;
        };
        let said = Learned::from(kept);
        if said.of == light.drive {
            brand_rows::edit(&mut after, &light.row.id, |row| said.goes_into(row));
        }
    }
    after
}

/// Writes down what the lights said of themselves. Called once the list was read, on a thread that may wait for
/// the disk; a light's own thread never does this.
pub(super) fn learn<R: Runtime>(app: &AppHandle<R>) {
    let (Some(roster), Some(store)) = (
        app.try_state::<Roster>(),
        app.try_state::<ShellStateStore>(),
    ) else {
        return;
    };
    if locked(&roster.kept).is_empty() {
        return;
    }
    let is_news = store.with_state(|state| {
        state.is_some_and(|state| {
            learned(app, &roster, state).get(LIGHTS_KEY) != state.get(LIGHTS_KEY)
        })
    });
    if !is_news {
        return;
    }
    let wait = {
        let mut pace = locked(&roster.pace);
        let since = pace.last.map(|last| last.elapsed());
        let wait = since.map_or(Duration::ZERO, |since| LEARNS_EVERY.saturating_sub(since));
        if wait.is_zero() {
            pace.last = Some(Instant::now());
        } else if std::mem::replace(&mut pace.scheduled, true) {
            return;
        }
        wait
    };
    if !wait.is_zero() {
        let of = app.clone();
        later(app, async move {
            tokio::time::sleep(wait).await;
            if let Some(roster) = of.try_state::<Roster>() {
                locked(&roster.pace).scheduled = false;
            }
            let learned = tauri::async_runtime::spawn_blocking(move || learn(&of)).await;
            if let Err(error) = learned {
                warn!("[lights] what the lights said was not kept: {error}");
            }
        });
        return;
    }
    let written = update_from_rust(app, |state| {
        *state = learned(app, &roster, state);
        true
    });
    if let Err(error) = written {
        warn!("[lights] what the lights said was not kept: {error}");
    }
}

/// The ids of every row, whoever drives it. `None` where that says nothing of the lights there were: the list is
/// not there or cannot be read, or it was begun anew beside one that could not.
fn ids_in(state: &Map<String, Value>) -> Option<Vec<&str>> {
    if state
        .get(LIGHTS_UNREAD_KEY)
        .is_some_and(|unread| !unread.is_null())
    {
        return None;
    }
    let rows = state.get(LIGHTS_KEY)?.get("rows")?.as_array()?;
    Some(rows.iter().filter_map(|row| row["id"].as_str()).collect())
}

/// Starts the threads of the lights that are saved, before the page is there. After the runtime states: a light's
/// thread reads them.
pub(crate) fn install<R: Runtime>(app: &AppHandle<R>) {
    let dir = match app.path().app_data_dir() {
        Ok(dir) => dir,
        Err(error) => {
            // Without it a crash would leave lights dark that nobody puts right.
            warn!("[lights] no app data dir, so no light of a brand is driven: {error}");
            return;
        }
    };
    let journal = Arc::new(Journal::at(dir.join(JOURNAL_FILE)));
    let of = app.clone();
    let lights = app.state::<LightsState>();
    let host = Host::new(
        Cables::new(strips_of(app)),
        Arc::clone(&journal),
        &lights.sockets,
        Arc::new(move || note_changed(&of)),
    );
    begin(app, Box::new(host), &journal);
}

/// The app ends. What is not put back by `deadline` is in the journal, for the next launch.
pub(crate) fn quit<R: Runtime>(app: &AppHandle<R>, deadline: Instant) {
    if let Some(roster) = app.try_state::<Roster>() {
        let within = deadline.saturating_duration_since(Instant::now());
        roster.threads.quits(within);
    }
}

pub(super) fn begin<R: Runtime>(app: &AppHandle<R>, threads: Box<dyn Threads>, journal: &Journal) {
    app.manage(Roster::over(threads));
    let store = app.state::<ShellStateStore>();
    // A backup is one write older, and a light can have been added in that one.
    let is_whole = !store.is_recovered();
    store.with_state(|state| {
        let Some(state) = state else { return };
        // Of a light that has left the list nothing is owed any more. One that only blinked was never in it.
        if let Some(ids) = ids_in(state).filter(|_| is_whole) {
            journal.keeps_only(|id| ids.contains(&id) || id.starts_with(BLINKS));
        }
        // What a mode that comes back is applied with, so nothing has to be applied again.
        follow(app, state);
    });
    // Those of a run that ended before their lights were done. No thread of this one knows them.
    let old = store.with_state(|state| state.map(brand_rows::old_keys).unwrap_or_default());
    if !old.is_empty() {
        keys::throw_away(app, old);
    }
    let driven = locked(&app.state::<Roster>().kept).len();
    if driven > 0 {
        info!("[lights] {driven} lights of brands are driven");
    }
}

#[cfg(test)]
#[path = "roster_tests.rs"]
mod tests;
