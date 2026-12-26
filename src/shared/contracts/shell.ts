import type { AppLight, StoredAppRule } from "./appLight";
import type { ColorCorrectionConfig } from "./device";
import type { EffectId } from "./effects";
import type { DisplayId, SavedDisplay } from "./display";
import type { AmbilightPayload, EffectPayload, LightingModeConfig, LightingModeKind, LitModeKind, SolidColorPayload } from "./mode";
import type {
  HueBridgeSummary,
  HueChannelPlacementOverride,
  HueCredentialBackend,
  HueCredentialStatus,
  HueIntensityPreset,
  HueOffBehavior,
  HueRuntimeTarget,
} from "./hue";
import type { LightingSmoothingPreset } from "./lighting";
import type { LightId } from "./lights";
import type { RoomMapConfig } from "./roomMap";
import type { StoredRoomCopies } from "./roomCopies";
import type { StoredRoomLayouts } from "./roomLayouts";
import type { ColourName, StoredScene } from "./scenes";
import type { LedStrip } from "./strips";

/**
 * Shell Contracts
 *
 * Single source of truth for tray menu IDs, sidebar section IDs,
 * and persisted shell state fields.
 *
 * All consumer modules MUST import from here — never use magic strings.
 */

// ---------------------------------------------------------------------------
// Shell Commands (Tauri invoke targets)
// ---------------------------------------------------------------------------

/** Canonical Tauri command names for shell-level operations */
export const SHELL_COMMANDS = {
  UPDATE_TRAY_LABELS: "update_tray_labels",
  UPDATE_TRAY_SCENES: "update_tray_scenes",
  /** The page's answers to {@link SHELL_BESIDE_EVENT}. `false`: that visit is over. Never rejects. */
  ANSWER_BESIDE: "answer_beside",
  /** The window beside the tray icon goes back to its own place, on screen, because the page leaves compact.
   *  `false` where it is not beside the icon. Never rejects. */
  LEAVE_BESIDE: "leave_beside",
  /** How this process was launched; read once before the window is first shown. */
  GET_LAUNCH_CONTEXT: "get_launch_context",
  /** The persisted state and its revision. See docs/architecture/contracts-and-state.md,
   * "Shell-state ownership". */
  GET_SHELL_STATE: "get_shell_state",
  /** Merge top-level keys and remove others, under Rust's one writer. */
  PATCH_SHELL_STATE: "patch_shell_state",
  /** Swap the whole object, only if nothing was written since `expectedRevision`.
   * The migration write-back and `shellStore.update`; main window only. */
  REPLACE_SHELL_STATE: "replace_shell_state",
  /** Whether the main window is on screen, read from the native window. */
  GET_MAIN_WINDOW_VISIBILITY: "get_main_window_visibility",
  /**
   * Drag the main window by its title bar (macOS; elsewhere Tauri's own drag). Starts from the
   * pointer, where `start_dragging` anchors on the last event AppKit saw and made the window jump.
   * Resolves `null` and never fails: there is no actionable branching — a drag that does not
   * start leaves the window where it is, and the user presses again.
   */
  START_WINDOW_DRAG: "start_window_drag",
} as const;

export type ShellCommand = (typeof SHELL_COMMANDS)[keyof typeof SHELL_COMMANDS];

/**
 * The words of the tray menu in one language. Rust writes the lines from them, so they are right with
 * no page to ask: `{{…}}` stays in for it to fill. It keeps the last ones (`KeptTrayMenu`).
 */
export interface TrayTexts {
  openSettings: string;
  /** The same line once a check has found a newer version. */
  openUpdate: string;
  /** The one on/off line, by what a press does. */
  turnOff: string;
  turnOn: string;
  ambilight: string;
  solidColor: string;
  effect: string;
  /** A mode and what it brings back: `{{mode}}`, `{{name}}`. */
  named: string;
  scenes: string;
  /** `{{percent}}`. */
  brightness: string;
  /** One step of it: `{{percent}}`. */
  percent: string;
  showLedPreview: string;
  closeOverlays: string;
  quit: string;
  /** Over the icon, where the system shows one: `{{mode}}`, `{{percent}}`. */
  tooltip: string;
  /** The same while an app's light runs: what is changed under it is that run's alone. */
  tooltipForApp: string;
  tooltipOff: string;
  /** While a test picture has the lights, in the mode's place. */
  tooltipPicture: string;
  /** What is wrong, with nothing lit: `{{what}}`. */
  tooltipTrouble: string;
  /** The line that says what is wrong and leads there: `{{what}}`, `{{way}}`. */
  troubleLine: string;
  /** Its `{{what}}`: a light by `{{name}}` and `{{word}}`, and the rest. */
  lightTrouble: string;
  ledsNeeded: string;
  captureStopped: string;
  /** `{{count}}` of them. */
  severalTroubles: string;
  screenAwaited: string;
  noLight: string;
  /** Its `{{way}}`. */
  toDevice: string;
  toLights: string;
  toSetup: string;
  chooseScreen: string;
  addLight: string;
  /** The system message once the last light went out by itself: `{{what}}` in its body. */
  darkTitle: string;
  darkBody: string;
  /** A light without a name of its own, until the page has said what it calls it. */
  strip: string;
  wled: string;
  hue: string;
  lightWords: Record<TrayLightWord, string>;
  /** A white by its temperature: `{{kelvin}}`. */
  white: string;
  colours: Record<ColourName, string>;
  effects: Record<EffectId, string>;
}

/**
 * What the tray says of a light with something wrong: the word the windows have for it (`lightViewOf`), but
 * for one that is not reached, which is "not connected" here. That stays true while nobody asks it. Rust
 * handoff: `Word` in `tray/trouble.rs`, held to it by `trayWords.parity.json`.
 */
