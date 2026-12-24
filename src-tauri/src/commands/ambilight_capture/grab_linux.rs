//! X11 grabs for the worker, over one connection.

use std::sync::Arc;
use std::time::{Duration, Instant};

use xcap::Monitor;
use xcb::{randr, x, Connection};

use super::reduce::{grab_failure_log_due, NativePicture, Reducer};
use super::slot::SessionWriter;
use super::supervised::OpenedCapture;
use super::{AmbilightCaptureError, AmbilightFrameSource, CapturedFrame};

/// The worker fetches at the rate the plan asks for, so the interval and the writer stay unused.
pub(super) fn start_grabbing(
    monitor: Monitor,
    _interval: Duration,
    _frames: SessionWriter,
) -> Result<OpenedCapture, AmbilightCaptureError> {
    Ok(OpenedCapture::Pulled(Box::new(LinuxFrameSource {
        screen: Screen::showing(&monitor),
        monitor,
        reducer: Reducer::default(),
        told: None,
    })))
}

/// Pull-mode frame source: the ambilight worker paces the calls at the output
/// plan's capture rate, the same rate macOS and Windows are asked for.
///
/// X11 is the supported configuration. Anything else is left to xcap, which
/// opens two connections a frame and converts every pixel of the screen: a
/// screen whose pixels are not the usual four bytes, and Wayland, where it
/// falls through to PipeWire / xdg-desktop-portal. We do not block that and
/// make no promises about it. No release is named here on purpose — see
/// `docs/architecture/capture-and-pipeline.md`.
struct LinuxFrameSource {
    screen: Option<Screen>,
    monitor: Monitor,
    reducer: Reducer,
    /// The failure the log was told of last.
    told: Option<String>,
}

impl AmbilightFrameSource for LinuxFrameSource {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        // Before the grab, which copies the whole screen: that is part of how old the picture is.
        let captured_at = Instant::now();
        let failed =
            || AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_FRAME_BUFFER_FAILED");
        let Self {
            screen,
            monitor,
            reducer,
            told,
        } = self;
        let reduced = if let Some(shown) = screen {
            match shown.grab(|picture| reducer.reduce(picture, captured_at)) {
                Ok(reduced) => reduced,
                Err(error) => {
                    if grab_failure_log_due(told, &error) {
                        log::warn!("[ambilight-capture/linux] the grab failed: {error}");
                    }
                    // A closed connection stays closed. The next call takes a new one, or xcap.
                    if shown.connection.has_error().is_err() {
                        *screen = Screen::showing(monitor);
                    }
                    return Err(failed());
                }
            }
        } else {
            let image = monitor.capture_image().map_err(|_| failed())?;
            let picture = NativePicture {
                bytes: image.as_raw(),
                width: image.width(),
                height: image.height(),
                pitch: image.width() as usize * 4,
                blue_first: false,
            };
            reducer.reduce(&picture, captured_at)
        };
        reduced.map_err(AmbilightCaptureError::InvalidFrame)
    }
}

/// One monitor of an X server, over a connection that lasts as long as the capture.
struct Screen {
    connection: Connection,
    root: x::Window,
    monitor: x::Atom,
}

impl Screen {
    /// `None` where the grab is xcap's.
    fn showing(monitor: &Monitor) -> Option<Self> {
        if is_wayland() {
            return None;
        }
        let name = monitor.name().ok()?;
        match Self::named(&name) {
            Ok(Some(screen)) => Some(screen),
            Ok(None) => {
                log::info!("[ambilight-capture/linux] {name}: no usual pixels; xcap grabs it");
                None
            }
            Err(error) => {
                log::warn!("[ambilight-capture/linux] {name}: {error}; xcap grabs it");
                None
            }
        }
    }

    fn named(name: &str) -> xcb::Result<Option<Self>> {
        let (connection, _) = Connection::connect(None)?;
        let found = connection
            .get_setup()
            .roots()
            .filter(|screen| has_usual_pixels(connection.get_setup(), screen))
            .find_map(|screen| {
                let root = screen.root();
                monitor_named(&connection, root, name)
                    .transpose()
                    .map(|monitor| monitor.map(|monitor| (root, monitor)))
            })
            .transpose()?;
        Ok(found.map(|(root, monitor)| Self {
            connection,
            root,
            monitor,
        }))
    }

