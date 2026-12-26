import { resolveStripWrap, type RoomMapConfig, screenTurn, stripCentre, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { backlightOf } from "./backlight";
import { insideRoom } from "./roomFootprint";
import { NEAR_WALL_M, nearestWall } from "./stripWall";

/** Which side a strip is looked at from, in radians round the room from the plan's foot: before its screen, or before the
 *  wall it lies along. Null for one that lies free or is wound round something, which has no such side. */
export function stripFaces(config: RoomMapConfig, strip: UsbStripPlacement): number | null {
  if (config.tvAnchor && backlightOf(config)?.strip === strip) return (-screenTurn(config.tvAnchor) * Math.PI) / 180;
  if (resolveStripWrap(strip)) return null;
  const { x, y } = stripCentre(strip);
  const wall = nearestWall(config, x, y);
  if (!wall || wall.distance > NEAR_WALL_M) return null;
  const by = wall.at + NEAR_WALL_M;
  const isAfter = insideRoom([wall.alongX ? { x, y: by } : { x: by, y }], config);
  if (wall.alongX) return isAfter ? 0 : Math.PI;
  return isAfter ? Math.PI / 2 : -Math.PI / 2;
}
