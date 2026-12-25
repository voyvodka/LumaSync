import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import type { DisplayInfo } from "@/shared/contracts/display";

import { displayName } from "../displayName";

const t = ((key: string, options?: { n?: number }) => (options?.n ? `${key}:${options.n}` : key)) as unknown as TFunction;
const display = (id: string, label: string, x: number, isPrimary = false): DisplayInfo => ({
  id,
  label,
  builtIn: false,
  width: 1920,
  height: 1080,
  x,
  y: 0,
  scaleFactor: 1,
  isPrimary,
});

describe("displayName", () => {
  it("keeps the monitor's own name", () => {
    const d = display("a", "VG27VQ", 0, true);
    expect(displayName(d, [d, display("b", "MSI G241V E2", 1920)], t)).toBe("VG27VQ");
  });

  it("calls a laptop's panel what it is, whatever the system calls it", () => {
    for (const label of ["", "Built-in Retina Display"]) {
      const d = { ...display("a", label, 0, true), builtIn: true };
      expect(displayName(d, [d], t)).toBe("calibration:setup.displayBuiltIn");
    }
  });

  it("numbers two monitors of one name left to right, wherever the main one is", () => {
    const right = display("a", "VG27VQ", 1920, true);
    const left = display("b", "VG27VQ", 0);
    const other = display("c", "MSI G241V E2", -1920);
    const all = [right, other, left];
    expect(displayName(left, all, t)).toBe("VG27VQ 1");
    expect(displayName(right, all, t)).toBe("VG27VQ 2");
    expect(displayName(other, all, t)).toBe("MSI G241V E2");
  });

  it("calls a nameless main display that", () => {
    const d = display("a", "", 0, true);
    expect(displayName(d, [d], t)).toBe("calibration:setup.displayMain");
  });

  it("numbers the other nameless ones from 2, left to right, the main display being 1", () => {
    const main = display("a", "", 0, true);
    const right = display("b", "", 1920);
    const left = display("c", "", -1920);
    expect(displayName(left, [main, right, left], t)).toBe("calibration:setup.displayN:2");
    expect(displayName(right, [main, right, left], t)).toBe("calibration:setup.displayN:3");
  });
});
