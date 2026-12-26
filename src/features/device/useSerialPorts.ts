import { useCallback, useEffect, useRef, useState } from "react";

import type { HealthCheckView, SerialBaud } from "@/shared/contracts/device";

import { listSerialPorts, runSerialHealthCheck, type SerialPortDescriptor } from "./deviceConnectionApi";
import { listenSerialPortsChanged } from "./deviceEventsApi";
import { firmwareProfileEvents } from "./firmwareProfileEvents";
import type { DevicePort } from "./types";

/** Kept here and not in the page, which is gone as soon as another device's opens. */
export interface PortHealthCheck extends HealthCheckView {
  /** `checkSetupOf` the strip as it was checked. */
  madeWith: string;
}

export interface SerialPorts {
  /** What is plugged in, the ports LumaSync does not open among it. */
  ports: readonly DevicePort[];
  /** The port being checked, while one is: one at a time. */
  checkingPort: string | null;
  /** The last check of each port. */
  healthChecks: Readonly<Partial<Record<string, PortHealthCheck>>>;
  /** At `baudRate` when one is given, else at the default speed. `madeWith` is kept with the result. */
  runHealthCheck: (port: string, madeWith: string, baudRate?: SerialBaud) => Promise<void>;
}

// `isSupported` is Rust's VID/PID allowlist and the boards the user allowed: never filter on a raw id here.
function toDevicePort({ name, isSupported, usb }: SerialPortDescriptor): DevicePort {
  return {
    portName: name,
    isSupported,
    vid: usb?.vid,
    pid: usb?.pid,
    manufacturer: usb?.manufacturer ?? undefined,
    product: usb?.product ?? undefined,
    serialNumber: usb?.serialNumber ?? undefined,
  };
}

/** The serial ports as the system lists them, and the health check of one. Which of them a light is on, and how
 *  it is, are the list's to say. */
export function useSerialPorts(): SerialPorts {
  const [ports, setPorts] = useState<readonly DevicePort[]>([]);
  useEffect(() => {
    let live = true;
    // An event is newer than a listing asked for before it.
    let heard = false;
    const listening = listenSerialPortsChanged((event) => {
      heard = true;
      if (live) setPorts(event.ports.map(toDevicePort));
    }).catch((error: unknown) => {
      console.error("[LumaSync] listening for serial port changes failed:", error);
      return null;
    });
    void listening
      .then(() => listSerialPorts())
      .then((listed) => {
        if (live && !heard) setPorts(listed.ports.map(toDevicePort));
      })
      .catch((error: unknown) => console.error("[LumaSync] listing the serial ports failed:", error));
    return () => {
      live = false;
      void listening.then((stop) => stop?.());
    };
  }, []);

  const [checkingPort, setCheckingPort] = useState<string | null>(null);
  const [healthChecks, setHealthChecks] = useState<SerialPorts["healthChecks"]>({});
  const checking = useRef(false);
  const runHealthCheck = useCallback(async (port: string, madeWith: string, baudRate?: SerialBaud) => {
    if (checking.current) return;
    checking.current = true;
    setCheckingPort(port);
    try {
      const result = await runSerialHealthCheck(port, baudRate);
      setHealthChecks((current) => ({ ...current, [port]: { ...result, madeWith } }));
      firmwareProfileEvents.emit({
        portName: port,
        advertisedFirmwareProfile: result.advertisedFirmwareProfile ?? undefined,
        advertisedPixelLayout: result.firmware?.pixelLayout,
      });
    } catch (error) {
      console.error("[LumaSync] the health check could not be completed:", error);
    } finally {
      checking.current = false;
      setCheckingPort(null);
    }
  }, []);

  return { ports, checkingPort, healthChecks, runHealthCheck };
}
