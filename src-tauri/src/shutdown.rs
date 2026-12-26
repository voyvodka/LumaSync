//! The one orderly shutdown every trigger converges on: tray Quit, Ctrl+C in
//! dev, Cmd+Q (`RunEvent::Exit`), a programmatic exit or restart
//! (`RunEvent::ExitRequested`), and the Windows update installer. See
//! docs/architecture/ui-and-shell.md.

use std::ffi::OsString;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, Runtime};

use crate::commands::hue::commands::stop_hue_stream_before_exit;
use crate::commands::hue::state_store::HueRuntimeStateStore;
use crate::commands::launch::AUTOSTART_TRAY_ARG;
use crate::commands::lighting_mode::{stop_lighting_blocking, LightingRuntimeState};
use crate::commands::local_outputs::LocalOutputRegistry;

/// Hard-exit deadline for shutdown. The cleanup path joins worker threads,
/// drops SCStream, deactivates DTLS — each of which can theoretically hang
/// (objc cleanup, network timeout, mutex contention). The watchdog ensures
/// the process always dies within this window, even when something hangs.
const SHUTDOWN_WATCHDOG: Duration = Duration::from_secs(4);

/// Step 1 (lighting worker) is abandoned after this long.
const SHUTDOWN_LIGHTING_DEADLINE: Duration = Duration::from_millis(1_500);

/// Step 2 (Hue) must be finished this long after cleanup starts. Step 1 is
/// bounded to 1.5 s, so the Hue step always gets at least ~1.8 s, and the
/// remaining ~0.6 s under the watchdog is left for step 3 and the exit.
const SHUTDOWN_HUE_DEADLINE: Duration = Duration::from_millis(3_300);

/// The lights with a thread of their own are put back beside steps 1 and 2, from the first moment, and
/// must be done this long after cleanup starts.
const SHUTDOWN_LIGHTS_DEADLINE: Duration = SHUTDOWN_HUE_DEADLINE;

/// How long past its own deadline step 2 is waited on before being abandoned.
const SHUTDOWN_HUE_GRACE: Duration = Duration::from_millis(100);

/// What asked for the shutdown; only ever logged.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ShutdownTrigger {
    TrayQuit,
    // The Ctrl+C hook is dev-only and unix-only.
    #[cfg_attr(not(all(unix, debug_assertions)), allow(dead_code))]
    Sigint,
    ExitRequested,
    RestartRequested,
    AppExit,
    UpdateInstaller,
    WindowClose,
}

impl ShutdownTrigger {
    fn label(self) -> &'static str {
        match self {
            Self::TrayQuit => "tray-quit",
            Self::Sigint => "sigint",
            Self::ExitRequested => "exit-requested",
            Self::RestartRequested => "restart-requested",
            Self::AppExit => "app-exit",
            Self::UpdateInstaller => "update-installer",
            Self::WindowClose => "window-close",
        }
    }
}

/// Per-step bounds of `run_cleanup`. A value rather than constants so the
/// deadline behaviour can be tested without waiting out the real ones.
pub(crate) struct CleanupBudget {
    pub lighting: Duration,
    pub hue_deadline: Duration,
    pub hue_grace: Duration,
    pub lights_deadline: Duration,
}

const PRODUCTION_BUDGET: CleanupBudget = CleanupBudget {
    lighting: SHUTDOWN_LIGHTING_DEADLINE,
    hue_deadline: SHUTDOWN_HUE_DEADLINE,
    hue_grace: SHUTDOWN_HUE_GRACE,
    lights_deadline: SHUTDOWN_LIGHTS_DEADLINE,
};

/// The three cleanup steps and what goes on beside them, injected so the sequencing is testable.
pub(crate) struct CleanupSteps {
    pub quit_lights: Box<dyn FnOnce(Instant) + Send>,
    pub stop_lighting: Box<dyn FnOnce() -> Result<(), String> + Send>,
    pub stop_hue: Box<dyn FnOnce(Instant) -> String + Send>,
    pub clear_sink: Box<dyn FnOnce() + Send>,
}

