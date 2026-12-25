import { describe, expect, it } from "vitest";

import type { WledUdpSinkConfig } from "@/shared/contracts/device";
import { DEFAULT_SHELL_STATE, type ShellState } from "@/shared/contracts/shell";
import { firmwareAssumed } from "../state/assumedFirmware";
import { persistSerialPort, persistWledSink, type ShellStateUpdater } from "../outputChannelPersistence";

const SINK: WledUdpSinkConfig = {
  ip: "192.168.1.42",
  port: 4048,
  ledCount: 60,
  protocol: "ddp",
};

function storeWith(state: ShellState): { update: ShellStateUpdater; current: () => ShellState } {
  let current = state;
  return {
    update: async (update) => {
      const partial = update(current);
      if (partial) current = { ...current, ...partial };
      return current;
    },
    current: () => current,
  };
}

// One sink per output channel. If both records survived, both boot paths would
// fire and connect both, the strip beside the WLED device the user just watched
// come online.
describe("output-channel persistence is mutually exclusive", () => {
  it("drops the serial strip's transport when WLED takes the channel, keeping its layout", async () => {
    const store = storeWith({
      ...DEFAULT_SHELL_STATE,
      ledStrips: [
        {
          id: "strip-1",
          enabled: true,
          transport: { kind: "serial", portName: "COM3" },
          hardware: {},
          layout: { totalLeds: 60 } as never,
        },
      ],
    });

    const sink = await persistWledSink(store.update, SINK.ip, () => SINK);

    expect(sink).toEqual(SINK);
    expect(store.current().ledStrips).toEqual([
      {
        id: "strip-1",
        enabled: true,
        transport: { kind: "wled", sink: SINK },
        hardware: { firmwareProfile: "lumasync-v1" },
        layout: { totalLeds: 60 },
      },
    ]);
  });

  it("drops a waiting WLED strip when serial takes the channel", async () => {
    const store = storeWith({
      ...DEFAULT_SHELL_STATE,
      ledStrips: [
        { id: "strip-1", enabled: true, transport: { kind: "serial", portName: "COM3" }, hardware: {} },
        { id: "strip-2", enabled: false, transport: { kind: "wled", sink: SINK }, hardware: {} },
      ],
    });

    await persistSerialPort(store.update, "/dev/cu.usbserial-1420", undefined);

    expect(store.current().ledStrips).toEqual([
      { id: "strip-1", enabled: true, transport: { kind: "serial", portName: "/dev/cu.usbserial-1420" }, hardware: {} },
    ]);
  });

  it("starts a new strip on Adalight when its controller did not answer, and says so", async () => {
    const store = storeWith({ ...DEFAULT_SHELL_STATE, ledStrips: [] });

    await persistSerialPort(store.update, "COM3", undefined);

    expect(store.current().ledStrips?.[0]?.hardware).toEqual({ firmwareProfile: "adalight" });
    expect(firmwareAssumed("COM3")).toBe(true);
  });

  it("starts a new strip on the framing its controller names, and assumes nothing", async () => {
    for (const [profile, hardware] of [
      ["lumasync-v1", {}],
      ["adalight", { firmwareProfile: "adalight" }],
    ] as const) {
      const store = storeWith({ ...DEFAULT_SHELL_STATE, ledStrips: [] });

      await persistSerialPort(store.update, "COM4", { version: "1.4", versionRaw: 0x0104, profile, pixelLayout: "rgb" });

      expect(store.current().ledStrips?.[0]?.hardware).toEqual(hardware);
      expect(firmwareAssumed("COM4")).toBe(false);
    }
  });

  it("leaves a strip that is set up as it is when its controller stays silent", async () => {
    const saved = { id: "strip-1", enabled: true, transport: { kind: "serial", portName: "COM5" }, hardware: {} } as const;
    const store = storeWith({ ...DEFAULT_SHELL_STATE, ledStrips: [saved] });

    await persistSerialPort(store.update, "COM5", undefined);

    expect(store.current().ledStrips).toEqual([saved]);
    expect(firmwareAssumed("COM5")).toBe(false);
  });

  // An older sketch runs LumaSync v1 and never answers: the detour over WLED must not make it "new".
  it("keeps a strip that ran on LumaSync v1 on it when it comes back from WLED", async () => {
    const store = storeWith({
      ...DEFAULT_SHELL_STATE,
      ledStrips: [{ id: "strip-1", enabled: true, transport: { kind: "serial", portName: "COM6" }, hardware: {} }],
    });

    await persistWledSink(store.update, SINK.ip, () => SINK);
    await persistSerialPort(store.update, "COM6", undefined);

    expect(store.current().ledStrips?.[0]).toMatchObject({
      transport: { kind: "serial", portName: "COM6" },
      hardware: { firmwareProfile: "lumasync-v1" },
    });
    expect(firmwareAssumed("COM6")).toBe(false);
  });

  // Its port and protocol are kept. The first device of the file was handed over whichever was connected, and
  // the second one lost its own.
  it("hands the WLED sink builder the device as it was saved before", async () => {
    const first: WledUdpSinkConfig = { ...SINK, ip: "192.168.1.57", port: 21324, protocol: "drgb" };
    const store = storeWith({
      ...DEFAULT_SHELL_STATE,
      ledStrips: [
        { id: "strip-1", enabled: false, transport: { kind: "wled", sink: first }, hardware: {} },
        { id: "strip-2", enabled: true, transport: { kind: "wled", sink: SINK }, hardware: {} },
      ],
    });
    let seen: WledUdpSinkConfig | undefined;

    await persistWledSink(store.update, SINK.ip, (previous) => {
      seen = previous;
      return { ...SINK, ledCount: 90 };
    });

    expect(seen).toEqual(SINK);
  });
});
