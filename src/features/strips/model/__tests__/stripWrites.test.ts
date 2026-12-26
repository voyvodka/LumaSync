import { describe, expect, it } from "vitest";

import { DEFAULT_COLOR_CORRECTION } from "@/shared/contracts/device";
import { DEFAULT_SHELL_STATE, type ShellState } from "@/shared/contracts/shell";
import type { LedStrip } from "@/shared/contracts/strips";
import { withColorCorrection, withStripLayout } from "../stripWrites";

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
  it("takes the first placement's id, else strip-1, and the global colour correction", () => {
    const placed = state({
      colorCorrection: DEFAULT_COLOR_CORRECTION,
      roomMap: { ...DEFAULT_SHELL_STATE.roomMap!, usbStrips: [placement("usb-a", "COM9"), placement("usb-b", "COM3")] } as never,
    });
    expect(withStripLayout(placed, LAYOUT).ledStrips).toEqual([strip("usb-a", { layout: LAYOUT, colorCorrection: DEFAULT_COLOR_CORRECTION })]);
    expect(withStripLayout(state(), LAYOUT).ledStrips?.[0]?.id).toBe("strip-1");
  });
});

describe("the tape a write brings", () => {
  it("is stored beside the layout where it says something, over what the strip has", () => {
    const written = (strips: LedStrip[], tape?: LedStrip["tape"]) => withStripLayout(state({ ledStrips: strips }), LAYOUT, tape).ledStrips![0]!;
    expect(written([strip("a")])).toStrictEqual(strip("a", { layout: LAYOUT }));
    expect(written([], { ledsPerMeter: 60 }).tape).toEqual({ ledsPerMeter: 60 });
    expect(written([strip("a", { tape: { leds: 180, laps: 2 } })], { ledsPerMeter: 60, laps: 2 }).tape).toEqual({ ledsPerMeter: 60, laps: 2 });
    // Laid once round again: the page says it by leaving it out.
    expect(written([strip("a", { tape: { leds: 180, laps: 2 } })], { ledsPerMeter: 60 }).tape).toEqual({ ledsPerMeter: 60 });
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
