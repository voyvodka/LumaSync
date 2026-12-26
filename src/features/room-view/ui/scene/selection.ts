// The selection's mark in the room: an amber outline on the floor around what is selected, and for
// a light a second ring around the lit part itself. Built once per scene and moved, never rebuilt,
// so a new selection costs one draw.
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, type Object3D, type Quaternion, RingGeometry, Vector3 } from "three";

import type { Pickable, PickLeg } from "../../model/picking";
import { PLUMB_FROM, plumbGuide } from "./plumb";

/** `--lm-amber`. */
export const SELECTION_COLOUR = 0xffb020;
/** How far the floor outline stands off the piece it marks. */
const MARGIN = 0.07;
const LINE = 0.03;
/** Just over the floor and its decals, under everything standing on it. */
const FLOOR_LIFT = 0.006;
/** Tallest a rug stands. */
const FLAT_TOP = 0.03;
/** A light's ring never shrinks below this radius on screen, however far the view zooms out. */
const HALO_MIN_PX = 20;

/** A strip's frame hugs its tape: the floor outline's margin round a centimetre-wide line read as a
 *  slab. */
const STRIP_MARGIN = 0.025;
const STRIP_LINE = 0.012;
const CORNER_STEPS = 6;
/** A light this long and this much longer than thick is framed along it: a Signe's ring by its height was a 1.6 m disc. */
const LONG_LIGHT_M = 0.1;
const LONG_RATIO = 2;

/** Stitched by hand: `ShapeGeometry` pulled three's whole curve family into the chunk. */
export function floorBand(w: number, d: number, margin = MARGIN, line = LINE): BufferGeometry {
  const hw = w / 2 + margin;
  const hd = d / 2 + margin;
  const r = Math.min(0.12, hw, hd);
  const outline = (hw: number, hd: number, r: number) =>
    [1, 1, -1, -1].flatMap((sx, i) => {
      const sy = i === 0 || i === 3 ? -1 : 1;
      const [ax, ay, bx, by] = i % 2 ? [sx * hw, sy * (hd - r), sx * (hw - r), sy * hd] : [sx * (hw - r), sy * hd, sx * hw, sy * (hd - r)];
      return Array.from({ length: CORNER_STEPS + 1 }, (_, k) => {
        const t = k / CORNER_STEPS;
        const u = 1 - t;
        return [u * u * ax + 2 * u * t * sx * hw + t * t * bx, u * u * ay + 2 * u * t * sy * hd + t * t * by, 0];
      });
    });
  const outer = outline(hw, hd, r);
  const inner = outline(hw - line, hd - line, Math.max(r - line, 0.005));
  return bandBetween(outer, inner);
}

/** The band round a piece that is not its box, its outline given in the piece's own frame. */
export function outlineBand(points: ReadonlyArray<readonly [number, number]>, margin = MARGIN, line = LINE): BufferGeometry {
  const n = points.length;
  const off = (by: number) =>
    points.map(([x, z], i) => {
      const [a, b] = [points[(i + n - 1) % n]!, points[(i + 1) % n]!];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      // The plan's depth runs down the band's own upright axis.
      return [x - ((b[1] - a[1]) / l) * by, -z - ((b[0] - a[0]) / l) * by, 0];
    });
  return bandBetween(off(margin), off(margin - line));
}

