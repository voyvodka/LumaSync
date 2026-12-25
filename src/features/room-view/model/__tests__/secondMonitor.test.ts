import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig, type TvAnchorPlacement } from "@/shared/contracts/roomMap";

import { autoVariant, classifyFurniture, DESK_TOP, drawnTop, type FurnitureModel, placedSurfaceTop } from "../furnitureModel";
import { monitorHold } from "../screenHold";

const RATIO = 9 / 16;
const desk: FurniturePlacement = { id: "desk", type: "table", variant: "desk", x: 1.2, y: 0, width: 1.4, height: 0.7 };
const monitor = (over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id: "m", type: "other", variant: "monitor", x: 1.4, y: 0.1, width: 0.6, height: 0.2, rotation: 180, ...over });
const room = (furniture: FurniturePlacement[], tvAnchor?: TvAnchorPlacement): RoomMapConfig => ({
  ...DEFAULT_ROOM_MAP,
  dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 },
  furniture,
  tvAnchor,
});
const read = (furniture: FurniturePlacement[]) => {
  const model = classifyFurniture(room(furniture)).get("m")!;
  if (model.kind !== "monitor") throw new Error(`read as ${model.kind}`);
  return model;
};

describe("a second monitor", () => {
  it("stands on what is under it, whichever was added first", () => {
    expect(read([monitor(), desk])).toMatchObject({ base: DESK_TOP, on: "furniture-desk" });
    expect(read([{ ...desk, topMeters: 1.1 }, monitor()])).toMatchObject({ base: 1.1 });
    expect(read([{ id: "n", type: "storage", variant: "nightstand", x: 1.4, y: 0, width: 0.6, height: 0.4 }, monitor()])).toMatchObject({ base: 0.55, on: "furniture-n" });
    expect(read([monitor()])).toMatchObject({ base: 0, on: null });
    expect(autoVariant(read([monitor()]))).toBe("monitor");
  });

  it("stands 10 cm over the top with no height of its own, and at the one it was given", () => {
    const tall = 0.6 * RATIO;
    expect(read([desk, monitor()]).mount).toBeCloseTo(0.1 + tall / 2);
    expect(read([desk, monitor({ topMeters: 0.8 })]).mount).toBeCloseTo(0.8 - tall / 2);
    expect(drawnTop(monitor({ topMeters: 0.8 }), read([desk, monitor({ topMeters: 0.8 })]))).toBeCloseTo(0.8);
  });

  // `topMeters` is the upper edge, so a panel turned upright at a set height grows down.
  it("never goes through the top under it, and keeps the height it was given", () => {
    const item = monitor({ width: 0.34, screenAspect: "9:16", topMeters: 0.4 });
    const model = read([desk, item]);
    expect(model.mount - model.tall / 2).toBeCloseTo(0.02);
    expect(drawnTop(item, model)).toBeCloseTo(0.02 + (0.34 * 16) / 9);
  });

  it("reads a shape and a style it does not know as those of a monitor that names none", () => {
    const later = { screenAspect: "1:1", screenStyle: "rail" } as unknown as Partial<FurniturePlacement>;
    expect(read([desk, monitor(later)])).toEqual(read([desk, monitor()]));
  });

  it("offers nothing on it to stand on", () => {
    expect(placedSurfaceTop(read([desk, monitor()]), 0.8)).toBe(0);
    const two = classifyFurniture(room([desk, monitor(), { id: "s", type: "other", variant: "speaker", x: 1.6, y: 0.1, width: 0.17, height: 0.2 }]));
    expect((two.get("s") as Extract<FurnitureModel, { kind: "speaker" }>).on).toBe("furniture-desk");
  });
});

describe("what holds a second monitor", () => {
  const by = (over: Partial<FurniturePlacement>, on: FurniturePlacement[] = [desk]) => monitorHold(read([...on, monitor(over)])).by;

  it("is its column, or the foot or the arm it was given", () => {
    expect(by({})).toBe("column");
    expect(by({ screenStyle: "disc" })).toBe("disc");
    expect(by({ screenStyle: "arm" })).toBe("arm");
  });

  it("is its column where an arm has no desk to be clamped to", () => {
    expect(by({ screenStyle: "arm" }, [])).toBe("column");
  });

  it("is the wall right behind it once it hangs too high for its stand, whichever way it faces", () => {
    expect(by({ topMeters: 1 })).toBe("wall");
    expect(by({ topMeters: 1, rotation: 200 })).toBe("column");
    expect(by({ topMeters: 1, x: 2, y: 1.5 }, [])).toBe("column");
    expect(by({ topMeters: 1.5, x: 4.55, y: 2, rotation: 270 }, [])).toBe("wall");
  });

  it("is clamped to the edge behind it on a turned desk too", () => {
    const side: FurniturePlacement = { ...desk, x: -0.35, y: 1.65, rotation: 270 };
    const hold = monitorHold(read([side, monitor({ x: -0.16, y: 1.9, rotation: 90, screenStyle: "arm" })]));
    expect(hold.part).toMatchObject({ rotation: 0, width: 1.4, height: 0.7 });
    expect(hold.part!.y).toBeCloseTo(-0.14, 2);
  });
});
