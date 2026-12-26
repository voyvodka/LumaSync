import { type Material, type Mesh, OrthographicCamera, type Scene, ShaderLib } from "three";
import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type FloorFinish, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { buildRoomScene } from "../../roomScene";
import { EDIT_KIT } from "../editKit";
import { FLOOR_NAME } from "../environment";
import { createFloorLaying, landing, LAY_MS } from "../floorLaying";

const ROOM = { width: 5, depth: 4 };
const CORNER = { x: -2.5, z: -2 };
const roomOf = (floor: FloorFinish): RoomMapConfig => ({
  ...DEFAULT_ROOM_MAP,
  dimensions: { widthMeters: ROOM.width, depthMeters: ROOM.depth, heightMeters: 2.5 },
  surfaces: { floor },
});
const sceneOf = (floor: FloorFinish) => buildRoomScene(roomOf(floor), { lambert: true, shadows: false }).scene;
const floorOf = (scene: Scene) => scene.getObjectByName(FLOOR_NAME) as Mesh;
/** The floors in `scene` from the top down, by how far under the room's own they lie. */
const under = (scene: Scene) => scene.children.filter((child) => child.position.y < 0 && child.position.y > -0.03);

/** Compiled as the renderer does, for what the edits put in. */
function compiled(mesh: Mesh) {
  const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: ShaderLib.lambert.vertexShader, fragmentShader: ShaderLib.lambert.fragmentShader };
  (mesh.material as Material).onBeforeCompile(shader as never, null as never);
  return shader;
}
const corner = () => {
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  camera.position.set(5, 5, 5);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
};
/** Runs it for `ms` in frames of a sixtieth. */
const run = (laying: ReturnType<typeof createFloorLaying>, ms: number, from = 0) => {
  let going = laying.step(from);
  for (let t = 16; t <= ms + 16; t += 16) going = laying.step(from + t);
  return going;
};

describe("the order a floor is laid in", () => {
  it("lays boards row by row from the spot, each row along from its wall", () => {
    const at = (x: number, z: number) => landing("rows", { x, z }, CORNER, ROOM, false);
    expect(at(-2, -1.9)).toBeLessThan(at(-2, -1));
    expect(at(-2, -1.9)).toBeLessThan(at(1, -1.9));
    // One row over, a board near the wall is down before the far end of the row before it.
    expect(at(-2, -1.7)).toBeLessThan(at(2, -1.9));
  });

  it("lays herringbone zigzag by zigzag: along one, all of them near each other in time", () => {
    const at = (x: number, z: number) => landing("zigzag", { x, z }, CORNER, ROOM, false);
    const along = Math.abs(at(-1.2, -1.7) - at(-2.0, -0.9));
    expect(along).toBeLessThan(at(0, -0.2) - at(-1.2, -1.7));
  });

  it("lays slabs in diagonals, so a checkerboard's squares of one line are one colour", () => {
    const at = (x: number, z: number) => landing("diagonal", { x, z }, CORNER, ROOM, false, 0.4);
    expect(at(-2.3, -1.4)).toBeCloseTo(at(-1.9, -1.8));
    expect(at(-2.3, -1.8)).toBeLessThan(at(-1.9, -1.8));
  });
});

