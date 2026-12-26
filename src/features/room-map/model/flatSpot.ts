import type { StandingSpot } from "@/features/room-view/ui/standingSpot";
import { FURNITURE_VARIANTS, resolveFurnitureVariant, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { type AboveMarks, ringRadius } from "./aboveMarks";
import type { FlatView } from "./flatRoom";
import { furnitureObjectId, TV_ANCHOR_OBJECT_ID } from "./objectId";
import { coveredHalf } from "./pieceGeometry";
import type { ZoneMarks } from "./zoneMarks";
import { zoneRect } from "./zoneRect";

/** Half of what a number, a frame's edge and the screen are drawn across. */
const LIGHT_PX = 16;
const FLAT_PX = 5;

/** Where what is picked stands on the flat picture, for the height stick beside it; null for what has no height of
 *  its own there. Seen from above, its floor and its ceiling are one spot. */
export function flatSpot(
  { zones, dimensions, furniture }: Pick<RoomMapConfig, "zones" | "dimensions" | "furniture">,
  marks: AboveMarks,
  selectedId: string | null,
  held: ZoneMarks["held"] | undefined,
  { x, y, scale }: FlatView,
  stage: { width: number; height: number },
): StandingSpot | null {
  const spot = (id: string, cx: number, cy: number, halfX: number, halfY: number): StandingSpot => {
    const [px, py] = [x + cx * scale, y + cy * scale];
    return { id, left: px - halfX, right: px + halfX, top: py - halfY, bottom: py + halfY, floorY: py, ceilingY: py, stageWidth: stage.width, stageHeight: stage.height, above: true };
  };
  if (selectedId === null) {
    const zone = zones.find(({ id }) => id === held);
    if (!zone) return null;
    const { x0, y0, x1, y1 } = zoneRect(zone, dimensions.widthMeters, dimensions.depthMeters);
    return spot(`zone-${zone.id}`, (x0 + x1) / 2, (y0 + y1) / 2, ((x1 - x0) / 2) * scale, ((y1 - y0) / 2) * scale);
  }
  const light = marks.lights.find(({ id }) => id === selectedId);
  if (light) {
    const reach = light.overhead ? Math.max(ringRadius(scale), LIGHT_PX) : LIGHT_PX;
    return spot(light.id, light.x, light.y, reach, reach);
  }
  const picture = marks.pictures.find(({ id }) => id === selectedId);
  if (picture) {
    const { alongX, centre, at, width } = picture.on;
    const half = (width / 2) * scale;
    return alongX ? spot(picture.id, centre, at, half, FLAT_PX) : spot(picture.id, at, centre, FLAT_PX, half);
  }
  const monitor = furniture.find((item) => furnitureObjectId(item.id) === selectedId && resolveFurnitureVariant(item) === FURNITURE_VARIANTS.MONITOR);
  if (monitor) {
    const { hx, hy } = coveredHalf({ w: monitor.width, h: monitor.height, r: monitor.rotation ?? 0 });
    return spot(selectedId, monitor.x + monitor.width / 2, monitor.y + monitor.height / 2, hx * scale, hy * scale);
  }
  const { screen } = marks;
  return selectedId === TV_ANCHOR_OBJECT_ID && screen ? spot(selectedId, screen.x, screen.y, (screen.width / 2) * scale, FLAT_PX) : null;
}
