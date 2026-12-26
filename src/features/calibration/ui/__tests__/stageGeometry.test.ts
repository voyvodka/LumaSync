import { describe, expect, it } from "vitest";

import { ends, type StartPoint, type StripShape } from "../../model/startPoint";
import { computeStage, frameFor, nearFrame } from "../stageGeometry";

// A strip with a stand gap: LED #1 on either side of the gap, heading either way.
const SHAPE: StripShape = { counts: { top: 16, right: 14, bottom: 16, left: 14 }, gap: 3 };

describe("computeStage — the flow from LED #1", () => {
  const gapEnds = ends(SHAPE)!;
  const cases = (["A", "B"] as const).flatMap((end) =>
    (["cw", "ccw"] as const).map((direction) => [end, direction] as const),
  );

  // Heading into the stand gap used to draw nothing: the first run was LED #1 alone, and the
  // light's way across the gap to the far side was never shown.
  it.each(cases)("draws a flow and its head from gap end %s heading %s", (end, direction) => {
    const layout = computeStage(SHAPE, { led: gapEnds[end], direction }, frameFor({ width: 1920, height: 1080 }));

    expect(layout.flow).not.toBeNull();
    expect(layout.head).not.toBeNull();
  });
});

describe("computeStage — what is left over", () => {
  const f = frameFor({ width: 2560, height: 1440 });
  const strip: StripShape = { counts: { top: 34, right: 18, bottom: 34, left: 18 }, gap: 0 };
  const spareOf = (leds: number, start = { led: { edge: "bottom", k: 0 }, direction: "ccw" } as StartPoint) => computeStage(strip, start, f, leds).spare!;
  const points = (path: string) => [...path.matchAll(/M([\d.]+) ([\d.]+)H([\d.]+)/g)].map(([, from, y, to]) => ({ from: Number(from), to: Number(to), y: Number(y) }));

  it("is folded on the screen, inside the light's way, with one dash for each LED", () => {
    for (const leds of [1, 2, 76, 900, 4000]) {
      const { path, pitch, leds: said } = spareOf(leds);
      const rows = points(path);
      expect(said).toBe(leds);
      expect(rows.reduce((sum, row) => sum + Math.round(Math.abs(row.to - row.from) / pitch) + 1, 0)).toBe(leds);
      for (const { from, to, y } of rows) {
        expect(Math.min(from, to)).toBeGreaterThan(f.x + 18);
        expect(Math.max(from, to)).toBeLessThan(f.x + f.w - 18);
        expect(y).toBeGreaterThan(f.y + 18);
        expect(y).toBeLessThan(f.y + f.h - 18);
      }
    }
  });

  it("lies beside the last LED, its number on the side of the middle, and is none with nothing over", () => {
    const right = spareOf(76, { led: { edge: "bottom", k: 0 }, direction: "ccw" });
    const left = spareOf(76, { led: { edge: "bottom", k: 33 }, direction: "ccw" });
    const middle = f.x + f.w / 2;
    const placed = [right, left].map(({ label }) => [label.x < middle ? "left half" : "right half", label.side]);
    expect(placed).toEqual([["right half", "left"], ["left half", "right"]]);
    expect(computeStage(strip, { led: { edge: "bottom", k: 0 }, direction: "cw" }, f).spare).toBeNull();
  });
});

// The stage runs up under the display picker: only the area around the screen shows where LED #1 can go.
describe("nearFrame", () => {
  const f = { x: 100, y: 80, w: 400, h: 240 };
  it("is near on the screen, just around it, and further below where the stand's + sits", () => {
    expect(nearFrame(300, 200, f)).toBe(true);
    expect(nearFrame(60, 40, f)).toBe(true);
    expect(nearFrame(300, 80 + 240 + 70, f)).toBe(true);
  });
  it("is not near further out, as under the display picker at the stage's top", () => {
    expect(nearFrame(20, 5, f)).toBe(false);
    expect(nearFrame(300, 20, f)).toBe(false);
    expect(nearFrame(560, 200, f)).toBe(false);
  });
});
