// The shapes every model is built from: rounded boxes and cushions, bent straps, turned profiles,
// bars and leaves. Each comes back indexed, with its own smooth normals and no texture coordinates.
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  LatheGeometry,
  type Material,
  type Matrix4,
  Mesh,
  Quaternion,
  SphereGeometry,
  Vector2,
  Vector3,
} from "three";

import type { FinishKind } from "./finishes";

/** One coloured piece of a model, in metres, and what it is made of (unset: by its colour). */
export interface Part {
  geometry: BufferGeometry;
  color: number;
  finish?: FinishKind;
  /** Off for what hangs on the ceiling: the house has no ceiling, so its shadow fell on the floor as a blot. */
  castShadow?: false;
}

/** Below this a size is floored, so a squeezed model degrades instead of failing to build. */
const MIN_SIZE = 0.004;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** Where the grid lines of one side fall: a few round each edge, `cells` even ones between. */
function gridLines(half: number, r: number, cells: number, fine: boolean): number[] {
  const inner = half - r;
  // Seen from the edge's centre, a face's rounding runs to 45°: at tan 22.5° it is halved.
  const edge = r > 0 ? (fine ? [half, inner + r * 0.414] : [half]) : [];
  const lines = edge.map((v) => -v);
  for (let i = 0; i <= cells; i++) lines.push(-inner + (2 * inner * i) / cells);
  return [...lines, ...edge.reverse()];
}

function buildSoftBox(half: readonly number[], r: number, cells: readonly number[]): BufferGeometry {
  // A hair's rounding keeps one step round each edge: a leg or a book needs no more.
  const lines = half.map((h, i) => gridLines(h, r, cells[i]!, r > 0.012));
  const position: number[] = [];
  const normal: number[] = [];
  const index: number[] = [];
  const at = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const a = (c + 1) % 3;
    const b = (c + 2) % 3;
    const row = lines[a]!.length;
    for (const side of [1, -1]) {
      const base = position.length / 3;
      for (const q of lines[b]!) {
        for (const p of lines[a]!) {
          at[a] = p;
          at[b] = q;
          at[c] = side * half[c]!;
          const core = at.map((v, i) => clamp(v, r - half[i]!, half[i]! - r));
          const out = at.map((v, i) => (r > 0 ? v - core[i]! : i === c ? side : 0));
          const length = Math.hypot(...out);
          for (let i = 0; i < 3; i++) {
            const n = out[i]! / length;
            position.push(core[i]! + n * r);
            normal.push(n);
          }
        }
      }
      for (let j = 0; j + 1 < lines[b]!.length; j++) {
        for (let i = 0; i + 1 < row; i++) {
          const k = base + j * row + i;
          if (side > 0) index.push(k, k + 1, k + row + 1, k, k + row + 1, k + row);
          else index.push(k, k + row + 1, k + 1, k, k + row, k + row + 1);
        }
      }
    }
  }
  return new BufferGeometry()
    .setAttribute("position", new BufferAttribute(new Float32Array(position), 3))
    .setAttribute("normal", new BufferAttribute(new Float32Array(normal), 3))
    .setIndex(index);
}

// Every edit rebuilds the room, and generating its rounded boxes was half of each rebuild; a copy is cheap.
const KEPT = 512;
const kept = new Map<string, BufferGeometry>();
/** A box about the origin with its edges rounded by `r`, each side cut into `cells` besides. */
function softBox(size: readonly number[], radius: number, cells: readonly number[] = [1, 1, 1]): BufferGeometry {
  const half = size.map((v) => Math.max(v, MIN_SIZE) / 2);
  const limit = Math.min(radius, ...half) * 0.98;
  const r = limit > MIN_SIZE / 4 ? limit : 0;
  const key = `${half}|${r}|${cells}`;
  let template = kept.get(key);
  if (template) {
    kept.delete(key);
  } else {
    template = buildSoftBox(half, r, cells);
    if (kept.size >= KEPT) kept.delete(kept.keys().next().value!);
  }
  kept.set(key, template);
  return template.clone();
}

