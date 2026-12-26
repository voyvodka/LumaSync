use super::*;
use crate::commands::lighting_mode::snapshot::LightingRuntimeSnapshot;
use crate::commands::lighting_mode::{AmbilightPayload, DEFAULT_EFFECT, DEFAULT_SOLID};
use crate::lights::wire::LightState;
use crate::tray::trouble::tests::light;
use crate::tray::trouble::Word;
use crate::tray::Desk;
use std::time::Instant;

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
        preview: TrayPreview::default(),
        preview_available: true,
        bar: None,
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
fn the_tooltip_says_that_an_apps_light_is_for_that_app() {
    let mut facts = with_lights();
    facts.for_app = true;
    (facts.running.kind, facts.lit) = (LightingModeKind::Ambilight, true);
    let runs = "LumaSync · Ambilight, 35% · for the open app";
    assert_eq!(facts.view().tooltip, runs);

    let word = Word::NotConnected;
    let hue = What::Light {
        id: "hue".into(),
        word,
    };
    facts.trouble = said(hue, true);
    let wrong = format!("{runs}\nHue: not connected");
    assert_eq!(facts.view().tooltip, wrong);

    // It keeps them off, which is no light.
    facts.trouble = None;
    (facts.running.kind, facts.lit) = (LightingModeKind::Off, false);
    assert_eq!(facts.view().tooltip, "LumaSync · Lights off");

    facts.running.kind = LightingModeKind::Solid;
    facts.for_app = false;
    assert_eq!(facts.view().tooltip, "LumaSync · Solid Colour, 35%");
}

/// What runs says nothing of it: a mode can run with its last light gone, and a test picture lights the
/// strip over Off.
#[test]
fn the_icon_goes_by_the_lights_and_not_by_the_mode() {
    let mut facts = facts();
    for (kind, lit) in [
        (LightingModeKind::Off, false),
        (LightingModeKind::Off, true),
        (LightingModeKind::Ambilight, false),
        (LightingModeKind::Ambilight, true),
    ] {
        facts.running.kind = kind;
        facts.lit = lit;
        assert_eq!(facts.view().sign, Sign { lit, dot: false }, "{kind:?}");
    }

    let before = facts.view();
    facts.lit = false;
    assert_eq!(
        changes(&before, &facts.view(), false),
        [Change::Sign(Sign::default(), None)]
    );
}

fn said(what: What, fault: bool) -> Option<Said> {
    Some(Said { what, fault })
}

fn with_lights() -> TrayFacts {
    let mut named = light("wled", LightBrand::WLED, LightState::Silent);
    named.name = Some("Raf".into());
    TrayFacts {
        lights: Some(vec![
            light("a", LightBrand::ADALIGHT, LightState::Unplugged),
            named,
            light("hue", LightBrand::HUE, LightState::Silent),
        ]),
        ..facts()
    }
}

