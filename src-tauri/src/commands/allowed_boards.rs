//! The USB boards beyond the known ones that the user said are a strip's. Each yes is kept in the row of its
//! strip, so forgetting the strip, or giving it another device, takes it back.
//! docs/architecture/device-output.md, "A board nobody knows is asked about".

use serde::{Deserialize, Serialize};
use serde_json::Value;
use serialport::UsbPortInfo;
use tauri::{AppHandle, Manager, Runtime};

use super::device_connection::is_supported_usb;
use super::shell_state::ShellStateStore;
use crate::lights::host::Plug;
use crate::models::led_strips;

/// `UsbBoard` in `src/shared/contracts/device.ts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbBoard {
    pub vid: u16,
    pub pid: u16,
    pub serial_number: Option<String>,
}

/// Windows gives a board without a serial number the start of its place in the USB tree, "6" for one, and
/// makers leave "0001" and "000000". None of these is one board's alone.
const SHORTEST_SERIAL: usize = 5;

impl UsbBoard {
    pub fn of(usb: &UsbPortInfo) -> Self {
        Self {
            vid: usb.vid,
            pid: usb.pid,
            serial_number: usb.serial_number.clone(),
        }
    }

    /// What is plugged in at a port, where that is no board everybody knows.
    pub fn unknown(plug: &Plug) -> Option<Self> {
        let board = Self {
            vid: plug.vid,
            pid: plug.pid,
            serial_number: plug.serial.clone(),
        };
        (!is_supported_usb(plug.vid, plug.pid)).then_some(board)
    }

    fn own_serial(&self) -> Option<&str> {
        let serial = self.serial_number.as_deref()?.trim();
        let is_one_digit = serial.chars().all(|digit| serial.starts_with(digit));
        (serial.chars().count() >= SHORTEST_SERIAL && !is_one_digit).then_some(serial)
    }
}

/// A yes, and the port it was given at.
#[derive(Clone, Debug, Default)]
pub struct AllowedBoards(Vec<(String, UsbBoard)>);

impl AllowedBoards {
    pub fn saved<R: Runtime>(app: &AppHandle<R>) -> Self {
        let Some(store) = app.try_state::<ShellStateStore>() else {
            return Self::default();
        };
        let rows = store.with_state(|state| state.map(led_strips::allowed_boards));
        let read =
            |(port, board): (String, Value)| Some((port, UsbBoard::deserialize(board).ok()?));
        Self(rows.into_iter().flatten().filter_map(read).collect())
    }

    /// With one more, for the one open that comes before the strip is saved.
    pub fn and(mut self, port: &str, board: UsbBoard) -> Self {
        self.0.push((port.to_string(), board));
        self
    }

    /// The very board, wherever it is plugged in. One that cannot be told from its like is allowed at the
    /// port it was asked about alone.
    pub fn allow(&self, port: &str, board: &UsbBoard) -> bool {
        self.0.iter().any(|(at, allowed)| {
            let is_its_like = (allowed.vid, allowed.pid) == (board.vid, board.pid);
            is_its_like
                && match (allowed.own_serial(), board.own_serial()) {
                    (Some(allowed), Some(serial)) => allowed == serial,
                    (None, None) => at == port,
                    _ => false,
                }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn board(serial: Option<&str>) -> UsbBoard {
        UsbBoard {
            vid: 0x303A,
            pid: 0x4001,
            serial_number: serial.map(str::to_string),
        }
    }

    #[test]
    fn a_yes_is_for_that_very_board_at_any_port() {
        let allowed = AllowedBoards::default().and("COM3", board(Some("7C:DF:A1:00:11:22")));
        assert!(allowed.allow("COM3", &board(Some("7C:DF:A1:00:11:22"))));
        assert!(allowed.allow("COM9", &board(Some("7C:DF:A1:00:11:22"))));
        assert!(!allowed.allow("COM3", &board(Some("7C:DF:A1:00:11:23"))));
        assert!(!allowed.allow("COM3", &board(None)));
        let other = UsbBoard {
            pid: 0x4002,
            ..board(Some("7C:DF:A1:00:11:22"))
        };
        assert!(!allowed.allow("COM3", &other));
        assert!(!AllowedBoards::default().allow("COM3", &board(None)));
    }

    /// Two printers of one make have the same ids and no number: the yes for one was none for the other.
    #[test]
    fn a_board_without_a_number_of_its_own_is_allowed_at_its_port_alone() {
        for (asked, there) in [
            (None, None),
            (Some("6"), Some("6")),
            (Some("6"), Some("7")),
            (Some("0001"), Some("0001")),
            (Some("000000"), Some("000000")),
            (Some("  "), None),
        ] {
            let allowed = AllowedBoards::default().and("COM3", board(asked));
            assert!(allowed.allow("COM3", &board(there)), "{asked:?}");
            assert!(!allowed.allow("COM4", &board(there)), "{asked:?}");
            assert!(
                !allowed.allow("COM3", &board(Some("A7026W7Z"))),
                "{asked:?}"
            );
        }
    }
}
