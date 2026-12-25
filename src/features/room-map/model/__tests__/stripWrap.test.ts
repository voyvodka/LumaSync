// A strip round a pole: how it climbs, what it is wound round, and what the room and an older build do to it.
import { describe, expect, it } from "vitest";

import { type ColumnStructure, DEFAULT_ROOM_MAP, resolveStripCorners, resolveStripWrap, type RoomMapConfig, stripCentre, stripRunLength, translateStrip, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { initialRoomMapState, roomMapReducer, type RoomMapPatch, type RoomMapState } from "../../state/roomMapReducer";
import { backlightOf, placedByHand } from "../backlight";
import { landCarried } from "../carryLanding";
import { carryGroup, groupStep, moveGroup } from "../groupMove";
import { liesAsConnected, liesAsHeld } from "../newStripPlace";
import { furnitureObjectId, usbStripObjectId } from "../objectId";
import { keepStripInside, roomBoxOf, stripExtent } from "../pieceGeometry";
import { insideRoom } from "../roomFootprint";
import { reconcileRoomSwitch } from "../roomLayouts";
import { mergeEditorSave } from "../roomMapMerge";
import { ROOM_OBJECT_KINDS } from "../roomObjectKinds";
import { applyRoomTemplate } from "../roomTemplate";
import { sizedContents } from "../sizedRoom";
import { stripAround } from "../stripAround";
import { addStripCorner } from "../stripCorners";
import { refitRetapedStrip, stripFitOffer } from "../stripFit";
import { stripTapeGap } from "../stripPath";
import { stickStripToWall } from "../stripWall";
import { climbedTo, outlinePoints, poleOutline, stripCoil, unwound, wayRound, wound, woundAt } from "../stripWrap";
import * as before from "./fixtures/stripsBeforeWrap";

/** 3 m of tape, five times round a pole of 10 cm. */
const pole: UsbStripPlacement = { stripId: "p", portName: "COM3", startX: 2, startY: 1.5, endX: 2, endY: 1.5, ledCount: 180, ledsPerMeter: 60, wrap: { diameterMeters: 0.1, turns: 5 } };
const straight: UsbStripPlacement = { stripId: "p", portName: "COM3", startX: 0.5, startY: 2, endX: 3.5, endY: 2, ledCount: 180, ledsPerMeter: 60 };
const column = (over: Partial<ColumnStructure> = {}): ColumnStructure => ({ id: "c", kind: "column", x: 3, y: 2, width: 0.4, depth: 0.3, ...over });
const room = (over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.8 }, tvAnchor: undefined, usbStrips: [pole], ...over });
const ref = { kind: "usb", stripId: "p" } as const;
const ctx = { hueAreaId: null };
const own = (patch: Partial<RoomMapConfig> | null) => patch!.usbStrips!.find((s) => s.stripId === "p")!;
const middle = (strip: UsbStripPlacement) => [strip.startX, strip.startY];
const load = (config: RoomMapConfig): RoomMapState => roomMapReducer(initialRoomMapState(), { type: "hydrate", roomId: "here", config });
const edit = (state: RoomMapState, patch: RoomMapPatch) => roomMapReducer(state, { type: "apply", patch });
const stored = (strip: UsbStripPlacement) => JSON.parse(JSON.stringify(strip)) as UsbStripPlacement;

describe("the climb", () => {
  it("follows from the tape's length and its turns", () => {
    expect(stripCoil(room(), pole)).toMatchObject({ turns: 5, climb: expect.closeTo(2.556, 3), taped: 3, over: 0 });
    const eight = stripCoil(room(), { ...pole, wrap: { diameterMeters: 0.1, turns: 8 } })!;
    expect(eight.climb).toBeCloseTo(1.638, 3);
    expect(Math.hypot(eight.climb, 8 * Math.PI * 0.1)).toBeCloseTo(3, 9);
  });

  it("holds the turns below what the tape goes round, and above what the ceiling allows", () => {
    const { min, max } = stripCoil(room(), pole)!.turnsRange;
    // 3 m is 9.5 times round 31 cm; at 3.5 it would climb 2.79 of the 2.78 m there are.
    expect(max).toBe(9.5);
    expect(min).toBe(3.6);
    const at = (turns: number) => stripCoil(room(), { ...pole, wrap: { diameterMeters: 0.1, turns } })!;
    // Neither a coil closed on itself nor one through the ceiling: a pick of its own, the number kept.
    for (const turns of [30, 1]) expect(at(turns)).toMatchObject({ turns: 8, climb: expect.closeTo(1.638, 3) });
    expect(at(max).climb).toBeGreaterThan(0.1);
    expect(at(min).start + at(min).climb).toBeLessThanOrEqual(2.8);
  });

  it("starts over the skirting, and lower where the tape would end over the ceiling", () => {
    expect(stripCoil(room(), pole)!.start).toBe(0.08);
    expect(stripCoil(room(), { ...pole, mountHeightMeters: 0 })!.start).toBeCloseTo(0.006, 6);
    const high = stripCoil(room(), { ...pole, mountHeightMeters: 1.5 })!;
    expect(high.start + high.climb).toBeCloseTo(2.788, 2);
    expect(high.startRange).toEqual({ min: 0.006, max: expect.closeTo(0.232, 3) });
  });

  it("follows from the length kept with the pole where no density says one", () => {
    const loose = (lengthMeters?: number) => stripCoil(room(), { ...pole, ledsPerMeter: null, wrap: { diameterMeters: 0.1, turns: 5, lengthMeters } })!;
    expect(loose(3)).toEqual(stripCoil(room(), pole));
    // Nothing says how long it is: as high as such a lamp goes.
    expect(loose()).toMatchObject({ turns: 5, climb: expect.closeTo(1.5, 9), over: 0 });
  });

  it("is set by the length such a strip is given, its turns as drawn", () => {
    const loose = { ...pole, ledsPerMeter: null, wrap: { diameterMeters: 0.1, turns: 5, lengthMeters: 3 } };
    for (const to of [0.1, 1.2, 2.78]) {
      const next = stripCoil(room(), { ...loose, wrap: { ...loose.wrap, ...climbedTo(stripCoil(room(), loose)!, to) } })!;
      expect(next.climb).toBeCloseTo(to, 3);
      expect(next.turns).toBe(5);
    }
  });

  it("says what is over of a tape no number of turns takes up", () => {
    const long = stripCoil(room(), { ...pole, ledCount: 1000, ledsPerMeter: 20, wrap: { diameterMeters: 0.05, turns: 400 } })!;
    expect(long.climb).toBeCloseTo(2.782, 3);
    expect(long.over).toBeGreaterThan(10);
    expect(long.taped + long.over).toBeCloseTo(50, 6);
  });

  it("stays a number for a tape shorter than once round", () => {
    const short = stripCoil(room(), { ...pole, ledCount: 6, wrap: { diameterMeters: 0.3, turns: 3 } })!;
    expect(short.turns).toBeGreaterThan(0);
    expect(short.turns).toBeLessThan(0.11);
    expect(Math.hypot(short.climb, short.turns * Math.PI * 0.3)).toBeCloseTo(0.1, 6);
    expect(short.turnsRange.max).toBeGreaterThanOrEqual(short.turnsRange.min);
  });

  it("reads a pole it cannot use as none", () => {
    for (const wrap of [null, undefined, 3, "x", {}, { diameterMeters: 0, turns: 5 }, { diameterMeters: 0.1, turns: Number.NaN }]) {
      expect(resolveStripWrap({ wrap } as unknown as UsbStripPlacement)).toBeNull();
    }
  });
});

