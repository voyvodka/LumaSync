import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CardTarget } from "@/features/room-view/ui/RoomView3D";
import { DEFAULT_ROOM_MAP, type RoomCorner, type RoomMapConfig, resolveRoomFootprint } from "@/shared/contracts/roomMap";

import { FURNITURE_DEFAULT_SIZE } from "../../model/furnitureKinds";
import { TV_DEFAULT_FOOTPRINT } from "../../model/libraryDrop";
import { type LibraryDropArgs, useLibraryDrop } from "../useLibraryDrop";

const config: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: { ...DEFAULT_ROOM_MAP.dimensions, widthMeters: 4, depthMeters: 3 } };
const sofa = FURNITURE_DEFAULT_SIZE.sofa;

/** An editor root holding the room as it is drawn, in 3D or flat. */
function stage(surfaceId: string) {
  const root = document.createElement("div");
  const stageEl = document.createElement("div");
  stageEl.dataset.testid = "room-map-stage";
  const surface = document.createElement("div");
  surface.dataset.testid = surfaceId;
  const dock = document.createElement("div");
  stageEl.append(surface, dock);
  root.append(stageEl);
  document.body.append(root);
  // Left of x=500 is the surface; anything right of it is the dock floating over it.
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: (x: number) => (x < 500 ? surface : dock) });
  return root;
}

/** A plan point as pixels of the page, 40 to the metre. */
const planPoint = (x: number, y: number) => [40 + x * 40, 70 + y * 40] as const;

