import { beforeAll, describe, expect, it, vi } from "vitest";

import { initI18n } from "@/features/i18n/i18n";
import { boxInside } from "@/features/room-map/model/insideWalls";
import { hueToPlanMetres, resolveHueChannelWorld, resolveHueChannelWorldZ } from "@/features/room-map/model/hueChannelPosition";
import { cubesOf, inLamps, looseSpots } from "@/features/room-map/model/hueLamps";
import { lightInside } from "@/features/room-map/model/innerStop";
import { insideRoom, outsideOutline } from "@/features/room-map/model/roomFootprint";
import type { Box } from "@/features/room-map/model/roomGroups";
import { withCubeEdge } from "@/features/room-map/model/zoneCube";
import { DEFAULT_ROOM_MAP, type HueChannelPlacement, resolveRoomFootprint, type RoomCorner, type RoomMapConfig, type RoomStructure } from "@/shared/contracts/roomMap";
import { clamp } from "@/shared/lib/math";
import { file, put } from "@/test/storedFile";

import { answerCall } from "../answerCall";
import { catalogue } from "../model/catalogue";
import { CHANGE_NAMES } from "../model/changes";
import { roomAfter, boxesOf } from "../model/hands";
import { lampId } from "../model/things";
import type { CalledRoom, ChangedRoom } from "../model/wire";
import { __forgetLamps } from "../state/lightFacts";
import { ask, okOf, onFile, readRoom, seenOf } from "./asking";
import { AREA, LAMP_KEY, livingRoom, piece, stored, studyRoom } from "./fixtures/rooms";

/** Which lamps the area has, in the bridge's order of now; null for a bridge that is away. */
const bridge = vi.hoisted(() => {
  const state = { keys: null as string[] | null };
  const answer = async () => {
    if (!state.keys) throw new Error("no bridge here");
    return { status: { code: "HUE_AREA_CHANNELS_OK", message: "", details: null }, areaId: "", channels: state.keys.map((lightKey, index) => ({ index, channelId: index, lightKey, lightIds: [], positionX: (index % 10) / 10, positionY: 0, positionZ: 0 })) };
  };
  return Object.assign(state, { answer });
});
vi.mock("@/features/persistence/shellStore", async () => ({ shellStore: (await import("@/test/storedFile")).shellStore }));
vi.mock("@/features/hue/hueOnboardingApi", async (load) => ({ ...(await load<object>()), getHueAreaChannels: bridge.answer }));

const ROOMS = 60;
const CALLS = 8;

/** The lamps of the area by the keys of their zones. Those with a `:` have several. */
const LONG = { strip: 5, tube: 3, signe: 3 } as const;
type LongLamp = keyof typeof LONG;
const keysOf = (lamp: LongLamp) => Array.from({ length: LONG[lamp] }, (_, i) => `${lamp}:${i}`);
const LAMPS = [[LAMP_KEY], ["service-2#0"], ["service-3#0"], ["service-4#0"], ...(Object.keys(LONG) as LongLamp[]).map(keysOf)];

/** The same numbers in every run, so what fails can be run again by its number. */
function dice(seed: number) {
  let a = (seed * 0x9e3779b1) >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (from: number, to: number) => Math.round((from + next() * (to - from)) * 1000) / 1000;
  const one = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]!;
  const maybe = <T>(value: () => T, chance = 0.5): T | undefined => (next() < chance ? value() : undefined);
  return { next, between, one, maybe };
}
type Dice = ReturnType<typeof dice>;

const all = catalogue();
const KINDS = all.kinds.map(({ kind }) => kind);

/** The long lamps of a room: lying, standing or with a zone carried off by itself, in a zone of the room, partly in it or in
 *  none, some locked by one of theirs, some whose height nobody knows, and some set aside with a lamp that left. */