describe("the room's columns", () => {
  const square = column();
  const round = column({ shape: "round", width: 0.36, depth: 0.36 });

  it("are what a strip put down in one is wound round, in their size and shape", () => {
    const on = (c: ColumnStructure, at = { x: 3.1, y: 1.95 }) => stripCoil(room({ structures: [c] }), { ...pole, startX: at.x, startY: at.y })!;
    expect(on(square).pole).toEqual({ x: 3, y: 2, width: 0.4, depth: 0.3, rotation: 0, round: false, column: "c" });
    expect(wayRound(on(square).pole)).toBeCloseTo(1.4, 9);
    expect(wayRound(on(round).pole)).toBeCloseTo(Math.PI * 0.36, 9);
    // Five turns are more than 3 m goes round it: as many as leave the turns apart.
    expect(on(square)).toMatchObject({ turns: 2, climb: expect.closeTo(Math.sqrt(9 - 2.8 ** 2), 6) });
    // Beside it, or in the corner of a round one's box, it is on its own pole.
    expect(on(square, { x: 3.21, y: 2 }).pole.column).toBeNull();
    expect(on(round, { x: 3.17, y: 2.17 }).pole.column).toBeNull();
    expect(on(column({ rotation: 90 }), { x: 3, y: 2.19 }).pole).toMatchObject({ column: "c", rotation: 90 });
  });

  it("have their outline walked once round, out of the face", () => {
    const pts = outlinePoints({ x: 0, y: 0, width: 0.4, depth: 0.3, rotation: 0, round: false, column: "c" }, 0.002);
    expect(pts[0]).toMatchObject({ x: 0, y: 0.152, nx: 0, ny: 1, share: 0 });
    for (const p of pts) expect(Math.hypot(Math.max(0, Math.abs(p.x) - 0.2), Math.max(0, Math.abs(p.y) - 0.15))).toBeCloseTo(0.002, 9);
    const ring = outlinePoints(poleOutline(room(), pole)!);
    for (const p of ring) expect(Math.hypot(p.x - 2, p.y - 1.5)).toBeCloseTo(0.05, 9);
    expect(ring.every((p, i) => i === 0 || p.share > ring[i - 1]!.share)).toBe(true);
  });

  it("take the strip in their middle when it is dropped or stepped into them, and let go of it in one step", () => {
    const at = room({ structures: [square], usbStrips: [{ ...pole, startX: 2.6, endX: 2.6, startY: 2.05, endY: 2.05 }] });
    expect(middle(own(landCarried(at, usbStripObjectId("p"), 3.15, 2.1, 0, ctx)))).toEqual([3, 2]);
    expect(middle(own(ROOM_OBJECT_KINDS.usb.moveTo(at, ref, 2.85, 1.9)))).toEqual([3, 2]);
    const right = { x: 1, y: 0, coarse: false } as const;
    const once = { ...at, ...ROOM_OBJECT_KINDS.usb.nudge(at, ref, right) };
    expect(middle(own(once))).toEqual([2.7, 2.05]);
    const on = { ...at, ...ROOM_OBJECT_KINDS.usb.nudge(once, ref, right) };
    expect(middle(own(on))).toEqual([3, 2]);
    // Clear of it on the far side: a step that left it in the column would have shown nothing.
    const off = { ...at, ...ROOM_OBJECT_KINDS.usb.nudge(on, ref, right) };
    expect(middle(own(off))).toEqual([3.3, 2]);
    expect(poleOutline(off, own(off))!.column).toBeNull();
    expect(own(off)).toMatchObject({ endX: 3.3, endY: 2 });
  });

  it("let go of one that a group takes along, in the group's first step", () => {
    const plant = { id: "f", type: "plant" as const, x: 0.5, y: 0.5, width: 0.4, height: 0.4 };
    const at = room({ structures: [square], furniture: [plant], usbStrips: [{ ...pole, startX: 3, endX: 3, startY: 2, endY: 2 }] });
    const members = new Set([usbStripObjectId("p"), furnitureObjectId("f")]);
    const off = { ...at, ...moveGroup(at, members, null, 0.1, 0) };
    expect(off.furniture[0]!.x).toBe(0.6);
    expect(middle(own(off))).toEqual([3.3, 2]);
    expect(poleOutline(off, own(off))!.column).toBeNull();
    // And takes one it is stepped into to its middle.
    const on = { ...off, ...moveGroup(off, members, null, -0.2, 0) };
    expect(middle(own(on))).toEqual([3, 2]);
  });

  it("carry it along when the room is given another size", () => {
    const corner = column({ x: 4.8, y: 0.15 });
    const from = room({ structures: [corner], usbStrips: [{ ...pole, startX: 4.8, endX: 4.8, startY: 0.15, endY: 0.15 }] });
    const to = { ...from, ...sizedContents(from, { dimensions: { widthMeters: 6.3, depthMeters: 4.5, heightMeters: 2.8 } }) };
    expect(middle(own(to))).toEqual([6.1, 0.15]);
    expect(poleOutline(to, own(to))!.column).toBe("c");
  });

  // Wound on a column at two turns, it went up a thin pole nearly straight once it was dragged off.
  it("have the app's own turns picked anew on them and off them, and the user's kept", () => {
    const at = (x: number, turns: number) => room({ structures: [square], usbStrips: [{ ...pole, startX: x, endX: x, startY: 2, endY: 2, wrap: { diameterMeters: 0.1, turns } }] });
    const drop = (cfg: RoomMapConfig, x: number) => ({ ...cfg, ...landCarried(cfg, usbStripObjectId("p"), x, 2, 0, ctx) });
    const turns = (cfg: RoomMapConfig) => own(cfg).wrap!.turns;
    expect(turns(drop(at(3, 2), 1))).toBe(8);
    expect(turns(drop(at(1, 8), 3))).toBe(2);
    // Six is no pick of the app's: drawn at two on the column, and six again off it.
    const six = drop(at(1, 6), 3);
    expect([turns(six), stripCoil(six, own(six))!.turns]).toEqual([6, 2]);
    expect(turns(drop(six, 1))).toBe(6);
  });

  describe("that another strip is round already", () => {
    const first: UsbStripPlacement = { ...pole, stripId: "a", startX: 3, startY: 2, endX: 3, endY: 2 };
    const with2 = (over: Partial<UsbStripPlacement> = {}, a: Partial<UsbStripPlacement> = {}) => room({ structures: [square], usbStrips: [{ ...first, ...a }, { ...pole, startX: 1, endX: 1, ...over }] });
    const drop = (cfg: RoomMapConfig, x = 3, y = 2) => ({ ...cfg, ...landCarried(cfg, usbStripObjectId("p"), x, y, 0, ctx) });
    const coils = (cfg: RoomMapConfig) => cfg.usbStrips.map((s) => stripCoil(cfg, s)!);

    it("start over that one, dropped, stepped or wound there", () => {
      const right = { x: 1, y: 0, coarse: false } as const;
      const near = with2({ startX: 2.7, endX: 2.7, startY: 2, endY: 2 });
      const lying = room({ structures: [square], usbStrips: [first, { ...straight, startY: 2.4, endY: 2.4 }] });
      const wind = { ...lying, usbStrips: [first, wound(lying, lying.usbStrips[1]!)] };
      for (const cfg of [drop(with2()), { ...near, ...ROOM_OBJECT_KINDS.usb.nudge(near, ref, right) }, wind]) {
        const [under, over] = coils(cfg);
        expect(over!.pole.column).toBe("c");
        expect(over!.start).toBeGreaterThan(under!.start + under!.climb);
        expect(over!.start + over!.climb).toBeLessThan(2.8);
      }
    });

    it("start between its turns where the ceiling has no room over it", () => {
      // 4 m goes up 2.55 m in 2.2 turns: over it there is nothing left, nor for half a turn up.
      const tall = { ledCount: 240, wrap: { diameterMeters: 0.1, turns: 2.2 } };
      const [under, over] = coils(drop(with2(tall, tall)));
      expect(under!.start + under!.climb).toBeGreaterThan(2.5);
      const apart = under!.climb / under!.turns;
      expect((over!.start - under!.start) % apart).toBeGreaterThan(0.05);
      expect(apart - ((over!.start - under!.start) % apart)).toBeGreaterThan(0.05);
    });

    it("start where they did again once off it, unless the height was the user's own", () => {
      const on = drop(with2());
      expect(own(on).mountHeightMeters).toBeGreaterThan(0.9);
      expect(own(drop(on, 1, 1)).mountHeightMeters).toBeNull();
      expect(unwound(on, own(on)).mountHeightMeters).toBeNull();
      expect(own(drop(drop(with2({ mountHeightMeters: 1.6 })), 1, 1)).mountHeightMeters).toBe(1.6);
      // Pushed about over the column it is on, it stays as it is.
      const low = { ...on, usbStrips: [on.usbStrips[0]!, { ...own(on), mountHeightMeters: 0.3 }] };
      expect(own(drop(low, 3.05, 2.05)).mountHeightMeters).toBe(0.3);
    });
  });

  it("are not needed for a pole to keep to its wall in a room of another size", () => {
    const from = room({ usbStrips: [{ ...pole, startX: 4.7, endX: 4.7, wrap: { diameterMeters: 0.6, turns: 1 } }] });
    const to = { ...from, ...sizedContents(from, { dimensions: { widthMeters: 6.3, depthMeters: 4, heightMeters: 2.8 } }) };
    expect(middle(own(to))).toEqual([6, 1.5]);
  });
});

