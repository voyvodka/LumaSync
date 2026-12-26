//! Which connected display a saved choice is. The monitor's own identity decides and the system's
//! name for it breaks ties; where neither can, the answer is that it cannot be told, never a guess.
//! No system calls and no state, so the rules are tested as tables on every platform.
//! docs/architecture/capture-source.md, "The chosen display".

use super::identity::DisplayIdentity;
use super::listing::ConnectedDisplay;
use super::moved_id;
use super::SavedDisplay;
use crate::commands::shell_state::PersistedShellState;

/// The user's choice as saved.
#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct SavedChoice {
    /// `selectedDisplayId`: the display's name and place when it was last seen, which is all that
    /// versions before the record knew.
    pub old_id: String,
    pub record: Option<SavedDisplay>,
}

impl SavedChoice {
    /// `None` while nothing is chosen.
    pub(super) fn read(state: &PersistedShellState) -> Option<Self> {
        let old_id = state
            .selected_display_id()
            .filter(|id| !id.trim().is_empty())?;
        Some(Self {
            old_id,
            record: state.capture_display(),
        })
    }

    pub(super) fn key(&self) -> Option<&str> {
        self.record.as_ref()?.key.as_deref()
    }
}

/// Places in the list `resolve` was given.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Found {
    pub display: usize,
    /// Which of the display's monitors it is; `None` where only the old id matched and the system
    /// does not say which monitor that is.
    pub identity: Option<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Match {
    Found(Found),
    /// Several look like it.
    Unsure,
    Missing,
    /// This list cannot tell. Nothing is concluded from it.
    Unknown,
}

/// The system named no monitor at all, as in a remote session.
pub(super) fn is_blind(displays: &[ConnectedDisplay]) -> bool {
    !displays.is_empty() && displays.iter().all(|display| display.identities.is_empty())
}

/// `by_name`: as `moved_id::find` takes it.
pub(super) fn resolve(saved: &SavedChoice, displays: &[ConnectedDisplay], by_name: bool) -> Match {
    let record = saved
        .record
        .as_ref()
        .and_then(|record| Some((record, record.key.as_deref()?)));
    // A choice no list with identities has seen yet, an older version's among them, and a list
    // without any go by the old id.
    let Some((record, key)) = record.filter(|_| !is_blind(displays)) else {
        return match moved_id::find(&saved.old_id, displays, by_name, |_| true) {
            Some(display) => Match::Found(Found {
                display,
                identity: (!displays[display].identities.is_empty()).then_some(0),
            }),
            None if is_blind(displays) => Match::Unknown,
            None => Match::Missing,
        };
    };
    match by_identity(record, key, displays) {
        // One the system does not know may still be it, under the name it had.
        Match::Missing => moved_id::find(&saved.old_id, displays, by_name, |display| {
            display.identities.is_empty()
        })
        .map_or_else(
            || missing_or_unsure(record, displays),
            |display| {
                Match::Found(Found {
                    display,
                    identity: None,
                })
            },
        ),
        answer => answer,
    }
}

/// A monitor that says nothing of itself is known by its port alone. On another one it is any that says
/// as little and is called the same.
fn missing_or_unsure(record: &SavedDisplay, displays: &[ConnectedDisplay]) -> Match {
    let name = record.name.as_deref().unwrap_or_default();
    let may_be = |display: &ConnectedDisplay| {
        display.info.label == name && display.identities.iter().any(|other| other.model.is_none())
    };
    if record.model.is_none() && displays.iter().any(may_be) {
        return Match::Unsure;
    }
    Match::Missing
}

