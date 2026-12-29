/**
 * The IPC command map: for every Tauri command the contracts declare, what it
 * is called with and what it resolves to. The one table `invokeCommand`, the
 * dev mock and the test helpers are all typed from — so a command name typo,
 * a payload key the handler never reads, or a fixture of the wrong shape is a
 * compile error instead of an empty panel.
 *
 * `args` is the object handed to `invoke()`: its top-level keys are the Rust
 * handler's parameter names (Tauri matches them by name, camelCased). `never`
 * marks a command that takes none. `result` is the resolved value; a command
 * that rejects does so with `Err(String)`, read by `parseCommandError`.
 *
 * Keys are spelled as literals rather than computed from the `*_COMMANDS` maps
 * so this module stays type-only. The guards at the bottom close the loop in
 * both directions against those maps, which `verify:shell-contracts` in turn
 * pins against `generate_handler!`.
 *
 * Type-only on purpose: `scripts/verify/window-grants.mjs` reads every
 * `*_COMMANDS.X` a window's live code references, and a runtime import of this
 * table would make every window look like it invokes every command.
 */

import type { APP_LIGHT_COMMANDS, AppLightsHold, AppLightsSnapshot, OpenAppList } from "./appLight";
import type { LIGHT_SCHEDULE_COMMANDS, LightScheduleSnapshot } from "./lightSchedule";
import type {
  CAPTURE_COMMANDS,
  ScreenCapturePermissionResult,
  ScreenCaptureSettingsResult,
} from "./capture";
import type {
  DEVICE_COMMANDS,
  HealthCheckResult,
  LocalOutputsSnapshot,
  SerialBaud,
  SerialPortListResponse,
  UsbBoard,
} from "./device";
import type {
  ChooseCaptureDisplayResult,
  DISPLAY_COMMANDS,
  DISPLAY_OVERLAY_COMMANDS,
  DisplayId,
  DisplaySnapshot,
  DisplayOverlayCommandResult,
  OverlayPreviewPayload,
} from "./display";
import type {
  HUE_COMMANDS,
  HUE_DEBUG_COMMANDS,
  HueAreaChannelListResponse,
  HueChannelWritebackStatus,
  HueCredentialMigrationResponse,
  HueDebugCommandCode,
  HueDiscoveryResponse,
  HueEntertainmentAreaListResponse,
  HueForgetStatus,
  HueIdentifyStatus,
  HueLightNamesResponse,
  HuePairBridgeResponse,
  HueStreamReadinessResponse,
  HueValidateCredentialsResponse,
  HueVerifyBridgeIpResponse,
} from "./hue";
import type {
  AllowHueAreaStatusCode,
  CreateHueAreaStatusCode,
  DeleteHueAreaStatusCode,
  HUE_AREA_COMMANDS,
  HueAreaChange,
  HueAreaChangeResult,
  HueAreaDraft,
  HueAreaReadResult,
  SaveHueAreaStatusCode,
  UndoHueAreaStatusCode,
} from "./hueAreas";
import type { HUE_HEALTH_COMMANDS, HueHealthSnapshot, HueHealthWatch } from "./hueHealth";
import type {
  ApplyOutputsRequest,
  ApplyOutputsResult,
  LIGHTING_RUNTIME_COMMANDS,
  LightingRuntimeSnapshot,
  LightingTuning,
  OutsideRequest,
  RetuneLightingResult,
} from "./lightingRuntime";
import type {
  AddLightStatusCode,
  BlinkLightStatusCode,
  FirewallSettingsStatusCode,
  FindLightResult,
  ForgetLightStatusCode,
  LIGHTS_COMMANDS,
  LightChange,
  LightCommandResult,
  LightDeviceResult,
  LightId,
  LightsSnapshot,
  LightBrand,
  LightBrandOffer,
  LightReportResult,
  LightSeen,
  PairLightStatusCode,
  LightSettings,
  ReplaceLightStatusCode,
  RetryLightStatusCode,
  UpdateLightStatusCode,
  UsbLightBrand,
} from "./lights";
import type { NotificationPayload, NotificationResult, PLATFORM_COMMANDS } from "./platform";
import type { LED_TEST_COMMANDS, LedTestPatternResult, StartLedTestPatternPayload } from "./ledTest";
import type { LIGHT_AREA_COMMANDS, ReadLightAreasArgs, ReadLightAreasResult } from "./lightAreas";
import type {
  FoundStrip,
  LampColoursChannel,
  LightOnScreenStripStatusCode,
  ON_SCREEN_COMMANDS,
  OnScreenResult,
  OnScreenSession,
  OpenOnScreenPayload,
  SetOnScreenDelayPayload,
  SetOnScreenLookPayload,
  SetOnScreenLookStatusCode,
  SubscribeOnScreenColorsStatusCode,
  TestScene,
} from "./onScreen";
import type {
  ROOM_LIGHTS_COMMANDS,
  RoomLightsSubscribeResult,
  RoomLightsUnsubscribeResult,
  SubscribeRoomLightsArgs,
} from "./roomLights";
import type {
  HueChannelPlacement,
  ROOM_MAP_COMMANDS,
} from "./roomMap";
import type {
  LaunchContext,
  MainWindowVisibility,
  SHELL_COMMANDS,
  ShellStatePatchRequest,
  ShellStateReplaceRequest,
  ShellStateSnapshot,
  ShellStateWriteResult,
  TrayLabels,
  TrayScene,
  BesideAnswer,
} from "./shell";
import type { CommandStatusOf } from "./status";
import type { FullTelemetrySnapshot, RuntimeTelemetryHistory } from "./telemetry";
import type { UPDATER_COMMANDS, UpdateCheckResponse, UpdateInstallResponse } from "./updater";

