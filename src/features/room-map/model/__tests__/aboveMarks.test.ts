// What is marked over the room from straight above, and what a press on it is on.
import { describe, expect, it } from "vitest";

import { classifyFurniture } from "@/features/room-view/model/furnitureModel";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { type AboveMarks, aboveMarks, aimAt, BEHIND_PX, fannedLights, ringRadius } from "../aboveMarks";
import { inLamps } from "../hueLamps";

const PPM = 100;
const px = (n: number) => n / PPM;
const room = (over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }, tvAnchor: undefined, ...over });
const strip = (over: Partial<UsbStripPlacement> = {}): UsbStripPlacement => ({ stripId: "s", startX: 1, startY: 3, endX: 3, endY: 3, ledCount: 60, ledsPerMeter: 30, ...over });
const lamp = (channelIndex: number, x: number, y: number) => ({ channelIndex, channelId: channelIndex, x, y, z: 0 });
const marksOf = (over: Partial<RoomMapConfig>, { overhead = [] as number[], screen = null as AboveMarks["screen"] } = {}) => {
  const config = room(over);
  return aboveMarks(config, { models: classifyFurniture(config), overhead: new Set(overhead), screen });
};
const aim = (marks: AboveMarks, x: number, y: number) => aimAt(marks, { x, y }, PPM);

describe("aboveMarks", () => {
  it("numbers the bridge's lights, and rings one over the room and each of the house's", () => {
    const marks = marksOf({ hueChannels: [lamp(0, 0, 0), lamp(1, 0.4, 0)], structures: [{ id: "d", kind: "light", fixture: "pendant", x: 1, y: 1 }] }, { overhead: [1] });
    expect(marks.lights.map(({ id, x, y, number, overhead }) => [id, x, y, number, overhead])).toEqual([
      ["hue-0", 2.5, 2, "0", false],
      ["hue-1", 3.5, 2, "1", true],
      [expect.stringContaining("d"), 1, 1, null, true],
    ]);
  });

  it("says how low and how high a strip runs, and past which wall", () => {
    const [flat, up] = marksOf({
      usbStrips: [strip({ startX: 4.99, startY: 1, endX: 4.99, endY: 3, mountHeightMeters: 2.4 }), strip({ stripId: "u", mountHeightMeters: 0, rises: [2] })],
    }).strips;
    expect([flat!.low, flat!.high, flat!.outward]).toEqual([2.4, 2.4, { x: 1, y: 0 }]);
    expect([up!.low, up!.high]).toEqual([0, 2]);
    expect(up!.outward).toBeNull();
  });

  it("draws a strip that goes straight up as one point, and a wound one by its pole", () => {
    const [up, pole] = marksOf({
      usbStrips: [strip({ endX: 1, endY: 3, mountHeightMeters: 0, rises: [2] }), strip({ stripId: "p", endX: 1, endY: 3, ledCount: 180, ledsPerMeter: 60, wrap: { diameterMeters: 0.1, turns: 5 } })],
    }).strips;
    expect(up!.points).toHaveLength(1);
    expect(up!.pole).toBeNull();
    expect(pole!.pole).not.toBeNull();
    expect(pole!.high - pole!.low).toBeGreaterThan(1);
  });

  it("marks a computer under a desk, and none that stands beside one", () => {
    const desk: FurniturePlacement = { id: "d", type: "table", variant: "desk", x: 1, y: 0, width: 1.4, height: 0.7 };
    const pc: FurniturePlacement = { id: "pc", type: "other", variant: "computer", x: 1.1, y: 0.1, width: 0.22, height: 0.45 };
    const { under } = marksOf({ furniture: [desk, pc, { ...pc, id: "far", x: 4, y: 3 }] });
    expect(under.map((mark) => mark.id)).toEqual(["furniture-pc"]);
    expect(under[0]).toMatchObject({ x: expect.closeTo(1.21), y: expect.closeTo(0.325), desk: "furniture-d" });
  });
});