pub(crate) fn app_cleanup_steps<R: Runtime>(app: &AppHandle<R>) -> CleanupSteps {
    let lights_app = app.clone();
    let lighting_app = app.clone();
    let hue_app = app.clone();
    let sink_app = app.clone();
    CleanupSteps {
        // Told nothing more first: a turn still under way would light what the host has just put back.
        quit_lights: Box::new(move |deadline| {
            let state = lights_app.state::<LightingRuntimeState>();
            state.outputs.driven.close();
            crate::lights::quit(&lights_app, deadline);
        }),
        // Closing first: a mode start already past the transition queue is
        // refused under the runtime lock rather than started after this stop.
        stop_lighting: Box::new(move || {
            crate::app_light::quit(&lighting_app);
            lighting_app.state::<LightingRuntimeState>().mark_closing();
            stop_lighting_blocking(&lighting_app).map(|_| ())
        }),
        stop_hue: Box::new(move |deadline| {
            crate::commands::hue::health::close(&hue_app);
            stop_hue_stream_before_exit(&hue_app.state::<HueRuntimeStateStore>(), deadline)
                .status
                .code
        }),
        clear_sink: Box::new(move || sink_app.state::<LocalOutputRegistry>().clear()),
    }
}

// ---------------------------------------------------------------------------
// run_cleanup — actually stops all background workers.
//
// Runs on a dedicated std::thread (NEVER the macOS main thread). Joins
// the ambilight worker (drops SCStream from a non-main thread, see
// LightingWorkerRuntime::stop), waits up to 3s for the Hue DTLS sender
// to ack shutdown, and releases the active serial sink.
// ---------------------------------------------------------------------------
pub(crate) fn run_cleanup(steps: CleanupSteps, budget: &CleanupBudget) {
    log::info!("[shutdown] cleanup thread started");
    let cleanup_started = Instant::now();

    // Beside the rest: each of these lights has a thread, and one that hangs keeps no strip and no bridge
    // waiting. Its deadline is the host's too, which leaves what is not done by then to the next launch.
    let lights_deadline = cleanup_started + budget.lights_deadline;
    let quit_lights = steps.quit_lights;
    let (lights_tx, lights_rx) = mpsc::channel::<()>();
    std::thread::Builder::new()
        .name("lumasync-shutdown-lights".into())
        .spawn(move || {
            quit_lights(lights_deadline);
            let _ = lights_tx.send(());
        })
        .ok();

    // 1. Ambilight / serial capture worker — bounded to 1.5s on shutdown.
    //
    // stop_lighting locks runtime_state.runtime, then apply_mode_change ->
    // stop_previous -> worker.stop() -> handle.join(). Worst case is ~1.6s when
    // the lock is held behind an in-flight set_lighting_mode warmup or a Solid
    // write waiting on a wedged port (OUTPUT_TIMEOUT_MS=500); the worker itself
    // no longer waits on the port, its writer thread does. With
    // no inner deadline this could starve step 2 (Hue deactivate) under the 4s
    // watchdog, leaving the bridge in entertainment mode ("phantom active
    // streamer"). So detach the call and abandon after 1.5s if it hasn't
    // returned. We BLOCK on recv_timeout here (not fire-and-forget) so step 2
    // only begins once step 1 returns or is abandoned, preserving the
    // sequential ordering. process::exit(0) below reaps the orphan thread even
    // if it is still wedged mid-join holding runtime.lock() -- we do not join it.
    let t1 = Instant::now();
    let stop_lighting = steps.stop_lighting;
    let (tx1, rx1) = mpsc::channel::<Result<(), String>>();
    std::thread::Builder::new()
        .name("lumasync-shutdown-lighting".into())
        .spawn(move || {
            let _ = tx1.send(stop_lighting());
        })
        .ok();
    match rx1.recv_timeout(budget.lighting) {
        Ok(Ok(())) => {
            log::info!("[shutdown] step 1 (stop_lighting) took {:?}", t1.elapsed())
        }
        Ok(Err(e)) => log::warn!("[shutdown] stop_lighting reported: {e}"),
        Err(_) => log::warn!(
            "[shutdown] step 1 (stop_lighting) abandoned after {:?}",
            t1.elapsed()
        ),
    }

    // 2. Hue entertainment stream — deactivate, then put the area's lights back
    //    the way they were before the stream started (off stays off).
    //
    // stop_hue_stream's worst case is HTTP deactivate (5s reqwest timeout)
    // + sender shutdown wait (3s Condvar) + the light restore, which blows
    // through the 4s watchdog when the bridge is slow or unreachable. So the
    // quit path passes a deadline that every one of those waits honours, and
    // this thread still abandons the call shortly after it in case something
    // does not. Bridge state restore is best-effort (the bridge times out the
    // entertainment session server-side anyway); process::exit(0) below tears
    // down an orphaned worker regardless.
    let t2 = Instant::now();
    let hue_deadline = cleanup_started + budget.hue_deadline;
    let stop_hue = steps.stop_hue;
    let (tx, rx) = mpsc::channel::<String>();
    std::thread::Builder::new()
        .name("lumasync-shutdown-hue".into())
        .spawn(move || {
            let _ = tx.send(stop_hue(hue_deadline));
        })
        .ok();
    let hue_wait = hue_deadline.saturating_duration_since(Instant::now()) + budget.hue_grace;
    match rx.recv_timeout(hue_wait) {
        Ok(code) => {
            log::info!(
                "[shutdown] step 2 (stop_hue_stream) took {:?} ({code})",
                t2.elapsed()
            )
        }
        Err(_) => log::warn!(
            "[shutdown] step 2 (stop_hue_stream) abandoned after {:?}",
            t2.elapsed()
        ),
    }

    let lights_wait = lights_deadline.saturating_duration_since(Instant::now()) + budget.hue_grace;
    match lights_rx.recv_timeout(lights_wait) {
        Ok(()) => log::info!(
            "[shutdown] the lights of brands were let go of {:?} after the start",
            cleanup_started.elapsed()
        ),
        Err(_) => log::warn!(
            "[shutdown] a light of a brand hangs, abandoned after {:?}",
            cleanup_started.elapsed()
        ),
    }

    // 3. Active LED sink (serial port session).
    let t3 = Instant::now();
    (steps.clear_sink)();
    log::info!("[shutdown] step 3 (sink clear) took {:?}", t3.elapsed());

    log::info!("[shutdown] cleanup complete, exiting");
}

