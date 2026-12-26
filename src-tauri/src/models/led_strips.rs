//! The saved setup read as strips: one run of LEDs behind one local
//! controller, with the hardware, layout and correction that belong to it.
//! Stored under `ledStrips` from schema 8 and read by the same rules as
//! `readStoredStrips` in `src/features/strips/model/storedStrips.ts`. A file
//! without the key (never migrated) is derived from the single-output keys,
//! as `stripsFromLegacy` in `src/features/strips/model/legacyStrips.ts` does.
//! A parity fixture per rule tests both sides.
//!
//! Values are carried as the JSON they were saved as and decoded where they
//! are read, so a field this build does not know survives the trip.

use serde_json::{json, Map, Value};

use super::strip_tape::StripTape;
use crate::commands::shell_state::rooms;

/// `FIRST_STRIP_ID` in `src/shared/contracts/strips.ts`.
pub const FIRST_STRIP_ID: &str = "strip-1";
const SECOND_STRIP_ID: &str = "strip-2";

#[derive(Clone, Debug, PartialEq)]
pub enum StripTransport {
    Serial { port_name: String },
    Wled { sink: Value },
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct StripHardware {
    pub firmware_profile: Option<Value>,
    pub chip_type: Option<Value>,
    pub color_order: Option<Value>,
    pub serial_baud: Option<Value>,
    pub white_tone: Option<Value>,
}

impl StripHardware {
    fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct LedStrip {
    pub id: String,
    /// The user's name for it; `None` until renamed, and the UI names it after its device.
    pub name: Option<String>,
    pub enabled: bool,
    pub transport: Option<StripTransport>,
    pub hardware: StripHardware,
    pub layout: Option<Value>,
    pub tape: Option<Value>,
    pub color_correction: Option<Value>,
}

/// What a strip's tape says that this build can read.
pub fn tape_of(strip: &LedStrip) -> StripTape {
    let tape = strip.tape.as_ref();
    tape.map(StripTape::from_stored).unwrap_or_default()
}

/// `null` reads as absent, as every other shell-state read does.
fn present<'a>(state: &'a Map<String, Value>, key: &str) -> Option<&'a Value> {
    state.get(key).filter(|value| !value.is_null())
}

/// One strip when anything describes one, none otherwise: a Hue-only install
/// has no strip whatever its colour correction says. A port and a WLED device
/// both saved (the app never writes both) gives the WLED device a second,
/// disabled strip, since the port has always won.
pub fn strips_from_legacy(state: &Map<String, Value>) -> Vec<LedStrip> {
    let serial = present(state, "lastSuccessfulPort")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let wled = present(state, "lastWledSink").cloned();
    let layout = present(state, "ledCalibration").cloned();
    let color_correction = present(state, "colorCorrection").cloned();
    let hardware = StripHardware {
        firmware_profile: present(state, "firmwareProfile").cloned(),
        chip_type: present(state, "selectedChipType").cloned(),
        color_order: present(state, "ledColorOrder").cloned(),
        // No file from before the strips has either.
        serial_baud: None,
        white_tone: None,
    };
    if serial.is_none() && wled.is_none() && layout.is_none() && hardware.is_empty() {
        return Vec::new();
    }

    let placements: Vec<&Map<String, Value>> = state
        .get("roomMap")
        .and_then(|room_map| room_map.get("usbStrips"))
        .and_then(Value::as_array)
        .map(|rows| rows.iter().filter_map(Value::as_object).collect())
        .unwrap_or_default();
    let placement_id = |row: &Map<String, Value>| {
        row.get("stripId")
            .and_then(Value::as_str)
            .map(str::to_owned)
    };
    let id = serial
        .as_deref()
        .and_then(|port| {
            placements
                .iter()
                .find(|row| row.get("portName").and_then(Value::as_str) == Some(port))
                .and_then(|row| placement_id(row))
        })
        .or_else(|| placements.first().and_then(|row| placement_id(row)))
        .unwrap_or_else(|| FIRST_STRIP_ID.to_owned());

    let transport = match (&serial, &wled) {
        (Some(port_name), _) => Some(StripTransport::Serial {
            port_name: port_name.clone(),
        }),
        (None, Some(sink)) => Some(StripTransport::Wled { sink: sink.clone() }),
        (None, None) => None,
    };
    let second_id = if id == SECOND_STRIP_ID {
        FIRST_STRIP_ID
    } else {
        SECOND_STRIP_ID
    };
    let mut strips = vec![LedStrip {
        id,
        name: None,
        enabled: true,
        transport,
        hardware,
        layout: layout.clone(),
        tape: None,
        color_correction: color_correction.clone(),
    }];
    if let (Some(_), Some(sink)) = (serial, wled) {
        strips.push(LedStrip {
            id: second_id.to_owned(),
            name: None,
            enabled: false,
            transport: Some(StripTransport::Wled { sink }),
            hardware: StripHardware::default(),
            layout,
            tape: None,
            color_correction,
        });
    }
    strips
}

