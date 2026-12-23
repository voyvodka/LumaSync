import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { TvAnchorPlacement } from "@/shared/contracts/roomMap";

import { SelectionLayerContext } from "../selectionLayer";
import { TvAnchorObject } from "../TvAnchorObject";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const tv: TvAnchorPlacement = { x: 1.3, y: 0.3, width: 1, height: 0.1 };

function renderTv(onChange = vi.fn<(updated: TvAnchorPlacement) => void>()) {
  const onSelect = vi.fn<() => void>();
  const { container } = render(
    <TvAnchorObject placement={tv} pxPerMeter={80} selected={false} gridStepPx={40} snapEnabled onSelect={onSelect} onChange={onChange} />,
  );
  return { onChange, onSelect, root: container.firstElementChild as HTMLElement };
}

describe("TvAnchorObject", () => {
  it("stays where it is after a click, even with the grid snapping", () => {
    const { onChange, onSelect, root } = renderTv();
    fireEvent.pointerDown(root, { clientX: 50, clientY: 50, pointerId: 1 });
    fireEvent.pointerUp(root, { clientX: 51, clientY: 50, pointerId: 1 });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("pulls to a grid line within reach while held, and lands where it was shown", () => {
    const { onChange, root } = renderTv();
    fireEvent.pointerDown(root, { clientX: 50, clientY: 50, pointerId: 1 });
    fireEvent.pointerMove(root, { clientX: 60, clientY: 50, pointerId: 1 });
    expect(root.style.left).toBe("120px");
    expect(root.style.top).toBe("24px");
    fireEvent.pointerUp(root, { clientX: 60, clientY: 50, pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ x: 1.5, y: 0.3 }));
  });

  it("shows the guide it meets while held, not only on release", () => {
    const onChange = vi.fn<(updated: TvAnchorPlacement) => void>();
    const { container } = render(
      <TvAnchorObject
        placement={tv}
        pxPerMeter={80}
        selected={false}
        gridStepPx={40}
        snapEnabled
        onSelect={() => {}}
        onChange={onChange}
        onSnapDragMove={() => ({ snapX: 2, snapY: null, guides: [] })}
      />,
    );
    const root = container.firstElementChild as HTMLElement;
    fireEvent.pointerDown(root, { clientX: 50, clientY: 50, pointerId: 1 });
    fireEvent.pointerMove(root, { clientX: 80, clientY: 50, pointerId: 1 });
    expect(root.style.left).toBe("160px");
    fireEvent.pointerUp(root, { clientX: 80, clientY: 50, pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ x: 2, y: 0.3 }));
  });

  it("lands where it is let go with ⌥ held, off the grid", () => {
    const { onChange, root } = renderTv();
    fireEvent.pointerDown(root, { clientX: 50, clientY: 50, pointerId: 1 });
    fireEvent.pointerMove(root, { clientX: 70, clientY: 50, pointerId: 1, altKey: true });
    fireEvent.pointerUp(root, { clientX: 70, clientY: 50, pointerId: 1, altKey: true });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ x: 1.55, y: 0.3 }));
  });

  describe("its selection frame", () => {
    const renderSelected = (placement: TvAnchorPlacement = tv) => {
      const onChange = vi.fn<(updated: TvAnchorPlacement) => void>();
      const onSelect = vi.fn<() => void>();
      const layer = document.createElement("div");
      document.body.appendChild(layer);
      const { container } = render(
        <SelectionLayerContext.Provider value={layer}>
          <TvAnchorObject placement={placement} pxPerMeter={80} selected gridStepPx={40} snapEnabled onSelect={onSelect} onChange={onChange} />
        </SelectionLayerContext.Provider>,
      );
      const root = container.firstElementChild as HTMLElement;
      root.setPointerCapture = () => {};
      const handle = (name: string) => layer.querySelector<HTMLElement>(`[data-testid=frame-handle-${name}]`);
      return { onChange, onSelect, root, layer, handle };
    };
    const drag = (element: HTMLElement, dx: number, dy: number, shiftKey = false) => {
      fireEvent.pointerDown(element, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
      fireEvent.pointerMove(element, { clientX: 100 + dx, clientY: 100 + dy, pointerId: 1, shiftKey });
      fireEvent.pointerUp(element, { clientX: 100 + dx, clientY: 100 + dy, pointerId: 1, shiftKey });
    };

    it("offers no turn, and a side's middle handle only where the side has room for it", () => {
      const { layer, handle } = renderSelected();
      expect(layer.querySelector("[data-testid=frame-rotate]")).toBeNull();
      for (const name of ["nw", "ne", "sw", "se", "n", "s"]) expect(handle(name)).not.toBeNull();
      expect(handle("e")).toBeNull();
      expect(handle("w")).toBeNull();
    });

    it("draws the frame but no handles when locked", () => {
      const { layer } = renderSelected({ ...tv, locked: true });
      expect(layer.querySelector("[data-testid=selection-frame]")).not.toBeNull();
      expect(layer.querySelectorAll("[data-testid^=frame-handle-]")).toHaveLength(0);
    });

    it("resizes from a corner about the opposite one, ⇧ or not", () => {
      const { onChange, handle } = renderSelected();
      drag(handle("se")!, 40, 24, true);
      expect(onChange).toHaveBeenCalledTimes(1);
      const next = onChange.mock.calls[0]![0];
      expect(next.x).toBeCloseTo(1.3);
      expect(next.y).toBeCloseTo(0.3);
      expect(next.width).toBeCloseTo(1.5);
      expect(next.height).toBeCloseTo(0.4);
    });

    it("never goes under 24 px a side", () => {
      const { onChange, handle } = renderSelected();
      drag(handle("nw")!, 200, 50);
      const next = onChange.mock.calls[0]![0];
      expect(next.width).toBeCloseTo(0.3);
      expect(next.height).toBeCloseTo(0.3);
      expect(next.x + next.width).toBeCloseTo(2.3);
      expect(next.y + next.height).toBeCloseTo(0.4);
    });

    it("lets go of a press that never moved, so the TV still takes the next one", () => {
      const { onChange, onSelect, root, handle } = renderSelected();
      drag(handle("nw")!, 0, 0);
      fireEvent.pointerDown(root, { clientX: 50, clientY: 50, pointerId: 2 });
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onChange).not.toHaveBeenCalled();
    });

    it("puts the size back on Escape mid-resize and writes nothing", () => {
      const { onChange, root, handle } = renderSelected();
      const before = root.style.width;
      const corner = handle("nw")!;
      fireEvent.pointerDown(corner, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
      fireEvent.pointerMove(corner, { clientX: -30, clientY: 10, pointerId: 1 });
      expect(root.style.width).not.toBe(before);
      fireEvent.keyDown(window, { key: "Escape" });
      fireEvent.pointerUp(corner, { clientX: -30, clientY: 10, pointerId: 1 });
      expect(root.style.width).toBe(before);
      expect(onChange).not.toHaveBeenCalled();
    });
  });
});
