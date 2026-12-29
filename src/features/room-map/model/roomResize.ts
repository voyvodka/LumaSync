import { type HueChannelPlacement, type RoomCorner, type RoomDimensions, type RoomMapConfig, resolveRoomFootprint, translateStrip } from "@/shared/contracts/roomMap";

import { classifyFurniture } from "@/features/room-view/model/furnitureModel";

import { brandLampsOf, shownLampIn } from "./brandLamps";
import { alsoCarried } from "./carriedStrip";
import { hueToMetres, isOutsideRoom } from "./hueChannelPosition";
import { inLamps, segmentsOf, segmentSpots, withSegments } from "./hueLamps";
import { lightInside } from "./innerStop";
import { underCeiling } from "./lightSeat";
import { clearedWalls } from "./makeWay";
import { moveStructures } from "./movedStructures";
import { keepPlacedInside, keepStripInside, roomBoxOf } from "./pieceGeometry";
import { type FootprintSide, resizeFootprint } from "./roomFootprint";
import { sizedContents } from "./sizedRoom";
import { goneWithOpening } from "./stripRoundOpening";
import { cubeZones } from "./zoneCube";

/** The smallest and largest a room's side can be: a cupboard and a hall. */
export const ROOM_SIDE_MIN_M = 1;
export const ROOM_SIDE_MAX_M = 30;
/** A low basement to a double-height room. */
export const ROOM_HEIGHT_MIN_M = 1.5;
export const ROOM_HEIGHT_MAX_M = 8;

export interface RoomSideResize {
  dimensions: RoomDimensions;
  /** Undefined for the rectangle, as the writer stores it. */
  footprint: RoomCorner[] | undefined;
  /** What everything in the room moves by so it stays where it stands: the far wall stays put. */
  shift: { x: number; y: number };
}

const cm = (v: number) => Math.round(v * 100) / 100;

/**
 * The room after one wall is pulled `delta` metres out (negative pulls it in): the opposite wall
 * stays where it is, and so does everything in the room. A shaped room's corners on the moved wall
 * go with it; the rest keep their place. Null when the outline would no longer hold.
 */
export function resizeRoomFromSide(
  dims: RoomDimensions,
  footprint: RoomCorner[] | undefined,
  side: FootprintSide,
  delta: number,
): RoomSideResize | null {
  const horizontal = side === "left" || side === "right";
  const span = horizontal ? dims.widthMeters : dims.depthMeters;
  const next = cm(Math.min(Math.max(span + delta, ROOM_SIDE_MIN_M), ROOM_SIDE_MAX_M));
  const grown = cm(next - span);
  const dimensions = horizontal ? { ...dims, widthMeters: next } : { ...dims, depthMeters: next };
  const shift = { x: side === "left" ? grown : 0, y: side === "top" ? grown : 0 };
  const corners = resolveRoomFootprint({ dimensions: dims, footprint });
  if (corners.length === 4) return { dimensions, footprint: undefined, shift };
  const moved = corners.map((c) => {
    if (horizontal) {
      if (side === "right") return { x: c.x === dims.widthMeters ? next : c.x, y: c.y };
      return { x: c.x === 0 ? 0 : cm(c.x + grown), y: c.y };
    }
    if (side === "bottom") return { x: c.x, y: c.y === dims.depthMeters ? next : c.y };
    return { x: c.x, y: c.y === 0 ? 0 : cm(c.y + grown) };
  });
  const resolved = resolveRoomFootprint({ dimensions, footprint: moved });
  return resolved.length === corners.length ? { dimensions, footprint: resolved, shift } : null;
}

/** Everything in the room moved by (`dxM`, `dyM`) metres, as a patch. Hue channels and zones live
 *  in the bridge's [-1, 1] cube, which spans the room, so they follow its size without a shift; a
 *  zone is then made a cube in metres again, its lights kept where they are on the bridge. Image
 *  layers are placed in canvas pixels, so their shift needs `pxPerMeter`. */
export const shiftedContents = (room: RoomMapConfig, dxM: number, dyM: number, to: Pick<RoomMapConfig, "dimensions" | "footprint">, pxPerMeter: number): Partial<RoomMapConfig> =>
  alsoCarried(room, (from) => shifted(from, dxM, dyM, to, pxPerMeter));

function shifted(from: RoomMapConfig, dxM: number, dyM: number, to: Pick<RoomMapConfig, "dimensions" | "footprint">, pxPerMeter: number): Partial<RoomMapConfig> {
  const patch: Partial<RoomMapConfig> = {};
  // A wall pulled in past a piece pushes it along; Rust refuses a TV outside the room.
  const room = roomBoxOf(to);
  if (from.tvAnchor) patch.tvAnchor = keepPlacedInside({ ...from.tvAnchor, x: from.tvAnchor.x + dxM, y: from.tvAnchor.y + dyM }, room);
  if (from.furniture.length > 0) patch.furniture = from.furniture.map((f) => keepPlacedInside({ ...f, x: f.x + dxM, y: f.y + dyM }, room));
  const structures = moveStructures(from.structures, { x: dxM, y: dyM }, from, to);
  if (from.usbStrips.length > 0) {
    patch.usbStrips = from.usbStrips.map((s) => goneWithOpening(s, from, structures, to) ?? keepStripInside(translateStrip(s, dxM, dyM), room));
  }
  if (from.imageLayers.length > 0) {
    patch.imageLayers = from.imageLayers.map((l) => ({ ...l, offsetX: l.offsetX + dxM * pxPerMeter, offsetY: l.offsetY + dyM * pxPerMeter }));
  }
  if (structures && structures.length > 0) patch.structures = structures as typeof from.structures;
  if (patch.structures) patch.structures = clearedWalls(from, { ...from, ...patch, dimensions: to.dimensions, footprint: to.footprint });
  if (from.zones.length > 0) {
    // Unchanged ones too: a drag that comes back merges this over the map its last step left.
    const lights = { zones: from.zones, hueChannels: from.hueChannels, ...(from.hueLightsAside && { hueLightsAside: from.hueLightsAside }) };
    const { dimensions: _to, ...cubed } = cubeZones({ ...lights, dimensions: to.dimensions }, from.dimensions);
    Object.assign(patch, cubed);
  }
  return patch;
}

