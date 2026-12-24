//! Launch at login is an OS entry holding the path of the program that wrote it, and nothing
//! rewrote that path: another installer, a moved app or a newer AppImage left the switch on and the
//! entry on the old place. docs/architecture/ui-and-shell.md, "A login launch stays in the tray".

use tauri::{AppHandle, Runtime};
use tauri_plugin_autostart::ManagerExt;

/// The entry is named after the product, so a build under another identity shares it.
const RELEASE_IDENTIFIER: &str = "com.lumasync.app";

/// Off the setup path: it reads the registry or a file, and nothing waits on it. Never in a debug
/// or `e2e` build, which would take the installed app's entry over.
pub fn follow_this_program<R: Runtime>(app: &AppHandle<R>) {
    if cfg!(any(debug_assertions, feature = "e2e")) || app.config().identifier != RELEASE_IDENTIFIER
    {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(error) = repair(&app) {
            log::warn!("[autostart] could not check the login entry: {error}");
        }
    });
}

fn repair<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let manager = app.autolaunch();
    if !manager.is_enabled().map_err(|error| error.to_string())? {
        return Ok(());
    }
    let program = platform::this_program(app)?;
    let entry = platform::login_entry(app)?;
    if !points_elsewhere(&entry, &program) {
        return Ok(());
    }
    manager.enable().map_err(|error| error.to_string())?;
    log::info!("[autostart] the login entry named another program; it now starts {program}");
    Ok(())
}

/// Only a difference is written: macOS announces every rewritten login item to the user.
fn points_elsewhere(entry: &str, program: &str) -> bool {
    !is_passing_place(program) && !is_switched_off(entry) && !names(entry, program)
}

/// A `.desktop` file that a startup tool switched off. The plugin asks only whether the file exists,
/// and writing it again would drop the line and switch it on.
fn is_switched_off(entry: &str) -> bool {
    entry.lines().any(|line| {
        line.split_once('=').is_some_and(|(key, value)| {
            matches!(
                (key.trim(), value.trim()),
                ("Hidden", "true") | ("X-GNOME-Autostart-enabled", "false")
            )
        })
    })
}

/// Where macOS runs a downloaded app before it is moved, a disk image, and an AppImage's own mount:
/// gone by the next login, so an entry that points at an installed copy is the better one.
fn is_passing_place(program: &str) -> bool {
    program.contains("/AppTranslocation/")
        || program.starts_with("/Volumes/")
        || program.contains("/.mount_")
}

/// Whether `entry` (a command line, a `.desktop` file or a plist) starts `program`: its path whole,
/// not as the beginning of a longer one.
fn names(entry: &str, program: &str) -> bool {
    let (entry, program) = if cfg!(windows) {
        (entry.to_lowercase(), program.to_lowercase())
    } else {
        (entry.to_string(), program.to_string())
    };
    let ends = |c: char| c.is_whitespace() || matches!(c, '"' | '=' | '<' | '>');
    entry.match_indices(&program).any(|(at, found)| {
        entry[..at].chars().next_back().is_none_or(ends)
            && entry[at + found.len()..].chars().next().is_none_or(ends)
    })
}

/// The path as the plugin writes it, and the entry it wrote.
#[cfg(not(windows))]
mod platform {
    use tauri::{AppHandle, Manager, Runtime};

    #[cfg(target_os = "macos")]
    pub fn this_program<R: Runtime>(_app: &AppHandle<R>) -> Result<String, String> {
        let program = std::env::current_exe()
            .and_then(|path| path.canonicalize())
            .map_err(|error| error.to_string())?;
        // Escaped as in the plist it is looked for in.
        Ok(program
            .display()
            .to_string()
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;"))
    }

    #[cfg(not(target_os = "macos"))]
    pub fn this_program<R: Runtime>(app: &AppHandle<R>) -> Result<String, String> {
        if let Some(image) = app.env().appimage {
            return Ok(image.to_string_lossy().into_owned());
        }
        std::env::current_exe()
            .map(|path| path.display().to_string())
            .map_err(|error| error.to_string())
    }

    pub fn login_entry<R: Runtime>(app: &AppHandle<R>) -> Result<String, String> {
        let home = app.path().home_dir().map_err(|error| error.to_string())?;
        let name = &app.package_info().name;
        let file = if cfg!(target_os = "macos") {
            home.join("Library/LaunchAgents")
                .join(format!("{name}.plist"))
        } else {
            home.join(".config/autostart")
                .join(format!("{name}.desktop"))
        };
        std::fs::read_to_string(&file).map_err(|error| format!("{}: {error}", file.display()))
    }
}

#[cfg(windows)]
mod platform {
    use tauri::{AppHandle, Runtime};
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_NOEXPAND,
        RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    };

    const RUN: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Run";

    pub fn this_program<R: Runtime>(_app: &AppHandle<R>) -> Result<String, String> {
        std::env::current_exe()
            .map(|path| path.display().to_string())
            .map_err(|error| error.to_string())
    }

    /// The user's own entry first: it is the one a run without administrator rights can write.
    pub fn login_entry<R: Runtime>(app: &AppHandle<R>) -> Result<String, String> {
        let name = &app.package_info().name;
        read_string(HKEY_CURRENT_USER, RUN, name)
            .or_else(|_| read_string(HKEY_LOCAL_MACHINE, RUN, name))
            .map_err(|code| format!("the Run entry could not be read (error {code})"))
    }

