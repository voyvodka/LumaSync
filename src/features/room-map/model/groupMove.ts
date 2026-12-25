import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { replaceHueChannel, resolveRoomFootprint, resolveStripWrap, stripPoints, translateStrip } from "@/shared/contracts/roomMap";
import { coveredPieces } from "@/features/room-view/model/deskPlan";

import { backlightOf } from "./backlight";
import { listDecorLights, moveDecorLight } from "./decorLight";
import { hueChannelZRange, hueToPlanMetres, nudgeHueChannel, resolveHueChannelWorld } from "./hueChannelPosition";
import { scopeHueChannels } from "./hueChannelScope";
import { stepInside } from "./insideWalls";
import { decorLightObjectId, furnitureObjectId, hueChannelObjectId, pictureObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "./objectId";
import { keepStripInside, roomBoxOf, stripExtent } from "./pieceGeometry";
import { boxAround, type Box } from "./roomGroups";
import { anchorWallItem } from "./roomStructures";
import { poleOutline, stepStrip } from "./stripWrap";
import { updateWallItem, wallItems } from "./wallItems";

const mm = (v: number) => Math.round(v * 1000) / 1000;

type Members = Pick<ReadonlySet<string>, "has">;

/** The members a step takes along: a locked one stays, and so do a window and a floor plan. */
function moversIn(cfg: RoomMapConfig, members: Members, hueAreaId: string | null) {
  const tv = cfg.tvAnchor;
  const tvMoves = tv !== undefined && members.has(TV_ANCHOR_OBJECT_ID) && !tv.locked;
  const light = backlightOf(cfg);
  return {
    tv: tvMoves ? tv : null,
    furniture: cfg.furniture.filter((f) => members.has(furnitureObjectId(f.id)) && !f.locked),
    // One the screen names goes back behind it after every edit, so without the screen it goes nowhere.
    strips: cfg.usbStrips.filter((s) => members.has(usbStripObjectId(s.stripId)) && !s.locked && (tvMoves || !light?.named || light.strip !== s)),
    /** Goes where the screen goes, which has its own walls to stop at. */
    behind: tvMoves ? light?.strip : undefined,
    lights: scopeHueChannels(cfg.hueChannels, hueAreaId).filter((ch) => members.has(hueChannelObjectId(ch.channelIndex)) && !ch.locked),
    decor: listDecorLights(cfg).filter((l) => members.has(decorLightObjectId(l.id)) && !l.locked),
    pictures: wallItems(cfg).flatMap((item) => (item.kind === "picture" && members.has(pictureObjectId(item.id)) && !item.locked ? [item] : [])),
  };
}

/**
 * As much of a step as the whole group can take: it stops where the first of them meets a wall, or the rest came
 * nearer to that one with every step. Past an inner wall it goes on along that wall. A light in a zone stops at the
 * zone's edge alone, and a picture only at the ends of its own wall, since those are their own rules and not the
 * room's.
 */
export function groupStep(cfg: RoomMapConfig, members: Members, hueAreaId: string | null, dx: number, dy: number): { dx: number; dy: number } {
  const { width, depth } = roomBoxOf(cfg);
  const { tv, furniture, strips, behind, lights, decor, pictures } = moversIn(cfg, members, hueAreaId);
  const free = { x: { back: Number.POSITIVE_INFINITY, on: Number.POSITIVE_INFINITY }, y: { back: Number.POSITIVE_INFINITY, on: Number.POSITIVE_INFINITY } };
  // One already past a wall may come back and goes no further out.
  const hold = (axis: "x" | "y", from: number, to: number, lo: number, hi: number) => {
    free[axis].back = Math.min(free[axis].back, Math.max(from - lo, 0));
    free[axis].on = Math.min(free[axis].on, Math.max(hi - to, 0));
  };
  const boxes: Box[] = [];
  const add = (...parts: Box[]) => {
    boxes.push(...parts);
    for (const { x0, x1, y0, y1 } of parts) {
      hold("x", x0, x1, 0, width);
      hold("y", y0, y1, 0, depth);
    }
  };
  const point = ({ x, y }: { x: number; y: number }) => add({ x0: x, x1: x, y0: y, y1: y });
  for (const f of furniture) add(...coveredPieces(f).map(boxAround));
  if (tv) add(boxAround(tv));
  for (const strip of strips) {
    if (strip === behind) continue;
    const pole = poleOutline(cfg, strip);
    if (pole) {
      // By its own pole, on a column too, which stays where it is.
      const out = stripExtent(strip);
      add({ x0: pole.x - out, x1: pole.x + out, y0: pole.y - out, y1: pole.y + out });
      continue;
    }
    const points = stripPoints(strip);
    add(...points.slice(1).map((b, i) => ({ x0: Math.min(points[i]!.x, b.x), x1: Math.max(points[i]!.x, b.x), y0: Math.min(points[i]!.y, b.y), y1: Math.max(points[i]!.y, b.y) })));
  }
  decor.forEach(point);
  for (const channel of lights) {
    if (hueChannelZRange(channel, cfg.zones).zone) continue;
    point(hueToPlanMetres(resolveHueChannelWorld(channel, cfg.zones), width, depth));
  }
  for (const picture of pictures) {
    const on = anchorWallItem(picture, cfg);
    if (on) hold(on.alongX ? "x" : "y", on.centre - on.width / 2, on.centre + on.width / 2, on.lo, on.hi);
  }
  // Down to the millimetre, or a rounded step put the first of them past the wall.
  const cut = (step: number, { back, on }: { back: number; on: number }) => {
    const most = step < 0 ? back : on;
    return Math.abs(step) <= most ? mm(step) : Math.sign(step) * (Math.floor(most * 1000 + 1e-6) / 1000);
  };
  const by = stepInside({ x: cut(dx, free.x), y: cut(dy, free.y) }, boxes, resolveRoomFootprint(cfg));
  return { dx: by.x + 0, dy: by.y + 0 };
}

/**
 * A group dropped `dx`/`dy` metres away, or stepped there by a key: every one as far as the others, so what stands
 * on a desk still does, and none of them out of the room or through an inner wall. `base` is the map the gesture began on.
 */
export function moveGroup(
  cfg: RoomMapConfig,
  members: Members,
  hueAreaId: string | null,
  dx: number,
  dy: number,
  base: RoomMapConfig = cfg,
): Pick<RoomMapConfig, "furniture" | "usbStrips" | "hueChannels"> & Partial<Pick<RoomMapConfig, "tvAnchor" | "structures">> {
  const room = roomBoxOf(cfg);
  const { widthMeters, depthMeters } = cfg.dimensions;
  const by = groupStep(cfg, members, hueAreaId, dx, dy);
  const { tv, furniture, strips, lights, decor, pictures } = moversIn(cfg, members, hueAreaId);
  const moved = <T extends { x: number; y: number }>(piece: T): T => ({ ...piece, x: mm(piece.x + by.dx), y: mm(piece.y + by.dy) });

  let hueChannels = cfg.hueChannels;
  for (const ch of lights) {
    // No re-seating: a lamp on a table that moves with it keeps its height.
    hueChannels = replaceHueChannel(hueChannels, nudgeHueChannel(ch, cfg.zones, (2 * by.dx) / widthMeters, (-2 * by.dy) / depthMeters));
  }

  let structures = cfg.structures;
  for (const light of decor) structures = moveDecorLight({ ...cfg, structures }, light.id, mm(light.x + by.dx), mm(light.y + by.dy))?.structures ?? structures;
  for (const picture of pictures) {
    // Along its own wall and no other: a long step away from it left the picture nearer the next one.
    const on = anchorWallItem(picture, cfg);
    const along = on ? (on.alongX ? by.dx : by.dy) : 0;
    if (!on || along === 0) continue;
    const at = on.alongX ? { x: mm(on.centre + along), y: on.at } : { x: on.at, y: mm(on.centre + along) };
    structures = updateWallItem({ structures }, picture, at)?.structures ?? structures;
  }

  // One after the other: two that come onto one column keep clear of each other there.
  let { usbStrips } = cfg;
  for (const strip of cfg.usbStrips) {
    // The screen's own strip from where the key found it, so a group stepped out and back puts it back too.
    const to = !strips.includes(strip)
      ? tv && (base.usbStrips.find((was) => was.stripId === strip.stripId) ?? strip)
      : resolveStripWrap(strip)
        ? stepStrip({ ...cfg, usbStrips }, strip, by.dx, by.dy)
        : keepStripInside(translateStrip(strip, by.dx, by.dy), room);
    if (to) usbStrips = usbStrips.map((s) => (s === strip ? to : s));
  }

  return {
    furniture: cfg.furniture.map((f) => (furniture.includes(f) ? moved(f) : f)),
    ...(tv ? { tvAnchor: moved(tv) } : {}),
    usbStrips,
    hueChannels,
    ...(structures !== cfg.structures ? { structures } : {}),
  };
}
