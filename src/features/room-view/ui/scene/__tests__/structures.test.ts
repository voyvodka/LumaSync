import { Box3, type BufferAttribute, type BufferGeometry, type Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig, type RoomStructure } from "@/shared/contracts/roomMap";

import type { Pickable } from "../../../model/picking";
import { roomEdges } from "../../../model/roomOutline";
import * as accents from "../accents";
import { floorParts, openRuns, wallFootShade } from "../environment";
import { PALETTE } from "../palette";
import type { Part } from "../parts";
import { decorLights, doorGaps, gappedWallGeometry, type Hanging, openingsTop, planStructures, thresholds } from "../structures";

const room = (structures: RoomStructure[]): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, structures });
const edges = roomEdges(5, 4, null);
/** What hangs on the walls, each with its box to be picked by. */
const hangingsOf = (plan: ReturnType<typeof planStructures>) => [...plan.hangings.values()].flat();
const partsOf = (plan: ReturnType<typeof planStructures>) => hangingsOf(plan).flatMap(({ parts }) => parts);
const door: RoomStructure = { id: "d", kind: "door", x: 2.5, y: 0, width: 0.9, heightMeters: 2.05, hinge: "left", swing: "in" };
const window_: RoomStructure = { id: "w", kind: "window", x: 0, y: 2, width: 1.2, sillMeters: 0.9, heightMeters: 1.2 };

describe("planStructures", () => {
  it("cuts a door's gap in its wall and draws its leaf on that wall", () => {
    const plan = planStructures(room([door]), edges, () => "warmWhite", 1.75);
    const tvWall = edges.findIndex((e) => e.outwardZ < 0);
    expect([...plan.gaps.keys()]).toEqual([tvWall]);
    expect(plan.gaps.get(tvWall)![0]!.from).toBeCloseTo(-0.45);
    expect(plan.gaps.get(tvWall)![0]!.to).toBeCloseTo(0.45);
    expect(plan.hangings.get(tvWall)![0]!.parts.length).toBeGreaterThan(0);
  });

  it("draws a window on its wall's inner face, under the walls' top, and cuts no gap for it", () => {
    const plan = planStructures(room([window_]), edges, () => "warmWhite", 2.25);
    const left = edges.findIndex((e) => e.outwardX < 0);
    expect(plan.gaps.size).toBe(0);
    const box = new Box3();
    for (const part of plan.hangings.get(left)!.flatMap(({ parts }) => parts)) {
      part.geometry.computeBoundingBox();
      box.union(part.geometry.boundingBox!);
    }
    expect(box.min.x).toBeGreaterThanOrEqual(-2.5 - 1e-6);
    expect(box.max.y).toBeLessThanOrEqual(2.25);
    expect(box.max.y).toBeCloseTo(2.1, 2);
  });

  // Painted a tone a board, the sky read as a blind.
  it("draws a window's sky as one pane whose tones run into each other", () => {
    const plan = planStructures(room([window_]), edges, () => "warmWhite", 2.25);
    const panes = partsOf(plan).filter((part) => part.finish === "pane");
    expect(panes).toHaveLength(1);
    const { geometry } = panes[0]!;
    const [position, tone] = [geometry.getAttribute("position"), geometry.getAttribute("color")];
    const tones = new Map<string, Set<number>>();
    for (let i = 0; i < position.count; i++) {
      const at = position.getY(i).toFixed(4);
      tones.set(at, (tones.get(at) ?? new Set()).add(tone.getX(i)));
    }
    expect(tones.size).toBeGreaterThan(5);
    expect([...tones.values()].every((set) => set.size === 1)).toBe(true);
    // It faces the room, from the wall on the left.
    expect(geometry.getAttribute("normal").getX(0)).toBeCloseTo(1);
  });

  // A window over the walls' 70% notched them in the first sketch; the walls stand above it instead.
  it("asks the walls to stand above the tallest window or niche", () => {
    expect(openingsTop(room([window_]))).toBeCloseTo(2.25);
    expect(openingsTop(room([door]))).toBe(0);
  });

  it("leaves columns and beams to be built whole, and a kind it does not know undrawn", () => {
    const plan = planStructures(
      room([
        { id: "c", kind: "column", x: 1, y: 1, width: 0.4, depth: 0.4 },
        { id: "b", kind: "beam", x1: 1, y1: 0, x2: 1, y2: 4, width: 0.2, dropMeters: 0.3 },
        { id: "s", kind: "skylight" } as never,
      ]),
      edges,
      () => "warmWhite",
      1.75,
    );
    expect(plan.columns.map((c) => c.id)).toEqual(["c"]);
    expect(plan.beams.map((b) => b.id)).toEqual(["b"]);
    expect(plan.wallParts.size).toBe(0);
  });
});

