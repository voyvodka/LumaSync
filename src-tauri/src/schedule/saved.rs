//! The schedule as the settings hold it: `lightSchedule`, which a window writes and Rust only reads, and
//! `lightScheduleNote`, which is Rust's own. An entry this build cannot use stays in the file as it is.

use std::collections::{BTreeMap, HashSet};

use chrono::{DateTime, NaiveDate, NaiveTime, Utc};
use serde_json::{json, Map, Value};

use crate::app_light::saved::{read_light, AppLight};
use crate::commands::lighting_mode::LightingModeKind;
use crate::lights::switch::LightChoice;

pub(super) const LIST_KEY: &str = "lightSchedule";
pub(super) const NOTE_KEY: &str = "lightScheduleNote";

/// `StoredScheduleEntry` in `src/shared/contracts/lightSchedule.ts`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Entry {
    pub id: String,
    pub on: bool,
    pub time: NaiveTime,
    /// ISO: 1 is Monday.
    pub days: Vec<u32>,
    /// `None` until the user picks another: its scene is gone, or a newer build knows its kind.
    pub light: Option<AppLight>,
    /// `None`: every light there is.
    pub lights: Option<Vec<String>>,
}

pub(crate) fn read_list(state: &Map<String, Value>) -> Vec<Entry> {
    let entries = |key: &str| {
        state
            .get(key)
            .and_then(Value::as_array)
            .map_or(&[][..], Vec::as_slice)
    };
    let scenes: HashSet<&str> = entries("scenes")
        .iter()
        .filter_map(|scene| scene.get("id")?.as_str())
        .collect();
    let saved = entries(LIST_KEY);
    let mut ids = HashSet::new();
    let listed: Vec<Entry> = saved
        .iter()
        .filter_map(|entry| read_entry(entry, &scenes))
        .filter(|entry| ids.insert(entry.id.clone()))
        .collect();
    if listed.len() < saved.len() {
        log::warn!(
            "[schedule] {} of the saved times cannot be read",
            saved.len() - listed.len()
        );
    }
    listed
}

const TIME: &str = "%H:%M";

fn read_time(time: &Value) -> Option<NaiveTime> {
    let time = time.as_str().filter(|time| time.len() == 5)?;
    NaiveTime::parse_from_str(time, TIME).ok()
}

fn read_entry(entry: &Value, scenes: &HashSet<&str>) -> Option<Entry> {
    let days: Vec<u32> = entry
        .get("days")?
        .as_array()?
        .iter()
        .map(|day| day.as_u64().filter(|day| (1..=7).contains(day)))
        .map(|day| day.and_then(|day| u32::try_from(day).ok()))
        .collect::<Option<_>>()?;
    let lights = match entry.get("lights") {
        None => None,
        Some(ids) => Some(
            ids.as_array()?
                .iter()
                .map(|id| id.as_str().map(str::to_string))
                .collect::<Option<_>>()?,
        ),
    };
    let light = read_light(entry, scenes).filter(|light| {
        !matches!(
            light,
            AppLight::Kind(LightingModeKind::Solid | LightingModeKind::Effect)
        )
    });
    Some(Entry {
        id: entry
            .get("id")?
            .as_str()
            .filter(|id| !id.is_empty())?
            .to_string(),
        on: entry.get("on")?.as_bool()?,
        time: read_time(entry.get("time")?)?,
        days: Some(days).filter(|days| !days.is_empty())?,
        light,
        lights,
    })
}

/// `LightScheduleNote` in the same contract.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Note {
    /// Everything up to then was done, or left out.
    pub looked_at: Option<DateTime<Utc>>,
    /// By the entry's id.
    pub ran: BTreeMap<String, Ran>,
    /// What is still to be switched as an app gives the lights back.
    pub lights: Option<LightChoice>,
}

/// When an entry last came round, whatever that came to: a clock that is set back does not run it again, and
/// another time on the same day does.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Ran {
    pub date: NaiveDate,
    pub time: NaiveTime,
}

impl Note {
    pub(crate) fn read(state: &Map<String, Value>) -> Self {
        let Some(note) = state.get(NOTE_KEY) else {
            return Self::default();
        };
        let read_ran = |ran: &Value| {
            Some(Ran {
                date: ran.get("date")?.as_str()?.parse().ok()?,
                time: read_time(ran.get("time")?)?,
            })
        };
        let ran = note.get("ran").and_then(Value::as_object);
        Self {
            looked_at: note
                .get("lookedAt")
                .and_then(Value::as_i64)
                .and_then(DateTime::from_timestamp_millis),
            ran: ran
                .into_iter()
                .flatten()
                .filter_map(|(id, ran)| Some((id.clone(), read_ran(ran)?)))
                .collect(),
            lights: note
                .get("lights")
                .and_then(|lights| serde_json::from_value(lights.clone()).ok()),
        }
    }

    pub(crate) fn write(&self, state: &mut Map<String, Value>) {
        let mut note = Map::new();
        if let Some(looked_at) = self.looked_at {
            note.insert("lookedAt".into(), json!(looked_at.timestamp_millis()));
        }
        if !self.ran.is_empty() {
            let ran = self.ran.iter().map(|(id, ran)| {
                let time = ran.time.format(TIME).to_string();
                (
                    id.clone(),
                    json!({ "date": ran.date.to_string(), "time": time }),
                )
            });
            note.insert("ran".into(), Value::Object(ran.collect()));
        }
        if let Some(lights) = &self.lights {
            note.insert("lights".into(), json!(lights));
        }
        state.insert(NOTE_KEY.into(), Value::Object(note));
    }
}
