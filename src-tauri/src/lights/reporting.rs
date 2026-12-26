//! What a user sends us of a light that does not do what it should: a text of fields, made here and never sent by the
//! app. It is made from a type that holds nothing which tells one home, person or device from another: no address, no
//! name, no identity, no serial number and no key. docs/architecture/contracts-and-state.md, "A light's report".

use tauri::{AppHandle, Manager, Runtime};

use super::host::{Event, Line};
use super::list::snapshot;
use super::roster::Roster;
use super::wire::{LightDevice, LightReportResult, LightRow};
use crate::commands::status::CommandStatus;

/// Of the text. A message or an issue takes it, and somebody reads it.
const MOST: usize = 6_000;

fn report_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

/// What the user sees. What a window says else is `other`.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Seen {
    Dark,
    Colours,
    Late,
    Stops,
    Other,
}

impl Seen {
    fn read(said: &str) -> Self {
        match said {
            "dark" => Self::Dark,
            "colours" => Self::Colours,
            "late" => Self::Late,
            "stops" => Self::Stops,
            _ => Self::Other,
        }
    }

    fn says(self) -> &'static str {
        match self {
            Self::Dark => "it stays dark",
            Self::Colours => "its colours are wrong",
            Self::Late => "it is late",
            Self::Stops => "it stops now and then",
            Self::Other => "something else",
        }
    }
}

/// All that a text can be made of. Of what the light says itself only the model and the codes, cut to what a model or
/// a code is written with.
struct Facts {
    seen: Seen,
    brand: &'static str,
    model: Option<String>,
    shape: String,
    zones: Option<u32>,
    counted_by: String,
    state: String,
    reason: String,
    detail: Option<String>,
    trouble: String,
    lines: Vec<Line>,
}

/// Letters, digits and what stands between them in a model or a code.
fn plain(said: &str) -> String {
    let is_plain = |c: &char| c.is_ascii_alphanumeric() || " -_().\"".contains(*c);
    said.chars().filter(is_plain).take(40).collect()
}

fn name_of<T: serde::Serialize>(value: Option<T>) -> String {
    let value = value.and_then(|value| serde_json::to_value(value).ok());
    let name = value.as_ref().and_then(|value| value.as_str());
    name.unwrap_or("-").to_string()
}

impl Facts {
    fn text(&self) -> String {
        let or_none = |said: &Option<String>| said.as_deref().map_or("-".to_string(), plain);
        let zones = self
            .zones
            .map_or("-".to_string(), |zones| zones.to_string());
        let mut text = [
            format!("Seen: {}", self.seen.says()),
            format!("Brand: {}", self.brand),
            format!("Model: {}", or_none(&self.model)),
            format!(
                "Shape: {}, zones: {zones}, counted by: {}",
                self.shape, self.counted_by
            ),
            format!("State: {}, reason: {}", self.state, self.reason),
            format!(
                "Code: {}, last trouble: {}",
                or_none(&self.detail),
                plain(&self.trouble)
            ),
            format!(
                "LumaSync {}, {}",
                env!("CARGO_PKG_VERSION"),
                std::env::consts::OS
            ),
            "Seconds since the start, and what happened:".to_string(),
        ]
        .join("\n");
        let lines: Vec<String> = self.lines.iter().map(line).collect();
        let mut room = MOST - text.len().min(MOST);
        // The oldest go first.
        let fits = lines.iter().rev().take_while(|line| {
            let has_room = line.len() < room;
            room = room.saturating_sub(line.len() + 1);
            has_room
        });
        let kept = fits.count();
        for line in &lines[lines.len() - kept..] {
            text.push('\n');
            text.push_str(line);
        }
        text
    }
}

fn line(line: &Line) -> String {
    let what = match line.what {
        Event::State(state) => format!("{state:?}"),
        Event::Trouble(trouble) => format!("{trouble:?}"),
        Event::Opened { zones, gap } => format!("opened: {zones} zones, {} ms", gap.as_millis()),
        Event::Moved => "found at another address".to_string(),
        Event::Pressed => "chosen by the user".to_string(),
    };
    format!("{} {what}", line.at)
}

/// The text a user can send of a light of another brand.
#[tauri::command]
pub async fn report_light<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    seen: String,
) -> LightReportResult {
    let snapshot = snapshot(&app);
    let row = snapshot.lights.iter().find(|row| row.id == id);
    let text = row.and_then(|row| facts(&app, row, Seen::read(&seen)));
    let text = text.map(|facts| facts.text());
    let status = match text {
        Some(_) => report_status("LIGHT_REPORTED", "The report is ready.", None),
        None => report_status(
            "LIGHT_NOT_FOUND",
            "There is no such light of another brand.",
            None,
        ),
    };
    LightReportResult {
        status,
        text,
        snapshot,
    }
}

fn facts<R: Runtime>(app: &AppHandle<R>, row: &LightRow, seen: Seen) -> Option<Facts> {
    let LightDevice {
        model,
        shape,
        count_from,
        ..
    } = row.device.as_ref()?;
    let light = app.try_state::<Roster>()?.light(&row.id);
    let trouble = light.as_ref().and_then(|light| light.report().trouble);
    Some(Facts {
        seen,
        brand: row.brand?.label(),
        model: model.clone(),
        shape: name_of(*shape),
        zones: row.device_zones,
        counted_by: name_of(*count_from),
        state: name_of(Some(row.state)),
        reason: name_of(row.reason),
        detail: row.detail.clone(),
        trouble: trouble.map_or("-".to_string(), |trouble| format!("{trouble:?}")),
        lines: light.map(|light| light.lines()).unwrap_or_default(),
    })
}