/// The strips a saved state describes: `ledStrips` when the key holds a
/// value, the legacy derivation when it does not.
pub fn strips_of(state: &Map<String, Value>) -> Vec<LedStrip> {
    match present(state, "ledStrips") {
        Some(stored) => strips_from_stored(stored),
        None => strips_from_legacy(state),
    }
}

/// Stored strips, read leniently: the file may have been edited by hand. A row
/// that is not an object or has no string `id` is skipped; the rest of a row
/// falls back field by field rather than taking the strip down with it.
pub fn strips_from_stored(stored: &Value) -> Vec<LedStrip> {
    stored
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(strip_from_row)
        .collect()
}

fn strip_from_row(row: &Value) -> Option<LedStrip> {
    let row = row.as_object()?;
    let id = row.get("id").and_then(Value::as_str)?.to_owned();
    let hardware = row.get("hardware").and_then(Value::as_object);
    let hardware_field = |key: &str| hardware.and_then(|map| present(map, key)).cloned();
    Some(LedStrip {
        id,
        // Kept as written: only a blank or non-string value reads as no name.
        name: row
            .get("name")
            .and_then(Value::as_str)
            .filter(|name| !name.trim().is_empty())
            .map(str::to_owned),
        enabled: row.get("enabled").and_then(Value::as_bool).unwrap_or(true),
        transport: row.get("transport").and_then(transport_from_stored),
        hardware: StripHardware {
            firmware_profile: hardware_field("firmwareProfile"),
            chip_type: hardware_field("chipType"),
            color_order: hardware_field("colorOrder"),
            serial_baud: hardware_field("serialBaud"),
            white_tone: hardware_field("whiteTone"),
        },
        layout: present(row, "layout").cloned(),
        tape: present(row, "tape").cloned(),
        color_correction: present(row, "colorCorrection").cloned(),
    })
}

/// A saved strip, and the kind of its transport where this build has no name for that kind: to every
/// other reader such a strip looks like one without a device.
pub struct SavedStrip {
    pub strip: LedStrip,
    pub unknown_kind: Option<String>,
}

/// `strips_of`, for a reader that tells a device a newer build added from no device at all.
pub fn strips_with_unknown_kinds(state: &Map<String, Value>) -> Vec<SavedStrip> {
    let Some(stored) = present(state, "ledStrips") else {
        return strips_from_legacy(state)
            .into_iter()
            .map(|strip| SavedStrip {
                strip,
                unknown_kind: None,
            })
            .collect();
    };
    let rows = stored.as_array().into_iter().flatten();
    rows.filter_map(|row| {
        Some(SavedStrip {
            strip: strip_from_row(row)?,
            unknown_kind: row
                .get("transport")
                .and_then(|transport| transport.get("kind"))
                .and_then(Value::as_str)
                .filter(|kind| !matches!(*kind, "serial" | "wled"))
                .map(str::to_owned),
        })
    })
    .collect()
}

/// The rows an edit of `ledStrips` starts from, as they are stored, so what this build does not know
/// survives it. A file never migrated gives the derived ones, as the frontend's migration writes them.
fn rows_to_edit(state: &Map<String, Value>) -> Vec<Value> {
    match present(state, "ledStrips") {
        Some(stored) => stored.as_array().cloned().unwrap_or_default(),
        None => strips_from_legacy(state).iter().map(strip_json).collect(),
    }
}

fn is_strip(row: &Value, id: &str) -> bool {
    row.get("id").and_then(Value::as_str) == Some(id)
}

/// Runs `edit` on the stored row of strip `id`. False when no strip has that id; nothing is written
/// then, so an edit never lands on another strip or creates one.
pub fn edit_strip(
    state: &mut Map<String, Value>,
    id: &str,
    edit: impl FnOnce(&mut Map<String, Value>),
) -> bool {
    let mut rows = rows_to_edit(state);
    let row = rows.iter_mut().find(|row| is_strip(row, id));
    let Some(row) = row.and_then(Value::as_object_mut) else {
        return false;
    };
    edit(row);
    state.insert("ledStrips".into(), Value::Array(rows));
    true
}

