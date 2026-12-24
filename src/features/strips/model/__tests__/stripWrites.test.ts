import { describe, expect, it } from "vitest";

import { DEFAULT_COLOR_CORRECTION, type WledUdpSinkConfig } from "@/shared/contracts/device";
import { DEFAULT_SHELL_STATE, type ShellState } from "@/shared/contracts/shell";
import type { LedStrip } from "@/shared/contracts/strips";
import { withColorCorrection, withHardwareOf, withLayoutOf, withoutStrip, withoutWledDevice, withSerialTransport, withStripLayout, withStripName, withWledTransport } from "../stripWrites";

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

  it("clears a hardware field set to undefined and keeps the rest", () => {
    const current = state({ ledStrips: [strip("a", { hardware: { chipType: "sk6812-rgbw", colorOrder: "grb" } })] });
    expect(withHardwareOf(current, "a", { colorOrder: undefined })?.ledStrips?.[0]?.hardware).toEqual({
      chipType: "sk6812-rgbw",
    });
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

describe("withStripName", () => {
  it("names the strip it is given, trimmed, and leaves the others", () => {
    const patch = withStripName(state({ ledStrips: [strip("a"), strip("b")] }), "b", "  Desk  ");
    expect(patch?.ledStrips).toEqual([strip("a"), strip("b", { name: "Desk" })]);
  });

  it("clears the name on a blank one, back to the device's name", () => {
    const patch = withStripName(state({ ledStrips: [strip("a", { name: "Desk" })] }), "a", "   ");
    expect(patch?.ledStrips).toEqual([strip("a")]);
  });

  // A rename must never land on the primary strip or create one.
  it("writes nothing for an id no strip has", () => {
    expect(withStripName(state({ ledStrips: [strip("a")] }), "zzz", "Desk")).toBeNull();
    expect(withStripName(state(), "a", "Desk")).toBeNull();
  });

  it("caps a long name by characters, never splitting an emoji", () => {
    const long = `${"a".repeat(39)}🎛️🎛️`;
    const name = withStripName(state({ ledStrips: [strip("a")] }), "a", long)?.ledStrips?.[0]?.name;
    expect(Array.from(name ?? "")).toHaveLength(40);
    expect(name?.endsWith("🎛")).toBe(true);
  });

  it("keeps a name through a change of transport: it belongs to the run of LEDs", () => {
    const renamed = { ...state({ ledStrips: [strip("a", { name: "Desk" })] }) };
    expect(withSerialTransport(renamed, "COM3").ledStrips?.[0]?.name).toBe("Desk");
  });
});

describe("withHardwareOf", () => {
  it("sets the fields on the strip it is given and leaves the others, even the primary", () => {
    const current = state({ ledStrips: [strip("a", { hardware: { chipType: "ws2812b-grb" } }), strip("b")] });
    const patch = withHardwareOf(current, "b", { chipType: "sk6812-rgbw" });
    expect(patch?.ledStrips).toEqual([strip("a", { hardware: { chipType: "ws2812b-grb" } }), strip("b", { hardware: { chipType: "sk6812-rgbw" } })]);
  });

  it("clears a field given as undefined", () => {
    const current = state({ ledStrips: [strip("a", { hardware: { colorOrder: "grb", chipType: "ws2812b-grb" } })] });
    expect(withHardwareOf(current, "a", { colorOrder: undefined })?.ledStrips?.[0]?.hardware).toEqual({ chipType: "ws2812b-grb" });
  });

  it("writes nothing for an id no strip has", () => {
    expect(withHardwareOf(state({ ledStrips: [strip("a")] }), "zzz", { chipType: "sk6812-rgbw" })).toBeNull();
    expect(withHardwareOf(state(), "a", { chipType: "sk6812-rgbw" })).toBeNull();
  });
});

describe("withLayoutOf", () => {
  const layout = { totalLeds: 30 } as unknown as Parameters<typeof withLayoutOf>[2];

  // LED Setup opened from a strip's own page lays out that strip, not the primary one.
  it("lays out the strip it is given and leaves the primary as it was", () => {
    const current = state({ ledStrips: [strip("a"), strip("b")] });
    const patch = withLayoutOf(current, "b", layout);
    expect(patch?.ledStrips?.[0]).toEqual(strip("a"));
    expect(patch?.ledStrips?.[1]).toEqual({ ...strip("b"), layout });
  });

  it("writes nothing for a strip forgotten meanwhile", () => {
    expect(withLayoutOf(state({ ledStrips: [strip("a")] }), "gone", layout)).toBeNull();
  });
});

describe("withoutStrip", () => {
  it("drops the strip it is given and keeps the others as they were", () => {
    const current = state({ ledStrips: [strip("a", { name: "Desk" }), strip("b")] });
    expect(withoutStrip(current, "a")?.ledStrips).toEqual([strip("b")]);
  });

  it("writes nothing for an id no strip has", () => {
    expect(withoutStrip(state({ ledStrips: [strip("a")] }), "zzz")).toBeNull();
  });

  // The primary is the first enabled strip, here and in Rust: forgetting it must leave one.
  it("forgetting the primary makes the next strip the primary", () => {
    const current = state({ ledStrips: [strip("a"), strip("b", { enabled: false }), strip("c", { enabled: false })] });
    const next = withoutStrip(current, "a")?.ledStrips;
    expect(next?.map((each) => [each.id, each.enabled])).toEqual([
      ["b", true],
      ["c", false],
    ]);
  });

  it("leaves the primary alone when another strip is forgotten", () => {
    const current = state({ ledStrips: [strip("a"), strip("b", { enabled: false })] });
    expect(withoutStrip(current, "b")?.ledStrips).toEqual([strip("a")]);
  });
});