/** A box standing on `y`, centred on `x`/`z`, its edges rounded by up to `radius`. */
export function block(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  color: number,
  radius = 0.02,
): Part {
  const geometry = softBox([w, h, d], radius);
  geometry.translate(x, y + Math.max(h, MIN_SIZE) / 2, z);
  return { geometry, color };
}

/** A filled cushion: a rounded box standing on `y` whose top swells by `puff` toward its middle. With
 *  `both` its underside swells too and its sides draw in between the corners, as a pillow's do. */
export function cushion(w: number, h: number, d: number, x: number, y: number, z: number, color: number, radius: number, puff: number, both = false): Part {
  const geometry = softBox([w, h, d], radius, [4, 1, 4]);
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  const n = new Vector3();
  for (let i = 0; i < position.count; i++) {
    n.fromBufferAttribute(normal, i);
    const u = (position.getX(i) * 2) / w;
    const v = (position.getZ(i) * 2) / d;
    if (both) {
      position.setX(i, position.getX(i) * (1 - 0.09 * (1 - v * v)));
      position.setZ(i, position.getZ(i) * (1 - 0.09 * (1 - u * u)));
    } else if (n.y < 0) continue;
    position.setY(i, position.getY(i) + puff * n.y * (1 - u * u) * (1 - v * v));
    const lean = 4 * puff * Math.abs(n.y);
    n.x += (lean * u * (1 - v * v)) / w;
    n.z += (lean * v * (1 - u * u)) / d;
    n.normalize();
    normal.setXYZ(i, n.x, n.y, n.z);
  }
  geometry.translate(x, y + h / 2, z);
  return { geometry, color };
}

export type Path = ReadonlyArray<readonly [number, number]>;

/** The path with every inner corner rounded by `r`. */
export function rounded(path: Path, r: number, steps = 4): Path {
  return path.flatMap((p, i) => {
    const a = path[i - 1];
    const b = path[i + 1];
    if (!a || !b) return [p];
    const toward = (q: readonly [number, number]) => {
      const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
      const share = Math.min(r / length, 0.5);
      return [p[0] + (q[0] - p[0]) * share, p[1] + (q[1] - p[1]) * share] as const;
    };
    const from = toward(a);
    const to = toward(b);
    return Array.from({ length: steps + 1 }, (_, k) => {
      const t = k / steps;
      const mix = (c: 0 | 1) => (1 - t) ** 2 * from[c] + 2 * t * (1 - t) * p[c] + t * t * to[c];
      return [mix(0), mix(1)] as const;
    });
  });
}

/** A band `thick` by `depth` bent along a path in x and y, its depth along z: cloth over an edge, a
 *  bent rail, a tap. Its left side as the path runs is its upper one. It bends at the path's points
 *  and runs straight between them. */
export function strap(path: Path, thick: number, depth: number, z: number, color: number, radius = thick / 2): Part {
  const last = path.length - 1;
  const geometry = softBox([last, thick, depth], radius, [last, 1, 1]);
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  const turns = path.map((_, i) => {
    const [ax, ay] = path[Math.max(i - 1, 0)]!;
    const [bx, by] = path[Math.min(i + 1, last)]!;
    const length = Math.hypot(bx - ax, by - ay) || 1;
    return [(bx - ax) / length, (by - ay) / length] as const;
  });
  for (let i = 0; i < position.count; i++) {
    const at = clamp(position.getX(i) + last / 2, 0, last);
    const k = Math.min(Math.floor(at + 1e-4), last - 1);
    const t = clamp(at - k, 0, 1);
    const mix = (of: Path, c: 0 | 1) => of[k]![c] + (of[k + 1]![c] - of[k]![c]) * t;
    const [tx, ty, y] = [mix(turns, 0), mix(turns, 1), position.getY(i)];
    position.setXY(i, mix(path, 0) - ty * y, mix(path, 1) + tx * y);
    const nx = normal.getX(i);
    const ny = normal.getY(i);
    normal.setXY(i, nx * tx - ny * ty, nx * ty + ny * tx);
  }
  geometry.translate(0, 0, z);
  return { geometry, color };
}

