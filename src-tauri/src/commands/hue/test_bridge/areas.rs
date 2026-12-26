//! A bridge whose entertainment areas can be made, changed and deleted, as CLIP v2
//! documents it and as `areas/assumptions.rs` takes it to be. A test says what the
//! next write meets: a refusal, half an answer, silence, somebody else.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::{Recorded, Reply, TestBridge};
use crate::test_wait::{Gate, FAR_OFF};

/// What a write meets.
pub(crate) enum Meets {
    /// Done, and answered so.
    Yes,
    /// Not done: the status and the words of a refusal.
    No(u16, &'static str),
    /// Answered as done, and not done.
    EmptyYes,
    /// Answered 207 with an error, and done as far as this makes of the area.
    InPart(fn(&mut Value)),
    /// No answer. Done all the same, or not.
    Silence { done: bool },
    /// The same, with the line held for as long as the caller waits by its own clock. Done.
    Stalls,
    /// Done, and then somebody else has the bridge before it is read again.
    Then(SomebodyElse),
}

type SomebodyElse = Box<dyn FnOnce(&mut Vec<Value>) + Send>;

#[derive(Default)]
struct State {
    areas: Vec<Value>,
    entertainment: Vec<Value>,
    lights: Vec<Value>,
    devices: Vec<Value>,
    rooms: Vec<Value>,
    made: usize,
    writes: VecDeque<Meets>,
    /// Reads of the list of areas that are not answered from here on.
    deaf_after_write: bool,
    is_deaf: bool,
    /// Every list comes empty, with an error beside it.
    is_troubled: bool,
    /// Held before answering any read.
    reads_behind: Option<Gate>,
}

pub(crate) struct AreaBridge {
    pub(crate) bridge: TestBridge,
    state: Arc<Mutex<State>>,
}

/// A lamp as the household has it.
pub(crate) struct Lamp {
    pub(crate) id: &'static str,
    pub(crate) name: &'static str,
    pub(crate) archetype: &'static str,
    pub(crate) room: Option<&'static str>,
    pub(crate) segments: u64,
    pub(crate) can_join: bool,
}

impl Lamp {
    pub(crate) fn new(id: &'static str, name: &'static str, archetype: &'static str) -> Self {
        Self {
            id,
            name,
            archetype,
            room: None,
            segments: 1,
            can_join: true,
        }
    }

    pub(crate) fn in_room(self, room: &'static str) -> Self {
        Self {
            room: Some(room),
            ..self
        }
    }

    pub(crate) fn long(self) -> Self {
        Self {
            segments: 5,
            ..self
        }
    }

    pub(crate) fn that_cannot_join(self) -> Self {
        Self {
            can_join: false,
            ..self
        }
    }
}

/// One light of an area: its service, `ent-<lamp>`, and its points.
pub(crate) fn held(lamp: &str, points: &[[f64; 3]]) -> Value {
    let points: Vec<Value> = points
        .iter()
        .map(|[x, y, z]| json!({ "x": x, "y": y, "z": z }))
        .collect();
    json!({
        "service": { "rid": format!("ent-{lamp}"), "rtype": "entertainment" },
        "position": points[0],
        "positions": points,
        "equalization_factor": 1.0,
    })
}

pub(crate) fn area(id: &str, name: &str, lights: Vec<Value>) -> Value {
    let mut area = json!({
        "id": id,
        "type": "entertainment_configuration",
        "metadata": { "name": name },
        "configuration_type": "screen",
        "status": "inactive",
        "stream_proxy": { "mode": "auto", "node": { "rid": "ent-relay", "rtype": "entertainment" } },
        "locations": { "service_locations": lights },
    });
    number_channels(&mut area);
    area
}

/// The bridge numbers its channels from 0 whenever the lights change: one for a
/// light with one point, three between the ends of one with two.
fn number_channels(area: &mut Value) {
    let lights = area["locations"]["service_locations"].clone();
    let mut channels = Vec::new();
    for light in lights.as_array().into_iter().flatten() {
        let points = light["positions"].as_array().cloned().unwrap_or_default();
        let segments = if points.len() > 1 { 3 } else { 1 };
        for segment in 0..segments {
            let along = |axis: &str| {
                let of = |at: usize| points[at][axis].as_f64().unwrap_or(0.0);
                let part = if segments > 1 {
                    segment as f64 / 2.0
                } else {
                    0.0
                };
                of(0) + (of(points.len() - 1) - of(0)) * part
            };
            channels.push(json!({
                "channel_id": channels.len(),
                "position": { "x": along("x"), "y": along("y"), "z": along("z") },
                "members": [{ "service": light["service"], "index": segment }],
            }));
        }
    }
    area["channels"] = json!(channels);
}

impl AreaBridge {
    pub(crate) fn start(lamps: Vec<Lamp>, areas: Vec<Value>) -> Self {
        let mut state = State {
            areas,
            ..State::default()
        };
        for lamp in &lamps {
            state.entertainment.push(json!({
                "id": format!("ent-{}", lamp.id),
                "owner": { "rid": format!("dev-{}", lamp.id), "rtype": "device" },
                "renderer": lamp.can_join,
                "renderer_reference": { "rid": lamp.id, "rtype": "light" },
                "equalizer": true,
                "max_streams": 1,
                "segments": { "configurable": false, "max_segments": lamp.segments },
            }));
            let words = json!({ "name": lamp.name, "archetype": lamp.archetype });
            state.lights.push(json!({
                "id": lamp.id,
                "owner": { "rid": format!("dev-{}", lamp.id), "rtype": "device" },
                "metadata": words,
            }));
            state
                .devices
                .push(json!({ "id": format!("dev-{}", lamp.id), "metadata": words }));
            let Some(room) = lamp.room else { continue };
            let device = json!({ "rid": format!("dev-{}", lamp.id), "rtype": "device" });
            let id = format!("room-{room}");
            match state
                .rooms
                .iter_mut()
                .find(|known| known["id"] == json!(id))
            {
                Some(known) => known["children"].as_array_mut().unwrap().push(device),
                None => state
                    .rooms
                    .push(json!({ "id": id, "metadata": { "name": room }, "children": [device] })),
            }
        }
        let state = Arc::new(Mutex::new(state));
        let answering = Arc::clone(&state);
        let bridge =
            TestBridge::start(move |method, path, body| answer(&answering, method, path, body));
        Self { bridge, state }
    }

