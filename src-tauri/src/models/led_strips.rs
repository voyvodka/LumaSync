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
    pub color_correction: Option<Value>,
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

/// A strip that was taken out, for putting it back as it was.
pub struct RemovedStrip {
    at: usize,
    row: Value,
    /// The strip that was switched on in its place.
    pub stood_in: Option<String>,
}

/// Takes strip `id` out, with its layout, hardware and name. `None` when no strip has that id. A
/// setting with no strip named goes to the first enabled strip, so with none left enabled the first
/// one is.
pub fn remove_strip(state: &mut Map<String, Value>, id: &str) -> Option<RemovedStrip> {
    let mut rows = rows_to_edit(state);
    let at = rows.iter().position(|row| is_strip(row, id))?;
    let row = rows.remove(at);
    let left: Vec<LedStrip> = rows.iter().filter_map(strip_from_row).collect();
    let stood_in = left
        .first()
        .filter(|_| left.iter().all(|strip| !strip.enabled))
        .map(|strip| strip.id.clone());
    if let Some(id) = &stood_in {
        set_enabled(&mut rows, id, true);
    }
    state.insert("ledStrips".into(), Value::Array(rows));
    Some(RemovedStrip { at, row, stood_in })
}

/// Undoes `remove_strip`, unless a strip has that id again.
pub fn put_strip_back(state: &mut Map<String, Value>, removed: RemovedStrip) -> bool {
    let mut rows = rows_to_edit(state);
    let id = removed.row.get("id").and_then(Value::as_str);
    if id.is_none_or(|id| rows.iter().any(|row| is_strip(row, id))) {
        return false;
    }
    if let Some(id) = &removed.stood_in {
        set_enabled(&mut rows, id, false);
    }
    rows.insert(removed.at.min(rows.len()), removed.row);
    state.insert("ledStrips".into(), Value::Array(rows));
    true
}

