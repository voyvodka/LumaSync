import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_DIMENSIONS } from "@/shared/contracts/roomMap";

import type { WallItem } from "../../../model/wallItems";
import { WallItemObject } from "../WallItemObject";

const renderItem = (over: Partial<WallItem>, { zoom = 1, panMode = false } = {}) => {
  const onSelect = vi.fn<(objectId: string, additive: boolean) => void>();
  const onMove = vi.fn<(objectId: string, x: number, y: number) => void>();
  const item: WallItem = { id: "w", kind: "window", x: 0, y: 2, width: 1.2, sillMeters: 0.9, heightMeters: 1.2, ...over } as WallItem;
  const { container } = render(
    <WallItemObject item={item} config={{ dimensions: DEFAULT_ROOM_DIMENSIONS }} name="Window" pxPerMeter={100} zoom={zoom} selected={false} panMode={panMode} onSelect={onSelect} onMove={onMove} />,
  );
  const element = container.querySelector<HTMLElement>("[data-object-id]")!;
  element.setPointerCapture = () => {};
  const { left, top, width, height } = element.style;
  return { element, onSelect, onMove, box: [left, top, width, height].map(Number.parseFloat) as [number, number, number, number] };
};

describe("WallItemObject", () => {
  // Over the glass itself the wall is dragged by its own line, 12 px across it.
  it("takes a press on the room's side of its wall, off the wall's own handle", () => {
    for (const [at, inside] of [
      [{ x: 0, y: 2 }, ([l, , w]: number[]) => l! >= 6 && l! + w! <= 60],
      [{ x: 5, y: 2 }, ([l, , w]: number[]) => l! + w! <= 494 && l! >= 440],
    ] as const) {
      const { box } = renderItem(at);
      expect(inside([box[0], box[1], box[2]])).toBe(true);
      expect(box[3]).toBe(120);
      expect(box[2]).toBeGreaterThanOrEqual(24);
    }
    const back = renderItem({ x: 2.5, y: 4 }).box;
    expect(back[1] + back[3]).toBeLessThanOrEqual(394);
  });

  it("is as large on screen at any zoom", () => {
    expect(renderItem({}, { zoom: 0.5 }).box[2]).toBe(48);
  });

  it("is picked on a press, and not while the plan is being panned", () => {
    const { element, onSelect } = renderItem({});
    fireEvent.pointerDown(element);
    expect(onSelect).toHaveBeenCalledWith("window-w", false);
    const panned = renderItem({}, { panMode: true });
    fireEvent.pointerDown(panned.element);
    expect(panned.onSelect).not.toHaveBeenCalled();
  });

  it("slides a picture along the walls and hangs it where it is let go; a window and a locked one stay", () => {
    const picture = { kind: "picture", bottomMeters: 1.2, heightMeters: 0.6, width: 0.8 } as Partial<WallItem>;
    const drag = (over: Partial<WallItem>) => {
      const { element, onMove } = renderItem(over);
      fireEvent.pointerDown(element, { clientX: 10, clientY: 200, pointerId: 1 });
      fireEvent.pointerMove(element, { clientX: 210, clientY: 30, pointerId: 1 });
      const { top, left } = element.style;
      fireEvent.pointerUp(element, { clientX: 210, clientY: 30, pointerId: 1 });
      return { onMove, top, left };
    };
    const moved = drag(picture);
    // On the TV wall while still in the hand: its middle 2 m along it.
    expect([moved.left, moved.top]).toEqual(["160px", "6px"]);
    expect(moved.onMove).toHaveBeenCalledWith("picture-w", 2, expect.closeTo(0.3));
    expect(drag({ ...picture, locked: true }).onMove).not.toHaveBeenCalled();
    expect(drag({}).onMove).not.toHaveBeenCalled();
  });
});
