import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { deskHangs } from "../deskWall";

const room: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 4, depthMeters: 3, heightMeters: 2.5 } };
/** `w` by `d`, its middle at (`cx`, `cy`). */
const desk = (cx: number, cy: number, w: number, d: number, rotation = 0): FurniturePlacement => ({ id: "d", type: "table", variant: "desk", x: cx - w / 2, y: cy - d / 2, width: w, height: d, rotation });

describe("deskHangs", () => {
  it("hangs from whichever wall is behind it, as it is turned", () => {
    expect(deskHangs(desk(2, 0.3, 1.4, 0.6), "straight", room)).toBe("back");
    expect(deskHangs(desk(3.7, 1.5, 1.4, 0.6, 90), "straight", room)).toBe("back");
    expect(deskHangs(desk(2, 2.7, 1.4, 0.6, 180), "straight", room)).toBe("back");
    expect(deskHangs(desk(0.3, 1.5, 1.4, 0.6, 270), "straight", room)).toBe("back");
  });

  it("hangs a straight one from the wall at its front, and no other shape", () => {
    expect(deskHangs(desk(2, 0.3, 1.4, 0.6, 180), "straight", room)).toBe("front");
    expect(deskHangs(desk(2, 0.3, 1.4, 0.6, 180), "curved", room)).toBeNull();
  });

  it("lets go past a few centimetres, and at an angle", () => {
    expect(deskHangs(desk(2, 0.35, 1.4, 0.6), "straight", room)).toBe("back");
    expect(deskHangs(desk(2, 0.4, 1.4, 0.6), "straight", room)).toBeNull();
    expect(deskHangs(desk(2, 0.35, 1.4, 0.6, 15), "straight", room)).toBeNull();
  });

  it("asks a corner desk for a wall along its wing too", () => {
    expect(deskHangs(desk(0.8, 0.7, 1.6, 1.4), "cornerLeft", room)).toBe("back");
    expect(deskHangs(desk(0.8, 0.7, 1.6, 1.4), "cornerRight", room)).toBeNull();
    expect(deskHangs(desk(3.2, 0.7, 1.6, 1.4), "cornerRight", room)).toBe("back");
    expect(deskHangs(desk(2, 0.7, 1.6, 1.4), "cornerLeft", room)).toBeNull();
  });

  it("follows the outline of a room that is not a rectangle", () => {
    const footprint = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 1.5 }, { x: 2, y: 1.5 }, { x: 2, y: 3 }, { x: 0, y: 3 }];
    expect(deskHangs(desk(3, 1.2, 1.4, 0.6, 180), "straight", { ...room, footprint })).toBe("back");
    expect(deskHangs(desk(3, 1.2, 1.4, 0.6, 180), "straight", room)).toBeNull();
  });
});
