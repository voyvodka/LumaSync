//! One look at the connected displays: Tauri's list, which says where each is, joined with what the
//! system knows of the monitor behind it.

use tauri::{AppHandle, Runtime};

use super::identity::DisplayIdentity;
use super::DisplayInfoPayload;
use crate::commands::ambilight_capture::target::NativeDisplay;

#[cfg(target_os = "linux")]
use super::list_linux as platform;
#[cfg(target_os = "macos")]
use super::list_macos as platform;
#[cfg(target_os = "windows")]
use super::list_windows as platform;

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
mod platform {
    use super::{Described, Placed};

    pub(super) fn describe(monitors: &[Placed<'_>]) -> Vec<Option<Described>> {
        monitors.iter().map(|_| None).collect()
    }
}

/// Starts the id of a display the system does not say which monitor it is. Never saved.
const UNIDENTIFIED: &str = "unidentified:";

/// A connected display.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ConnectedDisplay {
    /// Its id is the key of its first monitor.
    pub info: DisplayInfoPayload,
    /// `<name>:<x>:<y>`, the id earlier versions knew a display by and still read.
    pub old_id: String,
    /// More than one while the same picture is on several monitors; none where the system did not
    /// say which monitor this is.
    pub identities: Vec<DisplayIdentity>,
    /// What its capture is opened with. `None` where the list and the capture cannot be brought
    /// together.
    pub native: Option<NativeDisplay>,
}

/// A monitor as Tauri lists it.
// Each system joins by one of the two.
#[allow(dead_code)]
pub(super) struct Placed<'a> {
    pub name: &'a str,
    /// `logical_origin`.
    pub origin: (i32, i32),
}

/// What the system says of a listed monitor.
pub(super) struct Described {
    pub name: Option<String>,
    pub built_in: bool,
    pub identities: Vec<DisplayIdentity>,
    pub native: NativeDisplay,
}

/// A failure that every look may meet again: said when it begins or changes.
#[cfg(any(target_os = "windows", target_os = "linux"))]
pub(super) struct Failure<E>(std::sync::Mutex<Option<E>>);

#[cfg(any(target_os = "windows", target_os = "linux"))]
impl<E: PartialEq> Failure<E> {
    pub(super) const fn new() -> Self {
        Self(std::sync::Mutex::new(None))
    }

    /// Whether `error`, `None` where all went well, is to be said.
    pub(super) fn is_news(&self, error: Option<E>) -> bool {
        let mut last = self.0.lock().unwrap_or_else(|err| err.into_inner());
        let news = error.is_some() && *last != error;
        *last = error;
        news
    }
}

/// The display origin in LOGICAL units, which is what macOS measures displays in.
///
/// `tao` builds `Monitor::position()` by multiplying `CGDisplayBounds`' origin — which CoreGraphics
/// reports in points — by that display's own backing scale factor. Join the two lists on the
/// physical value and they agree only when the scale factor is 1.0 or the origin is (0, 0), so a
/// HiDPI panel anywhere but the top-left is never found. An id saved by an earlier version holds
/// these numbers too.
fn logical_origin(x: i32, y: i32, scale_factor: f64) -> (i32, i32) {
    // A zero or negative factor would be nonsense from the platform; treat it
    // as 1.0 rather than dividing by it.
    let factor = if scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    (
        (f64::from(x) / factor).round() as i32,
        (f64::from(y) / factor).round() as i32,
    )
}

/// What Tauri calls the monitor, where that is a name: elsewhere it is a generated one,
/// `\\.\DISPLAY1` or `Monitor #41057`.
fn name_in_the_list(name: &str) -> &str {
    if cfg!(target_os = "linux") {
        name
    } else {
        ""
    }
}