fn set_enabled(rows: &mut [Value], id: &str, enabled: bool) {
    let row = rows.iter_mut().find(|row| is_strip(row, id));
    if let Some(row) = row.and_then(Value::as_object_mut) {
        row.insert("enabled".into(), Value::Bool(enabled));
    }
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

/// The strips a launch and a replug bring back: those that are on. With none on, as only a file edited by
/// hand or an older build leaves it, there is none the user chose over another, and every one is.
pub fn strips_to_bring_back(strips: Vec<LedStrip>) -> Vec<LedStrip> {
    let any_on = strips.iter().any(|strip| strip.enabled);
    strips
        .into_iter()
        .filter(|strip| strip.enabled || !any_on)
        .collect()
}

/// The strip a setting with no strip named applies to: the first one enabled.
pub fn primary_strip(strips: Vec<LedStrip>) -> Option<LedStrip> {
    strips.into_iter().find(|strip| strip.enabled)
}

/// Drops a saved WLED device from the strips, editing the stored JSON so
/// fields this build does not know survive. The primary strip keeps its
/// layout and hardware with no transport, as removing `lastWledSink` left
/// them; a strip left describing nothing goes, as the legacy derivation gives
/// none. A file never migrated gets `ledStrips` written from the derivation
/// first, the way the frontend's migration would. Returns whether it changed.
pub fn forget_wled_in(state: &mut Map<String, Value>, ip: &str) -> bool {
    let mut rows = rows_to_edit(state);
    let primary = rows.iter().position(|row| {
        row.get("id").is_some_and(Value::is_string)
            && row.get("enabled").and_then(Value::as_bool).unwrap_or(true)
    });
    let is_this_device = |row: &Value| {
        row.get("transport")
            .and_then(transport_from_stored)
            .is_some_and(|transport| match transport {
                StripTransport::Wled { sink } => {
                    sink.get("ip").and_then(Value::as_str).map(str::trim) == Some(ip.trim())
                }
                StripTransport::Serial { .. } => false,
            })
    };
    let mut changed = false;
    let mut index = 0;
    rows.retain_mut(|row| {
        let at = index;
        index += 1;
        if !is_this_device(row) {
            return true;
        }
        changed = true;
        if Some(at) != primary {
            return false;
        }
        if let Some(object) = row.as_object_mut() {
            object.insert("transport".into(), Value::Null);
        }
        describes_something(row)
    });
    if changed || present(state, "ledStrips").is_none() {
        state.insert("ledStrips".into(), Value::Array(rows));
    }
    changed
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

fn describes_something(row: &Value) -> bool {
    row.get("layout").is_some_and(|layout| !layout.is_null())
        || row
            .get("hardware")
            .and_then(Value::as_object)
            .is_some_and(|hardware| hardware.values().any(|value| !value.is_null()))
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
    let before = primary_strip(strips_of(before));
    let after = primary_strip(strips_of(after));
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

/// Not a saved key: what a strips write is named by when the primary strip's speed or white tone
/// changed, which no single-output key ever held.
pub const PRIMARY_HARDWARE_CHANGED: &str = "ledStrips:hardware";

/// Not a saved key: what a strips write is named by when a strip other than the
/// primary changed in a way the running mode reads.
pub const OTHER_STRIPS_CHANGED: &str = "ledStrips:others";

/// Whether a write changed a strip other than the primary: its switch, layout
/// or hardware, or which strips those are. Its transport and name are left out,
/// as they are for the primary.
pub fn other_strips_changed(before: &Map<String, Value>, after: &Map<String, Value>) -> bool {
    let others = |state: &Map<String, Value>| -> Vec<LedStrip> {
        let mut strips = strips_of(state);
        if let Some(primary) = strips.iter().position(|strip| strip.enabled) {
            strips.remove(primary);
        }
        for strip in &mut strips {
            strip.name = None;
            strip.transport = None;
            strip.color_correction = None;
        }
        strips
    };
    others(before) != others(after)
}

#[cfg(test)]
mod tests {
    use super::{primary_strip, strip_json, strips_from_legacy, StripTransport};
    use serde_json::{json, Value};

    const FIXTURE: &str = include_str!(
        "../../../src/features/strips/model/__tests__/fixtures/legacyStrips.parity.json"
    );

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
    fn forgetting_a_wled_device_keeps_the_primary_strip_layout() {
        let mut state = json!({
            "ledStrips": [{
                "id": "s1", "enabled": true, "future": 1,
                "transport": { "kind": "wled", "sink": wled("10.0.0.5") },
                "hardware": {}, "layout": { "totalLeds": 60 }
            }]
        });
        let map = state.as_object_mut().unwrap();
        assert!(super::forget_wled_in(map, " 10.0.0.5 "));
        assert_eq!(
            map["ledStrips"],
            json!([{ "id": "s1", "enabled": true, "future": 1, "transport": null,
                     "hardware": {}, "layout": { "totalLeds": 60 } }])
        );
    }

    #[test]
    fn forgetting_drops_a_waiting_strip_and_one_that_describes_nothing() {
        let mut state = json!({
            "ledStrips": [
                { "id": "s1", "enabled": true, "transport": { "kind": "wled", "sink": wled("10.0.0.5") }, "hardware": {} },
                { "id": "s2", "enabled": false, "transport": { "kind": "wled", "sink": wled("10.0.0.6") }, "hardware": {} }
            ]
        });
        let map = state.as_object_mut().unwrap();
        assert!(super::forget_wled_in(map, "10.0.0.6"));
        assert_eq!(map["ledStrips"].as_array().unwrap().len(), 1);
        assert!(super::forget_wled_in(map, "10.0.0.5"));
        assert_eq!(map["ledStrips"], json!([]));
        assert!(!super::forget_wled_in(map, "10.0.0.5"));
    }

    #[test]
    fn forgetting_on_an_unmigrated_file_writes_the_strips_first() {
        let mut state = json!({
            "lastWledSink": wled("10.0.0.5"),
            "ledCalibration": { "totalLeds": 60 }
        });
        let map = state.as_object_mut().unwrap();
        assert!(super::forget_wled_in(map, "10.0.0.5"));
        assert_eq!(
            map["ledStrips"],
            json!([{ "id": "strip-1", "enabled": true, "transport": null,
                     "hardware": {}, "layout": { "totalLeds": 60 } }])
        );
        assert!(
            map.contains_key("lastWledSink"),
            "the legacy keys stay frozen"
        );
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
        let primary = primary_strip(strips_from_legacy(state.as_object().unwrap()));
        assert!(matches!(
            primary.and_then(|strip| strip.transport),
            Some(StripTransport::Serial { port_name }) if port_name == "COM3"
        ));
        assert!(primary_strip(Vec::new()).is_none());
    }
}
