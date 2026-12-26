import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HealthCheckResult, SerialPortsChangedEvent } from "@/shared/contracts/device";

import type * as api from "../deviceConnectionApi";
import type * as eventsApi from "../deviceEventsApi";
import { firmwareProfileEvents, type FirmwareProfileEvent } from "../firmwareProfileEvents";
import { useSerialPorts } from "../useSerialPorts";

const mocks = vi.hoisted(() => ({
  list: vi.fn<typeof api.listSerialPorts>(),
  check: vi.fn<typeof api.runSerialHealthCheck>(),
  listen: vi.fn<typeof eventsApi.listenSerialPortsChanged>(),
}));
vi.mock("../deviceConnectionApi", () => ({ listSerialPorts: mocks.list, runSerialHealthCheck: mocks.check }));
vi.mock("../deviceEventsApi", () => ({ listenSerialPortsChanged: mocks.listen }));

type Ports = SerialPortsChangedEvent["ports"];
const port = (name: string): Ports[number] => ({
  name,
  kind: "usb",
  isSupported: true,
  supportReason: "PORT_SUPPORTED",
  usb: { vid: 0x1a86, pid: 0x7523, manufacturer: null, product: "CH340", serialNumber: null },
});
const listed = (...ports: Ports) => ({ status: { code: "LIST_PORTS_OK" as const, message: "", details: null }, ports });
const result = (pass: boolean): HealthCheckResult => ({
  pass,
  checkedAtUnixMs: 0,
  roundTripMs: null,
  firmwareVersion: null,
  advertisedFirmwareProfile: pass ? "lumasync-v1" : null,
  steps: [],
});

let announce: (event: SerialPortsChangedEvent) => void;
const stop = vi.fn<() => void>();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listen.mockImplementation(async (handler) => {
    announce = handler;
    return stop;
  });
  mocks.list.mockResolvedValue(listed(port("COM3")));
});

async function mount() {
  const view = renderHook(() => useSerialPorts());
  await waitFor(() => expect(view.result.current.ports).toHaveLength(1));
  return view;
}

describe("useSerialPorts", () => {
  it("lists the ports as it starts, and follows the watcher until it goes", async () => {
    const view = await mount();
    expect(view.result.current.ports[0]).toMatchObject({ portName: "COM3", isSupported: true, product: "CH340" });
    act(() => announce({ ports: [port("COM3"), port("COM4")], appeared: ["COM4"], lost: [] }));
    expect(view.result.current.ports.map(({ portName }) => portName)).toEqual(["COM3", "COM4"]);
    view.unmount();
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
  });

  it("keeps what the watcher said over a listing that comes late", async () => {
    let answer!: (ports: ReturnType<typeof listed>) => void;
    mocks.list.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const view = renderHook(() => useSerialPorts());
    await waitFor(() => expect(mocks.list).toHaveBeenCalled());
    act(() => announce({ ports: [], appeared: [], lost: ["COM3"] }));
    await act(async () => answer(listed(port("COM3"))));
    expect(view.result.current.ports).toEqual([]);
  });

  // Each strip's page is mounted beside the others and reads the same checks.
  it("keeps one port's result through a check of another, one at a time", async () => {
    const view = await mount();
    let answer!: (value: HealthCheckResult) => void;
    mocks.check.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    let first!: Promise<void>;
    act(() => {
      first = view.result.current.runHealthCheck("COM3", "adalight 500000", 500_000);
    });
    expect(view.result.current.checkingPort).toBe("COM3");
    await act(() => view.result.current.runHealthCheck("COM4", "lumasync-v1 115200"));
    expect(mocks.check).toHaveBeenCalledExactlyOnceWith("COM3", 500_000);
    await act(async () => {
      answer(result(true));
      await first;
    });
    expect(view.result.current.checkingPort).toBeNull();

    mocks.check.mockResolvedValueOnce(result(false));
    await act(() => view.result.current.runHealthCheck("COM4", "lumasync-v1 115200"));
    expect(view.result.current.healthChecks).toMatchObject({
      COM3: { pass: true, madeWith: "adalight 500000" },
      COM4: { pass: false, madeWith: "lumasync-v1 115200" },
    });
  });

  it("tells the pages what a check found the firmware to be, and nothing after one that broke", async () => {
    const view = await mount();
    const heard = vi.fn<(event: FirmwareProfileEvent) => void>();
    const leave = firmwareProfileEvents.subscribe(heard);
    mocks.check.mockResolvedValueOnce(result(true));
    await act(() => view.result.current.runHealthCheck("COM3", "lumasync-v1 115200"));
    expect(heard).toHaveBeenCalledExactlyOnceWith({
      portName: "COM3",
      advertisedFirmwareProfile: "lumasync-v1",
      advertisedPixelLayout: undefined,
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.check.mockRejectedValueOnce(new Error("IPC dropped"));
    await act(() => view.result.current.runHealthCheck("COM3", "lumasync-v1 115200"));
    expect(heard).toHaveBeenCalledTimes(1);
    expect(view.result.current.checkingPort).toBeNull();
    consoleError.mockRestore();
    leave();
  });
});
