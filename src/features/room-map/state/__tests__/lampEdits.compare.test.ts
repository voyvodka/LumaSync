// Every edit the room has, done to its lamps and, in a second room, to their channels one by one as it was before the
// room knew of lamps. What the bridge would be sent is read off both.
import { act, cleanup, renderHook } from "@testing-library/react";
import { useCallback, useReducer } from "react";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP, type FurniturePlacement, type HueChannelPlacement, type HueZone, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { driveDecorWithHue } from "../../model/decorLight";
import { landCarried } from "../../model/carryLanding";
import { moveGroup } from "../../model/groupMove";
import { turnGroup } from "../../model/groupTurn";
import { hueToPlanMetres, resolveHueChannelWorld, resolveHueChannelWorldZ, setHueChannelWorldZ } from "../../model/hueChannelPosition";
import { inLamps } from "../../model/hueLamps";
import { hueChannelObjectId } from "../../model/objectId";
import { reconcileRoomSwitch } from "../../model/roomLayouts";
import { buildFootprint } from "../../model/roomFootprint";
import { ROOM_OBJECT_KINDS } from "../../model/roomObjectKinds";
import { reshaped, resizeRoomFromSide } from "../../model/roomResize";
import { applyRoomTemplate } from "../../model/roomTemplate";
import { computeSnap, getObjectRects } from "../../model/snapGeometry";
import { cubeZones, withCubeEdge } from "../../model/zoneCube";
import { initialRoomMapState, roomMapReducer } from "../roomMapReducer";
import { useLamps } from "../useLamps";
import type { UseRoomMapStateReturn } from "../useRoomMapState";
import { useRoomMapHueZones } from "../useRoomMapHueZones";
import { useRoomSizes } from "../useRoomSizes";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const AREA = "area-1";
const ROOMS = 150;
const ctx = { hueAreaId: AREA };

function dice(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (lo: number, hi: number) => lo + (hi - lo) * next();
  return { next, between, pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]! };
}
type Dice = ReturnType<typeof dice>;

type Held = "wholly" | "partly" | "not";
interface Lamp {
  key: string;
  held: Held;
  zones: number;
}
interface Drawn {
  room: RoomMapConfig;
  lamps: Lamp[];
}

/** A room of any size with lamps of one to five zones, upright, along any line or taken apart, some of them in a cube
 *  whole, some with part of them, and numbered in any order. */