export const TRAY_LIGHT_WORDS = [
  "notConnected",
  "openFailed",
  "repair",
  "noLights",
  "usedElsewhere",
  "needsUpdate",
  "stopped",
  "streamStopped",
] as const;

export type TrayLightWord = (typeof TRAY_LIGHT_WORDS)[number];

/** `update_tray_labels` — what the main window has to say about the tray menu. Rust knows the rest. */
export interface TrayLabels {
  texts: TrayTexts;
  /**
   * The modes the main window's own mode buttons have disabled right now — no
   * layout for a bound strip, no output, a choice in flight. The tray greys
   * the same ones, and every lit mode while a transaction runs, but never Off.
   */
  lockedModes: LightingModeKind[];
  /** Whether there is a light to show on the screen; without one that item is greyed, unless it is on. */
  previewAvailable: boolean;
  /** Each light by the name the windows give it, for the line that says what is wrong with one. */
  lightNames: Record<LightId, string>;
  /** The light whose page is on screen. With nothing running, that is where its line goes. */
  openLight: LightId | null;
}

/** Payload of `SHELL_EVENTS.GO_TO`: the tray's line that says what is wrong was pressed, and the window is
 *  on its way to the screen. */
export type TrayPlace =
  /** Where this light is put right (`openLight`). */
  | { place: "light"; id: LightId }
  /** LED Setup, on the strip a layout with no strip named applies to. The screen is chosen there too. */
  | { place: "ledSetup" }
  | { place: "lights" }
  | { place: "addLight" };

/**
 * `update_tray_scenes` — one of the user's scenes as the tray lists it, ready to play. The name and the
 * level are the frontend's to say, and Rust plays it as a window would: the smoothing saved first, then
 * `mode` with `{ level }` beside it.
 */
export interface TrayScene {
  id: string;
  name: string;
  /** `null` for one this build cannot play: it stands in the list, greyed. */
  mode: LightingModeConfig | null;
  /** `ScenePlay.level`. */
  level: number | null;
  /** The smoothing an Ambilight scene plays at. */
  smoothing: LightingSmoothingPreset | null;
}

/** `ShellState.trayMenu`: the tray menu as the last page left it, for a start whose page is not there
 *  yet. Written by Rust alone. */
export interface KeptTrayMenu {
  texts: TrayTexts;
  scenes: TrayScene[];
}

/** Response from `get_launch_context`. A plain read that cannot fail, so no status. */
export interface LaunchContext {
  /**
   * Launched by the autostart entry (`--tray`): the window stays hidden and the
   * tray is the way in, instead of opening over whatever the user is doing at
   * login.
   */
  startHidden: boolean;
  /** The same on a desktop without a tray, where a hidden window could not be brought back: it comes up
   *  minimised instead. Never together with `startHidden`. */
  startMinimized: boolean;
}

// ---------------------------------------------------------------------------
// Tray Menu IDs
// ---------------------------------------------------------------------------

/** Canonical identifiers for tray menu items */
export const TRAY_MENU_IDS = {
  OPEN_SETTINGS: "open-settings",
  /** What is wrong, and the way there. In the menu only while something is. */
  TROUBLE: "tray-trouble",
  /** Off, or the last mode back on: whichever it said when the menu opened. */
  POWER: "tray-power",
  /** The mode check group. Each runs the lighting transaction with origin `tray`. */
  MODE_AMBILIGHT: "tray-mode-ambilight",
  MODE_SOLID: "tray-mode-solid",
  MODE_EFFECT: "tray-mode-effect",
  SCENES: "tray-scenes",
  /** Followed by its place in the list. */
  SCENE: "tray-scene-",
  BRIGHTNESS: "tray-brightness",
  /** Followed by the percent: 10, 25, 50, 75 or 100. A native menu has no slider. */
  BRIGHTNESS_STEP: "tray-brightness-",
  /** A check item. Turns the preview session on and off from Rust, with no window's help. */
  SHOW_LED_PREVIEW: "tray-show-led-preview",
  /** The rescue: Rust alone, whatever the page is doing. */
  CLOSE_OVERLAYS: "tray-close-overlays",
  QUIT: "quit",
} as const;

export type TrayMenuId = (typeof TRAY_MENU_IDS)[keyof typeof TRAY_MENU_IDS];

// ---------------------------------------------------------------------------
// Settings Sidebar Section IDs
// ---------------------------------------------------------------------------

/** Main navigation section identifiers */
export const SECTION_IDS = {
  LIGHTS: "lights",
  DEVICES: "devices",
  SYSTEM: "system",
  ROOM_MAP: "room-map",
} as const;

export type SectionId = (typeof SECTION_IDS)[keyof typeof SECTION_IDS];

/** Ordered list of main navigation sections */
export const SECTION_ORDER: SectionId[] = [
  SECTION_IDS.LIGHTS,
  SECTION_IDS.DEVICES,
  SECTION_IDS.ROOM_MAP,
  SECTION_IDS.SYSTEM,
];

// ---------------------------------------------------------------------------
// Persisted Shell State Contract
// ---------------------------------------------------------------------------

