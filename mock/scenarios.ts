/**
 * The scenario catalogue.
 *
 * Every entry past the first two exists because the real app once got that
 * state wrong. They are read out of `CHANGELOG.md`'s Fixed section rather than
 * imagined: the Hue channel panel that vanished when an area had no lights, the
 * bridge that emptied the list when it went unreachable, the expired key that
 * reported an empty area, the Hue-only session whose signal readout showed
 * zeros. An empty state and a failed state look identical from the outside and
 * that is precisely why both need to be one click away.
 */

import type { LedCalibrationConfig } from "../src/shared/contracts/calibration";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "../src/shared/contracts/roomMap";
import { SHELL_STATE_SCHEMA_VERSION } from "../src/shared/contracts/shell";
import type { LedStrip } from "../src/shared/contracts/strips";
import { readStoredScenes } from "../src/features/scenes/model/sceneLibrary";
import type { OpenApp, StoredAppRule } from "../src/shared/contracts/appLight";
import type { StoredScheduleEntry } from "../src/shared/contracts/lightSchedule";
import type { StoredScene } from "../src/shared/contracts/scenes";
import { NO_APPS } from "./apps";
import { OFFERED } from "./brandLights";
import { areaOf, counted, FULL_HALL, GRADIENT_LAMPS, HOUSEHOLD } from "./hueAreas";
import { STRUCTURE_LAMP } from "../src/shared/contracts/roomMap";
import { furnishedOnly, ROOM_MAP_PRESETS } from "./roomMaps";
import type { MockBrands, MockDisplay, MockHueArea, MockHueLamp, MockLightStanding, MockWorld } from "./state";

export const SCENARIO_IDS = [
  "first-launch",
  "first-launch-hue",
  "empty",
  "furnished",
  "usb-only",
  "hue-only",
  "hue-no-area",
  "hue-one-area",
  "hue-areas",
  "hue-gradient-lamps",
  "hue-area-empty",
  "hue-unreachable",
  "hue-key-expired",
  "hue-link-button",
  "hue-busy-at-boot",
  "usb-hue-busy-at-boot",
  "usb-first-connect",
  "usb-unsupported-only",
  "capture-denied",
  "persist-failing",
  "settings-unread",
  "one-strip",
  "two-strips",
  "strip-did-not-start",
  "three-lights",
  "light-off",
  "all-off",
  "usb-and-wled",
  "later-lights",
  "later-lights-alone",
  "brands-found",
  "brands-added",
  "brands-in-room",
  "desk-devices",
  "old-headset",
  "room-strips",
  "room-two-lights",
  "room-many-lights",
  "long-strip",
  "twelve-lights",
  "three-strips",
  "second-strip-found",
  "same-strip-asked",
  "port-busy",
  "nothing-found",
  "apps",
  "apps-in-trouble",
  "apps-unsupported",
  "schedule",
] as const;

export type ScenarioId = (typeof SCENARIO_IDS)[number];

export interface Scenario {
  id: ScenarioId;
  label: string;
  /** One line, shown under the label in the picker. Says what is being reproduced. */
  summary: string;
  build: () => MockWorld;
}

export const DISPLAYS: MockDisplay[] = [
  { id: "display-1", name: "Built-in Retina Display", width: 3600, height: 2338, builtIn: true },
  { id: "display-2", name: "DELL U2723QE", width: 2560, height: 1440 },
];

/** Everything off. Each scenario below turns on only what it needs. */
function base(): MockWorld {
  return {
    scenario: "empty",
    generation: 0,
    serial: { ports: [], connectedPort: null, healthFailsAt: null },
    wled: { devices: [], connectedHost: null },
    hue: {
      bridges: [],
      selectedBridgeId: null,
      appKey: null,
      reachable: true,
      credentialValid: true,
      areas: [],
      selectedAreaId: null,
      channels: [],
      streaming: false,
      linkButtonPressesRemaining: 0,
      everActive: false,
      stopped: false,
      totalReconnects: 0,
      activeStreamerElsewhere: false,
      activeStreamerReleasesAt: null,
    },
    displays: DISPLAYS,
    capture: { permissionGranted: true },
    lighting: { mode: { kind: "off" } },
    telemetry: {
      captureFps: 0,
      sendFps: 0,
      queueHealth: "healthy",
      frameLatencyMs: 0,
      linkConstrained: false,
      linkMaxFps: 0,
      lastCaptureErrorCode: null,
      lastCaptureErrorAtSecs: null,
      captureTargetFps: 0,
      lastOutputErrorCode: null,
      lastOutputErrorAtSecs: null,
      workerStopped: false,
    },
    persistFails: false,
    settingsUnread: false,
    forcedCodes: {},
    forcedThrows: [],
    extraLatencyMs: 0,
    shell: { viewport: "free", notificationPermission: "granted", autostartEnabled: false },
    // The version the app is actually on. Shipping an older one made every
    // boot run the 3→4→5→6 migrations, so the state the app saw was never the
    // state this fixture declares — and nothing said so.
    shellState: { schemaVersion: SHELL_STATE_SCHEMA_VERSION, uiMode: "full", trayHintShown: true },
  };
}

export const FURNISHED_LAYOUT: LedCalibrationConfig = {
  templateId: null,
  counts: { top: 60, right: 22, bottom: 60, left: 22 },
  bottomMissing: 0,
  cornerOwnership: "horizontal",
  visualPreset: "subtle",
  startAnchor: "top-start",
  direction: "cw",
  totalLeds: 164,
};

/** 180 LEDs shared out over a 16:9 screen. */
const LONG_LAYOUT: LedCalibrationConfig = { ...FURNISHED_LAYOUT, counts: { top: 58, right: 32, bottom: 58, left: 32 }, startAnchor: "bottom-start", totalLeds: 180 };

const PORTS: MockWorld["serial"]["ports"] = [
  {
    name: "/dev/cu.usbserial-1420",
    supported: true,
    vid: 0x1a86,
    pid: 0x7523,
    manufacturer: "wch.cn",
    product: "CH340 USB Serial",
    connectOutcome: "OK",
    firmwareProfile: "lumasync-v1",
    chipType: "ws2812b-grb",
  },
  {
    name: "/dev/cu.debug-console",
    supported: false,
    vid: 0x0000,
    pid: 0x0000,
    manufacturer: null,
    product: null,
    connectOutcome: "FAILED",
    firmwareProfile: "lumasync-v1",
    chipType: "ws2812b-grb",
  },
  // What every Mac enumerates. It fails the allowlist, so Devices → USB must
  // list it under "Other serial ports" and never offer to connect it.
  {
    name: "/dev/cu.Bluetooth-Incoming-Port",
    supported: false,
    vid: 0x0000,
    pid: 0x0000,
    manufacturer: null,
    product: null,
    connectOutcome: "FAILED",
    firmwareProfile: "lumasync-v1",
    chipType: "ws2812b-grb",
  },
];

