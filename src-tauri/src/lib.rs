// SPDX-License-Identifier: GPL-3.0-or-later
// Additional permission under GPL section 7: see NOTICE.md.

// LumaSync — tray-first runtime shell. Plugin registration order
// matters (single-instance first). Shutdown triggers all converge on
// `shutdown::begin` — see docs/architecture/ui-and-shell.md.

use tauri::{AppHandle, Emitter, EventTarget, Manager, RunEvent, Runtime};

mod commands {
    pub mod allowed_boards;
    pub mod ambilight_capture;
    pub mod ambilight_scene;
    pub mod device_connection;
    pub mod device_handshake;
    pub mod displays;
    pub mod hue;
    pub mod hue_http;
    pub mod hue_intensity;
    pub mod hue_onboarding;
    pub mod launch;
    pub mod led_calibration;
    pub mod led_laps;
    pub mod led_output;
    pub mod led_sink;
    pub mod light_areas;
    pub mod light_frames;
    pub mod lighting_mode;
    pub mod local_outputs;
    pub mod local_reconnect;
    pub mod main_thread;
    pub mod notifications;
    pub mod on_screen;
    pub mod overlay_window;
    pub mod platform;
    pub(crate) mod port_gate;
    pub mod room_affinity;
    pub mod room_feed;
    pub mod room_map;
    pub mod runtime_quality;
    pub mod runtime_telemetry;
    pub mod screen_capture_permission;
    pub mod secret_store;
    pub mod shell_state;
    pub mod status;
    pub mod test_pattern;
    pub mod thread_priority;
    pub mod updater;
    pub mod window_drag;
    pub mod window_visibility;
    pub mod wled_discovery;
    pub mod wled_sink;
}

#[cfg(target_os = "macos")]
mod macos_window;

// A listed game or player and its light.
mod app_light;
mod autostart;
// Lights off while the user is away, and back when they return.
mod away;
mod build_identity;
// The list of lights. The drivers are the crate of the same name, `::lights`.
mod lights;
mod schedule;
mod startup_timing;

// Single source for every Tauri event name — see its module doc.
mod events;
mod panic_log;
mod shutdown;
mod tray;

// Evidence-gathering hooks for the CI platform bench; never in a release bin.
#[cfg(debug_assertions)]
mod smoke_bench;
#[cfg(debug_assertions)]
mod smoke_overlay;

mod models {
    pub mod led_strips;
    pub mod light_places;
    pub mod room_map;
    pub mod strip_tape;
}

// Shared LAN-discovery primitives (mDNS responder registry).
mod network;

// Lives in-crate rather than under `tests/` because `mod commands` is private.
#[cfg(test)]
mod ipc_tests;
#[cfg(test)]
mod test_wait;

