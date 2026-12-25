use super::*;
use crate::commands::lighting_mode::snapshot::LightingRuntimeSnapshot;
use crate::commands::lighting_mode::{AmbilightPayload, DEFAULT_EFFECT, DEFAULT_SOLID};
use crate::tray::Desk;

/// The words of `trayTextsFallback.json`, with nothing running.
pub(in crate::tray) fn facts() -> TrayFacts {
    TrayFacts {
        texts: TrayTexts::default(),
        status: None,
        locked: Vec::new(),
        scenes: Vec::new(),
        running: LightingModeConfig::default(),
        lights_on: 0,
        lights_lit: 0,
        phase: LightingPhase::Idle,
        brightness: 0.35,
        smoothing: LightingSmoothingPreset::default(),
        app_smoothing: None,
        for_app: false,
        solid: DEFAULT_SOLID,
        effect: DEFAULT_EFFECT,
        last_lit: LightingModeKind::Ambilight,
        preview: TrayPreview::default(),
        preview_available: true,
    }
}

fn turkish() -> TrayTexts {
    let mut texts = TrayTexts::default();
    for (word, turkish) in [
        (&mut texts.solid_color, "Sabit Renk"),
        (&mut texts.effect, "Efekt"),
        (&mut texts.brightness, "Parlaklık (%{{percent}})"),
        (&mut texts.percent, "%{{percent}}"),
        (&mut texts.white, "Beyaz {{kelvin}} K"),
    ] {
        *word = turkish.into();
    }
    texts.colours.insert("orange".into(), "Turuncu".into());
    texts.effects.insert("fireplace".into(), "Şömine".into());
    texts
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
            }),
            ..LightingModeConfig::default()
        }),
        level: Some(level),
        smoothing: None,
    }
}

fn text(facts: &TrayFacts, slot: Slot) -> String {
    facts.view().lines[&slot].text.clone()
}

/// (ticked, enabled) of the three modes.
fn modes(facts: &TrayFacts) -> [(bool, bool); 3] {
    let view = facts.view();
    std::array::from_fn(|at| {
        let line = &view.lines[&Slot::Mode(at)];
        (line.checked.expect("a mode is ticked or not"), line.enabled)
    })
}

#[test]
fn what_runs_is_ticked_and_what_the_window_greys_is_grey() {
    let mut facts = facts();
    assert_eq!(modes(&facts), [(false, true); 3]);

    facts.running.kind = LightingModeKind::Ambilight;
    assert_eq!(modes(&facts), [(true, true), (false, true), (false, true)]);

    facts.phase = LightingPhase::Applying;
    assert_eq!(
        modes(&facts),
        [(true, false), (false, false), (false, false)],
        "a transaction greys every lit mode"
    );

    // No layout for a bound strip: the window greys every lit mode, and what would turn one on.
    facts.phase = LightingPhase::Idle;
    facts.running.kind = LightingModeKind::Off;
    facts.locked = LIT_MODES.to_vec();
    assert_eq!(modes(&facts), [(false, false); 3]);
    assert!(!facts.view().lines[&Slot::Power].enabled);

    facts.locked = vec![LightingModeKind::Solid];
    assert_eq!(
        modes(&facts),
        [(false, true), (false, false), (false, true)]
    );
    assert!(facts.view().lines[&Slot::Power].enabled);
    facts.last_lit = LightingModeKind::Solid;
    assert!(!facts.view().lines[&Slot::Power].enabled);
}

#[test]
fn the_status_line_counts_the_lights_where_there_are_several() {
    let mut facts = facts();
    facts.texts.status_lights = "● {{mode}} · {{lit}}/{{total}} ışık".into();
    facts.status = Some("● Ambilight · USB".into());
    facts.running.kind = LightingModeKind::Ambilight;
    // One light reads as it did, by its name.
    for on in [0, 1] {
        facts.lights_on = on;
        facts.lights_lit = on;
        assert_eq!(text(&facts, Slot::Status), "● Ambilight · USB");
    }
    facts.lights_on = 3;
    facts.lights_lit = 2;
    assert_eq!(text(&facts, Slot::Status), "● Ambilight · 2/3 ışık");
    // Before the page has said anything, too.
    facts.status = None;
    assert_eq!(text(&facts, Slot::Status), "● Ambilight · 2/3 ışık");

    facts.preview.picture = Picture::Plays;
    assert_eq!(text(&facts, Slot::Status), "● Test picture");
    facts.preview.picture = Picture::None;
    facts.running.kind = LightingModeKind::Off;
    assert_eq!(text(&facts, Slot::Status), "○ Lights off");
}

