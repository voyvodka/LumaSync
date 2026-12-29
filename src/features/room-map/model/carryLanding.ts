import { ridersOf } from "@/features/room-view/model/riders";
import { classifyFurniture } from "@/features/room-view/model/furnitureModel";
import { type FurniturePlacement, MAX_FURNITURE_TOP_METRES, resolveRoomFootprint, resolveScreenRotation, type RoomCorner, type RoomMapConfig, resolveStripWrap, stripCentre, stripPoints, translateStrip, type TvAnchorPlacement, type UsbStripPlacement, withScreenRotation } from "@/shared/contracts/roomMap";
import { clamp } from "@/shared/lib/math";

import { tvEdited } from "./backlight";
import { decorLightHeight, findDecorLight, setDecorLightHeight } from "./decorLight";
import { hueChannelZRange, hueToPlanMetres, metresToHue, planMetresToHue, resolveHueChannelWorld, setHueChannelWorldZ } from "./hueChannelPosition";
import { findScopedHueChannel, updateScopedHueChannel } from "./hueChannelScope";
import { lampAngle, looseSpots } from "./hueLamps";
import { pieceStopped, pointStopped, stripStopped } from "./innerStop";
import { shiftAllInside } from "./insideWalls";
import { lampsBrought, lampsOn, lightHeightMetres } from "./lightSeat";
import { hueChannelObjectId, parseObjectId, TV_ANCHOR_OBJECT_ID } from "./objectId";
import { keepStripInside, landCarriedPiece, roomBoxOf, slidInside } from "./pieceGeometry";
import { ROOM_OBJECT_KINDS, roomObjectAdapter, type RoomObjectContext } from "./roomObjectKinds";
import { legBoxes } from "./roomGroups";
import type { Aside } from "./makeWay";
import { anchorWallItem, pointOn } from "./roomStructures";
import { facesAfter, facesCarriedTo } from "./screenTurned";
import { drawnStripPath, stripStartRange, withPoints } from "./stripPath";
import { woundAt } from "./stripWrap";
import { moveWallItem, pictureBottom, wallItemOf } from "./wallItems";

/**
 * Where the middle of `objectId`, carried toward `to` on the plan and turned `turnDeg`, is stopped by the room's
 * walls: where it lands, so the 3D room shows it there on the way. What is on a wall, a light in a zone and a strip round a
 * pole have rules of their own, and are where they were taken.
 */
export function carriedTo(config: RoomMapConfig, objectId: string, to: RoomCorner, turnDeg: number, hueAreaId: string | null = null): RoomCorner {
  const ref = parseObjectId(objectId);
  const middle = (piece: { x: number; y: number; width: number; height: number }) => ({ x: piece.x + piece.width / 2, y: piece.y + piece.height / 2 });
  switch (ref?.kind) {
    case "furniture": {
      const item = config.furniture.find((f) => f.id === ref.furnitureId);
      if (!item) return to;
      const there = { ...item, rotation: (item.rotation ?? 0) + turnDeg, x: to.x - item.width / 2, y: to.y - item.height / 2 };
      return middle(pieceStopped(item, slidInside(there, roomBoxOf(config)), config));
    }
    case "tv": {
      const tv = config.tvAnchor;
      if (!tv) return to;
      const there = withScreenRotation({ ...tv, x: to.x - tv.width / 2, y: to.y - tv.height / 2 }, facesCarriedTo(config, to, turnDeg));
      return middle(pieceStopped(tv, slidInside(there, roomBoxOf(config)), config));
    }
    case "usb": {
      const strip = config.usbStrips.find((s) => s.stripId === ref.stripId);
      if (!strip || resolveStripWrap(strip)) return to;
      const { x, y } = stripCentre(strip);
      return stripCentre(stripStopped(strip, keepStripInside(translateStrip(strip, to.x - x, to.y - y), roomBoxOf(config)), config));
    }
    case "hue": {
      const channel = findScopedHueChannel(config.hueChannels, hueAreaId, ref.channelIndex);
      if (!channel || hueChannelZRange(channel, config.zones).zone) return to;
      const { widthMeters, depthMeters } = config.dimensions;
      return pointStopped(hueToPlanMetres(resolveHueChannelWorld(channel, config.zones), widthMeters, depthMeters), to, config, looseSpots(channel, config));
    }
    case "decor": {
      const light = findDecorLight(config, ref.structureId);
      return light ? pointStopped(light, to, config) : to;
    }
    default:
      return to;
  }
}