/** A board with USB of its own, which is on no list of adapters. */
const UNKNOWN_BOARD: MockWorld["serial"]["ports"][number] = {
  name: "/dev/cu.usbmodem1101",
  supported: false,
  vid: 0x303a,
  pid: 0x4001,
  manufacturer: "Espressif",
  product: "ESP32-S3",
  serialNumber: "7C:DF:A1:00:11:22",
  connectOutcome: "OK",
  firmwareProfile: "adalight",
  chipType: "ws2812b-grb",
};

const UNSUPPORTED_PORTS = [...PORTS.filter((port) => !port.supported), UNKNOWN_BOARD];

const BRIDGE = { id: "bridge-c8a76249", ip: "192.168.1.180", name: "Hue Bridge" };

const AREAS: MockWorld["hue"]["areas"] = [
  { id: "area-living", name: "Living room", channelCount: 4, lightCount: 4, roomName: "Living room", activeStreamer: false },
  { id: "area-desk", name: "Desk", channelCount: 2, lightCount: 2, roomName: "Study", activeStreamer: false },
];

const CHANNELS = [
  { index: 0, name: "Left strip" },
  { index: 1, name: "Right strip" },
  { index: 2, name: "Ceiling" },
  { index: 3, name: "Lamp" },
];

function furnished(): MockWorld {
  const w = base();
  w.serial = { ports: PORTS, connectedPort: PORTS[0].name, healthFailsAt: null };
  w.wled = {
    devices: [
      { host: "192.168.1.42", name: "WLED Panel", ledCount: 120, port: 4048, protocol: "ddp" },
      // Not added: the add page's browse offers it.
      { host: "192.168.1.57", name: "Shelf", ledCount: 60, port: 4048, protocol: "ddp" },
    ],
    connectedHost: null,
  };
  w.hue = {
    bridges: [BRIDGE],
    selectedBridgeId: BRIDGE.id,
    appKey: "mock-application-key",
    reachable: true,
    credentialValid: true,
    areas: AREAS,
    selectedAreaId: AREAS[0].id,
    channels: CHANNELS,
    streaming: true,
    linkButtonPressesRemaining: 0,
    everActive: true,
    stopped: false,
    totalReconnects: 0,
    activeStreamerElsewhere: false,
    activeStreamerReleasesAt: null,
  };
  w.lighting = { mode: { kind: "ambilight" } };
  w.telemetry = {
    captureFps: 29.6,
    sendFps: 29.4,
    queueHealth: "healthy",
    frameLatencyMs: 4.2,
    linkConstrained: false,
    linkMaxFps: 74,
    lastCaptureErrorCode: null,
    lastCaptureErrorAtSecs: null,
    captureTargetFps: 30.3,
    lastOutputErrorCode: null,
    lastOutputErrorAtSecs: null,
    workerStopped: false,
  };
  w.shellState = {
    ...w.shellState,
    // The USB strip drives; the WLED panel is a second strip that is off, so the launch left it alone — what
    // a file holding both a port and a WLED device migrates to.
    ledStrips: [
      {
        id: "strip-1",
        enabled: true,
        transport: { kind: "serial", portName: PORTS[0].name },
        hardware: {},
        // Without a layout the Lights screen opens on "calibration required"
        // and every LED count reads zero, so a furnished world needs one.
        layout: FURNISHED_LAYOUT,
      },
      {
        id: "strip-2",
        enabled: false,
        transport: { kind: "wled", sink: { ip: "192.168.1.42", port: 4048, ledCount: 120, protocol: "ddp" } },
        hardware: {},
        layout: FURNISHED_LAYOUT,
      },
    ],
    lastOutputTargets: ["usb", "hue"],
    lastHueBridge: { id: BRIDGE.id, ip: BRIDGE.ip, name: BRIDGE.name },
    lastHueAreaId: AREAS[0].id,
    hueAppKey: "mock-application-key",
    hueClientKey: "6d6f636b636c69656e746b6579303030",
    hueCredentialStatus: "valid",
    credentialStorageBackend: "keychain",
    lightingMode: { kind: "ambilight" },
  };
  return w;
}

const usbPort = (name: string): MockWorld["serial"]["ports"][number] => ({ ...PORTS[0], name });

function usbStrip(id: string, portName: string, name?: string): LedStrip {
  return {
    id,
    ...(name ? { name } : {}),
    enabled: true,
    transport: { kind: "serial", portName },
    hardware: {},
    layout: FURNISHED_LAYOUT,
  };
}

function wledStrip(id: string, ip: string, name?: string): LedStrip {
  const sink = { ip, port: 4048, ledCount: 120, protocol: "ddp" } as const;
  return { ...usbStrip(id, "", name), transport: { kind: "wled", sink } };
}

/** Ambilight on these strips. The mock holds one port open; the others say what `lightsSay` has them say. */
function strips(ledStrips: LedStrip[], lightsSay: Record<string, MockLightStanding> = {}): MockWorld {
  const w = base();
  const names = ledStrips.flatMap(({ transport }) => (transport?.kind === "serial" ? [transport.portName] : []));
  w.serial = { ports: names.map(usbPort), connectedPort: names[0] ?? null, healthFailsAt: null };
  w.lighting = { mode: { kind: "ambilight", targets: ["usb"] } };
  w.lightsSay = lightsSay;
  w.shellState = {
    ...w.shellState,
    ledStrips,
    lastOutputTargets: ["usb"],
    lightingMode: { kind: "ambilight" },
  };
  return w;
}

/** The furnished world's bridge, streaming, beside what `w` has. */
function withHue(w: MockWorld): MockWorld {
  const { hue, shellState } = furnished();
  const { lastHueBridge, lastHueAreaId, hueAppKey, hueClientKey, hueCredentialStatus, credentialStorageBackend } = shellState;
  return {
    ...w,
    hue,
    lighting: { mode: { kind: "ambilight", targets: ["usb", "hue"] } },
    shellState: {
      ...w.shellState,
      lastHueBridge,
      lastHueAreaId,
      hueAppKey,
      hueClientKey,
      hueCredentialStatus,
      credentialStorageBackend,
      lastOutputTargets: ["usb", "hue"],
    },
  };
}

