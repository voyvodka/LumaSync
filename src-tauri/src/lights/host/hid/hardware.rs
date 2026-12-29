//! What Windows keeps of the HID devices that are plugged in. None is opened for it.

use std::io::Error;
use std::mem::size_of;
use std::ptr::{null, null_mut};

use windows_sys::core::GUID;
use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
    CM_Get_DevNode_PropertyW, CM_Get_Device_IDW, CM_Get_Parent, CM_Locate_DevNodeW,
    SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInfo, SetupDiGetClassDevsW,
    SetupDiGetDeviceRegistryPropertyW, CM_LOCATE_DEVNODE_NORMAL, CR_SUCCESS, DIGCF_DEVICEINTERFACE,
    DIGCF_PRESENT, SPDRP_HARDWAREID, SP_DEVINFO_DATA,
};
use windows_sys::Win32::Devices::Properties::{
    DEVPKEY_Device_BusReportedDeviceDesc, DEVPROP_TYPE_STRING,
};
use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;

/// `GUID_DEVINTERFACE_HID`.
const HID: GUID = GUID::from_u128(0x4d1e55b2_f16f_11cf_88cb_001111000030);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Known {
    pub vid: u16,
    pub pid: u16,
    /// Usage page and usage.
    pub usage: (u16, u16),
}

/// One entry for each usage of a device. One that says less is left out.
pub(super) fn plugged() -> Result<Vec<Known>, Error> {
    let mut all = Vec::new();
    // SAFETY: the set is destroyed below; the struct carries its own size, and the buffer goes with its own.
    unsafe {
        let set = SetupDiGetClassDevsW(
            &HID,
            null(),
            null_mut(),
            DIGCF_PRESENT | DIGCF_DEVICEINTERFACE,
        );
        if set == INVALID_HANDLE_VALUE as isize {
            return Err(Error::last_os_error());
        }
        let mut device = SP_DEVINFO_DATA {
            cbSize: size_of::<SP_DEVINFO_DATA>() as u32,
            ..Default::default()
        };
        let mut at = 0;
        while SetupDiEnumDeviceInfo(set, at, &mut device) != 0 {
            at += 1;
            let mut text = vec![0_u16; 2048];
            let read = SetupDiGetDeviceRegistryPropertyW(
                set,
                &device,
                SPDRP_HARDWAREID,
                null_mut(),
                text.as_mut_ptr().cast(),
                (text.len() * size_of::<u16>()) as u32,
                null_mut(),
            );
            if read != 0 {
                all.extend(known(&String::from_utf16_lossy(&text)));
            }
        }
        SetupDiDestroyDeviceInfoList(set);
    }
    Ok(all)
}

/// `ids`: the hardware ids of one device, each with a NUL behind it.
fn known(ids: &str) -> Option<Known> {
    let ids = ids.to_uppercase();
    let hex = |text: &str| u16::from_str_radix(text.get(..4)?, 16).ok();
    let after = |mark: &str| ids.split_once(mark).map(|(_, rest)| rest);
    let id = |name: &str| {
        let rest = after(&format!("{name}_")).or_else(|| after(&format!("{name}&")))?;
        let digits = rest.split(['_', '&', '\0']).next()?;
        // By Bluetooth the vendor has its register in front: four digits, or two by Low Energy.
        hex(digits.get(digits.len().checked_sub(4)?..)?)
    };
    let (page, usage) = after("HID_DEVICE_UP:")?.split_once("_U:")?;
    Some(Known {
        vid: id("VID")?,
        pid: id("PID")?,
        usage: (hex(page)?, hex(usage)?),
    })
}

/// Windows' own driver for HID devices that another driver makes up. It says its own name for all of them.
const MADE_UP: &str = "hid_device_system_vhf";
/// From the HID device over its driver and its interface to the USB device, and one to spare.
const HIGHEST: usize = 5;

/// What the USB device behind `path` says it is, where `said` is no name of its own.
pub(super) fn name(path: &str, vid: u16, pid: u16, said: Option<String>) -> Option<String> {
    let is_made_up = path.to_ascii_lowercase().contains(MADE_UP);
    match said.filter(|_| !is_made_up) {
        Some(said) => Some(said),
        None => of_the_usb_device(path, &format!("USB\\VID_{vid:04X}&PID_{pid:04X}\\")),
    }
}

/// `own`: how the instance of that device begins. An interface of it has `&MI_` there, and a hub other numbers.
fn of_the_usb_device(path: &str, own: &str) -> Option<String> {
    let instance = path.strip_prefix(r"\\?\")?.rsplit_once('#')?.0;
    let instance: Vec<u16> = instance
        .replace('#', "\\")
        .encode_utf16()
        .chain([0])
        .collect();
    let mut node = 0;
    // SAFETY: the string ends in a NUL and outlives the call.
    let found =
        unsafe { CM_Locate_DevNodeW(&mut node, instance.as_ptr(), CM_LOCATE_DEVNODE_NORMAL) };
    if found != CR_SUCCESS {
        return None;
    }
    for _ in 0..HIGHEST {
        // SAFETY: both are plain numbers.
        if unsafe { CM_Get_Parent(&mut node, node, 0) } != CR_SUCCESS {
            return None;
        }
        let mut id = [0_u16; 201];
        // SAFETY: the length is that of the buffer.
        let read = unsafe { CM_Get_Device_IDW(node, id.as_mut_ptr(), id.len() as u32, 0) };
        let is_it = text(&id).to_uppercase().starts_with(own);
        if read == CR_SUCCESS && is_it {
            return says(node);
        }
    }
    None
}

fn says(node: u32) -> Option<String> {
    let mut name = [0_u16; 256];
    let mut bytes = size_of_val(&name) as u32;
    let mut kind = 0;
    // SAFETY: `bytes` is the length of the buffer, and all of it outlives the call.
    let read = unsafe {
        CM_Get_DevNode_PropertyW(
            node,
            &DEVPKEY_Device_BusReportedDeviceDesc,
            &mut kind,
            name.as_mut_ptr().cast(),
            &mut bytes,
            0,
        )
    };
    let name = text(&name).trim().to_string();
    (read == CR_SUCCESS && kind == DEVPROP_TYPE_STRING && !name.is_empty()).then_some(name)
}

fn text(wide: &[u16]) -> String {
    let end = wide.iter().position(|unit| *unit == 0);
    String::from_utf16_lossy(&wide[..end.unwrap_or(wide.len())])
}
