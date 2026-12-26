// What is drawn over the room seen from straight above, and what a press on it is on. A light is a dot from
// up there, a strip a centimetre wide, a picture its frame's edge: each is marked, and picked by its mark.
import type { FurnitureModel } from "@/features/room-view/model/furnitureModel";
import { facingOf } from "@/features/room-view/model/screenFrame";
import type { Aimed } from "@/features/room-view/ui/aboveView";
import { type RoomCorner, type RoomMapConfig, STRUCTURE_KINDS } from "@/shared/contracts/roomMap";

import { backlightOf } from "./backlight";
import { brandOf } from "./brandLamps";
import { listDecorLights } from "./decorLight";
import { hueChannelDotText } from "./hueChannelLabel";
import { hueToPlanMetres, resolveHueChannelWorld } from "./hueChannelPosition";
import { cubesOf, runOf, segmentSpots } from "./hueLamps";
import { decorLightObjectId, furnitureObjectId, hueChannelObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "./objectId";
import { anchorWallItem, type WallAnchor } from "./roomStructures";
import { fanOutStacked } from "./stackFan";
import { drawnStripPath } from "./stripPath";
import { NEAR_WALL_M, nearestWall } from "./stripWall";
import { type PoleOutline, outOf, poleOutline, stripCoil } from "./stripWrap";
import { type WallItem, wallItemObjectId, wallItems } from "./wallItems";

export interface LightMark {
  id: string;
  x: number;
  y: number;
  /** The bridge's own number; null for one of the house's. */
  number: string | null;
  /** Hangs over the room: a ring round it, by which it is picked where it has no number. */
  overhead: boolean;
  /** The cubes some or all of it is in. */
  zoneIds: readonly string[];
  /** Where the zones of its lamp stand, first to last; absent for one that stands on a spot. */
  run?: RoomCorner[];
}

export interface StripMark {
  id: string;
  /** Its run on the plan: one point for what goes straight up. */
  points: RoomCorner[];
  /** What it is wound round, in place of a run. */
  pole: PoleOutline | null;
  low: number;
  high: number;
  /** The screen's own light, whose height is the screen's. */
  behind: boolean;
  /** Which way out of the room the wall is it lies along; none for one on the floor. */
  outward: RoomCorner | null;
}

export interface WallMark {
  id: string;
  item: WallItem;
  on: WallAnchor;
}

/** A computer beneath a desk, by its box round its middle. */
export interface UnderMark {
  id: string;
  x: number;
  y: number;
  width: number;
  depth: number;
  rotation: number;
  /** The desk, with which it goes. */
  desk: string;
}

export interface AboveMarks {
  lights: LightMark[];
  strips: StripMark[];
  pictures: WallMark[];
  windows: WallMark[];
  doors: WallMark[];
  under: UnderMark[];
  /** The screen's middle where the room draws it, how wide it is and how far it is turned from facing the room. */
  screen: { x: number; y: number; width: number; turn?: number } | null;
}

/** The screen's two ends, its left one first, or as far behind it as `behind`. */
export function screenEnds({ x, y, width, turn = 0 }: NonNullable<AboveMarks["screen"]>, behind = 0): [RoomCorner, RoomCorner] {
  const { x: ax, y: ay } = facingOf(turn);
  const end = (side: 1 | -1): RoomCorner => ({ x: x + (ay * side * width) / 2 - ax * behind, y: y - (ax * side * width) / 2 - ay * behind });
  return [end(-1), end(1)];
}

/** How far across a light's ring is, when that is more than its least on screen. */
const RING_M = 0.2;
const RING_LEAST_PX = 14;
export const ringRadius = (pxPerMetre: number): number => Math.max(RING_M * pxPerMetre, RING_LEAST_PX);

export function stripMark(config: RoomMapConfig, strip: RoomMapConfig["usbStrips"][number], behind: boolean): StripMark {
  const id = usbStripObjectId(strip.stripId);
  const coil = stripCoil(config, strip);
  if (coil) return { id, points: [{ x: coil.pole.x, y: coil.pole.y }], pole: poleOutline(config, strip), low: coil.start, high: coil.start + coil.climb, behind, outward: null };
  const path = drawnStripPath(config, strip);
  const heights = path.map((p) => p.z);
  const points = path.filter((p, i) => i === 0 || Math.hypot(p.x - path[i - 1]!.x, p.y - path[i - 1]!.y) > 1e-3).map(({ x, y }) => ({ x, y }));
  const [xs, ys] = [points.map((p) => p.x), points.map((p) => p.y)];
  const middle = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  const wall = nearestWall(config, middle.x, middle.y);
  const near = wall !== null && wall.distance <= NEAR_WALL_M;
  const side = near ? Math.sign(wall.at - (wall.alongX ? middle.y : middle.x)) || (wall.at > 0 ? 1 : -1) : 0;
  return {
    id,
    points,
    pole: null,
    low: Math.min(...heights),
    high: Math.max(...heights),
    behind,
    outward: near ? (wall.alongX ? { x: 0, y: side } : { x: side, y: 0 }) : null,
  };
}

export function aboveMarks(
  config: RoomMapConfig,
  { models, overhead, screen }: { models: ReadonlyMap<string, FurnitureModel>; overhead: ReadonlySet<number>; screen: AboveMarks["screen"] },
): AboveMarks {
  const { widthMeters, depthMeters } = config.dimensions;
  const backlight = backlightOf(config)?.strip;
  const walls = wallItems(config).flatMap((item): WallMark[] => {
    const on = anchorWallItem(item, config);
    return on ? [{ id: wallItemObjectId(item), item, on }] : [];
  });
  return {
    lights: [
      ...config.hueChannels.map((channel): LightMark => {
        const at = hueToPlanMetres(resolveHueChannelWorld(channel, config.zones), widthMeters, depthMeters);
        const spots = segmentSpots(channel, config);
        const id = hueChannelObjectId(channel.channelIndex);
        return { id, ...at, number: brandOf(channel) ? null : hueChannelDotText(channel.channelId), overhead: overhead.has(channel.channelIndex), zoneIds: cubesOf(channel), ...(runOf(spots) && { run: spots }) };
      }),
      ...listDecorLights(config).map((light): LightMark => ({ id: decorLightObjectId(light.id), x: light.x, y: light.y, number: null, overhead: true, zoneIds: [] })),
    ],
    strips: config.usbStrips.map((strip) => stripMark(config, strip, strip === backlight)),
    pictures: walls.filter(({ item }) => item.kind === STRUCTURE_KINDS.PICTURE),
    windows: walls.filter(({ item }) => item.kind === STRUCTURE_KINDS.WINDOW),
    doors: walls.filter(({ item }) => item.kind === STRUCTURE_KINDS.DOOR),
    under: config.furniture.flatMap((f): UnderMark[] => {
      const model = models.get(f.id);
      if (model?.kind !== "computer" || !model.under) return [];
      return [{ id: furnitureObjectId(f.id), x: f.x + f.width / 2, y: f.y + f.height / 2, width: f.width, depth: f.height, rotation: f.rotation ?? 0, desk: model.under }];
    }),
    screen: screen && { x: screen.x, y: screen.y, width: screen.width, ...(screen.turn && { turn: screen.turn }) },
  };
}

/** Where the lights that lie on one spot are drawn round it, in pixels off their own places. */
export function fannedLights(lights: readonly LightMark[], pxPerMetre: number): Map<string, { dx: number; dy: number }> {
  const numbered = lights.filter((light) => light.number !== null);
  const fans = fanOutStacked(numbered.map((light, id) => ({ id, x: light.x * pxPerMetre, y: light.y * pxPerMetre })), { near: 10, radius: 16, spacing: 24 });
  return new Map([...fans].map(([i, by]) => [numbered[i]!.id, by]));
}

/** The screen's own strip is drawn this far behind it: over it, the one hid the other. */
export const BEHIND_PX = 7;

/** Half of a 32 px target. */
const LIGHT_PX = 16;
/** To each side of a ring's line, a strip's and the screen's. A ring's is kept off its middle, which is the piece
 *  under the lamp. */
const RING_PX = 5;
const STRIP_PX = 8;
const SCREEN_PX = 8;
/** Into the room from the wall's face: a picture less, since it hangs over what stands under it. */
const PICTURE_PX = 14;
const OPENING_PX = 24;
/** As far as the board under a window stands out, and past where the wall itself is taken (`INTO_PX`): further into the
 *  room is the floor before it. */
const BOARD_M = 0.09;
const BOARD_LEAST_PX = 6;
const WALL_M = 0.1;
const UNDER_LEAST_PX = 10;

function toSegment(p: RoomCorner, a: RoomCorner, b: RoomCorner): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.min(Math.max(((p.x - a.x) * dx + (p.y - a.y) * dy) / length, 0), 1);
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

const toStrip = (p: RoomCorner, { points, pole }: StripMark): number =>
  pole ? outOf(pole, p) : points.length === 1 ? toSegment(p, points[0]!, points[0]!) : Math.min(...points.slice(1).map((b, i) => toSegment(p, points[i]!, b)));

/** Along the item and into the room from the wall's face, `reach` metres deep; the wall itself counts. */
function onWall(p: RoomCorner, { on }: WallMark, reach: number): number | null {
  const [along, across] = on.alongX ? [p.x, p.y] : [p.y, p.x];
  const into = (across - on.at) * on.inward;
  return Math.abs(along - on.centre) <= on.width / 2 && into >= -WALL_M && into <= reach ? into : null;
}

/** What a press at `p` is on, before what stands there is asked; null for nothing marked. */
export function aimAt(marks: AboveMarks, p: RoomCorner, pxPerMetre: number): Aimed | null {
  const px = 1 / pxPerMetre;
  const fans = fannedLights(marks.lights, pxPerMetre);
  let light: { id: string; from?: RoomCorner; d: number } | null = null;
  for (const mark of marks.lights) {
    if (mark.number === null) continue;
    const fan = fans.get(mark.id);
    const at = fan ? { x: mark.x + fan.dx * px, y: mark.y + fan.dy * px } : mark;
    const d = Math.hypot(p.x - at.x, p.y - at.y);
    if (d <= LIGHT_PX * px && d < (light?.d ?? Number.POSITIVE_INFINITY)) light = { id: mark.id, ...(fan && { from: { x: at.x, y: at.y } }), d };
  }
  if (light) return { id: light.id, ...(light.from && { from: light.from }) };

  const ring = marks.lights
    .filter((mark) => mark.overhead)
    .map((mark) => ({ id: mark.id, d: Math.abs(Math.hypot(p.x - mark.x, p.y - mark.y) - ringRadius(pxPerMetre) * px) }))
    .sort((a, b) => a.d - b.d)[0];
  if (ring && ring.d <= RING_PX * px) return { id: ring.id };

  let opening: { id: string; into: number } | null = null;
  for (const mark of [...marks.windows, ...marks.doors]) {
    const into = onWall(p, mark, OPENING_PX * px);
    if (into === null) continue;
    opening = { id: mark.id, into };
    break;
  }
  // In the wall it is the window or the door that is drawn there, whatever lies on its face; the wall is pulled beside it.
  const inWall: Aimed | null = opening && opening.into < 0 ? { id: opening.id } : null;

  // The strip behind the screen lies along it, so of the two the nearer is meant.
  const { screen } = marks;
  const toScreen = (off: number) => (screen ? toSegment(p, ...screenEnds(screen, off)) : Number.POSITIVE_INFINITY);
  const strip = marks.strips.map((mark) => ({ id: mark.id, behind: mark.behind, d: mark.behind && screen ? toScreen(BEHIND_PX * px) : toStrip(p, mark) })).sort((a, b) => a.d - b.d)[0];
  if (strip && strip.d <= STRIP_PX * px && strip.d < toScreen(0)) return inWall && !strip.behind ? inWall : { id: strip.id };
  if (toScreen(0) <= SCREEN_PX * px) return { id: TV_ANCHOR_OBJECT_ID };
  if (inWall) return inWall;
  const lamp = marks.lights.find(({ run }) => run?.slice(1).some((b, i) => toSegment(p, run[i]!, b) <= STRIP_PX * px));
  if (lamp) return { id: lamp.id };

  const picture = marks.pictures.find((mark) => onWall(p, mark, PICTURE_PX * px) !== null);
  if (picture) return { id: picture.id };
  const beneath = marks.under.find(({ x, y, width, depth, rotation }) => {
    const [c, s] = [Math.cos((rotation * Math.PI) / 180), Math.sin((rotation * Math.PI) / 180)];
    const [dx, dy] = [p.x - x, p.y - y];
    return Math.abs(dx * c + dy * s) <= Math.max(width / 2, UNDER_LEAST_PX * px) && Math.abs(dy * c - dx * s) <= Math.max(depth / 2, UNDER_LEAST_PX * px);
  });
  if (beneath) return { id: beneath.id };
  // Before it, only where nothing stands. A door's swing is no part of it, which would cover what stands there.
  return opening && { id: opening.id, under: true, ...(opening.into > Math.max(BOARD_M, BOARD_LEAST_PX * px) && { floor: true }) };
}
