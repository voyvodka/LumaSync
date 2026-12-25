// A strip's readers as they were before one could be wound round a pole, kept as they stood: a room written
// by this build is opened, moved, re-counted and saved by one that has only these.
import {
  MAX_STRIP_CORNERS,
  type RoomCorner,
  resolveStripDensity,
  storedStripRises,
  type StripPoint,
  stripLengthFromDensity,
  stripPointsApart,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import type { RoomBox } from "../../pieceGeometry";

/** The stored corners when every one is a finite point and there are no more than the cap; any bad
 *  entry reads the strip as straight rather than half-bent. */
export function resolveStripCorners(strip: UsbStripPlacement): RoomCorner[] {
  const stored: unknown = strip.corners;
  if (!Array.isArray(stored) || stored.length === 0 || stored.length > MAX_STRIP_CORNERS) return [];
  const corners: RoomCorner[] = [];
  for (const corner of stored as unknown[]) {
    const { x, y } = (corner ?? {}) as { x?: unknown; y?: unknown };
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return [];
    corners.push({ x, y });
  }
  return corners;
}

/** The strip's run as points: its start, each corner, its end. */
export function stripPoints(strip: UsbStripPlacement): RoomCorner[] {
  return [{ x: strip.startX, y: strip.startY }, ...resolveStripCorners(strip), { x: strip.endX, y: strip.endY }];
}

/** The stored heights when there is one finite number for each point after the start, else none: a build
 *  that knows corners alone leaves one too many when it takes a corner out. All of them 0 is none. */
export function resolveStripRises(strip: UsbStripPlacement): number[] | null {
  const stored: unknown = strip.rises;
  if (!Array.isArray(stored) || stored.length !== resolveStripCorners(strip).length + 1) return null;
  if (!stored.every((rise): rise is number => typeof rise === "number" && Number.isFinite(rise))) return null;
  return stored.some((rise) => Math.abs(rise) > 1e-6) ? stored : null;
}

/** `stripPoints` with each point's height over the start. */
export function stripPath(strip: UsbStripPlacement): StripPoint[] {
  const rises = resolveStripRises(strip);
  return stripPoints(strip).map((p, i) => ({ ...p, z: i === 0 ? 0 : (rises?.[i - 1] ?? 0) }));
}

/** Counted up and down as well as across the floor. */
export function stripRunLength(strip: UsbStripPlacement): number {
  const points = stripPath(strip);
  let length = 0;
  for (let i = 1; i < points.length; i++) length += stripPointsApart(points[i - 1]!, points[i]!);
  return length;
}

/** The strip moved whole, its corners with it, each point to the millimetre. */
export function translateStrip<T extends UsbStripPlacement>(strip: T, dx: number, dy: number): T {
  const mm = (v: number) => Math.round(v * 1000) / 1000;
  const corners = resolveStripCorners(strip);
  return {
    ...strip,
    startX: mm(strip.startX + dx),
    startY: mm(strip.startY + dy),
    endX: mm(strip.endX + dx),
    endY: mm(strip.endY + dy),
    ...(corners.length > 0 ? { corners: corners.map((c) => ({ x: mm(c.x + dx), y: mm(c.y + dy) })) } : {}),
  };
}

/** The strip with its end moved along its run so it is as long as its LEDs at its density: past its
 *  last corner the last leg grows, short of it the corners beyond the new end go. One with no
 *  density, or no run to follow, comes back as it was. `held` is how far over and under the start the
 *  end may go: a tape run down to the floor stops there. */
export function fitStripLength<T extends UsbStripPlacement>(strip: T, held: { from: number; to: number } = { from: -Infinity, to: Infinity }): T {
  const length = stripLengthFromDensity(strip);
  const points = stripPath(strip);
  if (length === undefined || stripRunLength(strip) < 1e-6) return strip;
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const towards = (a: StripPoint, b: StripPoint, apart: number): StripPoint => ({ x: (b.x - a.x) / apart, y: (b.y - a.y) / apart, z: (b.z - a.z) / apart });
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const leg = stripPointsApart(a, b);
    const last = i === points.length - 1;
    if (leg < 1e-6 && !last) continue;
    if (walked + leg >= length || last) {
      // An end left on its last corner has no way of its own; it carries on the way the run came in.
      let from = a;
      for (let j = i - 1; leg < 1e-6 && j > 0; j--) {
        const p = points[j - 1]!;
        if (stripPointsApart(a, p) >= 1e-6) {
          from = p;
          break;
        }
      }
      const way = stripPointsApart(a, from);
      const dir = leg >= 1e-6 ? towards(a, b, leg) : way >= 1e-6 ? towards(from, a, way) : { x: 0, y: 0, z: 0 };
      const room = dir.z > 0 ? (held.to - a.z) / dir.z : dir.z < 0 ? (held.from - a.z) / dir.z : Infinity;
      const on = Math.min(length - walked, Math.max(0, room));
      const kept = points.slice(1, i);
      return {
        ...strip,
        endX: round(a.x + dir.x * on),
        endY: round(a.y + dir.y * on),
        ...(resolveStripCorners(strip).length > 0 ? { corners: kept.length > 0 ? kept.map(({ x, y }) => ({ x, y })) : null } : {}),
        ...storedStripRises(strip, [...kept.map(({ z }) => z), a.z + dir.z * on]),
      };
    }
    walked += leg;
  }
  return strip;
}

/** A strip slid, whole, so its ends and corners are inside the room; one longer than the room
 *  starts at its near wall. */
export function keepStripInside<T extends UsbStripPlacement>(strip: T, room: RoomBox): T {
  const points = stripPoints(strip);
  const shift = (values: number[], span: number) => {
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    if (lo < 0 || hi - lo > span) return -lo;
    return hi > span ? span - hi : 0;
  };
  const dx = shift(points.map((p) => p.x), room.width);
  const dy = shift(points.map((p) => p.y), room.depth);
  if (dx === 0 && dy === 0) return strip;
  return translateStrip(strip, dx, dy);
}

/** Its room's part left out: a strip with no run is never the screen's by a guess, and level ones are held nowhere. */
export function refitRetapedStrip<T extends UsbStripPlacement>(before: UsbStripPlacement, after: T): T {
  const retaped = after.ledCount !== before.ledCount || resolveStripDensity(after) !== resolveStripDensity(before);
  if (!retaped || resolveStripCorners(after).length > 0 || resolveStripRises(after) !== null) return after;
  return fitStripLength(after);
}
