//! A light that was found blinks before it is one of the list, so that of two that are called the same each can be
//! told. Its thread is there for the blink alone, and puts it back as that of a light which leaves the list.
//! docs/architecture/contracts-and-state.md, "One light is changed by its id".

use std::time::Duration;

use ::lights::driver::{Trouble, SCRIPT};
use ::lights::life::Want;
use tauri::{AppHandle, Manager, Runtime};

use super::adding::{asks, new_row, who_is_it, Who};
use super::host::{Key, Wish};
use super::list::{strips_now, LightsState};
use super::roster::Roster;
use super::search::{self, offers};
use super::wire::LightNeeds;
use crate::commands::lighting_mode::driven::blink_picture;
use crate::commands::lighting_mode::outputs::dark_while_away;
use crate::commands::lighting_mode::{beats, Beats};

/// What a light goes by while it blinks, before what tells it from another. The journal keeps what is owed to one.
pub(super) const BLINKS: &str = "blink:";
/// How many LEDs are lit where nobody has counted them yet: enough to be seen, and few for whatever feeds them.
const UNCOUNTED: u16 = 30;
const LOOKS: Duration = Duration::from_millis(20);
/// Nobody else gives this light a picture.
const SOURCE: u64 = 1;

#[derive(Debug, PartialEq)]
pub(super) enum NoBlink {
    Gone,
    /// It is a light of the list, a strip, or a device whose lights are told one by one.
    Unsupported,
    NotReached(Option<String>),
}

/// One at a time, and never while one is added: a second way to the same device would find it taken. Answers once the
/// light is as it was.
pub(super) async fn blink<R: Runtime>(app: &AppHandle<R>, found_id: &str) -> Result<(), NoBlink> {
    let lights = app.state::<LightsState>();
    let _one_at_a_time = lights.one_at_a_time().await;
    let (saved, local) = strips_now(app);
    let (candidate, seen) = search::candidate(app, &local, found_id, false).ok_or(NoBlink::Gone)?;
    if saved.light_on(&seen, &local, &offers(app)).is_some() {
        return Err(NoBlink::Unsupported);
    }
    let Ok(Who::OfABrand(found)) = who_is_it(candidate, None) else {
        return Err(NoBlink::Unsupported);
    };
    let needs = found.needs();
    if needs == Some(LightNeeds::Pairing) || (found.brand.has_parts() && found.part.is_none()) {
        return Err(NoBlink::Unsupported);
    }
    if dark_while_away(app) {
        return Err(NoBlink::NotReached(Some("away".to_string())));
    }
    let mut said = found.said;
    if needs == Some(LightNeeds::Zones) {
        said.zones = Some(UNCOUNTED);
    }
    let mut row = new_row(&found, said);
    // The same each time, so that one whose blink the app did not outlive is put back by the next. A part goes by its
    // own name where it has one: its number moves.
    let own = found.part.as_ref().and_then(|part| part.identity.as_ref());
    let id = match own {
        Some(own) => format!("{BLINKS}{}:{own}", found.brand.name()),
        None => format!("{BLINKS}{found_id}"),
    };
    row.insert("id".into(), id.as_str().into());
    let key = found.key;
    let light = asks(app, &row, move |threads, mut light| {
        light.key = key.map_or_else(Key::none, Key::held);
        threads.starts(light).ok_or(Trouble::Unsupported)
    });
    let light = light
        .await
        .map_err(|trouble| NoBlink::NotReached(Some(format!("{trouble:?}"))))?;
    light.slot.wish(Wish {
        want: Want::Lit,
        turn: 1,
        source: SOURCE,
        pressed: true,
    });
    let blinked = beats(&light, |white| {
        light.slot.put(SOURCE, &mut blink_picture(white));
        !light.is_over()
    });
    let blinked = blinked.await;
    let trouble = light.report().trouble;
    app.state::<Roster>().ends(&id);
    let from = tokio::time::Instant::now();
    while !light.is_over() && from.elapsed() < SCRIPT {
        tokio::time::sleep(LOOKS).await;
    }
    match blinked {
        Beats::All | Beats::CutShort => Ok(()),
        Beats::Never(state) => Err(NoBlink::NotReached(match trouble {
            Some(trouble) => Some(format!("{trouble:?}")),
            None => state.map(|state| format!("{state:?}")),
        })),
    }
}
