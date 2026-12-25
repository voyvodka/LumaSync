//! What is found becomes a light, or the new device of one that is there. Nothing of it is built yet but
//! the border: the commands, and what each can come to with its code.

use log::warn;
use tauri::{AppHandle, Runtime};

use super::list::{note_search, snapshot};
use super::wire::{
    FindLightResult, LightDeviceResult, LightReason, LightSearchState, LightsSnapshot,
    NetworkLightBrand, UsbLightBrand,
};
use crate::commands::status::CommandStatus;

// One constructor for each command: the contract check reads its codes there.

fn find_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

fn add_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

fn replace_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

/// What `find_light_at` comes to.
#[derive(Clone, Debug)]
#[cfg_attr(not(test), expect(dead_code, reason = "no address is asked yet"))]
pub(super) enum Find {
    /// By its `found_id`.
    Found(String),
    AddressInvalid,
    NoAnswer(Option<String>),
    OtherDevice(Option<String>),
    NotBuilt,
}

impl Find {
    pub(super) fn answer(self, snapshot: LightsSnapshot) -> FindLightResult {
        let mut found_id = None;
        let status = match self {
            Self::Found(id) => {
                found_id = Some(id);
                find_status("LIGHT_FOUND", "There is a light at the address.", None)
            }
            Self::AddressInvalid => find_status(
                "LIGHT_ADDRESS_INVALID",
                "This is no address in the local network.",
                None,
            ),
            Self::NoAnswer(details) => find_status(
                "LIGHT_NO_ANSWER",
                "Nothing answered at the address.",
                details,
            ),
            Self::OtherDevice(details) => find_status(
                "LIGHT_OTHER_DEVICE",
                "What answered is no light of this brand.",
                details,
            ),
            Self::NotBuilt => find_status(
                "LIGHT_NOT_BUILT",
                "This build cannot ask an address yet.",
                None,
            ),
        };
        FindLightResult {
            status,
            found_id,
            snapshot,
        }
    }
}

/// What `add_light` comes to.
#[derive(Clone, Debug)]
#[cfg_attr(not(test), expect(dead_code, reason = "nothing is added yet"))]
pub(super) enum Add {
    /// By the light's id, as in `AlreadyAdded`.
    Added(String),
    AlreadyAdded(String),
    Gone,
    NotOpened(LightReason, Option<String>),
    LimitReached,
    NotSaved(String),
    NotBuilt,
}

impl Add {
    pub(super) fn answer(self, snapshot: LightsSnapshot) -> LightDeviceResult {
        let (mut light_id, mut reason) = (None, None);
        let status = match self {
            Self::Added(id) => {
                light_id = Some(id);
                add_status("LIGHT_ADDED", "The light was added.", None)
            }
            Self::AlreadyAdded(id) => {
                light_id = Some(id);
                add_status(
                    "LIGHT_ALREADY_ADDED",
                    "The device is a light already.",
                    None,
                )
            }
            Self::Gone => add_status("LIGHT_GONE", "The device is not there any more.", None),
            Self::NotOpened(why, details) => {
                reason = Some(why);
                add_status(
                    "LIGHT_NOT_OPENED",
                    "The device could not be opened.",
                    details,
                )
            }
            Self::LimitReached => {
                add_status("LIGHT_LIMIT_REACHED", "There are too many lights.", None)
            }
            Self::NotSaved(error) => {
                add_status("LIGHT_NOT_SAVED", "The light was not saved.", Some(error))
            }
            Self::NotBuilt => add_status(
                "LIGHT_NOT_BUILT",
                "This build cannot add a light yet.",
                None,
            ),
        };
        LightDeviceResult {
            status,
            light_id,
            reason,
            snapshot,
        }
    }
}

/// What `replace_light` comes to.
#[derive(Clone, Debug)]
#[cfg_attr(not(test), expect(dead_code, reason = "nothing is replaced yet"))]
pub(super) enum Replace {
    /// By the light's id, as in `AlreadyAdded`.
    Replaced(String),
    AlreadyAdded(String),
    Gone,
    NotOpened(LightReason, Option<String>),
    NotFound,
    Unsupported,
    NotSaved(String),
    NotBuilt,
}

impl Replace {
    pub(super) fn answer(self, snapshot: LightsSnapshot) -> LightDeviceResult {
        let (mut light_id, mut reason) = (None, None);
        let status = match self {
            Self::Replaced(id) => {
                light_id = Some(id);
                replace_status("LIGHT_REPLACED", "The light has the new device.", None)
            }
            Self::AlreadyAdded(id) => {
                light_id = Some(id);
                replace_status(
                    "LIGHT_ALREADY_ADDED",
                    "The device is a light already.",
                    None,
                )
            }
            Self::Gone => replace_status("LIGHT_GONE", "The device is not there any more.", None),
            Self::NotOpened(why, details) => {
                reason = Some(why);
                replace_status(
                    "LIGHT_NOT_OPENED",
                    "The device could not be opened.",
                    details,
                )
            }
            Self::NotFound => replace_status("LIGHT_NOT_FOUND", "There is no such light.", None),
            Self::Unsupported => replace_status(
                "LIGHT_UNSUPPORTED",
                "The Hue Bridge is paired on its own page.",
                None,
            ),
            Self::NotSaved(error) => {
                replace_status("LIGHT_NOT_SAVED", "The change was not saved.", Some(error))
            }
            Self::NotBuilt => replace_status(
                "LIGHT_NOT_BUILT",
                "This build cannot replace a device yet.",
                None,
            ),
        };
        LightDeviceResult {
            status,
            light_id,
            reason,
            snapshot,
        }
    }
}