/// Puts a strip at the end of the list.
pub fn add_strip(state: &mut Map<String, Value>, strip: &LedStrip) {
    let mut rows = rows_to_edit(state);
    rows.push(strip_json(strip));
    state.insert("ledStrips".into(), Value::Array(rows));
}

/// The colour that runs or was last lit, or a scene, has the light `id` in a colour of its own.
fn is_painted_somewhere(state: &Map<String, Value>, id: &str) -> bool {
    let paints = |look: &Value| {
        let painted = look.get("solid").and_then(|solid| solid.get("painted"));
        painted.is_some_and(|painted| painted.get(id).is_some())
    };
    let scenes = state.get("scenes").and_then(Value::as_array);
    state.get("lightingMode").is_some_and(paints) || scenes.into_iter().flatten().any(paints)
}

/// A strip in a room names `id`, in the open room or in any that is kept.
fn is_placed_somewhere(state: &Map<String, Value>, id: &str) -> bool {
    let places = |room: &Value| {
        let strips = room.get("usbStrips").and_then(Value::as_array);
        (strips.into_iter().flatten()).any(|strip| text(strip.get("lightId")) == Some(id))
    };
    rooms(state).into_iter().any(places)
}

/// An id no strip has. A strip on `port` gets the one that the room-map placement on it names, or else has: it is
/// taken for the one that was there, and has its places and its colours back. The first one borrows that of the first
/// placement, where that names none; no other is given an id a placement has, whose drawing it is not. Nor is one given an id that a place
/// in any room names or something is painted under, but for the strip on its old port: it would lie where one that
/// was forgotten lay, and come up in its colours.
pub fn new_strip_id(state: &Map<String, Value>, port: Option<&str>) -> String {
    let rows = rows_to_edit(state);
    let placements = state.get("roomMap").and_then(|room| room.get("usbStrips"));
    let placements = placements.and_then(Value::as_array).into_iter().flatten();
    let placements: Vec<&Value> = placements
        .filter(|row| text(row.get("stripId")).is_some())
        .collect();
    let is_known = |id: &str| rows.iter().any(|row| is_strip(row, id));
    let is_left = |id: &str| !is_painted_somewhere(state, id) && !is_placed_somewhere(state, id);
    let on_the_port = placements
        .iter()
        .filter(|row| port.is_some() && text(row.get("portName")) == port)
        .filter_map(|row| text(row.get("lightId")).or(text(row.get("stripId"))))
        .next();
    let the_first = || {
        let names_none = |row: &&&Value| text(row.get("lightId")).is_none();
        let first = placements.first().filter(names_none)?;
        text(first.get("stripId")).filter(|id| rows.is_empty() && is_left(id))
    };
    if let Some(id) = on_the_port.or_else(the_first).filter(|id| !is_known(id)) {
        return id.to_owned();
    }
    let is_free = |id: &String| {
        let is_drawn = |row: &&Value| text(row.get("stripId")) == Some(id.as_str());
        !is_known(id) && !placements.iter().any(is_drawn) && is_left(id)
    };
    (1..)
        .map(|number| format!("strip-{number}"))
        .find(is_free)
        .unwrap_or_else(|| FIRST_STRIP_ID.to_owned())
}

/// A strip that was taken out, for putting it back as it was.
pub struct RemovedStrip {
    at: usize,
    row: Value,
}

/// Takes strip `id` out, with its layout, hardware and name. `None` when no strip has that id. The other
/// strips stay on or off as they are.
pub fn remove_strip(state: &mut Map<String, Value>, id: &str) -> Option<RemovedStrip> {
    let mut rows = rows_to_edit(state);
    let at = rows.iter().position(|row| is_strip(row, id))?;
    let row = rows.remove(at);
    state.insert("ledStrips".into(), Value::Array(rows));
    Some(RemovedStrip { at, row })
}

/// Undoes `remove_strip`, unless a strip has that id again.
pub fn put_strip_back(state: &mut Map<String, Value>, removed: RemovedStrip) -> bool {
    let mut rows = rows_to_edit(state);
    let id = removed.row.get("id").and_then(Value::as_str);
    if id.is_none_or(|id| rows.iter().any(|row| is_strip(row, id))) {
        return false;
    }
    rows.insert(removed.at.min(rows.len()), removed.row);
    state.insert("ledStrips".into(), Value::Array(rows));
    true
}

/// The boards that were allowed for a strip, each with the port of its strip (`allowed_boards.rs`). A row no
/// list shows has no yes: nobody could take it back.
pub fn allowed_boards(state: &Map<String, Value>) -> Vec<(String, Value)> {
    let rows = present(state, "ledStrips").and_then(Value::as_array);
    let of_row = |row: &Value| {
        let board = row.get("transport")?.get("allowedBoard")?.clone();
        match strip_from_row(row)?.transport? {
            StripTransport::Serial { port_name } => Some((port_name, board)),
            StripTransport::Wled { .. } => None,
        }
    };
    rows.into_iter().flatten().filter_map(of_row).collect()
}

