import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { replaceHueChannel, stripPoints, translateStrip } from "@/shared/contracts/roomMap";

import { backlightOf } from "./backlight";
import { listDecorLights, moveDecorLight } from "./decorLight";
import { hueChannelZRange, hueToPlanMetres, nudgeHueChannel, resolveHueChannelWorld } from "./hueChannelPosition";
import { scopeHueChannels } from "./hueChannelScope";
import { decorLightObjectId, furnitureObjectId, hueChannelObjectId, pictureObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "./objectId";
import { coveredHalf, keepStripInside, roomBoxOf } from "./pieceGeometry";
import { anchorWallItem } from "./roomStructures";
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
 * nearer to that one with every step. A light in a zone stops at the zone's edge alone, and a picture only at the
 * ends of its own wall, since those are their own rules and not the room's.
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
  const box = (x: number, y: number, hx = 0, hy = 0) => {
    hold("x", x - hx, x + hx, 0, width);
    hold("y", y - hy, y + hy, 0, depth);
  };
  for (const f of [...furniture, ...(tv ? [{ ...tv, rotation: 0 }] : [])]) {
    const { hx, hy } = coveredHalf({ w: f.width, h: f.height, r: f.rotation ?? 0 });
    box(f.x + f.width / 2, f.y + f.height / 2, hx, hy);
  }
  for (const strip of strips) if (strip !== behind) for (const { x, y } of stripPoints(strip)) box(x, y);
  for (const { x, y } of decor) box(x, y);
  for (const channel of lights) {
    if (hueChannelZRange(channel, cfg.zones).zone) continue;
    const at = hueToPlanMetres(resolveHueChannelWorld(channel, cfg.zones), width, depth);
    box(at.x, at.y);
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
  return { dx: cut(dx, free.x) + 0, dy: cut(dy, free.y) + 0 };
}

/**
 * A group dropped `dx`/`dy` metres away, or stepped there by a key: every one as far as the others, so what stands
 * on a desk still does, and none of them out of the room. `base` is the map the gesture began on.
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

  return {
    furniture: cfg.furniture.map((f) => (furniture.includes(f) ? moved(f) : f)),
    ...(tv ? { tvAnchor: moved(tv) } : {}),
    // The screen's own strip from where the key found it, so a group stepped out and back puts it back too.
    usbStrips: cfg.usbStrips.map((s) => (strips.includes(s) ? keepStripInside(translateStrip(s, by.dx, by.dy), room) : tv ? (base.usbStrips.find((was) => was.stripId === s.stripId) ?? s) : s)),
    hueChannels,
    ...(structures !== cfg.structures ? { structures } : {}),
  };
}