describe("a group with a strip on a pole in it", () => {
  const plant = { id: "f", type: "plant" as const, x: 0.5, y: 0.5, width: 0.4, height: 0.4 };
  const members = new Set([usbStripObjectId("p"), furnitureObjectId("f")]);
  const onColumn = { ...pole, startX: 3, endX: 3, startY: 2, endY: 2, wrap: { diameterMeters: 0.1, turns: 2 } };
  const at = (over: Partial<RoomMapConfig> = {}) => room({ structures: [column()], furniture: [plant], usbStrips: [onColumn], ...over });
  const steps = (from: RoomMapConfig, ...by: [number, number][]) =>
    by.reduce<RoomMapConfig[]>((made, [dx, dy]) => [...made, { ...made[made.length - 1]!, ...moveGroup(made[made.length - 1]!, members, null, dx, dy) }], [from]);
  const after = (from: RoomMapConfig, ...by: [number, number][]) => steps(from, ...by).reduce((_, last) => last);
  const times = (n: number, dx: number, dy = 0) => Array.from({ length: n }, (): [number, number] => [dx, dy]);
  const plantAt = (cfg: RoomMapConfig) => cfg.furniture[0]!.x;
  const off = (cfg: RoomMapConfig) => poleOutline(cfg, own(cfg))!.column === null;

  it("stops where its pole meets a wall, not its middle, an inner wall too", () => {
    const thick = { ...pole, wrap: { diameterMeters: 0.4, turns: 1 } };
    const cfg = at({ structures: [], usbStrips: [thick] });
    expect(groupStep(cfg, members, null, 4, 0)).toEqual({ dx: 2.8, dy: 0 });
    const cut = { ...cfg, footprint: [{ x: 0, y: 0 }, { x: 2.4, y: 0 }, { x: 2.4, y: 1.8 }, { x: 5, y: 1.8 }, { x: 5, y: 4 }, { x: 0, y: 4 }] };
    expect(groupStep(cut, members, null, 0.5, 0)).toEqual({ dx: 0.2, dy: 0 });
    const next = { ...cut, ...moveGroup(cut, members, null, 0.5, 0) };
    expect([plantAt(next), own(next).startX]).toEqual([0.7, 2.2]);
  });

  it("leaves the column in the first step, and from where it is clear all are as far from each other as before", () => {
    const seen = steps(at(), ...times(6, 0.1));
    expect(seen.map(plantAt)).toEqual([0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1]);
    expect(seen.map(off)).toEqual([false, true, true, true, true, true, true]);
    expect(seen.map((cfg) => own(cfg).startX)).toEqual([3, 3.3, 3.3, 3.3, 3.4, 3.5, 3.6]);
  });

  it("is home once its steps have come back, however they came", () => {
    const wide = at({ structures: [column({ width: 0.76 })] });
    for (const from of [at(), wide]) {
      for (const way of [
        [...times(1, 0.1), ...times(1, -0.1)],
        [...times(7, 0.1), ...times(7, -0.1)],
        // ⇧ takes ten steps at once.
        [...times(1, 1), ...times(10, -0.1)],
        [...times(10, 0.1), ...times(1, -1)],
        [...times(1, 0.1), ...times(1, 0, -0.1), ...times(1, -0.1), ...times(1, 0, 0.1)],
        [...times(2, -0.1), ...times(4, 0.1), ...times(2, -0.1)],
      ]) {
        const back = after(from, ...way);
        expect(back.furniture).toEqual(from.furniture);
        expect(back.usbStrips).toEqual(from.usbStrips);
      }
    }
  });

  it("comes home before the others and stays, and leaves again with the next step out", () => {
    const back = steps(at(), ...times(3, 0.1), ...times(3, -0.1));
    expect(back.map(off)).toEqual([false, true, true, true, false, false, false]);
    expect(off(after(back[4]!, [0.1, 0]))).toBe(true);
  });

  it("goes past a column on its way without standing still in it, and is right again beyond it", () => {
    const seen = steps(at({ usbStrips: [{ ...pole, startX: 2.6, endX: 2.6, startY: 2, endY: 2 }] }), ...times(8, 0.1), ...times(8, -0.1));
    const xs = seen.map((cfg) => own(cfg).startX);
    expect(xs.slice(0, 4)).toEqual([2.6, 2.7, 3, 3.3]);
    expect(xs.slice(7, 10)).toEqual([3.3, 3.4, 3.3]);
    expect(xs[xs.length - 1]).toBe(2.6);
    // Never two steps on the column.
    expect(seen.some((cfg, i) => i > 0 && !off(cfg) && !off(seen[i - 1]!))).toBe(false);
  });

  it("stops at once where a wall leaves it no way off its column there", () => {
    const cfg = at({ structures: [column({ x: 4.8 })], usbStrips: [{ ...onColumn, startX: 4.8, endX: 4.8 }] });
    expect(moveGroup(cfg, members, null, 0.1, 0)).toMatchObject({ furniture: cfg.furniture, usbStrips: cfg.usbStrips });
    const [, down] = steps(cfg, [0, 0.1]);
    expect([down!.furniture[0]!.y, middle(own(down!))]).toEqual([0.6, [4.8, 2.2]]);
    // Nor does it come out on the far side of a notch.
    const notch = at({
      footprint: [{ x: 0, y: 0 }, { x: 3.25, y: 0 }, { x: 3.25, y: 3 }, { x: 3.9, y: 3 }, { x: 3.9, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 4 }, { x: 0, y: 4 }],
    });
    expect(moveGroup(notch, members, null, 0.1, 0).usbStrips).toEqual(notch.usbStrips);
  });

  // Its thin pole would stand 5 cm into the wall there, and so held nothing up at that wall.
  it("is held by the walls from a column nearer to one than its own pole can be", () => {
    const thick = { ...onColumn, startX: 0.1, endX: 0.1, wrap: { diameterMeters: 0.3, turns: 2 } };
    const cfg = at({ structures: [column({ x: 0.1, width: 0.2 })], usbStrips: [thick] });
    expect(groupStep(cfg, members, null, -0.1, 0).dx).toBe(0);
    const [, out, back] = steps(cfg, [0.3, 0], [-0.3, 0]);
    expect([plantAt(out!), own(out!).startX]).toEqual([0.8, 0.45]);
    expect([plantAt(back!), back!.usbStrips]).toEqual([0.5, cfg.usbStrips]);
  });

  it("leaves to the side where the wall shuts the way its group has come", () => {
    const cfg = at({ structures: [column({ y: 0.2 })], usbStrips: [{ ...onColumn, startY: 0.2, endY: 0.2 }] });
    const aside = after({ ...cfg, ...carryGroup(cfg, members, null, 0.1, 0) }, [0, -0.1]);
    expect(aside.furniture[0]).toMatchObject({ x: 0.6, y: 0.4 });
    expect(own(aside).startX).toBeGreaterThan(3.2);
  });

  it("carried by the pointer leaves the column where the pointer does, and is back on it when brought back", () => {
    const carry = (cfg: RoomMapConfig, dx: number) => ({ ...cfg, ...carryGroup(cfg, members, null, dx, 0) });
    const near = carry(at(), 0.12);
    expect([plantAt(near), off(near)]).toEqual([0.62, false]);
    const away = carry(near, 0.7);
    expect([plantAt(away), own(away).startX, off(away)]).toEqual([1.32, 3.82, true]);
    // A hand's breadth from where it was is on the column all the same.
    expect(middle(own(carry(away, -0.75)))).toEqual([3, 2]);
    expect(carry(away, -0.82).usbStrips).toEqual(at().usbStrips);
    // By the arrows from there too.
    expect(after(carry(at(), 0.5), ...times(5, -0.1)).usbStrips).toEqual(at().usbStrips);
  });

  describe("and another strip round the same column", () => {
    const under = at({ usbStrips: [onColumn, { ...onColumn, stripId: "q", startX: 1, endX: 1 }] });
    /** Started over the other by the app, whose height goes again once it is off the column alone. */
    const over = { ...under, ...landCarried(under, usbStripObjectId("q"), 3, 2, 0, ctx) }.usbStrips[1]!;
    const both = new Set([...members, usbStripObjectId("q")]);
    const starts = (cfg: RoomMapConfig) => cfg.usbStrips.map((s) => stripCoil(cfg, s)!.start);

    it("keeps the two apart off it and puts both back, whichever is first in the list", () => {
      expect(over.mountHeightMeters).toBeGreaterThan(0.5);
      for (const usbStrips of [[onColumn, over], [over, onColumn]]) {
        const cfg = at({ usbStrips });
        const away = { ...cfg, ...moveGroup(cfg, both, null, 0.5, 0) };
        expect(away.usbStrips.map((s) => s.startX)).toEqual([3.5, 3.5]);
        expect(new Set(starts(away)).size).toBe(2);
        expect({ ...away, ...moveGroup(away, both, null, -0.5, 0) }.usbStrips).toEqual(usbStrips);
      }
    });

    it("starts over one that was wound there while it was away", () => {
      const away = { ...at(), ...moveGroup(at(), members, null, 0.5, 0) };
      const taken = { ...away, usbStrips: [...away.usbStrips, { ...onColumn, stripId: "q" }] };
      const [back, other] = starts({ ...taken, ...moveGroup(taken, members, null, -0.5, 0) });
      expect(back).toBeGreaterThan(other!);
    });

    it("moves with every step when only strips on columns are picked", () => {
      const cfg = at({ structures: [column(), column({ id: "d", x: 1 })], usbStrips: [onColumn, { ...onColumn, stripId: "q", startX: 1, endX: 1 }] });
      const only = new Set([usbStripObjectId("p"), usbStripObjectId("q")]);
      let [now, xs] = [cfg, [3]];
      for (const dx of [0.1, 0.1, 0.1, -0.1, -0.1, -0.1]) {
        now = { ...now, ...moveGroup(now, only, null, dx, 0) };
        xs = [...xs, own(now).startX];
      }
      expect(xs).toEqual([3, 3.3, 3.4, 3.5, 3.4, 3.3, 3]);
      expect(now.usbStrips.map(({ startX }) => startX)).toEqual([3, 1]);
    });
  });
});

