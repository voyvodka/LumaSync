import { hueToPlanMetres, resolveHueChannelWorld } from "@/features/room-map/model/hueChannelPosition";
import { segmentSpots } from "@/features/room-map/model/hueLamps";
import { decorLightObjectId, furnitureObjectId, hueChannelObjectId, pictureObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "@/features/room-map/model/objectId";
import { poleOutline } from "@/features/room-map/model/stripWrap";
import { type WallItem, wallItemObjectId } from "@/features/room-map/model/wallItems";
import { type FurniturePlacement, type HueChannelPlacement, resolveStripDensity, type RoomMapConfig, type RoomStructure, stripPoints, type TvAnchorPlacement, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { tvMountHeight } from "./roomSpace";

export interface PieceNudge {
  objectId: string;
  /** Plan metres, which are scene metres along x and z. */
  dx: number;
  dy: number;
  reshape?: { scaleX: number; scaleY: number; aboutY: number; raise: number };
}

// Past this a stretched copy reads as wrong, not as the step it is: the room is built again instead.
const RESHAPE_REACH = 0.15;
const RAISE_REACH_M = 0.15;
const TV_RESHAPED = new Set<keyof TvAnchorPlacement>(["x", "y", "width", "mountHeightMeters"]);

const NUDGED_KEYS = new Set<keyof RoomMapConfig>(["furniture", "tvAnchor", "usbStrips"]);

function shiftOf<T extends object>(prev: T, next: T, moved: readonly [keyof T, keyof T][]): { dx: number; dy: number } | null {
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)] as (keyof T)[]);
  const [[ax, ay]] = moved as [[keyof T, keyof T]];
  const dx = (next[ax] as number) - (prev[ax] as number);
  const dy = (next[ay] as number) - (prev[ay] as number);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  for (const [kx, ky] of moved) {
    keys.delete(kx);
    keys.delete(ky);
    if (Math.abs((next[kx] as number) - (prev[kx] as number) - dx) > 1e-9) return null;
    if (Math.abs((next[ky] as number) - (prev[ky] as number) - dy) > 1e-9) return null;
  }
  for (const key of keys) if (prev[key] !== next[key]) return null;
  return { dx, dy };
}

/** `next` as one piece of `built` slid across the floor, as the inspector's X and Y step it; else null. */
export function pieceNudge(built: RoomMapConfig, next: RoomMapConfig): PieceNudge | null {
  const keys = new Set([...Object.keys(built), ...Object.keys(next)] as (keyof RoomMapConfig)[]);
  const changed = [...keys].filter((key) => built[key] !== next[key]);
  if (changed.length !== 1 || !NUDGED_KEYS.has(changed[0]!)) return null;
  // A step back to where it was built is a nudge of nothing, not a rebuild.
  const nudge = (objectId: string, shift: { dx: number; dy: number } | null) => (shift ? { objectId, ...shift } : null);

  if (changed[0] === "tvAnchor") {
    if (!built.tvAnchor || !next.tvAnchor) return null;
    return tvNudge(built, built.tvAnchor, next.tvAnchor);
  }
  const [before, after] = changed[0] === "furniture" ? [built.furniture, next.furniture] : [built.usbStrips, next.usbStrips];
  if (before.length !== after.length) return null;
  const moved = after.flatMap((item, i) => (item === before[i] ? [] : [i]));
  if (moved.length !== 1) return null;
  const i = moved[0]!;
  if (changed[0] === "furniture") {
    const [was, now] = [built.furniture[i]!, next.furniture[i]!];
    return was.id === now.id ? nudge(furnitureObjectId(now.id), shiftOf(was, now, [["x", "y"]])) : null;
  }
  const [was, now] = [built.usbStrips[i]!, next.usbStrips[i]!];
  if (was.stripId !== now.stripId) return null;
  const [from, to] = [poleOutline(built, was), poleOutline(built, now)];
  // Onto a column or off it a wound strip is another shape.
  if (from?.column != null || to?.column != null) return null;
  const slid = shiftOf(was, now, [
    ["startX", "startY"],
    ["endX", "endY"],
  ]);
  // A pole goes from where it is drawn: one stored in a wall stands clear of it.
  return nudge(usbStripObjectId(now.stripId), slid && from && to ? { dx: to.x - from.x, dy: to.y - from.y } : slid);
}

