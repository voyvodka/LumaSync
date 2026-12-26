//! What the preview says about the user's lights: the strip and Hue, each with why it gets
//! nothing. The bar's line reads it, and the twin draws a strip that is not lit dark.

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

use super::session::{emit_session, PreviewSessionState};
use crate::commands::hue::hue_config::hue_start_request;
use crate::commands::hue::state_store::HueRuntimeTriggerSource;
use crate::commands::lighting_mode::outputs::{chosen_targets, hue_known_unreachable};
use crate::commands::lighting_mode::preview::TwinModeView;
use crate::commands::lighting_mode::preview_scene::hue_streams;
use crate::commands::lighting_mode::snapshot::OutputTarget;
use crate::commands::lighting_mode::{layout_to_draw, strip_to_drive, LightingRuntimeState};
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::shell_state;

/// `PreviewLight` in `src/shared/contracts/preview.ts`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PreviewLight {
    #[default]
    NotSetUp,
    Lit,
    /// Among the outputs, with nothing running.
    Ready,
    /// The user does not light it.
    Off,
    NotConnected,
    /// The strip has no layout, whether or not it is lit in one colour.
    NoLeds,
    /// A mode runs, and not on it.
    LeftOut,
}

/// `PreviewLights` in `src/shared/contracts/preview.ts`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewLights {
    pub strip: PreviewLight,
    pub hue: PreviewLight,
}

struct StripFacts {
    known: bool,
    connected: bool,
    laid_out: bool,
    wanted: bool,
    runs: bool,
    driven: bool,
}

fn strip_light(facts: &StripFacts) -> PreviewLight {
    match facts {
        _ if facts.driven && facts.connected && facts.laid_out => PreviewLight::Lit,
        _ if !facts.known && !facts.connected => PreviewLight::NotSetUp,
        _ if !facts.wanted => PreviewLight::Off,
        _ if !facts.connected => PreviewLight::NotConnected,
        _ if !facts.laid_out => PreviewLight::NoLeds,
        _ if facts.runs => PreviewLight::LeftOut,
        _ => PreviewLight::Ready,
    }
}

struct HueFacts {
    paired: bool,
    unreachable: bool,
    wanted: bool,
    runs: bool,
    driven: bool,
    /// Its stream is being opened for a picture.
    opening: bool,
}

fn hue_light(facts: &HueFacts) -> PreviewLight {
    match facts {
        _ if facts.driven => PreviewLight::Lit,
        _ if !facts.paired => PreviewLight::NotSetUp,
        _ if !facts.wanted => PreviewLight::Off,
        _ if facts.unreachable => PreviewLight::NotConnected,
        _ if facts.runs && !facts.opening => PreviewLight::LeftOut,
        _ => PreviewLight::Ready,
    }
}

pub(super) fn read<R: Runtime>(
    app: &AppHandle<R>,
    view: &TwinModeView,
    hue_opening: bool,
) -> PreviewLights {
    let saved = shell_state::persisted(app);
    let chosen = app
        .try_state::<LightingRuntimeState>()
        .and_then(|_| chosen_targets(app));
    let wanted = |target: OutputTarget| {
        chosen
            .as_ref()
            .is_none_or(|chosen| chosen.contains(&target))
    };
    let strip = StripFacts {
        known: saved
            .as_ref()
            .is_some_and(|saved| !saved.strips().is_empty()),
        connected: app
            .try_state::<LocalOutputRegistry>()
            .is_some_and(|_| strip_to_drive(app).is_some()),
        laid_out: match &view.layout {
            Some(layout) => layout.total_leds > 1,
            None => !view.drives_strip && layout_to_draw(app).is_some(),
        },
        wanted: wanted(OutputTarget::Usb),
        runs: view.runs,
        driven: view.drives_strip,
    };
    let hue = HueFacts {
        paired: saved.as_ref().is_some_and(|saved| {
            hue_start_request(saved, HueRuntimeTriggerSource::System).is_some()
        }),
        unreachable: hue_known_unreachable(app),
        wanted: wanted(OutputTarget::Hue),
        runs: view.runs,
        driven: view.drives_hue && hue_streams(app),
        opening: hue_opening,
    };
    PreviewLights {
        strip: strip_light(&strip),
        hue: hue_light(&hue),
    }
}

