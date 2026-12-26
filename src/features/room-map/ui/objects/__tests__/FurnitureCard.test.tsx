import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FurniturePlacement, RoomMapConfig } from "@/shared/contracts/roomMap";

import { deskEdited } from "../../../model/deskEdit";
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
  // The models are tiles of pictures, every other list one of words.
  fireEvent.click(within(screen.queryByTestId("model-grid") ?? document.body).getByRole(screen.queryByTestId("model-grid") ? "button" : "option", { name: option }));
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
      expect(within(screen.getByTestId("model-grid")).getByRole("button", { name: `roomMap:furniture.variant.${v}` })).toBeDefined();
    }
  });

  // Made one in a room with no screen, a box stood there as a monitor the lights did not go by.
  it("offers a box to be anything small and no monitor, which the library adds", () => {
    show({ id: "b", type: "other", x: 1, y: 1, width: 0.6, height: 0.6 });
    fireEvent.click(screen.getByRole("button", { name: /^roomMap:inspector\.modelLabel: / }));
    const offered = within(screen.getByTestId("model-grid")).getAllByRole("button").map((option) => option.textContent);
    expect(offered.slice(1)).toEqual(["computer", "speaker", "laptop", "mirror", "wallShelf", "radiator"].map((v) => `roomMap:furniture.variant.${v}`));
  });

  it("keeps a pick and clears it on Auto", () => {
    const first = show();
    choose("roomMap:inspector.modelLabel", "roomMap:furniture.variant.desk");
    expect(first.onUpdateFurniture).toHaveBeenLastCalledWith("t", { variant: "desk" }, undefined);

    cleanup();
    const second = show({ ...table, variant: "desk" });
    // A desk's shape, legs and size have the bar; its model is under "More".
    expect(screen.queryByRole("button", { name: /^roomMap:inspector\.modelLabel: / })).toBeNull();
    openMore();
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
    fireEvent.click(screen.getByRole("radio", { name: "roomMap:inspector.toneDefault · roomMap:furniture.tone.oak" }));
    expect(onUpdateFurniture).toHaveBeenLastCalledWith("t", { tone: undefined }, undefined);
  });

  it("offers no tone that is the piece's own by another name, and reads a stored one as that", () => {
    show({ ...table, tone: "oak" });
    fireEvent.click(screen.getByRole("button", { name: /^roomMap:inspector\.toneLabel: / }));
    expect(screen.queryByRole("radio", { name: "roomMap:furniture.tone.oak" })).toBeNull();
    expect(screen.getByRole("radio", { name: /^roomMap:inspector\.toneDefault/ })).toHaveAttribute("aria-checked", "true");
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
    const { onMoveObject, onUpdateFurniture } = show();
    openMore();
    expect(field("roomMap:inspector.xLabel").value).toBe("1.00");
    type(field("roomMap:inspector.xLabel"), "2.4");
    expect(onMoveObject).toHaveBeenLastCalledWith("furniture-t", 2.4, table.y, false);
    type(field("roomMap:inspector.yLabel"), "0,5");
    expect(onMoveObject).toHaveBeenLastCalledWith("furniture-t", table.x, 0.5, false);
    // Not an edit of the piece alone: what stands on it goes along.
    expect(onUpdateFurniture).not.toHaveBeenCalled();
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

  it("turns in the box of its angle, duplicates and deletes from the row, and locks from More", () => {
    const actions = show();
    const turn = screen.getByRole("button", { name: "roomMap:contextMenu.rotate" });
    expect(turn.parentElement).toContainElement(screen.getByRole("spinbutton", { name: "roomMap:inspector.furnitureRotationLabel" }));
    fireEvent.click(turn);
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

describe("FurnitureCard — a desk", () => {
  const desk: FurniturePlacement = { id: "t", type: "table", variant: "desk", x: 1.5, y: 0, width: 1.4, height: 0.7 };
  const shapeOf = (name: string) => `roomMap:inspector.deskShape.${name}`;
  const pick = (picker: "deskShapeLabel" | "deskLegsLabel", option: string) => choose(`roomMap:inspector.${picker}`, option);

  it("has shape, legs, colour and size in the bar, and its model and angle under More", () => {
    show(desk);
    const bar = screen.getByTestId("dock-card");
    for (const label of ["deskShapeLabel", "deskLegsLabel", "toneLabel"]) expect(bar).toContainElement(screen.getByRole("button", { name: new RegExp(`^roomMap:inspector\\.${label}: `) }));
    for (const label of ["widthLabel", "depthLabel"]) expect(bar).toContainElement(field(`roomMap:inspector.${label}`));
    expect(screen.queryByRole("spinbutton", { name: "roomMap:inspector.furnitureRotationLabel" })).toBeNull();
    openMore();
    expect(field("roomMap:inspector.furnitureRotationLabel")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^roomMap:inspector\.modelLabel: / })).toBeInTheDocument();
    cleanup();
    // Any other table keeps them where they were.
    show();
    expect(screen.queryByTestId("desk-shape")).toBeNull();
    expect(field("roomMap:inspector.furnitureRotationLabel")).toBeInTheDocument();
  });

  it("stores the legs picked with the model, and the steel frame as nothing", () => {
    const first = show(desk);
    pick("deskLegsLabel", "roomMap:inspector.deskLegs.lift");
    expect(first.onUpdateDesk).toHaveBeenLastCalledWith("t", { variant: "desk", deskLegs: "lift" });
    cleanup();
    const second = show({ ...desk, deskLegs: "lift" });
    pick("deskLegsLabel", "roomMap:inspector.deskLegs.frame");
    expect(second.onUpdateDesk).toHaveBeenLastCalledWith("t", { variant: "desk", deskLegs: undefined });
  });

  it("puts the height of one that lifts in the bar, within what a frame reaches, and its depth under More", () => {
    const { onUpdateFurniture } = show({ ...desk, deskLegs: "lift" });
    expect(screen.queryByRole("spinbutton", { name: "roomMap:inspector.depthLabel" })).toBeNull();
    type(field("roomMap:inspector.heightLabel"), "2");
    expect(onUpdateFurniture).not.toHaveBeenCalled();
    type(field("roomMap:inspector.heightLabel"), "1.1");
    expect(onUpdateFurniture).toHaveBeenLastCalledWith("t", { topMeters: 1.1 }, false);
    openMore();
    expect(field("roomMap:inspector.depthLabel")).toBeInTheDocument();
  });

  it("colours the top and the legs from one list", () => {
    const { onUpdateFurniture } = show(desk);
    fireEvent.click(screen.getByRole("button", { name: /^roomMap:inspector\.toneLabel: / }));
    const rows = screen.getAllByRole("radiogroup");
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual(["roomMap:inspector.deskTopTone", "roomMap:inspector.deskLegsLabel"]);
    fireEvent.click(within(rows[0]!).getByRole("radio", { name: "roomMap:furniture.tone.birch" }));
    expect(onUpdateFurniture).toHaveBeenLastCalledWith("t", { tone: "birch" }, undefined);
    fireEvent.click(within(rows[1]!).getByRole("radio", { name: "roomMap:furniture.tone.white" }));
    expect(onUpdateFurniture).toHaveBeenLastCalledWith("t", { variant: "desk", deskLegTone: "white" }, undefined);
  });

  it("types no size smaller than its shape is drawn at", () => {
    const { onUpdateFurniture } = show({ ...desk, width: 1.8, height: 1.4, deskShape: "cornerLeft" });
    type(field("roomMap:inspector.widthLabel"), "0.5");
    expect(onUpdateFurniture).not.toHaveBeenCalled();
    type(field("roomMap:inspector.widthLabel"), "1.2");
    expect(onUpdateFurniture).toHaveBeenLastCalledWith("t", { width: 1.2 }, false);
  });

  it("offers a corner the wall only where its wing has one too", () => {
    const offered = (item: FurniturePlacement) => {
      show(item);
      fireEvent.click(screen.getByTestId("desk-legs"));
      const names = screen.getAllByRole("option").map((option) => option.textContent);
      cleanup();
      return names.includes("roomMap:inspector.deskLegs.wall");
    };
    const corner = { ...desk, width: 1.8, height: 1.4, deskShape: "cornerLeft" as const };
    expect(offered(desk)).toBe(true);
    expect(offered(corner)).toBe(false);
    expect(offered({ ...corner, x: 0 })).toBe(true);
    // Hung already and carried off: still there to be seen as what it is.
    expect(offered({ ...corner, deskLegs: "wall" })).toBe(true);
  });

  it("says that a wall desk away from a wall stands on its frame", () => {
    show({ ...desk, deskLegs: "wall" });
    expect(screen.queryByText("roomMap:inspector.deskOffWall")).toBeNull();
    cleanup();
    show({ ...desk, y: 1, deskLegs: "wall" });
    expect(screen.getByText("roomMap:inspector.deskOffWall")).toBeInTheDocument();
    openMore();
    expect(screen.getByText("roomMap:inspector.deskNeedsWall")).toBeInTheDocument();
  });

  it("says which wall a corner desk is short of", () => {
    const corner = { ...desk, width: 1.8, height: 1.4, deskShape: "cornerLeft" as const, deskLegs: "wall" as const };
    show(corner);
    expect(screen.getByText("roomMap:inspector.deskWingOffWall")).toBeInTheDocument();
    expect(screen.queryByText("roomMap:inspector.deskOffWall")).toBeNull();
    openMore();
    expect(screen.getByText("roomMap:inspector.deskWingNeedsWall")).toBeInTheDocument();
    cleanup();
    show({ ...corner, y: 1 });
    expect(screen.getByText("roomMap:inspector.deskOffWall")).toBeInTheDocument();
  });

  it("says that a desk is too small for the legs picked", () => {
    show({ ...desk, width: 0.7, height: 0.6, deskLegs: "drawers" });
    expect(screen.getByText("roomMap:inspector.deskTooSmall")).toBeInTheDocument();
    openMore();
    expect(screen.getByText('roomMap:inspector.deskNeedsSize {"width":"0.75","depth":"0.38"}')).toBeInTheDocument();
    cleanup();
    show({ ...desk, width: 0.7, height: 0.6, deskLegs: "wood" });
    expect(screen.queryByText("roomMap:inspector.deskTooSmall")).toBeNull();
  });

  it("keeps the depth of one that lifts next to its width when both are under More", () => {
    show({ ...desk, deskLegs: "lift" });
    openMore();
    const more = screen.getAllByRole("spinbutton").map((input) => input.getAttribute("aria-label"));
    expect(more.indexOf("roomMap:inspector.depthLabel")).toBe(more.indexOf("roomMap:inspector.furnitureRotationLabel") - 1);
  });

  it("locks both pickers with the desk", () => {
    show({ ...desk, locked: true });
    for (const id of ["desk-shape", "desk-legs"]) expect(screen.getByTestId(id)).toBeDisabled();
  });

  /** The card over a map that keeps what it is told. */
  function live(furniture: FurniturePlacement[], over: Partial<RoomMapConfig> = {}) {
    let config: RoomMapConfig = { ...ROOM, ...over, furniture };
    const view = renderCard({ kind: "furniture", item: furniture.find((f) => f.id === "t")! }, { config });
    const answer = () => {
      const [id, patch, beside] = view.actions.onUpdateDesk.mock.lastCall!;
      config = { ...config, ...deskEdited(config, id, patch, beside) };
      const item = config.furniture.find((f) => f.id === id)!;
      view.store({ kind: "furniture", item }, { config });
      return item;
    };
    const shape = (name: string) => {
      pick("deskShapeLabel", name);
      return answer();
    };
    const legs = (name: string) => {
      pick("deskLegsLabel", `roomMap:inspector.deskLegs.${name}`);
      return answer();
    };
    const edit = (patch: Partial<FurniturePlacement>) => {
      config = { ...config, ...deskEdited(config, "t", patch) };
      view.store({ kind: "furniture", item: config.furniture.find((f) => f.id === "t")! }, { config });
    };
    const raise = (topMeters: number) => edit({ topMeters });
    return { shape, legs, raise, edit, tv: () => config.tvAnchor, piece: (id: string) => config.furniture.find((f) => f.id === id), ids: () => config.furniture.map((f) => f.id).sort(), actions: view.actions };
  }

  it("gives back the exact size after looking through the shapes", () => {
    const { shape } = live([desk]);
    expect(shape(shapeOf("curved"))).toMatchObject({ width: 1.4, height: 0.7 });
    expect(shape(shapeOf("cornerRight")).height).toBe(1.4);
    // Each worked out from the desk as it was, not from the one before it.
    const left = shape(shapeOf("cornerLeft"));
    expect(left.x + left.width).toBeCloseTo(2.9);
    expect(shape(shapeOf("straight"))).toMatchObject({ x: 1.5, y: 0, width: 1.4, height: 0.7 });
  });

  it("goes back to where the desk now is once it was moved after the pick", () => {
    const { shape, edit } = live([desk]);
    shape(shapeOf("cornerRight"));
    edit({ x: 0.4, y: 1 });
    expect(shape(shapeOf("straight"))).toMatchObject({ x: 0.4, y: 1 });
  });

  it("works each shape out from the room as it was, with what the last one slid along back in its place", () => {
    const speaker: FurniturePlacement = { id: "sp", type: "other", variant: "speaker", x: 1.6, y: 0.75, width: 0.17, height: 0.2 };
    const { shape, piece } = live([{ ...desk, height: 1 }, speaker]);
    shape(shapeOf("cornerRight"));
    expect(piece("sp")).not.toEqual(speaker);
    shape(shapeOf("curved"));
    expect(piece("sp")).toEqual(speaker);
    // On the left the wing is under it, which where it was slid to would not have shown.
    shape(shapeOf("cornerRight"));
    shape(shapeOf("cornerLeft"));
    expect(piece("sp")).toEqual(speaker);
  });

  it("puts the screen of a wing that went back on it with the shape, at the height it has by then", () => {
    const corner = { ...desk, width: 1.8, height: 1.5, deskShape: "cornerLeft" as const };
    const tvAnchor = { x: 1.5, y: 1.175, width: 0.6, height: 0.05, screenKind: "monitor" as const, mountHeightMeters: 1.1 };
    const { shape, raise, tv } = live([corner], { tvAnchor });
    shape(shapeOf("straight"));
    expect(tv()!.y).toBeLessThan(0.3);
    raise(0.955);
    shape(shapeOf("curved"));
    expect(tv()!.y).toBeLessThan(0.3);
    shape(shapeOf("cornerLeft"));
    expect(tv()).toEqual({ ...tvAnchor, mountHeightMeters: 1.3 });
  });

  it("shows a corner too small for its wing as the straight desk it is drawn as, and makes it one again when picked", () => {
    const { shape, piece } = live([{ ...desk, deskShape: "cornerLeft" }]);
    expect(screen.getByTestId("desk-shape")).toHaveTextContent(shapeOf("straight"));
    expect(shape(shapeOf("cornerLeft"))).toMatchObject({ deskShape: "cornerLeft", height: 1.4 });
    expect(screen.getByTestId("desk-shape")).toHaveTextContent(shapeOf("cornerLeft"));
    shape(shapeOf("straight"));
    expect(piece("t")).toMatchObject({ width: 1.4, height: 0.7 });
  });

  it("takes a typed size a shrunk corner is drawn at", () => {
    const { onUpdateFurniture } = show({ ...desk, deskShape: "cornerLeft" });
    type(field("roomMap:inspector.depthLabel"), "0.75");
    expect(onUpdateFurniture).toHaveBeenLastCalledWith("t", { height: 0.75 }, false);
  });

  it("says on the option that a Hue light would lose the top it stands on", () => {
    const light = { channelIndex: 0, x: (1.7 / 5) * 2 - 1, y: 1 - (0.85 / 4) * 2, z: (0.8 / 2.5) * 2 - 1, zOrigin: "user" as const };
    show({ ...desk, height: 1 }, { furniture: [{ ...desk, height: 1 }], hueChannels: [light] });
    fireEvent.click(screen.getByTestId("desk-shape"));
    expect(screen.getByRole("option", { name: `roomMap:inspector.deskStrandsLight ${JSON.stringify({ shape: shapeOf("cornerRight") })}` })).not.toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("option", { name: shapeOf("curved") })).toBeInTheDocument();
  });

  // Raised to 1.30 m, a chest of drawers was as tall and the field to lower it had left the bar.
  it("puts a raised desk back to the height it had when its legs no longer lift", () => {
    const own = live([desk]);
    own.legs("lift");
    own.raise(1.3);
    expect(own.legs("drawers").topMeters).toBeUndefined();
    cleanup();
    const typed = live([{ ...desk, topMeters: 0.8 }]);
    typed.legs("lift");
    typed.raise(1.2);
    expect(typed.legs("wood").topMeters).toBe(0.8);
    cleanup();
    // Between two that do not, a height of the desk's own stays.
    expect(live([{ ...desk, topMeters: 0.8 }]).legs("wood").topMeters).toBe(0.8);
  });

  it("puts what stands on the desk back where it was with the shape", () => {
    const speaker: FurniturePlacement = { id: "sp", type: "other", variant: "speaker", x: 1.6, y: 0.75, width: 0.17, height: 0.2 };
    const { shape, piece } = live([{ ...desk, height: 1 }, speaker]);
    shape(shapeOf("cornerRight"));
    expect(piece("sp")!.y).toBeLessThan(0.6);
    shape(shapeOf("straight"));
    expect(piece("sp")).toEqual(speaker);
  });

  it("offers no corner where the next desk leaves no room for one", () => {
    const main: FurniturePlacement = { ...desk, id: "main", x: 0.6 };
    const { onUpdateDesk } = show({ ...desk, x: 0, width: 0.6, height: 1.3 }, { furniture: [{ ...desk, x: 0, width: 0.6, height: 1.3 }, main], tvAnchor: { x: 1, y: 0.1, width: 0.6, height: 0.05, screenKind: "monitor" } });
    fireEvent.click(screen.getByTestId("desk-shape"));
    const left = screen.getByRole("option", { name: `roomMap:inspector.deskNoRoom ${JSON.stringify({ shape: shapeOf("cornerLeft") })}` });
    expect(left).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(left);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(onUpdateDesk).not.toHaveBeenCalled();
  });

  it("names the desk a turned one takes in, as it does", () => {
    const side: FurniturePlacement = { id: "side", type: "table", variant: "desk", x: 0.9, y: 0, width: 0.6, height: 1.3 };
    const turned = { ...desk, rotation: 180 };
    const config = { furniture: [side, turned], tvAnchor: { x: 1.9, y: 0.1, width: 0.6, height: 0.05, screenKind: "monitor" as const } };
    const { onUpdateDesk } = show(turned, config);
    pick("deskShapeLabel", `roomMap:inspector.deskJoins ${JSON.stringify({ shape: shapeOf("cornerLeft") })}`);
    expect(onUpdateDesk.mock.lastCall![2]).toMatchObject({ remove: "side" });
  });

  it("says that a corner takes in the desk beside it, takes it in, and gives it back", () => {
    const side: FurniturePlacement = { id: "side", type: "table", variant: "desk", x: 0.9, y: 0, width: 0.6, height: 1.3 };
    const { shape, ids } = live([side, desk]);
    const joins = `roomMap:inspector.deskJoins ${JSON.stringify({ shape: shapeOf("cornerLeft") })}`;
    expect(shape(joins)).toMatchObject({ x: 0.9, width: 2 });
    expect(ids()).toEqual(["t"]);
    // To the other corner: the desk on the left is one of its own again.
    shape(shapeOf("cornerRight"));
    expect(ids()).toEqual(["side", "t"]);
    shape(joins);
    expect(shape(shapeOf("straight"))).toMatchObject(desk);
    expect(ids()).toEqual(["side", "t"]);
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
