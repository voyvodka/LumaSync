import { describe, expect, it } from "vitest";

import { DEFAULT_COLOR_CORRECTION, type WledUdpSinkConfig } from "@/shared/contracts/device";
import { DEFAULT_SHELL_STATE, type ShellState } from "@/shared/contracts/shell";
import type { LedStrip } from "@/shared/contracts/strips";
import { awaitsSerialFirmware, withColorCorrection, withoutWledDevice, withSerialTransport, withStripLayout, withWledTransport } from "../stripWrites";

const SINK: WledUdpSinkConfig = { ip: "10.0.0.5", port: 4048, ledCount: 60, protocol: "ddp" };
const LAYOUT = { totalLeds: 60 } as never;

function state(extra: Partial<ShellState> = {}): ShellState {
  return { ...DEFAULT_SHELL_STATE, ledStrips: [], ...extra };
}

function strip(id: string, extra: Partial<LedStrip> = {}): LedStrip {
  return { id, enabled: true, transport: null, hardware: {}, ...extra };
}

function placement(stripId: string, portName?: string) {
  return { stripId, startX: 0, startY: 0, endX: 1, endY: 0, ledCount: 60, ...(portName ? { portName } : {}) };
}

describe("the first strip a write creates", () => {
  it("takes the id of the placement on its port and the global colour correction", () => {
    const current = state({
      colorCorrection: DEFAULT_COLOR_CORRECTION,
      roomMap: { ...DEFAULT_SHELL_STATE.roomMap!, usbStrips: [placement("usb-a", "COM9"), placement("usb-b", "COM3")] } as never,
    });

    expect(withSerialTransport(current, "COM3").ledStrips).toEqual([
      strip("usb-b", { transport: { kind: "serial", portName: "COM3" }, colorCorrection: DEFAULT_COLOR_CORRECTION }),
    ]);
  });

  it("falls back to the first placement's id, then strip-1", () => {
    const placed = state({ roomMap: { ...DEFAULT_SHELL_STATE.roomMap!, usbStrips: [placement("usb-a")] } as never });
    expect(withStripLayout(placed, LAYOUT).ledStrips?.[0]?.id).toBe("usb-a");
    expect(withStripLayout(state(), LAYOUT).ledStrips?.[0]?.id).toBe("strip-1");
  });
});

describe("the strip a write lands on", () => {
  it("is the first enabled one, else the first", () => {
    const both = state({ ledStrips: [strip("a", { enabled: false }), strip("b")] });
    expect(withStripLayout(both, LAYOUT).ledStrips?.[1]?.layout).toBe(LAYOUT);

    const none = state({ ledStrips: [strip("a", { enabled: false })] });
    expect(withStripLayout(none, LAYOUT).ledStrips?.[0]?.layout).toBe(LAYOUT);
  });
});

describe("colour correction", () => {
  // A Hue-only install has no strip, whatever its correction says.
  it("never creates a strip", () => {
    expect(withColorCorrection(state(), DEFAULT_COLOR_CORRECTION)).toEqual({ colorCorrection: DEFAULT_COLOR_CORRECTION });
  });

  it("writes the global key and the target strip's copy together", () => {
    const out = withColorCorrection(state({ ledStrips: [strip("a")] }), DEFAULT_COLOR_CORRECTION);
    expect(out.colorCorrection).toEqual(DEFAULT_COLOR_CORRECTION);
    expect(out.ledStrips?.[0]?.colorCorrection).toEqual(DEFAULT_COLOR_CORRECTION);
  });
});

describe("the firmware a new serial controller starts on", () => {
  const serial = { kind: "serial", portName: "COM3" } as const;

  it("is saved with the first strip, and with one that never had a serial controller", () => {
    expect(withSerialTransport(state(), "COM3", "adalight").ledStrips?.[0]).toMatchObject({
      transport: serial,
      hardware: { firmwareProfile: "adalight" },
    });
    for (const before of [strip("a", { layout: LAYOUT }), strip("a", { transport: { kind: "wled", sink: SINK }, layout: LAYOUT })]) {
      expect(withSerialTransport(state({ ledStrips: [before] }), "COM3", "adalight").ledStrips).toEqual([
        strip("a", { layout: LAYOUT, transport: serial, hardware: { firmwareProfile: "adalight" } }),
      ]);
    }
  });

  // An absent profile on a strip that has a port is LumaSync v1, and may be what lights it today.
  it("never touches a strip that was on a port, or one whose firmware was chosen", () => {
    const onPort = strip("a", { transport: { kind: "serial", portName: "COM9" } });
    expect(withSerialTransport(state({ ledStrips: [onPort] }), "COM3", "adalight").ledStrips).toEqual([
      strip("a", { transport: serial }),
    ]);
    const chosen = strip("a", { hardware: { firmwareProfile: "lumasync-v1" } });
    expect(withSerialTransport(state({ ledStrips: [chosen] }), "COM3", "adalight").ledStrips?.[0]?.hardware).toEqual({
      firmwareProfile: "lumasync-v1",
    });
  });
});

