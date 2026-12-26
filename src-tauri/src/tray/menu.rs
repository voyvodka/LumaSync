//! What the menu says, worked out from what runs and the words for it. Nothing native here: the same
//! facts give the same lines, and two views give the native calls between them.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::bar::Shade;
use super::colour_name::colour_name;
use super::sign::Sign;
use super::texts::{fill, menu_line, short_name, TrayTexts};
use super::trouble::{Said, What};
use crate::commands::hue_intensity::LightingSmoothingPreset;
use crate::commands::lighting_mode::scene_look::active_scene;
use crate::commands::lighting_mode::snapshot::LightingPhase;
use crate::commands::lighting_mode::{
    EffectPayload, LightingModeConfig, LightingModeKind, SolidColorPayload,
};
use crate::lights::wire::{LightBrand, LightRow};

/// The brightness a native menu offers; it has no slider.
pub(super) const BRIGHTNESS_STEPS: [u8; 5] = [10, 25, 50, 75, 100];

/// The modes that light something, in the menu's order.
pub(super) const LIT_MODES: [LightingModeKind; 3] = [
    LightingModeKind::Ambilight,
    LightingModeKind::Solid,
    LightingModeKind::Effect,
];

/// One line of the menu: a slot here, a `Line` in `TrayFacts::view` and an item in `items.rs`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Slot {
    Open,
    /// What is wrong, and the way to where it is put right. There only while something is.
    Trouble,
    Power,
    Mode(usize),
    Scenes,
    /// By its place in the list. Which scene stands there is `MenuView::scenes`'s to say.
    Scene(usize),
    Brightness,
    Step(usize),
    ShowPreview,
    CloseOverlays,
    Quit,
}

const MODE_IDS: [&str; 3] = ["tray-mode-ambilight", "tray-mode-solid", "tray-mode-effect"];
const SCENE_ID: &str = "tray-scene-";
const STEP_ID: &str = "tray-brightness-";

impl Slot {
    /// `TRAY_MENU_IDS` in `src/shared/contracts/shell.ts`.
    pub(super) fn id(self) -> String {
        match self {
            Self::Open => "open-settings".into(),
            Self::Trouble => "tray-trouble".into(),
            Self::Power => "tray-power".into(),
            Self::Mode(mode) => MODE_IDS[mode].into(),
            Self::Scenes => "tray-scenes".into(),
            Self::Scene(at) => format!("{SCENE_ID}{at}"),
            Self::Brightness => "tray-brightness".into(),
            Self::Step(step) => format!("{STEP_ID}{}", BRIGHTNESS_STEPS[step]),
            Self::ShowPreview => "tray-show-led-preview".into(),
            Self::CloseOverlays => "tray-close-overlays".into(),
            Self::Quit => "quit".into(),
        }
    }

