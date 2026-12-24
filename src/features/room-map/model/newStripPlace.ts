import {
  DEFAULT_ROOM_DIMENSIONS,
  resolveRoomFootprint,
  resolveStripCorners,
  resolveStripMountHeight,
  type RoomMapConfig,
  translateStrip,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import { backlightCandidates } from "./backlight";
import { keepStripInside, roomBoxOf } from "./pieceGeometry";
import { outsideOutline } from "./roomFootprint";

export type StripRun = Pick<UsbStripPlacement, "startX" | "startY" | "endX" | "endY">;
type Room = Pick<RoomMapConfig, "tvAnchor" | "usbStrips" | "dimensions" | "footprint">;

const FROM_WALL_M = 1;
const STEP_M = 0.05;
/** `translateStrip` rounds to the millimetre at every step of a resize. */
const SAME_PLACE_M = 0.005;
/** Between a new strip and one already lying on its line. */
const BESIDE_M = 0.3;

/** The longest stretch of the line at `y` that is in the room, wall to wall. */
function stretchAt(room: Room, y: number, width: number): { from: number; to: number } {
  const outline = resolveRoomFootprint(room);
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
  const bare = tv !== undefined && tv.backlightStripId !== null && backlightCandidates(room).every((s) => !s.portName) && !strips.some((s) => s.stripId === tv.backlightStripId);
  if (bare) {
    const middle = tv.y + tv.height / 2;
    return inBox({ startX: tv.x, startY: middle, endX: tv.x + tv.width, endY: middle });
  }

  const free = (y: number) => !strips.some((s) => Math.abs(s.startY - y) < BESIDE_M / 2 && Math.abs(s.endY - y) < BESIDE_M / 2);
  let y = FROM_WALL_M;
  while (!free(y) && y + BESIDE_M < depth) y += BESIDE_M;
  if (!free(y)) y = FROM_WALL_M;
  if (resolveRoomFootprint({ dimensions: { widthMeters: width, depthMeters: depth, heightMeters: 0 }, footprint: room.footprint }).length === 4) {
    return inBox({ startX: FROM_WALL_M, startY: y, endX: Math.max(2, width - FROM_WALL_M), endY: y });
  }
  const lines = [y, depth / 2, depth - FROM_WALL_M].filter((at) => at > 0 && at < depth).map((at) => ({ at, ...stretchAt(room, at, width) }));
  const line = lines.find((l) => l.to - l.from >= 2) ?? lines.sort((a, b) => b.to - b.from - (a.to - a.from))[0];
  if (!line) return inBox({ startX: 0, startY: y, endX: 1, endY: y });
  const inset = Math.min(FROM_WALL_M, (line.to - line.from) / 3);
  return { startX: line.from + inset, startY: line.at, endX: line.to - inset, endY: line.at };
}

/**
 * Whether a connected strip in a room without a screen lies as its connect left it. Read from the strip,
 * since nothing marks one that was only dragged: straight, and where `newStripPlace` lays one here, or in
 * the first map with the room's size typed since, which moves everything by half the difference. One it
 * cannot tell counts as placed: that costs a room kept too many, the other way round a strip's place.
 */
export function liesAsConnected(strip: UsbStripPlacement, room: Room): boolean {
  if (strip.locked || strip.ledsPerMeter === null || resolveStripCorners(strip).length > 0 || resolveStripMountHeight(strip) !== undefined) return false;
  const usbStrips = room.usbStrips.filter((other) => other !== strip);
  const { widthMeters, depthMeters } = room.dimensions;
  const { widthMeters: firstWidth, depthMeters: firstDepth } = DEFAULT_ROOM_DIMENSIONS;
  const [dx, dy] = [(widthMeters - firstWidth) / 2, (depthMeters - firstDepth) / 2];
  const first = newStripPlace({ dimensions: DEFAULT_ROOM_DIMENSIONS, usbStrips: usbStrips.map((other) => translateStrip(other, -dx, -dy)) });
  const moved = keepStripInside(translateStrip({ stripId: "", ledCount: 0, ...first }, dx, dy), roomBoxOf(room));
  return [newStripPlace({ ...room, usbStrips }), first, moved].some((run) => (["startX", "startY", "endX", "endY"] as const).every((key) => Math.abs(run[key] - strip[key]) <= SAME_PLACE_M));
}
