// SPDX-License-Identifier: GPL-3.0-or-later
// Additional permission under GPL section 7: see NOTICE.md.

// LumaSync — tray-first runtime shell. Plugin registration order
// matters (single-instance first). Shutdown triggers all converge on
// `shutdown::begin` — see docs/architecture/ui-and-shell.md.

use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, EventTarget, Manager, RunEvent, Runtime, State,
};

mod commands {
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
    pub mod led_output;
    pub mod led_sink;
    pub mod lighting_mode;
    pub mod local_outputs;
    pub mod local_reconnect;
    pub mod main_thread;
    pub mod notifications;
    pub mod overlay_window;
    pub mod platform;
    mod port_gate;
    pub mod preview;
    pub mod room_affinity;
    pub mod room_map;
    pub mod runtime_quality;
    pub mod runtime_telemetry;
    pub mod screen_capture_permission;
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

mod autostart;
// Lights off while the user is away, and back when they return.
mod away;
mod build_identity;
// The list of lights. The drivers are the crate of the same name, `::lights`.
mod lights;
mod startup_timing;

// Single source for every Tauri event name — see its module doc.
mod events;
mod panic_log;
mod shutdown;

// Evidence-gathering hooks for the CI platform bench; never in a release bin.
#[cfg(debug_assertions)]
mod smoke_bench;
#[cfg(debug_assertions)]
mod smoke_overlay;

mod models {
    pub mod led_strips;
    pub mod room_map;
}

// Shared LAN-discovery primitives (mDNS responder registry).
mod network;

// Lives in-crate rather than under `tests/` because `mod commands` is private.
#[cfg(test)]
mod ipc_tests;

use self::lights::{blink_light, forget_light, get_lights, retry_light, update_light, LightsState};
use commands::device_connection::{
    connect_serial_port, list_serial_ports, run_serial_health_check, SerialPortAccess,
};
use commands::displays::{choose_capture_display, get_displays, DisplayState};
use commands::hue::commands::{get_hue_area_channels, get_hue_stream_status, simulate_hue_fault};
use commands::hue::forget::forget_hue_bridge;
use commands::hue::health::{get_hue_health, retry_hue_health, watch_hue_health};
use commands::hue::lights::{get_hue_light_names, identify_hue_lights};
use commands::hue::state_store::HueRuntimeStateStore;
use commands::hue_onboarding::{
    check_hue_stream_readiness, discover_hue_bridges, list_hue_entertainment_areas,
    migrate_hue_credentials, pair_hue_bridge, validate_hue_credentials, verify_hue_bridge_ip,
};
use commands::launch::{get_launch_context, launched_to_tray, AUTOSTART_TRAY_ARG};
use commands::lighting_mode::outputs::{
    apply_outputs, get_lighting_runtime, is_tray_choice, release_hue_output, rerun_tray_lighting,
    restart_hue_output, run_tray_lighting, tray_mode_items, TrayLighting, TrayModeItem,
};
use commands::lighting_mode::snapshot::{LightingPhase, LightingRuntimeSnapshot};
use commands::lighting_mode::tuning::retune_lighting;
use commands::lighting_mode::LightingModeKind;
use commands::lighting_mode::{
    start_led_test_pattern, stop_led_test_pattern, LightingRuntimeState,
};
use commands::local_outputs::{disconnect_serial_port, get_local_outputs, LocalOutputRegistry};
use commands::local_reconnect::LocalReconnect;
use commands::notifications::{request_notification_permission, show_notification};
use commands::overlay_window::{
    close_display_overlay, open_display_overlay, update_display_overlay_preview, OverlayState,
};
use commands::platform::open_log_dir;
use commands::preview::bar::{expand_preview_bar, fit_preview_bar};
use commands::preview::feed::subscribe_twin_frames;
use commands::preview::scene::{
    set_preview_scene_black_borders, set_preview_scene_brightness, start_preview_scene,
    stop_preview_scene,
};
use commands::preview::session::{
    close_preview, get_preview_session, hold_preview, open_preview, PreviewSessionState,
};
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
use commands::wled_discovery::{
    browse_wled_devices, connect_wled_sink, disconnect_wled_device, discover_wled_devices,
    test_wled_bridge,
};
use events::SHELL_CLOSE_TO_TRAY_EVENT;

/// Label of the primary settings webview window. Defined in
/// `tauri.conf.json` (`app.windows[].label = "main"`). Hot-path Rust→JS
/// events use `Emitter::emit_to(EventTarget::webview_window(MAIN_WINDOW_LABEL), ...)`
/// to avoid waking calibration-overlay webviews on every frame.
pub const MAIN_WINDOW_LABEL: &str = "main";

const TRAY_ICON_ID: &str = "main-tray";

struct TrayState<R: Runtime> {
    open_settings: MenuItem<R>,
    status: MenuItem<R>,
    /// In `TrayLighting::ALL` order.
    modes: [CheckMenuItem<R>; 4],
    show_led_preview: CheckMenuItem<R>,
    close_overlays: MenuItem<R>,
    quit: MenuItem<R>,
    preview_view: std::sync::Mutex<TrayPreviewView>,
    mode_view: std::sync::Mutex<TrayModeView>,
}

/// What the mode group was last drawn from. The checks follow the lighting
/// snapshot, published from any thread; the locks come with the labels.
#[derive(Default)]
struct TrayModeView {
    revision: u64,
    running: LightingModeKind,
    transitioning: bool,
    locked: Vec<LightingModeKind>,
    shown: Option<[TrayModeItem; 4]>,
}

/// What "Show LEDs on Screen" was last drawn from.
struct TrayPreviewView {
    on: bool,
    /// There is a light to show; comes with the labels.
    available: bool,
}

impl TrayPreviewView {
    /// On, it can always be turned off, whatever became of the lights.
    fn enabled(&self) -> bool {
        self.on || self.available
    }
}

impl<R: Runtime> TrayState<R> {
    /// Redraws the item each time: a press checks it natively, before anything has opened.
    fn update_preview(&self, app: &AppHandle<R>, change: impl FnOnce(&mut TrayPreviewView)) {
        let mut view = self
            .preview_view
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        change(&mut view);
        let (on, enabled) = (view.on, view.enabled());
        let item = self.show_led_preview.clone();
        if let Err(error) = app.run_on_main_thread(move || {
            if let Err(error) = item
                .set_checked(on)
                .and_then(|()| item.set_enabled(enabled))
            {
                log::warn!("[tray] the preview item was not redrawn: {error}");
            }
        }) {
            log::warn!("[tray] the preview item was not redrawn: {error}");
        }
    }