function withLongLamps(room: RoomMapConfig, { between, next, one }: Dice): RoomMapConfig {
  const { dimensions } = room;
  const [cx, cy, cz] = [between(-0.5, 0.5), between(-0.5, 0.5), between(-0.4, 0.4)];
  const cube = withCubeEdge({ id: "cube", name: "Sofa", entertainmentAreaId: AREA, centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.1, scaleY: 0.1, scaleZ: 0.1, channelIndices: [] }, between(0.8, 1.6), dimensions, { x: cx, y: cy, z: cz });
  const [hueChannels, hueLightsAside] = [[...room.hueChannels], [] as HueChannelPlacement[]];
  for (const lamp of Object.keys(LONG) as LongLamp[]) {
    if (next() < 0.25) continue;
    const [x, y, z, way, long] = [between(-0.6, 0.6), between(-0.6, 0.6), between(-0.5, 0.5), between(0, 6.28), between(0.1, 1.8)];
    const [isTorn, isUp, isBound, isAside] = [next() < 0.25, next() < 0.25, next() < 0.6, next() < 0.15];
    const isKnown = next() < 0.7;
    const isPlaceholder = !isKnown && (!isBound || next() < 0.3);
    const [locked, about] = [next() < 0.12 ? one(keysOf(lamp)) : null, isBound ? { x: cube.centerX, y: cube.centerY, z: cube.centerZ } : { x, y, z }];
    keysOf(lamp).forEach((lightKey, i) => {
      const t = i / (LONG[lamp] - 1) - 0.5;
      const step = isTorn && i === 1 ? [between(-0.6, 0.6), between(-0.6, 0.6), 0] : isUp ? [0, 0, (2 * t * Math.min(long, 1)) / dimensions.heightMeters] : [(2 * t * long * Math.cos(way)) / dimensions.widthMeters, (2 * t * long * Math.sin(way)) / dimensions.depthMeters, 0];
      const at = { x: clamp(about.x + step[0]!, -1, 1), y: clamp(about.y + step[1]!, -1, 1), z: isPlaceholder ? 0 : clamp(about.z + step[2]!, -1, 1) };
      const rel = { x: (at.x - cube.centerX) / cube.scaleX, y: (at.y - cube.centerY) / cube.scaleY, z: (at.z - cube.centerZ) / cube.scaleZ };
      const isIn = isBound && Object.values(rel).every((v) => Math.abs(v) <= 1);
      const list = isAside ? hueLightsAside : hueChannels;
      const channelIndex = isAside ? 40 + list.length : list.length;
      if (isIn && !isAside) cube.channelIndices.push(channelIndex);
      list.push({ channelIndex, channelId: channelIndex, lightKey, entertainmentAreaId: AREA, ...at, ...(isKnown && { zOrigin: "bridge" as const }), ...(isIn && { zoneId: cube.id, zoneRelativePosition: rel }), ...(lightKey === locked && { locked: true }) });
    });
  }
  return { ...room, hueChannels, zones: [cube], ...(hueLightsAside.length > 0 && { hueLightsAside }) };
}

/** A room as people have them, and some as only an older build or a hand in the file would leave them. */
function randomRoom(d: Dice): RoomMapConfig {
  const { between, one, maybe, next } = d;
  const base = one([livingRoom, studyRoom, DEFAULT_ROOM_MAP]);
  const [w, deep] = [between(2.5, 9), between(2.5, 8)];
  const [cutX, cutY] = [between(1, w - 0.5), between(1, deep - 0.5)];
  const footprint = maybe((): RoomCorner[] => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: cutY }, { x: cutX, y: cutY }, { x: cutX, y: deep }, { x: 0, y: deep }], 0.4);
  const plain = [
    piece({ id: "old", type: "storage", at: [1, 1], size: [0.8, 0.4] }),
    piece({ id: "table", type: "table", at: [between(0.8, 1.6), between(0.8, 1.6)], size: [1.2, 0.7], rotation: one([0, 90, 180, 37]) }),
    piece({ id: "pc", type: "other", variant: "computer", at: [1.2, 1.2], size: [0.22, 0.45], rotation: 180 }),
    piece({ id: "x".repeat(200), type: "plant", at: [1.5, 1.4], size: [0.5, 0.5], locked: next() < 0.5 }),
  ];
  const room: RoomMapConfig = {
    ...base,
    dimensions: { widthMeters: w, depthMeters: deep, heightMeters: between(1.6, 4) },
    ...(footprint ? { footprint } : { footprint: undefined }),
    furniture: [...base.furniture, ...plain.filter(() => next() < 0.5)],
    ...(next() < 0.2 && { imageLayers: undefined as never }),
  };
  return withLongLamps(room, d);
}

