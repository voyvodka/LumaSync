/**
 * What a light can be made of, as the world has it: every port LumaSync opens that is plugged in, the
 * WLED devices while a search runs, and the ones a typed address found until it ends.
 */
import {
  DEVICE_ERROR_CODES,
  FIRMWARE_PROFILE,
  SERIAL_CONNECT_STATUS,
  WLED_STATUS,
  type UsbBoard,
} from "../src/shared/contracts/device";
import {
  LIGHT_BRAND,
  LIGHT_REASON,
  LIGHT_SEARCH_STATE,
  LIGHT_STATE,
  type FoundLight,
  type LightReason,
  type LightSearchState,
  type UsbLightBrand,
} from "../src/shared/contracts/lights";
import type { ShellState } from "../src/shared/contracts/shell";
import type { LedStrip, StripTransport } from "../src/shared/contracts/strips";
import { stripsOf } from "../src/features/strips/model/stripSelectors";
import { foundOfBrands } from "./brandLights";
import { getWorld, type MockSerialPort, type MockWledDevice, type MockWorld } from "./state";

type Found = { kind: "serial"; port: MockSerialPort; allowed?: UsbBoard } | { kind: "wled"; device: MockWledDevice };

const strips = () => stripsOf(getWorld().shellState as ShellState);

export const searchState = (): LightSearchState => getWorld().lightSearch ?? LIGHT_SEARCH_STATE.IDLE;

const idOf = (found: Found) => (found.kind === "serial" ? `usb:${found.port.name}` : `wled:${found.device.host}`);

const isOn = (transport: StripTransport | null, found: Found) =>
  found.kind === "serial"
    ? transport?.kind === "serial" && transport.portName === found.port.name
    : transport?.kind === "wled" && transport.sink.ip === found.device.host;

/** Its cable is out by the panel's word, though the world lists the port. */
const saidUnplugged = ({ id }: LedStrip) => getWorld().lightsSay?.[id]?.state === LIGHT_STATE.UNPLUGGED;

/** A board nobody knows is opened for the strip the user said it is, while that strip is on it. */
export const opens = ({ name, supported }: MockSerialPort): boolean =>
  supported || strips().some(({ transport }) => transport?.kind === "serial" && transport.portName === name && transport.allowedBoard !== undefined);

function present(): Found[] {
  const { serial, wled, foundAt = [] } = getWorld();
  const listening = searchState() === LIGHT_SEARCH_STATE.LISTENING;
  const ports = serial.ports.filter(
    (port) =>
      opens(port) && !strips().some((strip) => strip.transport?.kind === "serial" && strip.transport.portName === port.name && saidUnplugged(strip)),
  );
  const devices = wled.devices.filter(({ host }) => listening || foundAt.includes(host));
  return [
    ...ports.map((port): Found => ({ kind: "serial", port })),
    ...devices.map((device): Found => ({ kind: "wled", device })),
  ];
}

/** The one strip of this kind whose device is not there, or that has none. */
function missing({ kind }: Found): string | null {
  const { serial, wled } = getWorld();
  const gone = strips().filter((strip) => {
    const { transport } = strip;
    if (transport === null) return true;
    if (transport.kind !== kind) return false;
    if (transport.kind === "wled") return !wled.devices.some(({ host }) => host === transport.sink.ip);
    return saidUnplugged(strip) || !serial.ports.some(({ name }) => name === transport.portName);
  });
  return gone.length === 1 ? gone[0]!.id : null;
}