describe("a door in the hand", () => {
  // As it stands it is half in its gap, which stays behind.
  it("is a leaf in its casing, shut on the inner face of whichever wall it is on, its handle across from its hinge", () => {
    for (const at of [{ x: 0, y: 2 }, { x: 5, y: 2 }, { x: 2.5, y: 0 }, { x: 2.5, y: 4 }]) {
      const handles = (["left", "right"] as const).map((hinge) => {
        const [{ pick, parts, shut }] = hangingsOf(planStructures(room([{ ...door, ...at, hinge } as RoomStructure]), edges, () => "warmWhite", 2.2)) as [Hanging];
        const boxes = shut!().map((part) => new Box3().setFromBufferAttribute(part.geometry.getAttribute("position") as BufferAttribute));
        const all = boxes.reduce((sum, box) => sum.union(box), new Box3());
        expect(all.min.x).toBeGreaterThanOrEqual(-2.5 - 1e-6);
        expect(all.max.x).toBeLessThanOrEqual(2.5 + 1e-6);
        expect(all.min.z).toBeGreaterThanOrEqual(-2 - 1e-6);
        expect(all.max.z).toBeLessThanOrEqual(2 + 1e-6);
        const [wide, deep] = [all.max.x - all.min.x, all.max.z - all.min.z].sort((a, b) => b - a) as [number, number];
        expect(wide).toBeCloseTo(1);
        expect(deep).toBeLessThan(0.07);
        expect(all.max.y).toBeCloseTo(2.1);
        // The box it is picked by is that leaf.
        expect(Math.max(...pick.half) * 2).toBeCloseTo(2.05);
        expect(all.distanceToPoint(pick.centre as Vector3)).toBe(0);
        // The knob is on the side the open leaf's is, seen from the room.
        const swung = parts.map((part) => new Box3().setFromBufferAttribute(part.geometry.getAttribute("position") as BufferAttribute)).filter((box) => box.max.y - box.min.y < 0.03 && box.min.y > 0.9 && box.min.y < 1.1);
        const axis = at.y === 2 ? "z" : "x";
        const own = boxes.filter((box) => box.max.y - box.min.y < 0.03 && box.min.y > 0.9 && box.min.y < 1.1)[0]!;
        const side = Math.sign((own.min[axis] + own.max[axis]) / 2 - pick.centre[axis]);
        expect(Math.sign((swung[0]!.min[axis] + swung[0]!.max[axis]) / 2 - pick.centre[axis])).toBe(side);
        return side;
      });
      expect(handles[0]).toBe(-handles[1]!);
    }
  });
});

describe("decorLights", () => {
  it("hangs each light where its fixture hangs, or its drop below the ceiling, in its own white", () => {
    const lights = decorLights(
      room([
        { id: "p", kind: "light", x: 1, y: 1, fixture: "pendant" },
        { id: "s", kind: "light", x: 2, y: 1, fixture: "spot", dropMeters: 0.4, kelvin: 6500 },
      ]),
      2.7,
    );
    expect(lights[0]!.height).toBeLessThan(2.7);
    expect(lights[1]!.height).toBeCloseTo(2.3);
    const blue = (c: number) => c & 0xff;
    const red = (c: number) => c >> 16;
    expect(red(lights[0]!.colour)).toBeGreaterThan(blue(lights[0]!.colour));
    expect(blue(lights[1]!.colour)).toBeGreaterThan(blue(lights[0]!.colour));
  });
});

describe("gappedWallGeometry", () => {
  it("leaves the gap open and keeps the wall's length either side", () => {
    const geometry = gappedWallGeometry(true, 5, 0, [{ from: -0.45, to: 0.45 }], 0.1, "warmWhite")!;
    const xs = Array.from((geometry.getAttribute("position") as BufferAttribute).array).filter((_, i) => i % 3 === 0);
    expect(xs.some((x) => x > -0.44 && x < 0.44)).toBe(false);
    expect(Math.min(...xs)).toBeCloseTo(-2.5);
    expect(Math.max(...xs)).toBeCloseTo(2.5);
    expect(geometry.getAttribute("color")).toBeDefined();
  });
});