function setup({ surface = "room-view-3d", ...overrides }: Partial<LibraryDropArgs> & { surface?: string; outline?: readonly RoomCorner[] } = {}) {
  const target: CardTarget = {
    // The scene counts from the middle of the 4 × 3 room.
    floorAt: vi.fn<CardTarget["floorAt"]>((x, y) => ({ x: (x - 40) / 40 - 2, z: (y - 70) / 40 - 1.5 })),
    preview: vi.fn<CardTarget["preview"]>(),
    settle: vi.fn<() => void>(),
  };
  const args: LibraryDropArgs = {
    rootRef: { current: stage(surface) },
    config,
    outline: resolveRoomFootprint(config),
    targetRef: { current: target },
    onAddFurniture: vi.fn<LibraryDropArgs["onAddFurniture"]>(),
    onAddPieces: vi.fn<LibraryDropArgs["onAddPieces"]>(),
    onAddTv: vi.fn<LibraryDropArgs["onAddTv"]>(),
    onLanded: vi.fn<() => void>(),
    ...overrides,
  };
  const { result } = renderHook(() => useLibraryDrop(args));
  return { drop: result.current, args, target };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("useLibraryDrop", () => {
  it.each(["room-view-3d", "room-above", "room-flat"])("shows the card on the floor of %s under the pointer, and adds nothing while held", (surface) => {
    const { drop, args, target } = setup({ surface });
    expect(drop.hover({ kind: "furniture", type: "sofa" }, ...planPoint(2.5, 1))).toBe(true);
    expect(target.preview).toHaveBeenCalledWith({
      piece: expect.objectContaining({ type: "sofa", x: expect.closeTo(2.5 - sofa.width / 2), y: expect.closeTo(1 - sofa.depth / 2), width: sofa.width, height: sofa.depth }),
      model: expect.objectContaining({ kind: expect.any(String) }),
      valid: true,
    });
    expect(args.onAddFurniture).not.toHaveBeenCalled();
    expect(args.onAddTv).not.toHaveBeenCalled();
  });

  it("adds the piece where it was dropped, once, and hands the keys back", () => {
    const { drop, args, target } = setup();
    expect(drop.land({ kind: "furniture", type: "sofa" }, ...planPoint(2, 1.5))).toBe(true);
    expect(args.onAddFurniture).toHaveBeenCalledOnce();
    expect(args.onAddFurniture).toHaveBeenCalledWith("sofa", { x: 2 - sofa.width / 2, y: 1.5 - sofa.depth / 2 });
    expect(args.onLanded).toHaveBeenCalledOnce();
    expect(target.settle).toHaveBeenCalledOnce();
  });

  it("puts a TV down where it was dropped", () => {
    const { drop, args } = setup();
    expect(drop.land({ kind: "tv" }, ...planPoint(2.5, 1))).toBe(true);
    expect(args.onAddTv).toHaveBeenCalledWith({ x: expect.closeTo(2.5 - TV_DEFAULT_FOOTPRINT.width / 2), y: expect.closeTo(1 - TV_DEFAULT_FOOTPRINT.depth / 2) });
  });

  it("shows and puts a TV at a side wall as it hangs there, not as wide as it is into the room", () => {
    const { drop, args, target } = setup();
    drop.hover({ kind: "tv" }, ...planPoint(3.98, 1.5));
    const { width, depth } = TV_DEFAULT_FOOTPRINT;
    const there = { x: expect.closeTo(4 - depth / 2 - width / 2), y: expect.closeTo(1.5 - depth / 2) };
    expect(target.preview).toHaveBeenLastCalledWith(expect.objectContaining({ piece: expect.objectContaining({ ...there, rotation: 270 }) }));
    expect(drop.land({ kind: "tv" }, ...planPoint(3.98, 1.5))).toBe(true);
    expect(args.onAddTv).toHaveBeenCalledWith(there);
  });

  it("puts a computer down at its own size, facing the room", () => {
    const { drop, args } = setup();
    expect(drop.land({ kind: "furniture", type: "other", variant: "computer" }, ...planPoint(2, 1.5))).toBe(true);
    const placed = { type: "other", variant: "computer", x: expect.closeTo(1.89), y: expect.closeTo(1.275), width: 0.22, height: 0.45, rotation: 180 };
    expect(args.onAddPieces).toHaveBeenCalledWith([placed]);
    expect(args.onAddFurniture).not.toHaveBeenCalled();
  });

  it("puts a card of one model down as that, at its size and unturned", () => {
    const { drop, args } = setup();
    expect(drop.land({ kind: "furniture", type: "storage", variant: "bookshelf" }, ...planPoint(2, 1.5))).toBe(true);
    expect(args.onAddFurniture).toHaveBeenCalledWith("storage", { x: expect.closeTo(1.55), y: expect.closeTo(1.34) }, "bookshelf");
    expect(args.onAddPieces).not.toHaveBeenCalled();
  });

  it("puts a monitor down as a monitor", () => {
    const { drop, args } = setup();
    expect(drop.land({ kind: "monitor" }, ...planPoint(2, 1.5))).toBe(true);
    expect(args.onAddTv).toHaveBeenCalledWith({ x: expect.closeTo(1.701), y: expect.closeTo(1.475) }, "monitor");
  });

  // It took the place of the screen the lights follow.
  it("puts a monitor down as one more where the room has a screen, facing the room", () => {
    const { drop, args, target } = setup({ config: { ...config, tvAnchor: { x: 1, y: 0.1, width: 0.6, height: 0.05 } } });
    drop.hover({ kind: "monitor" }, ...planPoint(2, 1.5));
    expect(vi.mocked(target.preview).mock.lastCall![0]).toMatchObject({ piece: { variant: "monitor", rotation: 180, height: 0.2 }, model: { kind: "monitor" } });
    expect(drop.land({ kind: "monitor" }, ...planPoint(2, 1.5))).toBe(true);
    expect(args.onAddTv).not.toHaveBeenCalled();
    expect(args.onAddPieces).toHaveBeenCalledWith([{ type: "other", variant: "monitor", x: expect.closeTo(1.701), y: expect.closeTo(1.4), width: 0.598, height: 0.2, rotation: 180 }]);
  });

  it("drops nothing over the dock or anything else floating on the stage", () => {
    const { drop, args, target } = setup();
    expect(drop.hover({ kind: "furniture", type: "sofa" }, 600, 100)).toBe(false);
    expect(target.preview).toHaveBeenLastCalledWith(null);
    expect(drop.land({ kind: "furniture", type: "sofa" }, 600, 100)).toBe(false);
    expect(args.onAddFurniture).not.toHaveBeenCalled();
    expect(args.onLanded).not.toHaveBeenCalled();
  });

  it("refuses a piece whose middle falls outside an L-shaped room", () => {
    // The top-right quarter cut away.
    const outline: RoomCorner[] = [
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 1.5 },
      { x: 4, y: 1.5 },
      { x: 4, y: 3 },
      { x: 0, y: 3 },
    ];
    const { drop, args, target } = setup({ outline });
    expect(drop.hover({ kind: "furniture", type: "chair" }, ...planPoint(3, 0.5))).toBe(false);
    expect(target.preview).toHaveBeenLastCalledWith(expect.objectContaining({ valid: false }));
    expect(drop.land({ kind: "furniture", type: "chair" }, ...planPoint(3, 0.5))).toBe(false);
    expect(args.onAddFurniture).not.toHaveBeenCalled();
  });

  it("clears the ghost on cancel", () => {
    const { drop, target } = setup();
    drop.hover({ kind: "furniture", type: "sofa" }, ...planPoint(2, 1.5));
    drop.cancel();
    expect(target.preview).toHaveBeenLastCalledWith(null);
  });
});
