import { type BoxGeometry, InstancedMesh, Matrix4, Mesh, type MeshBasicMaterial, Scene, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { TAPE_WIDTH } from "../ledTape";
import { type DrawnStrip, drawStrip, stripsTop } from "../strips";

/** 4 × 3 m and 2.6 m high: a plan point is 2 m and 1.5 m off its place in the scene. */
const ROOM: RoomMapConfig = { ...DEFAULT_ROOM_MAP, tvAnchor: undefined, dimensions: { widthMeters: 4, depthMeters: 3, heightMeters: 2.6 }, usbStrips: [] };
const door: UsbStripPlacement = { stripId: "s", startX: 1, startY: 0.01, corners: [{ x: 1, y: 0.01 }, { x: 2, y: 0.01 }], endX: 2, endY: 0.01, mountHeightMeters: 0, rises: [2.1, 2.1, 0], ledCount: 156, ledsPerMeter: 30 };
const shelf: UsbStripPlacement = { stripId: "s", startX: 1, startY: 1, corners: [{ x: 2, y: 1 }, { x: 2, y: 1 }], endX: 1, endY: 1, mountHeightMeters: 0.7, rises: [0, 0.35, 0.35], ledCount: 141, ledsPerMeter: 60 };

const inScene = (drawn: DrawnStrip) => {
  const scene = new Scene();
  scene.add(...drawn.objects);
  scene.updateMatrixWorld(true);
  const chips: InstancedMesh[] = [];
  const dashes: InstancedMesh[] = [];
  scene.traverse((o) => {
    if (o instanceof InstancedMesh) ((o.material as MeshBasicMaterial) === drawn.lit ? chips : dashes).push(o);
  });
  const places = (mesh: InstancedMesh) =>
    Array.from({ length: mesh.count }, (_, i) => {
      const at = new Matrix4();
      mesh.getMatrixAt(i, at);
      return new Vector3().setFromMatrixPosition(at.premultiply(mesh.matrixWorld));
    });
  return { scene, chips, dashes, leds: chips.map(places), bare: dashes.map(places) };
};
/** Which way the LEDs of a leg look, in the room. */
const facing = (chips: InstancedMesh) => new Vector3(0, 0, 1).transformDirection(chips.matrixWorld);

describe("drawStrip — heights", () => {
  it("runs up a door, over it and down, one LED every 1/30 m", () => {
    const { leds } = inScene(drawStrip(door, ROOM)!);
    expect(leds.map((leg) => leg.length)).toEqual([63, 30, 63]);
    const [up, over, down] = leds as [Vector3[], Vector3[], Vector3[]];
    const gaps = leds.flatMap((leg) => leg.slice(1).map((p, i) => p.distanceTo(leg[i]!)));
    for (const gap of gaps) expect(gap).toBeCloseTo(1 / 30, 4);
    expect(up[0]!.toArray()).toEqual([-1, 1 / 60, -1.49].map((v) => expect.closeTo(v, 4)));
    expect(up[62]!.y).toBeCloseTo(2.1 - 1 / 60, 4);
    for (const led of over) expect(led.y).toBeCloseTo(2.1, 6);
    expect(over[0]!.x).toBeLessThan(over[29]!.x);
    expect(down[0]!.y).toBeGreaterThan(down[62]!.y);
    expect(down[62]!.x).toBeCloseTo(0, 4);
  });

  it("lies flat on the wall it goes up, and in the plane of the runs beside it away from one", () => {
    const sides = (strip: UsbStripPlacement) => inScene(drawStrip({ ...strip, ledsPerMeter: null }, ROOM)!).chips.map((c) => facing(c).toArray().map((v) => Math.round(Math.abs(v))));
    expect(sides(door)).toEqual([[0, 0, 1], [0, 0, 1], [0, 0, 1]]);
    // On the left wall: up first, then along it.
    expect(sides({ ...door, startX: 0.01, startY: 2, corners: [{ x: 0.01, y: 2 }], endX: 0.01, endY: 1, rises: [2, 2] })).toEqual([[1, 0, 0], [1, 0, 0]]);
    expect(sides(shelf)).toEqual([[0, 0, 1], [0, 0, 1], [0, 0, 1]]);
    expect(sides({ ...shelf, startX: 2, startY: 1, corners: [{ x: 2, y: 2 }], endX: 2, endY: 2, rises: [0, -0.6] })).toEqual([[1, 0, 0], [1, 0, 0]]);
  });

  it("follows a slope, and draws a strip that only stands", () => {
    const slope = inScene(drawStrip({ stripId: "s", startX: 1, startY: 1, endX: 2, endY: 1, mountHeightMeters: 0.5, rises: [1], ledCount: 85 }, ROOM)!);
    const [leds] = slope.leds;
    expect(leds![84]!.y - leds![0]!.y).toBeCloseTo(leds![84]!.x - leds![0]!.x, 6);
    const post = drawStrip({ stripId: "s", startX: 1, startY: 1, endX: 1, endY: 1, mountHeightMeters: 0, rises: [1.5], ledCount: 90 }, ROOM)!;
    expect(inScene(post).leds[0]).toHaveLength(90);
    expect(post.pick.half[1]).toBeCloseTo(0.75, 9);
    expect(post.pick.centre.y).toBeCloseTo(0.75, 9);
    expect(drawStrip({ stripId: "s", startX: 1, startY: 1, endX: 1, endY: 1, ledCount: 90 }, ROOM)).toBeNull();
  });

  it("dashes the run a tape does not reach, from where it ends to the run's own end", () => {
    const { leds, bare } = inScene(drawStrip({ ...door, ledCount: 141 }, ROOM)!);
    expect(leds.flat()).toHaveLength(141);
    expect(bare).toHaveLength(1);
    expect(bare[0]!.length).toBeGreaterThan(3);
    for (const dash of bare[0]!) {
      expect(dash.x).toBeCloseTo(0, 6);
      expect(dash.y).toBeGreaterThan(0);
      expect(dash.y).toBeLessThan(0.5);
    }
    const lowest = Math.min(...leds.flat().filter((p) => Math.abs(p.x) < 0.01).map((p) => p.y));
    expect(Math.max(...bare[0]!.map((p) => p.y))).toBeLessThan(lowest);
  });

  it("folds tape left over beside its end, away from the strip and lit with it, no LED lost", () => {
    const drawn = drawStrip({ ...shelf, ledCount: 171 }, ROOM)!;
    const { leds, dashes } = inScene(drawn);
    expect(dashes).toEqual([]);
    expect(leds.flat()).toHaveLength(171);
    const folded = leds.slice(3).flat();
    expect(folded).toHaveLength(30);
    for (const led of folded) {
      expect(led.y).toBeGreaterThan(1.05 + TAPE_WIDTH);
      expect(led.y).toBeLessThan(1.25);
      expect(led.x).toBeGreaterThan(-1 - 1e-6);
      expect(led.x).toBeLessThan(-0.7);
    }
    // Down a door's right side it folds to the right, clear of the door.
    const beside = inScene(drawStrip({ ...door, ledCount: 186 }, ROOM)!).leds.slice(3).flat();
    for (const led of beside) expect(led.x).toBeGreaterThan(TAPE_WIDTH);
    // Close under the ceiling there is no room over it.
    const high = inScene(drawStrip({ ...shelf, mountHeightMeters: 2.2, ledCount: 171 }, ROOM)!).leds.slice(3).flat();
    for (const led of high) expect(led.y).toBeLessThan(2.55);
  });

  it("stays between the floor and the ceiling", () => {
    const low = { ...ROOM, dimensions: { ...ROOM.dimensions, heightMeters: 2 } };
    const { leds } = inScene(drawStrip(door, low)!);
    for (const led of leds.flat()) expect(led.y).toBeLessThan(2);
  });

  it("spreads a level strip's LEDs over its run whatever its density says, as it always has", () => {
    const { leds, dashes } = inScene(drawStrip({ ...shelf, rises: undefined, corners: null, endX: 3, ledCount: 60 }, ROOM)!);
    expect(dashes).toEqual([]);
    expect(leds[0]![59]!.x - leds[0]![0]!.x).toBeCloseTo((2 * 59) / 60, 5);
  });

  it("is picked on each of its runs, the bare part too, inside a box round them all", () => {
    const { pick } = drawStrip({ ...door, ledCount: 90 }, ROOM)!;
    expect(pick.legs).toHaveLength(3);
    expect(pick.legs!.map((leg) => leg.tilt ?? 0)).toEqual([Math.PI / 2, 0, -Math.PI / 2]);
    expect(pick.half).toEqual([0.5, 1.05, 0]);
    expect(pick.centre).toEqual({ x: -0.5, y: 1.05, z: -1.49 });
  });

  it("keeps its line and its dashes wide enough to see from afar", () => {
    const drawn = drawStrip({ ...door, ledCount: 141 }, ROOM)!;
    for (const tape of drawn.tapes) tape.setPixelsPerMetre(50);
    const { scene, dashes } = inScene(drawn);
    const { height } = (dashes[0]!.geometry as BoxGeometry).parameters;
    expect(height * dashes[0]!.scale.y * 50).toBeGreaterThanOrEqual(1.5 - 1e-9);
    const lines: Mesh[] = [];
    scene.traverse((o) => {
      if (o instanceof Mesh && !(o instanceof InstancedMesh) && o.material === drawn.lit) lines.push(o);
    });
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line.scale.y * TAPE_WIDTH * 50).toBeCloseTo(2, 6);
  });
});

describe("stripsTop", () => {
  it("is over the highest point a strip with heights has on a wall, and nothing for any other", () => {
    expect(stripsTop({ ...ROOM, usbStrips: [door] }, undefined)).toBeCloseTo(2.2, 9);
    expect(stripsTop({ ...ROOM, usbStrips: [door] }, door)).toBe(0);
    expect(stripsTop({ ...ROOM, usbStrips: [shelf] }, undefined)).toBe(0);
    // Level strips leave the walls as they were, however high.
    expect(stripsTop({ ...ROOM, usbStrips: [{ ...door, rises: undefined, mountHeightMeters: 2.3 }] }, undefined)).toBe(0);
  });
});