function bandBetween(outer: number[][], inner: number[][]): BufferGeometry {
  const n = outer.length;
  const index = outer.flatMap((_, i) => {
    const j = (i + 1) % n;
    return [i, j, n + i, j, n + j, n + i];
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute([...outer, ...inner].flat(), 3));
  geometry.setIndex(index);
  geometry.name = "floorBand";
  return geometry;
}

/** Over any rug it reaches: a rug buried a mark drawn at the floor. */
export function floorLift(pickables: readonly Pickable[], self: string | null, x: number, z: number, reach: number): number {
  let lift = FLOOR_LIFT;
  for (const p of pickables) {
    if (p.kind !== "furniture" || p.id === self) continue;
    const top = p.centre.y + p.half[1];
    if (top > FLAT_TOP) continue;
    if (Math.hypot(p.centre.x - x, p.centre.z - z) < Math.hypot(p.half[0], p.half[2]) + reach) lift = Math.max(lift, top + FLOOR_LIFT / 2);
  }
  return lift;
}

export interface SelectionMark {
  group: Group;
  /** Moves the mark to the object, or hides it; true when anything changed. */
  select(objectId: string | null): boolean;
  /** Keeps a light's ring a readable size on screen as the view zooms. */
  setPixelsPerMetre(ppm: number): void;
  /** Turns a light's ring to face the camera, so it reads as a circle from any side. */
  orient(cameraQuaternion: Quaternion): void;
  /** Draws the mark again round a piece whose box has changed. */
  refresh(): void;
  /** Goes with its piece as a cut wall takes what hangs on it, and comes back with it. */
  followHidden(): void;
  /** Carries the mark by `dx`, `dz` off its piece, onto or off a rug on the way. */
  shift(dx: number, dz: number, as?: MarkShape): void;
}

/** How a piece stepped in place stands now against how it was built. */
export interface MarkShape {
  turn?: number;
  reshape?: { scaleX: number; scaleZ?: number };
}

const UP = new Vector3(0, 1, 0);

/** `strength` under 1 for the others of a group, whose cards are not the one shown. */
export function buildSelectionMark(pickables: readonly Pickable[], strength = 1): SelectionMark {
  const group = new Group();
  group.name = "selection";
  group.visible = false;
  const material = new MeshBasicMaterial({
    color: SELECTION_COLOUR,
    transparent: true,
    opacity: 0.95 * strength,
    depthWrite: false,
    toneMapped: false,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
  });
  // The ring around a light is drawn over everything, faintly, so a lamp behind a sofa still shows
  // which one is picked.
  const through = material.clone();
  through.depthTest = false;
  through.opacity = 0.35 * strength;

  let floor: Object3D | null = null;
  const plumb = plumbGuide(1, SELECTION_COLOUR);
  plumb.group.visible = false;
  group.add(plumb.group);
  const halo = new Mesh(new RingGeometry(0.84, 1, 64), material);
  const haloThrough = new Mesh(halo.geometry, through);
  haloThrough.renderOrder = 10;
  group.add(halo, haloThrough);

  let current: string | null = null;
  /** What it is drawn round. */
  let item: Pickable | null = null;
  let liftAt: ((dx: number, dz: number) => number) | null = null;
  let haloRadius = 0;
  let pixelsPerMetre = 0;
  const scaleHalo = () => {
    const radius = pixelsPerMetre > 0 ? Math.max(haloRadius, HALO_MIN_PX / pixelsPerMetre) : haloRadius;
    halo.scale.setScalar(radius);
    haloThrough.scale.setScalar(radius);
  };
  return {
    group,
    setPixelsPerMetre(ppm) {
      if (ppm === pixelsPerMetre) return;
      pixelsPerMetre = ppm;
      scaleHalo();
    },
    shift(dx, dz, { turn = 0, reshape } = {}) {
      group.position.set(dx, 0, dz);
      group.rotation.y = -turn;
      if (turn !== 0 && item) {
        const { x, z } = item.centre;
        group.position.add(new Vector3(x, 0, z)).sub(new Vector3(x, 0, z).applyAxisAngle(UP, -turn));
      }
      // The outline on the floor lies in the piece's own frame.
      if (floor instanceof Mesh && item?.kind === "furniture") floor.scale.set(reshape?.scaleX ?? 1, reshape?.scaleZ ?? 1, 1);
      if (floor && liftAt) floor.position.y = liftAt(dx, dz);
    },
    orient(q) {
      halo.quaternion.copy(q);
      haloThrough.quaternion.copy(q);
    },
    followHidden() {
      if (item === null) return;
      group.visible = !item.hidden;
      const { legs } = item;
      if (legs && !item.outline) floor?.children.forEach((frame, leg) => (frame.visible = !legs[leg]?.hidden));
    },
    refresh() {
      const marked = current;
      current = null;
      if (marked !== null) this.select(marked);
    },
    select(objectId) {
      const own = objectId ? pickables.find((p) => p.id === objectId) : undefined;
      const next = own ? own.id : null;
      if (next === current) return false;
      current = next;
      liftAt = null;
      item = null;
      plumb.group.visible = false;
      if (floor) {
        group.remove(floor);
        floor.traverse((o) => {
          if (o instanceof Mesh) o.geometry.dispose();
        });
        floor = null;
      }
      // A strip behind the screen shows through it (`rimTape`); a ring round the screen hid what it was about.
      if (!own || own.through) {
        group.visible = false;
        return true;
      }
      // One without a shape to show is marked by the screen it is behind.
      const shape = pickables.find((p) => p.id === own.around) ?? own;
      item = shape;
      const [hx, hy, hz] = shape.half;
      const sorted = [...shape.half].sort((a, b) => b - a);
      const long = shape.kind === "light" && sorted[0]! >= LONG_LIGHT_M && sorted[0]! >= LONG_RATIO * sorted[1]!;
      if ((shape.line || long) && !shape.outline) {
        // A ring sized to a strip's length circled half the room. A bent strip is framed leg by leg.
        halo.visible = false;
        haloThrough.visible = false;
        const legs = new Group();
        for (const leg of shape.legs ?? ([shape] as readonly PickLeg[])) {
          const [lx, ly, lz] = leg.half;
          const lying = ly < lz;
          const frame = new Mesh(floorBand(lx * 2, Math.max(ly, lz) * 2, STRIP_MARGIN, STRIP_LINE), material);
          if (lying) frame.rotation.set(-Math.PI / 2, -leg.angle, 0, "YXZ");
          else frame.rotation.set(0, -leg.angle, leg.tilt ?? 0, "YZX");
          frame.position.set(leg.centre.x, lying ? FLOOR_LIFT : leg.centre.y, leg.centre.z);
          legs.add(frame);
        }
        floor = legs;
      } else if (shape.kind === "light" && !shape.outline) {
        const radius = Math.max(hx, hy, hz) + MARGIN;
        haloRadius = radius;
        for (const ring of [halo, haloThrough]) {
          ring.visible = true;
          ring.position.set(shape.centre.x, shape.centre.y, shape.centre.z);
        }
        scaleHalo();
        floor = new Mesh(floorBand(radius * 2 - MARGIN * 2, radius * 2 - MARGIN * 2), material);
        floor.rotation.set(-Math.PI / 2, 0, 0);
        liftAt = (dx, dz) => floorLift(pickables, shape.id, shape.centre.x + dx, shape.centre.z + dz, radius);
        floor.position.set(shape.centre.x, liftAt(group.position.x, group.position.z), shape.centre.z);
        // A light high on a wall or the ceiling is shown its floor by a plumb line instead.
        const bottom = shape.centre.y - hy;
        floor.visible = bottom < PLUMB_FROM;
        if (!floor.visible) {
          plumb.setTop(bottom);
          plumb.group.position.set(shape.centre.x, 0, shape.centre.z);
          plumb.group.visible = true;
        }
      } else {
        halo.visible = false;
        haloThrough.visible = false;
        if (shape.kind === "tv" || shape.kind === "window" || shape.kind === "door" || shape.kind === "picture") {
          // The screen is marked where it hangs: a frame standing just in front of the panel.
          floor = new Mesh(floorBand(hx * 2, hy * 2), material);
          const out = hz + 0.01;
          floor.rotation.y = -shape.angle;
          floor.position.set(shape.centre.x - Math.sin(shape.angle) * out, shape.centre.y, shape.centre.z + Math.cos(shape.angle) * out);
        } else {
          floor = new Mesh(shape.outline ? outlineBand(shape.outline) : floorBand(hx * 2, hz * 2), material);
          floor.rotation.set(-Math.PI / 2, -shape.angle, 0, "YXZ");
          const top = shape.centre.y + hy;
          const reach = Math.hypot(hx, hz) + MARGIN;
          const foot = shape.centre.y - hy;
          // One that stands on another piece is marked on that piece's top; a wound strip, whose pole
          // stands on the floor, round the foot of that.
          liftAt = foot > FLOOR_LIFT && !shape.line ? () => foot + FLOOR_LIFT : top <= FLAT_TOP ? () => top + FLOOR_LIFT / 2 : (dx, dz) => floorLift(pickables, shape.id, shape.centre.x + dx, shape.centre.z + dz, reach);
          floor.position.set(shape.centre.x, liftAt(group.position.x, group.position.z), shape.centre.z);
        }
      }
      group.add(floor);
      this.followHidden();
      return true;
    },
  };
}