/**
 * What the map becomes when the 3D room puts `objectId` down with its middle at (`cx`, `cy`) on the
 * plan, in metres. Furniture and the screen also take the turn they were given while carried; a strip and a
 * Hue light keep their own axes. Each kind lands through the same adapter typed positions use, so it
 * stops at the walls and a zone-bound light stays in its zone. Null for what cannot move or is locked.
 * `raised` sets the TV's centre to `centreY`, or lifts a light or a strip, every point of it, by `rise`
 * from where it was drawn. `shown` is where the pictures a window or a door goes over were shown on the way.
 */
export function landCarried(
  config: RoomMapConfig,
  objectId: string,
  cx: number,
  cy: number,
  turnDeg: number,
  ctx: RoomObjectContext,
  raised?: Raised,
  shown?: Aside,
): Partial<RoomMapConfig> | null {
  const ref = parseObjectId(objectId);
  if (!ref) return null;
  ({ x: cx, y: cy } = carriedTo(config, objectId, { x: cx, y: cy }, turnDeg, ctx.hueAreaId));
  switch (ref.kind) {
    case "furniture": {
      const item = config.furniture.find((f) => f.id === ref.furnitureId);
      if (!item || item.locked) return null;
      const room = roomBoxOf(config);
      const top = raised && raisedTop(config, item, raised.rise);
      return { furniture: config.furniture.map((f) => (f === item ? { ...pieceStopped(f, landCarriedPiece(f, cx, cy, turnDeg, room), config), ...(top && { topMeters: top }) } : f)) };
    }
    case "tv": {
      const tv = config.tvAnchor;
      if (!tv || tv.locked) return null;
      const rotation = facesCarriedTo(config, { x: cx, y: cy }, turnDeg);
      return tvEdited(config, {
        x: cx - tv.width / 2,
        y: cy - tv.height / 2,
        ...(rotation !== resolveScreenRotation(tv) && { rotation }),
        ...(raised && { mountHeightMeters: centimetres(clamp(raised.centreY, 0, config.dimensions.heightMeters)) }),
      });
    }
    case "usb": {
      const strip = config.usbStrips.find((s) => s.stripId === ref.stripId);
      if (!strip || strip.locked) return null;
      if (resolveStripWrap(strip)) return { usbStrips: config.usbStrips.map((s) => (s === strip ? woundAt(config, s, { x: cx, y: cy }, raised?.rise) : s)) };
      const centre = stripCentre(strip);
      const dx = cx - centre.x;
      const dy = cy - centre.y;
      const moved = ROOM_OBJECT_KINDS.usb.moveTo(config, ref, strip.startX + dx, strip.startY + dy);
      if (!raised) return moved;
      const { min, max } = stripStartRange(config, strip);
      const mountHeightMeters = clamp(centimetres(drawnStripPath(config, strip)[0]!.z + raised.rise), min, max);
      return { usbStrips: moved.usbStrips.map((s) => (s.stripId === strip.stripId ? { ...s, mountHeightMeters } : s)) };
    }
    case "hue": {
      if (ROOM_OBJECT_KINDS.hue.isLocked(config, ref, ctx)) return null;
      const { widthMeters, depthMeters } = config.dimensions;
      const p = planMetresToHue(cx, cy, widthMeters, depthMeters);
      const slid = ROOM_OBJECT_KINDS.hue.moveTo(config, ref, clamp(p.x, -1, 1), clamp(p.y, -1, 1), ctx);
      // A device turned in the hand; no lamp is.
      const moved = turnDeg === 0 || !slid ? slid : ROOM_OBJECT_KINDS.hue.rotateBy!({ ...config, ...slid }, ref, turnDeg, ctx);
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
    case "window":
    case "door":
    case "picture": {
      const item = wallItemOf(config, objectId);
      if (!item || item.locked) return null;
      return moveWallItem(config, item, cx, cy, item.kind === "picture" && raised ? { bottomMeters: pictureBottom(item, raised.centreY, config.dimensions.heightMeters) } : {}, shown);
    }
    default:
      return null;
  }
}

/** Where a monitor's upper edge or a wall shelf's board is `rise` metres from where it is drawn; none for a piece that
 *  stands as it is built. */
function raisedTop(config: RoomMapConfig, item: FurniturePlacement, rise: number): number | undefined {
  const model = classifyFurniture(config).get(item.id);
  const from = model?.kind === "monitor" ? model.mount + model.tall / 2 : model?.kind === "wallShelf" ? model.base : undefined;
  return from === undefined ? undefined : centimetres(clamp(from + rise, 0.1, MAX_FURNITURE_TOP_METRES));
}

export interface Raised {
  rise: number;
  centreY: number;
}

const centimetres = (m: number) => Math.round(m * 100) / 100;

/** Where a piece or a light stands on the plan, or what is on a wall lies there; null for anything else. */
export function middleOf(config: RoomMapConfig, objectId: string): RoomCorner | null {
  const ref = parseObjectId(objectId);
  switch (ref?.kind) {
    case "furniture":
    case "tv": {
      const box = ref.kind === "tv" ? config.tvAnchor : config.furniture.find((f) => f.id === ref.furnitureId);
      return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
    }
    case "hue": {
      const channel = config.hueChannels.find((ch) => ch.channelIndex === ref.channelIndex);
      return channel ? hueToPlanMetres(resolveHueChannelWorld(channel, config.zones), config.dimensions.widthMeters, config.dimensions.depthMeters) : null;
    }
    case "decor": {
      const light = findDecorLight(config, ref.structureId);
      return light ? { x: light.x, y: light.y } : null;
    }
    case "window":
    case "door":
    case "picture": {
      const item = wallItemOf(config, objectId);
      const on = item && anchorWallItem(item, config);
      return on && pointOn(on);
    }
    default:
      return null;
  }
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
  shown?: Aside,
): Partial<RoomMapConfig> | null {
  const landed = landCarried(config, objectId, cx, cy, turnDeg, ctx, raised, shown);
  return landed && takenAlong(config, objectId, landed, turnOf(config, objectId, landed, turnDeg), riders);
}

/** How far the piece turned, for what stands on it: a TV may have been turned by the wall it went to. */
const turnOf = (config: RoomMapConfig, objectId: string, landed: Partial<RoomMapConfig>, degrees: number): number =>
  objectId === TV_ANCHOR_OBJECT_ID && landed.tvAnchor ? resolveScreenRotation(landed.tvAnchor) - resolveScreenRotation(config.tvAnchor!) : degrees;

/**
 * `landed`, with each rider moved by as far as the piece went and round its middle by `turnDeg`: the one rule for what a
 * desk takes along, however it is moved. A locked one stays. They are named where nothing moved too, or a number dragged
 * out and back would leave them at its last step. The lamps that stand on it or on a rider go too, and are not among
 * `riders`: the 3D room has no body of a lamp to carry.
 */
export function takenAlong(config: RoomMapConfig, objectId: string, landed: Partial<RoomMapConfig>, turnDeg: number, riders: readonly string[]): Partial<RoomMapConfig> {
  const [from, to] = [middleOf(config, objectId), middleOf({ ...config, ...landed }, objectId)];
  if (!from || !to) return landed;
  const [c, s] = [Math.cos((turnDeg * Math.PI) / 180), Math.sin((turnDeg * Math.PI) / 180)];
  const still = turnDeg === 0 && from.x === to.x && from.y === to.y;
  const round = ({ x, y }: RoomCorner): RoomCorner => ({ x: to.x + (x - from.x) * c - (y - from.y) * s, y: to.y + (x - from.x) * s + (y - from.y) * c });
  const carrier = parseObjectId(objectId);
  const desk = carrier?.kind === "furniture" ? config.furniture.find((f) => f.id === carrier.furnitureId) : undefined;
  const lamps = lampsOn(config, new Set([objectId, ...riders]));
  let patch = lamps.length === 0 ? landed : { ...landed, hueChannels: still ? config.hueChannels : lampsBrought(config, lamps, round, turnDeg) };
  for (const id of riders) {
    const next: RoomMapConfig = { ...config, ...patch };
    const ref = parseObjectId(id);
    if (ref?.kind === "usb") {
      patch = { ...patch, usbStrips: next.usbStrips.map((strip) => (strip.stripId !== ref.stripId || strip.locked || still ? strip : broughtIn(withPoints(strip, round), next))) };
      continue;
    }
    const at = middleOf(next, id);
    if (!at) continue;
    if (ref?.kind === "tv" && next.tvAnchor && !next.tvAnchor.locked) {
      const { x, y } = next.tvAnchor;
      const spot = round(at);
      const turnedTo = { x: spot.x - next.tvAnchor.width / 2, y: spot.y - next.tvAnchor.height / 2, rotation: facesAfter(next.tvAnchor, turnDeg, desk) };
      patch = { ...patch, ...tvEdited(next, still ? { x, y } : turnDeg === 0 ? { x: x + to.x - from.x, y: y + to.y - from.y } : turnedTo) };
    } else if (ref?.kind === "furniture" && !still) {
      const spot = round(at);
      const put = (item: FurniturePlacement): FurniturePlacement => {
        const there = { ...item, x: spot.x - item.width / 2, y: spot.y - item.height / 2, ...(turnDeg !== 0 && { rotation: turned(item.rotation, turnDeg) }) };
        return pieceStopped(item, slidInside(there, roomBoxOf(next)), next);
      };
      patch = { ...patch, furniture: next.furniture.map((f) => (f.id === ref.furnitureId && !f.locked ? put(f) : f)) };
    }
  }
  return patch;
}

/** The strip to the millimetre, and off a wall its desk stands against: it was laid just out of the edge there. */
function broughtIn(strip: UsbStripPlacement, room: RoomMapConfig): UsbStripPlacement {
  const by = shiftAllInside(legBoxes(stripPoints(strip)), resolveRoomFootprint(room)) ?? { x: 0, y: 0 };
  const mm = (v: number) => Math.round(v * 1000) / 1000;
  return withPoints(strip, ({ x, y }) => ({ x: mm(x + by.x), y: mm(y + by.y) }));
}

const turned = (rotation: number | undefined, by: number) => ((((rotation ?? 0) + by) % 360) + 360) % 360;

/** A piece turned on its spot, held at the walls, with what stands on it. Null for what has no angle of its own. */
export function turnedBy(config: RoomMapConfig, objectId: string, degrees: number, ctx: RoomObjectContext = { hueAreaId: null }): Partial<RoomMapConfig> | null {
  const ref = parseObjectId(objectId);
  const landed = ref && roomObjectAdapter(ref).rotateBy?.(config, ref, degrees, ctx);
  return landed ? takenAlong(config, objectId, landed, turnOf(config, objectId, landed, degrees), ridersOf(config, new Set([objectId]))) : null;
}

/** The angle a lamp that lies along its zones is said to have. */
export const shownAngle = (degrees: number): number => Math.round(degrees) % 360;

/** Such a lamp turned to `angle`; at the angle it is said to have, as it is. */
export function lampTurnedTo(config: RoomMapConfig, channelIndex: number, angle: number, ctx: RoomObjectContext): Partial<RoomMapConfig> | null {
  const lamp = findScopedHueChannel(config.hueChannels, ctx.hueAreaId, channelIndex);
  const lies = lamp ? lampAngle(lamp, config) : null;
  if (lies === null) return null;
  return shownAngle(lies) === angle ? { hueChannels: config.hueChannels } : turnedBy(config, hueChannelObjectId(channelIndex), angle - lies, ctx);
}

/** The screen changed by its card or its knob, which sets where it faces and takes it to no other wall: what stands on
 *  its unit goes round with it. */
export function screenEdited(config: RoomMapConfig, patch: Partial<TvAnchorPlacement>): Partial<RoomMapConfig> {
  const { tvAnchor: tv } = config;
  const by = tv && "rotation" in patch ? resolveScreenRotation(patch) - resolveScreenRotation(tv) : 0;
  if (by === 0) return tvEdited(config, patch);
  return takenAlong(config, TV_ANCHOR_OBJECT_ID, tvEdited(config, { rotation: patch.rotation }), by, ridersOf(config, new Set([TV_ANCHOR_OBJECT_ID])));
}

/** A place typed for one piece: it goes there as far as the walls let it, with what stands on it. Null for what cannot
 *  be moved so. */
export function placedAt(config: RoomMapConfig, objectId: string, x: number, y: number, ctx: RoomObjectContext): Partial<RoomMapConfig> | null {
  const ref = parseObjectId(objectId);
  const landed = ref && roomObjectAdapter(ref).moveTo(config, ref, x, y, ctx);
  return landed ? takenAlong(config, objectId, landed, 0, ridersOf(config, new Set([objectId]))) : null;
}