/// A Hue restart against a silent bridge runs for seconds, and a start the window made locks its own
/// modes too. The line that ends either is there, and never grey.
#[test]
fn turning_off_is_offered_as_soon_as_something_runs_or_starts() {
    let mut facts = facts();
    facts.locked = LIT_MODES.to_vec();
    for (running, phase) in [
        (LightingModeKind::Off, LightingPhase::StartingHue),
        (LightingModeKind::Off, LightingPhase::Applying),
        (LightingModeKind::Solid, LightingPhase::Idle),
        (LightingModeKind::Solid, LightingPhase::StartingHue),
        (LightingModeKind::Effect, LightingPhase::Stopping),
    ] {
        facts.running.kind = running;
        facts.phase = phase;
        let view = facts.view();
        assert_eq!(view.power, Power::Off, "{running:?} {phase:?}");
        let line = &view.lines[&Slot::Power];
        assert_eq!(
            (line.text.as_str(), line.enabled),
            ("Turn Lights Off", true)
        );
    }

    // The slow end of an Off: the lights are out already.
    facts.running.kind = LightingModeKind::Off;
    facts.phase = LightingPhase::Stopping;
    assert_eq!(facts.view().power, Power::On);
    assert_eq!(text(&facts, Slot::Power), "Turn Lights On");
}

