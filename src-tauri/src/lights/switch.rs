//! A light switched on or off, written into the keys the lights are saved in: a strip's own `enabled`, and
//! `lastOutputTargets`. Pure, and all of it goes into one write. docs/architecture/contracts-and-state.md,
//! "Switching a light".

use std::collections::BTreeMap;

use serde_json::{Map, Value};

use super::brand_rows;
use super::saved::{self, Device, Saved, Strip};
use super::wire::{LightBrand, HUE_LIGHT_ID};
use crate::models::led_strips::{
    put_strip_back, remove_strip, set_enabled, strips_chosen, RemovedStrip,
};

/// What one choice says of the lights it names.
pub type LightChoice = BTreeMap<String, bool>;

/// What a write did to the strips.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Switched {
    /// They came on, or were switched on once more: whatever is not there is to be connected.
    pub(crate) on: Vec<Device>,
    /// They went off, or were switched off once more: to be let go of. One that another light which is on
    /// has too is not among them.
    pub(crate) off: Vec<Device>,
}

const TARGETS: &str = "lastOutputTargets";
const STRIPS: &str = "usb";
const HUE: &str = "hue";

/// Runs `edit` on the rows of a file whose lights are on as before it: once there is a list of strips, the
/// saved outputs that let them light by saying nothing would read as a choice against them.
pub(super) fn edit_rows(
    state: &mut Map<String, Value>,
    edit: impl FnOnce(&mut Map<String, Value>),
) {
    let were_chosen = strips_chosen(state);
    edit(state);
    if were_chosen && !strips_chosen(state) {
        let hue = names(state, HUE);
        write_targets(state, true, hue);
    }
}

/// `Err` with the id no light has that this build drives; nothing is changed then. A light without a device has
/// no switch and stays as it is. `offered`: the brands whose lights are driven.
pub(crate) fn switch_lights(
    state: &mut Map<String, Value>,
    choice: &LightChoice,
    offered: &[LightBrand],
) -> Result<Switched, String> {
    let before = saved::read(state);
    if let Some(unknown) = choice.keys().find(|id| !is_light(&before, id, offered)) {
        return Err(unknown.clone());
    }
    let of_brands = |id: &String| before.brands.iter().any(|row| row.id == *id);
    let (brands, choice): (LightChoice, LightChoice) =
        (choice.clone().into_iter()).partition(|(id, _)| of_brands(id));
    brand_rows::switch(state, &brands);
    if choice.is_empty() && !brands.is_empty() {
        // The outputs say nothing of these lights, and the strips keep the switches they have.
        return Ok(Switched::default());
    }
    let choice = &choice;

    let mut on: Vec<bool> = before
        .strips
        .iter()
        .map(|strip| match choice.get(&strip.id) {
            Some(wanted) if has_a_switch(strip) => *wanted,
            _ => strip.on,
        })
        .collect();
    one_wled_at_a_time(&before.strips, choice, &mut on);

    // Every one of them, or a strip that was off with the outputs alone would come on with the first.
    if !before.strips.is_empty() {
        let switches = before.strips.iter().zip(&on);
        let with_a_device = switches.filter(|(strip, _)| strip.device != Device::None);
        set_enabled(
            state,
            with_a_device.map(|(strip, on)| (strip.id.as_str(), *on)),
        );
    }
    let hue = choice
        .get(HUE_LIGHT_ID)
        .copied()
        .unwrap_or_else(|| names(state, HUE));
    write_targets(state, on.contains(&true), hue);

    Ok(changes(&before.strips, &saved::read(state).strips, |id| {
        choice.contains_key(id)
    }))
}

/// The lights that have a switch and can light: what "every light" stands for in a choice.
pub(crate) fn switchable(state: &Map<String, Value>, offered: &[LightBrand]) -> Vec<String> {
    let saved = saved::read(state);
    let strips = saved.strips.iter().filter(|strip| has_a_switch(strip));
    let hue = saved.hue.iter().filter(|hue| hue.has_key && hue.has_area);
    let mut ids: Vec<String> = strips.map(|strip| strip.id.clone()).collect();
    ids.extend(saved.driven_rows(offered).map(|row| row.id.clone()));
    ids.extend(hue.map(|_| HUE_LIGHT_ID.to_string()));
    ids
}

/// `switch_lights` for a choice that was made a while ago: the lights that are gone since are passed over.
pub(crate) fn switch_those_there(
    state: &mut Map<String, Value>,
    choice: &LightChoice,
    offered: &[LightBrand],
) -> Switched {
    let before = saved::read(state);
    let there = choice
        .iter()
        .filter(|(id, _)| is_light(&before, id, offered));
    let left: LightChoice = there.map(|(id, on)| (id.clone(), *on)).collect();
    let lights_any = |choice: &LightChoice| choice.values().any(|on| *on);
    // With every light gone that was to come on, the rest of it would only put the others out.
    if left.is_empty() || (lights_any(choice) && !lights_any(&left)) {
        return Switched::default();
    }
    switch_lights(state, &left, offered).unwrap_or_default()
}