/// Every connected display. May wait for the main thread, so never under a lock it takes.
pub(super) fn look<R: Runtime>(app: &AppHandle<R>) -> Result<Vec<ConnectedDisplay>, String> {
    #[cfg(test)]
    if let Some(answer) = tests::answer(app) {
        return answer;
    }
    let failed = |error| format!("DISPLAY_LIST_FAILED: {error}");
    // The main thread takes this and the question below in order, so the names are there by then.
    #[cfg(target_os = "macos")]
    app.run_on_main_thread(platform::note_names)
        .map_err(failed)?;
    let monitors = app.available_monitors().map_err(failed)?;
    let main = app
        .primary_monitor()
        .map_err(failed)?
        .map(|main| *main.position());
    let listed = monitors
        .iter()
        .map(|monitor| {
            let (position, size) = (monitor.position(), monitor.size());
            DisplayInfoPayload {
                id: String::new(),
                label: monitor.name().cloned().unwrap_or_default(),
                built_in: false,
                width: size.width,
                height: size.height,
                x: position.x,
                y: position.y,
                scale_factor: monitor.scale_factor(),
                // Not by name: two monitors of a model share one on macOS.
                is_primary: main == Some(*position),
            }
        })
        .collect();
    Ok(join(listed, platform::describe))
}

/// `listed` with Tauri's name as the label and no id yet.
fn join(
    listed: Vec<DisplayInfoPayload>,
    describe: impl FnOnce(&[Placed<'_>]) -> Vec<Option<Described>>,
) -> Vec<ConnectedDisplay> {
    let placed: Vec<Placed<'_>> = listed
        .iter()
        .map(|info| Placed {
            name: &info.label,
            origin: logical_origin(info.x, info.y, info.scale_factor),
        })
        .collect();
    let described = describe(&placed);
    let origins: Vec<(i32, i32)> = placed.iter().map(|monitor| monitor.origin).collect();
    listed
        .into_iter()
        .zip(origins)
        .zip(described)
        .map(|((info, (x, y)), described)| {
            let label = described
                .as_ref()
                .and_then(|monitor| monitor.name.clone())
                .unwrap_or_else(|| name_in_the_list(&info.label).to_string());
            let old_id = format!("{}:{x}:{y}", info.label);
            let (built_in, mut identities, native) = match described {
                Some(monitor) => (monitor.built_in, monitor.identities, Some(monitor.native)),
                None => (false, Vec::new(), None),
            };
            // The system may name the monitors of one picture in any order.
            identities.sort();
            ConnectedDisplay {
                info: DisplayInfoPayload {
                    id: match identities.first() {
                        Some(monitor) => monitor.key.clone(),
                        None => format!("{UNIDENTIFIED}{old_id}"),
                    },
                    label,
                    built_in,
                    ..info
                },
                old_id,
                identities,
                native,
            }
        })
        .collect()
}

#[cfg(test)]
pub(crate) use tests::TestDisplays;

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use tauri::Manager;

    use super::*;

    /// What `look` answers in a test: `MockRuntime` panics on the monitor list. Without one the
    /// list cannot be read.
    pub(crate) struct TestDisplays(Mutex<Result<Vec<ConnectedDisplay>, String>>);

    impl TestDisplays {
        /// Displays the capture finds by their id, which is their old id too.
        pub(crate) fn new(displays: Vec<DisplayInfoPayload>) -> Self {
            Self(Mutex::new(Ok(connected(displays))))
        }

        /// The whole answer of the next looks, or their failure.
        pub(crate) fn answer_with(&self, answer: Result<Vec<ConnectedDisplay>, String>) {
            *self.0.lock().unwrap() = answer;
        }
    }

    fn connected(displays: Vec<DisplayInfoPayload>) -> Vec<ConnectedDisplay> {
        displays
            .into_iter()
            .map(|info| ConnectedDisplay {
                old_id: info.id.clone(),
                identities: vec![DisplayIdentity {
                    key: info.id.clone(),
                    model: None,
                    unit: None,
                }],
                info,
                native: None,
            })
            .collect()
    }

    pub(super) fn answer<R: Runtime>(
        app: &AppHandle<R>,
    ) -> Option<Result<Vec<ConnectedDisplay>, String>> {
        Some(match app.try_state::<TestDisplays>() {
            Some(displays) => displays.0.lock().unwrap().clone(),
            None => Err("DISPLAY_LIST_FAILED: a test without displays".to_string()),
        })
    }
}