export function foundLights(): FoundLight[] {
  const ofStrips = present().map((found): FoundLight => {
    const lightId = strips().find(({ transport }) => isOn(transport, found))?.id ?? null;
    const serial = found.kind === "serial";
    return {
      foundId: idOf(found),
      brands: serial ? [LIGHT_BRAND.LUMASYNC, LIGHT_BRAND.ADALIGHT] : [LIGHT_BRAND.WLED],
      deviceName: serial ? found.port.product : found.device.name,
      model: null,
      variant: null,
      address: serial ? found.port.name : found.device.host,
      part: null,
      partKind: null,
      usb: null,
      needs: null,
      deviceZones: serial ? null : found.device.ledCount,
      lightId,
      maybeLightId: lightId === null ? missing(found) : null,
    };
  });
  return [...ofStrips, ...foundOfBrands(getWorld().foundAt ?? [], searchState())];
}

/** `allowed` is the yes to a board nobody knows; with another one on the port nothing is there to add. */
export function foundById(id: string, allowed?: UsbBoard): Found | undefined {
  const is = ({ vid, pid, serialNumber }: MockSerialPort, board: UsbBoard) =>
    vid === board.vid && pid === board.pid && (serialNumber ?? null) === board.serialNumber;
  const port = allowed && getWorld().serial.ports.find((each) => !opens(each) && `usb:${each.name}` === id && is(each, allowed));
  if (port !== undefined) return { kind: "serial", port, allowed };
  return present().find((found) => idOf(found) === id);
}

const PORT_TROUBLE: Partial<Record<MockSerialPort["connectOutcome"], LightReason>> = {
  IO_ERROR: LIGHT_REASON.PORT_IN_USE,
  PERMISSION_DENIED: LIGHT_REASON.PERMISSION_DENIED,
  REPLUG_REQUIRED: LIGHT_REASON.REPLUG,
};

/** Why it cannot be opened, with the code Rust gives for it; `null` when it can. */
export function troubleOf(found: Found): { reason: LightReason; detail: string } | null {
  if (found.kind === "wled") {
    const answers = !getWorld().wled.silent?.includes(found.device.host);
    return answers ? null : { reason: LIGHT_REASON.NO_ANSWER, detail: WLED_STATUS.BRIDGE_UNREACHABLE };
  }
  const { connectOutcome } = found.port;
  if (!opens(found.port) && found.allowed === undefined) return { reason: LIGHT_REASON.PORT_REFUSED, detail: DEVICE_ERROR_CODES.PORT_UNSUPPORTED };
  if (connectOutcome === "OK") return null;
  return { reason: PORT_TROUBLE[connectOutcome] ?? LIGHT_REASON.FAULT, detail: SERIAL_CONNECT_STATUS[connectOutcome] };
}

/**
 * `strip` on what was found. What the user says of a USB controller counts first, then what it answers; a
 * silent one keeps the brand the strip has, and is Adalight where it never had one.
 */
export function movedOnto(strip: LedStrip, found: Found, brand?: UsbLightBrand): LedStrip {
  if (found.kind === "wled") {
    const { host: ip, port, ledCount, protocol } = found.device;
    return { ...strip, transport: { kind: "wled", sink: { ip, port, ledCount, protocol } } };
  }
  const said = brand && (brand === LIGHT_BRAND.ADALIGHT ? FIRMWARE_PROFILE.ADALIGHT : FIRMWARE_PROFILE.LUMASYNC_V1);
  // A strip saved on a cable with no brand reads as LumaSync.
  const had = strip.hardware.firmwareProfile ?? (strip.transport?.kind === "serial" ? FIRMWARE_PROFILE.LUMASYNC_V1 : undefined);
  const firmwareProfile = said ?? found.port.firmwareProfile ?? had ?? FIRMWARE_PROFILE.ADALIGHT;
  return {
    ...strip,
    transport: { kind: "serial", portName: found.port.name, ...(found.allowed ? { allowedBoard: found.allowed } : {}) },
    hardware: { ...strip.hardware, firmwareProfile },
  };
}

/** What a search on this computer comes to, unless the world says it cannot run. */
export const searchEnd = ({ searchComesTo }: MockWorld): LightSearchState => searchComesTo ?? LIGHT_SEARCH_STATE.LISTENING;