    /// The monitor as it is on the screen now, as `read` finds it in the server's answer.
    fn grab<T>(&self, read: impl FnOnce(&NativePicture) -> T) -> Result<T, String> {
        // Asked for every time: a monitor moves and changes its size while it is captured.
        let monitors = self
            .reply(&randr::GetMonitors {
                window: self.root,
                get_active: true,
            })
            .map_err(|error| error.to_string())?;
        let monitor = monitors
            .monitors()
            .find(|monitor| monitor.name() == self.monitor)
            .ok_or("the monitor is gone")?;
        let (width, height) = (monitor.width(), monitor.height());
        let image = self
            .reply(&x::GetImage {
                format: x::ImageFormat::ZPixmap,
                drawable: x::Drawable::Window(self.root),
                x: monitor.x(),
                y: monitor.y(),
                width,
                height,
                plane_mask: u32::MAX,
            })
            .map_err(|error| error.to_string())?;
        Ok(read(&NativePicture {
            bytes: image.data(),
            width: width.into(),
            height: height.into(),
            pitch: usize::from(width) * 4,
            blue_first: true,
        }))
    }

    fn reply<R>(
        &self,
        request: &R,
    ) -> xcb::Result<<R::Cookie as xcb::CookieWithReplyChecked>::Reply>
    where
        R: xcb::Request,
        R::Cookie: xcb::CookieWithReplyChecked,
    {
        self.connection
            .wait_for_reply(self.connection.send_request(request))
    }
}

/// The name xcap and the display list go by: the output's, or the monitor's own where several
/// outputs make one.
fn monitor_named(
    connection: &Connection,
    root: x::Window,
    name: &str,
) -> xcb::Result<Option<x::Atom>> {
    let monitors = connection.wait_for_reply(connection.send_request(&randr::GetMonitors {
        window: root,
        get_active: true,
    }))?;
    for monitor in monitors.monitors() {
        let is_it = if let [output] = monitor.outputs() {
            let output =
                connection.wait_for_reply(connection.send_request(&randr::GetOutputInfo {
                    output: *output,
                    config_timestamp: x::CURRENT_TIME,
                }))?;
            output.name() == name.as_bytes()
        } else {
            let atom = monitor.name();
            let own =
                connection.wait_for_reply(connection.send_request(&x::GetAtomName { atom }))?;
            own.name().as_bytes() == name.as_bytes()
        };
        if is_it {
            return Ok(Some(monitor.name()));
        }
    }
    Ok(None)
}

/// Whether an image of `screen` is four bytes a pixel, blue first: what nearly every X server has, and
/// what `Reducer` reads as it lies.
fn has_usual_pixels(setup: &x::Setup, screen: &x::Screen) -> bool {
    let four_bytes = setup
        .pixmap_formats()
        .iter()
        .any(|format| format.depth() == screen.root_depth() && format.bits_per_pixel() == 32);
    let blue_first = screen
        .allowed_depths()
        .flat_map(|depth| depth.visuals())
        .find(|visual| visual.visual_id() == screen.root_visual())
        .is_some_and(|visual| {
            visual.class() == x::VisualClass::TrueColor
                && [visual.red_mask(), visual.green_mask(), visual.blue_mask()]
                    == [0x00ff_0000, 0x0000_ff00, 0x0000_00ff]
        });
    four_bytes && blue_first && setup.image_byte_order() == x::ImageOrder::LsbFirst
}

/// On a Wayland session the X server shows its own windows alone, so nothing here may grab from it.
fn is_wayland() -> bool {
    let named = std::env::var("XDG_SESSION_TYPE").unwrap_or_default();
    !named.eq_ignore_ascii_case("x11")
        && (named.eq_ignore_ascii_case("wayland")
            || std::env::var_os("WAYLAND_DISPLAY").is_some()
            || std::env::var_os("WAYLAND_SOCKET").is_some())
}
