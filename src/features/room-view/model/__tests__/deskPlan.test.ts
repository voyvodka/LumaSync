import { describe, expect, it } from "vitest";

import type { DeskShape, FurniturePlacement } from "@/shared/contracts/roomMap";

import { CHEST_WIDTH, coveredPieces, coveredRects, deskOutline, deskPlan, deskStand, type LocalRect } from "../deskPlan";

const SHAPES: DeskShape[] = ["straight", "curved", "cornerLeft", "cornerRight"];

const desk = (over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id: "d", type: "table", variant: "desk", x: 1, y: 0.5, width: 1.6, height: 1.4, ...over });

/** Even-odd: whether a point is inside the outline. */
function inside(points: ReadonlyArray<readonly [number, number]>, x: number, y: number): boolean {
  let within = false;
  points.forEach(([ax, ay], i) => {
    const [bx, by] = points[(i + 1) % points.length]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) within = !within;
  });
  return within;
}

describe("deskPlan", () => {
  it("gives a corner desk a run along the back and a wing at the sitter's side", () => {
    expect(deskPlan(1.6, 1.4, "cornerLeft")).toMatchObject({ wing: -1, runD: 0.7 });
    expect(deskPlan(1.6, 1.4, "cornerRight")).toMatchObject({ wing: 1, runD: 0.7 });
    expect(deskPlan(1.6, 1.4, "straight")).toEqual({ shape: "straight", runD: 1.4, wing: 0, wingW: 0 });
  });

  it("draws one too small for its shape straight", () => {
    expect(deskPlan(1.1, 1.4, "cornerLeft").shape).toBe("straight");
    expect(deskPlan(0.8, 0.6, "curved").shape).toBe("straight");
  });
});

describe("coveredRects", () => {
  it("is the box of any piece but a corner desk", () => {
    const box = [{ x: 0, y: 0, hw: 0.8, hd: 0.7 }];
    expect(coveredRects(desk())).toEqual(box);
    expect(coveredRects(desk({ deskShape: "curved" }))).toEqual(box);
    // Stored under a model that is not a desk, a shape is not read.
    expect(coveredRects(desk({ variant: "dining", deskShape: "cornerLeft" }))).toEqual(box);
  });

  it.each([0, 90, 180, 270, 30])("puts a corner's run and wing on the plan as they stand turned by %i degrees", (rotation) => {
    const item = desk({ deskShape: "cornerRight", rotation });
    const [run, wing] = coveredPieces(item);
    const a = (rotation * Math.PI) / 180;
    const middle = (f: FurniturePlacement) => [f.x + f.width / 2 - item.x - item.width / 2, f.y + f.height / 2 - item.y - item.height / 2] as const;
    const back = ([x, y]: readonly [number, number]) => [x * Math.cos(a) + y * Math.sin(a), -x * Math.sin(a) + y * Math.cos(a)];
    // Undone about the desk's middle, they lie where the unturned desk has them.
    expect(back(middle(run!))[0]).toBeCloseTo(0);
    expect(back(middle(run!))[1]).toBeCloseTo(-0.35);
    expect(back(middle(wing!))[0]).toBeCloseTo(0.8 - wing!.width / 2);
    expect(back(middle(wing!))[1]).toBeCloseTo(0.35);
    expect([run!.width, run!.height, wing!.height].map((v) => Math.round(v * 100) / 100)).toEqual([1.6, 0.7, 0.7]);
  });
});

