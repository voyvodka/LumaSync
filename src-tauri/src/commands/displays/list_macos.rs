//! The connected displays with their names and identities, as macOS tells them.

use std::ffi::c_void;
use std::sync::Mutex;

use objc2::MainThreadMarker;
use objc2_app_kit::NSScreen;

use super::identity::{model_of, unit_of, DisplayIdentity};
use super::listing::{Described, Placed};
use crate::commands::ambilight_capture::target::NativeDisplay;

#[repr(C)]
#[derive(Clone, Copy)]
struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// `CFUUIDBytes`.
#[repr(C)]
struct UuidBytes([u8; 16]);

type CfRef = *const c_void;

// ApplicationServices is where the UUID call is exported.
#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn CGGetOnlineDisplayList(room: u32, displays: *mut u32, count: *mut u32) -> i32;
    fn CGDisplayMirrorsDisplay(display: u32) -> u32;
    fn CGDisplayBounds(display: u32) -> Bounds;
    fn CGDisplayIsBuiltin(display: u32) -> u32;
    fn CGDisplayVendorNumber(display: u32) -> u32;
    fn CGDisplayModelNumber(display: u32) -> u32;
    fn CGDisplaySerialNumber(display: u32) -> u32;
    fn CGDisplayCreateUUIDFromDisplayID(display: u32) -> CfRef;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFUUIDGetUUIDBytes(uuid: CfRef) -> UuidBytes;
    fn CFRelease(object: CfRef);
}

/// By origin, in points: AppKit names screens on the main thread alone, and the list is asked for
/// on others too.
static NAMES: Mutex<Vec<((i32, i32), String)>> = Mutex::new(Vec::new());

/// Notes what macOS calls its screens. On the main thread, before a list is asked for.
pub(super) fn note_names() {
    let Some(main_thread) = MainThreadMarker::new() else {
        return;
    };
    let screens = NSScreen::screens(main_thread);
    let mut main_height: f64 = 0.0;
    let mut names = Vec::new();
    for at in 0..screens.count() {
        let screen = screens.objectAtIndex(at);
        let frame = screen.frame();
        // The first is the main one, whose lower left corner everything is measured from.
        if at == 0 {
            main_height = frame.size.height;
        }
        let top = main_height - (frame.origin.y + frame.size.height);
        names.push((
            (frame.origin.x.round() as i32, top.round() as i32),
            screen.localizedName().to_string(),
        ));
    }
    *NAMES.lock().unwrap_or_else(|err| err.into_inner()) = names;
}

fn name_at(origin: (i32, i32)) -> Option<String> {
    let names = NAMES.lock().unwrap_or_else(|err| err.into_inner());
    let (_, name) = names.iter().find(|(at, _)| *at == origin)?;
    (!name.trim().is_empty()).then(|| name.trim().to_string())
}

/// Joined by the origin. Tauri lists what is drawn on alone, so a monitor that mirrors another is
/// counted to the one it shows.
pub(super) fn describe(monitors: &[Placed<'_>]) -> Vec<Option<Described>> {
    note_names();
    let online = online_displays();
    monitors
        .iter()
        .map(|monitor| {
            let shown = *online.iter().find(|&&display| {
                // SAFETY: a question about a display by its number; an unknown one answers zeros.
                let bounds = unsafe { CGDisplayBounds(display) };
                (bounds.x.round() as i32, bounds.y.round() as i32) == monitor.origin
                    && mirrored_by(display).is_none()
            })?;
            // SAFETY: as above.
            let (bounds, built_in) =
                unsafe { (CGDisplayBounds(shown), CGDisplayIsBuiltin(shown) != 0) };
            let identities = std::iter::once(shown)
                .chain(
                    online
                        .iter()
                        .copied()
                        .filter(|&display| mirrored_by(display) == Some(shown)),
                )
                .filter_map(identity_of)
                .collect();
            Some(Described {
                name: name_at(monitor.origin),
                built_in,
                identities,
                native: NativeDisplay::Display {
                    id: shown,
                    width: bounds.width.round() as u32,
                    height: bounds.height.round() as u32,
                },
            })
        })
        .collect()
}

/// The display whose picture `display` repeats.
fn mirrored_by(display: u32) -> Option<u32> {
    // SAFETY: as in `describe`.
    Some(unsafe { CGDisplayMirrorsDisplay(display) }).filter(|&source| source != 0)
}

fn online_displays() -> Vec<u32> {
    const ROOM: usize = 32;
    let mut displays = [0_u32; ROOM];
    let mut count = 0;
    // SAFETY: the room given is the array's.
    let failed =
        unsafe { CGGetOnlineDisplayList(ROOM as u32, displays.as_mut_ptr(), &mut count) } != 0;
    if failed {
        return Vec::new();
    }
    displays[..(count as usize).min(ROOM)].to_vec()
}

fn identity_of(display: u32) -> Option<DisplayIdentity> {
    // SAFETY: the UUID is ours to release, once, after its bytes are copied out.
    let uuid = unsafe {
        let uuid = CGDisplayCreateUUIDFromDisplayID(display);
        if uuid.is_null() {
            return None;
        }
        let bytes = CFUUIDGetUUIDBytes(uuid);
        CFRelease(uuid);
        bytes.0
    };
    // SAFETY: as in `describe`.
    let (maker, product, serial) = unsafe {
        (
            CGDisplayVendorNumber(display),
            CGDisplayModelNumber(display),
            CGDisplaySerialNumber(display),
        )
    };
    let model = u16::try_from(maker)
        .ok()
        .zip(u16::try_from(product).ok())
        .and_then(|(maker, product)| model_of(maker, product));
    Some(DisplayIdentity {
        key: uuid::Uuid::from_bytes(uuid).to_string(),
        model,
        unit: unit_of(serial, None, [0, 0]),
    })
}