/** An upright cylinder (or cone) standing on `y`. */
export function rod(
  radiusTop: number,
  radiusBottom: number,
  h: number,
  x: number,
  y: number,
  z: number,
  color: number,
  segments = 12,
): Part {
  const geometry = new CylinderGeometry(
    Math.max(radiusTop, 0),
    Math.max(radiusBottom, 0),
    Math.max(h, MIN_SIZE),
    segments,
  );
  geometry.translate(x, y + Math.max(h, MIN_SIZE) / 2, z);
  return { geometry, color };
}

type Point = readonly [number, number, number];
const UP = new Vector3(0, 1, 0);

/** A round bar from `a` to `b`, `ra` thick at `a` and `rb` at `b`: a splayed leg, a stem, a rail. */
export function bar(a: Point, b: Point, ra: number, rb: number, color: number, segments = 8): Part {
  const from = new Vector3(...a);
  const run = new Vector3(...b).sub(from);
  const length = run.length();
  const geometry = new CylinderGeometry(rb, ra, length, segments);
  geometry.translate(0, length / 2, 0);
  geometry.applyQuaternion(new Quaternion().setFromUnitVectors(UP, run.normalize()));
  geometry.translate(...a);
  return { geometry, color };
}

/** A shape turned on a lathe: `profile` is its outline from the foot up, as radius and height. */
export function turned(profile: Path, x: number, y: number, z: number, color: number, segments = 24): Part {
  const geometry = new LatheGeometry(profile.map(([r, h]) => new Vector2(r, h)), segments);
  geometry.translate(x, y, z);
  return { geometry, color };
}

/** A flat ring standing on `y`, open in the middle. */
export function ring(inner: number, outer: number, h: number, x: number, y: number, z: number, color: number, segments = 24): Part {
  return turned([[inner, 0], [outer, 0], [outer, h], [inner, h], [inner, 0]], x, y, z, color, segments);
}

export function ball(r: number, x: number, y: number, z: number, color: number, detail = 10): Part {
  const geometry = new SphereGeometry(Math.max(r, MIN_SIZE), detail, Math.max(6, Math.round(detail * 0.75)));
  geometry.translate(x, y, z);
  return { geometry, color };
}

/** A leaf blade from `at`, `length` long and `broad` of that wide, folded along its rib: it leaves
 *  the stem at `yaw` and `pitch` and bends down by `droop` radians to its tip. `teeth` cuts its
 *  edges into a palm frond's. */
export function leaf(length: number, broad: number, at: Point, yaw: number, pitch: number, droop: number, color: number, teeth = 0): Part {
  const rows = teeth || (length < 0.1 ? 3 : 5);
  const position: number[] = [];
  const index: number[] = [];
  let along = 0;
  let up = 0;
  for (let k = 0; k <= rows; k++) {
    const t = k / rows;
    const angle = pitch - droop * t;
    if (k > 0) {
      along += (Math.cos(angle) * length) / rows;
      up += (Math.sin(angle) * length) / rows;
    }
    const cut = teeth && k % 2 === 0 ? 0.35 : 1;
    const half = (Math.sin(Math.PI * Math.min(t * 0.92 + 0.06, 1)) * length * broad * cut) / 2;
    for (const side of [-1, 0, 1]) {
      const reach = along - (teeth && side !== 0 ? half * 0.3 : 0);
      const across = side * half;
      const lift = up + Math.abs(across) * 0.35;
      position.push(at[0] + Math.cos(yaw) * reach - Math.sin(yaw) * across, at[1] + lift, at[2] + Math.sin(yaw) * reach + Math.cos(yaw) * across);
    }
    if (k === 0) continue;
    const i = k * 3;
    index.push(i - 3, i - 2, i, i, i - 2, i + 1, i - 2, i - 1, i + 1, i + 1, i - 1, i + 2);
  }
  const geometry = new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(position), 3)).setIndex(index);
  geometry.computeVertexNormals();
  return { geometry, color, finish: "leaf" };
}

/** A leaf: a flattened, pointed ellipsoid `length` long, its tip along `dir` from `at`, tilted
 *  `droop` towards the floor. */
