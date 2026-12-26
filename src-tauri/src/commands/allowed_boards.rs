//! The USB boards beyond the known ones that the user said are a strip's. Each yes is kept in the row of its
//! strip, so forgetting the strip, or giving it another device, takes it back.
//! docs/architecture/device-output.md, "A board nobody knows is asked about".

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Runtime};

use super::device_connection::is_supported_usb;
use super::shell_state::ShellStateStore;
use crate::lights::host::Plug;
use crate::models::led_strips;

/// The board a question is about, as a window names it. `UsbBoard` in `src/shared/contracts/device.ts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbBoard {
    pub vid: u16,
    pub pid: u16,
    pub serial_number: Option<String>,
}

impl UsbBoard {
    pub(crate) fn is(&self, plug: &Plug) -> bool {
        let there = (plug.vid, plug.pid, plug.serial.as_deref());
        (self.vid, self.pid, self.serial_number.as_deref()) == there
    }
}

/// What a strip's row keeps of a board that nobody knows; `None` for one that needs no yes. `asked` is the board
/// the user was asked about, `plug` what the system lists at the port, with its socket.
pub(crate) fn to_keep(asked: Option<UsbBoard>, plug: Option<Plug>) -> Option<Plug> {
    let is_it = |plug: &Plug| asked.as_ref().is_none_or(|board| board.is(plug));
    let kept = plug.filter(is_it).or_else(|| {
        asked.as_ref().map(|board| Plug {
            vid: board.vid,
            pid: board.pid,
            serial: board.serial_number.clone(),
            location: None,
        })
    })?;
    (!is_supported_usb(kept.vid, kept.pid)).then_some(kept)
}

pub(crate) fn to_saved(plug: &Plug) -> Value {
    json!({
        "vid": plug.vid,
        "pid": plug.pid,
        "serialNumber": plug.serial,
        "location": plug.location,
    })
}

fn from_saved(saved: &Value) -> Option<Plug> {
    let board = UsbBoard::deserialize(saved).ok()?;
    let location = saved.get("location").and_then(Value::as_str);
    Some(Plug {
        vid: board.vid,
        pid: board.pid,
        serial: board.serial_number,
        location: location.map(str::to_string),
    })
}

/// The yeses that hold now.
#[derive(Clone, Debug, Default)]
pub struct AllowedBoards {
    /// Each with the port of its strip.
    saved: Vec<(String, Plug)>,
    /// The board the user was asked about just now, for the one open that comes before the strip is saved.
    asked: Option<(String, UsbBoard)>,
}

impl AllowedBoards {
    pub fn saved<R: Runtime>(app: &AppHandle<R>) -> Self {
        let Some(store) = app.try_state::<ShellStateStore>() else {
            return Self::default();
        };
        let rows = store.with_state(|state| state.map(led_strips::allowed_boards));
        let read = |(port, board): (String, Value)| Some((port, from_saved(&board)?));
        Self {
            saved: rows.into_iter().flatten().filter_map(read).collect(),
            asked: None,
        }
    }

    pub fn and_asked(mut self, port: &str, board: Option<UsbBoard>) -> Self {
        self.asked = board.map(|board| (port.to_string(), board));
        self
    }

    /// The question was about another board than the one that is there: neither is opened, a known one no more
    /// than any other. `there` is `None` for a port without a USB id.
    pub(crate) fn asked_about_another(&self, port: &str, there: Option<&Plug>) -> bool {
        self.asked
            .as_ref()
            .is_some_and(|(at, board)| at != port || !there.is_some_and(|plug| board.is(plug)))
    }