describe("deskOutline", () => {
  const SIZES = [[0.9, 0.55], [1.2, 1.0], [1.6, 1.4], [2.4, 2.0], [3.2, 0.9]] as const;

  it.each(SHAPES)("keeps a %s top inside its box, and reaches every side of it", (shape) => {
    for (const [w, d] of SIZES) {
      const points = deskOutline(w, d, deskPlan(w, d, shape));
      const xs = points.map(([x]) => x);
      const ys = points.map(([, y]) => y);
      expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([-w / 2, w / 2, -d / 2, d / 2]);
    }
  });

  // One rule for the drawing and for what is over the top, or a press missed what it was on.
  it.each(["cornerLeft", "cornerRight"] as const)("covers what coveredRects says a %s desk covers", (deskShape) => {
    const points = deskOutline(1.6, 1.4, deskPlan(1.6, 1.4, deskShape));
    const rects = coveredRects(desk({ deskShape }));
    for (let x = -0.77; x < 0.8; x += 0.1) {
      for (let y = -0.67; y < 0.7; y += 0.1) {
        // The rounded inner corner is a little more top than the two rectangles.
        const nearInner = Math.abs(Math.abs(x) - (0.8 - rects[1]!.hw * 2)) < 0.1 && Math.abs(y) < 0.1;
        if (!nearInner) expect(inside(points, x, y)).toBe(rects.some((r) => Math.abs(x - r.x) <= r.hw && Math.abs(y - r.y) <= r.hd));
      }
    }
  });
});

describe("deskStand", () => {
  const computer = (x: number, y = -0.1): LocalRect => ({ x, y, hw: 0.11, hd: 0.225 });

  it("puts the chest at the right end, and at the other where a computer stands there", () => {
    const plan = deskPlan(1.4, 0.7);
    expect(deskStand(1.4, 0.7, plan, "drawers").chest).toEqual({ side: 1, at: "run" });
    expect(deskStand(1.4, 0.7, plan, "drawers", [computer(0.45)]).chest).toEqual({ side: -1, at: "run" });
    expect(deskStand(1.4, 0.7, plan, "drawers", [computer(0.45), computer(-0.45)]).chest).toBeNull();
  });

  it("puts a corner's chest at the free end, else at the front of its wing", () => {
    const plan = deskPlan(1.6, 1.4, "cornerRight");
    expect(deskStand(1.6, 1.4, plan, "drawers").chest).toEqual({ side: -1, at: "run" });
    expect(deskStand(1.6, 1.4, plan, "drawers", [computer(-0.55, -0.35)]).chest).toEqual({ side: 1, at: "wing" });
  });

  it("stands a corner desk that lifts on three columns, and any other on two", () => {
    expect(deskStand(1.6, 1.4, deskPlan(1.6, 1.4, "cornerLeft"), "lift").columns).toHaveLength(3);
    expect(deskStand(1.4, 0.7, deskPlan(1.4, 0.7), "lift").columns).toHaveLength(2);
    expect(deskStand(1.4, 0.7, deskPlan(1.4, 0.7), "wood")).toEqual({ chest: null, columns: [] });
  });

  /** Every place a computer is put by hand along the run, at every width, one and a pair of them. */
  it("keeps every column clear of the computers, wherever they stand", () => {
    for (const shape of SHAPES) {
      for (const w of [1.2, 1.4, 1.6, 1.8]) {
        const d = shape.startsWith("corner") ? 1.4 : 0.7;
        const plan = deskPlan(w, d, shape);
        for (let x = 0.12 - w / 2; x <= w / 2 - 0.12; x += 0.05) {
          const box = computer(x, plan.runD / 2 - d / 2);
          for (const column of deskStand(w, d, plan, "lift", [box]).columns) {
            const clear = Math.abs(column.x - box.x) >= box.hw + 0.0375 || Math.abs(column.z - box.y) >= box.hd + 0.0375;
            expect(clear, `${shape} ${w} at ${x.toFixed(2)}`).toBe(true);
          }
        }
      }
    }
  });

  it("keeps the chest clear of the computers, wherever they stand", () => {
    for (const w of [1.2, 1.4, 1.6, 1.8]) {
      for (let x = 0.12 - w / 2; x <= w / 2 - 0.12; x += 0.05) {
        const box = computer(x);
        const { chest } = deskStand(w, 0.7, deskPlan(w, 0.7), "drawers", [box]);
        if (chest) expect(Math.abs(chest.side * (w / 2 - CHEST_WIDTH / 2) - x)).toBeGreaterThanOrEqual(CHEST_WIDTH / 2 + 0.11);
      }
    }
  });
});