/// Kept beside the port, so it goes with that.
pub fn allow_board(state: &mut Map<String, Value>, id: &str, board: Value) {
    edit_strip(state, id, |stored| {
        let transport = stored.get_mut("transport").and_then(Value::as_object_mut);
        if let Some(transport) = transport {
            transport.insert("allowedBoard".into(), board);
        }
    });
}

/// Writes the own switch of each strip named, and so a list of strips into a file that has none yet.
pub fn set_enabled<'i>(
    state: &mut Map<String, Value>,
    switches: impl IntoIterator<Item = (&'i str, bool)>,
) {
    let mut rows = rows_to_edit(state);
    for (id, enabled) in switches {
        let row = rows.iter_mut().find(|row| is_strip(row, id));
        if let Some(row) = row.and_then(Value::as_object_mut) {
            row.insert("enabled".into(), Value::Bool(enabled));
        }
    }
    state.insert("ledStrips".into(), Value::Array(rows));
}

fn transport_from_stored(value: &Value) -> Option<StripTransport> {
    let transport = value.as_object()?;
    match transport.get("kind").and_then(Value::as_str)? {
        "serial" => Some(StripTransport::Serial {
            port_name: transport
                .get("portName")
                .and_then(Value::as_str)?
                .to_owned(),
        }),
        "wled" => transport
            .get("sink")
            .filter(|sink| sink.is_object())
            .map(|sink| StripTransport::Wled { sink: sink.clone() }),
        _ => None,
    }
}

fn text(value: Option<&Value>) -> Option<&str> {
    Some(value?.as_str()?.trim()).filter(|text| !text.is_empty())
}

/// Whether the saved outputs let the strips light. In a file with no `ledStrips` a list that names
/// nothing it could light is no choice: up to schema 6 the app wrote `[]` and `["hue"]` by itself after
/// a refused port. From `ledStrips` on it is the user's. Whoever has no strip and turns the rest off has such a
/// file too. There is no strip in it to be on, and one that is added is switched on by that.
pub fn strips_chosen(state: &Map<String, Value>) -> bool {
    let Some(targets) = state.get("lastOutputTargets").and_then(Value::as_array) else {
        return true;
    };
    let names = |target: &str| targets.iter().any(|name| name.as_str() == Some(target));
    if names("usb") {
        return true;
    }
    if present(state, "ledStrips").is_some() {
        return false;
    }
    let bridge = state.get("lastHueBridge").and_then(|hue| hue.get("ip"));
    let hue_could_run = text(bridge).is_some() && text(state.get("lastHueAreaId")).is_some();
    !(names("hue") && hue_could_run)
}

impl LedStrip {
    /// It is behind a port or a device this build knows. One that is not is a layout that waits for one,
    /// or a newer build's, and has no switch here.
    pub fn has_device(&self) -> bool {
        match &self.transport {
            Some(StripTransport::Serial { .. }) => true,
            Some(StripTransport::Wled { sink }) => text(sink.get("ip")).is_some(),
            None => false,
        }
    }
}

/// The strips that are on, in the order they are saved. No mode writes another one, and a launch and a
/// replug connect no other.
pub fn strips_on(state: &Map<String, Value>) -> Vec<LedStrip> {
    if !strips_chosen(state) {
        return Vec::new();
    }
    let strips = strips_of(state).into_iter();
    strips
        .filter(|strip| strip.enabled && strip.has_device())
        .collect()
}

/// The strip a setting with no strip named applies to: the first one that is on by itself, else the first.
/// With every strip off the preview still draws its band, and LED Setup still opens on a layout. One whose
/// device a later build added is none: this build cannot light it. `primaryStripRow` picks the same one.
pub fn primary_strip(state: &Map<String, Value>) -> Option<LedStrip> {
    let mut strips = strips_with_unknown_kinds(state);
    let at = primary_place(&strips)?;
    Some(strips.swap_remove(at).strip)
}

fn primary_place(strips: &[SavedStrip]) -> Option<usize> {
    let known = || strips.iter().filter(|saved| saved.unknown_kind.is_none());
    let primary = known()
        .find(|saved| saved.strip.enabled)
        .or(known().next())?;
    strips.iter().position(|saved| std::ptr::eq(saved, primary))
}