/** `lights` is Rust's key, which `ShellState` does not name. */
function withLaterLights(w: MockWorld): MockWorld {
  const rows = [
    { id: "7c1f", brand: "govee", address: "192.168.1.60", on: true, known: { zones: 12 } },
    { id: "9d2a", brand: "govee", address: "192.168.1.61", name: "Shelf", on: true },
    { id: "b3e0", brand: "hologram", address: "192.168.1.62", on: true },
  ];
  const brands: MockBrands = { offered: [], devices: [], paired: [], opened: [], lights: {} };
  return { ...w, brands, shellState: { ...w.shellState, ...{ lights: { took: [], rows } } } };
}

/** One of each way there is to add a light of another brand, as their drivers would tell of them. */
const BRANDS: MockBrands = {
  offered: OFFERED,
  devices: [
    { id: "govee:192.168.1.60", brand: "govee", name: "TV Backlight", model: "H6168", address: "192.168.1.60", shape: "chain", zones: 15, counts: [10, 15], hasState: true },
    { id: "nanoleaf:192.168.1.61", brand: "nanoleaf", name: "Shapes 4F2A", model: "NL42", address: "192.168.1.61", shape: "surface", zones: 9, hasState: true },
    { id: "nanoleaf:192.168.1.62", brand: "nanoleaf", name: "Lines 77C0", model: "NL59", address: "192.168.1.62", shape: "surface", zones: 18, hasState: true, button: "never" },
    { id: "twinkly:192.168.1.63", brand: "twinkly", name: "Tree", model: "TWS250STP", address: "192.168.1.63", shape: "surface", zones: 250, hasState: true },
    { id: "wiz:192.168.1.64", brand: "wiz", name: null, model: "ESP01_SHRGB1C_31", address: "192.168.1.64", shape: "point", zones: 1, hasState: true },
    { id: "yeelight:192.168.1.65", brand: "yeelight", name: "Bedside", model: "color4", address: "192.168.1.65", shape: "point", zones: 1, hasState: true, trouble: "allowLocalControl" },
    { id: "ddp:192.168.1.66", brand: "ddp", name: null, model: null, address: "192.168.1.66", shape: "chain", zones: null },
    { id: "sacn:192.168.1.67", brand: "sacn", name: null, model: null, address: "192.168.1.67", shape: "chain", zones: null },
    { id: "openrgb:127.0.0.1", brand: "openrgb", name: null, model: null, address: "", shape: "chain", zones: 24, hasState: true, parts: ["ASUS TUF B650", "Corsair Vengeance", "Corsair Vengeance", "Razer Mamba", "Lian Li Hub"], kinds: ["motherboard", "memory", "memory", "mouse"] },
    { id: "usb:COM21", brand: "skydimo", name: "Skydimo", model: null, address: "COM21", shape: "chain", zones: null },
    { id: "usb:COM22", brand: "awa", name: "HyperSerialPico", model: null, address: "COM22", shape: "chain", zones: null },
    { id: "nanoleaf_usb:hid", brand: "nanoleaf_usb", name: "Screen Mirror", model: "NL82K1", address: "", shape: "chain", zones: 48, hasState: true },
    { id: "lamp_array:pad", brand: "lamp_array", name: "Razer Firefly V2", model: null, address: "", shape: "surface", zones: 19, hasState: true },
    { id: "lamp_array:unknown", brand: "lamp_array", name: "USB Lighting Controller", model: null, address: "", shape: "surface", zones: 8, hasState: true },
    { id: "lamp_array:hid", brand: "lamp_array", name: "Logitech G733 Gaming Headset", model: null, address: "", shape: "chain", zones: 2 },
    { id: "asus:hid", brand: "asus", name: "AURA LED Controller", model: null, address: "", shape: "chain", zones: null, parts: ["Header 1", "Header 2"] },
  ],
  paired: [],
  opened: [],
  lights: {},
};

function withBrands(w: MockWorld): MockWorld {
  return { ...w, brands: structuredClone(BRANDS) };
}

/** Four of them in the list: a bar behind the TV, panels, a lamp that is off, and a header of the board. */
function withBrandLights(w: MockWorld): MockWorld {
  const light = (id: string, brand: string, rest: object) => ({ id, brand, on: true, ...rest });
  const rows = [
    light("bars", "govee", { address: "192.168.1.60", name: "TV", known: { zones: 15, model: "H6168", name: "TV Backlight", shape: "chain", hasState: true } }),
    light("panels", "nanoleaf", { address: "192.168.1.61", keyRef: "k1", known: { zones: 9, model: "NL42", name: "Shapes 4F2A", shape: "surface", hasState: true } }),
    light("lamp", "wiz", { address: "192.168.1.64", on: false, known: { zones: 1, model: "ESP01_SHRGB1C_31", shape: "point", hasState: true } }),
    light("header", "asus", { part: 0, settings: { zones: 60 }, known: { zones: 60, name: "Header 1", shape: "chain" } }),
  ];
  const brands = withBrands(w);
  brands.brands!.lights = {
    bars: { device: "govee:192.168.1.60", part: null },
    panels: { device: "nanoleaf:192.168.1.61", part: null },
    lamp: { device: "wiz:192.168.1.64", part: null },
    header: { device: "asus:hid", part: 0 },
  };
  return { ...brands, shellState: { ...w.shellState, ...{ lights: { took: [], me: "0".repeat(32), rows } } } };
}

/** What stands on a desk: known by what each says of itself, one by nothing, and one the user has said it of. */
function withDeskDevices(w: MockWorld): MockWorld {
  const device = (id: string, name: string, known: object = {}, rest: object = {}) => ({ id, brand: "lamp_array", on: true, known: { zones: 20, shape: "surface", name, hasState: true, ...known }, ...rest });
  const rows = [
    device("keys", "Corsair K70 RGB TKL", { partKind: "keyboard" }, { name: "K70" }),
    device("mouse", "Razer DeathAdder V2", {}, { name: "DeathAdder" }),
    device("ears", "Logitech G733", { partKind: "headset" }, { name: "G733" }),
    device("case", "Lighting Node", {}, { name: "Case", look: "pcShowcase" }),
    device("small", "USB Lighting Controller"),
    { id: "floor", brand: "govee", on: true, address: "192.168.1.70", name: "Corner", known: { zones: 15, model: "H6076", shape: "chain", hasState: true } },
  ];
  return { ...withBrands(w), shellState: { ...w.shellState, ...{ lights: { took: [], me: "0".repeat(32), rows } } } };
}