describe("a door's gap at the wall's foot", () => {
  const tvWall = edges.findIndex((e) => e.outwardZ < 0);
  const gaps = doorGaps(room([door]), edges);
  it("runs the skirting and the foot shade either side of a door and not across it", () => {
    expect(openRuns(-2.5, 2.5, gaps.get(tvWall))).toEqual([
      [-2.5, -0.45],
      [0.45, 2.5],
    ]);
    const acrossDoorway = (g?: typeof gaps) =>
      floorParts(5, 4, null, edges, "oak", g).filter((part) => {
        if (part.color !== PALETTE.skirting) return false;
        const box = new Box3().setFromBufferAttribute(part.geometry.getAttribute("position") as BufferAttribute);
        return box.min.x < 0 && box.max.x > 0 && box.max.z < -1.9;
      }).length;
    expect(acrossDoorway(gaps)).toBe(0);
    expect(acrossDoorway()).toBe(1);
    // Where the shade's quads start or end along the TV wall's middle stretch: the door's jambs.
    const ends = (shade: BufferGeometry) => {
      const position = shade.getAttribute("position") as BufferAttribute;
      const xs = new Set<number>();
      for (let i = 0; i < position.count; i++) if (Math.abs(position.getZ(i) + 2) < 1e-6 && Math.abs(position.getX(i)) < 2) xs.add(Math.round(position.getX(i) * 100) / 100);
      return [...xs].sort((a, b) => a - b);
    };
    expect(ends(wallFootShade(edges, gaps))).toEqual([-0.45, 0.45]);
    expect(ends(wallFootShade(edges))).toEqual([]);
  });

  it("lays a sill across the doorway the wall's depth, outside the room", () => {
    const [sill] = thresholds(gaps, edges);
    const box = new Box3().setFromBufferAttribute(sill!.geometry.getAttribute("position") as BufferAttribute);
    expect(box.min.x).toBeCloseTo(-0.45);
    expect(box.max.x).toBeCloseTo(0.45);
    expect(box.max.z).toBeCloseTo(-2);
    expect(box.min.z).toBeCloseTo(-2.1);
  });
});

