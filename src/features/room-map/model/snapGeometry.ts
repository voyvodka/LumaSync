import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { type RoomMapConfig, resolveRoomFootprint, resolveScreenRotation, resolveStripWrap, screenTurn } from "@/shared/contracts/roomMap";
import { hueToPlanMetres, resolveHueChannelWorld } from "./hueChannelPosition";
import { furnitureObjectId, hueChannelObjectId, parseObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "./objectId";

export interface ObjectRect {
  id: string;
  x: number; // meters, top-left
  y: number;
  w: number;
  h: number;
  /** Degrees about its middle. Only a quarter turn has edges on the plan's axes. */
  r?: number;
  /** A wall offers the one axis it runs across, not its ends or middle. */
  axis?: "x" | "y";
  /** The mirror of another light across the screen's middle, at this x, or `over` y: met on both axes at once. */
  mirror?: number;
  over?: "x" | "y";
}

export type SnapGuideKind = "edge" | "centre" | "line" | "wall" | "mirror";

export interface SnapGuide {
  axis: "x" | "y";
  position: number; // meters
  kind?: SnapGuideKind;
  /** Where along the line its label sits: the mirror's line is named level with the light. */
  at?: number;
  span?: [number, number];
}

export interface SnapResult {
  snapX: number | null; // snapped x position (meters), null if no snap
  snapY: number | null;
  guides: SnapGuide[];
}

/** What a drag is held to, carried from one move to the next so it lets go further out than it caught. */
export interface SnapHold {
  x?: string;
  y?: string;
  mirror?: string;
}

export interface SnapOptions {
  /** Past this a held target lets go; within `threshold` a new one catches. */
  release?: number;
  hold?: SnapHold;
}

/** Engage and release radii on screen: never pulled from far, and no chatter at the edge. The
 *  engage radius is the grid's reach, so a guide never lets go where the grid still holds. */
export const SNAP_ENGAGE_PX = 10;
export const SNAP_RELEASE_PX = 14;
/** A room fitted small makes a few pixels a long way: a target past this never pulls. */
const SNAP_REACH_MAX_M = 0.15;

export function snapReach(px: number, metresPerPx: number): number {
  return Math.min(px * metresPerPx, SNAP_REACH_MAX_M * (px / SNAP_RELEASE_PX));
}

/** How far, in screen pixels, a press may wander and still be a click rather than a drag. 3 px let
 *  a trackpad click's wobble move what was only being selected. */
export const CLICK_SLOP_PX = 6;

/** A press that never left its spot selects; snapping it to the grid would move a piece nobody dragged. */
export function isClick(startX: number, startY: number, endX: number, endY: number): boolean {
  return Math.hypot(endX - startX, endY - startY) < CLICK_SLOP_PX;
}

// Both sides of a quarter: a 3D turn summed in radians lands a hair under 180 as often as on it.
const quarterTurned = (r: number | undefined) => {
  const m = ((((r ?? 0) % 90) + 90) % 90);
  return Math.min(m, 90 - m) < 1e-6;
};
const sideways = (r: number | undefined) => Math.abs((((r ?? 0) % 180) + 180) % 180 - 90) < 1e-6;

/** The box a piece covers on the plan's axes; a piece turned off a quarter offers its middle alone. */
function onAxes(rect: ObjectRect): ObjectRect {
  if (rect.r === undefined || rect.r === 0) return rect;
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  if (!quarterTurned(rect.r)) return { ...rect, x: cx, y: cy, w: 0, h: 0 };
  const [w, h] = sideways(rect.r) ? [rect.h, rect.w] : [rect.w, rect.h];
  return { ...rect, x: cx - w / 2, y: cy - h / 2, w, h };
}

export function getObjectRects(config: RoomMapConfig, excludeId: string): ObjectRect[] {
  const rects: ObjectRect[] = [];
  const dragged = parseObjectId(excludeId)?.kind;

  if (config.tvAnchor && excludeId !== TV_ANCHOR_OBJECT_ID) {
    const tv = config.tvAnchor;
    rects.push({ id: TV_ANCHOR_OBJECT_ID, x: tv.x, y: tv.y, w: tv.width, h: tv.height, ...(screenTurn(tv) !== 0 && { r: resolveScreenRotation(tv) }) });
  }

  for (const f of config.furniture) {
    const fId = furnitureObjectId(f.id);
    if (fId === excludeId) continue;
    // A corner desk offers its run and its wing, so a piece goes flush into its open corner too.
    coveredPieces(f).forEach(({ x, y, width: w, height: h, rotation }, i) => {
      const id = i === 0 ? fId : `${fId}~wing`;
      rects.push(rotation ? { id, x, y, w, h, r: rotation } : { id, x, y, w, h });
    });
  }

  // Lights line up with lights; a sofa caught on every bulb would never sit where it was put.
  if (dragged === "hue") {
    const { widthMeters, depthMeters } = config.dimensions;
    // The line out of the screen's middle: down the plan from the TV wall, across it at a side wall, and at any other
    // angle none, since a light is held to the plan's own axes.
    const tv = config.tvAnchor;
    const over = tv && quarterTurned(screenTurn(tv)) ? (sideways(screenTurn(tv)) ? "y" : "x") : null;
    const middle = !tv || !over ? null : over === "x" ? tv.x + tv.width / 2 : tv.y + tv.height / 2;
    for (const ch of config.hueChannels) {
      const id = hueChannelObjectId(ch.channelIndex);
      if (id === excludeId) continue;
      const at = hueToPlanMetres(resolveHueChannelWorld(ch, config.zones), widthMeters, depthMeters);
      rects.push({ id, x: at.x, y: at.y, w: 0, h: 0 });
      if (middle === null || !over || Math.abs(at[over] - middle) <= 1e-6) continue;
      rects.push({ id: `${id}~mirror`, x: at.x, y: at.y, w: 0, h: 0, [over]: 2 * middle - at[over], mirror: middle, ...(over === "y" && { over }) });
    }
  }

  // A piece goes flush against a wall it is brought to, and a pole; a light hangs where it is put.
  const onPole = dragged === "usb" && config.usbStrips.some((s) => usbStripObjectId(s.stripId) === excludeId && resolveStripWrap(s));
  if (dragged === "furniture" || excludeId === TV_ANCHOR_OBJECT_ID || onPole) {
    const corners = resolveRoomFootprint(config);
    corners.forEach((a, i) => {
      const b = corners[(i + 1) % corners.length]!;
      if (a.x === b.x && a.y !== b.y) rects.push({ id: `wall-${i}`, x: a.x, y: Math.min(a.y, b.y), w: 0, h: Math.abs(b.y - a.y), axis: "x" });
      else if (a.y === b.y && a.x !== b.x) rects.push({ id: `wall-${i}`, x: Math.min(a.x, b.x), y: a.y, w: Math.abs(b.x - a.x), h: 0, axis: "y" });
    });
  }

  // Origin (room center) as a zero-size rect so objects snap to it
  const ox = config.dimensions.widthMeters / 2;
  const oy = config.dimensions.depthMeters / 2;
  rects.push({ id: "__origin", x: ox, y: oy, w: 0, h: 0 });

  return rects;
}

type Role = "start" | "end" | "centre";
const ROLES: readonly [Role, Role][] = [
  ["start", "start"],
  ["end", "end"],
  ["centre", "centre"],
  ["start", "end"],
  ["end", "start"],
];

function guideKind(other: ObjectRect, role: Role): SnapGuideKind {
  if (other.axis) return "wall";
  if (other.w === 0 && other.h === 0) return other.id === "__origin" ? "centre" : "line";
  return role === "centre" ? "centre" : "edge";
}

interface AxisPick {
  key: string;
  diff: number;
  delta: number;
  guides: SnapGuide[];
}

/** Per axis: the target held from the last move while it is within `release`, else the nearest within `threshold`. */
function pickAxis(axis: "x" | "y", dragging: ObjectRect, others: readonly ObjectRect[], threshold: number, release: number, held: string | undefined): AxisPick | null {
  const lo = (r: ObjectRect) => (axis === "x" ? r.x : r.y);
  const size = (r: ObjectRect) => (axis === "x" ? r.w : r.h);
  const at = (r: ObjectRect, role: Role) => lo(r) + (role === "start" ? 0 : role === "end" ? size(r) : size(r) / 2);
  const across = (r: ObjectRect): [number, number] => (axis === "x" ? [r.y, r.y + r.h] : [r.x, r.x + r.w]);
  const mineAcross = across(dragging);
  let best: AxisPick | null = null;
  let kept: AxisPick | null = null;
  for (const other of others) {
    if (other.mirror !== undefined || (other.axis && other.axis !== axis)) continue;
    const target = onAxes(other);
    for (const [mine, theirs] of ROLES) {
      if (other.axis && theirs !== "start") continue;
      const dragVal = at(dragging, mine);
      const otherVal = at(target, theirs);
      const diff = Math.abs(dragVal - otherVal);
      const key = `${other.id}:${mine}:${theirs}`;
      // A wall runs the room's length; its guide is only as long as the piece against it.
      const theirsAcross = other.axis ? mineAcross : across(target);
      const span: [number, number] = [Math.min(mineAcross[0], theirsAcross[0]), Math.max(mineAcross[1], theirsAcross[1])];
      const guide: SnapGuide = { axis, position: otherVal, kind: guideKind(other, theirs), span };
      if (key === held && diff < release) kept = { key, diff, delta: otherVal - dragVal, guides: [guide] };
      if (diff < (best?.diff ?? threshold)) best = { key, diff, delta: otherVal - dragVal, guides: [guide] };
      else if (best && diff === best.diff && !best.guides.some((g) => g.position === otherVal)) best.guides.push(guide);
    }
  }
  return kept ?? best;
}

/** The screen's line, and the one level across it from the light to its mirror. */
function mirrorGuides({ x, y, mirror = 0, over = "x" }: ObjectRect): SnapGuide[] {
  const [on, along] = over === "x" ? [x, y] : [y, x];
  const other = 2 * mirror - on;
  return [
    { axis: over, position: mirror, kind: "mirror", at: along, span: [along, along] },
    { axis: over === "x" ? "y" : "x", position: along, kind: "line", span: [Math.min(on, other), Math.max(on, other)] },
  ];
}

export function computeSnap(
  dragging: ObjectRect,
  others: ObjectRect[],
  threshold: number,
  options: SnapOptions = {},
): SnapResult & { hold: SnapHold } {
  const release = Math.max(options.release ?? threshold, threshold);
  const hold = options.hold ?? {};
  const box = onAxes(dragging);

  // A light's mirror across the screen outranks a line: it is the pair being set up.
  let mirror: ObjectRect | null = null;
  let mirrorDiff = threshold;
  for (const other of others) {
    if (other.mirror === undefined) continue;
    const diff = Math.hypot(box.x + box.w / 2 - other.x, box.y + box.h / 2 - other.y);
    if (other.id === hold.mirror && diff < release) {
      mirror = other;
      break;
    }
    if (diff < mirrorDiff) {
      mirrorDiff = diff;
      mirror = other;
    }
  }
  if (mirror) {
    const dx = mirror.x - (box.x + box.w / 2);
    const dy = mirror.y - (box.y + box.h / 2);
    return {
      snapX: dragging.x + dx,
      snapY: dragging.y + dy,
      guides: mirrorGuides(mirror),
      hold: { mirror: mirror.id },
    };
  }

  const x = pickAxis("x", box, others, threshold, release, hold.x);
  const y = pickAxis("y", box, others, threshold, release, hold.y);
  return {
    snapX: x ? dragging.x + x.delta : null,
    snapY: y ? dragging.y + y.delta : null,
    guides: [...(x?.guides ?? []), ...(y?.guides ?? [])],
    hold: { ...(x ? { x: x.key } : {}), ...(y ? { y: y.key } : {}) },
  };
}
