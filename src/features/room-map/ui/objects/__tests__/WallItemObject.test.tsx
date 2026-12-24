import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_DIMENSIONS } from "@/shared/contracts/roomMap";

import type { WallItem } from "../../../model/wallItems";
import { WallItemObject } from "../WallItemObject";

const renderItem = (over: Partial<WallItem>, { zoom = 1, panMode = false } = {}) => {
  const onSelect = vi.fn<(objectId: string) => void>();
  const item: WallItem = { id: "w", kind: "window", x: 0, y: 2, width: 1.2, sillMeters: 0.9, heightMeters: 1.2, ...over };
  const { container } = render(
    <WallItemObject item={item} config={{ dimensions: DEFAULT_ROOM_DIMENSIONS }} name="Window" pxPerMeter={100} zoom={zoom} selected={false} panMode={panMode} onSelect={onSelect} />,
  );
  const element = container.querySelector<HTMLElement>("[data-object-id='window-w']")!;
  const { left, top, width, height } = element.style;
  return { element, onSelect, box: [left, top, width, height].map(Number.parseFloat) as [number, number, number, number] };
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
    expect(onSelect).toHaveBeenCalledWith("window-w");
    const panned = renderItem({}, { panMode: true });
    fireEvent.pointerDown(panned.element);
    expect(panned.onSelect).not.toHaveBeenCalled();
  });
});
