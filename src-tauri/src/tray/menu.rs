//! What the menu says, worked out from what runs and the words for it. Nothing native here: the same
//! facts give the same lines, and two views give the native calls between them.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::colour_name::colour_name;
use super::texts::{fill, menu_line, short_name, TrayTexts};
use crate::commands::hue_intensity::LightingSmoothingPreset;
use crate::commands::lighting_mode::scene_look::active_scene;
use crate::commands::lighting_mode::snapshot::LightingPhase;
use crate::commands::lighting_mode::{
    EffectPayload, LightingModeConfig, LightingModeKind, SolidColorPayload,
};

/// The brightness a native menu offers; it has no slider.
pub(super) const BRIGHTNESS_STEPS: [u8; 5] = [10, 25, 50, 75, 100];

/// The modes that light something, in the menu's order.
pub(super) const LIT_MODES: [LightingModeKind; 3] = [
    LightingModeKind::Ambilight,
    LightingModeKind::Solid,
    LightingModeKind::Effect,
];

/// One line of the menu. A later line — what is wrong with a light, say — is a slot of its own here, a
/// `Line` in `TrayFacts::view` and an item in `items.rs`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Slot {
    Open,
    Status,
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
            Self::Status => "status-indicator".into(),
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
            Self::Status,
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

/// The menu as it reads.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct MenuView {
    pub(super) lines: BTreeMap<Slot, Line>,
    /// What `Slot::Power` says it does.
    pub(super) power: Power,
    /// `Slot::ShowPreview` is ticked, so a press turns the preview off.
    pub(super) preview: bool,
    /// Over the icon, on Windows and macOS. Its first line; what is wrong with a light would be a second.
    pub(super) tooltip: String,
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
    /// The page's line; `None` until it has sent one.
    pub(super) status: Option<String>,
    /// The lit modes the main window's own buttons have disabled.
    pub(super) locked: Vec<LightingModeKind>,
    pub(super) scenes: Vec<TrayScene>,
    /// What runs, or what a picture interrupted: the kind, its payload and a scene's own level.
    pub(super) running: LightingModeConfig,
    /// How many lights are switched on, and how many of them are lit.
    pub(super) lights_on: u32,
    pub(super) lights_lit: u32,
    pub(super) phase: LightingPhase,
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

    /// The mode's name alone: what stands in its brackets is for choosing it. `None` for Off.
    fn running_name(&self) -> Option<&str> {
        let texts = &self.texts;
        Some(match self.running.kind {
            LightingModeKind::Off => return None,
            LightingModeKind::Ambilight => &texts.ambilight,
            LightingModeKind::Solid => &texts.solid_color,
            LightingModeKind::Effect => &texts.effect,
        })
    }

    /// The page names the lights of a mode, which is as much as there is to say of one. Of several, how many
    /// are lit is what is worth a look: the menu is opened with the window closed.
    fn status(&self) -> String {
        let texts = &self.texts;
        if self.picture_plays() {
            return texts.status_picture.clone();
        }
        match (self.running_name(), &self.status) {
            (Some(mode), _) if self.lights_on > 1 && !self.for_app => [
                ("mode", mode.to_string()),
                ("lit", self.lights_lit.to_string()),
                ("total", self.lights_on.to_string()),
            ]
            .iter()
            .fold(texts.status_lights.clone(), |line, (key, value)| {
                fill(&line, key, value)
            }),
            (_, Some(status)) => status.clone(),
            (_, None) => texts.status_off.clone(),
        }
    }

    fn tooltip(&self, percent: u8) -> String {
        let texts = &self.texts;
        if self.picture_plays() {
            return texts.tooltip_picture.clone();
        }
        let Some(mode) = self.running_name() else {
            return texts.tooltip_off.clone();
        };
        let percent = percent.to_string();
        fill(&fill(&texts.tooltip, "mode", mode), "percent", &percent)
    }

    pub(super) fn view(&self) -> MenuView {
        let texts = &self.texts;
        let power = self.power();
        let percent = (self.running.level.unwrap_or(self.brightness) * 100.0).round() as u8;
        // While a picture has the lights no mode and no scene is what they show, as in the windows. A press
        // on the interrupted one brings it back.
        let pictured = self.picture_plays();
        let mut lines = BTreeMap::from([
            (Slot::Open, Line::plain(&texts.open_settings)),
            (Slot::Status, Line::plain(&self.status()).enabled(false)),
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
        MenuView {
            lines,
            power,
            tooltip: self.tooltip(percent),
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
    for (&slot, line) in &after.lines {
        let was = before.lines.get(&slot);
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
    changes
}

#[cfg(test)]
#[path = "menu_tests.rs"]
pub(in crate::tray) mod tests;
