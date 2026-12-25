import { describe, expect, it, vi } from "vitest";

import type { LocalOutputsSnapshot } from "@/shared/contracts/device";

import type * as wledApi from "../../wledApi";
import { releaseOthersInApp, releaseOtherLocalOutputs, type ReleaseOthersDeps } from "../releaseOthers";

const { disconnectWledDevice, read, save } = vi.hoisted(() => ({
  disconnectWledDevice: vi.fn<typeof wledApi.disconnectWledDevice>(),
  read: vi.fn<ReleaseOthersDeps["read"]>(),
  save: vi.fn<() => Promise<object>>(async () => ({})),
}));
vi.mock("../../wledApi", () => ({ disconnectWledDevice }));
vi.mock("../localOutputsStore", () => ({ localOutputs: { refresh: read } }));
vi.mock("@/features/persistence/shellStore", () => ({ shellStore: { load: async () => ({}), update: save, save } }));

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
    disconnectWled: vi.fn<ReleaseOthersDeps["disconnectWled"]>().mockResolvedValue("WLED_DISCONNECT_OK"),
  };
}

describe("releaseOtherLocalOutputs", () => {
  it("lets go of every other connected output after a strip is connected", async () => {
    const d = deps([strip("COM3", true), strip("COM4", true), strip("COM5", false), wled("10.0.0.5")]);

    await releaseOtherLocalOutputs({ kind: "serial", portName: "COM3" }, d);

    expect(d.disconnectSerial).toHaveBeenCalledTimes(1);
    expect(d.disconnectSerial).toHaveBeenCalledWith("COM4");
    expect(d.disconnectWled).toHaveBeenCalledWith("10.0.0.5");
  });

  it("lets go of the strips after a WLED device is connected, and keeps the device", async () => {
    const d = deps([strip("COM3", true), wled("10.0.0.5")]);

    await releaseOtherLocalOutputs({ kind: "wled", ip: "10.0.0.5" }, d);

    expect(d.disconnectSerial).toHaveBeenCalledWith("COM3");
    expect(d.disconnectWled).not.toHaveBeenCalled();
  });

  // Nothing else is connected: nothing is sent.
  it("does nothing when the kept output is the only one connected", async () => {
    const d = deps([strip("COM3", true), strip("COM4", false)]);

    await releaseOtherLocalOutputs({ kind: "serial", portName: "COM3" }, d);

    expect(d.disconnectSerial).not.toHaveBeenCalled();
    expect(d.disconnectWled).not.toHaveBeenCalled();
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

    expect(d.disconnectWled).toHaveBeenCalledWith("10.0.0.5");
  });
});

// A device was let go of by forgetting it, which took its strip out of the file, and a second write put the
// strip back: a quit in between, or a write that failed, lost it with its name and layout.
describe("releaseOthersInApp", () => {
  it("lets a WLED device go and writes nothing", async () => {
    read.mockResolvedValue({ revision: 1, outputs: [strip("COM3", true), wled("10.0.0.5")], driven: null, wledRestore: null });
    disconnectWledDevice.mockResolvedValue({ status: { code: "WLED_DISCONNECT_OK", message: "", details: null } });

    await releaseOthersInApp({ kind: "serial", portName: "COM3" });

    expect(disconnectWledDevice).toHaveBeenCalledExactlyOnceWith("10.0.0.5");
    expect(save).not.toHaveBeenCalled();
  });
});