    /// What the next writes meet, in order; those after them meet nothing.
    pub(crate) fn next_writes(&self, meets: Vec<Meets>) {
        self.state.lock().unwrap().writes = meets.into();
    }

    /// From the next write on, nothing is answered but that write.
    pub(crate) fn goes_deaf_after_the_next_write(&self) {
        self.state.lock().unwrap().deaf_after_write = true;
    }

    /// No read is answered until the gate opens.
    pub(crate) fn hold_reads(&self) -> Gate {
        let gate = Gate::default();
        self.state.lock().unwrap().reads_behind = Some(gate.clone());
        gate
    }

    /// It answers again.
    pub(crate) fn hears_again(&self) {
        let mut state = self.state.lock().unwrap();
        state.deaf_after_write = false;
        state.is_deaf = false;
    }

    pub(crate) fn is_troubled(&self, is_troubled: bool) {
        self.state.lock().unwrap().is_troubled = is_troubled;
    }

    /// Somebody else changes something on the bridge.
    pub(crate) fn behind_our_back(&self, change: impl FnOnce(&mut Vec<Value>)) {
        let mut state = self.state.lock().unwrap();
        change(&mut state.areas);
        state.areas.iter_mut().for_each(number_channels);
    }

    pub(crate) fn areas(&self) -> Vec<Value> {
        self.state.lock().unwrap().areas.clone()
    }

    pub(crate) fn area(&self, id: &str) -> Value {
        let areas = self.areas();
        let found = areas.into_iter().find(|area| area["id"] == json!(id));
        found.unwrap_or(Value::Null)
    }

