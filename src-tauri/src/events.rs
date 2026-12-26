//! Single source for every Tauri event name emitted or listened to across the
//! IPC boundary. Each constant has an exact-string counterpart in a grouped
//! `*_EVENTS` object under `src/shared/contracts/` — `verify:event-names`
//! (`scripts/verify/event-names.mjs`) fails the build if the two drift, or if
//! an `.emit*(` / `listen(` call site uses a raw string instead of one of
//! these.
//!
//! Most of these constants used to be defined next to their emit site and are
//! re-exported from there (`pub use crate::events::X;`) so existing import
//! paths (`commands::shell_state::SHELL_STATE_CHANGED_EVENT`, etc.) keep
//! working — read the constant's doc comment for where it is actually used.

/// `LIGHTING_EVENTS.RUNTIME_CHANGED` in `src/shared/contracts/lightingRuntime.ts`.
/// Re-exported from `commands::lighting_mode::snapshot`.
pub const LIGHTING_RUNTIME_CHANGED_EVENT: &str = "lighting://runtime-changed";

/// `DEVICE_EVENTS.SERIAL_PORTS_CHANGED` in `src/shared/contracts/device.ts`: the serial port
/// watcher saw a port appear or go.
pub const DEVICE_SERIAL_PORTS_CHANGED_EVENT: &str = "device://serial-ports-changed";

/// `DEVICE_EVENTS.LOCAL_OUTPUTS_CHANGED` in `src/shared/contracts/device.ts`: a strip or WLED device
/// connected, failed, went away or was let go.
pub const DEVICE_LOCAL_OUTPUTS_CHANGED_EVENT: &str = "device://local-outputs-changed";

/// `LIGHTS_EVENTS.CHANGED` in `src/shared/contracts/lights.ts`: a light came, went or is another way.
/// Main window only.
pub const LIGHTS_CHANGED_EVENT: &str = "lights://changed";

/// `APP_LIGHT_EVENTS.CHANGED` in `src/shared/contracts/appLight.ts`: the light of a listed app came on,
/// ended or did not start. Main window only.
pub const APP_LIGHTS_CHANGED_EVENT: &str = "app-light://changed";

/// `DISPLAY_EVENTS.CHANGED` in `src/shared/contracts/display.ts`: the display list or the display the
/// lights follow changed. Main window only.
pub const DISPLAYS_CHANGED_EVENT: &str = "displays://changed";

/// `SHELL_EVENTS.STATE_CHANGED` in `src/shared/contracts/shell.ts`.
/// Re-exported from `commands::shell_state`.
pub const SHELL_STATE_CHANGED_EVENT: &str = "shell://state-changed";

/// `SHELL_EVENTS.CLOSE_TO_TRAY` in `src/shared/contracts/shell.ts`. Emitted
/// from `lib.rs` when the main window is hidden to the tray instead of closed.
pub const SHELL_CLOSE_TO_TRAY_EVENT: &str = "shell:close-to-tray";

/// `SHELL_EVENTS.GO_TO` in `src/shared/contracts/shell.ts`: the tray's line that says what is wrong was
/// pressed. Main window only.
pub const SHELL_GO_TO_EVENT: &str = "shell://go-to";

/// `SHELL_EVENTS.BESIDE` in `src/shared/contracts/shell.ts`: the compact window beside the tray icon is
/// asked for, is over, or became an ordinary one. Main window only, Windows only.
pub const SHELL_BESIDE_EVENT: &str = "shell://beside";

/// `HUE_EVENTS.HEALTH_CHANGED` in `src/shared/contracts/hueHealth.ts`.
/// Re-exported from `commands::hue::health`.
pub const HUE_HEALTH_CHANGED_EVENT: &str = "hue://health";

/// `PREVIEW_EVENTS.TWIN_LAYOUT` in `src/shared/contracts/preview.ts`. Emitted
/// from `commands::preview::feed` to the session's twin.
pub const PREVIEW_TWIN_LAYOUT_EVENT: &str = "preview://twin-layout";

/// `ROOM_LIGHTS_EVENTS.LAYOUT` in `src/shared/contracts/roomLights.ts`: whose colours the frames of
/// the room are. Emitted from `commands::room_feed` to the main window.
pub const ROOM_LIGHTS_LAYOUT_EVENT: &str = "room://lights-layout";

/// `PREVIEW_EVENTS.SESSION` in `src/shared/contracts/preview.ts`. Emitted
/// from `commands::preview::session` to the popup, the scene window and the main window.
pub const PREVIEW_SESSION_EVENT: &str = "preview://session";

/// `PREVIEW_EVENTS.OPEN_FAILED` in `src/shared/contracts/preview.ts`: the tray's press opened
/// nothing. To the main window, which says so once it is on screen.
pub const PREVIEW_OPEN_FAILED_EVENT: &str = "preview://open-failed";

/// `LatencyResult`, to the popup, after each sample of the latency scene.
pub const PREVIEW_LATENCY_EVENT: &str = "preview://latency";

/// `TELEMETRY_EVENTS.HEALTH_CHANGED` in `src/shared/contracts/telemetry.ts`.
/// Re-exported from `commands::runtime_telemetry`.
pub const RUNTIME_HEALTH_CHANGED_EVENT: &str = "telemetry://health-changed";

/// `UPDATER_EVENTS.DOWNLOAD_PROGRESS` in `src/shared/contracts/updater.ts`.
/// Used directly from `commands::updater`.
pub const UPDATER_PROGRESS_EVENT: &str = "updater://download-progress";

/// `SHELL_EVENTS.MAIN_WINDOW_VISIBILITY` in `src/shared/contracts/shell.ts`.
/// Re-exported from `commands::window_visibility`.
pub const MAIN_WINDOW_VISIBILITY_EVENT: &str = "shell://main-window-visibility";