/// How the process finally goes: `true` relaunches first. Never returns in
/// production; tests record the call instead.
type ExitAction = Arc<dyn Fn(bool) + Send + Sync>;

/// Idempotent shutdown state shared by every trigger. The first trigger wins;
/// exactly one caller gets to end the process.
pub(crate) struct ShutdownCoordinator {
    fired: AtomicBool,
    restart: AtomicBool,
    exit_claimed: AtomicBool,
    cleanup_done: Mutex<bool>,
    cleanup_done_changed: Condvar,
    /// The main thread has found the cleanup still at work.
    #[cfg(test)]
    waits_for_cleanup: AtomicBool,
}

impl ShutdownCoordinator {
    pub(crate) const fn new() -> Self {
        Self {
            fired: AtomicBool::new(false),
            restart: AtomicBool::new(false),
            exit_claimed: AtomicBool::new(false),
            cleanup_done: Mutex::new(false),
            cleanup_done_changed: Condvar::new(),
            #[cfg(test)]
            waits_for_cleanup: AtomicBool::new(false),
        }
    }

    fn try_begin(&self, restart: bool) -> bool {
        if self.fired.swap(true, Ordering::SeqCst) {
            return false;
        }
        self.restart.store(restart, Ordering::SeqCst);
        true
    }

    fn restart_requested(&self) -> bool {
        self.restart.load(Ordering::SeqCst)
    }

    fn mark_cleanup_done(&self) {
        let mut done = self
            .cleanup_done
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *done = true;
        self.cleanup_done_changed.notify_all();
    }

