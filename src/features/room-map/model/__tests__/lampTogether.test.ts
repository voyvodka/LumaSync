import { describe, expect, it } from "vitest";

import type { LampFamily } from "@/features/room-view/model/lampFamily";
import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type HueZone, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { hueToPlanMetres, metresToHue, planMetresToHue, resolveHueChannelWorld, resolveHueChannelWorldZ } from "../hueChannelPosition";
import { inLamps, withSegments } from "../hueLamps";
import { broughtTogether, isLampApart, lampSpots } from "../lampTogether";
import { buildFootprint } from "../roomFootprint";

type Spot = readonly [x: number, y: number, z: number];
const [W, D, H] = [5, 4, 2.5];
const LAMP = "lamp";

/** A lamp by the places of its zones in metres, and a bulb beside it. */
const roomOf = (spots: readonly Spot[], over: (i: number) => Partial<HueChannelPlacement> = () => ({})): RoomMapConfig => ({
  ...DEFAULT_ROOM_MAP,
  tvAnchor: undefined,
  furniture: [],
  dimensions: { widthMeters: W, depthMeters: D, heightMeters: H },
  hueChannels: [
    ...spots.map(([x, y, z], i): HueChannelPlacement => ({ channelIndex: i, lightKey: `${LAMP}:${i}`, ...planMetresToHue(x, y, W, D), z: metresToHue(z, H), zOrigin: "bridge", ...over(i) })),
    { channelIndex: 9, lightKey: "bulb:0", x: 0.5, y: 0.5, z: 0 },
  ],
});
const lampIn = (room: RoomMapConfig) => inLamps(room).hueChannels[0]!;
const isApart = (room: RoomMapConfig, family: LampFamily) => isLampApart(lampSpots(lampIn(room), inLamps(room)), family);
const together = (room: RoomMapConfig, family: LampFamily): RoomMapConfig => {
  const patch = broughtTogether(inLamps(room), 0, family, null);
  expect(patch).not.toBeNull();
  return { ...room, ...withSegments(room, patch!) };
};
const spotsOf = (room: RoomMapConfig): Spot[] =>
  room.hueChannels.slice(0, -1).map((one) => {
    const { x, y } = hueToPlanMetres(resolveHueChannelWorld(one, room.zones), W, D);
    return [x, y, ((resolveHueChannelWorldZ(one, room.zones) + 1) / 2) * H];
  });
const expectSpots = (room: RoomMapConfig, want: readonly Spot[]) => expect(spotsOf(room)).toEqual(want.map((spot) => spot.map((v) => expect.closeTo(v, 6))));

describe("a rigid lamp with a zone carried off", () => {
  const torn = roomOf([[1, 1, 1], [1.5, 1, 1], [3.5, 1, 1]]);

  it("has its zones along its body again, round the same middle and the way it lay", () => {
    expect(isApart(torn, "tube")).toBe(true);
    const back = together(torn, "tube");
    const third = 1.377 / 3;
    expectSpots(back, [[2 - third, 1, 1], [2, 1, 1], [2 + third, 1, 1]]);
    expect(back.hueChannels[3]).toBe(torn.hueChannels[3]);
    expect(isApart(back, "tube")).toBe(false);
    expect(broughtTogether(inLamps(back), 0, "tube", null)).toBeNull();
  });

  it("stands a Signe's up its pole, from its foot or from its head as they were", () => {
    const third = 1.37 / 3;
    expectSpots(together(roomOf([[1, 1, 0.2], [1, 1, 0.8], [2.5, 2.5, 1.3]]), "signe"), [[1.5, 1.5, 0.74 - third], [1.5, 1.5, 0.74], [1.5, 1.5, 0.74 + third]]);
    expectSpots(together(roomOf([[1, 1, 1.3], [1, 1, 0.8], [2.5, 2.5, 0.2]]), "signe"), [[1.5, 1.5, 0.74 + third], [1.5, 1.5, 0.74], [1.5, 1.5, 0.74 - third]]);
  });

  it("stands them up the short one's pole on a table, as it is drawn there", () => {
    const table = { ...roomOf([[1, 1, 0.8], [1, 1, 1], [2, 1, 1.3]]), furniture: [{ id: "t", type: "table" as const, x: 1, y: 0.5, width: 1, height: 1 }] };
    const [low, , high] = spotsOf(together(table, "signe"));
    expect(high![2] - low![2]).toBeCloseTo((0.53 * 2) / 3);
    expect(low![2]).toBeGreaterThan(0.7);
  });

  it("puts all of a round lamp's in its middle, and leaves a height nobody knows", () => {
    expectSpots(together(roomOf([[1, 1, 1], [3, 1, 2]]), "ceiling"), [[2, 1, 1.5], [2, 1, 1.5]]);
    const unknown = together(roomOf([[1, 1, 1], [3, 1, 2]], () => ({ zOrigin: undefined })), "ceiling");
    expect(spotsOf(unknown).map(([, , z]) => z)).toEqual([expect.closeTo(1), expect.closeTo(2)]);
  });

  it("is not offered where the bridge only has them a little further apart, or on one spot", () => {
    for (const spots of [[[1, 1, 1], [2, 1, 1], [3.2, 1, 1]], [[1, 1, 1], [1, 1, 1]]] as Spot[][]) {
      expect(isApart(roomOf(spots), "tube")).toBe(false);
      expect(broughtTogether(inLamps(roomOf(spots)), 0, "tube", null)).toBeNull();
    }
  });

  it("comes in from the walls whole, an inner one too", () => {
    const footprint = buildFootprint({ kind: "L", corner: "bottomRight", width: 2, depth: 2 }, torn.dimensions);
    const room = { ...roomOf([[2.2, 3, 1], [2.95, 2.1, 1], [2.95, 3, 1]]), footprint };
    const spots = spotsOf(together(room, "tube"));
    expect(spots.every(([x, y]) => x <= 3 + 2e-3 || y <= 2 + 2e-3)).toBe(true);
    expect(Math.hypot(spots[2]![0] - spots[0]![0], spots[2]![1] - spots[0]![1])).toBeCloseTo((1.377 * 2) / 3);
  });

  it("lets a zone out of its cube where the lamp is not in it", () => {
    const cube: HueZone = { id: "c", name: "c", entertainmentAreaId: "a", centerX: 0.4, centerY: 0.5, centerZ: 0, scaleX: 0.2, scaleY: 0.25, scaleZ: 0.4, channelIndices: [2] };
    const room = { ...roomOf([[1, 1, 1], [1.5, 1, 1], [3.5, 1, 1]], (i) => (i === 2 ? { zoneId: "c", zoneRelativePosition: { x: 0, y: 0, z: -0.5 } } : {})), zones: [cube] };
    const back = together(room, "tube");
    expect(back.hueChannels.some((one) => one.zoneId || one.zoneRelativePosition)).toBe(false);
    expect(back.zones[0]!.channelIndices).toEqual([]);
    expectSpots(back, spotsOf(together(torn, "tube")));
  });

  it("does nothing with a locked one", () => {
    expect(broughtTogether(inLamps(roomOf([[1, 1, 1], [1.5, 1, 1], [3.5, 1, 1]], (i) => ({ locked: i === 2 }))), 0, "tube", null)).toBeNull();
  });
});