/// This build drives a light with this id.
fn is_light(saved: &Saved, id: &str, offered: &[LightBrand]) -> bool {
    match id {
        HUE_LIGHT_ID => saved.hue.is_some(),
        _ => {
            let mut strips = saved.strips.iter();
            strips.any(|strip| strip.id == id && !matches!(strip.device, Device::Unknown(_)))
                || saved.driven_rows(offered).any(|row| row.id == id)
        }
    }
}

/// The registry holds one WLED device (docs/architecture/device-output.md, "One WLED device at a time"), so one
/// that comes on switches another off, and of two in one choice the first stays. Nothing is taken out of the
/// list for it.
fn one_wled_at_a_time(strips: &[Strip], choice: &LightChoice, on: &mut [bool]) {
    let is_wled = |at: usize| matches!(strips[at].device, Device::Wled { .. });
    let asked = |at: &usize| on[*at] && choice.get(&strips[*at].id) == Some(&true);
    let mut devices = (0..strips.len()).filter(|&at| is_wled(at));
    let Some(device) = devices.find(asked) else {
        return;
    };
    for (at, on) in on.iter_mut().enumerate() {
        *on &= !is_wled(at) || at == device;
    }
}

fn has_a_switch(strip: &Strip) -> bool {
    matches!(strip.device, Device::Serial(_) | Device::Wled { .. })
}

/// A choice by output, as a window makes it that does not name lights yet: `targets` are what is saved from
/// here on. The strips keep their own switches, so `usb` brings back those that were on with it; with none
/// left on, it is the first there is.
pub(crate) fn choose_outputs(state: &mut Map<String, Value>, targets: &[String]) -> Switched {
    let before = saved::read(state).strips;
    state.insert(TARGETS.into(), Value::from(targets.to_vec()));
    let lit = |state: &Map<String, Value>| saved::read(state).strips.iter().any(|strip| strip.on);
    if !names(state, STRIPS) {
        if lit(state) {
            // Before the strips were a list, nothing chosen was no choice (`strips_chosen`).
            set_enabled(state, []);
        }
    } else if !lit(state) {
        if let Some(first) = before.iter().find(|strip| has_a_switch(strip)) {
            set_enabled(state, [(first.id.as_str(), true)]);
        }
    }
    changes(&before, &saved::read(state).strips, |_| false)
}

/// A strip out of the list, and what puts it back.
pub(super) struct Forgotten {
    strip: RemovedStrip,
    /// The outputs lost `usb` with it.
    last_one: bool,
}

/// Takes strip `id` out. It switches no other one on: with none left on, the strips are off.
pub(super) fn forget_strip(state: &mut Map<String, Value>, id: &str) -> Option<Forgotten> {
    let strip = remove_strip(state, id)?;
    let last_one = names(state, STRIPS) && !saved::read(state).strips.iter().any(|strip| strip.on);
    if last_one {
        let hue = names(state, HUE);
        write_targets(state, false, hue);
    }
    Some(Forgotten { strip, last_one })
}

/// Undoes `forget_strip`, unless a strip has that id again.
pub(super) fn put_back(state: &mut Map<String, Value>, forgotten: Forgotten) -> bool {
    if !put_strip_back(state, forgotten.strip) {
        return false;
    }
    if forgotten.last_one {
        let hue = names(state, HUE);
        write_targets(state, true, hue);
    }
    true
}

/// The saved outputs name `target`. A file that names none has the strips on.
fn names(state: &Map<String, Value>, target: &str) -> bool {
    match state.get(TARGETS).and_then(Value::as_array) {
        Some(targets) => targets.iter().any(|name| name.as_str() == Some(target)),
        None => target == STRIPS,
    }
}

fn write_targets(state: &mut Map<String, Value>, strips: bool, hue: bool) {
    let targets: Vec<&str> = [(STRIPS, strips), (HUE, hue)]
        .into_iter()
        .filter_map(|(name, on)| on.then_some(name))
        .collect();
    state.insert(TARGETS.into(), Value::from(targets));
}

/// `named`: the choice was about this strip, whatever it was before.
fn changes(before: &[Strip], after: &[Strip], named: impl Fn(&str) -> bool) -> Switched {
    let was_on = |id: &str| before.iter().any(|strip| strip.id == id && strip.on);
    let lit = |device: &Device| {
        after
            .iter()
            .any(|strip| strip.on && strip.device.is_same(device))
    };
    let mut switched = Switched::default();
    for strip in after.iter().filter(|strip| has_a_switch(strip)) {
        if strip.on == was_on(&strip.id) && !named(&strip.id) {
            continue;
        }
        if strip.on {
            switched.on.push(strip.device.clone());
        } else if !lit(&strip.device) {
            switched.off.push(strip.device.clone());
        }
    }
    switched
}

/// A light that is on is saved on `device`.
pub(crate) fn is_on(state: &Map<String, Value>, device: &Device) -> bool {
    let strips = saved::read(state).strips;
    strips
        .iter()
        .any(|strip| strip.on && strip.device.is_same(device))
}

#[cfg(test)]
#[path = "switch_tests.rs"]
mod tests;
