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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::displays::DisplayInfoPayload;

    const LUMA: &str = "LMA1A2B";
    const OTHER: &str = "OTH0001";

    fn monitor(key: &str, model: &str, unit: Option<&str>) -> DisplayIdentity {
        DisplayIdentity {
            key: key.into(),
            model: (!model.is_empty()).then(|| model.into()),
            unit: unit.map(str::to_string),
        }
    }

    fn shows(old_id: &str, identities: Vec<DisplayIdentity>) -> ConnectedDisplay {
        ConnectedDisplay {
            info: DisplayInfoPayload {
                id: identities
                    .first()
                    .map_or_else(|| old_id.to_string(), |monitor| monitor.key.clone()),
                label: "Luma 27".into(),
                built_in: false,
                width: 2560,
                height: 1440,
                x: 0,
                y: 0,
                scale_factor: 1.0,
                is_primary: false,
            },
            old_id: old_id.into(),
            identities,
            native: None,
        }
    }

    fn at(old_id: &str, key: &str, model: &str, unit: Option<&str>) -> ConnectedDisplay {
        shows(old_id, vec![monitor(key, model, unit)])
    }

    fn saved(key: &str, model: &str, unit: Option<&str>, twin: bool) -> SavedChoice {
        SavedChoice {
            old_id: "D1:0:0".into(),
            record: Some(SavedDisplay {
                key: Some(key.into()),
                model: (!model.is_empty()).then(|| model.into()),
                unit: unit.map(str::to_string),
                twin: twin.then_some(true),
                legacy_id: Some("D1:0:0".into()),
                ..SavedDisplay::default()
            }),
        }
    }

    /// Chosen on "p1", with the ones it cannot be told from on `twins`.
    fn beside(twins: &[&str]) -> SavedChoice {
        let mut choice = saved("p1", LUMA, None, true);
        if let Some(record) = choice.record.as_mut() {
            record.twin_keys = Some(twins.iter().map(|key| key.to_string()).collect());
        }
        choice
    }

    /// As every monitor in these lists is called.
    fn named(mut choice: SavedChoice, name: &str) -> SavedChoice {
        if let Some(record) = choice.record.as_mut() {
            record.name = Some(name.into());
        }
        choice
    }

    fn old(id: &str) -> SavedChoice {
        SavedChoice {
            old_id: id.into(),
            record: None,
        }
    }

    const fn found(display: usize, identity: usize) -> Match {
        Match::Found(Found {
            display,
            identity: Some(identity),
        })
    }

    const fn by_name(display: usize) -> Match {
        Match::Found(Found {
            display,
            identity: None,
        })
    }

    #[test]
    fn a_choice_is_the_monitor_that_was_chosen_or_none() {
        let a = Some("a");
        let b = Some("b");
        let rows: Vec<(&str, SavedChoice, Vec<ConnectedDisplay>, Match)> = vec![
            (
                "as it was",
                saved("p1", LUMA, a, false),
                vec![at("D2:0:0", "p2", OTHER, b), at("D1:0:0", "p1", LUMA, a)],
                found(1, 0),
            ),
            (
                "renumbered: the other one has its old name now",
                saved("p1", LUMA, a, false),
                vec![at("D1:0:0", "p2", OTHER, b), at("D2:9:0", "p1", LUMA, a)],
                found(1, 0),
            ),
            (
                "on another port",
                saved("p1", LUMA, a, false),
                vec![at("D1:0:0", "p2", OTHER, b), at("D2:9:0", "p3", LUMA, a)],
                found(1, 0),
            ),
            (
                "on another port, with another unit of its model on the old one",
                saved("p1", LUMA, a, false),
                vec![at("D1:0:0", "p1", LUMA, b), at("D2:9:0", "p3", LUMA, a)],
                found(1, 0),
            ),
            (
                "gone, another unit of its model on its port",
                saved("p1", LUMA, a, false),
                vec![at("D1:0:0", "p1", LUMA, b)],
                Match::Missing,
            ),
            (
                "gone, another model on its port",
                saved("p1", LUMA, a, false),
                vec![at("D1:0:0", "p1", OTHER, b)],
                Match::Missing,
            ),
            (
                "gone, with another unit of its model elsewhere",
                saved("p1", LUMA, a, false),
                vec![at("D1:0:0", "p2", LUMA, b)],
                Match::Missing,
            ),
            (
                "gone, a unit without a serial of its model on its port",
                saved("p1", LUMA, a, false),
                vec![at("D1:0:0", "p1", LUMA, None)],
                Match::Missing,
            ),
            (
                "its port, and the monitor cannot be asked just now",
                saved("p1", LUMA, a, false),
                vec![at("D1:0:0", "p1", "", None)],
                found(0, 0),
            ),
            (
                "chosen while it could not be asked",
                saved("p1", "", None, false),
                vec![at("D1:0:0", "p1", LUMA, a)],
                found(0, 0),
            ),
            (
                "no serial, as it was, beside one like it",
                saved("p1", LUMA, None, false),
                vec![
                    at("D1:0:0", "p2", LUMA, None),
                    at("D2:0:0", "p1", LUMA, None),
                ],
                found(1, 0),
            ),
            (
                "no serial, the only one of its model, moved",
                saved("p1", LUMA, None, false),
                vec![
                    at("D1:0:0", "p2", LUMA, None),
                    at("D2:0:0", "p3", OTHER, None),
                ],
                found(0, 0),
            ),
            (
                "no serial, another monitor on its port",
                saved("p1", LUMA, None, false),
                vec![
                    at("D1:0:0", "p1", OTHER, None),
                    at("D2:0:0", "p2", LUMA, None),
                ],
                Match::Missing,
            ),
            (
                "no serial, and the one of its model names one",
                saved("p1", LUMA, None, false),
                vec![at("D1:0:0", "p2", LUMA, a)],
                Match::Missing,
            ),
            (
                "no serial, two of its model, neither on its port",
                saved("p1", LUMA, None, false),
                vec![
                    at("D1:0:0", "p2", LUMA, None),
                    at("D2:0:0", "p3", LUMA, None),
                ],
                Match::Unsure,
            ),
            (
                "one of two alike is left, and it is not the chosen one",
                saved("p1", LUMA, None, true),
                vec![at("D1:0:0", "p2", LUMA, None)],
                Match::Missing,
            ),
            (
                "one of two alike is left, and it is the chosen one",
                saved("p1", LUMA, None, true),
                vec![at("D1:0:0", "p1", LUMA, None)],
                found(0, 0),
            ),
            (
                "a serial many monitors share",
                saved("p1", LUMA, a, true),
                vec![at("D1:0:0", "p2", LUMA, a), at("D2:0:0", "p1", LUMA, a)],
                found(1, 0),
            ),
            (
                "a serial many monitors share, the chosen one gone",
                saved("p1", LUMA, a, true),
                vec![at("D1:0:0", "p2", LUMA, a)],
                Match::Missing,
            ),
            (
                "a serial many monitors share, all on new ports",
                saved("p1", LUMA, a, true),
                vec![at("D1:0:0", "p2", LUMA, a), at("D2:0:0", "p3", LUMA, a)],
                Match::Unsure,
            ),
            (
                "one of two alike is left, where the other one was",
                beside(&["p2"]),
                vec![at("D1:0:0", "p2", LUMA, None)],
                Match::Missing,
            ),
            (
                "one of two alike is left, where neither was",
                beside(&["p2"]),
                vec![at("D1:0:0", "p5", LUMA, None)],
                Match::Unsure,
            ),
            (
                "one of three alike is gone, the others where they were",
                beside(&["p2", "p3"]),
                vec![
                    at("D1:0:0", "p2", LUMA, None),
                    at("D2:0:0", "p3", LUMA, None),
                ],
                Match::Missing,
            ),
            (
                "two alike, the other one where it was",
                beside(&["p2"]),
                vec![
                    at("D1:0:0", "p2", LUMA, None),
                    at("D2:0:0", "p5", LUMA, None),
                ],
                Match::Unsure,
            ),
            (
                "it says nothing of itself, and one that says as little is on another port",
                named(saved("p1", "", None, false), "Luma 27"),
                vec![
                    at("D1:0:0", "p2", OTHER, None),
                    at("D3:0:0", "p3", "", None),
                ],
                Match::Unsure,
            ),
            (
                "it says nothing of itself, and the others are known to be others",
                named(saved("p1", "", None, false), "Luma 27"),
                vec![at("D2:0:0", "p2", OTHER, None), at("D3:0:0", "p3", LUMA, a)],
                Match::Missing,
            ),
            (
                "it says nothing but its name, which no other has",
                named(saved("p1", "", None, false), "Beam"),
                vec![at("D3:0:0", "p3", "", None)],
                Match::Missing,
            ),
            (
                "the second monitor of one picture",
                saved("p1", LUMA, a, false),
                vec![
                    at("D2:0:0", "p3", OTHER, None),
                    shows(
                        "D1:0:0",
                        vec![monitor("p0", OTHER, b), monitor("p1", LUMA, a)],
                    ),
                ],
                found(1, 1),
            ),
            (
                "moved into a picture shown on two alike",
                saved("p1", LUMA, None, false),
                vec![shows(
                    "D1:0:0",
                    vec![monitor("p2", LUMA, None), monitor("p3", LUMA, None)],
                )],
                found(0, 0),
            ),
            (
                "no display at all",
                saved("p1", LUMA, a, false),
                vec![],
                Match::Missing,
            ),
            (
                "one display the system does not know has its old name",
                saved("p1", LUMA, a, false),
                vec![at("D2:0:0", "p2", OTHER, b), shows("D1:5:5", vec![])],
                by_name(1),
            ),
            (
                "a list without identities, its old name there",
                saved("p1", LUMA, a, false),
                vec![shows("D2:0:0", vec![]), shows("D1:5:5", vec![])],
                by_name(1),
            ),
            (
                "a list without identities, its old name gone",
                saved("p1", LUMA, a, false),
                vec![shows("D2:0:0", vec![])],
                Match::Unknown,
            ),
        ];
        for (name, saved, displays, expected) in rows {
            assert_eq!(resolve(&saved, &displays, true), expected, "{name}");
        }
    }

    #[test]
    fn a_choice_of_an_earlier_version_is_taken_over_by_what_it_captured() {
        let a = Some("a");
        let gdi = |n: u8, x: i32, key: &str| at(&format!(r"\\.\DISPLAY{n}:{x}:0"), key, LUMA, a);
        let mac = |x: i32, key: &str| at(&format!("Monitor #{}:{x}:0", 41057), key, LUMA, None);
        let rows: Vec<(&str, SavedChoice, Vec<ConnectedDisplay>, Match)> = vec![
            (
                "Windows: name and place",
                old(r"\\.\DISPLAY2:1920:0"),
                vec![gdi(1, 0, "p1"), gdi(2, 1920, "p2")],
                found(1, 0),
            ),
            (
                "Windows: the name alone, the display was moved",
                old(r"\\.\DISPLAY2:1920:0"),
                vec![gdi(1, 0, "p1"), gdi(2, -1920, "p2")],
                found(1, 0),
            ),
            (
                "Windows: gone",
                old(r"\\.\DISPLAY3:0:0"),
                vec![gdi(1, 0, "p1"), gdi(2, 1920, "p2")],
                Match::Missing,
            ),
            (
                "macOS: two of a model, told by their place",
                old("Monitor #41057:-1512:0"),
                vec![mac(0, "p1"), mac(-1512, "p2")],
                found(1, 0),
            ),
            (
                "macOS: two of a model, neither where it was",
                old("Monitor #41057:-1512:0"),
                vec![mac(0, "p1"), mac(2560, "p2")],
                Match::Missing,
            ),
            (
                // It was the chosen one, rearranged, or is the twin of it: nothing tells which.
                "macOS: the only one of its model, not where the choice was",
                old("Monitor #41057:-1512:0"),
                vec![mac(2560, "p1"), at("Monitor #7:0:0", "p2", OTHER, None)],
                Match::Missing,
            ),
            (
                "X11: the connector",
                old("DP-1:0:0"),
                vec![
                    at("HDMI-1:0:0", "HDMI-1", OTHER, None),
                    at("DP-1:5:0", "DP-1", LUMA, a),
                ],
                found(1, 0),
            ),
            (
                "a name with colons of its own",
                old("a:b:1:2"),
                vec![at("a:0:0", "p1", LUMA, a), at("a:b:0:0", "p2", OTHER, None)],
                found(1, 0),
            ),
            (
                "a list without identities, its name there",
                old("DP-1:0:0"),
                vec![shows("DP-1:9:9", vec![])],
                by_name(0),
            ),
            (
                "a list without identities, its name gone",
                old("DP-2:0:0"),
                vec![shows("DP-1:9:9", vec![])],
                Match::Unknown,
            ),
        ];
        for (name, saved, displays, expected) in rows {
            let by_name = !name.starts_with("macOS");
            let found = resolve(&saved, &displays, by_name);
            assert_eq!(found, expected, "{name}");
        }
        // Chosen in a list without identities: no key, so it is taken over the same way.
        let picked_blind = SavedChoice {
            old_id: "DP-1:0:0".into(),
            record: Some(SavedDisplay {
                legacy_id: Some("DP-1:0:0".into()),
                ..SavedDisplay::default()
            }),
        };
        for by_name in [true, false] {
            let displays = [at("DP-1:0:0", "DP-1", LUMA, a)];
            assert_eq!(resolve(&picked_blind, &displays, by_name), found(0, 0));
        }
    }

    /// What `resolve` found, saved as the next choice. `None` where there is nothing to save. The old id
    /// decides nothing here, so the rule for it does not matter.
    fn seen(saved: &SavedChoice, displays: &[ConnectedDisplay]) -> Option<SavedChoice> {
        let Match::Found(found) = resolve(saved, displays, true) else {
            return None;
        };
        let record = record_of(found, displays, saved.record.as_ref());
        Some(SavedChoice {
            old_id: record.legacy_id.clone().unwrap(),
            record: Some(record),
        })
    }

    /// Chosen alone, then one like it joins and the chosen one goes: the other is not taken for it,
    /// and the light ends on the chosen one again.
    #[test]
    fn the_other_one_of_two_alike_never_takes_the_place_of_the_chosen_one() {
        for unit in [None, Some("shared")] {
            let chosen = at("D1:0:0", "p1", LUMA, unit);
            let twin = at("D2:0:0", "p2", LUMA, unit);

            let picked = seen(&old("D1:0:0"), std::slice::from_ref(&chosen)).unwrap();
            assert_eq!(picked.record.as_ref().unwrap().twin, None);
            let both = seen(&picked, &[twin.clone(), chosen.clone()]).unwrap();
            assert_eq!(both.key(), Some("p1"));
            assert_eq!(both.record.as_ref().unwrap().twin, Some(true));
            let twins = |choice: &SavedChoice| choice.record.as_ref().unwrap().twin_keys.clone();
            assert_eq!(twins(&picked), None);
            assert_eq!(twins(&both), Some(vec!["p2".to_string()]));

            for by_name in [true, false] {
                let left = std::slice::from_ref(&twin);
                assert_eq!(resolve(&both, left, by_name), Match::Missing);
            }

            let back = seen(&both, &[chosen]).unwrap();
            assert_eq!(back, both, "the twin is only unplugged");
            let moved = at("D2:0:0", "p7", LUMA, unit);
            let moved = seen(&back, &[at("D1:0:0", "p1", LUMA, unit), moved]).unwrap();
            assert_eq!(twins(&moved), Some(vec!["p7".to_string()]));
        }
    }

    /// The first of the two is unplugged and the other one is picked: from then on the first is the other.
    #[test]
    fn a_pick_of_the_other_one_of_two_alike_knows_where_the_first_stood() {
        let first = at("D1:0:0", "p1", LUMA, None);
        let other = at("D2:0:0", "p2", LUMA, None);
        let only = Found {
            display: 0,
            identity: Some(0),
        };
        let before = beside(&["p2"]).record;
        let left = std::slice::from_ref(&other);
        let picked = SavedChoice {
            old_id: "D2:0:0".into(),
            record: Some(record_of(only, left, before.as_ref())),
        };
        assert_eq!(picked.key(), Some("p2"));
        assert_eq!(twins(&picked), ["p1"]);
        assert_eq!(resolve(&picked, &[first], true), Match::Missing);

        // One of three, with the third beside it.
        let third = at("D3:0:0", "p3", LUMA, None);
        let before = beside(&["p2", "p3"]).record;
        let record = record_of(only, &[other, third], before.as_ref());
        assert_eq!(record.twin_keys.unwrap(), ["p1", "p3"]);
    }

    fn twins(choice: &SavedChoice) -> Vec<String> {
        choice.record.as_ref().unwrap().twin_keys.clone().unwrap()
    }

    #[test]
    fn one_of_three_alike_that_is_unplugged_is_not_forgotten() {
        let alike = |keys: &[&str]| -> Vec<ConnectedDisplay> {
            keys.iter()
                .map(|key| at(&format!("D-{key}:0:0"), key, LUMA, None))
                .collect()
        };
        let all = beside(&["p2", "p3"]);
        let two = seen(&all, &alike(&["p1", "p2"])).unwrap();
        assert_eq!(twins(&two), ["p2", "p3"]);
        let left = alike(&["p2", "p3"]);
        assert_eq!(resolve(&two, &left, true), Match::Missing);

        // Moved while the third is away: it is known in both places.
        let moved = seen(&two, &alike(&["p1", "p7"])).unwrap();
        assert_eq!(resolve(&moved, &alike(&["p7"]), true), Match::Missing);
        // All of them seen again: only where they are counts.
        let whole = seen(&all, &alike(&["p1", "p2", "p8"])).unwrap();
        assert_eq!(twins(&whole), ["p2", "p8"]);
    }

    #[test]
    fn a_monitor_that_moved_is_saved_where_it_is() {
        let moved = seen(
            &saved("p1", LUMA, Some("a"), false),
            &[at("D3:7:0", "p9", LUMA, Some("a"))],
        )
        .unwrap();
        assert_eq!(moved.key(), Some("p9"));
        assert_eq!(moved.old_id, "D3:7:0");
    }

    #[test]
    fn a_monitor_that_cannot_be_asked_keeps_what_was_known_of_it() {
        let before = saved("p1", LUMA, Some("a"), true);
        let asleep = seen(&before, &[at("D1:0:0", "p1", "", None)]).unwrap();
        let record = asleep.record.unwrap();
        assert_eq!(record.model.as_deref(), Some(LUMA));
        assert_eq!(record.unit.as_deref(), Some("a"));
        assert_eq!(record.twin, Some(true));
    }

    #[test]
    fn a_choice_of_another_monitor_knows_nothing_of_the_twin_of_the_last_one() {
        let displays = [at("D2:0:0", "p2", OTHER, None)];
        let only = Found {
            display: 0,
            identity: Some(0),
        };
        let record = record_of(
            only,
            &displays,
            saved("p1", LUMA, None, true).record.as_ref(),
        );
        assert_eq!((record.twin, record.twin_keys), (None, None));
    }
}