/// Reads them again and tells the windows when one changed. Takes the lighting lock.
pub(super) fn refresh<R: Runtime>(app: &AppHandle<R>, view: &TwinModeView) -> PreviewLights {
    let Some(state) = app.try_state::<PreviewSessionState>() else {
        return PreviewLights::default();
    };
    let lights = read(app, view, state.hue_opening());
    if state.set_lights(lights) {
        emit_session(app);
    }
    lights
}

/// For a session about to open. Off the main thread, for the lighting lock.
pub(super) async fn read_awaited<R: Runtime>(app: &AppHandle<R>) -> PreviewLights {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        app.try_state::<LightingRuntimeState>()
            .map(|runtime| read(&app, &runtime.twin_view(), false))
            .unwrap_or_default()
    })
    .await
    .unwrap_or_default()
}

/// A strip or a bridge came or went, which no change of the mode says while nothing runs.
pub fn outputs_changed<R: Runtime>(app: &AppHandle<R>) {
    if !app
        .try_state::<PreviewSessionState>()
        .is_some_and(|state| state.is_on())
    {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || super::feed::refresh(&app));
}

#[cfg(test)]
mod tests {
    use super::*;

    const STRIP: StripFacts = StripFacts {
        known: true,
        connected: true,
        laid_out: true,
        wanted: true,
        runs: true,
        driven: true,
    };

    #[test]
    fn a_strip_that_gets_nothing_says_why() {
        let light = |facts: StripFacts| strip_light(&facts);
        assert_eq!(light(STRIP), PreviewLight::Lit);
        let idle = StripFacts {
            driven: false,
            ..STRIP
        };
        assert_eq!(strip_light(&idle), PreviewLight::LeftOut);
        assert_eq!(
            light(StripFacts {
                runs: false,
                ..idle
            }),
            PreviewLight::Ready
        );
        let gone = StripFacts {
            connected: false,
            driven: false,
            ..STRIP
        };
        assert_eq!(strip_light(&gone), PreviewLight::NotConnected);
        assert_eq!(
            light(StripFacts {
                known: false,
                ..gone
            }),
            PreviewLight::NotSetUp
        );
        assert_eq!(
            light(StripFacts {
                laid_out: false,
                driven: false,
                ..STRIP
            }),
            PreviewLight::NoLeds
        );
        // Also while it is lit in one colour, which the preview has no place for.
        assert_eq!(
            light(StripFacts {
                laid_out: false,
                ..STRIP
            }),
            PreviewLight::NoLeds
        );
    }

    /// An unplugged strip the user has switched off is no trouble.
    #[test]
    fn a_light_the_user_does_not_light_is_off_whatever_else_it_is() {
        let strip = StripFacts {
            wanted: false,
            connected: false,
            driven: false,
            ..STRIP
        };
        assert_eq!(strip_light(&strip), PreviewLight::Off);
        let hue = HueFacts {
            paired: true,
            unreachable: true,
            wanted: false,
            runs: true,
            driven: false,
            opening: false,
        };
        assert_eq!(hue_light(&hue), PreviewLight::Off);
    }

    #[test]
    fn hue_is_not_called_left_out_while_its_stream_opens_for_a_picture() {
        let hue = |unreachable, opening, driven| {
            hue_light(&HueFacts {
                paired: true,
                unreachable,
                wanted: true,
                runs: true,
                driven,
                opening,
            })
        };
        assert_eq!(hue(false, true, false), PreviewLight::Ready);
        assert_eq!(hue(false, false, false), PreviewLight::LeftOut);
        assert_eq!(hue(true, false, false), PreviewLight::NotConnected);
        assert_eq!(hue(false, false, true), PreviewLight::Lit);
    }
}