describe("on the pole and off it", () => {
  const door: UsbStripPlacement = { ...straight, startX: 1, startY: 0.01, corners: [{ x: 1, y: 0.01 }, { x: 2, y: 0.01 }], endX: 2, endY: 0.01, rises: [2, 2, 0], mountHeightMeters: 0 };

  it("clears the corners and heights, and one undo brings them back", () => {
    const loaded = load(room({ usbStrips: [door] }));
    const on = edit(loaded, (cfg) => ({ usbStrips: cfg.usbStrips.map((s) => wound(cfg, s)) }));
    expect(on.config.usbStrips[0]).toMatchObject({ corners: null, rises: null, startX: 1.5, startY: 0.05, endX: 1.5, endY: 0.05, wrap: { diameterMeters: 0.1, turns: 8 } });
    expect(on.past).toHaveLength(1);
    expect(roomMapReducer(on, { type: "undo" }).config.usbStrips[0]).toEqual(door);
    expect(roomMapReducer(roomMapReducer(on, { type: "undo" }), { type: "redo" }).config).toEqual(on.config);
  });

  it("goes round the column it lies at, else where its middle was", () => {
    const beside = { ...straight, startY: 2.4, endY: 2.4 };
    expect(middle(wound(room({ structures: [column()] }), beside))).toEqual([3, 2]);
    expect(middle(wound(room({ structures: [column({ y: 1 })] }), beside))).toEqual([2, 2.4]);
  });

  it("stores how long it is only where no density says", () => {
    expect(wound(room(), straight).wrap).toEqual({ diameterMeters: 0.1, turns: 8 });
    const loose = wound(room(), { ...straight, ledsPerMeter: undefined });
    expect(loose.wrap).toEqual({ diameterMeters: 0.1, turns: 8, lengthMeters: 3 });
    expect(stripRunLength(unwound(room(), loose))).toBeCloseTo(3, 2);
  });

  it("is as long off its pole as it was on the floor, whatever it was round in between", () => {
    const at = room({ structures: [column({ width: 0.36, depth: 0.36 })] });
    const run = { ...straight, ledsPerMeter: undefined, startX: 2.2, endX: 4.4, startY: 2.3, endY: 2.3 };
    const on = wound(at, run);
    expect(poleOutline(at, on)!.column).toBe("c");
    const off = woundAt(at, on, { x: 1.2, y: 1 });
    expect(poleOutline(at, off)!.column).toBeNull();
    const coil = stripCoil(at, off)!;
    expect(Math.hypot(coil.climb, coil.turns * wayRound(coil.pole))).toBeCloseTo(2.2, 6);
    const thick = { ...off, wrap: { ...off.wrap!, diameterMeters: 0.4 } };
    for (const strip of [on, off, thick, woundAt(at, thick, { x: 3, y: 2 })]) expect(stripRunLength(unwound(at, strip))).toBeCloseTo(2.2, 3);
  });

  it("comes off as a straight strip of its tape's length through the middle, inside the room", () => {
    const off = unwound(room(), pole);
    expect(off).toMatchObject({ wrap: null, corners: null, rises: null, startX: 0.5, endX: 3.5, startY: 1.5, endY: 1.5 });
    // Near a side wall it runs along that one, and slides in where it stood too near the end.
    expect(unwound(room(), { ...pole, startX: 0.1, startY: 1 })).toMatchObject({ startX: 0.1, endX: 0.1, startY: 0.01, endY: 3.01 });
    // Longer than the wall it is nearest: the way that has room for it, else as long as the room.
    expect(unwound(room(), { ...pole, startX: 0.1, startY: 1, ledCount: 270 })).toMatchObject({ startX: 0.01, endX: 4.51, startY: 1, endY: 1 });
    const cut = unwound(room(), { ...pole, ledCount: 900 });
    expect([cut.startX, cut.endX]).toEqual([0.01, 4.99]);
  });

  it("comes off a column beside it, on the room's side, and out of the notch of a room that has one", () => {
    const at = room({ structures: [column({ y: 3.85 })], usbStrips: [{ ...pole, startX: 3, startY: 3.85 }] });
    expect(unwound(at, at.usbStrips[0]!)).toMatchObject({ startY: 3.6, endY: 3.6 });
    const l = room({ footprint: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 2 }, { x: 2.5, y: 2 }, { x: 2.5, y: 4 }, { x: 0, y: 4 }] });
    const off = unwound(l, { ...pole, startX: 1.25, startY: 3, ledCount: 210 });
    // 2.5 m that way: along the longer one instead.
    expect(off).toMatchObject({ startX: 1.25, endX: 1.25 });
    expect(stripRunLength(off)).toBeCloseTo(3.5, 6);
  });
});

