import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { localOutputs } from "@/features/device/state/localOutputsStore";
import type { LocalOutputsSnapshot, SerialOutputStatus } from "@/shared/contracts/device";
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
  selectionKnown: true,
  strips: [serial],
  localSink: { transport: "serial", id: "COM3" },
  localKnown: true,
  ports: [PORT],
  laidOut: true,
  outputFailing: false,
  selectedTargets: ["usb"],
  activeTargets: ["usb"],
  missingTargets: [],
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

const port = (code: SerialOutputStatus["status"]["code"]) =>
  registry({
    outputs: [{ kind: "serial", portName: "COM3", connected: false, status: { code, message: "", details: null }, firmware: null, updatedAtUnixMs: 0 }],
  });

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

  // Both read "Off" with a switch that worked, and one press saved the other light as off.
  it("is checking until the launch has said which outputs are chosen", () => {
    const early = { selectionKnown: false, selectedTargets: [], activeTargets: [] };
    expect(strip(early)?.state).toBe("checking");
    expect(hue({ ...early, huePaired: true, hue: { ...input.hue, configured: true, reachable: true } })?.state).toBe("checking");
  });

  // Rust opens the port a moment after it is listed, and settles it for two seconds.
  it("says a strip the launch is still opening is connecting, not missing", () => {
    const gone = { localSink: null, activeTargets: [] };
    expect(strip(gone)?.state).toBe("connecting");
    expect(strip({ ...gone, ports: [] })?.state).toBe("notConnected");
    port("PORT_NOT_FOUND");
    expect(strip(gone)?.state).toBe("notConnected");
  });

  // A choice of a mode drops the launch's reason, and the port is still another app's: Lights read "Not
  // connected" beside a strip's page that said it could not be opened.
  it.each(["CONNECT_IO_ERROR", "CONNECT_PERMISSION_DENIED", "CONNECT_REPLUG_REQUIRED"] as const)(
    "says a port that would not open is that, whatever was chosen since: %s",
    (code) => {
      const gone = { localSink: null, activeTargets: [] };
      port(code);
      expect(strip(gone)?.state).toBe("openFailed");
    },
  );

  it("takes the launch's word for a refused port the registry has nothing about", () => {
    expect(strip({ localSink: null, activeTargets: [], ports: [], usbHeldOut: "portRefused" })?.state).toBe("openFailed");
  });

  it("does not call a light the session lost by itself switched off", () => {
    expect(strip({ selectedTargets: ["hue"], activeTargets: ["hue"], missingTargets: ["usb"] })).toMatchObject({ state: "ready", on: false });
    expect(strip({ selectedTargets: ["hue"], activeTargets: ["hue"] })).toMatchObject({ state: "off", on: false });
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