    /// Every write that arrived, as method, last part of the path, and body.
    pub(crate) fn writes(&self) -> Vec<(String, String, Value)> {
        let is_write = |seen: &Recorded| seen.method != "GET";
        let last = |path: &str| path.rsplit('/').next().unwrap_or_default().to_string();
        self.bridge
            .requests()
            .iter()
            .filter(|seen| is_write(seen))
            .map(|seen| (seen.method.clone(), last(&seen.path), seen.json()))
            .collect()
    }
}

fn refused(status: u16, words: &str) -> Reply {
    Reply::json(
        status,
        json!({ "data": [], "errors": [{ "description": words }] }),
    )
}

fn answer(state: &Mutex<State>, method: &str, path: &str, body: &str) -> Reply {
    let behind = state.lock().unwrap().reads_behind.clone();
    if let Some(gate) = behind.filter(|_| method == "GET") {
        gate.pass();
    }
    let mut state = state.lock().unwrap();
    let rest = path.strip_prefix("/clip/v2/resource/").unwrap_or_default();
    let (rtype, id) = rest.split_once('/').unwrap_or((rest, ""));
    if method == "GET" {
        if state.is_deaf {
            return refused(200, "too late").never();
        }
        if state.is_troubled {
            return refused(200, "internal error");
        }
        let list = match rtype {
            "entertainment_configuration" => &state.areas,
            "entertainment" => &state.entertainment,
            "light" => &state.lights,
            "device" => &state.devices,
            "room" => &state.rooms,
            _ => return refused(404, "not found"),
        };
        return Reply::json(200, json!({ "errors": [], "data": list }));
    }
    if rtype != "entertainment_configuration" {
        return refused(405, "no such write");
    }
    state.is_deaf = state.deaf_after_write;
    let meets = state.writes.pop_front().unwrap_or(Meets::Yes);
    let body: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let mut now = state.areas.clone();
    let id = match write(&mut now, state.made, method, id, &body) {
        Ok(id) => id,
        // What the bridge would not take from anybody.
        Err((status, words)) => return refused(status, words),
    };
    let took = Reply::json(
        200,
        json!({ "data": [{ "rid": id, "rtype": "entertainment_configuration" }], "errors": [] }),
    );
    let is_done = !matches!(
        meets,
        Meets::No(..) | Meets::EmptyYes | Meets::Silence { done: false }
    );
    if is_done {
        state.made += usize::from(method == "POST");
        state.areas = now;
    }
    match meets {
        Meets::Yes => took,
        Meets::No(status, words) => refused(status, words),
        Meets::EmptyYes => took,
        Meets::Silence { .. } => took.never(),
        Meets::Stalls => took.after(FAR_OFF),
        Meets::InPart(but) => {
            if let Some(area) = state.areas.iter_mut().find(|area| area["id"] == json!(id)) {
                but(area);
                number_channels(area);
            }
            Reply::json(
                207,
                json!({
                    "data": [{ "rid": id, "rtype": "entertainment_configuration" }],
                    "errors": [{ "description": "partly done" }],
                }),
            )
        }
        Meets::Then(change) => {
            change(&mut state.areas);
            state.areas.iter_mut().for_each(number_channels);
            took
        }
    }
}

/// Five decimals, the rest cut off, as a real bridge was seen to keep them.
fn cut(lights: &Value) -> Value {
    let mut lights = lights.clone();
    for light in lights.as_array_mut().into_iter().flatten() {
        let points = light["positions"].as_array_mut();
        for point in points.into_iter().flatten() {
            for axis in ["x", "y", "z"] {
                let at = point[axis].as_f64().unwrap_or(0.0);
                point[axis] = json!((at * 100_000.0).trunc() / 100_000.0);
            }
        }
    }
    lights
}

/// The write as the bridge does it, on a copy. The error is its own refusal.
fn write(
    areas: &mut Vec<Value>,
    made: usize,
    method: &str,
    id: &str,
    body: &Value,
) -> Result<String, (u16, &'static str)> {
    if body.get("channels").is_some() {
        return Err((
            400,
            "Property [channels] cannot be specified for this request type",
        ));
    }
    let name = body.pointer("/metadata/name").and_then(Value::as_str);
    if name.is_some_and(|name| !(1..=32).contains(&name.chars().count())) {
        return Err((400, "invalid length for name"));
    }
    let lights = body.pointer("/locations/service_locations");
    let points = lights.and_then(Value::as_array).into_iter().flatten();
    let points = points.filter_map(|light| light["positions"].as_array());
    let is_outside = |point: &Value| {
        ["x", "y", "z"].iter().any(|axis| {
            let at = point[*axis].as_f64();
            at.is_none_or(|at| at.abs() > 1.0)
        })
    };
    if points
        .clone()
        .any(|p| !(1..=2).contains(&p.len()) || p.iter().any(is_outside))
    {
        return Err((400, "invalid position"));
    }
    if method == "POST" {
        let (Some(name), Some(lights)) = (name, lights) else {
            return Err((400, "name and locations are required"));
        };
        if lights
            .as_array()
            .into_iter()
            .flatten()
            .any(|light| light.get("equalization_factor").is_some())
        {
            return Err((
                400,
                "Property [equalization_factor] cannot be specified for this request type",
            ));
        }
        let id = format!("made-{}", made + 1);
        let mut entries = cut(lights).as_array().cloned().unwrap_or_default();
        for entry in &mut entries {
            entry["position"] = entry["positions"][0].clone();
            entry["equalization_factor"] = json!(1.0);
        }
        let mut new = area(&id, name, entries);
        new["configuration_type"] = body["configuration_type"].clone();
        if let Some(relay) = body.get("stream_proxy") {
            new["stream_proxy"] = relay.clone();
        }
        areas.push(new);
        return Ok(id);
    }
    let Some(at) = areas.iter().position(|area| area["id"] == json!(id)) else {
        return Err((404, "not found"));
    };
    if method == "DELETE" {
        areas.remove(at);
        return Ok(id.to_string());
    }
    let changed = &mut areas[at];
    if let Some(name) = name {
        changed["metadata"]["name"] = json!(name);
    }
    if let Some(lights) = lights {
        changed["locations"]["service_locations"] = cut(lights);
        number_channels(changed);
    }
    Ok(id.to_string())
}