use self::lights::{
    add_light, blink_found, blink_light, find_light_at, forget_light, get_light_brands, get_lights,
    open_firewall_settings, pair_light, replace_light, report_light, retry_light,
    start_light_search, stop_light_search, stop_pairing, update_light, LightsState,
};
use app_light::{get_app_lights, hold_app_lights, list_open_apps};
use commands::device_connection::{list_serial_ports, run_serial_health_check, SerialPortAccess};
use commands::displays::{choose_capture_display, get_displays, DisplayState};
use commands::hue::areas::commands::{
    allow_hue_area_change, create_hue_area, delete_hue_area, read_hue_area, save_hue_area,
    undo_hue_area_change,
};
use commands::hue::areas::HueAreaChanges;
use commands::hue::commands::{get_hue_area_channels, simulate_hue_fault};
use commands::hue::forget::forget_hue_bridge;
use commands::hue::health::{get_hue_health, retry_hue_health, watch_hue_health};
use commands::hue::lights::{get_hue_light_names, identify_hue_lights};
use commands::hue::state_store::HueRuntimeStateStore;
use commands::hue_onboarding::{
    check_hue_stream_readiness, discover_hue_bridges, list_hue_entertainment_areas,
    migrate_hue_credentials, pair_hue_bridge, validate_hue_credentials, verify_hue_bridge_ip,
};
use commands::launch::{get_launch_context, launched_to_tray, AUTOSTART_TRAY_ARG};
use commands::light_areas::read_light_areas;
use commands::lighting_mode::outputs::{
    apply_outputs, get_lighting_runtime, set_lights_from_outside,
};
use commands::lighting_mode::tuning::retune_lighting;
use commands::lighting_mode::{
    start_led_test_pattern, stop_led_test_pattern, LightingRuntimeState,
};
use commands::local_outputs::{get_local_outputs, LocalOutputRegistry};
use commands::local_reconnect::LocalReconnect;
use commands::notifications::{request_notification_permission, show_notification};
use commands::on_screen::colours::subscribe_on_screen_colors;
use commands::on_screen::delay::set_on_screen_delay;
use commands::on_screen::looks::set_on_screen_look;
use commands::on_screen::scene::set_on_screen_picture;
use commands::on_screen::session::{
    close_on_screen, get_on_screen, open_on_screen, touch_on_screen,
};
use commands::on_screen::strip::light_on_screen_strip;
use commands::on_screen::{EndedBy, OnScreenState};
use commands::overlay_window::{
    close_display_overlay, open_display_overlay, update_display_overlay_preview, OverlayState,
};
use commands::platform::open_log_dir;
use commands::room_feed::{subscribe_room_lights, unsubscribe_room_lights};
use commands::room_map::save_load::{copy_background_image, update_hue_channel_positions};
use commands::runtime_telemetry::{
    get_runtime_telemetry, get_runtime_telemetry_history, register_runtime_health_sink,
    RuntimeHealth, RuntimeTelemetryState, RUNTIME_HEALTH_CHANGED_EVENT,
};
use commands::screen_capture_permission::{
    get_screen_capture_permission, open_screen_capture_settings,
};
use commands::shell_state::{
    get_shell_state, patch_shell_state, replace_shell_state, ShellStateStore,
};
use commands::updater::{check_for_update, download_and_install_update, PendingUpdate};
use commands::window_drag::start_window_drag;
use commands::window_visibility::{
    get_main_window_visibility, MainWindowVisibilityState, PageRest,
};
use events::SHELL_CLOSE_TO_TRAY_EVENT;
use schedule::get_light_schedule;
use tray::beside::{answer_beside, leave_beside, Beside};
use tray::{update_tray_labels, update_tray_scenes};

/// Label of the primary settings webview window. Defined in
/// `tauri.conf.json` (`app.windows[].label = "main"`). Hot-path Rust→JS
/// events use `Emitter::emit_to(EventTarget::webview_window(MAIN_WINDOW_LABEL), ...)`
/// to avoid waking calibration-overlay webviews on every frame.
pub const MAIN_WINDOW_LABEL: &str = "main";

// ---------------------------------------------------------------------------
// Helper: show-and-focus the main settings window
// ---------------------------------------------------------------------------
pub(crate) fn show_and_focus_settings<R: Runtime>(app: &AppHandle<R>) {
    // As the user left it: compact beside the tray icon is only a visit.
    tray::beside::end(app);
    bring_forward(app);
}

/// The main window as it stands.
pub(crate) fn bring_forward<R: Runtime>(app: &AppHandle<R>) {
    // It may have been put away for what is being set on the screen, which would lie over it.
    commands::on_screen::end_if_on(app, EndedBy::Done);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = commands::window_visibility::show_page(&window);
        let _ = window.set_focus();
        commands::window_visibility::refresh(app);
    }
}

// ---------------------------------------------------------------------------
// Helper: tray rescue — tear every overlay down and put the shell back
// ---------------------------------------------------------------------------

/// The overlays are `closable(false)`, `skip_taskbar(true)` and undecorated, so
/// an overlay that captures input instead of passing it through takes the whole
/// desktop with it: nothing underneath is clickable, and there is no title bar
/// and no taskbar button to close it with. The tray belongs to the shell and
/// cannot be covered, which makes it the one surface still reachable.
///
/// Deliberately backend-only: a wedge is the worst moment to depend on a round
/// trip through a webview, so this closes the windows directly and shows the
/// main window.
pub(crate) fn close_all_overlays<R: Runtime>(app: &AppHandle<R>) {
    let ended = commands::on_screen::end_session(app, EndedBy::Done);
    if let Some(details) = ended.status.details {
        log::warn!("[tray] a window over the screen was left: {details}");
    }

    if let Some(overlay_state) = app.try_state::<commands::overlay_window::OverlayState>() {
        if let Err(error) = commands::overlay_window::close_any_display_overlay(app, &overlay_state)
        {
            log::warn!("[tray] closing the calibration overlay failed: {error}");
        }
    }

    show_and_focus_settings(app);
}

