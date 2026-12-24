/**
 * FurnitureObject — ROOM-02 structural render test
 *
 * ROOM-02: furniture renders with label and shows resize handles when selected
 * and unlocked.
 *
 * Drag resize is pointer-event driven with coordinate math — happy-dom does not
 * compute getBoundingClientRect, so delta assertions require a real browser.
 * The tests here pin structural rendering: label visibility, handle presence,
 * and locked-state suppression of handles.
 */
/// <reference types="node" />
import { readFileSync } from "node:fs";

import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, it, expect, vi } from "vitest";

import { FurnitureObject } from "../FurnitureObject";
import styles from "../FurnitureObject.module.css";
import { SelectionLayerContext } from "../selectionLayer";
import type { FurniturePlacement } from "@/shared/contracts/roomMap";

const BASE_PLACEMENT: FurniturePlacement = {
  id: "sofa-1",
  type: "sofa",
  x: 1,
  y: 1,
  width: 2,
  height: 1,
  label: "Corner sofa",
  locked: false,
};

const PX_PER_METER = 80;

const BASE_PROPS = {
  placement: BASE_PLACEMENT,
  model: { kind: "upholstered", seats: 3, arms: true, corner: null } as const,
  pxPerMeter: PX_PER_METER,
  selected: false,
  roomWidth: 6,
  roomDepth: 5,
  gridStepPx: 40,
  snapEnabled: false,
  onSelect: vi.fn(),
  onChange: vi.fn(),
};

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

/** The plan's top layer, where a selected piece draws its frame. */
function withLayer(ui: ReactNode) {
  const layer = document.createElement("div");
  document.body.appendChild(layer);
  return { ui: <SelectionLayerContext.Provider value={layer}>{ui}</SelectionLayerContext.Provider>, layer };
}