/** The room of a build that knew no device yet: a headset as lines of light on the wall. */
function withOldHeadset(w: MockWorld): MockWorld {
  const old = withDeskDevices(w);
  const { lights } = old.shellState as unknown as { lights: { rows: object[] } };
  const row = { id: "headset", brand: "lamp_array", on: true, known: { zones: 2, shape: "chain", name: "Logitech G733 Gaming Headset", hasState: true } };
  const map = ROOM_MAP_PRESETS["two-monitors"].build()!;
  const place = { id: "headset-place", kind: STRUCTURE_LAMP, lightId: "headset", x: 0.6, y: 0.05, mountHeightMeters: 1.4, fixture: "lightLines" };
  return { ...old, shellState: { ...old.shellState, ...{ lights: { ...lights, rows: [row] } }, roomMap: { ...map, structures: [...(map.structures ?? []), place as never] } } };
}

const LIT: MockLightStanding = { state: "lit", reason: null, detail: null };
const blockedFor = (reason: MockLightStanding["reason"], detail: string | null = null): MockLightStanding => ({
  state: "blocked",
  reason,
  detail,
});

/** Two cables, both plugged in, and Hue: what a choice of lights is made of. */
function deskShelfAndHue(...off: string[]): MockWorld {
  const cable = (id: string, port: string, name: string) => ({ ...usbStrip(id, port, name), enabled: !off.includes(id) });
  const w = withHue(strips([cable("desk", "COM10", "Desk"), cable("shelf", "COM11", "Shelf")]));
  const targets = (["usb", "hue"] as const).filter((target) => (target === "hue" ? !off.includes("hue") : off.length < 3));
  w.shellState = { ...w.shellState, lastOutputTargets: targets };
  // As Rust does: a strip that is off has no port.
  const held = ["desk", "shelf"].filter((id) => !off.includes(id)).map((id) => (id === "desk" ? "COM10" : "COM11"));
  w.serial = { ...w.serial, connectedPort: held[0] ?? null, beside: held.slice(1) };
  if (targets.length > 0) return w;
  const mode = { kind: "off" } as const;
  return { ...w, hue: { ...w.hue, streaming: false, everActive: false }, lighting: { mode }, shellState: { ...w.shellState, lightingMode: mode } };
}

/** One strip that is lit, with these controllers plugged in and not added. */
function besideDesk(...controllers: Partial<MockWorld["serial"]["ports"][number]>[]): MockWorld {
  const w = strips([usbStrip("desk", "COM10", "Desk")]);
  const plugged = controllers.map((port, at) => ({ ...usbPort(`COM${11 + at}`), ...port }));
  w.serial = { ...w.serial, ports: [...w.serial.ports, ...plugged] };
  return w;
}

/** Every state a light can have, once at least, in one list. */
function twelveLights(): MockWorld {
  const { layout: _layout, ...unmeasured } = usbStrip("stairs", "COM17", "Stairs");
  const w = withHue(
    strips(
      [
        usbStrip("desk", "COM10", "Desk"),
        wledStrip("tv", "192.168.1.42", "TV"),
        usbStrip("shelf", "COM11", "Shelf"),
        { ...usbStrip("bed", "COM12", "Bed"), enabled: false },
        usbStrip("window", "COM13", "Window"),
        wledStrip("door", "192.168.1.57", "Door"),
        usbStrip("sofa", "COM14", "Sofa"),
        usbStrip("ceiling", "COM15", "Ceiling"),
        usbStrip("mirror", "COM16", "Mirror"),
        unmeasured,
        { ...usbStrip("wall", "", "Wall"), transport: null },
      ],
      {
        tv: LIT,
        shelf: { state: "ready", reason: null, detail: null },
        door: { state: "silent", reason: null, detail: null },
        sofa: { state: "unplugged", reason: null, detail: "PORT_NOT_FOUND" },
        ceiling: blockedFor("portInUse", "CONNECT_IO_ERROR"),
        mirror: blockedFor("fault", "LED_OUTPUT_WRITE_FAILED"),
        stairs: { state: "lit", reason: "setZoneCount", detail: null },
      },
    ),
  );
  // Another app has the area, so the run goes on without it.
  w.hue = { ...w.hue, streaming: false, activeStreamerElsewhere: true };
  w.lighting = { mode: { kind: "ambilight", targets: ["usb"] } };
  return w;
}

const GAME: OpenApp = { match: { file: "eldenring.exe", folder: "Game" }, name: "Elden Ring" };
const PLAYER: OpenApp = { match: { file: "vlc.exe", folder: "VLC" }, name: "VLC media player" };
const SHOOTER: OpenApp = { match: { file: "cs2.exe", folder: "win64" }, name: "Counter-Strike 2" };
const OPEN_APPS: OpenApp[] = [
  GAME,
  { match: { appId: "Mozilla.Firefox" }, name: "Firefox" },
  PLAYER,
  { match: { file: "steam.exe", folder: "Steam" }, name: "Steam" },
  { match: { package: "SpotifyAB.SpotifyMusic_zpdnekdrzrea0" }, name: "Spotify" },
  { match: { file: "photoshop.exe", folder: "Adobe Photoshop" }, name: "A program whose own name is a good deal longer than the list is wide" },
];

/** Three apps with a light, before any of them is in front. The furnished world, on its strip alone. */
function withApps(): MockWorld {
  const w = furnished();
  const appRules: StoredAppRule[] = [
    { id: "game", ...GAME, sceneId: "seed-game" },
    { id: "player", ...PLAYER, sceneId: "seed-movie" },
    { id: "shooter", ...SHOOTER, kind: "off" },
  ];
  w.apps = { ...NO_APPS, open: OPEN_APPS };
  w.shellState = { ...w.shellState, scenes: readStoredScenes(undefined), appRules };
  return w;
}

/** A paired bridge with a household of its own, no strip, and these areas on it. */
function hueAreas(
  areas: MockHueArea[],
  { mine = [], chosen = null, isLit = false }: { mine?: string[]; chosen?: string | null; isLit?: boolean } = {},
): MockWorld {
  const w = furnished();
  w.serial = { ports: [], connectedPort: null, healthFailsAt: null };
  w.wled = { devices: [], connectedHost: null };
  w.hue = { ...w.hue, lamps: HOUSEHOLD, areas, selectedAreaId: chosen, channels: [], streaming: isLit, everActive: isLit };
  w.lighting = { mode: { kind: isLit ? "ambilight" : "off", targets: ["hue"] } };
  const { lastHueAreaId: _, ...saved } = w.shellState;
  w.shellState = {
    ...saved,
    ledStrips: [],
    lastOutputTargets: ["hue"],
    lightingMode: { kind: isLit ? "ambilight" : "off" },
    ...(chosen === null ? {} : { lastHueAreaId: chosen }),
    ...(mine.length === 0 ? {} : { hueChangeableAreas: mine }),
  };
  return w;
}

