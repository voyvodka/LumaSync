use super::*;
use crate::commands::lighting_mode::{DEFAULT_EFFECT, DEFAULT_SOLID};
/// The words of `trayTextsFallback.json`, with nothing running.
pub(in crate::tray) fn facts() -> TrayFacts {
    TrayFacts {
        texts: TrayTexts::default(),
        locked: Vec::new(),
        scenes: Vec::new(),
        running: LightingModeConfig::default(),
        phase: LightingPhase::Idle,
        lights: None,
        names: BTreeMap::new(),
        lit: false,
        trouble: None,
        update: false,
        brightness: 0.35,
        smoothing: LightingSmoothingPreset::default(),
        app_smoothing: None,
        for_app: false,
        solid: DEFAULT_SOLID,
        effect: DEFAULT_EFFECT,
        last_lit: LightingModeKind::Ambilight,
        picture: Picture::None,
        has_a_light: true,
        bar: None,
    }
}

/// A colour that plays at a level of its own.
pub(in crate::tray) fn scene(id: &str, level: f32) -> TrayScene {
    TrayScene {
        id: id.into(),
        name: id.into(),
        mode: Some(LightingModeConfig {
            kind: LightingModeKind::Solid,
            solid: Some(SolidColorPayload {
                r: 255,
                g: 110,
                b: 20,
                brightness: level,
                kelvin: None,
                painted: None,
            }),
            ..LightingModeConfig::default()
        }),
        level: Some(level),
        smoothing: None,
    }
}

fn said(what: What, fault: bool) -> Option<Said> {
    Some(Said { what, fault })
}

#[test]
fn the_ids_are_the_contracts() {
    let contract = include_str!("../../../src/shared/contracts/shell.ts");
    let mut facts = facts();
    facts.scenes = vec![scene("night", 0.12)];
    facts.trouble = said(What::NoLight, false);
    let view = facts.view();
    for slot in view.lines.keys() {
        assert_eq!(Slot::from_id(&slot.id()), Some(*slot));
        let id = match slot {
            Slot::Step(_) => STEP_ID.to_string(),
            Slot::Scene(_) => SCENE_ID.to_string(),
            slot => slot.id(),
        };
        assert!(
            contract.contains(&format!("\"{id}\"")),
            "{id} is not in TRAY_MENU_IDS"
        );
    }
    assert_eq!(Slot::from_id("tray-mode-off"), None);
}
