import { describe, expect, it, vi } from "vitest";

import type { LocalOutputsSnapshot } from "@/shared/contracts/device";

import { withoutWledDevice } from "@/features/strips/model/stripWrites";
import { DEFAULT_SHELL_STATE } from "@/shared/contracts/shell";
import type { LedStrip } from "@/shared/contracts/strips";

import { letWledGo, releaseOtherLocalOutputs, type LetWledGoDeps, type ReleaseOthersDeps } from "../releaseOthers";

const strip = (portName: string, connected: boolean) =>
  ({
    kind: "serial",
    portName,
    connected,
    status: { code: connected ? "CONNECT_OK" : "DISCONNECTED", message: "m", details: null },
    firmware: null,
    updatedAtUnixMs: 0,
  }) as const;
const wled = (ip: string) => ({ kind: "wled", ip, ledCount: 60, connected: true, reachable: true }) as const;

function deps(outputs: LocalOutputsSnapshot["outputs"] | null) {
  return {
    read: vi.fn<ReleaseOthersDeps["read"]>().mockResolvedValue(outputs === null ? null : { revision: 1, outputs, driven: null, wledRestore: null }),
    disconnectSerial: vi.fn<ReleaseOthersDeps["disconnectSerial"]>().mockResolvedValue("SERIAL_DISCONNECT_OK"),
    forgetWled: vi.fn<ReleaseOthersDeps["forgetWled"]>().mockResolvedValue("WLED_FORGET_OK"),
  };
}

describe("letWledGo", () => {
  const strip = (id: string, enabled: boolean, ip?: string): LedStrip => ({
    id,
    enabled,
    transport: ip ? { kind: "wled", sink: { ip, port: 4048, ledCount: 60, protocol: "ddp" } } : { kind: "serial", portName: "COM3" },
    hardware: {},
  });

  /** A file, and a forget that takes the device's strips out of it as Rust does. */
  function file(...ledStrips: LedStrip[]) {
    let state = { ...DEFAULT_SHELL_STATE, ledStrips };
    const deps: LetWledGoDeps = {
      load: async () => state,
      update: async (edit) => {
        state = { ...state, ...edit(state) } as typeof state;
        return state;
      },
      forget: async (ip) => {
        state = { ...state, ...withoutWledDevice(state, ip) } as typeof state;
        return "WLED_FORGET_OK";
      },
    };
    return { deps, strips: () => state.ledStrips };
  }

  // Its name and layout went with it, on a press of Connect on another strip.
  it("keeps the strip of a device that is only switched off, in its place", async () => {
    const saved = [strip("panel", false, "10.0.0.5"), strip("desk", true)];
    const { deps, strips } = file(...saved);
    expect(await letWledGo("10.0.0.5", deps)).toBe("WLED_FORGET_OK");
    expect(strips()).toEqual(saved);
  });

  it("writes nothing for a device no strip names any more, or one Rust kept", async () => {
    const { deps } = file(strip("desk", true));
    const update = vi.fn<LetWledGoDeps["update"]>(deps.update);
    await letWledGo("10.0.0.5", { ...deps, update });
    const kept = file(strip("panel", false, "10.0.0.5"));
    expect(await letWledGo("10.0.0.5", { ...kept.deps, update, forget: async () => "WLED_FORGET_FAILED" })).toBe("WLED_FORGET_FAILED");
    expect(update).not.toHaveBeenCalled();
  });
});

describe("releaseOtherLocalOutputs", () => {
  it("lets go of every other connected output after a strip is connected", async () => {
    const d = deps([strip("COM3", true), strip("COM4", true), strip("COM5", false), wled("10.0.0.5")]);

    await releaseOtherLocalOutputs({ kind: "serial", portName: "COM3" }, d);

    expect(d.disconnectSerial).toHaveBeenCalledTimes(1);
    expect(d.disconnectSerial).toHaveBeenCalledWith("COM4");
    expect(d.forgetWled).toHaveBeenCalledWith("10.0.0.5");
  });

  it("lets go of the strips after a WLED device is connected, and keeps the device", async () => {
    const d = deps([strip("COM3", true), wled("10.0.0.5")]);

    await releaseOtherLocalOutputs({ kind: "wled", ip: "10.0.0.5" }, d);

    expect(d.disconnectSerial).toHaveBeenCalledWith("COM3");
    expect(d.forgetWled).not.toHaveBeenCalled();
  });

  // Nothing else is connected: nothing is sent.
  it("does nothing when the kept output is the only one connected", async () => {
    const d = deps([strip("COM3", true), strip("COM4", false)]);

    await releaseOtherLocalOutputs({ kind: "serial", portName: "COM3" }, d);

    expect(d.disconnectSerial).not.toHaveBeenCalled();
    expect(d.forgetWled).not.toHaveBeenCalled();
  });

  it("does nothing when the registry could not be read", async () => {
    const d = deps(null);

    await releaseOtherLocalOutputs({ kind: "serial", portName: "COM3" }, d);

    expect(d.disconnectSerial).not.toHaveBeenCalled();
  });

  // Both commands answer with a code instead of throwing; a refusal is not lost.
  it("says so when a release is refused", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const d = deps([strip("COM3", true), strip("COM4", true)]);
    d.disconnectSerial.mockResolvedValue("SERIAL_DISCONNECT_FAILED");

    await releaseOtherLocalOutputs({ kind: "serial", portName: "COM3" }, d);

    expect(warn).toHaveBeenCalledWith(expect.any(String), "SERIAL_DISCONNECT_FAILED");
  });

  it("goes on to the others when one release fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const d = deps([strip("COM3", true), strip("COM4", true), wled("10.0.0.5")]);
    d.disconnectSerial.mockRejectedValue(new Error("busy"));

    await expect(releaseOtherLocalOutputs({ kind: "serial", portName: "COM3" }, d)).resolves.toBeUndefined();

    expect(d.forgetWled).toHaveBeenCalledWith("10.0.0.5");
  });
});