describe("aimAt", () => {
  it("takes the light of the two nearer, within a finger's width of its number", () => {
    const marks = marksOf({ hueChannels: [lamp(0, 0, 0), lamp(1, 0.08, 0)] });
    expect(aim(marks, 2.5, 2)?.id).toBe("hue-0");
    expect(aim(marks, 2.69, 2)?.id).toBe("hue-1");
    expect(aim(marks, 2.5, 2 + px(15))?.id).toBe("hue-0");
    expect(aim(marks, 2.5, 2 + px(18))).toBeNull();
  });

  it("takes each of several on one spot where it is fanned out to, and says from where", () => {
    const marks = marksOf({ hueChannels: [lamp(0, 0, 0), lamp(1, 0, 0), lamp(2, 0, 0)] });
    const fans = fannedLights(marks.lights, PPM);
    expect(fans.size).toBe(3);
    for (const [id, { dx, dy }] of fans) {
      const at = { x: 2.5 + px(dx), y: 2 + px(dy) };
      expect(aim(marks, at.x, at.y)).toEqual({ id, from: { x: expect.closeTo(at.x), y: expect.closeTo(at.y) } });
    }
  });

  // A lamp over a coffee table took every press on the table.
  it("takes a lamp over the room by its ring, and leaves what is inside it", () => {
    const marks = marksOf({ structures: [{ id: "d", kind: "light", fixture: "pendant", x: 2, y: 2 }] });
    const r = px(ringRadius(PPM));
    expect(aim(marks, 2 + r, 2)?.id).toBe(marks.lights[0]!.id);
    expect(aim(marks, 2, 2)).toBeNull();
    expect(aim(marks, 2 + r - px(8), 2)).toBeNull();
  });

  it("takes a strip along its run and not past its ends", () => {
    const marks = marksOf({ usbStrips: [strip()] });
    expect(aim(marks, 2, 3 - px(7))?.id).toBe("usb-s");
    expect(aim(marks, 2, 3 - px(10))).toBeNull();
    expect(aim(marks, 3 + px(12), 3)).toBeNull();
  });

  it("tells the screen from the strip behind it, which is drawn beside it", () => {
    const screen = { x: 2.5, y: 0.2, width: 1.4 };
    const marks: AboveMarks = { ...marksOf({}, { screen }), strips: [{ id: "usb-b", points: [{ x: 1.8, y: 0.2 }, { x: 3.2, y: 0.2 }], pole: null, low: 1, high: 1, behind: true, outward: null }] };
    expect(aim(marks, 2.5, 0.2 - px(BEHIND_PX))?.id).toBe("usb-b");
    expect(aim(marks, 2.5, 0.2)?.id).toBe("tv");
    expect(aim(marks, 2.5, 0.2 + px(7))?.id).toBe("tv");
  });

  it("takes a picture by its wall, and a window's sill only where nothing stands before it", () => {
    const marks = marksOf({
      structures: [
        { id: "w", kind: "window", x: 1.5, y: 0, width: 1, sillMeters: 0.9, heightMeters: 1.2 },
        { id: "p", kind: "picture", x: 0, y: 2, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 },
      ],
    });
    const [window, picture] = [marks.windows[0]!, marks.pictures[0]!];
    expect(aim(marks, window.on.centre, -0.05)).toEqual({ id: window.id });
    expect(aim(marks, window.on.centre, px(8))).toEqual({ id: window.id, under: true });
    expect(aim(marks, window.on.centre, px(20))).toEqual({ id: window.id, under: true, floor: true });
    expect(aim(marks, window.on.centre, px(30))).toBeNull();
    expect(aim(marks, px(12), picture.on.centre)).toEqual({ id: picture.id });
    expect(aim(marks, px(16), picture.on.centre)).toBeNull();
  });

  it("takes a door by its gap and just before it, not by the swing over what stands there", () => {
    const marks = marksOf({ structures: [{ id: "d", kind: "door", x: 1.5, y: 4, width: 0.9, heightMeters: 2, hinge: "left", swing: "in" }] });
    expect(aim(marks, 1.5, 4.05)).toEqual({ id: "door-d" });
    expect(aim(marks, 1.5, 4 - px(20))).toEqual({ id: "door-d", under: true, floor: true });
    expect(aim(marks, 1.5, 4 - px(30))).toBeNull();
    expect(aim(marks, 2.1, 4.05)).toBeNull();
  });

  // A strip along the wall took the whole line its window is drawn as, and came off the wall in the window's place.
  it("takes a window or a door by the wall it is in, past a strip or a picture on its face, which keep the room's side", () => {
    for (const over of [{ kind: "window" as const, sillMeters: 0.9, heightMeters: 1.2 }, { kind: "door" as const, heightMeters: 2, hinge: "left" as const, swing: "in" as const }]) {
      const marks = marksOf({
        usbStrips: [strip({ startX: 0.01, startY: 0.5, endX: 0.01, endY: 3.5, mountHeightMeters: 2.4 })],
        structures: [
          { id: "o", x: 0, y: 2, width: 1.2, ...over },
          { id: "p", kind: "picture", x: 2, y: 0, width: 1, bottomMeters: 1.2, heightMeters: 0.6 },
          { id: "q", x: 2.2, y: 0, width: 1, ...over },
        ],
      });
      expect(aim(marks, -0.05, 2.3)).toEqual({ id: `${over.kind}-o` });
      expect(aim(marks, 0.02, 2.3)).toEqual({ id: "usb-s" });
      expect(aim(marks, -0.05, 3)).toEqual({ id: "usb-s" });
      expect(aim(marks, 2.2, -0.05)).toEqual({ id: `${over.kind}-q` });
      expect(aim(marks, 2.2, 0.04)).toEqual({ id: "picture-p" });
      expect(aim(marks, 1.6, -0.05)).toEqual({ id: "picture-p" });
    }
  });

  it("takes a computer through the desk over it, turned as it stands", () => {
    const base = marksOf({});
    const marks: AboveMarks = { ...base, under: [{ id: "furniture-pc", x: 2, y: 2, width: 0.2, depth: 0.6, rotation: 90, desk: "d" }] };
    expect(aim(marks, 2.28, 2)?.id).toBe("furniture-pc");
    expect(aim(marks, 2, 2.28)).toBeNull();
  });
});

describe("aboveMarks — a lamp of several zones", () => {
  const zones = [-0.4, 0, 0.4].map((x, i) => ({ ...lamp(i, x, 0), lightKey: `strip:${i}` }));
  const config = inLamps(room({ hueChannels: [...zones, { ...lamp(3, 0, -0.5), lightKey: "bulb:0" }] }));
  const marks = aboveMarks(config, { models: new Map(), overhead: new Set(), screen: null });

  it("has one number, in its middle, and says where its zones are", () => {
    expect(marks.lights.map(({ id, x, y, run }) => [id, x, y, run?.map((p) => Math.round(p.x * 100) / 100)])).toEqual([
      ["hue-0", 2.5, 2, [1.5, 2.5, 3.5]],
      ["hue-3", 2.5, 3, undefined],
    ]);
  });

  it("is pressed on its number and along its zones", () => {
    expect(aim(marks, 2.5, 2)).toEqual({ id: "hue-0" });
    expect(aim(marks, 1.7, 2.05)).toEqual({ id: "hue-0" });
    expect(aim(marks, 1.7, 2.3)).toBeNull();
  });
});
