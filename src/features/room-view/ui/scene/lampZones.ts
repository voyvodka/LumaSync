// A lamp of several zones: one body, its lit part cut into a piece for each zone, in that zone's own colour.
import { Quaternion, Vector3 } from "three";

import { runOf } from "@/features/room-map/model/hueLamps";

import { FIXTURE_LIGHT } from "../../model/fixtureLight";
import type { LampFamily } from "../../model/lampFamily";
import type { PickLeg } from "../../model/picking";
import type { ScenePoint } from "../../model/roomSpace";
import type { LampGlow } from "./lamps";

/** A zone this far off the straight line of its lamp was put there by hand. */
const ASTRAY_M = 0.3;
/** How much further apart the bridge may say a lamp's ends are than the product is long. */
const LOOSE_M = 1;
const LEG_HALF = 0.03;
/** A strip goes on past the middle of its last zone, but not far where a zone was carried off. */
const PAST_END_M = 0.3;

const vector = ({ x, y, z }: ScenePoint) => new Vector3(x, y, z);
const plan = (points: readonly ScenePoint[]) => points.map(({ x, z }) => ({ x, y: z }));

/** Which way a lamp lies in the scene, in radians as a facing; 0 for one whose zones are on one spot. */
export function liesAt(points: readonly ScenePoint[]): number {
  const run = runOf(plan(points));
  return run ? Math.atan2(run.along.y, run.along.x) : 0;
}

/** A lit strip through its zones, each piece from half way to the one before it to half way to the next; null for
 *  one whose zones are on one spot, which is drawn as long as it is sold. */
export function stripThrough(points: readonly ScenePoint[], { radii }: LampGlow): { pieces: LampGlow[]; legs: PickLeg[]; whole: { centre: ScenePoint; half: [number, number, number] } } | null {
  const at = points.map(vector);
  const n = at.length;
  const between = (i: number) => {
    if (i > 0 && i < n) return at[i - 1]!.clone().lerp(at[i]!, 0.5);
    const [end, beside] = i === 0 ? [at[0]!, at[1]!] : [at[n - 1]!, at[n - 2]!];
    const gap = end.distanceTo(beside);
    return gap === 0 ? end.clone() : end.clone().lerp(beside, -Math.min(gap / 2, PAST_END_M) / gap);
  };
  const cuts = Array.from({ length: n + 1 }, (_, i) => between(i));
  if (!cuts.slice(1).every((cut, i) => cut.distanceTo(cuts[i]!) > 1e-3)) return null;
  const pieces: LampGlow[] = [];
  const legs: PickLeg[] = [];
  for (let i = 0; i < n; i++) {
    const [a, b] = [cuts[i]!, cuts[i + 1]!];
    const way = b.clone().sub(a);
    const half = way.length() / 2;
    way.normalize();
    const centre = a.add(b).multiplyScalar(0.5);
    const [angle, tilt] = [Math.atan2(way.z, way.x), Math.asin(Math.min(Math.max(way.y, -1), 1))];
    const rotation = new Quaternion().setFromAxisAngle(UP, -angle).multiply(new Quaternion().setFromAxisAngle(ACROSS, tilt));
    pieces.push({ at: { x: centre.x, y: centre.y, z: centre.z }, radii: [half, radii[1], radii[2]], shape: "bar", rotation });
    legs.push({ centre, half: [half, LEG_HALF, LEG_HALF], angle, tilt });
  }
  const span = (axis: "x" | "y" | "z") => [Math.min(...cuts.map((p) => p[axis])), Math.max(...cuts.map((p) => p[axis]))] as const;
  const [x, y, z] = [span("x"), span("y"), span("z")];
  const mid = ([lo, hi]: readonly [number, number]) => (lo + hi) / 2;
  const wide = ([lo, hi]: readonly [number, number]) => Math.max((hi - lo) / 2, LEG_HALF);
  return { pieces, legs, whole: { centre: { x: mid(x), y: mid(y), z: mid(z) }, half: [wide(x), wide(y), wide(z)] } };
}

/** The lit part of any other lamp, cut along its length from its first zone to its last; whole where it is not long. */
export function cutAlong(glow: LampGlow, points: readonly ScenePoint[]): LampGlow[] {
  const n = points.length;
  const axis = glow.radii.indexOf(Math.max(...glow.radii));
  if (glow.shape !== "bar") return [glow];
  const along = new Vector3().setComponent(axis, 1).applyQuaternion(glow.rotation ?? new Quaternion());
  // One that stands is lit from its foot unless its zones say otherwise.
  const step = axis === 1 && points[n - 1]!.y < points[0]!.y ? -1 : 1;
  const half = glow.radii[axis]!;
  return points.map((_, i) => {
    const at = vector(glow.at).addScaledVector(along, (((2 * i + 1) / n) - 1) * half * step);
    const radii = [...glow.radii] as LampGlow["radii"];
    radii[axis] = half / n;
    return { ...glow, at: { x: at.x, y: at.y, z: at.z }, radii };
  });
}

/** The lines that say where the zones of a lamp stand that is not drawn there: one of them was carried off by itself
 *  before the room knew them for one lamp. */
export function astray(points: readonly ScenePoint[], family: LampFamily): number[] {
  const run = runOf(plan(points));
  const long = family === "tube" ? (FIXTURE_LIGHT.tube.length ?? 0) : 0;
  if (family === "lightstrip" || !run || (run.off <= ASTRAY_M && run.length <= long + LOOSE_M)) return [];
  const tick = 0.05;
  return points.flatMap(({ x, y, z }, i) => {
    const next = points[i + 1];
    return [...(next ? [x, y, z, next.x, next.y, next.z] : []), x - tick, y, z, x + tick, y, z, x, y - tick, z, x, y + tick, z, x, y, z - tick, x, y, z + tick];
  });
}

const UP = new Vector3(0, 1, 0);
const ACROSS = new Vector3(0, 0, 1);
