import { type RoomMapConfig, stripCentre } from "@/shared/contracts/roomMap";
import { clamp } from "@/shared/lib/math";

import { moveTvWithBacklight } from "./backlight";
import { decorLightHeight, findDecorLight, setDecorLightHeight } from "./decorLight";
import { metresToHue, planMetresToHue, setHueChannelWorldZ } from "./hueChannelPosition";
import { updateScopedHueChannel } from "./hueChannelScope";
import { lightHeightMetres } from "./lightSeat";
import { parseObjectId } from "./objectId";
import { keepStripInside, landCarriedPiece, roomBoxOf } from "./pieceGeometry";
import { ROOM_OBJECT_KINDS, type RoomObjectContext } from "./roomObjectKinds";
import { findWallItem, movePicture, pictureBottom } from "./wallItems";

/**
 * What the map becomes when the 3D room puts `objectId` down with its middle at (`cx`, `cy`) on the
 * plan, in metres. Furniture also takes the turn it was given while carried; the TV, a strip and a
 * Hue light keep their own axes. Each kind lands through the same adapter typed positions use, so it
 * stops at the walls and a zone-bound light stays in its zone. Null for what cannot move or is locked.
 * `raised` sets the TV's centre to `centreY`, or lifts a light by `rise` from where it was drawn.
 */
export function landCarried(
  config: RoomMapConfig,
  objectId: string,
  cx: number,
  cy: number,
  turnDeg: number,
  ctx: RoomObjectContext,
  raised?: Raised,
): Partial<RoomMapConfig> | null {
  const ref = parseObjectId(objectId);
  if (!ref) return null;
  switch (ref.kind) {
    case "furniture": {
      const item = config.furniture.find((f) => f.id === ref.furnitureId);
      if (!item || item.locked) return null;
      const room = roomBoxOf(config);
      return { furniture: config.furniture.map((f) => (f === item ? landCarriedPiece(f, cx, cy, turnDeg, room) : f)) };
    }
    case "tv": {
      const tv = config.tvAnchor;
      if (!tv || tv.locked) return null;
      const slid = ROOM_OBJECT_KINDS.tv.moveTo(config, ref, cx - tv.width / 2, cy - tv.height / 2)?.tvAnchor;
      if (!slid) return null;
      const moved = raised ? { ...slid, mountHeightMeters: centimetres(clamp(raised.centreY, 0, config.dimensions.heightMeters)) } : slid;
      // Its backlight goes with it: left behind, the strip stopped being the screen's.
      const room = roomBoxOf(config);
      const strips = moveTvWithBacklight(config.usbStrips, tv, moved, (s) => keepStripInside(s, room));
      return strips ? { tvAnchor: moved, usbStrips: strips } : { tvAnchor: moved };
    }
    case "usb": {
      const strip = config.usbStrips.find((s) => s.stripId === ref.stripId);
      if (!strip || strip.locked) return null;
      const centre = stripCentre(strip);
      const dx = cx - centre.x;
      const dy = cy - centre.y;
      return ROOM_OBJECT_KINDS.usb.moveTo(config, ref, strip.startX + dx, strip.startY + dy);
    }
    case "hue": {
      if (ROOM_OBJECT_KINDS.hue.isLocked(config, ref, ctx)) return null;
      const { widthMeters, depthMeters } = config.dimensions;
      const p = planMetresToHue(cx, cy, widthMeters, depthMeters);
      const moved = ROOM_OBJECT_KINDS.hue.moveTo(config, ref, clamp(p.x, -1, 1), clamp(p.y, -1, 1), ctx);
      if (!moved?.hueChannels || !raised) return moved;
      const H = config.dimensions.heightMeters;
      const hueChannels = updateScopedHueChannel(moved.hueChannels, ctx.hueAreaId, ref.channelIndex, (ch) => {
        return setHueChannelWorldZ(ch, config.zones, metresToHue(clamp(lightHeightMetres(ch, config) + raised.rise, 0, H), H));
      });
      return { ...moved, hueChannels };
    }
    case "decor": {
      const light = findDecorLight(config, ref.structureId);
      if (!light || light.locked) return null;
      const moved = ROOM_OBJECT_KINDS.decor.moveTo(config, ref, cx, cy);
      if (!moved || !raised) return moved;
      const height = decorLightHeight(light, config.dimensions.heightMeters) + raised.rise;
      return setDecorLightHeight({ ...config, ...moved }, ref.structureId, height);
    }
    case "picture": {
      const item = findWallItem(config, ref.structureId, "picture");
      if (!item || item.locked) return null;
      return movePicture(config, item, cx, cy, raised && { bottomMeters: pictureBottom(item, raised.centreY, config.dimensions.heightMeters) });
    }
    default:
      return null;
  }
}

export interface Raised {
  rise: number;
  centreY: number;
}

const centimetres = (m: number) => Math.round(m * 100) / 100;

function centreOf(config: RoomMapConfig, objectId: string): { x: number; y: number } | null {
  const ref = parseObjectId(objectId);
  const box =
    ref?.kind === "furniture" ? config.furniture.find((f) => f.id === ref.furnitureId) : ref?.kind === "tv" ? config.tvAnchor : null;
  return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
}

/**
 * `landCarried`, with what rode on the piece moved by as far as the piece landed from where it stood,
 * each through its own landing: a desk's monitor beside it, its speakers and computer round its middle
 * by as much as it was turned. One patch, so one undo step takes them all back.
 */
export function landCarriedWith(
  config: RoomMapConfig,
  objectId: string,
  cx: number,
  cy: number,
  turnDeg: number,
  riders: readonly string[],
  ctx: RoomObjectContext,
  raised?: Raised,
): Partial<RoomMapConfig> | null {
  const landed = landCarried(config, objectId, cx, cy, turnDeg, ctx, raised);
  if (!landed || riders.length === 0) return landed;
  const before = centreOf(config, objectId);
  let next: RoomMapConfig = { ...config, ...landed };
  const after = centreOf(next, objectId);
  if (!before || !after) return landed;
  let patch = landed;
  for (const rider of riders) {
    const at = centreOf(next, rider);
    if (!at) continue;
    const by = parseObjectId(rider)?.kind === "furniture" ? turnDeg : 0;
    const [dx, dy] = [at.x - before.x, at.y - before.y];
    const [c, s] = [Math.cos((by * Math.PI) / 180), Math.sin((by * Math.PI) / 180)];
    const moved = landCarried(next, rider, after.x + dx * c - dy * s, after.y + dx * s + dy * c, by, ctx);
    if (!moved) continue;
    next = { ...next, ...moved };
    patch = { ...patch, ...moved };
  }
  return patch;
}