describe("in a room with a corner cut away", () => {
  const cut = (over: Partial<RoomMapConfig> = {}) => room({ footprint: [{ x: 0, y: 0 }, { x: 2.4, y: 0 }, { x: 2.4, y: 1.8 }, { x: 5, y: 1.8 }, { x: 5, y: 4 }, { x: 0, y: 4 }], ...over });
  /** Every point round what it is drawn round, in the room. */
  const inside = (cfg: RoomMapConfig, strip: UsbStripPlacement) => outlinePoints(poleOutline(cfg, strip)!, -0.001).every((p) => insideRoom([p], cfg));

  it("stands clear of an inner wall, however it came there", () => {
    const along = { ...straight, startX: 2.39, endX: 2.39, startY: 0.1, endY: 1.7 };
    expect(middle(wound(cut(), along))).toEqual([2.35, 0.9]);
    const deep = { ...pole, startX: 3.2, startY: 0.9, endX: 3.2, endY: 0.9 };
    // Stored there by an older build, or before the corner was cut.
    expect(poleOutline(cut(), deep)).toMatchObject({ x: 2.35, y: 0.9 });
    const right = { x: 1, y: 0, coarse: false } as const;
    const at = cut({ usbStrips: [{ ...pole, startX: 2.35, endX: 2.35, startY: 0.9, endY: 0.9 }] });
    const all = [wound(cut(), along), deep, own(landCarried(at, usbStripObjectId("p"), 3.4, 1.5, 0, ctx)), own(ROOM_OBJECT_KINDS.usb.moveTo(at, ref, 2.42, 1.79)), own(ROOM_OBJECT_KINDS.usb.nudge(at, ref, right))];
    for (const strip of all) expect(inside(cut(), strip)).toBe(true);
    const thick = { ...deep, startX: 2.35, wrap: { diameterMeters: 0.8, turns: 1 } };
    expect(inside(cut(), thick)).toBe(true);
    expect(middle(own(landCarried(cut(), usbStripObjectId("p"), 2.6, 2.6, 0, ctx)))).toEqual([2.6, 2.6]);
  });

  it("comes off its pole as long as its tape, from the cut and from a column in it", () => {
    const deep = { ...pole, ledCount: 120, startX: 3.2, startY: 0.9, endX: 3.2, endY: 0.9 };
    for (const cfg of [cut(), cut({ structures: [column({ x: 3.6, y: 0.8 })] })]) {
      const strip = cfg.structures ? { ...deep, startX: 3.6, startY: 0.8 } : deep;
      const off = unwound(cfg, strip);
      expect(stripRunLength(off)).toBeCloseTo(2, 3);
      expect(insideRoom([{ x: off.startX, y: off.startY }, { x: off.endX, y: off.endY }], cfg)).toBe(true);
    }
  });
});

