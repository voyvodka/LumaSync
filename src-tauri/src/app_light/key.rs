//! What an app is known by, saved and seen alike. docs/architecture/app-light.md, "How an app is known"

use std::fmt;

use serde::Serialize;
use serde_json::Value;

/// What names an app. It is written to no log, whatever prints the thing it is in.
#[derive(Clone, Default, PartialEq, Eq, Hash, Serialize)]
#[serde(transparent)]
pub struct Private(String);

impl Private {
    pub fn new(text: impl Into<String>) -> Self {
        Self(text.into())
    }

    // Read on Windows alone, for a name to show.
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    fn is_same(&self, other: &Self) -> bool {
        self.0.to_lowercase() == other.0.to_lowercase()
    }
}

impl fmt::Debug for Private {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("(private)")
    }
}

/// `AppMatch` in `src/shared/contracts/appLight.ts`. An app is known by the first of these the system
/// tells, so two are the same app only where they are the same kind of key.
#[derive(Clone, Debug, Serialize)]
#[serde(untagged)]
pub enum AppKey {
    AppId {
        #[serde(rename = "appId")]
        app_id: Private,
    },
    Package {
        package: Private,
    },
    File {
        file: Private,
        folder: Private,
    },
}

impl AppKey {
    pub fn app_id(id: impl Into<String>) -> Self {
        Self::AppId {
            app_id: Private::new(id),
        }
    }

    pub fn package(family: impl Into<String>) -> Self {
        Self::Package {
            package: Private::new(family),
        }
    }

    /// From the package a program came in. `None` for one that runs others' apps, as Python from the
    /// Store does with every script, except where Windows gives each of those its own package.
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub fn packaged(family: &str, path: &str) -> Option<Self> {
        let file = parts_of(path).next()?;
        (!is_shared_host(file) || host_name(file) == "wwahost").then(|| Self::package(family))
    }

    /// From the program's path. `None` for a program that runs others' apps: it says nothing of
    /// which one this is.
    // X11 names a window's class instead.
    #[cfg_attr(not(any(target_os = "windows", target_os = "macos")), allow(dead_code))]
    pub fn file(path: &str) -> Option<Self> {
        let mut parts = parts_of(path);
        let file = parts.next()?;
        if is_shared_host(file) {
            return None;
        }
        // An update that installs beside the old version changes that folder alone.
        let folder = parts
            .find(|part| !is_version(part))
            .filter(|part| !part.ends_with(':'))
            .unwrap_or_default();
        Some(Self::File {
            file: Private::new(file),
            folder: Private::new(folder),
        })
    }

    /// As saved. `None` for a shape this build does not know.
    pub fn read(saved: &Value) -> Option<Self> {
        let text = |key: &str| saved.get(key)?.as_str().map(str::trim);
        let named = |key: &str| text(key).filter(|text| !text.is_empty());
        if let Some(id) = named("appId") {
            return Some(Self::app_id(id));
        }
        if let Some(family) = named("package") {
            return Some(Self::package(family));
        }
        Some(Self::File {
            file: Private::new(named("file")?),
            // Empty for a program right at the root of a drive.
            folder: Private::new(text("folder")?),
        })
    }
}

impl PartialEq for AppKey {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::AppId { app_id: one }, Self::AppId { app_id: other })
            | (Self::Package { package: one }, Self::Package { package: other }) => {
                one.is_same(other)
            }
            (
                Self::File { file, folder },
                Self::File {
                    file: other_file,
                    folder: other_folder,
                },
            ) => file.is_same(other_file) && folder.is_same(other_folder),
            _ => false,
        }
    }
}

impl Eq for AppKey {}

/// The last one first.
fn parts_of(path: &str) -> impl Iterator<Item = &str> {
    path.rsplit(['\\', '/']).filter(|part| !part.is_empty())
}