interface Command<TArgs, TResult> {
  args: TArgs;
  result: TResult;
}

/** A command whose Rust handler takes no frontend argument. */
type NoArgs<TResult> = Command<never, TResult>;

/** The flat credential triple most Hue bridge reads take. */
interface HueAreaArgs {
  bridgeIp: string;
  username: string;
  areaId: string;
}

export interface CommandMap {
  // --- capture ------------------------------------------------------------
  get_screen_capture_permission: NoArgs<ScreenCapturePermissionResult>;
  open_screen_capture_settings: NoArgs<ScreenCaptureSettingsResult>;

  // --- device: serial -----------------------------------------------------
  list_serial_ports: NoArgs<SerialPortListResponse>;
  /** Without `baudRate`, the four steps at the default speed. With one it listens for the board at that
   *  speed instead of asking it for a handshake. */
  run_serial_health_check: Command<{ portName: string; baudRate?: SerialBaud }, HealthCheckResult>;
  get_local_outputs: NoArgs<LocalOutputsSnapshot>;

  /** The wire DTO; `telemetryApi` normalises it on the way through. */
  get_runtime_telemetry: NoArgs<FullTelemetrySnapshot>;
  get_runtime_telemetry_history: NoArgs<RuntimeTelemetryHistory>;

  // --- display overlay ----------------------------------------------------
  get_displays: NoArgs<DisplaySnapshot>;
  choose_capture_display: Command<{ displayId: DisplayId | null }, ChooseCaptureDisplayResult>;
  open_display_overlay: Command<
    { displayId: DisplayId; preview?: OverlayPreviewPayload },
    DisplayOverlayCommandResult
  >;
  close_display_overlay: Command<{ displayId: DisplayId }, DisplayOverlayCommandResult>;
  update_display_overlay_preview: Command<{ preview: OverlayPreviewPayload }, DisplayOverlayCommandResult>;

