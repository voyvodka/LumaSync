// A screen turned, by itself and with its desk, and a TV carried from wall to wall.
import { describe, expect, it } from "vitest";

import { classifyFurniture } from "@/features/room-view/model/furnitureModel";
import { ridersOf } from "@/features/room-view/model/riders";
import { middleOf } from "@/features/room-view/model/screenFrame";
import { screenHold } from "@/features/room-view/model/screenHold";
import { type RoomMapConfig, stripCentre, withReadableScreenAngle } from "@/shared/contracts/roomMap";

import { changesNothing, roomMapReducer } from "../../state/roomMapReducer";
import { backlightOf } from "../backlight";
import { landCarried, landCarriedWith, screenEdited, turnedBy } from "../carryLanding";
import { furnitureEdited } from "../deskEdit";
import { moveGroup } from "../groupMove";
import { turnGroup } from "../groupTurn";
import { ROOM_OBJECT_KINDS } from "../roomObjectKinds";
import { sizedContents } from "../sizedRoom";
import { after, ctx, desk, dims, faces, heading, middle, monitor, opened, room, strip, tv } from "./fixtures/turnedScreen";

const ref = { kind: "tv" } as const;
const deskAt = (config: RoomMapConfig) => config.furniture.find((f) => f.id === "d")!;
const turnedDesk = (config: RoomMapConfig, degrees: number) => after(config, turnedBy(config, "furniture-d", degrees));

describe("a desk turned with its monitor", () => {
  it.each([15, 90, 180, 270, -90])("by %s° takes the screen round with it, the light behind too", (degrees) => {
    const from = opened(room({ usbStrips: [strip()] })).config;
    const to = turnedDesk(from, degrees);
    expect(faces(to)).toBe((180 + degrees + 360) % 360);
    // As it stood on the top, only turned: the same way out from the desk's middle.
    const [a, b] = [from, to].map((config) => {
      const [c, m, r] = [middle(config), middleOf(deskAt(config)), ((deskAt(config).rotation ?? 0) * Math.PI) / 180];
      return { x: (c.x - m.x) * Math.cos(r) + (c.y - m.y) * Math.sin(r), y: (c.y - m.y) * Math.cos(r) - (c.x - m.x) * Math.sin(r) };
    });
    expect(b).toEqual({ x: expect.closeTo(a!.x, 2), y: expect.closeTo(a!.y, 2) });
    expect(backlightOf(to)?.strip.stripId).toBe("s");
    expect(stripCentre(to.usbStrips[0]!)).toEqual({ x: expect.closeTo(middle(to).x, 2), y: expect.closeTo(middle(to).y, 2) });
    expect(heading(to.usbStrips[0]!)).toBeCloseTo((((degrees % 180) + 180) % 180), 0);
  });

  it("is one step to undo, and put straight again has no angle left", () => {
    const start = opened(room());
    const turned = roomMapReducer(start, { type: "apply", patch: turnedBy(start.config, "furniture-d", 90)! });
    expect(turned.past).toHaveLength(1);
    expect(roomMapReducer(turned, { type: "undo" }).config).toBe(start.config);
    expect(turnedDesk(turned.config, -90).tvAnchor).not.toHaveProperty("rotation");
  });

  it("does the same by its angle typed, by the hand and as a group", () => {
    const from = room();
    const by = [
      after(from, furnitureEdited(from, "d", { rotation: 90 })),
      after(from, landCarriedWith(from, "furniture-d", 2.5, 2, 90, ridersOf(from, new Set(["furniture-d"])), ctx)),
      after(from, turnGroup(from, new Set(["furniture-d", "tv"]), new Set(["furniture-d", "tv"]), null, 90)),
    ];
    expect(by.map(faces)).toEqual([270, 270, 270]);
  });

  // An older build turned the desk and left the monitor facing the room.
  it("sets a monitor left facing the room by an older turn to who sits at the desk", () => {
    const old = room({ furniture: [desk({ x: 2, y: 1.6, rotation: 90 })], tvAnchor: monitor({ x: 2.9, y: 1.9 }) });
    expect(opened(old).config.tvAnchor).toEqual(old.tvAnchor);
    // Put straight, the screen is right as well, where it went on to face the wall.
    expect(turnedDesk(old, -90).tvAnchor).not.toHaveProperty("rotation");
    expect(faces(turnedDesk(old, 15))).toBe(285);
    const group = new Set(["furniture-d", "tv"]);
    expect(after(old, turnGroup(old, group, group, null, -90)).tvAnchor).not.toHaveProperty("rotation");
  });

  it("leaves a locked screen where it is", () => {
    const from = room({ tvAnchor: monitor({ locked: true }) });
    expect(turnedDesk(from, 90).tvAnchor).toEqual(from.tvAnchor);
  });
});

