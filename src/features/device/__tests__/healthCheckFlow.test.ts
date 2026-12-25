import { describe, expect, it, vi } from "vitest";

import { FIRMWARE_PIXEL_LAYOUT, FIRMWARE_PROFILE } from "@/shared/contracts/device";
import { withRegistry } from "./support/fakeRegistry";
import { listResponse } from "./support/portList";
import type { HealthCheckResult } from "../deviceConnectionApi";
import type { FirmwareProfileEventBus } from "../firmwareProfileEvents";
import { createDeviceConnectionController } from "../state/deviceConnectionController";
import type { DeviceConnectionControllerDeps } from "@/features/device/state/connectionTypes";

function healthResult(pass: boolean): HealthCheckResult {
  return {
    pass,
    checkedAtUnixMs: Date.now(),
    roundTripMs: null,
    firmwareVersion: null,
    advertisedFirmwareProfile: null,
    steps: [
      {
        step: "PORT_VISIBLE",
        pass: true,
        code: "PORT_VISIBLE",
        message: "visible",
        details: null,
      },
      {
        step: "PORT_SUPPORTED",
        pass,
        code: pass ? "PORT_SUPPORTED" : "PORT_UNSUPPORTED",
        message: pass ? "supported" : "not supported",
        details: pass ? null : "choose another port",
      },
      {
        step: "CONNECT_AND_VERIFY",
        pass,
        code: pass ? "CONNECT_OK" : "CONNECT_FAILED",
        message: pass ? "connected" : "failed",
        details: pass ? null : "check cable",
      },
    ],
  };
}