describe("transports", () => {
  it("moves the target strip to WLED, keeping its layout, and drops a strip left on serial", () => {
    const current = state({
      ledStrips: [
        strip("a", { transport: { kind: "serial", portName: "COM3" }, layout: LAYOUT }),
        strip("b", { enabled: false, transport: { kind: "serial", portName: "COM4" } }),
        strip("c", { enabled: false }),
      ],
    });
    expect(withWledTransport(current, SINK).ledStrips).toEqual([
      strip("a", { transport: { kind: "wled", sink: SINK }, layout: LAYOUT, hardware: { firmwareProfile: "lumasync-v1" } }),
      strip("c", { enabled: false }),
    ]);
  });

  // The strip that was on became a second one on the same device, and its own port was lost.
  it("turns on the strip that is saved on the device already, and keeps the others as they were, off", () => {
    const usb = strip("a", { transport: { kind: "serial", portName: "COM3" }, layout: LAYOUT });
    const panel = strip("b", { enabled: false, name: "Panel", transport: { kind: "wled", sink: SINK } });
    const onPanel = withWledTransport(state({ ledStrips: [usb, panel] }), { ...SINK, ledCount: 90 }).ledStrips!;
    expect(onPanel).toEqual([
      { ...usb, enabled: false },
      { ...panel, enabled: true, transport: { kind: "wled", sink: { ...SINK, ledCount: 90 } } },
    ]);
    expect(awaitsSerialFirmware(state({ ledStrips: onPanel }), "COM3")).toBe(false);
    expect(withSerialTransport(state({ ledStrips: onPanel }), "COM3", "adalight").ledStrips).toEqual([
      usb,
      { ...panel, transport: { kind: "wled", sink: { ...SINK, ledCount: 90 } } },
    ]);
  });

  it("switches nothing off for a strip that is on already", () => {
    const [desk, shelf] = [
      strip("a", { transport: { kind: "serial", portName: "COM3" } }),
      strip("b", { transport: { kind: "serial", portName: "COM4" } }),
    ];
    expect(withSerialTransport(state({ ledStrips: [desk, shelf] }), "COM4").ledStrips).toEqual([desk, shelf]);
  });

  // One device is bound at a time, and a launch takes the first that is on: it brought the other one back.
  it("switches the other WLED strip off for one, on already or not", () => {
    const [desk, panel, shelf] = [
      strip("a", { transport: { kind: "serial", portName: "COM3" } }),
      strip("b", { transport: { kind: "wled", sink: { ...SINK, ip: "10.0.0.6" } } }),
      strip("c", { transport: { kind: "wled", sink: SINK } }),
    ];
    expect(withWledTransport(state({ ledStrips: [desk, panel, shelf] }), SINK).ledStrips).toEqual([desk, { ...panel, enabled: false }, shelf]);
  });

  it("names LumaSync v1 only for a strip that leaves a port with no profile", () => {
    const wled = { kind: "wled", sink: SINK } as const;
    const adalight = strip("a", { transport: { kind: "serial", portName: "COM3" }, hardware: { firmwareProfile: "adalight" } });
    expect(withWledTransport(state({ ledStrips: [adalight] }), SINK).ledStrips?.[0]?.hardware).toEqual({ firmwareProfile: "adalight" });
    for (const before of [strip("a"), strip("a", { transport: wled })]) {
      expect(withWledTransport(state({ ledStrips: [before] }), SINK).ledStrips).toEqual([strip("a", { transport: wled })]);
    }
  });
});

// Mirrors `forget_wled_in` in Rust (`led_strips.rs`).
describe("withoutWledDevice", () => {
  it("keeps the primary strip's layout with no transport", () => {
    const current = state({ ledStrips: [strip("a", { transport: { kind: "wled", sink: SINK }, layout: LAYOUT })] });
    expect(withoutWledDevice(current, " 10.0.0.5 ")?.ledStrips).toEqual([strip("a", { layout: LAYOUT })]);
  });

  it("drops a waiting strip on the device and a primary one left describing nothing", () => {
    const current = state({
      ledStrips: [
        strip("a", { transport: { kind: "wled", sink: SINK } }),
        strip("b", { enabled: false, transport: { kind: "wled", sink: SINK } }),
      ],
    });
    expect(withoutWledDevice(current, "10.0.0.5")?.ledStrips).toEqual([]);
    expect(withoutWledDevice(current, "10.0.0.6")).toBeNull();
  });
});
