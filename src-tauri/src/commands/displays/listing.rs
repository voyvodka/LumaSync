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
#[cfg(any(target_os = "windows", target_os = "linux", test))]
pub(super) struct Failure<E>(std::sync::Mutex<Option<E>>);

#[cfg(any(target_os = "windows", target_os = "linux", test))]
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

        /// The user plugs or unplugs one; nothing is told of it.
        pub(crate) fn set(&self, displays: Vec<DisplayInfoPayload>) {
            self.answer_with(Ok(connected(displays)));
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

    fn listed(name: &str, x: i32, scale_factor: f64, is_primary: bool) -> DisplayInfoPayload {
        DisplayInfoPayload {
            id: String::new(),
            label: name.into(),
            built_in: false,
            width: 2560,
            height: 1440,
            x,
            y: 0,
            scale_factor,
            is_primary,
        }
    }

    fn described(name: Option<&str>, key: &str) -> Option<Described> {
        Some(Described {
            name: name.map(str::to_string),
            built_in: false,
            identities: vec![DisplayIdentity {
                key: key.into(),
                model: None,
                unit: None,
            }],
            native: NativeDisplay::Output(key.into()),
        })
    }

    #[test]
    fn a_failure_is_news_until_it_was_said_and_again_after_it_was_over() {
        let failure = Failure::new();
        let news: Vec<bool> = [Some(5), Some(5), Some(87), None, None, Some(87), Some(87)]
            .into_iter()
            .map(|error| failure.is_news(error))
            .collect();
        assert_eq!(news, [true, false, true, false, false, true, false]);
    }

    #[test]
    fn a_display_gets_the_name_and_the_monitor_of_its_own() {
        let displays = join(
            vec![
                listed(r"\\.\DISPLAY1", 0, 1.0, true),
                listed(r"\\.\DISPLAY2", -5120, 2.0, false),
            ],
            |asked| {
                assert_eq!(asked[1].name, r"\\.\DISPLAY2");
                assert_eq!(asked[1].origin, (-2560, 0));
                vec![described(Some("Luma 27"), "left"), described(None, "right")]
            },
        );
        assert_eq!(displays[0].info.label, "Luma 27");
        assert_eq!(displays[0].info.id, "left");
        assert_eq!(displays[0].old_id, r"\\.\DISPLAY1:0:0");
        assert_eq!(displays[0].identities[0].key, "left");
        assert_eq!(displays[1].old_id, r"\\.\DISPLAY2:-2560:0");
        assert_eq!(
            displays[1].native,
            Some(NativeDisplay::Output("right".into()))
        );
        assert!(displays[0].info.is_primary && !displays[1].info.is_primary);
    }

    #[test]
    fn a_monitor_the_system_does_not_know_is_still_listed() {
        let displays = join(vec![listed("DP-1", 0, 1.0, true)], |_| vec![None]);
        assert_eq!(displays.len(), 1);
        assert!(displays[0].identities.is_empty() && displays[0].native.is_none());
        let shown = if cfg!(target_os = "linux") {
            "DP-1"
        } else {
            ""
        };
        assert_eq!(displays[0].info.label, shown);
        assert_eq!(displays[0].old_id, "DP-1:0:0");
        assert!(displays[0].info.id.starts_with(UNIDENTIFIED));
    }

    /// Two monitors with one picture are one display, which keeps its id however they are listed.
    #[test]
    fn a_display_of_two_monitors_keeps_its_id() {
        let ids = [["tv", "desk"], ["desk", "tv"]].map(|keys| {
            let displays = join(vec![listed("DP-1", 0, 1.0, true)], |_| {
                let mut both = described(None, keys[0]).unwrap();
                both.identities
                    .extend(described(None, keys[1]).unwrap().identities);
                vec![Some(both)]
            });
            assert_eq!(displays[0].identities.len(), 2);
            displays[0].info.id.clone()
        });
        assert_eq!(ids[0], ids[1]);
    }

    /// The case that shipped broken: a Retina panel anywhere but the top-left.
    ///
    /// `tao` reports (-3024, 0) for a scale-2.0 display whose CoreGraphics
    /// origin is (-1512, 0). CoreGraphics and ScreenCaptureKit report the origin. Keyed
    /// on the former it never matched, and the capture silently fell back to
    /// the primary display.
    #[test]
    fn logical_origin_recovers_the_points_value_a_hidpi_display_reports() {
        assert_eq!(logical_origin(-3024, 0, 2.0), (-1512, 0));
        assert_eq!(logical_origin(3840, 1080, 2.0), (1920, 540));
    }

    /// The two arrangements that happened to work, and must keep working:
    /// a 1x display anywhere, and any display at the origin.
    #[test]
    fn logical_origin_is_identity_for_the_arrangements_that_already_matched() {
        assert_eq!(logical_origin(1920, 0, 1.0), (1920, 0));
        assert_eq!(logical_origin(0, 0, 2.0), (0, 0));
        assert_eq!(logical_origin(0, 0, 1.0), (0, 0));
    }

    /// A platform reporting a nonsense factor must not produce a divide-by-zero
    /// coordinate; falling back to 1.0 keeps the id stable instead.
    #[test]
    fn logical_origin_treats_a_nonsense_scale_factor_as_one() {
        assert_eq!(logical_origin(1512, 0, 0.0), (1512, 0));
        assert_eq!(logical_origin(1512, 0, -2.0), (1512, 0));
    }
}