    /// The very board, wherever it is plugged in. One that cannot be told from its like is allowed at the
    /// port and in the socket of its strip alone: a port name goes to whichever board comes first.
    pub(crate) fn allow(&self, port: &str, there: &Plug) -> bool {
        let is_asked = self
            .asked
            .as_ref()
            .is_some_and(|(at, board)| at == port && board.is(there));
        let is_saved = |(at, allowed): &(String, Plug)| {
            let is_its_like = (allowed.vid, allowed.pid) == (there.vid, there.pid);
            is_its_like
                && match (allowed.own_serial(), there.own_serial()) {
                    (Some(allowed), Some(serial)) => allowed == serial,
                    (None, None) => {
                        let sockets = allowed.location.as_ref().zip(there.location.as_ref());
                        at == port && sockets.is_none_or(|(its, this)| its == this)
                    }
                    _ => false,
                }
        };
        is_asked || self.saved.iter().any(is_saved)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn board(serial: Option<&str>, location: Option<&str>) -> Plug {
        Plug {
            vid: 0x303A,
            pid: 0x4001,
            serial: serial.map(str::to_string),
            location: location.map(str::to_string),
        }
    }

    fn saved_at(port: &str, plug: Plug) -> AllowedBoards {
        let plug = from_saved(&to_saved(&plug)).expect("what is saved is read");
        AllowedBoards {
            saved: vec![(port.to_string(), plug)],
            asked: None,
        }
    }

    #[test]
    fn a_yes_is_for_that_very_board_in_any_socket() {
        let its = Some("7C:DF:A1:00:11:22");
        let allowed = saved_at("COM3", board(its, Some("1-2")));
        assert!(allowed.allow("COM3", &board(its, Some("1-2"))));
        assert!(allowed.allow("COM9", &board(its, Some("1-4"))));
        assert!(!allowed.allow("COM3", &board(Some("7C:DF:A1:00:11:23"), Some("1-2"))));
        assert!(!allowed.allow("COM3", &board(None, Some("1-2"))));
        let other = Plug {
            pid: 0x4002,
            ..board(its, None)
        };
        assert!(!allowed.allow("COM3", &other));
        assert!(!AllowedBoards::default().allow("COM3", &board(None, None)));
    }

    /// Two printers of one make have the same ids and no number: the yes for one was none for the other.
    #[test]
    fn a_board_without_a_number_of_its_own_is_allowed_at_its_port_alone() {
        for (saved, there) in [
            (None, None),
            (Some("6"), Some("6")),
            (Some("6"), Some("7")),
            (Some("0001"), Some("0001")),
            (Some("000000"), Some("000000")),
            (Some("  "), None),
        ] {
            let allowed = saved_at("COM3", board(saved, None));
            assert!(allowed.allow("COM3", &board(there, None)), "{saved:?}");
            assert!(!allowed.allow("COM4", &board(there, None)), "{saved:?}");
            let numbered = board(Some("A7026W7Z"), None);
            assert!(!allowed.allow("COM3", &numbered), "{saved:?}");
        }
    }

    /// Linux names the ports in the order they come up, so after a restart its twin had the strip's name.
    #[test]
    fn its_twin_under_the_same_name_in_another_socket_is_another_board() {
        let allowed = saved_at("/dev/ttyACM0", board(None, Some("1-2")));
        assert!(allowed.allow("/dev/ttyACM0", &board(None, Some("1-2"))));
        assert!(!allowed.allow("/dev/ttyACM0", &board(None, Some("1-4"))));
        // Where the system does not say, the name is all there is.
        assert!(allowed.allow("/dev/ttyACM0", &board(None, None)));
        let unsaid = saved_at("/dev/ttyACM0", board(None, None));
        assert!(unsaid.allow("/dev/ttyACM0", &board(None, Some("1-4"))));
    }

    #[test]
    fn what_is_kept_has_its_socket_from_the_listing_and_is_a_board_nobody_knows() {
        let asked = || {
            Some(UsbBoard {
                vid: 0x303A,
                pid: 0x4001,
                serial_number: None,
            })
        };
        let there = board(None, Some("1-2"));
        assert_eq!(to_keep(asked(), Some(there.clone())), Some(there.clone()));
        assert_eq!(to_keep(None, Some(there.clone())), Some(there));
        let swapped = board(Some("A7026W7Z"), Some("1-2"));
        assert_eq!(to_keep(asked(), Some(swapped)), Some(board(None, None)));
        let known = Plug {
            vid: 0x1A86,
            pid: 0x7523,
            ..board(None, Some("1-2"))
        };
        assert_eq!(to_keep(None, Some(known)), None);
    }
}