    pub(super) fn read_string(root: HKEY, key: &str, name: &str) -> Result<String, u32> {
        let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<u16>>();
        let (key, name) = (wide(key), wide(name));
        // Longer than any command line Windows runs from this key (260 characters).
        let mut value = [0u16; 2048];
        let mut bytes = std::mem::size_of_val(&value) as u32;
        // SAFETY: both strings end in a NUL and outlive the call, and `bytes` is the buffer's own
        // size; the call writes at most that many bytes and always terminates the string.
        let code = unsafe {
            RegGetValueW(
                root,
                key.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND,
                std::ptr::null_mut(),
                value.as_mut_ptr().cast(),
                &mut bytes,
            )
        };
        if code != ERROR_SUCCESS {
            return Err(code);
        }
        let end = value.iter().position(|unit| *unit == 0).unwrap_or(0);
        Ok(String::from_utf16_lossy(&value[..end]))
    }
}

#[cfg(test)]
mod tests {
    use super::points_elsewhere;

    #[test]
    fn an_entry_for_this_program_is_left_alone() {
        for (entry, program) in [
            (
                "\"/opt/Luma Sync/lumasync\" --tray",
                "/opt/Luma Sync/lumasync",
            ),
            // 1.5.4 wrote the path without quotes.
            (
                "/opt/Luma Sync/lumasync --tray",
                "/opt/Luma Sync/lumasync",
            ),
            ("Exec=/usr/bin/lumasync --tray\nTerminal=false", "/usr/bin/lumasync"),
            (
                "<array><string>/Applications/LumaSync.app/Contents/MacOS/lumasync</string><string>--tray</string></array>",
                "/Applications/LumaSync.app/Contents/MacOS/lumasync",
            ),
        ] {
            assert!(!points_elsewhere(entry, program), "{entry}");
        }
    }

    #[test]
    fn an_entry_for_another_copy_is_moved() {
        for (entry, program) in [
            (
                "Exec=/home/u/LumaSync_1.5.4_amd64.AppImage --tray",
                "/home/u/LumaSync_2.0.0_amd64.AppImage",
            ),
            (
                "<string>/Users/u/Downloads/LumaSync.app/Contents/MacOS/lumasync</string>",
                "/Applications/LumaSync.app/Contents/MacOS/lumasync",
            ),
            // The same beginning is not the same program.
            (
                "Exec=/home/u/LumaSync.AppImage.old --tray",
                "/home/u/LumaSync.AppImage",
            ),
            ("Exec=/old/usr/bin/lumasync --tray", "/usr/bin/lumasync"),
        ] {
            assert!(points_elsewhere(entry, program), "{entry}");
        }
    }

    /// Startup tools on Linux switch an entry off inside the file, which the plugin still calls on.
    #[test]
    fn an_entry_the_user_switched_off_is_left_alone() {
        let entry = "[Desktop Entry]\nExec=/home/u/LumaSync_1.5.4_amd64.AppImage --tray\n";
        let program = "/home/u/LumaSync_2.0.0_amd64.AppImage";
        for line in [
            "Hidden=true",
            "Hidden = true",
            "X-GNOME-Autostart-enabled=false",
        ] {
            assert!(
                !points_elsewhere(&format!("{entry}{line}\n"), program),
                "{line}"
            );
        }
        for line in ["Hidden=false", "X-GNOME-Autostart-enabled=true"] {
            assert!(
                points_elsewhere(&format!("{entry}{line}\n"), program),
                "{line}"
            );
        }
    }

    #[test]
    fn a_program_that_will_not_be_there_at_login_takes_nothing_over() {
        let entry = "<string>/Applications/LumaSync.app/Contents/MacOS/lumasync</string>";
        for program in [
            "/private/var/folders/x/AppTranslocation/1/d/LumaSync.app/Contents/MacOS/lumasync",
            "/Volumes/LumaSync/LumaSync.app/Contents/MacOS/lumasync",
            "/tmp/.mount_LumaSyAbc/usr/bin/lumasync",
        ] {
            assert!(!points_elsewhere(entry, program), "{program}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_paths_match_in_any_case() {
        let program = r"C:\Users\u\AppData\Local\LumaSync\lumasync.exe";
        assert!(!points_elsewhere(
            r#""c:\users\u\appdata\local\lumasync\LumaSync.exe" --tray"#,
            program
        ));
        assert!(points_elsewhere(
            r"C:\Program Files\LumaSync\lumasync.exe --tray",
            program
        ));
    }

    /// The call itself, on values every Windows has. It writes nothing.
    #[cfg(windows)]
    #[test]
    fn a_registry_string_is_read_and_a_missing_one_is_an_error() {
        use super::platform::read_string;
        use windows_sys::Win32::Foundation::ERROR_FILE_NOT_FOUND;
        use windows_sys::Win32::System::Registry::HKEY_LOCAL_MACHINE;

        let key = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
        let root = read_string(HKEY_LOCAL_MACHINE, key, "SystemRoot").unwrap();
        assert!(std::path::Path::new(&root).is_dir(), "{root}");
        assert_eq!(
            read_string(HKEY_LOCAL_MACHINE, key, "LumaSyncNoSuchValue"),
            Err(ERROR_FILE_NOT_FOUND)
        );
    }
}
