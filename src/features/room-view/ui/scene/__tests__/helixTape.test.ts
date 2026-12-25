import { Box3, type BufferAttribute, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, Raycaster, Scene, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import { stripCoil } from "@/features/room-map/model/stripWrap";

import { BLOOM_LAYER, glowPass } from "../bloom";
import { CHIP_DETAIL_PX, TAPE_DEPTH, TAPE_WIDTH } from "../ledTape";
import { drawStrip } from "../strips";

/** 4 × 3 m: a plan point is 2 m and 1.5 m off its place in the scene. */
const ROOM: RoomMapConfig = { ...DEFAULT_ROOM_MAP, tvAnchor: undefined, dimensions: { widthMeters: 4, depthMeters: 3, heightMeters: 2.8 }, usbStrips: [] };
const pole: UsbStripPlacement = { stripId: "p", startX: 1, startY: 1, endX: 1, endY: 1, ledCount: 180, ledsPerMeter: 60, wrap: { diameterMeters: 0.1, turns: 5 } };
const column = { id: "c", kind: "column" as const, x: 3, y: 2, width: 0.4, depth: 0.3 };

const drawn = (strip = pole, room = ROOM) => {
  const lit = new MeshBasicMaterial();
  const shown = drawStrip(strip, room, undefined, lit)!;
  const scene = new Scene();
  scene.add(...shown.objects);
  scene.updateMatrixWorld(true);
  const meshes: Mesh[] = [];
  scene.traverse((o) => void (o instanceof Mesh && meshes.push(o)));
  const chips = meshes.find((m): m is InstancedMesh => m instanceof InstancedMesh)!;
  const at = new Matrix4();
  const leds = Array.from({ length: chips.count }, (_, i) => {
    chips.getMatrixAt(i, at);
    return new Vector3().setFromMatrixPosition(at);
  });
  const turnOf = (i: number) => {
    chips.getMatrixAt(i, at);
    const [way, up, back] = [new Vector3(), new Vector3(), new Vector3()];
    at.extractBasis(way, up, back);
    return { way, up, back };
  };
  const line = meshes.find((m) => !(m instanceof InstancedMesh) && m.layers.isEnabled(BLOOM_LAYER))!;
  return { shown, scene, meshes, chips, leds, turnOf, line, coil: stripCoil(room, strip)! };
};

describe("drawStrip — round a pole", () => {
  it("winds one LED each 1/60 m up the pole, all of them flat on it and at an even climb", () => {
    const { leds, coil, turnOf } = drawn();
    expect(leds).toHaveLength(180);
    const off = 0.05 + TAPE_DEPTH / 2;
    leds.forEach((led, i) => {
      expect(Math.hypot(led.x + 1, led.z + 0.5)).toBeCloseTo(off, 2);
      expect(led.y).toBeCloseTo(coil.start + (coil.climb * (i + 0.5)) / 180, 6);
      const { way, up, back } = turnOf(i);
      // Its face straight out of the pole, and none of them mirrored.
      expect(new Vector3(led.x + 1, 0, led.z + 0.5).normalize().dot(back)).toBeCloseTo(-1, 3);
      expect(new Vector3().crossVectors(way, up).dot(back)).toBeCloseTo(1, 6);
      if (i > 0) expect(Math.abs(led.distanceTo(leds[i - 1]!) - 1 / 60)).toBeLessThan(0.0006);
    });
    expect(leds[36]!.x).toBeCloseTo(leds[0]!.x, 2);
  });

  it("draws the pole under it, from the floor to just over the tape", () => {
    const { shown, coil } = drawn();
    const box = new Box3().setFromObject(shown.objects[1]!);
    expect(box.min.y).toBeCloseTo(0, 6);
    expect(box.max.y).toBeCloseTo(coil.start + coil.climb + 0.06, 6);
    expect((box.min.x + box.max.x) / 2).toBeCloseTo(-1, 6);
    expect(box.max.x - box.min.x).toBeCloseTo(0.1, 3);
    expect(shown.pick).toMatchObject({ centre: { x: -1, z: -0.5 }, angle: 0 });
    expect(shown.pick.half[0]).toBeCloseTo(0.054, 6);
    expect(shown.pick.half[1]).toBeCloseTo(coil.climb / 2 + TAPE_WIDTH / 2, 6);
  });

  it("goes round a column of the room on its own faces, turned as it is, with no pole", () => {
    const room = { ...ROOM, structures: [{ ...column, rotation: 30 }] };
    const { shown, leds, coil } = drawn({ ...pole, startX: 3, startY: 2 }, room);
    expect(shown.objects).toHaveLength(1);
    expect(coil.pole.column).toBe("c");
    const [c, s] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
    for (const { x, z } of leds) {
      const [dx, dz] = [x - 1, z - 0.5];
      const [u, v] = [Math.abs(dx * c + dz * s), Math.abs(dz * c - dx * s)];
      expect(Math.max(u - 0.2, v - 0.15)).toBeGreaterThan(0);
      expect(Math.hypot(Math.max(0, u - 0.2), Math.max(0, v - 0.15))).toBeLessThan(TAPE_DEPTH);
    }
    expect(shown.pick.angle).toBeCloseTo(Math.PI / 6, 9);
  });

  it("is seen from outside: a ray at the pole meets the tape's face before the pole", () => {
    const { scene, line, leds } = drawn();
    const led = leds[90]!;
    const out = new Vector3(led.x + 1, 0, led.z + 0.5).normalize();
    const ray = new Raycaster(led.clone().addScaledVector(out, 1), out.clone().negate());
    ray.layers.enable(BLOOM_LAYER);
    expect(ray.intersectObject(scene, true).find(({ object }) => object.visible)?.object).toBe(line);
  });

  it("is one line from afar, as wide as a straight one there and wider in the glow, its climb untouched", () => {
    const { shown, chips, line, coil } = drawn();
    const [tape] = shown.tapes;
    /** What of the line is drawn now: how high it reaches, and how wide it is. */
    const seen = () => {
      const position = line.geometry.getAttribute("position");
      const { start, count } = line.geometry.drawRange;
      const used = [...new Set(Array.from({ length: count }, (_, i) => line.geometry.index!.getX(start + i)))];
      const ys = used.map((i) => position.getY(i));
      const [top, bottom] = [used[0]!, used[0]! + 3].map((i) => new Vector3().fromBufferAttribute(position, i));
      return { height: Math.max(...ys) - Math.min(...ys), wide: top!.distanceTo(bottom!) };
    };
    expect(tape!.setPixelsPerMetre(CHIP_DETAIL_PX * 60 + 1)).toBe(true);
    expect([line.visible, chips.visible]).toEqual([false, true]);
    expect(seen().height).toBeCloseTo(coil.climb + TAPE_WIDTH * 0.52, 2);
    tape!.setPixelsPerMetre(50);
    expect([line.visible, chips.visible]).toEqual([true, false]);
    // 2 px at 50 to the metre is 4 cm, more than three times the tape.
    expect(seen().wide).toBeCloseTo(0.04, 6);
    expect(seen().height).toBeLessThan(coil.climb + 0.05);
    // A turn of the view lays nothing again.
    const positions = line.geometry.getAttribute("position") as BufferAttribute;
    const laid = positions.version;
    tape!.setPixelsPerMetre(50);
    expect(positions.version).toBe(laid);
    const draw = (hook: "onBeforeRender" | "onAfterRender") => line[hook](...([] as unknown as Parameters<Mesh["onBeforeRender"]>));
    glowPass.on = true;
    draw("onBeforeRender");
    expect(seen().wide).toBeCloseTo(2.4 * 0.04, 6);
    draw("onAfterRender");
    glowPass.on = false;
    expect(seen().wide).toBeCloseTo(0.04, 6);
  });

  // The picture of a strip says which LED each place of it has, off the tape too.
  it("counts its LEDs over the whole strip, those the room is too low for among them", () => {
    const runs = (strip = pole) => Array.from(drawn(strip).chips.geometry.getAttribute("lmRun").array);
    runs().forEach((run, i) => expect(run).toBeCloseTo((i + 0.5) / 180, 5));
    const long = runs({ ...pole, ledCount: 1000, ledsPerMeter: 20, wrap: { diameterMeters: 0.05, turns: 100 } });
    long.forEach((run, i) => expect(run).toBeCloseTo((i + 0.5) / 1000, 5));
  });

  it("leaves out the LEDs of a tape the room is too low for", () => {
    const long = { ...pole, ledCount: 1000, ledsPerMeter: 20, wrap: { diameterMeters: 0.05, turns: 100 } };
    const { chips, coil } = drawn(long);
    expect(chips.count).toBe(Math.round(coil.taped * 20));
    expect(chips.count).toBeLessThan(1000);
  });
});
