/**
 * The list of lights as the mock world gives it: the saved strips and the paired bridge, each with the
 * state its part of the world has. Derived like the local outputs, so every path that connects, unplugs
 * or forgets moves it too, and announced like Rust's.
 *
 * What the world cannot produce, a port another app holds or a strip that did not start, is said for it:
 * `world.lightsSay`, set by a scenario or the panel.
 */
import {
  DEVICE_ERROR_CODES,
  FIRMWARE_PROFILE,
  SERIAL_CONNECT_STATUS,
} from "../src/shared/contracts/device";
import {
  LIGHT_BRAND,
  LIGHT_REASON,
  LIGHT_STATE,
  LIGHTS_EVENTS,
  type LightHardware,
  type LightRow,
  type LightsSnapshot,
} from "../src/shared/contracts/lights";
import type { ShellState } from "../src/shared/contracts/shell";
import type { LedStrip } from "../src/shared/contracts/strips";
import { stripsOf } from "../src/features/strips/model/stripSelectors";
import { brandsOf } from "./brandLights";
import { brandRows } from "./brandRows";
import { emitMockEvent } from "./events";
import { mockFirmware } from "./firmware";
import { foundLights, opens, searchState } from "./found";
import { sceneTargets } from "./handlers/windowless";
import { runtimeHealth } from "./runtimeHealth";
import { getWorld, mutate, subscribe, type MockLightStanding } from "./state";

const HUE_LIGHT_ID = "hue";

let revision = 0;
let heldKey = "";

const just = (state: LightRow["state"]): MockLightStanding => ({ state, reason: null, detail: null });
const blocked = (reason: LightRow["reason"], detail: string | null = null): MockLightStanding => ({
  state: LIGHT_STATE.BLOCKED,
  reason,
  detail,
});

const targets = () => getWorld().shellState.lastOutputTargets;

/** The running mode drives this output, or a picture of the preview does. No targets mean the strip, as in Rust. */
function drives(target: "usb" | "hue"): boolean {
  const pictured = sceneTargets();
  if (pictured !== null) return pictured.includes(target);
  const { mode } = getWorld().lighting;
  const driven = mode.targets?.length ? mode.targets : ["usb"];
  return mode.kind !== "off" && driven.includes(target);
}

/** The world has one health, and it tells of whatever is driven. */
function drivenStanding(): MockLightStanding {
  const { workerStopped, outputFailureCode } = runtimeHealth();
  if (workerStopped) return blocked(LIGHT_REASON.FAULT, "LIGHTING_WORKER_STOPPED");
  if (outputFailureCode !== null) return { ...just(LIGHT_STATE.SILENT), detail: outputFailureCode };
  return just(LIGHT_STATE.LIT);
}

function connectedStanding(strip: LedStrip): MockLightStanding {
  const tested = getWorld().testLights;
  const standing = (tested?.includes(strip.id) ?? drives("usb")) ? drivenStanding() : just(LIGHT_STATE.READY);
  const isHinted = strip.layout === undefined && (standing.state === LIGHT_STATE.LIT || standing.state === LIGHT_STATE.READY);
  return isHinted ? { ...standing, reason: LIGHT_REASON.SET_ZONE_COUNT } : standing;
}

function isConnected({ transport }: LedStrip): boolean {
  const { serial, wled } = getWorld();
  if (transport === null) return false;
  if (transport.kind === "wled") return wled.connectedHost === transport.sink.ip;
  return serial.connectedPort === transport.portName || (serial.beside ?? []).includes(transport.portName);
}

/** A test or a blink gets to it: it is switched on and connected, unless the panel says otherwise. */
export function isReachable(id: string): boolean {
  const { shellState, lightsSay } = getWorld();
  const light = lightRows().find((row) => row.id === id);
  if (light?.device) return light.on && (light.state === LIGHT_STATE.LIT || light.state === LIGHT_STATE.READY);
  if (!light?.on) return false;
  const said = lightsSay?.[id];
  if (said) {
    const lights: readonly LightRow["state"][] = [LIGHT_STATE.LIT, LIGHT_STATE.READY];
    return lights.includes(said.state) || said.reason === LIGHT_REASON.SET_ZONE_COUNT;
  }
  return stripsOf(shellState as ShellState).some((strip) => strip.id === id && isConnected(strip));
}

function stripStanding(strip: LedStrip, on: boolean): MockLightStanding {
  const { serial, wled } = getWorld();
  const { transport } = strip;
  if (transport === null) return blocked(LIGHT_REASON.NO_DEVICE);
  if (!on) return just(LIGHT_STATE.OFF);
  if (isConnected(strip)) return connectedStanding(strip);
  // One device is held at a time, and nothing asks for another by itself once one was.
  if (transport.kind === "wled") return just(wled.connectedHost === null ? LIGHT_STATE.OPENING : LIGHT_STATE.OFF);
  const port = serial.ports.find((listed) => listed.name === transport.portName);
  const code = serial.idleEntry?.portName === transport.portName ? serial.idleEntry.code : null;
  if (port === undefined || code === DEVICE_ERROR_CODES.PORT_NOT_FOUND) return { ...just(LIGHT_STATE.UNPLUGGED), detail: code };
  if (!opens(port)) return blocked(LIGHT_REASON.PORT_REFUSED, DEVICE_ERROR_CODES.PORT_UNSUPPORTED);
  if (code === null) return just(LIGHT_STATE.OPENING);
  if (code === SERIAL_CONNECT_STATUS.IO_ERROR) return blocked(LIGHT_REASON.PORT_IN_USE, code);
  if (code === "DISCONNECTED") return { ...just(LIGHT_STATE.OFF), detail: code };
  return blocked(LIGHT_REASON.FAULT, code);
}

