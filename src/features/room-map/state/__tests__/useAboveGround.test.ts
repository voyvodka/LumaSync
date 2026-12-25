// What a drag from straight above does beside carrying a piece.
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { buildFootprint } from "../../model/roomFootprint";
import { type AboveGroundArgs, useAboveGround } from "../useAboveGround";

const dimensions = { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 };
const L = { dimensions, footprint: buildFootprint({ kind: "L", corner: "bottomRight", width: 2, depth: 1.5 }, dimensions) };
const PPM = 100;

function open(over: Partial<AboveGroundArgs> = {}) {
  const onBox = vi.fn<AboveGroundArgs["onBox"]>();
  const onResize = vi.fn<AboveGroundArgs["onResize"]>();
  const onReshape = vi.fn<AboveGroundArgs["onReshape"]>();
  const args: AboveGroundArgs = { config: { dimensions }, drawing: null, onBox, onResize, onReshape, plan: null, onFloor: () => false, ...over };
  const { result, rerender } = renderHook((props: AboveGroundArgs) => useAboveGround(props), { initialProps: args });
  return { ...result.current, onBox, onResize, onReshape, set: (next: Partial<AboveGroundArgs>) => rerender({ ...args, ...next }) };
}

describe("a box over the floor", () => {
  it("is drawn as it goes and picks what it covers once let go", () => {
    const { ground, sketch, onBox } = open();
    const box = ground.grab({ x: 3, y: 2 }, PPM, true, null)!;
    box.move({ x: 1, y: 2.5 }, false);
    expect(sketch.read()).toEqual({ kind: "box", rect: { x0: 1, y0: 2, x1: 3, y1: 2.5 } });
    expect(onBox).not.toHaveBeenCalled();
    box.drop(true);
    expect(sketch.read()).toBeNull();
    expect(onBox).toHaveBeenCalledExactlyOnceWith({ x0: 1, y0: 2, x1: 3, y1: 2.5 }, true);
  });

  it("picks nothing where it is let go of with Esc, and starts from no piece", () => {
    const { ground, sketch, onBox } = open();
    expect(ground.grab({ x: 3, y: 2 }, PPM, false)).toBeNull();
    expect(ground.grab({ x: 3, y: 2 }, PPM, false, "furniture-locked")).toBeNull();
    const box = ground.grab({ x: 3, y: 2 }, PPM, false, null)!;
    box.move({ x: 1, y: 1 }, false);
    box.drop(false);
    expect(sketch.read()).toBeNull();
    expect(onBox).not.toHaveBeenCalled();
  });
});

describe("a wall", () => {
  it("is marked under the pointer, and no more once that is over a piece or gone", () => {
    const { ground, sketch } = open();
    expect(ground.hover({ x: 5.05, y: 2 }, PPM)).toBeNull();
    expect(ground.hover({ x: 5.05, y: 2 }, PPM, null)).toBe("col-resize");
    expect(sketch.read()).toMatchObject({ kind: "walls", outline: null });
    expect(ground.hover({ x: 2, y: -0.05 }, PPM, null)).toBe("row-resize");
    // The glass is the window's: dragged, it is what goes.
    expect(ground.hover({ x: 2, y: -0.05 }, PPM, "window-w")).toBeNull();
    expect(ground.grab({ x: 2, y: -0.05 }, PPM, false, "window-w")).toBeNull();
    ground.hover({ x: 2, y: -0.05 }, PPM, null);
    expect(ground.hover({ x: 2, y: -0.05 }, PPM, "furniture-sofa")).toBeNull();
    expect(sketch.read()).toBeNull();
    ground.hover({ x: 5.05, y: 2 }, PPM, null);
    ground.hover(null, 0);
    expect(sketch.read()).toBeNull();
  });

  it("shows the room as it is pulled and makes it once, where it is let go", () => {
    const { ground, sketch, onResize, onReshape } = open();
    const wall = ground.grab({ x: 5.05, y: 2 }, PPM, false, null)!;
    wall.move({ x: 5.4, y: 2 }, false);
    wall.move({ x: 5.55, y: 2 }, false);
    expect(sketch.read()).toMatchObject({ kind: "walls", lengths: [{ was: 5, is: 5.5 }] });
    expect(onResize).not.toHaveBeenCalled();
    wall.drop(true);
    expect(sketch.read()).toBeNull();
    expect(onResize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ dimensions: { ...dimensions, widthMeters: 5.5 } }));
    expect(onReshape).not.toHaveBeenCalled();
  });

  it("is put back by Esc, and one brought back to its place changes nothing", () => {
    const { ground, sketch, onResize } = open();
    for (const [back, commit] of [[5.55, false], [5.05, true]] as const) {
      const wall = ground.grab({ x: 5.05, y: 2 }, PPM, false, null)!;
      wall.move({ x: 5.55, y: 2 }, false);
      wall.move({ x: back, y: 2 }, false);
      wall.drop(commit);
      expect(sketch.read()).toBeNull();
    }
    expect(onResize).not.toHaveBeenCalled();
  });

  it("inside the room's box changes its outline alone", () => {
    const { ground, onResize, onReshape } = open({ config: L });
    const wall = ground.grab({ x: 3.05, y: 3.4 }, PPM, false, null)!;
    wall.move({ x: 3.45, y: 3 }, false);
    wall.drop(true);
    expect(onReshape.mock.calls[0]![0]).toContainEqual({ x: 3.4, y: 4 });
    expect(onResize).not.toHaveBeenCalled();
  });

  it("takes a notch where a plain room's is double-clicked, and only there", () => {
    const { ground, onReshape, set } = open();
    expect(ground.twice({ x: 1, y: 4.05 }, PPM, null)).toBe(true);
    expect(onReshape.mock.calls[0]![0]).toContainEqual({ x: 0.7, y: 3.6 });
    expect(ground.twice({ x: 1, y: 3 }, PPM, null)).toBe(false);
    expect(ground.twice({ x: 1, y: 4.05 }, PPM, "usb-s")).toBe(false);
    set({ config: L });
    expect(ground.twice({ x: 1, y: 4.05 }, PPM, null)).toBe(true);
    expect(onReshape).toHaveBeenCalledOnce();
  });
});