/** These lamps in one area, lit, in a room with these strips; `drawn` of them have their place in it. */
function roomOf(lamps: MockHueLamp[], ledStrips: LedStrip[], drawn: number, lightsSay: Record<string, MockLightStanding> = {}): MockWorld {
  const area = counted({ ...areaOf("area-tv", "Oturma odası", []), lights: lamps.map(({ serviceId, points }) => ({ serviceId, points })) });
  const w = withHue(strips(ledStrips, lightsSay));
  const map = ROOM_MAP_PRESETS.strips.build()!;
  w.hue = { ...w.hue, lamps, areas: [area], selectedAreaId: area.id, channels: [] };
  w.shellState = { ...w.shellState, lastHueAreaId: area.id, roomMap: { ...map, usbStrips: map.usbStrips.slice(0, drawn) } };
  return w;
}

export const SCENARIOS: Record<ScenarioId, Scenario> = {
  apps: {
    id: "apps",
    label: "Apps: three with a light",
    summary: "Open and close them from the panel. What is changed while one is open is gone once it closes.",
    build: () => ({ ...withApps(), scenario: "apps" }),
  },
  "apps-in-trouble": {
    id: "apps-in-trouble",
    label: "Apps: a light that did not start",
    summary: "One was refused for a missing strip, one's scene was deleted, and a newer build set the third.",
    build: () => {
      const w = withApps();
      const newer = { id: "newer", name: "Karaoke", kind: "karaoke" } as unknown as StoredScene;
      const [game, player, shooter] = w.shellState.appRules!;
      w.serial = { ...w.serial, connectedPort: null };
      w.hue = { ...w.hue, streaming: false, everActive: false };
      w.lighting = { mode: { kind: "off" } };
      const scenes = w.shellState.scenes!.filter(({ id }) => id !== "seed-movie");
      w.shellState = {
        ...w.shellState,
        lastOutputTargets: ["usb"],
        scenes: [...scenes, newer],
        appRules: [game!, player!, { id: shooter!.id, match: shooter!.match, name: shooter!.name, sceneId: "newer" }],
      };
      const applyStatus = { code: "DEVICE_NOT_CONNECTED", message: "", details: null } as const;
      w.apps = {
        ...w.apps!,
        refused: {
          row: "game",
          why: {
            requestId: 0,
            origin: "boot",
            kind: "ambilight",
            status: { code: "OUTPUTS_REFUSED", message: "", details: "DEVICE_NOT_CONNECTED" },
            outcome: {
              hueStartCode: null,
              hueLeftOut: null,
              hueNotStarted: null,
              applyStatus,
              stopFailed: [],
              droppedTargets: [],
              modeEnded: false,
              wledAdvisory: null,
            },
          },
        },
      };
      return { ...w, scenario: "apps-in-trouble" };
    },
  },
  "apps-unsupported": {
    id: "apps-unsupported",
    label: "Apps: on Wayland",
    summary: "The desktop does not say which app is in front, so there is one line and nothing to add.",
    build: () => ({ ...furnished(), apps: { ...NO_APPS, supported: false }, scenario: "apps-unsupported" }),
  },
  schedule: {
    id: "schedule",
    label: "Schedule: five times",
    summary: "An evening scene, off at night on all lights and on one, one switched off, one whose lights are gone.",
    build: () => {
      const w = withHue(strips([usbStrip("desk", "COM10", "Desk"), wledStrip("panel", "192.168.1.42")], { panel: LIT }));
      const lightSchedule: StoredScheduleEntry[] = [
        { id: "evening", on: true, time: "19:30", days: [1, 2, 3, 4, 5], sceneId: "seed-movie" },
        { id: "late", on: true, time: "22:00", days: [1, 3, 5], lights: ["desk"], sceneId: "seed-game" },
        { id: "night", on: true, time: "23:30", days: [1, 2, 3, 4, 5, 6, 7], kind: "off" },
        { id: "morning", on: false, time: "07:15", days: [6, 7], lights: ["desk", "hue"], kind: "ambilight" },
        { id: "gone", on: true, time: "18:00", days: [2, 4], lights: ["sold"], sceneId: "seed-movie" },
      ];
      w.shellState = { ...w.shellState, scenes: readStoredScenes(undefined), lightSchedule };
      return { ...w, scheduleRefused: { id: "gone", why: null }, scenario: "schedule" };
    },
  },
  "one-strip": {
    id: "one-strip",
    label: "Lights: one strip",
    summary: "One USB strip in the list, lit. What most users have.",
    build: () => ({ ...strips([usbStrip("strip-1", "COM10")]), scenario: "one-strip" }),
  },
  "two-strips": {
    id: "two-strips",
    label: "Lights: two strips",
    summary: "Two USB strips, one of them unplugged.",
    build: () => ({
      ...strips([usbStrip("desk", "COM10", "Desk"), usbStrip("shelf", "COM11", "Shelf")], {
        shelf: { state: "unplugged", reason: null, detail: "PORT_NOT_FOUND" },
      }),
      scenario: "two-strips",
    }),
  },
  "strip-did-not-start": {
    id: "strip-did-not-start",
    label: "Lights: a strip did not start",
    summary: "Two USB strips, both connected. The mode asked for both and one refused its first frame.",
    build: () => ({
      ...strips([usbStrip("desk", "COM10", "Desk"), usbStrip("shelf", "COM11", "Shelf")], {
        shelf: blockedFor("fault", "LED_OUTPUT_WRITE_FAILED"),
      }),
      scenario: "strip-did-not-start",
    }),
  },
  "three-lights": {
    id: "three-lights",
    label: "Lights: strip, WLED and Hue",
    summary: "One light of each kind, all lit.",
    build: () => {
      const w = withHue(strips([usbStrip("desk", "COM10", "Desk"), wledStrip("panel", "192.168.1.42")], { panel: LIT }));
      w.wled = { ...furnished().wled, connectedHost: "192.168.1.42" };
      return { ...w, scenario: "three-lights" };
    },
  },
  "light-off": {
    id: "light-off",
    label: "Lights: one of three off",
    summary: "Two USB strips and Hue. One strip is switched off.",
    build: () => ({ ...deskShelfAndHue("shelf"), scenario: "light-off" }),
  },
  "all-off": {
    id: "all-off",
    label: "Lights: every light off",
    summary: "Two USB strips and Hue, each switched off. There is nothing for a mode to run on.",
    build: () => ({ ...deskShelfAndHue("desk", "shelf", "hue"), scenario: "all-off" }),
  },
  "usb-and-wled": {
    id: "usb-and-wled",
    label: "Lights: USB and WLED",
    summary: "A USB strip and a WLED device, both lit. Hue is not set up.",
    build: () => {
      const w = strips([usbStrip("desk", "COM10", "Desk"), wledStrip("panel", "192.168.1.42", "Panel")]);
      return { ...w, wled: { ...furnished().wled, connectedHost: "192.168.1.42" }, scenario: "usb-and-wled" };
    },
  },
  "later-lights": {
    id: "later-lights",
    label: "Lights: a later build's brands",
    summary: "A USB strip that is lit, two Govee and a brand nobody here knows, all saved by a later build.",
    build: () => ({ ...withLaterLights(strips([usbStrip("desk", "COM10", "Desk")])), scenario: "later-lights" }),
  },
  "later-lights-alone": {
    id: "later-lights-alone",
    label: "Lights: only a later build's brands",
    summary: "No light this build could light. The way on is to add one.",
    build: () => ({ ...withLaterLights(base()), scenario: "later-lights-alone" }),
  },
  "brands-found": {
    id: "brands-found",
    label: "Lights: other brands to add",
    summary: "A strip that is lit. A search finds a light of each kind: one with a button, one that lacks a setting, a board with headers.",
    build: () => ({ ...withBrands(strips([usbStrip("desk", "COM10", "Desk")])), scenario: "brands-found" }),
  },
  "brands-added": {
    id: "brands-added",
    label: "Lights: other brands in the list",
    summary: "A strip, a Govee behind the TV, Nanoleaf panels, a WiZ lamp that is off and a header of the board.",
    build: () => ({ ...withBrandLights(strips([usbStrip("desk", "COM10", "Desk")])), scenario: "brands-added" }),
  },
  "desk-devices": {
    id: "desk-devices",
    label: "Lights: what stands on a desk",
    summary: "A keyboard, a mouse, a headset, a case the user said it of, one that nobody knows, a floor lamp, a strip and Hue.",
    build: () => ({ ...withDeskDevices(withHue(strips([usbStrip("desk", "COM10", "Desk")]))), scenario: "desk-devices" }),
  },
  "old-headset": {
    id: "old-headset",
    label: "Room: a headset saved as lines of light",
    summary: "Put on the wall by a build that knew no devices. It lies on the desk once the room is open.",
    build: () => ({ ...withOldHeadset(strips([usbStrip("tv", "COM10", "TV")])), scenario: "old-headset" }),
  },
  "brands-in-room": {
    id: "brands-in-room",
    label: "Room: lights of other brands",
    summary: "Nanoleaf panels on the wall beside the screen; a Govee run, a WiZ lamp that is off and a header with no place yet.",
    build: () => {
      const w = withBrandLights(strips([usbStrip("tv", "COM10", "TV")]));
      const map = ROOM_MAP_PRESETS.strips.build()!;
      const panels = { id: "panels-place", kind: STRUCTURE_LAMP, lightId: "panels", x: 0.8, y: 0.1, mountHeightMeters: 1.6, fixture: "hexPanels" };
      const roomMap = { ...map, usbStrips: map.usbStrips.slice(0, 1), structures: [...(map.structures ?? []), panels as never] };
      return { ...w, shellState: { ...w.shellState, roomMap }, scenario: "brands-in-room" };
    },
  },
  "room-strips": {
    id: "room-strips",
    label: "Room: strips in their own colours",
    summary: "Three strips in the room, two of them lit by a film and one switched off.",
    build: () => {
      const w = strips([usbStrip("tv", "COM10", "TV"), usbStrip("desk", "COM11", "Desk"), { ...usbStrip("shelf", "COM12", "Shelf"), enabled: false }], { desk: LIT });
      return { ...w, shellState: { ...w.shellState, roomMap: ROOM_MAP_PRESETS.strips.build() }, scenario: "room-strips" };
    },
  },
  "room-two-lights": {
    id: "room-two-lights",
    label: "Room: two lights",
    summary: "A strip behind the screen and one Hue lamp.",
    build: () => ({ ...roomOf([{ ...GRADIENT_LAMPS[1]!, name: "Köşe lambası" }], [usbStrip("tv", "COM10", "TV şeridi")], 1), scenario: "room-two-lights" }),
  },
  "room-many-lights": {
    id: "room-many-lights",
    label: "Room: twenty-five lights",
    summary: "Fifteen Hue lamps, three strips in the room, and seven lights with no place in it.",
    build: () => {
      // Round the room and through its middle: the household's own places are a few, one on another.
      const lamps = [...HOUSEHOLD, ...GRADIENT_LAMPS].map((lamp, at) => {
        const turn = (at / 11) * 2 * Math.PI;
        const spot = { x: Math.cos(turn) * 0.8, y: Math.sin(turn) * 0.8, z: [-0.6, 0, 0.8][at % 3]! };
        return lamp.points.length > 1 ? lamp : { ...lamp, points: [spot] };
      });
      const ledStrips = [
        usbStrip("tv", "COM10", "TV şeridi"),
        usbStrip("desk", "COM11", "Raf şeridi"),
        { ...usbStrip("shelf", "COM12", "Koltuk altı"), enabled: false },
        usbStrip("hall", "COM13", "Merdiven"),
        usbStrip("kitchen", "COM14"),
        wledStrip("balcony", "192.168.1.42", "Balkon"),
        wledStrip("garage", "192.168.1.57", "Garaj"),
      ];
      const say = { hall: { state: "unplugged", reason: null, detail: "PORT_NOT_FOUND" }, balcony: LIT, garage: { state: "silent", reason: null, detail: null } } as const;
      return { ...withLaterLights(roomOf(lamps, ledStrips, 3, { desk: LIT, kitchen: LIT, ...say })), scenario: "room-many-lights" };
    },
  },
  "long-strip": {
    id: "long-strip",
    label: "Strip: longer than its screen",
    summary: "Three metres of strip, 60 LEDs a metre, behind a 27-inch monitor of the display's shape.",
    build: () => {
      const strip = { ...usbStrip("strip-1", "COM10"), layout: LONG_LAYOUT, tape: { ledsPerMeter: 60 } };
      const w = strips([strip]);
      const place = { stripId: "strip-1", portName: "COM10", startX: 1.4, startY: 0.12, endX: 2, endY: 0.12, ledCount: 180 };
      const roomMap: RoomMapConfig = {
        ...DEFAULT_ROOM_MAP,
        dimensions: { widthMeters: 3.4, depthMeters: 3, heightMeters: 2.5 },
        tvAnchor: { x: 1.4, y: 0.1, width: 0.5977, height: 0.05, screenKind: "monitor" },
        usbStrips: [place],
      };
      return { ...w, displays: [DISPLAYS[1]!], shellState: { ...w.shellState, roomMap }, scenario: "long-strip" };
    },
  },
  "twelve-lights": {
    id: "twelve-lights",
    label: "Lights: twelve, in every state",
    summary: "Eleven strips and Hue, each state at least once. The panel sets any other.",
    build: () => ({ ...twelveLights(), scenario: "twelve-lights" }),
  },
  "three-strips": {
    id: "three-strips",
    label: "Lights: three strips",
    summary: "Three USB strips, all connected and lit.",
    build: () => {
      const w = strips([usbStrip("desk", "COM10", "Desk"), usbStrip("shelf", "COM11", "Shelf"), usbStrip("bed", "COM12")]);
      return { ...w, serial: { ...w.serial, beside: ["COM11", "COM12"] }, scenario: "three-strips" };
    },
  },
  "second-strip-found": {
    id: "second-strip-found",
    label: "Adding: a second strip found",
    summary: "One strip is lit. A second controller is plugged in, and a search finds a WLED device.",
    build: () => ({ ...besideDesk({}), wled: { ...furnished().wled, connectedHost: null }, scenario: "second-strip-found" }),
  },
  "same-strip-asked": {
    id: "same-strip-asked",
    label: "Adding: is this the same strip?",
    summary: "One strip is lit, the other is unplugged, and a controller turned up on another port.",
    build: () => {
      const w = strips([usbStrip("desk", "COM10", "Desk"), usbStrip("shelf", "COM11", "Shelf")]);
      return { ...w, serial: { ...w.serial, ports: ["COM10", "COM12"].map(usbPort) }, scenario: "same-strip-asked" };
    },
  },
  "port-busy": {
    id: "port-busy",
    label: "Adding: port busy, port refused",
    summary: "Another app has the port of the first controller, and this account may not open the second.",
    build: () => ({
      ...besideDesk({ connectOutcome: "IO_ERROR" }, { connectOutcome: "PERMISSION_DENIED" }),
      scenario: "port-busy",
    }),
  },
  "nothing-found": {
    id: "nothing-found",
    label: "Adding: nothing found",
    summary: "One strip is lit, nothing else is plugged in, and a search ends with no answer.",
    build: () => ({ ...besideDesk(), scenario: "nothing-found" }),
  },
  "first-launch": {
    id: "first-launch",
    label: "Very first launch",
    summary: "No settings file yet: the full window, in the browser's language, with a silent controller, a Hue Bridge and a WLED device to find.",
    build: () => ({
      ...base(),
      wled: { ...furnished().wled, connectedHost: null },
      hue: { ...base().hue, bridges: [BRIDGE], lamps: HOUSEHOLD, linkButtonPressesRemaining: 3 },
      serial: {
        ports: PORTS.map((port) => ({ ...port, firmwareProfile: null })),
        connectedPort: null,
        healthFailsAt: null,
      },
      shellState: {},
      scenario: "first-launch",
    }),
  },
  "first-launch-hue": {
    id: "first-launch-hue",
    label: "Very first launch, a full Hue Bridge",
    summary: "No settings file yet. The bridge has two areas, a room of fourteen lamps and one with none that can join.",
    build: () => {
      const areas = [areaOf("area-music", "Müzik", ["bed-left", "bed-right"], { kind: "music" }), areaOf("area-tv", "TV alanı", ["play-left", "play-right", "tv-strip"])];
      const hue = { ...base().hue, bridges: [BRIDGE], areas, lamps: [...HOUSEHOLD, ...FULL_HALL], roomsWithout: ["Banyo"], linkButtonPressesRemaining: 1 };
      return { ...base(), hue, shellState: {}, scenario: "first-launch-hue" };
    },
  },
  empty: {
    id: "empty",
    label: "Nothing configured",
    summary: "No strip, no bridge, no WLED: Lights says what has to be done for one to turn up.",
    build: () => ({ ...base(), scenario: "empty" }),
  },
  furnished: {
    id: "furnished",
    label: "Fully furnished",
    summary: "USB strip, paired bridge streaming, WLED panel, two displays.",
    build: () => ({ ...furnished(), scenario: "furnished" }),
  },
  "usb-only": {
    id: "usb-only",
    label: "USB only",
    summary: "A connected strip and no Hue at all.",
    build: () => {
      const w = base();
      w.serial = { ports: PORTS, connectedPort: PORTS[0].name, healthFailsAt: null };
      w.lighting = { mode: { kind: "ambilight" } };
      w.shellState = {
        ...w.shellState,
        ledStrips: [
          { id: "strip-1", enabled: true, transport: { kind: "serial", portName: PORTS[0].name }, hardware: {} },
        ],
        lastOutputTargets: ["usb"],
        lightingMode: { kind: "ambilight" },
      };
      return { ...w, scenario: "usb-only" };
    },
  },
  "hue-only": {
    id: "hue-only",
    label: "Hue only",
    summary: "Bridge streaming, no USB. The signal readout used to show zeros here.",
    build: () => {
      const w = furnished();
      w.serial = { ports: [], connectedPort: null, healthFailsAt: null };
      w.wled = { devices: [], connectedHost: null };
      // As 1.5 left it: `usb` still selected from the fresh install, and a correction with no strip to show it.
      w.shellState = {
        ...w.shellState,
        ledStrips: [],
        colorCorrection: { gammaR: 2.2, gammaG: 2.2, gammaB: 2.2, kelvin: 4600, saturation: 1 },
      };
      return { ...w, scenario: "hue-only" };
    },
  },
  "hue-no-area": {
    id: "hue-no-area",
    label: "Hue: no area yet",
    summary: "Paired, ten lamps in two Hue rooms, and no entertainment area on the bridge.",
    build: () => ({ ...hueAreas([]), scenario: "hue-no-area" }),
  },
  "hue-one-area": {
    id: "hue-one-area",
    label: "Hue: one area, made here",
    summary: "One area that may be changed without asking, chosen and dark.",
    build: () => ({
      ...hueAreas([areaOf("area-tv", "Oturma odası", ["play-left", "play-right", "tv-strip", "floor"])], { mine: ["area-tv"], chosen: "area-tv" }),
      scenario: "hue-one-area",
    }),
  },
  "hue-areas": {
    id: "hue-areas",
    label: "Hue: several areas",
    summary: "One made here and lit, one of another app that has to be asked about, one another app streams to.",
    build: () => ({
      ...hueAreas(
        [
          areaOf("area-tv", "Oturma odası", ["play-left", "play-right", "tv-strip"]),
          areaOf("area-music", "Müzik", ["bed-left", "bed-right"], { kind: "music" }),
          areaOf("area-held", "Yatak odası", ["bed-ceiling", "bed-strip"], { activeStreamer: true }),
        ],
        { mine: ["area-tv", "area-held"], chosen: "area-tv", isLit: true },
      ),
      scenario: "hue-areas",
    }),
  },
  "hue-gradient-lamps": {
    id: "hue-gradient-lamps",
    label: "Hue: lamps of several colours",
    summary: "A gradient strip, a Signe and a tube beside two plain lamps, all in a furnished room.",
    build: () => {
      const area = areaOf("area-tv", "Oturma odası", ["gradient-tv", "gradient-signe", "gradient-tube", "reading", "corner"]);
      const w = hueAreas([area], { mine: ["area-tv"], chosen: "area-tv", isLit: true });
      return { ...w, hue: { ...w.hue, lamps: GRADIENT_LAMPS }, shellState: { ...w.shellState, roomMap: furnishedOnly() }, scenario: "hue-gradient-lamps" };
    },
  },
  "hue-area-empty": {
    id: "hue-area-empty",
    label: "Hue area has no lights",
    summary: "Bridge answers, the area is genuinely empty. The panel used to vanish.",
    build: () => {
      const w = furnished();
      w.hue.channels = [];
      w.hue.areas = [
        { id: "area-living", name: "Living room", channelCount: 0, lightCount: 0, roomName: "Living room", activeStreamer: false },
      ];
      w.hue.selectedAreaId = "area-living";
      w.hue.streaming = false;
      return { ...w, scenario: "hue-area-empty" };
    },
  },
  "hue-unreachable": {
    id: "hue-unreachable",
    label: "Hue bridge unreachable",
    summary: "Paired but off the network. Must stay distinct from an empty area.",
    build: () => {
      const w = furnished();
      w.hue.reachable = false;
      w.hue.streaming = false;
      // Nonzero so the telemetry HUD has an active retry ladder to show —
      // none of these have succeeded yet, which is why the bridge is still
      // unreachable. See `hueRuntimeFault` in `handlers/hue.ts`.
      w.hue.totalReconnects = 2;
      return { ...w, scenario: "hue-unreachable" };
    },
  },
  "hue-key-expired": {
    id: "hue-key-expired",
    label: "Hue key expired",
    summary: "The bridge rejects the key. Used to surface as an empty area.",
    build: () => {
      const w = furnished();
      w.hue.credentialValid = false;
      w.hue.channels = [];
      w.hue.streaming = false;
      return { ...w, scenario: "hue-key-expired" };
    },
  },
  "hue-link-button": {
    id: "hue-link-button",
    label: "Hue mid-pairing",
    summary: "Discovered, unpaired. Pairing succeeds on the third poll.",
    build: () => {
      const w = base();
      w.hue.bridges = [BRIDGE];
      w.hue.selectedBridgeId = BRIDGE.id;
      w.hue.linkButtonPressesRemaining = 3;
      w.hue.areas = AREAS;
      w.hue.channels = CHANNELS;
      return { ...w, scenario: "hue-link-button" };
    },
  },
  "hue-busy-at-boot": {
    id: "hue-busy-at-boot",
    label: "Hue busy at launch",
    summary: "Relaunched right after a crash: the bridge holds the old session for 12 s, then lets go.",
    build: () => {
      const w = furnished();
      w.serial = { ports: [], connectedPort: null, healthFailsAt: null };
      w.wled = { devices: [], connectedHost: null };
      // A fresh process: nothing streams or runs yet, the persisted mode is
      // what the launch tries to restore.
      w.hue.streaming = false;
      w.hue.everActive = false;
      w.hue.activeStreamerElsewhere = true;
      w.hue.activeStreamerReleasesAt = Date.now() + 12_000;
      w.lighting = { mode: { kind: "off" } };
      w.shellState = { ...w.shellState, lastOutputTargets: ["hue"] };
      return { ...w, scenario: "hue-busy-at-boot" };
    },
  },
  "usb-hue-busy-at-boot": {
    id: "usb-hue-busy-at-boot",
    label: "USB + Hue, Hue busy at launch",
    summary: "The same relaunch with a strip plugged in: USB runs at once, Hue joins when the bridge lets go after 12 s.",
    build: () => {
      const w = furnished();
      // The serial strip alone, so Outputs names USB rather than WLED.
      w.wled = { devices: [], connectedHost: null };
      w.hue.streaming = false;
      w.hue.everActive = false;
      w.hue.activeStreamerElsewhere = true;
      w.hue.activeStreamerReleasesAt = Date.now() + 12_000;
      w.lighting = { mode: { kind: "off" } };
      w.shellState = {
        ...w.shellState,
        ledStrips: (w.shellState.ledStrips ?? []).filter((strip) => strip.transport?.kind !== "wled"),
        lastOutputTargets: ["usb", "hue"],
      };
      return { ...w, scenario: "usb-hue-busy-at-boot" };
    },
  },
  "usb-first-connect": {
    id: "usb-first-connect",
    label: "USB strip, never connected",
    summary: "A supported controller is plugged in and nothing is saved. It answers no handshake, as most do.",
    build: () => {
      const w = base();
      w.serial = {
        ports: PORTS.map((port) => ({ ...port, firmwareProfile: null })),
        connectedPort: null,
        healthFailsAt: null,
      };
      return { ...w, scenario: "usb-first-connect" };
    },
  },
  "usb-unsupported-only": {
    id: "usb-unsupported-only",
    label: "Only unsupported serial ports",
    summary: "Bluetooth, a debug console and a board nobody lists enumerate, no LED controller. None is offered; the board alone is named, and tried after a question.",
    build: () => {
      const w = base();
      w.serial = { ports: UNSUPPORTED_PORTS, connectedPort: null, healthFailsAt: null };
      return { ...w, scenario: "usb-unsupported-only" };
    },
  },
  "capture-denied": {
    id: "capture-denied",
    label: "Capture permission denied",
    summary: "macOS screen recording refused — hard to produce by hand.",
    build: () => {
      const w = furnished();
      w.capture = { permissionGranted: false };
      w.lighting = { mode: { kind: "off" } };
      w.hue.streaming = false;
      w.hue.everActive = false;
      return { ...w, scenario: "capture-denied" };
    },
  },
  "persist-failing": {
    id: "persist-failing",
    label: "Saving fails",
    summary: "Every write to the store is refused. Exercises the persist banners.",
    build: () => ({ ...furnished(), persistFails: true, scenario: "persist-failing" }),
  },
  "settings-unread": {
    id: "settings-unread",
    label: "Settings not read",
    summary: "The settings file is there and could not be read: an empty start that saves nothing and asks for a restart.",
    build: () => ({ ...base(), shellState: {}, persistFails: true, settingsUnread: true, scenario: "settings-unread" }),
  },
};

export const DEFAULT_SCENARIO: ScenarioId = "furnished";
