//! The system's HID devices, by hidapi.

use std::io::{Error, ErrorKind};
use std::time::Duration;

use hidapi::{DeviceInfo, HidApi, HidDevice, HidError, MAX_REPORT_DESCRIPTOR_SIZE};
use lights::driver::Hid;

#[cfg(target_os = "windows")]
use super::hardware;
use super::{Handle, Hids, Listed, Shut};
use crate::lights::host::way::Plug;

pub(super) struct SystemHids;

type Asks<T> = Box<dyn FnOnce(&mut HidApi) -> Result<T, HidError> + Send>;

/// Nothing of hidapi's is shared here, so a device that hangs while it is asked for its name holds nobody
/// else. The list is kept because making one asks every device of the computer for its name, which is done once.
#[cfg(target_os = "windows")]
fn asks<T: Send + 'static>(asks: Asks<T>) -> Result<T, HidError> {
    use std::sync::{Mutex, PoisonError};

    static SPARE: Mutex<Vec<HidApi>> = Mutex::new(Vec::new());
    let spare = || SPARE.lock().unwrap_or_else(PoisonError::into_inner);
    let kept = spare().pop();
    let mut api = kept.map_or_else(HidApi::new, Ok)?;
    let answer = asks(&mut api);
    spare().push(api);
    answer
}

/// The one thread that lists and opens. hidapi's C library keeps its last error for all threads in one place,
/// and on macOS the list belongs to the thread that read it first, which must not end.
#[cfg(not(target_os = "windows"))]
fn asks<T: Send + 'static>(asks: Asks<T>) -> Result<T, HidError> {
    use std::sync::mpsc::{channel, Sender};
    use std::sync::OnceLock;

    type Job = Box<dyn FnOnce(&mut Option<HidApi>) + Send>;
    static THREAD: OnceLock<Option<Sender<Job>>> = OnceLock::new();

    let gone = || HidError::IoError {
        error: ErrorKind::BrokenPipe.into(),
    };
    let thread = THREAD.get_or_init(|| {
        let (tells, jobs) = channel::<Job>();
        let runs = move || {
            let mut api = None;
            jobs.into_iter().for_each(|job| job(&mut api));
        };
        let named = std::thread::Builder::new().name("lumasync-lights-hids".into());
        named.spawn(runs).ok().map(|_| tells)
    });
    let (tells, answer) = channel();
    let job: Job = Box::new(move |api| {
        let made = match api.take() {
            Some(api) => Ok(api),
            None => HidApi::new(),
        };
        let _ = tells.send(made.and_then(|made| asks(api.insert(made))));
    });
    let thread = thread.as_ref().ok_or_else(gone)?;
    thread.send(job).map_err(|_| gone())?;
    answer.recv().map_err(|_| gone())?
}

impl Hids for SystemHids {
    fn listed(&self, ids: &'static [Hid]) -> Result<Vec<Listed>, String> {
        let devices = devices(ids)?;
        let lists: Asks<Vec<Listed>> = Box::new(move |api| {
            api.reset_devices()?;
            for (vid, pid) in devices {
                api.add_devices(vid, pid)?;
            }
            Ok(api.device_list().map(listed).collect())
        });
        asks(lists).map_err(|error| error.to_string())
    }

    fn open(&self, path: &str) -> Result<Box<dyn Handle>, Shut> {
        let shut = |error: String| Shut::Other(error);
        let at = std::ffi::CString::new(path).map_err(|error| shut(error.to_string()))?;
        let opened = asks(Box::new(move |api| api.open_path(&at)));
        opened
            .map(|device| Box::new(Open(device)) as Box<dyn Handle>)
            .map_err(|error| {
                if is_forbidden(path, &error) {
                    Shut::NoPermission
                } else {
                    shut(error.to_string())
                }
            })
    }

    #[cfg(target_os = "windows")]
    fn lights_itself(&self, path: &str) -> bool {
        dynamic_lighting(path)
    }
}

/// Vendor and product of those to ask for their names; 0 is any.
#[cfg(not(target_os = "windows"))]
fn devices(ids: &[Hid]) -> Result<Vec<(u16, u16)>, String> {
    let any = |id: &Hid| (id.vid.unwrap_or(0), id.pid.unwrap_or(0));
    Ok(ids.iter().map(any).collect())
}

/// Vendor and product of those to ask for their names. A brand that is known by a usage alone would have every
/// keyboard and mouse asked: Windows says of each without opening it what it is used for.
#[cfg(target_os = "windows")]
fn devices(ids: &[Hid]) -> Result<Vec<(u16, u16)>, String> {
    let mut devices = std::collections::BTreeSet::new();
    let known = ids.iter().filter_map(|id| Some((id.vid?, id.pid?)));
    devices.extend(known);
    let by_usage = ids.iter().filter(|id| id.vid.is_none() || id.pid.is_none());
    if by_usage.clone().next().is_some() {
        let all = hardware::plugged().map_err(|error| error.to_string())?;
        let fits = |on: &hardware::Known| {
            by_usage.clone().any(|id| {
                id.vid.is_none_or(|vid| vid == on.vid)
                    && id.pid.is_none_or(|pid| pid == on.pid)
                    && id.usage.is_none_or(|usage| usage == on.usage)
            })
        };
        let fitting = all.iter().filter(|on| fits(on));
        devices.extend(fitting.map(|on| (on.vid, on.pid)));
    }
    Ok(devices.into_iter().collect())
}

