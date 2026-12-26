// A new floor is laid over the old one, piece by piece, in the order its kind is laid by hand. The pieces are the
// floor's own quads: each is given the moment it lands, and the shader holds it back until then.
import type { BufferAttribute, BufferGeometry, Camera, Material, Mesh, Scene } from "three";

import { type FloorFinish, resolveRoomSurfaces, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { FLOOR_PALETTE, type FloorLook } from "../../model/surfaceColours";
import type { EditKit } from "./editKit";

/** How a floor goes down: boards in rows, a herringbone's zigzags, slabs in diagonals, or one sheet that spreads. */
export type Laying = "rows" | "zigzag" | "diagonal" | "spread";

export const LAY_MS = 900;
/** How long one piece takes to land, as a share of the whole. */
const LANDING = 0.24;
/** How far off it comes in, in metres: away from the camera along the floor, which from this camera looks the same as
 *  from above. A board really in the air came down through the rug. */
const DROP_M = 0.2;
/** A floor laid over another lies this much higher; under the lowest of them is the room's own bed. */
const LAYER_M = 0.004;
const MOST_LAYERS = 5;
/** The first frames upload the new room: by the clock alone, half the floor was down after them. */
const LONGEST_STEP_MS = 34;
/** Only those: a machine that draws ten a second would take three seconds over a floor. */
const FIRST_FRAMES = 4;

const ROW_M = 0.19;
const HERRING_M = 0.9;

export interface Spot {
  x: number;
  z: number;
}

/** When each piece lands, 0 to 1, by the middle of it. Pure, so the order can be tested without a scene. */
export function landing(laying: Laying, at: Spot, spot: Spot, room: { width: number; depth: number }, turned: boolean, slab = 0.6): number {
  const [dx, dz] = [Math.abs(at.x - spot.x), Math.abs(at.z - spot.z)];
  const [farX, farZ] = [room.width / 2 + Math.abs(spot.x), room.depth / 2 + Math.abs(spot.z)];
  if (laying === "rows") {
    // A row starts as the one before is part way: one after another, but never a queue.
    const [across, along, rows, length] = turned ? [dx, dz, farX, farZ] : [dz, dx, farZ, farX];
    return (0.62 * Math.floor(across / ROW_M) * ROW_M) / rows + (0.38 * along) / length;
  }
  if (laying === "zigzag") {
    // A zigzag runs across the diagonal; the rows of them step along it.
    const u = at.x + at.z + (room.width + room.depth) / 2;
    const from = spot.x + spot.z + (room.width + room.depth) / 2;
    const row = Math.abs(Math.floor(u / HERRING_M) - Math.floor(from / HERRING_M)) * HERRING_M;
    const along = Math.abs(at.x - at.z - (spot.x - spot.z));
    const reach = farX + farZ;
    return (0.72 * row) / reach + (0.28 * along) / reach;
  }
  const cells = Math.floor(dx / slab) + Math.floor(dz / slab);
  return cells / (Math.floor(farX / slab) + Math.floor(farZ / slab) || 1);
}

function layingOf(finish: FloorFinish): { laying: Laying; slab?: number } {
  const look: FloorLook = FLOOR_PALETTE[finish] ?? FLOOR_PALETTE.oak;
  if ("planks" in look) return { laying: look.herringbone ? "zigzag" : "rows" };
  // Carpet is one sheet and concrete is poured, whatever lines are cut in it after.
  return look.size === 0 || look.size > 1 ? { laying: "spread" } : { laying: "diagonal", slab: look.size };
}

const BOARDS = /* glsl */ `
float lmDown = clamp((lmLaid - lay.x) / ${LANDING.toFixed(3)}, 0.0, 1.0);
float lmLeft = 1.0 - lmDown;
transformed.xz = mix(transformed.xz, lay.yz, lmLeft * lmLeft * 0.7);
transformed.xz += lmOff * lmLeft * lmLeft;
vColor.rgb *= 1.0 + 0.35 * lmLeft;
`;

/** The edge comes thread by thread over this share of the way, and never as a drawn circle. */
const SPREAD = /* glsl */ `
float lmFar = distance(lmAt, lmFrom.xy) / lmFrom.z + 0.012 * (sin(lmAt.x * 3.1) + sin(lmAt.y * 4.3 + 1.0));
if ((lmLaid - lmFar) / ${(LANDING * 0.8).toFixed(3)} < fract(sin(dot(floor(lmAt * 110.0), vec2(127.1, 311.7))) * 43758.5453)) discard;
`;

interface Layer {
  mesh: Mesh;
  /** Milliseconds it has been laid for; null for one that was there. */
  since: number | null;
  laid: { value: number };
}

export function createFloorLaying({ three: { Float32BufferAttribute }, FLOOR_NAME }: EditKit) {
  /** From the lowest up; the last is the room's floor. */
  let layers: Layer[] = [];
  let last: number | null = null;
  let frames = 0;

  const free = ({ mesh }: Layer) => {
    mesh.removeFromParent();
    mesh.geometry.dispose();
    (mesh.material as Material).dispose();
  };
  const settle = () => {
    for (const under of layers.slice(0, -1)) free(under);
    const top = layers[layers.length - 1];
    if (top) top.laid.value = 2;
    layers = [];
    last = null;
  };

  /** Gives each piece its moment and its middle, which the shader has no other way to know. */
  const order = (geometry: BufferGeometry, laying: Laying, spot: Spot, room: { width: number; depth: number }, slab?: number) => {
    const [position, uv] = [geometry.getAttribute("position") as BufferAttribute, geometry.getAttribute("uv") as BufferAttribute];
    const lay = new Float32Array(position.count * 3).fill(-1);
    for (let i = 0; i < position.count; ) {
      // The bed, the skirting and the sills are no piece of it.
      if (uv.getY(i) >= 5) {
        i++;
        continue;
      }
      const at = { x: (position.getX(i) + position.getX(i + 2)) / 2, z: (position.getZ(i) + position.getZ(i + 2)) / 2 };
      const when = landing(laying, at, spot, room, uv.getX(i) > 2, slab);
      for (let k = 0; k < 4; k++) lay.set([when, at.x, at.z], (i + k) * 3);
      i += 4;
    }
    const latest = lay.reduce((most, value, i) => (i % 3 === 0 && value > most ? value : most), 0) || 1;
    for (let i = 0; i < lay.length; i += 3) if (lay[i]! > 0) lay[i]! /= latest;
    geometry.setAttribute("lay", new Float32BufferAttribute(lay, 3));
  };

  const hold = (mesh: Mesh, laying: Laying, spot: Spot, off: readonly [number, number], room: { width: number; depth: number }, slab: number | undefined, since: number): Layer => {
    if (laying !== "spread") order(mesh.geometry, laying, spot, room, slab);
    const laid = { value: 0 };
    const material = mesh.material as Material;
    const own = material.onBeforeCompile.bind(material);
    const key = `${material.customProgramCacheKey()}-${laying === "spread" ? "spread" : "laid"}`;
    material.onBeforeCompile = (shader, renderer) => {
      own(shader, renderer);
      const add = (stage: "vertexShader" | "fragmentShader", after: string, lines: string) => {
        shader[stage] = shader[stage].replace(`#include <${after}>`, `#include <${after}>\n${lines}`);
      };
      shader.uniforms.lmLaid = laid;
      if (laying === "spread") {
        shader.uniforms.lmFrom = { value: [spot.x, spot.z, Math.hypot(room.width, room.depth)] };
        add("vertexShader", "common", "varying vec2 lmAt;");
        add("vertexShader", "begin_vertex", "lmAt = position.xz;");
        add("fragmentShader", "common", "varying vec2 lmAt;\nuniform float lmLaid;\nuniform vec3 lmFrom;");
        add("fragmentShader", "color_fragment", SPREAD);
        return;
      }
      shader.uniforms.lmOff = { value: off };
      add("vertexShader", "common", "attribute vec3 lay;\nuniform float lmLaid;\nuniform vec2 lmOff;");
      add("vertexShader", "begin_vertex", BOARDS);
      add("vertexShader", "project_vertex", "if (lmDown <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);");
      // Its grain goes with it.
      add("vertexShader", "shadowmap_vertex", "lmWorldPos = position;");
    };
    material.customProgramCacheKey = () => key;
    return { mesh, since, laid };
  };

  return {
    /** Before the old room is freed: where the floor is another, the old one goes over into `after`, under the new.
     *  A floor still being laid goes on in a room built again meanwhile. It starts in the corner farthest from the
     *  camera and comes toward it: from the middle, the rug hid how it began. */
    take(before: Scene, after: Scene, was: RoomMapConfig, config: RoomMapConfig, camera: Camera) {
      const next = after.getObjectByName(FLOOR_NAME) as Mesh | undefined;
      const old = before.getObjectByName(FLOOR_NAME) as Mesh | undefined;
      const finish = resolveRoomSurfaces(config).floor;
      const anew = finish !== resolveRoomSurfaces(was).floor;
      if (!next || !old || (!anew && layers.length === 0)) return;
      const room = { width: config.dimensions.widthMeters, depth: config.dimensions.depthMeters };
      const [, , , , , , , , outX, , outZ] = camera.matrixWorld.elements;
      const spot = { x: ((outX! < -0.01 ? 1 : -1) * room.width) / 2, z: ((outZ! < -0.01 ? 1 : -1) * room.depth) / 2 };
      const flat = Math.hypot(outX!, outZ!);
      // From straight above nothing is seen to drop, and there it came in from outside the walls.
      const off = flat < 0.01 ? ([0, 0] as const) : ([(-outX! / flat) * DROP_M, (-outZ! / flat) * DROP_M] as const);
      const { laying, slab } = layingOf(finish);
      if (anew) {
        if (layers.length === 0) layers = [{ mesh: old, since: null, laid: { value: 2 } }];
        if (layers.length === MOST_LAYERS) {
          free(layers.shift()!);
          // The lowest covers everything, or the bed is seen through what is not down yet.
          Object.assign(layers[0]!, { since: null }).laid.value = 2;
        }
        layers.push(hold(next, laying, spot, off, room, slab, 0));
      } else {
        const going = layers[layers.length - 1]!;
        layers[layers.length - 1] = hold(next, laying, spot, off, room, slab, going.since ?? 0);
      }
      layers.slice(0, -1).forEach(({ mesh }, i) => {
        mesh.name = "";
        mesh.position.y = -LAYER_M * (layers.length - 1 - i);
        after.add(mesh);
      });
      last = null;
      frames = 0;
    },
    /** False once the last one is down. */
    step(now: number): boolean {
      const by = Math.min(now - (last ?? now), frames++ < FIRST_FRAMES ? LONGEST_STEP_MS : LAY_MS);
      last = now;
      for (const layer of layers) {
        if (layer.since === null) continue;
        layer.since += by;
        layer.laid.value = Math.min(layer.since / LAY_MS, 1) * (1 + LANDING);
      }
      if (layers.length > 0 && (layers[layers.length - 1]!.since ?? 0) < LAY_MS) return true;
      settle();
      return false;
    },
    end: settle,
  };
}
export type FloorLaying = ReturnType<typeof createFloorLaying>;
