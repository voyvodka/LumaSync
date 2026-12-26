//! The channel map's light names and its Identify blink. Names come from one
//! bulk `GET /clip/v2/resource/light`. Identify asks the bridge while nothing
//! streams, and the running stream's own sender while one does. See
//! docs/architecture/hue.md ("Light names and Identify").

use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use log::{info, warn};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;
use tokio::sync::oneshot;

use super::super::hue_http::HueHttpFault;
use super::super::status::CommandStatus;
use super::credential_store::effective_hue_app_key;
use super::pulse::PulseRequest;
use super::sender::{RequestPacer, HUE_HTTP_FALLBACK_MAX_REQUESTS_PER_SEC};
use super::state_store::{acquire_hue_runtime, HueRuntimeStateStore};
use super::transport::{
    async_client_for_key, clip_errors, clip_url, is_safe_resource_id, is_valid_bridge_addr,
    read_body, send_clip, ClipFailure,
};

/// More ids than any entertainment area holds; a longer list is refused
/// rather than walked, so the webview cannot queue minutes of bridge writes.
pub(crate) const HUE_LIGHT_REQUEST_MAX_IDS: usize = 64;

/// One light as the Hue app names it.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HueLightName {
    pub id: String,
    pub name: String,
    /// CLIP v2 `metadata.archetype`, the bridge's spelling — an open set the frontend maps to a
    /// lamp's shape, never a code Rust acts on.
    pub archetype: Option<String>,
}

/// Result of `get_hue_light_names`. `lights` is empty on every failure arm.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HueLightNamesResponse {
    pub status: CommandStatus,
    pub lights: Vec<HueLightName>,
}

/// Sole constructor for the names status, so the contract verifier can
/// harvest its codes from one call shape.
fn light_names_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus {
        code: code.to_string(),
        message: message.to_string(),
        details,
    }
}

/// Sole constructor for the identify status.
fn identify_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus {
        code: code.to_string(),
        message: message.to_string(),
        details,
    }
}

/// Why the bulk read gave nothing back.
#[derive(Debug)]
pub(crate) enum LightsReadError {
    AuthInvalid,
    Other(String),
}

/// Every light on the bridge in one request — no light budget spent.
async fn read_bridge_lights(
    bridge_ip: &str,
    username: &str,
) -> Result<Vec<Value>, LightsReadError> {
    let client = async_client_for_key(username).map_err(LightsReadError::Other)?;
    let request = client.get(format!("https://{bridge_ip}/clip/v2/resource/light"));
    let response = send_clip(request, username)
        .await
        .map_err(|failure| match failure {
            ClipFailure::Refused(HueHttpFault::AuthInvalid) => LightsReadError::AuthInvalid,
            other => LightsReadError::Other(other.to_string()),
        })?;
    let body = read_body(response).await.map_err(LightsReadError::Other)?;
    let parsed: Value =
        serde_json::from_str(&body).map_err(|error| LightsReadError::Other(error.to_string()))?;
    parsed
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .ok_or_else(|| LightsReadError::Other("light list carried no data array".to_string()))
}

fn light_id(item: &Value) -> Option<&str> {
    item.get("id").and_then(Value::as_str)
}