describe("FurnitureObject", () => {
  it("draws a type from a newer build as other instead of throwing", () => {
    const placement = { ...BASE_PLACEMENT, type: "hammock" } as unknown as FurniturePlacement;
    render(<FurnitureObject {...BASE_PROPS} placement={placement} />);
    expect(screen.getByText("Corner sofa")).toBeDefined();
  });

  // ROOM-02: furniture renders with label
  it("ROOM-02: renders the placement label as visible text", () => {
    render(<FurnitureObject {...BASE_PROPS} />);
    expect(screen.getByText("Corner sofa")).toBeDefined();
  });

  it("marks a piece outside the room's shape, and nothing else", () => {
    const { container, rerender } = render(<FurnitureObject {...BASE_PROPS} outside />);
    expect(container.querySelector("[data-furniture-id]")?.hasAttribute("data-outside")).toBe(true);
    rerender(<FurnitureObject {...BASE_PROPS} />);
    expect(container.querySelector("[data-furniture-id]")?.hasAttribute("data-outside")).toBe(false);
  });

  it("does not draw a frame when not selected", () => {
    const { ui, layer } = withLayer(<FurnitureObject {...BASE_PROPS} selected={false} />);
    render(ui);
    expect(layer.querySelector("[data-testid=selection-frame]")).toBeNull();
  });

  // Corner-only 8 px handles read as no resize at all, and turning a piece had no handle.
  it("draws eight resize handles and a turn knob in the top layer when selected and unlocked", () => {
    const { ui, layer } = withLayer(<FurnitureObject {...BASE_PROPS} selected={true} />);
    render(ui);
    expect(layer.querySelectorAll("[data-testid^=frame-handle-]")).toHaveLength(8);
    expect(layer.querySelector("[data-testid=frame-rotate]")).not.toBeNull();
  });

  it("keeps a handle at each end and its knob on a thin piece, turned or not", () => {
    for (const [width, height, zoom, ends] of [[1.2, 0.15, 1, ["w", "e"]], [0.15, 1.2, 1, ["n", "s"]], [2, 1, 0.25, ["w", "e"]]] as const) {
      const { ui, layer } = withLayer(<FurnitureObject {...BASE_PROPS} zoom={zoom} selected placement={{ ...BASE_PLACEMENT, width, height, rotation: 30 }} />);
      const view = render(ui);
      const drawn = [...layer.querySelectorAll<HTMLElement>("[data-testid^=frame-handle-]")].map((h) => h.dataset.testid);
      expect(drawn).toEqual(ends.map((end) => `frame-handle-${end}`));
      expect(layer.querySelector("[data-testid=frame-rotate]")).not.toBeNull();
      view.unmount();
    }
  });

  it("draws the frame but no handles when selected but locked", () => {
    const { ui, layer } = withLayer(
      <FurnitureObject {...BASE_PROPS} selected={true} placement={{ ...BASE_PLACEMENT, locked: true }} />,
    );
    render(ui);
    expect(layer.querySelector("[data-testid=selection-frame]")).not.toBeNull();
    expect(layer.querySelectorAll("[data-testid^=frame-handle-]")).toHaveLength(0);
  });

  it("stays inside the room while dragged past its wall", () => {
    const onChange = vi.fn<(updated: FurniturePlacement) => void>();
    const { container } = render(<FurnitureObject {...BASE_PROPS} onChange={onChange} />);
    const piece = container.querySelector("[data-furniture-id]") as HTMLElement;
    fireEvent.pointerDown(piece, { clientX: 100, clientY: 100, pointerId: 1 });
    // 800 px at 80 px/m is 10 m to the right, past the 6 m wall.
    fireEvent.pointerMove(piece, { clientX: 900, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(piece, { clientX: 900, clientY: 100, pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ x: 4 }));
  });

  it("lifts while carried, and Esc puts it back with nothing written", () => {
    const onChange = vi.fn<(updated: FurniturePlacement) => void>();
    const { container } = render(<FurnitureObject {...BASE_PROPS} onChange={onChange} />);
    const piece = container.querySelector("[data-furniture-id]") as HTMLElement;
    fireEvent.pointerDown(piece, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(piece, { clientX: 104, clientY: 100, pointerId: 1 });
    // Inside the slop it is still a click: nothing lifts.
    expect(piece.hasAttribute("data-dragging")).toBe(false);
    fireEvent.pointerMove(piece, { clientX: 180, clientY: 100, pointerId: 1 });
    expect(piece.hasAttribute("data-dragging")).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(piece, { clientX: 180, clientY: 100, pointerId: 1 });
    expect(piece.hasAttribute("data-dragging")).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    expect(piece.style.left).toBe(`${BASE_PLACEMENT.x * PX_PER_METER}px`);
  });

  it("holds the grid on the axis a guide did not catch", () => {
    const onChange = vi.fn<(updated: FurniturePlacement) => void>();
    const onSnapDragMove = vi.fn(() => ({ snapX: 2.2, snapY: null, guides: [] }));
    const { container } = render(
      <FurnitureObject
        {...BASE_PROPS}
        placement={{ ...BASE_PLACEMENT, x: 1.3, y: 1.7 }}
        snapEnabled
        onChange={onChange}
        onSnapDragMove={onSnapDragMove}
      />,
    );
    const piece = container.querySelector("[data-furniture-id]") as HTMLElement;
    fireEvent.pointerDown(piece, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(piece, { clientX: 140, clientY: 116, pointerId: 1 });
    fireEvent.pointerUp(piece, { clientX: 140, clientY: 116, pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ x: 2.2, y: 2 }));
  });

  it("root div is positioned at pxPerMeter-scaled coordinates", () => {
    const { container } = render(<FurnitureObject {...BASE_PROPS} />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.style.left).toBe(`${BASE_PLACEMENT.x * PX_PER_METER}px`);
    expect(root.style.top).toBe(`${BASE_PLACEMENT.y * PX_PER_METER}px`);
    expect(root.style.width).toBe(`${BASE_PLACEMENT.width * PX_PER_METER}px`);
    expect(root.style.height).toBe(`${BASE_PLACEMENT.height * PX_PER_METER}px`);
  });

  it("renders with grab cursor when unlocked and default cursor when locked", () => {
    const { container: c1 } = render(
      <FurnitureObject {...BASE_PROPS} placement={{ ...BASE_PLACEMENT, locked: false }} />,
    );
    expect((c1.firstElementChild as HTMLElement).className).toMatch(/cursor-grab/);

    const { container: c2 } = render(
      <FurnitureObject {...BASE_PROPS} placement={{ ...BASE_PLACEMENT, locked: true }} />,
    );
    expect((c2.firstElementChild as HTMLElement).className).toMatch(/cursor-default/);
  });

  // A click selected the piece and then snapped it to the grid as though it had been dragged, so a
  // sofa off the grid jumped half a metre the moment it was clicked.
  it("stays where it is after a click, even with the grid snapping", () => {
    const onChange = vi.fn<(updated: FurniturePlacement) => void>();
    const onSelect = vi.fn<(id: string) => void>();
    const placement = { ...BASE_PLACEMENT, x: 1.3, y: 1.7 };
    const { container } = render(
      <FurnitureObject {...BASE_PROPS} placement={placement} snapEnabled onChange={onChange} onSelect={onSelect} />,
    );
    const piece = container.querySelector("[data-furniture-id]") as HTMLElement;
    fireEvent.pointerDown(piece, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(piece, { clientX: 101, clientY: 101, pointerId: 1 });
    fireEvent.pointerUp(piece, { clientX: 101, clientY: 101, pointerId: 1 });
    expect(onSelect).toHaveBeenCalledWith("sofa-1", false);
    expect(onChange).not.toHaveBeenCalled();
    expect(piece.style.left).toBe(`${1.3 * PX_PER_METER}px`);
  });

  // Snapping every step made a drag jump half a metre at a time; a line catches only what comes near it.
  it("catches a drag on a grid line it ends near, and leaves the axis that is far from one", () => {
    const onChange = vi.fn<(updated: FurniturePlacement) => void>();
    const { container } = render(
      <FurnitureObject {...BASE_PROPS} placement={{ ...BASE_PLACEMENT, x: 1.3, y: 1.7 }} snapEnabled onChange={onChange} />,
    );
    const piece = container.querySelector("[data-furniture-id]") as HTMLElement;
    fireEvent.pointerDown(piece, { clientX: 100, clientY: 100, pointerId: 1 });
    // 16 px at 80 px/m is 0.2 m; the 40 px grid is half a metre.
    fireEvent.pointerMove(piece, { clientX: 116, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(piece, { clientX: 116, clientY: 100, pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ x: 1.5, y: 1.7 }));
  });
});

describe("FurnitureObject — a resize let go", () => {
  // The corner under the pointer went as the piece turned thin, and the resize never ended.
  it("keeps the handle it began with while the piece turns thin under it", () => {
    const onChange = vi.fn<(placement: FurniturePlacement) => void>();
    const layer = document.createElement("div");
    document.body.appendChild(layer);
    const view = (placement: FurniturePlacement) => (
      <SelectionLayerContext.Provider value={layer}>
        <FurnitureObject {...BASE_PROPS} zoom={0.5} selected placement={placement} onChange={onChange} />
      </SelectionLayerContext.Provider>
    );
    const { rerender } = render(view(BASE_PLACEMENT));
    const corner = layer.querySelector<HTMLElement>("[data-testid=frame-handle-se]")!;
    fireEvent.pointerDown(corner, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(corner, { clientX: 0, clientY: -20, pointerId: 1 });
    expect(corner.isConnected).toBe(true);
    fireEvent.pointerUp(corner, { clientX: 0, clientY: -20, pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ width: 2, height: 0.5 }));
    rerender(view(onChange.mock.calls[0]![0]));
    expect(layer.querySelector("[data-testid=frame-handle-se]")).toBeNull();
    expect(layer.querySelector("[data-testid=frame-handle-e]")).not.toBeNull();
  });

  // Smaller, it had no room for its wing and turned into a slab under the pointer.
  it("stops a corner desk at the least its shape is drawn at", () => {
    const onChange = vi.fn<(placement: FurniturePlacement) => void>();
    const desk: FurniturePlacement = { id: "sofa-1", type: "table", variant: "desk", x: 1, y: 1, width: 2, height: 1.6, deskShape: "cornerLeft" };
    const model = { kind: "desk", screenX: null, look: { shape: "cornerLeft", legs: "frame" } } as const;
    const { ui, layer } = withLayer(<FurnitureObject {...BASE_PROPS} placement={desk} model={model} selected onChange={onChange} />);
    render(ui);
    const corner = layer.querySelector<HTMLElement>("[data-testid=frame-handle-se]")!;
    fireEvent.pointerDown(corner, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(corner, { clientX: -150, clientY: -120, pointerId: 1 });
    fireEvent.pointerUp(corner, { clientX: -150, clientY: -120, pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ x: 1, y: 1, width: 1.2, height: 1 }));
  });

  // A press in the open corner took the desk, and the chair there could not be picked.
  it("leaves a corner desk's open corner to what stands there: only its drawn top takes a press", () => {
    const piece = (over: Partial<FurniturePlacement>) => {
      const desk: FurniturePlacement = { id: "sofa-1", type: "table", variant: "desk", x: 1, y: 1, width: 2, height: 1.6, ...over };
      const model = { kind: "desk", screenX: null, look: { shape: desk.deskShape ?? "straight", legs: "frame" } } as const;
      const { container } = render(<FurnitureObject {...BASE_PROPS} placement={desk} model={model} />);
      return container.querySelector("[data-furniture-id]")!;
    };
    expect(styles.open).toBeTruthy();
    for (const deskShape of ["cornerLeft", "cornerRight"] as const) {
      const corner = piece({ deskShape });
      expect(corner).toHaveClass(styles.open!);
      expect(corner.querySelector("svg path")).not.toBeNull();
      expect(piece({ deskShape, width: 1, height: 0.8 })).not.toHaveClass(styles.open!);
    }
    for (const deskShape of [undefined, "curved"] as const) expect(piece({ deskShape })).not.toHaveClass(styles.open!);
    const css = readFileSync("src/features/room-map/ui/objects/FurnitureObject.module.css", "utf8");
    expect(css).toMatch(/\.open \{ pointer-events: none; \}/);
    expect(css).toMatch(/\.open :global\(path\) \{ pointer-events: auto; \}/);
  });

  it("puts the piece back on Escape mid-resize and writes nothing", () => {
    const onChange = vi.fn<(placement: FurniturePlacement) => void>();
    const { ui, layer } = withLayer(<FurnitureObject {...BASE_PROPS} selected onChange={onChange} />);
    const view = render(ui);
    const piece = view.container.querySelector<HTMLElement>("[data-furniture-id=sofa-1]")!;
    const handle = layer.querySelector<HTMLElement>("[data-testid=frame-handle-e]")!;
    const before = piece.style.width;
    fireEvent.pointerDown(handle, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 80, clientY: 0, pointerId: 1 });
    expect(piece.style.width).not.toBe(before);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(piece.style.width).toBe(before);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("FurnitureObject — a gesture the map answers with the same piece", () => {
  // The map clamps, or a group cannot move: `onChange` comes back with nothing new to draw.
  const box = (el: HTMLElement) => ({ left: el.style.left, top: el.style.top, width: el.style.width, transform: el.style.transform });
  const drag = (el: HTMLElement, dx: number, dy: number) => {
    fireEvent.pointerDown(el, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    fireEvent.pointerMove(el, { clientX: dx, clientY: dy, pointerId: 1 });
    fireEvent.pointerUp(el, { clientX: dx, clientY: dy, pointerId: 1 });
  };

  it.each([
    ["moved", null],
    ["resized", "frame-handle-e"],
    ["turned", "frame-rotate"],
  ])("draws it as stored once it is let go %s", (_, handle) => {
    const { ui, layer } = withLayer(<FurnitureObject {...BASE_PROPS} selected onChange={() => {}} />);
    const { container } = render(ui);
    const piece = container.querySelector<HTMLElement>("[data-furniture-id]")!;
    const before = box(piece);
    drag(handle ? layer.querySelector<HTMLElement>(`[data-testid=${handle}]`)! : piece, 90, 0);
    expect(box(piece)).toEqual(before);
  });

  it("draws the dragged one of a group as stored when the group did not move", () => {
    const onGroupDragEnd = vi.fn<(dx: number, dy: number) => void>();
    const { container } = render(<FurnitureObject {...BASE_PROPS} grouped onGroupDragMove={() => {}} onGroupDragEnd={onGroupDragEnd} />);
    const piece = container.querySelector<HTMLElement>("[data-furniture-id]")!;
    const before = box(piece);
    drag(piece, 90, 0);
    expect(onGroupDragEnd).toHaveBeenCalledTimes(1);
    expect(box(piece)).toEqual(before);
  });
});