#[test]
fn the_brackets_say_what_a_press_brings() {
    let mut facts = facts();
    assert_eq!(text(&facts, Slot::Mode(0)), "Ambilight");
    assert_eq!(text(&facts, Slot::Mode(1)), "Solid Colour (White)");
    assert_eq!(text(&facts, Slot::Mode(2)), "Effect (Wave)");

    facts.texts = turkish();
    (facts.solid.r, facts.solid.g, facts.solid.b) = (255, 110, 20);
    facts.effect = serde_json::from_str(r#"{ "id": "fireplace" }"#).unwrap();
    assert_eq!(text(&facts, Slot::Mode(1)), "Sabit Renk (Turuncu)");
    assert_eq!(text(&facts, Slot::Mode(2)), "Efekt (Şömine)");
    facts.solid.kelvin = Some(2700);
    assert_eq!(text(&facts, Slot::Mode(1)), "Sabit Renk (Beyaz 2700 K)");

    // Words from a page that does not know the colour or the effect yet.
    facts.texts.effects.clear();
    assert_eq!(text(&facts, Slot::Mode(2)), "Efekt");
}

#[test]
fn every_colour_and_effect_has_a_word_to_stand_in_the_brackets() {
    let texts = TrayTexts::default();
    for r in (0..=255).step_by(51) {
        for g in (0..=255).step_by(51) {
            for b in (0..=255).step_by(51) {
                assert!(texts.colours.contains_key(colour_name(r, g, b)));
            }
        }
    }
    let catalogue: serde_json::Value = serde_json::from_str(include_str!(
        "../../../src/shared/contracts/effectCatalogue.json"
    ))
    .unwrap();
    let effects: Vec<_> = catalogue["effects"].as_object().unwrap().keys().collect();
    assert_eq!(texts.effects.keys().collect::<Vec<_>>(), effects);
}

#[test]
fn the_brightness_line_says_what_the_lights_are_at() {
    let mut facts = facts();
    facts.texts = turkish();
    let view = facts.view();
    assert_eq!(view.lines[&Slot::Brightness].text, "Parlaklık (%35)");
    assert!(!view.lines[&Slot::Brightness].enabled, "nothing to dim");
    assert!((0..5).all(|at| view.lines[&Slot::Step(at)].checked == Some(false)));

    facts.running.kind = LightingModeKind::Solid;
    facts.brightness = 0.5;
    let view = facts.view();
    assert_eq!(view.lines[&Slot::Brightness].text, "Parlaklık (%50)");
    assert!(view.lines[&Slot::Brightness].enabled);
    let ticks: Vec<_> = (0..5)
        .map(|at| view.lines[&Slot::Step(at)].clone())
        .filter(|line| line.checked == Some(true))
        .collect();
    assert_eq!(ticks.len(), 1);
    assert_eq!(ticks[0].text, "%50");

    // A scene at a level of its own.
    facts.running.level = Some(0.12);
    assert_eq!(text(&facts, Slot::Brightness), "Parlaklık (%12)");
}

#[test]
fn the_tooltip_says_the_mode_and_how_bright() {
    let mut facts = facts();
    assert_eq!(facts.view().tooltip, "LumaSync · Lights off");
    facts.texts.tooltip = "LumaSync · {{mode}}, %{{percent}}".into();
    for (kind, tooltip) in [
        (LightingModeKind::Ambilight, "LumaSync · Ambilight, %35"),
        (LightingModeKind::Solid, "LumaSync · Solid Colour, %35"),
        (LightingModeKind::Effect, "LumaSync · Effect, %35"),
    ] {
        facts.running.kind = kind;
        assert_eq!(facts.view().tooltip, tooltip);
    }
    facts.running.level = Some(0.12);
    assert_eq!(facts.view().tooltip, "LumaSync · Effect, %12");
}

#[test]
fn the_preview_is_grey_without_a_light_and_never_while_it_is_on() {
    let mut facts = facts();
    for (on, available, line) in [
        (false, true, (true, Some(false))),
        (false, false, (false, Some(false))),
        (true, false, (true, Some(true))),
        (true, true, (true, Some(true))),
    ] {
        facts.preview.on = on;
        facts.preview_available = available;
        let says = &facts.view().lines[&Slot::ShowPreview];
        assert_eq!((says.enabled, says.checked), line, "{on} {available}");
        // The rescue is for a preview nobody can reach any more.
        let rescue = &facts.view().lines[&Slot::CloseOverlays];
        assert_eq!((rescue.enabled, rescue.checked), (true, None));
    }
}

#[test]
fn only_what_reads_differently_is_drawn() {
    let mut facts = facts();
    facts.running.kind = LightingModeKind::Ambilight;
    let before = facts.view();
    assert_eq!(changes(&before, &facts.view(), false), []);

    facts.brightness = 0.352;
    assert_eq!(changes(&before, &facts.view(), false), [], "still 35 %");

    facts.brightness = 0.36;
    assert_eq!(
        changes(&before, &facts.view(), false),
        [
            Change::Text(Slot::Brightness, "Brightness (36%)".into()),
            Change::Tooltip("LumaSync · Ambilight, 36%".into()),
        ]
    );

    let before = facts.view();
    facts.running.kind = LightingModeKind::Off;
    assert_eq!(
        changes(&before, &facts.view(), false),
        [
            Change::Text(Slot::Power, "Turn Lights On".into()),
            Change::Checked(Slot::Mode(0), false),
            Change::Enabled(Slot::Brightness, false),
            Change::Tooltip("LumaSync · Lights off".into()),
        ]
    );
}

#[test]
fn a_press_puts_every_tick_back_and_nothing_else() {
    let view = facts().view();
    let ticks = changes(&view, &view, true);
    assert_eq!(ticks.len(), LIT_MODES.len() + BRIGHTNESS_STEPS.len() + 1);
    assert!(ticks
        .iter()
        .all(|change| matches!(change, Change::Checked(_, false))));
}

#[test]
fn the_ids_are_the_contracts() {
    let contract = include_str!("../../../src/shared/contracts/shell.ts");
    let mut facts = facts();
    facts.scenes = vec![scene("night", 0.12)];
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

#[test]
fn the_scenes_stand_in_their_order_with_the_one_that_runs_ticked() {
    let mut facts = facts();
    let view = facts.view();
    assert!(!view.lines[&Slot::Scenes].enabled, "no list to open");

    let mut newer = scene("newer", 1.0);
    newer.mode = None;
    facts.scenes = vec![scene("dim", 0.12), newer, scene("bright", 0.8)];
    facts.running = facts.scenes[2].mode.clone().unwrap();
    facts.running.level = Some(0.8);
    let view = facts.view();
    assert_eq!(view.scenes, ["dim", "newer", "bright"]);
    let line = |at| {
        let line = &view.lines[&Slot::Scene(at)];
        (line.text.as_str(), line.enabled, line.checked)
    };
    assert_eq!(line(0), ("dim", true, Some(false)));
    assert_eq!(line(1), ("newer", false, Some(false)));
    assert_eq!(line(2), ("bright", true, Some(true)));

    // As the compact window: no scene of a mode that cannot be started.
    facts.locked = vec![LightingModeKind::Solid];
    assert!(!facts.view().lines[&Slot::Scene(0)].enabled);
}

/// An app's Ambilight runs at its scene's response, and the saved one is another.
#[test]
fn the_scene_an_app_plays_is_ticked_by_its_own_response() {
    let film = |response| LightingModeConfig {
        kind: LightingModeKind::Ambilight,
        ambilight: Some(AmbilightPayload {
            lighting_smoothing_preset: Some(response),
            ..AmbilightPayload::full()
        }),
        ..LightingModeConfig::default()
    };
    let mut desk = Desk::new(facts());
    desk.facts.scenes = [
        LightingSmoothingPreset::Subtle,
        LightingSmoothingPreset::Intense,
    ]
    .map(|response| TrayScene {
        mode: Some(film(response)),
        level: None,
        smoothing: Some(response),
        ..scene("film", 1.0)
    })
    .to_vec();
    desk.facts.smoothing = LightingSmoothingPreset::Intense;
    let mut snapshot = LightingRuntimeSnapshot {
        revision: 1,
        mode: film(LightingSmoothingPreset::Subtle),
        for_app: true,
        ..LightingRuntimeSnapshot::default()
    };
    desk.follow(&snapshot);
    assert_eq!(desk.facts.active_scene(), Some(0));

    // The user's own runs again. What it was applied with can be behind the setting for a moment.
    snapshot.revision = 2;
    snapshot.for_app = false;
    desk.follow(&snapshot);
    assert_eq!(desk.facts.active_scene(), Some(1));
}

#[test]
fn a_scenes_name_cannot_break_its_line() {
    let mut facts = facts();
    let mut named = |name: &str| {
        facts.scenes = vec![scene("id", 0.5)];
        facts.scenes[0].name = name.into();
        text(&facts, Slot::Scene(0))
    };
    assert_eq!(named("Film & Dizi\tCtrl+Q"), "Film && Dizi Ctrl+Q");
    assert_eq!(named("a\nb"), "a b");
    assert_eq!(named(" \n "), "…");
    assert_eq!(named(&"uzun ".repeat(20)).chars().count(), 40);
}

#[test]
fn an_edited_list_changes_only_the_lines_that_read_differently() {
    let mut facts = facts();
    facts.scenes = vec![scene("a", 0.1), scene("b", 0.2), scene("c", 0.3)];
    let before = facts.view();

    facts.scenes[1].name = "renamed".into();
    assert_eq!(
        changes(&before, &facts.view(), false),
        [Change::Text(Slot::Scene(1), "renamed".into())]
    );

    facts.scenes[1].name = "b".into();
    facts.scenes.swap(0, 2);
    assert_eq!(
        changes(&before, &facts.view(), false),
        [
            Change::Text(Slot::Scene(0), "c".into()),
            Change::Text(Slot::Scene(2), "a".into()),
        ]
    );

    facts.scenes = vec![scene("a", 0.1)];
    let one = facts.view();
    assert_eq!(
        changes(&before, &one, false),
        [Change::Gone(2), Change::Gone(1)]
    );
    assert_eq!(
        changes(&one, &before, false),
        [
            Change::Added(1, before.lines[&Slot::Scene(1)].clone()),
            Change::Added(2, before.lines[&Slot::Scene(2)].clone()),
        ]
    );

    facts.scenes.clear();
    assert_eq!(
        changes(&one, &facts.view(), false),
        [Change::Gone(0), Change::Enabled(Slot::Scenes, false)]
    );
}