function tvNudge(built: RoomMapConfig, was: TvAnchorPlacement, now: TvAnchorPlacement): PieceNudge | null {
  const keys = new Set([...Object.keys(was), ...Object.keys(now)] as (keyof TvAnchorPlacement)[]);
  for (const key of keys) if (!TV_RESHAPED.has(key) && was[key] !== now[key]) return null;
  if (!(now.width > 0) || !Number.isFinite(now.x) || !Number.isFinite(now.y)) return null;
  const dx = now.x + now.width / 2 - (was.x + was.width / 2);
  const dy = now.y - was.y;
  if (!Number.isFinite(dx)) return null;
  const aboutY = tvMountHeight(was, built.dimensions);
  const raise = tvMountHeight(now, built.dimensions) - aboutY;
  // One scale for both: an aspect change is not in TV_RESHAPED, so the shape is the built one.
  const scale = now.width / was.width;
  if (!Number.isFinite(raise) || Math.abs(raise) > RAISE_REACH_M || Math.abs(scale - 1) > RESHAPE_REACH) return null;
  const reshaped = scale !== 1 || raise !== 0;
  return { objectId: TV_ANCHOR_OBJECT_ID, dx, dy, ...(reshaped ? { reshape: { scaleX: scale, scaleY: scale, aboutY, raise } } : {}) };
}

const GROUP_KEYS = new Set<keyof RoomMapConfig>(["furniture", "tvAnchor", "usbStrips", "hueChannels", "structures"]);

/** What of a list changed, each as `read` says it was slid; null where one was not, or the list is another. */
function slidIn<T extends object>(before: readonly T[], after: readonly T[], read: (was: T, now: T) => PieceNudge | null): PieceNudge[] | null {
  if (before.length !== after.length) return null;
  const nudges = after.flatMap((now, i) => (now === before[i] ? [] : [read(before[i]!, now)]));
  return nudges.every((nudge) => nudge !== null) ? nudges : null;
}

function pieceSlid(was: FurniturePlacement, now: FurniturePlacement): PieceNudge | null {
  const shift = was.id === now.id ? shiftOf(was, now, [["x", "y"]]) : null;
  return shift && { objectId: furnitureObjectId(now.id), ...shift };
}

/** A bent one too, all its points by the same; put down off the screen it says so, which draws nothing. */
function stripSlid(built: RoomMapConfig, was: UsbStripPlacement, now: UsbStripPlacement): PieceNudge | null {
  const [pole, onto] = [poleOutline(built, was), poleOutline(built, now)];
  // Onto a column or off it a wound strip is another shape.
  if (pole?.column !== onto?.column) return null;
  const [from, to] = [stripPoints(was), stripPoints(now)];
  const [dx, dy] = [to[0]!.x - from[0]!.x, to[0]!.y - from[0]!.y];
  if (was.stripId !== now.stripId || from.length !== to.length || resolveStripDensity(was) !== resolveStripDensity(now)) return null;
  if (!to.every((p, i) => Math.abs(p.x - from[i]!.x - dx) < 2e-3 && Math.abs(p.y - from[i]!.y - dy) < 2e-3)) return null;
  const moved = { ...now, startX: was.startX, startY: was.startY, endX: was.endX, endY: was.endY, corners: was.corners, ledsPerMeter: was.ledsPerMeter };
  return shiftOf(was, moved, [["startX", "startY"]]) && { objectId: usbStripObjectId(now.stripId), ...(pole && onto ? { dx: onto.x - pole.x, dy: onto.y - pole.y } : { dx, dy }) };
}

