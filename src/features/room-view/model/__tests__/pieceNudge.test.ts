import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { furnitureEdited } from "@/features/room-map/model/deskEdit";
import { screenEdited } from "@/features/room-map/model/carryLanding";

import { baseOf, classifyFurniture, modelTop } from "../furnitureModel";
import { hungAnew, pieceNudge, pieceNudges } from "../pieceNudge";

const sofa = { id: "sofa", type: "sofa" as const, x: 1, y: 2, width: 2, height: 0.9 };
const chair = { id: "chair", type: "chair" as const, x: 3, y: 1, width: 0.5, height: 0.5 };
const strip = { stripId: "s", startX: 0, startY: 1, endX: 0, endY: 3, ledCount: 60 };
const built: RoomMapConfig = {
  ...DEFAULT_ROOM_MAP,
  furniture: [sofa, chair],
  usbStrips: [strip],
  tvAnchor: { x: 1.5, y: 0, width: 1.2, height: 0.08 },
};

describe("pieceNudge", () => {
  it("reads a piece, the TV or a strip slid across the floor", () => {
    expect(pieceNudge(built, { ...built, furniture: [{ ...sofa, x: 1.25, y: 1.9 }, chair] })).toEqual({
      objectId: "furniture-sofa",
      dx: 0.25,
      dy: expect.closeTo(-0.1),
    });
    expect(pieceNudge(built, { ...built, tvAnchor: { ...built.tvAnchor!, x: 2 } })).toEqual({ objectId: "tv", dx: 0.5, dy: 0 });
    expect(pieceNudge(built, { ...built, usbStrips: [{ ...strip, startY: 1.5, endY: 3.5 }] })).toEqual({ objectId: "usb-s", dx: 0, dy: 0.5 });
  });

  // Each needs the scene built again: geometry, not a place, changed.
  it("slides a strip on its pole, and draws one that comes onto a column or off it anew", () => {
    const wound = { ...strip, startX: 1, endX: 1, startY: 1, endY: 1, wrap: { diameterMeters: 0.1, turns: 5 } };
    const room = { ...built, usbStrips: [wound], structures: [{ id: "c", kind: "column" as const, x: 2, y: 1, width: 0.4, depth: 0.4 }] };
    const at = (x: number) => ({ ...room, usbStrips: [{ ...wound, startX: x, endX: x }] });
    expect(pieceNudge(room, at(1.1))).toMatchObject({ objectId: "usb-s", dx: expect.closeTo(0.1, 9) });
    expect(pieceNudge(room, at(2))).toBeNull();
    expect(pieceNudge(at(2), room)).toBeNull();
    // As it is drawn: one stored in the wall by an older build stands clear of it.
    expect(pieceNudge(at(0.01), at(0.15))).toMatchObject({ dx: expect.closeTo(0.1, 9) });
  });

  it("stretches a piece as its sizes step, from its middle", () => {
    const at = (patch: object) => pieceNudge(built, { ...built, furniture: [{ ...sofa, ...patch }, chair] });
    expect(at({ width: 3, height: 1.8 })).toEqual({
      objectId: "furniture-sofa",
      dx: 0.5,
      dy: expect.closeTo(0.45),
      reshape: { scaleX: 1.5, scaleY: 1, scaleZ: 2, aboutY: 0, raise: 0 },
    });
    expect(at({ topMeters: modelTop(classifyFurniture(built).get("sofa")!) / 2 })?.reshape).toMatchObject({ scaleX: 1, scaleY: 0.5, scaleZ: 1 });
    // So far that nothing of the piece is left in it, or another piece altogether.
    expect(at({ width: 9 })).toBeNull();
    expect(at({ width: 2.2, type: "bed" })).toBeNull();
  });

  it("is nothing for a turn, a strip's one end, two pieces, or any other key", () => {
    expect(pieceNudge(built, { ...built, furniture: [{ ...sofa, x: 2, rotation: 90 }, chair] })).toBeNull();
    expect(pieceNudge(built, { ...built, usbStrips: [{ ...strip, endY: 3.5 }] })).toBeNull();
    expect(pieceNudge(built, { ...built, furniture: [{ ...sofa, x: 2 }, { ...chair, x: 4 }] })).toBeNull();
    expect(pieceNudge(built, { ...built, furniture: [{ ...sofa, x: 2 }, chair], usbStrips: [{ ...strip }] })).toBeNull();
    expect(pieceNudge(built, { ...built, furniture: [chair, sofa] })).toBeNull();
    expect(pieceNudge(built, { ...built, furniture: [sofa] })).toBeNull();
    expect(pieceNudge(built, { ...built, hueChannels: [] })).toBeNull();
    expect(pieceNudge(built, built)).toBeNull();
    expect(pieceNudge(built, { ...built, tvAnchor: undefined })).toBeNull();
    expect(pieceNudge({ ...built, tvAnchor: undefined }, built)).toBeNull();
    expect(pieceNudge(built, { ...built, furniture: [{ ...sofa, id: "other", x: 2 }, chair] })).toBeNull();
    expect(pieceNudge(built, { ...built, furniture: [{ ...sofa, x: Number.NaN }, chair] })).toBeNull();
    expect(pieceNudge(built, { ...built, usbStrips: [{ ...strip, startY: 1.5, endY: 3.5, corners: [{ x: 0, y: 2 }] }] })).toBeNull();
  });

  it("reads the screen resized or raised a step as a reshape about its built centre", () => {
    const tv = built.tvAnchor!;
    const aboutY = DEFAULT_ROOM_MAP.dimensions.heightMeters * 0.4;
    expect(pieceNudge(built, { ...built, tvAnchor: { ...tv, width: 1.32 } })).toEqual({
      objectId: "tv",
      dx: expect.closeTo(0.06),
      dy: 0,
      reshape: { scaleX: expect.closeTo(1.1), scaleY: expect.closeTo(1.1), aboutY: expect.closeTo(aboutY), raise: 0 },
    });
    expect(pieceNudge(built, { ...built, tvAnchor: { ...tv, mountHeightMeters: aboutY + 0.05 } })).toEqual({
      objectId: "tv",
      dx: 0,
      dy: 0,
      reshape: { scaleX: 1, scaleY: 1, aboutY: expect.closeTo(aboutY), raise: expect.closeTo(0.05) },
    });
  });

  it("builds again for a screen resized too far to stretch, or changed otherwise", () => {
    const tv = built.tvAnchor!;
    expect(pieceNudge(built, { ...built, tvAnchor: { ...tv, width: 6 } })).toBeNull();
    expect(pieceNudge(built, { ...built, tvAnchor: { ...tv, height: 0.3 } })).toBeNull();
    expect(pieceNudge(built, { ...built, tvAnchor: { ...tv, screenKind: "monitor" } })).toBeNull();
    expect(pieceNudge(built, { ...built, tvAnchor: { ...tv, width: 0 } })).toBeNull();
  });

  it("reads a piece stepped back to where the room was built as a nudge of nothing", () => {
    expect(pieceNudge(built, { ...built, furniture: [{ ...sofa }, chair] })).toEqual({ objectId: "furniture-sofa", dx: 0, dy: 0 });
  });
});