    /// `true` once cleanup has finished, `false` if `timeout` ran out first.
    fn wait_for_cleanup(&self, timeout: Duration) -> bool {
        let done = self
            .cleanup_done
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let (done, _) = self
            .cleanup_done_changed
            .wait_timeout_while(done, timeout, |done| {
                #[cfg(test)]
                self.waits_for_cleanup.fetch_or(!*done, Ordering::SeqCst);
                !*done
            })
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *done
    }

    /// Runs `exit` if no one else has; `false` means another thread owns the
    /// exit and is ending the process now.
    fn finish(&self, exit: &(dyn Fn(bool) + Send + Sync)) -> bool {
        if self.exit_claimed.swap(true, Ordering::SeqCst) {
            return false;
        }
        exit(self.restart_requested());
        true
    }

    /// Spawns the cleanup thread and the watchdog. `false` when an earlier
    /// trigger already started the shutdown.
    fn begin(
        &'static self,
        trigger: ShutdownTrigger,
        restart: bool,
        cleanup: Box<dyn FnOnce() + Send>,
        exit: ExitAction,
        watchdog: Duration,
    ) -> bool {
        if !self.try_begin(restart) {
            log::info!(
                "[shutdown] {} ignored — a shutdown is already in progress",
                trigger.label()
            );
            return false;
        }
        log::info!(
            "[shutdown] kicked off trigger={} restart={restart} (watchdog={watchdog:?})",
            trigger.label()
        );

        let cleanup_exit = Arc::clone(&exit);
        let spawned = std::thread::Builder::new()
            .name("lumasync-shutdown".into())
            .spawn(move || {
                cleanup();
                self.mark_cleanup_done();
                // A relaunch is left to whoever runs after `RunEvent::Exit`:
                // Tauri's plugins release the single-instance lock there, and a
                // new process spawned before that hands its launch to this one.
                if !self.restart_requested() {
                    self.finish(&*cleanup_exit);
                }
            });
        if let Err(error) = spawned {
            log::error!("[shutdown] could not spawn the cleanup thread ({error}) — exiting now");
            self.mark_cleanup_done();
            self.finish(&*exit);
            return true;
        }

        let watchdog_exit = Arc::clone(&exit);
        let spawned = std::thread::Builder::new()
            .name("lumasync-shutdown-watchdog".into())
            .spawn(move || {
                std::thread::sleep(watchdog);
                if !self.exit_claimed.load(Ordering::SeqCst) {
                    log::warn!("[shutdown] watchdog fired — forcing exit (cleanup hung)");
                }
                self.finish(&*watchdog_exit);
            });
        if let Err(error) = spawned {
            log::error!("[shutdown] could not spawn the shutdown watchdog: {error}");
        }
        true
    }

    /// The main thread's half of `RunEvent::Exit`: wait for cleanup, bounded by
    /// the watchdog, then end the process here. `false` means another thread
    /// owns the exit.
    fn hold_until_exit(&self, timeout: Duration, exit: &(dyn Fn(bool) + Send + Sync)) -> bool {
        log::info!("[shutdown] main thread holding exit until cleanup finishes");
        if !self.wait_for_cleanup(timeout) {
            log::warn!(
                "[shutdown] cleanup still running at the watchdog deadline — exiting anyway"
            );
        }
        self.finish(exit)
    }
}

static COORDINATOR: ShutdownCoordinator = ShutdownCoordinator::new();

/// Whether a shutdown has started. Windows closing from here on are the app
/// going away, not the user closing them.
pub(crate) fn in_progress() -> bool {
    COORDINATOR.fired.load(Ordering::SeqCst)
}

/// Starts the orderly shutdown; later triggers are logged and ignored.
pub(crate) fn begin<R: Runtime>(app: &AppHandle<R>, trigger: ShutdownTrigger, restart: bool) {
    let cleanup_app = app.clone();
    let exit_app = app.clone();
    COORDINATOR.begin(
        trigger,
        restart,
        Box::new(move || run_cleanup(app_cleanup_steps(&cleanup_app), &PRODUCTION_BUDGET)),
        Arc::new(move |restart| exit_process(&exit_app, restart)),
        SHUTDOWN_WATCHDOG,
    );
}