/// Saves the LED count the WLED device at `ip` reports. True when that changed the state.
pub fn set_wled_led_count(state: &mut Map<String, Value>, ip: &str, led_count: u16) -> bool {
    let update = |sink: &mut Value| {
        let here = sink.get("ip").and_then(Value::as_str).map(str::trim) == Some(ip.trim());
        match sink.as_object_mut() {
            Some(sink) if here && sink.get("ledCount") != Some(&json!(led_count)) => {
                sink.insert("ledCount".into(), json!(led_count));
                true
            }
            _ => false,
        }
    };
    match state.get_mut("ledStrips").filter(|rows| !rows.is_null()) {
        Some(rows) => {
            rows.as_array_mut()
                .into_iter()
                .flatten()
                .filter_map(|row| row.get_mut("transport")?.get_mut("sink"))
                .map(update)
                // Every row, not up to the first: the device can be on more than one.
                .filter(|changed| *changed)
                .count()
                > 0
        }
        None => state.get_mut("lastWledSink").is_some_and(update),
    }
}

/// A strip as the frontend's migration writes it, so a list Rust stores first
/// reads the same to both sides.
pub fn strip_json(strip: &LedStrip) -> Value {
    let mut out = Map::new();
    out.insert("id".into(), Value::from(strip.id.clone()));
    if let Some(name) = &strip.name {
        out.insert("name".into(), Value::from(name.clone()));
    }
    out.insert("enabled".into(), Value::from(strip.enabled));
    out.insert(
        "transport".into(),
        match &strip.transport {
            Some(StripTransport::Serial { port_name }) => {
                json!({ "kind": "serial", "portName": port_name })
            }
            Some(StripTransport::Wled { sink }) => json!({ "kind": "wled", "sink": sink }),
            None => Value::Null,
        },
    );
    let mut hardware = Map::new();
    for (key, value) in [
        ("firmwareProfile", &strip.hardware.firmware_profile),
        ("chipType", &strip.hardware.chip_type),
        ("colorOrder", &strip.hardware.color_order),
        ("serialBaud", &strip.hardware.serial_baud),
        ("whiteTone", &strip.hardware.white_tone),
    ] {
        if let Some(value) = value {
            hardware.insert(key.into(), value.clone());
        }
    }
    out.insert("hardware".into(), Value::Object(hardware));
    if let Some(layout) = &strip.layout {
        out.insert("layout".into(), layout.clone());
    }
    if let Some(tape) = &strip.tape {
        out.insert("tape".into(), tape.clone());
    }
    if let Some(correction) = &strip.color_correction {
        out.insert("colorCorrection".into(), correction.clone());
    }
    Value::Object(out)
}

/// What a write changed on the primary strip, named by the single-output keys
/// the running mode's refresh already understands: a layout-only save still
/// takes the calibration fast path. Both sides are read by the same rule, so a
/// change of which strip is primary shows as the fields that differ.
pub fn primary_strip_changes(
    before: &Map<String, Value>,
    after: &Map<String, Value>,
) -> Vec<&'static str> {
    let before = primary_strip(before);
    let after = primary_strip(after);
    let fields = |strip: &Option<LedStrip>| {
        strip
            .as_ref()
            .map(|strip| {
                [
                    strip.layout.clone(),
                    strip.hardware.firmware_profile.clone(),
                    strip.hardware.chip_type.clone(),
                    strip.hardware.color_order.clone(),
                ]
            })
            .unwrap_or_default()
    };
    let keys = [
        "ledCalibration",
        "firmwareProfile",
        "selectedChipType",
        "ledColorOrder",
    ];
    let hardware = |strip: &Option<LedStrip>| {
        strip.as_ref().map(|strip| {
            (
                strip.hardware.serial_baud.clone(),
                strip.hardware.white_tone.clone(),
                tape_of(strip).light_part(),
            )
        })
    };
    keys.into_iter()
        .zip(fields(&before).into_iter().zip(fields(&after)))
        .filter(|(_, (was, now))| was != now)
        .map(|(key, _)| key)
        .chain(
            (hardware(&before).unwrap_or_default() != hardware(&after).unwrap_or_default())
                .then_some(PRIMARY_HARDWARE_CHANGED),
        )
        .collect()
}

/// Not a saved key: what a strips write is named by when the primary strip's speed, white tone or
/// tape changed, which no single-output key ever held.
pub const PRIMARY_HARDWARE_CHANGED: &str = "ledStrips:hardware";

/// Not a saved key: what a strips write is named by when a strip other than the
/// primary changed in a way the running mode reads.
pub const OTHER_STRIPS_CHANGED: &str = "ledStrips:others";

