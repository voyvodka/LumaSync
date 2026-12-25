/**
 * Plugging and unplugging, as the app actually experiences it.
 *
 * Editing `world.serial.connectedPort` in the panel does nothing on its own,
 * and that is not a bug in the panel — it is how the app works. The app hears
 * of a cable only through Rust's announcements: the local-output registry
 * (`device://local-outputs-changed`, sent by `mock/localOutputs.ts` whenever the
 * world changes it) and then the serial port watcher
 * (`device://serial-ports-changed`), and of what the lighting did about it through
 * the lighting snapshot. Without them the hot-plug edge — the disconnect toast,
 * `usb` leaving the active targets — was unreachable from the mock entirely.
 *
 * These helpers flip the world and send what Rust would, in Rust's order, so the
 * app takes the identical route: follow the registry, reconcile, react.
 *
 * **Direction matters.** `mock/` importing `src/` is fine and already
 * pervasive; the ship-safety rule is that `src/` must never name `mock/`, and
 * `verify:mock-not-shipped` enforces exactly that.
 */

import {
  DEVICE_COMMANDS,
  DEVICE_ERROR_CODES,
  DEVICE_EVENTS,
  type SerialPortsChangedEvent,
  type WledUdpSinkConfig,
} from "../src/shared/contracts/device";
import { announceDisplays } from "./displayEvents";
import { emitMockEvent } from "./events";
import { deviceHandlers } from "./handlers/device";
import { dropLocalOutput, localOutputConnected, refuseLocalOutput } from "./handlers/lighting";
import type { ShellState } from "../src/shared/contracts/shell";
import { withSerialTransport, withWledTransport } from "../src/features/strips/model/stripWrites";
import { stripsOf } from "../src/features/strips/model/stripSelectors";
import { getWorld, mutate, type MockDisplay } from "./state";

/**
 * Plug a strip in and connect it, or pull the cable.
 *
 * `portName` is required to unplug as well as to plug in: the watcher names the
 * port that changed, and a listener keyed on a different port must not react to
 * someone else's cable.
 */
export function setSerialConnected(portName: string, connected: boolean): void {
  // The registry announces from inside `mutate`, so it reaches the app before the ports do.
  mutate((w) => {
    if (connected && w.serial.connectedPort === null) {
      w.serial.connectedFirst = w.wled.connectedHost !== null ? "wled" : "serial";
    }
    w.serial.connectedPort = connected ? portName : null;
    w.serial.idleEntry = connected ? null : { portName, code: DEVICE_ERROR_CODES.PORT_NOT_FOUND };
    if (connected) {
      w.shellState = { ...w.shellState, ...withSerialTransport(w.shellState as ShellState, portName) };
    }
  });
  announcePortsChanged(connected ? [portName] : [], connected ? [] : [portName]);
  // The lighting last, as in Rust: with another output left the mode moves onto it.
  if (connected) localOutputConnected();
  else if (getWorld().wled.connectedHost === null) dropLocalOutput("unplugged");
}

/**
 * A cable plugged in that no strip is on yet: the port joins the list and the watcher says so,
 * with nothing connected. What the Devices rail shows as a found controller.
 */
export function plugPort(port: ReturnType<typeof getWorld>["serial"]["ports"][number]): void {
  mutate((w) => {
    w.serial.ports.push(port);
  });
  announcePortsChanged([port.name], []);
}

/** The port watcher's event, with the list as `list_serial_ports` now answers it. */
function announcePortsChanged(appeared: string[], lost: string[]): void {
  const event: SerialPortsChangedEvent = {
    ports: deviceHandlers[DEVICE_COMMANDS.LIST_PORTS]().ports,
    appeared,
    lost,
  };
  void emitMockEvent(DEVICE_EVENTS.SERIAL_PORTS_CHANGED, event);
}

/** Refuse the saved port, the way the launch does: `usb` leaves the session and nothing is saved. */
export function rejectSerialPort(
  portName: string,
  reason: "PORT_UNSUPPORTED" | "CONNECT_IO_ERROR",
): void {
  mutate((w) => {
    w.serial.connectedPort = null;
    w.serial.idleEntry = { portName, code: reason };
  });
  if (getWorld().wled.connectedHost === null) refuseLocalOutput();
}

/** A display plugged in or switched on. The first in the world's list is the main one. */
export function plugDisplay(display: MockDisplay): void {
  mutate((w) => {
    w.displays = [...w.displays.filter((d) => d.id !== display.id), display];
  });
  announceDisplays();
}

/** A display unplugged: the choice stays saved, as in Rust. */
export function unplugDisplay(id: string): void {
  mutate((w) => {
    w.displays = w.displays.filter((d) => d.id !== id);
  });
  announceDisplays();
}

/** Bind or unbind the WLED panel, the way the launch's bind or a Forget does. */
export function setWledBound(host: string, bound: boolean): void {
  const device = getWorld().wled.devices.find((d) => d.host === host);
  if (device === undefined) return;

  const sink: WledUdpSinkConfig = {
    ip: device.host,
    port: device.port,
    ledCount: device.ledCount,
    protocol: device.protocol,
  };

  mutate((w) => {
    if (bound && w.wled.connectedHost === null) {
      w.serial.connectedFirst = w.serial.connectedPort !== null ? "serial" : "wled";
    }
    w.wled.connectedHost = bound ? host : null;
    const state = w.shellState as ShellState;
    const strips = bound
      ? withWledTransport(state, sink)
      : { ledStrips: stripsOf(state).filter(({ transport }) => transport?.kind !== "wled" || transport.sink.ip !== sink.ip) };
    w.shellState = { ...w.shellState, ...strips };
  });

  if (bound) localOutputConnected();
  else if (getWorld().serial.connectedPort === null) dropLocalOutput("released");
}
