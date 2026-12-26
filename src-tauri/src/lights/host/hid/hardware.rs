//! What Windows keeps of the HID devices that are plugged in. None is opened for it.

use std::io::Error;
use std::mem::size_of;
use std::ptr::{null, null_mut};

use windows_sys::core::GUID;
use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
    SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInfo, SetupDiGetClassDevsW,
    SetupDiGetDeviceRegistryPropertyW, DIGCF_DEVICEINTERFACE, DIGCF_PRESENT, SPDRP_HARDWAREID,
    SP_DEVINFO_DATA,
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