/**
 * Current persisted state schema version.
 *
 * Bumped whenever a non-additive change to `ShellState` requires a migration
 * step on load (renamed/removed fields, semantic changes to existing data).
 * Pure additive changes (new optional fields with backend-provided defaults)
 * do NOT bump the version — the legacy spread-merge in `loadShellState` keeps
 * existing user data compatible.
 *
 * v1.5 introduced this field at value `1`; absent on disk ⇒ treat as legacy
 * pre-versioning state (also `1`, since v1.4 and earlier match the same
 * additive shape).
 *
 * v1.5 bumped it to `2` for the unified `Zone` shape (folded
 * `RoomMapConfig.hueZones` into `RoomMapConfig.zones: HueZone[]` via the
 * `migrateLegacyHueZone` helper).
 *
 * v1.5 then bumped it to `3` because the corner-anchored window
 * geometry (`windowX` / `windowY` / `windowWidth` / `windowHeight`) is
 * replaced by a mode-invariant center point (`windowCenterX` /
 * `windowCenterY`). The boot path always (re)opens the window at compact
 * dimensions regardless of the persisted `uiMode`, so persisting the
 * top-left corner of a 900×620 outer rect produces a visibly off-center
 * 320×480 window after restore. The 2 → 3 migration in
 * `persistence/migrations.ts` derives the center from the legacy fields
 * and drops the corner shape; restore now computes the corner from the
 * saved center plus the current outer size.
 *
 * The LED preview keeps one OPTIONAL key, `ledPreviewBar`: the bar reopens
 * where the user left it on each screen.
 */
/** `3 → 4` re-folds Hue zones stranded in `roomMap.hueZones` — see docs/architecture/hue.md.
 *  `4 → 5` stamps each `hueChannels` record with its entertainment area.
 *  `5 → 6` folds the retired region overrides into channel positions.
 *  `6 → 7` drops keys nothing read: `startupEnabled`, `notificationsEnabled`,
 *  `roomMapBackgroundOpacity` and `lightingMode.targets`.
 *  `7 → 8` stores the local output as `ledStrips`; the six keys it came from
 *  stay on disk, frozen, so a v7 build still boots (`LegacyV7StripKeys`).
 *  `8 → 9` drops the old LED preview's keys: `ledPreviewPopupVisible`,
 *  `ledTwinEnabledTest`, `lastLedTestPattern` and `ledPreviewHintShown`.
 *  `9 → 10` drops `roomMapVersion`, which every room-map writer bumped and none read.
 *  `10 → 11` makes every zone span floor to ceiling, its bound lights' heights kept.
 *  `11 → 12` makes every zone a cube in metres, its bound lights kept where they are or, past what
 *  the ceiling-capped cube holds, out of the zone where they stood.
 *  `12 → 13` drops where the LED preview's popup stood, `ledPreviewPopupCenterX/Y`, which the bar
 *  has nothing to take from, and `hueOnboardingStep`, which nothing read. */
export const SHELL_STATE_SCHEMA_VERSION = 13 as const;

/**
 * The level of the last scene that lit, for the next launch, and for turning the light on again once it was
 * switched off. An older build carries
 * the key along while it changes the mode around it, so it holds the look it belongs to: Rust drops it
 * where `lightingMode` has another by now. Rust handoff: `SavedSceneLevel` in `shell_state.rs`.
 */
export interface SavedSceneLevel {
  level: number;
  kind: LitModeKind;
  /** That kind's payload, as saved beside it. */
  look: SolidColorPayload | AmbilightPayload | EffectPayload;
}

/** `ShellState.lightingMode`. Written by Rust alone. */
export interface SavedLightingMode extends LightingModeConfig {
  /** Present while a scene with a level of its own runs, and once it was switched off. Additive, no
   *  schema bump. */
  sceneLevel?: SavedSceneLevel;
}

