import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { autoVariant, classifyFurniture, deskPartUnder, drawnTvUnit, monitorOnDesk, pieceAt, placedSurfaceTop, toneCss, topUnderScreen } from "../furnitureModel";

const piece = (
  id: string,
  type: string,
  x: number,
  y: number,
  width: number,
  height: number,
  extra: Partial<FurniturePlacement> = {},
): FurniturePlacement => ({ id, type: type as FurniturePlacement["type"], x, y, width, height, ...extra });

const room = (furniture: FurniturePlacement[], tvAnchor?: RoomMapConfig["tvAnchor"]): RoomMapConfig => ({
  ...DEFAULT_ROOM_MAP,
  dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 },
  furniture,
  tvAnchor,
});

const modelOf = (config: RoomMapConfig, id: string) => classifyFurniture(config).get(id);

describe("classifyFurniture — a seat grows with its width", () => {
  it.each([
    [0.55, { seats: 1, arms: false }],
    [0.85, { seats: 1, arms: true }],
    [1.5, { seats: 2, arms: true }],
    [2.1, { seats: 3, arms: true }],
    [2.7, { seats: 4, arms: true }],
  ])("reads a %s m sofa as %o", (width, expected) => {
    expect(modelOf(room([piece("s", "sofa", 1, 2, width, 0.9)]), "s")).toEqual({ kind: "upholstered", corner: null, ...expected });
  });

  it("reads a small chair as a dining chair, a wide shallow one as a bench and a wide deep one as an armchair", () => {
    const config = room([
      piece("dining", "chair", 0.5, 3, 0.48, 0.5),
      piece("bench", "chair", 2, 3, 1.6, 0.35),
      piece("arm", "chair", 3.5, 2.5, 0.8, 0.8),
    ]);
    expect(modelOf(config, "dining")).toEqual({ kind: "diningChair" });
    expect(modelOf(config, "bench")).toEqual({ kind: "bench" });
    expect(modelOf(config, "arm")).toEqual({ kind: "upholstered", seats: 1, arms: true, corner: null });
  });
});

describe("classifyFurniture — a table is read from what stands around it", () => {
  // The L-desk template: a monitor over the main desk, a return touching it, a chair in front.
  const desk = room(
    [
      piece("desk", "table", 0.3, 0, 1.4, 0.7),
      piece("return", "table", 0, 0, 0.3, 1.2),
      piece("chair", "chair", 0.7, 0.9, 0.5, 0.5),
    ],
    { x: 0.6, y: 0.1, width: 0.7, height: 0.05 },
  );

  it("puts the screen on the desk under it, with the keyboard under the screen", () => {
    const model = modelOf(desk, "desk");
    expect(model?.kind).toBe("desk");
    expect(model?.kind === "desk" && model.screenX).toBeCloseTo(0.6 + 0.35 - (0.3 + 0.7), 5);
  });

  it("carries a table touching the desk on as its return, at desk height", () => {
    expect(modelOf(desk, "return")).toEqual({ kind: "desk", screenX: null });
  });

  it("turns the chair at the desk into an office chair", () => {
    expect(modelOf(desk, "chair")).toEqual({ kind: "officeChair" });
  });

  it("reads a low table in front of a sofa as its coffee table, and one alone as a dining table", () => {
    const living = room([piece("sofa", "sofa", 1.5, 2.5, 2, 0.9), piece("table", "table", 2, 1.6, 1, 0.6)]);
    expect(modelOf(living, "table")).toEqual({ kind: "coffeeTable" });
    expect(modelOf(room([piece("table", "table", 2, 1.6, 1.6, 0.9)]), "table")).toEqual({ kind: "diningTable" });
  });

  it("reads a small table as a side table, round when it is square", () => {
    expect(modelOf(room([piece("t", "table", 1, 1, 0.5, 0.5)]), "t")).toEqual({ kind: "sideTable", round: true });
    expect(modelOf(room([piece("t", "table", 1, 1, 0.6, 0.4)]), "t")).toEqual({ kind: "sideTable", round: false });
  });

  it("leaves a screen too low for a desk off the table under it — unless the user calls it a monitor", () => {
    const tv = { x: 0.6, y: 0.1, width: 0.7, height: 0.05, mountHeightMeters: 0.3 };
    expect(modelOf(room([piece("t", "table", 0.3, 0, 1.4, 0.7)], tv), "t")?.kind).not.toBe("desk");
    expect(modelOf(room([piece("t", "table", 0.3, 0, 1.4, 0.7)], { ...tv, screenKind: "monitor" }), "t")?.kind).toBe("desk");
  });
});