describe("a window's curtains", () => {
  const boxOf = (geometry: BufferGeometry) => new Box3().setFromBufferAttribute(geometry.getAttribute("position") as BufferAttribute);
  const hung = (over: Partial<Extract<RoomStructure, { kind: "window" }>>, config: Partial<RoomMapConfig> = {}, standing = 2.25) => {
    const item = { ...window_, curtains: "open" as const, ...over } as RoomStructure;
    const plan = (s: RoomStructure) => partsOf(planStructures({ ...room([s]), ...config }, edges, () => "warmWhite", standing, accents));
    const bare = plan({ ...item, curtains: undefined } as RoomStructure);
    // Closed, they are all there is to see of the window.
    return { bare, parts: plan(item).slice(over.curtains === "closed" ? 0 : bare.length) };
  };
  const cloth = (parts: ReturnType<typeof hung>["parts"]) => parts.filter((part) => part.finish === "fabric").map((part) => boxOf(part.geometry));

  // The view looks down across the corner, so it sees the wall some way over a rod's own height: the frame's
  // head stood there as a loose white bar, on closed curtains too.
  it("leaves nothing of the window in sight over the rod, under low walls as well", () => {
    for (const curtains of ["open", "closed"] as const) {
      for (const standing of [2.25, 2.21, 2.05]) {
        const all = partsOf(planStructures(room([{ ...window_, curtains } as RoomStructure]), edges, () => "warmWhite", standing, accents));
        const rod = all.map((part) => (part.finish === "metal" ? boxOf(part.geometry) : null)).find((box) => box && box.max.z - box.min.z > 1)!;
        const hidden = (((rod.min.x + rod.max.x) / 2 + 2.5) * Math.SQRT2) / Math.tan(0.8);
        const own = all.filter((part) => part.finish === undefined || part.finish === "pane").map((part) => boxOf(part.geometry));
        expect(own.length > 0, curtains).toBe(curtains === "open");
        const cloth_ = Math.min(...cloth(all).map((box) => box.min.x));
        for (const box of own) {
          expect(box.max.y, `${standing}`).toBeLessThanOrEqual(rod.max.y - hidden);
          expect(box.max.x).toBeLessThan(cloth_);
        }
      }
    }
  });

  it("adds them after the window's own parts", () => {
    const { bare, parts } = hung({});
    const alone = partsOf(planStructures(room([window_]), edges, () => "warmWhite", 2.25));
    expect(bare.map((part) => part.geometry.getAttribute("position").count)).toEqual(alone.map((part) => part.geometry.getAttribute("position").count));
    expect(cloth(parts)).toHaveLength(2);
  });

  it("hangs them inside the room from any wall, under the walls' top and over the floor", () => {
    for (const at of [{ x: 0, y: 2 }, { x: 5, y: 2 }, { x: 2.5, y: 0 }, { x: 2.5, y: 4 }]) {
      for (const curtains of ["open", "closed"] as const) {
        const all = new Box3();
        for (const part of hung({ ...at, curtains }).parts) all.union(boxOf(part.geometry));
        expect(all.min.x).toBeGreaterThanOrEqual(-2.5 - 1e-6);
        expect(all.max.x).toBeLessThanOrEqual(2.5 + 1e-6);
        expect(all.min.z).toBeGreaterThanOrEqual(-2 - 1e-6);
        expect(all.max.z).toBeLessThanOrEqual(2 + 1e-6);
        expect(all.max.y).toBeLessThan(2.25);
        expect(all.min.y).toBeCloseTo(0.08, 2);
      }
    }
  });

  it("stops the rod where the wall ends, the knob with it, on the side that is short", () => {
    const all = new Box3();
    for (const part of hung({ y: 0.7 }).parts) all.union(boxOf(part.geometry));
    expect(all.min.z).toBeGreaterThanOrEqual(-2 - 1e-6);
    expect(all.min.z).toBeLessThan(-1.95);
    expect(all.max.z).toBeCloseTo(-2 + 0.7 + 0.6 + 0.32 + 0.02, 1);
  });

  // Its cloth hung in the doorway with the leaf through it, and two windows' ran through each other.
  it("stops the rod short of the next opening, and shares what is between two curtained windows", () => {
    const window2 = { ...window_, id: "o", y: 0.7, width: 1 } as RoomStructure;
    const next: [string, RoomStructure, number][] = [
      ["a door", { ...door, id: "o", x: 0, y: 0.85 } as RoomStructure, 1.3 + 0.05],
      ["a niche", { id: "o", kind: "niche", x: 0, y: 1, width: 0.6, bottomMeters: 1, heightMeters: 0.8, depth: 0.2 }, 1.3 + 0.05],
      ["a window", { ...window2, y: 0.8 } as RoomStructure, 1.3 + 0.05],
      ["a curtained window", { ...window2, y: 0.6, curtains: "closed" } as RoomStructure, 1.25],
    ];
    for (const curtains of ["open", "closed"] as const) {
      for (const [what, other, from] of next) {
        const all = new Box3();
        const own = hangingsOf(planStructures(room([other, { ...window_, curtains } as RoomStructure]), edges, () => "warmWhite", 2.25, accents)).find(({ pick }) => pick.id === "window-w")!;
        for (const part of own.parts) all.union(boxOf(part.geometry));
        expect(all.min.z + 2, `${curtains} by ${what}`).toBeGreaterThanOrEqual(from - 1e-6);
        expect(all.min.z + 2, `${curtains} by ${what}`).toBeLessThan(1.4);
        expect(all.max.z).toBeCloseTo(0.6 + 0.32 + 0.02, 1);
      }
    }
  });

  // Only the glass was pressed, which closed curtains hide: a drag of the cloth turned the room.
  it("is pressed by all of what hangs there, and by the glass alone with none", () => {
    for (const at of [{ x: 0, y: 1.2 }, { x: 5, y: 1.2 }, { x: 1.2, y: 0 }, { x: 1.2, y: 4 }]) {
      for (const curtains of ["open", "closed", undefined] as const) {
        const [{ pick, parts }] = hangingsOf(planStructures(room([{ ...window_, ...at, curtains } as RoomStructure, { ...door, x: at.y % 4 ? at.x : 2.55, y: at.y % 4 ? 2.55 : at.y } as RoomStructure]), edges, () => "warmWhite", 2.25, accents)) as [Hanging];
        const alongX = at.y % 4 === 0;
        const [c, half] = [pick.centre, pick.half];
        const middle = alongX ? c.x : c.z;
        const [stored, own] = [pick.stored ?? c, (alongX ? at.x - 2.5 : at.y - 2)];
        expect(alongX ? stored.x : stored.z).toBeCloseTo(own, 6);
        if (!curtains) {
          expect([middle, half[0], half[1]]).toEqual([expect.closeTo(own), expect.closeTo(0.6), expect.closeTo(0.6)]);
          continue;
        }
        const all = new Box3();
        for (const part of parts) all.union(boxOf(part.geometry));
        const [lo, hi] = alongX ? [all.min.x, all.max.x] : [all.min.z, all.max.z];
        expect([middle - half[0], middle + half[0]]).toEqual([expect.closeTo(lo, 1), expect.closeTo(hi, 1)]);
        expect([c.y - half[1], c.y + half[1]]).toEqual([expect.closeTo(all.min.y, 1), expect.closeTo(all.max.y, 1)]);
      }
    }
  });

  it("leaves the glass clear when open and covers it when closed", () => {
    const [a, b] = cloth(hung({}).parts).sort((p, q) => p.min.z - q.min.z);
    expect(b!.min.z - a!.max.z).toBeGreaterThan(1.1);
    const [c, d] = cloth(hung({ curtains: "closed" }).parts).sort((p, q) => p.min.z - q.min.z);
    expect(d!.min.z).toBeLessThanOrEqual(c!.max.z);
  });

  it("stops the cloth over a piece standing before the window, and lets it fall past one that is not", () => {
    const sofa = (x: number) => ({ furniture: [{ id: "s", type: "sofa" as const, x, y: 1, width: 0.6, height: 2 }] });
    expect(Math.min(...cloth(hung({}, sofa(0)).parts).map((box) => box.min.y))).toBeGreaterThan(0.75);
    expect(Math.min(...cloth(hung({}, sofa(1.5)).parts).map((box) => box.min.y))).toBeCloseTo(0.08, 2);
  });

  it("casts no shadow, which laid a bar along the floor", () => {
    expect(hung({}).parts.filter((part) => part.finish === "fabric").every((part) => part.castShadow === false)).toBe(true);
  });
});