/// (what is said, in Turkish, and where a press leads)
#[test]
fn the_line_says_what_is_wrong_and_leads_there() {
    let mut facts = with_lights();
    for (text, turkish) in [
        (&mut facts.texts.strip, "Şerit"),
        (&mut facts.texts.to_device, "Cihaza Git"),
        (&mut facts.texts.to_lights, "Işıklara Git"),
        (&mut facts.texts.to_setup, "Kuruluma Git"),
        (&mut facts.texts.choose_screen, "Ekran Seç"),
        (&mut facts.texts.add_light, "Işık Ekle"),
        (&mut facts.texts.several_troubles, "{{count}} sorun"),
        (&mut facts.texts.leds_needed, "LED kurulumu gerekli"),
        (&mut facts.texts.screen_awaited, "Ekran bekleniyor"),
        (&mut facts.texts.capture_stopped, "Ekran yakalama durdu"),
        (&mut facts.texts.no_light, "Bağlı ışık yok"),
    ] {
        *text = turkish.into();
    }
    let word = |key: &str| key.to_string();
    let words = &mut facts.texts.light_words;
    words.insert(word("notConnected"), "bağlı değil".into());
    words.insert(word("usedElsewhere"), "başka uygulamada".into());

    let light = |id: &str, word| What::Light {
        id: id.into(),
        word,
    };
    let at = |id: &str| TrayPlace::Light { id: id.into() };
    for (what, line, place) in [
        (
            light("hue", Word::NotConnected),
            "Hue: bağlı değil · Cihaza Git",
            at("hue"),
        ),
        (
            light("a", Word::UsedElsewhere),
            "Şerit: başka uygulamada · Cihaza Git",
            at("a"),
        ),
        (
            light("wled", Word::NotConnected),
            "Raf: bağlı değil · Cihaza Git",
            at("wled"),
        ),
        (
            What::Leds(Some("a".into())),
            "LED kurulumu gerekli · Kuruluma Git",
            at("a"),
        ),
        (
            What::Leds(None),
            "LED kurulumu gerekli · Kuruluma Git",
            TrayPlace::LedSetup,
        ),
        (
            What::ScreenAwaited,
            "Ekran bekleniyor · Ekran Seç",
            TrayPlace::LedSetup,
        ),
        (
            What::CaptureStopped,
            "Ekran yakalama durdu · Işıklara Git",
            TrayPlace::Lights,
        ),
        (
            What::Several(2),
            "2 sorun · Işıklara Git",
            TrayPlace::Lights,
        ),
        (
            What::NoLight,
            "Bağlı ışık yok · Işık Ekle",
            TrayPlace::AddLight,
        ),
    ] {
        facts.trouble = said(what, true);
        let view = facts.view();
        assert_eq!(view.lines[&Slot::Trouble].text, line);
        assert!(view.lines[&Slot::Trouble].enabled);
        assert_eq!(view.place, Some(place), "{line}");
    }
    facts.trouble = None;
    let view = facts.view();
    assert!(!view.lines.contains_key(&Slot::Trouble), "all is well");
    assert_eq!(view.place, None);
}

/// The page tells two strips apart by their order; a name can hold anything.
#[test]
fn a_light_goes_by_the_name_the_windows_give_it() {
    let mut facts = with_lights();
    let word = Word::NotConnected;
    let id = "a".to_string();
    facts.trouble = said(What::Light { id, word }, true);
    let line = |facts: &TrayFacts| text(facts, Slot::Trouble);
    assert_eq!(line(&facts), "Strip: not connected · Go to Device");
    for (name, shown) in [
        ("Strip 2", "Strip 2"),
        ("Masa & TV\tarkası", "Masa && TV arkası"),
        ("{{word}}", "{{word}}"),
    ] {
        facts.names.insert("a".into(), name.into());
        assert_eq!(
            line(&facts),
            format!("{shown}: not connected · Go to Device")
        );
    }
    facts.names.insert("a".into(), "uzun ad ".repeat(9));
    assert!(line(&facts).contains("…: not connected"));
}

/// Until the page has spoken. A light of another brand is no strip.
#[test]
fn a_light_nobody_named_goes_by_its_brand() {
    for (brand, shown) in [
        ("adalight", "Strip"),
        ("wled", "WLED"),
        ("hue", "Hue"),
        ("govee", "Govee"),
        ("beelight", "Lytmi"),
    ] {
        let brand = LightBrand::named(brand).unwrap();
        let mut facts = facts();
        facts.lights = Some(vec![light("a", brand, LightState::Silent)]);
        let (id, word) = ("a".to_string(), Word::NotConnected);
        facts.trouble = said(What::Light { id, word }, true);
        let line = format!("{shown}: not connected · Go to Device");
        assert_eq!(text(&facts, Slot::Trouble), line);
    }
}

/// As the windows number them (`ordinalsOf`): by what they are called, so two drivers of one maker count on.
#[test]
fn lights_nobody_named_are_told_apart_by_a_number() {
    let of = |id: &str, brand: &str| {
        let brand = LightBrand::named(brand).unwrap();
        light(id, brand, LightState::Silent)
    };
    let mut waits = of("waits", "adalight");
    (waits.brand, waits.reason) = (None, Some(LightReason::NoDevice));
    let mut facts = facts();
    facts.lights = Some(vec![
        waits,
        of("desk", "adalight"),
        of("a", "robobloq"),
        of("shelf", "lumasync"),
        of("b", "robobloq_serial"),
        of("bars", "govee"),
    ]);
    for (id, shown) in [
        ("desk", "Strip 1"),
        ("shelf", "Strip 2"),
        ("a", "Robobloq 1"),
        ("b", "Robobloq 2"),
        ("bars", "Govee"),
    ] {
        let (id, word) = (id.to_string(), Word::NotConnected);
        facts.trouble = said(What::Light { id, word }, true);
        let line = format!("{shown}: not connected · Go to Device");
        assert_eq!(text(&facts, Slot::Trouble), line);
    }
}