/// Whether a write changed a strip other than the primary: its switch, layout,
/// hardware or tape, or which strips those are, or the primary's own switch, which no
/// single-output key says. Its transport and name are left out,
/// as they are for the primary.
pub fn other_strips_changed(before: &Map<String, Value>, after: &Map<String, Value>) -> bool {
    let others = |state: &Map<String, Value>| {
        let mut strips = strips_with_unknown_kinds(state);
        let primary = primary_place(&strips).map(|at| strips.remove(at).strip);
        let mut strips: Vec<LedStrip> = strips.into_iter().map(|saved| saved.strip).collect();
        for strip in &mut strips {
            strip.name = None;
            strip.transport = None;
            strip.color_correction = None;
        }
        let tapes: Vec<StripTape> = strips
            .iter_mut()
            .map(|strip| {
                let tape = tape_of(strip).light_part();
                strip.tape = None;
                tape
            })
            .collect();
        (primary.is_some_and(|strip| strip.enabled), strips, tapes)
    };
    others(before) != others(after)
}

#[cfg(test)]
mod tests {
    use super::{new_strip_id, primary_strip, strip_json, strips_from_legacy, StripTransport};
    use serde_json::{json, Value};

    const FIXTURE: &str = include_str!(
        "../../../src/features/strips/model/__tests__/fixtures/legacyStrips.parity.json"
    );

    /// A strip that was forgotten leaves its colours in the painting and in the scenes that have them.
    #[test]
    fn a_new_strip_takes_no_id_that_something_is_painted_under() {
        let painted = |id: &str| json!({ "solid": { "painted": { id: [] } } });
        let state = json!({
            "ledStrips": [{ "id": "strip-1" }],
            "lightingMode": painted("strip-2"),
            "scenes": [{ "id": "a", "kind": "effect" }, painted("strip-3")],
        });
        assert_eq!(new_strip_id(state.as_object().unwrap(), None), "strip-4");
        // The first strip borrows a drawing, and on its old port its colours too.
        let drawn = json!({
            "ledStrips": [],
            "roomMap": { "usbStrips": [{ "stripId": "strip-1", "portName": "COM3" }] },
            "scenes": [painted("strip-1")],
        });
        let drawn = drawn.as_object().unwrap();
        assert_eq!(new_strip_id(drawn, Some("COM3")), "strip-1");
        assert_eq!(new_strip_id(drawn, Some("COM4")), "strip-2");
        let bare = json!({ "ledStrips": [{ "id": "strip-1" }], "scenes": "odd" });
        assert_eq!(new_strip_id(bare.as_object().unwrap(), None), "strip-2");
    }

    #[test]
    fn derives_the_same_strips_as_the_frontend() {
        let fixture: Value = serde_json::from_str(FIXTURE).expect("fixture parses");
        for case in fixture["cases"].as_array().expect("cases") {
            let state = case["state"].as_object().expect("state is an object");
            let derived: Vec<Value> = strips_from_legacy(state).iter().map(strip_json).collect();
            assert_eq!(
                Value::Array(derived),
                case["strips"],
                "case: {}",
                case["name"]
            );
        }
    }

    const STORED_FIXTURE: &str = include_str!(
        "../../../src/features/strips/model/__tests__/fixtures/storedStrips.parity.json"
    );

    #[test]
    fn reads_stored_strips_as_the_frontend_does() {
        let fixture: Value = serde_json::from_str(STORED_FIXTURE).expect("fixture parses");
        for case in fixture["cases"].as_array().expect("cases") {
            let derived: Vec<Value> = super::strips_from_stored(&case["stored"])
                .iter()
                .map(strip_json)
                .collect();
            assert_eq!(
                Value::Array(derived),
                case["strips"],
                "case: {}",
                case["name"]
            );
        }
    }

    #[test]
    fn a_yes_counts_in_a_row_that_is_read_as_a_strip_on_a_port_alone() {
        let on = |transport: Value| json!({ "id": "a", "transport": transport, "hardware": {} });
        let cable = json!({ "kind": "serial", "portName": "COM3", "allowedBoard": 1 });
        let mut nameless = on(cable.clone());
        nameless.as_object_mut().unwrap().remove("id");
        let mut later = cable.clone();
        later["kind"] = json!("later");
        let state = json!({ "ledStrips": [
            on(cable), nameless, on(later),
            on(json!({ "kind": "serial", "portName": 3, "allowedBoard": 1 })),
            on(json!({ "kind": "wled", "sink": {}, "portName": "COM4", "allowedBoard": 1 })),
            7,
        ] });
        let allowed = super::allowed_boards(state.as_object().unwrap());
        assert_eq!(allowed, [("COM3".to_string(), json!(1))]);
    }

