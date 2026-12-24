import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { TvAnchorPlacement } from "@/shared/contracts/roomMap";

import { SelectionLayerContext } from "../selectionLayer";
import { TvAnchorObject } from "../TvAnchorObject";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const tv: TvAnchorPlacement = { x: 1.3, y: 0.3, width: 1, height: 0.1 };
/** Deep enough on screen (40 px) for every handle. */
const deepTv: TvAnchorPlacement = { ...tv, height: 0.5 };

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

  it("is drawn as the kind it was picked as, else as it reads", () => {
    const kindOf = (placement: TvAnchorPlacement, autoKind?: "tv" | "monitor") => {
      const { container, unmount } = render(
        <TvAnchorObject placement={placement} autoKind={autoKind} pxPerMeter={80} selected={false} gridStepPx={40} snapEnabled onSelect={() => {}} onChange={() => {}} />,
      );
      const kind = container.querySelector("[data-screen]")?.getAttribute("data-screen");
      unmount();
      return kind;
    };
    expect(kindOf(tv)).toBe("tv");
    expect(kindOf(tv, "monitor")).toBe("monitor");
    expect(kindOf({ ...tv, screenKind: "tv" }, "monitor")).toBe("tv");
  });

  it("is named as the kind it is drawn as", () => {
    const { container } = render(
      <TvAnchorObject placement={{ ...tv, screenKind: "monitor" }} pxPerMeter={80} selected={false} gridStepPx={40} snapEnabled onSelect={() => {}} onChange={() => {}} />,
    );
    expect(container.textContent).toBe("roomMap:inspector.screenKind.monitor");
  });

  describe("its selection frame", () => {
    const renderSelected = (placement: TvAnchorPlacement = tv, zoom = 1) => {
      const onChange = vi.fn<(updated: TvAnchorPlacement) => void>();
      const onSelect = vi.fn<() => void>();
      const layer = document.createElement("div");
      document.body.appendChild(layer);
      const { container } = render(
        <SelectionLayerContext.Provider value={layer}>
          <TvAnchorObject placement={placement} pxPerMeter={80} selected zoom={zoom} gridStepPx={40} snapEnabled onSelect={onSelect} onChange={onChange} />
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

    const names = (layer: HTMLElement) =>
      [...layer.querySelectorAll<HTMLElement>("[data-testid^=frame-handle-]")].map((h) => h.dataset.testid?.slice("frame-handle-".length));

    it("offers no turn, and one handle at each end while it is thin on screen", () => {
      const { layer } = renderSelected();
      expect(layer.querySelector("[data-testid=frame-rotate]")).toBeNull();
      expect(names(layer)).toEqual(["w", "e"]);
    });

    it("offers every handle once the zoom makes room for them", () => {
      expect(names(renderSelected(tv, 3).layer)).toHaveLength(8);
      expect(names(renderSelected(deepTv).layer)).toHaveLength(8);
      expect(names(renderSelected(deepTv, 0.5).layer)).toEqual(["w", "e"]);
    });

    it("is named beside the frame, not under it", () => {
      const { root, layer } = renderSelected();
      expect(root.textContent).toBe("");
      expect(layer.textContent).toBe("roomMap:objectPanel.tvLabel");
    });

    // The 24 px floor on a side reached the one the handle does not move: 10 cm became 30.
    it("changes the length from an end and leaves the depth as it was", () => {
      const { onChange, handle } = renderSelected();
      drag(handle("e")!, 40, 24);
      const longer = onChange.mock.calls[0]![0];
      expect(longer).toMatchObject({ width: 1.5, height: 0.1 });
      expect(longer.x).toBeCloseTo(1.3);
      expect(longer.y).toBeCloseTo(0.3);
      const other = renderSelected();
      drag(other.handle("w")!, 40, 24);
      const shorter = other.onChange.mock.calls[0]![0];
      expect(shorter.x).toBeCloseTo(1.8);
      expect(shorter.width).toBeCloseTo(0.5);
      expect(shorter.height).toBe(0.1);
    });

    it("draws the frame but no handles when locked", () => {
      const { layer } = renderSelected({ ...tv, locked: true });
      expect(layer.querySelector("[data-testid=selection-frame]")).not.toBeNull();
      expect(layer.querySelectorAll("[data-testid^=frame-handle-]")).toHaveLength(0);
    });

    it("resizes from a corner about the opposite one, ⇧ or not", () => {
      const { onChange, handle } = renderSelected(deepTv);
      drag(handle("se")!, 40, 24, true);
      expect(onChange).toHaveBeenCalledTimes(1);
      const next = onChange.mock.calls[0]![0];
      expect(next.x).toBeCloseTo(1.3);
      expect(next.y).toBeCloseTo(0.3);
      expect(next.width).toBeCloseTo(1.5);
      expect(next.height).toBeCloseTo(0.8);
    });

    it("never goes under 24 px a side", () => {
      const { onChange, handle } = renderSelected(deepTv);
      drag(handle("nw")!, 200, 50);
      const next = onChange.mock.calls[0]![0];
      expect(next.width).toBeCloseTo(0.3);
      expect(next.height).toBeCloseTo(0.3);
      expect(next.x + next.width).toBeCloseTo(2.3);
      expect(next.y + next.height).toBeCloseTo(0.8);
    });

    it("lets go of a press that never moved, so the TV still takes the next one", () => {
      const { onChange, onSelect, root, handle } = renderSelected();
      drag(handle("w")!, 0, 0);
      fireEvent.pointerDown(root, { clientX: 50, clientY: 50, pointerId: 2 });
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onChange).not.toHaveBeenCalled();
    });

    it("puts the size back on Escape mid-resize and writes nothing", () => {
      const { onChange, root, handle } = renderSelected();
      const before = root.style.width;
      const end = handle("w")!;
      fireEvent.pointerDown(end, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
      fireEvent.pointerMove(end, { clientX: -30, clientY: 10, pointerId: 1 });
      expect(root.style.width).not.toBe(before);
      fireEvent.keyDown(window, { key: "Escape" });
      fireEvent.pointerUp(end, { clientX: -30, clientY: 10, pointerId: 1 });
      expect(root.style.width).toBe(before);
      expect(onChange).not.toHaveBeenCalled();
    });
  });
});
