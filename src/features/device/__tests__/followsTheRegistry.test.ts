import { describe, expect, it, vi } from "vitest";

import type { SerialPortListResponse } from "../deviceConnectionApi";
import { fakeRegistry, withRegistry } from "./support/fakeRegistry";
import { listResponse } from "./support/portList";
import { createDeviceConnectionController } from "../state/deviceConnectionController";
import { createConnectionEventBus, type ConnectionEvent } from "../connectionEvents";
import type { DeviceConnectionControllerDeps } from "@/features/device/state/connectionTypes";

/**
 * A successful pair in one controller must reach the sibling controllers, so the App-level hook
 * (Lights, the lights bar) flips `isConnected` without a WebView reload. They all follow the registry.
 */

const SUPPORTED_PORT = {
  name: "COM3",
  kind: "usb",
  isSupported: true,
  supportReason: "Supported USB serial adapter",
  usb: {
    vid: 0x1a86,
    pid: 0x7523,
    manufacturer: "QinHeng",
    product: "USB Serial",
    serialNumber: null,
  },
};

describe("sibling controllers stay in step", () => {
  it("emits a connection event after a manual pair succeeds", async () => {
    const events = createConnectionEventBus();
    const observed: ConnectionEvent[] = [];
    events.subscribe((event) => observed.push(event));

    const controller = createDeviceConnectionController(withRegistry({
      listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(listResponse([SUPPORTED_PORT])),
      connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>().mockResolvedValue({
        connected: true,
        portName: "COM3",
        updatedAtUnixMs: Date.now(),
        status: { code: "CONNECT_OK", message: "Connected", details: null },
      }),
      persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
      connectionEvents: events,
    }));

    await controller.initialize();
    controller.selectPort("COM3");
    await controller.connectSelectedPort();

    expect(observed).toEqual([{ portName: "COM3" }]);
  });

  it("a pair in one mount reaches the other through the registry", async () => {
    const registry = fakeRegistry();
    const connected = vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>().mockResolvedValue({
      connected: true,
      portName: "COM3",
      updatedAtUnixMs: Date.now(),
      status: { code: "CONNECT_OK", message: "Connected", details: null },
    });
    const deps = {
      listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(listResponse([SUPPORTED_PORT])),
      persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
    };
    const devices = createDeviceConnectionController(withRegistry({ ...deps, connectSerialPort: connected }, registry));
    const shell = createDeviceConnectionController(
      withRegistry({ ...deps, connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>() }, registry),
    );
    await devices.initialize();
    await shell.initialize();
    expect(shell.getState().connectedPort).toBeNull();

    devices.selectPort("COM3");
    await devices.connectSelectedPort();

    expect(shell.getState().connectedPort).toBe("COM3");
    expect(shell.getState().status).toBe("connected");
  });

  it("a disposed controller no longer follows the registry", async () => {
    const registry = fakeRegistry();
    const controller = createDeviceConnectionController(withRegistry({
      listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(listResponse([SUPPORTED_PORT])),
      connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>(),
      persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
    }, registry));
    await controller.initialize();

    controller.dispose();
    registry.connect("COM3");

    expect(controller.getState().connectedPort).toBeNull();
  });
});