/** Shape of shell state persisted to `shell-state.json` */
export interface ShellState {
  /**
   * Persisted-state schema version (v1.5+). Defaults to
   * `SHELL_STATE_SCHEMA_VERSION` for fresh state and during legacy migration
   * write-back. Future bumps run a one-shot upgrade in `loadShellState`.
   */
  schemaVersion: number;
  /**
   * Mode-invariant window center (physical pixels, screen coordinates).
   *
   * Persisted instead of the top-left corner because the boot path always
   * (re)opens the window at compact dimensions (320×480) regardless of the
   * persisted `uiMode`, then `resizeToMode` re-anchors to the user's
   * preferred mode size. Saving a corner that was correct for a 900×620
   * outer rect leaves the restored 320×480 window biased toward the
   * upper-left; saving the center keeps the window perceptually pinned
   * across mode flips and across the boot mode-restore.
   *
   * `null` ⇒ no persisted center (fresh launch / never moved); the OS
   * default placement is used instead.
   *
   * On restore, the corner is computed as
   * `{ x: centerX - outerWidth / 2, y: centerY - outerHeight / 2 }`
   * using the *current* outer size (which already reflects the
   * compact-on-boot constraint plus any subsequent `resizeToMode` call).
   */
  windowCenterX: number | null;
  windowCenterY: number | null;
  /** Last active sidebar section */
  lastSection: SectionId;
  /** Whether the user has already seen the "minimized to tray" one-time hint */
  trayHintShown: boolean;
  /** The tray menu's last words. Written and read by Rust alone. Additive, no schema bump. */
  trayMenu?: KeptTrayMenu;
  /**
   * Language code ("de", "en", "fr", "tr"): the user's, or the one the first launch took from the system.
   * Absent where nobody chose and the system's is none of ours, and in an older install that never
   * chose: both run in English (`languagePolicy.ts`).
   */
  language?: string;
  /**
   * The local output: each strip's transport, hardware, layout and tuning.
   * Kept out of `DEFAULT_SHELL_STATE` — absent means "not migrated yet" and
   * reads through the legacy keys; `[]` means no strips.
   */
  ledStrips?: LedStrip[];
  /**
   * Last selected LED lighting mode state: the kind and its payloads, each at the user's brightness. Its
   * `targets` is never stored — `lastOutputTargets` is the saved selection.
   * Absent until user explicitly changes mode settings.
   */
  lightingMode?: SavedLightingMode;
  /**
   * The user's scenes, in the order shown. Rust reads the ids alone, for `appRules`: what the tray
   * plays is handed to it ready (`TrayScene`). Kept out
   * of `DEFAULT_SHELL_STATE` — absent reads as the seeded list, `[]` as every scene deleted.
   * Additive, no schema bump.
   */
  scenes?: StoredScene[];
  /**
   * The apps the user gave a light, in the order they were added. Written by the window, read by Rust.
   * Kept out of `DEFAULT_SHELL_STATE`: absent reads as none. Additive, no schema bump.
   */
  appRules?: StoredAppRule[];
  /**
   * The light of any other app in full screen. Absent, as at first, such an app changes nothing.
   * Additive, no schema bump.
   */
  fullScreenRule?: AppLight;
  /**
   * The rooms besides the one the lights follow, which stays `roomMap`. Frontend-owned; Rust reads it
   * only for the image paths its startup prune keeps. Kept out of `DEFAULT_SHELL_STATE`: absent reads
   * as one implicit room. Additive, no schema bump.
   */
  roomLayouts?: StoredRoomLayouts;
  /**
   * What takes a change from outside the editor back. Rust reads it only for image paths and to follow a
   * Hue area's id. Kept out of `DEFAULT_SHELL_STATE`: absent reads as none. Additive, no schema bump.
   */
  roomCopies?: StoredRoomCopies;
  /**
   * The last mode that lit something, which Lights' power button turns back on. Written by Rust
   * (`persist_mode`) with every lit choice, from any window or the tray; an Off leaves it. Absent
   * or unknown reads as Ambilight — so an install upgraded while off offers Ambilight until its
   * first lit choice. Additive, no schema bump.
   */
  lastLitKind?: LitModeKind;
  /**
   * Last selected runtime output target set.
   * Defaults to USB-first when absent.
   */
  lastOutputTargets?: HueRuntimeTarget[];
  /**
   * Last bridge that successfully completed Hue onboarding checks.
   */
  lastHueBridge?: HueBridgeSummary;
  /** Legacy plaintext Hue application key. Absent once the keychain owns it —
   * absent is a paired state, not an unpaired one. */
  hueAppKey?: string;
  /**
   * Persisted Hue client key required for entertainment streaming.
   */
  hueClientKey?: string;
  /**
   * Last selected Hue entertainment area.
   */
  lastHueAreaId?: string;
  /**
   * The entertainment areas this computer may change: those made here, and each one the user said yes
   * to. The bridge does not say who made an area. Written by Rust alone (`commands/hue/areas/`), and
   * gone with the bridge when it is forgotten. Absent ⇒ none, so every area is asked about once.
   */
  hueChangeableAreas?: string[];
  /**
   * What was last written to the bridge, per entertainment area. Compared
   * against the local placements to say whether the bridge's copy is behind.
   *
   * A snapshot rather than a live read: while a stream is running,
   * `get_hue_area_channels` serves the running stream's channel list, which has
   * already had our own placements applied — so reading the bridge would answer
   * with our own numbers and always report "in sync". See docs/architecture/hue.md.
   */
  hueBridgeSyncedPositions?: Record<string, HueChannelPlacementOverride[]>;
  /**
   * Cached credential health line shown in Hue settings.
   */
  hueCredentialStatus?: HueCredentialStatus;
  /**
   * What pressing Off does to the Hue lights (Devices → Hue Bridges). Read by
   * Rust when the Off runs, never from a request. Absent ⇒ `turnOff` for
   * everyone, existing installs included — a deliberate change from when Off
   * put the lights back. Additive, no schema bump and no migration step:
   * absence already reads as the default, and a step writing that default
   * back would change nothing but the version.
   */
  hueOffBehavior?: HueOffBehavior;
  /**
   * Where the Hue credentials currently live.
   *
   * `keychain` ⇒ `hueAppKey` / `hueClientKey` MUST be cleared on the
   *   shellStore (the OS keychain is the source of truth).
   * `plaintext-legacy` ⇒ keychain is unavailable on this platform OR
   *   migration failed; `hueAppKey` / `hueClientKey` remain populated
   *   so the bridge stays usable.
   *
   * Absent ⇒ no pairing has happened on v1.5 yet (treat as legacy
   * shape; the next successful pair will set this field).
   */
  credentialStorageBackend?: HueCredentialBackend;
  /**
   * Persisted room map configuration.
   * Absent until the user first opens the room map editor.
   */
  roomMap?: RoomMapConfig;
  /** Room map editor grid visibility */
  roomMapShowGrid?: boolean;
  /** Room map editor grid stroke width (px) */
  roomMapGridStrokeWidth?: number;
  /**
   * Hue zone bounds visibility on the room-map canvas.
   * When true (default), every persisted Hue zone renders its dashed
   * bounds box; when false, only the active selection's bounds render
   * (or none, if nothing is selected). Persisted so the user's
   * preference survives editor reopen.
   */
  roomMapShowHueZones?: boolean;
  /** Active UI layout mode (compact tray panel vs full settings window) */
  uiMode?: UIMode;
  /**
   * Last known full-mode window size (logical pixels).
   * Captured when switching out of full mode so the next compact→full
   * restore returns to the user's preferred full-mode dimensions.
   */
  lastFullSize?: { width: number; height: number };
  /**
   * User-facing intensity preset (v1.4) that maps to an EWMA coefficient
   * on the Hue runtime pump. Absent ⇒ `DEFAULT_LIGHTING_SMOOTHING_PRESET`,
   * which Rust applies itself (`LightingSmoothingPreset::default()`).
   */
  lightingIntensityPreset?: HueIntensityPreset;
  /**
   * Per-channel color correction applied before sinks. Absent ⇒
   * `DEFAULT_COLOR_CORRECTION` (gamma 2.2 / 6500K / saturation 1.0).
   */
  colorCorrection?: ColorCorrectionConfig;
  /**
   * v1.5 H4 — when `true`, picking a firmware profile other than the one
   * the controller reports is not asked about first. It was set by a
   * "Don't ask again" box the old picker's dialog had; the strip page reads
   * it and has no way to set it. Absent / `false` ⇒ asked on every such
   * pick. Reset to `false` on factory-reset only.
   *
   * Additive — no schemaVersion bump because absence naturally degrades
   * to "always show the warning", which is exactly the safe default for
   * users upgrading from v1.4.
   */
  dontWarnFirmwareProfileMismatch?: boolean;
  /**
   * Display chosen for ambilight capture. Absent ⇒ capture
   * pipeline uses the OS primary display as it does today.
   * Written with `captureDisplay`; an older build reads this one.
   */
  selectedDisplayId?: DisplayId;
  /**
   * The display the lights follow, as last seen. Absent, or about another choice than
   * `selectedDisplayId`: `selectedDisplayId` decides, then the main display. Kept out of
   * `DEFAULT_SHELL_STATE`. Additive, no schema bump.
   */
  captureDisplay?: SavedDisplay;
  /**
   * First-run onboarding completion flag. When `true`,
   * `useOnboardingStep` shows nothing; when `undefined` / `false`,
   * the 3-step progressive hint in the notice slot walks the user through
   * picking a mode → connecting devices → calibrating LEDs. Set to
   * `true` once the user finishes (or explicitly skips) the final step.
   *
   * Additive — no schemaVersion bump because the absence of the field
   * naturally degrades to "show onboarding for first-launch users",
   * which is exactly the legacy default for everyone upgrading from
   * v1.4 (they will see the banner once and dismiss it).
   */
  hasCompletedOnboarding?: boolean;
  /**
   * Update channel preference, written only by an explicit choice in
   * Settings. Absent ⇒ `defaultUpdateChannel(APP_VERSION)`: `"beta"` on a
   * prerelease build, `"stable"` otherwise. `"beta"` opts the user into the
   * prerelease feed served from `latest-beta.json` alongside the canonical
   * `latest.json`.
   *
   * The channel is read before every check by `useAutoUpdater` so it can
   * render the active channel badge inside `<UpdateModal />`. The Rust updater
   * (`commands/updater.rs`) reads the same persisted field to pick the
   * stable or beta feed, and its answer is the one that counts.
   *
   * Additive — `schemaVersion` is not bumped; on a stable build absence
   * degrades to `"stable"`, which matches v1.4 behaviour exactly.
   */
  updateChannel?: UpdateChannel;
  /**
   * Settings → Appearance "Show stats for nerds". `true` shows the FPS and CAP
   * pills and the telemetry readout, and runs the `get_runtime_telemetry`
   * poll behind them; anything else — absent included — shows the status
   * chips only and polls nothing. Additive, no schema bump: absent is the
   * default for new installs and upgraders alike.
   */
  showNerdStats?: boolean;
  /**
   * Settings → Appearance "Reduce motion". `"reduce"` turns the interface's
   * motion down in every window; anything else — absent included — follows
   * the OS `prefers-reduced-motion`. An enum rather than a boolean, like
   * `updateChannel`, so a later value needs no second field. Additive, no
   * schema bump.
   */
  motion?: MotionPreference;
  /**
   * Settings → Appearance "Interface size", in percent. The main window and the
   * preview's bar scale their webview by it and grow their frames by the same
   * factor, so every layout still sees its design viewport. Anything but a
   * listed step reads as 100. Additive, no schema bump.
   */
  uiZoom?: UiZoom;
  /**
   * Room settings "Ambient light": how lit the 3D room is with no lamp on, in whole percent from
   * night (0) to day (100). The frontend's alone; absent ⇒ `ROOM_AMBIENT_DEFAULT`. Additive, no
   * schema bump.
   */
  roomMapAmbient?: number;
  /** What a screen's diagonal is shown in. The frontend's alone; absent ⇒ inches. Additive. */
  roomMapScreenUnit?: RoomMapScreenUnit;
  /**
   * Room settings "Snap to objects": a carried piece or light catches on other pieces, walls and its
   * pair wherever the room is seen from. Not the grid's snap, which stays with "Show grid". The
   * frontend's alone; absent ⇒ on. Additive, no schema bump.
   */
  roomMapSnapToObjects?: boolean;
  /**
   * "Don't show again" on the notice that a strip or WLED device came back while its output is off.
   * The frontend's alone; absent ⇒ the notice shows. Additive, no schema bump.
   */
  hideStripOffNotice?: boolean;
  /**
   * Settings → General "Close button". `"quit"` makes the main window's close
   * quit the app through the normal shutdown; anything else hides to the tray.
   * Read by Rust on each close. Additive, no schema bump.
   */
  closeAction?: CloseAction;
  /**
   * Settings → General "Notifications". `"off"` makes `show_notification`
   * answer `suppressed` without showing anything, for every window; anything
   * else shows them. Additive, no schema bump.
   */
  notifications?: NotificationsPreference;
  /**
   * Settings → General "Lights on launch". `"off"` starts the app with the
   * lights off; the saved `lightingMode` is left as it was, so the next choice
   * still gets its settings. Anything else resumes the saved mode. Read by
   * Rust's launch restore. Additive, no schema bump.
   */
  launchLights?: LaunchLights;
  /**
   * Settings → General "Lights off when away". Anything but `"keep"` turns the lights off when the
   * computer locks, sleeps or turns its display off, and brings back what ran when the user
   * returns; the saved mode is never touched. Read by Rust's away watch. Additive, no schema bump.
   */
  awayLights?: AwayLights;
  // -------------------------------------------------------------------------
  // LED preview (OPTIONAL; absence degrades to the default below).
  // -------------------------------------------------------------------------
  /**
   * Where the user left the preview's bar, by display id. Written by Rust alone, when it is dragged;
   * a screen with none has it in the middle under the top edge.
   */
  ledPreviewBar?: Record<DisplayId, LedPreviewBarPlace>;
}

