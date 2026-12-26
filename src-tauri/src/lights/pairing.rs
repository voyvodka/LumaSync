//! A light that gives its key to whoever presses its button. It is asked once a second for a minute, one light at a
//! time. The key of one that was found waits in memory for the add; one that is in the list gets it at once, under a
//! new name. docs/architecture/contracts-and-state.md, "A light's key".

use ::lights::driver::{Trouble, UserStep};
use log::info;
use tauri::{AppHandle, Manager, Runtime};

use super::adding::{asks, new_row};
use super::brand_rows::{self, HasKey, SavedBrand};
use super::commands::off_the_workers;
use super::keys;
use super::list::{snapshot, strips_now};
use super::roster::Roster;
use super::search::{self, Candidate};
use super::wire::{LightCommandResult, LightsSnapshot, HUE_LIGHT_ID};
use crate::commands::shell_state::{update_from_rust, ShellStateStore};
use crate::commands::status::CommandStatus;

fn pair_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

/// What `pair_light` comes to. A key is in none of them.
#[derive(Clone, Debug, PartialEq)]
enum Pair {
    Paired,
    /// The minute is over. What the light waited for.
    NotSeen(&'static str),
    Refused(String),
    Stopped,
    NoAnswer(String),
    Gone,
    NotFound,
    Unsupported,
    KeyNotSaved(String),
}

impl Pair {
    fn status(self) -> CommandStatus {
        match self {
            Self::Paired => pair_status("LIGHT_PAIRED", "The light gave its key.", None),
            Self::NotSeen(step) => pair_status(
                "LIGHT_BUTTON_NOT_SEEN",
                "Nobody let the app in within a minute.",
                Some(step.to_string()),
            ),
            Self::Refused(code) => {
                pair_status("LIGHT_PAIR_REFUSED", "The light gives no key.", Some(code))
            }
            Self::Stopped => pair_status("LIGHT_PAIR_STOPPED", "Nobody waits for it.", None),
            Self::NoAnswer(code) => {
                pair_status("LIGHT_NO_ANSWER", "The light did not answer.", Some(code))
            }
            Self::Gone => pair_status("LIGHT_GONE", "The device is not there any more.", None),
            Self::NotFound => pair_status("LIGHT_NOT_FOUND", "There is no such light.", None),
            Self::Unsupported => {
                pair_status("LIGHT_UNSUPPORTED", "Such a light needs no key.", None)
            }
            Self::KeyNotSaved(error) => pair_status(
                "LIGHT_SECRET_NOT_SAVED",
                "The light's key was not kept.",
                Some(error),
            ),
        }
    }

