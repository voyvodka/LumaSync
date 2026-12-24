import { describe, expect, it, vi } from "vitest";

import type { SerialPortsChangedEvent } from "@/shared/contracts/device";
import type { SerialPortListResponse } from "../deviceConnectionApi";
import { createDeviceConnectionController } from "../state/deviceConnectionController";
import { fakeRegistry, withRegistry } from "./support/fakeRegistry";
import type { DeviceConnectionControllerDeps } from "../state/connectionTypes";

const PORT = {
  name: "COM3",
  kind: "usb",
  isSupported: true,
  supportReason: "Supported USB serial adapter",
  usb: { vid: 0x1a86, pid: 0x7523, manufacturer: "QinHeng", product: "USB Serial", serialNumber: null },
};

const list = (ports: SerialPortListResponse["ports"]): SerialPortListResponse => ({
  status: { code: "LIST_PORTS_OK", message: "ok", details: null },
  ports,
});

function build() {
  let emitWatch: (event: SerialPortsChangedEvent) => void = () => {};
  const registry = fakeRegistry({ connected: "COM3" });
  const connectSerialPort = vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>();
  const controller = createDeviceConnectionController(withRegistry({
    listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(list([PORT])),
    connectSerialPort,
    persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
    initialLastSuccessfulPort: "COM3",
    listenSerialPortsChanged: async (handler) => {
      emitWatch = handler;
      return () => {};
    },
  }, registry));
  // Rust announces the registry before the ports, so a reader sees the loss first.
  const watch = (appeared: string[], lost: string[], { registryLoses = true } = {}) => {
    if (registryLoses) for (const port of lost) registry.unplug(port);
    emitWatch({ ports: lost.length ? [] : [PORT], appeared, lost });
  };
  return { controller, connectSerialPort, watch, registry };
}

describe("following the serial port watcher", () => {
  // Rust brings it back; a window that opened the port as well would be a second open.
  it("drops the connection when the connected port goes, and never connects it itself", async () => {
    const { controller, connectSerialPort, watch, registry } = build();
    await controller.initialize();
    expect(controller.getState().connectedPort).toBe("COM3");

    watch([], ["COM3"]);
    expect(controller.getState().connectedPort).toBeNull();
    expect(controller.getState().ports).toEqual([]);
    expect(controller.getState().statusCard?.code).toBe("PORT_NOT_FOUND");

    watch(["COM3"], []);
    expect(controller.getState().ports).toHaveLength(1);
    registry.connect("COM3");
    expect(controller.getState().connectedPort).toBe("COM3");
    expect(connectSerialPort).not.toHaveBeenCalled();
  });

  // Rust leaves a connect that finished after the listing in place; the UI must agree with it.
  it("keeps a connection Rust kept past the listing", async () => {
    const { controller, watch } = build();
    await controller.initialize();

    watch([], ["COM3"], { registryLoses: false });

    expect(controller.getState().connectedPort).toBe("COM3");
  });
});