/// The names of `wanted`, in the order asked for. A light the bridge does not
/// list, or lists without a name, is left out rather than named by its id.
fn names_for(lights: &[Value], wanted: &[String]) -> Vec<HueLightName> {
    let by_id: HashMap<&str, &Value> = lights
        .iter()
        .filter_map(|item| Some((light_id(item)?, item)))
        .collect();
    let mut out: Vec<HueLightName> = Vec::new();
    for id in wanted {
        if out.iter().any(|named| &named.id == id) {
            continue;
        }
        let item = by_id.get(id.as_str());
        let name = item
            .and_then(|item| item.pointer("/metadata/name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty());
        if let Some(name) = name {
            let archetype = item
                .and_then(|item| item.pointer("/metadata/archetype"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|archetype| !archetype.is_empty())
                .map(str::to_string);
            out.push(HueLightName {
                id: id.clone(),
                name: name.to_string(),
                archetype,
            });
        }
    }
    out
}

/// The owning devices of `wanted`, deduplicated in the order asked for.
fn owner_devices(lights: &[Value], wanted: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for item in lights {
        let Some(id) = light_id(item) else { continue };
        if !wanted.iter().any(|w| w == id) {
            continue;
        }
        let owner = item
            .get("owner")
            .filter(|owner| owner.get("rtype").and_then(Value::as_str) == Some("device"))
            .and_then(|owner| owner.get("rid"))
            .and_then(Value::as_str)
            .filter(|rid| is_safe_resource_id(rid));
        if let Some(owner) = owner {
            if !out.iter().any(|known| known == owner) {
                out.push(owner.to_string());
            }
        }
    }
    // The bridge's own order is arbitrary; blink in the order the row lists.
    out.sort_by_key(|device| {
        lights
            .iter()
            .find(|item| {
                item.pointer("/owner/rid").and_then(Value::as_str) == Some(device.as_str())
            })
            .and_then(light_id)
            .and_then(|id| wanted.iter().position(|w| w == id))
            .unwrap_or(usize::MAX)
    });
    out
}

fn checked_ids(light_ids: Vec<String>) -> Result<Vec<String>, String> {
    if light_ids.len() > HUE_LIGHT_REQUEST_MAX_IDS {
        return Err(format!(
            "{} light ids asked for; at most {HUE_LIGHT_REQUEST_MAX_IDS} are served.",
            light_ids.len()
        ));
    }
    if let Some(bad) = light_ids.iter().find(|id| !is_safe_resource_id(id)) {
        return Err(format!("`{bad}` is not a CLIP v2 resource id."));
    }
    Ok(light_ids)
}

/// The names body, bridge address already checked.
async fn light_names_from_bridge(
    bridge_ip: &str,
    username: &str,
    light_ids: Vec<String>,
) -> HueLightNamesResponse {
    let failed = |status: CommandStatus| HueLightNamesResponse {
        status,
        lights: Vec::new(),
    };
    let light_ids = match checked_ids(light_ids) {
        Ok(ids) => ids,
        Err(reason) => {
            return failed(light_names_status(
                "HUE_LIGHT_NAMES_FAILED",
                "Could not read the Hue light names.",
                Some(reason),
            ))
        }
    };
    if username.is_empty() {
        return failed(light_names_status(
            "AUTH_INVALID_RE_PAIR_REQUIRED",
            "No Hue application key is stored. Re-pair the bridge to continue.",
            Some("No key in the keychain or the request; the bridge was not asked.".to_string()),
        ));
    }
    match read_bridge_lights(bridge_ip, username).await {
        Ok(lights) => HueLightNamesResponse {
            status: light_names_status("HUE_LIGHT_NAMES_OK", "Hue light names loaded.", None),
            lights: names_for(&lights, &light_ids),
        },
        Err(LightsReadError::AuthInvalid) => failed(light_names_status(
            "AUTH_INVALID_RE_PAIR_REQUIRED",
            "Hue bridge rejected our credentials. Re-pair the bridge to continue.",
            None,
        )),
        Err(LightsReadError::Other(reason)) => {
            warn!("[hue-lights] light names not read: {reason}");
            failed(light_names_status(
                "HUE_LIGHT_NAMES_FAILED",
                "Could not read the Hue light names.",
                Some(reason),
            ))
        }
    }
}

/// Names for the lights in `light_ids`, from one read of the bridge's lights.
/// The caller caches the answer; nothing here polls.
#[tauri::command]
pub async fn get_hue_light_names(
    bridge_ip: String,
    username: String,
    light_ids: Vec<String>,
) -> Result<HueLightNamesResponse, String> {
    if !is_valid_bridge_addr(&bridge_ip) {
        return Ok(HueLightNamesResponse {
            status: light_names_status(
                "HUE_LIGHT_NAMES_FAILED",
                "Could not read the Hue light names.",
                Some(format!(
                    "`{bridge_ip}` is not a local-network bridge address."
                )),
            ),
            lights: Vec::new(),
        });
    }
    let username = effective_hue_app_key(&username);
    Ok(light_names_from_bridge(&bridge_ip, &username, light_ids).await)
}

// ---------------------------------------------------------------------------
// Identify
// ---------------------------------------------------------------------------

/// Identify writes share one pacer at the light budget, across every press.
fn identify_pacer() -> &'static tokio::sync::Mutex<RequestPacer> {
    static PACER: OnceLock<tokio::sync::Mutex<RequestPacer>> = OnceLock::new();
    PACER.get_or_init(|| {
        tokio::sync::Mutex::new(RequestPacer::new(HUE_HTTP_FALLBACK_MAX_REQUESTS_PER_SEC))
    })
}

/// How long a blink through the stream may take to begin. A press on another
/// light first lets the running pulse end, about 1.3 s.
const PULSE_START_TIMEOUT: Duration = Duration::from_secs(2);

/// What the running stream made of a blink.
#[derive(Debug, PartialEq)]
enum StreamBlink {
    /// Nothing streams or is about to: the bridge can be asked.
    NoStream,
    /// A stream owns the lights and cannot blink any of these.
    Blocked,
    /// It blinks them, all but `missing`.
    Blinks { missing: Vec<String> },
    /// It took the request and never showed it.
    NotShown(&'static str),
}

/// Asks the stream's sender to blink `light_ids`, and waits until it does.
///
/// Decided by the stream, never by `Running`: the status poll marks a live
/// stream `Reconnecting`. No sender handle is kept, or a stop would wait for
/// this to let go of it.
async fn blink_in_stream(store: &HueRuntimeStateStore, light_ids: &[String]) -> StreamBlink {
    let (missing, heard) = {
        let owner = acquire_hue_runtime(&store.runtime);
        let Some(stream) = owner.active_stream.as_ref() else {
            return if owner.state.is_active() {
                StreamBlink::Blocked
            } else {
                StreamBlink::NoStream
            };
        };
        let streamed = |id: &String| stream.channels.iter().any(|c| c.light_ids.contains(id));
        let missing: Vec<String> = light_ids
            .iter()
            .filter(|id| !streamed(id))
            .cloned()
            .collect();
        // A gradient light has a channel per segment; all of them blink.
        let channels: Vec<usize> = stream
            .channels
            .iter()
            .enumerate()
            .filter(|(_, channel)| channel.light_ids.iter().any(|id| light_ids.contains(id)))
            .map(|(index, _)| index)
            .collect();
        // The HTTP fallback has no frame to lay a blink over.
        if channels.is_empty() || !stream.uses_dtls {
            return StreamBlink::Blocked;
        }
        let (request, heard) = PulseRequest::new(channels);
        if !stream.color_sender.put_pulse(request) {
            return StreamBlink::Blocked;
        }
        (missing, heard)
    };
    match wait_for_pulse(heard, PULSE_START_TIMEOUT).await {
        Ok(()) => StreamBlink::Blinks { missing },
        Err(reason) => StreamBlink::NotShown(reason),
    }
}

async fn wait_for_pulse(
    mut heard: oneshot::Receiver<()>,
    timeout: Duration,
) -> Result<(), &'static str> {
    match tokio::time::timeout(timeout, &mut heard).await {
        Ok(Ok(())) => Ok(()),
        Ok(Err(_)) => Err("The stream ended, or another blink was asked for first."),
        Err(_) => give_up_on_pulse(heard),
    }
}

/// The sender may start just as the wait ends: closed first, so it cannot
/// start later, then read once more, so a light that blinks is never reported
/// as one that did not.
fn give_up_on_pulse(mut heard: oneshot::Receiver<()>) -> Result<(), &'static str> {
    heard.close();
    heard
        .try_recv()
        .map_err(|_| "The stream did not take the blink in time.")
}

fn identify_blocked() -> CommandStatus {
    identify_status(
        "HUE_IDENTIFY_BLOCKED_STREAMING",
        "The Hue stream cannot blink this light now; try again shortly, or stop Hue first.",
        None,
    )
}

fn lights_are_streamed(store: &HueRuntimeStateStore) -> bool {
    let owner = acquire_hue_runtime(&store.runtime);
    owner.state.is_active() || owner.active_stream.is_some()
}

enum IdentifyPut {
    Ok,
    Throttled(Option<u64>),
    AuthInvalid,
    Failed(String),
}

/// How long an identified light blinks, by the bridge's signal or in a running stream.
/// `HUE_IDENTIFY_SIGNAL_MS` in `src/shared/contracts/hue.ts`: the button says it is blinking for
/// as long.
pub const HUE_IDENTIFY_SIGNAL_MS: u64 = 4000;

/// What one identify asks the bridge for. A light that lists the `on_off` signal toggles for a few
/// seconds; anything else gets the device's own identify, which is one breathe cycle — easy to miss
/// on a light already at full brightness, which is why it is only the fallback.
#[derive(Debug, PartialEq)]
enum IdentifyTarget {
    Signal(String),
    Device(String),
}

fn signals_on_off(light: &Value) -> bool {
    light
        .pointer("/signaling/signal_values")
        .and_then(Value::as_array)
        .is_some_and(|values| values.iter().any(|value| value == "on_off"))
}

/// The requests for `wanted`, in the order the row lists them: a signal per light that can, the
/// owning device (once) for each that cannot.
fn identify_targets(lights: &[Value], wanted: &[String]) -> Vec<IdentifyTarget> {
    let signalling: Vec<String> = wanted
        .iter()
        .filter(|id| {
            lights
                .iter()
                .any(|item| light_id(item) == Some(id.as_str()) && signals_on_off(item))
        })
        .cloned()
        .collect();
    let rest: Vec<String> = wanted
        .iter()
        .filter(|id| !signalling.contains(id))
        .cloned()
        .collect();
    signalling
        .into_iter()
        .map(IdentifyTarget::Signal)
        .chain(
            owner_devices(lights, &rest)
                .into_iter()
                .map(IdentifyTarget::Device),
        )
        .collect()
}

async fn put_identify(
    client: &reqwest::Client,
    bridge_ip: &str,
    username: &str,
    target: &IdentifyTarget,
) -> IdentifyPut {
    let (endpoint, body) = match target {
        IdentifyTarget::Signal(light) => (
            clip_url(bridge_ip, "light", light),
            json!({ "signaling": { "signal": "on_off", "duration": HUE_IDENTIFY_SIGNAL_MS } }),
        ),
        IdentifyTarget::Device(device) => (
            clip_url(bridge_ip, "device", device),
            json!({ "identify": { "action": "identify" } }),
        ),
    };
    let request = match endpoint {
        Ok(endpoint) => client.put(endpoint).json(&body),
        Err(reason) => return IdentifyPut::Failed(reason),
    };
    let response = match send_clip(request, username).await {
        Ok(response) => response,
        Err(ClipFailure::Refused(HueHttpFault::AuthInvalid)) => return IdentifyPut::AuthInvalid,
        Err(ClipFailure::Refused(HueHttpFault::RateLimited { retry_after_ms, .. })) => {
            return IdentifyPut::Throttled(retry_after_ms)
        }
        Err(failure) => return IdentifyPut::Failed(failure.to_string()),
    };
    let body = read_body(response).await.unwrap_or_default();
    match clip_errors(&serde_json::from_str(&body).unwrap_or_default()) {
        Some(errors) => IdentifyPut::Failed(json!(errors).to_string()),
        None => IdentifyPut::Ok,
    }
}

/// The lights `target` stands for, out of `wanted`.
fn lights_of(target: &IdentifyTarget, lights: &[Value], wanted: &[String]) -> Vec<String> {
    match target {
        IdentifyTarget::Signal(light) => vec![light.clone()],
        IdentifyTarget::Device(device) => wanted
            .iter()
            .filter(|id| owner_devices(lights, std::slice::from_ref(id)).contains(device))
            .cloned()
            .collect(),
    }
}

/// How a whole press ended: some of it may have gone to the bridge and the
/// rest to a stream that came up meanwhile.
fn identify_outcome(identified: usize, failures: Vec<String>) -> CommandStatus {
    if failures.is_empty() {
        identify_status("HUE_IDENTIFY_OK", "The light blinks.", None)
    } else if identified > 0 {
        identify_status(
            "HUE_IDENTIFY_PARTIAL",
            "Some of the lights did not blink.",
            Some(failures.join("; ")),
        )
    } else {
        identify_status(
            "HUE_IDENTIFY_FAILED",
            "No Hue light was identified.",
            Some(failures.join("; ")),
        )
    }
}

fn not_in_stream(missing: &[String]) -> Vec<String> {
    missing
        .iter()
        .map(|id| format!("{id}: not in the running stream"))
        .collect()
}

/// The identify body, bridge address already checked.
async fn identify_lights_on_bridge(
    bridge_ip: &str,
    username: &str,
    light_ids: Vec<String>,
    runtime: &HueRuntimeStateStore,
) -> CommandStatus {
    let light_ids = match checked_ids(light_ids) {
        Ok(ids) if !ids.is_empty() => ids,
        Ok(_) => {
            return identify_status(
                "HUE_IDENTIFY_FAILED",
                "No Hue light was identified.",
                Some("No light ids were given.".to_string()),
            )
        }
        Err(reason) => {
            return identify_status(
                "HUE_IDENTIFY_FAILED",
                "No Hue light was identified.",
                Some(reason),
            )
        }
    };
    match blink_in_stream(runtime, &light_ids).await {
        StreamBlink::NoStream => {}
        StreamBlink::Blocked => return identify_blocked(),
        StreamBlink::Blinks { missing } => {
            info!(
                "[hue-lights] identify: blinking through the stream, {}/{} light(s) in it",
                light_ids.len() - missing.len(),
                light_ids.len()
            );
            return identify_outcome(light_ids.len() - missing.len(), not_in_stream(&missing));
        }
        StreamBlink::NotShown(reason) => {
            warn!("[hue-lights] identify: no blink through the stream: {reason}");
            return identify_outcome(0, vec![reason.to_string()]);
        }
    }
    if username.is_empty() {
        return identify_status(
            "AUTH_INVALID_RE_PAIR_REQUIRED",
            "No Hue application key is stored. Re-pair the bridge to continue.",
            Some("No key in the keychain or the request; the bridge was not asked.".to_string()),
        );
    }
    let lights = match read_bridge_lights(bridge_ip, username).await {
        Ok(lights) => lights,
        Err(LightsReadError::AuthInvalid) => {
            return identify_status(
                "AUTH_INVALID_RE_PAIR_REQUIRED",
                "Hue bridge rejected our credentials. Re-pair the bridge to continue.",
                None,
            )
        }
        Err(LightsReadError::Other(reason)) => {
            return identify_status(
                "HUE_IDENTIFY_FAILED",
                "No Hue light was identified.",
                Some(reason),
            )
        }
    };
    let targets = identify_targets(&lights, &light_ids);
    if targets.is_empty() {
        return identify_status(
            "HUE_IDENTIFY_FAILED",
            "No Hue light was identified.",
            Some("The bridge lists none of these lights.".to_string()),
        );
    }
    let client = match async_client_for_key(username) {
        Ok(client) => client,
        Err(reason) => {
            return identify_status(
                "HUE_IDENTIFY_FAILED",
                "No Hue light was identified.",
                Some(reason),
            )
        }
    };

    let mut pacer = identify_pacer().lock().await;
    let mut identified = 0_usize;
    let mut failures: Vec<String> = Vec::new();
    // The lights not reached yet when a stream took them over.
    let mut taken_over: Vec<String> = Vec::new();
    'targets: for (index, target) in targets.iter().enumerate() {
        let mut throttled_once = false;
        loop {
            let wait = pacer.time_until_slot(Instant::now());
            if !wait.is_zero() {
                tokio::time::sleep(wait).await;
            }
            if lights_are_streamed(runtime) {
                taken_over = targets[index..]
                    .iter()
                    .flat_map(|target| lights_of(target, &lights, &light_ids))
                    .collect();
                break 'targets;
            }
            pacer.consume(Instant::now());
            match put_identify(&client, bridge_ip, username, target).await {
                IdentifyPut::Ok => {
                    pacer.on_success();
                    identified += 1;
                }
                IdentifyPut::Throttled(retry_after_ms) if !throttled_once => {
                    pacer.on_throttle(retry_after_ms);
                    throttled_once = true;
                    continue;
                }
                IdentifyPut::Throttled(_) => failures.push(format!("{target:?}: throttled")),
                IdentifyPut::AuthInvalid => {
                    return identify_status(
                        "AUTH_INVALID_RE_PAIR_REQUIRED",
                        "Hue bridge rejected our credentials. Re-pair the bridge to continue.",
                        None,
                    )
                }
                IdentifyPut::Failed(reason) => failures.push(format!("{target:?}: {reason}")),
            }
            break;
        }
    }
    // Before the stream is waited for: another press must not queue behind it.
    drop(pacer);

    if !taken_over.is_empty() {
        match blink_in_stream(runtime, &taken_over).await {
            StreamBlink::Blinks { missing } => {
                identified += taken_over.len() - missing.len();
                failures.extend(not_in_stream(&missing));
            }
            StreamBlink::NotShown(reason) => failures.push(reason.to_string()),
            StreamBlink::Blocked | StreamBlink::NoStream if identified == 0 => {
                return identify_blocked()
            }
            StreamBlink::Blocked | StreamBlink::NoStream => {
                failures.push(format!("{}: a Hue stream took over", taken_over.join(", ")));
            }
        }
    }

    info!(
        "[hue-lights] identify: {identified} blinked, {} left to a stream ({:?})",
        taken_over.len(),
        targets
    );
    identify_outcome(identified, failures)
}

/// Blink the lights in `light_ids`. A running stream pulses its own lights and refuses the rest;
/// with none, the bridge toggles a light that can for a few seconds and runs its device's identify
/// where not.
#[tauri::command]
pub async fn identify_hue_lights(
    bridge_ip: String,
    username: String,
    light_ids: Vec<String>,
    runtime_state: State<'_, HueRuntimeStateStore>,
) -> Result<CommandStatus, String> {
    if !is_valid_bridge_addr(&bridge_ip) {
        return Ok(identify_status(
            "HUE_IDENTIFY_FAILED",
            "No Hue light was identified.",
            Some(format!(
                "`{bridge_ip}` is not a local-network bridge address."
            )),
        ));
    }
    let username = effective_hue_app_key(&username);
    Ok(identify_lights_on_bridge(&bridge_ip, &username, light_ids, runtime_state.inner()).await)
}
