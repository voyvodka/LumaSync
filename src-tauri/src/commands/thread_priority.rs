//! The priority of the threads the lights depend on.

/// Puts the calling thread ahead of the ones that fill the processor, for as long as it lives. The
/// worker, the serial writer and Hue's sender do little and wait for the clock: a game that keeps
/// every core busy woke them tens of milliseconds late. Not the capture's thread, which waits for the
/// graphics card behind that game. Linux gives no program the right to it.
/// docs/architecture/output-timing.md
pub(crate) fn raise() {
    #[cfg(test)]
    ASKED.set(true);
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::System::Threading::{
            GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_ABOVE_NORMAL,
        };
        // SAFETY: the handle stands for the calling thread and needs no closing.
        if unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_ABOVE_NORMAL) } == 0 {
            log::debug!("[thread-priority] refused; the thread stays at normal");
        }
    }
    #[cfg(target_os = "macos")]
    {
        const USER_INTERACTIVE: std::ffi::c_uint = 0x21;
        extern "C" {
            fn pthread_set_qos_class_self_np(
                class: std::ffi::c_uint,
                relative_priority: std::ffi::c_int,
            ) -> std::ffi::c_int;
        }
        // SAFETY: changes the calling thread alone, and takes any class it knows.
        let refused = unsafe { pthread_set_qos_class_self_np(USER_INTERACTIVE, 0) };
        if refused != 0 {
            log::debug!("[thread-priority] refused ({refused}); the thread stays as it was");
        }
    }
}

#[cfg(test)]
thread_local! {
    static ASKED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Whether the calling thread has asked for it, on any system.
#[cfg(test)]
pub(crate) fn has_asked() -> bool {
    ASKED.get()
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};

    use windows_sys::Win32::System::Threading::{
        GetCurrentThread, GetThreadPriority, THREAD_PRIORITY_ABOVE_NORMAL,
    };

    use super::*;

    fn is_raised() -> bool {
        // SAFETY: as in `raise`.
        unsafe { GetThreadPriority(GetCurrentThread()) == THREAD_PRIORITY_ABOVE_NORMAL }
    }

    #[test]
    fn only_the_thread_that_asks_is_raised() {
        std::thread::scope(|scope| {
            scope.spawn(|| {
                assert!(!is_raised());
                raise();
                assert!(is_raised());
                scope.spawn(|| assert!(!is_raised(), "a thread it starts is not"));
            });
        });
    }

    /// How late a wait of 16 ms ends while every core is busy, at both priorities in turn:
    /// `cargo test report_waits_under_full_load -- --ignored --nocapture`.
    #[test]
    #[ignore = "fills every core for some seconds"]
    fn report_waits_under_full_load() {
        const WAIT: Duration = Duration::from_millis(16);
        let done = AtomicBool::new(false);
        let late = |raised: bool| {
            std::thread::scope(|scope| {
                scope
                    .spawn(|| {
                        if raised {
                            raise();
                        }
                        (0..25)
                            .map(|_| {
                                let started = Instant::now();
                                std::thread::sleep(WAIT);
                                started.elapsed().saturating_sub(WAIT)
                            })
                            .collect::<Vec<_>>()
                    })
                    .join()
                    .expect("waits")
            })
        };
        std::thread::scope(|scope| {
            let cores = std::thread::available_parallelism().map_or(8, usize::from);
            for _ in 0..cores {
                scope.spawn(|| {
                    while !done.load(Ordering::Relaxed) {
                        std::hint::spin_loop();
                    }
                });
            }
            let (mut normal, mut raised) = (Vec::new(), Vec::new());
            for _ in 0..12 {
                normal.extend(late(false));
                raised.extend(late(true));
            }
            done.store(true, Ordering::Relaxed);
            for (name, mut late) in [("normal", normal), ("raised", raised)] {
                late.sort_unstable();
                let at = |share: usize| late[(late.len() * share / 100).min(late.len() - 1)];
                println!(
                    "{name}: late by {:.1?} median, {:.1?} 95th, {:.1?} 99th, {:.1?} at most",
                    at(50),
                    at(95),
                    at(99),
                    at(100)
                );
            }
        });
    }
}