    pub(super) fn from_id(id: &str) -> Option<Self> {
        if let Some(at) = id.strip_prefix(SCENE_ID) {
            return at.parse().ok().map(Self::Scene);
        }
        [
            Self::Open,
            Self::Trouble,
            Self::Power,
            Self::Scenes,
            Self::Brightness,
            Self::ShowPreview,
            Self::CloseOverlays,
            Self::Quit,
        ]
        .into_iter()
        .chain((0..MODE_IDS.len()).map(Self::Mode))
        .chain((0..BRIGHTNESS_STEPS.len()).map(Self::Step))
        .find(|slot| slot.id() == id)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Line {
    pub(super) text: String,
    pub(super) enabled: bool,
    /// `None` for a line that is never ticked.
    pub(super) checked: Option<bool>,
}

impl Line {
    fn plain(text: &str) -> Self {
        Self {
            text: menu_line(text),
            enabled: true,
            checked: None,
        }
    }

    fn enabled(mut self, enabled: bool) -> Self {
        self.enabled = enabled;
        self
    }

    fn ticked(mut self, checked: bool) -> Self {
        self.checked = Some(checked);
        self
    }
}

/// What a press on the on/off line does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Power {
    Off,
    On,
}

/// `TrayPlace` in `src/shared/contracts/shell.ts`: where a press on `Slot::Trouble` leads.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "place", rename_all = "camelCase")]
pub enum TrayPlace {
    /// Where this light is put right.
    Light {
        id: String,
    },
    /// LED Setup, on the strip a layout with no strip named applies to. The screen is chosen there too.
    LedSetup,
    Lights,
    AddLight,
}

fn place_of(said: &Said) -> TrayPlace {
    match &said.what {
        What::Light { id, .. } | What::Leds(id) => TrayPlace::Light { id: id.clone() },
        What::ScreenAwaited => TrayPlace::LedSetup,
        What::CaptureStopped | What::Several(_) => TrayPlace::Lights,
        What::NoLight => TrayPlace::AddLight,
    }
}

/// The menu as it reads.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct MenuView {
    pub(super) lines: BTreeMap<Slot, Line>,
    /// What `Slot::Power` says it does.
    pub(super) power: Power,
    /// `Slot::ShowPreview` is ticked, so a press turns the preview off.
    pub(super) preview: bool,
    /// Where `Slot::Trouble` leads.
    pub(super) place: Option<TrayPlace>,
    /// Over the icon, on Windows and macOS. What is wrong while a light is lit is its second line.
    pub(super) tooltip: String,
    pub(super) sign: Sign,
    /// The bar the dot is drawn for. `None` without a dot: the rest of the icon is the same on any.
    pub(super) bar: Option<Shade>,
    /// The id of the scene on each `Slot::Scene`.
    pub(super) scenes: Vec<String>,
}

/// `TrayScene` in `src/shared/contracts/shell.ts`: one of the user's scenes, ready to play.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayScene {
    pub id: String,
    pub name: String,
    pub mode: Option<LightingModeConfig>,
    pub level: Option<f32>,
    pub smoothing: Option<LightingSmoothingPreset>,
}

/// A test picture of the preview: it has the lights in the running mode's place, and is no mode.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Picture {
    #[default]
    None,
    /// Pressed, with the mode still on the lights: its Hue stream can take seconds.
    Coming,
    Plays,
}

/// What the menu says of the preview session.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct TrayPreview {
    pub(crate) on: bool,
    pub(crate) picture: Picture,
}

/// Everything a line is written from.
#[derive(Clone, Debug)]
pub(super) struct TrayFacts {
    pub(super) texts: TrayTexts,
    /// The lit modes the main window's own buttons have disabled.
    pub(super) locked: Vec<LightingModeKind>,
    pub(super) scenes: Vec<TrayScene>,
    /// What runs, or what a picture interrupted: the kind, its payload and a scene's own level.
    pub(super) running: LightingModeConfig,
    pub(super) phase: LightingPhase,
    /// The list of lights; `None` until it was read.
    pub(super) lights: Option<Vec<LightRow>>,
    /// Each light by the name the windows give it.
    pub(super) names: BTreeMap<String, String>,
    /// One of them gets light, whatever sends it.
    pub(super) lit: bool,
    pub(super) trouble: Option<Said>,
    /// A check has found a newer version.
    pub(super) update: bool,
    /// The user's.
    pub(super) brightness: f32,
    /// The smoothing Ambilight runs at.
    pub(super) smoothing: LightingSmoothingPreset,
    /// An app's Ambilight has its own, which is not saved.
    pub(super) app_smoothing: Option<LightingSmoothingPreset>,
    /// What runs is an app's light.
    pub(super) for_app: bool,
    /// What a press on Solid and on Effect brings.
    pub(super) solid: SolidColorPayload,
    pub(super) effect: EffectPayload,
    pub(super) last_lit: LightingModeKind,
    pub(super) preview: TrayPreview,
    /// There is a light to show on the screen.
    pub(super) preview_available: bool,
    /// The colour of the bar the icon stands in, read at each draw.
    pub(super) bar: Option<Shade>,
}