describe("a picture", () => {
  const picture = (over: object = {}): RoomStructure => ({ id: "p", kind: "picture", x: 2.5, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6, ...over }) as RoomStructure;
  const hung = (over: object = {}, standing = 1.95) => {
    const [[, [one]]] = [...planStructures(room([picture(over)]), edges, () => "warmWhite", standing, accents).hangings] as [[number, [{ pick: Pickable; parts: Part[] }]]];
    const box = new Box3();
    for (const part of one.parts) box.union(new Box3().setFromBufferAttribute(part.geometry.getAttribute("position") as BufferAttribute));
    return { ...one, box };
  };

  it("hangs on the inner face of any wall, inside the size it was given", () => {
    for (const at of [{ x: 0, y: 2 }, { x: 5, y: 2 }, { x: 2.5, y: 0 }, { x: 2.5, y: 4 }]) {
      const { box } = hung(at);
      expect(box.min.x).toBeGreaterThanOrEqual(-2.5 - 1e-6);
      expect(box.max.x).toBeLessThanOrEqual(2.5 + 1e-6);
      expect(box.min.z).toBeGreaterThanOrEqual(-2 - 1e-6);
      expect(box.max.z).toBeLessThanOrEqual(2 + 1e-6);
      const [w, deep] = [box.max.x - box.min.x, box.max.z - box.min.z].sort((a, b) => b - a) as [number, number];
      expect(w).toBeCloseTo(0.8);
      expect(deep).toBeLessThan(0.03);
      expect([box.min.y, box.max.y]).toEqual([expect.closeTo(1.2), expect.closeTo(1.8)]);
    }
  });

  it("asks the walls to stand over it, and is hung lower under walls that cannot, never cut", () => {
    expect(openingsTop(room([picture()]))).toBeCloseTo(1.95);
    const { box, pick } = hung({ bottomMeters: 1.9 }, 2);
    expect(box.max.y).toBeLessThan(2);
    expect(box.max.y - box.min.y).toBeCloseTo(0.6);
    expect(pick.centre.y).toBeCloseTo((box.min.y + box.max.y) / 2);
  });

  it("is not there to pick while its model has not been read", () => {
    expect(planStructures(room([picture()]), edges, () => "warmWhite", 2).hangings.size).toBe(0);
  });
});