/// `RunEvent::Exit`, on the main thread. Never returns into Tauri's teardown.
pub(crate) fn hold_main_thread_until_exit<R: Runtime>(app: &AppHandle<R>) -> ! {
    let exit_app = app.clone();
    COORDINATOR.hold_until_exit(SHUTDOWN_WATCHDOG, &move |restart| {
        exit_process(&exit_app, restart)
    });
    // Another thread won the exit and is ending the process right now.
    loop {
        std::thread::park();
    }
}

/// The updater's `on_before_exit` hook. On Windows the plugin launches the
/// installer and exits the process itself as soon as this returns, so the
/// cleanup runs inline, with its per-step bounds and no watchdog to race it.
pub(crate) fn cleanup_before_installer<R: Runtime>(app: &AppHandle<R>) {
    if !COORDINATOR.try_begin(false) {
        log::info!("[shutdown] update-installer ignored — a shutdown is already in progress");
        return;
    }
    log::info!(
        "[shutdown] kicked off trigger={} restart=false (inline)",
        ShutdownTrigger::UpdateInstaller.label()
    );
    run_cleanup(app_cleanup_steps(app), &PRODUCTION_BUDGET);
    COORDINATOR.mark_cleanup_done();
    // What the plugin's default hook did, which ours replaces.
    app.cleanup_before_exit();
}

/// Whether `RunEvent::ExitRequested` carries Tauri's restart code, which
/// `prevent_exit` cannot stop.
pub(crate) fn is_restart_code(code: Option<i32>) -> bool {
    code == Some(tauri::RESTART_EXIT_CODE)
}

fn exit_process<R: Runtime>(app: &AppHandle<R>, restart: bool) {
    cleanup_orphan_socket();
    if restart {
        let mut env = app.env();
        env.args_os = relaunch_args(env.args_os);
        log::info!("[shutdown] relaunching");
        tauri::process::restart(&env);
    }
    std::process::exit(0);
}

/// A relaunch is always one the user asked for from the window, so it must not
/// inherit autostart's start-hidden flag.
fn relaunch_args(args: Vec<OsString>) -> Vec<OsString> {
    let mut args = args.into_iter();
    args.next()
        .into_iter()
        .chain(args.filter(|arg| arg != AUTOSTART_TRAY_ARG))
        .collect()
}

