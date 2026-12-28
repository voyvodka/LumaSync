//! A strip that is set up on the screen: which of its LEDs is lit, and the layout that was found.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};

use super::session::{OnScreenState, StripAsked, ON_SCREEN_NOT_OPEN, ON_SCREEN_UPDATED};
use crate::commands::led_calibration::LedCalibrationConfig;
use crate::commands::lighting_mode::stretch_test::light_stretch;
use crate::commands::shell_state;
use crate::commands::status::CommandStatus;

const ON_SCREEN_STRIP_OFF: &str = "ON_SCREEN_STRIP_OFF";
const ON_SCREEN_STRIP_DARK: &str = "ON_SCREEN_STRIP_DARK";

/// As many LEDs as are written to where nobody has said how many there are.
const UNCOUNTED_LEDS: u16 = 400;

/// `FoundStrip` in `src/shared/contracts/onScreen.ts`: for LED Setup, which has it as a draft.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundStrip {
    pub strip_id: Option<String>,
    pub layout: LedCalibrationConfig,
    /// All the LEDs the strip has, more than the layout lights where some are left over.
    pub leds: u16,
}

/// One the user has off is not driven, by a test neither.
fn is_switched_off<R: Runtime>(app: &AppHandle<R>, strip_id: Option<String>) -> bool {
    let saved = strip_id.zip(shell_state::persisted(app));
    saved.is_some_and(|(id, saved)| {
        let strips = saved.strips();
        strips.iter().any(|strip| strip.id == id && !strip.enabled)
    })
}

/// Lights the LEDs `from` to before `to`, and no other.
#[tauri::command]
pub async fn light_on_screen_strip<R: Runtime>(
    app: AppHandle<R>,
    from: u16,
    to: u16,
) -> Result<CommandStatus, String> {
    let state = app.state::<OnScreenState>();
    let Some(StripAsked {
        number,
        strip_id,
        leds,
    }) = state.strip_asked()
    else {
        return Ok(CommandStatus::ok(
            ON_SCREEN_NOT_OPEN,
            "No strip is being set up on the screen.",
        ));
    };
    state.touch();
    let asker = app.clone();
    let is_wanted = move || asker.state::<OnScreenState>().is_number(number);
    let leds = leds.unwrap_or(UNCOUNTED_LEDS).max(to);
    let lit = light_stretch(&app, strip_id.clone(), leds, (from, to), is_wanted).await?;
    state.strip_was_lit(number, lit);
    Ok(if lit {
        CommandStatus::ok(ON_SCREEN_UPDATED, "They are lit.")
    } else if is_switched_off(&app, strip_id) {
        CommandStatus::ok(ON_SCREEN_STRIP_OFF, "The strip is switched off.")
    } else {
        CommandStatus::ok(ON_SCREEN_STRIP_DARK, "No strip takes the light.")
    })
}
