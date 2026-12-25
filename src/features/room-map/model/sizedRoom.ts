// Everything in a room whose width or depth was typed: on its wall, and with the piece it belongs to.
import { type HueChannelPlacement, type HueZone, lightsSetAside, type RoomMapConfig, STRUCTURE_KINDS, stripPoints, translateStrip, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import { findBoundZone, hueToMetres, hueToPlanMetres, isOutsideRoom, planMetresToHue, resolveHueChannelWorld, resolveHueChannelWorldZ } from "./hueChannelPosition";
import { furnitureObjectId, TV_ANCHOR_OBJECT_ID } from "./objectId";
import { keepPlacedInside, roomBoxOf } from "./pieceGeometry";
import { areaOf, bodiesOf, type Body, goingAlong, pieceAround, pointBox, settleBodies, shared, type Shift, type SizedWalls, sizedWalls } from "./roomGroups";
import { sizedStrip } from "./sizedStrip";
import { sizedStructures } from "./sizedStructures";
import { goneWithOpening } from "./stripRoundOpening";
import { poleOutline } from "./stripWrap";
import { cubeZones } from "./zoneCube";

/** A strip this near a piece all along lies on it. */
const ALONG_M = 0.1;
/** A light is stored by its middle, so one against a wall is this far off it. */
const LIGHT_TOUCH_M = 0.15;
const BESIDE_M = 0.2;
/** A light above this hangs, and belongs only to what is right under it. */
const HANGS_M = 1.9;

/** The smallest piece the whole strip lies on or beside. */
function pieceAlong(strip: UsbStripPlacement, bodies: readonly Body[]): Body | undefined {
  const points = stripPoints(strip).map(pointBox);
  return bodies
    .filter(({ rug, boxes }) => !rug && points.every((point) => boxes.some((box) => shared(point, box) > -ALONG_M)))
    .sort((a, b) => areaOf(a) - areaOf(b))[0];
}

/** How far the column a strip is wound round went, or null for a strip on none. */
function columnShift(strip: UsbStripPlacement, from: RoomMapConfig, after: RoomMapConfig["structures"]): Shift | null {
  const pole = poleOutline(from, strip);
  const now = pole?.column == null ? undefined : resolveRoomStructures({ structures: after }).find(({ id }) => id === pole.column);
  return pole && now?.kind === STRUCTURE_KINDS.COLUMN ? { x: now.x - pole.x, y: now.y - pole.y } : null;
}

type Lights = Pick<RoomMapConfig, "zones" | "hueChannels" | "hueLightsAside">;

/**
 * The Hue lights and zones. A light on or beside a piece goes with it, one against a wall keeps its distance,
 * and any other keeps its place in the bridge's cube, which is its share of the room already. A zone goes with
 * the lights in it that go with a piece, or with the piece its middle is over, and takes its other lights
 * along; one that goes with nothing stays in the cube. Then it is a cube in metres again. A light set aside
 * goes as if it stood there, or it would come back beside the piece it was on.
 */
function sizedLights(room: RoomMapConfig, walls: SizedWalls, bodies: readonly Body[], shifts: ReadonlyMap<string, Shift>): Lights {
  const [was, is] = [walls.before.dimensions, walls.after.dimensions];
  const planOf = (at: Shift) => hueToPlanMetres(at, was.widthMeters, was.depthMeters);
  const keep = (v: number, side: number) => Math.min(Math.max(v, 0), side);
  /** The cube position of a plan point moved, or as it was where the cube's stretch says the same. */
  const cubeOf = (from: Shift, plan: Shift, by: Shift): Shift => {
    const to = planMetresToHue(keep(plan.x + by.x, is.widthMeters), keep(plan.y + by.y, is.depthMeters), is.widthMeters, is.depthMeters);
    return Math.abs(to.x - from.x) < 1e-6 && Math.abs(to.y - from.y) < 1e-6 ? from : to;
  };
  const aside = lightsSetAside(room);
  const lights = [...room.hueChannels, ...aside];
  const going = lights.map((light) => {
    if (isOutsideRoom(light, room.zones)) return null;
    const at = resolveHueChannelWorld(light, room.zones);
    const plan = planOf(at);
    if (!Number.isFinite(plan.x) || !Number.isFinite(plan.y)) return null;
    const hangs = hueToMetres(resolveHueChannelWorldZ(light, room.zones), was.heightMeters) > HANGS_M;
    const piece = pieceAround(bodies, plan, hangs ? 0 : BESIDE_M);
    const host = piece && shifts.get(piece.id)!;
    const by = host && piece.over ? host : goingAlong(pointBox(plan), host, walls, LIGHT_TOUCH_M);
    const zone = light.zoneRelativePosition ? findBoundZone(light, room.zones) : null;
    return { zone, host, to: cubeOf(at, plan, by), at };
  });
  const zones = room.zones.map((zone) => {
    const own = going.slice(0, room.hueChannels.length).flatMap((g) => (g?.zone === zone && g.host ? [g.host] : []));
    const at = { x: zone.centerX, y: zone.centerY };
    const plan = planOf(at);
    const over = own.length === 0 ? pieceAround(bodies, plan, 0) : null;
    const by = over ? shifts.get(over.id)! : own.length > 0 ? { x: own.reduce((n, s) => n + s.x, 0) / own.length, y: own.reduce((n, s) => n + s.y, 0) / own.length } : null;
    if (!by) return { zone, by, to: zone };
    const { x, y } = cubeOf(at, plan, by);
    return { zone, by, to: { ...zone, centerX: x, centerY: y } };
  });
  const sized = lights.map((light, i): HueChannelPlacement => {
    const g = going[i];
    if (!g) return light;
    const moved = zones.find(({ zone }) => zone === g.zone);
    if (!moved) return g.to === g.at ? light : { ...light, ...g.to };
    const to = g.host || !moved.by ? g.to : cubeOf(g.at, planOf(g.at), moved.by);
    // Read from the zone as it was stretched with the room: `cubeZones` keeps each light where that puts it.
    const rel = (v: number, centre: number, scale: number, stored: number) => (scale === 0 ? stored : (v - centre) / scale);
    const { x, y, z } = light.zoneRelativePosition!;
    return { ...light, ...to, zoneRelativePosition: { x: rel(to.x, moved.to.centerX, moved.to.scaleX, x), y: rel(to.y, moved.to.centerY, moved.to.scaleY, y), z } };
  });
  return {
    zones: zones.map(({ to }): HueZone => to),
    hueChannels: sized.slice(0, room.hueChannels.length),
    ...(aside.length > 0 ? { hueLightsAside: sized.slice(room.hueChannels.length) } : {}),
  };
}

/** The room's contents at another width or depth, as a patch that names every list the size can change:
 *  the next size typed is worked out from the same room, over what this one left. */
export function sizedContents(from: RoomMapConfig, to: Pick<RoomMapConfig, "dimensions" | "footprint">): Partial<RoomMapConfig> {
  const patch: Partial<RoomMapConfig> = { furniture: from.furniture, usbStrips: from.usbStrips };
  if (from.tvAnchor) patch.tvAnchor = from.tvAnchor;
  if (from.structures) patch.structures = from.structures;
  let lights: Lights = { zones: from.zones, hueChannels: from.hueChannels, ...(from.hueLightsAside && { hueLightsAside: from.hueLightsAside }) };
  if (from.dimensions.widthMeters !== to.dimensions.widthMeters || from.dimensions.depthMeters !== to.dimensions.depthMeters) {
    const walls = sizedWalls(from, to);
    const bodies = bodiesOf(from);
    const settled = settleBodies(bodies, walls);
    const room = roomBoxOf(to);
    // Held inside the room, a piece may go less far than its group; what stands on it goes as it does.
    const shifts = new Map<string, Shift>();
    const place = <T extends { x: number; y: number; width: number; height: number; rotation?: number }>(piece: T, id: string): T => {
      const by = settled.get(id);
      if (!by) return piece;
      const next = keepPlacedInside(by.x === 0 && by.y === 0 ? piece : { ...piece, x: piece.x + by.x, y: piece.y + by.y }, room);
      shifts.set(id, { x: next.x + (next.width - piece.width) / 2 - piece.x, y: next.y + (next.height - piece.height) / 2 - piece.y });
      return next;
    };
    patch.furniture = from.furniture.map((piece) => place(piece, furnitureObjectId(piece.id)));
    if (from.tvAnchor) patch.tvAnchor = place(from.tvAnchor, TV_ANCHOR_OBJECT_ID);
    // The screen's own one among them: the reducer seats it behind the screen after any edit.
    if (from.structures) patch.structures = sizedStructures(from.structures, from, walls, bodies, shifts);
    patch.usbStrips = from.usbStrips.map((strip) => {
      const by = columnShift(strip, from, patch.structures);
      if (by) return translateStrip(strip, by.x, by.y);
      const round = goneWithOpening(strip, from, patch.structures, to);
      if (round) return round;
      const along = pieceAlong(strip, bodies);
      return sizedStrip(strip, walls, along && shifts.get(along.id));
    });
    lights = sizedLights(from, walls, bodies, shifts);
  }
  const { dimensions: _to, ...settled } = cubeZones({ ...lights, dimensions: to.dimensions }, from.dimensions);
  return { ...patch, ...settled };
}
