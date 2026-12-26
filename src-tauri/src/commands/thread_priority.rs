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