describe("a wound strip in the room", () => {
  it("is held inside by its pole, against a wall and in a corner", () => {
    const box = roomBoxOf(room());
    expect(stripExtent(pole)).toBe(0.05);
    expect(stripExtent(straight)).toBe(0);
    expect(middle(keepStripInside({ ...pole, startX: 0, startY: 9 }, box))).toEqual([0.05, 3.95]);
    expect(middle(own(landCarried(room(), usbStripObjectId("p"), 6, 0, 0, ctx)))).toEqual([4.95, 0.05]);
    const thick = { ...pole, startX: 0.05, endX: 0.05, wrap: { diameterMeters: 0.6, turns: 1 } };
    expect(middle(keepStripInside(thick, box))).toEqual([0.3, 1.5]);
  });

  it("is moved, carried up, stepped, copied, locked and deleted like any other", () => {
    expect(own(landCarried(room(), usbStripObjectId("p"), 1, 3, 0, ctx))).toMatchObject({ startX: 1, startY: 3, endX: 1, endY: 3, wrap: pole.wrap });
    expect(own(landCarried(room(), usbStripObjectId("p"), 2, 1.5, 0, ctx, { rise: 0.1, centreY: 0 })).mountHeightMeters).toBe(0.18);
    // No higher than its top fits under the ceiling.
    expect(own(landCarried(room(), usbStripObjectId("p"), 2, 1.5, 0, ctx, { rise: 2, centreY: 0 })).mountHeightMeters).toBeCloseTo(0.232, 3);
    expect(own(ROOM_OBJECT_KINDS.usb.nudge(room(), ref, { x: 0, y: -1, coarse: false }))).toMatchObject({ startY: 1.4, endY: 1.4 });
    expect(own(moveGroup(room(), new Set([usbStripObjectId("p")]), null, 1, 1))).toMatchObject({ startX: 3, endX: 3, startY: 2.5, endY: 2.5 });
    const { patch } = ROOM_OBJECT_KINDS.usb.duplicate(room(), ref, 0.3)!;
    expect(patch.usbStrips![1]).toMatchObject({ startX: 2.3, endX: 2.3, wrap: pole.wrap });
    expect(patch.usbStrips![1]).not.toHaveProperty("portName");
    expect(ROOM_OBJECT_KINDS.usb.remove(room(), ref).usbStrips).toEqual([]);
  });

  it("is copied beside its column, not into it", () => {
    const at = room({ structures: [column()], usbStrips: [{ ...pole, startX: 3, endX: 3, startY: 2, endY: 2 }] });
    const copy = ROOM_OBJECT_KINDS.usb.duplicate(at, ref, 0.1)!.patch.usbStrips![1]!;
    expect(poleOutline(at, copy)!.column).toBeNull();
  });

  it("has no corner, no wall, no fit and no piece to lie round", () => {
    const near = { ...pole, startY: 0.1, endY: 0.1 };
    expect(addStripCorner(pole)).toBeNull();
    expect(stickStripToWall(near, room())).toBeNull();
    expect(stripFitOffer(pole, room())).toBeUndefined();
    expect(stripTapeGap(room(), pole)).toBeUndefined();
    expect(stripAround(near, room({ structures: [{ id: "d", kind: "door", x: 2, y: 0, width: 0.9, heightMeters: 2, hinge: "left", swing: "in" }] }))).toBeNull();
  });

  it("goes with the room it was wound in when the lights move to another, and stays under a template", () => {
    const flat = { ...straight, stripId: "now", ledCount: 90 };
    const back = reconcileRoomSwitch(room({ usbStrips: [flat] }), room(), [], () => "new").usbStrips[0]!;
    expect(back).toMatchObject({ stripId: "now", ledCount: 90, startX: 2, startY: 1.5, wrap: pole.wrap });
    const away = reconcileRoomSwitch(room(), room({ usbStrips: [flat] }), [], () => "new").usbStrips[0]!;
    expect(resolveStripWrap(away)).toBeNull();
    expect(stripRunLength(away)).toBe(3);
    expect(resolveStripWrap(applyRoomTemplate(room(), room({ usbStrips: [] })).usbStrips[0]!)).toEqual(pole.wrap);
  });

  it("counts as placed by the user, and is told from one lying in the same place", () => {
    expect(liesAsConnected(pole, room())).toBe(false);
    expect(liesAsHeld(pole, pole, room())).toBe(true);
    expect(liesAsHeld(pole, { ...pole, wrap: null }, room())).toBe(false);
    const loose = load(room({ usbStrips: [{ ...straight, ledsPerMeter: undefined }] }));
    expect(edit(loose, (cfg) => ({ usbStrips: cfg.usbStrips.map((s) => wound(cfg, s)) })).config.usbStrips[0]).toMatchObject({ ledsPerMeter: null });
  });

  // Unmarked, it was taken for one its connect left before the screen as soon as it came off the pole.
  it("on a port is the user's word on where it is, behind the screen too and for its turns alone", () => {
    const loose = { ...pole, ledsPerMeter: undefined };
    const tv = { x: 1.4, y: 1.6, width: 1.2, height: 0.1 };
    const from = room({ tvAnchor: tv, usbStrips: [{ ...loose, startX: 1.9 }] });
    expect(placedByHand(room({ tvAnchor: tv, usbStrips: [loose] }), from)![0]!.ledsPerMeter).toBeNull();
    const turned = { ...loose, wrap: { diameterMeters: 0.1, turns: 6 } };
    expect(placedByHand(room({ usbStrips: [turned] }), room({ usbStrips: [loose] }))![0]!.ledsPerMeter).toBeNull();
  });

  it("is never guessed as the screen's light, and one the screen names comes off its pole behind it", () => {
    const tv = { x: 1.4, y: 1.6, width: 1.2, height: 0.1 };
    expect(backlightOf(room({ tvAnchor: tv }))).toBeNull();
    const named = edit(load(room({ tvAnchor: tv })), { tvAnchor: { ...tv, backlightStripId: "p" } }).config;
    expect(named.usbStrips[0]).toMatchObject({ wrap: null, startX: 1.4, endX: 2.6, startY: 1.65, endY: 1.65 });
  });

  it("comes back from the file beside what another writer stored meanwhile", () => {
    const flat = room({ usbStrips: [straight] });
    const now = room({ usbStrips: [{ ...straight, ledCount: 90 }] });
    const file = JSON.parse(JSON.stringify(mergeEditorSave(now, flat, { ...flat, usbStrips: [wound(flat, straight)] }))) as RoomMapConfig;
    expect(file.usbStrips[0]).toMatchObject({ ledCount: 90, wrap: { diameterMeters: 0.1, turns: 8 } });
  });
});

