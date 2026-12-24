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

/// From `/proc/stat` and `/proc/self/stat`, both in hundredths of a second.
#[cfg(any(not(target_os = "windows"), test))]
fn parse_proc(system: &str, own: &str) -> Option<CpuTimes> {
    const TICKS: f64 = 100.0;
    let ticks: Vec<f64> = system
        .lines()
        .find_map(|line| line.strip_prefix("cpu "))?
        .split_whitespace()
        // What guests took is in the first two already.
        .take(8)
        .map_while(|value| value.parse().ok())
        .collect();
    let total: f64 = ticks.iter().sum();
    let idle = ticks.get(3)? + ticks.get(4)?;
    // The name in brackets may hold spaces, and brackets.
    let mut after_name = own.rsplit_once(')')?.1.split_whitespace().skip(11);
    let mut next = || after_name.next()?.parse::<f64>().ok();
    let own = next()? + next()?;
    Some(CpuTimes {
        busy: (total - idle) / TICKS,
        total: total / TICKS,
        own: own / TICKS,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proc_files_are_read_past_a_name_with_brackets() {
        let system = "cpu  100 5 50 800 20 3 2 0 40 0\ncpu0 1 1 1 1 1 1 1 0 0 0\nintr 5\n";
        let own = "77 (a (b) c) R 1 2 3 4 5 6 7 8 9 10 250 50 0 0 20 0 9";
        assert_eq!(
            parse_proc(system, own),
            Some(CpuTimes {
                busy: 1.6,
                total: 9.8,
                own: 3.0
            })
        );
        assert_eq!(parse_proc("", own), None);
        assert_eq!(parse_proc(system, "77"), None);
    }

    #[cfg(any(target_os = "windows", target_os = "linux"))]
    #[test]
    fn this_system_says_how_busy_it_is() {
        let from = cpu_times().expect("processor times");
        assert!(from.total > 0.0 && from.busy <= from.total);
        assert!(from.own <= from.busy);
    }
}