describe("classifyFurniture — the user's pick wins over the reading", () => {
  it("draws a table the user called a dining table as one, though it stands before a sofa", () => {
    const living = room([piece("sofa", "sofa", 1.5, 2.5, 2, 0.9), piece("table", "table", 2, 1.6, 1, 0.6, { variant: "dining" })]);
    expect(modelOf(living, "table")).toEqual({ kind: "diningTable" });
  });

  it("makes a chair an armchair and a sofa a corner sectional on request", () => {
    const config = room([
      piece("c", "chair", 0, 0, 0.5, 0.5, { variant: "armchair" }),
      piece("s", "sofa", 1, 1, 2.6, 1.6, { variant: "cornerRight" }),
    ]);
    expect(modelOf(config, "c")).toEqual({ kind: "upholstered", seats: 1, arms: true, corner: null });
    expect(modelOf(config, "s")).toMatchObject({ kind: "upholstered", corner: "right" });
  });

  it("ignores a variant the type does not take, and keeps reading the piece", () => {
    expect(modelOf(room([piece("t", "table", 1, 1, 0.5, 0.5, { variant: "bookshelf" })]), "t")).toEqual({ kind: "sideTable", round: true });
  });
});

describe("classifyFurniture — the new kinds", () => {
  it("reads storage from its shape and place: a nightstand when small, a bookshelf when shallow, a TV unit under the screen", () => {
    const config = room(
      [
        piece("night", "storage", 0, 3, 0.45, 0.4),
        piece("books", "storage", 4, 1, 1.2, 0.32),
        piece("unit", "storage", 1.4, 0, 1.8, 0.45),
        piece("side", "storage", 3, 3, 1.4, 0.5),
      ],
      { x: 1.6, y: 0.05, width: 1.4, height: 0.08, mountHeightMeters: 1.25 },
    );
    expect(modelOf(config, "night")).toEqual({ kind: "nightstand" });
    expect(modelOf(config, "books")).toEqual({ kind: "bookshelf" });
    expect(modelOf(config, "unit")).toEqual({ kind: "tvUnit" });
    expect(modelOf(config, "side")).toEqual({ kind: "cabinet", doors: 3 });
  });

  // A 4.6 m run of storage drew as one long sideboard, a console the length of the wall.
  it("reads a run of storage longer than a sideboard as wardrobes", () => {
    expect(modelOf(room([piece("run", "storage", 0, 0, 4.6, 0.6)]), "run")).toEqual({ kind: "wardrobe" });
  });

  it("draws a bed, a plant by its habit, a rug round when square, and an unknown type as a plain box", () => {
    const config = room([
      piece("bed", "bed", 0, 0, 1.6, 2.05),
      piece("palm", "plant", 3, 0, 0.6, 0.6, { variant: "palm" }),
      piece("rug", "rug", 1, 1, 1.6, 1.6),
      piece("new", "hammock", 3, 3, 1, 1),
    ]);
    expect(modelOf(config, "bed")).toEqual({ kind: "bed" });
    expect(modelOf(config, "palm")).toEqual({ kind: "plant", style: "palm" });
    expect(modelOf(config, "rug")).toEqual({ kind: "rug", round: true });
    expect(modelOf(config, "new")).toEqual({ kind: "box" });
  });
});

describe("classifyFurniture — the kitchen", () => {
  it("reads a tall narrow piece as the fridge, a deep free one as the island and the rest as counter", () => {
    const config = room([
      piece("fridge", "kitchen", 0, 0, 0.7, 0.68),
      piece("island", "kitchen", 2, 2, 1.8, 0.9),
      piece("run", "kitchen", 1, 0, 2.4, 0.62),
      piece("picked", "kitchen", 3, 3, 0.7, 0.68, { variant: "counter" }),
    ]);
    expect(modelOf(config, "fridge")).toEqual({ kind: "fridge" });
    expect(modelOf(config, "island")).toEqual({ kind: "island" });
    expect(modelOf(config, "run")).toEqual({ kind: "counter" });
    expect(modelOf(config, "picked")).toEqual({ kind: "counter" });
  });

  it("draws a stool, a beanbag and a dresser only when picked", () => {
    const config = room([
      piece("stool", "chair", 0, 0, 0.4, 0.4, { variant: "stool" }),
      piece("bag", "chair", 2, 0, 0.9, 0.9, { variant: "beanbag" }),
      piece("dresser", "storage", 0, 3, 1, 0.5, { variant: "dresser" }),
    ]);
    expect(modelOf(config, "stool")).toEqual({ kind: "stool" });
    expect(modelOf(config, "bag")).toEqual({ kind: "beanbag" });
    expect(modelOf(config, "dresser")).toEqual({ kind: "dresser" });
  });
});