describe("another LED count or density", () => {
  const edits: Partial<UsbStripPlacement>[] = [{ ledCount: 90 }, { ledCount: 1000 }, { ledsPerMeter: 144 }, { ledsPerMeter: null }];

  it("leaves the pole's size and place, and changes the climb", () => {
    for (const patch of edits) {
      const after = refitRetapedStrip(pole, { ...pole, ...patch }, room());
      expect(after).toEqual({ ...pole, ...patch });
    }
    expect(stripCoil(room(), { ...pole, ledCount: 150 })!.climb).toBeCloseTo(Math.sqrt(2.5 ** 2 - (5 * Math.PI * 0.1) ** 2), 9);
    // Half the tape goes round five times no more; the turns come back with the length.
    expect(stripCoil(room(), { ...pole, ledCount: 90 })!.turns).toBe(4);
  });

  it("leaves them in a build that knows no pole too", () => {
    for (const patch of edits) {
      const file = { ...stored(pole), ...patch };
      expect(before.fitStripLength(file)).toBe(file);
      expect(before.refitRetapedStrip(stored(pole), file)).toBe(file);
    }
  });
});

describe("a build that knows no pole", () => {
  it("finds no run to draw or to stretch, and hands the pole back whole when it moves the strip", () => {
    expect(before.stripRunLength(stored(pole))).toBe(0);
    const moved = stored(before.keepStripInside(before.translateStrip(stored(pole), -9, 1), { width: 5, depth: 4 }));
    expect(moved).toEqual({ ...pole, startX: 0, endX: 0, startY: 2.5, endY: 2.5 });
    // It held the middle alone inside: drawn here, all of the pole is.
    expect(poleOutline(room(), moved)).toMatchObject({ x: 0.05, y: 2.5 });
  });

  it("may pull the end away or bend it: the pole stands where it stood, and the next move here tidies the end", () => {
    const pulled: UsbStripPlacement = { ...pole, endX: 4, endY: 3, corners: [{ x: 3, y: 1 }], rises: [1, 1] };
    expect(before.stripRunLength(pulled)).toBeGreaterThan(2);
    expect(stripCentre(pulled)).toEqual({ x: 2, y: 1.5 });
    expect(resolveStripCorners(pulled)).toEqual([]);
    expect(stripCoil(room(), pulled)).toEqual(stripCoil(room(), pole));
    expect(translateStrip(pulled, 0.5, 0)).toMatchObject({ startX: 2.5, endX: 2.5, endY: 1.5 });
    expect(unwound(room(), pulled)).toMatchObject({ corners: null, rises: null });
  });
});