/** Things nobody should send. */
const junk = ({ one }: Dice) => one<unknown>([null, -1, 1e9, "", "screen", "p-1", [], {}, [0, 0], [1, 2, 3], Number.MAX_VALUE, "__proto__", true, "x".repeat(500), [[[]]], -0]);

const LAMPS_ONLY = ["lamp"];
const SIZE_ONLY = ["size"];
const ANY = [...CHANGE_NAMES, "put", "put", "set", "set", "set"];
function randomChange(d: Dice, ids: readonly string[], room: CalledRoom, of: readonly string[] = ANY): object {
  const { between, one, maybe, next } = d;
  const what = one(of);
  const wide = Math.max(...room.corners.map(([x]) => x));
  const deep = Math.max(...room.corners.map(([, y]) => y));
  const at = () => [between(-0.3, wide + 0.3), between(-0.3, deep + 0.3)];
  const id = () => one([...ids, "a", "screen", "nothing"]);
  const thing = {
    at: maybe(at, 0.8),
    size: maybe(() => [between(0.05, 3), between(0.05, 2), between(0.05, 2.5)], 0.4),
    turn: maybe(() => one([0, 90, 180, 270, 45, -30, 725.5])),
    colour: maybe(() => one(["oak", "sage", "black", "cream", "gold"]), 0.3),
    shape: maybe(() => one(["straight", "cornerLeft", "curved", "round", "21:9"]), 0.2),
    legs: maybe(() => one(["lift", "wood", "arm", "disc"]), 0.2),
    on: maybe(id, 0.2),
    under: maybe(id, 0.1),
    name: maybe(() => one(["Mine", "", "\u202ename\n"]), 0.2),
  };
  const from = between(-0.2, 3);
  const opening = { wall: one([0, 1, 2, 3, 4, 5, 9]), from, to: from + between(0.1, 2.5), bottom: maybe(() => between(-0.1, 1.5)), top: maybe(() => between(0.3, 3)), curtains: maybe(() => one(["open", "closed", "none"]), 0.2) };
  const change: Record<string, unknown> = { do: what };
  switch (what) {
    case "size": {
      // Some so narrow that a zone of the room cannot hold what it did.
      if (of === SIZE_ONLY && next() < 0.6) {
        const [w, h] = [between(6, 12), between(1, 1.3)];
        Object.assign(change, { corners: [[0, 0], [w, 0], [w, h], [0, h]], height: between(2, 3) });
        break;
      }
      const [w, h, x, y] = [between(0.5, 9), between(0.5, 9), between(0.5, 5), between(0.5, 5)];
      Object.assign(change, { corners: one([[[0, 0], [w, 0], [w, h], [0, h]], [[0, 0], [w, 0], [w, y], [x, y], [x, h], [0, h]], [[0, 0], [1, 1], [2, 0], [1, 4]]]), height: between(1, 9) });
      break;
    }
    case "finish":
      Object.assign(change, { floor: maybe(() => one([...all.floors, "lava"])), walls: maybe(() => one(all.walls)) });
      break;
    case "put": {
      const kind = one([...KINDS, ...all.openings, "chair"]);
      Object.assign(change, { kind, as: maybe(() => "a", 0.3) }, (all.openings as readonly string[]).includes(kind) ? opening : thing);
      break;
    }
    case "set": {
      const target = id();
      Object.assign(change, { id: target }, target.startsWith("o-") ? opening : thing);
      break;
    }
    case "take_out":
      Object.assign(change, { id: id() });
      break;
    case "screen":
      Object.assign(change, { kind: maybe(() => one(["tv", "monitor"])), inches: maybe(() => between(8, 160)), aspect: maybe(() => one(all.aspects), 0.3), held_by: maybe(() => one(["feet", "plate", "frame", "column", "disc", "arm"]), 0.3), at: maybe(at), turn: maybe(() => between(-200, 400), 0.4), on: maybe(id, 0.3), bottom: maybe(() => between(-0.2, 3), 0.3) });
      break;
    case "lamp":
      // One that a room has, put where it can be, or whatever comes.
      if (of === LAMPS_ONLY && next() < 0.7 && room.lamps.some((lamp) => lamp.light)) {
        const { light, looks } = one(room.lamps.filter((lamp) => lamp.light));
        Object.assign(change, { light, looks: one([looks, one(all.lamps)]), at: one([[between(0, wide), between(0, deep)], one(room.pieces.map((piece) => piece.at).concat([[0.5, 0.5]]))]), height: between(0, room.height), turn: maybe(() => between(0, 360)) });
        break;
      }
      Object.assign(change, { looks: one(all.lamps), at: at(), height: between(-0.2, 4), turn: maybe(() => between(0, 360)), light: maybe(() => one(["strip-a41", ...room.lamps.map((lamp) => lamp.light ?? "none")])), id: maybe(id, 0.3) });
      break;
    case "strip":
      Object.assign(change, { light: one(["strip-a41", "strip-c90", "none"]), points: maybe(() => Array.from({ length: Math.floor(between(1, 12)) }, () => [...at(), between(0, 3)])), behind: maybe(() => "screen", 0.4) });
      break;
  }
  if (next() < 0.03) change[one(Object.keys(change))] = junk(d);
  return JSON.parse(JSON.stringify(change)) as object;
}

