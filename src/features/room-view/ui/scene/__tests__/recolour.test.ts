import type { BufferAttribute, Mesh } from "three";
import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type FurnitureTone, type RoomMapConfig, type RoomSurfaces } from "@/shared/contracts/roomMap";

import { buildRoomScene, type RoomScene } from "../../roomScene";

const room = (tone?: FurnitureTone, surfaces?: RoomSurfaces): RoomMapConfig => ({
  ...DEFAULT_ROOM_MAP,
  dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 },
  furniture: [
    { id: "shelf", type: "storage", variant: "bookshelf", x: 1, y: 0, width: 1, height: 0.32, tone },
    { id: "sofa", type: "sofa", x: 1, y: 2, width: 2, height: 0.9 },
  ],
  surfaces,
});
const build = (config: RoomMapConfig) => buildRoomScene(config, { shadows: false, lambert: true });
/** Every vertex colour of the room, part by part as they were made. */
const colours = (room: RoomScene) => [...room.paint().parts].flatMap(([, runs]) => runs.flatMap(({ colour, start, count }) => [...(colour as BufferAttribute).array.slice(start * 3, (start + count) * 3)]));
const mean = (a: readonly number[], b: readonly number[]) => a.map((v, i) => (v + b[i]!) / 2);

describe("a room painted anew", () => {
  // White is a lacquer, in another mesh than oak: found by its place there, nothing of it went over.
  it("starts in the colours it had, goes over to its own and is there at the end", () => {
    const [before, after] = [build(room()), build(room("white"))];
    const [from, to] = [colours(before), colours(after)];
    const step = after.repaintFrom(before)!;
    expect(colours(after)).toEqual(from);
    step(0.5);
    const half = mean(from, to);
    expect(Math.max(...colours(after).map((v, i) => Math.abs(v - half[i]!)).filter((off) => off > 1e-6), 0)).toBe(0);
    step(1);
    expect(colours(after)).toEqual(to);
  });

  it("does the same for its floor and walls, and nothing where nothing was painted", () => {
    const [plain, painted] = [build(room()), build(room(undefined, { floor: "walnut", walls: "navy" }))];
    expect(painted.repaintFrom(plain)).not.toBeNull();
    expect(build(room()).repaintFrom(build(room()))).toBeNull();
  });

  it("does the same for a zone's lines", () => {
    const zoned = (borderColor: string): RoomMapConfig => ({ ...room(), zones: [{ id: "a", name: "A", entertainmentAreaId: "x", centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.2, scaleY: 0.25, scaleZ: 0.4, channelIndices: [], borderColor }] });
    const [before, after] = [build(zoned("#ff0000")), build(zoned("#0000ff"))];
    const line = () => after.paint().tints.get("a")![0]!.getHex();
    const step = after.repaintFrom(before)!;
    expect(line()).toBe(0xff0000);
    step(1);
    expect(line()).toBe(0x0000ff);
  });

  it("goes on from where it is when another is picked on the way", () => {
    const [oak, white, black] = [build(room()), build(room("white")), build(room("black"))];
    white.repaintFrom(oak)!(0.3);
    const midway = colours(white);
    black.repaintFrom(white);
    expect(colours(black)).toEqual(midway);
  });

  it("is in its own colours at once for a piece taken up, which copies them", () => {
    const [before, after] = [build(room()), build(room("white"))];
    const to = colours(after);
    const step = after.repaintFrom(before)!;
    after.lift("furniture-shelf");
    expect(colours(after)).toEqual(to);
    step(0.5);
    expect(colours(after)).toEqual(to);
  });

  it("uploads only what was painted", () => {
    const [before, after] = [build(room()), build(room("walnut"))];
    after.repaintFrom(before);
    const sent = new Set<BufferAttribute>();
    after.scene.traverse((o) => {
      const colour = (o as Mesh).geometry?.getAttribute("color") as BufferAttribute | undefined;
      if (colour?.updateRanges.length) sent.add(colour);
    });
    expect(sent.size).toBe(1);
  });
});