/// Looks for lights on the network until a while after it was last asked for.
#[tauri::command]
pub async fn start_light_search<R: Runtime>(app: AppHandle<R>) -> LightsSnapshot {
    warn!("[lights] the search is not built yet");
    note_search(&app, LightSearchState::Failed);
    snapshot(&app)
}

#[tauri::command]
pub async fn stop_light_search<R: Runtime>(app: AppHandle<R>) -> LightsSnapshot {
    note_search(&app, LightSearchState::Idle);
    snapshot(&app)
}

/// Asks one address. What answers joins what was found.
#[tauri::command]
pub async fn find_light_at<R: Runtime>(
    app: AppHandle<R>,
    brand: NetworkLightBrand,
    address: String,
) -> FindLightResult {
    let _ = (brand, address);
    Find::NotBuilt.answer(snapshot(&app))
}

/// Makes a found device a light of its own, switched on.
#[tauri::command]
pub async fn add_light<R: Runtime>(
    app: AppHandle<R>,
    found_id: String,
    brand: Option<UsbLightBrand>,
) -> LightDeviceResult {
    let _ = (found_id, brand);
    Add::NotBuilt.answer(snapshot(&app))
}

/// Gives a light the device that was found in place of its own.
#[tauri::command]
pub async fn replace_light<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    found_id: String,
    brand: Option<UsbLightBrand>,
) -> LightDeviceResult {
    let _ = (id, found_id, brand);
    Replace::NotBuilt.answer(snapshot(&app))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn empty() -> LightsSnapshot {
        LightsSnapshot::default()
    }

    #[test]
    fn a_find_names_the_device_only_when_there_is_one() {
        for (find, code, found) in [
            (Find::Found("a".into()), "LIGHT_FOUND", json!("a")),
            (Find::AddressInvalid, "LIGHT_ADDRESS_INVALID", json!(null)),
            (Find::NoAnswer(None), "LIGHT_NO_ANSWER", json!(null)),
            (Find::OtherDevice(None), "LIGHT_OTHER_DEVICE", json!(null)),
        ] {
            let answer = json!(find.answer(empty()));
            assert_eq!(answer["status"]["code"], code);
            assert_eq!(answer["foundId"], found, "{code}");
        }
    }

    #[test]
    fn an_add_and_a_replace_say_which_light_and_why_not() {
        let busy = || (LightReason::PortInUse, Some("CONNECT_IO_ERROR".to_string()));
        let desk = || "desk".to_string();
        let (light, none, port) = (json!("desk"), json!(null), json!("portInUse"));
        for (answer, code, id, reason) in [
            (
                Add::Added(desk()).answer(empty()),
                "LIGHT_ADDED",
                &light,
                &none,
            ),
            (
                Add::AlreadyAdded(desk()).answer(empty()),
                "LIGHT_ALREADY_ADDED",
                &light,
                &none,
            ),
            (Add::Gone.answer(empty()), "LIGHT_GONE", &none, &none),
            (
                Add::NotOpened(busy().0, busy().1).answer(empty()),
                "LIGHT_NOT_OPENED",
                &none,
                &port,
            ),
            (
                Add::LimitReached.answer(empty()),
                "LIGHT_LIMIT_REACHED",
                &none,
                &none,
            ),
            (
                Add::NotSaved("full".into()).answer(empty()),
                "LIGHT_NOT_SAVED",
                &none,
                &none,
            ),
            (
                Replace::Replaced(desk()).answer(empty()),
                "LIGHT_REPLACED",
                &light,
                &none,
            ),
            (
                Replace::AlreadyAdded(desk()).answer(empty()),
                "LIGHT_ALREADY_ADDED",
                &light,
                &none,
            ),
            (Replace::Gone.answer(empty()), "LIGHT_GONE", &none, &none),
            (
                Replace::NotOpened(busy().0, busy().1).answer(empty()),
                "LIGHT_NOT_OPENED",
                &none,
                &port,
            ),
            (
                Replace::NotFound.answer(empty()),
                "LIGHT_NOT_FOUND",
                &none,
                &none,
            ),
            (
                Replace::Unsupported.answer(empty()),
                "LIGHT_UNSUPPORTED",
                &none,
                &none,
            ),
            (
                Replace::NotSaved("full".into()).answer(empty()),
                "LIGHT_NOT_SAVED",
                &none,
                &none,
            ),
        ] {
            let answer = json!(answer);
            assert_eq!(answer["status"]["code"], code);
            assert_eq!(
                (&answer["lightId"], &answer["reason"]),
                (id, reason),
                "{code}"
            );
        }
    }

    /// Both languages read these: a member of one alone fails here or in the contract's test.
    #[test]
    fn a_found_light_and_every_state_of_the_search_are_as_in_the_fixture() {
        use super::super::wire::{FoundLight, LightBrand};
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../src/shared/contracts/__tests__/fixtures/lights.json"
        ))
        .unwrap();
        let usb = FoundLight {
            found_id: "usb:COM11".into(),
            brands: vec![LightBrand::LumaSync, LightBrand::Adalight],
            device_name: Some("USB2.0-Serial".into()),
            address: "COM11".into(),
            device_zones: None,
            light_id: None,
            maybe_light_id: Some("desk".into()),
        };
        let wled = FoundLight {
            found_id: "wled:192.168.1.42".into(),
            brands: vec![LightBrand::Wled],
            device_name: Some("Desk Lamp".into()),
            address: "192.168.1.42".into(),
            device_zones: Some(120),
            light_id: Some("panel".into()),
            maybe_light_id: None,
        };
        assert_eq!(json!([usb, wled]), fixture["found"]);
        let states = [
            LightSearchState::Idle,
            LightSearchState::Searching,
            LightSearchState::Listening,
            LightSearchState::Unsupported,
            LightSearchState::Failed,
        ];
        assert_eq!(json!(states), fixture["search"]);
    }
}
