import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FurniturePlacement, RoomMapConfig } from "@/shared/contracts/roomMap";

import { field, openMore, renderCard, ROOM, type } from "../../dock/__tests__/renderCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));

const table: FurniturePlacement = { id: "t", type: "table", x: 1, y: 1, width: 1, height: 0.6, label: "Work table" };

/** With the sofa beside it the table reads as a coffee table when no model is picked. */
const SOFA: FurniturePlacement = { id: "s", type: "sofa", x: 0.6, y: 1.8, width: 2, height: 0.9 };

function show(item: FurniturePlacement = table, config: Partial<RoomMapConfig> = {}) {
  return renderCard({ kind: "furniture", item }, { config: { ...ROOM, furniture: [item, SOFA], ...config } }).actions;
}

/** Opens a picker by its name and presses one of its options; a pick lands after the list's short exit. */
function choose(picker: string, option: string) {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${picker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: `) }));
  fireEvent.click(screen.getByRole("option", { name: option }));
  act(() => {
    vi.advanceTimersByTime(200);
  });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("FurnitureCard — model", () => {
  it("says when the piece is outside the room's shape", () => {
    // The corner an L-shaped room leaves out.
    const footprint = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 2 }, { x: 5, y: 2 }, { x: 5, y: 4 }, { x: 0, y: 4 }];
    show({ ...table, x: 3.6, y: 0.4 }, { footprint });
    expect(screen.getByText("roomMap:inspector.outsideShape")).toBeTruthy();
    cleanup();
    show();
    expect(screen.queryByText("roomMap:inspector.outsideShape")).toBeNull();
  });

  it("offers Auto, named for what it reads as, and the type's own models", () => {
    show();
    const picker = screen.getByRole("button", { name: /^roomMap:inspector\.modelLabel: / });
    expect(picker.textContent).toContain("roomMap:furniture.variant.coffee");
    // The value says the model and the name over it says that Auto picked it.
    expect(screen.getByText("roomMap:inspector.modelAutoLabel")).toBeInTheDocument();
    fireEvent.click(picker);
    for (const v of ["desk", "coffee", "dining", "side"]) {
      expect(screen.getByRole("option", { name: `roomMap:furniture.variant.${v}` })).toBeDefined();
    }
  });

  it("keeps a pick and clears it on Auto", () => {
    const first = show();
    choose("roomMap:inspector.modelLabel", "roomMap:furniture.variant.desk");
    expect(first.onUpdateFurniture).toHaveBeenLastCalledWith("t", { variant: "desk" }, undefined);

    cleanup();
    const second = show({ ...table, variant: "desk" });
    choose("roomMap:inspector.modelLabel", 'roomMap:inspector.modelAuto {"model":"roomMap:furniture.variant.coffee"}');
    expect(second.onUpdateFurniture).toHaveBeenLastCalledWith("t", { variant: undefined }, undefined);
  });

  it("clears a variant the new type does not take when the type changes", () => {
    const { onUpdateFurniture } = show({ ...table, variant: "desk", tone: "walnut" });
    openMore();
    choose("roomMap:inspector.furnitureTypeLabel", "roomMap:furniture.type.storage");
    expect(onUpdateFurniture).toHaveBeenLastCalledWith("t", { type: "storage", variant: undefined, tone: "walnut", topMeters: undefined }, undefined);
  });
});

describe("FurnitureCard — colour and size", () => {
  it("picks a colour from the type's palette and clears it on Default", () => {
    const { onUpdateFurniture } = show();
    fireEvent.click(screen.getByRole("button", { name: /^roomMap:inspector\.toneLabel: / }));
    expect(screen.queryByRole("radio", { name: "roomMap:furniture.tone.slate" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "roomMap:furniture.tone.walnut" }));
    expect(onUpdateFurniture).toHaveBeenLastCalledWith("t", { tone: "walnut" }, undefined);
    fireEvent.click(screen.getByRole("radio", { name: "roomMap:inspector.toneDefault" }));
    expect(onUpdateFurniture).toHaveBeenLastCalledWith("t", { tone: undefined }, undefined);
  });

  it("labels the footprint's second side Depth, and offers the piece's height empty by default", () => {
    const { onUpdateFurniture } = show();
    type(field("roomMap:inspector.depthLabel"), "0.7");
    expect(onUpdateFurniture).toHaveBeenLastCalledWith("t", { height: 0.7 }, false);
    openMore();
    const height = field("roomMap:inspector.heightLabel");
    expect(height.value).toBe("");
    expect(height.placeholder).toBe("0.43");
  });
});

describe("FurnitureCard — position and rotation", () => {
  it("takes a typed X and Y, each on its own", () => {
    const { onUpdateFurniture } = show();
    openMore();
    expect(field("roomMap:inspector.xLabel").value).toBe("1.00");
    type(field("roomMap:inspector.xLabel"), "2.4");
    expect(onUpdateFurniture).toHaveBeenLastCalledWith("t", { x: 2.4 }, false);
    type(field("roomMap:inspector.yLabel"), "0,5");
    expect(onUpdateFurniture).toHaveBeenLastCalledWith("t", { y: 0.5 }, false);
  });

  it("wraps a rotation typed past a full turn or below zero", () => {
    const { onUpdateFurniture } = show({ ...table, rotation: 350 });
    type(field("roomMap:inspector.furnitureRotationLabel"), "-90");
    expect(onUpdateFurniture).toHaveBeenLastCalledWith("t", { rotation: 270 }, false);
    type(field("roomMap:inspector.furnitureRotationLabel"), "370");
    expect(onUpdateFurniture).toHaveBeenLastCalledWith("t", { rotation: 10 }, false);
  });

  it("holds every number, the name and the delete while the piece is locked", () => {
    show({ ...table, locked: true });
    openMore();
    for (const name of [
      "roomMap:inspector.xLabel",
      "roomMap:inspector.yLabel",
      "roomMap:inspector.widthLabel",
      "roomMap:inspector.depthLabel",
      "roomMap:inspector.heightLabel",
      "roomMap:inspector.furnitureRotationLabel",
    ]) {
      expect(field(name)).toBeDisabled();
    }
    expect(screen.queryByRole("textbox", { name: "roomMap:inspector.furnitureNameLabel" })).toBeNull();
    expect(screen.getByTestId("dock-card-name")).toHaveTextContent("Work table");
    expect(screen.getByRole("button", { name: "roomMap:objectPanel.delete" })).toBeDisabled();
  });
});

describe("FurnitureCard — name and actions", () => {
  it("renames on Enter, and puts the name back on Escape or when emptied", () => {
    const { onRename } = show();
    const name = screen.getByRole("textbox", { name: "roomMap:inspector.furnitureNameLabel" }) as HTMLInputElement;
    type(name, "Desk by the window");
    expect(onRename).toHaveBeenLastCalledWith("furniture-t", "Desk by the window");

    fireEvent.change(name, { target: { value: "Something else" } });
    fireEvent.keyDown(name, { key: "Escape" });
    expect(name.value).toBe("Work table");
    fireEvent.change(name, { target: { value: "   " } });
    fireEvent.blur(name);
    expect(name.value).toBe("Work table");
    expect(onRename).toHaveBeenCalledTimes(1);
  });

  it("turns, duplicates and deletes from the row, and locks from More", () => {
    const actions = show();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:contextMenu.rotate" }));
    fireEvent.click(screen.getByRole("button", { name: "roomMap:contextMenu.duplicate" }));
    fireEvent.click(screen.getByRole("button", { name: "roomMap:objectPanel.delete" }));
    openMore();
    fireEvent.click(screen.getByRole("button", { name: "roomMap:objectPanel.lock" }));
    expect(actions.onRotate).toHaveBeenCalledTimes(1);
    expect(actions.onDuplicate).toHaveBeenCalledWith("furniture-t");
    expect(actions.onDelete).toHaveBeenCalledWith("furniture-t");
    expect(actions.onToggleLock).toHaveBeenCalledWith("furniture-t");
  });
});

describe("FurnitureCard — a computer or a speaker", () => {
  const speaker: FurniturePlacement = { id: "x", type: "other", variant: "speaker", x: 2, y: 1, width: 0.17, height: 0.2 };

  it("names the piece by what it is, and says so under a name of its own", () => {
    show(speaker);
    expect(screen.getByDisplayValue("roomMap:furniture.variant.speaker")).toBeTruthy();
    cleanup();
    show({ ...speaker, label: "Left" });
    expect(screen.getAllByText("roomMap:furniture.variant.speaker").length).toBeGreaterThan(0);
  });

  // Of one type with the box, and nothing like it in size: a speaker kept 60 cm wide.
  it("takes the size of what it becomes, about the same middle, and gives up its height", () => {
    const { onUpdateFurniture } = show({ ...speaker, variant: undefined, x: 1, y: 1, width: 0.6, height: 0.6, topMeters: 0.7 });
    choose("roomMap:inspector.modelLabel", "roomMap:furniture.variant.speaker");
    expect(onUpdateFurniture).toHaveBeenLastCalledWith("x", { variant: "speaker", width: 0.17, height: 0.2, x: 1.215, y: 1.2, topMeters: undefined, rotation: 180 }, undefined);
  });
});