describe("pieceNudges", () => {
  const lamp = { channelIndex: 0, x: 0, y: 0, z: 0.2 };
  const room: RoomMapConfig = {
    ...built,
    dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 },
    hueChannels: [lamp],
    structures: [
      { id: "l", kind: "light", x: 2, y: 2, fixture: "spot" },
      { id: "p", kind: "picture", x: 1, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 },
      { id: "w", kind: "window", x: 3, y: 0, width: 1, sillMeters: 0.9, heightMeters: 1.2 },
    ],
  };
  const bent = { ...strip, corners: [{ x: 0, y: 2 }] };

  it("reads one piece as pieceNudge does, and nothing where nothing moved", () => {
    expect(pieceNudges(room, { ...room, furniture: [{ ...sofa, x: 2 }, chair] })).toEqual([{ objectId: "furniture-sofa", dx: 1, dy: 0 }]);
    expect(pieceNudges(room, room)).toBeNull();
    expect(pieceNudges(room, { ...room, hueChannels: [{ ...lamp, x: 0.2 }] })).toBeNull();
  });

  // A held arrow on a group stood still until the key was let go.
  it("reads a group of every kind stepped together", () => {
    const from = { ...room, usbStrips: [bent] };
    const [light, picture, window] = room.structures as { x: number }[];
    const next = {
      ...from,
      laidOut: { template: "tv55", edited: true as const },
      furniture: [{ ...sofa, x: 1.1 }, { ...chair, x: 3.1 }],
      tvAnchor: { ...built.tvAnchor!, x: 1.6 },
      usbStrips: [{ ...bent, startX: 0.1, endX: 0.1, corners: [{ x: 0.1, y: 2 }], ledsPerMeter: null }],
      hueChannels: [{ ...lamp, x: 0.04 }],
      structures: [{ ...light, x: 2.1 }, { ...picture, x: 1.1 }, window] as RoomMapConfig["structures"],
    };
    const nudges = pieceNudges(from, next)!;
    expect(nudges.map((n) => n.objectId)).toEqual(["furniture-sofa", "furniture-chair", "tv", "usb-s", "hue-0", "decor-l", "picture-p"]);
    for (const { dx, dy } of nudges) expect([dx, dy]).toEqual([expect.closeTo(0.1), expect.closeTo(0)]);
  });

  it("slides a strip on its pole with the rest, by where that is drawn, and none onto a column or off it", () => {
    const wound = { ...strip, startX: 1, endX: 1, startY: 1, endY: 1, wrap: { diameterMeters: 0.1, turns: 5 } };
    const from = { ...room, structures: [{ id: "c", kind: "column" as const, x: 2, y: 1, width: 0.4, depth: 0.4 }] };
    const at = (x: number, sofaX = 1): RoomMapConfig => ({ ...from, furniture: [{ ...sofa, x: sofaX }, chair], usbStrips: [{ ...wound, startX: x, endX: x }] });
    const strips = (was: RoomMapConfig, now: RoomMapConfig) => pieceNudges(was, now)?.find((n) => n.objectId === "usb-s");
    expect(strips(at(1), at(1.1, 1.1))).toMatchObject({ dx: expect.closeTo(0.1, 9), dy: 0 });
    // Stored in the wall by an older build, it stands clear of it.
    expect(strips(at(0.01), at(0.15, 1.1))).toMatchObject({ dx: expect.closeTo(0.1, 9) });
    expect(pieceNudges(at(1), at(2, 1.1))).toBeNull();
    expect(pieceNudges(at(2), at(2.3, 1.1))).toBeNull();
    expect(strips(at(2), at(2, 1.1))).toMatchObject({ dx: 0, dy: 0 });
  });

  it("is nothing where one of them did more than move", () => {
    const both = [{ ...sofa, x: 2 }, { ...chair, x: 4 }];
    const [light, picture, window] = room.structures as { x: number; y: number }[];
    for (const change of [
      { furniture: [both[0]!, { ...both[1]!, rotation: 15 }] },
      { furniture: both, dimensions: { ...room.dimensions } },
      { furniture: both, hueChannels: [{ ...lamp, x: 0.1, z: 0.4 }] },
      { furniture: both, usbStrips: [{ ...strip, startY: 1.5 }] },
      { furniture: both, usbStrips: [{ ...strip, startX: 1, endX: 1, ledsPerMeter: 30 }] },
      { furniture: both, tvAnchor: undefined },
      // Round a corner onto the next wall, it hangs turned.
      { furniture: both, structures: [light, { ...picture, x: 0, y: 1 }, window] as RoomMapConfig["structures"] },
      { furniture: both, structures: [light, picture, { ...window, x: 2 }] as RoomMapConfig["structures"] },
    ]) expect(pieceNudges(room, { ...room, ...change })).toBeNull();
  });
});