function lightSlid(built: RoomMapConfig, was: HueChannelPlacement, now: HueChannelPlacement): PieceNudge | null {
  const { widthMeters, depthMeters } = built.dimensions;
  const rel = (c: HueChannelPlacement) => c.zoneRelativePosition?.z;
  if (rel(was) !== rel(now) || !shiftOf({ ...was, zoneRelativePosition: null }, { ...now, zoneRelativePosition: null }, [["x", "y"]])) return null;
  const [from, to] = [was, now].map((c) => hueToPlanMetres(resolveHueChannelWorld(c, built.zones), widthMeters, depthMeters));
  // Turned on its spot, or one of its zones apart from the rest, a lamp is drawn another way.
  const [stood, stands] = [segmentSpots(was, built), segmentSpots(now, built)];
  if (stood.length !== stands.length || !stands.every((p, i) => Math.hypot(p.x - to!.x - stood[i]!.x + from!.x, p.y - to!.y - stood[i]!.y + from!.y) < 1e-3)) return null;
  return { objectId: hueChannelObjectId(now.channelIndex), dx: to!.x - from!.x, dy: to!.y - from!.y };
}

function structureSlid(was: RoomStructure, now: RoomStructure): PieceNudge | null {
  if (was.id !== now.id || was.kind !== now.kind || (now.kind !== "light" && now.kind !== "picture")) return null;
  const shift = shiftOf(was as typeof now, now, [["x", "y"]]);
  // A picture that went to another wall hangs the other way round there.
  if (!shift || (now.kind === "picture" && shift.dx !== 0 && shift.dy !== 0)) return null;
  return { objectId: now.kind === "light" ? decorLightObjectId(now.id) : pictureObjectId(now.id), ...shift };
}

/** `next` as pieces of `built` slid across the floor, one or a group of them; else null. */
export function pieceNudges(built: RoomMapConfig, next: RoomMapConfig): PieceNudge[] | null {
  const one = pieceNudge(built, next);
  if (one) return [one];
  // Where the room came from is drawn nowhere, and a first edit of a template changes it.
  const keys = new Set([...Object.keys(built), ...Object.keys(next)] as (keyof RoomMapConfig)[]);
  if (![...keys].every((key) => key === "laidOut" || built[key] === next[key] || GROUP_KEYS.has(key))) return null;
  const [was, now] = [built.tvAnchor, next.tvAnchor];
  const screen = was && now && was !== now ? tvNudge(built, was, now) : null;
  const lists = [
    slidIn(built.furniture, next.furniture, pieceSlid),
    was === now ? [] : screen && [screen],
    slidIn(built.usbStrips, next.usbStrips, (a, b) => stripSlid(built, a, b)),
    slidIn(built.hueChannels, next.hueChannels, (a, b) => lightSlid(built, a, b)),
    slidIn(built.structures ?? [], next.structures ?? [], structureSlid),
  ];
  const nudges = lists.every((list) => list !== null) ? lists.flat() : [];
  return nudges.length > 1 ? nudges : null;
}

const HUNG = new Set<RoomStructure["kind"]>(["window", "door", "picture"]);

/** The windows, doors and pictures `next` has at another size or place, by object id, when nothing else of the
 *  room changed; else null. */
export function hungAnew(built: RoomMapConfig, next: RoomMapConfig): ReadonlySet<string> | null {
  const keys = new Set([...Object.keys(built), ...Object.keys(next)] as (keyof RoomMapConfig)[]);
  const [was, now] = [built.structures ?? [], next.structures ?? []];
  if (![...keys].every((key) => key === "laidOut" || key === "structures" || built[key] === next[key]) || was.length !== now.length) return null;
  const changed = now.filter((item, i) => item !== was[i]);
  if (changed.length === 0 || !now.every((item, i) => item === was[i] || (item.id === was[i]!.id && item.kind === was[i]!.kind && HUNG.has(item.kind)))) return null;
  return new Set(changed.map((item) => wallItemObjectId(item as WallItem)));
}