/// Programs that show the windows of many apps.
fn is_shared_host(file: &str) -> bool {
    const HOSTS: [&str; 17] = [
        "applicationframehost",
        "conhost",
        "cscript",
        "dotnet",
        "electron",
        "java",
        "javaw",
        "mmc",
        "mshta",
        "msedgewebview2",
        "node",
        "openconsole",
        "python",
        "pythonw",
        "rundll32",
        "wscript",
        "wwahost",
    ];
    HOSTS.contains(&host_name(file).as_str())
}

/// `python3.12.exe` and `python3` are `python`.
fn host_name(file: &str) -> String {
    let name = file.to_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    name.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.')
        .to_string()
}

/// `1.0.9034`, `app-1.0.9034`, `v2.3`: numbers with a point between them, and at most a word before.
fn is_version(folder: &str) -> bool {
    let number = folder.trim_start_matches(|c: char| c.is_ascii_alphabetic() || c == '-');
    number.contains('.')
        && number
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn file(path: &str) -> AppKey {
        AppKey::file(path).expect("a key")
    }

    #[test]
    fn the_same_file_name_in_another_folder_is_another_app() {
        let game = file(r"D:\Games\Some Game\game.exe");
        assert_eq!(game, file(r"E:\Library\some game\GAME.EXE"));
        assert_ne!(game, file(r"D:\Games\Some Game\Launcher\game.exe"));
    }

    #[test]
    fn a_folder_that_is_only_a_version_is_stepped_over() {
        let chat = file(r"C:\Users\me\Chat\app-1.0.9034\Chat.exe");
        assert_eq!(chat, file(r"C:\Users\me\Chat\app-1.0.9035\Chat.exe"));
        assert_eq!(chat, file(r"C:\Users\me\Chat\Chat.exe"));
        // A name with a number in it is a name.
        for named in ["Game 2", "Win64", "bin", "3.x", "app-", "Portal2.0b"] {
            assert_ne!(
                file(&format!(r"C:\Chat\{named}\Chat.exe")),
                file(r"C:\Chat\Chat.exe"),
                "{named}"
            );
        }
    }

    #[test]
    fn a_program_that_runs_others_apps_tells_nothing() {
        for host in [
            "javaw.exe",
            "Java.EXE",
            "python3.12",
            "pythonw.exe",
            "ApplicationFrameHost.exe",
            "electron",
        ] {
            assert_eq!(
                AppKey::file(&format!(r"C:\Some\bin\{host}")),
                None,
                "{host}"
            );
        }
        assert!(AppKey::file(r"C:\Some\bin\javaworld.exe").is_some());
    }

    #[test]
    fn a_path_of_another_system_or_a_bare_name_still_has_a_key() {
        assert_eq!(
            file("/opt/games/some game/game"),
            file(r"C:\some game\game")
        );
        assert_eq!(file(r"C:\game.exe"), file("game.exe"));
        assert_eq!(AppKey::file(""), None);
    }

    #[test]
    fn two_ways_to_know_an_app_are_never_the_same() {
        assert_ne!(
            AppKey::app_id("Vendor.Game"),
            AppKey::package("Vendor.Game")
        );
        assert_eq!(AppKey::app_id("Vendor.Game"), AppKey::app_id("vendor.GAME"));
    }

    /// What is seen is saved as it is sent, so it has to read back as the same app.
    #[test]
    fn what_the_list_offers_reads_back_as_the_same_app() {
        for key in [
            AppKey::app_id("Vendor.Player"),
            AppKey::package("Vendor.Game_1a2b3c"),
            file(r"D:\Some Game\game.exe"),
            file(r"D:\game.exe"),
        ] {
            let sent = serde_json::to_value(&key).unwrap();
            assert_eq!(AppKey::read(&sent), Some(key));
        }
        assert_eq!(AppKey::read(&json!({ "bundle": "newer" })), None);
    }

    #[test]
    fn printing_a_key_does_not_name_the_app() {
        let printed = format!(
            "{:?}",
            (file(r"D:\Secret\secret.exe"), Private::new("secret"))
        );
        assert!(!printed.to_lowercase().contains("secret"), "{printed}");
    }
}