/** A place on one screen, in logical pixels from the edges it is nearest to: the bar's open and small
 * forms share that corner. */
export interface LedPreviewBarPlace {
  side: "left" | "center" | "right";
  /** From `side`; 0 for `center`. */
  x: number;
  edge: "top" | "bottom";
  /** From `edge`. */
  y: number;
}

/** Default shell state for first launch */
export const DEFAULT_SHELL_STATE: ShellState = {
  schemaVersion: SHELL_STATE_SCHEMA_VERSION,
  windowCenterX: null,
  windowCenterY: null,
  lastSection: SECTION_IDS.LIGHTS,
  trayHintShown: false,
};

// ---------------------------------------------------------------------------
// Store Keys
// ---------------------------------------------------------------------------

/** Key the state object sits under in `shell-state.json`. The file name and this
 * wrapper are what plugin-store wrote, kept so an older release still reads it. */
export const SHELL_STORE_KEY = "shell-state";

// ---------------------------------------------------------------------------
// Shell-state commands — Rust owns the file
// ---------------------------------------------------------------------------

/** Rejection prefixes of `patch_shell_state` / `replace_shell_state`; memory is left as it was. */
export const SHELL_STATE_ERROR_CODES = {
  /** The file could not be written. */
  WRITE_FAILED: "SHELL_STATE_WRITE_FAILED",
  /** A patch named a key that is Rust's alone: `lights`, `lightsUnread`. `ShellState` has neither, and a replace
   *  leaves both as they are stored. */
  KEY_REFUSED: "SHELL_STATE_KEY_REFUSED",
} as const;

