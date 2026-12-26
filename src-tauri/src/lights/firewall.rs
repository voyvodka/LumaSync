//! What Windows' firewall keeps from this app, asked of itself, and its settings. The other systems are not asked: a
//! light whose answers do not arrive there is said to be just that. docs/architecture/light-host.md, "Kept out by the
//! firewall".

use tauri::{AppHandle, Runtime};

use super::list::snapshot;
use super::wire::LightCommandResult;
use crate::commands::status::CommandStatus;

fn firewall_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

/// Windows lets nobody send this app anything on UDP `port`. `false` where it does not say so, which is no word that
/// something else lets it through.
pub(super) fn shuts_out(port: u16) -> bool {
    imp::shuts_out(port).unwrap_or_else(|error| {
        log::warn!("[lights] the firewall did not say whether it lets UDP port {port} in: {error}");
        false
    })
}

/// The page of Windows where an app is let through its firewall. Nothing a window says gets into the command.
#[tauri::command]
pub async fn open_firewall_settings<R: Runtime>(app: AppHandle<R>) -> LightCommandResult {
    let status = match imp::open_settings() {
        Ok(true) => firewall_status("FIREWALL_SETTINGS_OPENED", "The settings are open.", None),
        Ok(false) => firewall_status(
            "FIREWALL_SETTINGS_UNSUPPORTED",
            "This system has no such page.",
            None,
        ),
        Err(error) => {
            log::warn!("[lights] the firewall's settings did not open: {error}");
            firewall_status(
                "FIREWALL_SETTINGS_FAILED",
                "The settings did not open.",
                Some(error),
            )
        }
    };
    LightCommandResult {
        status,
        snapshot: snapshot(&app),
    }
}

#[cfg(windows)]
mod imp {
    use std::path::PathBuf;
    use std::process::Command;

    use windows::core::{Error, BSTR};
    use windows::Win32::Foundation::E_FAIL;
    use windows::Win32::NetworkManagement::WindowsFirewall::{
        INetFwMgr, NetFwMgr, NET_FW_IP_PROTOCOL_UDP, NET_FW_IP_VERSION_ANY,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Variant::VARIANT;
    use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;

    /// COM on this thread, for as long as it is held.
    struct Com {
        began: bool,
    }

    impl Drop for Com {
        fn drop(&mut self) {
            if self.began {
                // SAFETY: the other half of the call in `shuts_out`, on the same thread.
                unsafe { CoUninitialize() };
            }
        }
    }

    /// `IsPortAllowed` goes by the rules for this program: `false` after the user said no when Windows asked, or where
    /// a rule says it. An app it never asked about counts as let in.
    pub(super) fn shuts_out(port: u16) -> Result<bool, String> {
        let app = std::env::current_exe().map_err(|error| error.to_string())?;
        let app = BSTR::from(app.to_string_lossy().as_ref());
        let asks = || {
            // SAFETY: balanced in `Drop`. A thread that has it in another mode keeps that one.
            let _com = Com {
                began: unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok(),
            };
            let (mut allowed, mut restricted) = (VARIANT::default(), VARIANT::default());
            // SAFETY: both variants outlive the call, and are what it is documented to fill.
            unsafe {
                let firewall: INetFwMgr = CoCreateInstance(&NetFwMgr, None, CLSCTX_INPROC_SERVER)?;
                firewall.IsPortAllowed(
                    &app,
                    NET_FW_IP_VERSION_ANY,
                    port.into(),
                    &BSTR::new(),
                    NET_FW_IP_PROTOCOL_UDP,
                    &mut allowed,
                    &mut restricted,
                )?;
            }
            bool::try_from(&allowed)
        };
        let allowed = asks().map_err(|error: Error| error.to_string())?;
        Ok(!allowed)
    }

    fn system_directory() -> Result<PathBuf, Error> {
        let mut path = [0_u16; 260];
        // SAFETY: the length is that of the buffer.
        let length = unsafe { GetSystemDirectoryW(path.as_mut_ptr(), path.len() as u32) } as usize;
        match path.get(..length) {
            Some(path) if length > 0 => Ok(PathBuf::from(String::from_utf16_lossy(path))),
            _ => Err(Error::from_hresult(E_FAIL)),
        }
    }

    pub(super) fn open_settings() -> Result<bool, String> {
        // By its whole path: another `control.exe` could lie beside the app.
        let system = system_directory().map_err(|error| error.to_string())?;
        let mut page = Command::new(system.join("control.exe"));
        page.args([
            "/name",
            "Microsoft.WindowsFirewall",
            "/page",
            "pageConfigureApps",
        ]);
        page.spawn().map_err(|error| error.to_string())?;
        Ok(true)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        /// Whatever it answers, it is an answer: the call, its arguments and what it fills are right.
        #[test]
        #[ignore = "asks the firewall of this computer"]
        fn windows_says_whether_this_program_is_let_in() {
            let shut = shuts_out(4002);
            println!("shut out: {shut:?}");
            assert!(shut.is_ok());
            assert!(system_directory().unwrap().join("control.exe").is_file());
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub(super) fn shuts_out(_: u16) -> Result<bool, String> {
        Ok(false)
    }

    pub(super) fn open_settings() -> Result<bool, String> {
        Ok(false)
    }
}
