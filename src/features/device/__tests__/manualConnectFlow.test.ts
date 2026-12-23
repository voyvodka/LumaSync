import { describe, expect, it, vi } from "vitest";

import { withRegistry } from "./support/fakeRegistry";
import { listResponse } from "./support/portList";
import { createDeviceConnectionController } from "../state/deviceConnectionController";
import type { DeviceConnectionControllerDeps } from "@/features/device/state/connectionTypes";

describe("manual connect flow", () => {
  it("resolves initial selection to remembered successful port when present", async () => {
    const controller = createDeviceConnectionController(withRegistry({
      listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(
        listResponse([
          {
            name: "COM3",
            kind: "usb",
            isSupported: true,
            supportReason: "Supported USB serial adapter",
            usb: {
              vid: 0x1a86,
              pid: 0x7523,
              manufacturer: null,
              product: null,
              serialNumber: null,
            },
          },
          {
            name: "COM7",
            kind: "unknown",
            isSupported: false,
            supportReason: "Unknown serial port type",
            usb: null,
          },
        ]),
      ),
      connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>(),
      persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
      initialLastSuccessfulPort: "COM7",
    }));

    await controller.initialize();

    expect(controller.getState().selectedPort).toBe("COM7");
  });

  it("does not connect on selection change; connects only on explicit handler", async () => {
    const connectSerialPort = vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>().mockResolvedValue({
      connected: true,
      portName: "COM3",
      updatedAtUnixMs: Date.now(),
      status: {
        code: "CONNECT_OK",
        message: "Serial port connection attempt succeeded.",
        details: null,
      },
    });
    const controller = createDeviceConnectionController(withRegistry({
      listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(
        listResponse([
          {
            name: "COM3",
            kind: "usb",
            isSupported: true,
            supportReason: "Supported USB serial adapter",
            usb: {
              vid: 0x1a86,
              pid: 0x7523,
              manufacturer: null,
              product: null,
              serialNumber: null,
            },
          },
        ]),
      ),
      connectSerialPort,
      persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
    }));

    await controller.initialize();
    controller.selectPort("COM3");

    expect(connectSerialPort).not.toHaveBeenCalled();

    await controller.connectSelectedPort();

    expect(connectSerialPort).toHaveBeenCalledTimes(1);
    expect(controller.getState().status).toBe("connected");
    expect(controller.getState().connectedPort).toBe("COM3");
    expect(controller.getState().selectedPort).toBe("COM3");
  });

  it("releases the operation gate and surfaces a coded error when connect rejects", async () => {
    const connectSerialPort = vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>().mockRejectedValue(new Error("device disconnected"));
    const controller = createDeviceConnectionController(withRegistry({
      listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(
        listResponse([
          {
            name: "COM3",
            kind: "usb",
            isSupported: true,
            supportReason: "Supported USB serial adapter",
            usb: {
              vid: 0x1a86,
              pid: 0x7523,
              manufacturer: null,
              product: null,
              serialNumber: null,
            },
          },
        ]),
      ),
      connectSerialPort,
      persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
    }));

    await controller.initialize();
    controller.selectPort("COM3");

    // The Devices page adds a strip to the roster only on `true`.
    await expect(controller.connectSelectedPort()).resolves.toBe(false);

    expect(connectSerialPort).toHaveBeenCalledTimes(1);
    expect(controller.getState().activeOperation).toBe("idle");
    expect(controller.getState().isConnecting).toBe(false);
    expect(controller.getState().status).toBe("error");
    expect(controller.getState().statusCard?.variant).toBe("error");
    expect(controller.getState().statusCard?.code).toBe("CONNECT_FAILED");

    // The gate must be released: a follow-up connect attempt has to actually
    // run rather than being swallowed by a still-stuck activeOperation.
    connectSerialPort.mockResolvedValueOnce({
      connected: true,
      portName: "COM3",
      updatedAtUnixMs: Date.now(),
      status: {
        code: "CONNECT_OK",
        message: "Serial port connection attempt succeeded.",
        details: null,
      },
    });

    await expect(controller.connectSelectedPort()).resolves.toBe(true);

    expect(connectSerialPort).toHaveBeenCalledTimes(2);
    expect(controller.getState().status).toBe("connected");
    expect(controller.getState().connectedPort).toBe("COM3");
  });

  // An uncoded rejection used to be the only kind: its code is kept now, so
  // the banner can say "port busy" in Turkish instead of Rust's English.
  it("keeps the code of a coded rejection", async () => {
    const controller = createDeviceConnectionController(withRegistry({
      listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(
        listResponse([
          {
            name: "COM3",
            kind: "usb",
            isSupported: true,
            supportReason: "Supported USB serial adapter",
            usb: { vid: 0x1a86, pid: 0x7523, manufacturer: null, product: null, serialNumber: null },
          },
        ]),
      ),
      connectSerialPort: vi
        .fn<DeviceConnectionControllerDeps["connectSerialPort"]>()
        .mockRejectedValue("CONNECT_PERMISSION_DENIED: Resource busy (os error 16)"),
      persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
    }));

    await controller.initialize();
    controller.selectPort("COM3");
    await expect(controller.connectSelectedPort()).resolves.toBe(false);

    expect(controller.getState().statusCard).toMatchObject({
      variant: "error",
      code: "CONNECT_PERMISSION_DENIED",
      details: "Resource busy (os error 16)",
    });
  });

});