describe("the registry decides what is connected", () => {
  const base = () => ({
    listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(
      listResponse([SUPPORTED_PORT, { ...SUPPORTED_PORT, name: "COM4" }]),
    ),
    persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
  });

  // Rust keeps driving COM3 when an attempt on COM4 fails; the UI used to read nothing connected.
  it("a failed attempt on another port leaves the connected strip connected", async () => {
    const registry = fakeRegistry({ connected: "COM3" });
    const controller = createDeviceConnectionController(withRegistry({
      ...base(),
      connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>().mockResolvedValue({
        connected: false,
        portName: null,
        updatedAtUnixMs: Date.now(),
        status: { code: "CONNECT_IO_ERROR", message: "busy", details: null },
      }),
    }, registry));
    await controller.initialize();

    controller.selectPort("COM4");
    expect(await controller.connectSelectedPort()).toBe(false);

    expect(controller.getState().connectedPort).toBe("COM3");
    expect(controller.getState().statusCard?.code).toBe("CONNECT_IO_ERROR");
  });

  it("a strip let go of for another output reads as information, not a failure", async () => {
    const registry = fakeRegistry({ connected: "COM3" });
    const controller = createDeviceConnectionController(withRegistry({
      ...base(),
      connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>(),
    }, registry));
    await controller.initialize();

    registry.bindWled("192.168.1.42");
    expect(controller.getState().connectedPort).toBe("COM3");
    registry.release("COM3");

    expect(controller.getState().connectedPort).toBeNull();
    expect(controller.getState().statusCard).toMatchObject({ variant: "info", code: "DISCONNECTED" });
  });

  it("the user's own connect lets the other outputs go", async () => {
    const releaseOtherOutputs = vi.fn<NonNullable<DeviceConnectionControllerDeps["releaseOtherOutputs"]>>().mockResolvedValue();
    const controller = createDeviceConnectionController(withRegistry({
      ...base(),
      connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>().mockResolvedValue({
        connected: true,
        portName: "COM4",
        updatedAtUnixMs: Date.now(),
        status: { code: "CONNECT_OK", message: "Connected", details: null },
      }),
      releaseOtherOutputs,
    }));
    await controller.initialize();

    controller.selectPort("COM4");
    await controller.connectSelectedPort();

    expect(releaseOtherOutputs).toHaveBeenCalledWith({ kind: "serial", portName: "COM4" });
  });

  // Rust keeps the first strip connected (and driven) beside the second until the switch lets it go.
  it("switching to another strip connects it, lets the first go, and shows the new one", async () => {
    const registry = fakeRegistry({ connected: "COM3" });
    const persistLastSuccessfulPort = vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>();
    const controller = createDeviceConnectionController(withRegistry({
      ...base(),
      persistLastSuccessfulPort,
      connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>().mockResolvedValue({
        connected: true,
        portName: "COM4",
        updatedAtUnixMs: Date.now(),
        status: { code: "CONNECT_OK", message: "Connected", details: null },
      }),
      releaseOtherOutputs: async () => registry.release("COM3"),
    }, registry));
    await controller.initialize();
    expect(controller.getState().connectedPort).toBe("COM3");

    controller.selectPort("COM4");
    expect(await controller.connectSelectedPort()).toBe(true);

    expect(controller.getState().connectedPort).toBe("COM4");
    expect(persistLastSuccessfulPort).toHaveBeenCalledWith("COM4", undefined);
    expect(registry.snapshot().driven).toEqual({ kind: "serial", portName: "COM4" });
  });

  it("an unplug reads as the port gone", async () => {
    const registry = fakeRegistry({ connected: "COM3" });
    const controller = createDeviceConnectionController(withRegistry({
      ...base(),
      connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>(),
    }, registry));
    await controller.initialize();

    registry.unplug("COM3");

    expect(controller.getState().connectedPort).toBeNull();
    expect(controller.getState().statusCard).toMatchObject({ variant: "error", code: "PORT_NOT_FOUND" });
  });

  // A connect whose port another output took before the answer landed is not a success.
  it("a connect Rust no longer holds by the time it answers is not reported connected", async () => {
    const registry = fakeRegistry();
    // Not `withRegistry`: its recording would connect the port again after the release.
    const controller = createDeviceConnectionController({
      ...base(),
      localOutputs: registry.outputs,
      connectSerialPort: async (portName) => {
        registry.connect(portName);
        registry.release(portName);
        return {
          connected: true,
          portName,
          updatedAtUnixMs: Date.now(),
          status: { code: "CONNECT_OK", message: "Connected", details: null },
        };
      },
    });
    await controller.initialize();
    controller.selectPort("COM3");

    expect(await controller.connectSelectedPort()).toBe(false);
    expect(controller.getState().connectedPort).toBeNull();
    expect(controller.getState().status).toBe("ready");
  });
});

// StrictMode's rehearsal unmount disposes a controller while its initial scan
// is still in flight; subscribing after that left a listener nothing removed.
describe("a controller disposed while it initialises", () => {
  it("never keeps a listener on the connection bus", async () => {
    const inner = createConnectionEventBus();
    let subscribed = 0;
    const events = {
      emit: inner.emit,
      subscribe: (listener: Parameters<typeof inner.subscribe>[0]) => {
        subscribed += 1;
        const unsubscribe = inner.subscribe(listener);
        return () => {
          subscribed -= 1;
          unsubscribe();
        };
      },
    };
    let finishScan!: (response: SerialPortListResponse) => void;
    const controller = createDeviceConnectionController(withRegistry({
      listSerialPorts: vi
        .fn<DeviceConnectionControllerDeps["listSerialPorts"]>()
        .mockReturnValue(new Promise((resolve) => { finishScan = resolve; })),
      connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>(),
      persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
      connectionEvents: events,
    }));

    const initializing = controller.initialize();
    controller.dispose();
    finishScan(listResponse([SUPPORTED_PORT]));
    await initializing;

    expect(subscribed).toBe(0);
  });
});
