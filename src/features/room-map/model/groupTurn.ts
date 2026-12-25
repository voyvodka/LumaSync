// A group turned about its middle, as one.
import { coveredPieces } from "@/features/room-view/model/deskPlan";
import {
  replaceHueChannel,
  resolveHueFacing,
  resolveRoomFootprint,
  resolveStripCorners,
  resolveStripWrap,
  type RoomCorner,
  type RoomMapConfig,
  stripPoints,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import { backlightOf } from "./backlight";
import { moveDecorLight } from "./decorLight";
import { groupedBox } from "./groupedPole";
import { type GroupMoved, type Members, moversIn, polesMoved } from "./groupMove";
import { hueChannelZRange, hueToPlanMetres, moveHueChannelToWorld, planMetresToHue, resolveHueChannelWorld } from "./hueChannelPosition";
import { shiftAllInside } from "./insideWalls";
import { stripExtent } from "./pieceGeometry";
import { boxAround, type Box, legBoxes, pointBox } from "./roomGroups";

const mm = (v: number) => Math.round(v * 1000) / 1000;
const mean = (points: readonly RoomCorner[]): RoomCorner => ({
  x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
  y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
});
const middleOf = (piece: { x: number; y: number; width: number; height: number }): RoomCorner => ({ x: piece.x + piece.width / 2, y: piece.y + piece.height / 2 });
const middleOfBox = ({ x0, x1, y0, y1 }: Box): RoomCorner => ({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 });

/** The strip with every point of its run put where `to` says. */
function withPoints<T extends UsbStripPlacement>(strip: T, to: (p: RoomCorner) => RoomCorner): T {
  const [start, end] = [to({ x: strip.startX, y: strip.startY }), to({ x: strip.endX, y: strip.endY })];
  const corners = resolveStripCorners(strip);
  return { ...strip, startX: start.x, startY: start.y, endX: end.x, endY: end.y, ...(corners.length > 0 ? { corners: corners.map(to) } : {}) };
}

/**
 * `members` turned `degrees` about the middle of `picked`, as they are to each other: what rides along is no part of
 * that middle. It is the mean of theirs, which a turn leaves where it is, so key after key goes round one spot; the
 * middle of the box round them would wander. Past a wall, an inner one too, they come in as one by the shortest way;
 * null where the room has no place for them turned so. What `groupStep` leaves or lets go by its own rule keeps it: a
 * locked one stays and a light in a zone stops at its edge. A picture stays on its wall, and the screen's place goes
 * round while it faces as it did, since it has no direction to store. `base` is the map the gesture began on, which says
 * which strip is the screen's light: half way round, another may lie behind it.
 */
export function turnGroup(cfg: RoomMapConfig, picked: Members, members: Members, hueAreaId: string | null, degrees: number, base: RoomMapConfig = cfg): GroupMoved | null {
  const { widthMeters, depthMeters } = cfg.dimensions;
  const { tv, furniture, strips, lights, decor } = moversIn(cfg, members, hueAreaId);
  const behind = tv ? backlightOf(base)?.strip.stripId : undefined;
  const lightAt = (channel: (typeof lights)[number]) => hueToPlanMetres(resolveHueChannelWorld(channel, cfg.zones), widthMeters, depthMeters);
  const poles = strips.filter((strip) => resolveStripWrap(strip));
  const poleAt = (strip: UsbStripPlacement) => middleOfBox(groupedBox(cfg, strip)!);

  const own = moversIn(cfg, picked, hueAreaId);
  const middles = [
    ...own.furniture.map(middleOf),
    ...(own.tv ? [middleOf(own.tv)] : []),
    ...own.strips.filter((strip) => strip.stripId !== behind).map((strip) => (resolveStripWrap(strip) ? poleAt(strip) : mean(stripPoints(strip)))),
    ...own.lights.map(lightAt),
    ...own.decor.map(({ x, y }) => ({ x, y })),
  ];
  if (middles.length === 0) return { furniture: cfg.furniture, usbStrips: cfg.usbStrips, hueChannels: cfg.hueChannels };
  const about = mean(middles);
  const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  const round = ({ x, y }: RoomCorner): RoomCorner => {
    const [dx, dy] = [x - about.x, y - about.y];
    return { x: about.x + dx * c - dy * s, y: about.y + dx * s + dy * c };
  };
  const put = <T extends { x: number; y: number; width: number; height: number }>(piece: T): T => {
    const at = round(middleOf(piece));
    return { ...piece, x: mm(at.x - piece.width / 2), y: mm(at.y - piece.height / 2) };
  };

  const pieces = new Map(furniture.map((f) => [f, { ...put(f), rotation: ((((f.rotation ?? 0) + degrees) % 360) + 360) % 360 }]));
  const screen = tv && put(tv);
  const runs = new Map(strips.filter((strip) => strip.stripId !== behind && !poles.includes(strip)).map((strip) => [strip, withPoints(strip, round)]));
  const boxes = [
    ...[...pieces.values()].flatMap(coveredPieces).map(boxAround),
    ...(screen ? [boxAround(screen)] : []),
    ...[...runs.values()].flatMap((strip) => legBoxes(stripPoints(strip))),
    ...poles.map((strip) => {
      const [at, out] = [round(poleAt(strip)), stripExtent(strip)];
      return { x0: at.x - out, x1: at.x + out, y0: at.y - out, y1: at.y + out };
    }),
    ...lights.filter((channel) => !hueChannelZRange(channel, cfg.zones).zone).map((channel) => pointBox(round(lightAt(channel)))),
    ...decor.map((light) => pointBox(round(light))),
  ];
  const by = boxes.length === 0 ? { x: 0, y: 0 } : shiftAllInside(boxes, resolveRoomFootprint(cfg));
  if (!by) return null;
  const landed = (p: RoomCorner): RoomCorner => {
    const at = round(p);
    return { x: mm(at.x + by.x), y: mm(at.y + by.y) };
  };

  const stepOf = (strip: UsbStripPlacement) => {
    const [from, to] = [poleAt(strip), landed(poleAt(strip))];
    return { dx: to.x - from.x, dy: to.y - from.y, stepped: true };
  };
  const wound = polesMoved(cfg, poles, stepOf, boxes.length === poles.length);
  if (!wound) return null;

  let hueChannels = cfg.hueChannels;
  for (const channel of lights) {
    const at = landed(lightAt(channel));
    const to = planMetresToHue(at.x, at.y, widthMeters, depthMeters);
    const facing = resolveHueFacing(channel);
    // No re-seating: a lamp on a table that turns with it keeps its height.
    hueChannels = replaceHueChannel(hueChannels, { ...moveHueChannelToWorld(channel, cfg.zones, to.x, to.y), ...(facing !== undefined && { facing: (((facing + degrees) % 360) + 360) % 360 }) });
  }
  let structures = cfg.structures;
  for (const light of decor) {
    const at = landed(light);
    structures = moveDecorLight({ ...cfg, structures }, light.id, at.x, at.y)?.structures ?? structures;
  }
  const moved = <T extends { x: number; y: number }>(piece: T): T => ({ ...piece, x: mm(piece.x + by.x), y: mm(piece.y + by.y) });
  return {
    furniture: cfg.furniture.map((f) => {
      const turned = pieces.get(f);
      return turned ? moved(turned) : f;
    }),
    ...(tv && screen ? { tvAnchor: moved(screen) } : {}),
    usbStrips: cfg.usbStrips.map((strip) => {
      const run = runs.get(strip);
      if (run) return withPoints(strip, landed);
      // The screen's own from where the key found it, for the map to put behind the screen: a whole turn puts it back too.
      if (strip.stripId === behind) return base.usbStrips.find((was) => was.stripId === behind) ?? strip;
      return wound.get(strip) ?? strip;
    }),
    hueChannels,
    ...(structures !== cfg.structures ? { structures } : {}),
  };
}