export function oldLeaf(
  length: number,
  at: { x: number; y: number; z: number },
  dir: { x: number; y: number; z: number },
  droop: number,
  color: number,
): Part {
  const geometry = new SphereGeometry(1, 7, 4);
  geometry.scale(length / 2, 0.012, length * 0.2);
  geometry.translate(length / 2, 0, 0);
  const yaw = Math.atan2(-dir.z, dir.x);
  const pitch = Math.atan2(dir.y, Math.hypot(dir.x, dir.z)) - droop;
  geometry.rotateZ(pitch);
  geometry.rotateY(yaw);
  geometry.translate(at.x, at.y, at.z);
  return { geometry, color, finish: "leaf" };
}

/** A soft dome over a cushion's top: a squashed half-ellipsoid `w` × `d`, rising `h` above `y`. */
export function crown(w: number, d: number, h: number, x: number, y: number, z: number, color: number): Part {
  const geometry = new SphereGeometry(1, 16, 6, 0, Math.PI * 2, 0, Math.PI / 2);
  geometry.scale(Math.max(w, MIN_SIZE) / 2, Math.max(h, MIN_SIZE), Math.max(d, MIN_SIZE) / 2);
  geometry.translate(x, y, z);
  return { geometry, color };
}

export function transformParts(parts: readonly Part[], matrix: Matrix4): void {
  for (const part of parts) part.geometry.applyMatrix4(matrix);
}

/** How much darker a surface is where it meets the floor — a contact shade baked into the vertex
 *  colours, so objects sit on the floor instead of floating over it, at no draw cost. */
const FLOOR_SHADE = 0.24;
const FLOOR_SHADE_REACH = 0.35;

/** Several geometries as one, each keeping its vertices in a run of their own; the inputs are freed. */
export function joined(list: readonly BufferGeometry[]): BufferGeometry {
  const out = new BufferGeometry();
  const counts = list.map((g) => g.getAttribute("position").count);
  const total = counts.reduce((sum, n) => sum + n, 0);
  for (const name of ["position", "normal", "color", "uv"]) {
    const size = list[0]?.getAttribute(name)?.itemSize;
    if (!size || !list.every((g) => g.getAttribute(name))) continue;
    const all = new Float32Array(total * size);
    let at = 0;
    for (const g of list) {
      const { array } = g.getAttribute(name);
      all.set(array, at);
      at += array.length;
    }
    out.setAttribute(name, new BufferAttribute(all, size));
  }
  const index = new Uint32Array(list.reduce((sum, g, i) => sum + (g.index?.count ?? counts[i]!), 0));
  let base = 0;
  let at = 0;
  list.forEach((g, i) => {
    const count = g.index?.count ?? counts[i]!;
    for (let k = 0; k < count; k++) index[at++] = base + (g.index ? g.index.getX(k) : k);
    base += counts[i]!;
    g.dispose();
  });
  return out.setIndex(new BufferAttribute(index, 1));
}

/** Parts painted by vertex colour and merged into one mesh, so a whole layer is one draw call. */
export function mergeParts(parts: readonly Part[], material: Material, floorShade = true): Mesh | null {
  if (parts.length === 0) return null;
  const c = new Color();
  const mesh = new Mesh(
    joined(
      parts.map(({ geometry, color }) => {
        c.set(color);
        const position = geometry.getAttribute("position");
        const colors = new Float32Array(position.count * 3);
        for (let i = 0; i < position.count; i++) {
          const t = floorShade ? clamp(position.getY(i) / FLOOR_SHADE_REACH, 0, 1) : 1;
          const shade = 1 - FLOOR_SHADE * (1 - t * t * (3 - 2 * t));
          colors[i * 3] = c.r * shade;
          colors[i * 3 + 1] = c.g * shade;
          colors[i * 3 + 2] = c.b * shade;
        }
        return geometry.setAttribute("color", new BufferAttribute(colors, 3));
      }),
    ),
    material,
  );
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

/** A deterministic stream of numbers in [0, 1): the same room draws the same planks and pillows
 *  on every rebuild, so nothing shimmers when a single object moves. */
export function seeded(seed: number): () => number {
  let s = Math.floor(Math.abs(seed) * 2147483646) % 2147483647 || 1;
  return () => {
    s = (s * 48271) % 2147483647;
    return (s - 1) / 2147483646;
  };
}