/// By its own name or its maker, with its number among those called the same (`ordinalsOf`): two drivers of one maker
/// share it.
fn numbered(brand: LightBrand, id: &str, lights: &[LightRow]) -> String {
    let called = |light: &LightRow| match (&light.device, light.brand) {
        (Some(device), _) => Some(device.called.clone()),
        (None, brand) => brand.map(|brand| brand.label().to_string()),
    };
    let own = lights.iter().find(|light| light.id == id).and_then(called);
    let label = own.unwrap_or_else(|| brand.label().to_string());
    let is_called_so = |light: &&LightRow| called(light).as_deref() == Some(&*label);
    let mut alike = lights.iter().filter(is_called_so);
    let at = alike.clone().position(|light| light.id == id);
    match at.filter(|_| alike.nth(1).is_some()) {
        Some(at) => format!("{label} {}", at + 1),
        None => label,
    }
}

impl TrayFacts {
    fn picture_plays(&self) -> bool {
        self.preview.picture == Picture::Plays
    }

    /// Off is offered as soon as something runs or starts, a picture included: a start can wait many
    /// seconds on the Hue bridge, and Off is what ends it.
    fn power(&self) -> Power {
        let starting = matches!(
            self.phase,
            LightingPhase::StartingHue | LightingPhase::Applying
        );
        let pictured = self.preview.picture != Picture::None;
        if self.running.kind != LightingModeKind::Off || starting || pictured {
            Power::Off
        } else {
            Power::On
        }
    }

    /// `kind` can be started now, as its button in the main window can.
    fn offers(&self, kind: LightingModeKind) -> bool {
        self.phase == LightingPhase::Idle && !self.locked.contains(&kind)
    }

    fn mode_text(&self, kind: LightingModeKind) -> String {
        let texts = &self.texts;
        let (mode, name) = match kind {
            LightingModeKind::Solid => {
                let SolidColorPayload { r, g, b, .. } = self.solid;
                let name = match self.solid.kelvin {
                    Some(kelvin) => Some(fill(&texts.white, "kelvin", &kelvin.to_string())),
                    None => texts.colours.get(colour_name(r, g, b)).cloned(),
                };
                (&texts.solid_color, name)
            }
            LightingModeKind::Effect => (
                &texts.effect,
                texts.effects.get(self.effect.id.tag()).cloned(),
            ),
            _ => (&texts.ambilight, None),
        };
        match name {
            Some(name) => fill(&fill(&texts.named, "mode", mode), "name", &name),
            None => mode.clone(),
        }
    }

    /// The place in the list of the scene that runs, or that a picture interrupted.
    pub(super) fn active_scene(&self) -> Option<usize> {
        let scenes = self
            .scenes
            .iter()
            .map(|scene| scene.mode.as_ref().map(|mode| (mode, scene.level)));
        let smoothing = self.app_smoothing.unwrap_or(self.smoothing);
        active_scene(scenes, &self.running, smoothing)
    }

    /// The mode's name alone: what stands in its brackets is for choosing it.
    fn tooltip(&self, percent: u8) -> String {
        let texts = &self.texts;
        if self.picture_plays() {
            return texts.tooltip_picture.clone();
        }
        let mode = match self.running.kind {
            LightingModeKind::Off => return texts.tooltip_off.clone(),
            LightingModeKind::Ambilight => &texts.ambilight,
            LightingModeKind::Solid => &texts.solid_color,
            LightingModeKind::Effect => &texts.effect,
        };
        let template = if self.for_app {
            &texts.tooltip_for_app
        } else {
            &texts.tooltip
        };
        let percent = percent.to_string();
        fill(&fill(template, "mode", mode), "percent", &percent)
    }