describe("health check flow", () => {
  it("hands a speed on when one was picked, and does not call a silent board passed", async () => {
    const silent: HealthCheckResult = {
      ...healthResult(true),
      steps: [{ step: "SPEED", pass: true, code: "SERIAL_SPEED_UNCONFIRMED", message: "", details: null }],
    };
    const runSerialHealthCheck = vi.fn<Required<DeviceConnectionControllerDeps>["runSerialHealthCheck"]>().mockResolvedValue(silent);
    const controller = createDeviceConnectionController(withRegistry({
      listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(
        listResponse([
          {
            name: "COM4",
            kind: "usb",
            isSupported: true,
            supportReason: "Supported USB serial adapter",
            usb: { vid: 0x1a86, pid: 0x7523, manufacturer: null, product: null, serialNumber: null },
          },
        ]),
      ),
      connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>(),
      persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
      runSerialHealthCheck,
    }));

    await controller.initialize();
    await controller.runHealthCheck("adalight 921600", 921600);

    expect(runSerialHealthCheck).toHaveBeenCalledWith("COM4", 921600);
    expect(controller.getState().healthChecks.COM4?.pass).toBe(true);
    expect(controller.getState().healthChecks.COM4?.madeWith).toBe("adalight 921600");
    expect(controller.getState().statusCard).toMatchObject({ variant: "info", code: "HEALTH_CHECK_UNCONFIRMED" });
  });

  it("returns deterministic 3-step pass result", async () => {
    const runSerialHealthCheck = vi.fn<Required<DeviceConnectionControllerDeps>["runSerialHealthCheck"]>().mockResolvedValue(healthResult(true));
    const controller = createDeviceConnectionController(withRegistry({
      listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(
        listResponse([
          {
            name: "COM4",
            kind: "usb",
            isSupported: true,
            supportReason: "Supported USB serial adapter",
            usb: { vid: 0x1a86, pid: 0x7523, manufacturer: null, product: null, serialNumber: null },
          },
        ]),
      ),
      connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>(),
      persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
      runSerialHealthCheck,
    }));

    await controller.initialize();
    await controller.runHealthCheck("adalight 115200");

    expect(runSerialHealthCheck).toHaveBeenCalledWith("COM4");
    expect(controller.getState().healthChecks.COM4?.pass).toBe(true);
    expect(controller.getState().healthChecks.COM4?.steps).toHaveLength(3);
    expect(controller.getState().healthChecks.COM4?.steps.map((step) => step.step)).toEqual([
      "PORT_VISIBLE",
      "PORT_SUPPORTED",
      "CONNECT_AND_VERIFY",
    ]);
    expect(controller.getState().statusCard?.code).toBe("HEALTH_CHECK_PASS");
  });

  it("returns fail summary with step-level outcomes", async () => {
    const controller = createDeviceConnectionController(withRegistry({
      listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(
        listResponse([
          {
            name: "COM4",
            kind: "usb",
            isSupported: true,
            supportReason: "Supported USB serial adapter",
            usb: { vid: 0x1a86, pid: 0x7523, manufacturer: null, product: null, serialNumber: null },
          },
        ]),
      ),
      connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>(),
      persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
      runSerialHealthCheck: vi.fn<Required<DeviceConnectionControllerDeps>["runSerialHealthCheck"]>().mockResolvedValue(healthResult(false)),
    }));

    await controller.initialize();
    await controller.runHealthCheck("adalight 115200");

    expect(controller.getState().healthChecks.COM4?.pass).toBe(false);
    expect(controller.getState().statusCard?.code).toBe("HEALTH_CHECK_FAIL");
    expect(controller.getState().statusCard?.variant).toBe("error");
    expect(controller.getState().statusCard?.details).toBe("not supported");
  });

  // Each strip's page is mounted beside the others and reads the same controller.
  it("keeps one port's result through a check of another, and says which is being checked", async () => {
    const usb = (name: string) => ({
      name,
      kind: "usb" as const,
      isSupported: true,
      supportReason: "Supported USB serial adapter",
      usb: { vid: 0x1a86, pid: 0x7523, manufacturer: null, product: null, serialNumber: null },
    });
    const checking: (string | null)[] = [];
    const controller = createDeviceConnectionController(withRegistry({
      listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(listResponse([usb("COM4"), usb("COM5")])),
      connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>(),
      persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
      runSerialHealthCheck: vi.fn<Required<DeviceConnectionControllerDeps>["runSerialHealthCheck"]>(async (port) => {
        checking.push(controller.getState().healthCheckingPort);
        return healthResult(port === "COM4");
      }),
    }));
    await controller.initialize();

    controller.selectPort("COM4");
    await controller.runHealthCheck("adalight 115200");
    controller.selectPort("COM5");
    await controller.runHealthCheck("adalight 115200");

    const { healthChecks, healthCheckingPort } = controller.getState();
    expect(healthChecks.COM4?.pass).toBe(true);
    expect(healthChecks.COM5?.pass).toBe(false);
    expect(checking).toEqual(["COM4", "COM5"]);
    expect(healthCheckingPort).toBeNull();
  });

  it("rejects manual connect while health check is in progress", async () => {
    let resolveHealth!: (value: HealthCheckResult) => void;
    const pendingHealthResult = new Promise<HealthCheckResult>((resolve) => {
      resolveHealth = resolve;
    });
    const runSerialHealthCheck = vi.fn<Required<DeviceConnectionControllerDeps>["runSerialHealthCheck"]>().mockImplementation(() => pendingHealthResult);

    const connectSerialPort = vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>();
    const controller = createDeviceConnectionController(withRegistry({
      listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(
        listResponse([
          {
            name: "COM4",
            kind: "usb",
            isSupported: true,
            supportReason: "Supported USB serial adapter",
            usb: { vid: 0x1a86, pid: 0x7523, manufacturer: null, product: null, serialNumber: null },
          },
        ]),
      ),
      connectSerialPort,
      persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
      runSerialHealthCheck,
    }));

    await controller.initialize();
    const pendingHealth = controller.runHealthCheck("adalight 115200");
    await controller.connectSelectedPort();

    expect(connectSerialPort).not.toHaveBeenCalled();
    expect(controller.getState().isHealthChecking).toBe(true);

    resolveHealth(healthResult(true));
    await pendingHealth;
  });

  it("broadcasts the advertised firmware profile on the firmwareProfileEvents bus", async () => {
    const emit = vi.fn();
    const firmwareProfileEvents: FirmwareProfileEventBus = { emit, subscribe: vi.fn() };
    const controller = createDeviceConnectionController(withRegistry({
      listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(
        listResponse([
          {
            name: "COM4",
            kind: "usb",
            isSupported: true,
            supportReason: "Supported USB serial adapter",
            usb: { vid: 0x1a86, pid: 0x7523, manufacturer: null, product: null, serialNumber: null },
          },
        ]),
      ),
      connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>(),
      persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
      runSerialHealthCheck: vi.fn<Required<DeviceConnectionControllerDeps>["runSerialHealthCheck"]>().mockResolvedValue({
        ...healthResult(true),
        advertisedFirmwareProfile: FIRMWARE_PROFILE.LUMASYNC_V1,
        firmware: {
          version: "1.4",
          versionRaw: 0x0104,
          profile: FIRMWARE_PROFILE.LUMASYNC_V1,
          pixelLayout: FIRMWARE_PIXEL_LAYOUT.RGBW,
        },
      }),
      firmwareProfileEvents,
    }));

    await controller.initialize();
    await controller.runHealthCheck("adalight 115200");

    expect(emit).toHaveBeenCalledWith({
      portName: "COM4",
      advertisedFirmwareProfile: FIRMWARE_PROFILE.LUMASYNC_V1,
      advertisedPixelLayout: FIRMWARE_PIXEL_LAYOUT.RGBW,
    });
  });

  it("broadcasts undefined when the handshake step didn't complete", async () => {
    const emit = vi.fn();
    const firmwareProfileEvents: FirmwareProfileEventBus = { emit, subscribe: vi.fn() };
    const controller = createDeviceConnectionController(withRegistry({
      listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(
        listResponse([
          {
            name: "COM4",
            kind: "usb",
            isSupported: true,
            supportReason: "Supported USB serial adapter",
            usb: { vid: 0x1a86, pid: 0x7523, manufacturer: null, product: null, serialNumber: null },
          },
        ]),
      ),
      connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>(),
      persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
      runSerialHealthCheck: vi.fn<Required<DeviceConnectionControllerDeps>["runSerialHealthCheck"]>().mockResolvedValue(healthResult(false)),
      firmwareProfileEvents,
    }));

    await controller.initialize();
    await controller.runHealthCheck("adalight 115200");

    expect(emit).toHaveBeenCalledWith({
      portName: "COM4",
      advertisedFirmwareProfile: undefined,
      advertisedPixelLayout: undefined,
    });
  });

  it("does not emit when the health check throws", async () => {
    const emit = vi.fn();
    const firmwareProfileEvents: FirmwareProfileEventBus = { emit, subscribe: vi.fn() };
    const controller = createDeviceConnectionController(withRegistry({
      listSerialPorts: vi.fn<DeviceConnectionControllerDeps["listSerialPorts"]>().mockResolvedValue(
        listResponse([
          {
            name: "COM4",
            kind: "usb",
            isSupported: true,
            supportReason: "Supported USB serial adapter",
            usb: { vid: 0x1a86, pid: 0x7523, manufacturer: null, product: null, serialNumber: null },
          },
        ]),
      ),
      connectSerialPort: vi.fn<DeviceConnectionControllerDeps["connectSerialPort"]>(),
      persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>(),
      runSerialHealthCheck: vi.fn<Required<DeviceConnectionControllerDeps>["runSerialHealthCheck"]>().mockRejectedValue(new Error("IPC dropped")),
      firmwareProfileEvents,
    }));

    await controller.initialize();
    await controller.runHealthCheck("adalight 115200");

    expect(emit).not.toHaveBeenCalled();
  });
});