/// Main window only: the stall notice and the link-budget note live there.
fn register_runtime_health_emitter<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    register_runtime_health_sink(std::sync::Arc::new(move |health: &RuntimeHealth| {
        if let Err(error) = app.emit_to(
            EventTarget::webview_window(MAIN_WINDOW_LABEL),
            RUNTIME_HEALTH_CHANGED_EVENT,
            health,
        ) {
            log::warn!("[runtime-health] emit failed: {error}");
        }
        crate::lights::note_changed(&app);
        tray::follow_health(&app, health);
    }));
}

/// The main window was closed and the app goes on.
fn hide_to_tray<R: Runtime>(window: &tauri::Window<R>) {
    if !cfg!(target_os = "linux") {
        put_away(window, true);
        return;
    }
    // Only Linux can be without a tray, and its desktop is asked off this thread.
    let window = window.clone();
    std::thread::spawn(move || {
        let has_tray = tray::host::shows_icons();
        let app = window.app_handle().clone();
        if let Err(error) = app.run_on_main_thread(move || put_away(&window, has_tray)) {
            log::warn!("[shell] the closed window was not put away: {error}");
        }
    });
}

/// The page that held these went without a word.
fn main_page_loads_anew<R: Runtime>(app: &AppHandle<R>) {
    tray::page_leaves(app);
    app_light::page_leaves(app);
    commands::room_feed::page_leaves(app, "the page is loaded anew");
    lights::search::stop(app);
}

/// Hides the window behind its tray icon, or minimises it where there is none to bring it back.
fn put_away<R: Runtime>(window: &tauri::Window<R>, has_tray: bool) {
    if !has_tray {
        let _ = window.minimize();
    } else if let Some(page) = window.get_webview_window(window.label()) {
        let _ = commands::window_visibility::hide_page(&page);
    }
    commands::window_visibility::refresh(window.app_handle());
    app_light::page_leaves(window.app_handle());
    // Target the main shell webview only — overlay windows must not receive
    // tray/shell lifecycle events. The `Window` here is already the main
    // window (filtered in the on_window_event handler) so a window-scoped
    // emit would already be safe; we still go through `emit_to` for
    // symmetry with the tray menu emits below.
    let _ = window.emit_to(
        EventTarget::webview_window(MAIN_WINDOW_LABEL),
        SHELL_CLOSE_TO_TRAY_EVENT,
        CloseToTray {
            to: if has_tray {
                ClosedTo::THIS_SYSTEM
            } else {
                ClosedTo::Minimized
            },
        },
    );
}

/// `CLOSED_TO` in `src/shared/contracts/shell.ts`: where the closed window is found again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ClosedTo {
    Taskbar,
    MenuBar,
    Panel,
    Minimized,
}

impl ClosedTo {
    const THIS_SYSTEM: Self = if cfg!(target_os = "windows") {
        Self::Taskbar
    } else if cfg!(target_os = "macos") {
        Self::MenuBar
    } else {
        Self::Panel
    };
}

/// The payload of `SHELL_CLOSE_TO_TRAY_EVENT`.
#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseToTray {
    to: ClosedTo,
}