    /// The name the windows give it, or until they have, its own or its kind's.
    fn name_of(&self, id: &str) -> String {
        let lights = self.lights.as_deref().unwrap_or_default();
        let row = lights.iter().find(|light| light.id == id);
        let named = self.names.get(id).or(row.and_then(|row| row.name.as_ref()));
        if let Some(name) = named {
            return short_name(name);
        }
        match row.and_then(|row| row.brand) {
            Some(LightBrand::HUE) => short_name(&self.texts.hue),
            Some(LightBrand::WLED) => short_name(&self.texts.wled),
            Some(LightBrand::LUMASYNC | LightBrand::ADALIGHT) | None => {
                short_name(&self.texts.strip)
            }
            Some(brand) => numbered(brand, id, lights),
        }
    }

    fn trouble_text(&self, what: &What) -> String {
        let texts = &self.texts;
        match what {
            What::Light { id, word } => {
                let word = texts.light_words.get(word.key()).cloned();
                let says = fill(&texts.light_trouble, "word", &word.unwrap_or_default());
                fill(&says, "name", &self.name_of(id))
            }
            What::Leds(_) => texts.leds_needed.clone(),
            What::CaptureStopped => texts.capture_stopped.clone(),
            What::Several(count) => fill(&texts.several_troubles, "count", &count.to_string()),
            What::ScreenAwaited => texts.screen_awaited.clone(),
            What::NoLight => texts.no_light.clone(),
        }
    }

    /// The system's message once the last light went out: a title and what is wrong.
    pub(super) fn went_dark(&self) -> Option<(String, String)> {
        let what = self.trouble_text(&self.trouble.as_ref()?.what);
        let texts = &self.texts;
        Some((
            texts.dark_title.clone(),
            fill(&texts.dark_body, "what", &what),
        ))
    }

    fn trouble_line(&self, said: &Said) -> Line {
        let texts = &self.texts;
        let way = match said.what {
            What::Light { .. } => &texts.to_device,
            What::Leds(_) => &texts.to_setup,
            What::CaptureStopped | What::Several(_) => &texts.to_lights,
            What::ScreenAwaited => &texts.choose_screen,
            What::NoLight => &texts.add_light,
        };
        let line = fill(&texts.trouble_line, "way", way);
        Line::plain(&fill(&line, "what", &self.trouble_text(&said.what)))
    }

    /// "Lights off" only where the user has them off: after a fault it says the fault.
    fn tooltip_with_trouble(&self, percent: u8) -> String {
        let says = self.tooltip(percent);
        let trouble = self
            .trouble
            .as_ref()
            .filter(|said| said.fault || said.what == What::ScreenAwaited);
        let Some(said) = trouble else {
            return says;
        };
        let what = self.trouble_text(&said.what);
        if self.lit {
            format!("{says}\n{what}")
        } else {
            fill(&self.texts.tooltip_trouble, "what", &what)
        }
    }

