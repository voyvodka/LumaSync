import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { localOutputs } from "@/features/device/state/localOutputsStore";
import type { LocalOutputsSnapshot } from "@/shared/contracts/device";
import type { LedStrip } from "@/shared/contracts/strips";

import { useShellLights, type ShellLightsInput } from "../useShellLights";

vi.mock("@/features/device/localOutputsApi", () => ({ getLocalOutputs: () => new Promise(() => {}) }));
vi.mock("@/features/device/deviceEventsApi", () => ({ listenLocalOutputsChanged: () => new Promise(() => {}) }));

const PORT = { portName: "COM3", isSupported: true, sortKey: "COM3" };
const serial: LedStrip = { id: "strip-1", enabled: true, transport: { kind: "serial", portName: "COM3" }, hardware: {} };
const wled: LedStrip = {
  id: "strip-2",
  name: "Shelf",
  enabled: true,
  transport: { kind: "wled", sink: { ip: "10.0.0.2", port: 4048, ledCount: 60, protocol: "ddp" } },
  hardware: {},
};

const input: ShellLightsInput = {
  bootstrapDone: true,
  strips: [serial],
  localSink: { transport: "serial", id: "COM3" },
  localKnown: true,
  ports: [PORT],
  laidOut: true,
  outputFailing: false,
  selectedTargets: ["usb"],
  activeTargets: ["usb"],
  usbHeldOut: null,
  hue: { configured: false, reachable: false, probeVerdict: null, streaming: false, reconnecting: false, streamFailed: false },
  huePaired: false,
  hueStreamCode: null,
  hueWaiting: false,
  hueLeftOut: null,
};

function registry(patch: Partial<LocalOutputsSnapshot>) {
  act(() => localOutputs.store.set({ snapshot: { revision: 1, outputs: [], driven: null, wledRestore: null, ...patch } }));
}

const strip = (patch: Partial<ShellLightsInput>) =>
  renderHook(() => useShellLights({ ...input, ...patch })).result.current.find((light) => light.target === "usb");
const hue = (patch: Partial<ShellLightsInput>) =>
  renderHook(() => useShellLights({ ...input, ...patch })).result.current.find((light) => light.target === "hue");

beforeEach(() => registry({}));

describe("useShellLights", () => {
  it("names the strip that is connected, not the first one saved", () => {
    const sink = { transport: "wled", id: "10.0.0.2" } as const;
    expect(strip({ strips: [serial, wled], localSink: sink })).toMatchObject({ id: "strip-2", kind: "wled", name: "Shelf", state: "lit" });
  });

  // Rust opens the port a moment after it is listed, and settles it for two seconds.
  it("says a strip the launch is still opening is connecting, not missing", () => {
    const gone = { localSink: null, activeTargets: [] };
    expect(strip(gone)?.state).toBe("connecting");
    expect(strip({ ...gone, ports: [] })?.state).toBe("notConnected");
    const refused = { code: "CONNECT_IO_ERROR", message: "", details: null } as const;
    registry({ outputs: [{ kind: "serial", portName: "COM3", connected: false, status: refused, firmware: null, updatedAtUnixMs: 0 }] });
    expect(strip(gone)?.state).toBe("notConnected");
    expect(strip({ ...gone, usbHeldOut: "portRefused" })?.state).toBe("openFailed");
  });

  it("follows the launch's search for a saved WLED device", () => {
    const gone = { strips: [wled], localSink: null, activeTargets: [] };
    registry({ wledRestore: { ip: "10.0.0.2", status: null } });
    expect(strip(gone)).toMatchObject({ kind: "wled", state: "connecting" });
    registry({ wledRestore: { ip: "10.0.0.2", status: { code: "WLED_BRIDGE_UNREACHABLE", message: "", details: null } } });
    expect(strip(gone)?.state).toBe("unreachable");
  });

  it("tells a pairing without an area from none", () => {
    expect(hue({})?.state).toBe("notSetUp");
    expect(hue({ huePaired: true })?.state).toBe("noArea");
  });

  it("keeps the list it gave while nothing in it changed", () => {
    const { result, rerender } = renderHook(() => useShellLights({ ...input }));
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });
});