function drawRoom(seed: number): Drawn {
  const d = dice(seed);
  const dimensions = { widthMeters: d.between(3, 9), depthMeters: d.between(3, 9), heightMeters: d.between(2.2, 3.2) };
  const { widthMeters: w, depthMeters: dp, heightMeters: h } = dimensions;
  const zone = (id: string): HueZone =>
    withCubeEdge(
      { id, name: id, entertainmentAreaId: AREA, centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.1, scaleY: 0.1, scaleZ: 0.1, channelIndices: [] },
      d.between(1, 2.4),
      dimensions,
      { x: d.between(-0.6, 0.6), y: d.between(-0.6, 0.6), z: d.between(-0.6, 0.6) },
    );
  const zones = [zone("cube-a"), zone("cube-b")];
  const inside = (z: HueZone, [x, y, up]: readonly number[]) => Math.abs(x! - z.centerX) <= z.scaleX && Math.abs(y! - z.centerY) <= z.scaleY && Math.abs(up! - z.centerZ) <= z.scaleZ;
  const lamps: Lamp[] = [];
  const records: HueChannelPlacement[] = [];
  const kinds: Held[] = ["wholly", "partly", "not", d.pick(["wholly", "partly", "not"]), "not"];
  kinds.forEach((held, n) => {
    const count = n === 4 ? 1 : 2 + Math.floor(d.next() * 4);
    const cube = d.pick(zones);
    const about = held === "not" ? [d.between(-0.7, 0.7), d.between(-0.7, 0.7), d.between(-0.6, 0.6)] : [cube.centerX, cube.centerY, cube.centerZ];
    const way = d.between(0, Math.PI);
    const apart = d.next() < 0.25;
    const upright = d.next() < 0.25;
    const long = d.between(0.3, held === "wholly" ? 0.9 : 1.8);
    const spots = Array.from({ length: count }, (_, i) => {
      const t = count === 1 ? 0 : i / (count - 1) - 0.5;
      const spot = apart
        ? [about[0]! + d.between(-0.3, 0.3), about[1]! + d.between(-0.3, 0.3), about[2]! + d.between(-0.2, 0.2)]
        : upright
          ? [about[0]!, about[1]!, about[2]! + (2 * t * long) / h]
          : [about[0]! + (2 * t * long * Math.cos(way)) / w, about[1]! + (2 * t * long * Math.sin(way)) / dp, about[2]!];
      return spot.map((v) => Math.min(Math.max(v, -0.98), 0.98));
    });
    const own = held === "wholly" ? spots.map((s) => [0, 1, 2].map((a) => { const [c, k] = [[cube.centerX, cube.centerY, cube.centerZ][a]!, [cube.scaleX, cube.scaleY, cube.scaleZ][a]!]; return Math.min(Math.max(s[a]!, c - k), c + k); })) : spots;
    const key = `lamp-${n}`;
    const some = Math.floor(d.next() * count);
    const measured = d.next() < 0.85;
    let bound = 0;
    own.forEach((at, i) => {
      const [x, y, z] = at as [number, number, number];
      const binds = held === "wholly" || (held === "partly" && i !== some && inside(cube, at));
      if (binds) bound++;
      records.push({
        channelIndex: 0, lightKey: `${key}:${i}`, entertainmentAreaId: AREA, ...(measured ? { zOrigin: d.next() < 0.8 ? ("bridge" as const) : ("user" as const) } : {}),
        // What is stored of a place in a cube is stale once the cube was moved.
        ...(binds ? { x: d.between(-1, 1), y: d.between(-1, 1), z: d.between(-1, 1), zoneId: cube.id, zoneRelativePosition: { x: (x - cube.centerX) / cube.scaleX, y: (y - cube.centerY) / cube.scaleY, z: (z - cube.centerZ) / cube.scaleZ } } : { x, y, z }),
      });
    });
    lamps.push({ key, zones: count, held: bound === 0 ? "not" : bound === count ? "wholly" : "partly" });
  });
  const order = records.map((_, i) => i);
  if (d.next() < 0.5) for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(d.next() * (i + 1)); [order[i], order[j]] = [order[j]!, order[i]!]; }
  const hueChannels = order.map((from, i) => ({ ...records[from]!, channelIndex: i, channelId: i }));
  for (const z of zones) z.channelIndices = hueChannels.filter((one) => one.zoneId === z.id).map((one) => one.channelIndex);
  const furniture = [0, 1].map((i): FurniturePlacement => ({ id: `f${i}`, type: d.pick(["table", "sofa", "bed"] as const), x: d.between(0, w - 1.4), y: d.between(0, dp - 1.4), width: d.between(0.5, 1.4), height: d.between(0.5, 1.4) }));
  const structures = [{ id: "house", kind: "light" as const, fixture: "pendant" as const, x: d.between(0.3, w - 0.3), y: d.between(0.3, dp - 0.3) }];
  return { room: { ...DEFAULT_ROOM_MAP, tvAnchor: { x: w / 2 - 0.6, y: 0.05, width: 1.2, height: 0.08 }, dimensions, hueChannels, zones, furniture, structures }, lamps };
}

function useRoom(room: RoomMapConfig, asLamps: boolean) {
  const [state, dispatch] = useReducer(roomMapReducer, { ...initialRoomMapState(), config: room });
  const applyStored = useCallback<UseRoomMapStateReturn["apply"]>(
    (patch, { gesture, continued, ...options } = {}) => dispatch({ type: "apply", patch, ...options, ...(gesture ? { gesture: { key: gesture, at: 0, continued } } : {}) }),
    [],
  );
  const lamps = useLamps({ config: state.config, apply: applyStored });
  const doc = asLamps ? lamps : { config: state.config, apply: applyStored, applyToRecords: applyStored };
  const zones = useRoomMapHueZones({ ...doc, activeHueZoneId: null, selectHueZone: () => {}, hueAreaId: AREA });
  const sizes = useRoomSizes(doc);
  return { ...doc, zones, sizes, stored: state.config, undo: () => dispatch({ type: "undo" }) };
}
type Doc = ReturnType<typeof useRoom>;

const lampOf = (light: HueChannelPlacement) => light.lightKey!.split(":")[0]!;
const lightsOf = (doc: Doc, key: string) => doc.config.hueChannels.filter((light) => lampOf(light) === key);