const HAIR = 0.003;
/** Everything in the room is inside it, as the editor sees that; what was outside before nobody asked about. */
function outsideNow(was: RoomMapConfig, now: RoomMapConfig): string[] {
  const corners = resolveRoomFootprint(now);
  const less = ({ x0, x1, y0, y1 }: Box): Box => ({ x0: x0 + HAIR, x1: x1 - HAIR, y0: y0 + HAIR, y1: y1 - HAIR });
  const isIn = (one: Parameters<typeof boxesOf>[0], walls = corners) => boxesOf(one).every((box) => boxInside(less(box), walls));
  const before = new Map(was.furniture.map((one) => [one.id, isIn(one, resolveRoomFootprint(was))]));
  const structures = (now.structures ?? []).filter((one: RoomStructure) => one.kind === "light" && !insideRoom([one], now) && insideRoom([one], was));
  return [
    ...now.furniture.filter((one) => before.get(one.id) !== false && !isIn(one)).map(({ id }) => id),
    ...(now.tvAnchor && (!was.tvAnchor || isIn(was.tvAnchor, resolveRoomFootprint(was))) && !isIn(now.tvAnchor) ? ["screen"] : []),
    ...structures.map(({ id }) => id),
  ];
}

type Spot = readonly [number, number, number];
const recordOf = (room: RoomMapConfig, key: string) => room.hueChannels.find(({ lightKey }) => lightKey === key);
function spotOf(room: RoomMapConfig, key: string): Spot | null {
  const light = recordOf(room, key);
  if (!light) return null;
  const { widthMeters, depthMeters, heightMeters } = room.dimensions;
  const { x, y } = hueToPlanMetres(resolveHueChannelWorld(light, room.zones), widthMeters, depthMeters);
  return [x, y, ((resolveHueChannelWorldZ(light, room.zones) + 1) / 2) * heightMeters];
}
/** The Hue lamps that a new size left in a corner it cut off, though the room has a place for them. */
function cutOff(was: RoomMapConfig, now: RoomMapConfig): string[] {
  const corners = resolveRoomFootprint(now);
  for (const light of was.hueChannels) {
    const is = light.lightKey ? recordOf(now, light.lightKey) : undefined;
    if (light.zoneId && !light.zOrigin && is && !is.zoneId) count("let go of its zone at a height nobody knew");
  }
  return inLamps(now).hueChannels.flatMap((lamp) => {
    const loose = looseSpots(lamp, now);
    if (loose.some(({ x, y }) => outBy(x, y, corners) === 0 && [[HAIR, 0], [-HAIR, 0], [0, HAIR], [0, -HAIR]].some(([dx, dy]) => x + dx! > 0 && y + dy! > 0 && x + dx! < now.dimensions.widthMeters && y + dy! < now.dimensions.depthMeters && outsideOutline(x + dx!, y + dy!, corners)))) count("at an inner wall of a new size");
    // One that is partly in a zone of the room comes as far as that lets it.
    return cubesOf(lamp).length === 0 && loose.some(({ x, y }) => outBy(x, y, corners) > HAIR) && lightInside(lamp, now) ? [`${lamp.lightKey}`] : [];
  });
}
const far = (a: Spot, b: Spot) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** What a call did wrong to the long lamps: each is one thing in the answer, and stays as it is in itself. */
function lampsTorn(was: RoomMapConfig, now: RoomMapConfig, said: CalledRoom, named: ReadonlySet<string>, isSized: boolean): string[] {
  const corners = resolveRoomFootprint(now);
  return (Object.keys(LONG) as LongLamp[]).flatMap((lamp) => {
    const keys = keysOf(lamp);
    const [before, after] = [keys.map((key) => spotOf(was, key)), keys.map((key) => spotOf(now, key))];
    const id = lampId({ channelIndex: 0, channelId: 0, entertainmentAreaId: AREA, lightKey: keys[0]! });
    const there = after.filter((spot) => spot !== null);
    const wrong = said.lamps.filter((one) => one.id === id).length === (there.length > 0 ? 1 : 0) ? [] : [`${lamp} is not one`];
    if (there.length !== 0 && there.length !== keys.length) wrong.push(`${lamp} is there in part`);
    if (there.length < keys.length || before.includes(null)) return wrong;
    const [from, to] = [before as Spot[], after as Spot[]];
    const went = !isSized && Math.max(...from.map((spot, i) => far(spot, to[i]!))) > 1e-9;
    // Heights that nobody knows are not kept apart: with one that is known they go to that.
    const [a, b] = keys.every((key) => recordOf(was, key)!.zOrigin) ? [from, to] : [from, to].map((spots) => spots.map(([x, y]): Spot => [x, y, 0])) as [Spot[], Spot[]];
    if (!isSized && a.some((one, i) => a.some((other, j) => Math.abs(far(one, other) - far(b[i]!, b[j]!)) > 1e-6))) wrong.push(`${lamp} is torn`);
    if (went && !named.has(id)) wrong.push(`${lamp} went by itself`);
    if (went) count("long lamps moved");
    // A cube made smaller with its room lets go of the lights it cannot hold where they stand.
    if (!isSized && keys.some((key) => recordOf(was, key)!.zoneId !== recordOf(now, key)!.zoneId)) wrong.push(`${lamp} is in another zone`);
    if (went && keys.some((key) => recordOf(was, key)!.locked)) wrong.push(`${lamp} was locked`);
    const isFree = keys.every((key) => !recordOf(now, key)!.zoneId);
    if (went && isFree && to.some(([x, y]) => outBy(x, y, corners) > HAIR)) wrong.push(`${lamp} is past a wall`);
    return wrong;
  });
}
/** How deep a place is in the wall, by the shortest way out along an axis. */
function outBy(x: number, y: number, corners: readonly RoomCorner[]): number {
  if (!outsideOutline(x, y, corners)) return 0;
  const steps = Array.from({ length: 21 }, (_, i) => i * 0.0005);
  return steps.find((by) => [[by, 0], [-by, 0], [0, by], [0, -by]].some(([dx, dy]) => !outsideOutline(x + dx!, y + dy!, corners))) ?? 1;
}
const tally = new Map<string, number>();
const count = (what: string) => tally.set(what, (tally.get(what) ?? 0) + 1);

