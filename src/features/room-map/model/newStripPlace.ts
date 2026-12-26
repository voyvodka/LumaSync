import {
  DEFAULT_ROOM_DIMENSIONS,
  resolveRoomFootprint,
  resolveStripCorners,
  resolveStripMountHeight,
  resolveStripRises,
  resolveStripWrap,
  type RoomCorner,
  type RoomMapConfig,
  translateStrip,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import { asItStands } from "@/features/room-view/model/screenFrame";
import { areBoundAlike, isBound } from "@/features/strips/model/placementStrip";
import { backlightCandidates } from "./backlight";
import { keepStripInside, roomBoxOf } from "./pieceGeometry";
import { outsideOutline } from "./roomFootprint";
import { sizedWalls } from "./roomGroups";
import { sizedStrip } from "./sizedStrip";

export type StripRun = Pick<UsbStripPlacement, "startX" | "startY" | "endX" | "endY">;
type Room = Pick<RoomMapConfig, "tvAnchor" | "usbStrips" | "dimensions" | "footprint">;

const FROM_WALL_M = 1;
const STEP_M = 0.05;
/** `translateStrip` rounds to the millimetre at every step of a resize. */
const SAME_PLACE_M = 0.005;
/** Between a new strip and one already lying on its line. */
const BESIDE_M = 0.3;

const sameRun = (a: StripRun, b: StripRun) => (["startX", "startY", "endX", "endY"] as const).every((key) => Math.abs(a[key] - b[key]) <= SAME_PLACE_M);

/** The longest stretch of the line at `y` that is in the room, wall to wall. */
function stretchAt(room: Pick<Room, "dimensions" | "footprint">, y: number, width: number): { from: number; to: number } {
  const outline = resolveRoomFootprint(room);
  if (outline.length === 4) return { from: 0, to: width };
  let best = { from: 0, to: 0 };
  let from: number | null = null;
  const steps = Math.round(width / STEP_M);
  for (let i = 0; i <= steps + 1; i++) {
    const x = Math.min(i * STEP_M, width);
    const inside = i <= steps && !outsideOutline(x, y, outline);
    if (inside) from ??= x;
    else if (from !== null) {
      const to = Math.min((i - 1) * STEP_M, width);
      if (to - from > best.to - best.from) best = { from, to };
      from = null;
    }
  }
  return best;
}

/** A run along the TV wall, `y` off it or in the first line further in with room for one: a metre off the walls at
 *  its ends, or a third of the way in where there is no room for that. */
export function openRun(room: Pick<Room, "dimensions" | "footprint">, y: number): StripRun {
  const { widthMeters, depthMeters } = room.dimensions;
  const lines = [y, depthMeters / 2, depthMeters - FROM_WALL_M].filter((at) => at > 0 && at < depthMeters).map((at) => ({ at, ...stretchAt(room, at, widthMeters) }));
  const line = lines.find((l) => l.to - l.from >= 2) ?? lines.sort((a, b) => b.to - b.from - (a.to - a.from))[0]!;
  const inset = Math.min(FROM_WALL_M, (line.to - line.from) / 3);
  return { startX: line.from + inset, startY: line.at, endX: line.to - inset, endY: line.at };
}

/**
 * Where a strip nobody has placed goes: behind the screen when no connected strip is there — a drawn one
 * gives way to it, as `backlightOf` would have it — else a metre off the TV wall, from a metre off one
 * side wall to a metre off the other. Always inside the room, one cut into an L or a T too.
 */
export function newStripPlace(room: Room): StripRun {
  const width = room.dimensions?.widthMeters ?? DEFAULT_ROOM_DIMENSIONS.widthMeters;
  const depth = room.dimensions?.depthMeters ?? DEFAULT_ROOM_DIMENSIONS.depthMeters;
  const { tvAnchor: tv, usbStrips: strips } = room;
  const inBox = (run: StripRun): StripRun => {
    const { startX, startY, endX, endY } = keepStripInside({ stripId: "", ledCount: 0, ...run }, roomBoxOf({ dimensions: { widthMeters: width, depthMeters: depth } }));
    return { startX, startY, endX, endY };
  };
  const bare = tv !== undefined && tv.backlightStripId !== null && backlightCandidates(room).every((s) => !isBound(s)) && !strips.some((s) => s.stripId === tv.backlightStripId);
  if (bare) {
    const middle = tv.y + tv.height / 2;
    const [start, end] = [tv.x, tv.x + tv.width].map((x) => asItStands(tv)({ x, y: middle })) as [RoomCorner, RoomCorner];
    return inBox({ startX: start.x, startY: start.y, endX: end.x, endY: end.y });
  }

  const free = (y: number) => !strips.some((s) => Math.abs(s.startY - y) < BESIDE_M / 2 && Math.abs(s.endY - y) < BESIDE_M / 2);
  let y = FROM_WALL_M;
  while (!free(y) && y + BESIDE_M < depth) y += BESIDE_M;
  if (!free(y)) y = FROM_WALL_M;
  const walls = { dimensions: { widthMeters: width, depthMeters: depth, heightMeters: 0 }, footprint: room.footprint };
  if (resolveRoomFootprint(walls).length === 4) {
    return inBox({ startX: FROM_WALL_M, startY: y, endX: Math.max(2, width - FROM_WALL_M), endY: y });
  }
  return openRun(walls, y);
}

/** Where `count` connects in a row lay their strips in a room without a screen. */
function connectPlaces({ dimensions, footprint }: Pick<RoomMapConfig, "dimensions" | "footprint">, count: number): UsbStripPlacement[] {
  const laid: UsbStripPlacement[] = [];
  while (laid.length < count) laid.push({ stripId: "", ledCount: 0, ...newStripPlace({ dimensions, footprint, usbStrips: laid }) });
  return laid;
}

/** A strip as a size typed since the first map's moved it, and as an older build did: by half the difference. */
function sizedSince<T extends UsbStripPlacement>(strip: T, { dimensions }: Pick<RoomMapConfig, "dimensions">): T[] {
  const [dx, dy] = [(dimensions.widthMeters - DEFAULT_ROOM_DIMENSIONS.widthMeters) / 2, (dimensions.depthMeters - DEFAULT_ROOM_DIMENSIONS.depthMeters) / 2];
  return [sizedStrip(strip, sizedWalls({ dimensions: DEFAULT_ROOM_DIMENSIONS }, { dimensions })), keepStripInside(translateStrip(strip, dx, dy), roomBoxOf({ dimensions }))];
}

/**
 * Whether a connected strip lies as its connect left it: straight, and in a place a connect uses in this
 * room, or in the first map with the room's size typed since. The places are the ones for as many connects
 * as there are strips and one more, since one may be gone: a strip alone stays on the second line once the
 * first is removed, and two an older build laid lie on the first together. Read from the strip, since an
 * older build marked none that was moved: one it moved onto such a line passes for unmoved, and further
 * lines would only let more of those through. One it cannot tell counts as placed: that costs a room kept
 * too many, the other way round a strip's place.
 */
export function liesAsConnected(strip: UsbStripPlacement, room: Pick<RoomMapConfig, "dimensions" | "footprint" | "usbStrips">): boolean {
  if (strip.locked || strip.ledsPerMeter === null || resolveStripCorners(strip).length > 0 || resolveStripRises(strip) || resolveStripMountHeight(strip) !== undefined) return false;
  const connects = room.usbStrips.length + 1;
  const first = connectPlaces({ dimensions: DEFAULT_ROOM_DIMENSIONS }, connects);
  return [...connectPlaces(room, connects), ...first, ...first.flatMap((place) => sizedSince(place, room))].some((place) => sameRun(place, strip));
}

/** Whether a strip in a blank room lies as another room holds it: of the same strip, at its height, bent as it
 *  is and in its place, moved only by the way into the first map's size and a size typed since. */
export function liesAsHeld(strip: UsbStripPlacement, held: UsbStripPlacement, room: Pick<RoomMapConfig, "dimensions">): boolean {
  if (!areBoundAlike(strip, held) || resolveStripMountHeight(strip) !== resolveStripMountHeight(held)) return false;
  if (JSON.stringify(resolveStripWrap(strip)) !== JSON.stringify(resolveStripWrap(held))) return false;
  const mine = resolveStripCorners(strip);
  const [myRises, theirRises] = [resolveStripRises(strip) ?? [], resolveStripRises(held) ?? []];
  const near = (a: number, b: number) => Math.abs(a - b) <= SAME_PLACE_M;
  if (myRises.length !== theirRises.length || myRises.some((rise, i) => !near(rise, theirRises[i]!))) return false;
  return sizedSince(keepStripInside(held, roomBoxOf({ dimensions: DEFAULT_ROOM_DIMENSIONS })), room).some((brought) => {
    const theirs = resolveStripCorners(brought);
    return sameRun(strip, brought) && mine.length === theirs.length && mine.every((corner, i) => near(corner.x, theirs[i]!.x) && near(corner.y, theirs[i]!.y));
  });
}