interface Side {
  current: Doc;
  /** One edit for every light the room has of that lamp: one, or its channels one after the other. */
  each: (key: string, edit: (doc: Doc, light: HueChannelPlacement) => void) => void;
  do: (edit: (doc: Doc) => void) => void;
}
function open(room: RoomMapConfig, asLamps: boolean): Side {
  const { result } = renderHook(() => useRoom(room, asLamps));
  const run = (edit: (doc: Doc) => void) => act(() => edit(result.current));
  return {
    get current() {
      return result.current;
    },
    do: run,
    each: (key, edit) => {
      for (const { channelIndex } of lightsOf(result.current, key)) run((doc) => edit(doc, doc.config.hueChannels.find((light) => light.channelIndex === channelIndex)!));
    },
  };
}

/** What the stream is given: `to_channel_placements`, which sends a height only where one is known. */
const sentOf = (room: RoomMapConfig) =>
  new Map(
    room.hueChannels.map((light) => {
      const { x, y } = resolveHueChannelWorld(light, room.zones);
      return [light.lightKey!, [x, y, resolveHueChannelWorldZ(light, room.zones), light.zOrigin ? 1 : 0]] as const;
    }),
  );
const metresOf = (room: RoomMapConfig) => {
  const { widthMeters, depthMeters, heightMeters } = room.dimensions;
  return new Map(
    [...sentOf(room)].map(([key, [x, y, z]]) => {
      const at = hueToPlanMetres({ x: x!, y: y! }, widthMeters, depthMeters);
      return [key, [at.x, at.y, ((z! + 1) / 2) * heightMeters]] as const;
    }),
  );
};
const far = (a: readonly number[], b: readonly number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));

const tally = new Map<string, number>();
const count = (name: string, by = 1) => tally.set(name, (tally.get(name) ?? 0) + by);

const rooms = Array.from({ length: ROOMS }, (_, i) => drawRoom(i + 1));

/** The same sent and the same stored, but for a hair of rounding. */
function expectSame(name: string, seed: number, lamps: RoomMapConfig, records: RoomMapConfig) {
  const [a, b] = [sentOf(lamps), sentOf(records)];
  expect([...a.keys()], `${name}, room ${seed}`).toEqual([...b.keys()]);
  for (const [key, at] of a) expect(far(at, b.get(key)!), `${name}, room ${seed}, ${key}`).toBeLessThan(1e-9);
  expect(lamps.hueChannels.map((light) => light.zoneId ?? null), `${name}, room ${seed}`).toEqual(records.hueChannels.map((light) => light.zoneId ?? null));
  expect(lamps.zones.map((zone) => [...zone.channelIndices].sort((p, q) => p - q)), `${name}, room ${seed}`).toEqual(records.zones.map((zone) => [...zone.channelIndices].sort((p, q) => p - q)));
}

type Edit = (side: Side, d: Dice, drawn: Drawn) => void;
const size = (widen: number, deepen: number, heighten: number): Edit => (side, d) => {
  const { widthMeters, depthMeters, heightMeters } = side.current.config.dimensions;
  const by = (most: number) => (most === 0 ? 1 : d.between(1 / most, most));
  const typed = [1, 2].map(() => ({ widthMeters: widthMeters * by(widen), depthMeters: depthMeters * by(deepen), heightMeters: Math.max(heightMeters * by(heighten), 2.1) }));
  for (const to of typed) side.do((doc) => doc.sizes.typeSize(to));
};
const wall = (which: "left" | "right" | "top" | "bottom"): Edit => (side, d) => {
  const by = d.between(-0.8, 1.5);
  side.do((doc) => {
    const to = resizeRoomFromSide(doc.config.dimensions, doc.config.footprint, which, by);
    if (to) doc.sizes.landWall(to);
  });
};
const zoneEdit = (edit: (doc: Doc, d: Dice) => void): Edit => (side, d) => side.do((doc) => edit(doc, d));

