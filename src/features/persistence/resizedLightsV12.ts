import type { HueChannelPlacement, RoomMapConfig } from "@/shared/contracts/roomMap";

// Frozen for the 11 → 12 step, like `cubeZonesV12.ts` beside it.

/** A position outside the room is none: the bridge's is used until the seeding stores it. */
const NO_POSITION = { x: 2, y: 2 };

type Room = Pick<RoomMapConfig, "zones" | "hueChannels">;

const outside = (v: number) => Math.abs(v) > 1 + 1e-6;
/** Where 5 → 6 put a light with a region override. That ran after the resize, so it is right. */
const isRegionChoice = (ch: HueChannelPlacement) =>
  [-1, 0, 1].includes(ch.x) && [-1, 0, 1].includes(ch.y) && Math.abs(ch.x) + Math.abs(ch.y) <= 1;

/**
 * Up to 1.5.5-rc.6 a room resize added metres to every unbound light's [-1, 1] position. One light
 * outside the room proves it for its area: the ones still inside moved by as much, so none of them
 * keeps its position. Their names, locks and heights stay. A light in a zone never moved.
 */
export function unplaceResizedLightsV12<T extends Room>(room: T): T {
  const channels = room.hueChannels ?? [];
  const zoneIds = new Set((room.zones ?? []).map((zone) => zone.id));
  const unbound = (ch: HueChannelPlacement) => !(ch.zoneId && ch.zoneRelativePosition && zoneIds.has(ch.zoneId));
  const areaOf = (ch: HueChannelPlacement) => ch.entertainmentAreaId || "";
  const resized = new Set(channels.filter((ch) => unbound(ch) && (outside(ch.x) || outside(ch.y))).map(areaOf));
  if (resized.size === 0) return room;

  let count = 0;
  const hueChannels = channels.map((ch) => {
    if (!unbound(ch) || !resized.has(areaOf(ch)) || isRegionChoice(ch)) return ch;
    count += 1;
    return { ...ch, ...NO_POSITION };
  });
  console.warn(`[LumaSync] migration: ${count} Hue light(s) moved by a room resize take the bridge's positions again`);
  return { ...room, hueChannels };
}