/** Emitted to every window after each accepted write, in write order. */
export const SHELL_STATE_CHANGED_EVENT = "shell://state-changed";

/**
 * Emitted to the main window when it is hidden to the tray instead of closed
 * (`hide_to_tray` in `lib.rs`), so the shell can show the one-time
 * "minimized to tray" hint.
 */
export const SHELL_CLOSE_TO_TRAY_EVENT = "shell:close-to-tray" as const;

/** Where a closed window's app is found again, by the system it runs on. */
export const CLOSED_TO = {
  /** Windows: the taskbar's corner. */
  TASKBAR: "taskbar",
  /** macOS. */
  MENU_BAR: "menuBar",
  /** Linux: the panel, where only the icon's menu opens the window. */
  PANEL: "panel",
  /** Linux with no tray to put an icon in: the window was minimised, not hidden. */
  MINIMIZED: "minimized",
} as const;

export type ClosedTo = (typeof CLOSED_TO)[keyof typeof CLOSED_TO];

/** Payload of `SHELL_EVENTS.CLOSE_TO_TRAY`. */
export interface CloseToTray {
  to: ClosedTo;
}

/**
 * Emitted to the main window when the native window is shown, hidden,
 * minimised or restored. WebView2 keeps `document.visibilityState` at
 * "visible" for a window that is minimised or was never shown, so a background
 * poll reads this as well as the document.
 */
export const SHELL_MAIN_WINDOW_VISIBILITY_EVENT = "shell://main-window-visibility" as const;

/** Emitted to the main window with a {@link TrayPlace}. */
export const SHELL_GO_TO_EVENT = "shell://go-to" as const;

/**
 * Emitted to the main window with a {@link BesideNews}: a left click on the tray icon opens it as compact beside
 * the icon, on Windows. Rust owns the frame and puts it back; the page lays itself out and goes back to what it
 * was. Rust handoff: `src-tauri/src/tray/beside.rs`.
 */
export const SHELL_BESIDE_EVENT = "shell://beside" as const;

export interface BesideNews {
  /** Which visit it is about. An answer carries it back. */
  turn: number;
  state:
    /** Lay out compact and answer, or say that something is unfinished. The window is hidden. */
    | "asked"
    /** It is over: the window has its own place and size again. */
    | "over"
    /** The user moved it, and it stays, an ordinary compact window from now on. */
    | "kept";
}

export type BesideAnswer =
  /** Something in the window is unfinished: it comes back as it is. */
  | { kind: "asIs" }
  /** Compact's size and floor in logical pixels, the interface size included. */
  | { kind: "place"; width: number; height: number; minWidth: number; minHeight: number }
  /** The page is laid out at that size. */
  | { kind: "show" };

export const SHELL_EVENTS = {
  STATE_CHANGED: SHELL_STATE_CHANGED_EVENT,
  CLOSE_TO_TRAY: SHELL_CLOSE_TO_TRAY_EVENT,
  MAIN_WINDOW_VISIBILITY: SHELL_MAIN_WINDOW_VISIBILITY_EVENT,
  GO_TO: SHELL_GO_TO_EVENT,
  BESIDE: SHELL_BESIDE_EVENT,
} as const;

/** `get_main_window_visibility` response and `SHELL_EVENTS.MAIN_WINDOW_VISIBILITY`
 * payload. A minimised window is not visible. */
export interface MainWindowVisibility {
  visible: boolean;
}

export type ShellEventName = (typeof SHELL_EVENTS)[keyof typeof SHELL_EVENTS];

/** Response from `get_shell_state`. */
export interface ShellStateSnapshot {
  /** `null` when nothing was ever stored. Whatever is on disk, unmigrated. */
  state: Partial<ShellState> | null;
  /** Accepted writes since the process started; the token `replace_shell_state` compares. */
  revision: number;
}