  // --- hue: onboarding ----------------------------------------------------
  discover_hue_bridges: Command<{ localOnly?: boolean }, HueDiscoveryResponse>;
  verify_hue_bridge_ip: Command<{ bridgeIp: string }, HueVerifyBridgeIpResponse>;
  pair_hue_bridge: Command<{ bridgeIp: string }, HuePairBridgeResponse>;
  validate_hue_credentials: Command<
    { bridgeIp: string; username: string; clientKey?: string },
    HueValidateCredentialsResponse
  >;
  list_hue_entertainment_areas: Command<
    { bridgeIp: string; username: string },
    HueEntertainmentAreaListResponse
  >;
  check_hue_stream_readiness: Command<HueAreaArgs, HueStreamReadinessResponse>;
  get_hue_area_channels: Command<HueAreaArgs, HueAreaChannelListResponse>;
  migrate_hue_credentials: Command<{ username: string; clientKey: string }, HueCredentialMigrationResponse>;
  forget_hue_bridge: Command<{ bridgeId: string }, HueForgetStatus>;
  get_hue_light_names: Command<
    { bridgeIp: string; username: string; lightIds: string[] },
    HueLightNamesResponse
  >;
  identify_hue_lights: Command<
    { bridgeIp: string; username: string; lightIds: string[] },
    HueIdentifyStatus
  >;

  // --- hue: areas ---------------------------------------------------------
  /** Without an area: what a new one can be made of. */
  read_hue_area: Command<{ bridgeIp: string; username: string; areaId: string | null }, HueAreaReadResult>;
  create_hue_area: Command<
    { bridgeIp: string; username: string; draft: HueAreaDraft; seenAreaIds: string[] },
    HueAreaChangeResult<CreateHueAreaStatusCode>
  >;
  save_hue_area: Command<
    HueAreaArgs & { revision: string; change: HueAreaChange },
    HueAreaChangeResult<SaveHueAreaStatusCode>
  >;
  delete_hue_area: Command<HueAreaArgs & { revision: string }, HueAreaChangeResult<DeleteHueAreaStatusCode>>;
  undo_hue_area_change: Command<
    { bridgeIp: string; username: string; undoId: number },
    HueAreaChangeResult<UndoHueAreaStatusCode>
  >;
  allow_hue_area_change: Command<{ areaId: string }, CommandStatusOf<AllowHueAreaStatusCode>>;

  // --- hue: runtime -------------------------------------------------------
  /** Flat args — `save_load.rs` takes four positional params, not an envelope. */
  update_hue_channel_positions: Command<
    HueAreaArgs & { channels: HueChannelPlacement[] },
    HueChannelWritebackStatus
  >;
  /** Debug builds only; never invoked from `src/`. */
  simulate_hue_fault: NoArgs<CommandStatusOf<HueDebugCommandCode>>;

  // --- hue: health monitor ------------------------------------------------
  get_hue_health: NoArgs<HueHealthSnapshot>;
  watch_hue_health: Command<{ watch: HueHealthWatch }, HueHealthSnapshot>;
  retry_hue_health: NoArgs<HueHealthSnapshot>;

  // --- hue: zone authoring (room map) -------------------------------------
  /** Resolves to the destination path. */
  copy_background_image: Command<{ srcPath: string }, string>;

  // --- lighting transaction -----------------------------------------------
  /** `unlessAway`: refused while the user is away and the lights are dark for it (`OUTPUTS_REFUSED`).
   *  For a start the window makes a while after the press. */
  apply_outputs: Command<{ request: ApplyOutputsRequest; unlessAway?: boolean }, ApplyOutputsResult>;
  set_lights_from_outside: Command<{ request: OutsideRequest }, ApplyOutputsResult>;
  retune_lighting: Command<{ tuning: LightingTuning }, RetuneLightingResult>;
  get_lighting_runtime: NoArgs<LightingRuntimeSnapshot>;

