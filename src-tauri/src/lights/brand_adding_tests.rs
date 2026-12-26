//! A light of another brand is found, asked how it is, saved and lit, and forgotten again.

use super::*;
use crate::lights::adding::{add_light, start_light_search};
use crate::lights::search::WledBrowseHandle;
use crate::lights::wire::{LightDeviceResult, LightSettings};
pub(super) fn adds(
    rig: &Rig,
    id: &str,
    brand: Option<&str>,
    said: Option<LightSettings>,
) -> LightDeviceResult {
    let brand = brand.map(str::to_string);
    block_on(add_light(rig.handle(), id.into(), brand, said, None))
}

pub(super) fn code(result: &LightDeviceResult) -> String {
    let details = result.status.details.as_deref().unwrap_or_default();
    format!("{} {details}", result.status.code).trim().into()
}

pub(super) fn rows(rig: &Rig) -> Vec<Value> {
    let lights = rig.saved("lights").unwrap();
    lights["rows"].as_array().unwrap().clone()
}

/// What a lamp answers that has a state to go back to.
pub(super) fn lamp() -> Looked {
    Looked {
        met: Some(Met {
            identity: None,
            model: Some("color4".into()),
            name: Some("Bedside".into()),
        }),
        facts: Some(Arc::new(Facts {
            shape: Shape::Point,
            to_scale: false,
            pace: Pace::CAREFUL,
            order: [0, 1, 2],
        })),
        has_state: Some(true),
        ..Looked::default()
    }
}

pub(super) fn searches(rig: &Rig) {
    rig.app
        .manage(WledBrowseHandle(Arc::new(|| Ok(Vec::new()))));
    block_on(start_light_search(rig.handle()));
}