describe("hungAnew", () => {
  const wide = { id: "w", kind: "window" as const, x: 0, y: 2, width: 1, sillMeters: 0.9, heightMeters: 1.2 };
  const picture = { id: "p", kind: "picture" as const, x: 2, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 };
  const column = { id: "c", kind: "column" as const, x: 2, y: 2, width: 0.3, depth: 0.3 };
  const room = { ...built, structures: [wide, picture, column] };

  it("names what is on a wall and changed, however many", () => {
    expect(hungAnew(room, { ...room, structures: [{ ...wide, width: 1.4 }, { ...picture, x: 2.3 }, column] })).toEqual(new Set(["window-w", "picture-p"]));
    expect(hungAnew(room, { ...room, structures: [wide, { ...picture, bottomMeters: 1.3 }, column] })).toEqual(new Set(["picture-p"]));
  });

  it("is nothing for a column, one more or one less, and anything else that changed with it", () => {
    expect(hungAnew(room, room)).toBeNull();
    expect(hungAnew(room, { ...room, structures: [wide, picture, { ...column, x: 1 }] })).toBeNull();
    expect(hungAnew(room, { ...room, structures: [wide, column] })).toBeNull();
    expect(hungAnew(room, { ...room, structures: [wide, { ...picture, id: "q" }, column] })).toBeNull();
    expect(hungAnew(room, { ...room, structures: [{ ...wide, width: 1.4 }, picture, column], furniture: [] })).toBeNull();
  });
});