  // --- lights by id -------------------------------------------------------
  get_lights: NoArgs<LightsSnapshot>;
  start_light_search: NoArgs<LightsSnapshot>;
  stop_light_search: NoArgs<LightsSnapshot>;
  find_light_at: Command<{ address: string; brand?: LightBrand; settings?: LightSettings }, FindLightResult>;
  /** `brand`: the user's word for a USB device. Without it, what the controller answers, else Adalight.
   *  `allowBoard`: the unknown board at the port the user said yes to. With another one there by now nothing is opened. */
  add_light: Command<
    { foundId: string; brand?: LightBrand; settings?: LightSettings; allowBoard?: UsbBoard },
    LightDeviceResult<AddLightStatusCode>
  >;
  /** `brand`: which framing its new controller has; one that says nothing keeps what the light has or had. `allowBoard`
   *  as in `add_light`. */
  replace_light: Command<
    { id: LightId; foundId: string; brand?: UsbLightBrand; allowBoard?: UsbBoard },
    LightDeviceResult<ReplaceLightStatusCode>
  >;
  get_light_brands: NoArgs<LightBrandOffer[]>;
  pair_light: Command<{ foundId: string } | { id: LightId }, LightCommandResult<PairLightStatusCode>>;
  stop_pairing: NoArgs<LightsSnapshot>;
  report_light: Command<{ id: LightId; seen: LightSeen }, LightReportResult>;
  update_light: Command<{ id: LightId; change: LightChange }, LightCommandResult<UpdateLightStatusCode>>;
  blink_light: Command<{ id: LightId }, LightCommandResult<BlinkLightStatusCode>>;
  blink_found: Command<{ foundId: string }, LightCommandResult<BlinkLightStatusCode>>;
  open_firewall_settings: NoArgs<LightCommandResult<FirewallSettingsStatusCode>>;
  retry_light: Command<{ id: LightId }, LightCommandResult<RetryLightStatusCode>>;
  forget_light: Command<{ id: LightId }, LightCommandResult<ForgetLightStatusCode>>;

  // --- the light of an app ------------------------------------------------
  hold_app_lights: Command<{ held: boolean; reason: AppLightsHold }, null>;
  list_open_apps: NoArgs<OpenAppList>;
  get_app_lights: NoArgs<AppLightsSnapshot>;

  // --- the schedule of the lights -----------------------------------------
  get_light_schedule: NoArgs<LightScheduleSnapshot>;

  // --- platform -----------------------------------------------------------
  show_notification: Command<{ payload: NotificationPayload }, NotificationResult>;
  request_notification_permission: NoArgs<NotificationResult>;
  open_log_dir: NoArgs<null>;

  // --- LED tests ----------------------------------------------------------
  start_led_test_pattern: Command<{ payload: StartLedTestPatternPayload }, LedTestPatternResult>;
  stop_led_test_pattern: NoArgs<LedTestPatternResult>;

  // --- on the real screen -------------------------------------------------
  open_on_screen: Command<{ payload: OpenOnScreenPayload }, OnScreenResult>;
  /** `found` ends the setup of a strip with what it came to. */
  close_on_screen: Command<{ found?: FoundStrip }, OnScreenResult>;
  light_on_screen_strip: Command<{ from: number; to: number }, CommandStatusOf<LightOnScreenStripStatusCode>>;
  get_on_screen: NoArgs<OnScreenSession>;
  touch_on_screen: NoArgs<null>;
  set_on_screen_look: Command<{ payload: SetOnScreenLookPayload }, CommandStatusOf<SetOnScreenLookStatusCode>>;
  set_on_screen_delay: Command<{ payload: SetOnScreenDelayPayload }, CommandStatusOf<SetOnScreenLookStatusCode>>;
  set_on_screen_picture: Command<{ scene: TestScene | null }, OnScreenResult>;
  subscribe_on_screen_colors: Command<{ onFrame: LampColoursChannel }, CommandStatusOf<SubscribeOnScreenColorsStatusCode>>;

  // --- the 3D room's own colours --------------------------------------------
  subscribe_room_lights: Command<SubscribeRoomLightsArgs, RoomLightsSubscribeResult>;
  unsubscribe_room_lights: Command<{ subscription: number }, RoomLightsUnsubscribeResult>;

  read_light_areas: Command<ReadLightAreasArgs, ReadLightAreasResult>;

