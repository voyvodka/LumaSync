import { describe, expect, it, vi } from "vitest";

import { DEVICE_STATUS } from "@/shared/contracts/device";
import type { SerialConnectionStatus, SerialPortListResponse } from "../../deviceConnectionApi";
import { createConnectionLifecycle } from "../connectionLifecycle";
import { createConnectionStore } from "../connectionStore";
import { fakeRegistry } from "../../__tests__/support/fakeRegistry";
import { DEFAULT_STATE } from "../connectionStateHelpers";
import type { DeviceConnectionControllerDeps } from "../connectionTypes";

function baseDeps(overrides: Partial<DeviceConnectionControllerDeps> = {}): DeviceConnectionControllerDeps {
  return {
    listSerialPorts: vi.fn<() => Promise<SerialPortListResponse>>(),
    connectSerialPort: vi.fn<() => Promise<SerialConnectionStatus>>(),
    localOutputs: fakeRegistry().outputs,
    persistLastSuccessfulPort: vi.fn<DeviceConnectionControllerDeps["persistLastSuccessfulPort"]>().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe("createConnectionLifecycle", () => {
  it("leaves an unrelated status card alone when the user picks a port", () => {
    const deps = baseDeps();
    const store = createConnectionStore({
      ...DEFAULT_STATE,
      statusCard: { variant: "error", code: "CONNECT_FAILED", message: "Could not connect." },
    });
    const lifecycle = createConnectionLifecycle(store, deps, null, async () => {});

    lifecycle.selectPort("COM5");

    expect(store.getState().statusCard?.code).toBe("CONNECT_FAILED");
  });

  // The strip left the list while its port opened. A red line on the page to add one was no news to act on.
  it("says nothing of a strip that was forgotten while its port opened", async () => {
    const connectSerialPort = vi.fn<() => Promise<SerialConnectionStatus>>().mockResolvedValue({
      portName: null,
      connected: false,
      status: { code: "DISCONNECTED", message: "Let go of", details: null },
      updatedAtUnixMs: 1,
    });
    const store = createConnectionStore({ ...DEFAULT_STATE, selectedPort: "COM3" });
    const lifecycle = createConnectionLifecycle(store, baseDeps({ connectSerialPort }), null, async () => {});

    expect(await lifecycle.connectSelectedPort()).toBe(false);

    expect(store.getState().statusCard).toBeNull();
    expect(store.getState().isConnecting).toBe(false);
    expect(store.getState().status).not.toBe(DEVICE_STATUS.ERROR);
  });

  it("ignores connectSelectedPort while a scan, connect, or health check is already running", async () => {
    const connectSerialPort = vi.fn<() => Promise<SerialConnectionStatus>>();
    const deps = baseDeps({ connectSerialPort });
    const store = createConnectionStore({
      ...DEFAULT_STATE,
      selectedPort: "COM3",
      isHealthChecking: true,
    });
    const lifecycle = createConnectionLifecycle(store, deps, null, async () => {});

    await lifecycle.connectSelectedPort();

    // `beginOperation` would have refused the gate anyway, but this guard is
    // what stops a redundant `connectSerialPort` round-trip from firing
    // while a health check already owns the port.
    expect(connectSerialPort).not.toHaveBeenCalled();
    expect(store.getState().status).not.toBe(DEVICE_STATUS.CONNECTING);
  });
});
