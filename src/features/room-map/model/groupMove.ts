import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { replaceHueChannel } from "@/shared/contracts/roomMap";

import { nudgeHueChannel } from "./hueChannelPosition";
import { scopeHueChannels } from "./hueChannelScope";
import { furnitureObjectId, hueChannelObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "./objectId";
import { keepPlacedInside, roomBoxOf, slidInside } from "./pieceGeometry";
import { stepStrip } from "./stripWrap";

const round = (v: number) => Math.round(v * 100) / 100;

/** A ⇧-picked group dropped `dx`/`dy` metres away, each member moved as its own drag would move it. */
export function moveGroup(
  cfg: RoomMapConfig,
  members: ReadonlySet<string>,
  hueAreaId: string | null,
  dx: number,
  dy: number,
): Pick<RoomMapConfig, "furniture" | "usbStrips" | "hueChannels"> & Partial<Pick<RoomMapConfig, "tvAnchor">> {
  const room = roomBoxOf(cfg);
  const { widthMeters, depthMeters } = cfg.dimensions;

  let hueChannels = cfg.hueChannels;
  for (const ch of scopeHueChannels(cfg.hueChannels, hueAreaId)) {
    if (!members.has(hueChannelObjectId(ch.channelIndex)) || ch.locked) continue;
    // No re-seating: a lamp on a table that moves with it keeps its height.
    hueChannels = replaceHueChannel(hueChannels, nudgeHueChannel(ch, cfg.zones, (2 * dx) / widthMeters, (-2 * dy) / depthMeters));
  }

  const tv = cfg.tvAnchor;
  const tvMoves = tv && members.has(TV_ANCHOR_OBJECT_ID) && !tv.locked;
  const tvAnchor = tvMoves ? keepPlacedInside({ ...tv, x: round(tv.x + dx), y: round(tv.y + dy) }, room) : tv;

  // One after the other: two that come onto one column keep clear of each other there.
  let { usbStrips } = cfg;
  for (const strip of cfg.usbStrips) {
    if (!members.has(usbStripObjectId(strip.stripId)) || strip.locked) continue;
    const moved = stepStrip({ ...cfg, usbStrips }, strip, dx, dy);
    usbStrips = usbStrips.map((s) => (s === strip ? moved : s));
  }

  return {
    furniture: cfg.furniture.map((f) =>
      members.has(furnitureObjectId(f.id)) && !f.locked ? slidInside({ ...f, x: round(f.x + dx), y: round(f.y + dy) }, room) : f,
    ),
    ...(tvMoves ? { tvAnchor } : {}),
    usbStrips,
    hueChannels,
  };
}