/** Those that move no lamp. */
const STILL: Record<string, Edit> = {
  "a width by a number": size(1.6, 0, 0),
  "a depth by a number": size(0, 1.6, 0),
  "a height by a number": size(0, 0, 1.3),
  "all three by numbers": size(1.5, 1.5, 1.2),
  "the left wall pulled": wall("left"),
  "the right wall pulled": wall("right"),
  "the screen's wall pulled": wall("top"),
  "the back wall pulled": wall("bottom"),
  "another shape": zoneEdit((doc) => doc.apply((cfg) => reshaped(cfg, buildFootprint({ kind: "L", corner: "bottomRight", width: 1, depth: 1 }, cfg.dimensions)))),
  "a cube carried": zoneEdit((doc, d) => doc.zones.handleHueZoneCenterChange("cube-a", d.between(-0.6, 0.6), d.between(-0.6, 0.6), false, d.between(-0.5, 0.5))),
  "a cube at another size": zoneEdit((doc, d) => doc.zones.handleHueZoneResize("cube-a", { centerX: 0, centerY: 0, edge: d.between(0.6, 2.4) })),
  "a cube's height": zoneEdit((doc, d) => doc.zones.handleHueZoneUpdate("cube-b", { centerZ: d.between(-0.5, 0.5) })),
  "a cube renamed": zoneEdit((doc) => doc.zones.handleRenameHueZone("cube-a", "Sofa")),
  "a cube added": zoneEdit((doc) => doc.zones.handleAddHueZone()),
  "a cube deleted": zoneEdit((doc) => doc.zones.handleDeleteHueZone("cube-a")),
  "both cubes deleted": (side) => {
    side.do((doc) => doc.zones.handleDeleteHueZone("cube-a"));
    side.do((doc) => doc.zones.handleDeleteHueZone("cube-b"));
  },
  "every lamp out of its cube": (side, _d, { lamps }) => {
    for (const { key } of lamps) side.each(key, (doc, light) => void doc.zones.handleAssignChannelToZone(light.channelIndex, null));
  },
  "a cube carried, then a width, then the cube deleted": (side, d, drawn) => {
    STILL["a cube carried"]!(side, d, drawn);
    STILL["a width by a number"]!(side, d, drawn);
    STILL["a cube deleted"]!(side, d, drawn);
  },
  "names, locks, looks and facings": (side, _d, { lamps }) => {
    for (const { key } of lamps) {
      side.each(key, (doc, light) => doc.apply((cfg) => ROOM_OBJECT_KINDS.hue.rename(cfg, { kind: "hue", channelIndex: light.channelIndex }, key, ctx)));
      side.each(key, (doc, light) => doc.apply({ hueChannels: doc.config.hueChannels.map((one) => (one === light ? { ...one, locked: true, fixture: "tube", facing: 45 } : one)) }));
    }
  },
  "furniture edited": zoneEdit((doc) => doc.apply({ furniture: [] })),
};

describe("an edit that moves no lamp", () => {
  it("draws lamps of every kind", () => {
    for (const { room, lamps } of rooms) {
      // The build keeps these cubes as they are: nothing below is its repair of them.
      expect(cubeZones(room)).toBe(room);
      expect(inLamps(room).hueChannels).toHaveLength(lamps.length);
      for (const { held, zones } of lamps) if (zones > 1) count(`${held} in a cube`);
    }
  });

  it.each(Object.entries(STILL))("sends what it sent when each channel was a light: %s", (name, edit) => {
    rooms.forEach((drawn, i) => {
      const [lamps, records] = [open(drawn.room, true), open(drawn.room, false)];
      edit(lamps, dice(i + 900), drawn);
      edit(records, dice(i + 900), drawn);
      expectSame(name, i + 1, lamps.current.stored, records.current.stored);
      count("still edits compared");
      cleanup();
    });
  });

  it("goes to another room and back, and into a template, with every channel in its place", () => {
    rooms.forEach(({ room }, i) => {
      const other = { ...drawRoom(i + 5000).room, hueChannels: room.hueChannels.map((light) => ({ ...light, x: 0.1, y: 0.1, z: 0, zoneId: undefined, zoneRelativePosition: undefined })), zones: [] };
      const id = () => "strip";
      const away = reconcileRoomSwitch(room, other, [], id);
      const back = reconcileRoomSwitch(open(away, true).current.stored, room, [], id);
      expectSame("back in the room", i + 1, open(back, true).current.stored, room);
      const laid = applyRoomTemplate(room, { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 4.4, depthMeters: 3.8, heightMeters: 2.6 } });
      expect(open(laid, true).current.stored).toBe(laid);
      count("still edits compared", 2);
      cleanup();
    });
  });
});

