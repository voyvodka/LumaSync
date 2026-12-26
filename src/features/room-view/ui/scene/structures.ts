// The room's own build in the 3D view. A door is a real gap in its wall, as the reference draws a
// doorway, so it reads in a cut wall's stub too; a window or a niche is drawn on the wall's face —
// a hole would notch a wall that stands lower than the window's top. Columns and beams stand at the
// walls' height with the walls' cap: at the ceiling, over 70% walls, they read as stray planks.
import { BoxGeometry, BufferAttribute, type BufferGeometry, Color, CylinderGeometry, Matrix4, PlaneGeometry } from "three";

import { doorObjectId, pictureObjectId, windowObjectId } from "@/features/room-map/model/objectId";
import { decorLightHeight } from "@/features/room-map/model/decorLight";
import { coveredHalf } from "@/features/room-map/model/pieceGeometry";
import { anchorWallItem, DOOR_CASING_M, type WallAnchor, wallFacing } from "@/features/room-map/model/roomStructures";
import { wallItemObjectId } from "@/features/room-map/model/wallItems";
import {
  type BeamStructure,
  type ColumnStructure,
  CURTAIN_STYLES,
  DECOR_LIGHT_KELVIN,
  type DecorLightFixture,
  type DoorStructure,
  type NicheStructure,
  type RoomMapConfig,
  STRUCTURE_KINDS,
  type WallColor,
  type WallStructure,
  type WindowStructure,
} from "@/shared/contracts/roomMap";
import { isWallStructure, resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";
import { kelvinToRgb } from "@/shared/lib/color";

import { clothFoot, curtainsAt } from "../../model/curtains";
import { coveredPieces } from "../../model/deskPlan";
import { baseOf, classifyFurniture, drawnTop, FURNITURE_TONE_COLORS } from "../../model/furnitureModel";
import type { Pickable } from "../../model/picking";
import { pictureUnder, UNDER_WALL_TOP } from "../../model/pictureDrawn";
import type { OutlineEdge } from "../../model/roomOutline";
import { WALL_PALETTE } from "../../model/surfaceColours";
import { KIT, shade } from "./accentKit";
import type * as Accents from "./accents";
import { openRuns, WALL_THICKNESS, type WallGap } from "./environment";
import { PALETTE } from "./palette";
import { block, joined, type Part, ring, transformParts } from "./parts";

const FRAME = 0xeceae4;
/** The sky through a pane, from its head down to the horizon, over which the scene lays the hour's
 *  colour: one flat tone read as a switched-off screen. */
const PANE = [1, 1.04, 1.12, 1.24, 1.42, 1.2, 0.72, 0.5];
/** Under 30° the leaf read as a shut door, and in slate it matched the pane and the niche's back. */
const DOOR_AJAR = (30 * Math.PI) / 180;
const CASING_PROUD = 0.02;
const FRAME_BAR = 0.05;
const FRAME_PROUD = 0.03;
/** A window's top stays this far under its wall's: the reference never notches a wall's top. */
const WINDOW_HEADROOM = 0.15;
const SILL_OUT = 0.09;
const SILL_THICKNESS = 0.03;
/** How far its board runs past the window on each side. */
const SILL_PAST = 0.05;
/** Behind curtains, shallower: they hang near enough the wall for their rod to cover the window's head. */
const CURTAINED_SILL_OUT = 0.05;
/** How far under its height a rod covers the wall, from the corner the room opens at. A window's head any
 *  higher showed over the rod as a loose white bar. */
const ROD_COVERS = 0.12;
/** Half as deep as a picture stands off its wall. */
const PICTURE_HALF = 0.014;
/** Half as deep as a door does that is carried shut. */
const DOOR_HALF = 0.03;

export interface StructurePlan {
  /** Door gaps, by edge index. */
  gaps: Map<number, WallGap[]>;
  /** What is drawn on a wall's face, by edge index; hidden while the wall is cut. */
  wallParts: Map<number, Part[]>;
  /** What is picked and lifted by itself on a wall, by edge index: the windows with their curtains, the doors and
   *  the pictures. Out of reach while the wall is cut. */
  hangings: Map<number, Hanging[]>;
  /** Something hangs on a wall that a light thrown on it must stay behind. */
  hung: boolean;
  columns: ColumnStructure[];
  beams: BeamStructure[];
}

export interface Hanging {
  pick: Pickable;
  parts: Part[];
  /** A door in the hand: its leaf and casing, shut on the wall's face. As it stands it is half in its gap, which
   *  stays behind. */
  shut?: () => Part[];
}

interface Placed {
  edge: number;
  e: OutlineEdge;
  alongX: boolean;
  /** The item's middle along the wall's axis, and the wall's inner face across it, in scene metres. */
  along: number;
  face: number;
  /** Into the room, on the across axis. */
  inward: 1 | -1;
  width: number;
}

function place(item: WallStructure, config: RoomMapConfig, edges: readonly OutlineEdge[]): Placed | null {
  const anchor = anchorWallItem(item, config);
  if (!anchor) return null;
  const { widthMeters: W, depthMeters: D } = config.dimensions;
  const face = anchor.alongX ? anchor.at - D / 2 : anchor.at - W / 2;
  const along = anchor.alongX ? anchor.centre - W / 2 : anchor.centre - D / 2;
  const edge = edges.findIndex((e) => {
    const alongX = e.outwardZ !== 0;
    if (alongX !== anchor.alongX) return false;
    const [lo, hi, at] = alongX ? [Math.min(e.ax, e.bx), Math.max(e.ax, e.bx), e.az] : [Math.min(e.az, e.bz), Math.max(e.az, e.bz), e.ax];
    return Math.abs(at - face) < 1e-6 && along >= lo - 1e-6 && along <= hi + 1e-6;
  });
  if (edge < 0) return null;
  const e = edges[edge]!;
  return { edge, e, alongX: anchor.alongX, along, face, inward: anchor.inward, width: anchor.width };
}

/** A box `w` along the wall, `h` tall from `y`, `t` thick from `across` into the room. */
function slab(p: Placed, along: number, w: number, y: number, h: number, across: number, t: number, colour: number, radius = 0.004): Part {
  const mid = p.face + p.inward * (across + t / 2);
  return p.alongX ? block(w, h, t, along, y, mid, colour, radius) : block(t, h, w, mid, y, along, colour, radius);
}

/** Where a window's uprights stand, from its middle: a light about every 80 cm. */
function mullions(w: number): number[] {
  const lights = Math.max(2, Math.round(w / 0.85));
  return Array.from({ length: lights - 1 }, (_, i) => -w / 2 + (w * (i + 1)) / lights);
}

/** The sky from head to sill as one sheet, its tones blended down it. */
function pane(p: Placed, w: number, sill: number, h: number): Part {
  const geometry = new PlaneGeometry(w, h, 1, PANE.length - 1);
  const tones = new Float32Array(geometry.getAttribute("position").count * 3);
  PANE.forEach((k, row) => tones.fill(Math.min(k * 0.7, 1), row * 6, row * 6 + 6));
  geometry.setAttribute("color", new BufferAttribute(tones, 3));
  const face = p.face + p.inward * 0.012;
  geometry.rotateY(p.alongX ? (p.inward > 0 ? 0 : Math.PI) : (p.inward * Math.PI) / 2);
  geometry.translate(p.alongX ? p.along : face, sill + h / 2, p.alongX ? face : p.along);
  return { geometry, color: 0xffffff, finish: "pane", castShadow: false };
}

function windowParts(p: Placed, item: WindowStructure, top: number, sillOut = SILL_OUT): Part[] {
  const w = p.width;
  const sill = item.sillMeters;
  const head = Math.min(sill + item.heightMeters, top);
  if (head - sill < FRAME_BAR * 3) return [];
  const h = head - sill;
  const left = p.along - w / 2 + FRAME_BAR / 2;
  const right = p.along + w / 2 - FRAME_BAR / 2;
  return [
    // The pane sits behind the frame's face, so the frame reads as a reveal.
    pane(p, w - FRAME_BAR, sill, h),
    slab(p, left, FRAME_BAR, sill, h, 0, FRAME_PROUD, FRAME),
    slab(p, right, FRAME_BAR, sill, h, 0, FRAME_PROUD, FRAME),
    slab(p, p.along, w, head - FRAME_BAR, FRAME_BAR, 0, FRAME_PROUD, FRAME),
    slab(p, p.along, w, sill, FRAME_BAR, 0, FRAME_PROUD, FRAME),
    ...mullions(w).map((x) => slab(p, p.along + x, FRAME_BAR * 0.7, sill, h, 0, FRAME_PROUD * 0.8, FRAME)),
    slab(p, p.along, w + 2 * SILL_PAST, sill - SILL_THICKNESS, SILL_THICKNESS, 0, sillOut, FRAME),
    // The handle on the opening light.
    slab(p, p.along + (mullions(w)[0] ?? 0) + 0.035, 0.018, sill + h * 0.42, 0.1, 0.02, 0.025, PALETTE.metalSoft),
  ];
}

// No real hollow fits a 10 cm wall, and lips round the niche read as a picture frame.
function nicheParts(p: Placed, item: NicheStructure, top: number, paint: WallColor): Part[] {
  const look = WALL_PALETTE[paint] ?? WALL_PALETTE.warmWhite;
  const tone = (k: number) => new Color(look.wall).multiplyScalar(k).getHex();
  const w = p.width;
  const bottom = item.bottomMeters;
  const head = Math.min(bottom + item.heightMeters, top);
  if (head - bottom < 0.2) return [];
  const h = head - bottom;
  // Its back in even shade under a head that darkens in steps, and the jamb the light comes past.
  const steps = [0.55, 0.63, 0.7, 0.76, 0.81, 0.85];
  const band = 0.02;
  const under = h - steps.length * band;
  return [
    slab(p, p.along, w, bottom, under, 0, 0.008, tone(0.87), 0),
    ...steps.map((k, i) => slab(p, p.along, w, head - (i + 1) * band, band, 0, 0.008, tone(k), 0)),
    ...[-1, 1].map((side) => slab(p, p.along + side * (w / 2 - 0.015), 0.03, bottom, under, 0.001, 0.008, tone(side < 0 ? 0.68 : 0.8), 0)),
    slab(p, p.along, w + 0.03, bottom - 0.03, 0.03, 0, Math.min(item.depth, 0.08), look.cap),
  ];
}

const doorHeight = (item: DoorStructure, standing: number) => Math.min(item.heightMeters, standing - 0.05);

function casing(p: Placed, height: number, proud: number): Part[] {
  const side = p.width / 2 + DOOR_CASING_M / 2;
  return [
    slab(p, p.along - side, DOOR_CASING_M, 0, height + DOOR_CASING_M, 0, proud, FRAME),
    slab(p, p.along + side, DOOR_CASING_M, 0, height + DOOR_CASING_M, 0, proud, FRAME),
    slab(p, p.along, p.width, height, DOOR_CASING_M, 0, proud, FRAME),
  ];
}

/** Which way along the wall's axis the hinge is, for a door hung on the left as seen from inside. */
const leftOf = ({ e, alongX }: Placed): 1 | -1 => ((alongX ? e.outwardZ : -e.outwardX) > 0 ? 1 : -1);

/** A door's leaf and the panels let into it. */
function doorTones({ tone }: DoorStructure): [number, number] {
  if (!tone) return [PALETTE.oakDark, PALETTE.walnut];
  const colour = FURNITURE_TONE_COLORS[tone];
  return [colour, shade(colour, 0.82)];
}

/** The leaf and its casing shut, on the wall's face. */
function shutDoor(p: Placed, item: DoorStructure, standing: number): Part[] {
  const height = doorHeight(item, standing);
  const [leafTone, panelTone] = doorTones(item);
  const wood = (part: Part): Part => ({ ...part, finish: "wood" });
  const handle = p.along - leftOf(p) * (item.hinge === "left" ? 1 : -1) * (p.width / 2 - 0.08);
  const panels = ([[0.14, 0.72], [1.12, height - 1.3]] as const).filter(([y, h]) => h >= 0.15 && y + h <= height - 0.08);
  return [
    wood(slab(p, p.along, p.width, 0, height, 0, 0.02, leafTone)),
    ...panels.map(([y, h]) => wood(slab(p, p.along, p.width - 0.26, y, h, 0.02, 0.003, panelTone))),
    ...panels.map(([y, h]) => wood(slab(p, p.along, p.width - 0.32, y + 0.03, h - 0.06, 0.02, 0.006, leafTone))),
    slab(p, handle, 0.045, 0.94, 0.17, 0.02, 0.008, FRAME),
    slab(p, handle, 0.1, 1.0, 0.02, 0.02, 0.035, FRAME),
    ...casing(p, height, 0.03),
  ];
}

function doorParts(p: Placed, item: DoorStructure, standing: number, paint: WallColor): Part[] {
  const height = doorHeight(item, standing);
  const [leafTone, panelTone] = doorTones(item);
  if (height < 0.3) return [];
  // Facing the wall from inside, the outward direction, and its left.
  const outward = { x: p.e.outwardX, z: p.e.outwardZ };
  const left = { x: outward.z, z: -outward.x };
  const sign = item.hinge === "left" ? 1 : -1;
  const middle = p.alongX ? { x: p.along, z: p.face } : { x: p.face, z: p.along };
  const hinge = {
    x: middle.x + left.x * sign * (p.width / 2) + outward.x * 0.05,
    z: middle.z + left.z * sign * (p.width / 2) + outward.z * 0.05,
  };
  const closed = { x: -left.x * sign, z: -left.z * sign };
  const open = item.swing === "in" ? { x: -outward.x, z: -outward.z } : outward;
  const dir = {
    x: closed.x * Math.cos(DOOR_AJAR) + open.x * Math.sin(DOOR_AJAR),
    z: closed.z * Math.cos(DOOR_AJAR) + open.z * Math.sin(DOOR_AJAR),
  };
  const leaf: Part = { ...block(p.width - 0.02, height - 0.01, 0.04, 0, 0, 0, leafTone, 0.006), finish: "wood" };
  const handle = block(0.1, 0.02, 0.08, (p.width - 0.02) / 2 - 0.08, 1.0, 0, FRAME, 0.006);
  const lw = p.width - 0.02;
  // Two panels let into each face, a lever on both, and the hinges' knuckles.
  const swung = [leaf, handle, block(0.045, 0.17, 0.052, lw / 2 - 0.05, 0.94, 0, FRAME, 0.004)];
  for (const [y, h] of [[0.14, 0.72], [1.12, height - 1.3]] as const) {
    if (h < 0.15 || y + h > height - 0.08) continue;
    swung.push({ ...block(lw - 0.24, h, 0.044, 0, y, 0, panelTone, 0.002), finish: "wood" }, { ...block(lw - 0.3, h - 0.06, 0.05, 0, y + 0.03, 0, leafTone, 0.008), finish: "wood" });
  }
  const centre = { x: hinge.x + (dir.x * p.width) / 2, z: hinge.z + (dir.z * p.width) / 2 };
  transformParts(swung, new Matrix4().makeTranslation(centre.x, 0, centre.z).multiply(new Matrix4().makeRotationY(Math.atan2(-dir.z, dir.x))));
  const look = WALL_PALETTE[paint] ?? WALL_PALETTE.warmWhite;
  const parts = [...swung];
  const lintel = standing - height - 0.005;
  if (lintel > 0.01) {
    parts.push(slab(p, p.along, p.width, height, lintel, -WALL_THICKNESS, WALL_THICKNESS, look.wall));
    parts.push(slab(p, p.along, p.width, standing - 0.005, 0.005, -WALL_THICKNESS, WALL_THICKNESS, look.cap));
  }
  parts.push(...casing(p, height, CASING_PROUD));
  return parts;
}

export interface DecorLight {
  id: string;
  x: number;
  y: number;
  fixture: DecorLightFixture;
  /** Its lit part's height, metres. */
  height: number;
  colour: number;
}

export function decorLights(config: RoomMapConfig, ceiling: number): DecorLight[] {
  const out: DecorLight[] = [];
  for (const s of resolveRoomStructures(config)) {
    if (s.kind !== STRUCTURE_KINDS.LIGHT) continue;
    const { r, g, b } = kelvinToRgb(s.kelvin ?? DECOR_LIGHT_KELVIN);
    out.push({ id: s.id, x: s.x, y: s.y, fixture: s.fixture, height: decorLightHeight(s, ceiling), colour: (r << 16) | (g << 8) | b });
  }
  return out;
}

export interface WallFrame {
  wall: Pick<WallAnchor, "alongX" | "at" | "lo" | "inward">;
  /** Along the wall and up it, in room metres. */
  from: number;
  to: number;
  low: number;
  high: number;
  /** How far it stands off the wall. */
  proud: number;
}

/** The frames of the doors and windows, over which something laid on their wall has to run. */
export function wallFrames(config: RoomMapConfig): WallFrame[] {
  return resolveRoomStructures(config).flatMap((s): WallFrame[] => {
    if (s.kind !== STRUCTURE_KINDS.DOOR && s.kind !== STRUCTURE_KINDS.WINDOW) return [];
    const wall = anchorWallItem(s, config);
    if (!wall) return [];
    const door = s.kind === STRUCTURE_KINDS.DOOR;
    const half = wall.width / 2 + (door ? DOOR_CASING_M : 0);
    const [low, high] = door ? [0, s.heightMeters + DOOR_CASING_M] : [s.sillMeters, s.sillMeters + s.heightMeters];
    return [{ wall, from: wall.centre - half, to: wall.centre + half, low, high, proud: door ? CASING_PROUD : FRAME_PROUD }];
  });
}

/** The boards under the windows. Closed curtains hang before a window drawn without one. */
export function sillBoards(config: RoomMapConfig): WallFrame[] {
  return resolveRoomStructures(config).flatMap((s): WallFrame[] => {
    if (s.kind !== STRUCTURE_KINDS.WINDOW || s.curtains === CURTAIN_STYLES.CLOSED) return [];
    const wall = anchorWallItem(s, config);
    if (!wall) return [];
    const half = wall.width / 2 + SILL_PAST;
    return [{ wall, from: wall.centre - half, to: wall.centre + half, low: s.sillMeters - SILL_THICKNESS, high: s.sillMeters, proud: s.curtains ? CURTAINED_SILL_OUT : SILL_OUT }];
  });
}

/** How high the walls must stand to keep every window and niche under their top, or 0. */
export function openingsTop(config: RoomMapConfig): number {
  let top = 0;
  for (const s of resolveRoomStructures(config)) {
    if (s.kind === STRUCTURE_KINDS.WINDOW) top = Math.max(top, s.sillMeters + s.heightMeters + WINDOW_HEADROOM);
    if (s.kind === STRUCTURE_KINDS.NICHE || s.kind === STRUCTURE_KINDS.PICTURE) top = Math.max(top, s.bottomMeters + s.heightMeters + WINDOW_HEADROOM);
  }
  return top;
}

export function doorGaps(config: RoomMapConfig, edges: readonly OutlineEdge[]): Map<number, WallGap[]> {
  const gaps = new Map<number, WallGap[]>();
  for (const s of resolveRoomStructures(config)) {
    if (s.kind !== STRUCTURE_KINDS.DOOR) continue;
    const p = place(s, config, edges);
    if (!p) continue;
    gaps.set(p.edge, [...(gaps.get(p.edge) ?? []), { from: p.along - p.width / 2, to: p.along + p.width / 2 }]);
  }
  return gaps;
}

/** Built into the floor, so it stays when the wall is cut. */
export function thresholds(gaps: ReadonlyMap<number, readonly WallGap[]>, edges: readonly OutlineEdge[]): Part[] {
  const parts: Part[] = [];
  for (const [i, list] of gaps) {
    const e = edges[i];
    if (!e) continue;
    const alongX = e.outwardZ !== 0;
    for (const gap of list) {
      const mid = (gap.from + gap.to) / 2;
      const length = gap.to - gap.from;
      const x = alongX ? mid : e.ax + (e.outwardX * WALL_THICKNESS) / 2;
      const z = alongX ? e.az + (e.outwardZ * WALL_THICKNESS) / 2 : mid;
      parts.push(alongX ? block(length, 0.015, WALL_THICKNESS, x, 0, z, PALETTE.skirting, 0.004) : block(WALL_THICKNESS, 0.015, length, x, 0, z, PALETTE.skirting, 0.004));
    }
  }
  return parts;
}

/** The top of what stands against the wall across `half` either side of the item, or 0: curtains stop over it. */
function standingBefore(p: Placed, half: number, config: RoomMapConfig): number {
  const { widthMeters: W, depthMeters: D } = config.dimensions;
  const models = classifyFurniture(config);
  let top = 0;
  for (const f of config.furniture.flatMap(coveredPieces)) {
    const model = models.get(f.id);
    if (!model) continue;
    const { hx, hy } = coveredHalf({ w: f.width, h: f.height, r: f.rotation ?? 0 });
    const [x, z] = [f.x + f.width / 2 - W / 2, f.y + f.height / 2 - D / 2];
    const [along, halfAlong, across, halfAcross] = p.alongX ? [x, hx, z, hy] : [z, hy, x, hx];
    if (Math.abs(along - p.along) >= half + halfAlong || Math.abs(across - p.face) >= halfAcross + 0.15) continue;
    top = Math.max(top, baseOf(model) + drawnTop(f, model));
  }
  return top;
}

/** Where every structure goes, under walls `standing` high: the doors' gaps in their walls, what is
 *  drawn on the walls' faces, and the columns and beams to build. `only`: of what is on a wall, those alone. */
export function planStructures(config: RoomMapConfig, edges: readonly OutlineEdge[], paintOf: (edge: number) => WallColor, standing: number, accents?: typeof Accents, only?: ReadonlySet<string>): StructurePlan {
  const structures = resolveRoomStructures(config);
  const gaps = doorGaps(config, edges);
  const wallParts = new Map<number, Part[]>();
  const hangings: StructurePlan["hangings"] = new Map();
  const hang = (edge: number, pick: Pickable, parts: Part[], shut?: () => Part[]) => hangings.set(edge, [...(hangings.get(edge) ?? []), { pick, parts, shut }]);
  const top = standing - UNDER_WALL_TOP;
  for (const s of structures) {
    if (!isWallStructure(s) || (only && (s.kind === STRUCTURE_KINDS.NICHE || !only.has(wallItemObjectId(s))))) continue;
    const p = place(s, config, edges);
    if (!p) continue;
    if (s.kind === STRUCTURE_KINDS.PICTURE) {
      if (!accents) continue;
      const angle = wallFacing(p);
      const { bottomMeters: bottom, heightMeters: h } = pictureUnder(s, standing);
      const [x, z] = p.alongX ? [p.along, p.face] : [p.face, p.along];
      const hung = accents.picture(KIT, s, p.width, h);
      transformParts(hung, new Matrix4().makeTranslation(x, bottom, z).multiply(new Matrix4().makeRotationY(-angle)));
      const out = p.inward * PICTURE_HALF;
      const pick: Pickable = {
        id: pictureObjectId(s.id),
        kind: "picture",
        centre: { x: p.alongX ? x : x + out, y: bottom + h / 2, z: p.alongX ? z + out : z },
        half: [p.width / 2, h / 2, PICTURE_HALF],
        angle,
        rises: true,
      };
      hang(p.edge, pick, hung);
      continue;
    }
    if (s.kind === STRUCTURE_KINDS.WINDOW) {
      const run = accents && s.curtains ? curtainsAt(config, s, anchorWallItem(s, config)!) : null;
      const rodY = Math.min(s.sillMeters + s.heightMeters + ROD_COVERS, standing - 0.02);
      const head = Math.min(s.sillMeters + s.heightMeters, top, run ? rodY - ROD_COVERS : top);
      const h = head - s.sillMeters;
      if (h < FRAME_BAR * 3) continue;
      const parts = run && s.curtains === CURTAIN_STYLES.CLOSED ? [] : windowParts(p, s, head, run ? CURTAINED_SILL_OUT : SILL_OUT);
      const angle = wallFacing(p);
      const [x, z] = p.alongX ? [p.along, p.face] : [p.face, p.along];
      // As deep as what hangs before it, so the mark stands in front of the cloth.
      const reach = run ? 0.06 : 0.03;
      const out = p.inward * reach;
      const middle = { x: p.alongX ? x : x + out, y: s.sillMeters + h / 2, z: p.alongX ? z + out : z };
      let pick: Pickable = { id: windowObjectId(s.id), kind: "window", centre: middle, half: [p.width / 2, h / 2, reach], angle };
      if (accents && run) {
        const { from, to } = run.rod;
        const foot = clothFoot(s.sillMeters, standingBefore(p, Math.max(-from, to), config));
        // By all that hangs there: closed, the cloth is all there is to see of it. Cut short on one side, its middle is not
        // the window's.
        const aside = (from + to) / 2;
        const centre = { x: middle.x + aside * Math.cos(angle), y: (foot + rodY) / 2, z: middle.z + aside * Math.sin(angle) };
        pick = { ...pick, centre, half: [(to - from) / 2, (rodY - foot) / 2, reach], stored: { ...middle, y: centre.y } };
        const cloth = accents.curtains(KIT, s, run, rodY, foot);
        transformParts(cloth, new Matrix4().makeTranslation(x, 0, z).multiply(new Matrix4().makeRotationY(-angle)));
        parts.push(...cloth);
      }
      hang(p.edge, pick, parts);
      continue;
    }
    if (s.kind === STRUCTURE_KINDS.DOOR) {
      const parts = doorParts(p, s, standing, paintOf(p.edge));
      if (parts.length === 0) continue;
      const half = doorHeight(s, standing) / 2;
      const out = p.inward * DOOR_HALF;
      const [x, z] = p.alongX ? [p.along, p.face + out] : [p.face + out, p.along];
      hang(p.edge, { id: doorObjectId(s.id), kind: "door", centre: { x, y: half, z }, half: [p.width / 2, half, DOOR_HALF], angle: wallFacing(p) }, parts, () => shutDoor(p, s, standing));
      continue;
    }
    const parts = nicheParts(p, s, top, paintOf(p.edge));
    if (parts.length > 0) wallParts.set(p.edge, [...(wallParts.get(p.edge) ?? []), ...parts]);
  }
  return {
    hangings,
    hung: accents !== undefined && structures.some((s) => s.kind === STRUCTURE_KINDS.PICTURE || (s.kind === STRUCTURE_KINDS.WINDOW && s.curtains !== undefined)),
    gaps,
    wallParts,
    columns: structures.filter((s): s is ColumnStructure => s.kind === STRUCTURE_KINDS.COLUMN),
    beams: structures.filter((s): s is BeamStructure => s.kind === STRUCTURE_KINDS.BEAM),
  };
}

/** Paints a unit-tall geometry as a wall: its top the cap, its sides darkening toward the floor. */
export function paintAsWall(geometry: BufferGeometry, paint: WallColor): BufferGeometry {
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  const look = WALL_PALETTE[paint] ?? WALL_PALETTE.warmWhite;
  const wall = new Color(look.wall);
  const cap = new Color(look.cap);
  const shade = new Color();
  const colours = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    const c = normal.getY(i) > 0.5 ? cap : shade.copy(wall).multiplyScalar(0.86 + 0.14 * position.getY(i));
    colours.set([c.r, c.g, c.b], i * 3);
  }
  geometry.setAttribute("color", new BufferAttribute(colours, 3));
  return geometry;
}

