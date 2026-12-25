//! An entertainment area as the bridge has it, and the three writes.

use std::hash::{DefaultHasher, Hash, Hasher};

use reqwest::RequestBuilder;
use serde_json::{json, Value};

use super::super::super::hue_http::HueHttpFault;
use super::super::area_cache::invalidate_hue_area_cache;
use super::super::sender::{light_key, parse_channel_position};
use super::super::transport::{
    async_client_for_key, clip_errors, clip_url, read_body, send_clip, send_error_text, ClipFailure,
};
use super::assumptions::{FULL_STATUS, RELAY_BY_ITSELF, RELAY_LAMP, RELAY_MODE};
use super::wire::{HueAreaChannelPlace, HueAreaPoint};

/// Why a list could not be read.
#[derive(Debug)]
pub(super) enum Unread {
    /// The key is refused: the one reason to pair again.
    Auth,
    Silent(String),
}

/// What a write was answered. Only a reason: whether it was done is read off the
/// bridge afterwards.
#[derive(Debug)]
pub(super) enum Answer {
    Took {
        /// The id a new area was given.
        id: Option<String>,
        /// What it said besides, as a partly done write does.
        words: Option<String>,
    },
    Refused(String),
    Full,
    Auth,
    /// None came: the write may have been done all the same.
    Silent(String),
}

impl Answer {
    pub(super) fn is_a_no(&self) -> bool {
        matches!(self, Self::Refused(_) | Self::Full | Self::Auth)
    }
}

pub(super) struct Bridge {
    client: reqwest::Client,
    ip: String,
    key: String,
}

fn words_of(body: &Value) -> Option<String> {
    let said = clip_errors(body)?.iter().map(|error| {
        let words = error.get("description").and_then(Value::as_str);
        words.unwrap_or("an error without words")
    });
    Some(said.collect::<Vec<_>>().join("; "))
}

impl Bridge {
    /// `ip` is checked by the command; a test gives its own server.
    pub(super) fn new(ip: &str, key: &str) -> Result<Self, String> {
        Ok(Self {
            client: async_client_for_key(key)?,
            ip: ip.to_string(),
            key: key.to_string(),
        })
    }

    pub(super) async fn list(&self, rtype: &str) -> Result<Vec<Value>, Unread> {
        let url = format!("https://{}/clip/v2/resource/{rtype}", self.ip);
        let response = match send_clip(self.client.get(url), &self.key).await {
            Ok(response) => response,
            Err(ClipFailure::Refused(HueHttpFault::AuthInvalid)) => return Err(Unread::Auth),
            Err(failure) => return Err(Unread::Silent(failure.to_string())),
        };
        let body = read_body(response).await.map_err(Unread::Silent)?;
        let body: Value =
            serde_json::from_str(&body).map_err(|error| Unread::Silent(error.to_string()))?;
        // A list with an error beside it may lack what is there, and an area it lacks
        // would read as deleted.
        if let Some(words) = words_of(&body) {
            return Err(Unread::Silent(words));
        }
        let data = body.get("data").and_then(Value::as_array).cloned();
        data.ok_or_else(|| Unread::Silent(format!("no list of {rtype}")))
    }

    pub(super) async fn areas(&self) -> Result<Vec<Value>, Unread> {
        self.list("entertainment_configuration").await
    }

    pub(super) async fn make_area(&self, body: &Value) -> Answer {
        let url = format!(
            "https://{}/clip/v2/resource/entertainment_configuration",
            self.ip
        );
        self.write(self.client.post(url).json(body)).await
    }

    pub(super) async fn change_area(&self, id: &str, body: &Value) -> Answer {
        match clip_url(&self.ip, "entertainment_configuration", id) {
            Ok(url) => self.write(self.client.put(url).json(body)).await,
            Err(reason) => Answer::Refused(reason),
        }
    }

    pub(super) async fn delete_area(&self, id: &str) -> Answer {
        match clip_url(&self.ip, "entertainment_configuration", id) {
            Ok(url) => self.write(self.client.delete(url)).await,
            Err(reason) => Answer::Refused(reason),
        }
    }

    async fn write(&self, request: RequestBuilder) -> Answer {
        let answer = send_clip(request, &self.key).await;
        // Done or not, a list read before this may be out of date.
        invalidate_hue_area_cache();
        match answer {
            Ok(response) => {
                let body = read_body(response).await.unwrap_or_default();
                let body: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
                Answer::Took {
                    id: body
                        .pointer("/data/0/rid")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    words: words_of(&body),
                }
            }
            Err(ClipFailure::Send(error)) => Answer::Silent(send_error_text(&error)),
            Err(ClipFailure::Refused(fault)) => match fault {
                HueHttpFault::AuthInvalid => Answer::Auth,
                HueHttpFault::ServerError {
                    status: FULL_STATUS,
                } => Answer::Full,
                other => Answer::Refused(other.to_string()),
            },
        }
    }
}

