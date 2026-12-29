/**
 * The mock's world, and the only mutable thing in `mock/`.
 *
 * Fixtures are not constants. A light's switch has to change what
 * `get_local_outputs` answers next, and a Hue start has to
 * change `get_hue_health` — without that, a whole class of bug (state
 * written on one call and read on another) simply cannot appear, and the mock
 * would train you on an app that has none of it.
 *
 * The world survives a reload through `sessionStorage`. That matters more than
 * it sounds: composing a world by hand — two strips, one bridge, three
 * channels, capture denied — is real work, and losing it to an accidental
 * refresh would make anyone stop composing and go back to presets.
 */

import type {
  FirmwareProfile,
  LedChipType,
  SerialCommandStatusCode,
  WledProtocol,
} from "../src/shared/contracts/device";
import type { CaptureDisplayState } from "../src/shared/contracts/display";
import type { HueAreaPlaceFrom, HueAreaPoint, HueAreaUndoOf } from "../src/shared/contracts/hueAreas";
import type { LightBrand, LightPartKind, LightReason, LightRow, LightSearchState } from "../src/shared/contracts/lights";
import type { LightingModeConfig } from "../src/shared/contracts/mode";
import type { CaptureRecovery, TelemetryQueueHealth } from "../src/shared/contracts/telemetry";
import type { ShellState } from "../src/shared/contracts/shell";
import type { RefusedScheduleEntry } from "../src/shared/contracts/lightSchedule";
import type { MockApps } from "./apps";
import type { ScenarioId } from "./scenarios";

export interface MockSerialPort {
  name: string;
  /** The VID/PID allowlist verdict. A port can enumerate and still be refused. */
  supported: boolean;
  serialNumber?: string;
  vid: number;
  pid: number;
  manufacturer: string | null;
  product: string | null;
  /** What opening this port comes to. A port that
   *  enumerates but refuses to open is a distinct, previously unreachable path. */
  connectOutcome: keyof typeof import("../src/shared/contracts/device").SERIAL_CONNECT_STATUS;
  /** What the firmware advertises at handshake; `null` answers nothing, as an Adalight sketch does.
   *  Disagreeing with the profile chosen is a shipped bug that had no way to be reproduced. */
  firmwareProfile: FirmwareProfile | null;
  chipType: LedChipType;
}

export interface MockWledDevice {
  host: string;
  name: string;
  ledCount: number;
  port: number;
  protocol: WledProtocol;
}

export interface MockHueChannel {
  index: number;
  name: string;
  /** What a save wrote to the bridge. Absent ⇒ the fixture's default position. */
  stored?: { x: number; y: number; z: number | null };
}

export interface MockHueArea {
  id: string;
  name: string;
  channelCount: number;
  lightCount: number;
  roomName: string | null;
  /** Another app already owns the bridge's single entertainment slot. */
  activeStreamer: boolean;
  /** The bridge's `configuration_type`. Absent ⇒ `screen`. */
  kind?: string;
  /** Absent ⇒ the bridge's channels, a light each. */
  lights?: MockHueAreaLight[];
}

export interface MockHueAreaLight {
  serviceId: string;
  points: HueAreaPoint[];
}

/** A lamp that can join an area, with the place it would be guessed at. */
export interface MockHueLamp extends MockHueAreaLight {
  lightId: string;
  name: string;
  archetype: string;
  /** Its Hue room's name, `""` in none. */
  room: string;
  placeFrom: HueAreaPlaceFrom;
}

/** The last change to an area, with what it was before. */
export interface MockHueAreaUndo {
  id: number;
  of: HueAreaUndoOf;
  areaId: string;
  areaName: string;
  before: MockHueArea | null;
  wasChosen: boolean;
}

export interface MockHueBridge {
  id: string;
  ip: string;
  name: string;
}

export interface MockDisplay {
  id: string;
  name: string;
  width: number;
  height: number;
  /** A laptop's own panel. */
  builtIn?: boolean;
}

/** How a light is, for a state the rest of the world cannot produce. */
export type MockLightStanding = Pick<LightRow, "state" | "reason" | "detail">;

/** A light of another brand that is there to be found, as its driver would tell of it. */
export interface MockBrandDevice {
  /** The one it stands under in what is found. */
  id: string;
  brand: LightBrand;
  name: string | null;
  model: string | null;
  /** Empty for one that has none. */
  address: string;
  shape: "point" | "chain" | "surface";
  /** `null`: it cannot say, and the user has to. */
  zones: number | null;
  /** The numbers it can be told to have. */
  counts?: number[];
  hasState?: boolean;
  /** Its lights, where it has several. */
  parts?: string[];
  /** What each of them is, of those it says that of. */
  kinds?: LightPartKind[];
  /** What a press on its button comes to. It is waited for some seconds. */
  button?: "pressed" | "never" | "refused";
  /** Why it cannot be opened. */
  trouble?: LightReason;
}

