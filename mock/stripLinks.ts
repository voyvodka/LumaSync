/** The strips the world is connected to: one WLED device, and any number of ports. */
import type { LedStrip } from "../src/shared/contracts/strips";
import { getWorld, mutate } from "./state";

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
    const opens = serial.ports.some((listed) => listed.name === port && listed.supported);
    if (!opens || serial.connectedPort === port || beside.includes(port)) return false;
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