describe("a strip with a zone carried off", () => {
  const straight: Spot[] = [[0.5, 1, 1], [1, 1, 1], [1.5, 1, 1], [2, 1, 1], [2.5, 1, 1]];
  const without = (spots: Spot[], ...gone: number[]) => spots.map((spot, i): Spot => (gone.includes(i) ? [4 - 0.2 * i, 3.5, 0.3] : spot));

  it.each([[[0]], [[2]], [[4]], [[3, 4]], [[0, 1]]])("lies where it lay with %j put back", (gone) => {
    const torn = roomOf(without(straight, ...gone));
    expect(isApart(torn, "lightstrip")).toBe(true);
    expectSpots(together(torn, "lightstrip"), straight);
  });

  const roundScreen: Spot[] = [[1, 0.1, 0.8], [1, 0.1, 1.2], [1.4, 0.1, 1.4], [1.8, 0.1, 1.4], [2.2, 0.1, 1.4], [2.6, 0.1, 1.2], [2.6, 0.1, 0.8]];
  it("keeps its bends, and is not taken for torn by them", () => {
    expect(isApart(roomOf(roundScreen), "lightstrip")).toBe(false);
    expect(isApart(roomOf([[1, 1, 1], [2, 1, 1], [2, 2, 1]]), "lightstrip")).toBe(false);
    expectSpots(together(roomOf(without(roundScreen, 3)), "lightstrip"), roundScreen);
  });

  it("is one line where too many of its zones are gone to say more", () => {
    const torn = roomOf([[0.5, 1, 1], [4.5, 3.5, 1], [1, 1, 1], [1.5, 1, 1], [0.3, 3.8, 1], [4.6, 0.3, 1]]);
    const back = together(torn, "lightstrip");
    expect(isApart(back, "lightstrip")).toBe(false);
  });

  it("is drawn in where the room is too short for it, and lies level where it would go through the floor", () => {
    const wide = together(roomOf([[0.2, 1, 1], [1.4, 1, 1], [2.6, 1, 1], [3.8, 1, 1], [4.9, 1, 1], [4.9, 3.6, 1]]), "lightstrip");
    const xs = spotsOf(wide).map(([x]) => x);
    expect([Math.min(...xs) >= 0, Math.max(...xs) <= W]).toEqual([true, true]);
    expect(isApart(wide, "lightstrip")).toBe(false);
    const down = spotsOf(together(roomOf([[1, 1, 1.6], [1, 1, 1], [1, 1, 0.4], [4, 3, 1]]), "lightstrip"));
    expect(new Set(down.map(([, , z]) => Math.round(z * 1000))).size).toBe(1);
  });

  it("goes back into the middle of three, where the two others say", () => {
    expectSpots(together(roomOf([[1, 1, 1], [3, 3, 1], [2, 1, 1]]), "lightstrip"), [[1, 1, 1], [1.5, 1, 1], [2, 1, 1]]);
  });

  it("of two zones is as long as it is sold, once they are further than any is", () => {
    expect(isApart(roomOf([[1, 1, 1], [3.5, 1, 1]]), "lightstrip")).toBe(false);
    expectSpots(together(roomOf([[0.5, 1, 1], [4.5, 1, 1]]), "lightstrip"), [[2, 1, 1], [3, 1, 1]]);
  });
});