/** One wall along its axis with its doors' gaps left open, unit tall: `centre` is the mesh's place
 *  on that axis, `span` its length. */
export function gappedWallGeometry(alongX: boolean, span: number, centre: number, gaps: readonly WallGap[], thickness: number, paint: WallColor): BufferGeometry | null {
  const pieces: BufferGeometry[] = [];
  for (const [from, to] of openRuns(centre - span / 2, centre + span / 2, gaps)) {
    const length = to - from;
    const box = new BoxGeometry(alongX ? length : thickness, 1, alongX ? thickness : length);
    const offset = (from + to) / 2 - centre;
    box.translate(alongX ? offset : 0, 0.5, alongX ? 0 : offset);
    pieces.push(box);
  }
  return pieces.length > 0 ? paintAsWall(joined(pieces), paint) : null;
}

/** A column, unit tall: a square or round shaft its footprint's size. */
export function columnGeometry(column: ColumnStructure, paint: WallColor): BufferGeometry {
  const geometry =
    column.shape === "round"
      ? new CylinderGeometry(column.width / 2, column.width / 2, 1, 24)
      : new BoxGeometry(column.width, 1, column.depth);
  if (column.shape === "round") geometry.scale(1, 1, column.depth / column.width);
  geometry.translate(0, 0.5, 0);
  return paintAsWall(geometry, paint);
}

