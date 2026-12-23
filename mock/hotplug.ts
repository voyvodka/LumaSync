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
 * `verify:mock-not-shipped` enforces exactly that. Importing these singletons
 * is the only way to reach the same instances the app holds — Vite dedupes by
 * resolved path, so there is one bus per tab.
 */

import { connectionEvents } from "../src/features/device/connectionEvents";
import {
  DEVICE_COMMANDS,
  DEVICE_ERROR_CODES,
  DEVICE_EVENTS,
  type SerialPortsChangedEvent,
  type WledUdpSinkConfig,
} from "../src/shared/contracts/device";
import { emitMockEvent } from "./events";
import { deviceHandlers } from "./handlers/device";
import { dropLocalOutput, localOutputConnected } from "./handlers/lighting";
import { wledSinkEvents } from "../src/features/device/wledSinkEvents";
import type { ShellState } from "../src/shared/contracts/shell";
import { withSerialTransport, withoutWledDevice, withWledTransport } from "../src/features/strips/model/stripWrites";
import { getWorld, mutate } from "./state";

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

/**
 * Reject the persisted port at boot, the way the allowlist does.
 *
 * `unsupportedReason` is the narrow signal that means "USB is structurally
 * unavailable this session", and App drops `usb` from the output targets on
 * it. Transient failures deliberately do not set it, so forcing a generic
 * connect failure through the panel reaches a different path than this does.
 */
export function rejectSerialPort(
  portName: string,
  reason: "PORT_UNSUPPORTED" | "PORT_NOT_FOUND",
): void {
  mutate((w) => {
    w.serial.connectedPort = null;
  });
  connectionEvents.emit({ portName, connected: false, unsupportedReason: reason });
}

/** Bind or unbind the WLED panel, announcing it the way boot restore does. */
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
    const strips = bound
      ? withWledTransport(w.shellState as ShellState, sink)
      : withoutWledDevice(w.shellState as ShellState, sink.ip);
    w.shellState = { ...w.shellState, ...strips };
  });

  // `no-saved-device` rather than a synthetic failure: unbinding is not an
  // error, and a `failed` outcome would make the picker render a fault the
  // user did not cause.
  wledSinkEvents.publish(bound ? { kind: "restored", sink } : { kind: "no-saved-device" });
}