/// The person's own switches, one for all devices and one for each. Never written.
#[cfg(target_os = "windows")]
fn dynamic_lighting(path: &str) -> bool {
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};

    const LIGHTING: &str = r"Software\Microsoft\Lighting";
    let is_on = |key: &str| {
        let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<u16>>();
        let (key, name) = (wide(key), wide("AmbientLightingEnabled"));
        let mut value = 0_u32;
        let mut bytes = std::mem::size_of_val(&value) as u32;
        // SAFETY: both strings end in a NUL and outlive the call, which writes `bytes` bytes at most.
        let code = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_DWORD,
                std::ptr::null_mut(),
                (&raw mut value).cast(),
                &mut bytes,
            )
        };
        (code == ERROR_SUCCESS).then_some(value != 0)
    };
    let own = path.trim_start_matches(r"\\?\");
    // A device nobody has switched follows the one for all. A Windows without that has no such lighting.
    is_on(LIGHTING) == Some(true) && is_on(&format!(r"{LIGHTING}\Devices\{own}")) != Some(false)
}

fn listed(on: &DeviceInfo) -> Listed {
    let said = |text: Option<&str>| {
        let text = text.map(str::trim).filter(|text| !text.is_empty());
        text.map(str::to_string)
    };
    let path = on.path().to_string_lossy().into_owned();
    Listed {
        plug: Plug {
            vid: on.vendor_id(),
            pid: on.product_id(),
            // For a device without one Windows' list has the socket's name there.
            serial: said(on.serial_number()).filter(|serial| !serial.contains('&')),
            location: location(&path),
        },
        usage: (on.usage_page(), on.usage()),
        name: name(&path, on, said(on.product_string())),
        path,
    }
}

#[cfg(target_os = "windows")]
fn name(path: &str, on: &DeviceInfo, said: Option<String>) -> Option<String> {
    hardware::name(path, on.vendor_id(), on.product_id(), said)
}

#[cfg(not(target_os = "windows"))]
fn name(_: &str, _: &DeviceInfo, said: Option<String>) -> Option<String> {
    said
}

/// Windows names a device by the socket it is in.
#[cfg(target_os = "windows")]
fn location(path: &str) -> Option<String> {
    Some(path.to_string())
}

/// The interface of the USB device: what stands behind it in the path is numbered as it comes.
#[cfg(target_os = "linux")]
fn location(path: &str) -> Option<String> {
    let node = std::path::Path::new(path).file_name()?;
    let device = std::path::Path::new("/sys/class/hidraw")
        .join(node)
        .join("device");
    let device = device.canonicalize().ok()?;
    Some(device.parent()?.to_string_lossy().into_owned())
}

/// Only an open device says it.
#[cfg(not(any(target_os = "windows", target_os = "linux")))]
fn location(_: &str) -> Option<String> {
    None
}

/// A device that is forbidden there opens all the same, and takes no byte.
#[cfg(target_os = "windows")]
fn is_forbidden(_: &str, _: &HidError) -> bool {
    false
}

#[cfg(target_os = "linux")]
fn is_forbidden(path: &str, _: &HidError) -> bool {
    let mut opens = std::fs::OpenOptions::new();
    let opened = opens.read(true).write(true).open(path);
    opened.is_err_and(|error| error.kind() == ErrorKind::PermissionDenied)
}

/// `kIOReturnNotPermitted`: the person has not allowed the app to listen to keyboards.
#[cfg(not(any(target_os = "windows", target_os = "linux")))]
fn is_forbidden(_: &str, error: &HidError) -> bool {
    error.to_string().contains("0xE00002E2")
}

struct Open(HidDevice);

fn failed(error: HidError) -> Error {
    match error {
        HidError::IoError { error } => error,
        other => {
            let text = other.to_string();
            // What Windows' way says after its second, in no kind of its own.
            let kind = if text.contains("WaitTimedOut") {
                ErrorKind::TimedOut
            } else {
                ErrorKind::Other
            };
            Error::new(kind, text)
        }
    }
}

impl Handle for Open {
    fn write(&mut self, report: &[u8], feature: bool) -> std::io::Result<()> {
        let written = if feature {
            self.0.send_feature_report(report)
        } else {
            self.0.write(report).map(drop)
        };
        written.map_err(failed)
    }

    fn feature(&mut self, id: u8, len: usize) -> std::io::Result<Vec<u8>> {
        let mut report = vec![0; len.max(1)];
        report[0] = id;
        let length = self.0.get_feature_report(&mut report).map_err(failed)?;
        report.truncate(length);
        Ok(report)
    }

    fn descriptor(&mut self) -> std::io::Result<Vec<u8>> {
        let mut bytes = vec![0; MAX_REPORT_DESCRIPTOR_SIZE];
        let length = self.0.get_report_descriptor(&mut bytes).map_err(failed)?;
        bytes.truncate(length);
        Ok(bytes)
    }

    fn read(&mut self, report: &mut [u8], within: Duration) -> std::io::Result<usize> {
        let within = i32::try_from(within.as_millis()).unwrap_or(i32::MAX);
        self.0.read_timeout(report, within).map_err(failed)
    }
}