/** The skirting round a column's foot; it stays when the column is cut. */
export function columnFoot(column: ColumnStructure): Part {
  const proud = 0.024;
  if (column.shape !== "round") return block(column.width + proud, 0.07, column.depth + proud, 0, 0, 0, PALETTE.skirting, 0.004);
  const foot = ring(column.width / 2 - 0.01, (column.width + proud) / 2, 0.07, 0, 0, 0, PALETTE.skirting, 32);
  foot.geometry.scale(1, 1, column.depth / column.width);
  return foot;
}

/** A beam from end to end, `dropMeters` deep, its top at `top`. */
export function beamGeometry(beam: BeamStructure, dims: RoomMapConfig["dimensions"], top: number, paint: WallColor): BufferGeometry {
  const ax = beam.x1 - dims.widthMeters / 2;
  const az = beam.y1 - dims.depthMeters / 2;
  const bx = beam.x2 - dims.widthMeters / 2;
  const bz = beam.y2 - dims.depthMeters / 2;
  const length = Math.max(Math.hypot(bx - ax, bz - az), 0.05);
  const drop = Math.min(beam.dropMeters, top - 0.2);
  const geometry = new BoxGeometry(length, 1, beam.width);
  geometry.translate(0, 0.5, 0);
  paintAsWall(geometry, paint);
  geometry.scale(1, drop, 1);
  geometry.applyMatrix4(new Matrix4().makeTranslation((ax + bx) / 2, top - drop, (az + bz) / 2).multiply(new Matrix4().makeRotationY(Math.atan2(-(bz - az), bx - ax))));
  return geometry;
}