    /// Redraws the mode group when `change` moved it. Posted to the main thread
    /// rather than waited on: a menu call from another thread blocks until the
    /// main thread runs it, and a quit can hold the main thread while a
    /// transaction still publishes. Posted under the view lock, so the draws
    /// land in the order the views were taken.
    fn update_modes(
        &self,
        app: &AppHandle<R>,
        force: bool,
        change: impl FnOnce(&mut TrayModeView) -> bool,
    ) {
        let mut view = self
            .mode_view
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !change(&mut view) {
            return;
        }
        let items = tray_mode_items(view.running, view.transitioning, &view.locked);
        if !force && view.shown == Some(items) {
            return;
        }
        view.shown = Some(items);
        let modes = self.modes.clone();
        if let Err(error) = app.run_on_main_thread(move || {
            for (menu_item, item) in modes.iter().zip(items) {
                if let Err(error) = menu_item
                    .set_checked(item.checked)
                    .and_then(|()| menu_item.set_enabled(item.enabled))
                {
                    log::warn!("[tray] the {:?} item was not redrawn: {error}", item.item);
                }
            }
        }) {
            log::warn!("[tray] the mode group was not redrawn: {error}");
        }
    }
}

/// A click toggles a check item natively, before the choice has run, so the
/// group is redrawn from what runs at once; the transaction's own publishes
/// move the check.
fn choose_tray_mode<R: Runtime>(app: &AppHandle<R>, item: TrayLighting) {
    let mut choice = true;
    if let Some(tray) = app.try_state::<TrayState<R>>() {
        tray.update_modes(app, true, |view| {
            choice = is_tray_choice(item, view.running, view.transitioning);
            true
        });
    }
    if choice {
        run_tray_lighting(app, item);
    } else {
        rerun_tray_lighting(app, item);
    }
}

/// Every snapshot publish lands here. A test app manages no tray.
pub(crate) fn sync_tray_modes<R: Runtime>(app: &AppHandle<R>, snapshot: &LightingRuntimeSnapshot) {
    let Some(tray) = app.try_state::<TrayState<R>>() else {
        return;
    };
    tray.update_modes(app, false, |view| {
        // Publishers emit outside the snapshot lock, so an older one can arrive last.
        if snapshot.revision < view.revision {
            return false;
        }
        view.revision = snapshot.revision;
        view.running = snapshot.mode.kind;
        view.transitioning = snapshot.phase != LightingPhase::Idle;
        true
    });
}

/// The preview session opened or ended. A test app manages no tray.
pub(crate) fn sync_tray_preview<R: Runtime>(app: &AppHandle<R>, on: bool) {
    if let Some(tray) = app.try_state::<TrayState<R>>() {
        tray.update_preview(app, |view| view.on = on);
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrayLabels {
    open_settings: String,
    /// The disabled line under "Open LumaSync": the running mode and outputs,
    /// localized by the frontend, which is where the mode is known.
    status: String,
    lights_off: String,
    ambilight: String,
    solid_color: String,
    /// Absent from a frontend older than the Effect mode, which pushes three labels.
    #[serde(default = "default_effect_label")]
    effect: String,
    /// The modes the main window's own buttons have disabled right now.
    locked_modes: Vec<LightingModeKind>,
    show_led_preview: String,
    /// A light is set up, so there is something to show on the screen.
    #[serde(default = "a_light_is_set_up")]
    preview_available: bool,
    close_overlays: String,
    quit: String,
}

fn a_light_is_set_up() -> bool {
    true
}

fn default_effect_label() -> String {
    "Effect".to_string()
}

// ---------------------------------------------------------------------------
// Helper: show-and-focus the main settings window
// ---------------------------------------------------------------------------
fn show_and_focus_settings<R: Runtime>(app: &AppHandle<R>) {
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
    match commands::preview::end_session(app) {
        Ok(result) if result.status.details.is_some() => {
            log::warn!(
                "[tray] closing the preview left a window: {:?}",
                result.status.details
            );
        }
        Ok(_) => {}
        Err(error) => log::warn!("[tray] closing the preview failed: {error}"),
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
    }));
}

fn hide_to_tray<R: Runtime>(window: &tauri::Window<R>) {
    if let Some(page) = window.get_webview_window(window.label()) {
        let _ = commands::window_visibility::hide_page(&page);
    }
    commands::window_visibility::refresh(window.app_handle());
    // Target the main shell webview only — overlay windows must not receive
    // tray/shell lifecycle events. The `Window` here is already the main
    // window (filtered in the on_window_event handler) so a window-scoped
    // emit would already be safe; we still go through `emit_to` for
    // symmetry with the tray menu emits below.
    let _ = window.emit_to(
        EventTarget::webview_window(MAIN_WINDOW_LABEL),
        SHELL_CLOSE_TO_TRAY_EVENT,
        (),
    );
}

#[tauri::command]
fn update_tray_labels(
    app: AppHandle<tauri::Wry>,
    tray_state: State<'_, TrayState<tauri::Wry>>,
    labels: TrayLabels,
) -> Result<(), String> {
    apply_tray_labels(&tray_state, &labels)?;
    tray_state.update_modes(&app, false, |view| {
        view.locked.clone_from(&labels.locked_modes);
        true
    });
    tray_state.update_preview(&app, |view| view.available = labels.preview_available);
    Ok(())
}

fn apply_tray_labels<R: Runtime>(
    tray_state: &TrayState<R>,
    labels: &TrayLabels,
) -> Result<(), String> {
    tray_state
        .open_settings
        .set_text(&labels.open_settings)
        .map_err(|e| e.to_string())?;
    tray_state
        .status
        .set_text(&labels.status)
        .map_err(|e| e.to_string())?;
    let mode_labels = [
        &labels.lights_off,
        &labels.ambilight,
        &labels.solid_color,
        &labels.effect,
    ];
    for (item, label) in tray_state.modes.iter().zip(mode_labels) {
        item.set_text(label).map_err(|e| e.to_string())?;
    }
    tray_state
        .show_led_preview
        .set_text(&labels.show_led_preview)
        .map_err(|e| e.to_string())?;
    tray_state
        .close_overlays
        .set_text(&labels.close_overlays)
        .map_err(|e| e.to_string())?;
    tray_state
        .quit
        .set_text(&labels.quit)
        .map_err(|e| e.to_string())?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Build tray menu
// ---------------------------------------------------------------------------
fn build_tray_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<(Menu<R>, TrayState<R>)> {
    let open = MenuItem::with_id(app, "open-settings", "Open LumaSync", true, None::<&str>)?;
    let separator1 = PredefinedMenuItem::separator(app)?;
    // Neutral until the frontend pushes the real, localized line.
    let status = MenuItem::with_id(app, "status-indicator", "LumaSync", false, None::<&str>)?;
    let separator2 = PredefinedMenuItem::separator(app)?;
    // Nothing runs before the launch restore; the first snapshot redraws it.
    let initial = tray_mode_items(LightingModeKind::Off, false, &[]);
    let check = |item: TrayModeItem, label: &str| {
        CheckMenuItem::with_id(
            app,
            item.item.menu_id(),
            label,
            item.enabled,
            item.checked,
            None::<&str>,
        )
    };
    let modes = [
        check(initial[0], "Lights Off")?,
        check(initial[1], "Ambilight")?,
        check(initial[2], "Solid Color")?,
        check(initial[3], "Effect")?,
    ];
    let separator_modes = PredefinedMenuItem::separator(app)?;
    // Every launch starts with it off.
    let show_led_preview = CheckMenuItem::with_id(
        app,
        "tray-show-led-preview",
        "Show LEDs on Screen",
        true,
        false,
        None::<&str>,
    )?;
    let close_overlays = MenuItem::with_id(
        app,
        "tray-close-overlays",
        "Close Overlays",
        true,
        None::<&str>,
    )?;
    let separator3 = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "Quit LumaSync", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &open,
            &separator1,
            &status,
            &separator2,
            &modes[0],
            &modes[1],
            &modes[2],
            &modes[3],
            &separator_modes,
            &show_led_preview,
            &close_overlays,
            &separator3,
            &quit,
        ],
    )?;

