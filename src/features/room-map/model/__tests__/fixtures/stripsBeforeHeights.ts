// A strip's readers as they were before its points had heights, kept as they stood: a room written by
// this build is opened, moved and saved by one that has only these.
import { resolveStripCorners, type RoomCorner, type UsbStripPlacement } from "@/shared/contracts/roomMap";

/** The strip's run as points: its start, each corner, its end. */
export function stripPoints(strip: UsbStripPlacement): RoomCorner[] {
  return [{ x: strip.startX, y: strip.startY }, ...resolveStripCorners(strip), { x: strip.endX, y: strip.endY }];
}

export function stripRunLength(strip: UsbStripPlacement): number {
  const points = stripPoints(strip);
  let length = 0;
  for (let i = 1; i < points.length; i++) length += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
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

/** The strip without its corner `index`; the last one gone leaves it straight. */
export function removeStripCorner<T extends UsbStripPlacement>(strip: T, index: number): T {
  const corners = resolveStripCorners(strip).filter((_, i) => i !== index);
  return { ...strip, corners: corners.length > 0 ? corners : null };
}