  // --- shell --------------------------------------------------------------
  update_tray_labels: Command<{ labels: TrayLabels }, null>;
  update_tray_scenes: Command<{ scenes: TrayScene[] }, null>;
  answer_beside: Command<{ turn: number; answer: BesideAnswer }, boolean>;
  leave_beside: NoArgs<boolean>;
  get_launch_context: NoArgs<LaunchContext>;
  get_main_window_visibility: NoArgs<MainWindowVisibility>;
  start_window_drag: NoArgs<null>;
  get_shell_state: NoArgs<ShellStateSnapshot>;
  patch_shell_state: Command<{ patch: ShellStatePatchRequest }, ShellStateWriteResult>;
  replace_shell_state: Command<{ request: ShellStateReplaceRequest }, ShellStateWriteResult>;

  // --- updater ------------------------------------------------------------
  check_for_update: NoArgs<UpdateCheckResponse>;
  download_and_install_update: NoArgs<UpdateInstallResponse>;
}

/** Every command the map types. Equal to {@link ContractCommandName}, both ways. */
export type CommandName = keyof CommandMap;

/** The object `invoke()` sends, or `never` for a command that takes none. */
export type CommandArgs<K extends CommandName> = CommandMap[K]["args"];

/** What the command resolves to. */
export type CommandResult<K extends CommandName> = CommandMap[K]["result"];

/** `invokeCommand`'s argument list after the name: nothing for a no-arg
 * command, exactly one args object otherwise. */
export type CommandArgsTuple<K extends CommandName> = [CommandArgs<K>] extends [never]
  ? []
  : [args: CommandArgs<K>];

/** The typed `invoke()`. The one injectable transport every `*Api.ts` bridge
 * takes, so a test's mock is checked against the same table. */
export type CommandInvoker = <K extends CommandName>(
  command: K,
  ...args: CommandArgsTuple<K>
) => Promise<CommandResult<K>>;

// ---------------------------------------------------------------------------
// The guard — the map covers exactly the declared commands.
// ---------------------------------------------------------------------------

type ValuesOf<T> = T[keyof T];

/** Every command name the `*_COMMANDS` maps declare. */
export type ContractCommandName =
  | ValuesOf<typeof APP_LIGHT_COMMANDS>
  | ValuesOf<typeof CAPTURE_COMMANDS>
  | ValuesOf<typeof DEVICE_COMMANDS>
  | ValuesOf<typeof DISPLAY_COMMANDS>
  | ValuesOf<typeof DISPLAY_OVERLAY_COMMANDS>
  | ValuesOf<typeof HUE_COMMANDS>
  | ValuesOf<typeof HUE_AREA_COMMANDS>
  | ValuesOf<typeof HUE_DEBUG_COMMANDS>
  | ValuesOf<typeof HUE_HEALTH_COMMANDS>
  | ValuesOf<typeof LIGHTING_RUNTIME_COMMANDS>
  | ValuesOf<typeof LIGHT_AREA_COMMANDS>
  | ValuesOf<typeof LIGHT_SCHEDULE_COMMANDS>
  | ValuesOf<typeof LIGHTS_COMMANDS>
  | ValuesOf<typeof PLATFORM_COMMANDS>
  | ValuesOf<typeof LED_TEST_COMMANDS>
  | ValuesOf<typeof ON_SCREEN_COMMANDS>
  | ValuesOf<typeof ROOM_LIGHTS_COMMANDS>
  | ValuesOf<typeof ROOM_MAP_COMMANDS>
  | ValuesOf<typeof SHELL_COMMANDS>
  | ValuesOf<typeof UPDATER_COMMANDS>;

type ExpectNone<T extends never> = T;

// If either line errors, the literal it names is the command to add or remove.
// Exported only so `noUnusedLocals` keeps them; nothing imports them.
export type EveryContractCommandIsMapped = ExpectNone<Exclude<ContractCommandName, CommandName>>;
export type EveryMappedCommandIsDeclared = ExpectNone<Exclude<CommandName, ContractCommandName>>;