const numbersIn = (value: unknown): number[] => (typeof value === "number" ? [value] : typeof value === "object" && value !== null ? Object.values(value).flatMap(numbersIn) : []);

describe("any call in any room", () => {
  beforeAll(() => initI18n("en"));

  it.each(Array.from({ length: ROOMS }, (_, i) => i + 1))("answers, does what its trial said, and leaves a room the editor can read: %i", async (seed) => {
    const errors = vi.spyOn(console, "error").mockImplementation((...said) => void process.stderr.write(`${said.join(" ")}\n`));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const d = dice(seed);
    put({ ...stored(), lastHueAreaId: AREA, roomMap: randomRoom(d) });
    for (let i = 0; i < CALLS; i++) {
      if (d.next() < 0.5) {
        bridge.keys = d.next() < 0.3 ? null : LAMPS.filter(() => d.next() < 0.8).flat().sort(() => d.next() - 0.5);
        __forgetLamps();
      }
      const room = await readRoom();
      const ids = [...room.openings, ...room.pieces, ...room.screens, ...room.lamps, ...room.strips].map(({ id }) => id);
      const kind = d.next();
      const of = kind < 0.35 ? LAMPS_ONLY : kind < 0.5 ? SIZE_ONLY : ANY;
      const changes = Array.from({ length: 1 + Math.floor(d.next() * 3) }, () => randomChange(d, ids, room, of));
      const said = JSON.stringify(changes);
      const { seen } = room;
      const [was, writes] = [onFile(), file.writes];
      const trial = await ask<ChangedRoom>("change", { room: "room-1", seen, trial: true, changes });
      expect([file.writes, onFile()], said).toEqual([writes, was]);
      const done = await ask<ChangedRoom>("change", { room: "room-1", seen, trial: false, changes });
      expect(done, said).toEqual(trial);
      expect(done.no?.code, said).not.toBe("failed");
      if (done.no) {
        expect(onFile(), said).toEqual(was);
        continue;
      }
      // What was answered is what is on file, and what a read says a moment later.
      expect(await readRoom(), said).toEqual(okOf(done).room);
      expect(numbersIn(done.ok).every(Number.isFinite), said).toBe(true);
      expect(outsideNow(was, onFile()), said).toEqual([]);
      expect(roomAfter(onFile(), {}), said).toEqual(onFile());
      const named = new Set(changes.flatMap((one) => Object.values(one).filter((value) => typeof value === "string")));
      const isSized = changes.some((one) => (one as { do: unknown }).do === "size");
      if (isSized) expect(cutOff(was, onFile()), said).toEqual([]);
      expect(lampsTorn(was, onFile(), okOf(done).room, named, isSized), said).toEqual([]);
      // One that changed nothing leaves the change before it the last.
      if (okOf(done).room.seen === seen || d.next() < 0.7) continue;
      const undone = await ask("list", { do: "undo", room: "room-1", trial: true });
      expect(await ask("list", { do: "undo", room: "room-1" }), said).toEqual(undone);
      // A strip that an older build left beside its screen is behind it from the first write on: read alike, stored other.
      const now = await readRoom();
      expect(now, said).toEqual({ ...room, seen: now.seen });
    }
    expect(errors).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("has moved the lamps enough", () => {
    expect(tally.get("long lamps moved")).toBeGreaterThan(ROOMS / 2);
    expect(tally.get("let go of its zone at a height nobody knew")).toBeGreaterThan(0);
    expect(tally.get("at an inner wall of a new size")).toBeGreaterThan(0);
  });
});

/** The same with something else in one place of it, or in two. */
function spoiled(value: unknown, d: Dice): unknown {
  if (d.next() < 0.12 || typeof value !== "object" || value === null) return d.next() < 0.3 ? junk(d) : value;
  if (Array.isArray(value)) return value.map((one) => spoiled(one, d));
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [d.next() < 0.02 ? "constructor" : key, spoiled(one, d)]));
}