/// Wraps `generate_context!` in a function because the macro embeds
/// `_EMBED_INFO_PLIST` and a second expansion is a duplicate-symbol link error.
/// `ipc_tests` builds its mock apps from this same context.
fn app_context<R: Runtime>() -> tauri::Context<R> {
    tauri::generate_context!()
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    startup_timing::begin();
    #[cfg(all(target_os = "macos", debug_assertions))]
    macos_window::note_front_app_before_launch();

    let context = app_context();
    // Before the plugins: a second start would already have reached the running app through one.
    build_identity::claim(&context.config().identifier);

    let mut builder = tauri::Builder::default();

    // 1. Single-instance must be registered first. Release-only — debug's
    // hard-exit hot-reload cycle would otherwise leak the socket on every
    // iteration. See docs/architecture/ui-and-shell.md.
    #[cfg(not(debug_assertions))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // Second launch: focus existing main window — unless it is the
            // autostart entry firing at login over an instance already running.
            if !commands::launch::launched_to_tray(&args) {
                show_and_focus_settings(app);
            }
        }));
    }

    // 2. Autostart
    builder = builder.plugin(tauri_plugin_autostart::init(
        tauri_plugin_autostart::MacosLauncher::LaunchAgent,
        Some(vec![AUTOSTART_TRAY_ARG]),
    ));

    // 4. Window-state (geometry persistence)
    //
    // Default flags (`StateFlags::all()`) would auto-restore SIZE and
    // VISIBLE on launch, which fights our "start hidden until React is ready,
    // then restore the saved UI mode" rule and causes a visible resize flash.
    // `skip_initial_state("main")` keeps the save-on-close behavior but
    // disables the automatic restore so the JS bootstrap owns everything.
    // Every other window is built at its own size and place: tracked, an
    // overlay came back at a display's size and visibility from another session.
    builder = builder.plugin(
        tauri_plugin_window_state::Builder::default()
            .with_filter(|label| label == "main")
            .skip_initial_state("main")
            .build(),
    );

    // 5. Opener (for external links)
    builder = builder.plugin(tauri_plugin_opener::init());

    // 6a. Dialog (file picker for room map background)
    builder = builder.plugin(tauri_plugin_dialog::init());

    // 6b. Fs (file copy for room map background)
    builder = builder.plugin(tauri_plugin_fs::init());

    // 6. Updater (auto-update from GitHub Releases)
    builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    // 6c. Notification (OS toast surface — macOS User Notifications,
    //      Windows Toast, Linux libnotify). Permission prompt is
    //      triggered just-in-time from commands::notifications.
    builder = builder.plugin(tauri_plugin_notification::init());

    // 6d. Process (app relaunch surface for GlobalErrorBoundary's
    //      Restart button; also available from React via
    //      @tauri-apps/plugin-process `relaunch()`).
    builder = builder.plugin(tauri_plugin_process::init());

    // 7. Logging
    //
    // Rotation strategy is split per build profile:
    //   - debug: KeepAll so developers retain the full history across
    //     long reproduction sessions without the sink silently
    //     discarding context.
    //   - release: KeepOne (current + one rotated) so a busy
    //     ambilight run cannot balloon the log directory on disk.
    // Both profiles share the same 5 MB per-file cap.
    const LOG_MAX_FILE_SIZE: u128 = 5 * 1024 * 1024;
    #[cfg(debug_assertions)]
    {
        builder = builder.plugin(
            tauri_plugin_log::Builder::new()
                // Frontend records arrive as `webview::<location>`. Before
                // plugin-log 2.9.2 the separator was a single `:`, which fern's
                // `::` level inheritance never matched; the global Info floor
                // covers both. Suppress noisy dependency targets below.
                .level(log::LevelFilter::Info)
                .level_for("lumasync_lib", log::LevelFilter::Debug)
                .level_for("reqwest", log::LevelFilter::Warn)
                .level_for("hyper", log::LevelFilter::Warn)
                .level_for("hyper_util", log::LevelFilter::Warn)
                .level_for("openssl", log::LevelFilter::Warn)
                .level_for("rustls", log::LevelFilter::Warn)
                .timezone_strategy(tauri_plugin_log::TimezoneStrategy::UseLocal)
                .max_file_size(LOG_MAX_FILE_SIZE)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepAll)
                // `targets`, not `target`: the builder starts with a default
                // Stdout + LogDir pair and `target` appends to it — see
                // docs/architecture/build-and-release.md, "Log lines twice".
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("lumasync-dev".to_string()),
                    }),
                ])
                .build(),
        );
    }
    #[cfg(not(debug_assertions))]
    {
        builder = builder.plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .level_for("reqwest", log::LevelFilter::Warn)
                .level_for("hyper", log::LevelFilter::Warn)
                .level_for("hyper_util", log::LevelFilter::Warn)
                .level_for("openssl", log::LevelFilter::Warn)
                .level_for("rustls", log::LevelFilter::Warn)
                .timezone_strategy(tauri_plugin_log::TimezoneStrategy::UseLocal)
                .max_file_size(LOG_MAX_FILE_SIZE)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepOne)
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("lumasync".to_string()),
                    }),
                ])
                .build(),
        );
    }

    let app = builder
        .setup(|app| {
            // First thing after the log plugin has installed the logger.
            panic_log::install();
            startup_timing::mark("setup begins");

            // Before the banner below, which reads the update channel from it.
            app.manage(ShellStateStore::for_app(app.handle()));

            // Before the page loads, so the first frame is already at size.
            let zoom = commands::shell_state::persisted(app.handle()).map_or(1.0, |state| state.ui_zoom());
            if zoom != 1.0 {
                if let Some(main) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                    if let Err(error) = main.set_zoom(zoom) {
                        log::warn!("[ui-zoom] main webview zoom failed: {error}");
                    }
                }
            }

            // Stable and beta are one install writing the same file in turn, so
            // no line says which build wrote it. Per-launch: a mid-session
            // rotation can still leave a file with no banner.
            log::info!(
                "[startup] LumaSync v{} ({}) channel={}",
                env!("CARGO_PKG_VERSION"),
                if cfg!(debug_assertions) {
                    "debug"
                } else {
                    "release"
                },
                commands::updater::read_update_channel(app.handle()),
            );

            // A dev binary is ad-hoc signed, so macOS asks for the login
            // keychain password once per secret per relink and no amount of
            // re-signing stops it — docs/architecture/build-and-release.md.
            // Debug builds keep their Hue credentials in a file instead.
            #[cfg(debug_assertions)]
            match app.path().app_data_dir() {
                Ok(dir) => commands::hue::credential_store::init_store_for_debug(dir),
                Err(error) => log::warn!(
                    "[hue-cred] no app data dir — debug build falls back to the OS keychain: {error}"
                ),
            }

            // Bridge certificate pins are a file, not keychain items, in every
            // build — docs/architecture/hue.md. Before any Hue command runs.
            match app.path().app_data_dir() {
                Ok(dir) => commands::hue::pin_store::init_pin_store(dir),
                Err(error) => log::warn!(
                    "[hue-tls] no app data dir — certificate pins last for this session only: {error}"
                ),
            }

            // Off the setup path: it touches the disk and nothing waits on it.
            match app.path().app_data_dir() {
                Ok(dir) => {
                    let handle = app.handle().clone();
                    std::thread::spawn(move || {
                        let state = commands::shell_state::persisted(&handle);
                        commands::room_map::background::prune_unreferenced_backgrounds(
                            &dir,
                            state.as_ref(),
                        )
                    });
                }
                Err(error) => {
                    log::warn!("[room-map] no app data dir — background prune skipped: {error}")
                }
            }

            autostart::follow_this_program(app.handle());

            // On non-macOS platforms, disable native window decorations so the
            // custom React <TitleBar /> can render icon+name+window controls
            // consistently. macOS keeps native traffic lights via the
            // `titleBarStyle: "Overlay"` + `hiddenTitle: true` combo set in
            // tauri.conf.json (content extends under the traffic lights).
            #[cfg(not(target_os = "macos"))]
            if let Some(main_window) = app.get_webview_window("main") {
                let _ = main_window.set_decorations(false);
            }

            // On macOS, forbid native fullscreen so the system's auto-hiding
            // fullscreen title bar can never collide with our custom one.
            #[cfg(target_os = "macos")]
            if let Some(main_window) = app.get_webview_window("main") {
                macos_window::forbid_native_fullscreen(&main_window);
                macos_window::animate_zoom_on_run_loop(&main_window);
            }

            // Debug builds: auto-open WebView devtools in a detached window so
            // frontend `console.log` is visible without manually toggling it
            // from the WebView context menu each launch.
            // `LUMASYNC_NO_DEVTOOLS` takes it back out: opening devtools here is
            // the leading suspect for #181's debug-build navigation failure.
            #[cfg(debug_assertions)]
            if std::env::var_os("LUMASYNC_NO_DEVTOOLS").is_none() {
                if let Some(main_window) = app.get_webview_window("main") {
                    main_window.open_devtools();
                }
            }

            // Before whatever says that a light changed.
            app.manage(LightsState::default());
            app.manage(LocalOutputRegistry::default());
            app.manage(SerialPortAccess::default());
            app.manage(OverlayState::default());
            app.manage(DisplayState::default());
            app.manage(LightingRuntimeState::default());
            app.manage(away::AwayWatch::default());
            app_light::install(app.handle());
            schedule::install(app.handle());
            app.manage(OnScreenState::default());
            app.manage(HueRuntimeStateStore::default());
            app.manage(HueAreaChanges::default());
            app.manage(RuntimeTelemetryState::default());
            app.manage(PendingUpdate::default());
            app.manage(MainWindowVisibilityState::default());
            app.manage(PageRest::default());
            app.manage(Beside::default());
            // Most computers start the app this way, and many never open its window.
            if launched_to_tray(&app.env().args_os) {
                if let Some(main) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                    commands::window_visibility::rest_unless_shown(&main);
                }
            }
            register_runtime_health_emitter(app.handle());
            // After the shell state and the Hue runtime: its first pass reads both.
            // Before the monitor starts, so its first publish is heard.
            commands::lighting_mode::outputs::listen_hue_health(app.handle());
            commands::hue::health::install(app.handle());
            // After the `manage` calls: its first poll reads the serial state and the lighting runtime,
            // and brings the saved strips back.
            app.manage(LocalReconnect::default());
            commands::local_reconnect::restore_wled(app.handle());
            commands::device_connection::spawn_serial_watch(app.handle().clone());
            // After the lighting runtime, and before the page: a mode that comes back lights them.
            lights::install(app.handle());
            // After the `manage` calls: it reads the local output registry.
            commands::wled_discovery::spawn_wled_probe(app.handle().clone());
            // After the lighting runtime and `AwayWatch`: a lock heard at once turns the lights off.
            away::watch(app.handle());

            // After the `manage` calls, not next to `LUMASYNC_NO_DEVTOOLS`: the
            // hook resolves `OverlayState` when it fires.
            #[cfg(debug_assertions)]
            smoke_overlay::spawn_trigger_watcher(app.handle());

            // Each a no-op unless its env var is `1` — see smoke_bench.rs.
            #[cfg(debug_assertions)]
            smoke_bench::spawn_credential_roundtrip();
            #[cfg(debug_assertions)]
            smoke_bench::spawn_capture_probe();
            #[cfg(all(debug_assertions, target_os = "windows"))]
            smoke_bench::spawn_routes_probe();

            tray::install(app.handle())?;
            // Last of all: the lights it would start read everything above.
            app_light::begin(app.handle());
            schedule::begin(app.handle());

            // Dev-only: catch SIGINT (Ctrl+C in the terminal that ran
            // `bun run tauri dev`) and run the same orderly shutdown path
            // so the dev terminal returns promptly instead of waiting on
            // cargo to send SIGTERM after a 10s grace.
            //
            // Tauri's async runtime is the multi-threaded tokio runtime; the
            // `signal` feature on the tokio dep is the only requirement.
            #[cfg(all(unix, debug_assertions))]
            {
                let app_for_signal = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(()) = tokio::signal::ctrl_c().await {
                        log::info!("[shutdown] SIGINT received");
                        shutdown::begin(
                            &app_for_signal,
                            shutdown::ShutdownTrigger::Sigint,
                            false,
                        );
                    }
                });
            }

            // A logout or a service manager asks with these, and by default they end the process with the
            // lights as they are.
            #[cfg(target_os = "linux")]
            {
                use tokio::signal::unix::{signal, SignalKind};
                let asked = [
                    (SignalKind::terminate(), shutdown::ShutdownTrigger::Sigterm),
                    (SignalKind::hangup(), shutdown::ShutdownTrigger::Sighup),
                ];
                for (kind, trigger) in asked {
                    let app_for_signal = app.handle().clone();
                    tauri::async_runtime::spawn(async move {
                        match signal(kind) {
                            Ok(mut stream) => {
                                if stream.recv().await.is_some() {
                                    shutdown::begin(&app_for_signal, trigger, false);
                                }
                            }
                            Err(error) => log::warn!("[shutdown] {trigger:?} is not heard: {error}"),
                        }
                    });
                }
            }

            startup_timing::mark("setup done");
            Ok(())
        })
        // Close interception (main window only — overlay windows must close freely).
        //
        // Red-X and Cmd+W hide to the tray, or quit through the shutdown
        // coordinator when Settings → Close button says so. Cmd+Q on macOS
        // ALSO routes through here (NSApp's terminate broadcast hits each
        // window's windowShouldClose:), but the NSApp terminate flow proceeds
        // independently of our prevent_close — applicationWillTerminate fires
        // next regardless, surfaced as RunEvent::Exit below. So for Cmd+Q the
        // window vanishes (or the quit starts as `window-close`) and the
        // process dies via the .run() callback's RunEvent::Exit branch; the
        // coordinator takes whichever trigger arrives first.
        .on_page_load(|webview, payload| {
            if webview.label() != MAIN_WINDOW_LABEL {
                return;
            }
            match payload.event() {
                tauri::webview::PageLoadEvent::Started => {
                    main_page_loads_anew(webview.app_handle());
                }
                tauri::webview::PageLoadEvent::Finished => startup_timing::mark_page_loaded(),
            }
        })
        .on_window_event(|window, event| {
            let label = window.label();
            // Main shell: red-X / Cmd+W hides to tray, or quits by the setting.
            if label == "main" {
                match event {
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        // Held even when quitting: the shutdown coordinator
                        // tears down lights and Hue before the process exits.
                        api.prevent_close();
                        let quits = commands::shell_state::persisted(window.app_handle())
                            .is_some_and(|state| state.close_quits());
                        if quits {
                            shutdown::begin(
                                window.app_handle(),
                                shutdown::ShutdownTrigger::WindowClose,
                                false,
                            );
                        } else if !tray::beside::close(window.app_handle()) {
                            hide_to_tray(window);
                        }
                    }
                    tauri::WindowEvent::Moved(at) => {
                        let to = tray::beside::Moved::To((at.x, at.y));
                        tray::beside::moved(window.app_handle(), to);
                    }
                    // Nothing reports show, hide or minimise as such; a
                    // minimise or restore resizes (Windows) and a window
                    // coming or going moves focus, so either re-reads it.
                    tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(_) => {
                        if let tauri::WindowEvent::Focused(has_it) = event {
                            commands::on_screen::focus_moved(window.app_handle(), label, *has_it);
                        }
                        match event {
                            tauri::WindowEvent::Focused(false) => {
                                tray::beside::lost_focus(window.app_handle());
                            }
                            tauri::WindowEvent::Resized(size) => {
                                let sized = tray::beside::Moved::Sized((size.width, size.height));
                                tray::beside::moved(window.app_handle(), sized);
                            }
                            _ => {}
                        }
                        #[cfg(all(target_os = "macos", debug_assertions))]
                        if matches!(event, tauri::WindowEvent::Focused(true)) {
                            macos_window::hand_focus_back_after_launch();
                        }
                        commands::window_visibility::refresh(window.app_handle());
                    }
                    _ => {}
                }
                return;
            }
            // One that goes on its own, with its display, ends the session.
            if commands::on_screen::is_on_screen_window(label) {
                let app = window.app_handle();
                match event {
                    tauri::WindowEvent::Destroyed => {
                        commands::on_screen::on_session_window_destroyed(app, label);
                    }
                    tauri::WindowEvent::Focused(has_it) => {
                        commands::on_screen::focus_moved(app, label, *has_it);
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            update_tray_labels,
            update_tray_scenes,
            answer_beside,
            leave_beside,
            list_serial_ports,
            run_serial_health_check,
            discover_hue_bridges,
            verify_hue_bridge_ip,
            pair_hue_bridge,
            validate_hue_credentials,
            migrate_hue_credentials,
            list_hue_entertainment_areas,
            check_hue_stream_readiness,
            get_hue_area_channels,
            get_runtime_telemetry,
            get_runtime_telemetry_history,
            show_notification,
            request_notification_permission,
            open_log_dir,
            get_screen_capture_permission,
            open_firewall_settings,
            open_screen_capture_settings,
            get_displays,
            choose_capture_display,
            open_display_overlay,
            close_display_overlay,
            update_display_overlay_preview,
            copy_background_image,
            update_hue_channel_positions,
            simulate_hue_fault, // debug: real fault injection, release: returns error stub
            start_led_test_pattern,
            stop_led_test_pattern,
            open_on_screen,
            close_on_screen,
            get_on_screen,
            touch_on_screen,
            set_on_screen_delay,
            set_on_screen_look,
            set_on_screen_picture,
            subscribe_on_screen_colors,
            light_on_screen_strip,
            hold_app_lights,
            list_open_apps,
            get_app_lights,
            get_light_schedule,
            check_for_update,
            download_and_install_update,
            get_launch_context,
            get_shell_state,
            patch_shell_state,
            replace_shell_state,
            apply_outputs,
            set_lights_from_outside,
            retune_lighting,
            get_lighting_runtime,
            get_hue_health,
            watch_hue_health,
            retry_hue_health,
            get_main_window_visibility,
            start_window_drag,
            forget_hue_bridge,
            get_hue_light_names,
            identify_hue_lights,
            get_local_outputs,
            get_lights,
            subscribe_room_lights,
            unsubscribe_room_lights,
            read_light_areas,
            start_light_search,
            stop_light_search,
            find_light_at,
            add_light,
            pair_light,
            stop_pairing,
            report_light,
            get_light_brands,
            replace_light,
            update_light,
            blink_found,
            blink_light,
            retry_light,
            forget_light,
            read_hue_area,
            create_hue_area,
            save_hue_area,
            delete_hue_area,
            undo_hue_area_change,
            allow_hue_area_change,
        ])
        .build(context)
        .expect("error while building tauri application");

    // .run() with a callback is the only place that sees RunEvent::Exit on
    // macOS Cmd+Q (tao 0.35 surfaces applicationWillTerminate as
    // LoopDestroyed → tauri-runtime-wry → RunEvent::Exit). Without this
    // hook, Cmd+Q tears the process down WITHOUT ever running our cleanup,
    // which is what produced the `?E` zombies in earlier sessions.
    //
    // RunEvent::ExitRequested fires on app.exit() / app.request_restart() —
    // the process plugin's relaunch (GlobalErrorBoundary) and the updater's
    // restart after an install.
    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { code, api, .. } => {
            log::info!("[shutdown] RunEvent::ExitRequested received (code={code:?})");
            let restart = shutdown::is_restart_code(code);
            // Our own cleanup ends the process. Tauri ignores this for a
            // restart, which then reaches RunEvent::Exit below and relaunches
            // from there once the single-instance plugin has let go.
            api.prevent_exit();
            let trigger = if restart {
                shutdown::ShutdownTrigger::RestartRequested
            } else {
                shutdown::ShutdownTrigger::ExitRequested
            };
            shutdown::begin(app_handle, trigger, restart);
        }
        RunEvent::Exit => {
            log::info!("[shutdown] RunEvent::Exit received");
            shutdown::begin(app_handle, shutdown::ShutdownTrigger::AppExit, false);
            // We do NOT return from this callback into Tauri's normal teardown
            // because that path runs in the macOS main thread context post-
            // applicationWillTerminate, where SCStream Drop has been observed
            // to deadlock. Returning also let AppKit exit() the process under
            // the cleanup thread, so this thread waits for it (bounded by the
            // watchdog) and ends the process itself.
            shutdown::hold_main_thread_until_exit(app_handle);
        }
        // Dock icon click with the window hidden to the tray.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_and_focus_settings(app_handle),
        _ => {}
    });
}
