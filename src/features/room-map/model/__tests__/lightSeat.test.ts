import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { hueToPlanMetres, planMetresToHue } from "../hueChannelPosition";
import { placedAt } from "../carryLanding";
import { furnitureEdited } from "../deskEdit";
import { lightHeightMetres, pieceUnder, seatMovedLight } from "../lightSeat";
import { resizeRoom } from "../roomResize";

const room: RoomMapConfig = {
  ...DEFAULT_ROOM_MAP,
  furniture: [{ id: "desk", type: "table", variant: "desk", x: 1, y: 1, width: 1.2, height: 0.6 }],
};
const { widthMeters: W, depthMeters: D, heightMeters: H } = room.dimensions;
const at = (x: number, y: number, metres: number): HueChannelPlacement => ({
  channelIndex: 0,
  ...planMetresToHue(x, y, W, D),
  z: (metres / H) * 2 - 1,
  zOrigin: "user",
});
const moved = (from: HueChannelPlacement, x: number, y: number): HueChannelPlacement => ({ ...from, ...planMetresToHue(x, y, W, D) });

describe("seatMovedLight", () => {
  it("finds the desk under a point and nothing over the floor", () => {
    expect(pieceUnder(room, 1.6, 1.3)?.item.id).toBe("desk");
    expect(pieceUnder(room, 3.5, 3)).toBeNull();
  });

  // A lamp set on a desk was left at floor height, inside the desk, until its height was typed in.
  it("stands a light from the floor on the desk it is moved onto, and back on the floor off it", () => {
    const onFloor = at(3, 3, 0.05);
    const onDesk = seatMovedLight(onFloor, moved(onFloor, 1.6, 1.3), room);
    const top = pieceUnder(room, 1.6, 1.3)!.top;
    expect(lightHeightMetres(onDesk, room)).toBeCloseTo(top + 0.05);
    expect(lightHeightMetres(seatMovedLight(onDesk, moved(onDesk, 3, 3), room), room)).toBeCloseTo(0.05);
  });

  // The stream reads that height: lifted onto the panel, the lamp changed colour as it was carried past.
  it("stands a light carried across a second monitor on the desk it is on", () => {
    const withMonitor: RoomMapConfig = { ...room, furniture: [...room.furniture, { id: "m", type: "other", variant: "monitor", x: 1.3, y: 1.1, width: 0.6, height: 0.2, rotation: 180, topMeters: 0.7 }] };
    const onFloor = at(3, 3, 0.05);
    const onDesk = seatMovedLight(onFloor, moved(onFloor, 1.6, 1.2), withMonitor);
    expect(pieceUnder(withMonitor, 1.6, 1.2)!.item.id).toBe("desk");
    expect(lightHeightMetres(onDesk, withMonitor)).toBeCloseTo(0.755 + 0.05);
  });

  it("leaves a light hung above both where it was", () => {
    const pendant = at(3, 3, 2);
    expect(lightHeightMetres(seatMovedLight(pendant, moved(pendant, 1.6, 1.3), room), room)).toBeCloseTo(2);
  });
});

describe("a lamp on a desk", () => {
  // On the desk, on the computer that stands on it, and on the floor beside it.
  const lamps = [at(1.2, 1.2, 0.9), at(2, 1.3, 1.34), at(3, 3, 0.05)].map((lamp, channelIndex) => ({ ...lamp, channelIndex, channelId: channelIndex }));
  const set: RoomMapConfig = {
    ...room,
    furniture: [...room.furniture, { id: "pc", type: "other", variant: "computer", x: 1.89, y: 1.075, width: 0.22, height: 0.45, onTop: true }],
    hueChannels: lamps,
  };
  const heights = (patch: Partial<RoomMapConfig>) => {
    const after = { ...set, ...patch };
    return after.hueChannels.map((lamp) => Math.round(lightHeightMetres(lamp, after) * 1000) / 1000);
  };

  it("goes where the desk goes", () => {
    const after = { ...set, ...placedAt(set, "furniture-desk", 1.5, 1.4, { hueAreaId: null }) };
    const spots = after.hueChannels.map((lamp) => Object.values(hueToPlanMetres(lamp, W, D)).map((v) => Math.round(v * 1000) / 1000));
    expect(spots).toEqual([[1.7, 1.6], [2.5, 1.7], [3, 3]]);
    expect(heights(after)).toEqual([0.9, 1.34, 0.05]);
  });

  it("goes up and down with the top", () => {
    expect(heights(furnitureEdited(set, "desk", { topMeters: 0.955 }))).toEqual([1.1, 1.54, 0.05]);
  });

  it("keeps its height under another ceiling, and one that hangs its distance from it", () => {
    const hung = { ...lamps[2]!, ...at(3, 2, H - 0.3), channelIndex: 3, channelId: 3 };
    const all = { ...set, hueChannels: [...lamps, hung] };
    const patch = resizeRoom(all, { ...set.dimensions, heightMeters: H + 0.2 }, 100);
    expect(heights(patch)).toEqual([0.9, 1.34, 0.05, Math.round((H - 0.1) * 1000) / 1000]);
  });
});
