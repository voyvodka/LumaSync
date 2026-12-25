import {
  fitStripLength,
  resolveRoomFootprint,
  resolveStripDensity,
  resolveStripWrap,
  type RoomCorner,
  type RoomMapConfig,
  stripLengthFromDensity,
  stripPoints,
  stripRunLength,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import { isBacklightStrip } from "./backlight";
import { runInside } from "./insideWalls";
import { keepStripInside, roomBoxOf } from "./pieceGeometry";
import { insideRoom } from "./roomFootprint";
import { isShapedStrip } from "./stripCorners";
import { heldInRoom, stripRiseRoom } from "./stripPath";

type FitRoom = Parameters<typeof isBacklightStrip>[1] & Pick<RoomMapConfig, "footprint">;

const mm = (v: number) => Math.round(v * 1000) / 1000;

/** The strip as long as its LEDs at its density, its end kept between the floor and the ceiling. Fitted as
 *  it is drawn: with a point stored over the ceiling, the drawn run came out shorter than the tape. */
export function fitStrip<T extends UsbStripPlacement>(strip: T, config: FitRoom): T {
  const held = heldInRoom(config, strip);
  return fitStripLength(held, stripRiseRoom(config, held));
}

/** The stretch of the line through the strip that is in the room with its start, in metres along it from there; null
 *  for one that starts outside, or has no run to follow. */
function stretchOf(strip: UsbStripPlacement, corners: readonly RoomCorner[]): { from: number; to: number; way: RoomCorner } | null {
  const [a, b] = [{ x: strip.startX, y: strip.startY }, { x: strip.endX, y: strip.endY }];
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length < 1e-6 || !runInside([a, a], corners)) return null;
  const way = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  const at = (t: number): RoomCorner => ({ x: a.x + way.x * t, y: a.y + way.y * t });
  const walls = corners.flatMap(({ x, y }) => [(x - a.x) / way.x, (y - a.y) / way.y]).filter(Number.isFinite).sort((p, q) => p - q);
  const reach = (ts: readonly number[]) => {
    let end = 0;
    for (const t of ts) {
      if (!runInside([at(end), at(t)], corners)) break;
      end = t;
    }
    return end;
  };
  return { from: reach(walls.filter((t) => t < 0).reverse()), to: reach(walls.filter((t) => t > 0)), way };
}

/**
 * The strip fitted and slid into the room, as it stays when its tape is typed. A straight one a wall is in the way of
 * is slid along itself instead, and one longer than that has room for runs from wall to wall: its card says how much
 * tape is over.
 */
export function fitInRoom<T extends UsbStripPlacement>(strip: T, config: FitRoom): T {
  const fitted = keepStripInside(fitStrip(strip, config), roomBoxOf(config));
  const corners = resolveRoomFootprint(config);
  if (resolveStripWrap(strip) || isShapedStrip(strip) || runInside(stripPoints(fitted), corners)) return fitted;
  const free = stretchOf(strip, corners);
  if (!free) return fitted;
  const length = Math.min(stripRunLength(fitted), free.to - free.from);
  const start = Math.max(Math.min(0, free.to - length), free.from);
  const at = (t: number) => ({ x: mm(strip.startX + free.way.x * t), y: mm(strip.startY + free.way.y * t) });
  const [a, b] = [at(start), at(start + length)];
  return { ...fitted, startX: a.x, startY: a.y, endX: b.x, endY: b.y };
}

/**
 * `after` refit to its LEDs at its density when the edit gave it a new LED count or density. A patch
 * naming the same count changes nothing (Onto the wall sends the whole strip), and the TV's
 * backlight keeps its run: its count is the screen's perimeter, and refit it would leave the screen.
 * One with corners or heights stays as it was put too: its last leg grew through the wall, or its
 * corners went, for a number typed after the shape was made. Its card says what is missing or over.
 * One round a pole has no run to fit: the tape's length changes its climb alone.
 */
export function refitRetapedStrip<T extends UsbStripPlacement>(before: UsbStripPlacement, after: T, config: FitRoom): T {
  const retaped = after.ledCount !== before.ledCount || resolveStripDensity(after) !== resolveStripDensity(before);
  if (!retaped || isShapedStrip(after) || isBacklightStrip(before, config)) return after;
  return fitInRoom(after, config);
}

/** The length the strip's card offers to fit it to: its LEDs at its density, or as much of it as a straight one has
 *  room for between the walls, when the drawn run is more than a centimetre off it and the strip can take it (not locked, not the backlight, a run to
 *  follow, no floor or ceiling in its way, and for a shaped one no wall: a straight one is slid back in). */
export function stripFitOffer(strip: UsbStripPlacement, config: FitRoom): number | undefined {
  const fitTo = stripLengthFromDensity(strip);
  if (fitTo === undefined || strip.locked || isBacklightStrip(strip, config)) return undefined;
  const run = stripRunLength(heldInRoom(config, strip));
  if (run <= 1e-6 || Math.abs(run - fitTo) <= 0.01) return undefined;
  if (!isShapedStrip(strip)) {
    const got = stripRunLength(fitInRoom(strip, config));
    if (Math.abs(got - fitTo) <= 0.01) return fitTo;
    return Math.abs(got - run) <= 0.01 ? undefined : got;
  }
  const fitted = fitStrip(strip, config);
  if (!insideRoom(stripPoints(fitted), config)) return undefined;
  return Math.abs(stripRunLength(fitted) - fitTo) <= 0.01 ? fitTo : undefined;
}
