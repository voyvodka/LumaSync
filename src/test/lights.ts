// Lights for a test: Rust's rows by the way a light is, and what the shell makes of them.

import { lightsOf, type Light } from "@/features/lights/model/lights";
import type { LIGHT_VIEW } from "@/features/lights/model/lightState";
import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import type { FoundLight, LightRow, LightsSnapshot } from "@/shared/contracts/lights";

/** A way a light can be, by the word it has. */
export type LightWay = keyof typeof LIGHT_VIEW;

const WAYS: Record<LightWay, Pick<LightRow, "state" | "reason">> = {
  lit: { state: "lit", reason: null },
  ready: { state: "ready", reason: null },
  off: { state: "off", reason: null },
  connecting: { state: "opening", reason: null },
  waiting: { state: "opening", reason: "held" },
  notConnected: { state: "unplugged", reason: null },
  openFailed: { state: "blocked", reason: "portInUse" },
  noController: { state: "blocked", reason: "noDevice" },
  noLeds: { state: "blocked", reason: "setZoneCount" },
  oneColour: { state: "lit", reason: "setZoneCount" },
  unreachable: { state: "silent", reason: "noAnswer" },
  repair: { state: "blocked", reason: "needsPairing" },
  noLights: { state: "blocked", reason: "noLights" },
  usedElsewhere: { state: "taken", reason: "otherApp" },
  needsPermission: { state: "blocked", reason: "allowLocalControl" },
  needsUpdate: { state: "blocked", reason: "newerVersion" },
  notSupported: { state: "blocked", reason: "notOffered" },
  stopped: { state: "blocked", reason: "fault" },
  streamStopped: { state: "blocked", reason: "fault" },
};

/** A saved layout, for a strip whose LEDs are set up. */
export const LAYOUT: LedCalibrationConfig = {
  counts: { top: 10, right: 10, bottom: 10, left: 10 },
  bottomMissing: 0,
  cornerOwnership: "horizontal",
  visualPreset: "subtle",
  startAnchor: "top-start",
  direction: "cw",
  totalLeds: 40,
};

const EMPTY: Omit<LightRow, "id" | "brand" | "on" | "state" | "reason"> = {
  name: null,
  deviceName: null,
  address: null,
  detail: null,
  enabled: true,
  layout: null,
  tape: null,
  hardware: {},
  deviceZones: null,
  afterOff: null,
  firmware: null,
  device: null,
};

/** A strip on `COM3`, unless the patch says otherwise. One that is `off` is so by the outputs, not by itself. */
export function stripRow(way: LightWay = "lit", patch: Partial<LightRow> = {}): LightRow {
  return { ...EMPTY, id: "strip-1", brand: "lumasync", address: "COM3", on: way !== "off", ...WAYS[way], ...patch };
}

export function hueRow(way: LightWay = "lit", patch: Partial<LightRow> = {}): LightRow {
  return { ...EMPTY, id: "hue", brand: "hue", address: "10.0.0.2", afterOff: "turnOff", on: way !== "off", ...WAYS[way], ...patch };
}

/** A Govee on the network, as this build has it: seen, and not driven. */
export function brandRow(way: LightWay = "notSupported", patch: Partial<LightRow> = {}): LightRow {
  return { ...EMPTY, id: "bars", brand: "govee", address: "10.0.0.7", on: false, enabled: false, ...WAYS[way], ...patch };
}

export function stripLight(way?: LightWay, patch?: Partial<LightRow>): Light {
  return lightsOf([stripRow(way, patch)])[0]!;
}

export function hueLight(way?: LightWay, patch?: Partial<LightRow>): Light {
  return lightsOf([hueRow(way, patch)])[0]!;
}

let revision = 0;

/** A controller plugged in that is no light yet. */
export function foundUsb(port: string, patch: Partial<FoundLight> = {}): FoundLight {
  return {
    foundId: `usb:${port}`,
    brands: ["lumasync", "adalight"],
    deviceName: "CH340",
    model: null,
    variant: null,
    address: port,
    deviceZones: null,
    lightId: null,
    maybeLightId: null,
    part: null,
    partKind: null,
    needs: null,
    ...patch,
  };
}

export function foundWled(ip: string, patch: Partial<FoundLight> = {}): FoundLight {
  return { ...foundUsb(ip), foundId: `wled:${ip}`, brands: ["wled"], deviceName: `WLED ${ip}`, deviceZones: 60, ...patch };
}

/** The list with a revision newer than any before it: the store keeps the newest it has seen, across tests. */
export function lightsNow(...lights: LightRow[]): LightsSnapshot {
  revision += 1;
  return { revision, lights, found: [], search: "idle", offered: ["lumasync", "adalight", "wled", "hue"] };
}

/** The same with what was found beside it, as Rust sends it while the add page is open. */
export function lightsFound(found: FoundLight[], lights: LightRow[] = [], search: LightsSnapshot["search"] = "listening"): LightsSnapshot {
  return { ...lightsNow(...lights), found, search };
}
