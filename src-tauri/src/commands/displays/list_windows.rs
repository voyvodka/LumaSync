//! The connected displays with their names and identities, as Windows tells them.

use std::mem::size_of;
use std::ptr::{null, null_mut};

use windows_sys::core::BOOL;
use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
    SetupDiCreateDeviceInfoList, SetupDiDestroyDeviceInfoList, SetupDiGetDeviceInterfaceDetailW,
    SetupDiOpenDevRegKey, SetupDiOpenDeviceInterfaceW, DICS_FLAG_GLOBAL, DIREG_DEV,
    SP_DEVICE_INTERFACE_DATA, SP_DEVINFO_DATA,
};
use windows_sys::Win32::Devices::Display::{
    DisplayConfigGetDeviceInfo, GetDisplayConfigBufferSizes, QueryDisplayConfig,
    DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL, DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
    DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME, DISPLAYCONFIG_DEVICE_INFO_HEADER,
    DISPLAYCONFIG_MODE_INFO, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED,
    DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL, DISPLAYCONFIG_OUTPUT_TECHNOLOGY_LVDS,
    DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED, DISPLAYCONFIG_PATH_INFO,
    DISPLAYCONFIG_SDR_WHITE_LEVEL, DISPLAYCONFIG_SOURCE_DEVICE_NAME,
    DISPLAYCONFIG_TARGET_DEVICE_NAME, DISPLAYCONFIG_VIDEO_OUTPUT_TECHNOLOGY, QDC_ONLY_ACTIVE_PATHS,
};
use windows_sys::Win32::Foundation::{
    ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS, INVALID_HANDLE_VALUE, LPARAM, RECT,
};
use windows_sys::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFOEXW,
};
use windows_sys::Win32::System::Registry::{RegCloseKey, RegQueryValueExW, KEY_READ};

use super::identity::{DisplayIdentity, Edid};
use super::listing::{Described, Failure, Placed};
use crate::commands::ambilight_capture::target::NativeDisplay;

/// Why the monitors could not be told.
static UNTOLD: Failure<u32> = Failure::new();

