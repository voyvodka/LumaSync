/** The strips the world is connected to: one WLED device, and any number of ports. */
import { stripsOf } from "../src/features/strips/model/stripSelectors";
import type { ShellState } from "../src/shared/contracts/shell";
import type { LedStrip, StripTransport } from "../src/shared/contracts/strips";
import { opens } from "./found";
import { getWorld, mutate } from "./state";

const isOn = (strip: LedStrip, device: StripTransport) =>
  device.kind === "wled"
    ? strip.transport?.kind === "wled" && strip.transport.sink.ip === device.sink.ip
    : strip.transport?.kind === "serial" && strip.transport.portName === device.portName;

/** The saved strips with one switched on on `device`: its own, else the first without a device, else a new one.
 *  Cables and a WLED device do not run together, so the other kind is switched off. */
export function withStripOn(state: ShellState, device: StripTransport): Pick<ShellState, "ledStrips"> {
  const strips = [...stripsOf(state)];
  const own = strips.findIndex((strip) => isOn(strip, device));
  let at = own !== -1 ? own : strips.findIndex(({ transport }) => transport === null);
  if (at === -1) at = strips.push({ id: `strip-${strips.length + 1}`, enabled: true, transport: device, hardware: {} }) - 1;
  strips[at] = { ...strips[at]!, transport: device, enabled: true };
  const beside = ({ transport }: LedStrip) => device.kind === "serial" && transport?.kind === "serial";
  return { ledStrips: strips.map((strip, index) => (index === at || beside(strip) ? strip : { ...strip, enabled: false })) };
}

/** The first saved port, whether or not its strip is on. */
export function savedPort(state: ShellState): string | undefined {
  for (const { transport } of stripsOf(state)) if (transport?.kind === "serial") return transport.portName;
  return undefined;
}

/** `true` when it was connected and nothing else is. */
export function letGo({ transport }: LedStrip): boolean {
  const { serial, wled } = getWorld();
  if (transport?.kind === "serial") {
    const beside = (serial.beside ?? []).filter((port) => port !== transport.portName);
    const first = serial.connectedPort === transport.portName;
    if (!first && beside.length === (serial.beside ?? []).length) return false;
    mutate((w) => {
      w.serial.connectedPort = first ? (beside.shift() ?? null) : serial.connectedPort;
      w.serial.beside = beside;
    });
  } else {
    if (transport === null || wled.connectedHost !== transport.sink.ip) return false;
    mutate((w) => {
      w.wled.connectedHost = null;
    });
  }
  const now = getWorld();
  return now.serial.connectedPort === null && now.wled.connectedHost === null;
}

/** One try. `true` when it is connected by it. */
export function connect({ transport }: LedStrip): boolean {
  const { serial, wled } = getWorld();
  if (transport?.kind === "serial") {
    const beside = serial.beside ?? [];
    const port = transport.portName;
    const isOpened = serial.ports.some((listed) => listed.name === port && opens(listed));
    if (!isOpened || serial.connectedPort === port || beside.includes(port)) return false;
    mutate((w) => {
      if (serial.connectedPort === null) w.serial.connectedPort = port;
      else w.serial.beside = [...beside, port];
      w.serial.idleEntry = null;
    });
    return true;
  }
  if (transport === null || wled.connectedHost !== null) return false;
  if (!wled.devices.some(({ host }) => host === transport.sink.ip)) return false;
  mutate((w) => {
    w.wled.connectedHost = transport.sink.ip;
  });
  return true;
}