describe("autoVariant", () => {
  it("names what Auto reads as in the type's own choices", () => {
    expect(autoVariant({ kind: "upholstered", seats: 1, arms: true, corner: null })).toBe("armchair");
    expect(autoVariant({ kind: "upholstered", seats: 3, arms: true, corner: null })).toBe("straight");
    expect(autoVariant({ kind: "coffeeTable" })).toBe("coffee");
    expect(autoVariant({ kind: "cabinet", doors: 2 })).toBe("sideboard");
    expect(autoVariant({ kind: "box" })).toBeNull();
  });
});

describe("toneCss", () => {
  it("writes a tone as a six-digit CSS colour", () => {
    expect(toneCss("black")).toMatch(/^#[0-9a-f]{6}$/);
    expect(toneCss("slate")).toBe(`#${(0x55657d).toString(16)}`);
  });
});

describe("classifyFurniture — a computer and a speaker stand on what is under them", () => {
  const extra = (variant: "computer" | "speaker", x: number, y: number, over: Partial<FurniturePlacement> = {}) =>
    piece("x", "other", x, y, variant === "computer" ? 0.22 : 0.17, variant === "computer" ? 0.45 : 0.2, { variant, ...over });
  const desk = piece("desk", "table", 1, 0, 1.6, 0.7, { variant: "desk" });

  it("puts a computer on the floor under a desk, and on top where it does not fit or nothing is open below", () => {
    expect(modelOf(room([desk, extra("computer", 2.2, 0.1)]), "x")).toEqual({ kind: "computer", base: 0, on: null, under: "furniture-desk" });
    expect(modelOf(room([{ ...desk, topMeters: 0.45 }, extra("computer", 2.2, 0.1)]), "x")).toEqual({ kind: "computer", base: 0.45, on: "furniture-desk", under: null });
    const dresser = piece("d", "storage", 1, 0, 1, 0.5, { variant: "dresser" });
    expect(modelOf(room([dresser, extra("computer", 1.4, 0)]), "x")).toEqual({ kind: "computer", base: 0.92, on: "furniture-d", under: null });
    expect(modelOf(room([desk, extra("computer", 3.5, 2)]), "x")).toEqual({ kind: "computer", base: 0, on: null, under: null });
  });

  it("puts a speaker on the top under it, at the top's stored height, whichever was added first", () => {
    expect(modelOf(room([extra("speaker", 1.1, 0.1), desk]), "x")).toEqual({ kind: "speaker", base: 0.755, on: "furniture-desk" });
    expect(modelOf(room([{ ...desk, topMeters: 1.1 }, extra("speaker", 1.1, 0.1, { topMeters: 0.4 })]), "x")).toEqual({ kind: "speaker", base: 1.1, on: "furniture-desk" });
    expect(modelOf(room([piece("rug", "rug", 0, 0, 5, 4), extra("speaker", 1.1, 0.1)]), "x")).toEqual({ kind: "speaker", base: 0, on: null });
  });

  it("puts one on the unit the room draws under a TV that stands over nothing", () => {
    const tv = { x: 1.8, y: 0.05, width: 1.2, height: 0.08, mountHeightMeters: 1 };
    expect(modelOf(room([extra("speaker", 1.72, 0.1)], tv), "x")).toEqual({ kind: "speaker", base: 0.46, on: "tv" });
    expect(modelOf(room([extra("speaker", 0.4, 0.1)], tv), "x")).toEqual({ kind: "speaker", base: 0, on: null });
  });

  it("leaves the pieces around them, and a lamp's seat, as they were without them", () => {
    const tv = { x: 1.5, y: 0.2, width: 0.6, height: 0.05 };
    const bare = classifyFurniture(room([desk], tv));
    const both = classifyFurniture(room([desk, extra("speaker", 1.1, 0.1), { ...extra("computer", 2.2, 0.1), id: "c" }], tv));
    expect(both.get("desk")).toEqual(bare.get("desk"));
    expect(placedSurfaceTop(both.get("x")!, undefined)).toBe(0);
  });

  it("reads a variant of `other` it does not know as the plain box", () => {
    expect(modelOf(room([piece("x", "other", 1, 1, 0.5, 0.5, { variant: "printer" as never })]), "x")).toEqual({ kind: "box" });
  });
});

describe("topUnderScreen — a unit under the TV, however it is turned", () => {
  const tv = { x: 2.2, y: 0.05, width: 1.2, height: 0.08, mountHeightMeters: 1 };
  /** 1.8 m along the TV wall and 0.4 m deep, its middle at (2.5, `middle`): stored that way, or upright and turned. */
  const across = (middle: number) => piece("u", "storage", 1.6, middle - 0.2, 1.8, 0.4, { variant: "tvUnit" });
  const turned = (middle: number) => piece("u", "storage", 2.3, middle - 0.9, 0.4, 1.8, { variant: "tvUnit", rotation: 90 });
  const read = (unit: FurniturePlacement) => {
    const config = room([unit], tv);
    const models = classifyFurniture(config);
    return { top: topUnderScreen(config, models), drawn: drawnTvUnit(config, models) };
  };

  it.each([
    ["under it", 0.25, 0.46],
    ["a hand in front of it", 0.55, 0.46],
    ["further out", 0.8, 0],
  ])("finds one %s", (_where, middle, top) => {
    expect(read(across(middle)).top).toBe(top);
    expect(read(turned(middle))).toEqual(read(across(middle)));
  });

  it("draws no second unit in the turned one", () => {
    expect(read(turned(0.25)).drawn).toBeNull();
  });

  it("leaves out one that only its stored box puts under the screen", () => {
    expect(read(piece("u", "storage", 1.2, 0, 1.8, 0.4, { variant: "tvUnit", rotation: 90 })).top).toBe(0);
  });
});

describe("classifyFurniture — a desk with a shape or legs of its own", () => {
  const monitor: RoomMapConfig["tvAnchor"] = { x: 1.5, y: 0.1, width: 0.6, height: 0.05, screenKind: "monitor" };
  const corner = (over: Partial<FurniturePlacement> = {}) => piece("d", "table", 1, 0, 1.6, 1.4, { variant: "desk", deskShape: "cornerLeft", ...over });
  const lookOf = (config: RoomMapConfig) => {
    const model = modelOf(config, "d");
    return model?.kind === "desk" ? model.look : undefined;
  };

  it("leaves a desk that names none of them the model it always had", () => {
    expect(modelOf(room([piece("d", "table", 1, 0, 1.4, 0.7, { variant: "desk" })], monitor), "d")).toEqual({ kind: "desk", screenX: expect.closeTo(0.1) });
    const newer = { deskShape: "u", deskLegs: "castors" } as unknown as Partial<FurniturePlacement>;
    expect(modelOf(room([piece("d", "table", 1, 0, 1.4, 0.7, { variant: "desk", ...newer })]), "d")).toEqual({ kind: "desk", screenX: null });
  });

  // Known only by its screen, it became a dining table the size of its box when the screen was moved.
  it("reads a table with a shape as a desk without a model picked or a screen over it", () => {
    expect(modelOf(room([corner({ variant: undefined })]), "d")).toEqual({ kind: "desk", screenX: null, look: { shape: "cornerLeft", legs: "frame" } });
  });

  it("covers its run and its wing, and leaves its open corner to the floor", () => {
    const config = room([corner()]);
    const models = classifyFurniture(config);
    const under = (x: number, y: number) => pieceAt(config.furniture, models, x, y)?.item.id ?? null;
    expect([under(2.4, 0.3), under(1.2, 1.2), under(2.2, 1.2)]).toEqual(["d", "d", null]);
    // On the line where the two meet, whatever a sum of its size comes to.
    for (const height of [1.1, 1.23, 1.37, 1.6]) {
      const one = room([corner({ height })]);
      expect(pieceAt(one.furniture, classifyFurniture(one), 1.2, Math.min(Math.max(height / 2, 0.55), 0.7))).not.toBeNull();
    }
  });

  it("holds the screen by the part it is on", () => {
    const run = deskPartUnder(corner(), 2, 0.2);
    expect([run.x, run.y, run.width, run.height].map((v) => Math.round(v * 100) / 100)).toEqual([1, 0, 1.6, 0.7]);
    expect(deskPartUnder(corner(), 1.2, 1.2).y).toBeCloseTo(0.7);
    expect(monitorOnDesk(room([corner()], { ...monitor!, x: 2.1, y: 1.15 }))).toBeNull();
    expect(lookOf(room([corner()], { ...monitor!, x: 0.95, y: 1.15 }))).toMatchObject({ screenOnWing: true });
  });

  it("stands a wall desk on its frame away from a wall, and says so", () => {
    const hung = (y: number, rotation = 0) => lookOf(room([piece("d", "table", 1, y, 1.4, 0.6, { variant: "desk", deskLegs: "wall", rotation })]));
    expect(hung(0)).toEqual({ shape: "straight", legs: "wall" });
    expect(hung(0, 180)).toEqual({ shape: "straight", legs: "wall", flipped: true });
    expect(hung(0.3)).toEqual({ shape: "straight", legs: "frame", loose: true });
  });

  it("tells a corner with its back at a wall and none along its wing", () => {
    expect(lookOf(room([corner({ deskLegs: "wall" })]))).toEqual({ shape: "cornerLeft", legs: "frame", loose: "wing" });
    expect(lookOf(room([corner({ deskLegs: "wall", y: 1 })]))).toEqual({ shape: "cornerLeft", legs: "frame", loose: true });
  });

  it("turns a straight desk's legs from a wall at its front, on whichever wall", () => {
    const { widthMeters: W, depthMeters: D } = room([]).dimensions;
    const at = (cx: number, cy: number, rotation: number, over: Partial<FurniturePlacement> = {}) =>
      lookOf(room([piece("d", "table", cx - 0.7, cy - 0.35, 1.4, 0.7, { variant: "desk", deskLegs: "drawers", rotation, ...over })]))?.flipped;
    expect([at(0.35, 2, 90), at(W - 0.35, 2, 270), at(2, D - 0.35, 0), at(2, 0.35, 180)]).toEqual([true, true, true, true]);
    expect([at(0.35, 2, 270), at(2, D - 0.35, 180), at(2, 0.35, 0), at(2, 2, 90)]).toEqual([undefined, undefined, undefined, undefined]);
    expect(at(0.35, 2, 90, { deskShape: "curved" })).toBeUndefined();
  });

  it("stands a desk too small for its legs on the frame, and says so", () => {
    const small = (width: number, height: number, deskLegs: "wood" | "lift" | "drawers") => lookOf(room([piece("d", "table", 1, 1, width, height, { variant: "desk", deskLegs })]));
    expect(small(0.7, 0.6, "drawers")).toEqual({ shape: "straight", legs: "frame", cramped: "drawers" });
    expect(small(0.8, 0.35, "lift")).toMatchObject({ legs: "frame", cramped: "lift" });
    expect(small(0.7, 0.4, "wood")).toEqual({ shape: "straight", legs: "wood" });
    expect(small(0.35, 0.6, "wood")).toMatchObject({ cramped: "wood" });
  });

  it("tells its legs of a computer under it, and not of one that stands on it", () => {
    const box = (over: Partial<FurniturePlacement> = {}) => piece("pc", "other", 2.3, 0.1, 0.22, 0.45, { variant: "computer", rotation: 180, ...over });
    const under = (extra: FurniturePlacement, over: Partial<FurniturePlacement> = {}) =>
      lookOf(room([piece("d", "table", 1.2, 0, 1.6, 0.7, { variant: "desk", deskLegs: "lift", ...over }), extra]))?.beneath;
    expect(under(box())).toEqual([{ x: expect.closeTo(0.41), y: expect.closeTo(-0.025), hw: expect.closeTo(0.11), hd: expect.closeTo(0.225) }]);
    expect(under(box({ rotation: 90 }))![0]).toMatchObject({ hw: expect.closeTo(0.225), hd: expect.closeTo(0.11) });
    expect(under(box({ topMeters: 0.8 }))).toBeUndefined();
    expect(under(box({ x: 3.4 }))).toBeUndefined();
  });

  it("has less room under a wall desk's shallow body", () => {
    const wall = piece("d", "table", 1, 0, 1.4, 0.6, { variant: "desk", deskLegs: "wall" });
    const box = piece("pc", "other", 1.3, 0.05, 0.22, 0.45, { variant: "computer", topMeters: 0.65 });
    expect(modelOf(room([wall, box]), "pc")).toMatchObject({ under: null, on: "furniture-d" });
    expect(modelOf(room([{ ...wall, deskLegs: "wood" }, box]), "pc")).toMatchObject({ under: "furniture-d" });
  });
});

it("reads each state of a room once, however often it is asked", () => {
  const config = { ...DEFAULT_ROOM_MAP };
  expect(classifyFurniture(config)).toBe(classifyFurniture(config));
  expect(classifyFurniture({ ...config })).not.toBe(classifyFurniture(config));
});
