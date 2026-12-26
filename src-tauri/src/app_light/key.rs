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
