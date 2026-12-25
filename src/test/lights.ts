// Lights for a test: Rust's rows by the way a light is, and what the shell makes of them.

import { lightsOf, type Light } from "@/features/lights/model/lights";
import type { LIGHT_VIEW } from "@/features/lights/model/lightState";
import type { LightRow, LightsSnapshot } from "@/shared/contracts/lights";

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
  unreachable: { state: "silent", reason: "noAnswer" },
  repair: { state: "blocked", reason: "needsPairing" },
  noLights: { state: "blocked", reason: "noLights" },
  usedElsewhere: { state: "taken", reason: "otherApp" },
  needsUpdate: { state: "blocked", reason: "newerVersion" },
  stopped: { state: "blocked", reason: "fault" },
  streamStopped: { state: "blocked", reason: "fault" },
};

const EMPTY: Omit<LightRow, "id" | "brand" | "on" | "state" | "reason"> = {
  name: null,
  deviceName: null,
  address: null,
  detail: null,
  enabled: true,
  layout: null,
  hardware: {},
  deviceZones: null,
  afterOff: null,
  firmware: null,
};

/** A strip on `COM3`, unless the patch says otherwise. One that is `off` is so by the outputs, not by itself. */
export function stripRow(way: LightWay = "lit", patch: Partial<LightRow> = {}): LightRow {
  return { ...EMPTY, id: "strip-1", brand: "lumasync", address: "COM3", on: way !== "off", ...WAYS[way], ...patch };
}

export function hueRow(way: LightWay = "lit", patch: Partial<LightRow> = {}): LightRow {
  return { ...EMPTY, id: "hue", brand: "hue", address: "10.0.0.2", afterOff: "turnOff", on: way !== "off", ...WAYS[way], ...patch };
}

export function stripLight(way?: LightWay, patch?: Partial<LightRow>): Light {
  return lightsOf([stripRow(way, patch)])[0]!;
}

export function hueLight(way?: LightWay, patch?: Partial<LightRow>): Light {
  return lightsOf([hueRow(way, patch)])[0]!;
}

let revision = 0;

/** The list with a revision newer than any before it: the store keeps the newest it has seen, across tests. */
export function lightsNow(...lights: LightRow[]): LightsSnapshot {
  revision += 1;
  return { revision, lights, found: [], search: "idle" };
}