describe("the picked floor plan", () => {
  const rect = { x: -1, y: 0, width: 7, depth: 5 };
  const held = () => ({ rect, onHold: vi.fn<NonNullable<AboveGroundArgs["plan"]>["onHold"]>(), onMove: vi.fn<NonNullable<AboveGroundArgs["plan"]>["onMove"]>() });

  it("is carried from anywhere on it, whatever stands there, and moves once", () => {
    const plan = held();
    const { ground, sketch } = open({ plan });
    expect(ground.hover({ x: 1, y: 1 }, PPM)).toBe("grab");
    const drag = ground.grab({ x: 1, y: 1 }, PPM, false)!;
    drag.move({ x: 1.5, y: 0.75 }, false);
    const at = { ...rect, x: -0.5, y: -0.25 };
    expect(sketch.read()).toEqual({ kind: "plan", rect: at });
    expect(plan.onHold).toHaveBeenLastCalledWith(at);
    expect(plan.onMove).not.toHaveBeenCalled();
    drag.drop(true);
    expect([sketch.read(), plan.onHold.mock.lastCall]).toEqual([null, [null]]);
    expect(plan.onMove).toHaveBeenCalledExactlyOnceWith(at);
    // A click on it is one on whatever is there.
    expect(drag.click).toBeUndefined();
  });

  it("goes back on Esc, and is left where the press is off it", () => {
    const plan = held();
    const { ground } = open({ plan });
    expect(ground.grab({ x: 6.5, y: 1 }, PPM, false)).toBeNull();
    const drag = ground.grab({ x: 1, y: 1 }, PPM, false)!;
    drag.move({ x: 2, y: 1 }, false);
    drag.drop(false);
    expect(plan.onMove).not.toHaveBeenCalled();
    expect(plan.onHold).toHaveBeenLastCalledWith(null);
  });
});

describe("a new zone", () => {
  it("is drawn from the press, over whatever stands there, and stays square", () => {
    const drawing = vi.fn<NonNullable<AboveGroundArgs["drawing"]>>();
    const { ground, sketch } = open({ drawing });
    expect(ground.hover({ x: 1, y: 1 }, PPM)).toBe("crosshair");
    const zone = ground.grab({ x: 1, y: 1 }, PPM, false)!;
    zone.move({ x: 2.2, y: 1.4 }, false);
    expect(sketch.read()).toEqual({ kind: "zone", rect: { x0: 1, y0: 1, x1: expect.closeTo(2.2), y1: expect.closeTo(2.2) } });
    zone.drop(true);
    expect(drawing).toHaveBeenCalledExactlyOnceWith({ x0: 1, y0: 1, x1: expect.closeTo(2.2), y1: expect.closeTo(2.2) });
  });

  it("is half the tallest cube round a click, and starts inside the room from a press outside it", () => {
    const drawing = vi.fn<NonNullable<AboveGroundArgs["drawing"]>>();
    const { ground } = open({ drawing });
    ground.grab({ x: 2.5, y: 2 }, PPM, false)!.click!();
    expect(drawing).toHaveBeenLastCalledWith({ x0: 1.875, y0: 1.375, x1: 3.125, y1: 2.625 });
    const zone = ground.grab({ x: -1, y: 1 }, PPM, false)!;
    zone.move({ x: 1, y: 1.5 }, false);
    zone.drop(true);
    expect(drawing).toHaveBeenLastCalledWith({ x0: 0, y0: 1, x1: 1, y1: 2 });
  });
});