    let tray_state = TrayState {
        open_settings: open,
        status,
        modes,
        show_led_preview,
        close_overlays,
        quit,
        preview_view: std::sync::Mutex::new(TrayPreviewView {
            on: false,
            available: true,
        }),
        mode_view: std::sync::Mutex::new(TrayModeView {
            shown: Some(initial),
            ..TrayModeView::default()
        }),
    };

    Ok((menu, tray_state))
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
    // Every other window is built at its own size and place: tracked, the
    // preview's popup came back at a size an older build gave it, and the
    // overlays at a display's size and visibility from another session.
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

            // Build tray menu
            let (menu, tray_state) = build_tray_menu(app.handle())?;
            let app_handle = app.handle().clone();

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

            app.manage(tray_state);
            // Before whatever says that a light changed.
            app.manage(LightsState::default());
            app.manage(LocalOutputRegistry::default());
            app.manage(SerialPortAccess::default());
            app.manage(OverlayState::default());
            app.manage(DisplayState::default());
            app.manage(LightingRuntimeState::default());
            app.manage(away::AwayWatch::default());
            app.manage(PreviewSessionState::default());
            commands::preview::exclusion::install(app.handle());
            commands::preview::watch_front_app(app.handle());
            app.manage(HueRuntimeStateStore::default());
            app.manage(RuntimeTelemetryState::default());
            app.manage(PendingUpdate::default());
            app.manage(MainWindowVisibilityState::default());
            app.manage(PageRest::default());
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

