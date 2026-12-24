import { describe, expect, it } from "vitest";

import { HUE_CHANNEL_HEIGHT_ORIGIN, type HueChannelPlacement, type HueZone, resolveRoomFootprint, type RoomMapConfig, type RoomStructure, stripPoints, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { hueToPlanMetres, metresToHue, planMetresToHue, resolveHueChannelWorld } from "../hueChannelPosition";
import { buildFootprint } from "../roomFootprint";
import { pieceAround, settleBodies, sizedWalls } from "../roomGroups";
import { resizeRoom } from "../roomResize";
import { anchorWallItem } from "../roomStructures";
import { ROOM_TEMPLATES } from "../roomTemplates";
import { isCubeZone, zoneEdge } from "../zoneCube";
import { type Covered, grown, isInside, measure, piecesOf, READY_ROOMS, SIZES, wallGap } from "./fixtures/sizeMeasure";

const sized = (room: RoomMapConfig, dw: number, dd: number): RoomMapConfig => ({ ...room, ...resizeRoom(room, grown(room, dw, dd), 80) });
const over = (p: { x: number; y: number }, b: Covered) => p.x >= b.x0 && p.x <= b.x1 && p.y >= b.y0 && p.y <= b.y1;
const planOf = (light: HueChannelPlacement, { zones, dimensions: d }: RoomMapConfig) => hueToPlanMetres(resolveHueChannelWorld(light, zones), d.widthMeters, d.depthMeters);

function lightAt(room: Pick<RoomMapConfig, "dimensions">, channelIndex: number, x: number, y: number, metres = 0.7): HueChannelPlacement {
  const { widthMeters, depthMeters, heightMeters } = room.dimensions;
  return { channelIndex, entertainmentAreaId: "a", ...planMetresToHue(x, y, widthMeters, depthMeters), z: metresToHue(metres, heightMeters), zOrigin: HUE_CHANNEL_HEIGHT_ORIGIN.USER };
}

/** Taking 60 to 80 cm from a room this full leaves no place clear of everything: moving pieces by half the
 *  difference put 17 pairs over each other. */
const NO_ROOM_LEFT: Record<string, string[]> = {
  "ldesk -0.8 -0.6": ["desk-main+plant-1"],
  "gaming -0.6 0": ["desk-main+plant-1"],
  "gaming -0.8 -0.6": ["desk-main+plant-1", "chair-1+beanbag"],
  "bedroom -0.6 0": ["dresser+wardrobe"],
  "bedroom -0.8 -0.6": ["dresser+wardrobe", "wardrobe+tv"],
};

describe("a size typed in a ready room", () => {
  const rooms = [...READY_ROOMS, ...ROOM_TEMPLATES.filter(({ id }) => id === "showroom")];
  const cases = rooms.flatMap(({ id, config, hueSpots = [] }) =>
    SIZES.map(([dw, dd]) => {
      const plain = config();
      const room = { ...plain, hueChannels: hueSpots.map((spot, i) => lightAt(plain, i, spot.x, spot.y, spot.heightMeters)) };
      return [`${id} ${dw} ${dd}`, room, sized(room, dw, dd)] as const;
    }),
  );

  // Moved by half the difference, 57 of these rooms' 140 walls were let go of.
  it.each(cases)("%s: keeps every piece on its walls, inside, and off the others", (name, room, now) => {
    const { touched, ...found } = measure(room, now);
    expect(touched).toBeGreaterThan(0);
    expect(found).toEqual({ lost: [], outside: [], newOverlaps: NO_ROOM_LEFT[name] ?? [] });
  });

  it.each(cases)("%s: keeps what stands together together, and no piece changes size", (_name, room, now) => {
    const [was, is] = [piecesOf(room), piecesOf(now)];
    was.forEach((a, i) => {
      expect(is[i]!.x1 - is[i]!.x0).toBeCloseTo(a.x1 - a.x0, 6);
      was.forEach((b, j) => {
        const gap = Math.max(b.x0 - a.x1, a.x0 - b.x1, b.y0 - a.y1, a.y0 - b.y1);
        if (j <= i || gap >= 0.2 || [a, b].some(({ id }) => id.includes("rug"))) return;
        for (const side of ["x0", "y0"] as const) expect(is[j]![side] - is[i]![side], `${a.id} ${b.id}`).toBeCloseTo(b[side] - a[side], 6);
      });
    });
  });

  it.each(cases)("%s: keeps each lamp over its piece to the millimetre, and the rest inside", (_name, room, now) => {
    const [was, is] = [piecesOf(room), piecesOf(now)];
    const lamps = (r: RoomMapConfig) => [...r.hueChannels.map((light) => planOf(light, r)), ...(r.structures ?? []).flatMap((s) => (s.kind === "light" ? [{ x: s.x, y: s.y }] : []))];
    const after = lamps(now);
    lamps(room).forEach((lamp, i) => {
      const under = was.filter((p) => !p.id.includes("rug") && over(lamp, p)).sort((a, b) => (a.x1 - a.x0) * (a.y1 - a.y0) - (b.x1 - b.x0) * (b.y1 - b.y0))[0];
      const at = after[i]!;
      if (under) {
        const { x0, y0 } = is.find(({ id }) => id === under.id)!;
        expect(Math.hypot(at.x - lamp.x - (x0 - under.x0), at.y - lamp.y - (y0 - under.y0)), under.id).toBeLessThan(0.0015);
      }
      expect(isInside({ id: "", x0: at.x, x1: at.x, y0: at.y, y1: at.y }, resolveRoomFootprint(now))).toBe(true);
    });
  });

  it.each(cases)("%s: keeps windows, doors, niches and pictures on their walls, clear of each other", (_name, room, now) => {
    const hung = (r: RoomMapConfig) => (r.structures ?? []).flatMap((s) => (s.kind === "window" || s.kind === "door" || s.kind === "niche" || s.kind === "picture" ? [anchorWallItem(s, r)!] : []));
    const [was, is] = [hung(room), hung(now)];
    was.forEach((a, i) => {
      expect(is[i]).toMatchObject({ edge: a.edge, inward: a.inward, width: a.width });
      was.slice(i + 1).forEach((b, k) => {
        if (a.edge !== b.edge) return;
        const [p, q] = [is[i]!, is[i + 1 + k]!];
        expect(Math.abs(p.centre - q.centre)).toBeGreaterThanOrEqual((p.width + q.width) / 2 - 1e-3);
      });
    });
  });

  it.each(cases)("%s: lies as it did once the first size is typed back from it", (_name, room) => {
    expect({ ...room, ...resizeRoom(room, { ...room.dimensions }, 80) }).toEqual(room);
  });
});

// ↑ held in the field, or a drag across it: every step is a size of its own.
describe("a size stepped through 5 cm at a time", () => {
  it.each(READY_ROOMS.map(({ id, config }) => [id, config()] as const))("moves the %s by no more than the wall does as it grows", (_id, room) => {
    for (const across of [true, false]) {
      let before = piecesOf(room);
      for (let step = 1; step <= 40; step++) {
        const now = piecesOf(sized(room, across ? step * 0.05 : 0, across ? 0 : step * 0.05));
        now.forEach((p, i) => {
          for (const side of ["x0", "y0"] as const) {
            const by = p[side] - before[i]![side];
            expect(by, `${p.id} ${step}`).toBeGreaterThan(-0.0015);
            expect(by, `${p.id} ${step}`).toBeLessThan(0.0515);
          }
        });
        before = now;
      }
    }
  });
});

const PLAIN: RoomMapConfig = { dimensions: { widthMeters: 4, depthMeters: 3.6, heightMeters: 2.5 }, furniture: [], usbStrips: [], hueChannels: [], zones: [], imageLayers: [] };
const box = (id: string, x: number, y: number, width: number, height: number, more: object = {}) => ({ id, type: "storage" as const, x, y, width, height, ...more });
const across = (room: RoomMapConfig) => Object.fromEntries(piecesOf(room).map((p) => [p.id, [p.x0, p.x1].map((v) => Math.round(v * 1000) / 1000)]));

describe("pieces from wall to wall", () => {
  const grow = (furniture: RoomMapConfig["furniture"], dw = 0.6) => across(sized({ ...PLAIN, furniture }, dw, 0));

  it("leaves one piece at its near wall, and cuts it in a room shorter than it", () => {
    expect(grow([box("wardrobe", 0, 0, 4, 0.6)])).toEqual({ wardrobe: [0, 4] });
    expect(grow([box("wardrobe", 0, 0, 4, 0.6)], -0.5)).toEqual({ wardrobe: [0, 3.5] });
  });

  it("keeps a touching row a row", () => {
    const row = [box("fridge", 0, 0, 0.7, 0.6), box("counter", 0.7, 0, 2.4, 0.6), box("cabinet", 3.1, 0, 0.9, 0.6)];
    expect(grow(row)).toEqual({ fridge: [0, 0.7], counter: [0.7, 3.1], cabinet: [3.1, 4] });
  });

  // One group at 20 cm: whole, it would leave the right wall though its pieces can keep both.
  it("parts three pieces 15 cm apart, and keeps both walls", () => {
    const apart = [box("shelf", 0, 0, 1, 0.32), box("desk", 1.15, 0, 1.7, 0.7), box("wardrobe", 3, 0, 1, 0.6)];
    expect(grow(apart)).toEqual({ shelf: [0, 1], desk: [1.45, 3.15], wardrobe: [3.6, 4.6] });
  });

  it("never parts what stands on a piece or under it from it", () => {
    const tvAnchor = { x: 1.7, y: 0.1, width: 0.6, height: 0.05 };
    const furniture = [box("shelf", 0, 0, 1, 0.32), box("desk", 1.15, 0, 1.7, 0.7), box("speaker", 1.3, 0.2, 0.17, 0.2), box("computer", 2.5, 0.1, 0.22, 0.45), box("wardrobe", 3, 0, 1, 0.6)];
    const [was, is] = [piecesOf({ ...PLAIN, furniture, tvAnchor }), piecesOf(sized({ ...PLAIN, furniture, tvAnchor }, 0.6, 0))];
    for (const i of [2, 3, 5]) expect(is[i]!.x0 - is[1]!.x0).toBeCloseTo(was[i]!.x0 - was[1]!.x0, 6);
    expect(is[1]!.x0).not.toBe(was[1]!.x0);
  });

  it("nor from a piece that has to leave its row for want of room", () => {
    const row = [box("shelf", 0, 0, 1, 0.32), box("desk", 1, 0, 2, 0.7), box("speaker", 1.1, 0.2, 0.17, 0.2), box("wardrobe", 3, 0, 1, 0.6)];
    const now = grow(row, -0.6);
    expect(now).toMatchObject({ shelf: [0, 1], desk: [0.7, 2.7], wardrobe: [2.4, 3.4] });
    expect(now.speaker![0]! - now.desk![0]!).toBeCloseTo(0.1, 6);
  });
});

describe("a rug, a turned piece and a locked one", () => {
  it("takes a rug with the piece it lies under most, and joins none by it", () => {
    const furniture = [{ ...box("rug", 1, 1, 2, 1.4), type: "rug" as const }, box("sofa", 0.9, 1.9, 1.6, 0.9), box("chair", 2.75, 1, 0.5, 0.5)];
    const now = across(sized({ ...PLAIN, furniture }, 1, 0));
    expect(now.rug![0]! - 1).toBeCloseTo(now.sofa![0]! - 0.9, 6);
    expect(now.chair![0]! - 2.75).not.toBeCloseTo(now.sofa![0]! - 0.9, 2);
  });

  it("keeps a turned piece's corner in the room's corner", () => {
    const turned = box("chair", 0, 0, 0.8, 0.8, { rotation: 45 });
    const room = { ...PLAIN, furniture: [{ ...turned, x: 4 - 0.4 * Math.SQRT2 - 0.4, y: 0.4 * Math.SQRT2 - 0.4 }] };
    const now = sized(room, 1.2, 0.4);
    expect(wallGap(piecesOf(now)[0]!, "x1", resolveRoomFootprint(now))).toBeLessThan(0.002);
    expect(wallGap(piecesOf(now)[0]!, "y0", resolveRoomFootprint(now))).toBeLessThan(0.002);
  });

  it("moves a locked wardrobe with its wall", () => {
    expect(across(sized({ ...PLAIN, furniture: [box("wardrobe", 3, 0, 1, 0.6, { locked: true })] }, 1, 0))).toEqual({ wardrobe: [4, 5] });
  });
});

const dims = { widthMeters: 6, depthMeters: 5, heightMeters: 2.5 };
const L = buildFootprint({ kind: "L", corner: "bottomRight", width: 2.4, depth: 2 }, dims)!;
const U = buildFootprint({ kind: "U", side: "bottom", width: 1.6, depth: 2, offset: 2.2 }, dims)!;
const T = buildFootprint({ kind: "T", side: "bottom", width: 2.4, depth: 2, offset: 1.8 }, dims)!;

describe("a room that is no rectangle", () => {

  it.each([
    ["an L", L, [box("inner", 2.6, 4.4, 1, 0.6), box("step", 4, 2.6, 1, 0.4), box("far", 5, 0, 1, 0.6)]],
    ["a U", U, [box("left", 1.2, 4.4, 1, 0.6), box("right", 3.8, 4.4, 1, 0.6), box("notch", 2.5, 2.6, 1, 0.4)]],
    ["a T", T, [box("stem", 1.8, 4.4, 1, 0.6), box("arm", 0, 2.4, 1, 0.6), box("other", 5, 2.4, 1, 0.6)]],
  ])("reads the walls beside each piece in %s", (_shape, footprint, furniture) => {
    const room: RoomMapConfig = { ...PLAIN, dimensions: dims, footprint, furniture };
    for (const [dw, dd] of SIZES) {
      const { touched, ...found } = measure(room, sized(room, dw, dd));
      expect(touched).toBeGreaterThanOrEqual(5);
      expect(found, `${dw} ${dd}`).toEqual({ lost: [], outside: [], newOverlaps: [] });
    }
  });

  // Between the outer walls both ways, its shares took it past the inner corner though each fits alone.
  it("keeps a piece that stands free near an inner corner out of the wall", () => {
    const room: RoomMapConfig = {
      ...PLAIN,
      dimensions: { widthMeters: 4.31, depthMeters: 5.42, heightMeters: 2.5 },
      footprint: [{ x: 0, y: 0 }, { x: 4.31, y: 0 }, { x: 4.31, y: 3.817 }, { x: 3.097, y: 3.817 }, { x: 3.097, y: 5.42 }, { x: 0, y: 5.42 }],
      furniture: [box("chair", 2.49, 3.13, 0.51, 0.68)],
    };
    expect(measure(room, room).outside).toEqual([]);
    for (let by = 0.1; by <= 3; by += 0.1) expect(measure(room, sized(room, by, by)).outside, `${by}`).toEqual([]);
  });

  it("holds a piece left past the walls by an earlier cut inside the room's box", () => {
    const room: RoomMapConfig = { ...PLAIN, dimensions: dims, footprint: L, furniture: [box("lost", 5, 4.2, 0.8, 0.6)] };
    for (const [dw, dd] of SIZES) {
      const now = sized(room, dw, dd);
      const [p] = piecesOf(now) as [Covered];
      expect(p.x1).toBeLessThanOrEqual(now.dimensions.widthMeters + 1e-6);
      expect(p.y1).toBeLessThanOrEqual(now.dimensions.depthMeters + 1e-6);
      expect([p.x0, p.y0].every(Number.isFinite)).toBe(true);
    }
  });
});

describe("what a room is built with", () => {
  const at = (structures: RoomStructure[], dw: number, dd: number, room = PLAIN) => sized({ ...room, structures }, dw, dd).structures!;
  const picture = (id: string, x: number, y: number, width = 0.8) => ({ id, kind: "picture" as const, x, y, width, bottomMeters: 1.2, heightMeters: 0.6 });

  it("moves an item along its wall by its share of it, and keeps one in a corner there", () => {
    expect(at([picture("middle", 2, 0), picture("corner", 0.4, 3.6), picture("side", 4, 1)], 1, 0.4)).toMatchObject([
      { x: 2.5, y: 0 },
      { x: 0.4, y: 4 },
      { x: 5, y: 1.086 },
    ]);
  });

  it("keeps a door out of the window beside it where the wall has room for both", () => {
    const window = { id: "w", kind: "window" as const, x: 2.7, y: 0, width: 2.4, sillMeters: 0.9, heightMeters: 1.2, curtains: "open" as const };
    const door = { id: "d", kind: "door" as const, x: 1, y: 0, width: 0.9, heightMeters: 2, hinge: "left" as const, swing: "in" as const };
    const [w, d] = at([window, door], -0.6, 0) as [typeof window, typeof door];
    expect(w).toMatchObject({ width: 2.4, curtains: "open" });
    expect(w.x - 1.2 - (d.x + 0.45)).toBeGreaterThanOrEqual(-1e-6);
    expect(d.x).toBeGreaterThanOrEqual(0.45);
  });

  it("stands a column in the corner it stood in, and runs a beam from wall to wall again", () => {
    const column = { id: "c", kind: "column" as const, x: 3.8, y: 0.2, width: 0.4, depth: 0.4 };
    const beam = { id: "b", kind: "beam" as const, x1: 1, y1: 0, x2: 1, y2: 3.6, width: 0.2, dropMeters: 0.3 };
    expect(at([column, beam], 1, 0.5)).toMatchObject([
      { x: 4.8, y: 0.2 },
      { x1: 1.25, x2: 1.25, y1: 0, y2: 4.1 },
    ]);
  });

  it("moves the points of a kind it does not know, and leaves what it cannot read", () => {
    const odd = [{ id: "s", kind: "skylight", x: 1, y: 1.8, glazing: "triple" }, null, { id: "x", kind: "window", x: "left" }] as unknown as RoomStructure[];
    expect(at(odd, 1, 0)).toEqual([{ id: "s", kind: "skylight", x: 1.25, y: 1.8, glazing: "triple" }, null, { id: "x", kind: "window", x: "left" }]);
  });

  it("goes along with the piece a lamp hangs over, and only then", () => {
    const light = (id: string, x: number, y: number) => ({ id, kind: "light" as const, x, y, fixture: "pendant" as const });
    const room = { ...PLAIN, furniture: [box("bed", 2.4, 1.6, 1.6, 2)] };
    expect(at([light("over", 2.6, 2), light("free", 1, 0.9)], 1, 0, room)).toMatchObject([{ x: expect.closeTo(3.6, 6) }, { x: expect.closeTo(1.25, 6) }]);
  });
});

describe("strips", () => {
  const strip = (points: [number, number][], more: Partial<UsbStripPlacement> = {}): UsbStripPlacement => {
    const [start, end] = [points[0]!, points[points.length - 1]!];
    const corners = points.slice(1, -1).map(([x, y]) => ({ x, y }));
    return { stripId: "s", ledCount: 60, startX: start[0], startY: start[1], endX: end[0], endY: end[1], ...(corners.length > 0 ? { corners } : {}), ...more };
  };
  const run = (own: UsbStripPlacement, dw: number, dd: number, room: Partial<RoomMapConfig> = {}) => stripPoints(sized({ ...PLAIN, usbStrips: [own], ...room }, dw, dd).usbStrips[0]!).map(({ x, y }) => [x, y]);

  it("keeps one bent round a corner on both its walls, as long as it was", () => {
    expect(run(strip([[3.99, 2], [3.99, 0.01], [2, 0.01]]), 1, 0.5)).toEqual([[4.99, 2], [4.99, 0.01], [3, 0.01]]);
  });

  // The wall behind a thing with no depth was read as the one before it too, and it was drawn onto that wall.
  it.each<[string, [number, number][], [number, number][]]>([
    ["the TV wall", [[1, 0.01], [3, 0.01]], [[1.5, 0.01], [3.5, 0.01]]],
    ["the left wall", [[0.03, 1], [0.03, 3]], [[0.03, 1.625], [0.03, 3.625]]],
    ["the back wall", [[1, 3.58], [3, 3.58]], [[1.5, 4.58], [3.5, 4.58]]],
    ["the right wall", [[3.99, 1], [3.99, 3]], [[4.99, 1.625], [4.99, 3.625]]],
  ])("keeps a straight one as far off %s as it was", (_wall, points, moved) => {
    expect(run(strip(points), 1, 1)).toEqual(moved);
  });

  it("takes one round a door along with the door, its heights as they were", () => {
    const door = { id: "d", kind: "door" as const, x: 1.5, y: 0, width: 0.9, heightMeters: 2.05, hinge: "left" as const, swing: "in" as const };
    const own = strip([[1.02, 0.01], [1.02, 0.01], [1.98, 0.01], [1.98, 0.01]], { mountHeightMeters: 0, rises: [2.08, 2.08, 0] });
    for (const [dw, dd] of [[1, 0], [2, 1], [-1, -1]] as const) {
      const room = sized({ ...PLAIN, usbStrips: [own], structures: [door] }, dw, dd);
      const [now, at] = [room.usbStrips[0]!, room.structures![0] as { x: number }];
      expect(Math.abs((now.startX + now.endX) / 2 - at.x)).toBeLessThan(0.01);
      expect([now.startY, now.endY, now.rises]).toEqual([0.01, 0.01, own.rises]);
    }
  });

  it("keeps one bent round the room at its near wall, and cuts it to a smaller one", () => {
    const round = strip([[0.01, 2], [0.01, 0.01], [3.99, 0.01], [3.99, 2]]);
    expect(run(round, 1, 0)).toEqual([[0.01, 2], [0.01, 0.01], [3.99, 0.01], [3.99, 2]]);
    expect(run(round, -1, 0)).toEqual([[0.01, 2], [0.01, 0.01], [2.99, 0.01], [2.99, 2]]);
  });

  const shaped = (footprint: RoomMapConfig["footprint"]) => ({ dimensions: dims, footprint });
  /** Points of the run that are more than 3 mm past the outline. */
  const pastWalls = (own: UsbStripPlacement, room: RoomMapConfig): string[] => {
    const [points, outline] = [stripPoints(own), resolveRoomFootprint(room)];
    const holds = ({ x, y }: { x: number; y: number }) =>
      [-0.003, 0.003].some((dx) => [-0.003, 0.003].some((dy) => isInside({ id: "", x0: x + dx, x1: x + dx, y0: y + dy, y1: y + dy }, outline)));
    return points.slice(1).flatMap((b, i) => {
      const a = points[i]!;
      return Array.from({ length: 101 }, (_, k) => ({ x: a.x + ((b.x - a.x) * k) / 100, y: a.y + ((b.y - a.y) * k) / 100 })).filter((p) => !holds(p)).map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`);
    });
  };

  // The box round such a run stands between the outer walls, while the inner corner goes by half the growth.
  it.each<[string, [number, number][], number, number, [number, number][]]>([
    ["along the back wall and round it", [[1, 4.99], [3.59, 4.99], [3.59, 2.99], [5.5, 2.99]], 1, 0, [[1.5, 4.99], [4.09, 4.99], [4.09, 2.99], [6, 2.99]]],
    ["down the right wall and round it", [[5.99, 0.5], [5.99, 2.99], [3.59, 2.99], [3.59, 4.9]], 1, 0.6, [[6.49, 0.8], [6.49, 3.29], [4.09, 3.29], [4.09, 5.2]]],
    ["down its side, with room to go less far", [[0.3, 4.5], [3.59, 4.5], [3.59, 2.5], [4.6, 2.5]], 1, 0, [[0.8, 4.5], [4.09, 4.5], [4.09, 2.5], [5.1, 2.5]]],
    ["round it alone", [[3.59, 4], [3.59, 2.99], [5, 2.99]], 1, 0.6, [[4.09, 4.3], [4.09, 3.29], [5.5, 3.29]]],
    ["round it alone, in a smaller room", [[3.59, 4], [3.59, 2.99], [5, 2.99]], -0.6, -0.4, [[3.29, 3.8], [3.29, 2.79], [4.7, 2.79]]],
  ])("keeps one on the inner corner of an L: %s", (_name, points, dw, dd, to) => {
    expect(run(strip(points), dw, dd, shaped(L))).toEqual(to);
  });

  const alongTheWalls: [string, RoomMapConfig["footprint"], [number, number][]][] = [
    ["an L, from the left wall to the right", L, [[0.01, 4.99], [3.59, 4.99], [3.59, 2.99], [5.99, 2.99]]],
    ["an L, clear of its walls", L, [[2.5, 4.5], [3.4, 4.5], [3.4, 2.8], [5.7, 2.8]]],
    ["a U, round its notch", U, [[1, 4.99], [2.19, 4.99], [2.19, 2.99], [3.81, 2.99], [3.81, 4.5]]],
    ["a U, one side of its notch and the wall", U, [[0.01, 1], [0.01, 4.99], [2.19, 4.99], [2.19, 2.99]]],
    ["a T, down its stem", T, [[0.5, 2.99], [1.81, 2.99], [1.81, 4.99], [4.19, 4.99]]],
    ["a T, both its corners", T, [[0.01, 2.99], [1.81, 2.99], [1.81, 4.5], [4.19, 4.5], [4.19, 2.99], [5.5, 2.99]]],
    ["a T, across it", T, [[0.2, 2.9], [5.8, 2.9]]],
  ];
  it.each(alongTheWalls)("runs through no wall of %s as it grows", (_name, footprint, points) => {
    const own = strip(points);
    const room: RoomMapConfig = { ...PLAIN, ...shaped(footprint), usbStrips: [own] };
    expect(pastWalls(own, room)).toEqual([]);
    for (const [dw, dd] of [[0.05, 0], [0.5, 0], [0, 0.5], [1, 0.6], [2, 1.5], [3, 0.5], [0.5, 3]] as const) {
      const now = sized(room, dw, dd);
      expect(pastWalls(now.usbStrips[0]!, now), `${dw} ${dd}`).toEqual([]);
    }
  });

  it("goes with the piece it lies along", () => {
    const desk = box("desk", 2.6, 1.5, 1.4, 0.7);
    expect(run(strip([[2.7, 1.45], [3.9, 1.45]]), 1, 0, { furniture: [desk] })).toEqual([[3.7, 1.45], [4.9, 1.45]]);
  });

  it("goes with the screen it lies along, named or found behind it", () => {
    const tvAnchor = { x: 2.8, y: 0.1, width: 1.2, height: 0.08 };
    for (const backlightStripId of ["s", undefined]) {
      expect(run(strip([[2.9, 0.14], [3.9, 0.14]]), 1, 0, { tvAnchor: { ...tvAnchor, backlightStripId } })).toEqual([[3.9, 0.14], [4.9, 0.14]]);
    }
  });
});

describe("Hue lights and zones", () => {
  const sofa = box("sofa", 0, 1.4, 0.9, 2);
  const zone = (over: Partial<HueZone>): HueZone => ({ id: "z", name: "Z", entertainmentAreaId: "a", centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.3, scaleY: 1.2 / 3.6, scaleZ: 1.2 / 2.5, channelIndices: [], ...over });

  it("takes a light on or beside a piece along, and one that hangs near it stays where the room has it", () => {
    const room = { ...PLAIN, furniture: [sofa], hueChannels: [lightAt(PLAIN, 0, 0.4, 2, 0.9), lightAt(PLAIN, 1, 1.05, 2.4, 1.2), lightAt(PLAIN, 2, 1.05, 2.4, 2.4)] };
    const now = sized(room, 1, 1);
    const [is] = piecesOf(now) as [Covered];
    expect(planOf(now.hueChannels[0]!, now)).toEqual({ x: expect.closeTo(0.4, 6), y: expect.closeTo(is.y0 + 0.6, 6) });
    expect(planOf(now.hueChannels[1]!, now)).toEqual({ x: expect.closeTo(1.05, 6), y: expect.closeTo(is.y0 + 1, 6) });
    expect(now.hueChannels[2]).toBe(room.hueChannels[2]);
  });

  it("keeps a light in its corner though the piece beside it goes, and every height", () => {
    const table = box("table", 1.7, 0.2, 0.6, 0.6);
    const room = { ...PLAIN, furniture: [sofa, table], hueChannels: [lightAt(PLAIN, 0, 3.9, 0.12, 1.4), lightAt(PLAIN, 1, 2.4, 0.1, 1.4)] };
    const now = sized(room, 1, 1);
    expect(planOf(now.hueChannels[0]!, now)).toEqual({ x: expect.closeTo(4.9, 6), y: expect.closeTo(0.12, 6) });
    expect(planOf(now.hueChannels[1]!, now)).toEqual({ x: expect.closeTo(piecesOf(now)[1]!.x0 + 0.7, 6), y: expect.closeTo(0.1, 6) });
    expect(now.hueChannels.map(({ z }) => z)).toEqual(room.hueChannels.map(({ z }) => z));
  });

  it("keeps one beside a piece off the side wall it stands against, and one on a piece on it whatever wall is near", () => {
    const table = box("table", 3.1, 1, 0.7, 0.7);
    const beside = lightAt(PLAIN, 0, 3.9, 1.4);
    const on = lightAt(PLAIN, 1, 0.12, 1.5);
    const room = { ...PLAIN, furniture: [table, box("chest", 0.08, 1.2, 0.5, 0.6)], hueChannels: [beside, on] };
    const now = sized(room, 1.5, 0);
    const [t, c] = piecesOf(now) as [Covered, Covered];
    expect(5.5 - t.x1).toBeGreaterThan(0.25);
    expect(planOf(now.hueChannels[0]!, now).x).toBeCloseTo(5.4, 6);
    expect(c.x0).toBeGreaterThan(0.09);
    expect(planOf(now.hueChannels[1]!, now).x).toBeCloseTo(c.x0 + 0.04, 6);
  });

  it("leaves a light the bridge has not placed as it is stored", () => {
    const unplaced = { ...lightAt(PLAIN, 0, 1, 1), x: 2.3 };
    expect(sized({ ...PLAIN, furniture: [sofa], hueChannels: [unplaced] }, 1, 1).hueChannels[0]).toBe(unplaced);
  });

  it("takes a zone along with the lights in it that go with a piece, the others with it, a cube as large as it was", () => {
    const lights = [[0.5, 0.2], [-0.5, 0.6]].map(([x, y], i) => ({ ...lightAt(PLAIN, i, 0, 0), zoneId: "z", zoneRelativePosition: { x: x!, y: y!, z: 0 } }));
    // Its middle 1.7 m along the sofa's front; the first light stands beside the sofa's end, the second on the seat.
    const room = { ...PLAIN, furniture: [{ ...sofa, y: 1.6 }], zones: [zone({ centerX: -0.45, centerY: -0.3, channelIndices: [0, 1] })], hueChannels: lights };
    const now = sized(room, 1.2, 0.8);
    const by = piecesOf(now)[0]!.y0 - 1.6;
    expect(by).toBeGreaterThan(0.1);
    expect(isCubeZone(now.zones[0]!, now.dimensions)).toBe(true);
    expect(zoneEdge(now.zones[0]!, now.dimensions)).toBeCloseTo(1.2, 6);
    now.hueChannels.forEach((light, i) => {
      expect(light.zoneId).toBe("z");
      expect(planOf(light, now).x).toBeCloseTo(planOf(room.hueChannels[i]!, room).x, 6);
      expect(planOf(light, now).y).toBeCloseTo(planOf(room.hueChannels[i]!, room).y + by, 6);
    });
    expect(now.zones[0]!.channelIndices).toEqual([0, 1]);
  });
});

// A corner desk is one piece that covers two boxes, with room for a chair in its open corner.
describe("a piece that covers two boxes", () => {
  const desk = { id: "desk", rug: false, boxes: [{ x0: 2.4, x1: 4, y0: 0, y1: 0.7 }, { x0: 3.4, x1: 4, y0: 0.7, y1: 1.6 }] };
  const piece = (id: string, x0: number, y0: number, side: number) => ({ id, rug: false, boxes: [{ x0, x1: x0 + side, y0, y1: y0 + side }] });
  const walls = sizedWalls(PLAIN, { dimensions: grown(PLAIN, 1, 0.6) });

  it("keeps both walls, takes the chair in its open corner along, and lets go of a plant that is only within its box", () => {
    const shifts = settleBodies([desk, piece("chair", 2.6, 0.75, 0.5), piece("plant", 2.5, 1.3, 0.3)], walls);
    expect(shifts.get("desk")).toEqual({ x: 1, y: 0 });
    expect(shifts.get("chair")).toEqual({ x: 1, y: 0 });
    expect(settleBodies([desk, piece("plant", 2.4, 1.3, 0.3)], walls).get("plant")).not.toEqual({ x: 1, y: 0 });
  });

  it("holds a lamp on either box, and not one in the open corner", () => {
    expect(pieceAround([desk], { x: 3.7, y: 1.4 }, 0.2)).toEqual({ id: "desk", over: true });
    expect(pieceAround([desk], { x: 2.8, y: 1.2 }, 0.2)).toBeNull();
  });
});