describe("whatever comes in", () => {
  beforeAll(() => initI18n("en"));

  it("is answered or is no call, and never thrown past", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation((...said) => void process.stderr.write(`${said.join(" ")}\n`));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const d = dice(7);
    put(stored());
    const room = await readRoom();
    const refused = new Set<string>();
    for (let i = 0; i < 1500; i++) {
      if (i % 50 === 0) put(stored());
      const seen = seenOf();
      const asked = [
        { call: "change", with: { room: "room-1", seen, trial: d.next() < 0.5, changes: [randomChange(d, ["p-1", "o-1", "screen"], room), randomChange(d, ["p-2", "p-3"], room)] } },
        { call: "change", with: { room: "new", once: `the-room-number-${i}`, name: "Mine", trial: d.next() < 0.7, changes: [randomChange(d, ["a"], room)] } },
        { call: "list", with: { do: d.one(["open", "copy", "rename", "set_aside", "put_back"]), room: d.one(["room-1", "room-2", "room-5"]), once: `the-copy-number-${i}`, name: "Mine", seen, trial: d.next() < 0.5 } },
        { call: "room", with: { room: "room-2" } },
      ];
      const text = JSON.stringify(spoiled({ type: "ask", id: i, ...d.one(asked) }, d));
      const said = await answerCall(text);
      if (said === null) continue;
      const answer = JSON.parse(said) as { type: string; id: number; ok?: unknown; no?: { code: string } };
      expect((answer.ok === undefined) !== (answer.no === undefined), text).toBe(true);
      expect(answer.no?.code, text).not.toBe("failed");
      if (answer.no) refused.add(answer.no.code);
    }
    expect([...refused]).toEqual(expect.arrayContaining(["not_understood", "not_found", "does_not_fit", "changed", "unknown_call"]));
    expect(errors).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