    #[test]
    fn stored_strips_win_over_the_legacy_keys() {
        let state = json!({
            "lastSuccessfulPort": "COM3",
            "ledStrips": [{ "id": "a", "enabled": true, "transport": null, "hardware": {} }]
        });
        let strips = super::strips_of(state.as_object().unwrap());
        assert_eq!(strips.len(), 1);
        assert_eq!(strips[0].transport, None);
        let null = json!({ "lastSuccessfulPort": "COM3", "ledStrips": null });
        assert!(matches!(
            super::strips_of(null.as_object().unwrap())[0].transport,
            Some(StripTransport::Serial { .. })
        ));
    }

    fn wled(ip: &str) -> Value {
        json!({ "ip": ip, "port": 21324, "ledCount": 60, "protocol": "drgb" })
    }

    #[test]
    fn a_reported_led_count_is_saved_on_the_device_it_came_from() {
        let mut state = json!({
            "ledStrips": [
                { "id": "s1", "transport": { "kind": "serial", "portName": "COM3" } },
                { "id": "s2", "future": 1, "transport": { "kind": "wled", "sink": wled("10.0.0.5") } }
            ]
        });
        let map = state.as_object_mut().unwrap();
        assert!(!super::set_wled_led_count(map, "10.0.0.6", 48));
        assert!(super::set_wled_led_count(map, "10.0.0.5", 48));
        assert!(!super::set_wled_led_count(map, "10.0.0.5", 48));
        assert_eq!(
            map["ledStrips"][1]["transport"]["sink"]["ledCount"],
            json!(48)
        );
        assert_eq!(map["ledStrips"][1]["future"], json!(1));

        // A file from before the strips were stored.
        let mut legacy = json!({ "lastWledSink": wled("10.0.0.5") });
        let map = legacy.as_object_mut().unwrap();
        assert!(super::set_wled_led_count(map, "10.0.0.5", 48));
        assert_eq!(map["lastWledSink"]["ledCount"], json!(48));
        assert!(map.get("ledStrips").is_none());
    }

    #[test]
    fn another_strips_change_is_told_from_the_primarys() {
        let state = |primary: Value, other: Value| {
            let state = json!({ "ledStrips": [primary, other] });
            state.as_object().unwrap().clone()
        };
        let row = |id: &str, enabled: bool, leds: u32| {
            json!({ "id": id, "enabled": enabled, "transport": null, "hardware": {},
                    "layout": { "totalLeds": leds } })
        };
        let before = state(row("a", true, 60), row("b", true, 20));
        let changed = |after| super::other_strips_changed(&before, &after);

        assert!(!changed(state(row("a", true, 61), row("b", true, 20))));
        assert!(changed(state(row("a", true, 60), row("b", true, 21))));
        assert!(changed(state(row("a", true, 60), row("b", false, 20))));
        // The other strip becomes the primary.
        assert!(changed(state(row("a", false, 60), row("b", true, 20))));

        let mut moved = row("b", true, 20);
        moved["name"] = json!("Shelf");
        moved["transport"] = json!({ "kind": "serial", "portName": "COM9" });
        assert!(!changed(state(row("a", true, 60), moved)));
    }

    /// A place in any room names its strip by the id, so one that is forgotten leaves its id to nobody.
    #[test]
    fn a_new_strip_takes_no_id_that_a_place_in_a_room_names() {
        let room =
            |id: &str| json!({ "usbStrips": [{ "stripId": format!("usb-{id}"), "lightId": id }] });
        let state = json!({
            "ledStrips": [],
            "roomMap": { "usbStrips": [{ "stripId": "usb-1", "lightId": "strip-1", "portName": "COM3" }] },
            "roomLayouts": { "rooms": [{ "id": "a" }, { "id": "b", "config": room("strip-2") }] },
            "roomCopies": {
                "changed": [{ "roomId": "b", "config": room("strip-3") }],
                "removed": [{ "config": room("strip-4"), "before": { "config": room("strip-5") } }],
            },
        });
        let state = state.as_object().unwrap();
        assert_eq!(super::new_strip_id(state, Some("COM4")), "strip-6");
        assert_eq!(super::new_strip_id(state, None), "strip-6");
        // Back on its port it is the one that was there.
        assert_eq!(super::new_strip_id(state, Some("COM3")), "strip-1");
        // One that names no strip lends the first its own id, as ever.
        let drawn =
            json!({ "roomMap": { "usbStrips": [{ "stripId": "drawn" }] }, "roomLayouts": 3 });
        assert_eq!(
            super::new_strip_id(drawn.as_object().unwrap(), None),
            "drawn"
        );
    }