describe("a floor laid over the old one", () => {
  it("keeps the old one under it until the last piece is down", () => {
    const [before, after] = [sceneOf("oak"), sceneOf("herringbone")];
    const old = floorOf(before);
    const laying = createFloorLaying(EDIT_KIT);
    laying.take(before, after, roomOf("oak"), roomOf("herringbone"), corner());
    expect(under(after)).toEqual([old]);
    expect(floorOf(after)).not.toBe(old);
    expect(run(laying, LAY_MS / 2)).toBe(true);
    expect(under(after)).toHaveLength(1);
    expect(run(laying, LAY_MS, 1000)).toBe(false);
    expect(under(after)).toHaveLength(0);
  });

  it("gives every piece a moment from first to last, and none to the bed and the skirting", () => {
    for (const floor of ["oak", "herringbone", "checker", "terracotta"] as const) {
      const [before, after] = [sceneOf("carpet"), sceneOf(floor)];
      createFloorLaying(EDIT_KIT).take(before, after, roomOf("carpet"), roomOf(floor), corner());
      const { lay, uv } = floorOf(after).geometry.attributes;
      const when = Array.from({ length: lay!.count }, (_, i) => (uv!.getY(i) >= 5 ? null : lay!.getX(i)));
      const pieces = when.filter((t) => t !== null);
      expect(Math.min(...pieces), floor).toBeGreaterThanOrEqual(0);
      expect(Math.max(...pieces), floor).toBeCloseTo(1);
      expect(when.some((t) => t === null)).toBe(true);
      for (let i = 0; i < lay!.count; i++) if (when[i] === null) expect(lay!.getX(i)).toBe(-1);
    }
  });

  it("lays another over one that is still going, which goes on under it", () => {
    const [oak, tiles, walnut] = [sceneOf("oak"), sceneOf("checker"), sceneOf("walnut")];
    const laying = createFloorLaying(EDIT_KIT);
    laying.take(oak, tiles, roomOf("oak"), roomOf("checker"), corner());
    run(laying, 300);
    const first = compiled(floorOf(tiles)).uniforms.lmLaid!;
    const then = first.value as number;
    laying.take(tiles, walnut, roomOf("checker"), roomOf("walnut"), corner());
    expect(under(walnut)).toHaveLength(2);
    run(laying, 100, 1000);
    expect(first.value).toBeGreaterThan(then);
    run(laying, LAY_MS, 2000);
    expect(under(walnut)).toHaveLength(0);
  });

  it("goes on in a room built again meanwhile for something else", () => {
    const [oak, tiles, again] = [sceneOf("oak"), sceneOf("checker"), sceneOf("checker")];
    const laying = createFloorLaying(EDIT_KIT);
    laying.take(oak, tiles, roomOf("oak"), roomOf("checker"), corner());
    run(laying, 400);
    const at = compiled(floorOf(tiles)).uniforms.lmLaid!.value as number;
    laying.take(tiles, again, roomOf("checker"), roomOf("checker"), corner());
    expect(under(again)).toHaveLength(1);
    laying.step(5000);
    expect(compiled(floorOf(again)).uniforms.lmLaid!.value).toBeCloseTo(at);
  });

  it("takes its own time where a frame takes a tenth of a second, after the first few", () => {
    const [before, after] = [sceneOf("oak"), sceneOf("checker")];
    const laying = createFloorLaying(EDIT_KIT);
    laying.take(before, after, roomOf("oak"), roomOf("checker"), corner());
    let t = 0;
    while (laying.step(t)) t += 100;
    expect(t).toBeLessThan(LAY_MS + 400);
  });

  it("does nothing for a room whose floor stays", () => {
    const [before, after] = [sceneOf("oak"), sceneOf("oak")];
    const laying = createFloorLaying(EDIT_KIT);
    laying.take(before, after, roomOf("oak"), roomOf("oak"), corner());
    expect(under(after)).toHaveLength(0);
    expect(floorOf(after).geometry.getAttribute("lay")).toBeUndefined();
    expect(laying.step(0)).toBe(false);
  });

  it("puts everything down at once when it is ended", () => {
    const [before, after] = [sceneOf("oak"), sceneOf("checker")];
    const laying = createFloorLaying(EDIT_KIT);
    laying.take(before, after, roomOf("oak"), roomOf("checker"), corner());
    laying.step(0);
    laying.end();
    expect(under(after)).toHaveLength(0);
    expect(compiled(floorOf(after)).uniforms.lmLaid!.value).toBeGreaterThan(1.24);
  });

  it("never holds more than a handful of floors, however fast they are picked", () => {
    const laying = createFloorLaying(EDIT_KIT);
    const order: FloorFinish[] = ["oak", "checker", "walnut", "herringbone", "tileDark", "ash", "terracotta"];
    let scene = sceneOf("oak");
    for (let i = 1; i < order.length; i++) {
      const next = sceneOf(order[i]!);
      laying.take(scene, next, roomOf(order[i - 1]!), roomOf(order[i]!), corner());
      scene = next;
    }
    expect(under(scene)).toHaveLength(4);
    // The lowest of them is whole: the first floor, which was, is gone.
    const lowest = under(scene).reduce((low, mesh) => (mesh.position.y < low.position.y ? mesh : low));
    expect(compiled(lowest as Mesh).uniforms.lmLaid!.value).toBe(2);
  });

  // A board that came in from beside its place was seen outside the walls.
  it("moves no board sideways when it is looked at from straight above", () => {
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    camera.position.set(0, 5, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const [before, after] = [sceneOf("oak"), sceneOf("checker")];
    createFloorLaying(EDIT_KIT).take(before, after, roomOf("oak"), roomOf("checker"), camera);
    expect(compiled(floorOf(after)).uniforms.lmOff!.value).toEqual([0, 0]);
  });

  // An edit that finds no line leaves a floor that is there at once, without a word; and the calm room draws the
  // carpet with three's own Lambert, which has none of the lines the other floors were given.
  it("finds every line of three's it adds to, and reads only what that floor has", () => {
    for (const floor of ["oak", "checker", "carpet", "concrete"] as const) {
      const [before, after] = [sceneOf("walnut"), sceneOf(floor)];
      createFloorLaying(EDIT_KIT).take(before, after, roomOf("walnut"), roomOf(floor), corner());
      const { vertexShader, fragmentShader, uniforms } = compiled(floorOf(after));
      const spreads = floor === "carpet" || floor === "concrete";
      expect(uniforms).toHaveProperty(spreads ? "lmFrom" : "lmOff");
      expect(vertexShader).toContain(spreads ? "lmAt = position.xz" : "float lmDown");
      if (spreads) expect(fragmentShader).toContain("discard");
      else expect(vertexShader).toContain("lmWorldPos = position");
      if (vertexShader.includes("lmWorldPos =")) expect(vertexShader).toContain("varying vec3 lmWorldPos");
    }
  });
});