describe("a screen that is only moved", () => {
  const ways: [string, (config: RoomMapConfig) => Partial<RoomMapConfig> | null][] = [
    ["by the hand", (c) => landCarried(c, "tv", 2.6, 1.4, 0, ctx)],
    ["with its desk", (c) => landCarriedWith(c, "furniture-d", 2.6, 1.8, 0, ["tv"], ctx)],
    ["by a key", (c) => ROOM_OBJECT_KINDS.tv.nudge(c, ref, { x: 1, y: 1, coarse: false })],
    ["with a group", (c) => moveGroup(c, new Set(["tv", "furniture-d"]), null, 0.3, 0.4)],
    ["by its height", (c) => screenEdited(c, { mountHeightMeters: 1.3 })],
  ];
  it.each(ways)("gets no angle and loses none: %s", (_way, move) => {
    expect(after(room(), move(room())).tvAnchor).not.toHaveProperty("rotation");
    const turned = room({ furniture: [desk({ rotation: 20 })], tvAnchor: monitor({ rotation: 200 }) });
    expect(faces(after(turned, move(turned)))).toBe(200);
  });

  it("keeps it in a room made narrower, and stays inside", () => {
    const along = room({ furniture: [desk({ x: 3.85, y: 1.65, rotation: 90 })], tvAnchor: monitor({ x: 4.56, y: 1.975, rotation: 270 }) });
    const to = { ...along, ...sizedContents(along, { dimensions: { ...dims, widthMeters: 3 } }) } as RoomMapConfig;
    expect(faces(to)).toBe(270);
    expect(middle(to).x).toBeGreaterThan(2.7);
    expect(middle(to).x).toBeLessThanOrEqual(3);
  });
});

describe("a screen turned by itself", () => {
  it("turns on its spot by a key and by a number, and its drawn place does not jump", () => {
    // Stored at its desk's back edge, where it is drawn 14 cm in.
    const from = room({ tvAnchor: monitor({ y: 0 }) });
    const drawn = [0, 15, 30].map((degrees) => screenHold(degrees === 0 ? from : after(from, ROOM_OBJECT_KINDS.tv.rotateBy!(from, ref, degrees)))!);
    for (const { x, y } of drawn) expect({ x, y }).toEqual({ x: expect.closeTo(2.5, 2), y: expect.closeTo(0.14, 1) });
    expect(faces(after(from, screenEdited(from, { rotation: 200 })))).toBe(200);
    expect(after(from, screenEdited({ ...from, tvAnchor: monitor({ rotation: 200 }) }, { rotation: 180 })).tvAnchor).not.toHaveProperty("rotation");
  });

  // The step to 0 read as nothing at all: no angle is 180 for a screen, and 0 for a piece.
  it("tells the back wall from no angle", () => {
    const [none, back] = [room(), room({ tvAnchor: monitor({ rotation: 0 }) })];
    expect(changesNothing(none, back)).toBe(false);
    expect(faces(after(none, ROOM_OBJECT_KINDS.tv.rotateBy!(none, ref, 180)))).toBe(0);
  });

  it("is never cut to a room it does not fit across on the way round", () => {
    const wide = room({ dimensions: { ...dims, depthMeters: 2 }, furniture: [], tvAnchor: tv({ width: 2.4, x: 1.3, y: 0.9, mountHeightMeters: 0.7 }) });
    let config = wide;
    for (let i = 0; i < 12; i++) config = after(config, ROOM_OBJECT_KINDS.tv.rotateBy!(config, ref, 15));
    expect(config.tvAnchor!.width).toBe(2.4);
    config = after(config, landCarried(config, "tv", 2.4, 1, 0, ctx));
    expect(config.tvAnchor!.width).toBe(2.4);
  });

  it("takes what stands on its unit round with it", () => {
    const config = room({ furniture: [{ id: "sp", type: "other", variant: "speaker", x: 2.85, y: 1.65, width: 0.17, height: 0.2, rotation: 180 }], tvAnchor: tv({ x: 1.9, y: 1.6, mountHeightMeters: 0.95 }) });
    expect(classifyFurniture(config).get("sp")).toMatchObject({ on: "tv" });
    const to = after(config, turnedBy(config, "tv", 90));
    expect(classifyFurniture(to).get("sp")).toMatchObject({ on: "tv" });
    expect(to.furniture[0]!.rotation).toBe(270);
  });
});