    fn of(trouble: Trouble) -> Self {
        let code = format!("{trouble:?}");
        match trouble {
            Trouble::NeedsUser(UserStep::PressButton) => Self::NotSeen("pressButton"),
            Trouble::NeedsUser(UserStep::AllowLocalControl) => Self::NotSeen("allowLocalControl"),
            Trouble::Cancelled => Self::Stopped,
            Trouble::Silent | Trouble::TimedOut | Trouble::Unheard | Trouble::Gone => {
                Self::NoAnswer(code)
            }
            Trouble::Unsupported => Self::Unsupported,
            Trouble::NeedsPairing
            | Trouble::NeedsUser(_)
            | Trouble::Refused(_)
            | Trouble::Garbled(_) => Self::Refused(code),
        }
    }
}

/// Waits for somebody to press the button of a found light, or of one in the list. The pairing before this one ends.
#[tauri::command]
pub async fn pair_light<R: Runtime>(
    app: AppHandle<R>,
    found_id: Option<String>,
    id: Option<String>,
) -> LightCommandResult {
    // First of all, so that a stop from here on is one of this pairing.
    let turn = (app.try_state::<Roster>()).map_or(0, |roster| roster.begins_pairing());
    let paired = match (&found_id, &id) {
        (Some(found_id), None) => pair_found(&app, found_id, turn).await,
        (None, Some(id)) => pair_a_light(&app, id, turn).await,
        _ => Pair::NotFound,
    };
    info!("[lights] to be paired: {paired:?}");
    LightCommandResult {
        status: paired.status(),
        snapshot: snapshot(&app),
    }
}

#[tauri::command]
pub async fn stop_pairing<R: Runtime>(app: AppHandle<R>) -> LightsSnapshot {
    stops_pairing(&app);
    snapshot(&app)
}

pub(super) fn stops_pairing<R: Runtime>(app: &AppHandle<R>) {
    if let Some(roster) = app.try_state::<Roster>() {
        roster.stops_pairing();
    }
}

async fn pair_found<R: Runtime>(app: &AppHandle<R>, found_id: &str, turn: u64) -> Pair {
    let (_, local) = strips_now(app);
    let found = match search::candidate(app, &local, found_id, false) {
        Some((Candidate::Other(found), _)) => found,
        Some(_) => return Pair::Unsupported,
        None => return Pair::Gone,
    };
    if !found.brand.needs_a_key() {
        return Pair::Unsupported;
    }
    let row = new_row(&found, found.said);
    match asks(app, &row, move |threads, light| {
        threads.pairs_with(light, turn)
    })
    .await
    {
        Ok(key) => match search::has_key(app, found_id, key) {
            true => Pair::Paired,
            false => Pair::Gone,
        },
        Err(trouble) => Pair::of(trouble),
    }
}

async fn pair_a_light<R: Runtime>(app: &AppHandle<R>, id: &str, turn: u64) -> Pair {
    let (saved, _) = strips_now(app);
    let Some(light) = saved.brands.iter().find(|row| row.id == id) else {
        let is_hue = id == HUE_LIGHT_ID && saved.hue.is_some();
        let is_a_light = is_hue || saved.strips.iter().any(|strip| strip.id == id);
        return match is_a_light {
            true => Pair::Unsupported,
            false => Pair::NotFound,
        };
    };
    match light.brand {
        SavedBrand::Known(brand) if brand.needs_a_key() && search::offers(app).contains(&brand) => {
        }
        _ => return Pair::Unsupported,
    }
    let store = app.state::<ShellStateStore>();
    let stored = store.with_state(|state| brand_rows::stored(state?, id));
    let Some(mut row) = stored else {
        return Pair::NotFound;
    };
    // It is asked for a new one because the old one is no good, or in a keychain that is locked.
    row.remove("keyRef");
    let before = light.key.clone();
    let key = match asks(app, &row, move |threads, light| {
        threads.pairs_with(light, turn)
    })
    .await
    {
        Ok(key) => key,
        Err(trouble) => return Pair::of(trouble),
    };
    let of = id.to_string();
    let kept = off_the_workers(app, move |app| {
        let name = keys::keep(app, &key)?;
        let mut has = HasKey::NoLight;
        let written = update_from_rust(app, |state| {
            has = brand_rows::has_key(state, &of, before.as_deref(), &name);
            has == HasKey::Yes
        });
        if has != HasKey::Yes || written.is_err() {
            keys::take_back(app, &name);
        }
        written.map(|_| has)
    });
    match kept.await {
        Ok(HasKey::Yes) => Pair::Paired,
        // It has another device or a newer key by now, and this one is of no use to it.
        Ok(HasKey::NotAsItWas) => Pair::Stopped,
        // It was forgotten meanwhile.
        Ok(HasKey::NoLight) => Pair::NotFound,
        Err(error) => Pair::KeyNotSaved(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whatever_keeps_a_light_from_giving_its_key_has_a_code() {
        for (trouble, code, details) in [
            (
                Trouble::NeedsUser(UserStep::PressButton),
                "LIGHT_BUTTON_NOT_SEEN",
                Some("pressButton"),
            ),
            (
                Trouble::NeedsUser(UserStep::AllowLocalControl),
                "LIGHT_BUTTON_NOT_SEEN",
                Some("allowLocalControl"),
            ),
            (Trouble::Cancelled, "LIGHT_PAIR_STOPPED", None),
            (Trouble::Silent, "LIGHT_NO_ANSWER", Some("Silent")),
            (
                Trouble::Refused(3),
                "LIGHT_PAIR_REFUSED",
                Some("Refused(3)"),
            ),
            (Trouble::Unsupported, "LIGHT_UNSUPPORTED", None),
        ] {
            let status = Pair::of(trouble).status();
            assert_eq!((&*status.code, status.details.as_deref()), (code, details));
        }
    }
}