/** Argument of `patch_shell_state`, sent as `{ patch }`. */
export interface ShellStatePatchRequest {
  set: Partial<ShellState>;
  /** Keys to delete. A partial's `undefined` value means "delete", and `invoke`
   * would drop it silently — the bridge moves such keys here. */
  remove: (keyof ShellState)[];
  /** Identifies the writing facade, so it can skip its own change event. */
  writerId?: string;
}

/** Argument of `replace_shell_state`, sent as `{ request }`. */
export interface ShellStateReplaceRequest {
  state: ShellState;
  expectedRevision: number;
  writerId?: string;
}

/** Response from `patch_shell_state` (always applied) and `replace_shell_state`. */
export interface ShellStateWriteResult {
  /** `false` only from `replace_shell_state`, when another write landed first. */
  applied: boolean;
  revision: number;
}

/** Payload of `SHELL_STATE_CHANGED_EVENT`. */
export interface ShellStateChanged {
  set: Partial<ShellState>;
  remove: string[];
  revision: number;
  writerId: string | null;
}

// ---------------------------------------------------------------------------
// UI Mode (compact / full)
// ---------------------------------------------------------------------------

/** Window layout mode — compact for tray-first quick controls, full for settings */
export type UIMode = "compact" | "full";

/** Auto-update channel. Beta is a **superset** — stable releases refresh the
 * beta feed too. Routing lives in `commands/updater.rs`, not `tauri.conf.json`. */
export type UpdateChannel = "stable" | "beta";

/**
 * The channel for someone who never chose one: `"beta"` while running a
 * prerelease (the version carries a `-` suffix), else `"stable"`. Someone who
 * installed a prerelease is already on prereleases; on stable they would never
 * be offered the next one. Mirrors `default_channel` in `commands/updater.rs`.
 */
export function defaultUpdateChannel(appVersion: string): UpdateChannel {
  const release = appVersion.split("+", 1)[0] ?? "";
  return release.includes("-") ? "beta" : "stable";
}

/**
 * The channel Rust will check. An explicit choice always wins, and any string
 * but `"beta"` is stable, so a corrupt value never moves an install onto
 * prereleases; only a missing (or non-string) value falls back to the default.
 */
export function resolveUpdateChannel(stored: unknown, appVersion: string): UpdateChannel {
  if (typeof stored === "string") return stored === "beta" ? "beta" : "stable";
  return defaultUpdateChannel(appVersion);
}

export const MOTION_PREFERENCES = ["system", "reduce"] as const;
export type MotionPreference = (typeof MOTION_PREFERENCES)[number];

/** Absent or unrecognised ⇒ `"system"`. */
export function resolveMotionPreference(stored: unknown): MotionPreference {
  return stored === "reduce" ? "reduce" : "system";
}

export const UI_ZOOM_STEPS = [90, 100, 110, 125] as const;
export type UiZoom = (typeof UI_ZOOM_STEPS)[number];

/** Whole percents: a float step such as 1.1 does not survive a JSON round trip through Rust bit for bit. */
export function resolveUiZoom(stored: unknown): UiZoom {
  return UI_ZOOM_STEPS.find((step) => step === stored) ?? 100;
}

/** A dim evening, where the room and its unlit lamps read. */
export const ROOM_AMBIENT_DEFAULT = 35;

export type RoomMapScreenUnit = "inch" | "cm";

export function resolveRoomMapScreenUnit(stored: unknown): RoomMapScreenUnit {
  return stored === "cm" ? "cm" : "inch";
}

export function resolveRoomMapSnapToObjects(stored: unknown): boolean {
  return stored !== false;
}

export function resolveHideStripOffNotice(stored: unknown): boolean {
  return stored === true;
}

/** Whole percents, for the same JSON round trip `resolveUiZoom` keeps to. */
export function resolveRoomAmbient(stored: unknown): number {
  return typeof stored === "number" && Number.isFinite(stored) ? Math.min(100, Math.max(0, Math.round(stored))) : ROOM_AMBIENT_DEFAULT;
}

export const CLOSE_ACTIONS = ["tray", "quit"] as const;
export type CloseAction = (typeof CLOSE_ACTIONS)[number];

/** Absent or unrecognised ⇒ `"tray"`. Mirrors `close_quits` in `commands/shell_state.rs`. */
export function resolveCloseAction(stored: unknown): CloseAction {
  return stored === "quit" ? "quit" : "tray";
}

export const NOTIFICATIONS_PREFERENCES = ["on", "off"] as const;
export type NotificationsPreference = (typeof NOTIFICATIONS_PREFERENCES)[number];

/** Absent or unrecognised ⇒ `"on"`. Mirrors `notifications_off` in `commands/shell_state.rs`. */
export function resolveNotificationsPreference(stored: unknown): NotificationsPreference {
  return stored === "off" ? "off" : "on";
}

export const LAUNCH_LIGHTS = ["resume", "off"] as const;
export type LaunchLights = (typeof LAUNCH_LIGHTS)[number];

/** Absent or unrecognised ⇒ `"resume"`. Mirrors `launch_lights_off` in `commands/shell_state.rs`. */
export function resolveLaunchLights(stored: unknown): LaunchLights {
  return stored === "off" ? "off" : "resume";
}

export const AWAY_LIGHTS = ["off", "keep"] as const;
export type AwayLights = (typeof AWAY_LIGHTS)[number];

/** Absent or unrecognised ⇒ `"off"`. Mirrors `away_lights_kept` in `commands/shell_state.rs`. */
export function resolveAwayLights(stored: unknown): AwayLights {
  return stored === "keep" ? "keep" : "off";
}

/** Logical pixel dimensions for each UI mode */
export const UI_MODE_SIZES: Readonly<Record<UIMode, { width: number; height: number }>> = {
  compact: { width: 320, height: 480 },
  full: { width: 900, height: 620 },
};