/** The patch for another outline in the same box; what hangs on its walls goes with them. */
export const reshaped = (room: RoomMapConfig, footprint: RoomCorner[] | undefined): Partial<RoomMapConfig> => alsoCarried(room, (from) => inOutline(from, footprint));

function inOutline(from: RoomMapConfig, footprint: RoomCorner[] | undefined): Partial<RoomMapConfig> {
  const to = { dimensions: from.dimensions, footprint };
  const structures = moveStructures(from.structures, { x: 0, y: 0 }, from, to) as typeof from.structures;
  if (!structures?.length) return { footprint };
  const strips = from.usbStrips.length > 0 ? { usbStrips: from.usbStrips.map((s) => goneWithOpening(s, from, structures, to) ?? s) } : {};
  return { footprint, ...strips, structures: clearedWalls(from, { ...from, footprint, ...strips, structures }) };
}

/** The patch for the room's size typed in the dock: every piece keeps its walls and its group (`sizedContents`),
 *  and a floor plan its place from the room's middle. */
export const resizeRoom = (room: RoomMapConfig, d: RoomDimensions, pxPerMeter: number): Partial<RoomMapConfig> => alsoCarried(room, (config) => resized(config, d, pxPerMeter));

function resized(config: RoomMapConfig, d: RoomDimensions, pxPerMeter: number): Partial<RoomMapConfig> {
  const { widthMeters: savedWidth, depthMeters: savedDepth } = config.dimensions;
  const dx = ((d.widthMeters - savedWidth) / 2) * pxPerMeter;
  const dy = ((d.depthMeters - savedDepth) / 2) * pxPerMeter;

  // A height-only change leaves the outline as it is stored.
  const footprint = config.footprint !== undefined && (dx !== 0 || dy !== 0) ? resizeFootprint(config.footprint, config.dimensions, d) : config.footprint;
  const patch: Partial<RoomMapConfig> = {
    dimensions: d,
    ...sizedContents(config, { dimensions: d, footprint }),
    imageLayers: dx === 0 && dy === 0 ? config.imageLayers : config.imageLayers.map((l) => ({ ...l, offsetX: l.offsetX + dx, offsetY: l.offsetY + dy })),
  };
  if (d.heightMeters !== config.dimensions.heightMeters) {
    const models = classifyFurniture(config);
    const kept = (lights: readonly HueChannelPlacement[], from: readonly HueChannelPlacement[]) =>
      lights.map((light, i) => {
        const to = underCeiling(from[i]!, config, d.heightMeters, models);
        return to === from[i] ? light : { ...light, z: to.z, zOrigin: to.zOrigin };
      });
    patch.hueChannels = kept(patch.hueChannels ?? config.hueChannels, config.hueChannels);
    const lamps = new Map(brandLampsOf(config).map((lamp) => [lamp.id, shownLampIn(config, lamp)]));
    if (lamps.size > 0) {
      patch.structures = (patch.structures ?? config.structures)!.map((entry) => {
        const light = lamps.get(entry.id);
        const to = light && underCeiling(light, config, d.heightMeters, models);
        return !to || to === light ? entry : { ...entry, mountHeightMeters: Math.round(hueToMetres(to.z, d.heightMeters) * 1000) / 1000 };
      });
    }
    if (config.hueLightsAside) patch.hueLightsAside = kept(patch.hueLightsAside ?? config.hueLightsAside, config.hueLightsAside);
  }
  if (footprint !== config.footprint) patch.footprint = footprint;
  if (patch.structures) patch.structures = clearedWalls(config, { ...config, ...patch });
  return patch;
}

/** Shorter than this a way in is the rounding of a place on the wall. */
const ON_WALL_M = 2e-3;

/** `patch` for another size or outline, with every Hue lamp that it leaves in a cut corner brought inside whole. One that
 *  is inside keeps its very record, and so do one in a zone of the room, one that fits nowhere and one with no place of
 *  its own. The lights are named though none went: the next step of a drag is merged over what this one left. */
export function withLightsInside(from: RoomMapConfig, patch: Partial<RoomMapConfig>): Partial<RoomMapConfig> {
  const room = { ...from, ...patch };
  let structures: Partial<Pick<RoomMapConfig, "structures">> = {};
  const inside = (lights: HueChannelPlacement[]): HueChannelPlacement[] => {
    if (resolveRoomFootprint(room).length <= 4) return lights;
    const all = { ...room, hueChannels: lights };
    const hueChannels = inLamps(all).hueChannels.map((lamp) => {
      if (segmentsOf(lamp, room).some((one) => isOutsideRoom(one, room.zones))) return lamp;
      const next = lightInside(lamp, room);
      if (!next || next === lamp) return lamp;
      const [was, is] = [segmentSpots(lamp, room)[0]!, segmentSpots(next, room)[0]!];
      return Math.hypot(is.x - was.x, is.y - was.y) < ON_WALL_M ? lamp : next;
    });
    const held = withSegments(all, { hueChannels });
    if (held.structures) structures = { structures: held.structures };
    return held.hueChannels!;
  };
  return { ...patch, hueChannels: inside(room.hueChannels), ...structures, ...(room.hueLightsAside && { hueLightsAside: inside(room.hueLightsAside) }) };
}