describe("what stands on a piece", () => {
  const desk = { id: "desk", type: "table" as const, variant: "desk" as const, x: 1, y: 0.1, width: 1.6, height: 0.7 };
  const speaker = { id: "sp", type: "other" as const, variant: "speaker" as const, x: 1.1, y: 0.2, width: 0.15, height: 0.2 };
  const room: RoomMapConfig = { ...DEFAULT_ROOM_MAP, furniture: [desk, speaker], tvAnchor: { x: 1.5, y: 0.2, width: 0.6, height: 0.05, screenKind: "monitor" } };
  const after = (patch: Partial<RoomMapConfig>): RoomMapConfig => ({ ...room, ...patch });

  it("goes round with it, by one nudge that takes it along", () => {
    const next = after(furnitureEdited(room, "desk", { rotation: 30 }));
    expect(next.furniture[1]).not.toBe(speaker);
    expect(pieceNudges(room, next)).toEqual([{ objectId: "furniture-desk", dx: expect.any(Number), dy: expect.any(Number), turn: expect.closeTo(Math.PI / 6) }]);
    // Something else at another place as well is no turn of the desk.
    const lamp = { id: "l", type: "plant" as const, x: 4, y: 3, width: 0.4, height: 0.4 };
    expect(pieceNudges({ ...room, furniture: [desk, speaker, lamp] }, { ...next, furniture: [...next.furniture, { ...lamp, x: 3 }] })).toBeNull();
  });

  it("rises with its top", () => {
    const tall = modelTop(classifyFurniture(room).get("desk")!);
    const nudges = pieceNudges(room, after(furnitureEdited(room, "desk", { topMeters: tall + 0.2 })))!;
    expect(nudges[0]).toMatchObject({ objectId: "furniture-desk", reshape: { scaleY: expect.closeTo((tall + 0.2) / tall), raise: 0 } });
    expect(new Set(nudges.slice(1).map(({ objectId }) => objectId))).toEqual(new Set(["tv", "furniture-sp"]));
    for (const { reshape } of nudges.slice(1)) expect(reshape).toEqual({ scaleX: 1, scaleY: 1, aboutY: 0, raise: expect.closeTo(0.2) });
  });

  // Built from the desk's top, stretched from the floor it rose off it as its height was dragged.
  it("is stretched from the top it stands on", () => {
    const top = baseOf(classifyFurniture(room).get("sp"));
    expect(top).toBeGreaterThan(0.5);
    const [nudge] = pieceNudges(room, after(furnitureEdited(room, "sp", { topMeters: 0.5 })))!;
    expect(nudge!.reshape).toMatchObject({ aboutY: top, raise: 0 });
  });

  it("is turned with the screen, whose backlight follows it and is drawn as part of it", () => {
    const backlight = { stripId: "b", startX: 1.5, startY: 0.2, endX: 2.1, endY: 0.2, ledCount: 30 };
    const lit: RoomMapConfig = { ...room, usbStrips: [backlight], tvAnchor: { ...room.tvAnchor!, backlightStripId: "b" } };
    const next = { ...lit, ...screenEdited(lit, { rotation: 10 }), usbStrips: [{ ...backlight, startX: 1.6 }] };
    expect(pieceNudges(lit, next)).toEqual([{ objectId: "tv", dx: 0, dy: 0, turn: expect.any(Number) }]);
  });
});