/**
 * Per-mode minimum window size. Applied dynamically via `setMinSize` when
 * `resizeToMode` runs so each mode enforces a floor that keeps its own layout
 * readable at every resolution.
 *
 * - Compact min (320×460): two rows of scenes, the tallest stage and the lights bar, with nothing to
 *   scroll in English or Turkish. The window config's `minWidth`/`minHeight` say the same.
 * - Full min (800×560): derived from the Lights mode-strip container-query
 *   breakpoints — at ≥800px the strip is ≥460px wide, so mode title + subtitle
 *   stay visible (only the decorative ⌥1-3 kb pill sheds below 580px mstrip).
 */
export const UI_MODE_MIN_SIZES: Readonly<Record<UIMode, { width: number; height: number }>> = {
  compact: { width: 320, height: 460 },
  full: { width: 800, height: 560 },
};

// ---------------------------------------------------------------------------
// Keybind Registry (launch-credibility fix)
// ---------------------------------------------------------------------------

/**
 * Canonical identifiers for every global keyboard shortcut the shell wires
 * up. Consumers (`useGlobalKeybinds`, `ModeStrip`, `HelpRows`) import
 * from this registry instead of hardcoding `⌥1` / `Alt+1` strings, so a
 * badge rendered in the UI is always backed by a real keydown handler.
 *
 * `event.code` is used for detection (not `event.key`) to survive the TR
 * keyboard layout — on `AltGr`/`Alt`+digit combinations the `event.key`
 * value becomes a punctuation symbol (`¡`, `™`, `£`), but `event.code`
 * stays stable at `Digit1` / `Digit2` / `Digit3` / `Comma`.
 */
export const KEYBIND_ACTIONS = {
  MODE_OFF: "mode-off",
  MODE_AMBILIGHT: "mode-ambilight",
  MODE_SOLID: "mode-solid",
  MODE_EFFECT: "mode-effect",
  OPEN_SETTINGS: "open-settings",
} as const;

export type KeybindAction = (typeof KEYBIND_ACTIONS)[keyof typeof KEYBIND_ACTIONS];

/** Platform variants for keybind label + detection. */
export type KeybindPlatform = "macos" | "default";

/**
 * Per-action keybind definition: the modifier, the key, and `badge`, the visible
 * label inside the `<kbd>` cluster. The key is named by its place (`code`, for the
 * digits, whose `key` changes under Alt) or by what it prints (`key`, for a sign
 * that sits elsewhere on another layout).
 */
export type KeybindDefinition = {
  /**
   * Modifier requirement. `alt` = Option on macOS / Alt on Windows+Linux,
   * `meta` = Command on macOS / Win key on Windows (we don't use meta on
   * non-mac — `OPEN_SETTINGS` falls back to `ctrl+,` via the `default`
   * variant).
   */
  modifier: "alt" | "meta" | "ctrl";
  /** Single-character chunks that render as `<kbd>` badges, in order. */
  badge: string[];
} & ({ code: string; key?: undefined } | { key: string; code?: undefined });

/**
 * Platform-aware keybind map. macOS uses `⌥1/⌥2/⌥3` + `⌘,`; Windows/Linux
 * show `Alt+1/Alt+2/Alt+3` + `Ctrl+,` with matching `Alt` / `Control`
 * modifier requirements.
 */
export const KEYBIND_REGISTRY: Readonly<
  Record<KeybindPlatform, Readonly<Record<KeybindAction, KeybindDefinition>>>
> = {
  macos: {
    [KEYBIND_ACTIONS.MODE_OFF]: { modifier: "alt", code: "Digit1", badge: ["⌥", "1"] },
    [KEYBIND_ACTIONS.MODE_AMBILIGHT]: { modifier: "alt", code: "Digit2", badge: ["⌥", "2"] },
    [KEYBIND_ACTIONS.MODE_SOLID]: { modifier: "alt", code: "Digit3", badge: ["⌥", "3"] },
    [KEYBIND_ACTIONS.MODE_EFFECT]: { modifier: "alt", code: "Digit4", badge: ["⌥", "4"] },
    [KEYBIND_ACTIONS.OPEN_SETTINGS]: { modifier: "meta", key: ",", badge: ["⌘", ","] },
  },
  default: {
    [KEYBIND_ACTIONS.MODE_OFF]: { modifier: "alt", code: "Digit1", badge: ["Alt", "1"] },
    [KEYBIND_ACTIONS.MODE_AMBILIGHT]: { modifier: "alt", code: "Digit2", badge: ["Alt", "2"] },
    [KEYBIND_ACTIONS.MODE_SOLID]: { modifier: "alt", code: "Digit3", badge: ["Alt", "3"] },
    [KEYBIND_ACTIONS.MODE_EFFECT]: { modifier: "alt", code: "Digit4", badge: ["Alt", "4"] },
    [KEYBIND_ACTIONS.OPEN_SETTINGS]: { modifier: "ctrl", key: ",", badge: ["Ctrl", ","] },
  },
} as const;

/**
 * Detect the platform variant that drives badge labels and modifier keys.
 * Falls back to `"default"` (Windows/Linux layout) when `navigator` is
 * unavailable (SSR / older jsdom).
 */
export function resolveKeybindPlatform(): KeybindPlatform {
  if (typeof navigator === "undefined") return "default";
  const ua = `${navigator.userAgent} ${navigator.platform}`.toLowerCase();
  return /mac|iphone|ipod|ipad/.test(ua) ? "macos" : "default";
}

/** Look up the per-platform definition for a keybind action. */
export function getKeybindDefinition(
  action: KeybindAction,
  platform: KeybindPlatform = resolveKeybindPlatform(),
): KeybindDefinition {
  return KEYBIND_REGISTRY[platform][action];
}