/** Those that move one: which, and by how much each of its zones goes if nothing stops them, in metres. */
type Move = (doc: Doc, light: HueChannelPlacement, d: Dice) => void;
const spotIn = ({ config: { dimensions } }: Doc, d: Dice, past = 0) => [d.between(-past, dimensions.widthMeters + past), d.between(-past, dimensions.depthMeters + past)] as const;
const ref = (light: HueChannelPlacement) => ({ kind: "hue", channelIndex: light.channelIndex }) as const;
const MOVES: Record<string, Move> = {
  "carried": (doc, light, d) => {
    const [x, y] = spotIn(doc, d, 0.5);
    doc.apply((cfg) => landCarried(cfg, hueChannelObjectId(light.channelIndex), x, y, 0, ctx) ?? {});
  },
  "carried and raised": (doc, light, d) => {
    const [x, y] = spotIn(doc, d);
    const rise = d.between(-1, 1);
    doc.apply((cfg) => landCarried(cfg, hueChannelObjectId(light.channelIndex), x, y, 0, ctx, { rise, centreY: 1 }) ?? {});
  },
  "carried onto a line": (doc, light, d) => {
    const id = hueChannelObjectId(light.channelIndex);
    const [sx, sy] = spotIn(doc, d);
    const { snapX, snapY } = computeSnap({ id, x: sx, y: sy, w: 0, h: 0 }, getObjectRects(doc.config, id), 0.5);
    const [x, y] = [snapX ?? sx, snapY ?? sy];
    doc.apply((cfg) => landCarried(cfg, id, x, y, 0, ctx) ?? {});
  },
  "put by a number": (doc, light, d) => {
    const [x, y] = [d.between(-1, 1), d.between(-1, 1)];
    doc.apply((cfg) => ROOM_OBJECT_KINDS.hue.moveTo(cfg, ref(light), x, y, ctx) ?? {});
  },
  "stepped by a key": (doc, light, d) => {
    const step = { x: d.pick([-1, 0, 1] as const), y: d.pick([-1, 1] as const), coarse: false };
    doc.apply((cfg, base) => ROOM_OBJECT_KINDS.hue.nudge(cfg, ref(light), step, ctx, base));
  },
  "raised": (doc, light, d) => {
    const z = d.between(-1, 1);
    doc.apply((cfg) => ({ hueChannels: cfg.hueChannels.map((one) => (one.channelIndex === light.channelIndex ? setHueChannelWorldZ(one, cfg.zones, z) : one)) }));
  },
  "stepped in a group": (doc, light, d) => {
    const [dx, dy] = [d.between(-1, 1), d.between(-1, 1)];
    doc.apply((cfg) => moveGroup(cfg, new Set([hueChannelObjectId(light.channelIndex)]), AREA, dx, dy));
  },
  "joined to a cube": (doc, light, d) => void doc.zones.handleAssignChannelToZone(light.channelIndex, d.pick(["cube-a", "cube-b"])),
  "put in the place of a house lamp": (doc, light) => doc.apply(driveDecorWithHue(doc.config, "house", light) ?? {}),
};
const EPS = 1e-6;

function expectHeld(name: string, seed: number, before: RoomMapConfig, after: RoomMapConfig, key: string) {
  const { widthMeters, depthMeters, heightMeters } = after.dimensions;
  for (const [segment, [x, y, z]] of metresOf(after)) {
    const what = `${name}, room ${seed}, ${segment}`;
    expect(x! > -EPS && x! < widthMeters + EPS && y! > -EPS && y! < depthMeters + EPS && z! > -EPS && z! < heightMeters + EPS, what).toBe(true);
    const [was, is] = [before, after].map((room) => room.hueChannels.find((light) => light.lightKey === segment)!);
    if (lampOf(is!) !== key) expect(is, what).toBe(was);
  }
}