/** The other brands of the world. */
export interface MockBrands {
  offered: readonly LightBrand[];
  devices: MockBrandDevice[];
  /** Found ones whose button was pressed, until the search ends. */
  paired: string[];
  /** Found ones whose parts are listed, until the search ends. */
  opened: string[];
  /** Added ones, by the id of the light: what its driver says of it. */
  lights: Record<string, { device: string; part: number | null }>;
}

export interface MockWorld {
  scenario: ScenarioId;
  /** Bumped on every scenario change. A response that lands under a different
   *  generation than it was issued under is a stale read; see `dispatch.ts`. */
  generation: number;

  serial: {
    ports: MockSerialPort[];
    connectedPort: string | null;
    /** The ports of the other strips that were switched on beside it. */
    beside?: string[];
    /** The last port that stopped being connected, or failed to connect, and the code its registry
     *  entry says: `PORT_NOT_FOUND` for an unplug, `DISCONNECTED` for a release. Rust keeps such an
     *  entry, and the app tells an unplug from a release by it. */
    idleEntry?: { portName: string; code: SerialCommandStatusCode } | null;
    /** With a strip and a WLED device both connected, the one connected first: Rust drives the
     *  earliest connected output. Unset reads as the strip. */
    connectedFirst?: "serial" | "wled";
    /** Which health step fails, or `null` for a clean pass. */
    healthFailsAt: string | null;
    /** Whether the strip says its name when a check listens at a speed. Unset: it stays silent. */
    answersSpeed?: boolean;
  };
  wled: {
    devices: MockWledDevice[];
    connectedHost: string | null;
    /** Hosts that turn up in a search and do not answer when they are added. */
    silent?: string[];
  };
  hue: {
    bridges: MockHueBridge[];
    /** Which bridge the app is working with. `null` means none selected. */
    selectedBridgeId: string | null;
    /** `null` means never paired; a string means an application key exists. */
    appKey: string | null;
    reachable: boolean;
    /** `false` reproduces the expired-key case, which used to read as an empty area. */
    credentialValid: boolean;
    areas: MockHueArea[];
    selectedAreaId: string | null;
    channels: MockHueChannel[];
    /** Every lamp the bridge has, for a world whose areas can be edited. Absent ⇒ one for each channel. */
    lamps?: MockHueLamp[];
    /** Hue rooms whose lights all cannot be in an area. */
    roomsWithout?: string[];
    areaUndo?: MockHueAreaUndo | null;
    /** How many changes were made to areas, which numbers the next. */
    areaUndoCount?: number;
    streaming: boolean;
    /** Counts down on each pairing poll, reproducing the link-button wait. */
    linkButtonPressesRemaining: number;
    /** `false` makes telemetry report `hue: null` — a third state beyond
     *  streaming and idle, meaning Hue was never active this session. */
    everActive: boolean;
    /**
     * A Hue stop ran and nothing has started since. Rust's runtime then
     * sits Idle / `HUE_STREAM_STOPPED` whatever the bridge does — the stop
     * cancelled the retry — so no fault is reported until the next start.
     * Absent from a world saved before the field existed, which reads as false.
     */
    stopped: boolean;
    totalReconnects: number;
    /** Drives the `HUE_STREAM_NOT_READY_ACTIVE_STREAMER` readiness sentinel. */
    activeStreamerElsewhere: boolean;
    /**
     * Epoch ms at which that streamer lets go by itself, the way the bridge
     * drops a session an unclean exit left behind; `null` holds it until the
     * toggle clears. Read lazily, so a reload does not restart the clock.
     */
    activeStreamerReleasesAt: number | null;
  };
  displays: MockDisplay[];
  /** Raised with every change of the displays or of the choice. Absent from a world saved before it
   *  existed, which reads as the first one. */
  displaysRevision?: number;
  /** Forces what the snapshot says about the choice, for the states a list alone cannot produce. */
  captureDisplayState?: CaptureDisplayState;
  capture: { permissionGranted: boolean };
  lighting: { mode: LightingModeConfig };
  /** Light id → what the list says of it, whatever the world would make of it. */
  lightsSay?: Record<string, MockLightStanding>;
  /** Absent, this build offers no other brand, as the shipped one. */
  brands?: MockBrands;
  /** The search on the add page. Absent, none runs. */
  lightSearch?: LightSearchState;
  /** Hosts a typed address found, listed until the search ends. */
  foundAt?: string[];
  /** What a search comes to instead of answers. */
  searchComesTo?: "unsupported" | "failed";
  /** The apps open now and whose light is on. Absent, none is. */
  apps?: MockApps;
  /** The entry of the schedule that ran last and did not do what it says. */
  scheduleRefused?: RefusedScheduleEntry;
  /** The lights a running test named; it lights these and no other. */
  testLights?: string[] | null;
  /**
   * Driven directly so the signal readout's own states are reachable: healthy,
   * degraded, stalled, and the absent-versus-zero distinction the readout once
   * got wrong in a Hue-only session.
   */
  telemetry: {
    captureFps: number;
    sendFps: number;
    queueHealth: TelemetryQueueHealth;
    frameLatencyMs: number;
    linkConstrained: boolean;
    linkMaxFps: number;
    lastCaptureErrorCode: string | null;
    lastCaptureErrorAtSecs: number | null;
    captureTargetFps: number;
    lastOutputErrorCode: string | null;
    lastOutputErrorAtSecs: number | null;
    workerStopped: boolean;
    captureRecovery?: CaptureRecovery | null;
    pictureBlack?: boolean;
  };
  /** Every shell-state write fails, reproducing the persist banners. */
  persistFails: boolean;
  /** `isUnread` of the shell-state snapshot. */
  settingsUnread: boolean;
  /**
   * Command → the status code it should answer with, overriding the fixture's
   * own verdict. This is what a real failure looks like here: a coded status
   * inside a well-formed response, not a rejected promise.
   */
  forcedCodes: Record<string, string>;
  /**
   * Commands forced to reject outright. Kept separate and deliberately small:
   * the IPC layer itself failing, or a Rust panic, is a genuinely different
   * path from a coded failure and the app handles the two differently.
   */
  forcedThrows: string[];
  /** Added to every fixture's delay, to make loading states and races visible. */
  extraLatencyMs: number;
  /**
   * Surfaces that are not device state but decide what the app shows.
   * `viewport` is not a `ShellState` field at all: `resizeToMode` ends in a
   * window call the mock answers with `null`, so compact renders at whatever
   * width the browser tab happens to be and looks roomier than it is. Clamping
   * the root is the only way the 320 px layout is honestly reachable here.
   */
  shell: {
    viewport: "free" | "compact" | "compact-min" | "full" | "full-min";
    notificationPermission: "granted" | "denied" | "prompt";
    autostartEnabled: boolean;
  };
  /**
   * What `shell-state.json` holds at boot.
   *
   * `Partial<ShellState>`, not `Record<string, unknown>`. The loose type let
   * `lastHueBridge` be written as `{ internalipaddress }` — the Hue *discovery
   * endpoint's* field name — while `HueBridgeSummary` declares `ip`, so
   * `toHueStartConfig` returned null and every scenario built on `furnished`
   * rendered Hue as "Not configured" while the stream ran. A
   * comment in `handlers/hue.ts` warns about that exact confusion; the comment
   * did not stop it, and the type does.
   *
   * `Partial` because a scenario is allowed to omit a field — that is how a
   * first run is expressed.
   */
  shellState: Partial<ShellState>;
}