    /// Neither ever had a single-output key, so a change of either has a name of its own.
    #[test]
    fn a_changed_speed_or_white_tone_is_named_for_the_strip_it_is_on() {
        let state = |primary: Value, other: Value| {
            let row = |id: &str, hardware: Value| json!({ "id": id, "enabled": true, "transport": null, "hardware": hardware });
            json!({ "ledStrips": [row("a", primary), row("b", other)] })
                .as_object()
                .unwrap()
                .clone()
        };
        let before = state(json!({}), json!({}));
        for changed in [
            json!({ "serialBaud": 500_000 }),
            json!({ "whiteTone": "warm" }),
            json!({ "serialBaud": 500_000, "whiteTone": "warm" }),
        ] {
            let primary = state(changed.clone(), json!({}));
            assert_eq!(
                super::primary_strip_changes(&before, &primary),
                [super::PRIMARY_HARDWARE_CHANGED]
            );
            assert!(!super::other_strips_changed(&before, &primary));

            let other = state(json!({}), changed);
            assert!(super::primary_strip_changes(&before, &other).is_empty());
            assert!(super::other_strips_changed(&before, &other));
        }
    }

    /// Only what the light is made from is a change of it, and a value nobody can read is none.
    #[test]
    fn a_changed_tape_is_named_for_the_strip_it_is_on() {
        let state = |primary: &Value, other: &Value| {
            let row = |id: &str, tape: &Value| json!({ "id": id, "enabled": true, "transport": null, "hardware": {}, "tape": tape });
            json!({ "ledStrips": [row("a", primary), row("b", other)] })
                .as_object()
                .unwrap()
                .clone()
        };
        let long = json!({ "leds": 180 });
        let before = state(&long, &long);
        for (tape, relights) in [
            (json!({ "leds": 170 }), true),
            (json!(null), true),
            (json!({ "leds": "180" }), true),
            (json!({ "leds": 180, "laps": 2 }), true),
            (json!({ "leds": 180, "ledsPerMeter": 60 }), false),
            (json!({ "leds": 180, "laps": 3, "later": [1] }), false),
        ] {
            let primary = state(&tape, &long);
            let named = super::primary_strip_changes(&before, &primary);
            assert_eq!(!named.is_empty(), relights, "{tape}");
            assert!(named
                .iter()
                .all(|key| *key == super::PRIMARY_HARDWARE_CHANGED));
            assert!(!super::other_strips_changed(&before, &primary));

            let other = state(&long, &tape);
            assert!(super::primary_strip_changes(&before, &other).is_empty());
            assert_eq!(
                super::other_strips_changed(&before, &other),
                relights,
                "{tape}"
            );
        }
    }

    #[test]
    fn a_null_key_reads_as_absent() {
        let state = json!({ "lastSuccessfulPort": null, "ledCalibration": null });
        assert!(strips_from_legacy(state.as_object().unwrap()).is_empty());
    }

    #[test]
    fn the_primary_strip_is_the_first_enabled_one() {
        let state = json!({
            "lastSuccessfulPort": "COM3",
            "lastWledSink": { "ip": "10.0.0.5", "port": 4048, "ledCount": 90, "protocol": "ddp" }
        });
        let primary = primary_strip(state.as_object().unwrap());
        assert!(matches!(
            primary.and_then(|strip| strip.transport),
            Some(StripTransport::Serial { port_name }) if port_name == "COM3"
        ));
        assert!(primary_strip(json!({}).as_object().unwrap()).is_none());
    }

    /// Every strip can be switched off, and what is still drawn or set up is one of them. The window picks
    /// the same one (`primaryStripRow`).
    #[test]
    fn with_every_strip_off_the_primary_is_the_first() {
        let state = |on: bool| {
            let row = |id: &str, on: bool| json!({ "id": id, "enabled": on, "transport": null, "hardware": {}, "layout": { "totalLeds": 60 } });
            let state = json!({ "ledStrips": [row("a", false), row("b", on)] });
            state.as_object().unwrap().clone()
        };
        let primary = |state| primary_strip(&state).unwrap().id;
        assert_eq!(primary(state(true)), "b");
        assert_eq!(primary(state(false)), "a");
        // The running mode still has to hear of it.
        assert!(super::other_strips_changed(&state(true), &state(false)));
        let one = |on: bool| {
            let state = json!({ "ledStrips": [{ "id": "a", "enabled": on, "layout": { "totalLeds": 60 } }] });
            state.as_object().unwrap().clone()
        };
        assert!(super::other_strips_changed(&one(true), &one(false)));
    }
}