            // Build tray icon.
            //
            // macOS sizing, spacing & silhouette: NSStatusItem expects a
            // ~22pt template image. The default window icon is the
            // bundle's full-colour rounded-square (opaque dark background
            // + yellow slash); under template-image masking only its
            // alpha channel matters, so it would render as a solid white
            // square in the menu bar. We instead embed a dedicated
            // pre-built monochrome silhouette of the slash glyph at 44x44
            // (Retina-friendly; AppKit downscales to 22pt on non-Retina)
            // and hand it over with `icon_templated` so AppKit treats the
            // alpha as a mask and auto-tints for light/dark menu bar.
            //
            // The asset is `include_bytes!`'d at compile time so the
            // tray works whether or not the running binary can resolve
            // its bundle resources directory at runtime.
            //
            // Linux & Windows are intentionally untouched: both expect a
            // full-colour tray icon and the template flag is macOS-only.
            let tray_builder = {
                let base = TrayIconBuilder::with_id(TRAY_ICON_ID)
                    .icon(app.default_window_icon().unwrap().clone())
                    .menu(&menu)
                    .tooltip("LumaSync");

                #[cfg(target_os = "macos")]
                {
                    // Pre-decoded RGBA bytes for `tray-icon@2x.png` (44x44).
                    // The companion PNG lives at `icons/tray-icon@2x.png`; the
                    // raw RGBA copy is generated from it via:
                    //   magick tray-icon@2x.png -depth 8 RGBA:tray-icon@2x.rgba
                    // We embed the raw form so we can hand it directly to
                    // `Image::new` without dragging in a PNG decoder at runtime.
                    const TRAY_ICON_RGBA: &[u8] = include_bytes!("../icons/tray-icon@2x.rgba");
                    const TRAY_ICON_DIM: u32 = 44;
                    base.icon_templated(tauri::image::Image::new(
                        TRAY_ICON_RGBA,
                        TRAY_ICON_DIM,
                        TRAY_ICON_DIM,
                    ))
                }

                #[cfg(not(target_os = "macos"))]
                base
            };
            tray_builder
                // Left-click on tray icon → open/focus settings
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_and_focus_settings(tray.app_handle());
                    }
                })
                // Menu item actions
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "open-settings" => show_and_focus_settings(app),
                    id if TrayLighting::from_menu_id(id).is_some() => {
                        if let Some(item) = TrayLighting::from_menu_id(id) {
                            choose_tray_mode(app, item);
                        }
                    }
                    "tray-show-led-preview" => commands::preview::toggle_from_tray(app),
                    "tray-close-overlays" => close_all_overlays(app),
                    "quit" => shutdown::begin(app, shutdown::ShutdownTrigger::TrayQuit, false),
                    _ => {}
                })
                .build(&app_handle)?;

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
            if webview.label() == MAIN_WINDOW_LABEL
                && payload.event() == tauri::webview::PageLoadEvent::Finished
            {
                startup_timing::mark_page_loaded();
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
                        } else {
                            hide_to_tray(window);
                        }
                    }
                    // Nothing reports show, hide or minimise as such; a
                    // minimise or restore resizes (Windows) and a window
                    // coming or going moves focus, so either re-reads it.
                    tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(_) => {
                        if matches!(event, tauri::WindowEvent::Focused(_)) {
                            commands::preview::bar::follow_front(window.app_handle());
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
            // The popup's close or a twin lost with its display ends the session,
            // so the other window is not stranded.
            if commands::preview::is_preview_window(label) {
                let app = window.app_handle();
                match event {
                    tauri::WindowEvent::Destroyed => {
                        commands::preview::on_session_window_destroyed(app, label);
                    }
                    tauri::WindowEvent::Focused(_) => commands::preview::bar::follow_front(app),
                    tauri::WindowEvent::Moved(at) => {
                        commands::preview::bar::note_moved(app, label, (at.x, at.y));
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            update_tray_labels,
            list_serial_ports,
            connect_serial_port,
            run_serial_health_check,
            discover_hue_bridges,
            verify_hue_bridge_ip,
            pair_hue_bridge,
            validate_hue_credentials,
            migrate_hue_credentials,
            list_hue_entertainment_areas,
            check_hue_stream_readiness,
            get_hue_stream_status,
            get_hue_area_channels,
            get_runtime_telemetry,
            get_runtime_telemetry_history,
            show_notification,
            request_notification_permission,
            open_log_dir,
            get_screen_capture_permission,
            open_screen_capture_settings,
            get_displays,
            choose_capture_display,
            open_display_overlay,
            close_display_overlay,
            update_display_overlay_preview,
            copy_background_image,
            update_hue_channel_positions,
            simulate_hue_fault, // debug: real fault injection, release: returns error stub
            discover_wled_devices,
            browse_wled_devices,
            connect_wled_sink,
            test_wled_bridge,
            start_led_test_pattern,
            stop_led_test_pattern,
            open_preview,
            close_preview,
            get_preview_session,
            hold_preview,
            fit_preview_bar,
            expand_preview_bar,
            subscribe_twin_frames,
            start_preview_scene,
            stop_preview_scene,
            set_preview_scene_brightness,
            set_preview_scene_black_borders,
            check_for_update,
            download_and_install_update,
            get_launch_context,
            get_shell_state,
            patch_shell_state,
            replace_shell_state,
            apply_outputs,
            retune_lighting,
            release_hue_output,
            restart_hue_output,
            get_lighting_runtime,
            get_hue_health,
            watch_hue_health,
            retry_hue_health,
            get_main_window_visibility,
            start_window_drag,
            forget_hue_bridge,
            get_hue_light_names,
            identify_hue_lights,
            disconnect_wled_device,
            get_local_outputs,
            disconnect_serial_port,
            get_lights,
            update_light,
            blink_light,
            retry_light,
            forget_light,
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