/// "Lights off" is only said of lights the user turned off.
#[test]
fn the_tooltip_says_what_is_wrong_and_the_dot_goes_with_a_fault_alone() {
    let mut facts = with_lights();
    let hue = || What::Light {
        id: "hue".into(),
        word: Word::NotConnected,
    };
    let running = LightingModeKind::Ambilight;
    let off = LightingModeKind::Off;
    for (kind, lit, trouble, tooltip, dot) in [
        (running, true, None, "LumaSync · Ambilight, 35%", false),
        (
            running,
            true,
            said(hue(), true),
            "LumaSync · Ambilight, 35%\nHue: not connected",
            true,
        ),
        (
            running,
            false,
            said(hue(), true),
            "LumaSync · Hue: not connected",
            true,
        ),
        (
            off,
            false,
            said(hue(), true),
            "LumaSync · Hue: not connected",
            true,
        ),
        (
            running,
            false,
            said(What::ScreenAwaited, false),
            "LumaSync · Waiting for the screen",
            false,
        ),
        (off, false, None, "LumaSync · Lights off", false),
        (
            off,
            false,
            said(What::NoLight, false),
            "LumaSync · Lights off",
            false,
        ),
    ] {
        facts.running.kind = kind;
        facts.lit = lit;
        facts.trouble = trouble;
        let view = facts.view();
        assert_eq!(view.tooltip, tooltip);
        assert_eq!(view.sign, Sign { lit, dot }, "{tooltip}");
    }
}

#[test]
fn the_line_comes_and_goes_and_is_written_again_when_it_says_another_thing() {
    let mut facts = with_lights();
    let well = facts.view();
    facts.trouble = said(What::NoLight, false);
    let without_a_light = facts.view();
    let line = without_a_light.lines[&Slot::Trouble].clone();
    assert_eq!(
        changes(&well, &without_a_light, false),
        [Change::Shown(line)]
    );
    assert_eq!(changes(&without_a_light, &well, false), [Change::Hidden]);
    facts.trouble = said(What::Leds(None), false);
    assert_eq!(
        changes(&without_a_light, &facts.view(), false),
        [Change::Text(
            Slot::Trouble,
            "LED setup needed · Go to Setup".into()
        )]
    );
}

#[test]
fn the_message_of_a_dark_room_says_what_is_wrong() {
    let mut facts = with_lights();
    assert_eq!(facts.went_dark(), None);
    let id = "hue".to_string();
    let word = Word::NotConnected;
    facts.trouble = said(What::Light { id, word }, true);
    let (title, body) = facts.went_dark().unwrap();
    assert_eq!(title, "The lights went out");
    assert!(body.starts_with("Hue: not connected. "), "{body}");
}

#[test]
fn the_first_line_says_that_there_is_an_update() {
    let mut facts = facts();
    assert_eq!(text(&facts, Slot::Open), "Open LumaSync");
    facts.update = true;
    assert_eq!(text(&facts, Slot::Open), "Open LumaSync (Update Available)");
    assert_eq!(facts.view().sign, Sign::default(), "it is no fault");
}

#[test]
fn every_word_for_a_light_is_there() {
    let texts = TrayTexts::default();
    for word in [
        Word::NotConnected,
        Word::OpenFailed,
        Word::Repair,
        Word::NoLights,
        Word::UsedElsewhere,
        Word::NeedsUpdate,
        Word::Stopped,
        Word::StreamStopped,
    ] {
        assert!(texts.light_words.contains_key(word.key()), "{word:?}");
    }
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
    desk.follow(Instant::now(), &snapshot, false, true);
    assert_eq!(desk.facts.active_scene(), Some(0));

    // The user's own runs again. What it was applied with can be behind the setting for a moment.
    snapshot.revision = 2;
    snapshot.for_app = false;
    desk.follow(Instant::now(), &snapshot, false, true);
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