describe("an edit that moves a lamp", () => {
  it.each(Object.entries(MOVES))("takes each of its zones as far as the others: %s", (name, move) => {
    rooms.forEach(({ room, lamps }, i) => {
      for (const { key } of lamps) {
        const side = open(room, true);
        side.do((doc) => move(doc, lightsOf(doc, key)[0]!, dice(i + 77)));
        const after = side.current.stored;
        expectHeld(name, i + 1, room, after, key);
        const [was, is] = [metresOf(room), metresOf(after)];
        const steps = [...is].filter(([segment]) => segment.startsWith(key)).map(([segment, to]) => to.map((v, axis) => v - was.get(segment)![axis]!));
        for (const step of steps) expect(far(step, steps[0]!), `${name}, room ${i + 1}, ${key}`).toBeLessThan(EPS);
        // One that was in a cube is in it still, whole or in part, unless it was sent to another.
        if (!name.startsWith("joined") && !name.startsWith("put in the place")) {
          for (const light of after.hueChannels.filter((one) => lampOf(one) === key)) {
            expect(light.zoneId ?? null).toBe(room.hueChannels.find((one) => one.lightKey === light.lightKey)!.zoneId ?? null);
            const rel = light.zoneRelativePosition;
            if (rel) expect(Math.max(Math.abs(rel.x), Math.abs(rel.y), Math.abs(rel.z)), `${name}, room ${i + 1}, ${light.lightKey}`).toBeLessThan(1 + EPS);
          }
        }
        count("lamps moved");
        act(() => side.current.undo());
        expect(JSON.stringify(side.current.stored)).toBe(JSON.stringify(room));
        cleanup();
      }
    });
  });

  it("sends what its channels stepped together sent, wherever none of them meets a wall or the edge of a cube", () => {
    rooms.forEach(({ room, lamps }, i) => {
      for (const { key } of lamps) {
        const d = dice(i + 31);
        const [dx, dy] = [d.between(-0.4, 0.4), d.between(-0.4, 0.4)].map((v) => Math.round(v * 1000) / 1000) as [number, number];
        const [lampSide, recordSide] = [open(room, true), open(room, false)];
        for (const side of [lampSide, recordSide]) {
          side.do((doc) => doc.apply((cfg) => moveGroup(cfg, new Set(lightsOf(doc, key).map((light) => hueChannelObjectId(light.channelIndex))), AREA, dx, dy)));
        }
        const [was, records] = [metresOf(room), metresOf(recordSide.current.stored)];
        const free = [...records].filter(([segment]) => segment.startsWith(key)).every(([segment, to]) => far(to, [was.get(segment)![0]! + dx, was.get(segment)![1]! + dy, was.get(segment)![2]!]) < 1e-9);
        if (free) {
          expectSame("stepped freely", i + 1, lampSide.current.stored, recordSide.current.stored);
          count("free steps compared");
        } else count("steps stopped");
        cleanup();
      }
    });
  });

  it("goes round the middle with all its zones when it is turned, by itself and in a group", () => {
    rooms.forEach(({ room, lamps }, i) => {
      for (const { key } of lamps) {
        const degrees = dice(i + 5).between(10, 170);
        for (const how of ["alone", "group"] as const) {
          const side = open(room, true);
          side.do((doc) => {
            const light = lightsOf(doc, key)[0]!;
            const members = new Set([hueChannelObjectId(light.channelIndex)]);
            doc.apply((cfg) => (how === "alone" ? ROOM_OBJECT_KINDS.hue.rotateBy(cfg, ref(light), degrees, ctx) : (turnGroup(cfg, members, members, AREA, degrees) ?? {})));
          });
          const after = side.current.stored;
          expectHeld("turned", i + 1, room, after, key);
          const [was, is] = [metresOf(room), metresOf(after)];
          const own = [...is.keys()].filter((segment) => segment.startsWith(key));
          const apart = (spots: typeof was) => own.map((segment) => spots.get(segment)!.map((v, axis) => v - own.reduce((sum, one) => sum + spots.get(one)![axis]!, 0) / own.length));
          const [from, to] = [apart(was), apart(is)];
          const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
          const wide = Math.max(...from.map(([x, y]) => Math.hypot(x!, y!)));
          const stayed = far(from.flat(), to.flat()) < EPS;
          if (!stayed) from.forEach(([x, y, z], n) => expect(far(to[n]!, [x! * c - y! * s, x! * s + y! * c, z!]), `turned ${how}, room ${i + 1}, ${key}`).toBeLessThan(EPS));
          else if (wide > 0.1 && how === "alone") count("turns with no room for them");
          count("lamps turned");
          cleanup();
        }
      }
    });
  });
});

it("has compared enough of each kind", () => {
  // By the dice above: fewer means that the rooms are drawn without what they are here for.
  for (const held of ["wholly", "partly", "not"]) expect(tally.get(`${held} in a cube`)).toBeGreaterThan(150);
  expect(tally.get("free steps compared")).toBeGreaterThan(600);
  expect(tally.get("steps stopped")).toBeGreaterThan(50);
  expect(tally.get("still edits compared")).toBe(ROOMS * (Object.keys(STILL).length + 2));
  expect(tally.get("lamps moved")).toBe(ROOMS * 5 * Object.keys(MOVES).length);
  expect(tally.has("turns with no room for them")).toBe(false);
});