fn by_identity(record: &SavedDisplay, key: &str, displays: &[ConnectedDisplay]) -> Match {
    let twin = record.twin == Some(true);
    let monitors = || {
        displays.iter().enumerate().flat_map(|(display, shown)| {
            shown
                .identities
                .iter()
                .enumerate()
                .map(move |(identity, monitor)| {
                    let found = Found {
                        display,
                        identity: Some(identity),
                    };
                    (found, monitor)
                })
        })
    };
    let holder = monitors().find(|(_, monitor)| monitor.key == key);

    if let Some((found, monitor)) = holder {
        if is_the_one(record, monitor) {
            return Match::Found(found);
        }
    }
    let alike: Vec<(Found, &DisplayIdentity)> = monitors()
        .filter(|(_, monitor)| {
            monitor.model.is_some() && monitor.model == record.model && monitor.unit == record.unit
        })
        .collect();
    let Some(&(first, _)) = alike.first() else {
        return Match::Missing;
    };
    // Without a serial number, another monitor on its port says it was swapped, not moved.
    if record.unit.is_none() && holder.is_some() {
        return Match::Missing;
    }
    // The ones left of several that cannot be told apart are not the chosen one while they are where they
    // were beside it. One on another port may be it, moved.
    if let Some(theirs) = record.twin_keys.as_ref().filter(|_| twin) {
        let stayed = alike.iter().all(|(_, other)| theirs.contains(&other.key));
        return if stayed {
            Match::Missing
        } else {
            Match::Unsure
        };
    }
    if alike
        .iter()
        .any(|(other, _)| other.display != first.display)
    {
        return Match::Unsure;
    }
    // Where the others stood was not saved yet.
    if twin {
        return Match::Missing;
    }
    Match::Found(first)
}

/// Whether the monitor under the saved key is the saved one. One that says nothing of itself, now
/// or when it was chosen, contradicts nothing.
fn is_the_one(record: &SavedDisplay, monitor: &DisplayIdentity) -> bool {
    monitor.model.is_none()
        || record.model.is_none()
        || (monitor.model == record.model && monitor.unit == record.unit)
}

/// What is saved of `found`. `before` is the record there was, of this choice or another.
pub(super) fn record_of(
    found: Found,
    displays: &[ConnectedDisplay],
    before: Option<&SavedDisplay>,
) -> SavedDisplay {
    let display = &displays[found.display];
    let monitor = found.identity.map(|at| &display.identities[at]);
    let (mut model, mut unit) = monitor.map_or((None, None), |monitor| {
        (monitor.model.clone(), monitor.unit.clone())
    });
    let key = monitor.map(|monitor| monitor.key.clone());
    let same_key = before.filter(|before| before.key.is_some() && before.key == key);
    if let Some(before) = same_key.filter(|_| model.is_none()) {
        (model, unit) = (before.model.clone(), before.unit.clone());
    }
    // Kept once it was seen: the other one is only unplugged.
    let was_twin = before.is_some_and(|before| {
        before.twin == Some(true) && before.model == model && before.unit == unit
    });
    let mut twins: Vec<String> = displays
        .iter()
        .flat_map(|display| &display.identities)
        .filter(|other| {
            model.is_some()
                && Some(&other.key) != key.as_ref()
                && other.model == model
                && other.unit == unit
        })
        .map(|other| other.key.clone())
        .collect();
    let has_twin = !twins.is_empty();
    // Another one was chosen where the keys differ, and the one before it is one of the others now.
    let known: Vec<String> = before
        .filter(|_| was_twin)
        .into_iter()
        .flat_map(|before| before.twin_keys.iter().flatten().chain(&before.key))
        .filter(|other| Some(*other) != key.as_ref())
        .cloned()
        .collect();
    // Those that are not there now are only unplugged.
    if twins.len() < known.len() {
        twins.extend(known);
    }
    twins.sort();
    twins.dedup();
    SavedDisplay {
        key,
        model,
        unit,
        twin: (was_twin || has_twin).then_some(true),
        twin_keys: (!twins.is_empty()).then_some(twins),
        name: Some(display.info.label.clone()).filter(|name| !name.is_empty()),
        width: Some(display.info.width),
        height: Some(display.info.height),
        legacy_id: Some(display.old_id.clone()),
    }
}