const STORAGE_KEY = "lumasync.mock.world";

let world: MockWorld;
const listeners = new Set<() => void>();

function persist(): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(world));
  } catch {
    // A full or disabled sessionStorage is not worth failing the mock over.
  }
}

export function restoreWorld(): MockWorld | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw === null ? null : (JSON.parse(raw) as MockWorld);
  } catch {
    return null;
  }
}

export function clearStoredWorld(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Same.
  }
}

export function getWorld(): MockWorld {
  return world;
}

/** Replaces the world wholesale — a scenario change. Bumps the generation. */
export function setWorld(next: MockWorld, options?: { keepGeneration?: boolean }): void {
  const generation =
    options?.keepGeneration === true ? next.generation : (world?.generation ?? 0) + 1;
  world = { ...next, generation };
  persist();
  notify();
}

/**
 * A narrow edit — one strip removed, one toggle flipped. Does **not** bump the
 * generation: a hand edit is not a new scenario, and treating it as one would
 * fire the stale-response warning on every click.
 *
 * The draft is a deep copy and replaces the world by identity. Mutating in
 * place leaves `getWorld()` returning the same reference, and the panel's
 * `useSyncExternalStore` then bails out of the re-render — the edit lands in
 * the fixtures but the panel keeps showing the old count, which reads as a
 * dead button.
 */
export function mutate(apply: (draft: MockWorld) => void): void {
  const draft = structuredClone(world);
  apply(draft);
  world = draft;
  persist();
  notify();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  for (const listener of listeners) listener();
}