// Hard-exit bypasses plugin destroy(), leaking the single-instance socket.
// See docs/architecture/ui-and-shell.md.
fn cleanup_orphan_socket() {
    let path = "/tmp/com_lumasync_app_si.sock";
    match std::fs::remove_file(path) {
        Ok(()) => log::info!("[shutdown] removed orphan socket {path}"),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => log::warn!("[shutdown] could not remove {path}: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::OsString;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use crate::test_wait::{wait_until, Gate, FAR_OFF};

    use super::{
        is_restart_code, relaunch_args, run_cleanup, CleanupBudget, CleanupSteps,
        ShutdownCoordinator, ShutdownTrigger,
    };

    const MS: Duration = Duration::from_millis(1);

    fn coordinator() -> &'static ShutdownCoordinator {
        Box::leak(Box::new(ShutdownCoordinator::new()))
    }

    /// Every exit the coordinator performs: whether it relaunched, and whether
    /// cleanup had finished by then.
    #[derive(Clone, Default)]
    struct ExitLog {
        exits: Arc<Mutex<Vec<(bool, bool)>>>,
        cleanup_finished: Arc<AtomicBool>,
    }

    impl ExitLog {
        fn action(&self) -> Arc<dyn Fn(bool) + Send + Sync> {
            let log = self.clone();
            Arc::new(move |restart| {
                let finished = log.cleanup_finished.load(Ordering::SeqCst);
                log.exits.lock().unwrap().push((restart, finished));
            })
        }

        fn cleanup(&self) -> Box<dyn FnOnce() + Send> {
            let held = Gate::default();
            held.open();
            self.cleanup_behind(&held)
        }

        /// One that hangs until `held` opens.
        fn cleanup_behind(&self, held: &Gate) -> Box<dyn FnOnce() + Send> {
            let finished = Arc::clone(&self.cleanup_finished);
            let held = held.clone();
            Box::new(move || {
                held.pass();
                finished.store(true, Ordering::SeqCst);
            })
        }

        fn exits(&self) -> Vec<(bool, bool)> {
            self.exits.lock().unwrap().clone()
        }
    }

    /// `left` of the two threads that can end the process have not had their turn yet: each lets go of
    /// its exit after it.
    fn wait_for_turns(exit: &Arc<dyn Fn(bool) + Send + Sync>, left: usize) {
        wait_until("the cleanup and the watchdog have had their turn", || {
            Arc::strong_count(exit) == 1 + left
        });
    }

    #[test]
    fn a_quit_cleans_up_then_exits() {
        let log = ExitLog::default();
        let exit = log.action();

        let begun = coordinator().begin(
            ShutdownTrigger::TrayQuit,
            false,
            log.cleanup(),
            Arc::clone(&exit),
            FAR_OFF,
        );
        assert!(begun);
        wait_for_turns(&exit, 1);

        assert_eq!(log.exits(), vec![(false, true)]);
    }

    /// Whichever of the two is first, the other must not exit a second time.
    #[test]
    fn the_cleanup_and_the_watchdog_exit_once_between_them() {
        let log = ExitLog::default();
        let exit = log.action();

        coordinator().begin(
            ShutdownTrigger::TrayQuit,
            false,
            log.cleanup(),
            Arc::clone(&exit),
            20 * MS,
        );
        wait_for_turns(&exit, 0);

        assert_eq!(log.exits().len(), 1);
    }

    #[test]
    fn a_hung_cleanup_is_ended_by_the_watchdog() {
        let log = ExitLog::default();
        let exit = log.action();
        let hung = Gate::default();

        coordinator().begin(
            ShutdownTrigger::TrayQuit,
            false,
            log.cleanup_behind(&hung),
            Arc::clone(&exit),
            20 * MS,
        );
        wait_for_turns(&exit, 1);

        assert_eq!(log.exits(), vec![(false, false)]);
        hung.open();
    }

    /// Cmd+Q: returning from `RunEvent::Exit` let AppKit end the process under
    /// the cleanup thread, so every step after the first was lost.
    #[test]
    fn the_main_thread_holds_the_exit_until_cleanup_has_finished() {
        let log = ExitLog::default();
        let coordinator = coordinator();
        let exit = log.action();
        let working = Gate::default();

        coordinator.begin(
            ShutdownTrigger::AppExit,
            false,
            log.cleanup_behind(&working),
            Arc::clone(&exit),
            FAR_OFF,
        );
        let main_exit = Arc::clone(&exit);
        let main = std::thread::spawn(move || coordinator.hold_until_exit(FAR_OFF, &*main_exit));
        wait_until("the main thread waits for the cleanup", || {
            coordinator.waits_for_cleanup.load(Ordering::SeqCst)
        });
        assert_eq!(log.exits(), vec![], "exited before cleanup finished");
        working.open();
        main.join().expect("the main thread");
        // The cleanup thread may have the exit and still be in it.
        wait_for_turns(&exit, 1);

        assert_eq!(log.exits(), vec![(false, true)]);
    }

    #[test]
    fn the_main_thread_gives_up_waiting_at_the_watchdog_deadline() {
        let log = ExitLog::default();
        let coordinator = coordinator();
        let hung = Gate::default();

        coordinator.begin(
            ShutdownTrigger::AppExit,
            false,
            log.cleanup_behind(&hung),
            log.action(),
            FAR_OFF,
        );
        assert!(coordinator.hold_until_exit(20 * MS, &*log.action()));

        assert_eq!(log.exits(), vec![(false, false)]);
        hung.open();
    }

    /// A relaunch before `RunEvent::Exit` would find the single-instance lock
    /// still held and hand its launch straight back to the dying process.
    #[test]
    fn a_restart_is_left_to_the_main_thread_after_exit() {
        let log = ExitLog::default();
        let coordinator = coordinator();
        let exit = log.action();

        coordinator.begin(
            ShutdownTrigger::RestartRequested,
            true,
            log.cleanup(),
            Arc::clone(&exit),
            FAR_OFF,
        );
        wait_for_turns(&exit, 1);
        assert!(
            log.exits().is_empty(),
            "the cleanup thread relaunched on its own"
        );

        assert!(coordinator.hold_until_exit(FAR_OFF, &*exit));
        assert_eq!(log.exits(), vec![(true, true)]);
    }

    #[test]
    fn the_first_trigger_wins() {
        let log = ExitLog::default();
        let coordinator = coordinator();

        assert!(coordinator.begin(
            ShutdownTrigger::RestartRequested,
            true,
            log.cleanup(),
            log.action(),
            FAR_OFF,
        ));
        assert!(!coordinator.begin(
            ShutdownTrigger::AppExit,
            false,
            log.cleanup(),
            log.action(),
            FAR_OFF,
        ));
        assert!(coordinator.hold_until_exit(FAR_OFF, &*log.action()));
        assert_eq!(
            log.exits(),
            vec![(true, true)],
            "the later trigger dropped the restart"
        );
    }

    /// What a cleanup did, in order, and the deadline its Hue step was given.
    #[derive(Clone, Default)]
    struct Done {
        order: Arc<Mutex<Vec<&'static str>>>,
        hue_deadline: Arc<Mutex<Option<Instant>>>,
    }

    impl Done {
        /// Steps that take until `lighting` and `hue` open.
        fn steps(&self, lighting: &Gate, hue: &Gate) -> CleanupSteps {
            let (first, second, last) = (self.clone(), self.clone(), self.clone());
            let (lighting, hue) = (lighting.clone(), hue.clone());
            CleanupSteps {
                quit_lights: Box::new(|_| ()),
                stop_lighting: Box::new(move || {
                    lighting.pass();
                    // Time for a step that does not wait for this one to go first.
                    (0..1_000).for_each(|_| std::thread::yield_now());
                    first.order.lock().unwrap().push("lighting");
                    Ok(())
                }),
                stop_hue: Box::new(move |deadline| {
                    *second.hue_deadline.lock().unwrap() = Some(deadline);
                    second.order.lock().unwrap().push("hue-start");
                    hue.pass();
                    second.order.lock().unwrap().push("hue-end");
                    "HUE_STREAM_STOPPED".to_string()
                }),
                clear_sink: Box::new(move || last.order.lock().unwrap().push("sink")),
            }
        }

        fn order(&self) -> Vec<&'static str> {
            self.order.lock().unwrap().clone()
        }
    }

    fn opened() -> Gate {
        let gate = Gate::default();
        gate.open();
        gate
    }

    /// No step that ends is cut short by it.
    const AMPLE: CleanupBudget = CleanupBudget {
        lighting: FAR_OFF,
        hue_deadline: FAR_OFF,
        hue_grace: FAR_OFF,
        lights_deadline: FAR_OFF,
    };

    #[test]
    fn cleanup_runs_the_steps_in_order() {
        let done = Done::default();
        let started = Instant::now();

        run_cleanup(done.steps(&opened(), &opened()), &AMPLE);

        assert_eq!(done.order(), ["lighting", "hue-start", "hue-end", "sink"]);
        let deadline = done.hue_deadline.lock().unwrap();
        let deadline = deadline.expect("hue step never ran");
        assert!(deadline >= started + AMPLE.hue_deadline);
        assert!(deadline < Instant::now() + AMPLE.hue_deadline);
    }

    /// A lighting stop wedged behind a mode change must not eat the Hue step's
    /// time: the bridge would stay in entertainment mode.
    #[test]
    fn a_wedged_lighting_step_is_abandoned_and_hue_still_runs() {
        let done = Done::default();
        let wedged = Gate::default();
        let budget = CleanupBudget {
            lighting: 20 * MS,
            ..AMPLE
        };

        run_cleanup(done.steps(&wedged, &opened()), &budget);

        assert_eq!(done.order(), ["hue-start", "hue-end", "sink"]);
        wedged.open();
    }

    #[test]
    fn a_wedged_hue_step_is_abandoned_at_its_deadline() {
        let done = Done::default();
        let wedged = Gate::default();
        let budget = CleanupBudget {
            hue_deadline: 100 * MS,
            hue_grace: 50 * MS,
            ..AMPLE
        };
        let started = Instant::now();

        run_cleanup(done.steps(&opened(), &wedged), &budget);

        assert!(started.elapsed() >= budget.hue_deadline + budget.hue_grace);
        let mut order = done.order();
        // Its thread may not have come to its first line by then.
        order.retain(|step| *step != "hue-start");
        assert_eq!(order, ["lighting", "sink"]);
        wedged.open();
    }

    /// Beside the two steps and not behind them, and waited for once they are done.
    #[test]
    fn the_lights_of_brands_are_put_back_from_the_first_moment_and_waited_for() {
        let (done, begun, hue_is_over) = (Done::default(), Gate::default(), Gate::default());
        let put_back = Arc::new(AtomicBool::new(false));
        let steps = done.steps(&begun, &opened());
        let stop_hue = steps.stop_hue;
        let (over, waits, is_done) = (hue_is_over.clone(), hue_is_over, Arc::clone(&put_back));
        let steps = CleanupSteps {
            // Step 1 waits for it to begin, and it waits for the end of step 2.
            quit_lights: Box::new(move |_| {
                begun.open();
                waits.pass();
                is_done.store(true, Ordering::SeqCst);
            }),
            stop_hue: Box::new(move |deadline| {
                let code = stop_hue(deadline);
                over.open();
                code
            }),
            ..steps
        };
        run_cleanup(steps, &AMPLE);
        assert!(put_back.load(Ordering::SeqCst), "the app ended before it");
        assert_eq!(done.order(), ["lighting", "hue-start", "hue-end", "sink"]);
    }

    /// Hue is stopped as if it were not there, and the app ends in time.
    #[test]
    fn a_light_that_hangs_keeps_neither_hue_nor_the_exit_waiting() {
        let (done, hung) = (Done::default(), Gate::default());
        let held = hung.clone();
        let steps = CleanupSteps {
            quit_lights: Box::new(move |_| held.pass()),
            ..done.steps(&opened(), &opened())
        };
        let budget = CleanupBudget {
            hue_grace: 20 * MS,
            lights_deadline: 20 * MS,
            ..AMPLE
        };
        run_cleanup(steps, &budget);
        assert_eq!(done.order(), ["lighting", "hue-start", "hue-end", "sink"]);
        hung.open();
    }

    #[test]
    fn every_step_is_over_before_the_watchdog() {
        let budget = super::PRODUCTION_BUDGET;
        let last = budget.hue_deadline.max(budget.lights_deadline) + budget.hue_grace;
        assert!(last < super::SHUTDOWN_WATCHDOG);
    }

    #[test]
    fn only_tauris_restart_code_is_a_restart() {
        assert!(is_restart_code(Some(tauri::RESTART_EXIT_CODE)));
        assert!(!is_restart_code(Some(0)));
        assert!(!is_restart_code(None));
    }

    #[test]
    fn a_relaunch_drops_the_autostart_flag_and_keeps_the_rest() {
        let args = |list: &[&str]| list.iter().map(OsString::from).collect::<Vec<_>>();
        assert_eq!(
            relaunch_args(args(&["/app/lumasync", "--tray", "--verbose"])),
            args(&["/app/lumasync", "--verbose"])
        );
        assert_eq!(relaunch_args(args(&["--tray"])), args(&["--tray"]));
        assert!(relaunch_args(Vec::new()).is_empty());
    }
}
