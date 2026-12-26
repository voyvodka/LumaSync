import type { RoomMapConfig, UsbStripPlacement } from "@/shared/contracts/roomMap";
import { isSameHueChannel, replaceHueChannel, resolveRoomFootprint, resolveStripWrap, stripPoints, translateStrip } from "@/shared/contracts/roomMap";
import { coveredPieces } from "@/features/room-view/model/deskPlan";

import { backlightOf } from "./backlight";
import { listDecorLights, moveDecorLight } from "./decorLight";
import { type GroupedStep, groupedBox, groupedStep } from "./groupedPole";
import { hueChannelZRange, nudgeHueChannel } from "./hueChannelPosition";
import { scopeHueChannels } from "./hueChannelScope";
import { looseSpots } from "./hueLamps";
import { stepInside } from "./insideWalls";
import { lampsOn } from "./lightSeat";
import { decorLightObjectId, furnitureObjectId, hueChannelObjectId, pictureObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "./objectId";
import { keepStripInside, roomBoxOf, wallHeld } from "./pieceGeometry";
import { boxAround, legBoxes, type Box } from "./roomGroups";
import { anchorWallItem } from "./roomStructures";
import { updateWallItem, wallItems } from "./wallItems";

const mm = (v: number) => Math.round(v * 1000) / 1000;

export type Members = Pick<ReadonlySet<string>, "has">;

/** The members a step takes along: a locked one stays, and so does a floor plan. A lamp on one of them goes too, as
 *  `base` has it: a desk held over a lamp on another table does not pick that one up. */
export function moversIn(cfg: RoomMapConfig, members: Members, hueAreaId: string | null, base: RoomMapConfig = cfg) {
  const on = lampsOn(base, members);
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
    lights: [
      ...new Set([
        ...scopeHueChannels(cfg.hueChannels, hueAreaId).filter((ch) => members.has(hueChannelObjectId(ch.channelIndex)) && !ch.locked),
        ...cfg.hueChannels.filter((ch) => !ch.locked && on.some((lamp) => isSameHueChannel(lamp, ch))),
      ]),
    ],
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
export function groupStep(cfg: RoomMapConfig, members: Members, hueAreaId: string | null, dx: number, dy: number, base: RoomMapConfig = cfg): { dx: number; dy: number } {
  const { width, depth } = roomBoxOf(cfg);
  const { tv, furniture, strips, behind, lights, decor, pictures } = moversIn(cfg, members, hueAreaId, base);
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
  for (const f of furniture) add(...coveredPieces(wallHeld(f)).map(boxAround));
  if (tv) add(boxAround(tv));
  for (const strip of strips) {
    if (strip === behind) continue;
    const pole = groupedBox(cfg, strip);
    if (pole) {
      add(pole);
      continue;
    }
    add(...legBoxes(stripPoints(strip)));
  }
  decor.forEach(point);
  for (const channel of lights) {
    looseSpots(channel, cfg).forEach(point);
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

export type GroupMoved = Pick<RoomMapConfig, "furniture" | "usbStrips" | "hueChannels"> & Partial<Pick<RoomMapConfig, "tvAnchor" | "structures">>;

/**
 * A group stepped `dx`/`dy` metres by a key: every one as far as the others, so what stands on a desk still does, and
 * none of them out of the room or through an inner wall. `base` is the map the gesture began on.
 */
export function moveGroup(cfg: RoomMapConfig, members: Members, hueAreaId: string | null, dx: number, dy: number, base: RoomMapConfig = cfg): GroupMoved {
  return groupMoved(cfg, members, hueAreaId, dx, dy, base, true);
}

/** The same under the pointer, where a strip leaves its column only as the pointer takes it out of there. */
export function carryGroup(cfg: RoomMapConfig, members: Members, hueAreaId: string | null, dx: number, dy: number): GroupMoved {
  return groupMoved(cfg, members, hueAreaId, dx, dy, cfg, false);
}

type PoleStep = Omit<GroupedStep, "staying" | "alone">;

/** The strips on poles after the step each takes, by the strip each was; null where one of them cannot take it.
 *  `alone`: nothing else in the group moves. */
export function polesMoved(cfg: RoomMapConfig, poles: readonly UsbStripPlacement[], stepOf: (strip: UsbStripPlacement) => PoleStep, alone: boolean): Map<UsbStripPlacement, UsbStripPlacement> | null {
  const moved = polesStepped(cfg, poles, stepOf);
  // Each waits beside its column for others that are not there: the key would do nothing.
  const waits = alone && poles.every((strip) => stepOf(strip).stepped && moved?.get(strip)?.startX === strip.startX && moved.get(strip)!.startY === strip.startY);
  return waits ? polesStepped(cfg, poles, (strip) => ({ ...stepOf(strip), alone: true })) : moved;
}

function polesStepped(cfg: RoomMapConfig, poles: readonly UsbStripPlacement[], stepOf: (strip: UsbStripPlacement) => Omit<GroupedStep, "staying">): Map<UsbStripPlacement, UsbStripPlacement> | null {
  const staying = cfg.usbStrips.filter((strip) => !poles.includes(strip));
  const moved = new Map<UsbStripPlacement, UsbStripPlacement>();
  // One after the other, those still to go left out: two that come onto one column keep clear of each other there,
  // and two that leave it together keep the heights that kept them apart.
  for (const strip of poles) {
    const to = groupedStep({ ...cfg, usbStrips: [...staying, ...moved.values()] }, strip, { ...stepOf(strip), staying });
    if (!to) return null;
    moved.set(strip, to);
  }
  return moved;
}

function groupMoved(cfg: RoomMapConfig, members: Members, hueAreaId: string | null, dx: number, dy: number, base: RoomMapConfig, stepped: boolean): GroupMoved {
  const room = roomBoxOf(cfg);
  const { widthMeters, depthMeters } = cfg.dimensions;
  const { tv, furniture, strips, lights, decor, pictures } = moversIn(cfg, members, hueAreaId, base);
  let by = groupStep(cfg, members, hueAreaId, dx, dy, base);
  const poles = strips.filter((strip) => resolveStripWrap(strip));
  const others = furniture.length + strips.length - poles.length + decor.length + (tv ? 1 : 0) + lights.filter((ch) => !hueChannelZRange(ch, cfg.zones).zone).length;
  const step = { ...by, stepped };
  const wound = by.dx === 0 && by.dy === 0 ? null : polesMoved(cfg, poles, () => step, others === 0);
  // A strip its wall keeps on the column stands at that wall, and stops the rest there.
  if (!wound) by = { dx: 0, dy: 0 };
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

  return {
    furniture: cfg.furniture.map((f) => (furniture.includes(f) ? moved(f) : f)),
    ...(tv ? { tvAnchor: moved(tv) } : {}),
    // The screen's own strip from where the key found it, so a group stepped out and back puts it back too.
    usbStrips: cfg.usbStrips.map((s) => {
      if (poles.includes(s)) return wound?.get(s) ?? s;
      if (strips.includes(s)) return keepStripInside(translateStrip(s, by.dx, by.dy), room);
      return tv ? (base.usbStrips.find((was) => was.stripId === s.stripId) ?? s) : s;
    }),
    hueChannels,
    ...(structures !== cfg.structures ? { structures } : {}),
  };
}