function stripRow(strip: LedStrip, chosen: boolean): LightRow {
  const { serial, wled } = getWorld();
  const { transport } = strip;
  const port = transport?.kind === "serial" ? serial.ports.find((listed) => listed.name === transport.portName) : undefined;
  const sink = transport?.kind === "wled" ? transport.sink : undefined;
  const device = wled.devices.find((found) => found.host === sink?.ip);
  const { firmwareProfile, ...told } = strip.hardware;
  const usbBrand = firmwareProfile === FIRMWARE_PROFILE.ADALIGHT ? LIGHT_BRAND.ADALIGHT : LIGHT_BRAND.LUMASYNC;
  const on = transport !== null && strip.enabled && chosen;
  return {
    id: strip.id,
    brand: transport === null ? null : sink ? LIGHT_BRAND.WLED : usbBrand,
    name: strip.name ?? null,
    deviceName: port?.product ?? null,
    address: transport === null ? null : transport.kind === "wled" ? transport.sink.ip : transport.portName,
    on,
    enabled: strip.enabled,
    ...stripStanding(strip, on),
    layout: strip.layout ?? null,
    tape: strip.tape ?? null,
    hardware: told satisfies LightHardware,
    deviceZones: sink ? (device?.ledCount ?? sink.ledCount) : null,
    afterOff: null,
    firmware: port !== undefined && isConnected(strip) ? (mockFirmware(port) ?? null) : null,
    device: null,
  };
}

function hueStanding(on: boolean, paired: boolean, hasArea: boolean): MockLightStanding {
  const { hue } = getWorld();
  if (!on) return just(LIGHT_STATE.OFF);
  if (!paired) return blocked(LIGHT_REASON.NEEDS_PAIRING);
  if (!hasArea) return blocked(LIGHT_REASON.NO_LIGHTS);
  // A picture opens the stream for itself.
  if ((hue.streaming || sceneTargets() !== null) && drives("hue")) {
    return runtimeHealth().workerStopped ? blocked(LIGHT_REASON.FAULT, "LIGHTING_WORKER_STOPPED") : just(LIGHT_STATE.LIT);
  }
  if (hue.activeStreamerElsewhere) return { state: LIGHT_STATE.TAKEN, reason: LIGHT_REASON.OTHER_APP, detail: null };
  if (!hue.credentialValid) return blocked(LIGHT_REASON.NEEDS_PAIRING);
  if (!hue.reachable) return { state: LIGHT_STATE.SILENT, reason: LIGHT_REASON.NO_ANSWER, detail: null };
  return just(LIGHT_STATE.READY);
}

function hueRow(): LightRow | null {
  const { shellState } = getWorld();
  const { lastHueBridge: bridge, lastHueAreaId, hueAppKey, credentialStorageBackend } = shellState;
  const hasArea = Boolean(lastHueAreaId);
  const paired = Boolean(hueAppKey) || credentialStorageBackend === "keychain";
  if (!bridge?.ip || (!hasArea && !paired)) return null;
  const on = targets()?.includes("hue") ?? false;
  return {
    id: HUE_LIGHT_ID,
    brand: LIGHT_BRAND.HUE,
    name: null,
    deviceName: bridge.name || null,
    address: bridge.ip,
    on,
    enabled: true,
    ...hueStanding(on, paired, hasArea),
    layout: null,
    tape: null,
    hardware: {},
    deviceZones: null,
    afterOff: shellState.hueOffBehavior ?? "turnOff",
    firmware: null,
    device: null,
  };
}

export function lightRows(): LightRow[] {
  const { shellState, lightsSay } = getWorld();
  const chosen = targets()?.includes("usb") ?? true;
  const hue = hueRow();
  const strips = stripsOf(shellState as ShellState);
  const rows = [
    ...strips.map((strip) => stripRow(strip, chosen)),
    ...brandRows(shellState, [...strips.map(({ id }) => id), HUE_LIGHT_ID], getWorld().lighting.mode.kind !== "off"),
    ...(hue ? [hue] : []),
  ];
  return rows.map((row) => ({ ...row, ...lightsSay?.[row.id] }));
}

/** `lightsOn` and `lightsLit` of the lighting snapshot. */
export function lightCounts(): { lightsOn: number; lightsLit: number } {
  const on = lightRows().filter((row) => row.on && row.brand !== null);
  return { lightsOn: on.length, lightsLit: on.filter((row) => row.state === LIGHT_STATE.LIT).length };
}

/** The list now. A change nobody announced yet raises the revision here, as an answer of Rust's does. */
export function lightsSnapshot(): LightsSnapshot {
  const list = { lights: lightRows(), found: foundLights(), search: searchState(), offered: [...Object.values(LIGHT_BRAND), ...brandsOf().offered] };
  const key = JSON.stringify(list);
  if (key !== heldKey) {
    heldKey = key;
    revision += 1;
  }
  return { revision, ...list };
}

/** What the panel or a scenario said of a light no longer holds. */
export function forgetWhatItSays(id: string): void {
  mutate((w) => {
    const { [id]: _said, ...rest } = w.lightsSay ?? {};
    w.lightsSay = rest;
  });
}

export function installLightsAnnouncer(): void {
  let announced = lightsSnapshot().revision;
  subscribe(() => {
    const snapshot = lightsSnapshot();
    if (snapshot.revision === announced) return;
    announced = snapshot.revision;
    void emitMockEvent(LIGHTS_EVENTS.CHANGED, snapshot);
  });
}
