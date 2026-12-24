import { describe, expect, it, vi } from "vitest";

import { FIRMWARE_PROFILE } from "@/shared/contracts/device";
import type { ShellState } from "@/shared/contracts/shell";
import { primaryStripOf, savedSerialPort } from "@/features/strips/model/stripSelectors";
import { fakeRegistry, withRegistry } from "./support/fakeRegistry";
import { listResponse } from "./support/portList";
import { createConnectionEventBus } from "../connectionEvents";
import { persistSerialPort } from "../outputChannelPersistence";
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

  // A silent controller takes seconds to answer, and nothing holds the user on the page meanwhile.
  it("finishes an add whose page has gone by the time the port answers", async () => {
    let state = {} as ShellState;
    const registry = fakeRegistry();
    registry.bindWled("192.168.1.42");
    let answer!: (status: Awaited<ReturnType<DeviceConnectionControllerDeps["connectSerialPort"]>>) => void;
    const releaseOtherOutputs = vi.fn<NonNullable<DeviceConnectionControllerDeps["releaseOtherOutputs"]>>(async () => {});
    const connectionEvents = createConnectionEventBus();
    const connected = vi.fn<(event: { portName: string }) => void>();
    connectionEvents.subscribe(connected);
    const controller = createDeviceConnectionController(withRegistry({
      listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(listResponse([])),
      connectSerialPort: () => new Promise((resolve) => {
        answer = resolve;
      }),
      persistLastSuccessfulPort: (portName, firmware) =>
        persistSerialPort(
          async (update) => {
            state = { ...state, ...update(state) };
            return state;
          },
          portName,
          firmware,
        ),
      releaseOtherOutputs,
      connectionEvents,
    }, registry));

    await controller.initialize();
    controller.selectPort("COM3");
    const adding = controller.connectSelectedPort();
    controller.dispose();
    answer({
      connected: true,
      portName: "COM3",
      updatedAtUnixMs: 1,
      status: { code: "CONNECT_OK", message: "ok", details: null },
    });

    await expect(adding).resolves.toBe(true);
    expect(savedSerialPort(state)).toBe("COM3");
    expect(primaryStripOf(state)?.hardware.firmwareProfile).toBe(FIRMWARE_PROFILE.ADALIGHT);
    expect(connected).toHaveBeenCalledWith({ portName: "COM3" });
    expect(releaseOtherOutputs).toHaveBeenCalledWith({ kind: "serial", portName: "COM3" });
  });
});