    pub(super) fn view(&self) -> MenuView {
        let texts = &self.texts;
        let power = self.power();
        let percent = (self.running.level.unwrap_or(self.brightness) * 100.0).round() as u8;
        // While a picture has the lights no mode and no scene is what they show, as in the windows. A press
        // on the interrupted one brings it back.
        let pictured = self.picture_plays();
        let mut lines = BTreeMap::from([
            (
                Slot::Open,
                Line::plain(match self.update {
                    true => &texts.open_update,
                    false => &texts.open_settings,
                }),
            ),
            (
                Slot::Power,
                match power {
                    Power::Off => Line::plain(&texts.turn_off),
                    Power::On => Line::plain(&texts.turn_on).enabled(self.offers(self.last_lit)),
                },
            ),
            (
                Slot::Brightness,
                Line::plain(&fill(&texts.brightness, "percent", &percent.to_string()))
                    .enabled(self.running.kind != LightingModeKind::Off),
            ),
            (
                Slot::ShowPreview,
                // On, it can always be turned off, whatever became of the lights.
                Line::plain(&texts.show_led_preview)
                    .enabled(self.preview.on || self.preview_available)
                    .ticked(self.preview.on),
            ),
            (Slot::CloseOverlays, Line::plain(&texts.close_overlays)),
            (Slot::Quit, Line::plain(&texts.quit)),
        ]);
        if let Some(said) = &self.trouble {
            lines.insert(Slot::Trouble, self.trouble_line(said));
        }
        for (at, kind) in LIT_MODES.into_iter().enumerate() {
            lines.insert(
                Slot::Mode(at),
                Line::plain(&self.mode_text(kind))
                    .enabled(self.offers(kind))
                    .ticked(self.running.kind == kind && !pictured),
            );
        }
        lines.insert(
            Slot::Scenes,
            Line::plain(&texts.scenes).enabled(!self.scenes.is_empty()),
        );
        let active = self.active_scene().filter(|_| !pictured);
        for (at, scene) in self.scenes.iter().enumerate() {
            let name = menu_line(&short_name(&scene.name));
            let kind = scene.mode.as_ref().map(|mode| mode.kind);
            let line = Line {
                text: if name.is_empty() { "…".into() } else { name },
                enabled: kind.is_some_and(|kind| self.offers(kind)),
                checked: Some(active == Some(at)),
            };
            lines.insert(Slot::Scene(at), line);
        }
        for (at, step) in BRIGHTNESS_STEPS.into_iter().enumerate() {
            lines.insert(
                Slot::Step(at),
                Line::plain(&fill(&texts.percent, "percent", &step.to_string()))
                    .ticked(step == percent),
            );
        }
        let dot = self.trouble.as_ref().is_some_and(|said| said.fault);
        MenuView {
            lines,
            power,
            place: self.trouble.as_ref().map(place_of),
            tooltip: self.tooltip_with_trouble(percent),
            sign: Sign { dot },
            bar: self.bar.filter(|_| dot),
            preview: self.preview.on,
            scenes: self.scenes.iter().map(|scene| scene.id.clone()).collect(),
        }
    }
}

/// One native call.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Change {
    Text(Slot, String),
    Enabled(Slot, bool),
    Checked(Slot, bool),
    Tooltip(String),
    /// With `MenuView::bar`.
    Sign(Sign, Option<Shade>),
    /// `Slot::Trouble` comes, with the rule under it, and goes.
    Shown(Line),
    Hidden,
    /// A line at the end of the scenes.
    Added(usize, Line),
    /// The last of them.
    Gone(usize),
}

/// The native calls that take the menu from `before` to `after`. A press ticks and unticks its own
/// line natively, whatever comes of it; `ticks_moved` puts every tick back.
pub(super) fn changes(before: &MenuView, after: &MenuView, ticks_moved: bool) -> Vec<Change> {
    // From the end, so the list never has a hole.
    let mut changes: Vec<Change> = (after.scenes.len()..before.scenes.len())
        .rev()
        .map(Change::Gone)
        .collect();
    if before.lines.contains_key(&Slot::Trouble) && !after.lines.contains_key(&Slot::Trouble) {
        changes.push(Change::Hidden);
    }
    for (&slot, line) in &after.lines {
        let was = before.lines.get(&slot);
        if (slot, was) == (Slot::Trouble, None) {
            changes.push(Change::Shown(line.clone()));
            continue;
        }
        if let (Slot::Scene(at), None) = (slot, was) {
            changes.push(Change::Added(at, line.clone()));
            continue;
        }
        if was.map(|was| &was.text) != Some(&line.text) {
            changes.push(Change::Text(slot, line.text.clone()));
        }
        if was.map(|was| was.enabled) != Some(line.enabled) {
            changes.push(Change::Enabled(slot, line.enabled));
        }
        if let Some(checked) = line.checked {
            if ticks_moved || was.and_then(|was| was.checked) != Some(checked) {
                changes.push(Change::Checked(slot, checked));
            }
        }
    }
    if before.tooltip != after.tooltip {
        changes.push(Change::Tooltip(after.tooltip.clone()));
    }
    if (before.sign, before.bar) != (after.sign, after.bar) {
        changes.push(Change::Sign(after.sign, after.bar));
    }
    changes
}

#[cfg(test)]
#[path = "menu_tests.rs"]
pub(in crate::tray) mod tests;