/// One light of an area: its entertainment service and where it stands.
#[derive(Clone, Debug)]
pub(super) struct Held {
    pub service_id: String,
    pub points: Vec<HueAreaPoint>,
    /// The entry as the bridge gave it, which a write sends back with new points.
    pub entry: Value,
}

impl Held {
    pub(super) fn new(service_id: &str, points: Vec<HueAreaPoint>) -> Self {
        Self {
            service_id: service_id.to_string(),
            points,
            entry: json!({ "service": { "rid": service_id, "rtype": "entertainment" } }),
        }
    }

    /// Its share of the brightness, where that is not all of it.
    pub(super) fn balance(&self) -> Option<f64> {
        let factor = self.entry.get("equalization_factor")?.as_f64()?;
        (factor != 1.0).then_some(factor)
    }

    /// The entry of a full list, for a PUT.
    pub(super) fn written(&self) -> Value {
        let mut entry = self.entry.clone();
        entry["positions"] = json!(self.points);
        // Deprecated mirror of the first point; kept in step where the bridge has one.
        if entry.get("position").is_some() {
            entry["position"] = json!(self.points.first());
        }
        entry
    }
}

#[derive(Clone, Debug)]
pub(super) struct Area {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub lights: Vec<Held>,
    /// Somebody streams to it, this app or another.
    pub is_streamed: bool,
    pub channels: Vec<HueAreaChannelPlace>,
    /// The lamp that passes the stream on, where it was chosen by hand, and its id.
    pub chosen_relay: Option<Value>,
    pub relay_lamp: Option<String>,
}

fn text(item: &Value, path: &str) -> String {
    let found = item.pointer(path).and_then(Value::as_str);
    found.unwrap_or_default().to_string()
}

fn array<'a>(item: &'a Value, path: &str) -> &'a [Value] {
    let found = item.pointer(path).and_then(Value::as_array);
    found.map_or(&[], Vec::as_slice)
}

fn point(at: &Value) -> HueAreaPoint {
    let axis = |name: &str| at.get(name).and_then(Value::as_f64).unwrap_or(0.0);
    HueAreaPoint {
        x: axis("x"),
        y: axis("y"),
        z: axis("z"),
    }
}

impl Area {
    pub(super) fn read(item: &Value) -> Self {
        let held = |entry: &Value| {
            let service_id = entry.pointer("/service/rid")?.as_str()?.to_string();
            Some(Held {
                service_id,
                points: array(entry, "/positions").iter().map(point).collect(),
                entry: entry.clone(),
            })
        };
        let channel = |channel: &Value| {
            let id = channel.get("channel_id")?.as_u64()?;
            let (position_x, position_y, position_z) = parse_channel_position(channel);
            Some(HueAreaChannelPlace {
                channel_id: u8::try_from(id).ok()?,
                light_key: light_key(array(channel, "/members")),
                position_x,
                position_y,
                position_z,
            })
        };
        let is_chosen = !matches!(text(item, RELAY_MODE).as_str(), "" | RELAY_BY_ITSELF);
        let relay = item.get("stream_proxy").filter(|_| is_chosen);
        Self {
            id: text(item, "/id"),
            name: text(item, "/metadata/name"),
            kind: text(item, "/configuration_type"),
            lights: array(item, "/locations/service_locations")
                .iter()
                .filter_map(held)
                .collect(),
            is_streamed: text(item, "/status") == "active"
                || item
                    .get("active_streamer")
                    .is_some_and(|who| !who.is_null()),
            channels: array(item, "/channels")
                .iter()
                .filter_map(channel)
                .collect(),
            relay_lamp: relay.map(|_| text(item, RELAY_LAMP)),
            chosen_relay: relay.cloned(),
        }
    }

    pub(super) fn find(areas: &[Value], id: &str) -> Option<Self> {
        let is_it = |item: &&Value| item.get("id").and_then(Value::as_str) == Some(id);
        areas.iter().find(is_it).map(Self::read)
    }

    pub(super) fn light(&self, service_id: &str) -> Option<&Held> {
        self.lights
            .iter()
            .find(|light| light.service_id == service_id)
    }

    /// Of what a save can change: the name, the lights and their places. The same for
    /// the same area however the bridge orders its lights.
    pub(super) fn revision(&self) -> String {
        let steps = |at: f64| (at * 100_000.0).round() as i64;
        let mut lights: Vec<_> = self
            .lights
            .iter()
            .map(|light| {
                let points = light.points.iter();
                let points = points.map(|p| [p.x, p.y, p.z].map(steps));
                (light.service_id.as_str(), points.collect::<Vec<_>>())
            })
            .collect();
        lights.sort();
        let mut hasher = DefaultHasher::new();
        (&self.name, lights).hash(&mut hasher);
        format!("{:016x}", hasher.finish())
    }
}

pub(super) fn ids_of(areas: &[Value]) -> Vec<String> {
    areas.iter().map(|area| text(area, "/id")).collect()
}
