//! What a change makes of an area, and what of it has landed.

use serde_json::{json, Value};

use super::super::transport::is_safe_resource_id;
use super::assumptions::{KEPT_WITHIN, NAME_MAX_CHARS, NEW_AREA_KIND};
use super::clip::{Area, Held};
use super::place::moved_to;
use super::wire::{HueAreaChange, HueAreaDraft, HueAreaPart, HueAreaPlacedLight, HueAreaPoint};

/// An area as it is to be. The error of what makes one names the field.
#[derive(Clone, Debug)]
pub(super) struct Wanted {
    pub name: String,
    pub kind: String,
    pub lights: Vec<Held>,
    pub chosen_relay: Option<Value>,
    pub relay_lamp: Option<String>,
}

/// What the bridge has of a change, held against what it had before.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Trace {
    /// Some of it is as it was asked for.
    pub is_ours: bool,
    /// Some of it is neither that nor as before: somebody else was at it.
    pub is_foreign: bool,
}

impl Trace {
    fn mark(&mut self, is_as_before: bool, is_as_asked: bool) {
        self.is_ours |= is_as_asked && !is_as_before;
        self.is_foreign |= !is_as_asked && !is_as_before;
    }
}

fn checked_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    let length = name.chars().count();
    if (1..=NAME_MAX_CHARS).contains(&length) {
        Ok(name.to_string())
    } else {
        Err("name".to_string())
    }
}

fn is_a_place(points: &[HueAreaPoint]) -> bool {
    let inside = |at: f64| at.is_finite() && (-1.0..=1.0).contains(&at);
    let is_in_the_room = |p: &HueAreaPoint| inside(p.x) && inside(p.y) && inside(p.z);
    matches!(points.len(), 1 | 2) && points.iter().all(is_in_the_room)
}

/// `field` names the list for the refusal.
fn held(light: &HueAreaPlacedLight, field: &str) -> Result<Held, String> {
    if !is_safe_resource_id(&light.service_id) {
        return Err(format!("{field}.serviceId"));
    }
    if !is_a_place(&light.points) {
        return Err(format!("{field}.points"));
    }
    let points = match light.spot {
        Some(spot) => moved_to(&light.points, spot),
        None => light.points.clone(),
    };
    Ok(Held::new(&light.service_id, points))
}

/// Two entries of one light would be two places for it.
fn each_once(lights: &[Held]) -> bool {
    lights.iter().enumerate().all(|(at, light)| {
        lights[..at]
            .iter()
            .all(|other| other.service_id != light.service_id)
    })
}

impl Wanted {
    pub(super) fn new_area(draft: &HueAreaDraft) -> Result<Self, String> {
        let lights = draft.lights.iter().map(|light| held(light, "lights"));
        let lights = lights.collect::<Result<Vec<_>, _>>()?;
        if lights.is_empty() || !each_once(&lights) {
            return Err("lights".to_string());
        }
        Ok(Self {
            name: checked_name(&draft.name)?,
            kind: NEW_AREA_KIND.to_string(),
            lights,
            chosen_relay: None,
            relay_lamp: None,
        })
    }

    pub(super) fn like(area: &Area) -> Self {
        Self {
            name: area.name.clone(),
            kind: area.kind.clone(),
            lights: area.lights.clone(),
            chosen_relay: area.chosen_relay.clone(),
            relay_lamp: area.relay_lamp.clone(),
        }
    }

    /// `before` again, for an area that is as `now`: only the name, the lights and
    /// their places go back, and what else the bridge holds of a light stays.
    pub(super) fn back_to(before: &Area, now: &Area) -> Self {
        Self::like(before).over(now)
    }

    /// The same, with what else the bridge now holds of each light.
    pub(super) fn over(mut self, now: &Area) -> Self {
        for light in &mut self.lights {
            if let Some(there) = now.light(&light.service_id) {
                light.entry = there.entry.clone();
            }
        }
        self
    }

