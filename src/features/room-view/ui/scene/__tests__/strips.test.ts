import { type BoxGeometry, InstancedMesh, Matrix4, Mesh, type MeshBasicMaterial, Scene, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { BLOOM_LAYER } from "../bloom";
import { TAPE_DEPTH, TAPE_WIDTH } from "../ledTape";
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

/** Which part of the strip each LED drawn is, tape by tape. */
const runs = (chips: InstancedMesh[]) => chips.map((tape) => Array.from(tape.geometry.getAttribute("lmRun").array));

describe("drawStrip — whose colour each LED has", () => {
  it("counts on round the corners, from the start to the end", () => {
    const { chips } = inScene(drawStrip(door, ROOM)!);
    const all = runs(chips).flat();
    expect(all).toHaveLength(156);
    all.forEach((run, i) => expect(run).toBeCloseTo((i + 0.5) / 156, 5));
  });

  // The rows come back from the end and go out again, so the next LED is always beside the last.
  it("goes to and fro through what is folded beside the end", () => {
    const { chips, leds } = inScene(drawStrip({ stripId: "s", startX: 1, startY: 1, corners: [{ x: 2, y: 1 }], endX: 2, endY: 2, mountHeightMeters: 0.5, ledCount: 180, ledsPerMeter: 60 }, ROOM)!);
    const lit = runs(chips).flatMap((tape, t) => tape.map((run, i) => ({ run, at: leds[t]![i]! }))).sort((a, b) => a.run - b.run);
    expect(lit).toHaveLength(180);
    lit.forEach(({ run }, i) => expect(run).toBeCloseTo((i + 0.5) / 180, 4));
    for (let i = 1; i < lit.length; i++) expect(lit[i]!.at.distanceTo(lit[i - 1]!.at)).toBeLessThan(0.04);
  });
});

describe("drawStrip — what LED Setup leaves over", () => {
  const over = (strip: UsbStripPlacement, spare: number) => {
    const drawn = drawStrip(strip, ROOM, undefined, undefined, false, spare)!;
    const { chips, leds, dashes, bare, scene } = inScene(drawn);
    const glowing: unknown[] = [];
    scene.traverse((o) => o.layers.isEnabled(BLOOM_LAYER) && glowing.push((o as Mesh).material));
    return { lit: runs(chips).flat(), leds: leds.flat(), dark: bare.flat(), darkOnes: dashes, glowing: glowing.filter((material) => material !== drawn.lit) };
  };

  it("is there and gets no light, on the runs, in the fold and in the middle of either", () => {
    const folded: UsbStripPlacement = { ...shelf, ledCount: 171 };
    for (const [strip, spare] of [[door, 30], [door, 100], [folded, 30], [folded, 12], [folded, 60]] as const) {
      const all = inScene(drawStrip(strip, ROOM)!).leds.flat();
      const { lit, leds, dark, glowing } = over(strip, spare);
      expect([leds.length, dark.length]).toEqual([strip.ledCount - spare, spare]);
      // Every LED is where it was: the leftover is the strip's end, not a piece of its own.
      const key = (p: Vector3) => p.toArray().map((v) => v.toFixed(3)).join();
      expect([...leds, ...dark].map(key).sort()).toEqual(all.map(key).sort());
      // The colours that come are those of the LEDs that are lit.
      [...lit].sort((a, b) => a - b).forEach((run, i) => expect(run).toBeCloseTo((i + 0.5) / lit.length, 4));
      expect(glowing).toEqual([]);
    }
  });

  it("is the upper end of one round a pole", () => {
    const wound: UsbStripPlacement = { stripId: "s", startX: 2, startY: 1.5, endX: 2.3, endY: 1.5, ledCount: 120, ledsPerMeter: 60, mountHeightMeters: 0.4, wrap: { diameterMeters: 0.1, turns: 5 } };
    const all = inScene(drawStrip(wound, ROOM)!).leds.flat();
    const { lit, leds, dark, glowing } = over(wound, 40);
    expect([leds.length, dark.length]).toEqual([80, 40]);
    [...leds, ...dark].forEach((led, i) => expect(led.distanceTo(all[i]!)).toBeLessThan(1e-3));
    expect(lit[79]).toBeCloseTo(79.5 / 80, 4);
    expect(glowing).toEqual([]);
  });
});

describe("drawStrip — heights", () => {
  it("runs up a door, over it and down, one LED every 1/30 m", () => {
    const { leds } = inScene(drawStrip(door, ROOM)!);
    expect(leds.map((leg) => leg.length)).toEqual([63, 30, 63]);
    const [up, over, down] = leds as [Vector3[], Vector3[], Vector3[]];
    const gaps = leds.flatMap((leg) => leg.slice(1).map((p, i) => p.distanceTo(leg[i]!)));
    for (const gap of gaps) expect(gap).toBeCloseTo(1 / 30, 4);
    expect(up[0]!.toArray()).toEqual([-1, 1 / 60, -1.4835].map((v) => expect.closeTo(v, 4)));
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

  it("folds the tape left over upwards at the skirting and the floor", () => {
    const over = (strip: UsbStripPlacement) => {
      const { leds } = inScene(drawStrip(strip, ROOM)!);
      return leds.slice(2).flat();
    };
    // Down a wall and along its skirting, 7 cm high and 1.4 cm out.
    const along: UsbStripPlacement = { stripId: "s", startX: 0.01, startY: 2.5, corners: [{ x: 0.01, y: 2.5 }], endX: 0.01, endY: 1.6, mountHeightMeters: 1, rises: [-0.92, -0.92], ledCount: 200, ledsPerMeter: 60 };
    expect(over(along).length).toBeGreaterThan(80);
    for (const led of over(along)) expect(led.y).toBeGreaterThan(0.08);
    // Off the wall, sloping down to 5 cm.
    const slope: UsbStripPlacement = { ...along, startX: 1, startY: 1, corners: [{ x: 2, y: 1 }], endX: 3, endY: 1, mountHeightMeters: 0.7, rises: [0, -0.65] };
    for (const led of over(slope)) expect(led.y).toBeGreaterThan(TAPE_WIDTH / 2);
  });

  it("folds the tape left over into the room, not through the wall it lies along", () => {
    const corner: UsbStripPlacement = { stripId: "s", startX: 2.5, startY: 0.02, corners: [{ x: 0.02, y: 0.02 }], endX: 0.02, endY: 1.2, mountHeightMeters: 0, ledCount: 300, ledsPerMeter: 60 };
    for (const led of inScene(drawStrip(corner, ROOM)!).leds.flat()) expect(led.x).toBeGreaterThan(-2);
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

  // The card said how much was over and the room spread every LED over the desk's edge.
  it("keeps the LEDs of a bent level strip at its density too: what is over is folded, what is missing dashed", () => {
    const desk: UsbStripPlacement = { stripId: "s", startX: 1, startY: 0.1, corners: [{ x: 1, y: 0.8 }, { x: 2.6, y: 0.8 }], endX: 2.6, endY: 0.1, mountHeightMeters: 0.73, ledCount: 300, ledsPerMeter: 60 };
    const { leds, dashes } = inScene(drawStrip(desk, ROOM)!);
    expect(leds.flat()).toHaveLength(300);
    expect(leds.slice(0, 3).flat()).toHaveLength(180);
    expect(dashes).toEqual([]);
    expect(inScene(drawStrip({ ...desk, ledCount: 150 }, ROOM)!).dashes).toHaveLength(1);
    expect(inScene(drawStrip({ ...desk, ledsPerMeter: null }, ROOM)!).leds).toHaveLength(3);
  });

  // A frame 5 cm wide stands 2 cm off the wall and the tape 1 cm: along a door it was gone.
  it("runs on the face of a door's or a window's frame, the whole of it on that wall in one plane", () => {
    const out = (strip: UsbStripPlacement, config: RoomMapConfig) => inScene(drawStrip(strip, config)!).leds.map((leg) => leg[0]!.z + 1.5);
    const framed: RoomMapConfig = { ...ROOM, structures: [{ id: "d", kind: "door", x: 1.5, y: 0, width: 0.93, heightMeters: 2, hinge: "left", swing: "out" }] };
    for (const z of out(door, framed)) expect(z).toBeGreaterThan(0.02 + TAPE_DEPTH / 2);
    for (const z of out(door, framed)) expect(z).toBeLessThan(0.03);
    // Clear of it, it lies on the skirting it starts at.
    const wide = { ...door, startX: 0.5, corners: [{ x: 0.5, y: 0.01 }, { x: 2.5, y: 0.01 }], endX: 2.5 };
    for (const z of out(wide, framed)) expect(z).toBeCloseTo(0.0165, 6);
    const glass: RoomMapConfig = { ...ROOM, structures: [{ id: "w", kind: "window", x: 1.5, y: 0, width: 1.4, sillMeters: 0.9, heightMeters: 1.2 }] };
    const level: UsbStripPlacement = { stripId: "s", startX: 0.5, startY: 0.01, endX: 2.5, endY: 0.01, mountHeightMeters: 1.5, ledCount: 60 };
    expect(out(level, glass)[0]).toBeGreaterThan(0.03 + TAPE_DEPTH / 2);
    expect(out({ ...level, mountHeightMeters: 0.5 }, glass)[0]).toBeCloseTo(0.01, 6);
  });

  // The sill board stands 9 cm out: a run just under the window was drawn inside it.
  it("runs on the front edge of a window's sill board, the runs up the window's sides ending on it", () => {
    const at = (strip: UsbStripPlacement, curtains?: "open" | "closed") => {
      const glass: RoomMapConfig = { ...ROOM, structures: [{ id: "w", kind: "window", x: 1.5, y: 0, width: 1.4, sillMeters: 0.9, heightMeters: 1.2, ...(curtains && { curtains }) }] };
      return inScene(drawStrip(strip, glass)!).leds.map((leg) => leg[0]!.z + 1.5);
    };
    const level: UsbStripPlacement = { stripId: "s", startX: 0.5, startY: 0.01, endX: 2.5, endY: 0.01, mountHeightMeters: 0.88, ledCount: 60 };
    for (const mountHeightMeters of [0.866, 0.88, 0.893]) {
      expect(at({ ...level, mountHeightMeters })[0]).toBeGreaterThan(0.09 + TAPE_DEPTH / 2);
      expect(at({ ...level, mountHeightMeters })[0]).toBeLessThan(0.095);
    }
    // On the board and against the frame from its top up; under it, beside it and in front of it as it is.
    expect(at({ ...level, mountHeightMeters: 0.902 })[0]).toBeCloseTo(0.0325, 6);
    expect(at({ ...level, mountHeightMeters: 0.85 })[0]).toBeCloseTo(0.01, 6);
    expect(at({ ...level, startX: 2.3, endX: 3 })[0]).toBeCloseTo(0.01, 6);
    expect(at({ ...level, startY: 0.12, endY: 0.12 })[0]).toBeCloseTo(0.12, 6);
    // Behind curtains it is 5 cm deep, and closed ones hang before none.
    expect(at(level, "open")[0]).toBeCloseTo(0.0525, 6);
    expect(at(level, "closed")[0]).toBeCloseTo(0.01, 6);
    const round: UsbStripPlacement = { ...level, startX: 0.77, corners: [{ x: 0.77, y: 0.01 }, { x: 2.23, y: 0.01 }, { x: 2.23, y: 0.01 }], endX: 0.77, rises: [1.25, 1.25, 0, 0], ledCount: 200 };
    expect(at(round)).toEqual([0.01, 0.01, 0.01, 0.0925].map((v) => expect.closeTo(v, 6)));
    // Wider than the board, it keeps its corners.
    const wide = { ...round, startX: 0.5, corners: [{ x: 0.5, y: 0.01 }, { x: 2.5, y: 0.01 }, { x: 2.5, y: 0.01 }], endX: 0.5 };
    expect(at(wide)).toEqual([0.0925, 0.0925, 0.0925, 0.0925].map((v) => expect.closeTo(v, 6)));
  });

  // Taped lower than the skirting is high it lay inside it.
  it("runs on the skirting's face where it is lower than that", () => {
    const low: UsbStripPlacement = { stripId: "s", startX: 0.5, startY: 0.01, endX: 2.5, endY: 0.01, mountHeightMeters: 0.045, ledCount: 60 };
    const out = (strip: UsbStripPlacement) => inScene(drawStrip(strip, ROOM)!).leds[0]![0]!.z + 1.5;
    expect(out(low)).toBeGreaterThan(0.014 + TAPE_DEPTH / 2);
    expect(out(low)).toBeLessThan(0.02);
    expect(out({ ...low, mountHeightMeters: 0 })).toBeGreaterThan(0.014 + TAPE_WIDTH / 2);
    expect(out({ ...low, mountHeightMeters: 0.08 })).toBeCloseTo(0.01, 6);
    // On the far wall's own line, still to the room's side of it.
    expect(out({ ...low, startY: 3, endY: 3 })).toBeLessThan(3 - 0.014 - TAPE_DEPTH / 2);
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
