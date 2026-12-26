//! How busy the processors are, with what this process takes of them.

use super::yardstick::others_share;

/// Processor seconds since some moment, over all processors.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct CpuTimes {
    pub(super) busy: f64,
    pub(super) total: f64,
    pub(super) own: f64,
}

pub(super) struct LoadWatch(Option<CpuTimes>);

impl LoadWatch {
    pub(super) fn start() -> Self {
        Self(cpu_times())
    }

    pub(super) fn others_share(&self) -> Option<f64> {
        others_share(self.0?, cpu_times()?)
    }
}

#[cfg(target_os = "windows")]
fn cpu_times() -> Option<CpuTimes> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, GetProcessTimes, GetSystemTimes,
    };

    const NONE: FILETIME = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let seconds = |time: FILETIME| {
        ((u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime)) as f64 / 1e7
    };
    let [mut idle, mut kernel, mut user] = [NONE; 3];
    let [mut created, mut exited, mut own_kernel, mut own_user] = [NONE; 4];
    // SAFETY: every pointer is to a FILETIME that outlives the call, and the pseudo handle of this
    // process needs no closing.
    let answered = unsafe {
        GetSystemTimes(&mut idle, &mut kernel, &mut user) != 0
            && GetProcessTimes(
                GetCurrentProcess(),
                &mut created,
                &mut exited,
                &mut own_kernel,
                &mut own_user,
            ) != 0
    };
    // The kernel's time holds the idle time.
    let total = seconds(kernel) + seconds(user);
    answered.then(|| CpuTimes {
        busy: total - seconds(idle),
        total,
        own: seconds(own_kernel) + seconds(own_user),
    })
}

/// Linux. macOS has no such files, and its reports go by the yardstick alone.
#[cfg(not(target_os = "windows"))]
fn cpu_times() -> Option<CpuTimes> {
    parse_proc(
        &std::fs::read_to_string("/proc/stat").ok()?,
        &std::fs::read_to_string("/proc/self/stat").ok()?,
    )
}