    pub(super) fn after(area: &Area, change: &HueAreaChange) -> Result<Self, String> {
        let mut wanted = Self::like(area);
        if let Some(name) = &change.name {
            wanted.name = checked_name(name)?;
        }
        for service_id in &change.removed {
            let before = wanted.lights.len();
            wanted.lights.retain(|l| &l.service_id != service_id);
            if wanted.lights.len() == before {
                return Err("removed".to_string());
            }
        }
        for step in &change.moved {
            let light = wanted
                .lights
                .iter_mut()
                .find(|light| light.service_id == step.service_id && !light.points.is_empty());
            let light = light.ok_or("moved")?;
            light.points = moved_to(&light.points, step.spot);
        }
        for light in &change.added {
            wanted.lights.push(held(light, "added")?);
        }
        if !each_once(&wanted.lights) {
            return Err("added".to_string());
        }
        if wanted.lights.is_empty() {
            return Err("removed".to_string());
        }
        Ok(wanted)
    }

    /// Of `asked`, what `now` does not have.
    pub(super) fn missing_in(&self, now: &Area, asked: &[HueAreaPart]) -> Vec<HueAreaPart> {
        let is_there = |part: &HueAreaPart| match part {
            HueAreaPart::Name => now.name == self.name,
            HueAreaPart::Lights => {
                now.lights.len() == self.lights.len()
                    && self
                        .lights
                        .iter()
                        .all(|light| now.light(&light.service_id).is_some())
            }
            HueAreaPart::Places => {
                self.of_both(now, |ours, theirs| are_kept(&ours.points, &theirs.points))
            }
            HueAreaPart::Relay => self.relay_lamp.is_none() || now.relay_lamp == self.relay_lamp,
            HueAreaPart::Balance => self.of_both(now, |ours, theirs| {
                let [ours, theirs] = [ours, theirs].map(|light| light.balance().unwrap_or(1.0));
                (ours - theirs).abs() <= KEPT_WITHIN
            }),
        };
        asked
            .iter()
            .filter(|part| !is_there(part))
            .copied()
            .collect()
    }

    /// What `now` has of this change to `before`: of the name, and of the lights with
    /// their places.
    pub(super) fn traces_in(&self, before: &Area, now: &Area) -> (Trace, Trace) {
        let mut name = Trace::default();
        name.mark(now.name == before.name, now.name == self.name);
        let mut lights = Trace::default();
        for light in before.lights.iter().chain(&self.lights).chain(&now.lights) {
            let id = &light.service_id;
            let asked = self.lights.iter().find(|light| light.service_id == *id);
            let there = now.light(id);
            lights.mark(
                stands_alike(there, before.light(id)),
                stands_alike(there, asked),
            );
        }
        (name, lights)
    }

    /// The lights that stand in both; one that is missing is `Lights`' to report.
    fn of_both(&self, now: &Area, is_alike: impl Fn(&Held, &Held) -> bool) -> bool {
        self.lights.iter().all(|ours| {
            now.light(&ours.service_id)
                .is_none_or(|theirs| is_alike(ours, theirs))
        })
    }

    pub(super) fn name_body(&self) -> Value {
        json!({ "metadata": { "name": self.name } })
    }

    /// The bridge takes no less than every light at once.
    pub(super) fn lights_body(&self) -> Value {
        let lights: Vec<Value> = self.lights.iter().map(Held::written).collect();
        json!({ "locations": { "service_locations": lights } })
    }

    pub(super) fn new_body(&self) -> Value {
        // A POST takes a light and its points; what else an entry holds is for a PUT.
        let light =
            |light: &Held| json!({ "service": light.entry["service"], "positions": light.points });
        let lights: Vec<Value> = self.lights.iter().map(light).collect();
        let mut body = json!({
            "type": "entertainment_configuration",
            "metadata": { "name": self.name },
            "configuration_type": self.kind,
            "locations": { "service_locations": lights },
        });
        if let Some(relay) = &self.chosen_relay {
            body["stream_proxy"] = relay.clone();
        }
        body
    }
}

fn are_kept(a: &[HueAreaPoint], b: &[HueAreaPoint]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(a, b)| is_kept(a, b))
}

/// In neither, or in both at the same place.
fn stands_alike(a: Option<&Held>, b: Option<&Held>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => are_kept(&a.points, &b.points),
        (a, b) => a.is_none() && b.is_none(),
    }
}

fn is_kept(a: &HueAreaPoint, b: &HueAreaPoint) -> bool {
    [(a.x, b.x), (a.y, b.y), (a.z, b.z)]
        .iter()
        .all(|(a, b)| (a - b).abs() <= KEPT_WITHIN)
}