describe("a TV that hangs", () => {
  const hung = room({ furniture: [], tvAnchor: tv() });
  const taken = (x: number, y: number, config = hung) => after(config, landCarried(config, "tv", x, y, 0, ctx));

  it.each([
    ["right", 4.98, 2, 270],
    ["back", 2.5, 3.95, 0],
    ["left", 0.05, 2, 90],
    ["TV", 2.5, 0.05, 180],
  ])("faces out of the wall it is carried to: the %s one", (_wall, x, y, rotation) => {
    const there = taken(x, y);
    expect(faces(there)).toBe(rotation);
    expect(screenHold(there)!.by).toBe("wall");
    expect(middle(there)).toEqual({ x: expect.closeTo(x, 1), y: expect.closeTo(y, 1) });
  });

  it("leaves its wall past where it still hangs, and stands in the room as it faced", () => {
    const right = taken(4.98, 2);
    const inRoom = taken(3, 2, right);
    expect(faces(inRoom)).toBe(270);
    expect(screenHold(inRoom)!.by).not.toBe("wall");
    expect(taken(2.5, 1.2).tvAnchor).not.toHaveProperty("rotation");
  });

  it("goes to the next wall by R, and all the way round to where it was", () => {
    let config = hung;
    const seen = [15, 90, 15, 15].map((degrees) => {
      config = after(config, turnedBy(config, "tv", degrees));
      expect(screenHold(config)!.by).toBe("wall");
      return faces(config);
    });
    expect(seen).toEqual([270, 0, 90, 180]);
    expect(middle(config)).toEqual({ x: expect.closeTo(2.5, 2), y: expect.closeTo(0.04, 2) });
  });

  it("stands with an angle of its own where it is on its feet", () => {
    const low = room({ furniture: [], tvAnchor: tv({ y: 1.5, mountHeightMeters: 0.36 }) });
    expect(faces(after(low, turnedBy(low, "tv", 15)))).toBe(195);
  });
});

describe("a stored angle that is none", () => {
  it.each(["abc", "270", null, Number.POSITIVE_INFINITY])("is taken out as the room opens, and the screen stays through the next edit: %s", (rotation) => {
    const damaged = room({ furniture: [], tvAnchor: { ...monitor({ y: 1 }), rotation: rotation as number } });
    expect(withReadableScreenAngle(damaged).tvAnchor).toEqual(monitor({ y: 1 }));
    // One that was never opened, an edit from outside, does not trust it either.
    const edited = screenEdited(damaged, { mountHeightMeters: 1.2 }).tvAnchor!;
    expect([edited.x, edited.y].every(Number.isFinite)).toBe(true);
    expect(edited).not.toHaveProperty("rotation");
  });

  it("leaves a room that has a good one or none as it is", () => {
    for (const config of [room(), room({ tvAnchor: monitor({ rotation: 200 }) }), room({ tvAnchor: undefined })]) expect(withReadableScreenAngle(config)).toBe(config);
  });
});