/// Joined by the GDI name, `\\.\DISPLAY1`: Tauri's name for a monitor. A remote session refuses the
/// question about identities, and is answered with the handles alone.
pub(super) fn describe(monitors: &[Placed<'_>]) -> Vec<Option<Described>> {
    let handles = monitor_handles();
    let targets = active_targets();
    let error = targets.as_ref().err().copied();
    if let Some(error) = error.filter(|_| UNTOLD.is_news(error)) {
        log::warn!("[displays] Windows did not say which monitors these are: error {error}");
    }
    let targets = targets.unwrap_or_default();
    monitors
        .iter()
        .map(|monitor| {
            let handle = handles.iter().find(|(name, _)| name == monitor.name)?.1;
            let of_this = || {
                targets
                    .iter()
                    .filter(|target| target.gdi_name == monitor.name)
            };
            Some(Described {
                name: of_this().find_map(|target| target.name.clone()),
                built_in: of_this().any(|target| target.built_in),
                // More than one while the same picture is on several monitors.
                identities: of_this()
                    .filter_map(|target| target.identity.clone())
                    .collect(),
                native: NativeDisplay::Monitor(handle),
            })
        })
        .collect()
}

struct Target {
    gdi_name: String,
    name: Option<String>,
    built_in: bool,
    identity: Option<DisplayIdentity>,
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

fn text_of(field: &[u16]) -> String {
    let end = field
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(field.len());
    String::from_utf16_lossy(&field[..end])
}

fn monitor_handles() -> Vec<(String, isize)> {
    unsafe extern "system" fn collect(
        monitor: HMONITOR,
        _: HDC,
        _: *mut RECT,
        found: LPARAM,
    ) -> BOOL {
        // SAFETY: the vector below, which outlives the enumeration.
        let found = unsafe { &mut *(found as *mut Vec<(String, isize)>) };
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        // SAFETY: a MONITORINFOEXW is asked for by its size, and starts with a MONITORINFO.
        if unsafe { GetMonitorInfoW(monitor, (&raw mut info).cast()) } != 0 {
            found.push((text_of(&info.szDevice), monitor as isize));
        }
        1
    }
    let mut found: Vec<(String, isize)> = Vec::new();
    // SAFETY: `collect` runs before this returns, with the vector it is handed.
    unsafe { EnumDisplayMonitors(null_mut(), null(), Some(collect), &raw mut found as LPARAM) };
    found
}

/// Every monitor in use, with the desktop's name for the picture it shows.
fn active_targets() -> Result<Vec<Target>, u32> {
    let paths = active_paths()?;
    Ok(paths
        .iter()
        .filter_map(|path| {
            let gdi_name = gdi_name_of(path)?;
            let mut target = DISPLAYCONFIG_TARGET_DEVICE_NAME::default();
            target.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME;
            target.header.size = size_of::<DISPLAYCONFIG_TARGET_DEVICE_NAME>() as u32;
            target.header.adapterId = path.targetInfo.adapterId;
            target.header.id = path.targetInfo.id;
            // SAFETY: the header names the struct it opens and its size.
            let named = unsafe { DisplayConfigGetDeviceInfo(&raw mut target.header) } == 0;
            let device_path = text_of(&target.monitorDevicePath);
            let edid = (named && !device_path.is_empty())
                .then(|| read_edid(&device_path))
                .flatten()
                .and_then(|bytes| Edid::parse(&bytes));
            let friendly = text_of(&target.monitorFriendlyDeviceName);
            Some(Target {
                gdi_name,
                name: Some(friendly.trim().to_string())
                    .filter(|name| !name.is_empty())
                    .or_else(|| edid.as_ref().and_then(|edid| edid.name.clone())),
                built_in: named && is_built_in(target.outputTechnology),
                identity: key_of(&device_path).map(|key| DisplayIdentity {
                    key: key.to_string(),
                    model: edid.as_ref().map(|edid| edid.model.clone()),
                    unit: edid.and_then(|edid| edid.unit),
                }),
            })
        })
        .collect())
}

fn gdi_name_of(path: &DISPLAYCONFIG_PATH_INFO) -> Option<String> {
    let mut source = DISPLAYCONFIG_SOURCE_DEVICE_NAME::default();
    source.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
    source.header.size = size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32;
    source.header.adapterId = path.sourceInfo.adapterId;
    source.header.id = path.sourceInfo.id;
    // SAFETY: the header names the struct it opens and its size.
    let asked = unsafe { DisplayConfigGetDeviceInfo(&raw mut source.header) };
    (asked == 0).then(|| text_of(&source.viewGdiDeviceName))
}

/// How brightly Windows shows ordinary white on one display in HDR: the slider "SDR content
/// brightness". Found once, then asked in some microseconds.
pub(crate) struct WhiteLevel(DISPLAYCONFIG_DEVICE_INFO_HEADER);

impl WhiteLevel {
    /// `None` in a remote session, and for a display that has just gone.
    pub(crate) fn of(monitor: isize) -> Option<Self> {
        let (name, _) = monitor_handles()
            .into_iter()
            .find(|&(_, handle)| handle == monitor)?;
        let path = active_paths()
            .ok()?
            .into_iter()
            .find(|path| gdi_name_of(path).as_ref() == Some(&name))?;
        Some(Self(DISPLAYCONFIG_DEVICE_INFO_HEADER {
            r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL,
            size: size_of::<DISPLAYCONFIG_SDR_WHITE_LEVEL>() as u32,
            adapterId: path.targetInfo.adapterId,
            id: path.targetInfo.id,
        }))
    }

    /// In units of 80 nits, which is how Windows composes a desktop in HDR.
    pub(crate) fn read(&self) -> Option<f32> {
        let mut level = DISPLAYCONFIG_SDR_WHITE_LEVEL {
            header: self.0,
            SDRWhiteLevel: 0,
        };
        // SAFETY: the header names the struct it opens and its size.
        let asked = unsafe { DisplayConfigGetDeviceInfo(&raw mut level.header) };
        (asked == 0 && level.SDRWhiteLevel > 0).then_some(level.SDRWhiteLevel as f32 / 1000.0)
    }
}

fn active_paths() -> Result<Vec<DISPLAYCONFIG_PATH_INFO>, u32> {
    loop {
        let (mut paths, mut modes) = (0, 0);
        // SAFETY: two counts to fill.
        let sized =
            unsafe { GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut paths, &mut modes) };
        if sized != ERROR_SUCCESS {
            return Err(sized);
        }
        let mut path_list = vec![DISPLAYCONFIG_PATH_INFO::default(); paths as usize];
        let mut mode_list = vec![DISPLAYCONFIG_MODE_INFO::default(); modes as usize];
        // SAFETY: both buffers have the room their counts say.
        let asked = unsafe {
            QueryDisplayConfig(
                QDC_ONLY_ACTIVE_PATHS,
                &mut paths,
                path_list.as_mut_ptr(),
                &mut modes,
                mode_list.as_mut_ptr(),
                null_mut(),
            )
        };
        match asked {
            ERROR_SUCCESS => {
                path_list.truncate(paths as usize);
                return Ok(path_list);
            }
            // A monitor joined between the two calls.
            ERROR_INSUFFICIENT_BUFFER => {}
            refused => return Err(refused),
        }
    }
}

fn is_built_in(technology: DISPLAYCONFIG_VIDEO_OUTPUT_TECHNOLOGY) -> bool {
    matches!(
        technology,
        DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL
            | DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED
            | DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED
            | DISPLAYCONFIG_OUTPUT_TECHNOLOGY_LVDS
    )
}

/// The device path without the interface class at its end: monitor model, then the port it is on.
fn key_of(device_path: &str) -> Option<&str> {
    let key = device_path
        .rfind("#{")
        .map_or(device_path, |class| &device_path[..class]);
    (!key.is_empty()).then_some(key)
}

/// The EDID Windows keeps for the monitor at this device path.
fn read_edid(device_path: &str) -> Option<Vec<u8>> {
    // SAFETY: an empty set, destroyed below; every struct handed over carries its own size, and the
    // detail call is asked for the device alone, which it answers although it reports no room for
    // the path.
    unsafe {
        let set = SetupDiCreateDeviceInfoList(null(), null_mut());
        if set == INVALID_HANDLE_VALUE as isize {
            return None;
        }
        let mut interface = SP_DEVICE_INTERFACE_DATA {
            cbSize: size_of::<SP_DEVICE_INTERFACE_DATA>() as u32,
            ..Default::default()
        };
        let mut device = SP_DEVINFO_DATA {
            cbSize: size_of::<SP_DEVINFO_DATA>() as u32,
            ..Default::default()
        };
        let path = wide(device_path);
        let mut edid = None;
        if SetupDiOpenDeviceInterfaceW(set, path.as_ptr(), 0, &mut interface) != 0 {
            SetupDiGetDeviceInterfaceDetailW(
                set,
                &interface,
                null_mut(),
                0,
                null_mut(),
                &mut device,
            );
            if device.DevInst != 0 {
                let key =
                    SetupDiOpenDevRegKey(set, &device, DICS_FLAG_GLOBAL, 0, DIREG_DEV, KEY_READ);
                if key != INVALID_HANDLE_VALUE {
                    let mut bytes = vec![0_u8; 4096];
                    let mut length = bytes.len() as u32;
                    let name = wide("EDID");
                    let read = RegQueryValueExW(
                        key,
                        name.as_ptr(),
                        null(),
                        null_mut(),
                        bytes.as_mut_ptr(),
                        &mut length,
                    );
                    if read == ERROR_SUCCESS {
                        bytes.truncate(length as usize);
                        edid = Some(bytes);
                    }
                    RegCloseKey(key);
                }
            }
        }
        SetupDiDestroyDeviceInfoList(set);
        edid
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_is_the_device_path_without_its_class() {
        assert_eq!(
            key_of(
                r"\\?\DISPLAY#LMA1A2B#5&11223344&0&UID4352#{e6f07b5f-ee97-4a90-b076-33f57bf4eaa7}"
            ),
            Some(r"\\?\DISPLAY#LMA1A2B#5&11223344&0&UID4352")
        );
        assert_eq!(key_of("something else"), Some("something else"));
        assert_eq!(key_of(""), None);
    }

    /// Asked of this machine, in HDR or not: 80 nits is the slider's lower end.
    #[test]
    fn the_white_of_a_display_is_no_darker_than_windows_lets_it_be() {
        for (name, handle) in monitor_handles() {
            if let Some(white) = WhiteLevel::of(handle).and_then(|level| level.read()) {
                assert!((1.0..=125.0).contains(&white), "{name}: {white}");
            }
        }
        assert!(WhiteLevel::of(1).is_none(), "a handle that names nothing");
    }

    /// Asked of the machine the test runs on, whatever it has: a CI runner's display may have no
    /// identity, but one it does have must not come from another display.
    #[test]
    fn each_display_of_this_machine_is_described_by_its_own_monitors() {
        let handles = monitor_handles();
        let placed: Vec<Placed<'_>> = handles
            .iter()
            .map(|(name, _)| Placed {
                name,
                origin: (0, 0),
            })
            .collect();
        let described = describe(&placed);
        assert_eq!(described.len(), handles.len());
        let mut keys = Vec::new();
        for ((name, handle), described) in handles.iter().zip(described) {
            let described = described.expect("a listed monitor is described");
            assert_eq!(described.native, NativeDisplay::Monitor(*handle), "{name}");
            keys.extend(
                described
                    .identities
                    .into_iter()
                    .map(|identity| identity.key),
            );
        }
        let all = keys.len();
        keys.sort();
        keys.dedup();
        assert_eq!(keys.len(), all, "a monitor was given to two displays");
        assert!(describe(&[Placed {
            name: r"\\.\DISPLAY999",
            origin: (0, 0)
        }])[0]
            .is_none());
    }
}
